/**
 * Text transforms behind the VS Code storage adapter — pure, no `vscode` import, so they can be
 * unit-tested directly. Semantics mirror the Rust side (`src-tauri/src/commands/{filesystem,git}.rs`).
 */
import type { GitStatusResult } from "../../../src/runtime/workspace-storage-port";

/**
 * applyPatch semantics: replace the FIRST occurrence of `oldContent`; fail when it is absent.
 * `$` sequences in `newContent` are literal, never back-references.
 */
export function replaceFirstOccurrence(
  current: string,
  oldContent: string,
  newContent: string,
): string {
  if (!current.includes(oldContent)) {
    throw new Error("old_content not found in file — patch cannot be applied");
  }
  return current.replace(oldContent, () => newContent); // first occurrence; `$` in newContent is literal
}

/** Parse `git status --porcelain --branch` output of a command that succeeded. */
export function parseGitStatus(stdout: string): GitStatusResult {
  const lines = stdout.split(/\r?\n/).filter(Boolean);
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
