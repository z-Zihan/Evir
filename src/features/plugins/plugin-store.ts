import { create } from "zustand";
import { z } from "zod";
import { tauriInvoke } from "../../runtime/tauri-ipc";
import { getRuntime } from "../../runtime/use-runtime";
import { getStructuredStorage } from "../../runtime/structured-storage";
import type { InspectedPluginPackage } from "../../runtime/desktop-storage-adapter";
import { useSkillStore } from "../skills/skill-store";
import { logger } from "../../core/logging/logger";
import { parseMarketplaceCatalog, sortPluginsByScopePrecedence } from "../../core/plugins/loader";
import {
  registerProgressiveExtensionRegistry,
  type ProgressiveSkillSource,
} from "../../core/plugins/progressive-skills";
import type { MarketplaceCatalog, PluginScope, PluginSettingValue } from "../../core/plugins/types";
import {
  effectivePermissions,
  permissionDiff,
  pluginManifestSchema,
  pluginRecordSchema,
  type PluginManifest,
  type PluginRecord,
} from "./plugin-types";
import { usePluginContributionStore } from "./plugin-contributions";
import {
  buildPluginRecordFromPackage,
  buildSlashCommandsForContributions,
  legacySkillFileSchema,
  normalizeInspectedPackage,
  normalizeWorkspaceDiscovery,
  type DiscoveredWorkspaceState,
  type NormalizedPackageInstall,
} from "./plugin-package-adapter";
import {
  setDiscoveredWorkspaceContext,
  syncEnabledPluginsToRuntime,
} from "./plugin-runtime-bridge";

const skillMetaSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  description: z.string().max(300).optional(),
  riskLevel: z.enum(["low", "medium", "high"]).optional(),
});

function settingKey(pluginId: string): string {
  return `plugin:${pluginId}`;
}

async function writeRecord(record: PluginRecord): Promise<void> {
  await getStructuredStorage().write("plugins", record.id, record);
}

export interface WorkspaceDiscoveryView {
  workspaceRoot: string;
  skills: DiscoveredWorkspaceState["skills"];
  commands: DiscoveredWorkspaceState["commands"];
  agents: DiscoveredWorkspaceState["agents"];
  agentsMd: string | null;
  claudeMd: string | null;
  mcpServers: DiscoveredWorkspaceState["mcpServers"];
  marketplaces: MarketplaceCatalog[];
}

interface PluginState {
  plugins: PluginRecord[];
  loaded: boolean;
  marketplaces: MarketplaceCatalog[];
  workspaceDiscovery: WorkspaceDiscoveryView | null;
  load: () => Promise<void>;
  readManifestFromFolder: () => Promise<PluginManifest & { sourcePath: string }>;
  expandSkillsFromFolder: (
    manifest: PluginManifest,
    sourcePath: string,
  ) => Promise<{ manifest: PluginManifest; truncatedSkills: string[] }>;
  inspectPackageFolder: (folder?: string, scope?: PluginScope) => Promise<NormalizedPackageInstall>;
  installPackage: (
    pkg: NormalizedPackageInstall,
    options?: { copyToCache?: boolean },
  ) => Promise<PluginRecord>;
  installFromGit: (params: {
    url: string;
    gitRef?: string;
    subdir?: string;
    scope?: PluginScope;
  }) => Promise<PluginRecord>;
  scanWorkspace: (workspaceRoot?: string) => Promise<WorkspaceDiscoveryView | null>;
  addMarketplace: (source: string) => Promise<MarketplaceCatalog>;
  refreshMarketplace: (id: string) => Promise<MarketplaceCatalog>;
  removeMarketplace: (id: string) => Promise<void>;
  installFromMarketplace: (
    marketplaceId: string,
    pluginName: string,
    scope?: PluginScope,
  ) => Promise<PluginRecord>;
  install: (manifest: PluginManifest, sourcePath: string) => Promise<PluginRecord>;
  uninstall: (pluginId: string) => Promise<void>;
  setEnabled: (pluginId: string, enabled: boolean) => Promise<void>;
  setScope: (pluginId: string, scope: PluginScope) => Promise<void>;
  getSetting: (
    pluginId: string,
    key: string,
    fallback: PluginSettingValue,
  ) => Promise<PluginSettingValue>;
  setSetting: (pluginId: string, key: string, value: PluginSettingValue) => Promise<void>;
}

async function fetchMarketplaceSource(source: string): Promise<MarketplaceCatalog> {
  const trimmed = source.trim();
  if (!trimmed) throw new Error("Marketplace source is required");
  if (/^https?:\/\//i.test(trimmed)) {
    const url = trimmed.endsWith(".json")
      ? trimmed
      : `${trimmed.replace(/\/+$/, "")}/.claude-plugin/marketplace.json`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Marketplace HTTP ${response.status}: ${url}`);
    }
    const raw = await response.text();
    return parseMarketplaceCatalog(raw, trimmed);
  }
  if (!("__TAURI_INTERNALS__" in globalThis)) {
    throw new Error("plugins.desktopOnly");
  }
  const raw = await tauriInvoke<string>("plugin_fetch_marketplace", { source: trimmed });
  return parseMarketplaceCatalog(raw, trimmed);
}

async function loadAllSettingsMap(
  plugins: readonly PluginRecord[],
): Promise<Map<string, Record<string, PluginSettingValue>>> {
  const map = new Map<string, Record<string, PluginSettingValue>>();
  const storage = getStructuredStorage();
  await Promise.all(
    plugins.map(async (plugin) => {
      const record = await storage
        .read<{ name: string; value: Record<string, PluginSettingValue> }>(
          "settings",
          settingKey(plugin.id),
        )
        .catch(() => null);
      const defaults: Record<string, PluginSettingValue> = {};
      for (const def of plugin.manifest.contributes?.settings ?? []) {
        defaults[def.key] = def.default;
      }
      map.set(plugin.id, { ...defaults, ...(record?.value ?? {}) });
    }),
  );
  return map;
}

function registerProgressiveRegistry(
  plugins: readonly PluginRecord[],
  workspace: WorkspaceDiscoveryView | null,
): void {
  registerProgressiveExtensionRegistry(() => ({
    listSkills: (): ProgressiveSkillSource[] => {
      const skillStore = useSkillStore.getState();
      return skillStore.skills.map((s) => {
        const plugin = s.pluginId ? plugins.find((p) => p.id === s.pluginId) : undefined;
        const rawSkillId = s.pluginId
          ? s.manifest.id.replace(`${s.pluginId}--`, "")
          : s.manifest.id;
        const pluginSkill = plugin?.manifest.contributes?.skills?.find(
          (sk) => sk.id === rawSkillId,
        );
        const pluginAssetIndex = plugin?.skillAssets?.[rawSkillId];
        const wsSkill = workspace?.skills.find(
          (w) => w.id === s.manifest.id || `workspace--${w.id}` === s.manifest.id,
        );
        return {
          id: s.manifest.id,
          name: s.manifest.name,
          description: s.manifest.description,
          ...(s.pluginId ? { pluginId: s.pluginId } : {}),
          ...(plugin?.cachePath && pluginAssetIndex
            ? { cachePath: plugin.cachePath, skillDirRel: pluginAssetIndex.skillDirRel }
            : {}),
          ...(workspace && wsSkill
            ? { cachePath: workspace.workspaceRoot, skillDirRel: wsSkill.skillDirRel }
            : {}),
          assets: pluginAssetIndex?.assets ?? wsSkill?.assets ?? [],
          content: pluginSkill?.content ?? wsSkill?.content ?? "",
        };
      });
    },
    readSkillAsset: async (skill, relPath) => {
      if (!skill.cachePath || !skill.skillDirRel) {
        throw new Error("Skill does not have an on-disk asset root");
      }
      const fullRel = `${skill.skillDirRel}/${relPath.replace(/^\/+/, "")}`;
      if (!("__TAURI_INTERNALS__" in globalThis)) {
        throw new Error("Reading skill disk assets requires Evir Desktop");
      }
      return tauriInvoke<string>("plugin_read_asset", {
        cachePath: skill.cachePath,
        relativePath: fullRel,
      });
    },
    listAgents: () => [
      ...plugins.filter((p) => p.enabled).flatMap((p) => p.agents ?? []),
      ...(workspace?.agents ?? []),
    ],
  }));
}

/** Recompute palette, skills, hooks, bundled MCP servers, and workspace rules live. */
async function publishAllContributions(
  plugins: PluginRecord[],
  workspace: WorkspaceDiscoveryView | null,
): Promise<void> {
  const sorted = sortPluginsByScopePrecedence(plugins);
  const slashCommands = buildSlashCommandsForContributions(sorted, workspace);
  usePluginContributionStore.getState().replaceSlashCommands(slashCommands);

  const skillEntries = sorted
    .filter((plugin) => plugin.enabled)
    .flatMap((plugin) =>
      (plugin.manifest.contributes?.skills ?? []).map((skill) => ({
        pluginId: plugin.id,
        manifest: {
          schemaVersion: 1 as const,
          id: `${plugin.id}--${skill.id}`,
          name: skill.name,
          version: plugin.version,
          description: skill.description,
          entry: "manifest.json",
          source: "imported" as const,
          capabilities: [],
          optionalCapabilities: [],
          optionalMcpServers: [],
          riskLevel: skill.riskLevel ?? ("low" as const),
        },
        content: skill.content,
      })),
    );
  await useSkillStore.getState().mergePluginSkills(skillEntries);

  if (workspace && workspace.skills.length > 0) {
    const wsSkills = workspace.skills.map((s) => ({
      pluginId: "workspace",
      manifest: {
        schemaVersion: 1 as const,
        id: `workspace--${s.id}`,
        name: s.name,
        version: "0.0.0",
        description: s.description,
        entry: "SKILL.md",
        source: "imported" as const,
        capabilities: [],
        optionalCapabilities: [],
        optionalMcpServers: [],
        riskLevel: "low" as const,
      },
      content: s.content,
    }));
    await useSkillStore.getState().mergePluginSkills(wsSkills);
  }

  setDiscoveredWorkspaceContext(
    workspace
      ? {
          workspaceRoot: workspace.workspaceRoot,
          skills: workspace.skills.map((s) => ({
            id: `workspace--${s.id}`,
            name: s.name,
            description: s.description,
            content: s.content,
            skillDirRel: s.skillDirRel,
            assets: s.assets,
          })),
          commands: workspace.commands,
          agents: workspace.agents,
          ...(workspace.agentsMd ? { agentsMd: workspace.agentsMd } : {}),
          ...(workspace.claudeMd ? { claudeMd: workspace.claudeMd } : {}),
        }
      : null,
  );

  registerProgressiveRegistry(sorted, workspace);
  const settingsMap = await loadAllSettingsMap(sorted);
  await syncEnabledPluginsToRuntime(sorted, settingsMap);
}

export const usePluginStore = create<PluginState>((set, get) => ({
  plugins: [],
  loaded: false,
  marketplaces: [],
  workspaceDiscovery: null,

  load: async () => {
    try {
      const records = await getStructuredStorage().readAll<PluginRecord>("plugins");
      const parsed = sortPluginsByScopePrecedence(
        records.flatMap((record) => {
          const result = pluginRecordSchema.safeParse(record);
          if (!result.success) {
            logger.warn("skill", "plugin.record-invalid", {
              pluginId: (record as { id?: string })?.id ?? "unknown",
            });
            return [];
          }
          return [result.data];
        }),
      );
      set({ plugins: parsed, loaded: true });
      await publishAllContributions(parsed, get().workspaceDiscovery);
    } catch (error) {
      set({ loaded: true });
      logger.warn("skill", "plugin.load-failed", {
        errorType: error instanceof Error ? error.name : "Error",
      });
    }
  },

  readManifestFromFolder: async () => {
    const runtime = getRuntime();
    const folder = await runtime.selectWorkspaceDirectory?.();
    if (!folder) throw new Error("plugins.cancelled");
    if (!("__TAURI_INTERNALS__" in globalThis)) throw new Error("plugins.desktopOnly");
    const raw = await tauriInvoke<string>("plugin_read_manifest", { folder });
    const manifest = pluginManifestSchema.parse(JSON.parse(raw));
    return { ...manifest, sourcePath: folder };
  },

  expandSkillsFromFolder: async (manifest, sourcePath) => {
    if (manifest.contributes?.skillsFrom !== "skills/") {
      return { manifest, truncatedSkills: [] };
    }
    if (!("__TAURI_INTERNALS__" in globalThis)) throw new Error("plugins.desktopOnly");
    const files = legacySkillFileSchema
      .array()
      .parse(await tauriInvoke<unknown[]>("plugin_read_skills", { folder: sourcePath }));
    const truncatedSkills = files.filter((file) => file.truncated).map((file) => file.id);
    const expanded = files.map((file) => {
      let meta: z.infer<typeof skillMetaSchema> = {};
      if (file.manifestJson !== null) {
        meta = skillMetaSchema.parse(JSON.parse(file.manifestJson));
      }
      return {
        id: file.id,
        name: meta.name ?? file.id,
        description: meta.description ?? `Skill from plugin ${manifest.name}`,
        content: file.skillMd,
        ...(meta.riskLevel !== undefined ? { riskLevel: meta.riskLevel } : {}),
      };
    });
    const inline = manifest.contributes?.skills ?? [];
    const ids = new Set(expanded.map((skill) => skill.id));
    if (inline.some((skill) => ids.has(skill.id))) {
      throw new Error("plugins.skillIdCollision");
    }
    const merged = [...inline, ...expanded];
    if (merged.length > 20) throw new Error("plugins.tooManySkills");
    const next: PluginManifest = {
      ...manifest,
      contributes: { ...manifest.contributes, skills: merged },
    };
    pluginManifestSchema.parse(next);
    return { manifest: next, truncatedSkills };
  },

  inspectPackageFolder: async (folder, scope = "user") => {
    const targetFolder = folder ?? (await getRuntime().selectWorkspaceDirectory?.());
    if (!targetFolder) throw new Error("plugins.cancelled");
    if (!("__TAURI_INTERNALS__" in globalThis)) throw new Error("plugins.desktopOnly");
    const inspected = await tauriInvoke<InspectedPluginPackage>("plugin_inspect_package", {
      folder: targetFolder,
    });
    return normalizeInspectedPackage(inspected, targetFolder, scope);
  },

  installPackage: async (pkg, options) => {
    const existing = get().plugins.find((plugin) => plugin.id === pkg.manifest.id);
    let cachePath = pkg.cachePath;
    if (!cachePath && options?.copyToCache !== false && "__TAURI_INTERNALS__" in globalThis) {
      cachePath = await tauriInvoke<string>("plugin_install_package", {
        folder: pkg.sourcePath,
        pluginId: pkg.manifest.id,
        version: pkg.manifest.version,
      });
    }
    const record = buildPluginRecordFromPackage(
      { ...pkg, ...(cachePath ? { cachePath } : {}) },
      existing,
    );
    await writeRecord(record);
    const next = sortPluginsByScopePrecedence([
      ...get().plugins.filter((plugin) => plugin.id !== record.id),
      record,
    ]);
    set({ plugins: next });
    await publishAllContributions(next, get().workspaceDiscovery);
    logger.info("skill", "plugin.installed", {
      pluginId: record.id,
      version: record.version,
      format: record.format ?? "evir-v1",
      newPermissions: existing
        ? permissionDiff(existing.permissions, record.permissions)
        : record.permissions,
    });
    return record;
  },

  installFromGit: async ({ url, gitRef, subdir, scope = "user" }) => {
    if (!("__TAURI_INTERNALS__" in globalThis)) throw new Error("plugins.desktopOnly");
    const stagingId = `git-${Date.now().toString(36)}`;
    const clonedDir = await tauriInvoke<string>("plugin_install_git", {
      url,
      gitRef: gitRef ?? null,
      subdir: subdir ?? null,
      pluginId: stagingId,
      version: "0.0.0-staging",
    });
    try {
      const inspected = await tauriInvoke<InspectedPluginPackage>("plugin_inspect_package", {
        folder: clonedDir,
      });
      const normalized = normalizeInspectedPackage(inspected, url, scope);
      const cachePath = await tauriInvoke<string>("plugin_install_package", {
        folder: clonedDir,
        pluginId: normalized.manifest.id,
        version: normalized.manifest.version,
      });
      return await get().installPackage({ ...normalized, cachePath }, { copyToCache: false });
    } finally {
      await tauriInvoke("plugin_remove_cache", { cachePath: clonedDir }).catch(() => undefined);
    }
  },

  scanWorkspace: async (workspaceRoot) => {
    const root = workspaceRoot ?? getRuntime().getWorkspaceRoot?.() ?? undefined;
    if (!root || !("__TAURI_INTERNALS__" in globalThis)) return null;
    const raw = await tauriInvoke<
      import("../../runtime/desktop-storage-adapter").WorkspaceDiscovery
    >("plugin_scan_workspace", { workspaceRoot: root });
    const normalized = normalizeWorkspaceDiscovery(root, raw);
    set({ workspaceDiscovery: normalized });
    await publishAllContributions(get().plugins, normalized);
    return normalized;
  },

  addMarketplace: async (source) => {
    const catalog = await fetchMarketplaceSource(source);
    const next = [...get().marketplaces.filter((m) => m.id !== catalog.id), catalog];
    set({ marketplaces: next });
    return catalog;
  },

  refreshMarketplace: async (id) => {
    const existing = get().marketplaces.find((m) => m.id === id);
    if (!existing) throw new Error(`Marketplace not found: ${id}`);
    const refreshed = await fetchMarketplaceSource(existing.source);
    set({
      marketplaces: get().marketplaces.map((m) => (m.id === id ? refreshed : m)),
    });
    return refreshed;
  },

  removeMarketplace: (id) => {
    set({ marketplaces: get().marketplaces.filter((m) => m.id !== id) });
    return Promise.resolve();
  },

  installFromMarketplace: async (marketplaceId, pluginName, scope = "user") => {
    const catalog = get().marketplaces.find((m) => m.id === marketplaceId);
    if (!catalog) throw new Error(`Marketplace not found: ${marketplaceId}`);
    const entry = catalog.plugins.find((p) => p.name === pluginName);
    if (!entry) throw new Error(`Plugin ${pluginName} not found in ${catalog.name}`);
    if (entry.localPath) {
      const pkg = await get().inspectPackageFolder(entry.localPath, scope);
      return get().installPackage(pkg);
    }
    if (entry.repository) {
      return get().installFromGit({
        url: entry.repository,
        ...(entry.gitRef ? { gitRef: entry.gitRef } : {}),
        ...(entry.subdir ? { subdir: entry.subdir } : {}),
        scope,
      });
    }
    throw new Error(`Unsupported marketplace source for ${pluginName} (${catalog.name})`);
  },

  install: async (manifest, sourcePath) => {
    const existing = get().plugins.find((plugin) => plugin.id === manifest.id);
    const usedPermissions = effectivePermissions(manifest);
    const now = Date.now();
    const record: PluginRecord = {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      sourcePath,
      format: "evir-v1",
      scope: "user",
      permissions: usedPermissions,
      manifest,
      enabled: existing?.enabled ?? true,
      installedAt: existing?.installedAt ?? now,
      updatedAt: now,
    };
    if (manifest.description !== undefined) record.description = manifest.description;
    if (manifest.author !== undefined) record.author = manifest.author;
    if (manifest.homepage !== undefined) record.homepage = manifest.homepage;
    await writeRecord(record);
    const next = sortPluginsByScopePrecedence([
      ...get().plugins.filter((plugin) => plugin.id !== record.id),
      record,
    ]);
    set({ plugins: next });
    await publishAllContributions(next, get().workspaceDiscovery);
    logger.info("skill", "plugin.installed", {
      pluginId: record.id,
      version: record.version,
      newPermissions: existing
        ? permissionDiff(existing.permissions, usedPermissions)
        : usedPermissions,
    });
    return record;
  },

  uninstall: async (pluginId) => {
    const existing = get().plugins.find((p) => p.id === pluginId);
    if (existing?.cachePath && "__TAURI_INTERNALS__" in globalThis) {
      await tauriInvoke("plugin_remove_cache", { cachePath: existing.cachePath }).catch(
        () => undefined,
      );
    }
    await getStructuredStorage().delete("plugins", pluginId);
    await getStructuredStorage().delete("settings", settingKey(pluginId));
    const next = get().plugins.filter((plugin) => plugin.id !== pluginId);
    set({ plugins: next });
    await publishAllContributions(next, get().workspaceDiscovery);
    await useSkillStore.getState().purgePluginSkills(pluginId);
    logger.info("skill", "plugin.uninstalled", { pluginId });
  },

  setEnabled: async (pluginId, enabled) => {
    const plugin = get().plugins.find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new Error(`plugin not found: ${pluginId}`);
    const updated: PluginRecord = { ...plugin, enabled, updatedAt: Date.now() };
    await writeRecord(updated);
    const next = sortPluginsByScopePrecedence(
      get().plugins.map((candidate) => (candidate.id === pluginId ? updated : candidate)),
    );
    set({ plugins: next });
    await publishAllContributions(next, get().workspaceDiscovery);
    logger.info("skill", "plugin.enabled-changed", { pluginId, enabled });
  },

  setScope: async (pluginId, scope) => {
    const plugin = get().plugins.find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new Error(`plugin not found: ${pluginId}`);
    const updated: PluginRecord = { ...plugin, scope, updatedAt: Date.now() };
    await writeRecord(updated);
    const next = sortPluginsByScopePrecedence(
      get().plugins.map((candidate) => (candidate.id === pluginId ? updated : candidate)),
    );
    set({ plugins: next });
    await publishAllContributions(next, get().workspaceDiscovery);
  },

  getSetting: async (pluginId, key, fallback) => {
    const record = await getStructuredStorage().read<{
      name: string;
      value: Record<string, PluginSettingValue>;
    }>("settings", settingKey(pluginId));
    const value: PluginSettingValue | undefined = record?.value?.[key];
    return value !== undefined && typeof value === typeof fallback ? value : fallback;
  },

  setSetting: async (pluginId, key, value) => {
    if (typeof value !== "boolean" && typeof value !== "string" && typeof value !== "number") {
      throw new Error("plugin setting value must be boolean, string, or number");
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error("plugin setting number must be finite");
    }
    if (typeof value === "string" && value.length > 2_000) {
      throw new Error("plugin setting string exceeds length bound");
    }
    const record = await getStructuredStorage().read<{
      name: string;
      value: Record<string, PluginSettingValue>;
    }>("settings", settingKey(pluginId));
    const next = { ...(record?.value ?? {}), [key]: value };
    await getStructuredStorage().write("settings", settingKey(pluginId), {
      name: settingKey(pluginId),
      value: next,
    });
    await publishAllContributions(get().plugins, get().workspaceDiscovery);
  },
}));
