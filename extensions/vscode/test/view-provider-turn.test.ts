import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProviderClient } from "../src/provider-client";
import type { ConversationMessage, HostMessage } from "../src/types";
import { strings } from "../src/localization";

const stream = vi.fn<ProviderClient["stream"]>();
const route = vi.fn<(input: string) => Promise<string[]>>();
const events: string[] = [];
const posted: HostMessage[] = [];

vi.mock("vscode", () => {
  const subscribe = () => ({ dispose: () => undefined });
  return {
    workspace: {
      workspaceFolders: [],
      onDidChangeWorkspaceFolders: subscribe,
      onDidGrantWorkspaceTrust: subscribe,
      onDidChangeConfiguration: subscribe,
      getConfiguration: () => ({ get: <T>(_key: string, fallback: T) => fallback }),
    },
    env: { language: "en" },
    extensions: { getExtension: () => undefined },
    commands: {
      executeCommand: (_command: string, key: string, value: boolean) => {
        events.push(`${key}=${value}`);
        return Promise.resolve();
      },
    },
  };
});

vi.mock("../src/skills", () => ({
  SkillStore: class {
    route = route;
    static instruction = (matches: string[]) => matches[0];
    reload = () => Promise.resolve();
    list = () => Promise.resolve([]);
    onChange = () => () => undefined;
  },
}));
vi.mock("../src/mcp-manager", () => ({
  McpManager: class {
    activateAll = () => Promise.resolve();
    tools = () => [];
    list = () => [];
    status = () => [];
    onChange = () => () => undefined;
    dispose = () => Promise.resolve();
  },
}));
vi.mock("../src/shared-tools", () => ({ createSharedToolRuntime: () => ({ tools: [] }) }));
vi.mock("../src/provider-store", () => ({
  ProviderStore: class {
    whenReady = () => Promise.resolve();
    getApiKey = () => Promise.resolve(undefined);
    getConfig = () => ({ protocolId: "ollama-native", reasoningEffort: "off" });
    getLoadError = () => undefined;
    list = () => [];
  },
}));
vi.mock("../src/provider-client", () => ({
  ProviderClient: class {
    stream = stream;
  },
}));

const { EvirViewProvider } = await import("../src/evir-view-provider");
const { ViewAgentAccess } = await import("../src/view-agent-access");
const ask = { type: "send", text: "question", mode: "ask" };
let provider: InstanceType<typeof EvirViewProvider>;
let handle: (raw: unknown) => Promise<void>;

beforeEach(() => {
  events.length = 0;
  posted.length = 0;
  stream.mockReset();
  route.mockReset().mockResolvedValue([]);
  // Keep the real conversation and usage stores. Capture each write at the VS Code boundary.
  const state = {
    get: () => undefined,
    update: (key: string, value: { sessions: { messages: ConversationMessage[] }[] }) => {
      if (key === "evir.conversations") {
        const last = value.sessions[0]?.messages.at(-1);
        if (last) events.push(`saved ${last.role}: ${last.content}`);
      }
      return Promise.resolve();
    },
  };
  provider = new EvirViewProvider({
    extensionPath: "/ext",
    workspaceState: state,
    globalState: state,
  } as unknown as ConstructorParameters<typeof EvirViewProvider>[0]);
  const host = provider as unknown as {
    handleMessage: (raw: unknown) => Promise<void>;
    post: (message: HostMessage) => Promise<boolean>;
  };
  handle = (raw) => host.handleMessage(raw);
  host.post = (message) => {
    posted.push(message);
    if (message.type === "state")
      events.push(`state running=${message.running} calls=${message.usage.session.calls}`);
    else if (message.type === "stream-delta") events.push(`delta: ${message.content}`);
    else if (message.type === "stream-end") events.push(`end: ${message.status}`);
    else if (message.type === "notice") events.push(`${message.level}: ${message.message}`);
    else events.push(message.type);
    return Promise.resolve(true);
  };
});

afterEach(() => provider.dispose());

it("keeps the last delta and the saved reply in the original conversation after switching", async () => {
  stream.mockResolvedValueOnce({
    content: "earlier",
    toolCalls: [],
    completed: true,
    stopped: false,
  });
  await handle(ask);
  const otherId = posted.find((message) => message.type === "state")?.activeSessionId;
  if (!otherId) throw new Error("Missing saved conversation");
  await provider.newConversation();
  posted.length = 0;
  stream.mockImplementationOnce(async (_config, _key, _history, _tools, _signal, delta) => {
    delta("part");
    await provider.selectSession(otherId);
    return { content: "partial", toolCalls: [], completed: false, stopped: true };
  });
  await handle(ask);
  const start = posted.find((message) => message.type === "stream-start");
  if (!start?.sessionId) throw new Error("Missing stream session");
  const { sessionId, messageId } = start;
  expect(sessionId).not.toBe(otherId);
  expect(posted.filter((message) => message.type === "stream-delta")).toEqual([
    { type: "stream-delta", sessionId, messageId, content: "part" },
    { type: "stream-delta", sessionId, messageId, content: "partial" },
  ]);
  const lastState = () => posted.filter((message) => message.type === "state").at(-1);
  expect(lastState()?.messages.at(-1)?.content).toBe("earlier");
  await provider.selectSession(sessionId);
  expect(lastState()?.messages.at(-1)?.content).toBe("partial");
});

it.each(["plan", "agent"])("uses a single skill match snapshot for %s", async (mode) => {
  const access = vi.spyOn(ViewAgentAccess.prototype, "agentAvailable").mockReturnValue(true);
  // A reload between lookups could remove the match.
  route.mockResolvedValueOnce(["Use the matched skill."]);
  stream.mockResolvedValueOnce({ content: "ok", toolCalls: [], completed: true, stopped: false });
  try {
    await handle({ ...ask, mode });
    expect.soft(route).toHaveBeenCalledExactlyOnceWith(ask.text);
    const system = stream.mock.calls[0]?.[2][0];
    expect(system).toHaveProperty("role", "system");
    expect(system).toHaveProperty("content", expect.stringContaining("Use the matched skill."));
  } finally {
    access.mockRestore();
  }
});

it("skips skill routing in Ask", async () => {
  stream.mockResolvedValueOnce({ content: "ok", toolCalls: [], completed: true, stopped: false });
  await handle(ask);
  expect(stream).toHaveBeenCalledOnce();
  expect(route).not.toHaveBeenCalled();
});

it("locks before the first await and settles usage and the transcript before unlocking", async () => {
  stream.mockImplementationOnce((_config, _key, _history, _tools, _signal, delta) => {
    delta("part");
    return Promise.resolve({
      content: "partial",
      stopped: false,
      completed: true,
      toolCalls: [],
      usage: { totalTokens: 7 },
    });
  });
  await Promise.all([handle(ask), handle(ask)]);
  expect(stream).toHaveBeenCalledTimes(1);
  expect(events).toEqual([
    "saved user: question",
    "evir.isRunning=true",
    "state running=true calls=0",
    "stream-start",
    "delta: part",
    "delta: partial",
    "saved assistant: partial",
    "end: complete",
    "state running=true calls=1",
    "evir.isRunning=false",
    "state running=false calls=1",
  ]);
});

it("finishes a stopped stream before accepting a resend in the same conversation", async () => {
  const retry = { ...ask, text: "try again" };
  stream.mockImplementationOnce(async (_config, _key, _history, _tools, signal, delta) => {
    delta("part");
    await handle(retry);
    await handle({ type: "stop" });
    await handle(retry);
    // A buffered chunk can still arrive while the aborted provider is winding down.
    delta("partial");
    return { content: "partial", toolCalls: [], completed: false, stopped: signal.aborted };
  });
  await handle(ask);
  expect(stream).toHaveBeenCalledOnce();

  stream.mockImplementationOnce((_config, _key, _history, _tools, _signal, delta) => {
    delta("new");
    return Promise.resolve({
      content: "new reply",
      toolCalls: [],
      completed: true,
      stopped: false,
    });
  });
  await handle(retry);
  expect(stream).toHaveBeenCalledTimes(2);
  const [first, second] = posted.filter((message) => message.type === "stream-start");
  if (!first?.sessionId || !second) throw new Error("Missing stream starts");
  expect(second.sessionId).toBe(first.sessionId);
  expect(second.messageId).not.toBe(first.messageId);
  const old = { sessionId: first.sessionId, messageId: first.messageId };
  const current = { sessionId: first.sessionId, messageId: second.messageId };
  expect(posted.filter((message) => message.type.startsWith("stream-"))).toEqual([
    first,
    { type: "stream-delta", ...old, content: "part" },
    { type: "stream-delta", ...old, content: "partial" },
    { type: "stream-delta", ...old, content: "partial" },
    { type: "stream-end", ...old, status: "stopped" },
    second,
    { type: "stream-delta", ...current, content: "new" },
    { type: "stream-delta", ...current, content: "new reply" },
    { type: "stream-end", ...current, status: "complete" },
  ]);
});

it("keeps a partial answer and hides the cancellation error when stopped", async () => {
  stream.mockImplementationOnce((_config, _key, _history, _tools, signal, delta) => {
    delta("kept");
    provider.stop();
    expect(signal.aborted).toBe(true);
    return Promise.resolve({
      content: "kept",
      error: "cancelled",
      stopped: false,
      completed: false,
      toolCalls: [],
    });
  });
  await handle(ask);
  expect(events.slice(4)).toEqual([
    "delta: kept",
    "delta: kept",
    "saved assistant: kept",
    "end: stopped",
    `info: ${strings("en").stopped}`,
    "state running=true calls=0",
    "evir.isRunning=false",
    "state running=false calls=0",
  ]);
});

it("ends a failed stream and releases the lock before reporting the thrown error", async () => {
  stream.mockRejectedValueOnce(new Error("offline"));
  await handle(ask);
  expect(events.slice(3)).toEqual([
    "stream-start",
    "end: error",
    "evir.isRunning=false",
    "state running=false calls=0",
    "error: offline",
  ]);
});
