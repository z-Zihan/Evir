// Types for selftest-fix-diagnostics.mjs (a plain Node script), so its unit test stays strict.
export interface RecordedRequest {
  at: number;
  messages: unknown[];
}
export interface RecordedCall {
  name: string;
  args: Record<string, unknown>;
  result: string | undefined;
}
export interface FixVerdict {
  ok: boolean;
  product?: boolean;
  label: string;
}
export function startModelRecorder(upstreamBase: string): Promise<{
  baseUrl: string;
  upstreamHost: string;
  requests: RecordedRequest[];
  inflight: () => number;
  close: () => Promise<void>;
}>;
export type Settled<T> =
  { timedOut: true } | { timedOut: false; value: T } | { timedOut: false; error: unknown };
export function settleWithin<T>(promise: Promise<T> | T, ms: number): Promise<Settled<T>>;
export function exitAfterFlush(
  code: number,
  proc?: {
    stdout?: NodeJS.WritableStream & { destroyed?: boolean; writable?: boolean };
    stderr?: NodeJS.WritableStream & { destroyed?: boolean; writable?: boolean };
    exit: (code: number) => void;
  },
): Promise<void>;
export function toolCallsSince(requests: RecordedRequest[], fromIndex: number): RecordedCall[];
export function classifyFix(input: {
  before: string;
  after: string;
  testOk: boolean;
  calls: RecordedCall[];
  relPath: string;
  otherChanges?: string[];
}): FixVerdict;
export function clip(text: unknown, max: number): string;
export function summarizeCall(call: RecordedCall): string;
export function lineDiff(before: string, after: string, context?: number): string;
export function snapshotTree(root: string): Promise<Map<string, string>>;
export function changedFiles(
  beforeTree: Map<string, string>,
  afterTree: Map<string, string>,
  ignore: string,
): string[];
export function redact(text: unknown, secrets: Array<string | undefined>): string;
