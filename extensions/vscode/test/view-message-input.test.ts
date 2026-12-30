import { describe, expect, it } from "vitest";
import { strings } from "../src/localization";
import { webviewMessageSchema } from "../src/types";
import { invalidMessageText, settingValue } from "../src/view-message-input";

describe("open-link", () => {
  it.each(["http://localhost:3000", "https://example.com/a?q=1#b", "HTTPS://example.com"])(
    "accepts %s",
    (url) => {
      const message = { type: "open-link", url };
      expect(webviewMessageSchema.parse(message)).toEqual(message);
    },
  );

  it.each([
    "file:///example.txt",
    "javascript:void(0)",
    "data:text/plain,example",
    "vscode://example/path",
    "FiLe:///example.txt",
    "mailto:user@example.com",
    "https://",
  ])("rejects %s before it reaches the external opener", (url) => {
    expect(webviewMessageSchema.safeParse({ type: "open-link", url }).success).toBe(false);
  });

  it.each(["en", "zh"] as const)("explains the allowed protocols in %s", (language) => {
    const text = strings(language);
    const message = invalidMessageText({ type: "open-link", url: "file:///example.txt" }, text);
    expect(message).toBe(text.invalidLink);
    expect(message).toMatch(/HTTP.*HTTPS/);
  });
});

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
