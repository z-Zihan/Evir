import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitMerge,
  Inbox,
  MessageSquareDiff,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Textarea,
  Tip,
} from "../components/ui";
import { FormDialog, InlineError, notify } from "../components/feedback";
import { parseUnifiedDiff } from "../core/diff/parse-unified-diff";
import { desktopStorage } from "../runtime/desktop-storage-adapter";
import { useProjectStore } from "../features/projects/project-store";
import { useChatStore } from "../features/chat/chat-store";
import { useWorkspacePanelStore } from "../features/workspace/workspace-panel-store";
import {
  useReviewInboxStore,
  type InlineReviewComment,
  type ReviewItemRecord,
} from "../features/review/review-comments-store";

interface ReviewInboxModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialScope?: "all" | "current";
  onInjectDraftToComposer?: (text: string) => void;
}

export function ReviewInboxModal({
  open,
  onOpenChange,
  initialScope = "all",
  onInjectDraftToComposer,
}: ReviewInboxModalProps) {
  const { t } = useTranslation();
  const projects = useProjectStore((s) => s.projects);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const currentConversationId = useChatStore((s) => s.currentConversationId);
  const setTab = useWorkspacePanelStore((s) => s.setTab);

  const dbItems = useReviewInboxStore((s) => s.dbItems);
  const loading = useReviewInboxStore((s) => s.loading);
  const refresh = useReviewInboxStore((s) => s.refresh);
  const upsertDbItem = useReviewInboxStore((s) => s.upsertDbItem);
  const removeDbItem = useReviewInboxStore((s) => s.removeDbItem);
  const storeInlineComments = useReviewInboxStore((s) => s.inlineComments);

  const [scope, setScope] = useState<string>(initialScope === "current" ? "current" : "all");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedbackTarget, setFeedbackTarget] = useState<ReviewItemRecord | null>(null);
  const [feedbackBody, setFeedbackBody] = useState("");

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  const visibleItems = useMemo(() => {
    const all = [...dbItems];
    if (scope === "all") return all;
    const targetId = scope === "current" ? currentConversationId : scope;
    return all.filter((item) => item.projectId === targetId || item.conversationId === targetId);
  }, [dbItems, scope, currentConversationId]);

  const pendingCount = visibleItems.filter((i) => i.status === "pending").length;
  const resolvedCount = visibleItems.length - pendingCount;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleOpenThread = async (item: ReviewItemRecord) => {
    if (item.conversationId) {
      await selectConversation(item.conversationId);
      setTab("changes");
    }
    onOpenChange(false);
  };

  const handleApprove = async (item: ReviewItemRecord) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      // If this came from an isolated worktree, merge it into the project's base branch safely.
      if (item.worktreeId && item.projectId) {
        const project = projects.find((p) => p.id === item.projectId);
        if (project && typeof desktopStorage.gitWorktreeMerge === "function") {
          await desktopStorage.gitWorktreeMerge(project.rootPath, item.worktreeId);
          await desktopStorage
            .gitWorktreeRemove(project.rootPath, item.worktreeId)
            .catch(() => undefined);
          notify.success(t("reviewInbox.mergedToast", { title: item.title }));
        } else {
          notify.success(t("reviewInbox.approvedToast", { title: item.title }));
        }
      } else {
        notify.success(t("reviewInbox.approvedToast", { title: item.title }));
      }
      await upsertDbItem({ ...item, status: "approved", updatedAt: Date.now() });
    } catch (cause) {
      setErrorMsg(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (item: ReviewItemRecord) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      if (item.worktreeId && item.projectId) {
        const project = projects.find((p) => p.id === item.projectId);
        if (project && typeof desktopStorage.gitWorktreeRemove === "function") {
          await desktopStorage
            .gitWorktreeRemove(project.rootPath, item.worktreeId)
            .catch(() => undefined);
        }
      }
      await upsertDbItem({ ...item, status: "rejected", updatedAt: Date.now() });
      notify.success(t("reviewInbox.rejectedToast", { title: item.title }));
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!feedbackTarget || !feedbackBody.trim()) return;
    if (feedbackTarget.conversationId) {
      await selectConversation(feedbackTarget.conversationId);
    }
    const formatted = `[Review feedback · ${feedbackTarget.title}]: ${feedbackBody.trim()}`;
    await upsertDbItem({ ...feedbackTarget, status: "changes_requested", updatedAt: Date.now() });
    setFeedbackTarget(null);
    setFeedbackBody("");
    onOpenChange(false);
    onInjectDraftToComposer?.(formatted);
  };

  // Also allow attaching unparsed inline diff review comments cleanly if no raw diffText is stored.
  const renderInlineCommentsBlock = (itemId: string) => {
    const matching: InlineReviewComment[] = storeInlineComments.filter((c) =>
      itemId.includes(c.file),
    );
    if (matching.length === 0) return null;
    return (
      <div className="mt-2 rounded-lg border border-border bg-surface-subtle p-2 text-[11px]">
        {matching.map((c) => (
          <div key={c.id} className="truncate">
            <code>
              {c.file}:{c.line}
            </code>{" "}
            — {c.body}
          </div>
        ))}
      </div>
    );
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[86vh] w-full max-w-[820px] flex-col gap-3 overflow-hidden">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <Inbox size={16} className="text-primary" aria-hidden="true" />
              {t("reviewInbox.title")}
            </DialogTitle>
            <DialogDescription>{t("reviewInbox.eyebrow")}</DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[12px]">
              <label className="flex items-center gap-1.5 text-muted">
                <span>{t("reviewInbox.scopeFilter")}</span>
                <select
                  value={scope}
                  onChange={(e) => setScope(e.target.value)}
                  className="h-7 rounded-md border border-border bg-surface px-2 text-[11.5px] text-foreground"
                >
                  <option value="all">{t("reviewInbox.allScopes")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <Badge variant={pendingCount > 0 ? "warning" : "secondary"}>
                {t("reviewInbox.statusPending", { count: pendingCount })}
              </Badge>
              <Badge variant="secondary">
                {t("reviewInbox.statusResolved", { count: resolvedCount })}
              </Badge>
            </div>

            <Button size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()}>
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
              {t("reviewInbox.refresh")}
            </Button>
          </div>

          {errorMsg && <InlineError message={errorMsg} />}

          <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto pr-0.5">
            {visibleItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border p-8 text-center">
                <Inbox size={22} className="text-muted" aria-hidden="true" />
                <p className="max-w-md text-[12px] text-muted">{t("reviewInbox.empty")}</p>
              </div>
            ) : (
              visibleItems.map((item) => {
                const isExpanded = expandedIds.has(item.id);
                const parsed = item.diffText ? parseUnifiedDiff(item.diffText) : [];
                const itemBusy = busyId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-surface px-3.5 py-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{t(`reviewInbox.origin.${item.origin}`)}</Badge>
                      <strong className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">
                        {item.title}
                      </strong>
                      {item.branch && (
                        <Badge variant="secondary">
                          <code>{item.branch}</code>
                        </Badge>
                      )}
                      <Badge
                        variant={
                          item.status === "approved"
                            ? "success"
                            : item.status === "rejected"
                              ? "danger"
                              : item.status === "pending"
                                ? "warning"
                                : "secondary"
                        }
                      >
                        {t(`reviewInbox.status.${item.status}`)}
                      </Badge>
                    </div>

                    <p className="line-clamp-3 text-[12px] leading-relaxed text-muted">
                      {item.summary}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex items-center gap-2 text-[11px] text-muted">
                        {item.changedFiles && item.changedFiles.length > 0 && (
                          <span>
                            {t("reviewInbox.fileCount", { count: item.changedFiles.length })}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => toggleExpand(item.id)}
                          className="inline-flex cursor-pointer items-center gap-1 text-primary hover:underline"
                        >
                          {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                          {t("reviewInbox.expandDiff")}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleOpenThread(item)}
                        >
                          <ExternalLink size={12} />
                          {t("reviewInbox.inspectThread")}
                        </Button>

                        {item.status === "pending" && (
                          <>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={itemBusy}
                              onClick={() => setFeedbackTarget(item)}
                            >
                              <MessageSquareDiff size={12} />
                              {t("reviewInbox.requestChanges")}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-danger"
                              disabled={itemBusy}
                              onClick={() => void handleReject(item)}
                            >
                              <XCircle size={12} />
                              {item.worktreeId
                                ? t("reviewInbox.discardWorktree")
                                : t("reviewInbox.reject")}
                            </Button>
                            <Button
                              size="sm"
                              disabled={itemBusy}
                              onClick={() => void handleApprove(item)}
                            >
                              {item.worktreeId ? (
                                <GitMerge size={12} />
                              ) : (
                                <CheckCircle2 size={12} />
                              )}
                              {item.worktreeId
                                ? t("reviewInbox.approveMerge")
                                : t("reviewInbox.approve")}
                            </Button>
                          </>
                        )}

                        <Tip content={t("reviewInbox.deleteItem")}>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted hover:text-danger"
                            onClick={() => void removeDbItem(item.id)}
                            aria-label={t("reviewInbox.deleteItem")}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </Tip>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="mt-1 max-h-[260px] overflow-auto rounded-lg border border-border bg-surface-subtle p-2 font-mono text-[11px]">
                        {item.changedFiles && item.changedFiles.length > 0 && (
                          <div className="mb-1.5 flex flex-wrap gap-1 border-b border-border pb-1.5">
                            {item.changedFiles.map((file) => (
                              <span
                                key={file}
                                className="rounded bg-surface px-1.5 py-0.5 text-[10.5px] text-foreground"
                              >
                                {file}
                              </span>
                            ))}
                          </div>
                        )}
                        {parsed.length > 0 ? (
                          parsed.map((fileDiff) => (
                            <div key={fileDiff.path} className="mb-2">
                              <div className="mb-1 font-semibold text-foreground">
                                {fileDiff.path}{" "}
                                <span className="text-success">+{fileDiff.additions}</span>{" "}
                                <span className="text-danger">−{fileDiff.deletions}</span>
                              </div>
                              {fileDiff.hunks.flatMap((hunk) =>
                                hunk.lines.map((line, idx) => (
                                  <div
                                    key={`${fileDiff.path}:${hunk.header}:${idx}`}
                                    className={
                                      line.type === "add"
                                        ? "bg-success/12 text-success"
                                        : line.type === "del"
                                          ? "bg-danger/12 text-danger"
                                          : line.type === "hunk"
                                            ? "text-primary/80"
                                            : "text-muted"
                                    }
                                  >
                                    <pre className="m-0 whitespace-pre-wrap break-all">
                                      {line.type === "add"
                                        ? `+${line.content}`
                                        : line.type === "del"
                                          ? `-${line.content}`
                                          : line.type === "context"
                                            ? ` ${line.content}`
                                            : line.content}
                                    </pre>
                                  </div>
                                )),
                              )}
                            </div>
                          ))
                        ) : (
                          <div className="text-muted">
                            {item.diffText || item.changedFiles?.join("\n") || "—"}
                          </div>
                        )}
                        {renderInlineCommentsBlock(item.id)}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      <FormDialog
        open={feedbackTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setFeedbackTarget(null);
        }}
        title={t("reviewInbox.feedbackTitle", { title: feedbackTarget?.title ?? "" })}
        submitLabel={t("reviewInbox.sendFeedback")}
        onSubmit={() => void handleSubmitFeedback()}
      >
        <Textarea
          rows={4}
          value={feedbackBody}
          onChange={(e) => setFeedbackBody(e.target.value)}
          placeholder={t("reviewInbox.feedbackPlaceholder")}
        />
      </FormDialog>
    </>
  );
}
