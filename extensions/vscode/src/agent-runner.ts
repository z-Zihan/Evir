import type { ProviderConfig } from "./types";
import type { ProviderClient } from "./provider-client";
import type { PermissionLevel } from "./types";
import type { ExtensionTool, ToolRisk, WorkspaceTools } from "./workspace-tools";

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
  | { kind: "verification"; summary: string };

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

export class AgentRunner {
  constructor(
    private readonly provider: Pick<ProviderClient, "stream">,
    private readonly workspaceTools: Pick<WorkspaceTools, "list">,
  ) {}

  async run(options: {
    config: Pick<ProviderConfig, "protocolId" | "baseUrl" | "modelId">;
    apiKey: string;
    history: Array<{ role: "user" | "assistant" | "tool"; content: string }>;
    workspaceNames: string[];
    signal: AbortSignal;
    onDelta: (content: string) => void;
    requestApproval: (request: ApprovalRequest) => Promise<boolean>;
    /** ask-each: every write/execute asks. auto-write: file writes are allowed, commands still ask. read-only: writes/commands are refused. */
    permission?: PermissionLevel;
    onEvent?: (event: AgentActivityEvent) => void;
    maxSteps?: number;
    modelOptions?:
      { reasoningEffort?: "low" | "medium" | "high"; temperature?: number } | undefined;
  }): Promise<AgentResult> {
    const tools = this.workspaceTools.list();
    const definitions = tools.map(toProviderTool);
    const messages: ModelMessage[] = [
      {
        role: "system",
        content: systemInstruction(options.workspaceNames),
      },
      ...options.history.map((message) => ({ ...message })),
    ];
    const repeatedCalls = new Map<string, number>();
    let visible = "";
    let changedWorkspace = false;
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
      visible = joinVisible(visible, turn.content);
      if (turn.error) {
        return { content: visible, stopped: options.signal.aborted, error: turn.error };
      }
      if (turn.toolCalls.length === 0) {
        const verification = await this.verificationSummary(
          tools,
          changedWorkspace,
          successfulCommands,
          options.signal,
        );
        const completed = joinVisible(visible, verification);
        if (verification) options.onEvent?.({ kind: "verification", summary: verification });
        const unresolvedFailures = [...unresolved.values()];
        const caveat =
          unresolvedFailures.length > 0
            ? joinVisible(
                completed,
                `\n\nNot finished: ${unresolvedFailures.join("; ")}. The task is incomplete until these succeed.`,
              )
            : completed;
        options.onDelta(caveat);
        return {
          content: caveat,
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
        options.onEvent?.({
          kind: "tool-started",
          tool: call.name,
          risk: tool?.risk ?? "read",
        });
        const result = await this.executeTool(
          tools,
          call.name,
          call.arguments,
          options.signal,
          options.requestApproval,
          options.onEvent,
          options.permission,
        );
        if (result.changed) changedWorkspace = true;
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
  ): Promise<{ content: string; changed: boolean; commandSucceeded: boolean; failure?: string }> {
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
    if (tool.risk !== "read" && !(permission === "auto-write" && tool.risk === "write")) {
      onEvent?.({ kind: "approval-waiting", tool: tool.name, risk: tool.risk });
      const approved = await requestApproval({
        title: tool.name,
        detail: approvalDetail(tool, args),
        risk: tool.risk,
      });
      onEvent?.({ kind: "approval-resolved", tool: tool.name, approved });
      if (!approved) return failure("User denied this tool call.", name, "denied by user");
    }
    try {
      const content = await tool.execute(args, signal);
      onEvent?.({ kind: "tool-completed", tool: tool.name });
      return {
        content,
        changed: tool.risk === "write",
        commandSucceeded: tool.risk === "execute",
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Tool execution failed.";
      onEvent?.({ kind: "tool-failed", tool: tool.name, reason });
      return failure(reason, name, reason);
    }
  }

  private async verificationSummary(
    tools: ExtensionTool[],
    changed: boolean,
    successfulCommands: number,
    signal: AbortSignal,
  ): Promise<string> {
    if (!changed && successfulCommands === 0) return "";
    const evidence: string[] = [];
    if (changed) {
      const gitStatus = tools.find((tool) => tool.name === "git_status");
      try {
        const status = await gitStatus?.execute({}, signal);
        evidence.push(status?.trim() ? `Git status:\n${status.trim()}` : "Git status is clean.");
      } catch (error) {
        evidence.push(
          `Git status unavailable: ${error instanceof Error ? error.message : "unknown error"}`,
        );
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

function systemInstruction(workspaceNames: string[]): string {
  return [
    "You are Evir's VS Code workspace agent.",
    `Authorized workspace folders: ${workspaceNames.join(", ")}.`,
    "Use tools only when needed to satisfy the user's request.",
    "Never guess file contents. Read relevant files before modifying them.",
    "All paths must be relative to an authorized workspace folder.",
    "Prefer targeted edits. write_file replaces a complete file, so preserve unrelated content.",
    "Run an appropriate check, test, or build before claiming a code task is complete.",
    "Do not claim success when a tool failed or verification was not performed.",
  ].join("\n");
}

function approvalDetail(tool: ExtensionTool, args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "Invalid arguments";
  const record = args as Record<string, unknown>;
  if (tool.risk === "execute") {
    const program = typeof record.program === "string" ? record.program : "unknown";
    const commandArgs = Array.isArray(record.args) ? record.args.map(String) : [];
    return `Run in the selected workspace:\n${[program, ...commandArgs].join(" ")}`;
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
  return { content, changed: false, commandSucceeded: false, failure: `${tool} (${reason})` };
}
