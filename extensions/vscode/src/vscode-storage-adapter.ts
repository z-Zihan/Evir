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
 *
 * This file keeps authorization, the read/write methods, git and snapshots. The pieces with their
 * own reason to change live beside it: storage-paths / storage-text (pure, no `vscode`),
 * unsaved-editor-guard, workspace-listing and command-process.
 */
import type { ChildProcess } from "node:child_process";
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
import { cancelProcesses, runInProcessGroup } from "./command-process";
import { containingRoot } from "./storage-paths";
import { parseGitStatus, replaceFirstOccurrence } from "./storage-text";
import { assertNoUnsavedEditor } from "./unsaved-editor-guard";
import { listDirectory, searchFileNames, statFile } from "./workspace-listing";
export type { WorkspaceStoragePort } from "../../../src/runtime/workspace-storage-port";

interface SnapshotMeta {
  snapshotId: string;
  runId: string;
  filePath: string;
  existed: boolean;
  originalHash: string | null;
  postHash?: string | null;
}

const COMPONENT_ID = /^[A-Za-z0-9_-]{1,128}$/;

function sha256(content: Uint8Array | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function toUri(p: string): vscode.Uri {
  return path.isAbsolute(p) ? vscode.Uri.file(p) : vscode.Uri.file(path.resolve(p));
}

export class VSCodeWorkspaceStorage implements WorkspaceStoragePort {
  private readonly active = new Set<ChildProcess>();
  constructor(private readonly snapshotsRoot: vscode.Uri) {}

  async cancelActiveCommands(): Promise<void> {
    await cancelProcesses(this.active);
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
    const inside = containingRoot(resolved, roots) !== undefined;
    if (!inside) throw new Error(`Path is outside the authorized workspaces: ${p}`);
    return vscode.Uri.file(resolved);
  }

  /** See unsaved-editor-guard.ts: refuse writes while the target is dirty in any editor tab. */
  private async assertNoUnsavedEditor(uri: vscode.Uri): Promise<void> {
    await assertNoUnsavedEditor(uri, VSCodeWorkspaceStorage.authorizedRoots());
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
    const uri = this.assertAuthorized(dirPath);
    return listDirectory(uri, path.resolve(toUri(dirPath).fsPath));
  }

  async fileStat(filePath: string): Promise<FileStat> {
    return statFile(this.assertAuthorized(filePath));
  }

  async searchFiles(dirPath: string, pattern: string): Promise<string[]> {
    return searchFileNames(this.assertAuthorized(dirPath).fsPath, pattern);
  }

  async createDirectory(dirPath: string): Promise<void> {
    await vscode.workspace.fs.createDirectory(this.assertAuthorized(dirPath));
  }

  async applyPatch(filePath: string, oldContent: string, newContent: string): Promise<void> {
    const uri = this.assertAuthorized(filePath);
    await this.assertNoUnsavedEditor(uri);
    const current = Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    const patched = replaceFirstOccurrence(current, oldContent, newContent);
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
    return runInProcessGroup(this.active, workdir, program, args, timeoutMs);
  }

  private async git(cwd: string, gitArgs: string[]): Promise<CommandResult> {
    return this.runCommand(cwd, "git", gitArgs, 30_000);
  }

  async gitStatus(dirPath: string): Promise<GitStatusResult> {
    const result = await this.git(dirPath, ["status", "--porcelain", "--branch"]);
    if (!result.success) return { is_repo: false, entries: [], branch: null };
    return parseGitStatus(result.stdout);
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
