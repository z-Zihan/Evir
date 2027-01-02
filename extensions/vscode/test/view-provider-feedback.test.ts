import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { HostMessage } from "../src/types";

const openExternal = vi.fn(() => Promise.resolve(true));
const showInformationMessage = vi.fn(() => Promise.resolve(undefined));

vi.mock("vscode", () => {
  const subscribe = () => ({ dispose: () => undefined });
  return {
    workspace: {
      onDidChangeWorkspaceFolders: subscribe,
      onDidGrantWorkspaceTrust: subscribe,
      onDidChangeConfiguration: subscribe,
      getConfiguration: () => ({ get: <T>(_key: string, fallback: T) => fallback }),
    },
    env: { language: "en", clipboard: { writeText: () => Promise.resolve() }, openExternal },
    Uri: { parse: (url: string) => url },
    window: { showInformationMessage },
  };
});
vi.mock("../src/skills", () => ({
  SkillStore: class {
    reload = () => Promise.resolve();
    onChange = () => () => undefined;
  },
}));
vi.mock("../src/mcp-manager", () => ({
  McpManager: class {
    onChange = () => () => undefined;
    dispose = () => Promise.resolve();
  },
}));

const { EvirViewProvider } = await import("../src/evir-view-provider");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function feedbackHost(token?: string) {
  const state = { get: () => undefined };
  const provider = new EvirViewProvider({
    extensionPath: "/ext",
    globalState: state,
    workspaceState: state,
    secrets: { get: () => Promise.resolve(token) },
  } as unknown as ConstructorParameters<typeof EvirViewProvider>[0]);
  onTestFinished(() => provider.dispose());
  const host = provider as unknown as {
    handleMessage: (raw: unknown) => Promise<void>;
    post: (message: HostMessage) => Promise<boolean>;
  };
  const posted: HostMessage[] = [];
  host.post = (message) => {
    posted.push(message);
    return Promise.resolve(true);
  };
  const requestId = crypto.randomUUID();
  const submit = (withId = true) =>
    host.handleMessage({
      type: "feedback",
      ...(withId ? { requestId } : {}),
      title: "Feedback",
      body: "Details",
      includeDiagnostics: false,
    });
  return { submit, posted, done: { type: "feedback-done", requestId } };
}

it("acknowledges opening a prefilled issue without a token", async () => {
  const { submit, posted, done } = feedbackHost();
  await submit();
  expect(openExternal).toHaveBeenCalledOnce();
  expect(posted).toEqual([expect.objectContaining({ type: "notice", level: "info" }), done]);
});

it("still accepts feedback from a webview without a request id", async () => {
  const { submit, posted } = feedbackHost();
  await submit(false);
  expect(openExternal).toHaveBeenCalledOnce();
  expect(posted).toEqual([expect.objectContaining({ type: "notice", level: "info" })]);
});

it("acknowledges a failed request after reporting the error", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const { submit, posted, done } = feedbackHost("test");
  await submit();
  expect(posted).toEqual([
    expect.objectContaining({ type: "notice", level: "info" }),
    expect.objectContaining({ type: "notice", level: "error" }),
    done,
  ]);
});

it("acknowledges issue creation before the user responds to the VS Code notification", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ number: 5 })));
  const { submit, posted, done } = feedbackHost("test");
  let beforeChoice: HostMessage[] = [];
  showInformationMessage.mockImplementationOnce(() => {
    beforeChoice = [...posted];
    return Promise.resolve(undefined);
  });
  await submit();
  expect(beforeChoice).toEqual([expect.objectContaining({ type: "notice", level: "info" }), done]);
  expect(posted).toEqual(beforeChoice);
});
