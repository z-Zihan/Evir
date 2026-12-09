/**
 * Token usage accounting (pure). Adapters emit `usage` stream events with provider-reported
 * counts; this module folds them into per-call usage and running totals. Nothing here estimates:
 * a call without provider usage does not count.
 */
import type { TokenBreakdown } from "../../../src/core/usage/types";

/** Running totals for a conversation or for the whole extension. */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Model calls that reported usage. */
  calls: number;
}

export const EMPTY_TOTALS: UsageTotals = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  calls: 0,
});

/**
 * Folds one more `usage` event of the same model call into what that call reported so far.
 * Providers send cumulative counts (some on every chunk), so later fields replace earlier ones.
 */
export function mergeCallUsage(
  previous: TokenBreakdown | undefined,
  next: TokenBreakdown,
): TokenBreakdown {
  const merged: TokenBreakdown = { ...previous };
  for (const key of Object.keys(next) as Array<keyof TokenBreakdown>) {
    const value = next[key];
    if (isCount(value)) merged[key] = value;
  }
  return merged;
}

/** True when the call reported at least one usable count. */
export function hasUsage(usage: TokenBreakdown | undefined): usage is TokenBreakdown {
  return Boolean(
    usage &&
    (isCount(usage.inputTokens) || isCount(usage.outputTokens) || isCount(usage.totalTokens)),
  );
}

/**
 * Adds one finished model call to the totals. Calls without usage leave the totals untouched.
 * A missing `totalTokens` falls back to input + output.
 */
export function addCallUsage(totals: UsageTotals, usage: TokenBreakdown | undefined): UsageTotals {
  if (!hasUsage(usage)) return totals;
  const input = isCount(usage.inputTokens) ? usage.inputTokens : 0;
  const output = isCount(usage.outputTokens) ? usage.outputTokens : 0;
  const total = isCount(usage.totalTokens) ? usage.totalTokens : input + output;
  return {
    inputTokens: totals.inputTokens + input,
    outputTokens: totals.outputTokens + output,
    totalTokens: totals.totalTokens + total,
    calls: totals.calls + 1,
  };
}

/** Compact token count: 950, 1.2k, 3.4M. */
export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.max(0, Math.round(count)));
  if (count < 1_000_000) return `${trimDecimal(count / 1000)}k`;
  return `${trimDecimal(count / 1_000_000)}M`;
}

function trimDecimal(value: number): string {
  return (value >= 100 ? value.toFixed(0) : value.toFixed(1)).replace(/\.0$/, "");
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
