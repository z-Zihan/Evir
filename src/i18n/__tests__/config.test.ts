// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Default language rule: stored `evir-language` wins, otherwise English. The
 * browser language is intentionally ignored.
 */
describe("i18n initial language", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    Object.defineProperty(globalThis.navigator, "language", {
      configurable: true,
      value: "zh-CN",
    });
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("defaults to English even when the browser language is Chinese", async () => {
    const { default: i18n } = await import("../config");
    expect(i18n.language).toBe("en");
  });

  it("honors a stored language choice", async () => {
    localStorage.setItem("evir-language", "zh-CN");
    const { default: i18n } = await import("../config");
    expect(i18n.language).toBe("zh-CN");
  });

  it("falls back to English when the stored language is not a safe code", async () => {
    localStorage.setItem("evir-language", '"><img src=x onerror=alert(1)>');
    const { default: i18n } = await import("../config");
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).not.toContain("<");
  });
});

/**
 * React already escapes rendered text, so i18next inserts values verbatim
 * (`escapeValue: false`) and missing keys fall back to English.
 */
describe("i18n interpolation and fallback", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("inserts interpolated values without HTML escaping", async () => {
    const { default: i18n } = await import("../config");
    expect(i18n.t("knowledge.sources.removeConfirmTitle", { name: "a/b & <c>" })).toBe(
      'Remove source "a/b & <c>"?',
    );
  });

  it("falls back to English for a key missing in the active language", async () => {
    localStorage.setItem("evir-language", "zh-CN");
    const { default: i18n } = await import("../config");
    i18n.addResource("en", "translation", "test.onlyEnglish", "English only");
    expect(i18n.t("test.onlyEnglish")).toBe("English only");
  });
});
