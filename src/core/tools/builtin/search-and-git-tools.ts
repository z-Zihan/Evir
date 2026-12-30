import { z } from "zod";
import type { ToolApprovalDetails, ToolDefinition } from "../../providers/tool-registry";
import type { EvirRuntime } from "../../../runtime/types";
import { TOOL_NOT_AVAILABLE } from "../tool-executor";

function unavailable() {
  return {
    success: false,
    output: "This tool requires the Evir desktop application.",
    error: TOOL_NOT_AVAILABLE,
  };
}

function toolError(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  const redacted = raw
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  const output = redacted.length > 1_000 ? `${redacted.slice(0, 1_000)}...` : redacted;
  return { success: false, output, error: "tool_error" };
}

function pathBlocked() {
  return {
    success: false,
    output: "Path is outside the active workspace boundary.",
    error: "path_outside_workspace",
  };
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
}

function normalizeForBoundary(path: string): string {
  const segments: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0 || segments[segments.length - 1] === "..") {
        return "";
      }
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  const prefix = path.startsWith("/") ? "/" : /^[A-Za-z]:/.test(path) ? `${path.slice(0, 2)}/` : "";
  return `${prefix}${segments.join("/")}`;
}

function isWithinRoot(candidate: string, root: string): boolean {
  const normalizedCandidate = normalizeForBoundary(candidate).toLowerCase();
  const normalizedRoot = normalizeForBoundary(root).replace(/\/+$/, "").toLowerCase();
  if (!normalizedCandidate || !normalizedRoot) return false;
  return (
    normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}/`)
  );
}

function validateWorkspacePath(rawPath: string, runtime: EvirRuntime): string | null {
  if (runtime.permissionContext?.profile === "full") {
    return isAbsolutePath(rawPath) ? normalizeForBoundary(rawPath) : null;
  }
  const root = runtime.getWorkspaceRoot?.() ?? runtime.permissionContext?.roots[0] ?? null;
  if (!root) return null;
  const resolved = isAbsolutePath(rawPath)
    ? normalizeForBoundary(rawPath)
    : normalizeForBoundary(`${root.replace(/[/\\]+$/, "")}/${rawPath.replace(/^[/\\]+/, "")}`);
  if (!resolved) return null;
  const allowedRoots =
    runtime.permissionContext && runtime.permissionContext.roots.length > 0
      ? runtime.permissionContext.roots
      : [root];
  return allowedRoots.some((allowed) => isWithinRoot(resolved, allowed)) ? resolved : null;
}

function formatGrepOutput(
  matches: Array<{
    file: string;
    lineNumber: number;
    line: string;
    before: string[];
    after: string[];
  }>,
): string {
  if (matches.length === 0) return "no matches";
  const lines: string[] = [];
  for (const match of matches) {
    if (match.before.length > 0) {
      match.before.forEach((text, idx) => {
        const lineNo = match.lineNumber - match.before.length + idx;
        lines.push(`${match.file}:${lineNo}- ${text}`);
      });
    }
    lines.push(`${match.file}:${match.lineNumber}: ${match.line}`);
    if (match.after.length > 0) {
      match.after.forEach((text, idx) => {
        const lineNo = match.lineNumber + 1 + idx;
        lines.push(`${match.file}:${lineNo}- ${text}`);
      });
    }
  }
  return lines.join("\n");
}

const grepArgsSchema = z.object({
  path: z.string().min(1),
  pattern: z.string().min(1),
  is_regex: z.boolean().optional(),
  ignore_case: z.boolean().optional(),
  include: z.string().optional(),
  max_results: z.number().int().min(1).max(500).optional(),
  context_lines: z.number().int().min(0).max(5).optional(),
});

const globArgsSchema = z.object({
  path: z.string().min(1),
  pattern: z.string().min(1),
  max_results: z.number().int().min(1).max(1000).optional(),
});

const deleteFileArgsSchema = z.object({
  path: z.string().min(1),
});

const moveFileArgsSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
});

const gitLogArgsSchema = z.object({
  path: z.string().min(1),
  max_count: z.number().int().min(1).max(100).optional(),
});

const gitBranchArgsSchema = z.object({
  path: z.string().min(1),
  branch: z.string().min(1).optional(),
  create: z.boolean().optional(),
});

const gitStageArgsSchema = z.object({
  path: z.string().min(1),
  files: z.array(z.string().min(1)).default([]),
});

const gitCommitArgsSchema = z.object({
  path: z.string().min(1),
  message: z.string().min(1),
});

async function grepTool(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: unknown,
) {
  if (!runtime.storage?.grep) return unavailable();
  const parsed = grepArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const matches = await runtime.storage.grep(
      safePath,
      parsed.data.pattern,
      {
        ...(parsed.data.is_regex !== undefined ? { isRegex: parsed.data.is_regex } : {}),
        ...(parsed.data.ignore_case !== undefined ? { ignoreCase: parsed.data.ignore_case } : {}),
        ...(parsed.data.include !== undefined ? { include: parsed.data.include } : {}),
        ...(parsed.data.max_results !== undefined ? { maxResults: parsed.data.max_results } : {}),
        ...(parsed.data.context_lines !== undefined
          ? { contextLines: parsed.data.context_lines }
          : {}),
      },
      { runId: runtime.agentRun?.id ?? null, ...(typeof call === "object" && call ? call : {}) },
    );
    return { success: true, output: formatGrepOutput(matches) };
  } catch (error) {
    return toolError(error);
  }
}

async function globTool(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: unknown,
) {
  if (!runtime.storage?.glob) return unavailable();
  const parsed = globArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const entries = await runtime.storage.glob(
      safePath,
      parsed.data.pattern,
      parsed.data.max_results,
      { runId: runtime.agentRun?.id ?? null, ...(typeof call === "object" && call ? call : {}) },
    );
    if (entries.length === 0) return { success: true, output: "no matches" };
    return {
      success: true,
      output: entries.map((entry) => entry.relativePath).join("\n"),
    };
  } catch (error) {
    return toolError(error);
  }
}

async function deleteFileTool(args: Record<string, unknown>, runtime: EvirRuntime) {
  if (!runtime.storage?.deleteFile) return unavailable();
  const parsed = deleteFileArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    await runtime.storage.deleteFile(safePath);
    return { success: true, output: `deleted ${safePath}` };
  } catch (error) {
    return toolError(error);
  }
}

async function moveFileTool(args: Record<string, unknown>, runtime: EvirRuntime) {
  if (!runtime.storage?.moveFile) return unavailable();
  const parsed = moveFileArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safeFrom = validateWorkspacePath(parsed.data.from, runtime);
  const safeTo = validateWorkspacePath(parsed.data.to, runtime);
  if (!safeFrom || !safeTo) return pathBlocked();
  try {
    await runtime.storage.moveFile(safeFrom, safeTo);
    return { success: true, output: `moved ${safeFrom} -> ${safeTo}` };
  } catch (error) {
    return toolError(error);
  }
}

async function gitLogTool(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  _signal?: AbortSignal,
  call?: unknown,
) {
  if (!runtime.storage?.gitLog) return unavailable();
  const parsed = gitLogArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const entries = await runtime.storage.gitLog(safePath, parsed.data.max_count, {
      runId: runtime.agentRun?.id ?? null,
      ...(typeof call === "object" && call ? call : {}),
    });
    if (entries.length === 0) return { success: true, output: "no commits" };
    return {
      success: true,
      output: entries
        .map((entry) => `${entry.shortHash} ${entry.date} ${entry.author} — ${entry.subject}`)
        .join("\n"),
    };
  } catch (error) {
    return toolError(error);
  }
}

async function gitBranchTool(args: Record<string, unknown>, runtime: EvirRuntime) {
  if (!runtime.storage?.gitBranches) return unavailable();
  const parsed = gitBranchArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    if (!parsed.data.branch) {
      const info = await runtime.storage.gitBranches(safePath);
      if (!info.current && info.branches.length === 0) {
        return { success: true, output: "Not a git repository" };
      }
      const lines = info.branches.map((name) => `${name === info.current ? "* " : "  "}${name}`);
      return { success: true, output: lines.join("\n") };
    }
    if (!runtime.storage.gitCheckout) return unavailable();
    await runtime.storage.gitCheckout(safePath, parsed.data.branch, parsed.data.create);
    return {
      success: true,
      output: `${parsed.data.create ? "created and switched to" : "switched to"} branch ${parsed.data.branch}`,
    };
  } catch (error) {
    return toolError(error);
  }
}

async function gitStageTool(args: Record<string, unknown>, runtime: EvirRuntime) {
  if (!runtime.storage?.gitStage) return unavailable();
  const parsed = gitStageArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    await runtime.storage.gitStage(safePath, parsed.data.files);
    return {
      success: true,
      output:
        parsed.data.files.length > 0
          ? `staged ${parsed.data.files.join(", ")}`
          : "staged all workspace changes",
    };
  } catch (error) {
    return toolError(error);
  }
}

async function gitCommitTool(args: Record<string, unknown>, runtime: EvirRuntime) {
  if (!runtime.storage?.gitCommit) return unavailable();
  const parsed = gitCommitArgsSchema.safeParse(args);
  if (!parsed.success) return toolError(new Error(parsed.error.issues[0]?.message));
  const safePath = validateWorkspacePath(parsed.data.path, runtime);
  if (!safePath) return pathBlocked();
  try {
    const output = await runtime.storage.gitCommit(safePath, parsed.data.message);
    return { success: true, output: output.trim() || "commit created" };
  } catch (error) {
    return toolError(error);
  }
}

const gitWriteApproval: ToolApprovalDetails = {
  target: "workspace git repository",
  impact: "local-process-access",
  reversible: true,
};

export const SEARCH_AND_GIT_TOOLS: ToolDefinition[] = [
  {
    id: "grep",
    name: "grep",
    description:
      "Search source code contents across the workspace using .gitignore-aware native regex/literal matching with optional context lines.",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace root or subdirectory to search" },
        pattern: { type: "string", description: "Regex or literal pattern to search for" },
        is_regex: { type: "boolean", description: "Interpret pattern as regex (default true)" },
        ignore_case: { type: "boolean", description: "Case-insensitive search (default false)" },
        include: { type: "string", description: "Optional glob filter, e.g. '*.ts'" },
        max_results: { type: "integer", description: "Maximum matching lines (default 150)" },
        context_lines: { type: "integer", description: "Context lines before and after (0-5)" },
      },
      required: ["path", "pattern"],
    },
    execute: grepTool,
  },
  {
    id: "glob",
    name: "glob",
    description:
      "Find files matching a glob pattern (e.g. 'src/**/*.ts') while respecting .gitignore.",
    riskLevel: "L1",
    requiredCapability: "filesystem",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Workspace root or subdirectory" },
        pattern: { type: "string", description: "Glob pattern such as '**/*.ts' or 'src/*.tsx'" },
        max_results: { type: "integer", description: "Maximum files to return (default 400)" },
      },
      required: ["path", "pattern"],
    },
    execute: globTool,
  },
  {
    id: "delete_file",
    name: "delete_file",
    description: "Delete a single regular file inside the workspace.",
    riskLevel: "L3",
    requiredCapability: "filesystem",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to delete inside the workspace" },
      },
      required: ["path"],
    },
    execute: deleteFileTool,
  },
  {
    id: "move_file",
    name: "move_file",
    description: "Move or rename a file inside the workspace.",
    riskLevel: "L3",
    requiredCapability: "filesystem",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Existing file path" },
        to: { type: "string", description: "New destination file path" },
      },
      required: ["from", "to"],
    },
    execute: moveFileTool,
  },
  {
    id: "git_log",
    name: "git_log",
    description: "Inspect recent git commits in the workspace repository.",
    riskLevel: "L1",
    requiredCapability: "git",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path inside the git repository" },
        max_count: { type: "integer", description: "Maximum commits to return (default 20)" },
      },
      required: ["path"],
    },
    execute: gitLogTool,
  },
  {
    id: "git_branch",
    name: "git_branch",
    description: "List local git branches, or switch/create a branch when branch name is given.",
    riskLevel: "L3",
    requiredCapability: "git",
    source: "evir-local",
    approval: gitWriteApproval,
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path inside the git repository" },
        branch: { type: "string", description: "Optional branch name to switch to" },
        create: { type: "boolean", description: "Create the branch before switching" },
      },
      required: ["path"],
    },
    execute: gitBranchTool,
  },
  {
    id: "git_stage",
    name: "git_stage",
    description: "Stage specific files (or all changes when files is empty) for git commit.",
    riskLevel: "L3",
    requiredCapability: "git",
    source: "evir-local",
    approval: gitWriteApproval,
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path inside the git repository" },
        files: {
          type: "array",
          items: { type: "string" },
          description: "Relative file paths to stage; omit or pass [] to stage all",
        },
      },
      required: ["path"],
    },
    execute: gitStageTool,
  },
  {
    id: "git_commit",
    name: "git_commit",
    description: "Create a git commit from currently staged changes.",
    riskLevel: "L3",
    requiredCapability: "git",
    source: "evir-local",
    approval: gitWriteApproval,
    schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path inside the git repository" },
        message: { type: "string", description: "Commit message" },
      },
      required: ["path", "message"],
    },
    execute: gitCommitTool,
  },
];
