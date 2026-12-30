import { logger } from "../logging/logger";
import { interpolatePluginVars, interpolateRecord } from "./frontmatter";
import type {
  HookDecision,
  HookDecisionKind,
  HookExecutionAuditEntry,
  HookLifecycleEvent,
  PluginHookHandler,
  PluginHookRule,
  PluginSettingValue,
} from "./types";

export interface HookRuntimeHost {
  getWorkspaceRoot?: () => string | null | undefined;
  storage?: {
    runCommand?: (
      cwd: string,
      command: string,
      args: string[],
      timeoutMs?: number,
      extraEnv?: Record<string, string>,
    ) => Promise<{ exit_code: number | null; stdout: string; stderr: string }>;
  };
}

const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
const MAX_AUDIT_ENTRIES = 50;

export interface RegisteredPluginHookSet {
  pluginId: string;
  pluginRoot: string;
  pluginDataDir: string;
  userConfig?: Record<string, PluginSettingValue>;
  rules: PluginHookRule[];
}

interface JsonHookOutput {
  decision?: "allow" | "deny" | "ask";
  continue?: boolean;
  reason?: string;
  additionalContext?: string;
  systemMessage?: string;
  updatedInput?: Record<string, unknown>;
}

function matchesRule(matcher: string | undefined, target: string | undefined): boolean {
  if (!matcher || matcher === "*" || !target) return !matcher || matcher === "*";
  try {
    return new RegExp(matcher, "i").test(target);
  } catch {
    return target.toLowerCase().includes(matcher.toLowerCase());
  }
}

function parseHookStdout(raw: string): JsonHookOutput | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 1:1 Claude Code & Codex Lifecycle Hook Execution Engine.
 * Executes prompt, HTTP webhook, and desktop command hooks with matchers,
 * variable interpolation, bounded timeouts, structured allow/deny/ask/mutate
 * decisions, and a bounded in-memory audit log.
 */
export class PluginHooksEngine {
  private readonly registrations = new Map<string, RegisteredPluginHookSet>();
  private readonly auditLog: HookExecutionAuditEntry[] = [];

  setPluginHooks(entry: RegisteredPluginHookSet): void {
    if (entry.rules.length === 0) {
      this.registrations.delete(entry.pluginId);
      return;
    }
    this.registrations.set(entry.pluginId, entry);
  }

  removePlugin(pluginId: string): void {
    this.registrations.delete(pluginId);
  }

  clear(): void {
    this.registrations.clear();
  }

  listActiveRules(): Array<{ pluginId: string; rule: PluginHookRule }> {
    const out: Array<{ pluginId: string; rule: PluginHookRule }> = [];
    for (const reg of this.registrations.values()) {
      for (const rule of reg.rules) {
        out.push({ pluginId: reg.pluginId, rule });
      }
    }
    return out;
  }

  recentAudit(limit = 25): readonly HookExecutionAuditEntry[] {
    return this.auditLog.slice(0, limit);
  }

  private recordAudit(entry: HookExecutionAuditEntry): void {
    this.auditLog.unshift(entry);
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.length = MAX_AUDIT_ENTRIES;
    }
  }

  async dispatch(
    event: HookLifecycleEvent,
    payload: Record<string, unknown>,
    runtime: HookRuntimeHost,
    options: { matchTarget?: string; signal?: AbortSignal } = {},
  ): Promise<HookDecision> {
    const matched: Array<{ pluginId: string; reg: RegisteredPluginHookSet; rule: PluginHookRule }> =
      [];
    for (const reg of this.registrations.values()) {
      for (const rule of reg.rules) {
        if (rule.event !== event) continue;
        if (!matchesRule(rule.matcher, options.matchTarget)) continue;
        matched.push({ pluginId: reg.pluginId, reg, rule });
      }
    }
    if (matched.length === 0) {
      return { blocked: false, decision: "allow", matchedRules: 0 };
    }

    let decision: HookDecisionKind = "allow";
    const blocked = false;
    let reason: string | undefined;
    let updatedInput: Record<string, unknown> | undefined;
    const contexts: string[] = [];
    let systemMessage: string | undefined;

    for (const { pluginId, reg, rule } of matched) {
      const interpCtx = {
        pluginRoot: reg.pluginRoot,
        pluginDataDir: reg.pluginDataDir,
        ...(reg.userConfig ? { userConfig: reg.userConfig } : {}),
      };
      for (const handler of rule.handlers) {
        const startedAt = Date.now();
        const result = await this.executeHandler(
          handler,
          event,
          payload,
          interpCtx,
          runtime,
          options.signal,
        );
        const durationMs = Date.now() - startedAt;
        this.recordAudit({
          id: crypto.randomUUID(),
          timestamp: Date.now(),
          pluginId,
          event,
          handlerType: handler.type,
          decision: result.decision,
          durationMs,
          summary: result.reason ?? result.additionalContext ?? result.decision,
        });
        logger.debug("agent", "plugin.hook-executed", {
          pluginId,
          event,
          handlerType: handler.type,
          decision: result.decision,
          durationMs,
        });
        if (result.decision === "deny") {
          return {
            blocked: true,
            decision: "deny",
            reason: result.reason ?? `Blocked by ${pluginId} ${event} hook`,
            ...(result.additionalContext ? { additionalContext: result.additionalContext } : {}),
            ...(result.systemMessage ? { systemMessage: result.systemMessage } : {}),
            matchedRules: matched.length,
          };
        }
        if (result.decision === "ask") {
          decision = "ask";
          reason = result.reason ?? reason;
        }
        if (result.additionalContext) contexts.push(result.additionalContext);
        if (result.systemMessage) systemMessage = result.systemMessage;
        if (result.updatedInput) {
          updatedInput = { ...(updatedInput ?? {}), ...result.updatedInput };
        }
      }
    }

    return {
      blocked,
      decision,
      ...(reason ? { reason } : {}),
      ...(contexts.length > 0 ? { additionalContext: contexts.join("\n") } : {}),
      ...(systemMessage ? { systemMessage } : {}),
      ...(updatedInput ? { updatedInput } : {}),
      matchedRules: matched.length,
    };
  }

  private async executeHandler(
    handler: PluginHookHandler,
    event: HookLifecycleEvent,
    payload: Record<string, unknown>,
    interpCtx: {
      pluginRoot: string;
      pluginDataDir: string;
      userConfig?: Record<string, PluginSettingValue>;
    },
    runtime: HookRuntimeHost,
    signal?: AbortSignal,
  ): Promise<{
    decision: HookDecisionKind;
    reason?: string;
    additionalContext?: string;
    systemMessage?: string;
    updatedInput?: Record<string, unknown>;
  }> {
    const workspaceRoot = runtime.getWorkspaceRoot?.() ?? interpCtx.pluginRoot;
    if (handler.type === "prompt") {
      return {
        decision: "allow",
        ...(handler.prompt
          ? { additionalContext: interpolatePluginVars(handler.prompt, interpCtx) }
          : {}),
      };
    }

    if (handler.type === "http" && handler.url) {
      const url = interpolatePluginVars(handler.url, interpCtx);
      const headers = interpolateRecord(handler.headers, interpCtx) ?? {};
      const controller = new AbortController();
      const timeoutMs = handler.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;
      const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
      signal?.addEventListener("abort", () => controller.abort(), { once: true });
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ event, workspaceRoot, ...payload }),
          signal: controller.signal,
        });
        const text = await response.text();
        const json = parseHookStdout(text);
        if (!response.ok) {
          return {
            decision: json?.decision === "deny" ? "deny" : "error",
            reason: json?.reason ?? `Hook HTTP ${response.status}: ${text.slice(0, 200)}`,
          };
        }
        return {
          decision: json?.decision ?? "allow",
          ...(json?.reason ? { reason: json.reason } : {}),
          ...(json?.additionalContext ? { additionalContext: json.additionalContext } : {}),
          ...(json?.systemMessage ? { systemMessage: json.systemMessage } : {}),
          ...(json?.updatedInput ? { updatedInput: json.updatedInput } : {}),
        };
      } catch (error) {
        return {
          decision: "error",
          reason: error instanceof Error ? error.message : "Hook HTTP error",
        };
      } finally {
        globalThis.clearTimeout(timer);
      }
    }

    // Desktop command hook (CC / Codex exit code 2 = block, JSON stdout = structured decision)
    if (handler.type === "command" && handler.command && runtime.storage) {
      const command = interpolatePluginVars(handler.command, interpCtx);
      const args = (handler.args ?? []).map((arg) => interpolatePluginVars(arg, interpCtx));
      const env: Record<string, string> = {
        EVIR_HOOK_EVENT: event,
        EVIR_PLUGIN_ROOT: interpCtx.pluginRoot,
        CLAUDE_PLUGIN_ROOT: interpCtx.pluginRoot,
        EVIR_HOOK_PAYLOAD: JSON.stringify({ event, workspaceRoot, ...payload }).slice(0, 32_000),
      };
      try {
        const runCommand = runtime.storage?.runCommand;
        if (!runCommand) return { decision: "allow" };
        const result = await runCommand(
          workspaceRoot,
          command,
          args,
          handler.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
          env,
        );
        const json = parseHookStdout(result.stdout);
        if (result.exit_code === 2 || json?.decision === "deny" || json?.continue === false) {
          return {
            decision: "deny",
            reason:
              json?.reason ||
              result.stderr.trim() ||
              result.stdout.trim() ||
              `Blocked by ${event} command hook (exit ${result.exit_code})`,
            ...(json?.additionalContext ? { additionalContext: json.additionalContext } : {}),
          };
        }
        return {
          decision: json?.decision ?? "allow",
          ...(json?.reason ? { reason: json.reason } : {}),
          ...(json?.additionalContext
            ? { additionalContext: json.additionalContext }
            : result.stdout.trim() && !json
              ? { additionalContext: result.stdout.trim().slice(0, 2_000) }
              : {}),
          ...(json?.systemMessage ? { systemMessage: json.systemMessage } : {}),
          ...(json?.updatedInput ? { updatedInput: json.updatedInput } : {}),
        };
      } catch (error) {
        return {
          decision: "error",
          reason: error instanceof Error ? error.message : "Hook command failed",
        };
      }
    }

    return { decision: "allow" };
  }
}

export const sharedPluginHooksEngine = new PluginHooksEngine();
