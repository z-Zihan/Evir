import { createReadStream } from "node:fs";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveWorkspace } from "../src/workspace-boundary";
import { createWorkspaceTools } from "../src/workspace-tools";

// Keep real filesystem reads, including Node's inclusive end offset and automatic close.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) };
});

const limit = 256 * 1024;
let root: string;

beforeEach(async () => {
  vi.mocked(createReadStream).mockClear();
  root = await resolveWorkspace(await mkdtemp(path.join(tmpdir(), "evir-cli-read-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function read(signal = new AbortController().signal) {
  const tool = createWorkspaceTools(root).find((candidate) => candidate.name === "read_file");
  if (!tool) throw new Error("Missing read_file");
  return tool.execute({ path: "input" }, signal);
}

describe("CLI read_file", () => {
  it("preserves UTF-8 across chunks at exactly the byte limit", async () => {
    const text = "a".repeat(65535) + "你" + "b".repeat(limit - 65538);
    await writeFile(path.join(root, "input"), text);
    await expect(read()).resolves.toBe(text);
  });

  it("returns an empty string for an empty file", async () => {
    await writeFile(path.join(root, "input"), "");
    await expect(read()).resolves.toBe("");
  });

  it.each([limit + 1, limit * 8])(
    "rejects %i bytes after reading just the first excess byte",
    async (size) => {
      await writeFile(path.join(root, "input"), Buffer.alloc(size));
      await expect(read()).rejects.toThrow(`File exceeds ${limit} bytes`);
      const result = vi.mocked(createReadStream).mock.results[0];
      if (result?.type !== "return") throw new Error("Expected a bounded file stream");
      const stream = result.value;
      await finished(stream, { cleanup: true });
      expect(stream.bytesRead).toBe(limit + 1);
      expect(stream.closed).toBe(true);
      expect(await readdir(root)).toEqual(["input"]);
    },
  );

  it("honours cancellation before a read", async () => {
    await writeFile(path.join(root, "input"), "text");
    await expect(read(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(createReadStream).not.toHaveBeenCalled();
  });

  it("refuses a link outside the workspace before opening it", async () => {
    await symlink(path.dirname(root), path.join(root, "input"), "junction");
    await expect(read()).rejects.toThrow("symbolic link");
    expect(createReadStream).not.toHaveBeenCalled();
  });
});
