import { describe, expect, it, vi } from "vitest";

// `/help` in the composer posts `show-slash-help`; the host answers with an information message
// listing the commands (localized), not by sending anything to the model.

const shown: string[] = [];

vi.mock("vscode", () => {
  const noop = () => ({ dispose: () => undefined });
  return {
    workspace: {
      workspaceFolders: [],
      onDidChangeWorkspaceFolders: noop,
      onDidGrantWorkspaceTrust: noop,
      onDidChangeConfiguration: noop,
      getConfiguration: () => ({ get: <T>(_key: string, fallback: T) => fallback }),
      asRelativePath: (p: string) => p,
    },
    env: { language: "en" },
    window: {
      showInformationMessage: (text: string) => {
        shown.push(text);
        return Promise.resolve(undefined);
      },
    },
    commands: { executeCommand: () => Promise.resolve() },
    Uri: { file: (p: string) => ({ fsPath: p, scheme: "file", toString: () => `file://${p}` }) },
  };
});

vi.mock("../src/skills", () => ({
  SkillStore: class {
    reload(): Promise<void> {
      return Promise.resolve();
    }
    onChange(): () => void {
      return () => undefined;
    }
  },
}));
vi.mock("../src/mcp-manager", () => ({
  McpManager: class {
    onChange(): () => void {
      return () => undefined;
    }
    dispose(): Promise<void> {
      return Promise.resolve();
    }
  },
}));
vi.mock("../src/change-tracker", () => ({ ChangeTracker: class {} }));
vi.mock("../src/provider-store", () => ({ ProviderStore: class {} }));
vi.mock("../src/conversation-store", () => ({ ConversationStore: class {} }));
vi.mock("../src/usage-store", () => ({ UsageStore: class {} }));

const { EvirViewProvider } = await import("../src/evir-view-provider");
const { formatSlashHelp } = await import("../src/slash-commands");
const { strings } = await import("../src/localization");

describe("/help host handling", () => {
  it("shows the command list as an information message", async () => {
    const context = { extensionPath: "/ext" } as unknown as ConstructorParameters<
      typeof EvirViewProvider
    >[0];
    const provider = new EvirViewProvider(context);
    const handle = (provider as unknown as { handleMessage: (raw: unknown) => Promise<void> })
      .handleMessage;
    await handle.call(provider, { type: "show-slash-help" });
    expect(shown).toEqual([formatSlashHelp(strings("en"))]);
    provider.dispose();
  });
});
