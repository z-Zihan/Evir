import * as nodeFs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authorizedRealPath,
  canonicalPath,
  containingRoot,
  errorCode,
  foldCase,
} from "../src/storage-paths";

const realPlatform = process.platform;
const setPlatform = (value: NodeJS.Platform) =>
  Object.defineProperty(process, "platform", { value, configurable: true });
const fail = (code: string) => Object.assign(new Error(`${code}: stub`), { code });

afterEach(() => {
  setPlatform(realPlatform);
  vi.restoreAllMocks();
});

describe("foldCase", () => {
  it.each([
    ["darwin" as const, "/ws/src/x.ts"],
    ["win32" as const, "/ws/src/x.ts"],
    ["linux" as const, "/WS/Src/X.ts"],
  ])("%s → %s", (platform, expected) => {
    setPlatform(platform);
    expect(foldCase("/WS/Src/X.ts")).toBe(expected);
  });
});

describe("errorCode", () => {
  it("prefers an errno code, then the message, then the string form", () => {
    expect(errorCode(fail("EACCES"))).toBe("EACCES");
    expect(errorCode(new Error("boom"))).toBe("boom");
    expect(errorCode("plain")).toBe("plain");
    expect(errorCode(undefined)).toBe("undefined");
  });
});

describe("containingRoot", () => {
  it("returns the resolved root that is the path itself or an ancestor; never a prefix sibling", () => {
    const roots = ["/ws/a/", "/ws/b"];
    expect(containingRoot("/ws/a", roots)).toBe("/ws/a");
    expect(containingRoot("/ws/b/src/x.ts", roots)).toBe("/ws/b");
    expect(containingRoot("/ws/bb/x.ts", roots)).toBeUndefined();
    expect(containingRoot("/elsewhere", [])).toBeUndefined();
  });
});

describe("path resolution", () => {
  beforeEach(() => {
    vi.spyOn(nodeFs.promises, "lstat").mockRejectedValue(fail("ENOENT"));
  });
  // `existing` lists paths that realpath resolves; `links` rewrites a prefix like a symlink.
  const stubRealpath = (existing: string[], links: Record<string, string> = {}, error = "") =>
    vi.spyOn(nodeFs.promises, "realpath").mockImplementation((input) => {
      if (error) return Promise.reject(fail(error));
      const p = String(input);
      let resolved = p;
      for (const [from, to] of Object.entries(links)) {
        if (p === from || p.startsWith(`${from}/`)) {
          resolved = to + p.slice(from.length);
          break;
        }
      }
      if (!existing.includes(resolved)) return Promise.reject(fail("ENOENT"));
      return Promise.resolve(resolved);
    });

  it("resolves an existing path through a symlink and folds case on darwin", async () => {
    setPlatform("darwin");
    stubRealpath(["/ws/Real/x.ts"], { "/ws/link": "/ws/Real" });
    expect(await canonicalPath("/ws/link/x.ts")).toBe("/ws/real/x.ts");
  });

  it("a missing file resolves through its nearest existing ancestor plus the missing tail", async () => {
    setPlatform("linux");
    stubRealpath(["/", "/ws", "/ws/Real"], { "/ws/link": "/ws/Real" });
    expect(await canonicalPath("/ws/link/new/deep.ts")).toBe("/ws/Real/new/deep.ts");
  });

  it("errors other than ENOENT propagate instead of being skipped", async () => {
    stubRealpath([], {}, "EACCES");
    await expect(canonicalPath("/ws/x.ts")).rejects.toMatchObject({ code: "EACCES" });
  });

  it("ENOENT all the way to the filesystem root propagates", async () => {
    stubRealpath([]);
    await expect(canonicalPath("/ws/x.ts")).rejects.toMatchObject({ code: "ENOENT" });
  });

  describe("authorizedRealPath", () => {
    const authorize = (p: string) => authorizedRealPath(p, ["/ws"]);

    it("refuses an existing file link to a prefix sibling", async () => {
      stubRealpath(["/ws", "/ws-other/x.ts"], { "/ws/file-link": "/ws-other/x.ts" });
      await expect(authorize("/ws/file-link")).rejects.toThrow(
        "Path is outside the authorized workspaces: /ws/file-link",
      );
    });

    it("checks a missing path against the real, nearest existing parent", async () => {
      stubRealpath(["/ws", "/outside", "/ws/Real"], {
        "/ws/escape": "/outside",
        "/ws/inside": "/ws/Real",
      });
      await expect(authorize("/ws/escape/sub/new.ts")).rejects.toThrow(
        /outside the authorized workspaces/,
      );
      expect(await authorize("/ws/inside/sub/new.ts")).toBe("/ws/Real/sub/new.ts");
    });

    it("accepts a symlinked workspace root and an internal file link, preserving case", async () => {
      stubRealpath(["/Real", "/Real/File.ts"], {
        "/ws/link": "/Real/File.ts",
        "/ws": "/Real",
      });
      expect(await authorize("/ws")).toBe("/Real");
      expect(await authorize("/ws/link")).toBe("/Real/File.ts");
      expect(await authorize("/ws/new.ts")).toBe("/Real/new.ts");
    });

    it("allows a link into a second open workspace", async () => {
      stubRealpath(["/ws", "/other"], { "/ws/link": "/other" });
      expect(await authorizedRealPath("/ws/link/x", ["/ws", "/other"])).toBe("/other/x");
    });

    it.each(["EACCES", "ELOOP"])("fails closed on %s", async (code) => {
      stubRealpath([], {}, code);
      await expect(authorize("/ws/x")).rejects.toThrow(
        `Cannot verify workspace boundary for /ws/x (${code}); refusing access.`,
      );
    });

    it("requires the workspace root itself to resolve", async () => {
      stubRealpath(["/", "/ws/x"]);
      await expect(authorize("/ws/x")).rejects.toThrow(/Cannot verify workspace boundary.*ENOENT/);
    });

    it("does not mistake a dangling symlink for a missing leaf", async () => {
      stubRealpath(["/ws"]);
      vi.mocked(nodeFs.promises.lstat).mockResolvedValueOnce({
        isSymbolicLink: () => true,
      } as nodeFs.Stats);
      await expect(authorize("/ws/dangling")).rejects.toThrow(/unresolved symbolic link/);
    });

    it.each(["darwin", "win32"] as const)(
      "checks directory identity before folding case on %s",
      async (platform) => {
        setPlatform(platform);
        stubRealpath(["/ws", "/WS/x"]);
        const stat = vi
          .spyOn(nodeFs.promises, "stat")
          .mockResolvedValue({ dev: 1n, ino: 2n } as nodeFs.BigIntStats);
        expect(await authorize("/WS/x")).toBe("/WS/x");
        stat.mockResolvedValueOnce({ dev: 1n, ino: 3n } as nodeFs.BigIntStats);
        await expect(authorize("/WS/x")).rejects.toThrow(/outside the authorized workspaces/);
      },
    );
  });
});
