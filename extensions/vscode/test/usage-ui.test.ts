import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { strings } from "../src/localization";
import { EMPTY_TOTALS } from "../src/usage";
import { sessionUsageSuffix, UsageStatus, UsageTotalLine } from "../src/webview/ui/Usage";

const totals = { inputTokens: 12_000, outputTokens: 345, totalTokens: 12_345, calls: 3 };

describe("usage UI", () => {
  it("shows the conversation status line when usage was reported", () => {
    const html = renderToStaticMarkup(
      createElement(UsageStatus, { usage: totals, labels: strings("en") }),
    );
    expect(html).toContain('id="usage-status"');
    expect(html).toContain("This conversation: 12.3k tokens (in 12k · out 345)");
  });

  it("renders no status line without usage", () => {
    expect(
      renderToStaticMarkup(
        createElement(UsageStatus, { usage: EMPTY_TOTALS, labels: strings("en") }),
      ),
    ).toBe("");
  });

  it("localizes the lines", () => {
    const html = renderToStaticMarkup(
      createElement(UsageStatus, { usage: totals, labels: strings("zh") }),
    );
    expect(html).toContain("本会话：12.3k tokens（输入 12k · 输出 345）");
  });

  it("shows the all-time line, or a placeholder before any usage", () => {
    expect(
      renderToStaticMarkup(createElement(UsageTotalLine, { total: totals, labels: strings("en") })),
    ).toContain("All time: 12.3k tokens (in 12k · out 345) · 3 model calls");
    expect(
      renderToStaticMarkup(
        createElement(UsageTotalLine, { total: EMPTY_TOTALS, labels: strings("en") }),
      ),
    ).toContain("No token usage recorded yet.");
  });

  it("adds a history-row suffix only for conversations with usage", () => {
    expect(sessionUsageSuffix(strings("en"), totals)).toBe(" · 12.3k tokens");
    expect(sessionUsageSuffix(strings("en"), undefined)).toBe("");
    expect(sessionUsageSuffix(strings("en"), EMPTY_TOTALS)).toBe("");
  });
});
