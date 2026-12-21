import * as nodeFs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalPath, containingRoot, errorCode, foldCase } from "../src/storage-paths";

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

describe("canonicalPath", () => {
  // `existing` lists paths that realpath resolves; `links` rewrites a prefix like a symlink.
  const stubRealpath = (existing: string[], links: Record<string, string> = {}, error = "") =>
    vi.spyOn(nodeFs.promises, "realpath").mockImplementation(((p: string) => {
      if (error) return Promise.reject(fail(error));
      let resolved = p;
      for (const [from, to] of Object.entries(links))
        if (p === from || p.startsWith(`${from}/`)) resolved = to + p.slice(from.length);
      return existing.includes(resolved)
        ? Promise.resolve(resolved)
        : Promise.reject(fail("ENOENT"));
    }) as never);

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
});
