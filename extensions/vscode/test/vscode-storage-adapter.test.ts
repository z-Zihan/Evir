import * as nodeFs from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const join = path.join.bind(path);

// In-memory vscode.fs double. Enough surface for VSCodeWorkspaceStorage: workspace.fs.{readFile,
// writeFile, readDirectory, stat, createDirectory, delete}, workspace.fs, Uri.joinPath/file,
// WorkspaceEdit/Range/Position, File Type flags. `applyEdit` behaves like the real one: it edits an
// in-memory document (left dirty), NOT the file on disk — so a patch that relies on it is caught.
const disk = new Map<string, Uint8Array>();
const dirtyDocuments = new Map<string, string>();
const dirs = new Set<string>();
let workspaceFolders: Array<{ uri: { fsPath: string }; name: string }> = [];
// Documents open in editor tabs (vscode.workspace.textDocuments). `activeTextEditor` is set to a
// different document in the tests, so the adapter must not rely on the active editor.
interface OpenDoc {
  uri: { fsPath: string; scheme: string };
  isDirty: boolean;
}
let openDocuments: OpenDoc[] = [];
let activeTextEditor: { document: OpenDoc } | undefined;
const FILE = 1,
  DIR = 2,
  SYMLINK = 64;

vi.mock("vscode", () => {
  const Uri = {
    file: (p: string) => ({ fsPath: p, scheme: "file", toString: () => `file://${p}` }),
    joinPath: (base: { fsPath: string }, ...parts: string[]) => ({
      fsPath: [base.fsPath, ...parts].join("/"),
      scheme: "file",
      toString() {
        return `file://${this.fsPath}`;
      },
    }),
  };
  const norm = (p: string): string => p.replace(/\/+/g, "/").replace(/\/$/, "");
  const fs = {
    readFile: (uri: { fsPath: string }): Promise<Uint8Array> => {
      const hit = disk.get(norm(uri.fsPath));
      if (!hit) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve(hit);
    },
    writeFile: (uri: { fsPath: string }, content: Uint8Array): Promise<void> => {
      const p = norm(uri.fsPath);
      disk.set(p, content);
      // Register every ancestor as a directory so readDirectory reports them with the Directory type.
      const parts = p.split("/");
      for (let i = 2; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join("/"));
      return Promise.resolve();
    },
    readDirectory: (uri: { fsPath: string }): Promise<[string, number][]> => {
      const base = norm(uri.fsPath);
      const names = new Set<string>();
      for (const key of disk.keys())
        if (key.startsWith(base + "/")) names.add(key.slice(base.length + 1).split("/")[0]!);
      for (const d of dirs)
        if (d.startsWith(base + "/")) names.add(d.slice(base.length + 1).split("/")[0]!);
      return Promise.resolve(
        [...names]
          .sort()
          .map((name): [string, number] => [name, dirs.has(`${base}/${name}`) ? DIR : FILE]),
      );
    },
    stat: (uri: {
      fsPath: string;
    }): Promise<{ type: number; size: number; mtime: number; ctime: number }> => {
      const p = norm(uri.fsPath);
      if (dirs.has(p)) return Promise.resolve({ type: DIR, size: 0, mtime: 1, ctime: 1 });
      const hit = disk.get(p);
      if (!hit) return Promise.reject(new Error("ENOENT"));
      return Promise.resolve({ type: FILE, size: hit.length, mtime: 2, ctime: 1 });
    },
    createDirectory: (uri: { fsPath: string }): Promise<void> => {
      dirs.add(norm(uri.fsPath));
      return Promise.resolve();
    },
    delete: (uri: { fsPath: string }): Promise<void> => {
      disk.delete(norm(uri.fsPath));
      return Promise.resolve();
    },
  };
  return {
    Uri,
    FileType: { File: FILE, Directory: DIR, SymbolicLink: SYMLINK },
    Position: class {
      constructor(
        public line: number,
        public character: number,
      ) {}
    },
    Range: class {
      constructor(
        public start: unknown,
        public end: unknown,
      ) {}
    },
    WorkspaceEdit: class {
      edits: Array<{ uri: { fsPath: string }; text: string }> = [];
      replace(uri: { fsPath: string }, _range: unknown, text: string) {
        this.edits.push({ uri, text });
      }
    },
    window: {
      get activeTextEditor() {
        return activeTextEditor;
      },
    },
    workspace: {
      fs,
      get workspaceFolders() {
        return workspaceFolders;
      },
      get textDocuments() {
        return openDocuments;
      },
      applyEdit: (edit: {
        edits: Array<{ uri: { fsPath: string }; text: string }>;
      }): Promise<boolean> => {
        for (const e of edit.edits) dirtyDocuments.set(norm(e.uri.fsPath), e.text);
        return Promise.resolve(true);
      },
    },
  };
});

const { VSCodeWorkspaceStorage } = await import("../src/vscode-storage-adapter");

const ROOT = "/ws/project";
const SNAP = "/global/snapshots";

function setFolders(...paths: string[]) {
  workspaceFolders = paths.map((p) => ({ uri: { fsPath: p }, name: p.split("/").pop()! }));
}

beforeEach(() => {
  disk.clear();
  dirtyDocuments.clear();
  dirs.clear();
  openDocuments = [];
  activeTextEditor = undefined;
  setFolders(ROOT);
  dirs.add(ROOT);
});
afterEach(() => vi.restoreAllMocks());

describe("VSCodeWorkspaceStorage", () => {
  it("reads and writes text files inside the workspace", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/a.txt`, "hello");
    expect(await storage.readFile(`${ROOT}/a.txt`)).toBe("hello");
  });

  it("refuses paths outside every authorized workspace root", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await expect(storage.readFile("/etc/passwd")).rejects.toThrow(
      /outside the authorized workspaces/,
    );
    await expect(storage.writeFile(`${ROOT}/../escape.txt`, "x")).rejects.toThrow(/outside/);
    setFolders();
    await expect(storage.readFile(`${ROOT}/a.txt`)).rejects.toThrow(/No workspace folder/);
  });

  it("applyPatch replaces the first occurrence and fails when old_content is absent", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/a.ts`, "const a = 1;\nconst a = 1;\n");
    await storage.applyPatch(`${ROOT}/a.ts`, "const a = 1;", "const a = 2;");
    expect(await storage.readFile(`${ROOT}/a.ts`)).toBe("const a = 2;\nconst a = 1;\n");
    await expect(storage.applyPatch(`${ROOT}/a.ts`, "nope", "x")).rejects.toThrow(
      /old_content not found/,
    );
    // `$&` and friends in newContent must be literal, not back-references.
    await storage.writeFile(`${ROOT}/b.ts`, "x");
    await storage.applyPatch(`${ROOT}/b.ts`, "x", "$& $1 $$");
    expect(await storage.readFile(`${ROOT}/b.ts`)).toBe("$& $1 $$");
  });

  it("applyPatch writes the patched bytes to disk, not only an in-memory (dirty) document", async () => {
    // Regression: the patch went through workspace.applyEdit, which never saves. The tool said
    // "patched" while `npm test` still read the old file (selftest 「Agent 修 bug」 flake).
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/inv.js`, "return inventory.items.length;\n");
    await storage.applyPatch(
      `${ROOT}/inv.js`,
      "inventory.items.length",
      "inventory.items.reduce((sum, item) => sum + item.qty, 0)",
    );
    expect(Buffer.from(disk.get(`${ROOT}/inv.js`)!).toString("utf8")).toBe(
      "return inventory.items.reduce((sum, item) => sum + item.qty, 0);\n",
    );
    expect(dirtyDocuments.size).toBe(0);
  });

  it("applyPatch keeps CRLF files intact and refuses an LF-only old_content instead of faking success", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/crlf.js`, "a {\r\n  b;\r\n}\r\n");
    await expect(storage.applyPatch(`${ROOT}/crlf.js`, "{\n  b;", "{\n  c;")).rejects.toThrow(
      /old_content not found/,
    );
    await storage.applyPatch(`${ROOT}/crlf.js`, "b;", "c;");
    expect(await storage.readFile(`${ROOT}/crlf.js`)).toBe("a {\r\n  c;\r\n}\r\n");
  });

  it("searchFiles matches names case-insensitively, skips VCS/build dirs, caps at depth 5 / 200", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/src/config.ts`, "");
    await storage.writeFile(`${ROOT}/src/deep/Config.test.ts`, "");
    await storage.writeFile(`${ROOT}/node_modules/pkg/config.js`, "");
    await storage.writeFile(`${ROOT}/a/b/c/d/e/f/g/config.deep.ts`, ""); // depth 7
    const hits = await storage.searchFiles(ROOT, "CONFIG");
    expect(hits).toContain(`${ROOT}/src/config.ts`);
    expect(hits).toContain(`${ROOT}/src/deep/Config.test.ts`);
    expect(hits.some((h: string) => h.includes("node_modules"))).toBe(false);
    expect(hits.some((h: string) => h.includes("config.deep"))).toBe(false);
  });

  it("gitStatus reports branch and porcelain entries; not a repo → is_repo false", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    const run = vi.spyOn(storage, "runCommand");
    run.mockResolvedValueOnce({
      stdout: "## main...origin/main\n M src/a.ts\n?? new.txt\n",
      stderr: "",
      exit_code: 0,
      success: true,
    });
    const status = await storage.gitStatus(ROOT);
    expect(status).toEqual({
      is_repo: true,
      branch: "main",
      entries: [
        { status: "M", file: "src/a.ts" },
        { status: "??", file: "new.txt" },
      ],
    });
    run.mockResolvedValueOnce({
      stdout: "",
      stderr: "fatal: not a git repository",
      exit_code: 128,
      success: false,
    });
    expect((await storage.gitStatus(ROOT)).is_repo).toBe(false);
  });

  it("snapshots restore the pre-change bytes and refuse when the file changed after sealing", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await storage.writeFile(`${ROOT}/a.ts`, "before");
    const snap = await storage.createSnapshot(`${ROOT}/a.ts`, "run-1");
    expect(snap.existed).toBe(true);
    expect(snap.original_hash).toHaveLength(64);

    await storage.writeFile(`${ROOT}/a.ts`, "after");
    await storage.sealSnapshot(snap.snapshot_id, "run-1", `${ROOT}/a.ts`);
    // Newer edits after sealing are refused.
    await storage.writeFile(`${ROOT}/a.ts`, "after, then user edited");
    await expect(
      storage.restoreSnapshot(snap.snapshot_id, "run-1", `${ROOT}/a.ts`),
    ).rejects.toThrow(/changed after the snapshot was sealed/);

    // Back at the sealed content: restore works.
    await storage.writeFile(`${ROOT}/a.ts`, "after");
    expect(await storage.restoreSnapshot(snap.snapshot_id, "run-1", `${ROOT}/a.ts`)).toBe(true);
    expect(await storage.readFile(`${ROOT}/a.ts`)).toBe("before");
  });

  it("a snapshot of a file that did not exist deletes it on restore", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    const snap = await storage.createSnapshot(`${ROOT}/new.ts`, "run-2");
    expect(snap.existed).toBe(false);
    await storage.writeFile(`${ROOT}/new.ts`, "created by the agent");
    await storage.sealSnapshot(snap.snapshot_id, "run-2", `${ROOT}/new.ts`);
    await storage.restoreSnapshot(snap.snapshot_id, "run-2", `${ROOT}/new.ts`);
    expect((await storage.fileStat(`${ROOT}/new.ts`)).exists).toBe(false);
  });

  it("rejects snapshot ids that are not component ids", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    await expect(storage.createSnapshot(`${ROOT}/a.ts`, "../evil")).rejects.toThrow(
      /Invalid snapshot run id/,
    );
    await expect(storage.restoreSnapshot("../x", "run-1", `${ROOT}/a.ts`)).rejects.toThrow(
      /Invalid snapshot id/,
    );
  });

  it("runCommand returns output + exit code and kills the tree on cancelActiveCommands", async () => {
    const storage = new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
    // runCommand spawns with cwd = the given path, which must exist on the real filesystem.
    const realRoot = await mkdtemp(join(tmpdir(), "evir-storage-"));
    setFolders(realRoot);
    try {
      const ok = await storage.runCommand(realRoot, "/bin/sh", ["-c", "echo out; echo err 1>&2"]);
      expect(ok).toMatchObject({ stdout: "out\n", stderr: "err\n", exit_code: 0, success: true });
      const fail = await storage.runCommand(realRoot, "/bin/sh", ["-c", "exit 3"]);
      expect(fail).toMatchObject({ exit_code: 3, success: false });
      // A long-running child is registered and cancelActiveCommands ends it.
      const long = storage.runCommand(realRoot, "/bin/sh", ["-c", "sleep 30"], 60_000);
      await new Promise((r) => setTimeout(r, 300));
      await storage.cancelActiveCommands();
      const result = await long;
      expect(result.success).toBe(false);
    } finally {
      await rm(realRoot, { recursive: true, force: true });
    }
  });
});

const openDoc = (fsPath: string, isDirty: boolean, scheme = "file"): OpenDoc => {
  const doc = { uri: { fsPath, scheme }, isDirty };
  openDocuments.push(doc);
  return doc;
};
const bytesOf = (p: string) => Buffer.from(disk.get(p) ?? new Uint8Array()).toString("utf8");
const UNSAVED = /src\/x\.ts has unsaved changes in the editor\. Save or revert them, then retry\./;

describe("VSCodeWorkspaceStorage with documents open in the editor", () => {
  const storage = () => new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
  const X = `${ROOT}/src/x.ts`;

  it("a dirty document: applyPatch and writeFile refuse and leave the disk untouched", async () => {
    disk.set(X, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(X, true);
    await expect(storage().applyPatch(X, "const a = 1;", "const a = 2;")).rejects.toThrow(UNSAVED);
    await expect(storage().writeFile(X, "replaced")).rejects.toThrow(UNSAVED);
    expect(bytesOf(X)).toBe("const a = 1;\n");
  });

  it("a dirty document in a non-active tab still counts", async () => {
    disk.set(X, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(X, true);
    activeTextEditor = { document: openDoc(`${ROOT}/other.ts`, false) };
    await expect(storage().applyPatch(X, "const a = 1;", "const a = 2;")).rejects.toThrow(UNSAVED);
    expect(bytesOf(X)).toBe("const a = 1;\n");
  });

  it("an open but clean document is written as before (the editor reloads from disk)", async () => {
    disk.set(X, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(X, false);
    await storage().applyPatch(X, "const a = 1;", "const a = 2;");
    expect(bytesOf(X)).toBe("const a = 2;\n");
    await storage().writeFile(X, "replaced");
    expect(bytesOf(X)).toBe("replaced");
  });

  it("a file that is not open, or other dirty documents, do not block the write", async () => {
    disk.set(X, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(`${ROOT}/src/y.ts`, true);
    openDoc(X, true, "untitled"); // an untitled buffer is not the file on disk
    await storage().applyPatch(X, "const a = 1;", "const a = 2;");
    expect(bytesOf(X)).toBe("const a = 2;\n");
  });

  it("after the user saves (document clean again), the same write succeeds", async () => {
    disk.set(X, Buffer.from("const a = 1;\n", "utf8"));
    const doc = openDoc(X, true);
    await expect(storage().writeFile(X, "agent")).rejects.toThrow(UNSAVED);
    doc.isDirty = false;
    await storage().writeFile(X, "agent");
    expect(bytesOf(X)).toBe("agent");
  });

  it("createSnapshot and restoreSnapshot refuse while the target is dirty", async () => {
    disk.set(X, Buffer.from("before", "utf8"));
    const s = storage();
    const snap = await s.createSnapshot(X, "run-d");
    await s.writeFile(X, "after");
    await s.sealSnapshot(snap.snapshot_id, "run-d", X);
    const doc = openDoc(X, true);
    await expect(s.restoreSnapshot(snap.snapshot_id, "run-d", X)).rejects.toThrow(UNSAVED);
    expect(bytesOf(X)).toBe("after");
    await expect(s.createSnapshot(X, "run-e")).rejects.toThrow(UNSAVED);
    doc.isDirty = false;
    expect(await s.restoreSnapshot(snap.snapshot_id, "run-d", X)).toBe(true);
    expect(bytesOf(X)).toBe("before");
  });
});

// The approved write call end to end through the shared tool bridge (LOCAL_FILE_TOOLS + ToolExecutor
// on this adapter): a bad or non-matching call must reach the model as an error, never as "patched".
const { createSharedToolRuntime } = await import("../src/shared-tools");
describe("shared apply_patch / write_file through the extension bridge", () => {
  const bridge = () =>
    createSharedToolRuntime({
      permission: "ask-each",
      snapshotsRoot: { fsPath: SNAP } as never,
      runId: "run-bridge",
    });
  const SOURCE = "export function totalUnits(inv) {\n  return inv.items.length;\n}\n";
  const onDisk = (p: string) => Buffer.from(disk.get(p) ?? new Uint8Array()).toString("utf8");
  const call = (name: string, args: Record<string, unknown>) => {
    const tool = bridge().tools.find((t) => t.name === name)!;
    return tool.execute(args, new AbortController().signal).then(
      (output) => ({ output, threw: false }),
      (error: unknown) => ({ output: String(error), threw: true }),
    );
  };

  it("a valid patch says patched and changes the bytes; write_file the same", async () => {
    disk.set(`${ROOT}/src/inventory.js`, Buffer.from(SOURCE, "utf8"));
    const patched = await call("apply_patch", {
      path: "src/inventory.js",
      old_content: "inv.items.length",
      new_content: "inv.items.reduce((s, i) => s + i.qty, 0)",
    });
    expect(patched.output).toMatch(/^patched /);
    expect(onDisk(`${ROOT}/src/inventory.js`)).toContain("reduce((s, i) => s + i.qty, 0)");
    const wrote = await call("write_file", { path: "src/inventory.js", content: SOURCE });
    expect(wrote.output).toMatch(/^wrote \d+ bytes/);
    expect(onDisk(`${ROOT}/src/inventory.js`)).toBe(SOURCE);
  });

  it.each([
    [
      "old_content absent from the file",
      { old_content: "items.size", new_content: "x" },
      /old_content not found/,
    ],
    ["a missing argument", { new_content: "x" }, /expected string|Required|invalid/i],
    [
      "an extra argument",
      { old_content: "items", new_content: "x", line: 2 },
      /unrecognized|line/i,
    ],
    [
      "a CRLF/LF mismatch",
      { old_content: "{\r\n  return", new_content: "{\n  return 0" },
      /old_content not found/,
    ],
  ])("%s: the model gets the error, the file is untouched", async (_label, extra, pattern) => {
    disk.set(`${ROOT}/src/inventory.js`, Buffer.from(SOURCE, "utf8"));
    const result = await call("apply_patch", { path: "src/inventory.js", ...extra });
    expect(result.output).not.toMatch(/^patched /);
    expect(result.output).toMatch(pattern);
    expect(onDisk(`${ROOT}/src/inventory.js`)).toBe(SOURCE);
  });

  it.each([
    ["apply_patch", { old_content: "inv.items.length", new_content: "0" }, /^patched /],
    ["write_file", { content: "replaced" }, /^wrote \d+ bytes/],
  ])(
    "%s on a file with unsaved editor changes: the model gets the error, not success",
    async (name, extra, success) => {
      const file = `${ROOT}/src/inventory.js`;
      disk.set(file, Buffer.from(SOURCE, "utf8"));
      const doc = openDoc(file, true);
      const shared = createSharedToolRuntime({
        permission: "ask-each",
        snapshotsRoot: { fsPath: SNAP } as never,
        runId: "run-dirty",
      });
      const tool = shared.tools.find((t) => t.name === name)!;
      const args = { path: "src/inventory.js", ...extra };
      const run = () =>
        tool.execute(args, new AbortController().signal).catch((e: unknown) => String(e));
      const refused = await run();
      expect(refused).not.toMatch(success);
      expect(refused).toMatch(/src\/inventory\.js has unsaved changes in the editor/);
      expect(onDisk(file)).toBe(SOURCE);
      // No snapshot was taken of the pre-save bytes, so a later restore cannot drop saved edits.
      expect(shared.runtime.agentRun?.snapshots).toHaveLength(0);
      // The user saves; the retry succeeds and reaches disk.
      doc.isDirty = false;
      expect(await run()).toMatch(success);
      expect(onDisk(file)).not.toBe(SOURCE);
    },
  );
});

// The same file named two ways must still be recognised as the dirty document. The adapter
// canonicalises both sides with fs.realpath (nearest existing ancestor for a new file) and folds
// case on darwin/win32. The in-memory disk is not on the real filesystem, so realpath is stubbed:
// `links` maps a symlinked directory to its target, `missing` paths report ENOENT.
describe("dirty-document check across different spellings of the same path", () => {
  const storage = () => new VSCodeWorkspaceStorage({ fsPath: SNAP } as never);
  const REAL = `${ROOT}/real`;
  const LINK = `${ROOT}/link`;
  const realPlatform = process.platform;
  const setPlatform = (value: NodeJS.Platform) =>
    Object.defineProperty(process, "platform", { value, configurable: true });
  const enoent = (p: string) => Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
  let failWith: Map<string, string>;

  beforeEach(() => {
    failWith = new Map();
    vi.spyOn(nodeFs.promises, "realpath").mockImplementation(((p: string) => {
      const code = failWith.get(p);
      if (code) return Promise.reject(Object.assign(new Error(code), { code }));
      // Case-insensitive lookup only matters for the darwin/win32 cases; the canonical result keeps
      // the spelling given, like Node's realpath on APFS (the adapter folds case itself).
      const resolved = p === LINK || p.startsWith(`${LINK}/`) ? REAL + p.slice(LINK.length) : p;
      const known = (q: string) =>
        q === "/" || dirs.has(q) || disk.has(q) || [...dirs].some((d) => d.startsWith(`${q}/`));
      return known(resolved) ? Promise.resolve(resolved) : Promise.reject(enoent(p));
    }) as never);
    dirs.add(REAL);
    dirs.add("/ws");
  });
  afterEach(() => setPlatform(realPlatform));

  it.each([
    ["darwin" as const, true],
    ["win32" as const, true],
    ["linux" as const, false],
  ])("letter case differs (%s): refused = %s", async (platform, refused) => {
    setPlatform(platform);
    disk.set(`${ROOT}/src/x.ts`, Buffer.from("orig", "utf8"));
    openDoc(`${ROOT}/src/x.ts`, true);
    const write = storage().writeFile(`${ROOT}/src/X.ts`, "agent");
    if (refused) {
      await expect(write).rejects.toThrow(/src\/X\.ts has unsaved changes in the editor/);
      expect(bytesOf(`${ROOT}/src/x.ts`)).toBe("orig");
    } else {
      // Case-sensitive filesystem: src/X.ts is a different file, the write goes ahead.
      await write;
      expect(bytesOf(`${ROOT}/src/X.ts`)).toBe("agent");
    }
  });

  it("the editor opened a differently-cased spelling (darwin): applyPatch refused", async () => {
    setPlatform("darwin");
    disk.set(`${ROOT}/src/x.ts`, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(`${ROOT}/SRC/x.ts`, true);
    await expect(storage().applyPatch(`${ROOT}/src/x.ts`, "1", "2")).rejects.toThrow(UNSAVED);
    expect(bytesOf(`${ROOT}/src/x.ts`)).toBe("const a = 1;\n");
  });

  it("the tool writes through a symlinked directory: writeFile, applyPatch, createSnapshot refused", async () => {
    setPlatform("linux"); // no case folding: only realpath can match these
    disk.set(`${REAL}/x.ts`, Buffer.from("const a = 1;\n", "utf8"));
    openDoc(`${REAL}/x.ts`, true);
    const s = storage();
    await expect(s.writeFile(`${LINK}/x.ts`, "agent")).rejects.toThrow(/link\/x\.ts has unsaved/);
    await expect(s.applyPatch(`${LINK}/x.ts`, "1", "2")).rejects.toThrow(/has unsaved/);
    await expect(s.createSnapshot(`${LINK}/x.ts`, "run-l")).rejects.toThrow(/has unsaved/);
    expect(bytesOf(`${REAL}/x.ts`)).toBe("const a = 1;\n");
  });

  it("the editor opened the file through the symlink; the tool uses the real path: refused", async () => {
    setPlatform("linux");
    disk.set(`${REAL}/x.ts`, Buffer.from("orig", "utf8"));
    openDoc(`${LINK}/x.ts`, true);
    await expect(storage().writeFile(`${REAL}/x.ts`, "agent")).rejects.toThrow(/has unsaved/);
    expect(bytesOf(`${REAL}/x.ts`)).toBe("orig");
  });

  it("a file that does not exist yet resolves through its nearest existing ancestor", async () => {
    setPlatform("linux");
    // A dirty document whose file is not on disk (e.g. deleted after opening), named via the link.
    openDoc(`${LINK}/new/deep.ts`, true);
    await expect(storage().writeFile(`${REAL}/new/deep.ts`, "agent")).rejects.toThrow(
      /has unsaved/,
    );
    expect(disk.has(`${REAL}/new/deep.ts`)).toBe(false);
  });

  it("clean or unopened files are written normally through any spelling", async () => {
    setPlatform("darwin");
    disk.set(`${REAL}/x.ts`, Buffer.from("orig", "utf8"));
    openDoc(`${REAL}/x.ts`, false);
    openDoc(`${REAL}/other.ts`, true);
    await storage().writeFile(`${LINK}/X.ts`, "agent");
    expect(bytesOf(`${LINK}/X.ts`)).toBe("agent");
    await storage().writeFile(`${REAL}/fresh.ts`, "new");
    expect(bytesOf(`${REAL}/fresh.ts`)).toBe("new");
  });

  it("realpath fails on the target: refuse with a clear error instead of skipping the check", async () => {
    setPlatform("linux");
    disk.set(`${REAL}/x.ts`, Buffer.from("orig", "utf8"));
    openDoc(`${REAL}/other.ts`, true);
    failWith.set(`${LINK}/x.ts`, "EACCES");
    await expect(storage().writeFile(`${LINK}/x.ts`, "agent")).rejects.toThrow(
      /Cannot check whether link\/x\.ts has unsaved changes in the editor \(EACCES\); refusing to write\./,
    );
    expect(bytesOf(`${REAL}/x.ts`)).toBe("orig");
  });

  it("realpath fails on a dirty document: refuse if it has the same name, ignore it otherwise", async () => {
    setPlatform("linux");
    disk.set(`${REAL}/x.ts`, Buffer.from("orig", "utf8"));
    openDoc(`${ROOT}/elsewhere/y.ts`, true);
    failWith.set(`${ROOT}/elsewhere/y.ts`, "ELOOP");
    await storage().writeFile(`${REAL}/x.ts`, "agent");
    expect(bytesOf(`${REAL}/x.ts`)).toBe("agent");

    openDoc(`${ROOT}/elsewhere/x.ts`, true);
    failWith.set(`${ROOT}/elsewhere/x.ts`, "ELOOP");
    await expect(storage().writeFile(`${REAL}/x.ts`, "again")).rejects.toThrow(
      /Cannot confirm that real\/x\.ts is not open with unsaved changes/,
    );
    expect(bytesOf(`${REAL}/x.ts`)).toBe("agent");
  });

  it("no dirty documents: realpath is not consulted at all", async () => {
    openDoc(`${REAL}/x.ts`, false);
    await storage().writeFile(`${REAL}/x.ts`, "agent");
    expect(nodeFs.promises.realpath).not.toHaveBeenCalled();
  });
});
