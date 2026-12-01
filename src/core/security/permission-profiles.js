/**
 * Canonical form used for workspace-boundary comparisons (shared by tool
 * permission checks AND knowledge local-source checks — one path-safety
 * algorithm, §33-§34). Lexically resolves "." and ".." so traversal strings
 * cannot pass a prefix check, normalizes separators, and case-folds only
 * where the platform semantics say so:
 * - drive paths (`C:\...` / `C:/...`) and UNC (`\\server\share`) are
 *   separator-normalized AND case-folded (Windows paths are case-insensitive);
 * - POSIX paths stay separator- and case-sensitive (file names may legally
 *   contain `\` there).
 */
function looksLikeWindowsPath(path) {
    return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}
export function comparable(path) {
    const windows = looksLikeWindowsPath(path);
    const normalized = (windows ? path.replaceAll("\\", "/") : path.replace(/[\\/]+$/, "")).replace(/[\\/]+$/, "");
    // Resolve "." and ".." lexically so traversal strings cannot pass a prefix
    // check (e.g. /root/../other must not count as inside /root).
    const segments = [];
    for (const segment of normalized.split("/")) {
        if (segment === "" || segment === ".")
            continue;
        if (segment === "..") {
            segments.pop();
            continue;
        }
        segments.push(segment);
    }
    const resolved = segments.join("/");
    const prefixed = `/${resolved}`;
    return windows ? prefixed.toLowerCase() : prefixed;
}
export function isInsideRoots(path, roots) {
    const target = comparable(path);
    return roots.some((root) => {
        const boundary = comparable(root);
        return target === boundary || target.startsWith(`${boundary}/`);
    });
}
/**
 * Resolves whether an L2+ tool call may execute without an explicit approval.
 * Read-only tools always run; "ask" always requests approval; "workspace"
 * auto-approves inside the granted roots; "full" auto-approves everywhere the
 * tool layer still permits. A per-project tool grant (§37b) auto-approves
 * L2/L3 calls of that tool under the "ask" profile, and only when the call's
 * candidate path stays inside the granted roots — a grant relaxes the
 * per-call prompt, never the path boundary.
 */
export function resolveExecutionPermission(context, riskLevel, candidatePath, toolName) {
    if (riskLevel === "L0" || riskLevel === "L1") {
        return { autoApproved: true, reason: "read-only" };
    }
    // L4 actions (publishing, credentials, irreversible/system changes) always
    // require an explicit per-call approval. A broad project profile may relax
    // path boundaries, but it must not turn high-risk work into unattended work.
    if (riskLevel === "L4") {
        return { autoApproved: false, reason: context ? "ask-profile" : "no-permission-context" };
    }
    if (!context)
        return { autoApproved: false, reason: "no-permission-context" };
    if (context.profile === "full")
        return { autoApproved: true, reason: "full-access" };
    if (context.profile === "workspace") {
        if (candidatePath && isInsideRoots(candidatePath, context.roots)) {
            return { autoApproved: true, reason: "within-workspace" };
        }
        return {
            autoApproved: false,
            reason: candidatePath ? "outside-roots" : "unknown-path",
        };
    }
    const granted = toolName !== undefined &&
        context.grantedTools?.has(toolName) === true &&
        (!candidatePath || isInsideRoots(candidatePath, context.roots));
    if (granted)
        return { autoApproved: true, reason: "scoped-grant" };
    return { autoApproved: false, reason: "ask-profile" };
}
/** Best-effort path/cwd extraction from tool arguments for root containment. */
export function candidatePathFromArgs(args) {
    for (const key of ["path", "file_path", "cwd", "directory"]) {
        const value = args[key];
        if (typeof value === "string" && value.length > 0)
            return value;
    }
    return null;
}
