/**
 * Evir webview (React). Talks to the extension host over `window.postMessage` with the same
 * HostMessage / WebviewMessage protocol the HTML version used; the host side is unchanged.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";

import type { Strings } from "../localization";
import { EMPTY_TOTALS } from "../usage";
import type { ConversationMode, HostMessage, PermissionLevel, WebviewMessage } from "../types";
import { ChatView } from "./ui/ChatView";
import { ProviderDialog, SessionsDialog, SettingsDialog, openDialog } from "./ui/Dialogs";
import { openProviderConfig } from "./ui/open-provider-config";

declare global {
  interface Window {
    __evirQaTap?: boolean;
    __EVIR_LABELS?: Strings;
  }
  /** Provided by VS Code in every webview. */
  function acquireVsCodeApi(): { postMessage(message: unknown): void };
}

export /** Initial strings are injected into the HTML so the first paint is already localized. */
const initialLabels = (window.__EVIR_LABELS ?? {}) as Strings;
const vscode = acquireVsCodeApi();

function post(message: WebviewMessage): void {
  vscode.postMessage(message);
  if (window.__evirQaTap) window.dispatchEvent(new CustomEvent("evir-qa-out", { detail: message }));
}

export { post };

/** The `state` message the host pushes; the single source of truth for the view's data. */
export type State = Extract<HostMessage, { type: "state" }>;

const initialState: State = {
  type: "state",
  configured: false,
  profiles: [],
  hasApiKey: false,
  version: "",
  messages: [],
  mcpServers: [],
  mcpStatus: [],
  skills: [],
  sessions: [],
  activeTitle: "",
  permission: "ask-each",
  settings: {
    language: "auto",
    sendKey: "enter",
    maxSteps: 10,
    showActivity: true,
    autoApprove: { edits: false, safeCommands: false, allCommands: false },
    rules: "",
    defaultMode: "agent",
  },
  running: false,
  workspaceTrusted: false,
  workspaceLocal: false,
  mode: "ask",
  usage: { session: EMPTY_TOTALS, total: EMPTY_TOTALS },
};

function App() {
  const [state, setState] = useState<State>(initialState);
  // Labels are injected with the HTML; the host re-renders the whole webview on language change.
  const labels = initialLabels;

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data as HostMessage;
      if (!data || typeof data !== "object" || !("type" in data)) return;
      if (data.type === "state") {
        // postMessage drops undefined keys, so a state WITHOUT activeSessionId (a draft) must
        // still clear the previous one — otherwise the header keeps acting on a stale session.
        const activeSessionId = data.activeSessionId;
        setState((previous) => ({ ...previous, ...data, activeSessionId }));
        return;
      }
      // Everything that is not `state` (stream-*, approval, activity, notice, insert-text, focus,
      // open-*) is reduced by ChatView through the same channel.
      window.dispatchEvent(new CustomEvent("evir-host", { detail: data }));
    };
    window.addEventListener("message", onMessage);
    post({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const send = useCallback(
    (text: string, mode: ConversationMode) => post({ type: "send", text, mode }),
    [],
  );
  const setMode = useCallback((mode: ConversationMode) => post({ type: "set-mode", mode }), []);
  const setPermission = useCallback(
    (level: PermissionLevel) => post({ type: "set-permission", level }),
    [],
  );
  const selectProfile = useCallback((id: string) => post({ type: "select-profile", id }), []);
  const newSession = useCallback(() => post({ type: "new-session" }), []);
  const selectSession = useCallback((id: string) => post({ type: "select-session", id }), []);
  // Dialogs are still plain <dialog> elements owned by the host-driven forms (migrated next);
  // opening them is a DOM concern, not a host message. The provider dialog is reopened through
  // `open-config` so its form reloads the stored profile instead of a cancelled draft.
  const openConfig = useCallback(() => openProviderConfig(), []);
  const openSettings = useCallback(() => openDialog("settings-dialog"), []);

  const actions = useMemo(
    () => ({
      send,
      setMode,
      setPermission,
      selectProfile,
      newSession,
      selectSession,
      openConfig,
      openSettings,
    }),
    [
      send,
      setMode,
      setPermission,
      selectProfile,
      newSession,
      selectSession,
      openConfig,
      openSettings,
    ],
  );

  return (
    <>
      <ChatView state={state} labels={labels} actions={actions} />
      <ProviderDialog state={state} labels={labels} />
      <SessionsDialog state={state} labels={labels} />
      <SettingsDialog state={state} labels={labels} />
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
