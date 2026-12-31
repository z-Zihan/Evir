import { describe, expect, it } from "vitest";

import {
  activityRowFrom,
  initialLive,
  liveReducer,
  type Approval,
  type LiveState,
} from "../src/webview/ui/live-state";

const pending: Approval = { requestId: "a", title: "Edit", detail: "file", risk: "write" };
const active: LiveState = {
  streamId: "current",
  streamSessionId: "one",
  streamText: "partial reply",
  approvals: [pending],
  activity: [{ seq: 1, kind: "tool-started", tool: "edit" }],
  status: { text: "Retrying", level: "warning" },
};

describe("live stream", () => {
  it("replaces the run and its cards while keeping the notice", () => {
    const next = liveReducer(active, { type: "stream-start", messageId: "next", sessionId: "two" });
    expect(next).toStrictEqual({
      ...initialLive,
      streamId: "next",
      streamSessionId: "two",
      status: active.status,
    });
    expect(
      liveReducer(next, { type: "stream-start", messageId: "draft" }).streamSessionId,
    ).toBeUndefined();
  });

  it("treats a shorter delta as a complete snapshot", () => {
    const next = liveReducer(active, {
      type: "stream-delta",
      messageId: "current",
      content: "new",
    });
    expect(next).toStrictEqual({ ...active, streamText: "new" });
  });

  it("ignores the late end of a replaced run", () => {
    const next = liveReducer(active, { type: "stream-end", messageId: "old", status: "stopped" });
    expect(next).toBe(active);
  });

  it("keeps the next reply live if a stopped run's end repeats in the same session", () => {
    const old = { sessionId: "one", messageId: "current" };
    const finalSnapshot = liveReducer(active, {
      type: "stream-delta",
      ...old,
      content: "previous reply in full",
    });
    const end = { type: "stream-end", ...old, status: "stopped" } as const;
    const stopped = liveReducer(finalSnapshot, end);
    const next = { sessionId: "one", messageId: "next" };
    const started = liveReducer(stopped, { type: "stream-start", ...next });
    expect(started.streamText).toBe("");
    const reply = liveReducer(started, { type: "stream-delta", ...next, content: "new reply" });
    expect(reply.streamText).toBe("new reply");
    expect(reply.streamId).toBe(next.messageId);
    expect(liveReducer(reply, end)).toBe(reply);
  });

  it("clears the current reply and approvals but retains activity and notice on error", () => {
    const next = liveReducer(active, { type: "stream-end", messageId: "current", status: "error" });
    expect(next).toStrictEqual({
      ...active,
      streamId: undefined,
      streamSessionId: undefined,
      streamText: "",
      approvals: [],
    });
  });

  it("also clears pending approvals when no start was observed", () => {
    const previous = { ...initialLive, approvals: [pending] };
    const next = liveReducer(previous, {
      type: "stream-end",
      messageId: "unseen",
      status: "complete",
    });
    expect(next.approvals).toEqual([]);
  });
});

describe("approval and activity cards", () => {
  it("replaces an approval by request id and moves it to the end", () => {
    const other = { ...pending, requestId: "b" };
    const previous = { ...active, approvals: [pending, other] };
    const updated: Approval = { ...pending, title: "Run", detail: "command", risk: "execute" };
    const next = liveReducer(previous, { type: "approval", ...updated });
    expect(next.approvals).toStrictEqual([other, updated]);
    expect(previous.approvals).toStrictEqual([pending, other]);
  });

  it("preserves a negative decision, label and reason without a tool name", () => {
    const row = activityRowFrom({
      type: "activity",
      seq: 0,
      event: "subagent-completed",
      label: "Research",
      reason: "Stopped",
      approved: false,
    });
    expect(row).toStrictEqual({
      seq: 0,
      kind: "subagent-completed",
      tool: "",
      label: "Research",
      risk: undefined,
      approved: false,
      reason: "Stopped",
    });
  });

  it("replaces an activity row by sequence, keeping other rows for the same tool", () => {
    const other = { seq: 2, kind: "approval-waiting", tool: "edit" };
    const previous = { ...active, activity: [...active.activity, other] };
    const next = liveReducer(previous, {
      type: "activity",
      seq: 1,
      event: "tool-completed",
      tool: "edit",
      risk: "write",
    });
    expect(next.activity).toEqual([
      other,
      { seq: 1, kind: "tool-completed", tool: "edit", risk: "write" },
    ]);
    expect(previous.activity).toEqual([...active.activity, other]);
  });
});

describe("other host events", () => {
  it("replaces only the notice and leaves its host code out of live state", () => {
    const next = liveReducer(active, {
      type: "notice",
      message: "Saved",
      code: "configured",
      level: "info",
    });
    expect(next).toStrictEqual({ ...active, status: { text: "Saved", level: "info" } });
  });

  it("preserves identity for a dialog event", () => {
    expect(liveReducer(active, { type: "open-settings" })).toBe(active);
  });
});
