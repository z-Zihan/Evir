/**
 * Skills for the extension: the Evir repo builtin skills (skills/builtin/<id>/manifest.json +
 * `SKILL.md`, the Agent Skills format), copied into the vsix at build time and loaded from disk
 * here. Routing reuses the desktop's `routeSkill` (trigger words / name match), and the matched
 * skills' SKILL.md text is appended to the system instruction exactly like the desktop does.
 *
 * Also honours `<workspace>/.evir/skills/<id>/SKILL.md` (project skills, optional front-matter
 * with name/description/triggers) and `~/.evir/skills/` (user skills) — same layout, so a team
 * can commit its skills.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { routeSkill } from "../../../src/core/skills/skill-router";
import type { InstalledSkill, SkillManifest } from "../../../src/core/skills/types";

export interface SkillRecord {
  manifest: SkillManifest;
  content: string;
  source: "builtin" | "project" | "user";
  enabled: boolean;
}

const MAX_SKILL_CONTENT_CHARS = 12_000;
const MAX_MATCHED_SKILLS = 3;

function parseFrontMatter(markdown: string): { meta: Record<string, string>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(markdown);
  if (!match) return { meta: {}, body: markdown };
  const meta: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { meta, body: match[2] ?? "" };
}

async function readJson(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

async function loadDir(
  root: string,
  source: SkillRecord["source"],
  defaultEnabled: boolean,
): Promise<SkillRecord[]> {
  const out: SkillRecord[] = [];
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch {
    return out;
  }
  for (const id of entries) {
    const dir = path.join(root, id);
    let stat;
    try {
      stat = await fs.stat(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    const manifest = (await readJson(path.join(dir, "manifest.json"))) as
      Partial<SkillManifest> | undefined;
    let content = "";
    try {
      content = await fs.readFile(path.join(dir, manifest?.entry ?? "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const { meta, body } = parseFrontMatter(content);
    content = body.trim() || content.trim();
    if (!content) continue;
    const builtIn = source === "builtin";
    const parsed: SkillManifest = {
      schemaVersion: 1,
      id: manifest?.id ?? id,
      name: manifest?.name ?? meta.name ?? id,
      version: manifest?.version ?? "0.0.0",
      description: manifest?.description ?? meta.description ?? "",
      entry: manifest?.entry ?? "SKILL.md",
      source: builtIn ? "builtin" : "local",
      capabilities: manifest?.capabilities ?? [],
      optionalCapabilities: manifest?.optionalCapabilities ?? [],
      optionalMcpServers: manifest?.optionalMcpServers ?? [],
      riskLevel:
        manifest?.riskLevel === "medium" || manifest?.riskLevel === "high"
          ? manifest.riskLevel
          : "low",
      tier: manifest?.tier === "core" ? "core" : "general",
      category: manifest?.category ?? "custom",
      platforms: manifest?.platforms ?? ["web", "desktop"],
      triggers:
        manifest?.triggers ??
        (meta.triggers
          ? meta.triggers
              .split(/[,\uFF0C]/)
              .map((t) => t.trim())
              .filter(Boolean)
          : []),
    };
    out.push({
      manifest: parsed,
      content: content.slice(0, MAX_SKILL_CONTENT_CHARS),
      source,
      enabled: defaultEnabled,
    });
  }
  return out;
}

export class SkillStore {
  private records: SkillRecord[] | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly builtinRoot: string,
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private enabledIds(): Set<string> {
    return new Set(this.context.globalState.get<string[]>("evir.skills.enabled", []));
  }

  async list(): Promise<SkillRecord[]> {
    if (!this.records) await this.reload();
    return this.records ?? [];
  }

  async reload(): Promise<void> {
    const enabled = this.enabledIds();
    const home = process.env.HOME ?? "";
    const workspaceSkillDirs = (vscode.workspace.workspaceFolders ?? [])
      .filter((f) => f.uri.scheme === "file")
      .flatMap((f) => [
        loadDir(path.join(f.uri.fsPath, ".evir", "skills"), "project", true),
        loadDir(path.join(f.uri.fsPath, ".agents", "skills"), "project", true),
        loadDir(path.join(f.uri.fsPath, ".claude", "skills"), "project", true),
        loadDir(path.join(f.uri.fsPath, ".codex", "skills"), "project", true),
      ]);
    const userSkillDirs = home
      ? [
          loadDir(path.join(home, ".evir", "skills"), "user", true),
          loadDir(path.join(home, ".agents", "skills"), "user", true),
          loadDir(path.join(home, ".claude", "skills"), "user", true),
          loadDir(path.join(home, ".codex", "skills"), "user", true),
        ]
      : [];
    const groups = await Promise.all([
      loadDir(this.builtinRoot, "builtin", false),
      ...workspaceSkillDirs,
      ...userSkillDirs,
    ]);
    const seen = new Set<string>();
    const merged: SkillRecord[] = [];
    // project / user skills override builtin ones with the same id.
    for (const group of [...groups].reverse()) {
      for (const record of group) {
        if (seen.has(record.manifest.id)) continue;
        seen.add(record.manifest.id);
        merged.push({
          ...record,
          enabled: enabled.size ? enabled.has(record.manifest.id) : record.source !== "builtin",
        });
      }
    }
    this.records = merged.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const ids = this.enabledIds();
    if (enabled) ids.add(id);
    else ids.delete(id);
    await this.context.globalState.update("evir.skills.enabled", [...ids]);
    await this.reload();
    for (const listener of this.listeners) listener();
  }

  /** Skills whose triggers match the user's message, as installed-skill records for routeSkill. */
  async route(userInput: string): Promise<SkillRecord[]> {
    const records = await this.list();
    const installed: InstalledSkill[] = records.map((r) => ({
      manifest: r.manifest,
      rootPath: "",
      builtIn: r.source === "builtin",
    }));
    const enabled = new Set(records.filter((r) => r.enabled).map((r) => r.manifest.id));
    const result = routeSkill(userInput, installed, enabled);
    return result.matchedSkills
      .map((s) => records.find((r) => r.manifest.id === s.manifest.id))
      .filter((r): r is SkillRecord => Boolean(r))
      .slice(0, MAX_MATCHED_SKILLS);
  }

  /** The matched skills as a system-instruction section (same shape as the desktop). */
  static instruction(records: SkillRecord[]): string | undefined {
    if (!records.length) return undefined;
    const parts = records.map((r) => `## ${r.manifest.name}\n\n${r.content}`);
    return [
      "# Skills",
      "The following skills apply to this request. Follow their guidance where relevant.",
      ...parts,
    ].join("\n\n");
  }
}

/** Load workspace `AGENTS.md` / `CLAUDE.md` project instructions (bounded at 6,000 chars). */
export async function loadWorkspaceProjectInstructions(): Promise<string | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file");
  const sections: string[] = [];
  for (const folder of folders) {
    for (const file of ["AGENTS.md", "CLAUDE.md"] as const) {
      try {
        const text = (await fs.readFile(path.join(folder.uri.fsPath, file), "utf8")).trim();
        if (text) sections.push(`## Workspace ${file}\n\n${text.slice(0, 6_000)}`);
      } catch {
        // Optional project instruction file not present.
      }
    }
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}
