import { describe, expect, it, vi } from "vitest";
import { AgentRunner } from "../src/agent-runner";
import type { ProviderTurn } from "../src/provider-client";
import { SUBAGENT_TOOL_NAME } from "../src/subagent";
import {
  addCallUsage,
  EMPTY_TOTALS,
  formatTokens,
  hasUsage,
  mergeCallUsage,
  type UsageTotals,
} from "../src/usage";
import type { ExtensionTool } from "../src/workspace-tools";

describe("usage accounting", () => {
  it("accumulates several model calls", () => {
    let totals: UsageTotals = EMPTY_TOTALS;
    totals = addCallUsage(totals, { inputTokens: 100, outputTokens: 20, totalTokens: 120 });
    totals = addCallUsage(totals, { inputTokens: 300, outputTokens: 50, totalTokens: 350 });
    expect(totals).toEqual({ inputTokens: 400, outputTokens: 70, totalTokens: 470, calls: 2 });
    // The frozen starting value is never mutated.
    expect(EMPTY_TOTALS).toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0, calls: 0 });
  });

  it("does not count calls without usage", () => {
    const start = addCallUsage(EMPTY_TOTALS, { inputTokens: 5, outputTokens: 5 });
    expect(addCallUsage(start, undefined)).toBe(start);
    expect(addCallUsage(start, {})).toBe(start);
    expect(addCallUsage(start, { cachedInputTokens: 10 })).toBe(start);
    expect(hasUsage({ reasoningTokens: 3 })).toBe(false);
  });

  it("handles optional fields: total falls back to input + output, missing sides count as 0", () => {
    expect(addCallUsage(EMPTY_TOTALS, { inputTokens: 7, outputTokens: 3 })).toEqual({
      inputTokens: 7,
      outputTokens: 3,
      totalTokens: 10,
      calls: 1,
    });
    expect(addCallUsage(EMPTY_TOTALS, { outputTokens: 4 })).toEqual({
      inputTokens: 0,
      outputTokens: 4,
      totalTokens: 4,
      calls: 1,
    });
    // A provider total that includes cache tokens wins over input + output.
    expect(
      addCallUsage(EMPTY_TOTALS, { inputTokens: 10, outputTokens: 2, totalTokens: 40 }),
    ).toMatchObject({ totalTokens: 40 });
  });

  it("ignores invalid counts", () => {
    expect(addCallUsage(EMPTY_TOTALS, { inputTokens: -1, outputTokens: Number.NaN })).toBe(
      EMPTY_TOTALS,
    );
    expect(addCallUsage(EMPTY_TOTALS, { inputTokens: 3, outputTokens: -2 })).toMatchObject({
      inputTokens: 3,
      outputTokens: 0,
      totalTokens: 3,
    });
  });

  it("merges repeated usage events of one call (cumulative counts replace earlier ones)", () => {
    const first = mergeCallUsage(undefined, { inputTokens: 50, outputTokens: 1 });
    const merged = mergeCallUsage(first, { outputTokens: 9, totalTokens: Number.NaN });
    expect(merged).toEqual({ inputTokens: 50, outputTokens: 9 });
    expect(first).toEqual({ inputTokens: 50, outputTokens: 1 });
  });

  it("formats compact token counts", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(1000)).toBe("1k");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatTokens(123_456)).toBe("123k");
    expect(formatTokens(3_400_000)).toBe("3.4M");
  });
});

const config = {
  protocolId: "openai-compatible-chat" as const,
  baseUrl: "https://example.com/v1",
  modelId: "tool-model",
};

function turn(values: Partial<ProviderTurn>): ProviderTurn {
  return { content: "", toolCalls: [], completed: true, stopped: false, ...values };
}

function runOptions(onUsage: (usage: unknown) => void, tools: ExtensionTool[]) {
  return {
    config,
    apiKey: "key",
    history: [{ role: "user" as const, content: "go" }],
    workspaceNames: ["repo"],
    signal: new AbortController().signal,
    onDelta: () => undefined,
    requestApproval: () => Promise.resolve(true),
    tools,
    onUsage,
  };
}

describe("AgentRunner usage reporting", () => {
  const readTool: ExtensionTool = {
    name: "read_file",
    description: "Read",
    parameters: { type: "object" },
    risk: "read",
    execute: vi.fn(() => Promise.resolve("contents")),
  };

  it("reports each model call that carried usage, and skips calls without it", async () => {
    const turns = [
      turn({
        toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }],
        usage: { inputTokens: 10, outputTokens: 2 },
      }),
      turn({ toolCalls: [{ id: "c2", name: "read_file", arguments: '{"a":1}' }] }),
      turn({ content: "done", usage: { inputTokens: 30, outputTokens: 5, totalTokens: 35 } }),
    ];
    const provider = { stream: vi.fn(() => Promise.resolve(turns.shift() ?? turn({}))) };
    const onUsage = vi.fn();
    await new AgentRunner(provider, { list: () => [] }).run(runOptions(onUsage, [readTool]));
    expect(onUsage.mock.calls).toEqual([
      [{ inputTokens: 10, outputTokens: 2 }],
      [{ inputTokens: 30, outputTokens: 5, totalTokens: 35 }],
    ]);
  });

  it("still reports usage of a call that ended in an error", async () => {
    const provider = {
      stream: vi.fn(() =>
        Promise.resolve(turn({ error: "boom", completed: false, usage: { inputTokens: 4 } })),
      ),
    };
    const onUsage = vi.fn();
    const result = await new AgentRunner(provider, { list: () => [] }).run(
      runOptions(onUsage, [readTool]),
    );
    expect(result.error).toBe("boom");
    expect(onUsage).toHaveBeenCalledWith({ inputTokens: 4 });
  });

  it("counts sub-agent model calls toward the same run", async () => {
    const agentTool: ExtensionTool = {
      name: SUBAGENT_TOOL_NAME,
      description: "Agent",
      parameters: { type: "object" },
      risk: "read",
      execute: vi.fn(),
    };
    const turns = [
      turn({
        toolCalls: [
          {
            id: "c1",
            name: SUBAGENT_TOOL_NAME,
            arguments: JSON.stringify({ description: "look", prompt: "look around" }),
          },
        ],
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
      // child run
      turn({ content: "child report", usage: { inputTokens: 2, outputTokens: 2 } }),
      // parent final
      turn({ content: "parent done", usage: { inputTokens: 3, outputTokens: 3 } }),
    ];
    const provider = { stream: vi.fn(() => Promise.resolve(turns.shift() ?? turn({}))) };
    const onUsage = vi.fn();
    await new AgentRunner(provider, { list: () => [] }).run(
      runOptions(onUsage, [readTool, agentTool]),
    );
    expect(
      onUsage.mock.calls.map(([usage]) => (usage as { inputTokens: number }).inputTokens),
    ).toEqual([1, 2, 3]);
  });
});
