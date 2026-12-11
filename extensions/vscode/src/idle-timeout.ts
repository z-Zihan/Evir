/**
 * Per-profile provider idle timeout: the longest wait between two streamed events before the
 * call is aborted. Profiles without a value keep the 0.6.0 behaviour (30 s).
 */
export const DEFAULT_IDLE_TIMEOUT_SECONDS = 30;
export const MIN_IDLE_TIMEOUT_SECONDS = 5;
export const MAX_IDLE_TIMEOUT_SECONDS = 600;

export type IdleTimeoutInput = { ok: true; value: number | undefined } | { ok: false };

/** Parses the dialog's text field: blank = default (undefined); otherwise an integer in range. */
export function parseIdleTimeoutInput(raw: string): IdleTimeoutInput {
  const text = raw.trim();
  if (text === "") return { ok: true, value: undefined };
  if (!/^\d+$/.test(text)) return { ok: false };
  const value = Number(text);
  if (value < MIN_IDLE_TIMEOUT_SECONDS || value > MAX_IDLE_TIMEOUT_SECONDS) return { ok: false };
  return { ok: true, value };
}

export function idleTimeoutMs(seconds: number | undefined): number {
  return (seconds ?? DEFAULT_IDLE_TIMEOUT_SECONDS) * 1000;
}
