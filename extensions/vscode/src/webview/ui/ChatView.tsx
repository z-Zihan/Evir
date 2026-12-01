/**
 * The main Evir view: header (conversation + actions), messages / empty state, composer.
 * Streaming, approvals and activity are driven by host messages (see useHostEvents).
 */
import { History, Pencil, Plus, Settings, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";

import type { Strings } from "../../localization";
import type { ConversationMessage, HostMessage, PermissionLevel } from "../../types";
import { openDialog } from "./Dialogs";
import { post, type State } from "../main";
import { IconButton, SendButton } from "./primitives";

export interface Actions {
  send: (text: string, mode: "ask" | "agent") => void;
  setMode: (mode: "ask" | "agent") => void;
  setPermission: (level: PermissionLevel) => void;
  selectProfile: (id: string) => void;
  newSession: () => void;
  selectSession: (id: string) => void;
  openConfig: () => void;
  openSettings: () => void;
}

type ActivityRow = {
  seq: number;
  kind: string;
  tool: string;
  risk?: string | undefined;
  approved?: boolean | undefined;
  reason?: string | undefined;
};
type Approval = { requestId: string; title: string; detail: string; risk: "write" | "execute" };

/** Everything the composer / transcript needs beyond `state`: in-flight stream, approvals, activity, notices. */
export interface LiveState {
  streamText: string;
  streamId?: string;
  approvals: Approval[];
  activity: ActivityRow[];
  status: { text: string; level: "info" | "warning" | "error" } | null;
}

export const initialLive: LiveState = { streamText: "", approvals: [], activity: [], status: null };

/** Reduces host messages that are not `state` into live UI state. */
export function liveReducer(live: LiveState, message: HostMessage): LiveState {
  switch (message.type) {
    case "stream-start":
      return { ...live, streamText: "", streamId: message.messageId, approvals: [], activity: [] };
    case "stream-delta":
      return { ...live, streamText: message.content };
    case "stream-end":
      return { ...live, streamText: "", approvals: [] };
    case "approval":
      return {
        ...live,
        approvals: [
          ...live.approvals.filter((a) => a.requestId !== message.requestId),
          {
            requestId: message.requestId,
            title: message.title,
            detail: message.detail,
            risk: message.risk,
          },
        ],
      };
    case "activity":
      return {
        ...live,
        activity: [
          ...live.activity.filter((row) => row.seq !== message.seq),
          {
            seq: message.seq,
            kind: message.event,
            tool: message.tool ?? "",
            risk: message.risk,
            approved: message.approved,
            reason: message.reason,
          },
        ],
      };
    case "notice":
      return { ...live, status: { text: message.message, level: message.level } };
    default:
      return live;
  }
}

export function ChatView({
  state,
  labels,
  actions,
}: {
  state: State;
  labels: Strings;
  actions: Actions;
}) {
  const [live, setLive] = useState<LiveState>(initialLive);
  const [draft, setDraft] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const stickToBottom = useRef(true);
  // Follow new messages only while the reader is near the bottom; never yank someone who scrolled up.
  const trackScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };
  useEffect(() => {
    const element = scrollRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [state.messages.length, live.streamText, live.activity.length]);

  useEffect(() => {
    const onHost = (event: Event) => {
      const message = (event as CustomEvent<HostMessage>).detail;
      if (
        "sessionId" in message &&
        message.sessionId &&
        message.sessionId !== state.activeSessionId
      )
        return;
      if (message.type === "insert-text") {
        setDraft((previous) => (previous.trim() ? `${previous}\n` : "") + message.text);
        promptRef.current?.focus();
        return;
      }
      if (message.type === "focus") {
        promptRef.current?.focus();
        return;
      }
      if (message.type === "open-config") openDialog("provider-dialog");
      if (message.type === "open-settings") openDialog("settings-dialog");
      setLive((previous) => liveReducer(previous, message));
    };
    window.addEventListener("evir-host", onHost);
    return () => window.removeEventListener("evir-host", onHost);
  }, [state.activeSessionId]);

  // Switching conversations clears in-flight UI that belonged to the previous one — but only on
  // an explicit switch (not on every host state refresh, which may carry a different id while a
  // mocked/late state settles).
  const previousSession = useRef(state.activeSessionId);
  useEffect(() => {
    if (previousSession.current !== state.activeSessionId && state.messages.length === 0) {
      setLive(initialLive);
    }
    previousSession.current = state.activeSessionId;
  }, [state.activeSessionId, state.messages.length]);

  const disclosure = (() => {
    if (!state.workspaceName) return labels.noWorkspace;
    if (!state.workspaceTrusted) return labels.untrustedWorkspace;
    if (!state.workspaceLocal) return labels.remoteWorkspace;
    if (!state.config?.toolCalling) return labels.noTools;
    return "";
  })();
  const agentBlocked = Boolean(disclosure);

  const submit = () => {
    const text = draft.trim();
    if (!text || state.running) return;
    actions.send(text, state.mode);
    setDraft("");
  };

  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter") return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return; // IME candidate confirmation
    const mod = event.metaKey || event.ctrlKey;
    if (mod) {
      event.preventDefault();
      submit();
      return;
    }
    if (state.settings.sendKey !== "mod+enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  const messages = state.messages;
  const showingStream =
    live.streamId !== undefined && (live.streamText.length > 0 || state.running);

  return (
    <div className="flex h-full flex-col">
      <Header state={state} labels={labels} actions={actions} />
      {state.loadError && (
        <div
          id="load-error"
          role="alert"
          className="border-b border-danger bg-surface-subtle px-3 py-2 text-[12px]"
        >
          <strong className="mb-0.5 block text-foreground">{labels.loadErrorTitle}</strong>
          <span className="text-muted">{labels.loadErrorBody}</span>
          <div className="mt-1.5">
            <button
              id="reset-profiles"
              type="button"
              onClick={() => post({ type: "reset-profiles" })}
              className="h-6 rounded border border-border bg-surface px-2 text-[11px] font-semibold text-danger hover:bg-surface-hover"
            >
              {labels.resetProfiles}
            </button>
          </div>
        </div>
      )}

      <main
        id="scroll"
        ref={scrollRef}
        onScroll={trackScroll}
        className="min-h-0 flex-1 overflow-y-auto"
        tabIndex={0}
        aria-label="Conversation"
      >
        <section
          id="empty"
          hidden={messages.length > 0 || showingStream}
          className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center"
        >
          <Sparkles className="mb-1 size-5 text-muted" />
          <h1 className="text-[13px] font-medium text-foreground">{labels.emptyTitle}</h1>
          <p className="max-w-72 text-[12px] text-muted">{labels.emptyBody}</p>
          <div className="mt-4 flex max-w-90 flex-wrap justify-center gap-1.5">
            {[labels.exampleExplain, labels.exampleTests].map((text) => (
              <button
                key={text}
                type="button"
                onClick={() => {
                  setDraft(text);
                  promptRef.current?.focus();
                }}
                className="rounded-full border border-border px-2.5 py-1 text-[12px] text-foreground hover:border-border-strong hover:bg-surface-hover"
              >
                {text}
              </button>
            ))}
          </div>
          <button
            id="open-config"
            type="button"
            onClick={actions.openConfig}
            className="mt-4 text-[12px] text-accent hover:underline"
          >
            {state.configured ? labels.manageModels : labels.configure}
          </button>
        </section>
        <div id="messages" className="messages flex flex-col gap-4 px-4 py-4" aria-live="polite">
          {messages.map((message) => (
            <Message key={message.id} message={message} labels={labels} />
          ))}
          {showingStream && (
            <Message
              message={{
                id: live.streamId ?? "stream",
                role: "assistant",
                content: live.streamText,
                createdAt: Date.now(),
              }}
              labels={labels}
              streaming
            />
          )}
        </div>
      </main>

      <footer className="composer-wrap shrink-0 px-3 pb-2.5">
        {live.activity.length > 0 && state.settings.showActivity && (
          <Activity rows={live.activity} />
        )}
        {live.approvals.map((approval) => (
          <ApprovalCard
            key={approval.requestId}
            approval={approval}
            labels={labels}
            onResolved={(id) =>
              setLive((previous) => ({
                ...previous,
                approvals: previous.approvals.filter((a) => a.requestId !== id),
              }))
            }
          />
        ))}
        {live.status && (
          <p
            className={
              live.status.level === "error"
                ? "text-danger px-1 pb-1.5 text-[11px]"
                : "text-muted px-1 pb-1.5 text-[11px]"
            }
          >
            {live.status.text}
          </p>
        )}

        <div className="composer rounded-lg border border-border bg-surface focus-within:border-border-strong">
          <textarea
            ref={promptRef}
            id="prompt"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKey}
            disabled={state.running}
            rows={3}
            aria-label={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
            placeholder={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
            className="block w-full resize-y bg-transparent px-3 pt-2.5 pb-1 text-[13px] leading-relaxed text-foreground outline-none placeholder:text-muted"
          />
          <p
            id="mode-warning"
            className={
              (state.mode === "agent" ? "" : "hidden ") + "px-3 pb-1 text-[11px] text-muted"
            }
          >
            {disclosure || labels.agentDisclosure}
          </p>
          <ComposerTools
            state={state}
            labels={labels}
            actions={actions}
            agentBlocked={agentBlocked}
            canSend={Boolean(draft.trim()) && !state.running}
            onSend={submit}
          />
        </div>
      </footer>
    </div>
  );
}

function Header({ state, labels, actions }: { state: State; labels: Strings; actions: Actions }) {
  return (
    <header
      id="toolbar"
      className="toolbar flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-2.5 pr-1.5"
    >
      <button
        id="session-title"
        type="button"
        title={labels.history}
        onClick={() => openDialog("sessions-dialog")}
        className="flex h-[26px] min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left hover:bg-surface-hover"
      >
        <span
          id="session-title-label"
          data-placeholder={labels.newConversation}
          className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground empty:before:content-[attr(data-placeholder)] empty:before:font-normal empty:before:text-muted"
        >
          {state.activeTitle}
        </span>
        <History className="size-3.5 shrink-0 text-muted" />
      </button>
      <IconButton id="new-session" label={labels.newConversation} onClick={actions.newSession}>
        <Plus />
      </IconButton>
      <IconButton
        id="rename-session"
        label={labels.renameConversation}
        onClick={() => renameActive(state, labels)}
      >
        <Pencil />
      </IconButton>
      <IconButton
        id="delete-session"
        label={labels.deleteConversation}
        onClick={() =>
          state.activeSessionId && post({ type: "delete-session", id: state.activeSessionId })
        }
      >
        <Trash2 />
      </IconButton>
      <IconButton id="settings" label={labels.settingsTitle} onClick={actions.openSettings}>
        <Settings />
      </IconButton>
    </header>
  );
}

/** Inline rename of the active conversation in the header (Enter commits, Escape cancels). */
function renameActive(state: State, labels: Strings): void {
  if (!state.activeSessionId) return;
  const title = document.getElementById("session-title-label");
  if (!title) return;
  const input = document.createElement("input");
  input.id = "session-rename";
  input.value = state.activeTitle;
  input.maxLength = 120;
  input.setAttribute("aria-label", labels.renameConversation);
  input.className =
    "min-w-0 flex-1 rounded border border-border bg-surface px-1.5 text-[13px] outline-none";
  title.replaceWith(input);
  input.focus();
  input.select();
  const finish = () => input.replaceWith(title);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const next = input.value.trim();
      if (next && next !== state.activeTitle)
        post({ type: "rename-session", id: state.activeSessionId!, title: next });
      finish();
    }
    if (event.key === "Escape") finish();
  });
  input.addEventListener("blur", finish);
}

function Message({
  message,
  labels,
  streaming,
}: {
  message: ConversationMessage;
  labels: Strings;
  streaming?: boolean;
}) {
  const role =
    message.role === "user"
      ? labels.roleYou
      : message.role === "tool"
        ? message.name || labels.roleTool
        : labels.roleEvir;
  return (
    <article
      id={message.id}
      className={
        "message " +
        message.role +
        (message.role === "user" ? " border-l-2 border-border-strong pl-3" : "")
      }
    >
      <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
        {role}
      </div>
      <pre className="m-0 whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
        {message.content}
        {streaming && (
          <span className="ml-0.5 inline-block h-3.5 w-[2px] animate-pulse bg-foreground align-text-bottom" />
        )}
      </pre>
    </article>
  );
}

function Activity({ rows }: { rows: ActivityRow[] }) {
  return (
    <section
      id="activity"
      aria-label="Agent activity"
      className="mb-2 rounded-md border border-border bg-surface-subtle px-2 py-1.5 text-[12px]"
    >
      {rows.map((row) => (
        <div key={row.seq} className="activity-row flex items-baseline gap-1.5 text-muted">
          <span className="font-semibold text-foreground">{row.tool}</span>
          {row.risk && <span className="border border-warning px-1 text-[10px]">{row.risk}</span>}
          <ActivityStatus kind={row.kind} approved={row.approved} reason={row.reason} />
        </div>
      ))}
    </section>
  );
}

/** Status label per activity event; tool-started is "running", never "done". */
function ActivityStatus({
  kind,
  approved,
  reason,
}: {
  kind: string;
  approved?: boolean | undefined;
  reason?: string | undefined;
}) {
  switch (kind) {
    case "tool-started":
      return <span className="text-muted">running…</span>;
    case "approval-waiting":
      return <span className="text-warning">waiting for approval…</span>;
    case "approval-resolved":
      return (
        <span className={approved ? "text-success" : "text-muted"}>
          {approved ? "approved" : "denied"}
        </span>
      );
    case "tool-failed":
      return <span className="text-danger">failed: {reason ?? ""}</span>;
    case "verification":
      return <span className="text-muted">checking…</span>;
    default:
      return <span className="text-success">done</span>;
  }
}

function ApprovalCard({
  approval,
  labels,
  onResolved,
}: {
  approval: Approval;
  labels: Strings;
  onResolved: (id: string) => void;
}) {
  return (
    <section className="approval mb-2 rounded-md border border-warning bg-surface-subtle px-3 py-2.5">
      <strong className="mb-1 block text-[12.5px] text-foreground">
        {labels.approval}: {approval.title}
      </strong>
      <p className="m-0 mb-2 whitespace-pre-wrap text-[12px] [overflow-wrap:anywhere]">
        {approval.detail}
      </p>
      <div className="approval-actions flex gap-1.5">
        {/* Safe default: focus lands on Deny so Enter never approves by accident. */}
        <button
          type="button"
          autoFocus
          onClick={() => {
            post({ type: "deny", requestId: approval.requestId });
            onResolved(approval.requestId);
          }}
          className="h-7 rounded-md px-2.5 text-[11.5px] font-semibold text-muted hover:bg-surface-hover hover:text-danger"
        >
          {labels.deny}
        </button>
        <button
          type="button"
          onClick={() => {
            post({ type: "approve", requestId: approval.requestId });
            onResolved(approval.requestId);
          }}
          className="h-7 rounded-md bg-primary px-2.5 text-[11.5px] font-semibold text-primary-fg hover:bg-primary-hover"
        >
          {labels.approve}
        </button>
      </div>
    </section>
  );
}

function ComposerTools({
  state,
  labels,
  actions,
  agentBlocked,
  canSend,
  onSend,
}: {
  state: State;
  labels: Strings;
  actions: Actions;
  agentBlocked: boolean;
  canSend: boolean;
  onSend: () => void;
}) {
  const attach = () => post({ type: "attach" });
  return (
    <div className="composer-tools flex flex-wrap items-center gap-1.5 px-2 pb-1.5 pt-1">
      <button
        id="attach"
        type="button"
        title={labels.attachFile}
        aria-label={labels.attachFile}
        onClick={attach}
        className="flex size-7 items-center justify-center rounded-md text-muted hover:bg-surface-hover hover:text-foreground"
      >
        <span aria-hidden>📎</span>
      </button>
      <div
        id="modes"
        role="group"
        aria-label="Mode"
        className="inline-flex items-center gap-0.5 rounded-lg bg-surface-hover p-0.5"
      >
        <button
          id="ask-mode"
          type="button"
          aria-pressed={state.mode === "ask"}
          title={labels.askHint}
          onClick={() => actions.setMode("ask")}
          className="inline-flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {labels.ask}
        </button>
        <button
          id="agent-mode"
          type="button"
          aria-pressed={state.mode === "agent"}
          title={labels.agentHint}
          disabled={agentBlocked}
          onClick={() => actions.setMode("agent")}
          className="inline-flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium text-muted hover:text-foreground aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm disabled:opacity-50"
        >
          {labels.agent}
        </button>
      </div>
      <select
        id="permission"
        value={state.permission}
        data-level={state.permission}
        disabled={state.mode !== "agent" || state.running}
        title={state.mode === "agent" ? labels.permissionLabel : labels.permissionNeedsAgent}
        onChange={(event) => actions.setPermission(event.target.value as PermissionLevel)}
        className="h-6 max-w-28 rounded-md border border-transparent bg-transparent px-1.5 text-[11px] text-muted hover:border-border hover:text-foreground disabled:opacity-50 data-[level=auto-write]:text-warning"
      >
        <option value="ask-each">{labels.permissionAskEach}</option>
        <option value="auto-write">{labels.permissionAutoWrite}</option>
        <option value="read-only">{labels.permissionReadOnly}</option>
      </select>
      <div className="ml-auto flex gap-1.5">
        {/* Both stay in the DOM (hidden swaps them) so layout/QA geometry is stable while running. */}
        <button
          id="stop"
          type="button"
          hidden={!state.running}
          onClick={() => post({ type: "stop" })}
          className="h-7 rounded-md border border-border bg-surface px-2.5 text-[11.5px] font-semibold text-foreground hover:bg-surface-hover"
        >
          {labels.stop}
        </button>
        <SendButton
          id="send"
          hidden={state.running}
          aria-label={labels.send}
          title={labels.send}
          disabled={!canSend}
          onClick={onSend}
        >
          <svg viewBox="0 0 18 18" width="14" height="14" fill="currentColor" aria-hidden>
            <path d="M3 3.5l12 5.5-12 5.5 2-5.5-2-5.5zm2.4 6.3l-.9 2.6 7.6-3.4H5.4zM4.5 5.6l.9 2.6h6.7l-7.6-2.6z" />
          </svg>
        </SendButton>
      </div>
      <select
        id="model"
        value={
          state.activeProfileId && state.profiles.some((p) => p.id === state.activeProfileId)
            ? state.activeProfileId
            : "__manage__"
        }
        onChange={(event) => {
          if (event.target.value === "__manage__") actions.openConfig();
          else actions.selectProfile(event.target.value);
        }}
        aria-label={labels.modelLabel}
        title={labels.modelLabel}
        className="order-5 h-6 w-full truncate rounded-md border border-transparent bg-transparent px-1.5 text-[11px] text-muted hover:border-border hover:text-foreground"
      >
        {state.profiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name} · {profile.modelId}
          </option>
        ))}
        <option value="__manage__">{labels.manageModels}</option>
      </select>
    </div>
  );
}

export type ChatViewProps = ComponentProps<typeof ChatView>;
