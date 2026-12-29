import { Download, History, Pencil, Plus, Settings, Trash2 } from "lucide-react";

import type { Strings } from "../../localization";
import { post, type State } from "../host";
import type { ChatProps } from "./chat-types";
import { openDialog } from "./DialogShell";
import { Button, IconButton } from "./primitives";

export function Header({ state, labels, actions }: ChatProps) {
  return (
    <header
      id="toolbar"
      className="toolbar flex h-9 shrink-0 items-center gap-0.5 border-b border-border pl-2.5 pr-1.5"
    >
      <SessionTitle state={state} labels={labels} />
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

function SessionTitle({ state, labels }: { state: State; labels: Strings }) {
  return (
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
