import type { McpServerConfig } from "../mcp/types";

/** 1:1 Claude Code & Codex installation scopes (precedence: managed > local > project > user). */
export type PluginScope = "managed" | "local" | "project" | "user";

export type PluginFormat = "claude-plugin" | "codex-plugin" | "evir-v1";

export type PluginPermission =
  "slash-commands" | "skills" | "settings" | "hooks" | "mcp" | "agents" | "lsp" | "rules";

export const ALL_PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  "slash-commands",
  "skills",
  "settings",
  "hooks",
  "mcp",
  "agents",
  "lsp",
  "rules",
] as const;

/** All 12 Claude Code & Codex lifecycle hook events. */
export const HOOK_LIFECYCLE_EVENTS = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "Stop",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "Notification",
] as const;

export type HookLifecycleEvent = (typeof HOOK_LIFECYCLE_EVENTS)[number];

export type PluginSettingValue = boolean | string | number;

export interface PluginCommandSpec {
  /** Local command name without leading slash, e.g. "audit". */
  id: string;
  /** Optional display name (defaults to id). */
  name?: string;
  /** Owning plugin id (or "workspace"). */
  pluginId?: string;
  /** Collision-safe namespaced id, e.g. "code-kit:audit". */
  namespacedId: string;
  description: string;
  argumentHint?: string;
  allowedTools?: string[];
  model?: string;
  promptTemplate: string;
  sourcePath?: string;
}

export interface PluginAgentSpec {
  id: string;
  pluginId?: string;
  namespacedId: string;
  name: string;
  description: string;
  tools?: string[];
  disallowedTools?: string[];
  model?: string;
  reasoningEffort?: "low" | "medium" | "high";
  permissionMode?: "ask" | "workspace" | "full";
  readOnly?: boolean;
  isolation?: "shared" | "worktree";
  skills?: string[];
  maxTurns?: number;
  instructions: string;
  prompt?: string;
  sourcePath?: string;
}

export interface PluginHookHandler {
  type: "command" | "http" | "prompt";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  prompt?: string;
  timeoutMs?: number;
}

export interface PluginHookRule {
  event: HookLifecycleEvent;
  matcher?: string;
  handlers: PluginHookHandler[];
}

export interface PluginSkillSpec {
  id: string;
  name: string;
  description: string;
  content: string;
  riskLevel?: "low" | "medium" | "high";
  /** Relative paths inside the plugin/skill cache dir (e.g. scripts/check.sh). */
  assets?: string[];
  skillDirRel?: string;
}

export interface PluginLspServerSpec {
  id: string;
  name?: string;
  command: string;
  args: string[];
  extensionToLanguage: Record<string, string>;
  languages?: string[];
  env?: Record<string, string>;
}

export interface PluginConnectorSpec {
  id: string;
  name: string;
  description: string;
  endpoint: string;
  authType: "oauth2" | "api-key" | "none";
  scopes?: string[];
}

export interface PluginPermissionPolicy {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

export interface PluginMcpBundleEntry {
  id: string;
  config: McpServerConfig;
}

export interface PluginInterpolationContext {
  pluginRoot: string;
  pluginDataDir: string;
  userConfig?: Record<string, PluginSettingValue>;
  args?: string;
  positionalArgs?: string[];
}

export interface MarketplacePluginEntry {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  repository?: string;
  localPath?: string;
  gitRef?: string;
  subdir?: string;
  category?: string;
  tags?: string[];
  permissions: PluginPermission[];
  sourceMarketplace: string;
}

export interface MarketplaceCatalog {
  id: string;
  name: string;
  source: string;
  format: "claude-marketplace" | "codex-marketplace" | "generic";
  updatedAt: number;
  plugins: MarketplacePluginEntry[];
}

export interface HookExecutionAuditEntry {
  id: string;
  timestamp: number;
  pluginId: string;
  event: HookLifecycleEvent;
  handlerType: PluginHookHandler["type"];
  decision: HookDecisionKind;
  durationMs: number;
  summary: string;
}

export type HookDecisionKind = "allow" | "deny" | "ask" | "continue" | "error";

export interface HookDecision {
  blocked: boolean;
  decision: HookDecisionKind;
  reason?: string;
  additionalContext?: string;
  systemMessage?: string;
  continueExecution?: boolean;
  updatedInput?: Record<string, unknown>;
  matchedRules: number;
}
