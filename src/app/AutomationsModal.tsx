import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock, Pencil, Play, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Switch,
  Textarea,
  Input,
  Tip,
} from "../components/ui";
import { DangerConfirmDialog, FormDialog, InlineError, notify } from "../components/feedback";
import { useProjectStore } from "../features/projects/project-store";
import {
  useAutomationsStore,
  type AutomationApprovalPolicy,
  type AutomationIsolation,
  type AutomationRecord,
} from "../features/automations/automations-store";
import { ScheduleBuilder } from "./automations/ScheduleBuilder";

interface AutomationsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface EditorDraft {
  id?: string;
  name: string;
  projectId: string;
  cronExpr: string;
  isolation: AutomationIsolation;
  approvalPolicy: AutomationApprovalPolicy;
  prompt: string;
  enabled: boolean;
}

export function AutomationsModal({ open, onOpenChange }: AutomationsModalProps) {
  const { t } = useTranslation();
  const projects = useProjectStore((s) => s.projects);
  const loadProjects = useProjectStore((s) => s.load);
  const automations = useAutomationsStore((s) => s.automations);
  const loaded = useAutomationsStore((s) => s.loaded);
  const runningIds = useAutomationsStore((s) => s.runningIds);
  const load = useAutomationsStore((s) => s.load);
  const save = useAutomationsStore((s) => s.save);
  const remove = useAutomationsStore((s) => s.remove);
  const setEnabled = useAutomationsStore((s) => s.setEnabled);
  const runNow = useAutomationsStore((s) => s.runNow);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<EditorDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AutomationRecord | null>(null);

  useEffect(() => {
    if (!open) return;
    void load();
    if (projects.length === 0) void loadProjects();
  }, [open, load, loadProjects, projects.length]);

  const openCreate = () => {
    setError(null);
    setDraft({
      name: "",
      projectId: projects[0]?.id ?? "",
      cronExpr: "0 9 * * 1-5",
      isolation: "worktree",
      approvalPolicy: "plan-only",
      prompt: "",
      enabled: true,
    });
  };

  const openEdit = (item: AutomationRecord) => {
    setError(null);
    setDraft({
      id: item.id,
      name: item.name,
      projectId: item.projectId,
      cronExpr: item.cronExpr,
      isolation: item.isolation,
      approvalPolicy: item.approvalPolicy,
      prompt: item.prompt,
      enabled: item.enabled,
    });
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    if (!draft.projectId) {
      setError(t("automations.errors.noProject"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await save({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        projectId: draft.projectId,
        cronExpr: draft.cronExpr,
        isolation: draft.isolation,
        approvalPolicy: draft.approvalPolicy,
        prompt: draft.prompt,
        enabled: draft.enabled,
      });
      setDraft(null);
      notify.success(t("automations.newAutomation"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async (item: AutomationRecord) => {
    setError(null);
    try {
      await runNow(item.id);
      notify.success(t("automations.runTriggered", { name: item.name }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const projectNameFor = (projectId: string) =>
    projects.find((p) => p.id === projectId)?.displayName ?? projectId;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[86vh] w-full max-w-[760px] flex-col gap-3 overflow-hidden">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-[15px]">
              <Clock size={16} className="text-primary" aria-hidden="true" />
              {t("automations.newAutomation")}
            </DialogTitle>
            <DialogDescription>{t("automations.pageDescription")}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-foreground">
              {t("automations.eyebrow")} ({automations.length})
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={projects.length === 0}
              onClick={openCreate}
            >
              <Plus size={13} />
              {t("automations.newAutomation")}
            </Button>
          </div>

          {error && <InlineError message={error} />}

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
            {!loaded ? null : automations.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border p-8 text-center">
                <Clock size={20} className="text-muted" aria-hidden="true" />
                <p className="max-w-md text-[12px] text-muted">{t("automations.empty")}</p>
                {projects.length > 0 && (
                  <Button size="sm" onClick={openCreate}>
                    <Plus size={13} />
                    {t("automations.newAutomation")}
                  </Button>
                )}
              </div>
            ) : (
              automations.map((item) => {
                const isRunning = Boolean(runningIds[item.id]);
                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-2 rounded-xl border border-border bg-surface px-3.5 py-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">
                        {item.name}
                      </strong>
                      <Badge variant="secondary">{projectNameFor(item.projectId)}</Badge>
                      <Badge variant="secondary">
                        <code>{item.cronExpr}</code>
                      </Badge>
                      <Badge variant={item.isolation === "worktree" ? "success" : "secondary"}>
                        {item.isolation}
                      </Badge>
                      <Switch
                        checked={item.enabled}
                        onCheckedChange={(checked) => void setEnabled(item.id, checked)}
                        aria-label={item.name}
                      />
                    </div>
                    <p className="line-clamp-2 text-[12px] text-muted">{item.prompt}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted">
                      <span>
                        {item.lastRunAt
                          ? t("automations.lastRun", {
                              time: new Date(item.lastRunAt).toLocaleString(),
                            })
                          : t("automations.neverRun")}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={isRunning}
                          onClick={() => void handleRunNow(item)}
                        >
                          <Play size={12} />
                          {isRunning ? t("automations.running") : t("automations.runNow")}
                        </Button>
                        <Tip content={t("common.edit")}>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => openEdit(item)}
                            aria-label={t("common.edit")}
                          >
                            <Pencil size={12} />
                          </Button>
                        </Tip>
                        <Tip content={t("common.delete")}>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-danger"
                            onClick={() => setDeleteTarget(item)}
                            aria-label={t("common.delete")}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </Tip>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </DialogContent>
      </Dialog>

      <FormDialog
        open={draft !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDraft(null);
        }}
        title={draft?.id ? t("automations.editTitle") : t("automations.createTitle")}
        submitLabel={t("common.save")}
        busy={busy}
        onSubmit={() => void handleSaveDraft()}
      >
        {draft && (
          <div className="flex flex-col gap-3 text-[12px]">
            <label className="flex flex-col gap-1">
              <span className="font-medium text-foreground">{t("automations.fields.name")}</span>
              <Input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={t("automations.fields.namePlaceholder")}
                required
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="font-medium text-foreground">{t("automations.fields.project")}</span>
              <select
                value={draft.projectId}
                onChange={(e) => setDraft({ ...draft, projectId: e.target.value })}
                className="h-9 rounded-md border border-border bg-surface px-2 text-[12px] text-foreground"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName} ({p.rootPath})
                  </option>
                ))}
              </select>
            </label>

            <div className="flex flex-col gap-1">
              <span className="font-medium text-foreground">
                {t("automations.fields.schedule")}
              </span>
              <ScheduleBuilder
                value={draft.cronExpr}
                onChange={(cronExpr) => setDraft({ ...draft, cronExpr })}
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-foreground">
                  {t("automations.fields.isolation")}
                </span>
                <select
                  value={draft.isolation}
                  onChange={(e) =>
                    setDraft({ ...draft, isolation: e.target.value as AutomationIsolation })
                  }
                  className="h-9 rounded-md border border-border bg-surface px-2 text-[12px] text-foreground"
                >
                  <option value="worktree">{t("automations.fields.worktreeRecommended")}</option>
                  <option value="local">Local checkout</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="font-medium text-foreground">
                  {t("automations.fields.approvalPolicy")}
                </span>
                <select
                  value={draft.approvalPolicy}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      approvalPolicy: e.target.value as AutomationApprovalPolicy,
                    })
                  }
                  className="h-9 rounded-md border border-border bg-surface px-2 text-[12px] text-foreground"
                >
                  <option value="plan-only">{t("automations.fields.planOnly")}</option>
                  <option value="execute-in-worktree">
                    {t("automations.fields.executeInWorktree")}
                  </option>
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1">
              <span className="font-medium text-foreground">{t("automations.fields.prompt")}</span>
              <Textarea
                rows={4}
                value={draft.prompt}
                onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
                placeholder={t("automations.fields.promptPlaceholder")}
                required
              />
            </label>
          </div>
        )}
      </FormDialog>

      <DangerConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null);
        }}
        title={t("automations.deleteTitle")}
        description={t("automations.deleteDescription", { name: deleteTarget?.name ?? "" })}
        confirmLabel={t("common.delete")}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await remove(deleteTarget.id);
          notify.success(t("automations.deleted", { name: deleteTarget.name }));
          setDeleteTarget(null);
        }}
      />
    </>
  );
}
