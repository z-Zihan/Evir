import type { RefObject } from "react";
import type { Strings } from "../../localization";
import type { State } from "../host";
import type { LiveState } from "./live-state";
import { EmptyState, MessageRow } from "./Transcript";

interface MessageListProps {
  state: State;
  labels: Strings;
  live: LiveState;
  scrollRef: RefObject<HTMLElement | null>;
  trackScroll: () => void;
  onPick: (text: string) => void;
  onConfigure: () => void;
}

export function MessageList(props: MessageListProps) {
  const { state, labels, live, scrollRef, trackScroll, onPick, onConfigure } = props;
  const messages = state.messages;
  const showingStream =
    live.streamId !== undefined && (live.streamText.length > 0 || state.running);

  return (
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
          onPick={onPick}
          onConfigure={onConfigure}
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
  );
}
