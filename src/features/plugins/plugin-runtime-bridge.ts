import { getRuntime } from "../../runtime/use-runtime";
import { tauriInvoke } from "../../runtime/tauri-ipc";
import type { EvirRuntime } from "../../runtime/types";
import type { HarnessMiddleware } from "../../core/harness/types";
import { interpolatePluginVars, interpolateRecord } from "../../core/plugins/frontmatter";
import {
  sharedPluginHooksEngine,
  type RegisteredPluginHookSet,
} from "../../core/plugins/hooks-engine";
import { createProgressiveSkillTools } from "../../core/plugins/progressive-skills";
import type {
  MarketplaceCatalog,
  PluginAgentSpec,
  PluginCommandSpec,
  PluginHookRule,
  PluginLspServerSpec,
  PluginMcpBundleEntry,
  PluginScope,
  PluginSettingValue,
  PluginSkillSpec,
} from "../../core/plugins/types";

export interface RuntimePluginRecord {
  id: string;
  name: string;
  version: string;
  format?: "claude-plugin" | "codex-plugin" | "evir-v1" | undefined;
  scope?: PluginScope | undefined;
  cachePath?: string | undefined;
  sourcePath: string;
  enabled: boolean;
  commands?: PluginCommandSpec[] | undefined;
  agents?: PluginAgentSpec[] | undefined;
  skills?: PluginSkillSpec[] | undefined;
  hooks?: PluginHookRule[] | undefined;
  mcpServers?: PluginMcpBundleEntry[] | undefined;
  lspServers?: PluginLspServerSpec[] | undefined;
  rules?: string[] | undefined;
}

export interface DiscoveredWorkspaceContext {
  workspaceRoot: string;
  skills: PluginSkillSpec[];
  commands: PluginCommandSpec[];
  agents: PluginAgentSpec[];
  agentsMd?: string;
  claudeMd?: string;
}

const activeHookDisposers = new Map<string, () => void>();
let progressiveRegistryProvider:
  | (() => {
      listSkills: () => Array<{
        id: string;
        name: string;
        description: string;
        pluginId?: string;
        cachePath?: string;
        skillDirRel?: string;
        assets?: string[];
        content: string;
      }>;
      readSkillAsset: (
        skill: { cachePath?: string; skillDirRel?: string },
        relPath: string,
      ) => Promise<string>;
      listAgents: () => PluginAgentSpec[];
    })
  | undefined;

let currentWorkspaceDiscovery: DiscoveredWorkspaceContext | null = null;
let currentPluginRecords: RuntimePluginRecord[] = [];
const pluginSettingsCache = new Map<string, Record<string, PluginSettingValue>>();

export function setPluginSettingsCache(
  pluginId: string,
  values: Record<string, PluginSettingValue>,
): void {
  pluginSettingsCache.set(pluginId, values);
}

export function getPluginSettingsSnapshot(pluginId: string): Record<string, PluginSettingValue> {
  return pluginSettingsCache.get(pluginId) ?? {};
}

export function setDiscoveredWorkspaceContext(ctx: DiscoveredWorkspaceContext | null): void {
  currentWorkspaceDiscovery = ctx;
}

export function getDiscoveredWorkspaceContext(): DiscoveredWorkspaceContext | null {
  return currentWorkspaceDiscovery;
}

export function registerProgressiveExtensionRegistry(
  provider: NonNullable<typeof progressiveRegistryProvider>,
): void {
  progressiveRegistryProvider = provider;
}

export function resolveProgressiveExtensionRegistry() {
  return progressiveRegistryProvider?.();
}

export function createBuiltinProgressiveSkillTools() {
  return createProgressiveSkillTools(resolveProgressiveExtensionRegistry);
}

export function listActivePluginAgents(): PluginAgentSpec[] {
  const fromPlugins = currentPluginRecords
    .filter((plugin) => plugin.enabled)
    .flatMap((plugin) => plugin.agents ?? []);
  const fromWorkspace = currentWorkspaceDiscovery?.agents ?? [];
  return [...fromPlugins, ...fromWorkspace];
}

export function listActivePluginLspServers(): Array<{
  pluginId: string;
  server: PluginLspServerSpec;
}> {
  return currentPluginRecords
    .filter((plugin) => plugin.enabled)
    .flatMap((plugin) =>
      (plugin.lspServers ?? []).map((server) => ({ pluginId: plugin.id, server })),
    );
}

function buildHookMiddleware(plugin: RuntimePluginRecord): HarnessMiddleware {
  return {
    id: `plugin:${plugin.id}`,
    version: plugin.version,
    execute: async (event, next) => {
      const workspaceRoot = event.type;
      void workspaceRoot;
      if (event.type === "tool-call" && event.phase === "before-execute" && event.toolName) {
        const decision = await sharedPluginHooksEngine.dispatch(
          "PreToolUse",
          {
            toolName: event.toolName,
            arguments: event.arguments ?? {},
            conversationId: event.conversationId,
            runId: event.runId,
          },
          getRuntime(),
          { matchTarget: event.toolName },
        );
        if (decision.blocked) {
          return next({
            ...event,
            blocked: true,
            ...(decision.reason ? { blockReason: decision.reason } : {}),
          });
        }
      }
      if (event.type === "tool-call" && event.phase === "after-execute" && event.toolName) {
        const hookEvent =
          event.result && (event.result.error || event.result.success === false)
            ? "PostToolUseFailure"
            : "PostToolUse";
        await sharedPluginHooksEngine.dispatch(
          hookEvent,
          {
            toolName: event.toolName,
            arguments: event.arguments ?? {},
            result: event.result,
            conversationId: event.conversationId,
            runId: event.runId,
          },
          getRuntime(),
          { matchTarget: event.toolName },
        );
      }
      if (event.type === "run-lifecycle") {
        const hookEvent = event.phase === "start" ? "SessionStart" : "SessionEnd";
        await sharedPluginHooksEngine.dispatch(
          hookEvent,
          { conversationId: event.conversationId, runId: event.runId },
          getRuntime(),
        );
      }
      return next(event);
    },
  };
}

/**
 * Reconciles all enabled plugins into live runtime subsystems:
 * 1. Hook Engine & Harness Middleware Registry (`PreToolUse`/`PostToolUse`/`SessionStart`/`SessionEnd`)
 * 2. Bundled `.mcp.json` servers with `${EVIR_PLUGIN_ROOT}` / `${user_config.*}` interpolation
 * 3. Progressive Skills, Custom Subagents, LSP metadata, and Workspace Rules
 */
export async function syncEnabledPluginsToRuntime(
  plugins: readonly RuntimePluginRecord[],
  settingsByPlugin: ReadonlyMap<string, Record<string, PluginSettingValue>>,
  runtime: EvirRuntime = getRuntime(),
): Promise<void> {
  currentPluginRecords = [...plugins];
  pluginSettingsCache.clear();
  for (const [id, values] of settingsByPlugin.entries()) {
    pluginSettingsCache.set(id, values);
  }

  const enabledIds = new Set(plugins.filter((p) => p.enabled).map((p) => p.id));

  // Remove disabled plugins from Harness & Hook Engine.
  for (const [id, dispose] of activeHookDisposers.entries()) {
    if (!enabledIds.has(id)) {
      dispose();
      activeHookDisposers.delete(id);
      sharedPluginHooksEngine.removePlugin(id);
    }
  }

  const mcpRuntime = runtime.getMcpRuntime
    ? await runtime.getMcpRuntime().catch(() => undefined)
    : undefined;

  for (const plugin of plugins) {
    const pluginRoot = plugin.cachePath || plugin.sourcePath;
    const pluginDataDir = `${pluginRoot}/.evir-data`;
    const userConfig = settingsByPlugin.get(plugin.id) ?? {};

    if (!plugin.enabled) {
      if (plugin.mcpServers?.length && mcpRuntime) {
        for (const entry of plugin.mcpServers) {
          await mcpRuntime.disable(entry.id).catch(() => undefined);
        }
      }
      continue;
    }

    // 1. Register hooks into Hook Engine + Harness Middleware Registry
    const rules = plugin.hooks ?? [];
    if (rules.length > 0) {
      const reg: RegisteredPluginHookSet = {
        pluginId: plugin.id,
        pluginRoot,
        pluginDataDir,
        userConfig,
        rules,
      };
      sharedPluginHooksEngine.setPluginHooks(reg);
      if (runtime.harnessMiddlewareRegistry && !activeHookDisposers.has(plugin.id)) {
        const already = runtime.harnessMiddlewareRegistry
          .inspect()
          .some((m) => m.id === `plugin:${plugin.id}`);
        if (!already) {
          const dispose = runtime.harnessMiddlewareRegistry.register(
            buildHookMiddleware(plugin),
            `plugin:${plugin.id}`,
          );
          activeHookDisposers.set(plugin.id, dispose);
        }
      }
    } else {
      sharedPluginHooksEngine.removePlugin(plugin.id);
    }

    // 2. Activate bundled `.mcp.json` servers with interpolated plugin root & userConfig
    if (plugin.mcpServers?.length && mcpRuntime && runtime.target === "desktop") {
      const interpCtx = { pluginRoot, pluginDataDir, userConfig };
      for (const { id, config } of plugin.mcpServers) {
        const resolved =
          config.transport === "stdio"
            ? {
                ...config,
                id,
                enabled: true,
                command: interpolatePluginVars(config.command, interpCtx),
                args: config.args.map((arg) => interpolatePluginVars(arg, interpCtx)),
                ...(config.cwd ? { cwd: interpolatePluginVars(config.cwd, interpCtx) } : {}),
                ...(config.env ? { env: interpolateRecord(config.env, interpCtx) } : {}),
              }
            : {
                ...config,
                id,
                enabled: true,
                url: interpolatePluginVars(config.url, interpCtx),
                ...(config.headers
                  ? { headers: interpolateRecord(config.headers, interpCtx) }
                  : {}),
              };
        await mcpRuntime.enable(resolved).catch(() => undefined);
      }
    }
  }
}

export async function readCachedPluginAsset(
  cachePath: string,
  relativePath: string,
): Promise<string> {
  if (!("__TAURI_INTERNALS__" in globalThis)) {
    throw new Error("Plugin asset reading requires Evir Desktop");
  }
  return tauriInvoke<string>("plugin_read_asset", { cachePath, relativePath });
}

export type { MarketplaceCatalog };
