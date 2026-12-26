// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_STORED_DELTA_EVENTS,
  MAX_VISIBLE_SEGMENT_CHARS,
  MAX_VISIBLE_SEGMENTS,
  MAX_VISIBLE_TOTAL_CHARS,
  TRACE_MAX_RECORDS,
  TRACE_RETENTION_DAYS,
  traceRecordSchema,
  type TraceRecord,
} from "../trace-types";

const { beginTrace, activeTraceFor, completeTrace } = await import("../trace-recorder");
const { useTraceStore } = await import("../trace-store");

// In-memory structured storage so recorder flushes and retention stay pure.
const storageData = new Map<string, TraceRecord>();
vi.mock("../../../runtime/structured-storage", () => ({
  getStructuredStorage: () => ({
    read: (_entity: string, id: string) => Promise.resolve(storageData.get(id)),
    readAll: () => Promise.resolve([...storageData.values()]),
    write: (_entity: string, id: string, data: TraceRecord) =>
      Promise.resolve(storageData.set(id, data)),
    delete: (_entity: string, id: string) => Promise.resolve(storageData.delete(id)),
    deleteMany: (_entity: string, ids: string[]) =>
      Promise.resolve(ids.forEach((id) => storageData.delete(id))),
  }),
}));

// Deterministic monotonic clock.
let now = 1_000;
const advance = (ms: number) => {
  now += ms;
};

beforeEach(() => {
  now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  storageData.clear();
  useTraceStore.setState({ traces: {}, traceIdByMessage: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("TraceRecorder", () => {
  it("records chunk timing: seq, gap stats, ttfb and tokens/s", () => {
    const trace = beginTrace("conversation-1", { providerId: "p1", modelId: "m1", mode: "ask" });
    advance(120);
    trace.recordDelta("text", 10); // ttfb = 120
    advance(30);
    trace.recordDelta("text", 20); // gap 30
    advance(70);
    trace.recordDelta("text", 30); // gap 70
    trace.recordUsage(100); // outputTokens
    trace.attachMessages(["message-1"]);
    completeTrace("conversation-1", "completed");

    const snapshot = trace.snapshot();
    expect(snapshot.metrics.ttfbMs).toBe(120);
    expect(snapshot.metrics.chunkCount).toBe(3);
    expect(snapshot.metrics.avgGapMs).toBe(50); // (30+70)/2
    expect(snapshot.metrics.maxGapMs).toBe(70);
    expect(snapshot.metrics.p95GapMs).toBe(70);
    expect(snapshot.metrics.outputTokens).toBe(100);
    expect(snapshot.status).toBe("completed");
    expect(snapshot.messageIds).toEqual(["message-1"]);

    // Correlation (§20): one trace id binds conversation + messages.
    const events = snapshot.events;
    expect(events[0]?.kind).toBe("turn.started");
    expect(events.some((event) => event.kind === "first-token")).toBe(true);
    expect(events.at(-1)?.kind).toBe("turn.completed");
    for (let index = 1; index < events.length; index += 1) {
      expect(events[index]!.seq).toBe(events[index - 1]!.seq + 1);
    }
  });

  it("caps stored delta events while aggregate stats keep counting (§27/§28)", () => {
    const trace = beginTrace("conversation-1");
    for (let index = 0; index < MAX_STORED_DELTA_EVENTS + 300; index += 1) {
      advance(2);
      trace.recordDelta("text", 5);
    }
    const snapshot = trace.snapshot();
    expect(snapshot.metrics.chunkCount).toBe(MAX_STORED_DELTA_EVENTS + 300);
    const deltaEvents = snapshot.events.filter((event) => event.kind === "stream.delta");
    expect(deltaEvents.length).toBeLessThanOrEqual(MAX_STORED_DELTA_EVENTS);
    // Original per-event timing is preserved, never re-timestamped.
    expect(deltaEvents[0]?.deltaMs).toBeGreaterThanOrEqual(0);
  });

  it("tracks tool duration and failures with error categories (§25)", () => {
    const trace = beginTrace("conversation-1");
    advance(50);
    trace.toolStarted("call-1", "read_file");
    advance(220);
    trace.toolSettled("call-1", { success: true, durationMs: 220 });
    trace.toolStarted("call-2", "write_file");
    advance(90);
    trace.toolSettled("call-2", {
      success: false,
      durationMs: 90,
      errorCategory: "permission_denied",
    });
    completeTrace("conversation-1", "failed");

    const snapshot = trace.snapshot();
    const tools = Object.fromEntries(snapshot.tools.map((tool) => [tool.toolCallId, tool]));
    expect(tools["call-1"]?.status).toBe("ok");
    expect(tools["call-1"]?.durationMs).toBe(220);
    expect(tools["call-2"]?.status).toBe("error");
    expect(tools["call-2"]?.errorCategory).toBe("permission_denied");
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "tool.completed", toolCallId: "call-1", durationMs: 220 }),
    );
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "tool.failed", status: "error", toolCallId: "call-2" }),
    );
  });

  it("measures approval wait between requested and resolved (§24)", () => {
    const trace = beginTrace("conversation-1");
    advance(100);
    trace.approvalRequested("call-1", "run_command");
    advance(1_500);
    trace.approvalResolved("granted", "call-1");

    const snapshot = trace.snapshot();
    expect(snapshot.metrics.approvalWaitMs).toBeGreaterThanOrEqual(1_400);
    expect(snapshot.metrics.approvalWaitMaxMs).toBeGreaterThanOrEqual(1_400);
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "approval.requested", toolCallId: "call-1" }),
    );
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "approval.granted", toolCallId: "call-1" }),
    );
  });

  it("records a denied approval span with its own wait (§24)", () => {
    const trace = beginTrace("conversation-1");
    advance(50);
    trace.approvalRequested("call-deny", "write_file");
    advance(800);
    trace.approvalResolved("denied", "call-deny");
    completeTrace("conversation-1", "completed");

    const snapshot = trace.snapshot();
    expect(snapshot.metrics.approvalCount).toBe(1);
    expect(snapshot.metrics.approvalWaitMaxMs).toBeGreaterThanOrEqual(700);
    expect(snapshot.approvals).toEqual([
      expect.objectContaining({
        toolCallId: "call-deny",
        decision: "denied",
        durationMs: expect.any(Number) as number,
      }),
    ]);
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({
        kind: "approval.denied",
        toolCallId: "call-deny",
        status: "cancelled",
      }),
    );
  });

  it("isolates consecutive approval spans — second wait excludes in-between time (§24)", () => {
    const trace = beginTrace("conversation-1");
    advance(100);
    trace.approvalRequested("call-1", "run_command");
    advance(2_000);
    trace.approvalResolved("granted", "call-1");
    // 8s of tool execution + model streaming between the two approvals: this
    // must NOT leak into the second approval's wait.
    advance(8_000);
    trace.toolStarted("call-tool", "read_file");
    trace.recordDelta("text", 42);
    trace.toolSettled("call-tool", { success: true, durationMs: 20 });
    trace.approvalRequested("call-2", "write_file");
    advance(3_000);
    trace.approvalResolved("granted", "call-2");
    completeTrace("conversation-1", "completed");

    const snapshot = trace.snapshot();
    const spans = snapshot.approvals ?? [];
    expect(spans).toHaveLength(2);
    expect(spans[0]?.durationMs).toBeGreaterThanOrEqual(1_900);
    expect(spans[1]?.durationMs).toBeGreaterThanOrEqual(2_900);
    expect(spans[1]?.durationMs).toBeLessThan(8_000); // excludes the 8s gap
    expect(snapshot.metrics.approvalCount).toBe(2);
    expect(snapshot.metrics.approvalWaitTotalMs).toBe(
      spans[0]!.durationMs! + spans[1]!.durationMs!,
    );
    expect(snapshot.metrics.approvalWaitMaxMs).toBe(
      Math.max(spans[0]!.durationMs!, spans[1]!.durationMs!),
    );
    expect(snapshot.metrics.approvalWaitAvgMs).toBe(
      Math.round((spans[0]!.durationMs! + spans[1]!.durationMs!) / 2),
    );
  });

  it("keeps a pending approval span pending when the turn stops mid-approval (§24)", () => {
    const trace = beginTrace("conversation-1");
    advance(40);
    trace.approvalRequested("call-stopped", "apply_patch");
    advance(500);
    completeTrace("conversation-1", "stopped");

    const snapshot = trace.snapshot();
    expect(snapshot.approvals).toEqual([
      expect.objectContaining({ toolCallId: "call-stopped", decision: "pending" }),
    ]);
    // Pending approvals never contribute wait metrics.
    expect(snapshot.metrics.approvalCount).toBeUndefined();
    expect(snapshot.metrics.approvalWaitMs).toBeUndefined();
  });

  it("resolves without a span when the recorder never saw the request", () => {
    const trace = beginTrace("conversation-1");
    trace.approvalResolved("granted", "call-unknown");
    const snapshot = trace.snapshot();
    expect(snapshot.approvals).toBeUndefined();
    expect(snapshot.events).toContainEqual(
      expect.objectContaining({ kind: "approval.granted", toolCallId: "call-unknown" }),
    );
    // No duration is fabricated for an unseen span.
    const granted = snapshot.events.find((event) => event.kind === "approval.granted");
    expect(granted?.durationMs).toBeUndefined();
  });

  it("stamps independent starts for a queued approval batch (§24)", () => {
    const trace = beginTrace("conversation-1");
    advance(60);
    trace.approvalRequested("call-a", "write_file");
    trace.approvalRequested("call-b", "run_command");
    advance(1_000);
    trace.approvalResolved("granted", "call-a");
    advance(2_000);
    trace.approvalResolved("granted", "call-b");
    completeTrace("conversation-1", "completed");

    const spans = Object.fromEntries(
      (trace.snapshot().approvals ?? []).map((span) => [span.toolCallId, span]),
    );
    // call-b was requested at the same moment as call-a: its wait measures
    // from that shared request, not from call-a's resolution.
    expect(spans["call-b"]?.durationMs).toBeGreaterThanOrEqual(2_900);
    expect(trace.snapshot().metrics.approvalCount).toBe(2);
  });

  it("maps chunk timing onto the final text via cumulative offsets (§25/§26)", () => {
    const trace = beginTrace("conversation-offsets");
    advance(30);
    trace.recordDelta("text", 12); // offset 0
    advance(10);
    trace.recordDelta("text", 8); // offset 12
    advance(10);
    trace.recordDelta("tool-call-arguments", 40); // no offset — not message text
    advance(10);
    trace.recordDelta("text", 5); // offset 20
    completeTrace("conversation-offsets", "completed");

    const textDeltas = trace
      .snapshot()
      .events.filter((event) => event.kind === "stream.delta" && event.summary === "text");
    expect(textDeltas.map((event) => event.offset)).toEqual([0, 12, 20]);
    expect(textDeltas.at(-1)?.size).toBe(5);
    const argsDelta = trace
      .snapshot()
      .events.find(
        (event) => event.kind === "stream.delta" && event.summary === "tool-call-arguments",
      );
    expect(argsDelta?.offset).toBeUndefined();
  });

  it("never carries content or hidden reasoning — metadata only (§23/§26)", () => {
    const trace = beginTrace("conversation-1");
    trace.recordDelta("text", 42);
    trace.toolStarted("call-1", "read_file");
    trace.toolSettled("call-1", {
      success: true,
      durationMs: 10,
      inputSummary: "args: path",
      outputSummary: "128 chars · 3 lines",
    });
    completeTrace("conversation-1", "completed");

    const allowedKeys = new Set([
      "seq",
      "at",
      "receivedAt",
      "deltaMs",
      "kind",
      "status",
      "toolCallId",
      "browserSessionId",
      "summary",
      "size",
      "durationMs",
      "offset",
    ]);
    const snapshotJson = JSON.stringify(trace.snapshot());
    for (const event of trace.snapshot().events) {
      for (const key of Object.keys(event)) expect(allowedKeys.has(key)).toBe(true);
    }
    // Reasoning kinds exist ONLY when a provider explicitly returns them; the
    // recorder cannot invent them, and none were recorded here.
    expect(snapshotJson).not.toContain("reasoning");
    expect(snapshotJson).not.toContain("chain");
  });

  it("finalizes once; later events are ignored and the snapshot validates", () => {
    const trace = beginTrace("conversation-1");
    completeTrace("conversation-1", "stopped");
    const eventsAfterFinalize = trace.snapshot().events.length;
    trace.record("usage");
    completeTrace("conversation-1", "completed");
    expect(trace.snapshot().events.length).toBe(eventsAfterFinalize);
    expect(trace.snapshot().status).toBe("stopped");

    const parsed = traceRecordSchema.safeParse(trace.snapshot());
    expect(parsed.success).toBe(true);
  });

  it("is keyed per conversation and a new turn retires the stale recorder", () => {
    beginTrace("conversation-1");
    expect(activeTraceFor("conversation-1")).toBeDefined();
    completeTrace("conversation-1", "completed");
    expect(activeTraceFor("conversation-1")).toBeUndefined();

    beginTrace("conversation-1");
    const stale = activeTraceFor("conversation-1");
    beginTrace("conversation-1"); // supersedes the running one
    expect(stale?.snapshot().status).toBe("stopped");
  });
});

describe("trace store retention (§27)", () => {
  it("prunes expired, dead-running and over-cap traces", async () => {
    const day = 24 * 60 * 60 * 1000;
    const make = (
      id: string,
      startedAtDaysAgo: number,
      status: TraceRecord["status"],
    ): TraceRecord => ({
      id,
      version: 1,
      conversationId: "conversation-1",
      messageIds: [`message-${id}`],
      requestIds: [],
      startedAt: Date.now() - startedAtDaysAgo * day,
      status,
      events: [],
      tools: [],
      metrics: {},
    });
    const fresh = make("fresh", 1, "completed");
    const expired = make("expired", TRACE_RETENTION_DAYS + 2, "completed");
    const deadRunning = make("dead-running", 0, "running");
    for (let index = 0; index < TRACE_MAX_RECORDS; index += 1) {
      storageData.set(`bulk-${index}`, make(`bulk-${index}`, 3, "completed"));
    }
    storageData.set("fresh", fresh);
    storageData.set("expired", expired);
    storageData.set("dead-running", deadRunning);

    await useTraceStore.getState().cleanupRetention();

    const remaining = [...storageData.keys()];
    expect(remaining).toContain("fresh");
    expect(remaining).not.toContain("expired");
    expect(remaining).not.toContain("dead-running");
    expect(remaining.length).toBeLessThanOrEqual(TRACE_MAX_RECORDS);
  });
});

describe("TraceRecorder visible output sample (§27)", () => {
  it("captures bounded, ordered segments of the visible text stream", () => {
    const trace = beginTrace("conversation-visible");
    advance(50);
    trace.appendVisibleText("Hello ");
    advance(10);
    trace.appendVisibleText("world");
    completeTrace("conversation-visible", "completed");

    const visible = trace.snapshot().visibleOutput;
    expect(visible).toBeDefined();
    expect(visible?.segments.map((segment) => segment.text).join("")).toBe("Hello world");
    expect(visible?.totalChars).toBe("Hello world".length);
    expect(visible?.truncated).toBe(false);
    expect(visible?.segments[0]?.at).toBe(50);
    // The persisted record passes schema validation (segment caps included).
    expect(() => traceRecordSchema.parse(trace.snapshot())).not.toThrow();
  });

  it("redacts secret-shaped strings before storage", () => {
    const trace = beginTrace("conversation-redact");
    trace.appendVisibleText("key sk-abcdefghijklmnop1234 leaked");
    completeTrace("conversation-redact", "completed");

    const visible = trace.snapshot().visibleOutput;
    const joined = visible?.segments.map((segment) => segment.text).join("") ?? "";
    expect(joined).not.toContain("sk-abcdefghijklmnop1234");
    expect(joined).toContain("[REDACTED]");
  });

  it.each([
    ["sk-", "abcdef", "ghijklmnop"],
    ["bEaReR ", "abcde", "fghijklmnop=="],
  ])("redacts %s across deltas even when a flush splits the value", async (prefix, first, rest) => {
    const trace = beginTrace("conversation-split");
    trace.appendVisibleText("start " + prefix.slice(0, 2));
    trace.appendVisibleText(prefix.slice(2) + first);
    await trace.flush();
    const partial = storageData.get(trace.traceId)?.visibleOutput;
    trace.appendVisibleText(rest + " end");
    completeTrace("conversation-split", "completed");
    const complete = storageData.get(trace.traceId)?.visibleOutput;

    expect(partial?.segments.map(({ text }) => text).join("")).toBe("start [REDACTED]");
    expect(complete?.segments.map(({ text }) => text).join("")).toBe("start [REDACTED] end");
    expect(complete?.totalChars).toBe(("start " + prefix + first + rest + " end").length);
  });

  it("redacts a key that spans two visible segments", () => {
    const trace = beginTrace("conversation-boundary");
    const prefix = "x".repeat(MAX_VISIBLE_SEGMENT_CHARS - 6) + " ";
    trace.appendVisibleText(prefix + "sk-abcdefghijklmnop end");
    completeTrace("conversation-boundary", "completed");
    const sample = trace.snapshot().visibleOutput;
    expect(sample?.segments.map(({ text }) => text).join("")).toBe(prefix + "[REDACTED] end");
  });

  it.each(["sk-", "Bearer "])("redacts %s after a word-ending delta", async (marker) => {
    const trace = beginTrace("conversation-adjacent");
    trace.appendVisibleText("prefix");
    trace.appendVisibleText(marker[0] ?? "");
    trace.appendVisibleText(marker.slice(1) + "abc");
    await trace.flush();
    const partial = storageData.get(trace.traceId)?.visibleOutput;
    trace.appendVisibleText("defghijklmnop end");
    completeTrace("conversation-adjacent", "completed");
    const final = storageData.get(trace.traceId)?.visibleOutput;
    expect(partial?.segments.map(({ text }) => text).join("")).toBe("prefix[REDACTED]");
    expect(final?.segments.map(({ text }) => text).join("")).toBe("prefix[REDACTED] end");
  });

  it("preserves ordinary task identifiers across delta boundaries", () => {
    const trace = beginTrace("conversation-task");
    trace.appendVisibleText("task-123 ta");
    trace.appendVisibleText("sk-with-a-long-label");
    completeTrace("conversation-task", "completed");
    const sample = storageData.get(trace.traceId)?.visibleOutput;
    expect(sample?.segments.map(({ text }) => text).join("")).toBe(
      "task-123 task-with-a-long-label",
    );
  });

  it("limits a single large delta and keeps counting after truncation", () => {
    const trace = beginTrace("conversation-huge-delta");
    trace.appendVisibleText("x".repeat(10_000));
    trace.appendVisibleText("more");
    completeTrace("conversation-huge-delta", "completed");
    const sample = trace.snapshot().visibleOutput;
    expect(sample?.segments.map(({ text }) => text).join("")).toHaveLength(MAX_VISIBLE_TOTAL_CHARS);
    expect(sample).toMatchObject({ totalChars: 10_004, truncated: true });
  });

  it("does not expose a key prefix at the truncation boundary", () => {
    const trace = beginTrace("conversation-truncated-key");
    trace.appendVisibleText("x".repeat(MAX_VISIBLE_TOTAL_CHARS - 8) + " sk-abcd");
    trace.appendVisibleText("efghijklmnop");
    completeTrace("conversation-truncated-key", "completed");
    const sample = trace.snapshot().visibleOutput;
    expect(sample?.truncated).toBe(true);
    const joined = sample?.segments.map(({ text }) => text).join("") ?? "";
    expect(joined).not.toContain("abcd");
    expect(joined.length).toBeLessThanOrEqual(MAX_VISIBLE_TOTAL_CHARS);
  });

  it("enforces segment and total caps and flags truncation", () => {
    const trace = beginTrace("conversation-caps");
    // Far more content than the caps allow.
    for (let index = 0; index < 200; index += 1) {
      trace.appendVisibleText("x".repeat(50));
    }
    completeTrace("conversation-caps", "completed");

    const visible = trace.snapshot().visibleOutput;
    expect(visible?.segments.length).toBeLessThanOrEqual(MAX_VISIBLE_SEGMENTS);
    for (const segment of visible?.segments ?? []) {
      expect(segment.text.length).toBeLessThanOrEqual(MAX_VISIBLE_SEGMENT_CHARS);
    }
    const stored =
      visible?.segments.reduce((total, segment) => total + segment.text.length, 0) ?? 0;
    expect(stored).toBeLessThanOrEqual(MAX_VISIBLE_TOTAL_CHARS);
    expect(visible?.truncated).toBe(true);
    expect(visible?.totalChars).toBe(200 * 50);
    expect(() => traceRecordSchema.parse(trace.snapshot())).not.toThrow();
  });

  it("never appears when no visible text streamed", () => {
    const trace = beginTrace("conversation-silent");
    trace.recordDelta("tool-call-arguments", 12);
    completeTrace("conversation-silent", "completed");
    expect(trace.snapshot().visibleOutput).toBeUndefined();
  });
});
