import type * as vscode from "vscode";
import { z } from "zod";
import type { TokenBreakdown } from "../../../src/core/usage/types";
import { addCallUsage, EMPTY_TOTALS, hasUsage, type UsageTotals } from "./usage";

/**
 * Persisted token usage (counts only — never prompts or replies):
 *   workspaceState evir.usage.sessions = { version: 1, sessions: { [sessionId]: UsageTotals } }
 *   globalState    evir.usage.global   = { version: 1, totals: UsageTotals }
 * Conversations live in workspaceState, so their usage does too; the all-time total spans
 * workspaces. Unreadable or unknown-version data is backed up under `<key>.raw` and the store
 * starts from zero instead of failing.
 */
export const USAGE_VERSION = 1;
export const SESSION_USAGE_KEY = "evir.usage.sessions";
export const GLOBAL_USAGE_KEY = "evir.usage.global";

const count = z.number().int().nonnegative().finite();
const totalsSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  totalTokens: count,
  calls: count,
});
const sessionsFileSchema = z.object({
  version: z.literal(USAGE_VERSION),
  sessions: z.record(z.string().min(1).max(64), totalsSchema),
});
const globalFileSchema = z.object({
  version: z.literal(USAGE_VERSION),
  totals: totalsSchema,
});

type UsageContext = Pick<vscode.ExtensionContext, "workspaceState" | "globalState">;

export class UsageStore {
  private sessions: Record<string, UsageTotals>;
  private global: UsageTotals;

  constructor(private readonly context: UsageContext) {
    this.sessions = this.read(context.workspaceState, SESSION_USAGE_KEY, sessionsFileSchema, {
      version: USAGE_VERSION,
      sessions: {},
    }).sessions;
    this.global = this.read(context.globalState, GLOBAL_USAGE_KEY, globalFileSchema, {
      version: USAGE_VERSION,
      totals: { ...EMPTY_TOTALS },
    }).totals;
  }

  session(id: string | undefined): UsageTotals {
    return (id && this.sessions[id]) || EMPTY_TOTALS;
  }

  total(): UsageTotals {
    return this.global;
  }

  /**
   * Adds one finished model call. `sessionId` is omitted when the conversation no longer exists
   * (the call still counts toward the all-time total). `liveSessionIds` prunes entries of
   * conversations that were deleted or evicted by the history cap.
   */
  async record(
    usage: TokenBreakdown | undefined,
    sessionId: string | undefined,
    liveSessionIds?: readonly string[],
  ): Promise<void> {
    if (!hasUsage(usage)) return;
    // Another window may have added to the shared total since we loaded it; start from the
    // latest persisted value so concurrent windows do not overwrite each other's calls.
    const latest = globalFileSchema.safeParse(this.context.globalState.get(GLOBAL_USAGE_KEY));
    this.global = addCallUsage(latest.success ? latest.data.totals : this.global, usage);
    if (sessionId) this.sessions[sessionId] = addCallUsage(this.session(sessionId), usage);
    if (liveSessionIds) {
      const live = new Set(liveSessionIds);
      for (const id of Object.keys(this.sessions)) if (!live.has(id)) delete this.sessions[id];
    }
    await Promise.all([this.persistSessions(), this.persistGlobal()]);
  }

  async forget(sessionId: string): Promise<void> {
    if (!(sessionId in this.sessions)) return;
    delete this.sessions[sessionId];
    await this.persistSessions();
  }

  /** `Evir: Reset Usage Statistics` — clears this workspace's conversations and the all-time total. */
  async reset(): Promise<void> {
    this.sessions = {};
    this.global = { ...EMPTY_TOTALS };
    await Promise.all([this.persistSessions(), this.persistGlobal()]);
  }

  private read<T>(memento: vscode.Memento, key: string, schema: z.ZodType<T>, fallback: T): T {
    const raw = memento.get<unknown>(key);
    if (raw === undefined) return fallback;
    const parsed = schema.safeParse(raw);
    if (parsed.success) return parsed.data;
    // Corrupt or from another schema version: keep a copy rather than dropping it silently.
    void memento.update(`${key}.raw`, raw);
    return fallback;
  }

  private persistSessions(): Thenable<void> {
    return this.context.workspaceState.update(SESSION_USAGE_KEY, {
      version: USAGE_VERSION,
      sessions: this.sessions,
    });
  }

  private persistGlobal(): Thenable<void> {
    return this.context.globalState.update(GLOBAL_USAGE_KEY, {
      version: USAGE_VERSION,
      totals: this.global,
    });
  }
}
