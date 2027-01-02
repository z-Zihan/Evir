// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { strings } from "../src/localization";
import { webviewMessageSchema, type HostMessage, type WebviewMessage } from "../src/types";
import { connectHost } from "../src/webview/host";
import { FeedbackSettings, useFeedback } from "../src/webview/ui/FeedbackSettings";

function Panel() {
  return createElement(FeedbackSettings, { labels: strings("en"), feedback: useFeedback() });
}

function mountFeedback() {
  const posted: WebviewMessage[] = [];
  vi.stubGlobal("acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(webviewMessageSchema.parse(message)),
  }));
  connectHost();
  render(createElement(Panel));
  return posted;
}

function receive(detail: HostMessage) {
  act(() => {
    window.dispatchEvent(new CustomEvent("evir-host", { detail }));
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("clears the token draft immediately and cannot save it again after clearing", () => {
  const posted = mountFeedback();
  const token = document.querySelector<HTMLInputElement>("#fb-token")!;
  const save = document.getElementById("fb-token-save")!;
  fireEvent.change(token, { target: { value: "draft" } });
  fireEvent.click(save);
  receive({ type: "feedback-token", hasToken: true });
  fireEvent.click(document.getElementById("fb-token-clear")!);
  expect(token.value).toBe("");
  fireEvent.click(save);
  expect(posted).toEqual([
    { type: "feedback-token", token: "draft" },
    { type: "feedback-token", token: "" },
  ]);
  fireEvent.change(token, { target: { value: "new draft" } });
  receive({ type: "feedback-token", hasToken: false });
  expect(token.value).toBe("new draft");
});

it("unlocks on the matching feedback reply and keeps the timeout only for missing replies", () => {
  vi.useFakeTimers();
  const posted = mountFeedback();
  const submit = document.querySelector<HTMLButtonElement>("#fb-submit")!;
  fireEvent.change(document.getElementById("fb-title")!, { target: { value: "Report" } });
  const start = () => {
    fireEvent.click(submit);
    expect(submit.disabled).toBe(true);
    const message = posted.at(-1);
    if (message?.type !== "feedback" || !message.requestId) throw new Error("Missing request id");
    return message.requestId;
  };
  const first = start();
  receive({ type: "notice", level: "info", message: "Submitting" });
  receive({ type: "feedback-done", requestId: crypto.randomUUID() });
  expect(submit.disabled).toBe(true);
  act(() => {
    vi.advanceTimersByTime(100);
  });
  receive({ type: "feedback-done", requestId: first });
  expect(submit.disabled).toBe(false);

  const second = start();
  receive({ type: "feedback-done", requestId: first });
  act(() => {
    vi.advanceTimersByTime(7900);
  });
  expect(submit.disabled).toBe(true);
  act(() => {
    vi.advanceTimersByTime(100);
  });
  expect(submit.disabled).toBe(false);

  const third = start();
  receive({ type: "feedback-done", requestId: second });
  expect(submit.disabled).toBe(true);
  receive({ type: "feedback-done", requestId: third });
  expect(submit.disabled).toBe(false);
});

it("keeps the editable body within the host limit so a submission can be acknowledged", () => {
  const posted = mountFeedback();
  const body = document.querySelector<HTMLTextAreaElement>("#fb-body")!;
  expect(body.maxLength).toBe(10_000);
  fireEvent.change(document.getElementById("fb-title")!, { target: { value: "Report" } });
  fireEvent.change(body, { target: { value: "x".repeat(body.maxLength) } });
  fireEvent.click(document.getElementById("fb-submit")!);
  expect(posted.at(-1)?.type).toBe("feedback");
});
