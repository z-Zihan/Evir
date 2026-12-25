import * as vscode from "vscode";
import { parseAutoApprove } from "./auto-approve";
import type { ConversationStore } from "./conversation-store";
import type { McpManager } from "./mcp-manager";
import type { ProviderStore } from "./provider-store";
import type { SkillStore } from "./skills";
import type { ConversationMode, HostMessage, WebviewMessage } from "./types";
import type { UsageStore } from "./usage-store";
import { settingValue } from "./view-message-input";

type State = Extract<HostMessage, { type: "state" }>;

export interface ViewStores {
  providerStore: ProviderStore;
  conversationStore: ConversationStore;
  usage: UsageStore;
  skills: SkillStore;
  mcp: McpManager;
}

/** All commands use the same delivery path for the sidebar and the editor panel. */
export interface ViewOutput {
  readonly post: (message: HostMessage) => Thenable<boolean>;
  readonly sendState: (mode?: ConversationMode) => Promise<void>;
  readonly notice: (
    level: "info" | "warning" | "error",
    message: string,
    code?: "configured",
  ) => Thenable<boolean>;
}

export function extensionVersion(): string {
  const ext = vscode.extensions.getExtension("zZihan.evir");
  return (ext?.packageJSON as { version?: string } | undefined)?.version ?? "unknown";
}

/** The active conversation takes precedence over the draft and the workspace default. */
function currentMode(conversationStore: ConversationStore): ConversationMode {
  const session = conversationStore.active();
  if (session?.mode) return session.mode;
  const pending = conversationStore.pendingMode();
  if (pending) return pending;
  return vscode.workspace.getConfiguration("evir").get<ConversationMode>("defaultMode", "agent");
}

export function readSettings(): State["settings"] {
  const c = vscode.workspace.getConfiguration("evir");
  const language = c.get<string>("language", "auto");
  const sendKey = c.get<string>("sendKey", "enter");
  const mode = c.get<string>("defaultMode", "agent");
  return {
    language: language === "en" || language === "zh" ? language : "auto",
    sendKey: sendKey === "mod+enter" ? "mod+enter" : "enter",
    maxSteps: Math.min(50, Math.max(1, Number(c.get<number>("agent.maxSteps", 10)) || 10)),
    showActivity: c.get<boolean>("agent.showActivity", true),
    rules: c.get<string>("rules", ""),
    autoApprove: parseAutoApprove({
      edits: c.get<boolean>("autoApprove.edits", false),
      safeCommands: c.get<boolean>("autoApprove.safeCommands", false),
      allCommands: c.get<boolean>("autoApprove.allCommands", false),
    }),
    defaultMode: mode === "ask" || mode === "plan" ? mode : "agent",
  };
}

export async function updateSetting(
  message: Extract<WebviewMessage, { type: "update-setting" }>,
  output: ViewOutput,
): Promise<void> {
  const value = settingValue(message);
  await vscode.workspace
    .getConfiguration("evir")
    .update(message.key.replace(/^evir\./, ""), value, vscode.ConfigurationTarget.Global);
  await output.sendState();
}

function sessionState({
  conversationStore,
  usage,
}: ViewStores): Pick<State, "sessions" | "activeSessionId" | "activeTitle" | "permission"> {
  return {
    sessions: conversationStore.list().map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      ...(s.mode ? { mode: s.mode } : {}),
      ...(s.profileId ? { profileId: s.profileId } : {}),
      ...(usage.session(s.id).calls > 0 ? { usage: usage.session(s.id) } : {}),
    })),
    activeSessionId: conversationStore.active()?.id,
    activeTitle: conversationStore.active()?.title ?? "",
    permission:
      conversationStore.active()?.permission ?? conversationStore.pendingPermission() ?? "ask-each",
  };
}

function mcpState(mcp: McpManager) {
  return {
    mcpServers: mcp.list().map((s) => ({
      id: s.id,
      name: s.name,
      transport: s.transport,
      command: s.command,
      args: s.args,
      cwd: s.cwd,
      env: s.env,
      url: s.url,
      headers: s.headers,
      enabled: s.enabled,
    })),
    mcpStatus: mcp.status(),
  };
}

export async function sendViewState(
  stores: ViewStores,
  post: ViewOutput["post"],
  isRunning: () => boolean,
  mode?: ConversationMode,
): Promise<void> {
  const { providerStore, conversationStore, usage, skills, mcp } = stores;
  await providerStore.whenReady();
  const config = providerStore.getConfig();
  const apiKey = await providerStore.getApiKey();
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  const configured = Boolean(config && (apiKey || config.protocolId === "ollama-native"));
  const defaultMode = currentMode(conversationStore);
  await post({
    type: "state",
    configured,
    ...(config ? { config } : {}),
    profiles: providerStore
      .list()
      .map((p) => ({ id: p.id, name: p.name, modelId: p.modelId, protocolId: p.protocolId })),
    activeProfileId: providerStore.activeProfileId,
    hasApiKey: Boolean(apiKey),
    ...sessionState(stores),
    settings: readSettings(),
    skills: (await skills.list()).map((s) => ({
      id: s.manifest.id,
      name: s.manifest.name,
      description: s.manifest.description,
      source: s.source,
      enabled: s.enabled,
    })),
    ...mcpState(mcp),
    ...(providerStore.getLoadError() ? { loadError: providerStore.getLoadError() } : {}),
    messages: [...(conversationStore.active()?.messages ?? [])],
    running: isRunning(),
    version: extensionVersion(),
    ...(workspaceFolder ? { workspaceName: workspaceFolder.name } : {}),
    workspaceTrusted: vscode.workspace.isTrusted,
    workspaceLocal: Boolean(
      vscode.workspace.workspaceFolders?.every((folder) => folder.uri.scheme === "file"),
    ),
    mode: mode ?? defaultMode,
    usage: {
      session: usage.session(conversationStore.active()?.id),
      total: usage.total(),
    },
  });
}
