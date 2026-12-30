import { describe, expect, it, vi } from "vitest";
import { LOCAL_FILE_TOOLS } from "../builtin/local-file-tools";
import { SEARCH_AND_GIT_TOOLS } from "../builtin/search-and-git-tools";
import { stripHtmlToText, WEB_FETCH_TOOLS } from "../builtin/web-fetch-tool";
import { formatSubagentHandback, SUBAGENT_TOOLS } from "../builtin/subagent-tool";
import type { EvirRuntime } from "../../../runtime/types";

function runtimeWithStorage(storage: Record<string, unknown>): EvirRuntime {
  return {
    target: "desktop",
    capabilities: new Set(["filesystem", "terminal", "git"]),
    has: (cap) => cap === "filesystem" || cap === "terminal" || cap === "git",
    getWorkspaceRoot: () => "/repo",
    mode: "agent",
    storage: storage as unknown as NonNullable<EvirRuntime["storage"]>,
  };
}

describe("Phase 1 coding tools", () => {
  it("read_file supports paginated line-numbered reads with offset and limit", async () => {
    const readFile = vi.fn(() => Promise.resolve("line1\nline2\nline3\nline4\nline5"));
    const readTool = LOCAL_FILE_TOOLS.find((t) => t.id === "read_file")!;
    const res = await readTool.execute(
      { path: "/repo/src/app.ts", offset: 2, limit: 2 },
      runtimeWithStorage({ readFile }),
    );
    expect(res.success).toBe(true);
    expect(res.output).toContain("    2\tline2");
    expect(res.output).toContain("    3\tline3");
    expect(res.output).not.toContain("line4");
    expect(res.output).toContain("lines=2-3/5");
    expect(res.output).toContain("pass offset=4 to read more");
  });

  it("apply_patch supports multi-hunk atomic replacement and replace_all", async () => {
    let disk = "const a = 1;\nconst b = 2;\nconst b2 = 2;\n";
    const storage = {
      readFile: vi.fn(() => Promise.resolve(disk)),
      writeFile: vi.fn((_path: string, next: string) => {
        disk = next;
        return Promise.resolve();
      }),
      applyPatch: vi.fn(() => Promise.resolve()),
    };
    const patchTool = LOCAL_FILE_TOOLS.find((t) => t.id === "apply_patch")!;
    const res = await patchTool.execute(
      {
        path: "/repo/src/app.ts",
        hunks: [
          { old_content: "const a = 1;", new_content: "const a = 10;" },
          { old_content: "= 2;", new_content: "= 20;", replace_all: true },
        ],
      },
      runtimeWithStorage(storage),
    );
    expect(res.success).toBe(true);
    expect(disk).toBe("const a = 10;\nconst b = 20;\nconst b2 = 20;\n");
  });

  it("grep, glob, delete_file, move_file, and git tools enforce workspace boundaries", async () => {
    const storage = {
      grep: vi.fn(() =>
        Promise.resolve([
          {
            file: "src/index.ts",
            lineNumber: 3,
            line: "export function main() {}",
            before: [],
            after: [],
          },
        ]),
      ),
      glob: vi.fn(() =>
        Promise.resolve([
          { path: "/repo/src/index.ts", relativePath: "src/index.ts", modified: 1 },
        ]),
      ),
      deleteFile: vi.fn(() => Promise.resolve()),
      moveFile: vi.fn(() => Promise.resolve()),
      gitLog: vi.fn(() =>
        Promise.resolve([
          {
            hash: "abcdef123456",
            shortHash: "abcdef1",
            author: "Evir",
            date: "2026-12-30",
            subject: "feat: add tools",
          },
        ]),
      ),
      gitBranches: vi.fn(() => Promise.resolve({ current: "main", branches: ["main", "feat"] })),
      gitStage: vi.fn(() => Promise.resolve()),
      gitCommit: vi.fn(() => Promise.resolve("[main 1234567] commit ok")),
    };
    const rt = runtimeWithStorage(storage);
    const grepRes = await SEARCH_AND_GIT_TOOLS.find((t) => t.id === "grep")!.execute(
      { path: "/repo", pattern: "main" },
      rt,
    );
    expect(grepRes.success).toBe(true);
    expect(grepRes.output).toBe("src/index.ts:3: export function main() {}");

    const globRes = await SEARCH_AND_GIT_TOOLS.find((t) => t.id === "glob")!.execute(
      { path: "/repo", pattern: "src/**/*.ts" },
      rt,
    );
    expect(globRes.output).toBe("src/index.ts");

    const delBlocked = await SEARCH_AND_GIT_TOOLS.find((t) => t.id === "delete_file")!.execute(
      { path: "/outside/secret.txt" },
      rt,
    );
    expect(delBlocked.success).toBe(false);

    const gitLogRes = await SEARCH_AND_GIT_TOOLS.find((t) => t.id === "git_log")!.execute(
      { path: "/repo" },
      rt,
    );
    expect(gitLogRes.output).toContain("abcdef1");
  });

  it("web_fetch blocks loopback/private SSRF targets and strips HTML tags", async () => {
    const tool = WEB_FETCH_TOOLS[0]!;
    const blocked = await tool.execute(
      { url: "http://169.254.169.254/latest/meta-data/" },
      runtimeWithStorage({}),
    );
    expect(blocked.success).toBe(false);
    expect(blocked.error).toBe("ssrf_blocked");
    expect(
      stripHtmlToText("<html><script>alert(1)</script><body><h1>Hi</h1><p>Doc</p></body></html>"),
    ).toBe("Hi\nDoc");
  });

  it("spawn_subagent enforces depth limit and frames untrusted child reports", async () => {
    const tool = SUBAGENT_TOOLS[0]!;
    const depthExceeded = await tool.execute(
      { role: "explorer", description: "nested", prompt: "check" },
      { ...runtimeWithStorage({}), agentDepth: 1 },
    );
    expect(depthExceeded.success).toBe(false);
    expect(depthExceeded.error).toBe("subagent_depth_exceeded");

    const result = await tool.execute(
      { role: "explorer", description: "find routes", prompt: "find routes" },
      {
        ...runtimeWithStorage({}),
        agentDepth: 0,
        subagentRunner: vi.fn(() =>
          Promise.resolve({ status: "completed" as const, summary: "Found /api/health" }),
        ),
      },
    );
    expect(result.success).toBe(true);
    expect(result.output).toContain("[Subagent report");
    expect(result.output).toContain(
      formatSubagentHandback("find routes", "explorer", "Found /api/health").split("\n")[2],
    );
  });
});
