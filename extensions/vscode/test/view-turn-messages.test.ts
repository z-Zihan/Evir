import { describe, expect, it } from "vitest";
import type { AgentActivityEvent } from "../src/agent-runner";
import { activityMessage, modelOptions, turnOutcome } from "../src/view-turn-messages";

describe("modelOptions", () => {
  it("omits the options object at defaults", () => {
    expect(modelOptions({ reasoningEffort: "off" })).toBeUndefined();
  });

  it("keeps a zero temperature without sending an off reasoning effort", () => {
    expect(modelOptions({ reasoningEffort: "off", temperature: 0 })).toStrictEqual({
      temperature: 0,
    });
  });

  it("omits an unset temperature even when reasoning is enabled", () => {
    expect(modelOptions({ reasoningEffort: "low" })).toStrictEqual({ reasoningEffort: "low" });
  });

  it("passes through both controls at their upper bounds", () => {
    const profile = { reasoningEffort: "high", temperature: 2 } as const;
    expect(modelOptions(profile)).toStrictEqual(profile);
  });
});

type ActivityFields = Omit<ReturnType<typeof activityMessage>, "type" | "event" | "seq">;
const activities: [AgentActivityEvent, ActivityFields][] = [
  [{ kind: "tool-started", tool: "read", risk: "read" }, { tool: "read" }],
  [{ kind: "tool-completed", tool: "read" }, { tool: "read" }],
  [
    { kind: "tool-failed", tool: "edit", reason: "denied" },
    { tool: "edit", reason: "denied" },
  ],
  [
    { kind: "approval-waiting", tool: "run", risk: "execute" },
    { tool: "run", risk: "execute" },
  ],
  [
    { kind: "approval-resolved", tool: "run", approved: false },
    { tool: "run", approved: false },
  ],
  [
    { kind: "subagent-started", tool: "delegate", label: "review" },
    { tool: "agent", label: "review" },
  ],
  [
    { kind: "subagent-completed", tool: "delegate", label: "review", approved: false },
    { tool: "agent", label: "review", approved: false },
  ],
  [{ kind: "verification", summary: "internal summary" }, {}],
];

it.each(activities)("activityMessage exposes only timeline fields for %j", (event, fields) => {
  expect(activityMessage(event, 7)).toStrictEqual({
    type: "activity",
    event: event.kind,
    seq: 7,
    ...fields,
  });
});

describe("turnOutcome on cancellation", () => {
  it("preserves partial output and hides cancellation errors when aborted by the host", () => {
    const result = { content: "partial", stopped: false, error: "cancelled" };
    expect(turnOutcome(result, true, "Stopped.")).toStrictEqual({
      status: "stopped",
      finalContent: "partial",
      error: undefined,
      unresolved: [],
    });
  });

  it("uses the localized fallback when the provider stops before the first token", () => {
    const result = { content: "", stopped: true, error: "cancelled", unresolvedFailures: ["edit"] };
    expect(turnOutcome(result, false, "已停止")).toStrictEqual({
      status: "stopped",
      finalContent: "已停止",
      error: undefined,
      unresolved: ["edit"],
    });
  });
});

describe("turnOutcome on completion or failure", () => {
  it("prioritizes an error over unresolved tools and keeps the transcript error prefix", () => {
    const result = { content: "", stopped: false, error: "timeout", unresolvedFailures: ["run"] };
    expect(turnOutcome(result, false, "Stopped.")).toStrictEqual({
      status: "error",
      finalContent: "Error: timeout",
      error: "timeout",
      unresolved: ["run"],
    });
  });

  it("keeps streamed content instead of overwriting it with an error", () => {
    const result = { content: "partial", stopped: false, error: "timeout" };
    expect(turnOutcome(result, false, "Stopped.").finalContent).toBe("partial");
  });

  it("marks an answer incomplete without deduplicating unresolved tools for the caller", () => {
    const result = { content: "answer", stopped: false, unresolvedFailures: ["run", "run"] };
    expect(turnOutcome(result, false, "Stopped.")).toStrictEqual({
      status: "incomplete",
      finalContent: "answer",
      error: undefined,
      unresolved: ["run", "run"],
    });
  });

  it("leaves an empty, successful answer empty", () => {
    expect(turnOutcome({ content: "", stopped: false }, false, "Stopped.")).toStrictEqual({
      status: "complete",
      finalContent: "",
      error: undefined,
      unresolved: [],
    });
  });
});
