import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCliExtensionSystemSupplement,
  discoverWorkspaceExtensions,
  expandCommandTemplate,
  resolveCliSlashPrompt,
} from "../src/workspace-extensions";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("CLI Cross-Host CC/Codex/Agent Skills Workspace Discovery", () => {
  it("discovers AGENTS.md, .agents/skills, .claude/skills, .claude/commands, and .codex/agents", async () => {
    const workspace = await makeTempDir("evir-cli-ws-");
    const emptyHome = await makeTempDir("evir-cli-home-");

    await fs.writeFile(path.join(workspace, "AGENTS.md"), "# Rules\nAlways run pnpm check.");
    await fs.mkdir(path.join(workspace, ".agents", "skills", "lint-audit"), { recursive: true });
    await fs.writeFile(
      path.join(workspace, ".agents", "skills", "lint-audit", "SKILL.md"),
      "---\nname: Lint Audit\ndescription: Audit workspace linting\n---\nInspect eslint rules.",
    );
    await fs.mkdir(path.join(workspace, ".claude", "commands"), { recursive: true });
    await fs.writeFile(
      path.join(workspace, ".claude", "commands", "triage.md"),
      "---\ndescription: Triage an area\n---\nTriage $1 in ${CLAUDE_PLUGIN_ROOT} with $ARGUMENTS",
    );
    await fs.mkdir(path.join(workspace, ".codex", "agents"), { recursive: true });
    await fs.writeFile(
      path.join(workspace, ".codex", "agents", "reviewer.md"),
      "---\nname: Security Reviewer\ndescription: Checks auth flows\n---\nFocus on auth.",
    );

    const discovered = await discoverWorkspaceExtensions(workspace, emptyHome);
    expect(discovered.agentsMd).toContain("Always run pnpm check.");
    expect(discovered.skills.map((s) => s.id)).toEqual(["lint-audit"]);
    expect(discovered.commands.map((c) => c.id)).toEqual(["triage"]);
    expect(discovered.agents.map((a) => a.name)).toEqual(["Security Reviewer"]);

    const expandedCmd = resolveCliSlashPrompt("/triage src/auth", discovered);
    expect(expandedCmd.expandedFrom).toBe("command:triage");
    expect(expandedCmd.prompt).toBe(`Triage src/auth in ${workspace} with src/auth`);

    const expandedSkill = resolveCliSlashPrompt("/lint-audit packages/cli", discovered);
    expect(expandedSkill.expandedFrom).toBe("skill:lint-audit");
    expect(expandedSkill.prompt).toContain("Inspect eslint rules.");
    expect(expandedSkill.prompt).toContain("packages/cli");

    const supplement = buildCliExtensionSystemSupplement(discovered);
    expect(supplement).toContain("## Workspace AGENTS.md");
    expect(supplement).toContain("lint-audit");
    expect(supplement).toContain("Security Reviewer");

    expect(expandCommandTemplate("Run $1 and $2 ($ARGUMENTS)", "a b", "/root")).toBe(
      "Run a and b (a b)",
    );
  });
});
