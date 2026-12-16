import * as path from "node:path";
import * as vscode from "vscode";
import { AgentRunner, type AgentResult, type ApprovalRequest } from "./agent-runner";
import { ChangeTracker } from "./change-tracker";
import { ConversationStore } from "./conversation-store";
import { resolveLanguage, setLanguageResolver, strings } from "./localization";
import {
  buildIssueBody,
  buildIssueUrl,
  createIssue,
  diagnosticsMarkdown,
  issueUrlOf,
} from "./feedback";
import { ProviderClient } from "./provider-client";
import { ProviderStore } from "./provider-store";
import type { ConversationMode, HostMessage, ProviderConfig, ProviderDraft } from "./types";
import { webviewMessageSchema } from "./types";
import { displayReference, formatSelectionReference } from "./composer-reference";
import { webviewHtml } from "./webview-html";
import { createSharedToolRuntime } from "./shared-tools";
import { parseAutoApprove, type AutoApprovePolicy } from "./auto-approve";
import { loadRules } from "./rules";
import { McpManager, type McpServerEntry } from "./mcp-manager";
import { conversationToMarkdown, markdownFileName } from "./markdown-export";
import { SkillStore } from "./skills";
import { formatSlashHelp } from "./slash-commands";
import { UsageStore } from "./usage-store";
import type { TokenBreakdown } from "../../../src/core/usage/types";

const CONSENT_KEY = "evir.agentConsent";

/** Identifies the workspace folder + model endpoint a consent was given for. */
function agentConsentKey(config: ProviderConfig): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;
  return `${folder.uri.toString()}|${config.baseUrl}`;
}

/** Display reference the Agent tools can resolve (see composer-reference.ts). */
function resourceReference(resource: vscode.Uri): string {
  return displayReference(resource.scheme, resource.toString(), () =>
    vscode.workspace.asRelativePath(resource, true),
  );
}

const FEEDBACK_REPO = "z-Zihan/Evir";
const FEEDBACK_LABELS = ["feedback"];
const SECRET_FEEDBACK_TOKEN = "evir.feedback.githubToken";

export class EvirViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = "evir.chatView";
  private readonly providerStore: ProviderStore;
  private readonly conversationStore: ConversationStore;
  private readonly providerClient = new ProviderClient();
  private readonly changes: ChangeTracker;
  private readonly mcp: McpManager;
  private readonly skills: SkillStore;
  private readonly usage: UsageStore;
  /** Tools + storage of the most recent agent run (diff / rollback read its snapshots). */
  private lastSharedRuntime: ReturnType<typeof createSharedToolRuntime> | undefined;
  private readonly agentRunner: AgentRunner;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly approvals = new Map<string, (approved: boolean) => void>();
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private controller: AbortController | undefined;
  private usageWrites: Promise<void> = Promise.resolve();

  constructor(private readonly context: vscode.ExtensionContext) {
    setLanguageResolver(() => this.language());
    this.providerStore = new ProviderStore(context);
    this.conversationStore = new ConversationStore(context);
    this.changes = new ChangeTracker(context);
    this.usage = new UsageStore(context);
    this.mcp = new McpManager(context);
    const unsubscribeMcp = this.mcp.onChange(() => void this.sendState());
    this.disposables.push({ dispose: unsubscribeMcp });
    this.skills = new SkillStore(
      context,
      path.join(context.extensionPath, "dist", "skills", "builtin"),
    );
    const unsubscribeSkills = this.skills.onChange(() => void this.sendState());
    void this.skills.reload();
    this.disposables.push(
      { dispose: unsubscribeSkills },
      vscode.workspace.onDidChangeWorkspaceFolders(
        () => void this.skills.reload().then(() => this.sendState()),
      ),
    );
    // Tools come from the shared Evir tool set per run (see createSharedToolRuntime), so the
    // runner has no static WorkspaceTools here.
    this.agentRunner = new AgentRunner(this.providerClient, { list: () => [] });
    this.disposables.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => void this.sendState()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.sendState()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("evir.language")) this.relocalize();
        if (
          event.affectsConfiguration("evir.defaultMode") ||
          event.affectsConfiguration("evir.autoApprove") ||
          event.affectsConfiguration("evir.rules") ||
          event.affectsConfiguration("evir.sendKey") ||
          event.affectsConfiguration("evir.agent")
        ) {
          void this.sendState();
        }
      }),
    );
  }

  /** `evir.language`: "auto" follows the VS Code display language; "en" / "zh" force one. */
  private language() {
    const setting = vscode.workspace.getConfiguration("evir").get<string>("language", "auto");
    return resolveLanguage(setting, vscode.env.language);
  }

  /** Re-renders every attached webview with the new catalog; each webview re-requests its state on load. */
  private relocalize(): void {
    for (const webview of [this.view?.webview, this.panel?.webview]) {
      if (webview)
        void webviewHtml(webview, strings()).then((html) => {
          if (webview) webview.html = html;
        });
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true };
    this.attach(view.webview);
    this.disposables.push(
      view.onDidDispose(() => {
        if (this.view === view) {
          this.view = undefined;
          this.stop();
        }
      }),
    );
  }

  /** Resolves once a webview has posted `ready`; recreated whenever no webview is attached. */
  private ready: Promise<void> = new Promise(() => undefined);
  private markReady: () => void = () => undefined;

  /** Wires one webview (sidebar view or editor panel) to the shared message handler. */
  private attach(webview: vscode.Webview): void {
    void webviewHtml(webview, strings()).then((html) => {
      webview.html = html;
    });
    // A freshly attached webview has not posted `ready` yet; arm a new promise for it.
    this.resetReady();
    this.disposables.push(
      webview.onDidReceiveMessage((raw: unknown) => void this.handleMessage(raw)),
    );
  }

  async reveal(): Promise<void> {
    await vscode.commands.executeCommand("workbench.view.extension.evir");
  }

  /**
   * "Add to Evir" from the editor / explorer context menus (what Codex, Claude Code
   * and Continue all ship): puts a file or selection reference into the composer —
   * never sends it — so the user can add the question and decide.
   */
  async addSelectionToChat(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const reference = resourceReference(editor.document.uri);
    await this.insertText(
      editor.selection.isEmpty
        ? `@${reference}\n`
        : formatSelectionReference(
            reference,
            editor.selection.start.line + 1,
            editor.document.getText(editor.selection),
          ),
    );
  }

  /** Composer "+" button: pick workspace files and reference them (Agent reads them on demand). */
  private async attachFiles(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
      await this.notice("warning", strings().noWorkspace);
      return;
    }
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: true,
      openLabel: strings().attachFile,
      ...(folders[0] ? { defaultUri: folders[0].uri } : {}),
      filters: {
        Text: [
          "ts",
          "tsx",
          "js",
          "jsx",
          "mjs",
          "json",
          "md",
          "py",
          "rs",
          "go",
          "java",
          "kt",
          "rb",
          "css",
          "scss",
          "html",
          "yaml",
          "yml",
          "toml",
          "txt",
        ],
      },
    });
    if (!picked?.length) return;
    for (const uri of picked)
      await this.attachReference({
        label: resourceReference(uri),
        text: `@${resourceReference(uri)}\n`,
      });
  }

  /** Explorer / editor title bar: the file itself (Agent reads it on demand). */
  async addFileToChat(resource?: vscode.Uri): Promise<void> {
    const target = resource ?? vscode.window.activeTextEditor?.document.uri;
    if (!target) return;
    await this.attachReference({
      label: resourceReference(target),
      text: `@${resourceReference(target)}\n`,
    });
  }

  /** A file reference shown as a removable chip in the composer rather than pasted text. */
  private async attachReference(attachment: { label: string; text: string }): Promise<void> {
    await this.reveal();
    await this.whenWebviewReady();
    await this.post({ type: "insert-text", text: "", attachment });
  }

  /** Keyboard shortcut target: open the view and put the cursor in the composer. */
  async focusComposer(): Promise<void> {
    await this.reveal();
    await this.whenWebviewReady();
    await this.post({ type: "focus" });
  }

  /** Appends text to the composer (both views) without sending; waits for a webview to be listening. */
  private async insertText(text: string): Promise<void> {
    await this.reveal();
    await this.whenWebviewReady();
    await this.post({ type: "insert-text", text });
  }

  /**
   * Resolves once a webview has loaded its script. `reveal()` only asks VS Code to show the
   * view; the webview's `postMessage` returns false until it is ready, which silently dropped
   * the first "Add to Chat" when the view had not been opened yet.
   */
  private async whenWebviewReady(): Promise<void> {
    if (this.view || this.panel) {
      await Promise.race([this.ready, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      return;
    }
    // No webview yet: reveal() creates it on the next tick; wait for its `ready` (bounded).
    await Promise.race([this.ready, new Promise((resolve) => setTimeout(resolve, 5_000))]);
  }

  private resetReady(): void {
    this.ready = new Promise((resolve) => {
      this.markReady = resolve;
    });
  }

  /** Same view, but in an editor tab (shares state, conversation and approvals with the sidebar). */
  openInEditor(): void {
    if (this.panel) {
      this.panel.reveal(this.panel.viewColumn, false);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      EvirViewProvider.viewId,
      "Evir",
      { viewColumn: vscode.ViewColumn.Active },
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel = panel;
    this.attach(panel.webview);
    this.disposables.push(
      panel.onDidDispose(() => {
        if (this.panel === panel) this.panel = undefined;
      }),
    );
  }

  /** VS Code's built-in picker: move the Evir view to the Side Bar, Secondary Side Bar or Panel. */
  moveView(): Thenable<unknown> {
    return vscode.commands.executeCommand("workbench.action.moveView", EvirViewProvider.viewId);
  }

  async openConfiguration(editId?: string): Promise<void> {
    await this.reveal();
    await this.post({ type: "open-config", ...(editId ? { editId } : {}) });
  }

  async openSettings(): Promise<void> {
    await this.reveal();
    await this.post({ type: "open-settings" });
  }

  /** QuickPick to switch the active model profile from the command palette. */
  async selectProfile(): Promise<void> {
    await this.providerStore.whenReady();
    const profiles = this.providerStore.list();
    if (!profiles.length) {
      await this.openConfiguration();
      return;
    }
    const text = strings();
    const picked = await vscode.window.showQuickPick(
      [
        ...profiles.map((p) => ({
          label: `${p.id === this.providerStore.activeProfileId ? "$(check) " : ""}${p.name}`,
          description: `${p.modelId} · ${p.protocolId}${p.reasoningEffort !== "off" ? ` · ${text.reasoning}: ${p.reasoningEffort}` : ""}`,
          id: p.id,
        })),
        { label: "$(add) " + text.manageModels, id: "" },
      ],
      { title: text.selectModel, matchOnDescription: true },
    );
    if (!picked) return;
    if (!picked.id) {
      await this.openConfiguration();
      return;
    }
    await this.providerStore.selectProfile(picked.id);
    await this.sendState();
  }

  // ---------- feedback ----------

  async setFeedbackToken(token: string): Promise<void> {
    if (token) await this.context.secrets.store(SECRET_FEEDBACK_TOKEN, token);
    else await this.context.secrets.delete(SECRET_FEEDBACK_TOKEN);
    await this.post({ type: "feedback-token", hasToken: !!token });
  }

  private feedbackDiagnostics(include: boolean): string | undefined {
    if (!include) return undefined;
    return diagnosticsMarkdown({
      extensionVersion: this.extensionVersion(),
      vscodeVersion: vscode.version,
      os:
        process.platform === "darwin"
          ? "macOS"
          : process.platform === "win32"
            ? "Windows"
            : "Linux",
      arch: process.arch,
      locale: vscode.env.language,
      profiles: this.providerStore.list().length,
      protocols: [...new Set(this.providerStore.list().map((p) => p.protocolId))],
      settings: this.readSettings(),
    });
  }

  async submitFeedback(title: string, feedback: string, includeDiag: boolean): Promise<void> {
    const text = strings();
    const cleanTitle = title.trim().slice(0, 120);
    if (!cleanTitle) {
      await this.notice("warning", text.feedbackTitleRequired);
      return;
    }
    const body = buildIssueBody(feedback, this.feedbackDiagnostics(includeDiag));
    const token = await this.context.secrets.get(SECRET_FEEDBACK_TOKEN);
    if (!token) {
      await vscode.env.clipboard.writeText(body);
      await vscode.env.openExternal(
        vscode.Uri.parse(buildIssueUrl(FEEDBACK_REPO, cleanTitle, body, FEEDBACK_LABELS)),
      );
      await this.notice("info", text.feedbackOpened);
      return;
    }
    await this.notice("info", text.feedbackSending);
    try {
      const issue = await createIssue(FEEDBACK_REPO, cleanTitle, body, FEEDBACK_LABELS, token);
      const action = await vscode.window.showInformationMessage(
        `${text.feedbackCreated} #${issue.number}`,
        text.openIssue,
      );
      if (action === text.openIssue)
        await vscode.env.openExternal(vscode.Uri.parse(issueUrlOf(FEEDBACK_REPO, issue.number)));
    } catch (error) {
      await this.notice(
        "error",
        `${text.feedbackFailed}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Starts a new conversation; the previous one stays in history. */
  async newConversation(): Promise<void> {
    this.stop();
    // Draft only: the conversation is created when the first message is sent, so an
    // unused "new" never becomes an empty entry in the list.
    await this.conversationStore.startDraft();
    await this.sendState();
  }

  private extensionVersion(): string {
    const ext = vscode.extensions.getExtension("zZihan.evir");
    return (ext?.packageJSON as { version?: string } | undefined)?.version ?? "unknown";
  }

  private currentMode(): ConversationMode {
    const session = this.conversationStore.active();
    if (session?.mode) return session.mode;
    const pending = this.conversationStore.pendingMode();
    if (pending) return pending;
    return vscode.workspace.getConfiguration("evir").get<ConversationMode>("defaultMode", "agent");
  }

  async selectSession(id: string): Promise<void> {
    if (id === this.conversationStore.active()?.id) return;
    this.stop();
    await this.conversationStore.select(id);
    await this.restoreActiveProfile();
    await this.sendState();
  }

  /** Applies the model profile saved with the active conversation (legacy conversations without one keep the current selection). */
  private async restoreActiveProfile(): Promise<void> {
    const profileId = this.conversationStore.active()?.profileId;
    if (
      profileId &&
      this.providerStore.get(profileId) &&
      profileId !== this.providerStore.activeProfileId
    ) {
      await this.providerStore.selectProfile(profileId);
    }
  }

  async renameSession(id?: string, title?: string): Promise<void> {
    const session = id ? this.conversationStore.get(id) : this.conversationStore.active();
    if (!session) return;
    const next =
      title ??
      (await vscode.window.showInputBox({
        title: strings().renameConversation,
        value: session.title,
        prompt: strings().conversationTitlePlaceholder,
      }));
    if (next === undefined) return;
    await this.conversationStore.rename(session.id, next);
    await this.sendState();
  }

  async deleteSession(id?: string): Promise<void> {
    const session = id ? this.conversationStore.get(id) : this.conversationStore.active();
    if (!session) return;
    const text = strings();
    const confirmed = await vscode.window.showWarningMessage(
      text.confirmDelete,
      { modal: true },
      text.deleteConversation,
    );
    if (confirmed !== text.deleteConversation) return;
    if (session.id === this.conversationStore.active()?.id) this.stop();
    await this.conversationStore.delete(session.id);
    await this.usage.forget(session.id);
    // No record is created here: with nothing left, the view is a fresh draft.
    await this.restoreActiveProfile();
    await this.sendState();
  }

  /**
   * Exports a conversation (the active one when no id is given) as a Markdown file the user
   * picks via the save dialog. The file is written locally only; nothing leaves the machine.
   */
  async exportSession(id?: string): Promise<void> {
    const text = strings();
    const session = id ? this.conversationStore.get(id) : this.conversationStore.active();
    if (!session || session.messages.length === 0) {
      void vscode.window.showInformationMessage(text.exportNothing);
      return;
    }
    const profile = session.profileId ? this.providerStore.get(session.profileId) : undefined;
    const markdown = conversationToMarkdown(session, {
      exportedAt: Date.now(),
      model: profile ? `${profile.name} (${profile.modelId})` : undefined,
    });
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
    const fileName = markdownFileName(session);
    const target = await vscode.window.showSaveDialog({
      title: text.exportConversation,
      saveLabel: text.exportConversation,
      filters: { Markdown: ["md"] },
      ...(folder ? { defaultUri: vscode.Uri.joinPath(folder, fileName) } : {}),
    });
    if (!target) return;
    try {
      await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(markdown));
    } catch (error) {
      void vscode.window.showErrorMessage(
        `${text.exportFailed}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    const open = text.openFile;
    const action = await vscode.window.showInformationMessage(
      text.exportSaved.replace("{path}", target.fsPath || target.toString()),
      open,
    );
    if (action === open) await vscode.window.showTextDocument(target, { preview: true });
  }

  /** `Evir: Reset Usage Statistics`: clears the token counters after a modal confirmation. */
  async resetUsage(): Promise<void> {
    const text = strings();
    const confirmed = await vscode.window.showWarningMessage(
      text.resetUsageConfirm,
      { modal: true },
      text.resetUsage,
    );
    if (confirmed !== text.resetUsage) return;
    await this.usage.reset();
    void vscode.window.showInformationMessage(text.resetUsageDone);
    await this.sendState();
  }

  /**
   * Counts one finished model call toward its conversation (if it still exists) and the
   * all-time total. Writes are chained so calls of one run land in order.
   */
  private recordUsage(sessionId: string | undefined, usage: TokenBreakdown): Promise<void> {
    this.usageWrites = this.usageWrites
      .then(() => {
        const live = this.conversationStore.list().map((session) => session.id);
        const target = sessionId && live.includes(sessionId) ? sessionId : undefined;
        return this.usage.record(usage, target, live);
      })
      .catch(() => undefined);
    return this.usageWrites;
  }

  /** QuickPick over saved conversations. */
  async history(): Promise<void> {
    const text = strings();
    const sessions = this.conversationStore.list();
    if (!sessions.length) {
      await this.newConversation();
      return;
    }
    const picked = await vscode.window.showQuickPick(
      [
        ...sessions.map((s) => ({
          label: `${s.id === this.conversationStore.active()?.id ? "$(check) " : ""}${s.title || text.untitled}`,
          description: new Date(s.updatedAt).toLocaleString(),
          detail: `${s.messages.length} ${text.messageCount}${s.mode ? ` · ${s.mode === "agent" ? text.agent : text.ask}` : ""}${s.profileId ? ` · ${this.providerStore.get(s.profileId)?.name ?? s.profileId}` : ""}`,
          id: s.id,
        })),
        { label: "$(add) " + text.newConversation, id: "" },
      ],
      { title: text.sessionsTitle, matchOnDescription: true, matchOnDetail: true },
    );
    if (!picked) return;
    if (!picked.id) await this.newConversation();
    else await this.selectSession(picked.id);
  }

  stop(): void {
    this.controller?.abort();
    for (const resolve of this.approvals.values()) resolve(false);
    this.approvals.clear();
  }

  showLastDiff(): Promise<void> {
    return this.changes.showDiff();
  }

  revertLastChange(): Promise<void> {
    return this.changes.revert();
  }

  dispose(): void {
    this.stop();
    void this.mcp.dispose();
    this.panel?.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }

  private async handleMessage(raw: unknown): Promise<void> {
    const text = strings();
    const parsed = webviewMessageSchema.safeParse(raw);
    if (!parsed.success) {
      // A missing model ID is the common case (e.g. "Test connection" on an empty form): say so plainly.
      const candidate = raw as { type?: unknown; config?: { modelId?: unknown } } | null;
      const modelId =
        typeof candidate?.config?.modelId === "string" ? candidate.config.modelId.trim() : "";
      if ((candidate?.type === "configure" || candidate?.type === "test-provider") && !modelId) {
        await this.notice("error", text.missingModel);
        return;
      }
      await this.notice("error", text.invalidMessage);
      return;
    }

    try {
      const message = parsed.data;
      if (message.type === "ready") {
        this.markReady();
        await this.sendState();
      }
      if (message.type === "configure") {
        await this.providerStore.whenReady();
        const profile = await this.providerStore.save(message.config, message.apiKey, {
          keyFrom: message.keyFrom,
        });
        await this.providerStore.selectProfile(profile.id);
        // State first, then the notice that closes the dialog: reopening right after a save then
        // reloads the profile just saved, never the previous one.
        await this.sendState();
        await this.notice("info", text.configured, "configured");
      }
      if (message.type === "select-profile") {
        await this.providerStore.whenReady();
        await this.providerStore.selectProfile(message.id);
        await this.sendState();
      }
      if (message.type === "delete-profile") {
        await this.providerStore.whenReady();
        await this.providerStore.deleteProfile(message.id);
        await this.sendState();
      }
      if (message.type === "reset-profiles") {
        await this.providerStore.whenReady();
        await this.providerStore.reset();
        await this.sendState();
      }
      if (message.type === "edit-profile") {
        // The state only lists {id, name, modelId, protocolId}; the form needs the full profile.
        await this.post({
          type: "open-config",
          editId: message.id,
          profile: this.providerStore.get(message.id),
        });
      }
      if (message.type === "update-setting") {
        const value =
          message.key === "evir.agent.maxSteps"
            ? Math.min(50, Math.max(1, Math.round(Number(message.value) || 10)))
            : message.value;
        await vscode.workspace
          .getConfiguration("evir")
          .update(message.key.replace(/^evir\./, ""), value, vscode.ConfigurationTarget.Global);
        await this.sendState();
      }
      if (message.type === "feedback")
        await this.submitFeedback(message.title, message.body, message.includeDiagnostics);
      if (message.type === "feedback-token") await this.setFeedbackToken(message.token);
      if (message.type === "test-provider") {
        await this.testProvider(message.config, message.apiKey);
      }
      if (message.type === "send") await this.send(message.text, message.mode);
      if (message.type === "stop") this.stop();
      if (message.type === "new-conversation") await this.newConversation();
      if (message.type === "new-session") await this.newConversation();
      if (message.type === "select-session") await this.selectSession(message.id);
      if (message.type === "rename-session") await this.renameSession(message.id, message.title);
      if (message.type === "delete-session") await this.deleteSession(message.id);
      if (message.type === "export-session") await this.exportSession(message.id);
      if (message.type === "reset-usage") await this.resetUsage();
      if (message.type === "attach") await this.attachFiles();
      if (message.type === "open-link") {
        // Only http(s) leaves the webview; the schema already rejects other schemes.
        await vscode.env.openExternal(vscode.Uri.parse(message.url));
      }
      if (message.type === "set-permission") {
        await this.conversationStore.setPermission(message.level);
        await this.sendState();
      }
      if (message.type === "skill-toggle") {
        await this.skills.setEnabled(message.id, message.enabled);
      }
      if (message.type === "mcp-save") {
        await this.mcp.save(message.servers as McpServerEntry[]);
      }
      if (message.type === "mcp-connect") {
        await this.mcp.activate(message.id);
      }
      if (message.type === "mcp-disconnect") {
        await this.mcp.disconnect(message.id);
      }
      if (message.type === "set-mode") {
        await this.conversationStore.setMode(message.mode);
        await this.sendState();
      }
      if (message.type === "show-slash-help")
        void vscode.window.showInformationMessage(formatSlashHelp(text));
      if (message.type === "approve" || message.type === "deny") {
        const resolve = this.approvals.get(message.requestId);
        if (resolve) {
          this.approvals.delete(message.requestId);
          resolve(message.type === "approve");
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : text.unexpectedError;
      await this.notice("error", detail);
    }
  }

  private async testProvider(config: ProviderDraft, apiKeyInput: string): Promise<void> {
    const text = strings();
    const savedKey = await this.providerStore.getApiKey(config.id);
    const apiKey =
      apiKeyInput.trim() || savedKey || (config.protocolId === "ollama-native" ? "local" : "");
    if (!apiKey) {
      await this.notice("error", text.missingProvider);
      return;
    }
    await this.notice("info", text.testing);
    const result = await this.providerClient.test(config, apiKey);
    await this.notice(
      result.ok ? "info" : "error",
      result.ok ? text.testPassed : `${text.testFailed}: ${result.error ?? "Unknown error"}`,
    );
  }

  private async send(input: string, mode: ConversationMode): Promise<void> {
    // Take the run lock synchronously, before any await: two views (sidebar + editor tab)
    // or a double click must not both pass the check and start parallel runs.
    if (this.controller) return;
    const controller = new AbortController();
    this.controller = controller;
    const release = async () => {
      if (this.controller === controller) this.controller = undefined;
      await vscode.commands.executeCommand("setContext", "evir.isRunning", false);
    };
    try {
      await this.runTurn(input, mode, controller);
    } finally {
      await release();
      // release() cleared the controller, so this state carries running=false (the settled
      // state pushed inside runTurn still saw the controller and reported running=true).
      await this.sendState();
    }
  }

  private async runTurn(
    input: string,
    mode: ConversationMode,
    controller: AbortController,
  ): Promise<void> {
    const text = strings();
    const credentials = await this.credentials();
    if (!credentials) {
      await this.notice("error", text.missingProvider);
      await this.openConfiguration();
      return;
    }
    if ((mode === "agent" || mode === "plan") && !this.agentAvailable(credentials.config)) {
      if (!this.agentEligible(credentials.config)) {
        await this.notice("warning", text.noWorkspace);
        return;
      }
      if (!(await this.requestAgentConsent(credentials.config))) {
        await this.notice("info", text.agentConsentDeclined);
        return;
      }
    }

    const userMessage = {
      id: crypto.randomUUID(),
      role: "user" as const,
      content: input,
      createdAt: Date.now(),
    };
    const runSession = await this.conversationStore.append(userMessage, {
      mode,
      ...(this.providerStore.activeProfileId
        ? { profileId: this.providerStore.activeProfileId }
        : {}),
    });
    // Snapshot everything this run belongs to. The user may switch conversations or
    // models while the model is answering; the run keeps its own history and credentials.
    const runSessionId = runSession?.id;
    const history = (this.conversationStore.get(runSessionId ?? "")?.messages ?? []).map(
      ({ role, content }) => ({ role, content }),
    );
    await vscode.commands.executeCommand("setContext", "evir.isRunning", true);
    await this.sendState(mode);
    const assistantId = crypto.randomUUID();
    await this.post({
      type: "stream-start",
      messageId: assistantId,
      ...(runSessionId ? { sessionId: runSessionId } : {}),
    });
    let activitySeq = 0;
    const onDelta = (content: string) =>
      void this.post({
        type: "stream-delta",
        messageId: assistantId,
        content,
        ...(runSessionId ? { sessionId: runSessionId } : {}),
      });
    try {
      // The desktop's tool set, running on the VS Code workspace (shared read/write/patch/
      // search/git/snapshot tools + command risk classifier). One runtime per run.
      const runPermission =
        this.conversationStore.get(runSessionId ?? "")?.permission ??
        this.conversationStore.pendingPermission() ??
        "ask-each";
      const shared = createSharedToolRuntime({
        permission: runPermission,
        snapshotsRoot: this.context.globalStorageUri,
        runId: `run-${assistantId}`,
      });
      this.lastSharedRuntime = shared;
      if (mode === "agent") {
        // MCP servers start lazily on the first Agent run that can use tools.
        await this.mcp.activateAll();
      }
      const result =
        mode !== "ask"
          ? await this.agentRunner.run({
              config: credentials.config,
              apiKey: credentials.apiKey,
              history,
              workspaceNames: (vscode.workspace.workspaceFolders ?? []).map(
                (folder) => folder.name,
              ),
              mode,
              autoApprove: this.readSettings().autoApprove,
              rules: await loadRules(),
              ...(SkillStore.instruction(await this.skills.route(input))
                ? { skills: SkillStore.instruction(await this.skills.route(input)) }
                : {}),
              signal: controller.signal,
              onDelta,
              requestApproval: (request) => this.requestApproval(request, controller.signal),
              permission: runPermission,
              tools: [...shared.tools, ...this.mcp.tools()],
              maxSteps: this.readSettings().maxSteps,
              modelOptions: this.modelOptions(credentials.config),
              onUsage: (usage) => void this.recordUsage(runSessionId, usage),
              onEvent: (event) => {
                const seq = (activitySeq += 1);
                if (event.kind === "approval-waiting") {
                  void this.post({
                    type: "activity",
                    event: event.kind,
                    seq,
                    tool: event.tool,
                    risk: event.risk,
                  });
                } else if (event.kind === "approval-resolved") {
                  void this.post({
                    type: "activity",
                    event: event.kind,
                    seq,
                    tool: event.tool,
                    approved: event.approved,
                  });
                } else if (event.kind === "tool-failed") {
                  void this.post({
                    type: "activity",
                    event: event.kind,
                    seq,
                    tool: event.tool,
                    reason: event.reason,
                  });
                } else if (event.kind === "tool-started" || event.kind === "tool-completed") {
                  void this.post({ type: "activity", event: event.kind, seq, tool: event.tool });
                } else if (
                  event.kind === "subagent-started" ||
                  event.kind === "subagent-completed"
                ) {
                  void this.post({
                    type: "activity",
                    event: event.kind,
                    seq,
                    tool: "agent",
                    label: event.label,
                    ...(event.kind === "subagent-completed" ? { approved: event.approved } : {}),
                  });
                } else {
                  void this.post({ type: "activity", event: event.kind, seq });
                }
              },
            })
          : await this.providerClient.stream(
              credentials.config,
              credentials.apiKey,
              history,
              undefined,
              controller.signal,
              onDelta,
              this.modelOptions(credentials.config),
            );
      // Ask is a single provider call; Agent/Plan already reported each call via onUsage.
      if (mode === "ask" && "usage" in result && result.usage) {
        void this.recordUsage(runSessionId, result.usage);
      }
      // The settled state below must already carry this run's counts.
      await this.usageWrites;
      // Tool calls that were denied/failed and never succeeded make the run
      // incomplete even though the model produced a final answer (P0-4).
      const unresolved: string[] = (result as AgentResult).unresolvedFailures ?? [];
      const stopped = controller.signal.aborted || result.stopped;
      const error = stopped ? undefined : result.error;
      const status = stopped
        ? "stopped"
        : error
          ? "error"
          : unresolved.length
            ? "incomplete"
            : "complete";
      // A stopped turn keeps whatever text was already shown (or the "Stopped." notice);
      // the provider's cancellation error must never land in the transcript.
      const finalContent =
        result.content ||
        (stopped ? (result.content ? "" : text.stopped) : error ? `Error: ${error}` : "");
      void error;
      await this.post({ type: "stream-delta", messageId: assistantId, content: finalContent });
      await this.conversationStore.append(
        {
          id: assistantId,
          role: "assistant",
          content: finalContent,
          createdAt: Date.now(),
        },
        runSessionId ? { sessionId: runSessionId } : undefined,
      );
      await this.post({
        type: "stream-end",
        messageId: assistantId,
        status,
        ...(runSessionId ? { sessionId: runSessionId } : {}),
      });
      if (error && !controller.signal.aborted) await this.notice("error", error);
      if (unresolved.length && !controller.signal.aborted) {
        await this.notice(
          "warning",
          text.incompleteRun.replace("{tools}", [...new Set(unresolved)].join(", ")),
        );
      }
      if (controller.signal.aborted) await this.notice("info", text.stopped);
      // The reply is persisted; push the settled state so the webview leaves its running state
      // with the final transcript (stream-end alone only carries the id).
      await this.sendState();
    } catch (error) {
      const stopped = controller.signal.aborted;
      await this.usageWrites;
      await this.post({
        type: "stream-end",
        messageId: assistantId,
        status: stopped ? "stopped" : "error",
        ...(runSessionId ? { sessionId: runSessionId } : {}),
      });
      if (stopped) await this.notice("info", text.stopped);
      else throw error;
      await this.sendState();
    }
  }

  private agentAvailable(config: ProviderConfig): boolean {
    return this.agentEligible(config) && this.agentConsentGiven(config);
  }

  private agentEligible(config: ProviderConfig): boolean {
    const folders = vscode.workspace.workspaceFolders ?? [];
    return (
      config.toolCalling &&
      vscode.workspace.isTrusted &&
      folders.length > 0 &&
      folders.every((folder) => folder.uri.scheme === "file")
    );
  }

  /**
   * Agent reads project files and sends them to the configured model endpoint. That needs an
   * explicit, per-workspace consent the first time (and again when the endpoint changes) —
   * Workspace Trust alone is not permission to send code to a third-party provider.
   */
  private agentConsentGiven(config: ProviderConfig): boolean {
    const key = agentConsentKey(config);
    return Boolean(key && this.context.workspaceState.get<string>(CONSENT_KEY) === key);
  }

  private async requestAgentConsent(config: ProviderConfig): Promise<boolean> {
    const text = strings();
    const key = agentConsentKey(config);
    if (!key) return false;
    if (this.context.workspaceState.get<string>(CONSENT_KEY) === key) return true;
    // Headless QA: the consent dialog is a native modal the harness cannot click.
    if (process.env.EVIR_QA_AUTO_CONSENT === "1") {
      await this.context.workspaceState.update(CONSENT_KEY, key);
      return true;
    }
    let host = config.baseUrl;
    try {
      host = new URL(config.baseUrl).host;
    } catch {
      /* keep raw */
    }
    const folder = vscode.workspace.workspaceFolders?.[0]?.name ?? "";
    const choice = await vscode.window.showWarningMessage(
      text.agentConsent.replace("{folder}", folder).replace("{host}", host),
      { modal: true },
      text.agentConsentAllow,
    );
    if (choice !== text.agentConsentAllow) return false;
    await this.context.workspaceState.update(CONSENT_KEY, key);
    return true;
  }

  private requestApproval(request: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    const requestId = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (approved: boolean) => {
        signal.removeEventListener("abort", stop);
        resolve(approved);
      };
      const stop = () => {
        this.approvals.delete(requestId);
        finish(false);
      };
      this.approvals.set(requestId, finish);
      signal.addEventListener("abort", stop, { once: true });
      void this.post({ type: "approval", requestId, ...request });
    });
  }

  private async credentials(): Promise<{ config: ProviderConfig; apiKey: string } | undefined> {
    await this.providerStore.whenReady();
    const config = this.providerStore.getConfig();
    const apiKey = await this.providerStore.getApiKey();
    if (!config) return undefined;
    if (!apiKey && config.protocolId !== "ollama-native") return undefined;
    return { config, apiKey: apiKey ?? "local" };
  }

  private readSettings(): {
    language: "auto" | "en" | "zh";
    sendKey: "mod+enter" | "enter";
    maxSteps: number;
    showActivity: boolean;
    defaultMode: ConversationMode;
    autoApprove: AutoApprovePolicy;
    rules: string;
  } {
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

  /** Per-request model controls for a profile (none when the user kept the defaults). */
  private modelOptions(
    profile: ProviderConfig,
  ): { reasoningEffort?: "low" | "medium" | "high"; temperature?: number } | undefined {
    if (profile.reasoningEffort === "off" && profile.temperature === undefined) return undefined;
    return {
      ...(profile.reasoningEffort !== "off" ? { reasoningEffort: profile.reasoningEffort } : {}),
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
    };
  }

  /** Mode the user has chosen for the active conversation; falls back to the `evir.defaultMode` setting. */
  private selectedMode(): ConversationMode {
    return this.currentMode();
  }

  private async sendState(mode?: ConversationMode): Promise<void> {
    await this.providerStore.whenReady();
    const config = this.providerStore.getConfig();
    const apiKey = await this.providerStore.getApiKey();
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    const configured = Boolean(config && (apiKey || config.protocolId === "ollama-native"));
    const defaultMode = this.selectedMode();
    await this.post({
      type: "state",
      configured,
      ...(config ? { config } : {}),
      profiles: this.providerStore
        .list()
        .map((p) => ({ id: p.id, name: p.name, modelId: p.modelId, protocolId: p.protocolId })),
      activeProfileId: this.providerStore.activeProfileId,
      hasApiKey: Boolean(apiKey),
      sessions: this.conversationStore.list().map((s) => ({
        id: s.id,
        title: s.title,
        updatedAt: s.updatedAt,
        ...(s.mode ? { mode: s.mode } : {}),
        ...(s.profileId ? { profileId: s.profileId } : {}),
        ...(this.usage.session(s.id).calls > 0 ? { usage: this.usage.session(s.id) } : {}),
      })),
      activeSessionId: this.conversationStore.active()?.id,
      activeTitle: this.conversationStore.active()?.title ?? "",
      permission:
        this.conversationStore.active()?.permission ??
        this.conversationStore.pendingPermission() ??
        "ask-each",
      settings: this.readSettings(),
      skills: (await this.skills.list()).map((s) => ({
        id: s.manifest.id,
        name: s.manifest.name,
        description: s.manifest.description,
        source: s.source,
        enabled: s.enabled,
      })),
      mcpServers: this.mcp.list().map((s) => ({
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
      mcpStatus: this.mcp.status(),
      ...(this.providerStore.getLoadError()
        ? { loadError: this.providerStore.getLoadError() }
        : {}),
      messages: [...(this.conversationStore.active()?.messages ?? [])],
      running: Boolean(this.controller),
      version: this.extensionVersion(),
      ...(workspaceFolder ? { workspaceName: workspaceFolder.name } : {}),
      workspaceTrusted: vscode.workspace.isTrusted,
      workspaceLocal: Boolean(
        vscode.workspace.workspaceFolders?.every((folder) => folder.uri.scheme === "file"),
      ),
      mode: mode ?? defaultMode,
      usage: {
        session: this.usage.session(this.conversationStore.active()?.id),
        total: this.usage.total(),
      },
    });
  }

  private notice(
    level: "info" | "warning" | "error",
    message: string,
    code?: "configured",
  ): Thenable<boolean> {
    return this.post({ type: "notice", level, message, ...(code ? { code } : {}) });
  }

  private post(message: HostMessage): Thenable<boolean> {
    const targets = [this.view?.webview, this.panel?.webview].filter(
      (webview): webview is vscode.Webview => webview !== undefined,
    );
    if (targets.length === 0) return Promise.resolve(false);
    return Promise.all(
      targets.map((webview) => Promise.resolve(webview.postMessage(message)).catch(() => false)),
    ).then((results) => results.some(Boolean));
  }
}
