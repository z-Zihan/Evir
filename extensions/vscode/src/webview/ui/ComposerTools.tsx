import { Paperclip, Send } from "lucide-react";

import type { Strings } from "../../localization";
import type { PermissionLevel } from "../../types";
import { post, type State } from "../host";
import type { ChatProps } from "./chat-types";
import { Button, IconButton, SelectInline, SendButton } from "./primitives";

type ModeProps = ChatProps & { agentBlocked: boolean };
type SendProps = { state: State; labels: Strings; canSend: boolean; onSend: () => void };

export function ComposerTools({
  state,
  labels,
  actions,
  agentBlocked,
  canSend,
  onSend,
}: ChatProps & {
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
      <ModeButtons state={state} labels={labels} actions={actions} agentBlocked={agentBlocked} />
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
      <SendControls state={state} labels={labels} canSend={canSend} onSend={onSend} />
      <ModelSelector state={state} labels={labels} actions={actions} />
    </div>
  );
}

function ModeButtons({ state, labels, actions, agentBlocked }: ModeProps) {
  return (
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
  );
}

function SendControls({ state, labels, canSend, onSend }: SendProps) {
  return (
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
  );
}

function ModelSelector({ state, labels, actions }: ChatProps) {
  return (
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
  );
}
