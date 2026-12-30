/**
 * The workspace access contract shared by Evir's tools, agent loop, verification and
 * sub-agents — fulfilled by the desktop's Tauri adapter (src/runtime/desktop-storage-adapter.ts)
 * and by the VS Code extension's adapter (extensions/vscode/src/vscode-storage-adapter.ts).
 * Pure types: nothing here may import a host runtime.
 */
export interface FileInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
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

export interface GitStatusResult {
  is_repo: boolean;
  entries: GitStatusEntry[];
  branch: string | null;
}

export interface GitCommitEntry {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitBranchesResult {
  current: string | null;
  branches: string[];
}

export interface GrepOptions {
  isRegex?: boolean;
  ignoreCase?: boolean;
  include?: string;
  maxResults?: number;
  contextLines?: number;
}

export interface GrepMatch {
  file: string;
  lineNumber: number;
  line: string;
  before: string[];
  after: string[];
}

export interface GlobEntry {
  path: string;
  relativePath: string;
  modified: number | null;
}

export interface SnapshotResult {
  snapshot_id: string;
  file_path: string;
  existed: boolean;
  original_hash: string | null;
}

/** The subset of the desktop adapter the shared tools and agent loop actually use. */
export interface WorkspaceStoragePort {
  readFile(filePath: string, correlation?: unknown): Promise<string>;
  writeFile(filePath: string, content: string): Promise<void>;
  listDir(dirPath: string, correlation?: unknown): Promise<FileInfo[]>;
  fileStat(filePath: string, correlation?: unknown): Promise<FileStat>;
  searchFiles(dirPath: string, pattern: string, correlation?: unknown): Promise<string[]>;
  createDirectory(dirPath: string): Promise<void>;
  applyPatch(filePath: string, oldContent: string, newContent: string): Promise<void>;
  runCommand(
    cwd: string,
    program: string,
    args: string[],
    timeoutMs?: number,
  ): Promise<CommandResult>;
  gitStatus(dirPath: string, correlation?: unknown): Promise<GitStatusResult>;
  gitDiff(dirPath: string, staged: boolean, correlation?: unknown): Promise<string>;
  createSnapshot(filePath: string, runId: string): Promise<SnapshotResult>;
  sealSnapshot(snapshotId: string, runId: string, filePath: string): Promise<void>;
  restoreSnapshot(snapshotId: string, runId: string, filePath: string): Promise<boolean>;
  /** Kill commands this adapter started and is still running (optionally scoped to one run/conversation). */
  cancelActiveCommands(scopeId?: string): Promise<void>;
  realPath(filePath: string, correlation?: unknown): Promise<string>;
  gitWorktreeCreate(root: string, id: string): Promise<string>;
  gitWorktreeMerge(root: string, id: string): Promise<void>;
  gitWorktreeRemove(root: string, id: string): Promise<void>;
  deleteFile?(filePath: string): Promise<void>;
  moveFile?(from: string, to: string): Promise<void>;
  grep?(
    dirPath: string,
    pattern: string,
    options?: GrepOptions,
    correlation?: unknown,
  ): Promise<GrepMatch[]>;
  glob?(
    dirPath: string,
    pattern: string,
    maxResults?: number,
    correlation?: unknown,
  ): Promise<GlobEntry[]>;
  gitLog?(dirPath: string, maxCount?: number, correlation?: unknown): Promise<GitCommitEntry[]>;
  gitBranches?(dirPath: string, correlation?: unknown): Promise<GitBranchesResult>;
  gitCheckout?(dirPath: string, branch: string, create?: boolean): Promise<void>;
  gitStage?(dirPath: string, files: string[]): Promise<void>;
  gitUnstage?(dirPath: string, files: string[]): Promise<void>;
  gitCommit?(dirPath: string, message: string): Promise<string>;
  gitDiscardFile?(dirPath: string, file: string): Promise<void>;
}
