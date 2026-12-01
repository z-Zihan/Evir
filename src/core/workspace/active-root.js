const LEGACY_WORKSPACE_KEY = "evir-workspace-current";
function legacyRoot() {
    const stored = globalThis.localStorage?.getItem(LEGACY_WORKSPACE_KEY) ?? null;
    return stored !== null && stored.trim().length > 0 ? stored : null;
}
let resolver = () => legacyRoot();
const runScopes = [];
export function setRootResolver(next) {
    resolver = next;
}
export function pushRunRoot(root, permissionContext = null) {
    runScopes.push({ root, permissionContext });
}
export function popRunRoot() {
    runScopes.pop();
}
export function getActiveWorkspaceRoot() {
    if (runScopes.length > 0)
        return runScopes[runScopes.length - 1]?.root ?? null;
    return resolver();
}
export function getActivePermissionContext() {
    if (runScopes.length > 0)
        return runScopes[runScopes.length - 1]?.permissionContext ?? null;
    return null;
}
