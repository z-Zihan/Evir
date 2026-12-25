import * as vscode from "vscode";
import { strings } from "./localization";
import { conversationToMarkdown, markdownFileName } from "./markdown-export";
import type { ViewStores } from "./view-state";

/** Conversation commands shared by the command palette and both webviews. */
export class ViewSessions {
  constructor(
    private readonly stores: Pick<ViewStores, "conversationStore" | "providerStore" | "usage">,
    private readonly stop: () => void,
    private readonly sendState: () => Promise<void>,
  ) {}

  /** Starts a new conversation; the previous one stays in history. */
  async newConversation(): Promise<void> {
    this.stop();
    // Draft only: the conversation is created when the first message is sent, so an
    // unused "new" never becomes an empty entry in the list.
    await this.stores.conversationStore.startDraft();
    await this.sendState();
  }

  async selectSession(id: string): Promise<void> {
    if (id === this.stores.conversationStore.active()?.id) return;
    this.stop();
    await this.stores.conversationStore.select(id);
    await this.restoreActiveProfile();
    await this.sendState();
  }

  /** Applies the model profile saved with the active conversation (legacy conversations without one keep the current selection). */
  private async restoreActiveProfile(): Promise<void> {
    const profileId = this.stores.conversationStore.active()?.profileId;
    if (
      profileId &&
      this.stores.providerStore.get(profileId) &&
      profileId !== this.stores.providerStore.activeProfileId
    ) {
      await this.stores.providerStore.selectProfile(profileId);
    }
  }

  async renameSession(id?: string, title?: string): Promise<void> {
    const session = id
      ? this.stores.conversationStore.get(id)
      : this.stores.conversationStore.active();
    if (!session) return;
    const next =
      title ??
      (await vscode.window.showInputBox({
        title: strings().renameConversation,
        value: session.title,
        prompt: strings().conversationTitlePlaceholder,
      }));
    if (next === undefined) return;
    await this.stores.conversationStore.rename(session.id, next);
    await this.sendState();
  }

  async deleteSession(id?: string): Promise<void> {
    const session = id
      ? this.stores.conversationStore.get(id)
      : this.stores.conversationStore.active();
    if (!session) return;
    const text = strings();
    const confirmed = await vscode.window.showWarningMessage(
      text.confirmDelete,
      { modal: true },
      text.deleteConversation,
    );
    if (confirmed !== text.deleteConversation) return;
    if (session.id === this.stores.conversationStore.active()?.id) this.stop();
    await this.stores.conversationStore.delete(session.id);
    await this.stores.usage.forget(session.id);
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
    const session = id
      ? this.stores.conversationStore.get(id)
      : this.stores.conversationStore.active();
    if (!session || session.messages.length === 0) {
      void vscode.window.showInformationMessage(text.exportNothing);
      return;
    }
    const profile = session.profileId
      ? this.stores.providerStore.get(session.profileId)
      : undefined;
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
    await this.stores.usage.reset();
    void vscode.window.showInformationMessage(text.resetUsageDone);
    await this.sendState();
  }

  /** QuickPick over saved conversations. */
  async history(): Promise<void> {
    const text = strings();
    const sessions = this.stores.conversationStore.list();
    if (!sessions.length) {
      await this.newConversation();
      return;
    }
    const picked = await vscode.window.showQuickPick(
      [
        ...sessions.map((s) => ({
          label: `${s.id === this.stores.conversationStore.active()?.id ? "$(check) " : ""}${s.title || text.untitled}`,
          description: new Date(s.updatedAt).toLocaleString(),
          detail: `${s.messages.length} ${text.messageCount}${s.mode ? ` · ${s.mode === "agent" ? text.agent : text.ask}` : ""}${s.profileId ? ` · ${this.stores.providerStore.get(s.profileId)?.name ?? s.profileId}` : ""}`,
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
}
