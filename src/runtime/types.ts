import type { DesktopStorageAdapter, SnapshotResult } from "./desktop-storage-adapter";
import type { PermissionContext } from "../core/security/permission-profiles";
import type { InteractionMode, ToolRegistry } from "../core/providers/tool-registry";
import type { ToolExecutor } from "../core/tools/tool-executor";
import type { StoragePort } from "../core/storage/storage-port";
import type { FileContextReference } from "../core/context/types";
import type { ComponentRuntimePort } from "../core/components/types";
import type { HarnessMiddlewareRegistryPort } from "../core/harness/types";
import type { WorkflowRegistryPort } from "../core/orchestration/workflow-registry";
import type { McpRuntimePort } from "../core/mcp/runtime-service";

export type RuntimeTarget = "web" | "desktop";

export type Capability =
  | "chat"
  | "attachments"
  | "filesystem"
  | "terminal"
  | "git"
  | "localMcp"
  | "browserAutomation"
  | "computerUse"
  | "backgroundTasks";

export interface AgentRunContext {
  id: string;
  snapshots: SnapshotResult[];
  fileReferences: FileContextReference[];
  /** UI mode that started the run (plan runs offer Execute Plan). */
  startedMode?: InteractionMode;
}

export interface SubagentRequest {
  role: "explorer" | "worker";
  description: string;
  prompt: string;
  isolation?: "worktree";
  allowedTools?: string[];
  maxIterations?: number;
}

export interface SubagentResult {
  status: "completed" | "failed" | "cancelled" | "blocked";
  summary: string;
  artifacts?: string[];
}

export type SubagentRunnerPort = (
  request: SubagentRequest,
  runtime: EvirRuntime,
  signal?: AbortSignal,
) => Promise<SubagentResult>;

export interface EvirRuntime {
  target: RuntimeTarget;
  capabilities: ReadonlySet<Capability>;
  has(capability: Capability): boolean;
  /**
   * Evaluation / test harnesses only: approves every tool call that would
   * otherwise stop for an approval (including L4). Never set on a user-facing
   * runtime — the product must keep its approval gate.
   */
  autoApproveTools?: boolean;
  getWorkspaceRoot?: () => string | null;
  selectWorkspaceDirectory?: () => Promise<string | null>;
  saveTextFile?: (contents: string, suggestedName: string) => Promise<string | null>;
  mode?: InteractionMode;
  /** Captured per-run; drives workspace/auto-approve policy for this run. */
  permissionContext?: PermissionContext | null;
  /** Identifies the owning conversation/run for scoped command cancellation. */
  commandScopeId?: string;
  storage?: DesktopStorageAdapter;
  structuredStorage?: StoragePort;
  toolRegistry?: ToolRegistry;
  toolExecutor?: ToolExecutor;
  componentRuntime?: ComponentRuntimePort;
  harnessMiddlewareRegistry?: HarnessMiddlewareRegistryPort;
  workflowRegistry?: WorkflowRegistryPort;
  getMcpRuntime?: () => Promise<McpRuntimePort>;
  agentRun?: AgentRunContext;
  /** Subagent recursion guard: 0 = top-level agent, 1+ = child subagent. */
  agentDepth?: number;
  /** Runtime-injected runner for on-demand subagent delegation. */
  subagentRunner?: SubagentRunnerPort;
}
