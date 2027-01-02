import { z } from "zod";
import { MAX_IDLE_TIMEOUT_SECONDS, MIN_IDLE_TIMEOUT_SECONDS } from "./idle-timeout";
import type { UsageTotals } from "./usage";

export const reasoningEffortSchema = z.enum(["off", "low", "medium", "high"]);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

/**
 * A saved model profile. The extension keeps several (e.g. "fast", "deep", "local") and
 * switches between them from the toolbar; `reasoningEffort` / `temperature` are optional
 * per-request controls mapped to each protocol.
 */
export const providerProfileSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(40),
  protocolId: z.enum([
    "openai-chat-completions",
    "openai-compatible-chat",
    "openai-responses",
    "anthropic-messages",
    "gemini-generate-content",
    "ollama-native",
  ]),
  baseUrl: z.string().url(),
  modelId: z.string().trim().min(1).max(200),
  toolCalling: z.boolean(),
  reasoningEffort: reasoningEffortSchema.default("off"),
  temperature: z.number().min(0).max(2).optional(),
  /** Max wait between two streamed events; absent = DEFAULT_IDLE_TIMEOUT_SECONDS. */
  idleTimeoutSeconds: z
    .number()
    .int()
    .min(MIN_IDLE_TIMEOUT_SECONDS)
    .max(MAX_IDLE_TIMEOUT_SECONDS)
    .optional(),
});

export type ProviderProfile = z.infer<typeof providerProfileSchema>;

/** Legacy alias used across the extension. */
export type ProviderConfig = ProviderProfile;
export const providerConfigSchema = providerProfileSchema;

declare global {
  interface Window {
    __evirQaTap?: boolean;
  }
}

export type PermissionLevel = "ask-each" | "auto-write" | "read-only";

export type ConversationMode = "ask" | "plan" | "agent";

export interface ConversationMessage {
  id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  createdAt: number;
  toolCallId?: string | undefined;
  name?: string | undefined;
}

/** Shape submitted by the settings dialog (no id yet when creating). */
export const providerDraftSchema = providerProfileSchema.omit({ id: true }).extend({
  id: z.string().min(1).max(64).optional(),
});
export type ProviderDraft = z.infer<typeof providerDraftSchema>;
/** Input shape (reasoningEffort still optional before defaults apply). */
export type ProviderDraftInput = z.input<typeof providerDraftSchema>;

const configureMessageSchema = z.object({
  type: z.literal("configure"),
  config: providerDraftSchema,
  apiKey: z.string().max(4096),
  /** "Save as new": the profile the form was copied from; a blank key keeps that profile's key. */
  keyFrom: z.string().min(1).max(64).optional(),
});

export const webviewMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  configureMessageSchema,
  z.object({
    type: z.literal("test-provider"),
    config: providerDraftSchema,
    apiKey: z.string().max(4096),
  }),
  z.object({
    type: z.literal("send"),
    text: z.string().trim().min(1).max(100_000),
    mode: z.enum(["ask", "plan", "agent"]),
  }),
  z.object({ type: z.literal("stop") }),
  z.object({ type: z.literal("new-conversation") }),
  z.object({ type: z.literal("approve"), requestId: z.string().uuid() }),
  z.object({ type: z.literal("deny"), requestId: z.string().uuid() }),
  z.object({ type: z.literal("select-profile"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("delete-profile"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("reset-profiles") }),
  z.object({ type: z.literal("edit-profile"), id: z.string().min(1).max(64) }),
  z.object({
    type: z.literal("update-setting"),
    key: z.enum([
      "evir.defaultMode",
      "evir.language",
      "evir.sendKey",
      "evir.agent.maxSteps",
      "evir.agent.showActivity",
      "evir.autoApprove.edits",
      "evir.autoApprove.safeCommands",
      "evir.autoApprove.allCommands",
      "evir.rules",
    ]),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  z.object({
    type: z.literal("feedback"),
    requestId: z.string().uuid().optional(),
    title: z.string().min(1).max(120),
    body: z.string().max(10_000),
    includeDiagnostics: z.boolean(),
  }),
  z.object({ type: z.literal("feedback-token"), token: z.string().max(4096) }),
  z.object({ type: z.literal("select-session"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("new-session") }),
  z.object({
    type: z.literal("rename-session"),
    id: z.string().min(1).max(64),
    title: z.string().trim().max(120),
  }),
  z.object({ type: z.literal("delete-session"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("export-session"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("reset-usage") }),
  /** Permission level for the active conversation: "ask-each" (default), "auto-write" (files yes, commands still ask), "read-only". */
  z.object({
    type: z.literal("set-permission"),
    level: z.enum(["ask-each", "auto-write", "read-only"]),
  }),
  z.object({ type: z.literal("attach") }),
  z.object({ type: z.literal("open-link"), url: z.string().url() }),
  z.object({ type: z.literal("set-mode"), mode: z.enum(["ask", "plan", "agent"]) }),
  /** `/help` in the composer: the host lists the slash commands in an information message. */
  z.object({ type: z.literal("show-slash-help") }),
  z.object({ type: z.literal("skill-toggle"), id: z.string(), enabled: z.boolean() }),
  z.object({
    type: z.literal("mcp-save"),
    servers: z.array(
      z.object({
        id: z.string(),
        name: z.string().min(1),
        transport: z.enum(["stdio", "streamable-http"]),
        command: z.string().optional(),
        args: z.array(z.string()).optional(),
        cwd: z.string().optional(),
        env: z.record(z.string(), z.string()).optional(),
        url: z.string().optional(),
        headers: z.record(z.string(), z.string()).optional(),
        enabled: z.boolean(),
      }),
    ),
  }),
  z.object({ type: z.literal("mcp-connect"), id: z.string() }),
  z.object({ type: z.literal("mcp-disconnect"), id: z.string() }),
]);

export type WebviewMessage = z.infer<typeof webviewMessageSchema>;

export type HostMessage =
  | {
      type: "state";
      configured: boolean;
      config?: ProviderProfile;
      profiles: Array<{ id: string; name: string; modelId: string; protocolId: string }>;
      activeProfileId?: string | undefined;
      hasApiKey: boolean;
      messages: ConversationMessage[];
      sessions: Array<{
        id: string;
        title: string;
        updatedAt: number;
        mode?: ConversationMode;
        profileId?: string;
        /** Provider-reported tokens of this conversation (absent until a call reported usage). */
        usage?: UsageTotals;
      }>;
      activeSessionId?: string | undefined;
      activeTitle: string;
      permission: PermissionLevel;
      running: boolean;
      /** Extension version (About tab). */
      version: string;
      workspaceName?: string;
      workspaceTrusted: boolean;
      workspaceLocal: boolean;
      mode: ConversationMode;
      /** Always sent (postMessage drops undefined, so an absent field would keep stale counts). */
      usage: { session: UsageTotals; total: UsageTotals };
      settings: {
        language: "auto" | "en" | "zh";
        sendKey: "mod+enter" | "enter";
        maxSteps: number;
        showActivity: boolean;
        /** Mirrors evir.autoApprove.* (see auto-approve.ts). */
        autoApprove: { edits: boolean; safeCommands: boolean; allCommands: boolean };
        /** `evir.rules` (global standing instructions). */
        rules: string;
        defaultMode: ConversationMode;
      };
      /** MCP servers configured for the extension (see mcp-manager.ts) and their connection state. */
      mcpServers: Array<{
        id: string;
        name: string;
        transport: "stdio" | "streamable-http";
        command?: string | undefined;
        args?: string[] | undefined;
        cwd?: string | undefined;
        env?: Record<string, string> | undefined;
        url?: string | undefined;
        headers?: Record<string, string> | undefined;
        enabled: boolean;
      }>;
      mcpStatus: Array<{
        id: string;
        state: string;
        toolCount: number;
        error?: string | undefined;
      }>;
      /** Available skills (builtin / project / user) and whether each is enabled. */
      skills: Array<{
        id: string;
        name: string;
        description: string;
        source: string;
        enabled: boolean;
      }>;
      loadError?: string | undefined;
    }
  | { type: "insert-text"; text: string; attachment?: { label: string; text: string } | undefined }
  | { type: "focus" }
  | { type: "stream-start"; messageId: string; sessionId?: string | undefined }
  | { type: "stream-delta"; messageId: string; content: string; sessionId?: string | undefined }
  | {
      type: "stream-end";
      messageId: string;
      status: "complete" | "stopped" | "error" | "incomplete";
      sessionId?: string | undefined;
    }
  | {
      /** VS-1 activity timeline row (tool / risk / approval / verification). */
      type: "activity";
      event:
        | "tool-started"
        | "approval-waiting"
        | "approval-resolved"
        | "tool-completed"
        | "tool-failed"
        | "subagent-started"
        | "subagent-completed"
        | "verification";
      /** Label of a sub-agent delegation (subagent-* events). */
      label?: string | undefined;
      seq: number;
      tool?: string;
      risk?: "read" | "write" | "execute";
      approved?: boolean;
      reason?: string;
    }
  | {
      type: "approval";
      requestId: string;
      title: string;
      detail: string;
      risk: "write" | "execute";
    }
  | {
      type: "notice";
      level: "info" | "warning" | "error";
      message: string;
      code?: "configured" | undefined;
    }
  | { type: "open-config"; editId?: string | undefined; profile?: ProviderConfig | undefined }
  | { type: "open-settings" }
  | { type: "feedback-done"; requestId: string }
  | { type: "feedback-token"; hasToken: boolean };
