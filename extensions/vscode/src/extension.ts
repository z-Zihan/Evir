import * as vscode from "vscode";
import { EvirViewProvider } from "./evir-view-provider";

export function activate(context: vscode.ExtensionContext): void {
  const provider = new EvirViewProvider(context);
  context.subscriptions.push(
    provider,
    vscode.window.registerWebviewViewProvider(EvirViewProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("evir.open", () => provider.reveal()),
    vscode.commands.registerCommand("evir.openInEditor", () => provider.openInEditor()),
    vscode.commands.registerCommand("evir.moveView", () => provider.moveView()),
    vscode.commands.registerCommand("evir.addSelectionToChat", () => provider.addSelectionToChat()),
    vscode.commands.registerCommand("evir.addFileToChat", (uri?: vscode.Uri) =>
      provider.addFileToChat(uri),
    ),
    vscode.commands.registerCommand("evir.focus", () => provider.focusComposer()),
    vscode.commands.registerCommand("evir.configureProvider", () => provider.openConfiguration()),
    vscode.commands.registerCommand("evir.selectProfile", () => provider.selectProfile()),
    vscode.commands.registerCommand("evir.settings", () => provider.openSettings()),
    vscode.commands.registerCommand("evir.feedback", () => provider.openSettings()),
    vscode.commands.registerCommand("evir.newConversation", () => provider.newConversation()),
    vscode.commands.registerCommand("evir.history", () => provider.history()),
    vscode.commands.registerCommand("evir.renameConversation", () => provider.renameSession()),
    vscode.commands.registerCommand("evir.deleteConversation", () => provider.deleteSession()),
    vscode.commands.registerCommand("evir.exportConversation", () => provider.exportSession()),
    vscode.commands.registerCommand("evir.resetUsage", () => provider.resetUsage()),
    vscode.commands.registerCommand("evir.stop", () => provider.stop()),
    vscode.commands.registerCommand("evir.showLastDiff", () => provider.showLastDiff()),
    vscode.commands.registerCommand("evir.revertLastChange", () => provider.revertLastChange()),
  );
  void vscode.commands.executeCommand("setContext", "evir.isRunning", false);
}

export function deactivate(): void {}
