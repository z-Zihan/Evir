import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression guard: the provider constructor once built the SkillStore twice and registered the
// workspace-folder reload listener twice, so every folder change reloaded skills twice.

type Listener = () => void;

const workspaceFolderListeners = new Set<Listener>();
const skillCounters = { instances: 0, reloads: 0, onChangeSubscribed: 0, onChangeUnsubscribed: 0 };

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

function makeProvider() {
  const context = { extensionPath: "/ext" } as unknown as ConstructorParameters<
    typeof EvirViewProvider
  >[0];
  const provider = new EvirViewProvider(context);
  // State pushes need a webview; none is attached in this test.
  vi.spyOn(
    provider as unknown as { sendState: () => Promise<void> },
    "sendState",
  ).mockResolvedValue();
  return provider;
}

describe("EvirViewProvider skill store wiring", () => {
  beforeEach(() => {
    workspaceFolderListeners.clear();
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
});
