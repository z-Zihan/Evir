/**
 * Refuse agent writes to a file that has unsaved changes in the editor (used by the VS Code
 * storage adapter before writeFile / applyPatch / createSnapshot / restoreSnapshot).
 */
import * as path from "node:path";
import * as vscode from "vscode";
import { canonicalPath, containingRoot, errorCode, foldCase } from "./storage-paths";

/**
 * Refuse to write a file that is open in ANY editor tab (active or not) with unsaved changes.
 * Writing the bytes anyway (verified in the real host) leaves the dirty document on the user's
 * text, so disk and editor diverge; the user's next save then fails "File Modified Since" or,
 * if they choose Overwrite, silently drops the agent's change — while the tool said success.
 * Open-and-clean documents are fine: VS Code reloads them from disk.
 *
 * `roots` are the authorized workspace roots; they only shape the path shown in the error.
 */
export async function assertNoUnsavedEditor(
  uri: vscode.Uri,
  roots: readonly string[],
): Promise<void> {
  const target = path.resolve(uri.fsPath);
  const root = containingRoot(target, roots);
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
