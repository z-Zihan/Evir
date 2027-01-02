import { X } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import type { Strings } from "../../localization";
import {
  exactSlashCommand,
  executeSlashCommand,
  matchSlashCommands,
  slashMenuKey,
  type SlashCommandId,
} from "../../slash-commands";
import { SLASH_MENU_ID, SlashMenu, slashOptionId } from "./SlashMenu";
import { post, type State } from "../host";
import type { ChatProps } from "./chat-types";
import { agentDisclosure, composeMessage } from "./composer-input";
import { ComposerTools } from "./ComposerTools";
import { Button, Textarea } from "./primitives";
import type { Editor } from "./use-chat";

interface ComposerProps extends ChatProps {
  editor: Editor;
  notify: (text: string) => void;
}

export function Composer(props: ComposerProps) {
  const { state, labels, actions, editor } = props;
  const { draft, attachments, setSlashIndex } = editor;
  const disclosure = agentDisclosure(state, labels);
  const agentBlocked = Boolean(disclosure);
  const commands = composerCommands(props, disclosure);
  const { slashItems, slashSelected, slashContext, runSlash, submit } = commands;
  return (
    <div className="composer relative rounded-lg border border-border bg-surface focus-within:border-border-strong">
      <SlashMenu
        items={slashItems}
        selected={slashSelected}
        context={slashContext}
        labels={labels}
        onRun={runSlash}
        onHover={setSlashIndex}
      />
      {attachments.length > 0 && <Attachments editor={editor} labels={labels} />}
      <Prompt state={state} labels={labels} editor={editor} commands={commands} />
      <ModeStatus state={state} labels={labels} disclosure={disclosure} />
      <ComposerTools
        state={state}
        labels={labels}
        actions={actions}
        agentBlocked={agentBlocked}
        canSend={
          !state.running && Boolean(draft.trim() || attachments.some((item) => item.text.trim()))
        }
        onSend={submit}
      />
    </div>
  );
}

function composerCommands(
  { state, labels, actions, editor, notify }: ComposerProps,
  disclosure: string,
) {
  const { draft, setDraft, attachments, setAttachments, promptRef } = editor;
  const { slashIndex, setSlashIndex, slashDismissed, setSlashDismissed } = editor;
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
      notify,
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
    const text = composeMessage(attachments, draft);
    if (!text || state.running) return;
    actions.send(text, state.mode);
    setDraft("");
    setAttachments([]);
  };
  return { slashItems, slashSelected, slashContext, runSlash, submit };
}

type Commands = ReturnType<typeof composerCommands>;

function onPromptKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  editor: Editor,
  commands: Commands,
  sendKey: State["settings"]["sendKey"],
) {
  const { draft, setSlashIndex, setSlashDismissed } = editor;
  const { slashItems, slashSelected, runSlash, submit } = commands;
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
  if (sendKey !== "mod+enter" && !event.shiftKey) {
    event.preventDefault();
    submit();
  }
}

function Prompt({
  state,
  labels,
  editor,
  commands,
}: {
  state: State;
  labels: Strings;
  editor: Editor;
  commands: Commands;
}) {
  const { promptRef, draft, setDraft, setSlashIndex, setSlashDismissed } = editor;
  const { slashItems, slashSelected } = commands;
  return (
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
      onKeyDown={(event) => onPromptKey(event, editor, commands, state.settings.sendKey)}
      aria-controls={slashItems.length > 0 ? SLASH_MENU_ID : undefined}
      aria-activedescendant={
        slashItems[slashSelected] ? slashOptionId(slashItems[slashSelected]) : undefined
      }
      rows={2}
      aria-label={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
      placeholder={state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk}
      className="field-sizing-content block max-h-48 min-h-10 resize-none overflow-y-auto border-0 bg-transparent px-3 pt-3 pb-1 shadow-none focus-visible:ring-0"
    />
  );
}

function Attachments({ editor, labels }: { editor: Editor; labels: Strings }) {
  const { attachments, setAttachments } = editor;
  return (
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
              setAttachments((previous) => previous.filter((entry) => entry.key !== item.key))
            }
          >
            <X className="size-3" />
          </Button>
        </Badge>
      ))}
    </div>
  );
}

function ModeStatus({
  state,
  labels,
  disclosure,
}: {
  state: State;
  labels: Strings;
  disclosure: string;
}) {
  return (
    <>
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
    </>
  );
}
