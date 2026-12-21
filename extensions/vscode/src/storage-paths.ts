/**
 * Path identity for the VS Code storage adapter — pure Node, no `vscode` import, so it can be
 * unit-tested directly. Used by the authorization check and the unsaved-editor guard.
 */
import { promises as fs } from "node:fs";
import * as path from "node:path";

/** darwin and win32 filesystems are case-insensitive by default; fold there. */
export function foldCase(p: string): string {
  return process.platform === "darwin" || process.platform === "win32" ? p.toLowerCase() : p;
}

export function errorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

/**
 * The resolved authorized root that contains `resolved` (itself or a descendant), or undefined.
 * `resolved` must already be `path.resolve`d.
 */
export function containingRoot(resolved: string, roots: readonly string[]): string | undefined {
  return roots
    .map((r) => path.resolve(r))
    .find((r) => resolved === r || resolved.startsWith(r + path.sep));
}

/**
 * One spelling per file: realpath of the path, or — when it does not exist yet — realpath of its
 * nearest existing ancestor joined with the missing tail; then case-folded on darwin/win32.
 * Errors other than ENOENT propagate so callers can refuse instead of skipping the check.
 */
export async function canonicalPath(p: string): Promise<string> {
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
