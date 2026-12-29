import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type { HostMessage } from "../../types";
import type { State } from "../host";
import type { Attachment } from "./chat-types";
import { insertDraftText } from "./composer-input";
import { openDialog } from "./DialogShell";
import { initialLive, liveReducer, type LiveState } from "./live-state";

function useEditor() {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // Slash menu: highlighted row, and the draft the user dismissed it for (Esc) — it stays closed
  // until the next edit (cleared in the textarea's onChange), so `/…` can still be sent as plain
  // text.
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  return {
    draft,
    setDraft,
    attachments,
    setAttachments,
    slashIndex,
    setSlashIndex,
    slashDismissed,
    setSlashDismissed,
    promptRef,
  };
}

export type Editor = ReturnType<typeof useEditor>;

function useTranscriptScroll(state: State, live: LiveState) {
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
  return { scrollRef, trackScroll };
}

function useHostEvents(
  state: State,
  { setAttachments, setDraft, promptRef }: Editor,
  setLive: Dispatch<SetStateAction<LiveState>>,
) {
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
          setDraft((previous) => insertDraftText(previous, message.text));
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
  }, [state.activeSessionId, promptRef, setDraft, setAttachments, setLive]);
}

export function useChat(state: State) {
  const [live, setLive] = useState<LiveState>(initialLive);
  const editor = useEditor();
  const scroll = useTranscriptScroll(state, live);
  useHostEvents(state, editor, setLive);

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

  const resolveApproval = (id: string) =>
    setLive((previous) => ({
      ...previous,
      approvals: previous.approvals.filter((a) => a.requestId !== id),
    }));

  const notify = (text: string) =>
    setLive((previous) => ({ ...previous, status: { text, level: "warning" } }));

  return { live, editor, scroll, resolveApproval, notify };
}
