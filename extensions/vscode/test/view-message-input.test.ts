import { describe, expect, it } from "vitest";
import { strings } from "../src/localization";
import { invalidMessageText, settingValue } from "../src/view-message-input";

describe("invalidMessageText", () => {
  const text = strings("zh");

  it.each([
    { type: "configure" },
    { type: "configure", config: { modelId: 7 } },
    { type: "test-provider", config: { modelId: " \t " } },
  ])("reports the missing model for %j", (raw) => {
    expect(invalidMessageText(raw, text)).toBe(text.missingModel);
  });

  it.each([
    null,
    { type: "send", config: { modelId: "" } },
    { type: "test-provider", config: { modelId: " m " } },
  ])("keeps the generic error for %j", (raw) => {
    expect(invalidMessageText(raw, text)).toBe(text.invalidMessage);
  });
});

describe("settingValue", () => {
  it.each([
    [-1, 1],
    [0, 10],
    ["invalid", 10],
    ["2.5", 3],
    [51, 50],
  ] as const)("normalizes maxSteps %j to %i", (value, expected) => {
    expect(settingValue({ type: "update-setting", key: "evir.agent.maxSteps", value })).toBe(
      expected,
    );
  });

  it("passes other settings through without numeric coercion", () => {
    expect(settingValue({ type: "update-setting", key: "evir.rules", value: " 0 " })).toBe(" 0 ");
    expect(
      settingValue({ type: "update-setting", key: "evir.agent.showActivity", value: false }),
    ).toBe(false);
  });
});
