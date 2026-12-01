import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// In-memory vscode.fs / workspace-state double: enough for ChangeTracker, which only
// touches fs.{createDirectory,writeFile,readFile,delete}, Uri helpers, window messages.
const files = new Map<string, Uint8Array>();
const messages: string[] = [];

vi.mock("vscode", () => {
  const Uri = {
    file: (p: string) => ({ toString: () => `file://${p}`, fsPath: p }),
    joinPath: (base: { toString(): string }, ...parts: string[]) => ({
      toString: () => `${base.toString()}/${parts.join("/")}`,
      fsPath: `${base.toString()}/${parts.join("/")}`,
    }),
    parse: (s: string) => ({ toString: () => s, fsPath: s.replace(/^file:\/\//, "") }),
  };
  return {
    Uri,
    workspace: {
      fs: {
        createDirectory: () => Promise.resolve(),
        writeFile: (uri: { toString(): string }, content: Uint8Array) => {
          files.set(uri.toString(), content);
          return Promise.resolve();
        },
        readFile: (uri: { toString(): string }) => {
          const hit = files.get(uri.toString());
          return hit ? Promise.resolve(hit) : Promise.reject(new Error("missing"));
        },
        delete: (uri: { toString(): string }) => {
          files.delete(uri.toString());
          return Promise.resolve();
        },
      },
      asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
    },
    window: {
      showInformationMessage: (text: string) => {
        messages.push(`info:${text}`);
        return Promise.resolve(undefined);
      },
      showErrorMessage: (text: string) => {
        messages.push(`error:${text}`);
        return Promise.resolve(undefined);
      },
      showWarningMessage: () => Promise.resolve(undefined),
    },
    commands: { executeCommand: () => Promise.resolve(undefined) },
  };
});

const { ChangeTracker } = await import("../src/change-tracker");

const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

function contextFor(storageUri: string) {
  const values = new Map<string, unknown>();
  return {
    globalStorageUri: { toString: () => "file:///global" },
    storageUri: { toString: () => storageUri },
    extensionPath: "/ext",
    workspaceState: {
      get: <T>(key: string) => values.get(key) as T | undefined,
      update: (key: string, value: unknown) => {
        if (value === undefined) values.delete(key);
        else values.set(key, value);
        return Promise.resolve();
      },
    },
  } as unknown as import("vscode").ExtensionContext;
}

const ORIGINAL_A = new TextEncoder().encode("const a = 1;\n");
const EDITED_A = new TextEncoder().encode("const a = 2;\n");
const ORIGINAL_B = new TextEncoder().encode("function b() {}\n");
const EDITED_B = new TextEncoder().encode("function b() { return 1; }\n");

describe("ChangeTracker", () => {
  beforeEach(() => {
    files.clear();
    messages.length = 0;
  });
  afterEach(() => vi.restoreAllMocks());

  it("keeps one snapshot per workspace so workspaces never overwrite each other's rollback (P0-3)", async () => {
    const trackerA = new ChangeTracker(contextFor("file:///ws-a"));
    const trackerB = new ChangeTracker(contextFor("file:///ws-b"));
    const fileA = { toString: () => "file:///ws-a/src/a.ts", fsPath: "/ws-a/src/a.ts" };
    const fileB = { toString: () => "file:///ws-b/src/b.ts", fsPath: "/ws-b/src/b.ts" };

    await trackerA.record(fileA as never, ORIGINAL_A, true, EDITED_A);
    await trackerB.record(fileB as never, ORIGINAL_B, true, EDITED_B);

    files.set("file:///ws-a/src/a.ts", EDITED_A); // current on-disk content after the edit
    await trackerA.revert();

    expect(new TextDecoder().decode(files.get("file:///ws-a/src/a.ts"))).toBe("const a = 1;\n");
    expect(files.get("file:///ws-b/src/b.ts")).toBeUndefined(); // untouched
  });

  it("refuses to restore a snapshot that does not match the recorded before-hash", async () => {
    const tracker = new ChangeTracker(contextFor("file:///ws-a"));
    const file = { toString: () => "file:///ws-a/src/a.ts", fsPath: "/ws-a/src/a.ts" };
    await tracker.record(file as never, ORIGINAL_A, true, EDITED_A);
    files.set("file:///ws-a/src/a.ts", EDITED_A);
    // Someone replaced the snapshot (e.g. another workspace's content in the old shared file).
    for (const key of [...files.keys()]) if (key.endsWith(".before")) files.set(key, ORIGINAL_B);

    await tracker.revert();

    expect(new TextDecoder().decode(files.get("file:///ws-a/src/a.ts"))).toBe("const a = 2;\n");
    expect(messages.some((m) => m.startsWith("error:") && /does not match/.test(m))).toBe(true);
  });

  it("refuses to restore when the snapshot file is gone", async () => {
    const tracker = new ChangeTracker(contextFor("file:///ws-a"));
    const file = { toString: () => "file:///ws-a/src/a.ts", fsPath: "/ws-a/src/a.ts" };
    await tracker.record(file as never, ORIGINAL_A, true, EDITED_A);
    files.set("file:///ws-a/src/a.ts", EDITED_A);
    for (const key of [...files.keys()]) if (key.endsWith(".before")) files.delete(key);

    await tracker.revert();

    expect(new TextDecoder().decode(files.get("file:///ws-a/src/a.ts"))).toBe("const a = 2;\n");
    expect(messages.some((m) => m.startsWith("error:") && /missing/.test(m))).toBe(true);
  });

  it("refuses to restore a legacy record that has no verified snapshot", async () => {
    const context = contextFor("file:///ws-a");
    const tracker = new ChangeTracker(context);
    const file = { toString: () => "file:///ws-a/src/a.ts", fsPath: "/ws-a/src/a.ts" };
    await tracker.record(file as never, ORIGINAL_A, true, EDITED_A);
    files.set("file:///ws-a/src/a.ts", EDITED_A);
    // Simulate a record written by the previous version: shared snapshot path, no beforeHash.
    const stored = context.workspaceState.get<{ target: string; afterHash: string }>(
      "evir.workspace.lastChange",
    );
    const legacy = {
      target: stored!.target,
      snapshot: "file:///global/last-change-before.txt",
      existed: true,
      afterHash: stored!.afterHash,
    };
    files.set(legacy.snapshot, ORIGINAL_B); // another workspace's content in the old shared file
    await context.workspaceState.update("evir.workspace.lastChange", legacy);

    await tracker.revert();

    expect(new TextDecoder().decode(files.get("file:///ws-a/src/a.ts"))).toBe("const a = 2;\n");
    expect(messages.some((m) => m.startsWith("error:") && /older version/.test(m))).toBe(true);
  });

  it("records before and after hashes", async () => {
    const context = contextFor("file:///ws-a");
    const tracker = new ChangeTracker(context);
    const file = { toString: () => "file:///ws-a/src/a.ts", fsPath: "/ws-a/src/a.ts" };
    await tracker.record(file as never, ORIGINAL_A, true, EDITED_A);
    const stored = context.workspaceState.get<{ beforeHash: string; afterHash: string }>(
      "evir.workspace.lastChange",
    );
    expect(stored?.beforeHash).toBe(sha(ORIGINAL_A));
    expect(stored?.afterHash).toBe(sha(EDITED_A));
  });
});
