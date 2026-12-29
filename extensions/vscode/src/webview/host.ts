import type { HostMessage, WebviewMessage } from "../types";

declare global {
  interface Window {
    __evirQaTap?: boolean;
  }
  /** Provided by VS Code in every webview. */
  function acquireVsCodeApi(): { postMessage(message: unknown): void };
}

/** The entry point acquires the API once, before mounting any UI. */
let vscode: ReturnType<typeof acquireVsCodeApi>;

export function connectHost(): void {
  vscode = acquireVsCodeApi();
}

export function post(message: WebviewMessage): void {
  vscode.postMessage(message);
  if (window.__evirQaTap) window.dispatchEvent(new CustomEvent("evir-qa-out", { detail: message }));
}

/** The `state` message the host pushes; the single source of truth for the view's data. */
export type State = Extract<HostMessage, { type: "state" }>;
