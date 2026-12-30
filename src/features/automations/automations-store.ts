import { create } from "zustand";
import { getRuntime } from "../../runtime/use-runtime";
import { getStructuredStorage } from "../../runtime/structured-storage";
import { tauriListen } from "../../runtime/tauri-ipc";
import { desktopStorage } from "../../runtime/desktop-storage-adapter";
import { logger } from "../../core/logging/logger";

export type AutomationIsolation = "worktree" | "local";
export type AutomationApprovalPolicy = "plan-only" | "execute-in-worktree";

export interface AutomationRecord {
  id: string;
  projectId: string;
  name: string;
  prompt: string;
  /** Standard 5-field cron expression: `minute hour dom month dow`. */
  cronExpr: string;
  tz: string;
  isolation: AutomationIsolation;
  approvalPolicy: AutomationApprovalPolicy;
  modelId?: string;
  enabled: boolean;
  lastRunAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AutomationDuePayload {
  automationId: string;
  projectId: string;
  name: string;
  prompt: string;
  cronExpr: string;
  isolation: AutomationIsolation;
  approvalPolicy: AutomationApprovalPolicy;
  modelId?: string;
  triggeredAt: number;
}

interface AutomationsState {
  automations: AutomationRecord[];
  loaded: boolean;
  runningIds: Record<string, boolean>;
  load: () => Promise<void>;
  save: (
    input: Omit<AutomationRecord, "id" | "tz" | "createdAt" | "updatedAt"> & {
      id?: string;
      tz?: string;
    },
  ) => Promise<AutomationRecord>;
  remove: (id: string) => Promise<void>;
  setEnabled: (id: string, enabled: boolean) => Promise<void>;
  runNow: (id: string) => Promise<void>;
}

const LOCAL_TZ =
  typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" : "UTC";

let schedulerUnlisten: (() => void) | null = null;

/**
 * Ensures the Rust background scheduler event listener (`evir://automation-due`)
 * is registered once on Desktop. Delegates execution into the active chat store
 * cleanly without blocking the UI thread.
 */
export async function ensureAutomationSchedulerStarted(trigger: {
  executeScheduledAutomation: (payload: AutomationDuePayload) => Promise<void>;
}): Promise<void> {
  if (
    schedulerUnlisten ||
    getRuntime().target !== "desktop" ||
    !("__TAURI_INTERNALS__" in globalThis)
  ) {
    return;
  }
  schedulerUnlisten = await tauriListen<AutomationDuePayload>("evir://automation-due", (event) => {
    const payload = event.payload;
    void trigger.executeScheduledAutomation(payload).catch((error) => {
      logger.warn("runtime", "automation.scheduled-run-failed", {
        automationId: payload.automationId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
}

export const useAutomationsStore = create<AutomationsState>((set, get) => ({
  automations: [],
  loaded: false,
  runningIds: {},

  load: async () => {
    try {
      const records = await getStructuredStorage().readAll<AutomationRecord>("automations");
      const sorted = [...records].sort((a, b) => b.updatedAt - a.updatedAt);
      set({ automations: sorted, loaded: true });
    } catch {
      set({ automations: [], loaded: true });
    }
  },

  save: async (input) => {
    if (
      "__TAURI_INTERNALS__" in globalThis &&
      typeof desktopStorage.automationsValidateCron === "function"
    ) {
      await desktopStorage.automationsValidateCron(input.cronExpr.trim());
    }
    const now = Date.now();
    const existing = input.id ? get().automations.find((a) => a.id === input.id) : undefined;
    const record: AutomationRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      projectId: input.projectId,
      name: input.name.trim(),
      prompt: input.prompt.trim(),
      cronExpr: input.cronExpr.trim(),
      tz: input.tz || LOCAL_TZ,
      isolation: input.isolation,
      approvalPolicy: input.approvalPolicy,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      enabled: input.enabled,
      ...(existing?.lastRunAt !== undefined ? { lastRunAt: existing.lastRunAt } : {}),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await getStructuredStorage().write("automations", record.id, record);
    const next = [record, ...get().automations.filter((a) => a.id !== record.id)];
    set({ automations: next, loaded: true });
    return record;
  },

  remove: async (id) => {
    await getStructuredStorage().delete("automations", id);
    set({ automations: get().automations.filter((a) => a.id !== id) });
  },

  setEnabled: async (id, enabled) => {
    const existing = get().automations.find((a) => a.id === id);
    if (!existing) return;
    const updated: AutomationRecord = { ...existing, enabled, updatedAt: Date.now() };
    await getStructuredStorage().write("automations", id, updated);
    set({
      automations: get().automations.map((a) => (a.id === id ? updated : a)),
    });
  },

  runNow: async (id) => {
    const record = get().automations.find((a) => a.id === id);
    if (!record) return;
    if (get().runningIds[id]) return;
    set({ runningIds: { ...get().runningIds, [id]: true } });
    try {
      const updated: AutomationRecord = { ...record, lastRunAt: Date.now(), updatedAt: Date.now() };
      await getStructuredStorage().write("automations", id, updated);
      set({
        automations: get().automations.map((a) => (a.id === id ? updated : a)),
      });
      const { executeAutomationTask } = await import("./automation-runner");
      await executeAutomationTask({
        automationId: record.id,
        projectId: record.projectId,
        name: record.name,
        prompt: record.prompt,
        cronExpr: record.cronExpr,
        isolation: record.isolation,
        approvalPolicy: record.approvalPolicy,
        ...(record.modelId ? { modelId: record.modelId } : {}),
        triggeredAt: Date.now(),
      });
    } finally {
      const nextRunning = { ...get().runningIds };
      delete nextRunning[id];
      set({ runningIds: nextRunning });
    }
  },
}));
