/**
 * The main Evir view: header (conversation + actions), messages / empty state, composer.
 * Streaming, approvals and activity are driven by host messages (see useHostEvents).
 */
import {
  Download,
  History,
  Paperclip,
  Pencil,
  Plus,
  Send,
  Settings,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";

import type { Strings } from "../../localization";
import type { ConversationMode, HostMessage, PermissionLevel } from "../../types";
import {
  exactSlashCommand,
  executeSlashCommand,
  matchSlashCommands,
  slashMenuKey,
  type SlashCommandId,
} from "../../slash-commands";
import { SLASH_MENU_ID, SlashMenu, slashOptionId } from "./SlashMenu";
import { openDialog } from "./Dialogs";
import { post, type State } from "../main";
import { UsageStatus } from "./Usage";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Button, IconButton, SelectInline, SendButton, Textarea } from "./primitives";
import {
  ActivityCards,
  ApprovalAlert,
  type ActivityRow,
  type Approval,
  EmptyState,
  MessageRow,
} from "./Transcript";

export interface Actions {
  send: (text: string, mode: ConversationMode) => void;
  setMode: (mode: ConversationMode) => void;
  setPermission: (level: PermissionLevel) => void;
  selectProfile: (id: string) => void;
  newSession: () => void;
  selectSession: (id: string) => void;
  openConfig: () => void;
  openSettings: () => void;
}

/** Everything the composer / transcript needs beyond `state`: in-flight stream, approvals, activity, notices. */
export interface LiveState {
  streamText: string;
  streamId?: string | undefined;
  streamSessionId?: string | undefined;
  approvals: Approval[];
  activity: ActivityRow[];
  status: { text: string; level: "info" | "warning" | "error" } | null;
}

export const initialLive: LiveState = { streamText: "", approvals: [], activity: [], status: null };

/** Reduces host messages that are not `state` into live UI state. */
export function liveReducer(live: LiveState, message: HostMessage): LiveState {
  switch (message.type) {
    case "stream-start":
      return {
        ...live,
        streamText: "",
        streamId: message.messageId,
        streamSessionId: message.sessionId,
        approvals: [],
        activity: [],
      };
    case "stream-delta":
      return { ...live, streamText: message.content };
    case "stream-end":
      // Only the current run's end; a replaced run's late end must not clear the new one.
      if (live.streamId !== undefined && live.streamId !== message.messageId) return live;
      return {
        ...live,
        streamText: "",
        streamId: undefined,
        streamSessionId: undefined,
        approvals: [],
      };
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
            label: message.label,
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
  const [attachments, setAttachments] = useState<
    Array<{ key: string; label: string; text: string }>
  >([]);
  // Slash menu: highlighted row, and the draft the user dismissed it for (Esc) — it stays closed
  // until the next edit (cleared in the textarea's onChange), so `/…` can still be sent as plain
  // text.
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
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
        if (message.attachment) {
          // A file reference: shown as a removable chip instead of pasted into the text.
          const attachment = message.attachment;
          setAttachments((previous) =>
            previous.some((item) => item.label === attachment.label)
              ? previous
              : [...previous, { key: crypto.randomUUID(), ...attachment }],
          );
        } else {
          setDraft((previous) => (previous.trim() ? `${previous}\n` : "") + message.text);
        }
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

  // A previous conversation's stream-end is filtered out. Clear its live reply before
  // painting the new transcript, even when the new conversation already has messages.
  const previousSession = useRef(state.activeSessionId);
  useLayoutEffect(() => {
    const switchedToEmpty =
      previousSession.current !== state.activeSessionId && state.messages.length === 0;
    if (
      switchedToEmpty ||
      (live.streamSessionId && live.streamSessionId !== state.activeSessionId)
    ) {
      setLive(initialLive);
    }
    previousSession.current = state.activeSessionId;
  }, [state.activeSessionId, state.messages.length, live.streamSessionId]);

  const disclosure = (() => {
    if (!state.workspaceName) return labels.noWorkspace;
    if (!state.workspaceTrusted) return labels.untrustedWorkspace;
    if (!state.workspaceLocal) return labels.remoteWorkspace;
    if (!state.config?.toolCalling) return labels.noTools;
    return "";
  })();
  const agentBlocked = Boolean(disclosure);

  const slashItems = slashDismissed === draft ? [] : matchSlashCommands(draft);
  const slashSelected = Math.min(slashIndex, Math.max(0, slashItems.length - 1));
  const slashContext = {
    activeSessionId: state.activeSessionId,
    messageCount: state.messages.length,
    agentBlockedReason: disclosure,
  };
  // Same paths as the header "+" / export button and the mode toggles.
  const runSlash = (id: SlashCommandId) => {
    executeSlashCommand(id, slashContext, labels, {
      newSession: actions.newSession,
      exportSession: (sessionId) => post({ type: "export-session", id: sessionId }),
      setMode: actions.setMode,
      showHelp: () => post({ type: "show-slash-help" }),
      notify: (text) =>
        setLive((previous) => ({ ...previous, status: { text, level: "warning" } })),
    });
    setDraft("");
    setSlashIndex(0);
    setSlashDismissed(null);
    promptRef.current?.focus();
  };

  const submit = () => {
    // Only a command that is the whole input runs; `/plan look at this` or `/foo` is a message.
    const command = slashDismissed === draft ? undefined : exactSlashCommand(draft);
    if (command) {
      runSlash(command);
      return;
    }
    const prefix = attachments.map((item) => item.text.trim()).join("\n");
    const text = [prefix, draft.trim()].filter(Boolean).join("\n\n");
    if (!text || state.running) return;
    actions.send(text, state.mode);
    setDraft("");
    setAttachments([]);
  };

  const resolveApproval = (id: string) =>
    setLive((previous) => ({
      ...previous,
      approvals: previous.approvals.filter((a) => a.requestId !== id),
    }));

  const onKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const composing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (slashItems.length > 0) {
      const result = slashMenuKey(
        { key: event.key, isComposing: composing, shiftKey: event.shiftKey },
        slashItems.length,
        slashSelected,
      );
      if (result.kind !== "pass") {
        event.preventDefault();
        if (result.kind === "move") setSlashIndex(result.index);
        if (result.kind === "close") setSlashDismissed(draft);
        const picked = slashItems[slashSelected];
        if (result.kind === "run" && picked) runSlash(picked);
        return;
      }
    }
    if (event.key !== "Enter") return;
    if (composing) return; // IME candidate confirmation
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
            <Button
              id="reset-profiles"
              type="button"
              variant="ghost-destructive"
              size="sm"
              onClick={() => post({ type: "reset-profiles" })}
            >
              {labels.resetProfiles}
            </Button>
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
        <div hidden={messages.length > 0 || showingStream} className="contents">
          <EmptyState
            labels={labels}
            configured={state.configured}
            onPick={(text) => {
              setDraft(text);
              promptRef.current?.focus();
            }}
            onConfigure={actions.openConfig}
          />
        </div>
        <div
          id="messages"
          className="messages flex flex-col gap-4 px-4 py-4"
          aria-live="polite"
          hidden={messages.length === 0 && !showingStream}
        >
          {messages.map((message) => (
            <MessageRow key={message.id} message={message} labels={labels} />
          ))}
          {showingStream && (
            <MessageRow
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
          <ActivityCards rows={live.activity} />
        )}
        {live.approvals.map((approval) => (
          <ApprovalAlert
            key={approval.requestId}
            approval={approval}
            labels={labels}
            onDeny={() => {
              post({ type: "deny", requestId: approval.requestId });
              resolveApproval(approval.requestId);
            }}
            onApprove={() => {
              post({ type: "approve", requestId: approval.requestId });
              resolveApproval(approval.requestId);
            }}
          />
        ))}
        {live.status && (
          <p
            id="status"
            role="status"
            className={
              live.status.level === "error"
                ? "text-danger px-1 pb-1.5 text-[11px]"
                : "text-muted px-1 pb-1.5 text-[11px]"
            }
          >
            {live.status.text}
          </p>
        )}

        <div className="composer relative rounded-lg border border-border bg-surface focus-within:border-border-strong">
          <SlashMenu
            items={slashItems}
            selected={slashSelected}
            context={slashContext}
            labels={labels}
            onRun={runSlash}
            onHover={setSlashIndex}
          />
          {attachments.length > 0 && (
            <div id="attachments" className="flex flex-wrap gap-1.5 px-3 pt-2.5">
              {attachments.map((item) => (
                <Badge key={item.key} variant="secondary" className="gap-1 pr-1">
                  <span className="max-w-40 truncate">{item.label}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={labels.removeAttachment}
                    title={labels.removeAttachment}
                    className="text-muted hover:text-foreground"
                    onClick={() =>
                      setAttachments((previous) =>
                        previous.filter((entry) => entry.key !== item.key),
                      )
                    }
                  >
                    <X className="size-3" />
                  </Button>
                </Badge>
              ))}
            </div>
          )}
          <Textarea
            ref={promptRef}
            id="prompt"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setSlashIndex(0);
              // Any edit ends an Esc dismissal; otherwise typing back to the dismissed text
              // (e.g. `/he` → `/foo` → `/he`) would keep the menu closed for that exact draft.
              setSlashDismissed(null);
            }}
            onKeyDown={onKey}
            aria-controls={slashItems.length > 0 ? SLASH_MENU_ID : undefined}
            aria-activedescendant={
              slashItems[slashSelected] ? slashOptionId(slashItems[slashSelected]) : undefined
            }
            rows={2}
            aria-label={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
            placeholder={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
            className="field-sizing-content block max-h-48 min-h-10 resize-none overflow-y-auto border-0 bg-transparent px-3 pt-3 pb-1 shadow-none focus-visible:ring-0"
          />
          {state.running && (
            <p
              id="running-status"
              className="flex items-center gap-1.5 px-3 pb-1.5 text-[11px] text-muted"
            >
              <Spinner className="size-3" />
              <span className="font-medium text-foreground">{labels.running}</span>
              <span>· {labels.runningHint}</span>
            </p>
          )}
          <p
            id="mode-warning"
            className={
              (state.mode === "agent" || state.mode === "plan" ? "" : "hidden ") +
              "px-3 pb-1.5 text-[11px] text-muted"
            }
          >
            {disclosure || (state.mode === "plan" ? labels.planDisclosure : labels.agentDisclosure)}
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
        <UsageStatus usage={state.usage.session} labels={labels} />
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
      <Button
        id="session-title"
        type="button"
        variant="ghost"
        title={labels.history}
        onClick={() => openDialog("sessions-dialog")}
        className="h-[26px] min-w-0 flex-1 justify-start gap-2 rounded-md px-1.5 text-left font-normal"
      >
        <span
          id="session-title-label"
          data-placeholder={labels.newConversation}
          className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground empty:before:content-[attr(data-placeholder)] empty:before:font-normal empty:before:text-muted"
        >
          {state.activeTitle}
        </span>
        <History className="size-3.5 shrink-0 text-muted" />
      </Button>
      <IconButton id="new-session" label={labels.newConversation} onClick={actions.newSession}>
        <Plus />
      </IconButton>
      <IconButton
        id="rename-session"
        label={labels.renameConversation}
        disabled={!state.activeSessionId}
        onClick={() => renameActive(state, labels)}
      >
        <Pencil />
      </IconButton>
      <IconButton
        id="export-session"
        label={labels.exportConversation}
        disabled={!state.activeSessionId || state.messages.length === 0}
        onClick={() =>
          state.activeSessionId && post({ type: "export-session", id: state.activeSessionId })
        }
      >
        <Download />
      </IconButton>
      <IconButton
        id="delete-session"
        label={labels.deleteConversation}
        // An empty conversation has nothing to delete; it disappears on its own.
        disabled={state.messages.length === 0 && !state.running}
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
  // Enter triggers finish(), which removes the input, which fires blur → finish() again on a
  // node that is no longer in the tree (NotFoundError). Guard it.
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    input.replaceWith(title);
  };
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

/** Status label per activity event; tool-started is "running", never "done". */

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
      <IconButton id="attach" label={labels.attachFile} onClick={attach}>
        <Paperclip className="size-4" />
      </IconButton>
      <div
        id="modes"
        role="group"
        aria-label="Mode"
        className="inline-flex items-center gap-0.5 rounded-lg bg-surface-hover p-0.5"
      >
        <Button
          id="ask-mode"
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={state.mode === "ask"}
          title={labels.askHint}
          onClick={() => actions.setMode("ask")}
          className="text-muted aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {labels.ask}
        </Button>
        <Button
          id="plan-mode"
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={state.mode === "plan"}
          title={labels.agentHint}
          disabled={agentBlocked}
          onClick={() => actions.setMode("plan")}
          className="text-muted aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {labels.plan}
        </Button>
        <Button
          id="agent-mode"
          type="button"
          variant="ghost"
          size="sm"
          aria-pressed={state.mode === "agent"}
          title={labels.agentHint}
          disabled={agentBlocked}
          onClick={() => actions.setMode("agent")}
          className="text-muted aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm"
        >
          {labels.agent}
        </Button>
      </div>
      <SelectInline
        id="permission"
        value={state.permission}
        data-level={state.permission}
        disabled={state.mode !== "agent" || state.running}
        aria-label={state.mode === "agent" ? labels.permissionLabel : labels.permissionNeedsAgent}
        title={state.mode === "agent" ? labels.permissionLabel : labels.permissionNeedsAgent}
        onChange={(event) => actions.setPermission(event.target.value as PermissionLevel)}
        className="max-w-28 text-[11px] data-[level=auto-write]:text-warning"
      >
        <option value="ask-each">{labels.permissionAskEach}</option>
        <option value="auto-write">{labels.permissionAutoWrite}</option>
        <option value="read-only">{labels.permissionReadOnly}</option>
      </SelectInline>
      <div className="ml-auto flex gap-1.5">
        {/* Both stay in the DOM (hidden swaps them) so layout/QA geometry is stable while running. */}
        <Button
          id="stop"
          type="button"
          variant="secondary"
          size="sm"
          hidden={!state.running}
          onClick={() => post({ type: "stop" })}
        >
          {labels.stop}
        </Button>
        <SendButton
          id="send"
          hidden={state.running}
          aria-label={labels.send}
          title={labels.send}
          disabled={!canSend}
          onClick={onSend}
        >
          <Send className="size-3.5" />
        </SendButton>
      </div>
      <SelectInline
        id="model"
        aria-label={labels.modelLabel}
        className="order-5 w-full truncate"
        value={
          state.activeProfileId && state.profiles.some((p) => p.id === state.activeProfileId)
            ? state.activeProfileId
            : "__manage__"
        }
        onChange={(event) => {
          if (event.target.value === "__manage__") actions.openConfig();
          else actions.selectProfile(event.target.value);
        }}
      >
        {state.profiles.map((profile) => (
          <option key={profile.id} value={profile.id}>
            {profile.name} · {profile.modelId}
          </option>
        ))}
        <option value="__manage__">{labels.manageModels}</option>
      </SelectInline>
    </div>
  );
}

export type ChatViewProps = ComponentProps<typeof ChatView>;
