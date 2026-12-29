import type { ComponentProps } from "react";
import type { Strings } from "../../localization";
import { post } from "../host";
import type { ChatProps } from "./chat-types";
import { Composer } from "./Composer";
import { Header } from "./Header";
import { MessageList } from "./MessageList";
import { Button } from "./primitives";
import { RunStatus } from "./RunStatus";
import { UsageStatus } from "./Usage";
import { useChat } from "./use-chat";

export type { Actions } from "./chat-types";
export { initialLive, liveReducer, type LiveState } from "./live-state";

export function ChatView({ state, labels, actions }: ChatProps) {
  const { live, editor, scroll, resolveApproval, notify } = useChat(state);
  return (
    <div className="flex h-full flex-col">
      <Header state={state} labels={labels} actions={actions} />
      {state.loadError && <LoadError labels={labels} />}
      <MessageList
        state={state}
        labels={labels}
        live={live}
        {...scroll}
        onPick={(text) => {
          editor.setDraft(text);
          editor.promptRef.current?.focus();
        }}
        onConfigure={actions.openConfig}
      />
      <footer className="composer-wrap shrink-0 px-3 pb-2.5">
        <RunStatus
          live={live}
          labels={labels}
          showActivity={state.settings.showActivity}
          resolveApproval={resolveApproval}
        />
        <Composer state={state} labels={labels} actions={actions} editor={editor} notify={notify} />
        <UsageStatus usage={state.usage.session} labels={labels} />
      </footer>
    </div>
  );
}

function LoadError({ labels }: { labels: Strings }) {
  return (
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
  );
}

export type ChatViewProps = ComponentProps<typeof ChatView>;
