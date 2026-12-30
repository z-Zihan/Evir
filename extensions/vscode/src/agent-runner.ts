import type { TokenBreakdown } from "../../../src/core/usage/types";
import type { ProviderConfig } from "./types";
import type { ProviderClient } from "./provider-client";
import type { ConversationMode, PermissionLevel } from "./types";
import {
  autoApproves,
  type AutoApproveKind,
  type AutoApprovePolicy,
  policyForLevel,
} from "./auto-approve";
import { commandRiskLevel } from "../../../src/core/security/command-risk";
import {
  resolveSubagentType,
  SUBAGENT_MAX_STEPS,
  SUBAGENT_TOOL_NAME,
  subagentInputSchema,
  subagentReport,
  subagentSystem,
  subagentTools,
} from "./subagent";
import type { ExtensionTool, ToolRisk, WorkspaceTools } from "./workspace-tools";
import { toolFailureReason } from "./shared-tool-failure";
import { basename } from "node:path";

interface ToolOutcome {
  content: string;
  commandSucceeded: boolean;
  failure?: string;
  /** Omitted for non-writes. A null root means the write could not be located. */
  changedRoot?: string | null;
}

export interface ApprovalRequest {
  title: string;
  detail: string;
  risk: Extract<ToolRisk, "write" | "execute">;
}

export interface AgentResult {
  content: string;
  stopped: boolean;
  error?: string;
  /**
   * Tool calls that were denied or failed and never followed by a successful
   * call of the same tool (P0-4). A run that ends with "Done" while a write
   * was refused must not be reported as a clean completion.
   */
  unresolvedFailures?: string[];
}

/** VS-1 activity timeline events (tool / risk / approval / verification). */
export type AgentActivityEvent =
  | { kind: "tool-started"; tool: string; risk: ToolRisk }
  | { kind: "approval-waiting"; tool: string; risk: Extract<ToolRisk, "write" | "execute"> }
  | { kind: "approval-resolved"; tool: string; approved: boolean }
  | { kind: "tool-failed"; tool: string; reason: string }
  | { kind: "tool-completed"; tool: string }
  | { kind: "verification"; summary: string }
  | { kind: "subagent-started"; tool: string; label: string }
  | { kind: "subagent-completed"; tool: string; label: string; approved: boolean };

interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface AgentRunnerRunOptions {
  /** Skill sections matched for this request (see skills.ts). */
  skills?: string | undefined;
  /** Project rules (`.evir/rules.md` + `evir.rules`), appended to the system instruction. */
  rules?: { text: string; sources: string[] };
  /** "plan" restricts the tool set to read-only tools; "agent" is the full set. */
  mode?: ConversationMode;
  /** Explicit auto-approve switches; defaults to the preset for `permission`. */
  autoApprove?: AutoApprovePolicy;
  config: Pick<ProviderConfig, "protocolId" | "baseUrl" | "modelId" | "idleTimeoutSeconds">;
  apiKey: string;
  history: Array<{ role: "user" | "assistant" | "tool"; content: string }>;
  workspaceNames: string[];
  signal: AbortSignal;
  onDelta: (content: string) => void;
  requestApproval: (request: ApprovalRequest) => Promise<boolean>;
  /** ask-each: every write/execute asks. auto-write: file writes are allowed, commands still ask. read-only: writes/commands are refused. */
  permission?: PermissionLevel | undefined;
  onEvent?: ((event: AgentActivityEvent) => void) | undefined;
  maxSteps?: number;
  modelOptions?: { reasoningEffort?: "low" | "medium" | "high"; temperature?: number } | undefined;
  /** Sub-agent runtime: its own tool list (never including `agent`) and system instruction. */
  tools?: ExtensionTool[] | undefined;
  systemInstruction?: string | undefined;
  /**
   * Called once per finished model call that reported usage (sub-agent calls included), so the
   * host can count tokens even when the run later fails or is stopped.
   */
  onUsage?: ((usage: TokenBreakdown) => void) | undefined;
}

export class AgentRunner {
  constructor(
    private readonly provider: Pick<ProviderClient, "stream">,
    private readonly workspaceTools: Pick<WorkspaceTools, "list">,
  ) {}

  async run(options: AgentRunnerRunOptions): Promise<AgentResult> {
    // Plan mode: read-only tools only (the desktop's L1 profile for plan).
    const allTools = options.tools ?? this.workspaceTools.list();
    const tools =
      options.mode === "plan" ? allTools.filter((tool) => tool.risk === "read") : allTools;
    const definitions = tools.map(toProviderTool);
    const messages: ModelMessage[] = [
      {
        role: "system",
        content:
          options.systemInstruction ??
          systemInstruction(
            options.workspaceNames,
            options.mode,
            options.rules?.text,
            options.skills,
          ),
      },
      ...options.history.map((message) => ({ ...message })),
    ];
    const repeatedCalls = new Map<string, number>();
    let visible = "";
    const changedRoots = new Set<string | null>();
    let successfulCommands = 0;
    const unresolved = new Map<string, string>();

    const maxSteps = Math.min(50, Math.max(1, options.maxSteps ?? 10));
    for (let iteration = 0; iteration < maxSteps; iteration += 1) {
      if (options.signal.aborted) return { content: visible, stopped: true };
      const beforeTurn = visible;
      const turn = await this.provider.stream(
        options.config,
        options.apiKey,
        messages,
        definitions,
        options.signal,
        (turnContent) => options.onDelta(joinVisible(beforeTurn, turnContent)),
        options.modelOptions,
      );
      if (turn.usage) options.onUsage?.(turn.usage);
      visible = joinVisible(visible, turn.content);
      if (turn.error) {
        // The user pressed Stop: the provider reports a cancellation error, but from the
        // user's point of view nothing failed. Do not surface it as an error.
        if (options.signal.aborted) return { content: visible, stopped: true };
        return { content: visible, stopped: false, error: turn.error };
      }
      if (turn.toolCalls.length === 0) {
        const verification = await this.verificationSummary(
          tools,
          changedRoots,
          successfulCommands,
          options.signal,
        );
        const completed = joinVisible(visible, verification);
        if (verification) options.onEvent?.({ kind: "verification", summary: verification });
        const unresolvedFailures = [...unresolved.values()];
        // The host shows the localized "incomplete" notice for these; the reply itself stays
        // the model's words (an English caveat appended to a Chinese answer looked like a bug).
        options.onDelta(completed);
        return {
          content: completed,
          stopped: false,
          ...(unresolvedFailures.length ? { unresolvedFailures } : {}),
        };
      }

      messages.push({
        role: "assistant",
        content: turn.content,
        tool_calls: turn.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        })),
      });

      for (const call of turn.toolCalls) {
        const loopKey = `${call.name}:${call.arguments}`;
        const count = (repeatedCalls.get(loopKey) ?? 0) + 1;
        repeatedCalls.set(loopKey, count);
        if (count > 3) {
          return {
            content: visible,
            stopped: false,
            error: `Loop detected: ${call.name} was requested repeatedly with identical arguments.`,
          };
        }
        const tool = tools.find((candidate) => candidate.name === call.name);
        // Sub-agent delegations emit their own labelled events from runChildAgent once parsed.
        if (call.name !== SUBAGENT_TOOL_NAME) {
          options.onEvent?.({ kind: "tool-started", tool: call.name, risk: tool?.risk ?? "read" });
        }
        const result = await this.executeTool(
          tools,
          call.name,
          call.arguments,
          options.signal,
          options.requestApproval,
          options.onEvent,
          options.permission,
          options,
        );
        if (result.changedRoot !== undefined) changedRoots.add(result.changedRoot);
        if (result.commandSucceeded) successfulCommands += 1;
        // Only a successful retry of the same call resolves its failure; writing b.ts
        // does not make a failed write to a.ts go away.
        if (result.failure) unresolved.set(loopKey, result.failure);
        else unresolved.delete(loopKey);
        messages.push({
          role: "tool",
          content: result.content,
          tool_call_id: call.id,
          name: call.name,
        });
      }
    }
    return {
      content: visible,
      stopped: false,
      error: "Agent reached the 10-step safety limit before producing a final response.",
    };
  }

  private async executeTool(
    tools: ExtensionTool[],
    name: string,
    rawArguments: string,
    signal: AbortSignal,
    requestApproval: (request: ApprovalRequest) => Promise<boolean>,
    onEvent?: (event: AgentActivityEvent) => void,
    permission?: PermissionLevel,
    runOptions?: AgentRunnerRunOptions,
  ): Promise<ToolOutcome> {
    const policy = runOptions?.autoApprove ?? policyForLevel(permission ?? "ask-each");
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) {
      onEvent?.({ kind: "tool-failed", tool: name, reason: "unknown tool" });
      return failure(`Unknown tool: ${name}`, name, "unknown tool");
    }
    let args: unknown;
    try {
      args = JSON.parse(rawArguments) as unknown;
    } catch {
      onEvent?.({ kind: "tool-failed", tool: name, reason: "invalid JSON arguments" });
      return failure("Tool arguments must be valid JSON.", name, "invalid JSON arguments");
    }
    if (tool.risk !== "read" && permission === "read-only") {
      onEvent?.({ kind: "tool-failed", tool: tool.name, reason: "read-only mode" });
      return failure(
        `Tool ${tool.name} is not available in read-only mode.`,
        tool.name,
        "read-only mode",
      );
    }
    // Auto-approve is decided per call by what the tool does (edit / safe command / risky
    // command); reads never ask. Anything the policy does not cover goes to the approval card.
    const kind = autoApproveKind(tool, args);
    if (tool.risk !== "read" && !autoApproves(policy, kind)) {
      onEvent?.({ kind: "approval-waiting", tool: tool.name, risk: tool.risk });
      const approved = await requestApproval({
        title: tool.name,
        detail: approvalDetail(tool, args),
        risk: tool.risk,
      });
      onEvent?.({ kind: "approval-resolved", tool: tool.name, approved });
      if (!approved) return failure("User denied this tool call.", name, "denied by user");
    }
    if (tool.name === SUBAGENT_TOOL_NAME && runOptions) {
      return this.runChildAgent(args, tools, signal, onEvent, permission, runOptions);
    }
    try {
      const content = await tool.execute(args, signal);
      onEvent?.({ kind: "tool-completed", tool: tool.name });
      const outcome: ToolOutcome = { content, commandSucceeded: tool.risk === "execute" };
      if (tool.risk === "write") {
        const singleRoot = runOptions?.workspaceNames.length === 1 ? "." : null;
        outcome.changedRoot = tool.writeRoot ? (tool.writeRoot(args) ?? null) : singleRoot;
      }
      return outcome;
    } catch (error) {
      const reason = toolFailureReason(error, "Tool execution failed.");
      onEvent?.({ kind: "tool-failed", tool: tool.name, reason });
      return failure(error instanceof Error ? error.message : reason, name, reason);
    }
  }

  /** One delegation: a child runtime with a fresh conversation, scoped tools and the parent's approval gate. */
  private async runChildAgent(
    args: unknown,
    parentTools: ExtensionTool[],
    signal: AbortSignal,
    onEvent: ((event: AgentActivityEvent) => void) | undefined,
    permission: PermissionLevel | undefined,
    runOptions: AgentRunnerRunOptions,
  ): Promise<ToolOutcome> {
    const parsed = subagentInputSchema.safeParse(args);
    if (!parsed.success)
      return failure(
        "agent requires {description, prompt}.",
        SUBAGENT_TOOL_NAME,
        "invalid arguments",
      );
    const input = parsed.data;
    const type = resolveSubagentType(input);
    const childTools = subagentTools(parentTools, type);
    const started = Date.now();
    onEvent?.({ kind: "subagent-started", tool: SUBAGENT_TOOL_NAME, label: input.description });
    try {
      const result = await this.run({
        config: runOptions.config,
        apiKey: runOptions.apiKey,
        history: [{ role: "user", content: input.prompt }],
        workspaceNames: runOptions.workspaceNames,
        signal,
        onDelta: () => undefined,
        requestApproval: runOptions.requestApproval,
        permission: type === "explorer" ? "read-only" : permission,
        onEvent,
        maxSteps: SUBAGENT_MAX_STEPS,
        modelOptions: runOptions.modelOptions,
        tools: childTools,
        systemInstruction: subagentSystem(type),
        onUsage: runOptions.onUsage,
      });
      const report = subagentReport(input, type, result, Date.now() - started);
      onEvent?.({
        kind: "subagent-completed",
        tool: SUBAGENT_TOOL_NAME,
        label: input.description,
        approved: result.stopped || Boolean(result.error) ? false : true,
      });
      return {
        content: report,
        commandSucceeded: false,
        ...(result.error ? { failure: `subagent "${input.description}": ${result.error}` } : {}),
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Sub-agent execution failed.";
      onEvent?.({
        kind: "subagent-completed",
        tool: SUBAGENT_TOOL_NAME,
        label: input.description,
        approved: false,
      });
      return failure(reason, SUBAGENT_TOOL_NAME, reason);
    }
  }

  private async verificationSummary(
    tools: ExtensionTool[],
    changedRoots: ReadonlySet<string | null>,
    successfulCommands: number,
    signal: AbortSignal,
  ): Promise<string> {
    if (!changedRoots.size && successfulCommands === 0) return "";
    const evidence: string[] = [];
    const gitStatus = tools.find((tool) => tool.name === "git_status");
    for (const root of changedRoots) {
      if (signal.aborted) break;
      const label = root && changedRoots.size > 1 ? `Git status (${basename(root)})` : "Git status";
      try {
        const status = root ? await gitStatus?.execute({ path: root }, signal) : undefined;
        if (status === undefined) evidence.push(`${label} unavailable.`);
        else evidence.push(status.trim() ? `${label}:\n${status.trim()}` : `${label} is clean.`);
      } catch (error) {
        evidence.push(`${label} unavailable: ${toolFailureReason(error, "unknown error")}`);
      }
    }
    evidence.push(
      successfulCommands > 0
        ? `${successfulCommands} approved verification or workspace command(s) completed successfully.`
        : "No command-based verification was completed.",
    );
    return `Verification evidence:\n${evidence.join("\n")}`;
  }
}

function toProviderTool(tool: ExtensionTool): unknown {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

/**
 * Same mode hints as the desktop (src/i18n/locales/en.json chat.modeHints): Agent must use tools
 * instead of claiming it cannot; Plan is read-only. English only on purpose — this is the model's
 * instruction, not UI copy.
 */
export function systemInstruction(
  workspaceNames: string[],
  mode?: ConversationMode,
  rules?: string,
  skills?: string,
): string {
  const modeHint =
    mode === "plan"
      ? "You are in Plan mode. You can use read-only tools (read_file, list_directory, search_files, git_status, git_diff) to analyze the project. Do not modify any files. Produce a concrete, step-by-step plan the user can execute; be specific about files and changes."
      : "You are in Agent mode. You have access to local file system tools, terminal commands, and git operations. When the user asks you to read, modify, or analyze files, you MUST use the available tools rather than saying you cannot. Always use tools to accomplish tasks — never say you cannot access the file system.";
  return [
    "You are Evir's VS Code workspace agent.",
    `Authorized workspace folders: ${workspaceNames.join(", ")}.`,
    modeHint,
    "Use tools only when needed to satisfy the user's request.",
    // Models otherwise "fix" a bug they noticed while merely asked to explain or analyse.
    "Only modify files when the user asked for a change. For questions, analysis and explanations, read and report — never edit or run commands that change things.",
    "Never guess file contents. Read relevant files before modifying them.",
    "All paths must be relative to an authorized workspace folder.",
    "Prefer targeted edits. write_file replaces a complete file, so preserve unrelated content.",
    "Run an appropriate check, test, or build before claiming a code task is complete.",
    "Do not claim success when a tool failed or verification was not performed.",
    ...(rules
      ? [
          "",
          "# Project rules",
          "Follow these project rules; they refine, never override, the instructions above.",
          rules,
        ]
      : []),
    ...(skills ? ["", skills] : []),
  ].join("\n");
}

/** What a call does, for the auto-approve policy; commands are classified by the shared classifier. */
export function autoApproveKind(tool: ExtensionTool, args: unknown): AutoApproveKind {
  if (tool.name === "run_command") {
    const record = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
    return commandRiskLevel(record) === "L1" ? "safe-command" : "risky-command";
  }
  return "edit";
}

function approvalDetail(tool: ExtensionTool, args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Invalid arguments";
  const record = args as Record<string, unknown>;
  if (tool.name.startsWith("mcp__")) {
    const preview = JSON.stringify(record, null, 2);
    const clipped = preview.length > 1000 ? `${preview.slice(0, 1000)}\n…` : preview;
    return `Invoke MCP tool: ${tool.name}\n\n${clipped}`;
  }
  if (tool.name === "run_command") {
    const program = typeof record.program === "string" ? record.program : "unknown";
    const commandArgs = Array.isArray(record.args) ? record.args.map(String) : [];
    return `Run in the selected workspace:\n${[program, ...commandArgs].join(" ")}`;
  }
  if (tool.name === "apply_patch") {
    const target = typeof record.path === "string" ? record.path : "unknown path";
    return `Patch file: ${target}`;
  }
  const target = typeof record.path === "string" ? record.path : "unknown path";
  const content = typeof record.content === "string" ? record.content : "";
  const preview = content.length > 1000 ? `${content.slice(0, 1000)}\n…` : content;
  return `Replace ${target} (${content.length} characters)\n\n${preview}`;
}

function joinVisible(existing: string, addition: string): string {
  if (!addition) return existing;
  return existing ? `${existing}\n\n${addition}` : addition;
}

function failure(content: string, tool: string, reason: string) {
  return { content, commandSucceeded: false, failure: `${tool} (${reason})` };
}
