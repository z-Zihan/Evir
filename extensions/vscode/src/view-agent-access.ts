import * as vscode from "vscode";
import type { ApprovalRequest } from "./agent-runner";
import { strings } from "./localization";
import type { ProviderConfig } from "./types";
import type { ViewOutput } from "./view-state";

const CONSENT_KEY = "evir.agentConsent";

/** Identifies the workspace folder + model endpoint a consent was given for. */
function agentConsentKey(config: ProviderConfig): string | undefined {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return undefined;
  return `${folder.uri.toString()}|${config.baseUrl}`;
}

/** Workspace consent and the lifetime of per-tool approval requests. */
export class ViewAgentAccess {
  private readonly approvals = new Map<string, (approved: boolean) => void>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly post: ViewOutput["post"],
  ) {}

  agentAvailable(config: ProviderConfig): boolean {
    return this.agentEligible(config) && this.agentConsentGiven(config);
  }

  agentEligible(config: ProviderConfig): boolean {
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

  async requestAgentConsent(config: ProviderConfig): Promise<boolean> {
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

  requestApproval(request: ApprovalRequest, signal: AbortSignal): Promise<boolean> {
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

  resolveApproval(requestId: string, approved: boolean): void {
    const resolve = this.approvals.get(requestId);
    if (resolve) {
      this.approvals.delete(requestId);
      resolve(approved);
    }
  }

  cancelApprovals(): void {
    for (const resolve of this.approvals.values()) resolve(false);
    this.approvals.clear();
  }
}
