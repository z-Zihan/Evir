import * as path from "node:path";
import * as vscode from "vscode";
import { ChangeTracker } from "./change-tracker";
import { ConversationStore } from "./conversation-store";
import { resolveLanguage, setLanguageResolver, strings, type Strings } from "./localization";
import { McpManager, type McpServerEntry } from "./mcp-manager";
import { ProviderClient } from "./provider-client";
import { ProviderStore } from "./provider-store";
import { SkillStore } from "./skills";
import { formatSlashHelp } from "./slash-commands";
import { webviewMessageSchema, type ConversationMode, type HostMessage } from "./types";
import { UsageStore } from "./usage-store";
import { ViewComposer } from "./view-composer";
import { ViewFeedback } from "./view-feedback";
import { invalidMessageText, type SettingsMessage } from "./view-message-input";
import { handleProfileMessage, selectProfile, testProvider } from "./view-profiles";
import { ViewSessions } from "./view-sessions";
import { sendViewState, updateSetting, type ViewOutput, type ViewStores } from "./view-state";
import { ViewTurn } from "./view-turn";
import { webviewHtml } from "./webview-html";

export class EvirViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = "evir.chatView";
  private readonly providerStore: ProviderStore;
  private readonly conversationStore: ConversationStore;
  private readonly providerClient = new ProviderClient();
  private readonly changes: ChangeTracker;
  private readonly mcp: McpManager;
  private readonly skills: SkillStore;
  private readonly usage: UsageStore;
  private readonly sessions: ViewSessions;
  private readonly turn: ViewTurn;
  private readonly feedback: ViewFeedback;
  private readonly composer: ViewComposer;
  private readonly disposables: vscode.Disposable[] = [];
  private view: vscode.WebviewView | undefined;
  private panel: vscode.WebviewPanel | undefined;

  private readonly output: ViewOutput = {
    post: (message) => this.post(message),
    notice: (level, message, code) => this.notice(level, message, code),
    sendState: (mode) => this.sendState(mode),
  };

  constructor(context: vscode.ExtensionContext) {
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
    const stores = this.stores;
    this.turn = new ViewTurn(context, stores, this.providerClient, this.output, () =>
      this.openConfiguration(),
    );
    this.sessions = new ViewSessions(
      stores,
      () => this.stop(),
      () => this.sendState(),
    );
    this.feedback = new ViewFeedback(context, this.providerStore, this.output);
    this.composer = new ViewComposer(
      () => this.reveal(),
      () => this.whenWebviewReady(),
      this.output,
    );
    this.watchWorkspace();
  }

  private get stores(): ViewStores {
    return {
      providerStore: this.providerStore,
      conversationStore: this.conversationStore,
      usage: this.usage,
      skills: this.skills,
      mcp: this.mcp,
    };
  }

  private watchWorkspace(): void {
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

  selectProfile(): Promise<void> {
    return selectProfile(this.providerStore, () => this.openConfiguration(), this.output);
  }

  addSelectionToChat(): Promise<void> {
    return this.composer.addSelectionToChat();
  }

  addFileToChat(resource?: vscode.Uri): Promise<void> {
    return this.composer.addFileToChat(resource);
  }

  focusComposer(): Promise<void> {
    return this.composer.focusComposer();
  }

  setFeedbackToken(token: string): Promise<void> {
    return this.feedback.setFeedbackToken(token);
  }

  submitFeedback(
    title: string,
    feedback: string,
    includeDiag: boolean,
    requestId?: string,
  ): Promise<void> {
    return this.feedback.submitFeedback(title, feedback, includeDiag, requestId);
  }

  newConversation(): Promise<void> {
    return this.sessions.newConversation();
  }

  selectSession(id: string): Promise<void> {
    return this.sessions.selectSession(id);
  }

  renameSession(id?: string, title?: string): Promise<void> {
    return this.sessions.renameSession(id, title);
  }

  deleteSession(id?: string): Promise<void> {
    return this.sessions.deleteSession(id);
  }

  exportSession(id?: string): Promise<void> {
    return this.sessions.exportSession(id);
  }

  resetUsage(): Promise<void> {
    return this.sessions.resetUsage();
  }

  history(): Promise<void> {
    return this.sessions.history();
  }

  stop(): void {
    this.turn.stop();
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
      await this.notice("error", invalidMessageText(raw, text));
      return;
    }

    try {
      const message = parsed.data;
      if (message.type === "ready") {
        this.markReady();
        await this.sendState();
      } else if (message.type === "send") await this.turn.send(message.text, message.mode);
      else if (message.type === "stop") this.stop();
      else if (message.type === "approve" || message.type === "deny") {
        this.turn.resolveApproval(message.requestId, message.type === "approve");
      } else if (message.type === "attach") await this.composer.attachFiles();
      else if (message.type === "open-link") {
        // Only http(s) leaves the webview; the schema already rejects other schemes.
        await vscode.env.openExternal(vscode.Uri.parse(message.url));
      } else if (message.type === "show-slash-help") {
        void vscode.window.showInformationMessage(formatSlashHelp(text));
      } else if (message.type === "new-conversation" || message.type === "new-session") {
        await this.newConversation();
      } else if (message.type === "select-session") await this.selectSession(message.id);
      else if (message.type === "rename-session")
        await this.renameSession(message.id, message.title);
      else if (message.type === "delete-session") await this.deleteSession(message.id);
      else if (message.type === "export-session") await this.exportSession(message.id);
      else if (message.type === "reset-usage") await this.resetUsage();
      else if (message.type === "set-permission") {
        await this.conversationStore.setPermission(message.level);
        await this.sendState();
      } else if (message.type === "set-mode") {
        await this.conversationStore.setMode(message.mode);
        await this.sendState();
      } else await this.handleSettings(message, text);
    } catch (error) {
      const detail = error instanceof Error ? error.message : text.unexpectedError;
      await this.notice("error", detail);
    }
  }

  private handleSettings(message: SettingsMessage, text: Strings): Promise<void> {
    switch (message.type) {
      case "test-provider":
        return testProvider(
          message.config,
          message.apiKey,
          this.providerStore,
          this.providerClient,
          this.output,
        );
      case "update-setting":
        return updateSetting(message, this.output);
      case "feedback":
        return this.submitFeedback(
          message.title,
          message.body,
          message.includeDiagnostics,
          message.requestId,
        );
      case "feedback-token":
        return this.setFeedbackToken(message.token);
      case "skill-toggle":
        return this.skills.setEnabled(message.id, message.enabled);
      case "mcp-save":
        return this.mcp.save(message.servers as McpServerEntry[]);
      case "mcp-connect":
        return this.mcp.activate(message.id);
      case "mcp-disconnect":
        return this.mcp.disconnect(message.id);
      default:
        return handleProfileMessage(message, this.providerStore, this.output, text);
    }
  }

  private sendState(mode?: ConversationMode): Promise<void> {
    return sendViewState(this.stores, this.output.post, () => this.turn.running, mode);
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
