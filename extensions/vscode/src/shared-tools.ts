/**
 * Bridge: the shared Evir tools (src/core/tools/builtin) + ToolExecutor running on the VS Code
 * workspace storage, exposed through the extension's ExtensionTool shape.
 *
 * This is what lets the extension run the SAME read/write/patch/search/git/snapshot tools the
 * desktop ships — including the command risk classifier (publishing / sudo / inline code → L4)
 * and snapshot bookkeeping — instead of a second implementation.
 *
 * Division of labour: the AgentRunner keeps showing the approval card and enforcing the
 * extension's permission level (ask-each / auto-write / read-only) exactly as before. This
 * bridge only executes. If the desktop gate still asks (e.g. the classifier raised run_command
 * to L4 under auto-write), the call is re-run with the desktop gate satisfied, because the
 * runner has already shown the card for this call.
 */
import { ToolExecutor } from "../../../src/core/tools/tool-executor";
import { createToolRegistry } from "../../../src/core/tools/tool-registry-impl";
import {
  LOCAL_FILE_TOOLS,
  validateWorkspacePath,
} from "../../../src/core/tools/builtin/local-file-tools";
import { containingRoot } from "./storage-paths";
import path from "node:path";
import type { PermissionContext } from "../../../src/core/security/permission-profiles";
import type { EvirRuntime } from "../../../src/runtime/types";
import { VSCodeWorkspaceStorage, type WorkspaceStoragePort } from "./vscode-storage-adapter";
import { SharedToolFailure } from "./shared-tool-failure";
import type { PermissionLevel } from "./types";
import type { ExtensionTool, ToolRisk } from "./workspace-tools";
import * as vscode from "vscode";

/**
 * Extension risk kind. Decided by what the tool DOES (the approval copy and the runner's
 * write-vs-command rule depend on it), not by the desktop risk level: write_file is L3 on the
 * desktop (same tier as commands) but it is still a *write*.
 */
const COMMAND_TOOLS = new Set(["run_command", "background_task_start"]);
function riskKindOf(tool: { name: string; riskLevel: string }): ToolRisk {
  if (COMMAND_TOOLS.has(tool.name)) return "execute";
  if (tool.riskLevel === "L0" || tool.riskLevel === "L1") return "read";
  return "write";
}

export interface SharedToolRuntime {
  executor: ToolExecutor;
  runtime: EvirRuntime;
  storage: VSCodeWorkspaceStorage;
  tools: ExtensionTool[];
  /** Tool ids shared with the desktop (for diagnostics / "same tools" assertions). */
  ids: string[];
}

export interface SharedToolOptions {
  permission: PermissionLevel;
  /** ExtensionContext.globalStorageUri — snapshots live under it, per run. */
  snapshotsRoot: vscode.Uri;
  runId: string;
}

export function createSharedToolRuntime(options: SharedToolOptions): SharedToolRuntime {
  const storage = new VSCodeWorkspaceStorage(options.snapshotsRoot);
  const roots = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  // Extension "auto-write" = files yes, commands still ask: the desktop "workspace" profile
  // auto-approves L3 commands too, so map auto-write to "ask" and let the runner's own
  // write-vs-command rule decide what to prompt for. "ask" never auto-approves anything.
  const profile: PermissionContext["profile"] = "ask";
  const permissionContext: PermissionContext = { profile, roots };

  const capabilities = new Set<string>(["chat", "filesystem", "terminal", "git"]);
  // Structural subset of EvirRuntime: the shared tools only touch storage / agentRun /
  // permissionContext / mode / target / getWorkspaceRoot / has, and the VS Code storage
  // implements the same WorkspaceStoragePort the desktop adapter does. The desktop-only
  // fields (structuredStorage, toolRegistry, …) stay undefined; `target` is reported as
  // "desktop" because that is what the shared file tools are gated on.
  const runtime = {
    target: "desktop" as const,
    capabilities: capabilities as EvirRuntime["capabilities"],
    has: (capability: string) => capabilities.has(capability),
    mode: "agent",
    permissionContext,
    storage,
    agentRun: { id: options.runId, snapshots: [], fileReferences: [] },
    getWorkspaceRoot: () => roots[0] ?? null,
  } as unknown as EvirRuntime;

  const registry = createToolRegistry();
  for (const tool of LOCAL_FILE_TOOLS) registry.register(tool);
  const executor = new ToolExecutor(registry);
  const readOnly = options.permission === "read-only";
  const mostSpecificFirst = [...roots].sort((a, b) => b.length - a.length);

  function writeRoot(name: string, raw: unknown) {
    if (!raw || typeof raw !== "object") return undefined;
    const key = name === "restore_snapshot" ? "file_path" : "path";
    const target = (raw as Record<string, unknown>)[key];
    if (typeof target !== "string") return undefined;
    const file = validateWorkspacePath(target, runtime);
    return file ? containingRoot(path.resolve(file), mostSpecificFirst) : undefined;
  }

  const tools = LOCAL_FILE_TOOLS.map((tool): ExtensionTool => {
    const riskKind = riskKindOf(tool);
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.schema,
      risk: riskKind,
      ...(riskKind === "write" ? { writeRoot: (raw: unknown) => writeRoot(tool.name, raw) } : {}),
      async execute(raw: unknown, signal: AbortSignal): Promise<string> {
        const args = (raw ?? {}) as Record<string, unknown>;
        if (signal.aborted) throw new Error("Tool execution cancelled");
        if (readOnly && riskKind !== "read") {
          throw new Error(`Tool ${tool.name} is not available in read-only mode.`);
        }
        const context = { conversationId: options.runId, runId: options.runId };
        // The runner already enforced the approval card for this call, so satisfy the desktop
        // gate; the desktop gate would otherwise ask again for L3/L4 regardless of our level.
        const result = await executor.execute(tool.name, args, runtime, true, signal, context);
        if (!result.success) throw new SharedToolFailure(result);
        return result.output;
      },
    };
  });

  return { executor, runtime, storage, tools, ids: LOCAL_FILE_TOOLS.map((tool) => tool.name) };
}

export type { WorkspaceStoragePort };
