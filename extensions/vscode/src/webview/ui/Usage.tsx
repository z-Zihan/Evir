/**
 * Token usage display. Pure (no host messaging, no path aliases) so it renders in unit tests;
 * the reset button that posts to the host lives with the settings dialog.
 */
import type { Strings } from "../../localization";
import { formatTokens, type UsageTotals } from "../../usage";

type UsageLabels = Pick<Strings, "usageSession" | "usageTotal" | "usageTokens" | "usageNone">;

/** Fills `{total}` / `{input}` / `{output}` / `{calls}` in a usage template. */
export function usageText(template: string, totals: UsageTotals): string {
  return template
    .replace("{total}", formatTokens(totals.totalTokens))
    .replace("{input}", formatTokens(totals.inputTokens))
    .replace("{output}", formatTokens(totals.outputTokens))
    .replace("{calls}", String(totals.calls));
}

/** Suffix for a history row (" · 12k tokens"); empty when the conversation has no usage. */
export function sessionUsageSuffix(labels: UsageLabels, totals: UsageTotals | undefined): string {
  return totals && totals.calls > 0 ? ` · ${usageText(labels.usageTokens, totals)}` : "";
}

/** Status line under the composer. Renders nothing until a call of this conversation reported usage. */
export function UsageStatus({ usage, labels }: { usage: UsageTotals; labels: UsageLabels }) {
  if (usage.calls === 0) return null;
  return (
    <p id="usage-status" className="px-1 pt-1 text-[11px] text-muted tabular-nums">
      {usageText(labels.usageSession, usage)}
    </p>
  );
}

/** The all-time line on the settings page. */
export function UsageTotalLine({ total, labels }: { total: UsageTotals; labels: UsageLabels }) {
  return (
    <p id="usage-total" className="text-[12.5px] tabular-nums">
      {total.calls > 0 ? usageText(labels.usageTotal, total) : labels.usageNone}
    </p>
  );
}
