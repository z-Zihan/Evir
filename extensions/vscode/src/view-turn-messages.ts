import type { AgentActivityEvent, AgentResult, AgentRunnerRunOptions } from "./agent-runner";
import type { HostMessage, ProviderConfig } from "./types";

/** Per-request model controls for a profile (none when the user kept the defaults). */
export function modelOptions(
  profile: Pick<ProviderConfig, "reasoningEffort" | "temperature">,
): AgentRunnerRunOptions["modelOptions"] {
  if (profile.reasoningEffort === "off" && profile.temperature === undefined) return undefined;
  return {
    ...(profile.reasoningEffort !== "off" ? { reasoningEffort: profile.reasoningEffort } : {}),
    ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
  };
}

/** Only forward the fields used by the activity timeline. */
export function activityMessage(
  event: AgentActivityEvent,
  seq: number,
): Extract<HostMessage, { type: "activity" }> {
  const message = { type: "activity" as const, event: event.kind, seq };
  switch (event.kind) {
    case "approval-waiting":
      return { ...message, tool: event.tool, risk: event.risk };
    case "approval-resolved":
      return { ...message, tool: event.tool, approved: event.approved };
    case "tool-failed":
      return { ...message, tool: event.tool, reason: event.reason };
    case "tool-started":
    case "tool-completed":
      return { ...message, tool: event.tool };
    case "subagent-started":
    case "subagent-completed":
      return {
        ...message,
        tool: "agent",
        label: event.label,
        ...(event.kind === "subagent-completed" ? { approved: event.approved } : {}),
      };
    default:
      return message;
  }
}

export function turnOutcome(
  result: AgentResult,
  aborted: boolean,
  stoppedText: string,
): {
  status: Extract<HostMessage, { type: "stream-end" }>["status"];
  finalContent: string;
  error: string | undefined;
  unresolved: string[];
} {
  // Tool calls that were denied/failed and never succeeded make the run
  // incomplete even though the model produced a final answer (P0-4).
  const unresolved = result.unresolvedFailures ?? [];
  const stopped = aborted || result.stopped;
  const error = stopped ? undefined : result.error;
  const status = stopped
    ? "stopped"
    : error
      ? "error"
      : unresolved.length
        ? "incomplete"
        : "complete";
  // Keep streamed text on stop, never a provider's cancellation error.
  const finalContent = result.content || (stopped ? stoppedText : error ? `Error: ${error}` : "");
  return { status, finalContent, error, unresolved };
}
