import { z } from "zod";
import { parseMcpServerConfig } from "../mcp/mcp-repository";
import { parseMarkdownFrontmatter } from "./frontmatter";
import {
  HOOK_LIFECYCLE_EVENTS,
  type HookLifecycleEvent,
  type MarketplaceCatalog,
  type MarketplacePluginEntry,
  type PluginAgentSpec,
  type PluginCommandSpec,
  type PluginConnectorSpec,
  type PluginFormat,
  type PluginHookHandler,
  type PluginHookRule,
  type PluginLspServerSpec,
  type PluginMcpBundleEntry,
  type PluginPermission,
  type PluginPermissionPolicy,
  type PluginScope,
  type PluginSkillSpec,
} from "./types";

const VALID_EVENTS = new Set<string>(HOOK_LIFECYCLE_EVENTS);
const SCOPE_ORDER: Record<PluginScope, number> = {
  managed: 0,
  local: 1,
  project: 2,
  user: 3,
};

export function slugifyId(raw: string, fallback = "plugin"): string {
  const slug = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
  return slug.length >= 2 ? slug : fallback;
}

export interface NormalizedPluginManifest {
  format: PluginFormat;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  repository?: string;
  commands?: PluginCommandSpec[];
  agents?: PluginAgentSpec[];
  skills?: PluginSkillSpec[];
  hooks?: PluginHookRule[];
  mcpServers?: PluginMcpBundleEntry[];
  lspServers?: PluginLspServerSpec[];
  connectors?: PluginConnectorSpec[];
  rules?: string[];
  permissionPolicy?: PluginPermissionPolicy;
  permissions: PluginPermission[];
}

/** Normalize `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, or Evir v1 `manifest.json`. */
export function normalizePluginManifest(
  rawJson: string,
  fallbackId = "plugin",
): NormalizedPluginManifest {
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Plugin manifest must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const format: PluginFormat =
    obj.schemaVersion === 1 && !("commands" in obj) && !("mcpServers" in obj)
      ? "evir-v1"
      : "hooks" in obj || "lspServers" in obj || "commands" in obj || "agents" in obj
        ? "claude-plugin"
        : "codex-plugin";

  const rawName = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : fallbackId;
  const id = slugifyId(typeof obj.id === "string" && obj.id.trim() ? obj.id : rawName, fallbackId);
  const version =
    typeof obj.version === "string" && obj.version.trim() ? obj.version.trim() : "1.0.0";
  const description =
    typeof obj.description === "string" ? obj.description.trim() : `${rawName} plugin`;
  const author =
    typeof obj.author === "string"
      ? obj.author
      : obj.author &&
          typeof obj.author === "object" &&
          typeof (obj.author as { name?: unknown }).name === "string"
        ? (obj.author as { name: string }).name
        : undefined;
  const homepage = typeof obj.homepage === "string" ? obj.homepage : undefined;
  const repository =
    typeof obj.repository === "string"
      ? obj.repository
      : obj.repository &&
          typeof obj.repository === "object" &&
          typeof (obj.repository as { url?: unknown }).url === "string"
        ? (obj.repository as { url: string }).url
        : undefined;

  const commands = parseInlineCommands(obj.commands, id);
  const agents = parseInlineAgents(obj.agents, id);
  const skills = parseInlineSkills(obj.skills);
  const hooks = obj.hooks ? parseInlineHooks(obj.hooks) : [];
  const mcpServers = obj.mcpServers ? parseInlineMcpServers(obj.mcpServers, id) : [];
  const lspServers = obj.lspServers ? parseInlineLspServers(obj.lspServers) : [];
  const connectors = parseInlineConnectors(obj.apps ?? obj.connectors);
  const rules = Array.isArray(obj.rules)
    ? obj.rules.filter((r): r is string => typeof r === "string")
    : [];
  const permissionPolicy = parsePermissionPolicy(obj.permissions);

  const permissions = deriveEffectivePermissions({
    commands,
    agents,
    skills,
    hooks,
    mcpServers,
    lspServers,
    settings:
      obj.contributes && typeof obj.contributes === "object"
        ? (obj.contributes as { settings?: unknown[] }).settings
        : obj.userConfig,
    rules,
  });

  return {
    format,
    id,
    name: rawName,
    version,
    description,
    ...(author ? { author } : {}),
    ...(homepage ? { homepage } : {}),
    ...(repository ? { repository } : {}),
    ...(commands.length > 0 ? { commands } : {}),
    ...(agents.length > 0 ? { agents } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(hooks.length > 0 ? { hooks } : {}),
    ...(mcpServers.length > 0 ? { mcpServers } : {}),
    ...(lspServers.length > 0 ? { lspServers } : {}),
    ...(connectors.length > 0 ? { connectors } : {}),
    ...(rules.length > 0 ? { rules } : {}),
    ...(permissionPolicy ? { permissionPolicy } : {}),
    permissions,
  };
}

function deriveEffectivePermissions(input: {
  commands: unknown[];
  agents: unknown[];
  skills: unknown[];
  hooks: unknown[];
  mcpServers: unknown[];
  lspServers: unknown[];
  settings: unknown;
  rules: unknown[];
}): PluginPermission[] {
  const perms: PluginPermission[] = [];
  if (input.commands.length > 0) perms.push("slash-commands");
  if (input.skills.length > 0) perms.push("skills");
  if (Array.isArray(input.settings) && input.settings.length > 0) perms.push("settings");
  else if (
    input.settings &&
    typeof input.settings === "object" &&
    Object.keys(input.settings).length > 0
  ) {
    perms.push("settings");
  }
  if (input.hooks.length > 0) perms.push("hooks");
  if (input.mcpServers.length > 0) perms.push("mcp");
  if (input.agents.length > 0) perms.push("agents");
  if (input.lspServers.length > 0) perms.push("lsp");
  if (input.rules.length > 0) perms.push("rules");
  return perms;
}

function asStringArray(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "string" && value.trim()) {
    return value.split(/[,\s]+/).filter(Boolean);
  }
  return undefined;
}

function parseInlineCommands(raw: unknown, pluginId: string): PluginCommandSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginCommandSpec[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const id = slugifyId(item, "cmd");
      out.push({ id, namespacedId: `${pluginId}:${id}`, description: "", promptTemplate: "" });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId =
      typeof rec.id === "string" ? rec.id : typeof rec.name === "string" ? rec.name : "";
    if (!rawId.trim()) continue;
    const id = slugifyId(rawId, "cmd");
    const allowedTools = asStringArray(rec.allowedTools ?? rec["allowed-tools"]);
    out.push({
      id,
      pluginId,
      namespacedId: `${pluginId}:${id}`,
      description: typeof rec.description === "string" ? rec.description : "",
      ...(typeof rec.argumentHint === "string" ? { argumentHint: rec.argumentHint } : {}),
      ...(allowedTools ? { allowedTools } : {}),
      ...(typeof rec.model === "string" ? { model: rec.model } : {}),
      promptTemplate:
        typeof rec.promptTemplate === "string"
          ? rec.promptTemplate
          : typeof rec.template === "string"
            ? rec.template
            : "",
    });
  }
  return out;
}

function parseInlineAgents(raw: unknown, pluginId: string): PluginAgentSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginAgentSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name : typeof rec.id === "string" ? rec.id : "";
    if (!name.trim()) continue;
    const id = slugifyId(typeof rec.id === "string" ? rec.id : name, "agent");
    const tools = asStringArray(rec.tools);
    const disallowedTools = asStringArray(rec.disallowedTools);
    const instructions =
      typeof rec.instructions === "string"
        ? rec.instructions
        : typeof rec.prompt === "string"
          ? rec.prompt
          : "";
    out.push({
      id,
      pluginId,
      namespacedId: `${pluginId}:${id}`,
      name,
      description: typeof rec.description === "string" ? rec.description : "",
      ...(tools ? { tools } : {}),
      ...(disallowedTools ? { disallowedTools } : {}),
      ...(typeof rec.model === "string" ? { model: rec.model } : {}),
      ...(rec.readOnly === true ? { readOnly: true } : {}),
      instructions,
      prompt: instructions,
    });
  }
  return out;
}

function parseInlineSkills(raw: unknown): PluginSkillSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginSkillSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.content !== "string") continue;
    out.push({
      id: slugifyId(rec.id, "skill"),
      name: typeof rec.name === "string" ? rec.name : rec.id,
      description: typeof rec.description === "string" ? rec.description : "",
      content: rec.content,
      ...(rec.riskLevel === "low" || rec.riskLevel === "medium" || rec.riskLevel === "high"
        ? { riskLevel: rec.riskLevel }
        : {}),
    });
  }
  return out;
}

/** Parse a Claude Code / Codex Markdown command (`commands/*.md`). */
export function parseCommandMarkdown(
  raw: string,
  pluginId: string,
  fallbackId: string,
  sourcePath?: string,
): PluginCommandSpec {
  const { frontmatter, body } = parseMarkdownFrontmatter(raw);
  const id = slugifyId(typeof frontmatter.id === "string" ? frontmatter.id : fallbackId, "cmd");
  const allowedTools = asStringArray(frontmatter["allowed-tools"] ?? frontmatter.allowedTools);
  return {
    id,
    name: id,
    pluginId,
    namespacedId: `${pluginId}:${id}`,
    description:
      typeof frontmatter.description === "string"
        ? frontmatter.description
        : `Run /${pluginId}:${id}`,
    ...(typeof frontmatter["argument-hint"] === "string"
      ? { argumentHint: frontmatter["argument-hint"] }
      : typeof frontmatter.argumentHint === "string"
        ? { argumentHint: frontmatter.argumentHint }
        : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(typeof frontmatter.model === "string" ? { model: frontmatter.model } : {}),
    promptTemplate: body,
    ...(sourcePath ? { sourcePath } : {}),
  };
}

/** Parse a Claude Code / Codex Markdown custom agent (`agents/*.md`). */
export function parseAgentMarkdown(
  raw: string,
  pluginId: string,
  fallbackId: string,
  sourcePath?: string,
): PluginAgentSpec {
  const { frontmatter, body } = parseMarkdownFrontmatter(raw);
  const id = slugifyId(
    typeof frontmatter.id === "string"
      ? frontmatter.id
      : typeof frontmatter.name === "string"
        ? frontmatter.name
        : fallbackId,
    "agent",
  );
  const effort = frontmatter.reasoningEffort ?? frontmatter.reasoning_effort;
  const perm = frontmatter.permissionMode ?? frontmatter.permission_mode;
  const tools = asStringArray(frontmatter.tools);
  const disallowedTools = asStringArray(
    frontmatter.disallowedTools ?? frontmatter.disallowed_tools,
  );
  const skills = asStringArray(frontmatter.skills);
  const readOnly =
    frontmatter.readOnly === true || frontmatter.read_only === true || perm === "ask";
  return {
    id,
    pluginId,
    namespacedId: `${pluginId}:${id}`,
    name: typeof frontmatter.name === "string" ? frontmatter.name : id,
    description: typeof frontmatter.description === "string" ? frontmatter.description : "",
    ...(tools ? { tools } : {}),
    ...(disallowedTools ? { disallowedTools } : {}),
    ...(typeof frontmatter.model === "string" ? { model: frontmatter.model } : {}),
    ...(effort === "low" || effort === "medium" || effort === "high"
      ? { reasoningEffort: effort }
      : {}),
    ...(perm === "ask" || perm === "workspace" || perm === "full" ? { permissionMode: perm } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    ...(skills ? { skills } : {}),
    ...(typeof frontmatter.maxTurns === "number" ? { maxTurns: frontmatter.maxTurns } : {}),
    instructions: body,
    prompt: body,
    ...(sourcePath ? { sourcePath } : {}),
  };
}

/** Parse standard open Agent Skills `SKILL.md` (only `name` + `description` required). */
export function parseStandardSkillMarkdown(
  raw: string,
  fallbackId: string,
  assets?: string[],
  skillDirRel?: string,
): PluginSkillSpec {
  const { frontmatter, body } = parseMarkdownFrontmatter(raw);
  const name =
    typeof frontmatter.name === "string" && frontmatter.name.trim()
      ? frontmatter.name.trim()
      : fallbackId;
  const id = slugifyId(fallbackId || name, "skill");
  const description =
    typeof frontmatter.description === "string" && frontmatter.description.trim()
      ? frontmatter.description.trim()
      : `Skill: ${name}`;
  return {
    id,
    name,
    description,
    content: body || raw.trim(),
    ...(assets && assets.length > 0 ? { assets } : {}),
    ...(skillDirRel ? { skillDirRel } : {}),
  };
}

interface RawHookHandler {
  type?: "command" | "http" | "prompt" | undefined;
  command?: string | undefined;
  args?: string[] | undefined;
  url?: string | undefined;
  headers?: Record<string, string> | undefined;
  prompt?: string | undefined;
  timeout?: number | undefined;
  timeoutMs?: number | undefined;
}

const HookHandlerSchema = z
  .object({
    type: z.enum(["command", "http", "prompt"]).default("command"),
    command: z.string().min(1).max(2_048).optional(),
    args: z.array(z.string().max(2_048)).max(64).optional(),
    url: z.string().url().max(2_048).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    prompt: z.string().max(8_000).optional(),
    timeout: z.number().int().min(500).max(60_000).optional(),
    timeoutMs: z.number().int().min(500).max(60_000).optional(),
  })
  .passthrough()
  .transform((item: RawHookHandler): PluginHookHandler => {
    const timeoutMs = item.timeoutMs ?? item.timeout;
    return {
      type: item.type ?? "command",
      ...(item.command ? { command: item.command } : {}),
      ...(item.args ? { args: item.args } : {}),
      ...(item.url ? { url: item.url } : {}),
      ...(item.headers ? { headers: item.headers } : {}),
      ...(item.prompt ? { prompt: item.prompt } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
  });

const HookMatcherGroupSchema = z.object({
  matcher: z.string().max(200).optional(),
  hooks: z.array(HookHandlerSchema).min(1).max(20),
});

/** Parse `hooks/hooks.json` or inline `plugin.json` hooks (Claude Code + Codex 1:1). */
export function parsePluginHooksJson(raw: string): PluginHookRule[] {
  return parseInlineHooks(JSON.parse(raw));
}

function parseInlineHooks(raw: unknown): PluginHookRule[] {
  if (!raw || typeof raw !== "object") return [];
  const container =
    "hooks" in raw && raw.hooks && typeof raw.hooks === "object"
      ? (raw as { hooks: Record<string, unknown> }).hooks
      : (raw as Record<string, unknown>);
  const rules: PluginHookRule[] = [];
  for (const [eventKey, value] of Object.entries(container)) {
    if (!VALID_EVENTS.has(eventKey) || !Array.isArray(value)) continue;
    const event = eventKey as HookLifecycleEvent;
    for (const group of value) {
      const parsed = HookMatcherGroupSchema.safeParse(group);
      if (!parsed.success) continue;
      rules.push({
        event,
        ...(parsed.data.matcher ? { matcher: parsed.data.matcher } : {}),
        handlers: parsed.data.hooks,
      });
    }
  }
  return rules;
}

/** Parse `.mcp.json` or inline `mcpServers` inside a plugin manifest. */
export function parseMcpBundleJson(raw: string, pluginId: string): PluginMcpBundleEntry[] {
  const parsed: unknown = JSON.parse(raw);
  return parseInlineMcpServers(
    parsed && typeof parsed === "object" && "mcpServers" in parsed ? parsed.mcpServers : parsed,
    pluginId,
  );
}

function parseInlineMcpServers(raw: unknown, pluginId: string): PluginMcpBundleEntry[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const entries: PluginMcpBundleEntry[] = [];
  for (const [rawKey, spec] of Object.entries(raw as Record<string, unknown>)) {
    if (!spec || typeof spec !== "object") continue;
    const rec = spec as Record<string, unknown>;
    const id = `plugin-${slugifyId(pluginId)}-${slugifyId(rawKey, "mcp")}`;
    const transport =
      rec.transport === "streamable-http" ||
      rec.type === "http" ||
      rec.type === "sse" ||
      "url" in rec
        ? "streamable-http"
        : "stdio";
    const candidate =
      transport === "streamable-http"
        ? {
            id,
            name: typeof rec.name === "string" ? rec.name : `${pluginId}: ${rawKey}`,
            transport,
            url: rec.url,
            enabled: false,
            headers: rec.headers && typeof rec.headers === "object" ? rec.headers : undefined,
            headerSecretRefs: rec.headerSecretRefs ?? {},
          }
        : {
            id,
            name: typeof rec.name === "string" ? rec.name : `${pluginId}: ${rawKey}`,
            transport,
            command: rec.command,
            args: Array.isArray(rec.args) ? rec.args : [],
            ...(typeof rec.cwd === "string" ? { cwd: rec.cwd } : {}),
            ...(rec.env && typeof rec.env === "object" ? { env: rec.env } : {}),
            enabled: false,
            envSecretRefs: rec.envSecretRefs ?? {},
          };
    try {
      entries.push({ id, config: parseMcpServerConfig(candidate) });
    } catch {
      // Skip malformed server entry rather than failing the entire plugin install.
    }
  }
  return entries;
}

function parseInlineLspServers(raw: unknown): PluginLspServerSpec[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const out: PluginLspServerSpec[] = [];
  for (const [id, spec] of Object.entries(raw as Record<string, unknown>)) {
    if (!spec || typeof spec !== "object") continue;
    const rec = spec as Record<string, unknown>;
    if (typeof rec.command !== "string") continue;
    const extMap: Record<string, string> = {};
    if (rec.extensionToLanguage && typeof rec.extensionToLanguage === "object") {
      for (const [ext, lang] of Object.entries(
        rec.extensionToLanguage as Record<string, unknown>,
      )) {
        if (typeof lang === "string") extMap[ext] = lang;
      }
    }
    out.push({
      id,
      command: rec.command,
      args: Array.isArray(rec.args)
        ? rec.args.filter((a): a is string => typeof a === "string")
        : [],
      extensionToLanguage: extMap,
      ...(rec.env && typeof rec.env === "object" ? { env: rec.env as Record<string, string> } : {}),
    });
  }
  return out;
}

function parseInlineConnectors(raw: unknown): PluginConnectorSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginConnectorSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.endpoint !== "string") continue;
    out.push({
      id: rec.id,
      name: typeof rec.name === "string" ? rec.name : rec.id,
      description: typeof rec.description === "string" ? rec.description : "",
      endpoint: rec.endpoint,
      authType: rec.authType === "oauth2" || rec.authType === "api-key" ? rec.authType : "none",
      ...(Array.isArray(rec.scopes)
        ? { scopes: rec.scopes.filter((s): s is string => typeof s === "string") }
        : {}),
    });
  }
  return out;
}

function parsePermissionPolicy(raw: unknown): PluginPermissionPolicy | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const allow = asStringArray(rec.allow);
  const ask = asStringArray(rec.ask);
  const deny = asStringArray(rec.deny);
  if (!allow && !ask && !deny) return undefined;
  return {
    ...(allow ? { allow } : {}),
    ...(ask ? { ask } : {}),
    ...(deny ? { deny } : {}),
  };
}

/** Parse `.claude-plugin/marketplace.json`, Codex `marketplace.json`, or generic plugin catalogs. */
export function parseMarketplaceCatalog(raw: string, source: string): MarketplaceCatalog {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Marketplace catalog must be a JSON object");
  }
  const obj = parsed as Record<string, unknown>;
  const listRaw = Array.isArray(obj.plugins)
    ? obj.plugins
    : Array.isArray(obj.items)
      ? obj.items
      : [];
  const format: MarketplaceCatalog["format"] =
    "marketplace" in obj || source.includes("claude")
      ? "claude-marketplace"
      : source.includes("codex")
        ? "codex-marketplace"
        : "generic";
  const name =
    typeof obj.name === "string"
      ? obj.name
      : typeof obj.title === "string"
        ? obj.title
        : "Plugin Marketplace";
  const plugins: MarketplacePluginEntry[] = [];
  for (const item of listRaw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawName =
      typeof rec.name === "string" ? rec.name : typeof rec.id === "string" ? rec.id : "";
    if (!rawName) continue;
    const id = slugifyId(typeof rec.id === "string" ? rec.id : rawName);
    const srcObj =
      rec.source && typeof rec.source === "object"
        ? (rec.source as Record<string, unknown>)
        : undefined;
    const repo =
      typeof rec.repository === "string"
        ? rec.repository
        : typeof rec.source === "string"
          ? rec.source
          : typeof srcObj?.url === "string"
            ? srcObj.url
            : typeof srcObj?.repo === "string"
              ? srcObj.repo
              : undefined;
    const localPath =
      srcObj?.source === "local" && typeof srcObj.path === "string" ? srcObj.path : undefined;
    const subdir =
      typeof rec.subdir === "string"
        ? rec.subdir
        : !localPath && typeof srcObj?.path === "string"
          ? srcObj.path
          : undefined;
    plugins.push({
      id,
      name: rawName,
      version: typeof rec.version === "string" ? rec.version : "1.0.0",
      description: typeof rec.description === "string" ? rec.description : "",
      ...(typeof rec.author === "string" ? { author: rec.author } : {}),
      ...(typeof rec.homepage === "string" ? { homepage: rec.homepage } : {}),
      ...(repo ? { repository: repo } : {}),
      ...(localPath ? { localPath } : {}),
      ...(typeof rec.gitRef === "string" ? { gitRef: rec.gitRef } : {}),
      ...(subdir ? { subdir } : {}),
      ...(typeof rec.category === "string" ? { category: rec.category } : {}),
      ...(Array.isArray(rec.tags)
        ? { tags: rec.tags.filter((t): t is string => typeof t === "string") }
        : {}),
      permissions: Array.isArray(rec.permissions)
        ? rec.permissions.filter((p): p is PluginPermission =>
            [
              "slash-commands",
              "skills",
              "settings",
              "hooks",
              "mcp",
              "agents",
              "lsp",
              "rules",
            ].includes(String(p)),
          )
        : ["skills"],
      sourceMarketplace: name,
    });
  }
  return {
    id: slugifyId(name, "marketplace"),
    name,
    source,
    format,
    updatedAt: Date.now(),
    plugins,
  };
}

export function sortPluginsByScopePrecedence<
  T extends { scope?: PluginScope | undefined; id: string },
>(plugins: readonly T[]): T[] {
  return [...plugins].sort(
    (a, b) =>
      SCOPE_ORDER[a.scope ?? "user"] - SCOPE_ORDER[b.scope ?? "user"] || a.id.localeCompare(b.id),
  );
}
