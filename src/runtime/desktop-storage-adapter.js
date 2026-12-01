import { invoke } from "@tauri-apps/api/core";
import { getActivePermissionContext, getActiveWorkspaceRoot } from "../core/workspace/active-root";
import { logger } from "../core/logging/logger";
import { isInsideRoots } from "../core/security/permission-profiles";
import { ipcRetryStore } from "./ipc-retry-store";
function selectedWorkspace() {
    return getActiveWorkspaceRoot() ?? "";
}
/**
 * On macOS, `invoke` from a custom-scheme page (`tauri://localhost`) is served
 * through the `ipc://localhost` WKURLSchemeHandler. Under macOS 26.5 that
 * handler intermittently stalls a subresource request for ~100s before it is
 * delivered (observed with structured-log breadcrumbs: `listdir.invoke` at
 * T, `listdir.done` at T+97.7s, with the Rust process idle the whole time and
 * the app's main thread in a normal runloop wait). Dev builds serve the page
 * from an http origin and use postMessage IPC instead, which is why the stall
 * only reproduces in release builds (tauri#7662 documents this split).
 *
 * Reads are idempotent, so a bounded timeout + retry keeps agent tool calls
 * alive instead of hanging on the platform stall. Mutating commands are NOT
 * retried here — re-issuing them is not provably safe. Every attempt is
 * observable via the `desktop.ipc.duration/timeout/retry/retry-recovered`
 * runtime events (command / attempt / maxAttempts / durationMs / runId /
 * toolCallId), and the first timeout raises a low-noise UI retry state
 * (ipc-retry-store) so the chat never shows a fake "thinking" hang.
 *
 * Workaround removal condition: upgrade wry/tauri past the fix for
 * tauri#7662 (or macOS fixes the WKURLSchemeHandler stall) and verify a
 * release build no longer stalls `invoke` — then drop this wrapper.
 */
const IPC_READ_ATTEMPT_TIMEOUT_MS = 10_000;
const IPC_READ_MAX_ATTEMPTS = 3;
function ipcFields(command, attempt, durationMs, corr) {
    return {
        command,
        attempt,
        maxAttempts: IPC_READ_MAX_ATTEMPTS,
        durationMs,
        ...(corr?.conversationId ? { conversationId: corr.conversationId } : {}),
        ...(corr?.runId ? { runId: corr.runId } : {}),
        ...(corr?.toolCallId ? { toolCallId: corr.toolCallId } : {}),
    };
}
/**
 * Idempotent IPC reads outside the fs/git surface (e.g. dev-server list
 * polling) get the same tauri#7662 stall protection as storage reads:
 * timeout + bounded retry + telemetry.
 */
export function invokeIdempotentWithRetry(label, run) {
    return invokeReadWithRetry(label, run);
}
/**
 * Mutating IPC calls cannot be blindly re-issued, so they get a timeout with
 * a descriptive error instead of a retry; callers that own a reconciliation
 * channel (status events / polling) recover the true outcome from it.
 */
export async function invokeMutatingWithTimeout(label, run, timeoutMs = 15_000) {
    const startedAt = Date.now();
    try {
        return await Promise.race([
            run(),
            new Promise((_, reject) => globalThis.setTimeout(() => {
                logger.warn("runtime", "desktop.ipc.mutating-timeout", {
                    command: label,
                    durationMs: Date.now() - startedAt,
                });
                reject(new Error(`${label} did not answer within ${timeoutMs / 1000}s (known macOS custom-scheme IPC stall, tauri#7662). If the action actually completed, status syncs from events/polling.`));
            }, timeoutMs)),
        ]);
    }
    finally {
        ipcRetryStore.end(label);
    }
}
/** Parse an unknown invoke rejection into the structured error, if it is one. */
export function parseCommandExecutionError(value) {
    if (typeof value !== "object" || value === null)
        return null;
    const candidate = value;
    if (candidate.kind !== "command_not_found" &&
        candidate.kind !== "spawn_failed" &&
        candidate.kind !== "outside_workspace") {
        return null;
    }
    return {
        kind: candidate.kind,
        program: typeof candidate.program === "string" ? candidate.program : "",
        cwd: typeof candidate.cwd === "string" ? candidate.cwd : null,
        environmentSource: candidate.environmentSource === "login_shell" ||
            candidate.environmentSource === "inherited" ||
            candidate.environmentSource === "fallback"
            ? candidate.environmentSource
            : null,
        message: typeof candidate.message === "string" ? candidate.message : "",
    };
}
/**
 * Normalize a run_command rejection into an Error, keeping the legacy
 * "program not found: <program>" message contract (tests + UI matching)
 * while attaching the structured info as `commandError`.
 */
function normalizeCommandError(value) {
    if (value instanceof Error)
        return value;
    const info = parseCommandExecutionError(value);
    if (info) {
        const message = info.kind === "command_not_found" && info.program
            ? `program not found: ${info.program}`
            : info.message || JSON.stringify(value);
        const error = new Error(message);
        error.commandError = info;
        return error;
    }
    return new Error(typeof value === "string" ? value : JSON.stringify(value));
}
async function invokeReadWithRetry(label, run, corr) {
    class IpcReadTimeout extends Error {
    }
    let timedOut = false;
    for (let attempt = 1; attempt <= IPC_READ_MAX_ATTEMPTS; attempt += 1) {
        const startedAt = Date.now();
        try {
            const result = await Promise.race([
                run(),
                new Promise((_, reject) => globalThis.setTimeout(() => reject(new IpcReadTimeout(`ipc read ${label} timed out (attempt ${attempt})`)), IPC_READ_ATTEMPT_TIMEOUT_MS)),
            ]);
            const durationMs = Date.now() - startedAt;
            if (timedOut) {
                logger.warn("runtime", "desktop.ipc.retry-recovered", {
                    ...ipcFields(label, attempt, durationMs, corr),
                });
                ipcRetryStore.end(corr?.toolCallId ?? label);
            }
            else {
                logger.debug("runtime", "desktop.ipc.duration", {
                    ...ipcFields(label, attempt, durationMs, corr),
                });
            }
            return result;
        }
        catch (error) {
            const durationMs = Date.now() - startedAt;
            // Real command failures reject immediately with the handler's error —
            // surface those on the first attempt. Only the platform stall (our
            // timeout) justifies re-issuing the read.
            if (!(error instanceof IpcReadTimeout))
                throw error;
            timedOut = true;
            logger.warn("runtime", "desktop.ipc.timeout", {
                ...ipcFields(label, attempt, durationMs, corr),
            });
            if (attempt < IPC_READ_MAX_ATTEMPTS) {
                logger.warn("runtime", "desktop.ipc.retry", {
                    ...ipcFields(label, attempt, durationMs, corr),
                });
                ipcRetryStore.begin(corr?.toolCallId ?? label, {
                    command: label,
                    attempt,
                    maxAttempts: IPC_READ_MAX_ATTEMPTS,
                    ...(corr ?? {}),
                });
                await new Promise((resolve) => globalThis.setTimeout(resolve, 250 * attempt));
            }
            else {
                ipcRetryStore.end(corr?.toolCallId ?? label);
                throw error;
            }
        }
    }
    ipcRetryStore.end(corr?.toolCallId ?? label);
    throw new Error(`ipc read ${label} failed`);
}
/**
 * The Rust boundary validates each path against a single workspace root, so
 * with multiple granted roots (additional access) or Full Access the root that
 * actually contains the path is passed per command.
 */
function rootForPath(path) {
    const context = getActivePermissionContext();
    if (context?.profile === "full")
        return path;
    if (context && context.roots.length > 0) {
        const active = selectedWorkspace();
        // Containment must go through isInsideRoots (normalized comparison) — a raw
        // prefix check silently misses backslash or trailing-slash root spellings
        // and then submits the wrong root to the Rust validator.
        const containing = context.roots.find((root) => isInsideRoots(path, [root]));
        return containing ?? (active || context.roots[0] || "");
    }
    return selectedWorkspace();
}
const activeCommandIds = new Set();
export const desktopStorage = {
    query: (sql, params) => invoke("db_query", { sql, params }),
    update: (sql, params) => invoke("db_update", { sql, params }),
    keychainSet: (key, value) => invoke("keychain_set", { key, value }),
    keychainGet: (key) => invoke("keychain_get", { key }),
    keychainDelete: (key) => invoke("keychain_delete", { key }),
    sharedProviderProfilesRead: () => invoke("shared_provider_profiles_read"),
    sharedProviderProfilesWrite: (profiles, deletedIds = []) => invoke("shared_provider_profiles_write", { profiles, deletedIds }),
    readFile: (path, corr) => invokeReadWithRetry("fs_read_file", () => invoke("fs_read_file", { path, workspaceRoot: rootForPath(path) }), corr),
    readFileBase64: (path, corr) => invokeReadWithRetry("fs_read_file_base64", () => invoke("fs_read_file_base64", { path, workspaceRoot: rootForPath(path) }), corr),
    realPath: (path, corr) => invokeReadWithRetry("fs_real_path", () => invoke("fs_real_path", { path }), corr),
    gitWorktreeCreate: (root, id) => invoke("git_worktree_create", { root, id }),
    gitWorktreeMerge: (root, id) => invoke("git_worktree_merge", { root, id }),
    gitWorktreeRemove: (root, id) => invoke("git_worktree_remove", { root, id }),
    writeFile: (path, content) => invoke("fs_write_file", { path, content, workspaceRoot: rootForPath(path) }),
    listDir: (path, corr) => invokeReadWithRetry("fs_list_dir", () => invoke("fs_list_dir", { path, workspaceRoot: rootForPath(path) }), corr),
    fileInfo: (path, corr) => invokeReadWithRetry("fs_file_info", () => invoke("fs_file_info", { path, workspaceRoot: rootForPath(path) }), corr),
    applyPatch: (path, oldContent, newContent) => invoke("fs_apply_patch", {
        path,
        oldContent,
        newContent,
        workspaceRoot: rootForPath(path),
    }),
    searchFiles: (path, pattern, corr) => invokeReadWithRetry("fs_search_files", () => invoke("fs_search_files", { path, pattern, workspaceRoot: rootForPath(path) }), corr),
    runCommand: async (cwd, program, args, timeoutMs, env) => {
        const commandId = crypto.randomUUID();
        activeCommandIds.add(commandId);
        try {
            return await invoke("run_command", {
                commandId,
                cwd,
                program,
                args,
                timeoutMs,
                env: env ?? null,
                workspaceRoot: rootForPath(cwd),
            });
        }
        catch (error) {
            // The Rust side rejects with the structured CommandExecutionError
            // (§9): { kind, program, cwd, environmentSource, message }. Normalize
            // it into an Error that keeps the "program not found: <program>"
            // message contract while carrying the structured fields for UI
            // deep-links (command environment diagnostics).
            throw normalizeCommandError(error);
        }
        finally {
            activeCommandIds.delete(commandId);
        }
    },
    cancelActiveCommands: async () => {
        await Promise.all([...activeCommandIds].map((commandId) => invoke("cancel_command", { commandId })));
    },
    gitStatus: (path, corr) => invokeReadWithRetry("git_status", () => invoke("git_status", { path, workspaceRoot: rootForPath(path) }), corr),
    gitDiff: (path, staged, corr) => invokeReadWithRetry("git_diff", () => invoke("git_diff", { path, staged, workspaceRoot: rootForPath(path) }), corr),
    createDirectory: (path) => invoke("fs_create_directory", { path, workspaceRoot: rootForPath(path) }),
    fileStat: (path, corr) => invokeReadWithRetry("fs_file_stat", () => invoke("fs_file_stat", { path, workspaceRoot: rootForPath(path) }), corr),
    revealInFileManager: (path) => invoke("fs_reveal_in_file_manager", { path, workspaceRoot: rootForPath(path) }),
    createSnapshot: (filePath, runId) => invoke("fs_create_snapshot", { filePath, runId, workspaceRoot: rootForPath(filePath) }),
    sealSnapshot: (snapshotId, runId, filePath) => invoke("fs_seal_snapshot", {
        snapshotId,
        runId,
        filePath,
        workspaceRoot: rootForPath(filePath),
    }),
    restoreSnapshot: (snapshotId, runId, filePath) => invoke("fs_restore_snapshot", {
        snapshotId,
        runId,
        filePath,
        workspaceRoot: rootForPath(filePath),
    }),
};
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
export class DesktopStructuredStorageAdapter {
    read(entity, id) {
        return invoke("entity_get", { entity, id }).then((value) => value ?? undefined);
    }
    readAll(entity) {
        return invoke("entity_list", { entity });
    }
    async write(entity, id, data) {
        if (!isRecord(data))
            throw new TypeError(`Storage entity ${entity} must be an object`);
        await invoke("entity_put", { entity, id, data });
    }
    async writeMany(entity, data) {
        if (!data.every(isRecord))
            throw new TypeError(`Storage entity ${entity} must contain objects`);
        await invoke("entity_put_many", { entity, records: data });
    }
    async delete(entity, id) {
        await invoke("entity_delete", { entity, id });
    }
    async deleteMany(entity, ids) {
        await invoke("entity_delete_many", { entity, ids });
    }
    async clear(entity) {
        await invoke("entity_clear", { entity });
    }
    async query(entity, filter) {
        if (!isRecord(filter))
            return [];
        const entries = Object.entries(filter);
        const records = await this.readAll(entity);
        return records.filter((record) => isRecord(record) && entries.every(([key, value]) => record[key] === value));
    }
    async apply(mutations) {
        await invoke("entity_apply", { mutations });
    }
}
export const desktopStructuredStorage = new DesktopStructuredStorageAdapter();
