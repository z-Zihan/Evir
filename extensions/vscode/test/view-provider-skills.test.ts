import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression guard: the provider constructor once built the SkillStore twice and registered the
// workspace-folder reload listener twice, so every folder change reloaded skills twice.

type Listener = () => void;

const workspaceFolderListeners = new Set<Listener>();
const skillCounters = { instances: 0, reloads: 0, onChangeSubscribed: 0, onChangeUnsubscribed: 0 };
// The mocked McpManager keeps its listeners and does not clear them on dispose, so this
// exercises the provider's own unsubscribe.
const mcpListeners = new Set<Listener>();

function eventRegistrar(target?: Set<Listener>) {
  return (listener: Listener) => {
    target?.add(listener);
    return { dispose: () => target?.delete(listener) };
  };
}

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: [],
    onDidChangeWorkspaceFolders: eventRegistrar(workspaceFolderListeners),
    onDidGrantWorkspaceTrust: eventRegistrar(),
    onDidChangeConfiguration: eventRegistrar(),
    getConfiguration: () => ({ get: <T>(_key: string, fallback: T) => fallback }),
    asRelativePath: (p: string) => p,
  },
  env: { language: "en" },
  window: {},
  commands: { executeCommand: () => Promise.resolve() },
  Uri: { file: (p: string) => ({ fsPath: p, scheme: "file", toString: () => `file://${p}` }) },
}));

vi.mock("../src/skills", () => ({
  SkillStore: class {
    constructor() {
      skillCounters.instances += 1;
    }
    reload(): Promise<void> {
      skillCounters.reloads += 1;
      return Promise.resolve();
    }
    onChange(): () => void {
      skillCounters.onChangeSubscribed += 1;
      return () => {
        skillCounters.onChangeUnsubscribed += 1;
      };
    }
  },
}));

vi.mock("../src/mcp-manager", () => ({
  McpManager: class {
    onChange(listener: Listener): () => void {
      mcpListeners.add(listener);
      return () => mcpListeners.delete(listener);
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

function makeProvider() {
  const context = { extensionPath: "/ext" } as unknown as ConstructorParameters<
    typeof EvirViewProvider
  >[0];
  const provider = new EvirViewProvider(context);
  // State pushes need a webview; none is attached in this test.
  const sendState = vi
    .spyOn(provider as unknown as { sendState: () => Promise<void> }, "sendState")
    .mockResolvedValue();
  return Object.assign(provider, { sendStateSpy: sendState });
}

describe("EvirViewProvider skill store wiring", () => {
  beforeEach(() => {
    workspaceFolderListeners.clear();
    mcpListeners.clear();
    for (const key of Object.keys(skillCounters) as (keyof typeof skillCounters)[])
      skillCounters[key] = 0;
  });

  it("creates, subscribes to and initially reloads the skill store exactly once", () => {
    const provider = makeProvider();
    expect(skillCounters.instances).toBe(1);
    expect(skillCounters.onChangeSubscribed).toBe(1);
    expect(skillCounters.reloads).toBe(1);
    provider.dispose();
  });

  it("reloads skills once per workspace-folder change", () => {
    const provider = makeProvider();
    skillCounters.reloads = 0;
    for (const listener of [...workspaceFolderListeners]) listener();
    expect(skillCounters.reloads).toBe(1);
    provider.dispose();
  });

  it("unsubscribes from the skill store and drops folder listeners on dispose", () => {
    const provider = makeProvider();
    provider.dispose();
    expect(skillCounters.onChangeUnsubscribed).toBe(1);
    expect(workspaceFolderListeners.size).toBe(0);
  });

  it("stops reacting to MCP changes after dispose", () => {
    const provider = makeProvider();
    expect(mcpListeners.size).toBe(1);
    for (const listener of [...mcpListeners]) listener();
    expect(provider.sendStateSpy).toHaveBeenCalledTimes(1);
    provider.sendStateSpy.mockClear();
    provider.dispose();
    expect(mcpListeners.size).toBe(0);
    for (const listener of [...mcpListeners]) listener();
    expect(provider.sendStateSpy).not.toHaveBeenCalled();
  });
});
