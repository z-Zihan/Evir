import { beforeEach, describe, expect, it, vi } from "vitest";

// Minimal vscode double: the bridge touches workspace.workspaceFolders and Uri.file only.
vi.mock("vscode", () => ({
  Uri: {
    file: (p: string) => ({ fsPath: p, scheme: "file" }),
    joinPath: (b: { fsPath: string }, ...r: string[]) => ({ fsPath: [b.fsPath, ...r].join("/") }),
  },
  workspace: { workspaceFolders: [{ uri: { fsPath: "/ws/project" }, name: "project" }], fs: {} },
  FileType: { File: 1, Directory: 2, SymbolicLink: 64 },
  Position: class {},
  Range: class {},
  WorkspaceEdit: class {
    replace() {}
  },
}));

// Mock the executor so the test is about the bridge's policy, not the tool internals
// (the tools themselves are covered by the desktop's 320 tests + the storage adapter tests).
const execute = vi.hoisted(() => vi.fn());
vi.mock("../../../src/core/tools/tool-executor", () => ({
  ToolExecutor: class {
    execute = execute;
  },
}));
vi.mock("../../../src/core/tools/tool-registry-impl", () => ({
  createToolRegistry: () => {
    const tools: unknown[] = [];
    return {
      register: (t: unknown) => tools.push(t),
      get: () => undefined,
      list: () => tools,
      listByRiskLevel: () => tools,
      listForMode: () => tools,
    };
  },
}));

const { createSharedToolRuntime } = await import("../src/shared-tools");

describe("shared tool bridge", () => {
  beforeEach(() => execute.mockReset());
  it("exposes the desktop's file tool set with the extension's risk kinds", () => {
    const runtime = createSharedToolRuntime({
      permission: "ask-each",
      snapshotsRoot: { fsPath: "/g" } as never,
      runId: "r1",
    });
    const names = runtime.tools.map((t) => t.name);
    for (const expected of [
      "read_file",
      "write_file",
      "apply_patch",
      "search_files",
      "run_command",
      "git_status",
      "git_diff",
      "file_stat",
      "list_directory",
      "create_directory",
    ])
      expect(names).toContain(expected);
    expect(runtime.tools.find((t) => t.name === "read_file")?.risk).toBe("read");
    expect(runtime.tools.find((t) => t.name === "write_file")?.risk).toBe("write");
    expect(runtime.tools.find((t) => t.name === "run_command")?.risk).toBe("execute");
    expect(runtime.ids).toEqual(names);
  });

  it("read-only refuses every non-read tool before touching the executor", async () => {
    const runtime = createSharedToolRuntime({
      permission: "read-only",
      snapshotsRoot: { fsPath: "/g" } as never,
      runId: "r1",
    });
    execute.mockResolvedValue({ success: true, output: "x", error: undefined });
    const write = runtime.tools.find((t) => t.name === "write_file")!;
    await expect(
      write.execute({ path: "a.ts", content: "x" }, new AbortController().signal),
    ).rejects.toThrow(/read-only/);
    expect(execute).not.toHaveBeenCalled();
    const read = runtime.tools.find((t) => t.name === "read_file")!;
    await read.execute({ path: "a.ts" }, new AbortController().signal);
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]?.[0]).toBe("read_file");
  });

  it("runs the shared executor with the desktop gate satisfied and the run context", async () => {
    const runtime = createSharedToolRuntime({
      permission: "auto-write",
      snapshotsRoot: { fsPath: "/g" } as never,
      runId: "run-42",
    });
    execute.mockResolvedValue({ success: true, output: "patched", error: undefined });
    const patch = runtime.tools.find((t) => t.name === "apply_patch")!;
    const out = await patch.execute(
      { path: "src/a.ts", old_content: "a", new_content: "b" },
      new AbortController().signal,
    );
    expect(out).toBe("patched");
    const [name, args, rt, approved, , context] = execute.mock.calls[0] as [
      string,
      Record<string, unknown>,
      { target: string; permissionContext: { profile: string } },
      boolean,
      unknown,
      { conversationId: string; runId: string },
    ];
    expect(name).toBe("apply_patch");
    expect(args).toEqual({ path: "src/a.ts", old_content: "a", new_content: "b" });
    expect(approved).toBe(true);
    expect(rt).toMatchObject({
      target: "desktop", // reported as desktop: that is what the shared file tools gate on
      permissionContext: { profile: "ask" },
    });
    expect(context).toMatchObject({ conversationId: "run-42", runId: "run-42" });
  });

  it("surfaces executor errors as thrown errors (so the runner marks the tool failed)", async () => {
    const runtime = createSharedToolRuntime({
      permission: "ask-each",
      snapshotsRoot: { fsPath: "/g" } as never,
      runId: "r1",
    });
    execute.mockResolvedValue({ success: false, output: "", error: "permission_required" });
    const run = runtime.tools.find((t) => t.name === "run_command")!;
    await expect(
      run.execute({ cwd: ".", program: "npm", args: ["test"] }, new AbortController().signal),
    ).rejects.toThrow("permission_required");
    // The error keeps model diagnostics separate from the failure code shown in activity.
    execute.mockResolvedValue({
      success: false,
      output: "exit_code: 1\nstderr: boom",
      error: "command_failed",
    });
    await expect(
      run.execute({ cwd: ".", program: "npm", args: ["test"] }, new AbortController().signal),
    ).rejects.toMatchObject({ message: "exit_code: 1\nstderr: boom", reason: "command_failed" });
  });

  it("honours an aborted signal without calling the executor", async () => {
    const runtime = createSharedToolRuntime({
      permission: "ask-each",
      snapshotsRoot: { fsPath: "/g" } as never,
      runId: "r1",
    });
    const controller = new AbortController();
    controller.abort();
    await expect(runtime.tools[0]!.execute({}, controller.signal)).rejects.toThrow(/cancelled/);
  });
});
