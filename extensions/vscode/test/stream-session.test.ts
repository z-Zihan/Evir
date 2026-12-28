// @vitest-environment jsdom
import { act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { strings } from "../src/localization";
import type { HostMessage } from "../src/types";
import type { State } from "../src/webview/main";

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.__EVIR_LABELS;
});

it("clears the old stream when switching to another populated conversation", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.__EVIR_LABELS = strings("en");
  vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage: vi.fn() }));
  await act(async () => {
    await import("../src/webview/main");
  });
  const send = (data: HostMessage | Partial<State>) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data }));
    });
  };
  const select = (id: string) =>
    send({
      type: "state",
      configured: true,
      activeSessionId: id,
      messages: [{ id, role: "user", content: `Question ${id}`, createdAt: 1 }],
    });
  const transcript = () => document.querySelector("#messages")?.textContent;
  select("A");
  const run = { sessionId: "A", messageId: "reply" };
  send({ type: "stream-start", ...run });
  send({ type: "stream-delta", ...run, content: "Answer A" });
  expect(transcript()).toContain("Answer A");
  select("B");
  send({ type: "stream-delta", ...run, content: "Answer A complete" });
  send({ type: "stream-end", ...run, status: "stopped" });
  expect(transcript()).toContain("Question B");
  expect(transcript()).not.toContain("Answer A");
});
