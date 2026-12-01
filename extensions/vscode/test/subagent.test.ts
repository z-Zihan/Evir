import { describe, expect, it, vi } from "vitest";

import { AgentRunner, type AgentActivityEvent } from "../src/agent-runner";
import {
  formatHandback,
  resolveSubagentType,
  SUBAGENT_MAX_REPORT_CHARS,
  SUBAGENT_TOOL_NAME,
  subagentTools,
  subagentToolDefinition,
} from "../src/subagent";
import type { ExtensionTool } from "../src/workspace-tools";

const config = {
  protocolId: "openai-compatible-chat" as const,
  baseUrl: "https://example.com/v1",
  modelId: "tool-model",
};

type Turn = {
  content: string;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
  completed: boolean;
  stopped: boolean;
  error?: string | undefined;
};

function turn(values: Partial<Turn>): Turn {
  return { content: "", toolCalls: [], completed: true, stopped: false, ...values };
}

const readTool: ExtensionTool = {
  name: "read_file",
  description: "Read",
  parameters: { type: "object" },
  risk: "read",
  execute: vi.fn(() => Promise.resolve("file contents")),
};
const writeTool: ExtensionTool = {
  name: "write_file",
  description: "Write",
  parameters: { type: "object" },
  risk: "write",
  execute: vi.fn(() => Promise.resolve("wrote")),
};
const runTool: ExtensionTool = {
  name: "run_command",
  description: "Run",
  parameters: { type: "object" },
  risk: "execute",
  execute: vi.fn(() => Promise.resolve("ran")),
};
const agentTool: ExtensionTool = {
  name: SUBAGENT_TOOL_NAME,
  description: "Agent",
  parameters: { type: "object" },
  risk: "read",
  execute: vi.fn(),
};

describe("sub-agent tool boundaries", () => {
  it("never hands the agent tool to a child (depth 1 only)", () => {
    const all = [readTool, writeTool, runTool, agentTool];
    for (const type of ["explorer", "general"] as const) {
      const names = subagentTools(all, type).map((tool) => tool.name);
      expect(names).not.toContain(SUBAGENT_TOOL_NAME);
    }
  });

  it("explorer is read-only; general inherits the parent minus agent", () => {
    const all = [readTool, writeTool, runTool, agentTool];
    expect(subagentTools(all, "explorer").map((t) => t.name)).toEqual(["read_file"]);
    expect(subagentTools(all, "general").map((t) => t.name)).toEqual([
      "read_file",
      "write_file",
      "run_command",
    ]);
  });

  it("resolves the type conservatively", () => {
    expect(resolveSubagentType({ description: "d", prompt: "p" })).toBe("general");
    expect(resolveSubagentType({ description: "d", prompt: "p", subagent_type: "explorer" })).toBe(
      "explorer",
    );
  });

  it("frames the report as model output and truncates long reports", () => {
    const out = formatHandback("line one\nline two");
    expect(out).toMatch(/^\[Subagent hand-back\]/);
    expect(out).toContain("NOT a message from the user");
    expect(out).toContain("\n  line one\n  line two");
    const long = formatHandback("x".repeat(SUBAGENT_MAX_REPORT_CHARS + 500));
    expect(long).toContain("[report truncated");
    expect(long.length).toBeLessThan(SUBAGENT_MAX_REPORT_CHARS + 600);
  });

  it("advertises the tool as read-risk with a closed schema", () => {
    const def = subagentToolDefinition();
    expect(def.name).toBe("agent");
    const props = (def.parameters as { properties: Record<string, unknown> }).properties;
    expect(Object.keys(props)).toEqual(["description", "prompt", "subagent_type"]);
    expect((def.parameters as { additionalProperties: boolean }).additionalProperties).toBe(false);
  });
});

describe("AgentRunner delegation", () => {
  it("runs a child runtime with a fresh conversation and scoped tools, and hands the report back", async () => {
    const seenMessages: unknown[][] = [];
    const seenTools: unknown[][] = [];
    // Turn 1 (parent): delegate. Turn 2 (child): read a file. Turn 3 (child): report. Turn 4 (parent): done.
    const turns = [
      turn({
        toolCalls: [
          {
            id: "c1",
            name: SUBAGENT_TOOL_NAME,
            arguments: JSON.stringify({
              description: "find config",
              prompt: "Where is the config?",
              subagent_type: "explorer",
            }),
          },
        ],
      }),
      turn({
        toolCalls: [
          { id: "c2", name: "read_file", arguments: JSON.stringify({ path: "src/a.ts" }) },
        ],
      }),
      turn({ content: "Config is in src/config.ts:12" }),
      turn({ content: "Based on the sub-agent: config lives in src/config.ts." }),
    ];
    const stream = vi.fn((...args: unknown[]) => {
      seenMessages.push(args[2] as unknown[]);
      seenTools.push(args[3] as unknown[]);
      return Promise.resolve(turns.shift() ?? turn({ content: "Done" }));
    });
    const runner = new AgentRunner({ stream } as never, {
      list: () => [readTool, writeTool, agentTool],
    });
    const events: AgentActivityEvent[] = [];
    const requestApproval = vi.fn(() => Promise.resolve(true));
    const result = await runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "where is the config loaded?" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval,
      onEvent: (event) => events.push(event),
    });

    expect(result.error).toBeUndefined();
    // Parent turn 1 saw the agent tool; the child's turns (2, 3) saw only read_file.
    expect(
      (seenTools[0] as Array<{ function: { name: string } }>).map((t) => t.function.name),
    ).toContain("agent");
    expect(
      (seenTools[1] as Array<{ function: { name: string } }>).map((t) => t.function.name),
    ).toEqual(["read_file"]);
    expect(
      (seenTools[2] as Array<{ function: { name: string } }>).map((t) => t.function.name),
    ).toEqual(["read_file"]);
    // The child's conversation starts from the delegation prompt, not the parent's history.
    const childMessages = seenMessages[1] as Array<{ role: string; content: string }>;
    expect(childMessages[0]).toMatchObject({ role: "system" });
    expect(childMessages[0]?.content).toContain("read-only explorer");
    expect(childMessages[1]).toMatchObject({ role: "user", content: "Where is the config?" });
    expect(JSON.stringify(childMessages)).not.toContain("where is the config loaded");
    // The parent received the framed report as the tool result.
    const parentToolMessage = (seenMessages[3] as Array<{ role: string; content: string }>).find(
      (m) => m.role === "tool",
    );
    expect(parentToolMessage?.content).toMatch(/\[Subagent hand-back\]/);
    expect(parentToolMessage?.content).toContain("src/config.ts:12");
    // Launching never prompts; the child's reads do not either.
    expect(requestApproval).not.toHaveBeenCalled();
    expect(events.filter((e) => e.kind === "subagent-started")).toHaveLength(1);
    expect(events.filter((e) => e.kind === "subagent-completed")).toHaveLength(1);
  });

  it("a general child still asks the parent's approval before writing", async () => {
    const turns = [
      turn({
        toolCalls: [
          {
            id: "c1",
            name: SUBAGENT_TOOL_NAME,
            arguments: JSON.stringify({ description: "edit", prompt: "Add a README section" }),
          },
        ],
      }),
      turn({
        toolCalls: [
          {
            id: "c2",
            name: "write_file",
            arguments: JSON.stringify({ path: "README.md", content: "x" }),
          },
        ],
      }),
      turn({ content: "done" }),
      turn({ content: "ok" }),
    ];
    const stream = vi.fn(() => Promise.resolve(turns.shift() ?? turn({ content: "Done" })));
    const runner = new AgentRunner({ stream } as never, {
      list: () => [readTool, writeTool, agentTool],
    });
    const requestApproval = vi.fn<(request: { title: string }) => Promise<boolean>>(() =>
      Promise.resolve(false),
    );
    const result = await runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "add a readme" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval,
      permission: "ask-each",
    });
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(requestApproval.mock.calls[0]?.[0]?.title).toBe("write_file");
    expect(writeTool.execute).not.toHaveBeenCalled(); // eslint-disable-line @typescript-eslint/unbound-method -- vi.fn keeps no `this`
    expect(result.error).toBeUndefined();
  });

  it("reports a child failure instead of surfacing it as the parent's own error", async () => {
    const turns = [
      turn({
        toolCalls: [
          {
            id: "c1",
            name: SUBAGENT_TOOL_NAME,
            arguments: JSON.stringify({ description: "boom", prompt: "do it" }),
          },
        ],
      }),
      turn({ content: "", error: "provider down" }),
      turn({ content: "I could not finish that." }),
    ];
    const stream = vi.fn(() => Promise.resolve(turns.shift() ?? turn({ content: "Done" })));
    const runner = new AgentRunner({ stream } as never, { list: () => [readTool, agentTool] });
    const result = await runner.run({
      config,
      apiKey: "key",
      history: [{ role: "user", content: "go" }],
      workspaceNames: ["project"],
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: () => Promise.resolve(true),
    });
    // The parent kept going and produced its own answer, flagged incomplete.
    expect(result.content).toContain("could not finish");
    expect(result.unresolvedFailures?.[0]).toMatch(/subagent "boom"/);
  });
});
