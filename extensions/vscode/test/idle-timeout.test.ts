import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_IDLE_TIMEOUT_SECONDS,
  idleTimeoutMs,
  parseIdleTimeoutInput,
} from "../src/idle-timeout";
import { strings } from "../src/localization";
import { providerProfileSchema } from "../src/types";
import { IdleTimeoutField } from "../src/webview/ui/IdleTimeoutField";

const profile = {
  id: "p1",
  name: "Local",
  protocolId: "ollama-native" as const,
  baseUrl: "http://127.0.0.1:11434",
  modelId: "big-model",
  toolCalling: true,
};

describe("idle timeout validation", () => {
  it("treats blank as the 30 s default", () => {
    expect(parseIdleTimeoutInput("")).toEqual({ ok: true, value: undefined });
    expect(parseIdleTimeoutInput("   ")).toEqual({ ok: true, value: undefined });
    expect(DEFAULT_IDLE_TIMEOUT_SECONDS).toBe(30);
    expect(idleTimeoutMs(undefined)).toBe(30_000);
    expect(idleTimeoutMs(120)).toBe(120_000);
  });

  it("accepts the default and the 5 / 600 boundaries", () => {
    expect(parseIdleTimeoutInput("30")).toEqual({ ok: true, value: 30 });
    expect(parseIdleTimeoutInput("5")).toEqual({ ok: true, value: 5 });
    expect(parseIdleTimeoutInput("600")).toEqual({ ok: true, value: 600 });
    expect(parseIdleTimeoutInput(" 90 ")).toEqual({ ok: true, value: 90 });
  });

  it("rejects out-of-range values", () => {
    for (const raw of ["0", "4", "601", "100000", "-10"]) {
      expect(parseIdleTimeoutInput(raw).ok, raw).toBe(false);
    }
  });

  it("rejects non-integers", () => {
    for (const raw of ["5.5", "30.0", "1e2", "abc", "30s", "0x10"]) {
      expect(parseIdleTimeoutInput(raw).ok, raw).toBe(false);
    }
  });

  it("enforces the same rules in the stored profile schema", () => {
    expect(providerProfileSchema.safeParse(profile).success).toBe(true);
    for (const value of [5, 30, 600]) {
      expect(
        providerProfileSchema.safeParse({ ...profile, idleTimeoutSeconds: value }).success,
      ).toBe(true);
    }
    for (const value of [4, 601, 12.5, 0]) {
      expect(
        providerProfileSchema.safeParse({ ...profile, idleTimeoutSeconds: value }).success,
        String(value),
      ).toBe(false);
    }
  });
});

describe("idle timeout dialog field", () => {
  const render = (value: string, language: "en" | "zh") =>
    renderToStaticMarkup(
      createElement(IdleTimeoutField, {
        value,
        onChange: () => undefined,
        labels: strings(language),
      }),
    );

  it("renders caption, placeholder and hint in English", () => {
    const html = render("", "en");
    expect(html).toContain('id="idle-timeout"');
    expect(html).toContain("Idle timeout (seconds)");
    expect(html).toContain('placeholder="Default 30"');
    expect(html).toContain("Longest wait between two streamed chunks");
    expect(html).not.toContain("aria-invalid=");
  });

  it("renders caption, placeholder and hint in Chinese", () => {
    const html = render("", "zh");
    expect(html).toContain("空闲超时（秒）");
    expect(html).toContain('placeholder="默认 30"');
    expect(html).toContain("两个流式片段之间的最长等待；本地模型冷启动慢时可以调大");
  });

  it("shows the saved value and flags an invalid one instead of the hint", () => {
    expect(render("120", "en")).toContain('value="120"');
    const invalid = render("3", "en");
    expect(invalid).toContain('aria-invalid="true"');
    expect(invalid).toContain("Enter a whole number from 5 to 600");
    expect(render("2.5", "zh")).toContain("请输入 5–600 之间的整数");
  });
});
