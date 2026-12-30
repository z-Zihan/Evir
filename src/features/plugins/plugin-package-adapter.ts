import { z } from "zod";
import type {
  DesktopInspectedSkill,
  InspectedPluginPackage,
  WorkspaceDiscovery,
} from "../../runtime/desktop-storage-adapter";
import {
  parseAgentMarkdown,
  parseCommandMarkdown,
  parseMarketplaceCatalog,
  parseMcpBundleJson,
  parsePluginHooksJson,
  parseStandardSkillMarkdown,
  sortPluginsByScopePrecedence,
} from "../../core/plugins/loader";
import type {
  MarketplaceCatalog,
  PluginAgentSpec,
  PluginCommandSpec,
  PluginConnectorSpec,
  PluginLspServerSpec,
  PluginMcpBundleEntry,
  PluginScope,
} from "../../core/plugins/types";
import {
  effectivePermissions,
  pluginManifestSchema,
  type PluginManifest,
  type PluginRecord,
  type PluginSkillAssetIndex,
} from "./plugin-types";
import type { PluginSlashCommand } from "./plugin-contributions";

const skillMetaSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  description: z.string().max(300).optional(),
  riskLevel: z.enum(["low", "medium", "high"]).optional(),
});

export const legacySkillFileSchema = z.object({
  id: z.string().min(1).max(64),
  skillMd: z.string(),
  manifestJson: z.string().nullable(),
  truncated: z.boolean(),
});

function parseSkillEntry(
  skill: DesktopInspectedSkill,
  pluginName: string,
): {
  manifestEntry: NonNullable<NonNullable<PluginManifest["contributes"]>["skills"]>[number];
  assetIndex: PluginSkillAssetIndex;
} {
  let meta: z.infer<typeof skillMetaSchema> = {};
  if (skill.manifestJson) {
    try {
      meta = skillMetaSchema.parse(JSON.parse(skill.manifestJson));
    } catch {
      meta = {};
    }
  }
  const parsedStd = parseStandardSkillMarkdown(skill.skillMd, skill.id);
  const name = (meta.name ?? parsedStd.name ?? skill.id).slice(0, 60);
  const description = (
    meta.description ??
    parsedStd.description ??
    `Skill from ${pluginName}`
  ).slice(0, 300);
  return {
    manifestEntry: {
      id: skill.id,
      name,
      description,
      content: skill.skillMd,
      ...(meta.riskLevel ? { riskLevel: meta.riskLevel } : {}),
    },
    assetIndex: {
      skillDirRel: `skills/${skill.id}`,
      assets: skill.assets,
    },
  };
}

export interface NormalizedPackageInstall {
  manifest: PluginManifest;
  format: "claude-plugin" | "codex-plugin" | "evir-v1";
  sourcePath: string;
  scope: PluginScope;
  cachePath?: string;
  category?: string;
  commands: PluginCommandSpec[];
  agents: PluginAgentSpec[];
  skillAssets: Record<string, PluginSkillAssetIndex>;
  hooks: ReturnType<typeof parsePluginHooksJson>;
  mcpServers: PluginMcpBundleEntry[];
  lspServers: PluginLspServerSpec[];
  connectors: PluginConnectorSpec[];
  rules: string[];
  truncatedSkills: string[];
}

function normalizeV2ToV1Manifest(
  rawObj: Record<string, unknown>,
  format: "claude-plugin" | "codex-plugin",
): PluginManifest {
  const rawId =
    typeof rawObj.id === "string" && rawObj.id.trim()
      ? rawObj.id
      : typeof rawObj.name === "string"
        ? rawObj.name
        : "plugin";
  const id = rawId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .padEnd(2, "0");
  const rawVersion = typeof rawObj.version === "string" ? rawObj.version.trim() : "";
  const version = /^\d+\.\d+\.\d+/.test(rawVersion) ? rawVersion : "1.0.0";
  const description =
    typeof rawObj.description === "string"
      ? rawObj.description.slice(0, 300)
      : typeof (rawObj.interface as { shortDescription?: unknown } | undefined)
            ?.shortDescription === "string"
        ? String((rawObj.interface as { shortDescription: string }).shortDescription).slice(0, 300)
        : undefined;
  const author =
    typeof rawObj.author === "string"
      ? rawObj.author.slice(0, 80)
      : rawObj.author &&
          typeof rawObj.author === "object" &&
          typeof (rawObj.author as { name?: unknown }).name === "string"
        ? String((rawObj.author as { name: string }).name).slice(0, 80)
        : typeof (rawObj.interface as { developerName?: unknown } | undefined)?.developerName ===
            "string"
          ? String((rawObj.interface as { developerName: string }).developerName).slice(0, 80)
          : undefined;
  const homepage =
    typeof rawObj.homepage === "string" && /^https?:\/\//.test(rawObj.homepage)
      ? rawObj.homepage.slice(0, 300)
      : undefined;

  // Parse optional userConfig (CC plugin.json userConfig map → Evir PluginSetting[])
  const settings: NonNullable<NonNullable<PluginManifest["contributes"]>["settings"]> = [];
  const rawUserConfig = rawObj.userConfig;
  if (rawUserConfig && typeof rawUserConfig === "object" && !Array.isArray(rawUserConfig)) {
    for (const [key, val] of Object.entries(rawUserConfig as Record<string, unknown>).slice(
      0,
      10,
    )) {
      const safeKey = key
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .slice(0, 40);
      if (!/^[a-z0-9-]{1,40}$/.test(safeKey) || !val || typeof val !== "object") continue;
      const rec = val as Record<string, unknown>;
      const label = typeof rec.title === "string" ? rec.title.slice(0, 80) : safeKey;
      if (rec.type === "boolean") {
        settings.push({ key: safeKey, label, type: "boolean", default: Boolean(rec.default) });
      } else if (rec.type === "number") {
        settings.push({
          key: safeKey,
          label,
          type: "number",
          default: typeof rec.default === "number" ? rec.default : 0,
        });
      } else {
        settings.push({
          key: safeKey,
          label,
          type: "string",
          default: typeof rec.default === "string" ? rec.default.slice(0, 2_000) : "",
        });
      }
    }
  }

  return {
    schemaVersion: 1,
    id,
    name: (typeof rawObj.name === "string" && rawObj.name.trim() ? rawObj.name.trim() : id).slice(
      0,
      60,
    ),
    version,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    ...(homepage ? { homepage } : {}),
    ...(settings.length > 0 ? { contributes: { settings } } : {}),
    ...(format ? {} : {}),
  };
}

/**
 * Normalizes an inspected package directory (`.claude-plugin/plugin.json`,
 * `.codex-plugin/plugin.json`, or legacy Evir `manifest.json`) into a single
 * validated `NormalizedPackageInstall`.
 */
export function normalizeInspectedPackage(
  inspected: InspectedPluginPackage,
  sourcePath: string,
  scope: PluginScope = "user",
  cachePath?: string,
): NormalizedPackageInstall {
  const rawObj = JSON.parse(inspected.rawJson) as Record<string, unknown>;
  const isV1 = inspected.format === "evir-v1" && rawObj.schemaVersion === 1;
  const manifest: PluginManifest = isV1
    ? pluginManifestSchema.parse(rawObj)
    : normalizeV2ToV1Manifest(
        rawObj,
        inspected.format === "codex-plugin" ? "codex-plugin" : "claude-plugin",
      );

  const truncatedSkills: string[] = [];
  const inlineSkills = [...(manifest.contributes?.skills ?? [])];
  const inlineIds = new Set(inlineSkills.map((s) => s.id));
  const skillAssets: Record<string, PluginSkillAssetIndex> = {};

  for (const skill of inspected.skillFiles) {
    if (skill.truncated) truncatedSkills.push(skill.id);
    if (inlineIds.has(skill.id)) continue;
    const { manifestEntry, assetIndex } = parseSkillEntry(skill, manifest.name);
    inlineSkills.push(manifestEntry);
    skillAssets[skill.id] = assetIndex;
  }

  const nextManifest: PluginManifest =
    inlineSkills.length > (manifest.contributes?.skills?.length ?? 0)
      ? {
          ...manifest,
          contributes: {
            ...manifest.contributes,
            skills: inlineSkills,
          },
        }
      : manifest;

  const commands = inspected.commandFiles.map((file) =>
    parseCommandMarkdown(file.content, manifest.id, file.id, file.relativePath),
  );

  const agents = inspected.agentFiles.map((file) =>
    parseAgentMarkdown(file.content, manifest.id, file.id, file.relativePath),
  );

  const hooks = [
    ...(inspected.hooksJson ? parsePluginHooksJson(inspected.hooksJson) : []),
    ...(rawObj.hooks && typeof rawObj.hooks === "object"
      ? parsePluginHooksJson(JSON.stringify({ hooks: rawObj.hooks }))
      : []),
  ];

  const mcpServers = [
    ...(inspected.mcpJson ? parseMcpBundleJson(inspected.mcpJson, manifest.id) : []),
    ...(rawObj.mcpServers
      ? parseMcpBundleJson(JSON.stringify({ mcpServers: rawObj.mcpServers }), manifest.id)
      : []),
  ];

  const lspServers = parseLspServers(inspected.lspJson ?? rawObj.lspServers, manifest.id);
  const connectors = parseConnectors(rawObj.connectors ?? rawObj.apps, manifest.id);
  const rules = inspected.ruleFiles.map((f) => f.content.trim()).filter(Boolean);
  if (inspected.settingsJson) {
    rules.push(`Plugin default settings:\n${inspected.settingsJson.slice(0, 2_000)}`);
  }

  const category = typeof rawObj.category === "string" ? rawObj.category : undefined;

  return {
    manifest: nextManifest,
    format: inspected.format,
    sourcePath,
    scope,
    ...(cachePath ? { cachePath } : {}),
    ...(category ? { category } : {}),
    commands,
    agents,
    skillAssets,
    hooks,
    mcpServers,
    lspServers,
    connectors,
    rules,
    truncatedSkills,
  };
}

function parseLspServers(raw: unknown, pluginId: string): PluginLspServerSpec[] {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [];
  const out: PluginLspServerSpec[] = [];
  for (const [id, value] of Object.entries(obj as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const rec = value as Record<string, unknown>;
    if (typeof rec.command !== "string" || !rec.command.trim()) continue;
    const extensionToLanguage: Record<string, string> = {};
    if (rec.extensionToLanguage && typeof rec.extensionToLanguage === "object") {
      for (const [ext, lang] of Object.entries(
        rec.extensionToLanguage as Record<string, unknown>,
      )) {
        if (typeof lang === "string") extensionToLanguage[ext] = lang;
      }
    }
    const languages = Array.isArray(rec.languages)
      ? rec.languages.filter((x): x is string => typeof x === "string")
      : Object.values(extensionToLanguage);
    out.push({
      id: `${pluginId}:${id}`,
      name: typeof rec.name === "string" ? rec.name : id,
      command: rec.command,
      args: Array.isArray(rec.args)
        ? rec.args.filter((x): x is string => typeof x === "string")
        : [],
      extensionToLanguage,
      languages,
      ...(rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
        ? {
            env: Object.fromEntries(
              Object.entries(rec.env as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            ),
          }
        : {}),
    });
  }
  return out;
}

function parseConnectors(raw: unknown, pluginId: string): PluginConnectorSpec[] {
  if (!raw || !Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, idx) => ({
      id: typeof item.id === "string" ? `${pluginId}:${item.id}` : `${pluginId}:connector-${idx}`,
      name: typeof item.name === "string" ? item.name : `Connector ${idx + 1}`,
      description: typeof item.description === "string" ? item.description : "",
      endpoint:
        typeof item.endpoint === "string"
          ? item.endpoint
          : typeof item.url === "string"
            ? item.url
            : "",
      authType:
        item.authType === "oauth2" || item.auth === "oauth"
          ? ("oauth2" as const)
          : item.authType === "api-key" || item.auth === "api-key"
            ? ("api-key" as const)
            : ("none" as const),
      ...(Array.isArray(item.scopes)
        ? { scopes: item.scopes.filter((s): s is string => typeof s === "string") }
        : {}),
    }));
}

export function buildPluginRecordFromPackage(
  pkg: NormalizedPackageInstall,
  existing?: PluginRecord,
): PluginRecord {
  const usedPermissions = effectivePermissions(pkg.manifest, pkg);
  const now = Date.now();
  const record: PluginRecord = {
    id: pkg.manifest.id,
    name: pkg.manifest.name,
    version: pkg.manifest.version,
    sourcePath: pkg.sourcePath,
    format: pkg.format,
    scope: pkg.scope,
    permissions: usedPermissions,
    manifest: pkg.manifest,
    enabled: existing?.enabled ?? true,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
  };
  if (pkg.manifest.description !== undefined) record.description = pkg.manifest.description;
  if (pkg.manifest.author !== undefined) record.author = pkg.manifest.author;
  if (pkg.manifest.homepage !== undefined) record.homepage = pkg.manifest.homepage;
  if (pkg.category !== undefined) record.category = pkg.category;
  if (pkg.cachePath !== undefined) record.cachePath = pkg.cachePath;
  if (pkg.commands.length > 0) record.commands = pkg.commands;
  if (pkg.agents.length > 0) record.agents = pkg.agents;
  if (Object.keys(pkg.skillAssets).length > 0) record.skillAssets = pkg.skillAssets;
  if (pkg.hooks.length > 0) record.hooks = pkg.hooks;
  if (pkg.mcpServers.length > 0) record.mcpServers = pkg.mcpServers;
  if (pkg.lspServers.length > 0) record.lspServers = pkg.lspServers;
  if (pkg.connectors.length > 0) record.connectors = pkg.connectors;
  if (pkg.rules.length > 0) record.rules = pkg.rules;
  return record;
}

export interface DiscoveredWorkspaceState {
  workspaceRoot: string;
  skills: Array<{
    id: string;
    name: string;
    description: string;
    content: string;
    skillDirRel: string;
    assets: string[];
  }>;
  commands: PluginCommandSpec[];
  agents: PluginAgentSpec[];
  agentsMd: string | null;
  claudeMd: string | null;
  mcpServers: PluginMcpBundleEntry[];
  marketplaces: MarketplaceCatalog[];
}

export function normalizeWorkspaceDiscovery(
  workspaceRoot: string,
  raw: WorkspaceDiscovery,
): DiscoveredWorkspaceState {
  const skills = raw.skills.map((s) => {
    const parsed = parseStandardSkillMarkdown(s.skillMd, s.id);
    return {
      id: s.id,
      name: parsed.name,
      description: parsed.description,
      content: s.skillMd,
      skillDirRel: `.agents/skills/${s.id}`,
      assets: s.assets,
    };
  });
  const commands = raw.commands.map((f) =>
    parseCommandMarkdown(f.content, "workspace", f.id, f.relativePath),
  );
  const agents = raw.agents.map((f) =>
    parseAgentMarkdown(f.content, "workspace", f.id, f.relativePath),
  );
  const mcpServers = raw.mcpJson ? parseMcpBundleJson(raw.mcpJson, "workspace") : [];
  const marketplaces: MarketplaceCatalog[] = [];
  if (raw.marketplaceJson) {
    try {
      marketplaces.push(parseMarketplaceCatalog(raw.marketplaceJson, workspaceRoot));
    } catch {
      // Ignore invalid local marketplace manifests during passive workspace scans.
    }
  }
  return {
    workspaceRoot,
    skills,
    commands,
    agents,
    agentsMd: raw.agentsMd,
    claudeMd: raw.claudeMd,
    mcpServers,
    marketplaces,
  };
}

export function buildSlashCommandsForContributions(
  plugins: readonly PluginRecord[],
  workspace?: DiscoveredWorkspaceState | null,
): PluginSlashCommand[] {
  const sorted = sortPluginsByScopePrecedence(plugins);
  const out: PluginSlashCommand[] = [];
  const seen = new Set<string>();

  const pushCmd = (cmd: PluginSlashCommand) => {
    if (seen.has(cmd.id)) return;
    seen.add(cmd.id);
    out.push(cmd);
  };

  for (const plugin of sorted) {
    if (!plugin.enabled) continue;
    for (const command of plugin.manifest.contributes?.slashCommands ?? []) {
      pushCmd({
        pluginId: plugin.id,
        pluginName: plugin.name,
        id: command.id,
        description: command.description ?? `${plugin.name} command`,
        promptTemplate: command.promptTemplate ?? "",
        run: () => {
          window.dispatchEvent(
            new CustomEvent("evir:plugin-command", {
              detail: { template: command.promptTemplate ?? "" },
            }),
          );
        },
      });
    }
    for (const command of plugin.commands ?? []) {
      pushCmd({
        pluginId: plugin.id,
        pluginName: plugin.name,
        id: command.namespacedId,
        description: command.description,
        promptTemplate: command.promptTemplate,
        ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
        run: () => {
          window.dispatchEvent(
            new CustomEvent("evir:plugin-command", {
              detail: {
                template: command.promptTemplate,
                commandId: command.namespacedId,
              },
            }),
          );
        },
      });
    }
  }

  for (const command of workspace?.commands ?? []) {
    pushCmd({
      pluginId: "workspace",
      pluginName: "Workspace",
      id: command.id,
      description: command.description,
      promptTemplate: command.promptTemplate,
      ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
      run: () => {
        window.dispatchEvent(
          new CustomEvent("evir:plugin-command", {
            detail: { template: command.promptTemplate, commandId: command.id },
          }),
        );
      },
    });
  }

  return out;
}
