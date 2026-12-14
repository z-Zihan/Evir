import { afterEach, describe, expect, it, vi } from "vitest";

// Reopening the model configuration must show the STORED profile:
// - UI entry points go through `open-config` (the dialog reloads its form from state.config), so
//   an edit abandoned with Cancel — e.g. an invalid idle timeout that blocked Save — is gone;
// - after a save the host sends the new state BEFORE the notice that closes the dialog, so a
//   reopen right after saving never reloads the previous profile.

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
    window: { showInformationMessage: () => Promise.resolve(undefined) },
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
const { openProviderConfig } = await import("../src/webview/ui/open-provider-config");

describe("opening the model configuration from the UI", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("dispatches open-config for the active profile (form reload path)", () => {
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    const received: unknown[] = [];
    target.addEventListener("evir-host", (event) =>
      received.push((event as CustomEvent<unknown>).detail),
    );
    openProviderConfig();
    expect(received).toEqual([{ type: "open-config" }]);
  });
});

describe("host handling of configure", () => {
  it("sends the saved state before the notice that closes the dialog", async () => {
    const context = { extensionPath: "/ext" } as unknown as ConstructorParameters<
      typeof EvirViewProvider
    >[0];
    const provider = new EvirViewProvider(context);
    const order: string[] = [];
    const internals = provider as unknown as {
      providerStore: unknown;
      sendState: () => Promise<void>;
      notice: (level: string, message: string, code?: string) => Promise<boolean>;
      handleMessage: (raw: unknown) => Promise<void>;
    };
    internals.providerStore = {
      whenReady: () => Promise.resolve(),
      save: () => Promise.resolve({ id: "p1" }),
      selectProfile: () => Promise.resolve(),
    };
    internals.sendState = () => {
      order.push("state");
      return Promise.resolve();
    };
    internals.notice = (_level, _message, code) => {
      order.push(`notice:${code ?? ""}`);
      return Promise.resolve(true);
    };
    await internals.handleMessage.call(provider, {
      type: "configure",
      config: {
        id: "p1",
        name: "GLM",
        protocolId: "openai-compatible-chat",
        baseUrl: "https://example.invalid/v1",
        modelId: "m",
        reasoningEffort: "off",
        idleTimeoutSeconds: 60,
        toolCalling: true,
      },
      apiKey: "",
    });
    expect(order).toEqual(["state", "notice:configured"]);
    provider.dispose();
  });
});
