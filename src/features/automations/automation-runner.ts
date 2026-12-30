import { desktopStorage } from "../../runtime/desktop-storage-adapter";
import { useChatStore } from "../chat/chat-store";
import { useProjectStore } from "../projects/project-store";
import { useWorkspacePanelStore } from "../workspace/workspace-panel-store";
import { useReviewInboxStore } from "../review/review-comments-store";
import { logger } from "../../core/logging/logger";
import type { AutomationDuePayload } from "./automations-store";

/**
 * Executes a scheduled or manually triggered Automation inside a fresh project
 * thread — optionally creating an isolated Git worktree (`isolation: "worktree"`)
 * — captures the resulting Git diff, and routes the result into the unified
 * Review Inbox so the user can inspect, merge, request changes, or discard.
 */
export async function executeAutomationTask(payload: AutomationDuePayload): Promise<void> {
  const projectStore = useProjectStore.getState();
  if (projectStore.projects.length === 0) {
    await projectStore.load();
  }
  const project = useProjectStore.getState().projects.find((p) => p.id === payload.projectId);
  if (!project) {
    logger.warn("runtime", "automation.project-missing", {
      automationId: payload.automationId,
      projectId: payload.projectId,
    });
    return;
  }

  const mode = payload.approvalPolicy === "plan-only" ? "plan" : "agent";
  const conversationId = await useChatStore
    .getState()
    .createConversation(project.id, `[Auto] ${payload.name}`);
  if (!conversationId) return;

  let worktreeId: string | undefined;
  let worktreePath: string | undefined;
  let branch: string | undefined;

  if (payload.isolation === "worktree" && typeof desktopStorage.gitWorktreeCreate === "function") {
    try {
      worktreeId = `auto-${payload.automationId.slice(0, 8)}-${Date.now().toString(36)}`;
      worktreePath = await desktopStorage.gitWorktreeCreate(project.rootPath, worktreeId);
      branch = `evir/worktree-${worktreeId}`;
      useWorkspacePanelStore.getState().noteRunChanges(1);
    } catch (error) {
      logger.warn("runtime", "automation.worktree-create-failed", {
        automationId: payload.automationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let diffText = "";
  let changedFiles: string[] = [];
  const reviewStatus = "pending" as const;
  let summary = "";

  try {
    const previousActiveId = useChatStore.getState().currentConversationId;
    await useChatStore.getState().selectConversation(conversationId);
    useChatStore.getState().setMode(mode);
    await useChatStore.getState().sendMessage(payload.prompt);

    const finalState = useChatStore.getState();
    const lastAssistant = [...finalState.messages].reverse().find((m) => m.role === "assistant");
    summary =
      lastAssistant?.content?.trim().slice(0, 800) ||
      (finalState.error ? `Automation error: ${finalState.error}` : "Automation run completed.");

    if (worktreePath || project.rootPath) {
      const targetRoot = worktreePath ?? project.rootPath;
      diffText = await desktopStorage.gitDiff(targetRoot, false).catch(() => "");
      const gitStatus = await desktopStorage.gitStatus(targetRoot).catch(() => null);
      changedFiles = gitStatus?.entries?.map((f) => f.file) ?? [];
    }

    if (previousActiveId && previousActiveId !== conversationId) {
      await useChatStore.getState().selectConversation(previousActiveId);
    }
  } catch (error) {
    summary = error instanceof Error ? error.message : String(error);
  }

  await useReviewInboxStore.getState().upsertDbItem({
    id: `automation:${payload.automationId}:${payload.triggeredAt}`,
    conversationId,
    projectId: project.id,
    title: payload.name,
    origin: "automation",
    status: reviewStatus,
    summary,
    diffText: diffText.slice(0, 32_000),
    changedFiles,
    ...(branch ? { branch } : {}),
    ...(worktreeId ? { worktreeId } : {}),
    ...(worktreePath ? { worktreePath } : {}),
    automationId: payload.automationId,
    createdAt: payload.triggeredAt,
    updatedAt: Date.now(),
  });
}
