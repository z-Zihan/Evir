import { describe, expect, it, vi } from "vitest";
import { AgentRunner } from "../src/agent-runner";
import type { ProviderClient, ProviderTurn } from "../src/provider-client";
import type { ExtensionTool } from "../src/workspace-tools";

const config = {
  protocolId: "openai-compatible-chat" as const,
  baseUrl: "https://example.com/v1",
  modelId: "tool-model",
  toolCalling: true,
};

function turn(values: Partial<ProviderTurn>): ProviderTurn {
  return {
    content: "",
    toolCalls: [],
    completed: true,
    stopped: false,
    ...values,
  };
}

function fixture(approved: boolean) {
  const execute = vi.fn(() => Promise.resolve("Wrote file"));
  const tools: ExtensionTool[] = [
    {
      name: "write_file",
      description: "Write",
      parameters: { type: "object" },
      risk: "write",
      execute,
    },
    {
      name: "git_status",
      description: "Status",
      parameters: { type: "object" },
      risk: "read",
      execute: vi.fn(() => Promise.resolve(" M src/example.ts")),
    },
  ];
  const turns = [
    turn({
      toolCalls: [
        {
          id: "call-1",
          name: "write_file",
          arguments: JSON.stringify({ path: "src/example.ts", content: "export {};" }),
        },
      ],
    }),
    turn({ content: "Done" }),
  ];
  const receivedMessages: unknown[][] = [];
  const stream: ProviderClient["stream"] = vi.fn(
    (...args: Parameters<ProviderClient["stream"]>) => {
      const messages = args[2];
      const onDelta = args[5];
      receivedMessages.push(messages);
      const next = turns.shift() ?? turn({ content: "Done" });
      if (next.content) onDelta(next.content);
      return Promise.resolve(next);
    },
  );
  const runner = new AgentRunner({ stream }, { list: () => tools });
  return {
    runner,
    execute,
    receivedMessages,
    requestApproval: vi.fn(() => Promise.resolve(approved)),
  };
}

describe("AgentRunner", () => {
  it("never executes a write when the user denies approval", async () => {
    const test = fixture(false);
    const result = await test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "Change the file" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
    });

    expect(test.requestApproval).toHaveBeenCalledOnce();
    expect(test.execute).not.toHaveBeenCalled();
    expect(JSON.stringify(test.receivedMessages[1])).toContain("User denied this tool call");
    // P0-4: a refused write followed by "Done" is NOT a clean completion.
    expect(result.content).toBe("Done");
    // The caveat is the host's localized notice; the reply must not carry an English sentence.
    expect(result.content).not.toContain("Not finished");
    expect(result.unresolvedFailures).toEqual(["write_file (denied by user)"]);
  });

  it("a later successful call of the same tool resolves an earlier failure", async () => {
    const test = fixture(true);
    let attempt = 0;
    test.execute.mockImplementation(() => {
      attempt += 1;
      return attempt === 1 ? Promise.reject(new Error("disk full")) : Promise.resolve("Wrote file");
    });
    const stream = (test.runner as unknown as { provider: { stream: ProviderClient["stream"] } })
      .provider.stream;
    const turns = [
      turn({
        toolCalls: [
          {
            id: "c1",
            name: "write_file",
            arguments: JSON.stringify({ path: "a.ts", content: "1" }),
          },
        ],
      }),
      turn({
        toolCalls: [
          {
            id: "c2",
            name: "write_file",
            // same arguments as the failed call: a retry, not a different write
            arguments: JSON.stringify({ path: "a.ts", content: "1" }),
          },
        ],
      }),
      turn({ content: "Done" }),
    ];
    vi.mocked(stream).mockImplementation(() => {
      const next = turns.shift() ?? turn({ content: "Done" });
      return Promise.resolve(next);
    });
    const result = await test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "fix it" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
    });
    expect(result.content).toContain("Done");
    expect(result.content).not.toContain("Not finished");
    expect(result.unresolvedFailures).toBeUndefined();
  });

  it("a successful write to a different file does not resolve an earlier failure", async () => {
    const test = fixture(true);
    let attempt = 0;
    test.execute.mockImplementation(() => {
      attempt += 1;
      return attempt === 1 ? Promise.reject(new Error("EACCES")) : Promise.resolve("Wrote b.ts");
    });
    const stream = (test.runner as unknown as { provider: { stream: ProviderClient["stream"] } })
      .provider.stream;
    const turns = [
      turn({
        toolCalls: [{ id: "c1", name: "write_file", arguments: JSON.stringify({ path: "a.ts" }) }],
      }),
      turn({
        toolCalls: [{ id: "c2", name: "write_file", arguments: JSON.stringify({ path: "b.ts" }) }],
      }),
      turn({ content: "Done" }),
    ];
    vi.mocked(stream).mockImplementation(() =>
      Promise.resolve(turns.shift() ?? turn({ content: "Done" })),
    );
    const result = await test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "fix it" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
    });
    expect(result.unresolvedFailures).toEqual(["write_file (EACCES)"]);
  });

  it("a failed tool call leaves the run incomplete", async () => {
    const test = fixture(true);
    test.execute.mockRejectedValue(new Error("EACCES: permission denied"));
    const result = await test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "Change the file" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
    });
    expect(result.unresolvedFailures).toEqual(["write_file (EACCES: permission denied)"]);
    // Localized by the host notice, never appended to the reply.
    expect(result.content).not.toContain("Not finished");
  });

  it("records deterministic evidence after an approved workspace write", async () => {
    const test = fixture(true);
    const result = await test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "Change the file" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
    });

    expect(test.execute).toHaveBeenCalledOnce();
    expect(result.content).toContain("Verification evidence");
    expect(result.content).toContain("M src/example.ts");
  });
});

// VS-1: the activity timeline events.
describe("AgentRunner activity events (VS-1)", () => {
  function activityHarness(options?: { approve?: boolean; fail?: boolean }) {
    const events: import("../src/agent-runner").AgentActivityEvent[] = [];
    const tools: ExtensionTool[] = [
      {
        name: "write_file",
        description: "Write",
        parameters: { type: "object" },
        risk: "write",
        execute: () => {
          if (options?.fail) return Promise.reject(new Error("disk full"));
          return Promise.resolve("Wrote file");
        },
      },
      {
        name: "git_status",
        description: "Status",
        parameters: { type: "object" },
        risk: "read",
        execute: vi.fn(() => Promise.resolve(" M src/example.ts")),
      },
    ];
    const turns = [
      turn({
        toolCalls: [
          {
            id: "call-1",
            name: "write_file",
            arguments: JSON.stringify({ path: "src/example.ts", content: "export {};" }),
          },
        ],
      }),
      turn({ content: "Done" }),
    ];
    const stream: ProviderClient["stream"] = vi.fn(() => {
      const next = turns.shift() ?? turn({ content: "Done" });
      return Promise.resolve(next);
    });
    const runner = new AgentRunner({ stream }, { list: () => tools });
    return {
      events,
      run: runner.run({
        config,
        apiKey: "k",
        history: [{ role: "user", content: "go" }],
        workspaceNames: ["w"],
        signal: new AbortController().signal,
        onDelta: () => undefined,
        requestApproval: () => Promise.resolve(options?.approve ?? true),
        onEvent: (event) => events.push(event),
      }),
    };
  }

  it("emits started → waiting → resolved → completed for an approved write", async () => {
    const { events, run } = activityHarness({ approve: true });
    const result = await run;
    expect(result.error).toBeUndefined();
    expect(events.map((event) => event.kind)).toEqual([
      "tool-started",
      "approval-waiting",
      "approval-resolved",
      "tool-completed",
      "verification",
    ]);
    expect(events[0]).toMatchObject({ tool: "write_file", risk: "write" });
    expect(events[2]).toMatchObject({ approved: true });
  });

  it("emits denied without executing, and tool-failed with the reason", async () => {
    const denied = activityHarness({ approve: false });
    await denied.run;
    expect(denied.events.map((event) => event.kind)).toEqual([
      "tool-started",
      "approval-waiting",
      "approval-resolved",
    ]);
    expect(denied.events[2]).toMatchObject({ approved: false });

    const failing = activityHarness({ approve: true, fail: true });
    await failing.run;
    const failure = failing.events.find((event) => event.kind === "tool-failed");
    expect(failure).toMatchObject({ tool: "write_file" });
    if (failure?.kind === "tool-failed") expect(failure.reason).toContain("disk full");
  });
});

describe("AgentRunner permission levels", () => {
  function permissionFixture() {
    const write = vi.fn(() => Promise.resolve("Wrote a.ts"));
    const run = vi.fn(() => Promise.resolve("ran"));
    const tools: ExtensionTool[] = [
      {
        name: "write_file",
        description: "Write",
        parameters: { type: "object" },
        risk: "write",
        execute: write,
      },
      {
        name: "run_command",
        description: "Run",
        parameters: { type: "object" },
        risk: "execute",
        execute: run,
      },
    ];
    const turns = [
      turn({
        toolCalls: [
          {
            id: "w",
            name: "write_file",
            arguments: JSON.stringify({ path: "a.ts", content: "1" }),
          },
          {
            id: "r",
            name: "run_command",
            arguments: JSON.stringify({ program: "npm", args: ["test"] }),
          },
        ],
      }),
      turn({ content: "Done" }),
    ];
    const stream: ProviderClient["stream"] = vi.fn(() =>
      Promise.resolve(turns.shift() ?? turn({ content: "Done" })),
    );
    const runner = new AgentRunner({ stream }, { list: () => tools });
    const requestApproval = vi.fn<(request: { title: string }) => Promise<boolean>>(() =>
      Promise.resolve(true),
    );
    return { runner, write, run, requestApproval };
  }
  const runWith = (
    test: ReturnType<typeof permissionFixture>,
    permission: "ask-each" | "auto-write" | "read-only",
  ) =>
    test.runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "do it" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: test.requestApproval,
      permission,
    });

  it("ask-each: every write and command asks", async () => {
    const test = permissionFixture();
    await runWith(test, "ask-each");
    expect(test.requestApproval).toHaveBeenCalledTimes(2);
    expect(test.write).toHaveBeenCalledOnce();
    expect(test.run).toHaveBeenCalledOnce();
  });

  it("auto-write: file writes go through, commands still ask", async () => {
    const test = permissionFixture();
    await runWith(test, "auto-write");
    expect(test.write).toHaveBeenCalledOnce();
    expect(test.run).toHaveBeenCalledOnce();
    expect(test.requestApproval).toHaveBeenCalledTimes(1);
    expect(test.requestApproval.mock.calls[0]?.[0]?.title).toBe("run_command");
  });

  it("read-only: writes and commands are refused without asking, and the run is incomplete", async () => {
    const test = permissionFixture();
    const result = await runWith(test, "read-only");
    expect(test.requestApproval).not.toHaveBeenCalled();
    expect(test.write).not.toHaveBeenCalled();
    expect(test.run).not.toHaveBeenCalled();
    expect(result.unresolvedFailures).toEqual([
      "write_file (read-only mode)",
      "run_command (read-only mode)",
    ]);
  });
});
