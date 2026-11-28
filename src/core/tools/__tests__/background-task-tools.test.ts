import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_TASK_NOT_FOUND,
  BACKGROUND_TASK_TOOLS,
  formatDuration,
} from "../builtin/background-task-tools";
import { PATH_BLOCKED } from "../builtin/local-file-tools";
import {
  TOOL_CAPABILITY_MISSING,
  TOOL_NOT_ALLOWED,
  TOOL_NOT_AVAILABLE,
  TOOL_PERMISSION_REQUIRED,
  validateToolForExecution,
} from "../tool-executor";
import type { ToolDefinition } from "../../providers/tool-registry";
import type { PermissionContext } from "../../security/permission-profiles";
import type { EvirRuntime } from "../../../runtime/types";

const invokeMock = vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>();

vi.mock("../../../runtime/tauri-ipc", () => ({
  tauriInvoke: (command: string, args?: Record<string, unknown>): Promise<unknown> =>
    invokeMock(command, args),
}));

const ROOT = "/tmp/project";

function runtimeFor(
  target: "web" | "desktop",
  capabilities: string[],
  permissionContext?: PermissionContext,
): EvirRuntime {
  const set = new Set(capabilities);
  return {
    target,
    capabilities: set,
    has: (capability) => set.has(capability),
    getWorkspaceRoot: () => ROOT,
    ...(permissionContext ? { permissionContext } : {}),
  } as EvirRuntime;
}

function desktopRuntime(permissionContext?: PermissionContext): EvirRuntime {
  return runtimeFor("desktop", ["chat", "backgroundTasks"], permissionContext);
}

const TOOL_BY_ID = new Map(BACKGROUND_TASK_TOOLS.map((tool) => [tool.id, tool]));

function tool(id: string): ToolDefinition {
  const definition = TOOL_BY_ID.get(id);
  if (!definition) throw new Error(`missing ${id}`);
  return definition;
}

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    taskId: "bg-1",
    program: "pnpm",
    args: ["test"],
    cwd: ROOT,
    pid: 4242,
    status: "running",
    exitCode: null,
    startedAt: 1_000,
    endedAt: null,
    timeoutMs: 3_600_000,
    conversationId: null,
    runId: null,
    toolCallId: null,
    ...overrides,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
});

describe("background-task tool surface (U1)", () => {
  it("exposes five tools behind backgroundTasks with start/stop at L3 and reads at L1", () => {
    expect(BACKGROUND_TASK_TOOLS.map(({ id }) => id).sort()).toEqual([
      "background_task_output",
      "background_task_start",
      "background_task_status",
      "background_task_stop",
      "background_task_wait",
    ]);
    for (const definition of BACKGROUND_TASK_TOOLS) {
      expect(definition.requiredCapability).toBe("backgroundTasks");
      expect(definition.source).toBe("evir-local");
    }
    expect(tool("background_task_start").riskLevel).toBe("L3");
    expect(tool("background_task_stop").riskLevel).toBe("L3");
    for (const id of ["background_task_status", "background_task_output", "background_task_wait"]) {
      expect(tool(id).riskLevel).toBe("L1");
    }
  });

  it("stop accepts only a task_id (no arbitrary pid)", async () => {
    const stop = tool("background_task_stop");
    expect(stop.schema).toMatchObject({
      properties: { task_id: { type: "string" } },
      required: ["task_id"],
      additionalProperties: false,
    });
    expect(Object.keys((stop.schema as { properties: object }).properties)).toEqual(["task_id"]);

    const result = await stop.execute({ task_id: "bg-1", pid: 1 }, desktopRuntime());
    expect(result).toMatchObject({ success: false, error: "invalid_args" });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("stays unavailable on web and on desktop runtimes without the capability", async () => {
    const status = tool("background_task_status");

    const web = await status.execute({ task_id: "bg-1" }, runtimeFor("web", ["chat"]));
    expect(web).toMatchObject({ success: false, error: TOOL_NOT_AVAILABLE });

    const noCapability = await status.execute({ task_id: "bg-1" }, runtimeFor("desktop", ["chat"]));
    expect(noCapability).toMatchObject({ success: false, error: TOOL_NOT_AVAILABLE });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("background_task_start (U2)", () => {
  it("defaults timeout_ms to 1h and sends the Rust request shape", async () => {
    invokeMock.mockResolvedValue(snapshot());

    const result = await tool("background_task_start").execute(
      { cwd: ROOT, program: "pnpm", args: ["test"] },
      desktopRuntime(),
      undefined,
      { conversationId: "c1", runId: "r1", toolCallId: "t1" },
    );

    expect(invokeMock).toHaveBeenCalledWith("background_task_start", {
      request: {
        cwd: ROOT,
        program: "pnpm",
        args: ["test"],
        timeoutMs: 3_600_000,
        workspaceRoot: ROOT,
        conversationId: "c1",
        runId: "r1",
        toolCallId: "t1",
      },
    });
    expect(result.success).toBe(true);
    expect(JSON.parse(result.output)).toMatchObject({
      task_id: "bg-1",
      pid: 4242,
      status: "running",
      started_at: 1_000,
    });
  });

  it("accepts the 24h upper bound and rejects anything above it instead of clamping", async () => {
    invokeMock.mockResolvedValue(snapshot({ timeoutMs: 86_400_000 }));
    const start = tool("background_task_start");

    const atLimit = await start.execute(
      { cwd: ROOT, program: "pnpm", args: [], timeout_ms: 86_400_000 },
      desktopRuntime(),
    );
    expect(atLimit.success).toBe(true);

    invokeMock.mockClear();
    const over = await start.execute(
      { cwd: ROOT, program: "pnpm", args: [], timeout_ms: 86_400_001 },
      desktopRuntime(),
    );
    expect(over).toMatchObject({ success: false, error: "invalid_args" });
    expect(over.output).toContain("86400000");

    const zero = await start.execute(
      { cwd: ROOT, program: "pnpm", args: [], timeout_ms: 0 },
      desktopRuntime(),
    );
    expect(zero).toMatchObject({ success: false, error: "invalid_args" });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("rejects a missing or blank program and unknown arguments", async () => {
    const start = tool("background_task_start");
    for (const args of [
      { cwd: ROOT, args: [] },
      { cwd: ROOT, program: "   ", args: [] },
      { cwd: ROOT, program: "pnpm", args: [], env: { TOKEN: "x" } },
    ]) {
      const result = await start.execute(args, desktopRuntime());
      expect(result).toMatchObject({ success: false, error: "invalid_args" });
    }
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("blocks a cwd outside the workspace before reaching Tauri", async () => {
    const result = await tool("background_task_start").execute(
      { cwd: "/Users/someone/elsewhere", program: "pnpm", args: ["test"] },
      desktopRuntime({ profile: "workspace", roots: [ROOT] }),
    );

    expect(result).toMatchObject({ success: false, error: PATH_BLOCKED });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("maps a Rust outside_workspace rejection to path_blocked", async () => {
    invokeMock.mockRejectedValue({ kind: "outside_workspace", message: "outside", program: "x" });

    const result = await tool("background_task_start").execute(
      { cwd: ROOT, program: "pnpm", args: [] },
      desktopRuntime(),
    );

    expect(result).toMatchObject({ success: false, error: PATH_BLOCKED });
  });

  it("surfaces the concurrency limit as its own error code", async () => {
    invokeMock.mockRejectedValue({ kind: "limit_reached", message: "at most 4" });

    const result = await tool("background_task_start").execute(
      { cwd: ROOT, program: "pnpm", args: [] },
      desktopRuntime(),
    );

    expect(result).toMatchObject({ success: false, error: "limit_reached", output: "at most 4" });
  });

  it("shows the full command line, cwd and maximum run time on the approval card", () => {
    const start = tool("background_task_start");

    expect(
      start.resolveApproval?.({
        cwd: ROOT,
        program: "pnpm",
        args: ["test", "--filter", "my app"],
        timeout_ms: 1_800_000,
      }),
    ).toEqual({
      target: `pnpm test --filter 'my app' · cwd: ${ROOT} · max run time: 30m`,
      impact: "local-process-access",
      reversible: true,
    });
    expect(start.resolveApproval?.({ cwd: ROOT, program: "cargo", args: [] })?.target).toBe(
      `cargo · cwd: ${ROOT} · max run time: 1h`,
    );
    expect(formatDuration(86_400_000)).toBe("24h");
    expect(formatDuration(90_000)).toBe("90s");
  });
});

describe("background_task_output (U3)", () => {
  it("passes max_bytes through and marks truncated output", async () => {
    invokeMock.mockResolvedValue({
      taskId: "bg-1",
      stream: "stderr",
      from: "tail",
      text: "last line",
      returnedBytes: 9,
      retainedBytes: 500,
      totalBytes: 500,
      droppedBytes: 0,
      truncated: true,
      status: "running",
    });

    const result = await tool("background_task_output").execute(
      { task_id: "bg-1", stream: "stderr", max_bytes: 9 },
      desktopRuntime(),
    );

    expect(invokeMock).toHaveBeenCalledWith("background_task_output", {
      taskId: "bg-1",
      stream: "stderr",
      from: "tail",
      maxBytes: 9,
    });
    expect(result.success).toBe(true);
    const [header, , ...body] = result.output.split("\n");
    expect(JSON.parse(header ?? "")).toMatchObject({ truncated: true, returned_bytes: 9 });
    expect(body.join("\n")).toBe("last line");
  });

  it("rejects max_bytes above the 64 KB read cap", async () => {
    const result = await tool("background_task_output").execute(
      { task_id: "bg-1", max_bytes: 64_001 },
      desktopRuntime(),
    );

    expect(result).toMatchObject({ success: false, error: "invalid_args" });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("background_task_wait (U4)", () => {
  it("returns the current state with success when the window elapses", async () => {
    invokeMock.mockResolvedValue({ completed: false, task: snapshot() });

    const result = await tool("background_task_wait").execute(
      { task_id: "bg-1", timeout_ms: 60_000 },
      desktopRuntime(),
    );

    expect(invokeMock).toHaveBeenCalledWith("background_task_wait", {
      taskId: "bg-1",
      timeoutMs: 60_000,
    });
    expect(result.success).toBe(true);
    expect(JSON.parse(result.output)).toMatchObject({ completed: false, status: "running" });
  });

  it("reports the exit code once the task has finished", async () => {
    invokeMock.mockResolvedValue({
      completed: true,
      task: snapshot({ status: "exited", exitCode: 1, endedAt: 2_000 }),
    });

    const result = await tool("background_task_wait").execute(
      { task_id: "bg-1" },
      desktopRuntime(),
    );

    expect(invokeMock).toHaveBeenCalledWith("background_task_wait", {
      taskId: "bg-1",
      timeoutMs: null,
    });
    expect(JSON.parse(result.output)).toMatchObject({
      completed: true,
      status: "exited",
      exit_code: 1,
    });
  });

  it("rejects a wait window above 60s", async () => {
    const result = await tool("background_task_wait").execute(
      { task_id: "bg-1", timeout_ms: 60_001 },
      desktopRuntime(),
    );

    expect(result).toMatchObject({ success: false, error: "invalid_args" });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("returns promptly when the conversation is stopped mid-wait", async () => {
    invokeMock.mockReturnValue(new Promise(() => undefined));
    const controller = new AbortController();

    const pending = tool("background_task_wait").execute(
      { task_id: "bg-1" },
      desktopRuntime(),
      controller.signal,
    );
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalled());
    controller.abort();

    await expect(pending).resolves.toMatchObject({ success: false, error: "aborted" });
  });
});

describe("unknown tasks (U5)", () => {
  it.each(["background_task_status", "background_task_wait", "background_task_stop"])(
    "%s answers task_not_found for an unknown task_id",
    async (id) => {
      invokeMock.mockRejectedValue({
        kind: "not_found",
        message:
          "background task 'gone' not found; background tasks do not survive an Evir restart",
        taskId: "gone",
      });

      const result = await tool(id).execute({ task_id: "gone" }, desktopRuntime());

      expect(result).toMatchObject({ success: false, error: BACKGROUND_TASK_NOT_FOUND });
      expect(result.output).toContain("restart");
    },
  );
});

describe("execution gates (A4)", () => {
  const startArgs = { cwd: ROOT, program: "pnpm", args: ["test"], timeout_ms: 60_000 };

  it("keeps every tool out of Ask and only the read-only ones in Plan", () => {
    const runtime = desktopRuntime({ profile: "full", roots: [ROOT] });
    for (const definition of BACKGROUND_TASK_TOOLS) {
      expect(validateToolForExecution(definition, "ask", runtime, false, {})).toBe(
        TOOL_NOT_ALLOWED,
      );
    }
    expect(
      validateToolForExecution(tool("background_task_status"), "plan", runtime, false, {}),
    ).toBeNull();
    expect(
      validateToolForExecution(tool("background_task_start"), "plan", runtime, false, startArgs),
    ).toBe(TOOL_NOT_ALLOWED);
  });

  it("asks for approval under the ask profile and auto-approves an in-root cwd under workspace", () => {
    expect(
      validateToolForExecution(
        tool("background_task_start"),
        "agent",
        desktopRuntime({ profile: "ask", roots: [ROOT] }),
        false,
        startArgs,
      ),
    ).toBe(TOOL_PERMISSION_REQUIRED);
    expect(
      validateToolForExecution(
        tool("background_task_start"),
        "agent",
        desktopRuntime({ profile: "workspace", roots: [ROOT] }),
        false,
        startArgs,
      ),
    ).toBeNull();
  });

  it("reports a missing capability", () => {
    expect(
      validateToolForExecution(
        tool("background_task_status"),
        "agent",
        runtimeFor("desktop", ["chat"]),
        false,
        {},
      ),
    ).toBe(TOOL_CAPABILITY_MISSING);
  });
});
