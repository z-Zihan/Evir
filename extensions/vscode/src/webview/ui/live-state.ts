import type { HostMessage } from "../../types";

export type ActivityRow = {
  seq: number;
  kind: string;
  tool: string;
  risk?: string | undefined;
  approved?: boolean | undefined;
  reason?: string | undefined;
  /** Sub-agent delegation label (subagent-* events). */
  label?: string | undefined;
};

export type Approval = {
  requestId: string;
  title: string;
  detail: string;
  risk: "write" | "execute";
};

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

export function activityRowFrom(message: Extract<HostMessage, { type: "activity" }>): ActivityRow {
  return {
    seq: message.seq,
    kind: message.event,
    tool: message.tool ?? "",
    label: message.label,
    risk: message.risk,
    approved: message.approved,
    reason: message.reason,
  };
}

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
          activityRowFrom(message),
        ],
      };
    case "notice":
      return { ...live, status: { text: message.message, level: message.level } };
    default:
      return live;
  }
}
