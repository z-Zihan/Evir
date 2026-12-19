/**
 * Workspace storage for the VS Code extension runtime — the `WorkspaceStoragePort` contract the
 * desktop's Tauri adapter also fulfils, implemented on `vscode.workspace.fs` + `child_process`.
 *
 * Why this exists: every Evir tool (read/write/patch/search/git/snapshots), the agent loop,
 * verification and sub-agents reach the workspace through `runtime.storage`. With this adapter
 * the extension runs that shared code instead of a second implementation.
 *
 * Semantics mirror the Rust side (`src-tauri/src/commands/{filesystem,snapshots,git}.rs`):
 * - applyPatch replaces the FIRST occurrence of old_content and fails if it is absent.
 * - searchFiles is a case-insensitive name match, depth ≤ 5, ≤ 200 results, skips VCS/build dirs.
 * - snapshots live under globalStorage/snapshots/<runId>/ with a JSON sidecar; seal records the
 *   post-write hash, restore refuses when the target no longer matches that hash.
 * - Paths outside every authorized workspace root are refused.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type {
  CommandResult,
  FileInfo,
  FileStat,
  GitStatusResult,
  SnapshotResult,
  WorkspaceStoragePort,
} from "../../../src/runtime/workspace-storage-port";
export type { WorkspaceStoragePort } from "../../../src/runtime/workspace-storage-port";

interface SnapshotMeta {
  snapshotId: string;
  runId: string;
  filePath: string;
  existed: boolean;
  originalHash: string | null;
  postHash?: string | null;
}

const SEARCH_MAX_DEPTH = 5;
const SEARCH_MAX_RESULTS = 200;
const SEARCH_SKIP = new Set([
  ".git",
  "node_modules",
  ".hg",
  ".svn",
  "dist",
  "target",
  ".next",
  ".cache",
]);
const COMMAND_OUTPUT_CAP = 256 * 1024;
const COMPONENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function sha256(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function toUri(p: string): vscode.Uri {
  return path.isAbsolute(p) ? vscode.Uri.file(p) : vscode.Uri.file(path.resolve(p));
}

/** darwin and win32 filesystems are case-insensitive by default; fold there. */
function foldCase(p: string): string {
  return process.platform === "darwin" || process.platform === "win32" ? p.toLowerCase() : p;
}

function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

/**
 * One spelling per file: realpath of the path, or — when it does not exist yet — realpath of its
 * nearest existing ancestor joined with the missing tail; then case-folded on darwin/win32.
 * Errors other than ENOENT propagate so callers can refuse instead of skipping the check.
 */
async function canonicalPath(p: string): Promise<string> {
  let existing = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(existing);
      return foldCase(tail.length > 0 ? path.join(real, ...tail.reverse()) : real);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      tail.push(path.basename(existing));
      existing = parent;
    }
  }
}

export class VSCodeWorkspaceStorage implements WorkspaceStoragePort {
  private readonly active = new Set<ChildProcess>();
  constructor(private readonly snapshotsRoot: vscode.Uri) {}

  async cancelActiveCommands(): Promise<void> {
    const signal = (kind: NodeJS.Signals) => {
      for (const child of this.active) {
        try {
          if (child.pid !== undefined && process.platform !== "win32")
            process.kill(-child.pid, kind);
          else child.kill(kind);
        } catch {
          /* gone */
        }
      }
    };
    signal("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    signal("SIGKILL");
    this.active.clear();
  }

  async realPath(filePath: string): Promise<string> {
    const uri = this.assertAuthorized(filePath);
    try {
      return await fs.realpath(uri.fsPath);
    } catch {
      return uri.fsPath;
    }
  }

  private worktreeDir(id: string): string {
    if (!COMPONENT_ID.test(id)) throw new Error("Invalid worktree id.");
    return path.join(this.snapshotsRoot.fsPath, "..", "worktrees", id);
  }

  async gitWorktreeCreate(root: string, id: string): Promise<string> {
    const dir = this.worktreeDir(id);
    const result = await this.runCommand(root, "git", ["worktree", "add", "-b", id, dir, "HEAD"]);
    if (!result.success) throw new Error(result.stderr || "git worktree add failed");
    return dir;
  }

  async gitWorktreeMerge(root: string, id: string): Promise<void> {
    const result = await this.runCommand(root, "git", ["merge", "--no-ff", id]);
    if (!result.success) throw new Error(result.stderr || "git merge failed");
  }

  async gitWorktreeRemove(root: string, id: string): Promise<void> {
    await this.runCommand(root, "git", ["worktree", "remove", "--force", this.worktreeDir(id)]);
    await this.runCommand(root, "git", ["branch", "-D", id]);
  }

  /** Authorized roots: every open workspace folder (the shared tools already path-check against these). */
  static authorizedRoots(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
  }

  private assertAuthorized(p: string): vscode.Uri {
    const resolved = path.resolve(toUri(p).fsPath);
    const roots = VSCodeWorkspaceStorage.authorizedRoots();
    if (roots.length === 0) throw new Error("No workspace folder is open.");
    const inside = roots.some((root) => {
      const r = path.resolve(root);
      return resolved === r || resolved.startsWith(r + path.sep);
    });
    if (!inside) throw new Error(`Path is outside the authorized workspaces: ${p}`);
    return vscode.Uri.file(resolved);
  }

  /**
   * Refuse to write a file that is open in ANY editor tab (active or not) with unsaved changes.
   * Writing the bytes anyway (verified in the real host) leaves the dirty document on the user's
   * text, so disk and editor diverge; the user's next save then fails "File Modified Since" or,
   * if they choose Overwrite, silently drops the agent's change — while the tool said success.
   * Open-and-clean documents are fine: VS Code reloads them from disk.
   */
  private async assertNoUnsavedEditor(uri: vscode.Uri): Promise<void> {
    const target = path.resolve(uri.fsPath);
    const root = VSCodeWorkspaceStorage.authorizedRoots()
      .map((r) => path.resolve(r))
      .find((r) => target === r || target.startsWith(r + path.sep));
    const shown = root ? path.relative(root, target) || path.basename(target) : target;
    const dirtyDocs = vscode.workspace.textDocuments.filter(
      (doc) => doc.isDirty && doc.uri.scheme === "file",
    );
    if (dirtyDocs.length === 0) return;
    // The same file can be spelled differently by the tool call and by the editor (letter case on
    // a case-insensitive filesystem, a symlinked directory) — verified in the real host, where
    // VS Code keeps the document uri exactly as opened. Compare canonical forms, not strings.
    let canonicalTarget: string;
    try {
      canonicalTarget = await canonicalPath(target);
    } catch (error) {
      throw new Error(
        `Cannot check whether ${shown} has unsaved changes in the editor (${errorCode(error)}); refusing to write.`,
      );
    }
    const unsaved = new Error(
      `${shown} has unsaved changes in the editor. Save or revert them, then retry.`,
    );
    for (const doc of dirtyDocs) {
      const docPath = path.resolve(doc.uri.fsPath);
      if (docPath === target) throw unsaved;
      let canonicalDoc: string;
      try {
        canonicalDoc = await canonicalPath(docPath);
      } catch {
        // Unknown identity: refuse only when it plausibly is the same file (same name), so one odd
        // unrelated document cannot block every write.
        if (foldCase(path.basename(docPath)) === foldCase(path.basename(target))) {
          throw new Error(
            `Cannot confirm that ${shown} is not open with unsaved changes in the editor (${doc.uri.fsPath}); save or revert it, then retry.`,
          );
        }
        continue;
      }
      if (canonicalDoc === canonicalTarget) throw unsaved;
    }
  }

  async readFile(filePath: string): Promise<string> {
    const bytes = await vscode.workspace.fs.readFile(this.assertAuthorized(filePath));
    return Buffer.from(bytes).toString("utf8");
  }

  async writeFile(filePath: string, content: string): Promise<void> {
    const uri = this.assertAuthorized(filePath);
    await this.assertNoUnsavedEditor(uri);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
  }

  async listDir(dirPath: string): Promise<FileInfo[]> {
    const entries = await vscode.workspace.fs.readDirectory(this.assertAuthorized(dirPath));
    const out: FileInfo[] = [];
    for (const [name, type] of entries) {
      const full = path.join(path.resolve(toUri(dirPath).fsPath), name);
      let size = 0;
      let modified: number | null = null;
      try {
        const stat = await vscode.workspace.fs.stat(vscode.Uri.file(full));
        size = stat.size;
        modified = stat.mtime;
      } catch {
        /* unreadable entry — still list it */
      }
      out.push({
        name,
        path: full,
        is_dir: type === vscode.FileType.Directory || type === vscode.FileType.SymbolicLink,
        size,
        modified,
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async fileStat(filePath: string): Promise<FileStat> {
    const uri = this.assertAuthorized(filePath);
    const name = path.basename(uri.fsPath);
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      return {
        name,
        path: uri.fsPath,
        is_dir: (stat.type & vscode.FileType.Directory) !== 0,
        is_file: (stat.type & vscode.FileType.File) !== 0,
        is_symlink: (stat.type & vscode.FileType.SymbolicLink) !== 0,
        size: stat.size,
        modified: stat.mtime,
        exists: true,
      };
    } catch {
      return {
        name,
        path: uri.fsPath,
        is_dir: false,
        is_file: false,
        is_symlink: false,
        size: 0,
        modified: null,
        exists: false,
      };
    }
  }

  async searchFiles(dirPath: string, pattern: string): Promise<string[]> {
    const root = this.assertAuthorized(dirPath).fsPath;
    const needle = pattern.toLowerCase();
    const results: string[] = [];
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > SEARCH_MAX_DEPTH || results.length >= SEARCH_MAX_RESULTS) return;
      let entries: [string, vscode.FileType][];
      try {
        entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
      } catch {
        return;
      }
      for (const [name, type] of entries) {
        if (results.length >= SEARCH_MAX_RESULTS) return;
        if (SEARCH_SKIP.has(name)) continue;
        const full = path.join(dir, name);
        if (name.toLowerCase().includes(needle)) results.push(full);
        if (type & vscode.FileType.Directory) await walk(full, depth + 1);
      }
    };
    await walk(root, 0);
    return results.sort();
  }

  async createDirectory(dirPath: string): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.assertAuthorized(dirPath));
  }

  async applyPatch(filePath: string, oldContent: string, newContent: string): Promise<void> {
    const uri = this.assertAuthorized(filePath);
    await this.assertNoUnsavedEditor(uri);
    const current = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    if (!current.includes(oldContent)) {
      throw new Error("old_content not found in file — patch cannot be applied");
    }
    const patched = current.replace(oldContent, () => newContent); // first occurrence; `$` in newContent is literal
    // Write the bytes, like writeFile and the Rust side. `workspace.applyEdit` only edits VS Code's
    // in-memory document and leaves it dirty: the tool said "patched" while the file on disk (what
    // `npm test`, git and the snapshot seal read) was unchanged. An open, clean editor reloads.
    await vscode.workspace.fs.writeFile(uri, Buffer.from(patched, "utf8"));
  }

  async runCommand(
    cwd: string,
    program: string,
    args: string[],
    timeoutMs = 30_000,
  ): Promise<CommandResult> {
    const workdir = this.assertAuthorized(cwd).fsPath;
    return new Promise<CommandResult>((resolve) => {
      // Own process group so Stop/timeout reaches the whole tree (P0-4).
      const child = spawn(program, args, {
        cwd: workdir,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
      });
      this.active.add(child);
      let stdout = "";
      let stderr = "";
      let settled = false;
      const append = (target: "stdout" | "stderr") => (chunk: Buffer) => {
        const current = target === "stdout" ? stdout : stderr;
        const remaining = COMMAND_OUTPUT_CAP - Buffer.byteLength(current);
        const text = remaining > 0 ? chunk.subarray(0, remaining).toString("utf8") : "";
        if (target === "stdout") stdout += text;
        else stderr += text;
      };
      child.stdout.on("data", append("stdout"));
      child.stderr.on("data", append("stderr"));
      const group =
        process.platform === "win32" || child.pid === undefined ? undefined : -child.pid;
      const killTree = (kind: NodeJS.Signals) => {
        try {
          if (group === undefined) child.kill(kind);
          else process.kill(group, kind);
        } catch {
          /* already gone */
        }
      };
      let escalate: NodeJS.Timeout | undefined;
      const stop = () => {
        killTree("SIGTERM");
        escalate = setTimeout(() => killTree("SIGKILL"), 2_000);
        escalate.unref();
      };
      const timer = setTimeout(stop, timeoutMs);
      child.once("error", (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ stdout, stderr: stderr || error.message, exit_code: null, success: false });
      });
      child.once("close", (code) => {
        this.active.delete(child);
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (escalate) clearTimeout(escalate);
        resolve({ stdout, stderr, exit_code: code, success: code === 0 });
      });
    });
  }

  private async git(cwd: string, gitArgs: string[]): Promise<CommandResult> {
    return this.runCommand(cwd, "git", gitArgs, 30_000);
  }

  async gitStatus(dirPath: string): Promise<GitStatusResult> {
    const result = await this.git(dirPath, ["status", "--porcelain", "--branch"]);
    if (!result.success) return { is_repo: false, entries: [], branch: null };
    const lines = result.stdout.split(/\r?\n/).filter(Boolean);
    const branch = lines[0]?.startsWith("## ")
      ? lines[0]
          .slice(3)
          .replace(/\.\.\..*$/, "")
          .trim()
      : null;
    const entries = lines
      .filter((line) => !line.startsWith("## "))
      .map((line) => ({
        status: line.slice(0, 2).trim() || line.slice(0, 2),
        file: line.slice(3).trim(),
      }))
      .filter((entry) => entry.file.length > 0);
    return { is_repo: true, entries, branch };
  }

  async gitDiff(dirPath: string, staged: boolean): Promise<string> {
    const result = await this.git(dirPath, [
      "diff",
      "--no-ext-diff",
      ...(staged ? ["--cached"] : []),
    ]);
    return result.stdout;
  }

  private snapshotDir(runId: string): vscode.Uri {
    if (!COMPONENT_ID.test(runId)) throw new Error("Invalid snapshot run id.");
    return vscode.Uri.joinPath(this.snapshotsRoot, runId);
  }

  private async hashFile(uri: vscode.Uri): Promise<string | null> {
    try {
      return sha256(await vscode.workspace.fs.readFile(uri));
    } catch {
      return null;
    }
  }

  async createSnapshot(filePath: string, runId: string): Promise<SnapshotResult> {
    const target = this.assertAuthorized(filePath);
    // The shared write tools snapshot BEFORE applyPatch/writeFile. A snapshot taken while the
    // editor is dirty would be reused after the user saves and retries, so its "before" would be
    // the pre-save bytes and restoring it would also drop the user's saved edits. Refuse here too.
    await this.assertNoUnsavedEditor(target);
    const dir = this.snapshotDir(runId);
    const snapshotId = createHash("sha256")
      .update(`${runId}:${target.fsPath}:${Date.now()}`)
      .digest("hex")
      .slice(0, 24);
    const existed = (await this.fileStat(target.fsPath)).exists;
    const originalHash = await this.hashFile(target);
    if (existed) {
      await vscode.workspace.fs.createDirectory(dir);
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(dir, `${snapshotId}.before`),
        await vscode.workspace.fs.readFile(target),
      );
    }
    const meta: SnapshotMeta = {
      snapshotId,
      runId,
      filePath: target.fsPath,
      existed,
      originalHash,
      postHash: null,
    };
    await vscode.workspace.fs.createDirectory(dir);
    await vscode.workspace.fs.writeFile(
      vscode.Uri.joinPath(dir, `${snapshotId}.json`),
      Buffer.from(JSON.stringify(meta), "utf8"),
    );
    return {
      snapshot_id: snapshotId,
      file_path: target.fsPath,
      existed,
      original_hash: originalHash,
    };
  }

  private async readMeta(
    snapshotId: string,
    runId: string,
  ): Promise<{ meta: SnapshotMeta; metaUri: vscode.Uri; beforeUri: vscode.Uri }> {
    if (!COMPONENT_ID.test(snapshotId)) throw new Error("Invalid snapshot id.");
    const dir = this.snapshotDir(runId);
    const metaUri = vscode.Uri.joinPath(dir, `${snapshotId}.json`);
    let meta: SnapshotMeta;
    try {
      meta = JSON.parse(
        Buffer.from(await vscode.workspace.fs.readFile(metaUri)).toString("utf8"),
      ) as SnapshotMeta;
    } catch (error) {
      throw new Error(
        `snapshot not found: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { meta, metaUri, beforeUri: vscode.Uri.joinPath(dir, `${snapshotId}.before`) };
  }

  async sealSnapshot(snapshotId: string, runId: string, filePath: string): Promise<void> {
    const target = this.assertAuthorized(filePath);
    const { meta, metaUri } = await this.readMeta(snapshotId, runId);
    if (path.resolve(meta.filePath) !== path.resolve(target.fsPath)) {
      throw new Error("snapshot target does not match requested file");
    }
    meta.postHash = await this.hashFile(target);
    await vscode.workspace.fs.writeFile(metaUri, Buffer.from(JSON.stringify(meta), "utf8"));
  }

  async restoreSnapshot(snapshotId: string, runId: string, filePath: string): Promise<boolean> {
    const target = this.assertAuthorized(filePath);
    const { meta, beforeUri } = await this.readMeta(snapshotId, runId);
    if (path.resolve(meta.filePath) !== path.resolve(target.fsPath)) {
      throw new Error("snapshot target does not match requested file");
    }
    await this.assertNoUnsavedEditor(target); // restore writes or deletes the target, same divergence
    const currentHash = await this.hashFile(target);
    if (meta.postHash !== null && currentHash !== meta.postHash) {
      throw new Error(
        "File changed after the snapshot was sealed; refusing to overwrite newer work.",
      );
    }
    if (meta.existed) {
      await vscode.workspace.fs.writeFile(target, await vscode.workspace.fs.readFile(beforeUri));
    } else if (currentHash !== null) {
      await vscode.workspace.fs.delete(target, { useTrash: true });
    }
    return true;
  }
}

/** Wire the adapter onto a runtime-like object the shared tools accept. */
export function createVSCodeRuntime(storage: VSCodeWorkspaceStorage): {
  target: "vscode";
  storage: WorkspaceStoragePort;
} {
  return { target: "vscode" as const, storage };
}

// Keep `fs` referenced for consumers that want the raw promise API alongside the adapter.
export const rawFs = fs;
