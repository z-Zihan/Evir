import type { ToolDefinition } from "../providers/tool-registry";
import type { InstalledSkill } from "../skills/types";
import type { PluginAgentSpec } from "./types";

export interface ProgressiveSkillSource {
  id: string;
  name: string;
  description: string;
  pluginId?: string;
  cachePath?: string;
  skillDirRel?: string;
  assets?: string[];
  content: string;
}

export interface ProgressiveExtensionRegistryPort {
  listSkills(): ProgressiveSkillSource[];
  readSkillAsset(skill: ProgressiveSkillSource, relPath: string): Promise<string>;
  listAgents(): PluginAgentSpec[];
}

/**
 * Progressive Disclosure (Claude Code & Codex Agent Skills 1:1):
 * Inject ONLY a compact index (`name`, `id`, `description`, optional asset
 * count) into the system prompt instead of eagerly dumping every full SKILL.md
 * body. The model invokes the `load_skill` tool on demand to pull full
 * instructions and `skill_read_asset` to read bundled `scripts/` / `references/`
 * / `assets/`.
 */
export function buildProgressiveSkillIndex(
  skills: readonly ProgressiveSkillSource[],
  maxChars = 6_000,
): string {
  if (skills.length === 0) return "";
  const lines = [
    "<available_skills>",
    "Use the `load_skill` tool with a skill's `id` when a task matches its description. Do not guess skill instructions before loading them.",
  ];
  let used = lines.join("\n").length;
  for (const skill of skills) {
    const assetNote =
      skill.assets && skill.assets.length > 0
        ? ` [assets: ${skill.assets.slice(0, 6).join(", ")}]`
        : "";
    const entry = `- ${skill.id} (${skill.name}): ${skill.description}${assetNote}`;
    if (used + entry.length + 1 > maxChars) break;
    lines.push(entry);
    used += entry.length + 1;
  }
  lines.push("</available_skills>");
  return lines.join("\n");
}

export function formatSkillsForProgressivePrompt(skills: readonly InstalledSkill[]): string {
  const sources: ProgressiveSkillSource[] = skills.map((s) => ({
    id: s.manifest.id,
    name: s.manifest.name,
    description: s.manifest.description,
    ...(s.pluginId ? { pluginId: s.pluginId } : {}),
    content: "",
  }));
  return buildProgressiveSkillIndex(sources);
}

/**
 * Build the `load_skill` + `skill_read_asset` tools that enable true
 * progressive skill disclosure and auxiliary file access on Desktop & Web.
 */
export function createProgressiveSkillTools(
  resolveRegistry: () => ProgressiveExtensionRegistryPort | undefined,
): ToolDefinition[] {
  return [
    {
      id: "load_skill",
      name: "load_skill",
      description:
        "Load the full Markdown instructions for an available skill by id (or plugin:skill) on demand (progressive disclosure).",
      riskLevel: "L0",
      source: "evir-local",
      schema: {
        type: "object",
        properties: {
          skill_id: {
            type: "string",
            description:
              "Skill identifier from <available_skills> (e.g. 'code-review' or 'my-plugin:audit')",
          },
        },
        required: ["skill_id"],
      },
      execute: (args) => {
        const skillId = typeof args.skill_id === "string" ? args.skill_id.trim() : "";
        if (!skillId) {
          return Promise.resolve({
            success: false,
            output: "skill_id is required",
            error: "invalid_arguments",
          });
        }
        const registry = resolveRegistry();
        if (!registry) {
          return Promise.resolve({
            success: false,
            output: "Skill registry unavailable",
            error: "unavailable",
          });
        }
        const match = registry
          .listSkills()
          .find(
            (s) =>
              s.id === skillId ||
              s.id.endsWith(`--${skillId}`) ||
              s.name.toLowerCase() === skillId.toLowerCase(),
          );
        if (!match) {
          return Promise.resolve({
            success: false,
            output: `Skill not found: ${skillId}`,
            error: "skill_not_found",
          });
        }
        const assetList =
          match.assets && match.assets.length > 0
            ? `\n\n[Available skill assets via skill_read_asset: ${match.assets.join(", ")}]`
            : "";
        return Promise.resolve({
          success: true,
          output: `<skill id="${match.id}" name="${match.name}">\n${match.content}${assetList}\n</skill>`,
        });
      },
    },
    {
      id: "skill_read_asset",
      name: "skill_read_asset",
      description:
        "Read a bundled reference, template, or script file from a plugin/Agent Skill directory (e.g. 'references/guide.md').",
      riskLevel: "L1",
      source: "evir-local",
      schema: {
        type: "object",
        properties: {
          skill_id: { type: "string", description: "Skill identifier" },
          asset_path: {
            type: "string",
            description:
              "Relative path inside the skill directory (e.g. 'references/checklist.md')",
          },
        },
        required: ["skill_id", "asset_path"],
      },
      execute: async (args) => {
        const skillId = typeof args.skill_id === "string" ? args.skill_id.trim() : "";
        const assetPath = typeof args.asset_path === "string" ? args.asset_path.trim() : "";
        if (!skillId || !assetPath) {
          return {
            success: false,
            output: "skill_id and asset_path are required",
            error: "invalid_arguments",
          };
        }
        const registry = resolveRegistry();
        if (!registry) {
          return { success: false, output: "Skill registry unavailable", error: "unavailable" };
        }
        const match = registry
          .listSkills()
          .find((s) => s.id === skillId || s.id.endsWith(`--${skillId}`));
        if (!match) {
          return {
            success: false,
            output: `Skill not found: ${skillId}`,
            error: "skill_not_found",
          };
        }
        try {
          const content = await registry.readSkillAsset(match, assetPath);
          return { success: true, output: content };
        } catch (error) {
          return {
            success: false,
            output: error instanceof Error ? error.message : "Failed to read skill asset",
            error: "tool_error",
          };
        }
      },
    },
  ];
}

let ambientProgressiveRegistry: (() => ProgressiveExtensionRegistryPort | undefined) | undefined;

export function registerProgressiveExtensionRegistry(
  provider: () => ProgressiveExtensionRegistryPort | undefined,
): void {
  ambientProgressiveRegistry = provider;
}

export function resolveProgressiveExtensionRegistry():
  ProgressiveExtensionRegistryPort | undefined {
  return ambientProgressiveRegistry?.();
}

export const PROGRESSIVE_SKILL_TOOLS: ToolDefinition[] = createProgressiveSkillTools(
  resolveProgressiveExtensionRegistry,
);
