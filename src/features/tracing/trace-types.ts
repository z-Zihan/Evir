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
] as const;

export type TraceEventKind = (typeof TRACE_EVENT_KINDS)[number];

/** Delta kinds distinguish visible content classes (§22). */
export type TraceDeltaKind = "text" | "reasoning" | "tool-call-arguments";

export interface TraceEventRecord {
  seq: number;
  /** Monotonic ms since the trace origin (performance.now based) — timing math. */
  at: number;
  /** Wall-clock capture preserved for display (Date.now based). */
  receivedAt: number;
  /** Gap from the previous recorded event, monotonic ms. */
  deltaMs: number;
  kind: TraceEventKind;
  status?: "ok" | "error" | "cancelled" | undefined;
  toolCallId?: string | undefined;
  browserSessionId?: string | undefined;
  /** Metadata-only summary (tool names, counts, sizes — never content). */
  summary?: string | undefined;
  /** Payload size in bytes/chars for stream deltas. */
  size?: number | undefined;
  /** Span duration for settled events (tools, requests). */
  durationMs?: number | undefined;
  /**
   * Cumulative char offset within the delta's content class (visible text)
   * when this chunk began arriving — maps chunk timing onto the final
   * message text without storing the text twice (§25/§26).
   */
  offset?: number | undefined;
}

export interface TraceToolSummary {
  toolCallId: string;
  toolName: string;
  startedAt: number;
  completedAt?: number | undefined;
  durationMs?: number | undefined;
  status: "running" | "ok" | "error" | "cancelled";
  errorCategory?: string | undefined;
  inputSummary?: string | undefined;
  outputSummary?: string | undefined;
}

/**
 * One approval span (§24): requested → granted/denied, measured per
 * toolCallId. Each span is independent — the wait between two approvals
 * never absorbs model streaming or tool time that ran in between.
 */
export interface TraceApprovalSpan {
  toolCallId: string;
  toolName: string;
  requestedAt: number;
  decision: "pending" | "granted" | "denied";
  decidedAt?: number | undefined;
  /** request → decision wall-clock duration; undefined while pending. */
  durationMs?: number | undefined;
}

export interface TraceMetrics {
  totalDurationMs?: number | undefined;
  ttfbMs?: number | undefined;
  streamingDurationMs?: number | undefined;
  chunkCount?: number | undefined;
  avgGapMs?: number | undefined;
  maxGapMs?: number | undefined;
  p95GapMs?: number | undefined;
  tokensPerSecond?: number | undefined;
  outputTokens?: number | undefined;
  /** Resolved approval count. */
  approvalCount?: number | undefined;
  approvalWaitTotalMs?: number | undefined;
  approvalWaitMaxMs?: number | undefined;
  approvalWaitAvgMs?: number | undefined;
  /**
   * Longest single approval wait. Retained for older exports; equals
   * approvalWaitMaxMs on traces written after the multi-span fix.
   */
  approvalWaitMs?: number | undefined;
}

/**
 * Bounded sample of the USER-VISIBLE text stream (§27): what the provider
 * returned as visible text, in arrival order with trace-relative timing.
 * Redacted before snapshot publication and capped by segment count/length. Never reasoning, never
 * hidden CoT — only the same text the chat message already shows.
 */
export interface TraceVisibleSegment {
  /** Monotonic ms since trace origin when this segment began arriving. */
  at: number;
  text: string;
}

export interface TraceVisibleOutput {
  segments: TraceVisibleSegment[];
  /** True when caps dropped content from the sample (full text stays in the message). */
  truncated: boolean;
  /** Total visible chars that arrived during the turn (uncapped counter). */
  totalChars: number;
}

/** Visible-output sample caps (§27): bounded, redacted, display-only. */
export const MAX_VISIBLE_SEGMENTS = 24;
export const MAX_VISIBLE_SEGMENT_CHARS = 160;
export const MAX_VISIBLE_TOTAL_CHARS = 3_000;

export interface TraceRecord {
  id: string;
  version: 1;
  conversationId: string;
  messageIds: string[];
  runId?: string | undefined;
  providerId?: string | undefined;
  modelId?: string | undefined;
  mode?: string | undefined;
  requestIds: string[];
  startedAt: number;
  completedAt?: number | undefined;
  status: "running" | "completed" | "failed" | "stopped";
  events: TraceEventRecord[];
  tools: TraceToolSummary[];
  approvals?: TraceApprovalSpan[] | undefined;
  metrics: TraceMetrics;
  visibleOutput?: TraceVisibleOutput | undefined;
}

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
