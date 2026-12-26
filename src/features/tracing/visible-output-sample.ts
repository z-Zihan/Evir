import { redactLogValue } from "../../core/logging/redaction";
import {
  MAX_VISIBLE_SEGMENT_CHARS,
  MAX_VISIBLE_SEGMENTS,
  MAX_VISIBLE_TOTAL_CHARS,
  type TraceVisibleOutput,
} from "./trace-types";

const SAMPLE_LIMIT = Math.min(
  MAX_VISIBLE_TOTAL_CHARS,
  MAX_VISIBLE_SEGMENTS * MAX_VISIBLE_SEGMENT_CHARS,
);

function redactSample(text: string, deltaStarts: ReadonlySet<number>): string {
  // A flush or the sample cap can split a credential before it reaches the
  // logger's minimum length. Mask short values and trailing token padding too.
  const marker = /sk-|Bearer\s+/gi;
  const keyValue = /[\w-]+/y;
  const bearerValue = /[\w.~+/=-]+/y;
  let masked = "";
  let cursor = 0;
  for (let match = marker.exec(text); match; match = marker.exec(text)) {
    const offset = match.index;
    // Consecutive deltas can meet without a word boundary.
    if (/\w/.test(text.charAt(offset - 1)) && !deltaStarts.has(offset)) continue;
    // Preserve task identifiers even when the provider split "ta" from "sk-123".
    if (/\btask-$/i.test(text.slice(Math.max(0, offset - 3), marker.lastIndex))) continue;
    const value = /^sk-/i.test(match[0]) ? keyValue : bearerValue;
    value.lastIndex = marker.lastIndex;
    if (!value.test(text)) continue;
    masked += text.slice(cursor, offset) + "[REDACTED]";
    cursor = value.lastIndex;
    marker.lastIndex = cursor;
  }
  return redactLogValue(masked + text.slice(cursor)) as string;
}

/**
 * Accumulate only the bounded prefix of the visible stream. Redact across
 * delta boundaries before publishing ANY snapshot or splitting display rows.
 * Once the prefix is full or the turn ends, discard the unredacted buffer.
 */
export class VisibleOutputSample {
  #prefix = "";
  private readonly deltaStarts = new Set<number>();
  private readonly segmentTimes: number[] = [];
  private totalChars = 0;
  private sealedText: string | undefined;

  append(delta: string, origin: number): void {
    this.totalChars += delta.length;
    if (this.sealedText !== undefined || !delta.length) return;
    // Keep only offsets that could start a credential, never extra copies of deltas.
    if (/^[sb]/i.test(delta) && /\w/.test(this.#prefix.slice(-1))) {
      this.deltaStarts.add(this.#prefix.length);
    }
    this.#prefix += delta.slice(0, SAMPLE_LIMIT - this.#prefix.length);
    while (this.segmentTimes.length * MAX_VISIBLE_SEGMENT_CHARS < this.#prefix.length) {
      this.segmentTimes.push(Math.round(performance.now() - origin));
    }
    if (this.#prefix.length === SAMPLE_LIMIT) this.seal();
  }

  seal(): void {
    this.sealedText ??= redactSample(this.#prefix, this.deltaStarts);
    this.deltaStarts.clear();
    this.#prefix = "";
  }

  snapshot(): TraceVisibleOutput | undefined {
    if (!this.totalChars) return undefined;
    const redacted = this.sealedText ?? redactSample(this.#prefix, this.deltaStarts);
    const text = redacted.slice(0, SAMPLE_LIMIT);
    const segments = [];
    for (let offset = 0; offset < text.length; offset += MAX_VISIBLE_SEGMENT_CHARS) {
      segments.push({
        at: this.segmentTimes[segments.length] ?? this.segmentTimes.at(-1) ?? 0,
        text: text.slice(offset, offset + MAX_VISIBLE_SEGMENT_CHARS),
      });
    }
    return {
      segments,
      truncated: this.totalChars > SAMPLE_LIMIT || redacted.length > SAMPLE_LIMIT,
      totalChars: this.totalChars,
    };
  }
}
