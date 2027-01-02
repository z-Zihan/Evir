import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import { strings } from "../src/localization";
import { webviewMessageSchema, type HostMessage, type WebviewMessage } from "../src/types";
import type { State } from "../src/webview/host";

/** The entry point mounts once per jsdom file, just as it does in a VS Code webview. */
export async function mountWebview() {
  document.body.innerHTML = '<div id="root"></div>';
  window.__EVIR_LABELS = strings("en");
  const posted: WebviewMessage[] = [];
  vi.stubGlobal("acquireVsCodeApi", () => ({
    postMessage: (message: unknown) => posted.push(webviewMessageSchema.parse(message)),
  }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    delete window.__EVIR_LABELS;
  });
  await act(async () => {
    await import("../src/webview/main");
  });
  const receive = (data: HostMessage | Partial<State>) => {
    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data }));
    });
  };
  return { receive, posted };
}
