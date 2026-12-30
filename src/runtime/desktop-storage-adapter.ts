import { invoke } from "@tauri-apps/api/core";
import { getActivePermissionContext, getActiveWorkspaceRoot } from "../core/workspace/active-root";
import { logger } from "../core/logging/logger";
import { isInsideRoots, type PermissionContext } from "../core/security/permission-profiles";
import type { EntityName, StorageMutation, StoragePort } from "../core/storage/storage-port";
import type {
  GitBranchesResult,
  GitCommitEntry,
  GlobEntry,
  GrepMatch,
  GrepOptions,
} from "./workspace-storage-port";
import { ipcRetryStore } from "./ipc-retry-store";

export interface DesktopInspectedSkill {
  id: string;
  skillMd: string;
  manifestJson: string | null;
  assets: string[];
  truncated: boolean;
}

export interface DesktopInspectedTextFile {
  id: string;
  relativePath: string;
  content: string;
  truncated: boolean;
}

export interface InspectedPluginPackage {
  format: "claude-plugin" | "codex-plugin" | "evir-v1";
  manifestPath: string;
  rawJson: string;
  skillFiles: DesktopInspectedSkill[];
  commandFiles: DesktopInspectedTextFile[];
  agentFiles: DesktopInspectedTextFile[];
  ruleFiles: DesktopInspectedTextFile[];
  hooksJson: string | null;
  mcpJson: string | null;
  lspJson: string | null;
  settingsJson: string | null;
}

export interface WorkspaceDiscovery {
  skills: DesktopInspectedSkill[];
  commands: DesktopInspectedTextFile[];
  agents: DesktopInspectedTextFile[];
  agentsMd: string | null;
  claudeMd: string | null;
  mcpJson: string | null;
  marketplaceJson: string | null;
}

export interface DesktopStorageScope {
  root?: string | null;
  permissionContext?: PermissionContext | null;
  commandScopeId?: string;
}

export interface DesktopStorageAdapter {
  withScope?(scope: DesktopStorageScope): DesktopStorageAdapter;
  deleteFile?(path: string): Promise<void>;
  moveFile?(from: string, to: string): Promise<void>;
  grep?(
    path: string,
    pattern: string,
    options?: GrepOptions,
    corr?: IpcCorrelation,
  ): Promise<GrepMatch[]>;
  glob?(
    path: string,
    pattern: string,
    maxResults?: number,
    corr?: IpcCorrelation,
  ): Promise<GlobEntry[]>;
  gitLog?(path: string, maxCount?: number, corr?: IpcCorrelation): Promise<GitCommitEntry[]>;
  gitBranches?(path: string, corr?: IpcCorrelation): Promise<GitBranchesResult>;
  gitCheckout?(path: string, branch: string, create?: boolean): Promise<void>;
  gitStage?(path: string, files: string[]): Promise<void>;
  gitUnstage?(path: string, files: string[]): Promise<void>;
  gitCommit?(path: string, message: string): Promise<string>;
  gitDiscardFile?(path: string, file: string): Promise<void>;
  pluginInspectPackage?(folder: string): Promise<InspectedPluginPackage>;
  pluginInstallPackage?(folder: string, pluginId: string, version: string): Promise<string>;
  pluginInstallGit?(params: {
    url: string;
    pluginId: string;
    version: string;
    gitRef?: string;
    subdir?: string;
  }): Promise<string>;
  pluginReadAsset?(cachePath: string, relativePath: string): Promise<string>;
  pluginRemoveCache?(cachePath: string): Promise<void>;
  pluginScanWorkspace?(workspaceRoot: string): Promise<WorkspaceDiscovery>;
  pluginFetchMarketplace?(source: string): Promise<string>;
  automationsValidateCron?(cronExpr: string): Promise<boolean>;
  query(sql: string, params: unknown[]): Promise<Record<string, unknown>[]>;
  update(sql: string, params: unknown[]): Promise<number>;
  keychainSet(key: string, value: string): Promise<void>;
  keychainGet(key: string): Promise<string | null>;
  keychainDelete(key: string): Promise<void>;
  sharedProviderProfilesRead(): Promise<SharedProviderProfile[]>;
  sharedProviderProfilesWrite(
    profiles: SharedProviderProfile[],
    deletedIds?: string[],
  ): Promise<void>;
  readFile(path: string, corr?: IpcCorrelation): Promise<string>;
  /** Base64 content for binary preview (images, PDFs); 8 MiB cap on the Rust side. */
  readFileBase64(path: string, corr?: IpcCorrelation): Promise<string>;
  realPath(path: string, corr?: IpcCorrelation): Promise<string>;
  gitWorktreeCreate(root: string, id: string): Promise<string>;
  gitWorktreeMerge(root: string, id: string): Promise<void>;
  gitWorktreeRemove(root: string, id: string): Promise<void>;
  writeFile(path: string, content: string): Promise<void>;
  listDir(path: string, corr?: IpcCorrelation): Promise<FileInfo[]>;
  fileInfo(path: string, corr?: IpcCorrelation): Promise<FileInfo>;
  applyPatch(path: string, oldContent: string, newContent: string): Promise<void>;
  searchFiles(path: string, pattern: string, corr?: IpcCorrelation): Promise<string[]>;
  runCommand(
    cwd: string,
    program: string,
    args: string[],
    timeoutMs?: number,
    env?: Record<string, string>,
  ): Promise<CommandResult>;
  cancelActiveCommands(scopeId?: string): Promise<void>;
  gitStatus(path: string, corr?: IpcCorrelation): Promise<GitStatusResult>;
  gitDiff(path: string, staged: boolean, corr?: IpcCorrelation): Promise<string>;
  createDirectory(path: string): Promise<void>;
  fileStat(path: string, corr?: IpcCorrelation): Promise<FileStat>;
  /** Reveals a workspace file in Finder/Explorer (selected where supported). */
  revealInFileManager(path: string): Promise<void>;
  createSnapshot(filePath: string, runId: string): Promise<SnapshotResult>;
  sealSnapshot(snapshotId: string, runId: string, filePath: string): Promise<void>;
  restoreSnapshot(snapshotId: string, runId: string, filePath: string): Promise<boolean>;
}

export interface SharedProviderProfile {
  id: string;
  name: string;
  protocolId: string;
  baseUrl: string;
  modelId: string;
  toolCalling: boolean;
  maxContextTokens?: number;
  enabled: boolean;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FileInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exit_code: number | null;
  success: boolean;
}

export interface GitStatusEntry {
  status: string;
  file: string;
}

export interface FileStat {
  name: string;
  path: string;
  is_dir: boolean;
  is_file: boolean;
  is_symlink: boolean;
  size: number;
  modified: number | null;
  exists: boolean;
}

export interface SnapshotResult {
  snapshot_id: string;
  file_path: string;
  existed: boolean;
  original_hash: string | null;
}

export interface GitStatusResult {
  is_repo: boolean;
  entries: GitStatusEntry[];
  branch: string | null;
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

export type { IpcCorrelation } from "./ipc-correlation";
import type { IpcCorrelation } from "./ipc-correlation";

function ipcFields(command: string, attempt: number, durationMs: number, corr?: IpcCorrelation) {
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
export function invokeIdempotentWithRetry<T>(label: string, run: () => Promise<T>): Promise<T> {
  return invokeReadWithRetry(label, run);
}

// Promise.race leaves the losing timer running, which would also log a
// spurious timeout for a mutation that already finished.
async function withIpcDeadline<T>(
  run: () => Promise<T>,
  timeoutMs: number,
  timeoutError: () => Error,
): Promise<T> {
  const pending = run();
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = globalThis.setTimeout(() => reject(timeoutError()), timeoutMs);
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Mutating IPC calls cannot be blindly re-issued, so they get a timeout with
 * a descriptive error instead of a retry; callers that own a reconciliation
 * channel (status events / polling) recover the true outcome from it.
 */
export function invokeMutatingWithTimeout<T>(
  label: string,
  run: () => Promise<T>,
  timeoutMs = 15_000,
): Promise<T> {
  const startedAt = Date.now();
  return withIpcDeadline(run, timeoutMs, () => {
    logger.warn("runtime", "desktop.ipc.mutating-timeout", {
      command: label,
      durationMs: Date.now() - startedAt,
    });
    return new Error(
      `${label} did not answer within ${timeoutMs / 1000}s (known macOS custom-scheme IPC stall, tauri#7662). If the action actually completed, status syncs from events/polling.`,
    );
  });
}

/**
 * Structured shape the Rust CommandExecutionError serializes to (§9).
 * Tauri rejects the invoke promise with this object as the value.
 */
export interface CommandExecutionErrorInfo {
  kind: "command_not_found" | "spawn_failed" | "outside_workspace";
  program: string;
  cwd: string | null;
  environmentSource: "login_shell" | "inherited" | "fallback" | null;
  message: string;
}

/** Parse an unknown invoke rejection into the structured error, if it is one. */
export function parseCommandExecutionError(value: unknown): CommandExecutionErrorInfo | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<CommandExecutionErrorInfo>;
  if (
    candidate.kind !== "command_not_found" &&
    candidate.kind !== "spawn_failed" &&
    candidate.kind !== "outside_workspace"
  ) {
    return null;
  }
  return {
    kind: candidate.kind,
    program: typeof candidate.program === "string" ? candidate.program : "",
    cwd: typeof candidate.cwd === "string" ? candidate.cwd : null,
    environmentSource:
      candidate.environmentSource === "login_shell" ||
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
function normalizeCommandError(value: unknown): Error {
  if (value instanceof Error) return value;
  const info = parseCommandExecutionError(value);
  if (info) {
    const message =
      info.kind === "command_not_found" && info.program
        ? `program not found: ${info.program}`
        : info.message || JSON.stringify(value);
    const error = new Error(message) as Error & { commandError?: CommandExecutionErrorInfo };
    error.commandError = info;
    return error;
  }
  return new Error(typeof value === "string" ? value : JSON.stringify(value));
}

async function invokeReadWithRetry<T>(
  label: string,
  run: () => Promise<T>,
  corr?: IpcCorrelation,
): Promise<T> {
  class IpcReadTimeout extends Error {}
  const retryKey = corr?.toolCallId ?? label;
  let retrying = false;
  try {
    for (let attempt = 1; ; attempt += 1) {
      const startedAt = Date.now();
      try {
        const result = await withIpcDeadline(
          run,
          IPC_READ_ATTEMPT_TIMEOUT_MS,
          () => new IpcReadTimeout(`ipc read ${label} timed out (attempt ${attempt})`),
        );
        const fields = ipcFields(label, attempt, Date.now() - startedAt, corr);
        if (retrying) logger.warn("runtime", "desktop.ipc.retry-recovered", fields);
        else logger.debug("runtime", "desktop.ipc.duration", fields);
        return result;
      } catch (error) {
        // Only a deadline expiry justifies retrying. Propagate real command errors as-is.
        if (!(error instanceof IpcReadTimeout)) throw error;
        const fields = ipcFields(label, attempt, Date.now() - startedAt, corr);
        logger.warn("runtime", "desktop.ipc.timeout", fields);
        if (attempt >= IPC_READ_MAX_ATTEMPTS) throw error;
        logger.warn("runtime", "desktop.ipc.retry", fields);
        retrying = true;
        ipcRetryStore.begin(retryKey, {
          command: label,
          attempt,
          maxAttempts: IPC_READ_MAX_ATTEMPTS,
          ...(corr ?? {}),
        });
        await new Promise((resolve) => globalThis.setTimeout(resolve, 250 * attempt));
      }
    }
  } finally {
    if (retrying) ipcRetryStore.end(retryKey);
  }
}

/**
 * The Rust boundary validates each path against a single workspace root, so
 * with multiple granted roots (additional access) or Full Access the root that
 * actually contains the path is passed per command. When a per-run scope is
 * attached via `withScope()`, it is used directly instead of the global stack
 * so concurrent conversations and parallel worktree subagents never race.
 */
function rootForPath(path: string, scope?: DesktopStorageScope): string {
  const context =
    scope && "permissionContext" in scope ? scope.permissionContext : getActivePermissionContext();
  const active = scope && "root" in scope ? (scope.root ?? "") : (getActiveWorkspaceRoot() ?? "");
  if (context?.profile === "full") return path;
  if (context && context.roots.length > 0) {
    // Containment must go through isInsideRoots (normalized comparison) — a raw
    // prefix check silently misses backslash or trailing-slash root spellings
    // and then submits the wrong root to the Rust validator.
    const containing = context.roots.find((root) => isInsideRoots(path, [root]));
    return containing ?? (active || context.roots[0] || "");
  }
  return active;
}

/** Active in-flight command IDs mapped to their owning run/conversation scope. */
const activeCommandIds = new Map<string, string>();
const GLOBAL_COMMAND_SCOPE = "global";

function createDesktopStorage(scope?: DesktopStorageScope): DesktopStorageAdapter {
  const scopeCommandId = scope?.commandScopeId ?? GLOBAL_COMMAND_SCOPE;
  return {
    withScope: (nested) =>
      createDesktopStorage({
        ...scope,
        ...nested,
      }),
    query: (sql, params) => invoke("db_query", { sql, params }),
    update: (sql, params) => invoke("db_update", { sql, params }),
    keychainSet: (key, value) => invoke("keychain_set", { key, value }),
    keychainGet: (key) => invoke("keychain_get", { key }),
    keychainDelete: (key) => invoke("keychain_delete", { key }),
    sharedProviderProfilesRead: () => invoke("shared_provider_profiles_read"),
    sharedProviderProfilesWrite: (profiles, deletedIds = []) =>
      invoke("shared_provider_profiles_write", { profiles, deletedIds }),
    readFile: (path, corr) =>
      invokeReadWithRetry(
        "fs_read_file",
        () => invoke<string>("fs_read_file", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    readFileBase64: (path, corr) =>
      invokeReadWithRetry(
        "fs_read_file_base64",
        () =>
          invoke<string>("fs_read_file_base64", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    realPath: (path, corr) =>
      invokeReadWithRetry("fs_real_path", () => invoke<string>("fs_real_path", { path }), corr),
    gitWorktreeCreate: (root, id) => invoke("git_worktree_create", { root, id }),
    gitWorktreeMerge: (root, id) => invoke("git_worktree_merge", { root, id }),
    gitWorktreeRemove: (root, id) => invoke("git_worktree_remove", { root, id }),
    deleteFile: (path) =>
      invoke("fs_delete_file", { path, workspaceRoot: rootForPath(path, scope) }),
    moveFile: (from, to) =>
      invoke("fs_move_file", {
        from,
        to,
        workspaceRoot: rootForPath(to, scope) || rootForPath(from, scope),
      }),
    grep: (path, pattern, options, corr) =>
      invokeReadWithRetry(
        "fs_grep",
        () =>
          invoke<GrepMatch[]>("fs_grep", {
            path,
            pattern,
            workspaceRoot: rootForPath(path, scope),
            options: options ?? null,
          }),
        corr,
      ),
    glob: (path, pattern, maxResults, corr) =>
      invokeReadWithRetry(
        "fs_glob",
        () =>
          invoke<GlobEntry[]>("fs_glob", {
            path,
            pattern,
            workspaceRoot: rootForPath(path, scope),
            maxResults: maxResults ?? null,
          }),
        corr,
      ),
    gitLog: (path, maxCount, corr) =>
      invokeReadWithRetry(
        "git_log",
        () =>
          invoke<GitCommitEntry[]>("git_log", {
            path,
            workspaceRoot: rootForPath(path, scope),
            maxCount: maxCount ?? null,
          }),
        corr,
      ),
    gitBranches: (path, corr) =>
      invokeReadWithRetry(
        "git_branches",
        () =>
          invoke<GitBranchesResult>("git_branches", {
            path,
            workspaceRoot: rootForPath(path, scope),
          }),
        corr,
      ),
    gitCheckout: (path, branch, create) =>
      invoke("git_checkout", {
        path,
        branch,
        create: create ?? false,
        workspaceRoot: rootForPath(path, scope),
      }),
    gitStage: (path, files) =>
      invoke("git_stage", { path, files, workspaceRoot: rootForPath(path, scope) }),
    gitUnstage: (path, files) =>
      invoke("git_unstage", { path, files, workspaceRoot: rootForPath(path, scope) }),
    gitCommit: (path, message) =>
      invoke("git_commit", { path, message, workspaceRoot: rootForPath(path, scope) }),
    gitDiscardFile: (path, file) =>
      invoke("git_discard_file", { path, file, workspaceRoot: rootForPath(path, scope) }),
    pluginInspectPackage: (folder) => invoke("plugin_inspect_package", { folder }),
    pluginInstallPackage: (folder, pluginId, version) =>
      invoke("plugin_install_package", { folder, pluginId, version }),
    pluginInstallGit: ({ url, pluginId, version, gitRef, subdir }) =>
      invoke("plugin_install_git", {
        url,
        gitRef: gitRef ?? null,
        subdir: subdir ?? null,
        pluginId,
        version,
      }),
    pluginReadAsset: (cachePath, relativePath) =>
      invoke("plugin_read_asset", { cachePath, relativePath }),
    pluginRemoveCache: (cachePath) => invoke("plugin_remove_cache", { cachePath }),
    pluginScanWorkspace: (workspaceRoot) => invoke("plugin_scan_workspace", { workspaceRoot }),
    pluginFetchMarketplace: (source) => invoke("plugin_fetch_marketplace", { source }),
    automationsValidateCron: (cronExpr) => invoke("automations_validate_cron", { cronExpr }),
    writeFile: (path, content) =>
      invoke("fs_write_file", { path, content, workspaceRoot: rootForPath(path, scope) }),
    listDir: (path, corr) =>
      invokeReadWithRetry(
        "fs_list_dir",
        () => invoke<FileInfo[]>("fs_list_dir", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    fileInfo: (path, corr) =>
      invokeReadWithRetry(
        "fs_file_info",
        () => invoke<FileInfo>("fs_file_info", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    applyPatch: (path, oldContent, newContent) =>
      invoke("fs_apply_patch", {
        path,
        oldContent,
        newContent,
        workspaceRoot: rootForPath(path, scope),
      }),
    searchFiles: (path, pattern, corr) =>
      invokeReadWithRetry(
        "fs_search_files",
        () =>
          invoke<string[]>("fs_search_files", {
            path,
            pattern,
            workspaceRoot: rootForPath(path, scope),
          }),
        corr,
      ),
    runCommand: async (cwd, program, args, timeoutMs, env) => {
      const commandId = crypto.randomUUID();
      const ownerScope = scopeCommandId;
      activeCommandIds.set(commandId, ownerScope);
      try {
        return await invoke("run_command", {
          commandId,
          cwd,
          program,
          args,
          timeoutMs,
          env: env ?? null,
          workspaceRoot: rootForPath(cwd, scope),
        });
      } catch (error) {
        // The Rust side rejects with the structured CommandExecutionError
        // (§9): { kind, program, cwd, environmentSource, message }. Normalize
        // it into an Error that keeps the "program not found: <program>"
        // message contract while carrying the structured fields for UI
        // deep-links (command environment diagnostics).
        throw normalizeCommandError(error);
      } finally {
        activeCommandIds.delete(commandId);
      }
    },
    cancelActiveCommands: async (targetScopeId) => {
      const effectiveScope = targetScopeId ?? scope?.commandScopeId;
      const commandIds = [...activeCommandIds.entries()]
        .filter(
          ([, owner]) =>
            !effectiveScope || owner === effectiveScope || owner.startsWith(`${effectiveScope}:`),
        )
        .map(([commandId]) => commandId);
      await Promise.all(commandIds.map((commandId) => invoke("cancel_command", { commandId })));
    },
    gitStatus: (path, corr) =>
      invokeReadWithRetry(
        "git_status",
        () =>
          invoke<GitStatusResult>("git_status", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    gitDiff: (path, staged, corr) =>
      invokeReadWithRetry(
        "git_diff",
        () =>
          invoke<string>("git_diff", {
            path,
            staged,
            workspaceRoot: rootForPath(path, scope),
          }),
        corr,
      ),
    createDirectory: (path) =>
      invoke("fs_create_directory", { path, workspaceRoot: rootForPath(path, scope) }),
    fileStat: (path, corr) =>
      invokeReadWithRetry(
        "fs_file_stat",
        () => invoke<FileStat>("fs_file_stat", { path, workspaceRoot: rootForPath(path, scope) }),
        corr,
      ),
    revealInFileManager: (path) =>
      invoke("fs_reveal_in_file_manager", { path, workspaceRoot: rootForPath(path, scope) }),
    createSnapshot: (filePath, runId) =>
      invoke("fs_create_snapshot", {
        filePath,
        runId,
        workspaceRoot: rootForPath(filePath, scope),
      }),
    sealSnapshot: (snapshotId, runId, filePath) =>
      invoke("fs_seal_snapshot", {
        snapshotId,
        runId,
        filePath,
        workspaceRoot: rootForPath(filePath, scope),
      }),
    restoreSnapshot: (snapshotId, runId, filePath) =>
      invoke("fs_restore_snapshot", {
        snapshotId,
        runId,
        filePath,
        workspaceRoot: rootForPath(filePath, scope),
      }),
  };
}

export const desktopStorage: DesktopStorageAdapter = createDesktopStorage();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class DesktopStructuredStorageAdapter implements StoragePort {
  searchKnowledge(tokens: readonly string[], baseIds: readonly string[]): Promise<unknown> {
    return invokeIdempotentWithRetry("knowledge_fts_search", () =>
      invoke("knowledge_fts_search", { tokens, baseIds }),
    );
  }

  read<T>(entity: EntityName, id: string): Promise<T | undefined> {
    return invoke<T | null>("entity_get", { entity, id }).then((value) => value ?? undefined);
  }

  readAll<T>(entity: EntityName): Promise<T[]> {
    return invoke<T[]>("entity_list", { entity });
  }

  async write<T>(entity: EntityName, id: string, data: T): Promise<void> {
    if (!isRecord(data)) throw new TypeError(`Storage entity ${entity} must be an object`);
    await invoke("entity_put", { entity, id, data });
  }

  async writeMany<T>(entity: EntityName, data: T[]): Promise<void> {
    if (!data.every(isRecord)) throw new TypeError(`Storage entity ${entity} must contain objects`);
    await invoke("entity_put_many", { entity, records: data });
  }

  async delete(entity: EntityName, id: string): Promise<void> {
    await invoke("entity_delete", { entity, id });
  }

  async deleteMany(entity: EntityName, ids: string[]): Promise<void> {
    await invoke("entity_delete_many", { entity, ids });
  }

  async clear(entity: EntityName): Promise<void> {
    await invoke("entity_clear", { entity });
  }

  async query<T>(entity: EntityName, filter: Partial<T>): Promise<T[]> {
    if (!isRecord(filter)) return [];
    const entries = Object.entries(filter);
    const records = await this.readAll<T>(entity);
    return records.filter(
      (record) => isRecord(record) && entries.every(([key, value]) => record[key] === value),
    );
  }

  async apply(mutations: StorageMutation[]): Promise<void> {
    await invoke("entity_apply", { mutations });
  }
}

export const desktopStructuredStorage = new DesktopStructuredStorageAdapter();
