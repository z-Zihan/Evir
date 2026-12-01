import { z } from "zod";
import { commandRiskLevel, describeCommandRisk } from "../../security/command-risk";
import type {
  ToolApprovalDetails,
  ToolCallContext,
  ToolDefinition,
  ToolResult,
} from "../../providers/tool-registry";
import type { EvirRuntime } from "../../../runtime/types";
import { TOOL_NOT_AVAILABLE } from "../tool-executor";
import { isInsideRoots } from "../../security/permission-profiles";
import { redactLogValue } from "../../logging/redaction";
import { logger } from "../../logging/logger";
import { PATH_BLOCKED, validateWorkspacePath } from "./local-file-tools";

/**
 * Background tasks — opt-in (`evir.tools.background-tasks` is disabled by
 * default): workspace processes that outlive a single tool call
 * (start → status/output/wait → stop). The registry, process groups, hard
 * deadlines and kill-on-exit live in `src-tauri/src/background_tasks.rs`.
 *
 * Permission tiers (validated by ToolExecutor against the run profile):
 * - L3 start / stop: same side-effect class as run_command (an arbitrary
 *   program inside the workspace), and the process keeps running unattended
 *   after approval — so the approval card shows the full command line, cwd
 *   and the maximum run time, and `timeout_ms` is bounded (over-limit values
 *   are rejected, never clamped).
 * - L1 status / output / wait: read-only, available in Plan mode.
 *
 * Lifecycle: tasks die with Evir and are not restored after a restart
 * (lookups answer `task_not_found`); stopping a conversation does not stop
 * its background tasks — only `background_task_stop` does.
 */

export const DEFAULT_BACKGROUND_TASK_TIMEOUT_MS = 3_600_000;
export const MAX_BACKGROUND_TASK_TIMEOUT_MS = 86_400_000;
export const MAX_BACKGROUND_TASK_WAIT_MS = 60_000;
/** Mirrors MAX_OUTPUT_READ_BYTES on the Rust side. */
export const MAX_BACKGROUND_TASK_OUTPUT_BYTES = 64_000;
export const BACKGROUND_TASK_NOT_FOUND = "task_not_found";

const MAX_TOOL_OUTPUT_CHARS = 4_000;

const taskIdSchema = z.string().min(1).max(128);

const startArgs = z
  .object({
    cwd: z.string().min(1),
    program: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, "program is required"),
    args: z.array(z.string()).max(256).default([]),
    timeout_ms: z
      .number()
      .int()
      .min(1, "timeout_ms must be at least 1")
      .max(
        MAX_BACKGROUND_TASK_TIMEOUT_MS,
        `timeout_ms must be at most ${MAX_BACKGROUND_TASK_TIMEOUT_MS} (24h); longer tasks are rejected, not clamped`,
      )
      .default(DEFAULT_BACKGROUND_TASK_TIMEOUT_MS),
  })
  .strict();
const taskArgs = z.object({ task_id: taskIdSchema }).strict();
const outputArgs = z
  .object({
    task_id: taskIdSchema,
    stream: z.enum(["stdout", "stderr"]).default("stdout"),
    from: z.enum(["head", "tail"]).default("tail"),
    max_bytes: z.number().int().min(1).max(MAX_BACKGROUND_TASK_OUTPUT_BYTES).optional(),
  })
  .strict();
const waitArgs = z
  .object({
    task_id: taskIdSchema,
    timeout_ms: z
      .number()
      .int()
      .min(0)
      .max(MAX_BACKGROUND_TASK_WAIT_MS, `timeout_ms must be at most ${MAX_BACKGROUND_TASK_WAIT_MS}`)
      .optional(),
  })
  .strict();

/** Shape of the Rust `BackgroundTaskSnapshot` (serde camelCase). */
interface TaskSnapshot {
  taskId: string;
  program: string;
  args: string[];
  cwd: string;
  pid: number;
  status: string;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  timeoutMs: number;
}

interface TaskOutput {
  taskId: string;
  stream: string;
  from: string;
  text: string;
  returnedBytes: number;
  totalBytes: number;
  droppedBytes: number;
  truncated: boolean;
  status: string;
}

interface TaskWaitResult {
  completed: boolean;
  task: TaskSnapshot;
}

function unavailable(): ToolResult {
  return {
    success: false,
    output: "This tool requires the Evir desktop background-task runtime (opt-in).",
    error: TOOL_NOT_AVAILABLE,
  };
}

function invalidArgs(error: z.ZodError): ToolResult {
  return {
    success: false,
    output: `Invalid arguments: ${error.issues[0]?.message ?? "schema"}`,
    error: "invalid_args",
  };
}

/** Rust rejects with `BackgroundTaskError { kind, message, ... }`. */
function errorCodeFor(kind: unknown): string {
  if (kind === "not_found") return BACKGROUND_TASK_NOT_FOUND;
  if (kind === "outside_workspace") return PATH_BLOCKED;
  return typeof kind === "string" && /^[a-z_]{1,40}$/.test(kind) ? kind : "background_task_error";
}

function toolError(error: unknown): ToolResult {
  const structured =
    typeof error === "object" && error !== null && "kind" in error
      ? (error as { kind?: unknown; message?: unknown })
      : null;
  const rawMessage = structured
    ? textOf(structured.message) || "Background task operation failed"
    : error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Background task operation failed";
  const code = structured ? errorCodeFor(structured.kind) : "background_task_error";
  const redacted = redactLogValue(rawMessage);
  const message = typeof redacted === "string" ? redacted : "Background task operation failed";
  logger.warn("background-tasks", "background-task.tool-failed", {
    code,
    message: message.slice(0, 300),
  });
  return { success: false, output: message.slice(0, 500), error: code };
}

/** Display text for an unvalidated model argument or error field. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return JSON.stringify(value) ?? "";
}

function compact(value: unknown): string {
  const text = JSON.stringify(value, null, 0) ?? "";
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}…` : text;
}

function describeTask(task: TaskSnapshot) {
  return {
    task_id: task.taskId,
    status: task.status,
    exit_code: task.exitCode,
    pid: task.pid,
    program: task.program,
    args: task.args,
    cwd: task.cwd,
    started_at: task.startedAt,
    ended_at: task.endedAt,
    timeout_ms: task.timeoutMs,
  };
}

function formatOutput(output: TaskOutput): string {
  const header = compact({
    task_id: output.taskId,
    status: output.status,
    stream: output.stream,
    from: output.from,
    returned_bytes: output.returnedBytes,
    total_bytes: output.totalBytes,
    dropped_bytes: output.droppedBytes,
    truncated: output.truncated,
  });
  return `${header}\n--- ${output.stream} (${output.from}) ---\n${output.text}`;
}

function quoteArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function formatDuration(ms: number): string {
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms >= 1_000) return `${Math.round(ms / 1_000)}s`;
  return `${ms}ms`;
}

/** Approval card: the full command line, where it runs, and for how long. */
function startApproval(args: Record<string, unknown>): ToolApprovalDetails {
  const parsed = startArgs.safeParse(args);
  const program = parsed.success ? parsed.data.program : textOf(args.program);
  const argv = parsed.success
    ? parsed.data.args
    : Array.isArray(args.args)
      ? args.args.map(textOf)
      : [];
  const cwd = parsed.success ? parsed.data.cwd : textOf(args.cwd);
  const timeout = parsed.success
    ? formatDuration(parsed.data.timeout_ms)
    : `invalid (${textOf(args.timeout_ms)})`;
  const commandLine = [program, ...argv].map(quoteArg).join(" ");
  const high = commandRiskLevel(args) === "L4";
  return {
    target: `${commandLine} · cwd: ${cwd} · max run time: ${timeout}${high ? ` — ${describeCommandRisk(args)}` : ""}`,
    impact: "local-process-access",
    reversible: true,
  };
}

function stopApproval(args: Record<string, unknown>): ToolApprovalDetails {
  return {
    target: `stop background task ${textOf(args.task_id)}`,
    impact: "local-process-access",
    reversible: false,
  };
}

/**
 * The root the Rust validator checks `cwd` against — the same choice the
 * desktop storage adapter makes for run_command (`rootForPath`).
 */
function workspaceRootFor(cwd: string, runtime: EvirRuntime): string {
  const context = runtime.permissionContext;
  if (context?.profile === "full") return cwd;
  const containing = context?.roots.find((root) => isInsideRoots(cwd, [root]));
  return containing ?? runtime.getWorkspaceRoot?.() ?? "";
}

function ready(runtime: EvirRuntime, signal?: AbortSignal): ToolResult | null {
  if (runtime.target !== "desktop" || !runtime.has("backgroundTasks")) return unavailable();
  if (signal?.aborted) return { success: false, output: "Aborted", error: "aborted" };
  return null;
}

async function invoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invokeBackgroundTaskCommand } =
    await import("../../../features/background-tasks/background-task-provider");
  return invokeBackgroundTaskCommand<T>(command, args);
}

/** A wait can block up to a minute; a conversation Stop must not. The Rust
 * wait keeps running harmlessly and the task itself is unaffected. */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | "aborted"> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve("aborted");
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function startTask(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
  call?: ToolCallContext,
): Promise<ToolResult> {
  const blocked = ready(runtime, signal);
  if (blocked) return blocked;
  const parsed = startArgs.safeParse(args);
  if (!parsed.success) return invalidArgs(parsed.error);
  const cwd = validateWorkspacePath(parsed.data.cwd, runtime);
  if (!cwd) return { success: false, output: "Path not allowed", error: PATH_BLOCKED };
  try {
    const task = await invoke<TaskSnapshot>("background_task_start", {
      request: {
        cwd,
        program: parsed.data.program,
        args: parsed.data.args,
        timeoutMs: parsed.data.timeout_ms,
        workspaceRoot: workspaceRootFor(cwd, runtime),
        conversationId: call?.conversationId ?? null,
        runId: call?.runId ?? runtime.agentRun?.id ?? null,
        toolCallId: call?.toolCallId ?? null,
      },
    });
    logger.info("background-tasks", "background-task.started", {
      taskId: task.taskId,
      program: task.program,
      timeoutMs: task.timeoutMs,
    });
    return { success: true, output: compact(describeTask(task)) };
  } catch (error) {
    return toolError(error);
  }
}

async function taskStatus(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const blocked = ready(runtime, signal);
  if (blocked) return blocked;
  const parsed = taskArgs.safeParse(args);
  if (!parsed.success) return invalidArgs(parsed.error);
  try {
    const task = await invoke<TaskSnapshot>("background_task_status", {
      taskId: parsed.data.task_id,
    });
    return { success: true, output: compact(describeTask(task)) };
  } catch (error) {
    return toolError(error);
  }
}

async function taskOutput(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const blocked = ready(runtime, signal);
  if (blocked) return blocked;
  const parsed = outputArgs.safeParse(args);
  if (!parsed.success) return invalidArgs(parsed.error);
  try {
    const output = await invoke<TaskOutput>("background_task_output", {
      taskId: parsed.data.task_id,
      stream: parsed.data.stream,
      from: parsed.data.from,
      maxBytes: parsed.data.max_bytes ?? null,
    });
    return { success: true, output: formatOutput(output) };
  } catch (error) {
    return toolError(error);
  }
}

async function waitTask(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const blocked = ready(runtime, signal);
  if (blocked) return blocked;
  const parsed = waitArgs.safeParse(args);
  if (!parsed.success) return invalidArgs(parsed.error);
  try {
    const result = await abortable(
      invoke<TaskWaitResult>("background_task_wait", {
        taskId: parsed.data.task_id,
        timeoutMs: parsed.data.timeout_ms ?? null,
      }),
      signal,
    );
    if (result === "aborted") return { success: false, output: "Aborted", error: "aborted" };
    // An elapsed window is not an error: report the current state.
    return {
      success: true,
      output: compact({ completed: result.completed, ...describeTask(result.task) }),
    };
  } catch (error) {
    return toolError(error);
  }
}

async function stopTask(
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const blocked = ready(runtime, signal);
  if (blocked) return blocked;
  const parsed = taskArgs.safeParse(args);
  if (!parsed.success) return invalidArgs(parsed.error);
  try {
    const task = await invoke<TaskSnapshot>("background_task_stop", {
      taskId: parsed.data.task_id,
    });
    logger.info("background-tasks", "background-task.stopped", {
      taskId: task.taskId,
      status: task.status,
    });
    return { success: true, output: compact(describeTask(task)) };
  } catch (error) {
    return toolError(error);
  }
}

const taskIdProperty = {
  type: "string",
  minLength: 1,
  maxLength: 128,
  description: "task_id returned by background_task_start",
} as const;

export const BACKGROUND_TASK_TOOLS: readonly ToolDefinition[] = [
  {
    id: "background_task_start",
    name: "background_task_start",
    description:
      "Start a long-running program (test suite, build, watcher) inside the workspace and return immediately with a task_id. The task keeps running across tool calls until it exits, hits timeout_ms, or background_task_stop is called; it is killed when Evir quits and never survives a restart. Stopping the conversation does NOT stop it — tell the user it is still running and how to stop it. Follow it with background_task_wait / status / output. Use run_command for short commands instead. Do not use it to run the App Preview dev server — the user starts that from the Preview panel.",
    source: "evir-local",
    riskLevel: "L3",
    // Same classifier as run_command: a background `npm publish` is still a publish.
    resolveRiskLevel: commandRiskLevel,
    requiredCapability: "backgroundTasks",
    approval: {
      target: "background process in the workspace",
      impact: "local-process-access",
      reversible: true,
    },
    resolveApproval: startApproval,
    schema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Working directory inside the selected workspace" },
        program: { type: "string", description: "Program to execute (e.g. 'pnpm', 'cargo')" },
        args: { type: "array", items: { type: "string" }, maxItems: 256 },
        timeout_ms: {
          type: "integer",
          minimum: 1,
          maximum: MAX_BACKGROUND_TASK_TIMEOUT_MS,
          default: DEFAULT_BACKGROUND_TASK_TIMEOUT_MS,
          description:
            "Hard deadline; the task's process group is killed when it elapses. Default 3600000 (1h), max 86400000 (24h); larger values are rejected.",
        },
      },
      required: ["cwd", "program", "args", "timeout_ms"],
      additionalProperties: false,
    },
    execute: startTask,
  },
  {
    id: "background_task_status",
    name: "background_task_status",
    description:
      "Return a background task's state (running / exited / timeout / failed / killed), exit_code, started_at and ended_at. Read-only.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "backgroundTasks",
    schema: {
      type: "object",
      properties: { task_id: taskIdProperty },
      required: ["task_id"],
      additionalProperties: false,
    },
    execute: taskStatus,
  },
  {
    id: "background_task_output",
    name: "background_task_output",
    description:
      "Read a bounded slice of a background task's stdout or stderr (most recent bytes by default). `truncated` is true when the slice is not the task's complete output. Read-only.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "backgroundTasks",
    schema: {
      type: "object",
      properties: {
        task_id: taskIdProperty,
        stream: { type: "string", enum: ["stdout", "stderr"], default: "stdout" },
        from: { type: "string", enum: ["head", "tail"], default: "tail" },
        max_bytes: {
          type: "integer",
          minimum: 1,
          maximum: MAX_BACKGROUND_TASK_OUTPUT_BYTES,
          description: "Default 16000",
        },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
    execute: taskOutput,
  },
  {
    id: "background_task_wait",
    name: "background_task_wait",
    description:
      "Wait up to timeout_ms (default 30000, max 60000) for a background task to finish. Returns completed=false with the current state when the window elapses — that is not an error; call it again or check output. Read-only.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "backgroundTasks",
    schema: {
      type: "object",
      properties: {
        task_id: taskIdProperty,
        timeout_ms: { type: "integer", minimum: 0, maximum: MAX_BACKGROUND_TASK_WAIT_MS },
      },
      required: ["task_id"],
      additionalProperties: false,
    },
    execute: waitTask,
  },
  {
    id: "background_task_stop",
    name: "background_task_stop",
    description:
      "Stop a background task started by background_task_start (kills its whole process group) and return its final state. Only accepts a task_id; stopping a finished task returns its final state.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "backgroundTasks",
    approval: {
      target: "stop a background task",
      impact: "local-process-access",
      reversible: false,
    },
    resolveApproval: stopApproval,
    schema: {
      type: "object",
      properties: { task_id: taskIdProperty },
      required: ["task_id"],
      additionalProperties: false,
    },
    execute: stopTask,
  },
];
