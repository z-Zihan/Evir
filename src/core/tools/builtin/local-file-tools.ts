import { z } from "zod";
import type { ToolCallContext, ToolDefinition, ToolResult } from "../../providers/tool-registry";
import type { EvirRuntime } from "../../../runtime/types";
import { redactLogValue } from "../../logging/redaction";
import { logger } from "../../logging/logger";
import { TOOL_NOT_AVAILABLE } from "../tool-executor";
import { commandRiskLevel, describeCommandRisk } from "../../security/command-risk";
import { searchProjectDocs } from "./project-doc-search";

export const PATH_BLOCKED = "path_blocked";

function homeDir(): string {
  if (typeof process !== "undefined" && process.env?.HOME) return process.env.HOME;
  if (typeof process !== "undefined" && process.env?.USERPROFILE) return process.env.USERPROFILE;
  return "/";
}

function validatePath(path: string): string | undefined {
  if (!path) return undefined;
  if (!path.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(path)) return undefined;
  const resolved = path.replace(/\/+$/, "").replace(/\\/g, "/");
  if (resolved.split("/").some((segment) => segment === "..")) return undefined;
  const home = homeDir();
  const blockedPrefixes = [
    `${home}/.ssh`,
    `${home}/.gnupg`,
    "/etc",
    "/System",
    "/usr",
    "/bin",
    "/sbin",
    "/var",
    "/private/etc",
    `${home}/Library/Keychains`,
  ];
  for (const blocked of blockedPrefixes) {
    if (resolved === blocked || resolved.startsWith(`${blocked}/`)) return undefined;
  }
  return resolved;
}

function pathWithinRoot(path: string, root: string): boolean {
  const toComparable = (value: string) =>
    /^[A-Za-z]:\//.test(value) ? value.toLowerCase() : value;
  const pathValue = toComparable(path);
  const rootValue = toComparable(root);
  return pathValue === rootValue || pathValue.startsWith(`${rootValue}/`);
}

export function validateWorkspacePath(path: string, runtime: EvirRuntime): string | undefined {
  const safeRoot = validatePath(runtime.getWorkspaceRoot?.() ?? "");
  if (!safeRoot || !path) return undefined;

  const normalizedInput = path.replace(/\\/g, "/");
  const isAbsolute = normalizedInput.startsWith("/") || /^[A-Za-z]:\//.test(normalizedInput);
  let safePath: string | undefined;
  if (isAbsolute) {
    safePath = validatePath(normalizedInput);
  } else {
    if (/^[A-Za-z]:/.test(normalizedInput)) return undefined;
    const segments = normalizedInput.split("/");
    if (segments.some((segment) => segment === "..")) return undefined;
    const relativeSegments = segments.filter((segment) => segment !== "" && segment !== ".");
    const rootSegments = safeRoot.split("/").filter(Boolean);
    const workspaceName = rootSegments.at(-1);
    const isWindowsRoot = /^[A-Za-z]:\//.test(safeRoot);
    if (
      workspaceName &&
      relativeSegments[0] &&
      (isWindowsRoot
        ? relativeSegments[0].toLowerCase() === workspaceName.toLowerCase()
        : relativeSegments[0] === workspaceName)
    ) {
      relativeSegments.shift();
    }
    safePath = validatePath(
      relativeSegments.length > 0 ? `${safeRoot}/${relativeSegments.join("/")}` : safeRoot,
    );
  }
  if (!safePath) return undefined;
  // Full Access lifts the path boundary the user granted explicitly; blocked
  // system prefixes still apply via validatePath above.
  if (runtime.permissionContext?.profile === "full") return safePath;
  const grantedRoots = runtime.permissionContext?.roots ?? [safeRoot];
  return grantedRoots.some((root) => pathWithinRoot(safePath, root)) ? safePath : undefined;
}

function pathBlocked(): ToolResult {
  return { success: false, output: "Path not allowed", error: PATH_BLOCKED };
}

const pathArgsSchema = z.object({ path: z.string().min(1) }).strict();
const readFileArgsSchema = pathArgsSchema
  .extend({
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(2_000).optional(),
  })
  .strict();
const writeArgsSchema = pathArgsSchema.extend({ content: z.string() }).strict();
const patchArgsSchema = z
  .object({
    path: z.string().min(1),
    old_content: z.string().optional(),
    new_content: z.string().optional(),
    replace_all: z.boolean().optional(),
    hunks: z
      .array(
        z
          .object({
            old_content: z.string(),
            new_content: z.string(),
            replace_all: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1)
      .optional(),
  })
  .strict();
const searchArgsSchema = z.object({ path: z.string().min(1), pattern: z.string().min(1) }).strict();
const commandArgsSchema = z
  .object({
    cwd: z.string().min(1),
    program: z.string().min(1),
    args: z.array(z.string()).default([]),
    timeout_ms: z.number().optional(),
  })
  .strict();
const gitArgsSchema = z.object({ path: z.string().min(1) }).strict();
const gitDiffArgsSchema = z
  .object({ path: z.string().min(1), staged: z.boolean().default(false) })
  .strict();

const pathJsonSchema = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Path inside the selected workspace; relative paths resolve from its root",
    },
  },
  required: ["path"],
  additionalProperties: false,
};

function unavailable(): ToolResult {
  return {
    success: false,
    output: "This tool is not available in browser mode.",
    error: TOOL_NOT_AVAILABLE,
  };
}

function toolError(error: unknown): ToolResult {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Local file operation failed";
  const redactedMessage = redactLogValue(rawMessage);
  return {
    success: false,
    output:
      typeof redactedMessage === "string"
        ? redactedMessage.slice(0, 1_000)
        : "Local file operation failed",
    error: "tool_error",
  };
}

async function contentHash(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function rememberFileRead(path: string, content: string, hash: string, runtime: EvirRuntime): void {
  if (!runtime.agentRun) return;
  const reference = {
    path,
    contentHash: hash,
    lastReadAt: Date.now(),
    summary: `Read ${new TextEncoder().encode(content).byteLength} bytes`,
    stale: false,
  };
  runtime.agentRun.fileReferences = [
    ...runtime.agentRun.fileReferences.filter(({ path: existingPath }) => existingPath !== path),
    reference,
  ];
}

function markFileReferenceStale(path: string, runtime: EvirRuntime): void {
  if (!runtime.agentRun) return;
  const existing = runtime.agentRun.fileReferences.find(
    ({ path: existingPath }) => existingPath === path,
  );
  if (existing) existing.stale = true;
}

async function snapshotBeforeMutation(
  path: string,
  runtime: EvirRuntime,
): Promise<ToolResult | undefined> {
  if (runtime.mode !== "agent" || !runtime.storage || !runtime.agentRun) return undefined;
  if (runtime.agentRun.snapshots.some(({ file_path: filePath }) => filePath === path)) {
    return undefined;
  }
  try {
    const snapshot = await runtime.storage.createSnapshot(path, runtime.agentRun.id);
    runtime.agentRun.snapshots.push(snapshot);
    return undefined;
  } catch (error) {
    return {
      success: false,
      output: error instanceof Error ? error.message : "Failed to create safety snapshot",
      error: "snapshot_failed",
    };
  }
}

async function sealMutationSnapshot(
  path: string,
  runtime: EvirRuntime,
): Promise<ToolResult | undefined> {
  if (runtime.mode !== "agent" || !runtime.storage || !runtime.agentRun) return undefined;
  const snapshot = runtime.agentRun.snapshots.find(({ file_path: filePath }) => filePath === path);
  if (!snapshot) return undefined;
  try {
    await runtime.storage.sealSnapshot(snapshot.snapshot_id, runtime.agentRun.id, path);
    return undefined;
  } catch (error) {
    return {
      success: false,
      output: error instanceof Error ? error.message : "Failed to seal safety snapshot",
      error: "snapshot_seal_failed",
    };
  }
}

async function readFile(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = readFileArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const content = await runtime.storage.readFile(safePath, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    const hash = await contentHash(content);
    rememberFileRead(safePath, content, hash, runtime);
    if (parsed.data.offset !== undefined || parsed.data.limit !== undefined) {
      const allLines = content.split("\n");
      const totalLines = allLines.length;
      const startLine = Math.min(parsed.data.offset ?? 1, Math.max(1, totalLines));
      const lineLimit = parsed.data.limit ?? 200;
      const slice = allLines.slice(startLine - 1, startLine - 1 + lineLimit);
      const endLine = startLine + slice.length - 1;
      const numbered = slice
        .map((line, index) => `${String(startLine + index).padStart(5, " ")}\t${line}`)
        .join("\n");
      const trailer =
        endLine < totalLines
          ? `\n\n[evir:file lines=${startLine}-${endLine}/${totalLines} sha256=${hash} — pass offset=${endLine + 1} to read more]`
          : `\n\n[evir:file lines=${startLine}-${endLine}/${totalLines} sha256=${hash}]`;
      return { success: true, output: `${numbered}${trailer}` };
    }
    const output = content.length > 10_000 ? `${content.slice(0, 10_000)}\n... truncated` : content;
    return { success: true, output: `${output}\n\n[evir:file sha256=${hash}]` };
  } catch (error) {
    return toolError(error);
  }
}

async function listDirectory(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  const dbg = (step: string, extra?: string) =>
    logger.debug("tool", `listdir.${step}`, {
      step,
      args,
      profile: runtime.permissionContext?.profile ?? null,
      ...(extra === undefined ? {} : { extra: extra.slice(0, 200) }),
    });
  dbg("enter");
  if (!runtime.storage) return unavailable();
  const parsed = pathArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  dbg("validated", safePath);
  if (!safePath) return pathBlocked();
  try {
    dbg("invoke");
    const entries = await runtime.storage.listDir(safePath, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    dbg("done", String(entries.length));
    const names = entries.slice(0, 200).map((entry) => `${entry.name}${entry.is_dir ? "/" : ""}`);
    if (entries.length > 200) names.push("... truncated");
    return { success: true, output: names.join("\n") };
  } catch (error) {
    dbg("error", error instanceof Error ? error.message : "list failed");
    return toolError(error);
  }
}

async function writeFile(args: Record<string, unknown>, runtime: EvirRuntime): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = writeArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const snapshotError = await snapshotBeforeMutation(safePath, runtime);
    if (snapshotError) return snapshotError;
    await runtime.storage.writeFile(safePath, parsed.data.content);
    const sealError = await sealMutationSnapshot(safePath, runtime);
    if (sealError) return sealError;
    markFileReferenceStale(safePath, runtime);
    const bytes = new TextEncoder().encode(parsed.data.content).byteLength;
    return { success: true, output: `wrote ${bytes} bytes to ${safePath}` };
  } catch (error) {
    return toolError(error);
  }
}

async function applyPatch(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = patchArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  const hunks = parsed.data.hunks
    ? parsed.data.hunks
    : parsed.data.old_content !== undefined && parsed.data.new_content !== undefined
      ? [
          {
            old_content: parsed.data.old_content,
            new_content: parsed.data.new_content,
            replace_all: parsed.data.replace_all,
          },
        ]
      : [];
  if (hunks.length === 0) {
    return toolError(
      new Error(
        "Invalid arguments: apply_patch requires old_content/new_content or non-empty hunks",
      ),
    );
  }
  const isSingleSimpleHunk =
    hunks.length === 1 && !hunks[0]!.replace_all && parsed.data.hunks === undefined;
  try {
    const snapshotError = await snapshotBeforeMutation(safePath, runtime);
    if (snapshotError) return snapshotError;
    if (isSingleSimpleHunk) {
      await runtime.storage.applyPatch(safePath, hunks[0]!.old_content, hunks[0]!.new_content);
    } else {
      let content = await runtime.storage.readFile(safePath);
      for (const [index, hunk] of hunks.entries()) {
        if (!content.includes(hunk.old_content)) {
          return toolError(
            new Error(`old_content not found in file for hunk ${index + 1} — patch aborted`),
          );
        }
        content = hunk.replace_all
          ? content.split(hunk.old_content).join(hunk.new_content)
          : content.replace(hunk.old_content, hunk.new_content);
      }
      await runtime.storage.writeFile(safePath, content);
    }
    const sealError = await sealMutationSnapshot(safePath, runtime);
    if (sealError) return sealError;
    markFileReferenceStale(safePath, runtime);
    return {
      success: true,
      output: isSingleSimpleHunk
        ? `patched ${safePath}`
        : `patched ${safePath} (${hunks.length} hunk${hunks.length === 1 ? "" : "s"})`,
    };
  } catch (error) {
    return toolError(error);
  }
}

async function searchFiles(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = searchArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const corr = { runId: runtime.agentRun?.id ?? null, ...(call ?? {}) };
    const results = await runtime.storage.searchFiles(safePath, parsed.data.pattern, corr);
    return { success: true, output: results.join("\n") || "no matches" };
  } catch (error) {
    return toolError(error);
  }
}

/** Project knowledge v1: deterministic full-text search over project docs
 * (markdown/ADR/README) — no vector DB, per docs/advanced-agent-capabilities-plan.md. */
async function searchDocs(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = searchArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const corr = { runId: runtime.agentRun?.id ?? null, ...(call ?? {}) };
    const output = await searchProjectDocs(
      runtime.storage,
      safePath,
      parsed.data.pattern,
      corr,
      signal,
    );
    return { success: true, output };
  } catch (error) {
    if (signal?.aborted) return { success: false, output: "Aborted", error: "aborted" };
    return toolError(error);
  }
}

async function runCommand(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = commandArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safeCwd = validateWorkspacePath(parsed.data.cwd, runtime);
  if (!safeCwd) return pathBlocked();
  try {
    const result = await runtime.storage.runCommand(
      safeCwd,
      parsed.data.program,
      parsed.data.args,
      parsed.data.timeout_ms,
    );
    const output = `exit_code: ${result.exit_code ?? "N/A"}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`;
    return {
      success: result.success,
      output,
      // The command ran and reported a programmatic outcome; keep the honest
      // exit code so consumers can tell "command failed" from "tool failed".
      ...(result.exit_code !== null && result.exit_code !== undefined
        ? { exitCode: result.exit_code }
        : {}),
    };
  } catch (error) {
    // A missing binary surfaces as the structured Rust error (§9), normalized
    // by the storage adapter into an Error carrying `commandError` and the
    // legacy "program not found:" prefix — map it to a distinct error code so
    // the UI can explain it (command environment) instead of a raw io string.
    const message = error instanceof Error ? error.message : String(error);
    const structured = (error as { commandError?: { kind?: string } })?.commandError;
    if (structured?.kind === "command_not_found" || message.startsWith("program not found:")) {
      return {
        success: false,
        output: `${message}\nThe program is not on the resolved command PATH.`,
        error: "command_not_found",
      };
    }
    return toolError(error);
  }
}

async function gitStatus(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = gitArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const result = await runtime.storage.gitStatus(safePath, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    if (!result.is_repo) return { success: true, output: "Not a git repository" };
    const lines = result.entries.map((e) => `${e.status}\t${e.file}`);
    const branchLine = `branch: ${result.branch ?? "unknown"}`;
    return {
      success: true,
      output: lines.length > 0 ? `${branchLine}\n${lines.join("\n")}` : branchLine,
    };
  } catch (error) {
    return toolError(error);
  }
}

async function gitDiff(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = gitDiffArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const diff = await runtime.storage.gitDiff(safePath, parsed.data.staged, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    return { success: true, output: diff || "no changes" };
  } catch (error) {
    return toolError(error);
  }
}

async function createDirectory(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = pathArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    await runtime.storage.createDirectory(safePath);
    return { success: true, output: `created directory: ${safePath}` };
  } catch (error) {
    return toolError(error);
  }
}

// §Output attribution: commands and scripts can produce deliverables the
// snapshot chain cannot see (a python plot, an exported PDF). The model may
// register them through this tool, but the registration is only accepted when
// the file actually exists inside the workspace — the runtime verifies the
// evidence, never the model's word.
const reportOutputArgsSchema = z.object({ path: z.string().min(1) }).strict();

async function reportOutput(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = reportOutputArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const stat = await runtime.storage.fileStat(safePath, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    if (!stat.exists || !stat.is_file) {
      return {
        success: false,
        output: `reported output not found: ${parsed.data.path}`,
        error: "output_not_found",
      };
    }
    return {
      success: true,
      output: JSON.stringify({ reported: true, path: safePath, size: stat.size }, null, 2),
    };
  } catch (error) {
    return toolError(error);
  }
}

async function fileStat(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = pathArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const stat = await runtime.storage.fileStat(safePath, {
      runId: runtime.agentRun?.id ?? null,
      ...(call ?? {}),
    });
    return { success: true, output: JSON.stringify(stat, null, 2) };
  } catch (error) {
    return toolError(error);
  }
}

const snapshotArgsSchema = z
  .object({ file_path: z.string().min(1), run_id: z.string().min(1) })
  .strict();
const restoreArgsSchema = z
  .object({
    snapshot_id: z.string().min(1),
    run_id: z.string().min(1),
    file_path: z.string().min(1),
  })
  .strict();

async function createSnapshot(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = snapshotArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.file_path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const result = await runtime.storage.createSnapshot(safePath, parsed.data.run_id);
    return { success: true, output: `snapshot created: ${result.snapshot_id}` };
  } catch (error) {
    return toolError(error);
  }
}

async function restoreSnapshot(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
): Promise<ToolResult> {
  if (!runtime.storage) return unavailable();
  const parsed = restoreArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.file_path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const ok = await runtime.storage.restoreSnapshot(
      parsed.data.snapshot_id,
      parsed.data.run_id,
      safePath,
    );
    return { success: ok, output: ok ? "file restored from snapshot" : "restore failed" };
  } catch (error) {
    return toolError(error);
  }
}

export const LOCAL_FILE_TOOLS: readonly ToolDefinition[] = [
  {
    id: "read_file",
    name: "read_file",
    description:
      "Read text from a file inside the selected workspace. For files longer than ~250 lines, pass offset (1-based line number) and limit to paginate with line numbers.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        ...pathJsonSchema.properties,
        offset: {
          type: "integer",
          minimum: 1,
          description: "Optional 1-based starting line number for paginated reading",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 2000,
          description: "Optional maximum lines to return when paginating (default 200)",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: readFile,
  },
  {
    id: "list_directory",
    name: "list_directory",
    description: "List files and directories at a path inside the selected workspace.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: pathJsonSchema,
    execute: listDirectory,
  },
  {
    id: "write_file",
    name: "write_file",
    description: "Write text content to a path inside the selected workspace.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "filesystem",
    schema: {
      ...pathJsonSchema,
      properties: {
        ...pathJsonSchema.properties,
        content: { type: "string", description: "Complete text content to write" },
      },
      required: ["path", "content"],
    },
    execute: writeFile,
  },
  {
    id: "apply_patch",
    name: "apply_patch",
    description:
      "Apply one or more search-and-replace hunks to a file inside the selected workspace. Supports multi-hunk atomic updates and replace_all.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path inside the selected workspace; relative paths are supported",
        },
        old_content: { type: "string", description: "Exact text to find (single-hunk form)" },
        new_content: { type: "string", description: "Replacement text (single-hunk form)" },
        replace_all: {
          type: "boolean",
          description: "Replace every occurrence instead of only the first",
        },
        hunks: {
          type: "array",
          description: "Ordered list of search/replace hunks to apply atomically to one file",
          items: {
            type: "object",
            properties: {
              old_content: { type: "string" },
              new_content: { type: "string" },
              replace_all: { type: "boolean" },
            },
            required: ["old_content", "new_content"],
            additionalProperties: false,
          },
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: applyPatch,
  },
  {
    id: "search_files",
    name: "search_files",
    description: "Search for files by name pattern in a directory tree (max depth 5).",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path inside the selected workspace" },
        pattern: { type: "string", description: "File name pattern (case-insensitive substring)" },
      },
      required: ["path", "pattern"],
      additionalProperties: false,
    },
    execute: searchFiles,
  },
  {
    id: "search_docs",
    name: "search_docs",
    description:
      "Full-text search across project documentation (markdown/ADR/README/txt) with file:line results. Use for design history, PRD, and architecture questions before reading source.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path inside the selected workspace" },
        pattern: { type: "string", description: "Case-insensitive text to find" },
      },
      required: ["path", "pattern"],
      additionalProperties: false,
    },
    execute: searchDocs,
  },
  {
    id: "run_command",
    name: "run_command",
    description:
      "Execute a program with arguments in the workspace directory. Uses argument array (no shell interpolation). Publishing, privilege escalation, remote access and inline interpreter code always require explicit approval.",
    source: "evir-local",
    riskLevel: "L3",
    // P0-1: the workspace profile auto-approves L3 by cwd alone; resolve publishing /
    // sudo / remote / inline-code calls to L4 so they always stop for approval.
    resolveRiskLevel: commandRiskLevel,
    approval: {
      target: "a program in the workspace",
      impact: "local-process-access",
      reversible: false,
    },
    resolveApproval: (args) => {
      const program = typeof args.program === "string" ? args.program : "";
      const argv = Array.isArray(args.args) ? args.args.map(String) : [];
      const high = commandRiskLevel(args) === "L4";
      return {
        target: `${[program, ...argv].join(" ")}${high ? ` — ${describeCommandRisk(args)}` : ""}`,
        impact: "local-process-access",
        reversible: false,
      };
    },
    requiredCapability: "terminal",
    schema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Working directory inside the selected workspace" },
        program: { type: "string", description: "Program to execute (e.g. 'npm', 'git', 'cargo')" },
        args: { type: "array", items: { type: "string" }, description: "Arguments array" },
        timeout_ms: { type: "number", description: "Timeout in milliseconds (default 30000)" },
      },
      required: ["cwd", "program", "args"],
      additionalProperties: false,
    },
    execute: runCommand,
  },
  {
    id: "git_status",
    name: "git_status",
    description: "Get git status for a directory. Returns branch and modified files.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "git",
    schema: pathJsonSchema,
    execute: gitStatus,
  },
  {
    id: "git_diff",
    name: "git_diff",
    description: "Get git diff for a directory. Returns unified diff text.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "git",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path inside the selected workspace" },
        staged: { type: "boolean", description: "Show staged changes (default false)" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: gitDiff,
  },
  {
    id: "create_directory",
    name: "create_directory",
    description: "Create a directory and all parent directories.",
    source: "evir-local",
    riskLevel: "L2",
    requiredCapability: "filesystem",
    schema: pathJsonSchema,
    execute: createDirectory,
  },
  {
    id: "file_stat",
    name: "file_stat",
    description: "Get file metadata (size, modified time, type, symlink status).",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: pathJsonSchema,
    execute: fileStat,
  },
  {
    id: "report_output",
    name: "report_output",
    description:
      "Register a file as a task output (deliverable) for this run. Use it after a command or script produced a file the user should find in Outputs. The file must already exist inside the workspace; registration fails otherwise.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: pathJsonSchema,
    execute: reportOutput,
  },
  {
    id: "create_snapshot",
    name: "create_snapshot",
    description:
      "Create a snapshot of a file before modification. Returns snapshot_id for later restore.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "File path inside the selected workspace" },
        run_id: { type: "string", description: "Agent run ID" },
      },
      required: ["file_path", "run_id"],
      additionalProperties: false,
    },
    execute: createSnapshot,
  },
  {
    id: "restore_snapshot",
    name: "restore_snapshot",
    description: "Restore a file from a previously created snapshot.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "filesystem",
    schema: {
      type: "object",
      properties: {
        snapshot_id: { type: "string" },
        run_id: { type: "string" },
        file_path: { type: "string", description: "File path inside the selected workspace" },
      },
      required: ["snapshot_id", "run_id", "file_path"],
      additionalProperties: false,
    },
    execute: restoreSnapshot,
  },
];
