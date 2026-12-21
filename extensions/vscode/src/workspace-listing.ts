/**
 * Directory listing, stat and name search on `vscode.workspace.fs` for the VS Code storage adapter.
 * Callers authorize the path first; these functions do no authorization of their own.
 *
 * searchFileNames mirrors the Rust side: case-insensitive name match, depth ≤ 5, ≤ 200 results,
 * skips VCS/build dirs.
 */
import * as path from "node:path";
import * as vscode from "vscode";
import type { FileInfo, FileStat } from "../../../src/runtime/workspace-storage-port";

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

/** List `uri`; entry paths are joined onto `base` (the resolved directory path as given). */
export async function listDirectory(uri: vscode.Uri, base: string): Promise<FileInfo[]> {
  const entries = await vscode.workspace.fs.readDirectory(uri);
  const out: FileInfo[] = [];
  for (const [name, type] of entries) {
    const full = path.join(base, name);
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

export async function statFile(uri: vscode.Uri): Promise<FileStat> {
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

export async function searchFileNames(root: string, pattern: string): Promise<string[]> {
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
