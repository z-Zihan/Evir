import { useOrchestrationStore } from "../orchestration/orchestration-store";
import { useReviewInboxStore } from "../review/review-comments-store";
import type { OrchestrationSnapshot } from "../../core/orchestration/types";

let bridgeUnsubscribe: (() => void) | null = null;
const recordedKeys = new Set<string>();

function recordSnapshotWorktrees(snapshot: OrchestrationSnapshot): void {
  if (
    snapshot.phase !== "finished" &&
    snapshot.phase !== "paused" &&
    snapshot.phase !== "blocked"
  ) {
    return;
  }
  const lastRunEvent = snapshot.events.at(-1);
  const worktreeMentions = snapshot.events
    .map((ev) => (typeof ev.data?.worktreeId === "string" ? ev.data.worktreeId : null))
    .filter((id): id is string => Boolean(id));

  if (worktreeMentions.length === 0) return;

  const key = `${snapshot.runId}:${snapshot.phase}`;
  if (recordedKeys.has(key)) return;
  recordedKeys.add(key);

  const changedFiles = Array.from(
    new Set(snapshot.assignments.flatMap((a) => a.contextReferences)),
  );
  const now = Date.now();
  const summary =
    lastRunEvent?.summary ||
    snapshot.brief.objective ||
    "Isolated worktree run reached a review checkpoint.";

  for (const worktreeId of worktreeMentions) {
    const id = `wt-run:${snapshot.runId}:${worktreeId}`;
    const existing = useReviewInboxStore.getState().dbItems.find((item) => item.id === id);
    if (existing && existing.status !== "pending") continue;

    void useReviewInboxStore
      .getState()
      .upsertDbItem({
        id,
        conversationId: snapshot.conversationId,
        title: snapshot.brief.objective.slice(0, 96) || `Worktree run (${worktreeId})`,
        origin: "worktree_run",
        status: "pending",
        summary,
        changedFiles,
        worktreeId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      .catch(() => undefined);
  }
}

/**
 * Subscribes to `useOrchestrationStore` and automatically records any completed,
 * paused, or blocked worktree-backed orchestration run into the Review Inbox.
 */
export function startWorktreeReviewInboxBridge(): () => void {
  if (bridgeUnsubscribe) return bridgeUnsubscribe;
  const current = useOrchestrationStore.getState().current;
  if (current) recordSnapshotWorktrees(current);

  bridgeUnsubscribe = useOrchestrationStore.subscribe((state, prev) => {
    for (const [convId, snap] of Object.entries(state.byConversation)) {
      if (prev.byConversation[convId] !== snap) {
        recordSnapshotWorktrees(snap);
      }
    }
  });
  return bridgeUnsubscribe;
}

export function stopWorktreeReviewInboxBridge(): void {
  bridgeUnsubscribe?.();
  bridgeUnsubscribe = null;
  recordedKeys.clear();
}
