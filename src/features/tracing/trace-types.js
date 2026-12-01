/**
 * LLM turn trace model (§19-32): one TraceRecord per assistant turn, capturing
 * provider request/stream chunk timing, tool executions, approval waits and
 * outcome — all correlated by traceId/conversationId/messageId/runId.
 *
 * Privacy contract (§23, §26, §27): events carry metadata — kinds, sizes,
 * timings, tool names, statuses. The user-VISIBLE text stream is additionally
 * sampled into a bounded, redacted `visibleOutput` section so 运行详情 can show
 * what the model actually returned to the user. NEVER recorded: hidden
 * chain-of-thought, reasoning streams, tool payloads, raw provider payloads,
 * secrets (secret-shaped strings are redacted before storage). Private-session
 * traces stay in memory and are never persisted.
 */
import { z } from "zod";
export const TRACE_EVENT_KINDS = [
    "turn.started",
    "request.started",
    "request.retry",
    "first-token",
    "stream.delta",
    "stream.reasoning-delta",
    "tool-call.created",
    "tool.started",
    "tool.completed",
    "tool.failed",
    "approval.requested",
    "approval.granted",
    "approval.denied",
    "usage",
    "knowledge.retrieved",
    "stream.completed",
    "stream.error",
    "turn.completed",
    "turn.failed",
];
/** Visible-output sample caps (§27): bounded, redacted, display-only. */
export const MAX_VISIBLE_SEGMENTS = 24;
export const MAX_VISIBLE_SEGMENT_CHARS = 160;
export const MAX_VISIBLE_TOTAL_CHARS = 3_000;
export const traceEventSchema = z.object({
    seq: z.number().int().nonnegative(),
    at: z.number().nonnegative(),
    receivedAt: z.number().int().nonnegative(),
    deltaMs: z.number().nonnegative(),
    kind: z.enum(TRACE_EVENT_KINDS),
    status: z.enum(["ok", "error", "cancelled"]).optional(),
    toolCallId: z.string().optional(),
    browserSessionId: z.string().optional(),
    summary: z.string().optional(),
    size: z.number().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
    offset: z.number().nonnegative().optional(),
});
export const traceToolSummarySchema = z.object({
    toolCallId: z.string(),
    toolName: z.string(),
    startedAt: z.number().int().nonnegative(),
    completedAt: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
    status: z.enum(["running", "ok", "error", "cancelled"]),
    errorCategory: z.string().optional(),
    inputSummary: z.string().optional(),
    outputSummary: z.string().optional(),
});
export const traceVisibleSegmentSchema = z.object({
    at: z.number().nonnegative(),
    text: z.string().max(MAX_VISIBLE_SEGMENT_CHARS),
});
export const traceVisibleOutputSchema = z.object({
    segments: z.array(traceVisibleSegmentSchema).max(MAX_VISIBLE_SEGMENTS),
    truncated: z.boolean(),
    totalChars: z.number().int().nonnegative(),
});
export const traceApprovalSpanSchema = z.object({
    toolCallId: z.string(),
    toolName: z.string(),
    requestedAt: z.number().int().nonnegative(),
    decision: z.enum(["pending", "granted", "denied"]),
    decidedAt: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
});
export const traceRecordSchema = z.object({
    id: z.string(),
    version: z.literal(1),
    conversationId: z.string(),
    messageIds: z.array(z.string()),
    runId: z.string().optional(),
    providerId: z.string().optional(),
    modelId: z.string().optional(),
    mode: z.string().optional(),
    requestIds: z.array(z.string()),
    startedAt: z.number().int().nonnegative(),
    completedAt: z.number().int().nonnegative().optional(),
    status: z.enum(["running", "completed", "failed", "stopped"]),
    events: z.array(traceEventSchema),
    tools: z.array(traceToolSummarySchema),
    approvals: z.array(traceApprovalSpanSchema).optional(),
    visibleOutput: traceVisibleOutputSchema.optional(),
    metrics: z.object({
        totalDurationMs: z.number().nonnegative().optional(),
        ttfbMs: z.number().nonnegative().optional(),
        streamingDurationMs: z.number().nonnegative().optional(),
        chunkCount: z.number().int().nonnegative().optional(),
        avgGapMs: z.number().nonnegative().optional(),
        maxGapMs: z.number().nonnegative().optional(),
        p95GapMs: z.number().nonnegative().optional(),
        tokensPerSecond: z.number().nonnegative().optional(),
        outputTokens: z.number().nonnegative().optional(),
        approvalCount: z.number().int().nonnegative().optional(),
        approvalWaitTotalMs: z.number().nonnegative().optional(),
        approvalWaitMaxMs: z.number().nonnegative().optional(),
        approvalWaitAvgMs: z.number().nonnegative().optional(),
        approvalWaitMs: z.number().nonnegative().optional(),
    }),
});
/** Bounded per-trace memory: beyond this, deltas only feed aggregate stats. */
export const MAX_STORED_DELTA_EVENTS = 500;
/** Gap sample ceiling for percentile math on very long streams. */
export const MAX_GAP_SAMPLE = 2_048;
/** Retention: traces older than this are dropped on cleanup (§27). */
export const TRACE_RETENTION_DAYS = 14;
/** Hard cap on stored traces per profile storage namespace. */
export const TRACE_MAX_RECORDS = 500;
