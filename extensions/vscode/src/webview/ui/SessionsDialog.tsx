import { Download, Pencil, Plus } from "lucide-react";
import { useState } from "react";

import type { Strings } from "../../localization";
import { post, type State } from "../host";
import { DialogShell } from "./DialogShell";
import { Button, Input, TwoStepDelete } from "./primitives";
import { sessionUsageSuffix } from "./Usage";

export function SessionsDialog({ state, labels }: { state: State; labels: Strings }) {
  const dialog = () => document.getElementById("sessions-dialog") as HTMLDialogElement | null;
  return (
    <DialogShell
      id="sessions-dialog"
      closeId="close-sessions"
      titleId="sessions-title"
      title={labels.sessionsTitle}
      onClose={() => dialog()?.close()}
    >
      <div className="px-3 pt-2.5">
        <Button
          id="sessions-new"
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            post({ type: "new-session" });
            dialog()?.close();
          }}
        >
          <Plus className="size-3.5" />
          {labels.newConversation}
        </Button>
      </div>
      <div id="sessions-list" className="grid gap-0.5 p-2">
        {state.sessions.map((session) => (
          <SessionRow
            key={session.id}
            session={session}
            active={session.id === state.activeSessionId}
            labels={labels}
            onSelect={() => {
              post({ type: "select-session", id: session.id });
              dialog()?.close();
            }}
          />
        ))}
      </div>
    </DialogShell>
  );
}

interface SessionProps {
  session: State["sessions"][number];
  labels: Strings;
}

function SessionRow({
  session,
  labels,
  active,
  onSelect,
}: SessionProps & { active: boolean; onSelect: () => void }) {
  return (
    <div
      data-id={session.id}
      tabIndex={0}
      role="button"
      className={"session-row" + (active ? " active" : "")}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return; // inner controls handle their own keys
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <div className="min-w-0">
        <div className="truncate text-[12.5px] font-semibold text-foreground">
          {session.title || labels.untitled}
        </div>
        <div className="truncate text-[11px] text-muted">
          {new Date(session.updatedAt).toLocaleString()}
          {session.mode ? ` · ${labels[session.mode]}` : ""}
          {sessionUsageSuffix(labels, session.usage)}
        </div>
      </div>
      <SessionActions session={session} labels={labels} />
    </div>
  );
}

function SessionActions({ session, labels }: SessionProps) {
  return (
    <div
      className="flex gap-0.5"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <SessionRename session={session} labels={labels} />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={labels.exportConversation}
        aria-label={labels.exportConversation}
        onClick={() => post({ type: "export-session", id: session.id })}
        className="text-muted hover:text-foreground"
      >
        <Download className="size-3" />
      </Button>
      <TwoStepDelete
        title={labels.deleteConversation}
        onConfirm={() => post({ type: "delete-session", id: session.id })}
      />
    </div>
  );
}

function SessionRename({
  session,
  labels,
}: {
  session: { id: string; title: string };
  labels: Strings;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(session.title);
  if (!editing) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={labels.renameConversation}
        aria-label={labels.renameConversation}
        onClick={() => {
          setValue(session.title);
          setEditing(true);
        }}
        className="text-muted hover:text-foreground"
      >
        <Pencil className="size-3" />
      </Button>
    );
  }
  return (
    <Input
      autoFocus
      value={value}
      maxLength={120}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (value.trim()) post({ type: "rename-session", id: session.id, title: value.trim() });
          setEditing(false);
        }
        if (e.key === "Escape") setEditing(false);
      }}
      onBlur={() => setEditing(false)}
      aria-label={labels.renameConversation}
      className="h-7 w-28 text-[12px]"
    />
  );
}
