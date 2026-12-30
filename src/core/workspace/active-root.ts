import type { PermissionContext } from "../security/permission-profiles";

/**
 * Single source of truth for the active workspace root and run permission
 * context.
 *
 * Resolution order:
 *   1. Run overrides — agent runs (and approval continuations) capture the
 *      root and permission context at start and push them for the whole run,
 *      so switching projects in the sidebar can never leak into an active run.
 *   2. Root resolver — installed by the app shell; resolves the current
 *      project's root (or the legacy global workspace during migration).
 */
type RootResolver = () => string | null;

const LEGACY_WORKSPACE_KEY = "evir-workspace-current";

function legacyRoot(): string | null {
  const stored = globalThis.localStorage?.getItem(LEGACY_WORKSPACE_KEY) ?? null;
  return stored !== null && stored.trim().length > 0 ? stored : null;
}

let resolver: RootResolver = () => legacyRoot();

interface RunScope {
  token: symbol;
  root: string | null;
  permissionContext: PermissionContext | null;
}

const runScopes: RunScope[] = [];

export function setRootResolver(next: RootResolver): void {
  resolver = next;
}

/**
 * Push a per-run workspace/permission scope and return a unique token.
 * Passing the token back to `popRunRoot` / `popRunScope` removes ONLY that
 * entry, preventing out-of-order completions across concurrent runs or
 * parallel DAG nodes from popping another run's active workspace scope.
 */
export function pushRunScope(
  root: string | null,
  permissionContext: PermissionContext | null = null,
): symbol {
  const token = Symbol("evir-run-scope");
  runScopes.push({ token, root, permissionContext });
  return token;
}

export function popRunScope(token: symbol): void {
  for (let index = runScopes.length - 1; index >= 0; index -= 1) {
    if (runScopes[index]?.token === token) {
      runScopes.splice(index, 1);
      return;
    }
  }
}

export async function withRunScope<T>(
  root: string | null,
  permissionContext: PermissionContext | null,
  fn: () => Promise<T> | T,
): Promise<T> {
  const token = pushRunScope(root, permissionContext);
  try {
    return await fn();
  } finally {
    popRunScope(token);
  }
}

export function pushRunRoot(
  root: string | null,
  permissionContext: PermissionContext | null = null,
): symbol {
  return pushRunScope(root, permissionContext);
}

export function popRunRoot(token?: symbol): void {
  if (token !== undefined) {
    popRunScope(token);
    return;
  }
  runScopes.pop();
}

export function getActiveWorkspaceRoot(): string | null {
  if (runScopes.length > 0) return runScopes[runScopes.length - 1]?.root ?? null;
  return resolver();
}

export function getActivePermissionContext(): PermissionContext | null {
  if (runScopes.length > 0) return runScopes[runScopes.length - 1]?.permissionContext ?? null;
  return null;
}
