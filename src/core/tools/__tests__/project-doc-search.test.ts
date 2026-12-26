import { describe, expect, it, vi } from "vitest";
import type { EvirRuntime } from "../../../runtime/types";
import { LOCAL_FILE_TOOLS } from "../builtin/local-file-tools";

const root = "/tmp/project";
const args = { path: root, pattern: "alpha" };
const paths = Array.from({ length: 200 }, (_, index) => `${root}/${index}.md`);

function searchDocs(
  storage: Pick<NonNullable<EvirRuntime["storage"]>, "readFile" | "searchFiles">,
  signal?: AbortSignal,
) {
  const tool = LOCAL_FILE_TOOLS.find(({ id }) => id === "search_docs");
  if (!tool) throw new Error("Missing search_docs tool");
  const runtime: EvirRuntime = {
    target: "desktop",
    capabilities: new Set(["filesystem"]),
    has: (capability) => capability === "filesystem",
    getWorkspaceRoot: () => root,
    storage: storage as NonNullable<EvirRuntime["storage"]>,
  };
  return tool.execute(args, runtime, signal);
}

describe("project document search bounds", () => {
  it("stops issuing file reads as soon as the first 80 matches are found", async () => {
    const readFile = vi.fn(() => Promise.resolve("alpha\n".repeat(81)));
    const result = await searchDocs({ searchFiles: () => Promise.resolve(paths), readFile });
    expect(result.output.split("\n")).toHaveLength(80);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("keeps line numbers and match order across CRLF, empty lines and a final line", async () => {
    const readFile = vi.fn((path: string) =>
      Promise.resolve(path === paths[0] ? "\n\r\n Alpha \r\n" : "none\nalpha"),
    );
    const result = await searchDocs({
      searchFiles: () => Promise.resolve(paths.slice(0, 2)),
      readFile,
    });
    expect(result.output).toBe(`${paths[0]}:3: Alpha\n${paths[1]}:2: alpha`);
  });

  it("counts only documents against the 200-file limit", async () => {
    const candidates = [`${root}/app.ts`, ...paths, `${root}/extra.md`];
    const readFile = vi.fn(() => Promise.resolve("none"));
    await searchDocs({ searchFiles: () => Promise.resolve(candidates), readFile });
    expect(readFile).toHaveBeenCalledTimes(200);
    expect(readFile).toHaveBeenLastCalledWith(paths.at(-1), { runId: null });
  });

  it.each(["before search", "during search", "during read"])(
    "stops further I/O when cancelled %s",
    async (stage) => {
      const controller = new AbortController();
      if (stage === "before search") controller.abort();
      const searchFiles = vi.fn(() => {
        if (stage === "during search") controller.abort();
        return Promise.resolve(paths);
      });
      const readFile = vi.fn(() => {
        if (stage === "during read") controller.abort();
        return Promise.resolve("alpha");
      });
      const result = await searchDocs({ searchFiles, readFile }, controller.signal);
      expect(result).toMatchObject({ success: false, error: "aborted" });
      expect(searchFiles).toHaveBeenCalledTimes(stage === "before search" ? 0 : 1);
      expect(readFile).toHaveBeenCalledTimes(stage === "during read" ? 1 : 0);
    },
  );
});
