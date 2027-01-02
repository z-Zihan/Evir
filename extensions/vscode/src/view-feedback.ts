import * as vscode from "vscode";
import {
  buildIssueBody,
  buildIssueUrl,
  createIssue,
  diagnosticsMarkdown,
  issueUrlOf,
} from "./feedback";
import { strings } from "./localization";
import type { ProviderStore } from "./provider-store";
import { extensionVersion, readSettings, type ViewOutput } from "./view-state";

const FEEDBACK_REPO = "z-Zihan/Evir";
const FEEDBACK_LABELS = ["feedback"];
const SECRET_FEEDBACK_TOKEN = "evir.feedback.githubToken";

export class ViewFeedback {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly providerStore: ProviderStore,
    private readonly output: Pick<ViewOutput, "post" | "notice">,
  ) {}

  async setFeedbackToken(token: string): Promise<void> {
    if (token) await this.context.secrets.store(SECRET_FEEDBACK_TOKEN, token);
    else await this.context.secrets.delete(SECRET_FEEDBACK_TOKEN);
    await this.output.post({ type: "feedback-token", hasToken: !!token });
  }

  private feedbackDiagnostics(include: boolean): string | undefined {
    if (!include) return undefined;
    return diagnosticsMarkdown({
      extensionVersion: extensionVersion(),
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
      settings: readSettings(),
    });
  }

  async submitFeedback(
    title: string,
    feedback: string,
    includeDiag: boolean,
    requestId?: string,
  ): Promise<void> {
    // Finish the submission before waiting for the user to act on the VS Code notification.
    const issue = await this.sendFeedback(title, feedback, includeDiag).finally(async () => {
      if (requestId) await this.output.post({ type: "feedback-done", requestId });
    });
    if (!issue) return;
    const text = strings();
    const action = await vscode.window.showInformationMessage(
      `${text.feedbackCreated} #${issue.number}`,
      text.openIssue,
    );
    if (action === text.openIssue)
      await vscode.env.openExternal(vscode.Uri.parse(issueUrlOf(FEEDBACK_REPO, issue.number)));
  }

  private async sendFeedback(title: string, feedback: string, includeDiag: boolean) {
    const text = strings();
    const cleanTitle = title.trim().slice(0, 120);
    if (!cleanTitle) {
      await this.output.notice("warning", text.feedbackTitleRequired);
      return;
    }
    const body = buildIssueBody(feedback, this.feedbackDiagnostics(includeDiag));
    const token = await this.context.secrets.get(SECRET_FEEDBACK_TOKEN);
    if (!token) {
      await vscode.env.clipboard.writeText(body);
      await vscode.env.openExternal(
        vscode.Uri.parse(buildIssueUrl(FEEDBACK_REPO, cleanTitle, body, FEEDBACK_LABELS)),
      );
      await this.output.notice("info", text.feedbackOpened);
      return;
    }
    await this.output.notice("info", text.feedbackSending);
    try {
      return await createIssue(FEEDBACK_REPO, cleanTitle, body, FEEDBACK_LABELS, token);
    } catch (error) {
      await this.output.notice(
        "error",
        `${text.feedbackFailed}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
