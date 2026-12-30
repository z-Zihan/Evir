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
    .find((r) => resolved === r || resolved.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
}

/** Real path of the nearest existing ancestor, with any missing components appended. */
async function resolveWithMissingTail(p: string): Promise<string> {
  let existing = path.resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(existing);
      return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      // realpath also reports ENOENT for a dangling link. A write could create its referent
      // outside the workspace, so only ascend past components that really are absent.
      const entry = await fs.lstat(existing).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code !== "ENOENT") throw cause;
        return undefined;
      });
      if (entry?.isSymbolicLink()) throw new Error("unresolved symbolic link");
      if (entry) throw error;
      tail.push(path.basename(existing));
      existing = parent;
    }
  }
}

/** Case-folded identity for the unsaved-editor guard. */
export async function canonicalPath(p: string): Promise<string> {
  return foldCase(await resolveWithMissingTail(p));
}

/** A case-sensitive volume can contain both Project and PROJECT even on macOS or Windows. */
async function matchesRootAlias(target: string, root: string): Promise<boolean> {
  if (process.platform !== "darwin" && process.platform !== "win32") return false;
  const prefix = target.slice(0, root.length);
  if (foldCase(prefix) !== foldCase(root) || !containingRoot(target, [prefix])) return false;
  const [a, b] = await Promise.all([
    fs.stat(root, { bigint: true }),
    fs.stat(prefix, { bigint: true }),
  ]);
  return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

/** Workspace roots must exist. Never authorize a write on the strength of a folded name alone. */
export async function authorizedRealPath(p: string, roots: readonly string[]): Promise<string> {
  if (!roots.length) throw new Error("No workspace folder is open.");
  try {
    const [target, realRoots] = await Promise.all([
      resolveWithMissingTail(p),
      Promise.all(roots.map((root) => fs.realpath(root))),
    ]);
    if (containingRoot(target, realRoots)) return target;
    for (const root of realRoots) {
      if (await matchesRootAlias(target, root)) return target;
    }
  } catch (error) {
    throw new Error(
      `Cannot verify workspace boundary for ${p} (${errorCode(error)}); refusing access.`,
    );
  }
  throw new Error(`Path is outside the authorized workspaces: ${p}`);
}
