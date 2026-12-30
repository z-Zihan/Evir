/**
 * Cross-Host 1:1 CC + Codex + Agent Skills workspace extension discovery for CLI.
 *
 * Auto-discovers:
 * - Project instructions: `AGENTS.md`, `CLAUDE.md`
 * - Skills: `<workspace>/.agents/skills`, `.claude/skills`, `.codex/skills`, `.evir/skills`
 *   plus `<home>/.agents/skills`, `.claude/skills`, `.evir/skills`
 * - Markdown commands: `.claude/commands/<name>.md`, `.codex/commands/<name>.md`, `.evir/commands/<name>.md`
 * - Custom subagents: `.claude/agents/<name>.md`, `.codex/agents/<name>.md`, `.evir/agents/<name>.md`
 * - Local plugin manifests: `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`
 *
 * Expands `$ARGUMENTS`, `$1..$9`, `${EVIR_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}`, `${CODEX_PLUGIN_ROOT}`.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const MAX_INSTRUCTION_CHARS = 6_000;
const MAX_BODY_CHARS = 12_000;

export interface DiscoveredCliSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  rootPath: string;
  source: string;
}

export interface DiscoveredCliCommand {
  id: string;
  description: string;
  promptTemplate: string;
  pluginRoot: string;
  source: string;
}

export interface DiscoveredCliAgent {
  id: string;
  name: string;
  description: string;
  instructions: string;
  source: string;
}

export interface DiscoveredCliExtensions {
  workspaceRoot: string;
  agentsMd?: string;
  claudeMd?: string;
  skills: DiscoveredCliSkill[];
  commands: DiscoveredCliCommand[];
  agents: DiscoveredCliAgent[];
}

function parseSimpleFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) return { meta: {}, body: normalized.trim() };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      meta[line.slice(0, colon).trim()] = line
        .slice(colon + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  }
  return { meta, body: (match[2] ?? "").trim() };
}

async function readBounded(filePath: string, maxChars: number): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return undefined;
    const text = await fs.readFile(filePath, "utf8");
    return text.slice(0, maxChars);
  } catch {
    return undefined;
  }
}

export function expandCommandTemplate(
  template: string,
  argsText: string,
  pluginRoot: string,
): string {
  const tokens = argsText.trim() ? argsText.trim().split(/\s+/) : [];
  let out = template
    .replaceAll("${EVIR_PLUGIN_ROOT}", pluginRoot)
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot)
    .replaceAll("${CODEX_PLUGIN_ROOT}", pluginRoot)
    .replaceAll("$ARGUMENTS", argsText.trim());
  out = out.replace(/\$([1-9])(?![A-Za-z0-9_])/g, (full, idxStr: string) => {
    const idx = Number(idxStr) - 1;
    return tokens[idx] ?? full;
  });
  return out.trim();
}

async function collectSkillsFromDir(dir: string, source: string): Promise<DiscoveredCliSkill[]> {
  const out: DiscoveredCliSkill[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillDir = path.join(dir, entry.name);
    const skillMd = await readBounded(path.join(skillDir, "SKILL.md"), MAX_BODY_CHARS);
    if (!skillMd) continue;
    const { meta, body } = parseSimpleFrontmatter(skillMd);
    out.push({
      id: entry.name,
      name: meta.name || entry.name,
      description: meta.description || `Skill: ${entry.name}`,
      content: body || skillMd.trim(),
      rootPath: skillDir,
      source,
    });
  }
  return out;
}

async function collectCommandsFromDir(
  dir: string,
  pluginRoot: string,
  source: string,
): Promise<DiscoveredCliCommand[]> {
  const out: DiscoveredCliCommand[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const full = path.join(dir, entry.name);
    const raw = await readBounded(full, MAX_BODY_CHARS);
    if (!raw) continue;
    const { meta, body } = parseSimpleFrontmatter(raw);
    const id = entry.name.replace(/\.md$/i, "");
    out.push({
      id,
      description: meta.description || `Run /${id}`,
      promptTemplate: body || raw.trim(),
      pluginRoot,
      source,
    });
  }
  return out;
}

async function collectAgentsFromDir(dir: string, source: string): Promise<DiscoveredCliAgent[]> {
  const out: DiscoveredCliAgent[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const raw = await readBounded(path.join(dir, entry.name), MAX_BODY_CHARS);
    if (!raw) continue;
    const { meta, body } = parseSimpleFrontmatter(raw);
    const id = entry.name.replace(/\.md$/i, "");
    out.push({
      id,
      name: meta.name || id,
      description: meta.description || `Subagent: ${id}`,
      instructions: body || raw.trim(),
      source,
    });
  }
  return out;
}

export async function discoverWorkspaceExtensions(
  workspaceRoot: string,
  homeDir: string = os.homedir(),
): Promise<DiscoveredCliExtensions> {
  const [agentsMd, claudeMd] = await Promise.all([
    readBounded(path.join(workspaceRoot, "AGENTS.md"), MAX_INSTRUCTION_CHARS),
    readBounded(path.join(workspaceRoot, "CLAUDE.md"), MAX_INSTRUCTION_CHARS),
  ]);

  const skillDirs: Array<[string, string]> = [
    [path.join(workspaceRoot, ".evir", "skills"), "workspace:.evir"],
    [path.join(workspaceRoot, ".agents", "skills"), "workspace:.agents"],
    [path.join(workspaceRoot, ".claude", "skills"), "workspace:.claude"],
    [path.join(workspaceRoot, ".codex", "skills"), "workspace:.codex"],
    ...(homeDir
      ? [
          [path.join(homeDir, ".evir", "skills"), "user:.evir"] as [string, string],
          [path.join(homeDir, ".agents", "skills"), "user:.agents"] as [string, string],
          [path.join(homeDir, ".claude", "skills"), "user:.claude"] as [string, string],
          [path.join(homeDir, ".codex", "skills"), "user:.codex"] as [string, string],
        ]
      : []),
  ];

  const commandDirs: Array<[string, string]> = [
    [path.join(workspaceRoot, ".evir", "commands"), workspaceRoot],
    [path.join(workspaceRoot, ".claude", "commands"), workspaceRoot],
    [path.join(workspaceRoot, ".codex", "commands"), workspaceRoot],
  ];

  const agentDirs: Array<[string, string]> = [
    [path.join(workspaceRoot, ".evir", "agents"), "workspace:.evir"],
    [path.join(workspaceRoot, ".claude", "agents"), "workspace:.claude"],
    [path.join(workspaceRoot, ".codex", "agents"), "workspace:.codex"],
  ];

  const [skillGroups, commandGroups, agentGroups] = await Promise.all([
    Promise.all(skillDirs.map(([dir, src]) => collectSkillsFromDir(dir, src))),
    Promise.all(commandDirs.map(([dir, root]) => collectCommandsFromDir(dir, root, "workspace"))),
    Promise.all(agentDirs.map(([dir, src]) => collectAgentsFromDir(dir, src))),
  ]);

  const dedupeById = <T extends { id: string }>(groups: T[][]): T[] => {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const group of groups) {
      for (const item of group) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  };

  return {
    workspaceRoot,
    ...(agentsMd ? { agentsMd } : {}),
    ...(claudeMd ? { claudeMd } : {}),
    skills: dedupeById(skillGroups),
    commands: dedupeById(commandGroups),
    agents: dedupeById(agentGroups),
  };
}

/**
 * Expands a leading `/command [args]` or `/skill [args]` invocation against
 * discovered workspace commands & skills. Returns the original prompt unchanged
 * if no matching command exists.
 */
export function resolveCliSlashPrompt(
  rawPrompt: string,
  extensions: DiscoveredCliExtensions,
): { prompt: string; expandedFrom?: string } {
  const match = /^\/([a-zA-Z0-9._:-]+)(?:\s+([\s\S]*))?$/.exec(rawPrompt.trim());
  if (!match) return { prompt: rawPrompt };
  const name = match[1] ?? "";
  const args = match[2] ?? "";
  const command = extensions.commands.find((c) => c.id === name);
  if (command) {
    return {
      prompt: expandCommandTemplate(command.promptTemplate, args, command.pluginRoot),
      expandedFrom: `command:${command.id}`,
    };
  }
  const skill = extensions.skills.find((s) => s.id === name || s.name === name);
  if (skill) {
    const body = expandCommandTemplate(skill.content, args, skill.rootPath);
    return {
      prompt: `<skill id="${skill.id}" name="${skill.name}">\n${body}\n</skill>${args.trim() ? `\n\nUser target/arguments: ${args.trim()}` : ""}`,
      expandedFrom: `skill:${skill.id}`,
    };
  }
  return { prompt: rawPrompt };
}

/**
 * Builds an optional system prompt supplement containing discovered `AGENTS.md`,
 * `CLAUDE.md`, custom subagents, and a compact progressive skills list.
 */
export function buildCliExtensionSystemSupplement(
  extensions: DiscoveredCliExtensions,
): string | undefined {
  const sections: string[] = [];
  if (extensions.agentsMd) {
    sections.push(`## Workspace AGENTS.md\n${extensions.agentsMd}`);
  }
  if (extensions.claudeMd) {
    sections.push(`## Workspace CLAUDE.md\n${extensions.claudeMd}`);
  }
  if (extensions.skills.length > 0) {
    const list = extensions.skills
      .slice(0, 20)
      .map((s) => `- ${s.id} (${s.name}): ${s.description}`)
      .join("\n");
    sections.push(`## Available Workspace Skills\n${list}`);
  }
  if (extensions.agents.length > 0) {
    const list = extensions.agents
      .slice(0, 15)
      .map((a) => `- ${a.name}: ${a.description}`)
      .join("\n");
    sections.push(`## Available Custom Subagent Personas\n${list}`);
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}
