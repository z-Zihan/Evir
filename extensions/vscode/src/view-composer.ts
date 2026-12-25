import * as vscode from "vscode";
import { strings } from "./localization";
import { displayReference, formatSelectionReference } from "./composer-reference";
import type { ViewOutput } from "./view-state";

/** Display reference the Agent tools can resolve (see composer-reference.ts). */
function resourceReference(resource: vscode.Uri): string {
  return displayReference(resource.scheme, resource.toString(), () =>
    vscode.workspace.asRelativePath(resource, true),
  );
}

/** Insert references or focus the composer once a view is listening. */
export class ViewComposer {
  constructor(
    private readonly reveal: () => Promise<void>,
    private readonly whenWebviewReady: () => Promise<void>,
    private readonly output: Pick<ViewOutput, "post" | "notice">,
  ) {}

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
  async attachFiles(): Promise<void> {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
      await this.output.notice("warning", strings().noWorkspace);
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
    await this.output.post({ type: "insert-text", text: "", attachment });
  }

  /** Keyboard shortcut target: open the view and put the cursor in the composer. */
  async focusComposer(): Promise<void> {
    await this.reveal();
    await this.whenWebviewReady();
    await this.output.post({ type: "focus" });
  }

  /** Appends text to the composer (both views) without sending; waits for a webview to be listening. */
  private async insertText(text: string): Promise<void> {
    await this.reveal();
    await this.whenWebviewReady();
    await this.output.post({ type: "insert-text", text });
  }
}
