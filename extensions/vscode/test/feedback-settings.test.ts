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
