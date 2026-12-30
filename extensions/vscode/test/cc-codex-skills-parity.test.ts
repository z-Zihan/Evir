import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({
  workspace: {
    workspaceFolders: [] as Array<{ uri: { scheme: string; fsPath: string } }>,
  },
}));

import * as vscode from "vscode";
import { loadWorkspaceProjectInstructions, SkillStore } from "../src/skills";

const tempDirs: string[] = [];

async function makeDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  (
    vscode.workspace as unknown as {
      workspaceFolders: Array<{ uri: { scheme: string; fsPath: string } }>;
    }
  ).workspaceFolders = [];
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("VS Code Cross-Host CC/Codex Skills & AGENTS.md Parity", () => {
  it("auto-discovers .agents/skills and .claude/skills plus AGENTS.md instructions", async () => {
    const workspace = await makeDir("evir-vscode-ws-");
    const builtin = await makeDir("evir-vscode-builtin-");
    await fs.mkdir(path.join(workspace, ".agents", "skills", "security-check"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspace, ".agents", "skills", "security-check", "SKILL.md"),
      "---\nname: Security Check\ndescription: Audit auth boundaries\n---\nVerify tokens.",
    );
    await fs.mkdir(path.join(workspace, ".claude", "skills", "release-notes"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(workspace, ".claude", "skills", "release-notes", "SKILL.md"),
      "---\nname: Release Notes\ndescription: Draft changelog\n---\nSummarize commits.",
    );
    await fs.writeFile(path.join(workspace, "AGENTS.md"), "Always run pnpm check.");

    (
      vscode.workspace as unknown as {
        workspaceFolders: Array<{ uri: { scheme: string; fsPath: string } }>;
      }
    ).workspaceFolders = [{ uri: { scheme: "file", fsPath: workspace } }];

    const fakeContext = {
      globalState: {
        get: () => [] as string[],
        update: () => Promise.resolve(undefined),
      },
    } as never;

    const store = new SkillStore(fakeContext, builtin);
    const skills = await store.list();
    expect(
      skills
        .filter((s) => s.source === "project")
        .map((s) => s.manifest.id)
        .sort(),
    ).toEqual(["release-notes", "security-check"]);

    const instructions = await loadWorkspaceProjectInstructions();
    expect(instructions).toContain("Always run pnpm check.");
  });
});
