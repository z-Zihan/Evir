import { describe, expect, it, vi } from "vitest";
import { Uri, workspace } from "vscode";
import { AgentRunner, type AgentActivityEvent } from "../src/agent-runner";
import type { ModelToolCall, ProviderClient } from "../src/provider-client";
import { createSharedToolRuntime } from "../src/shared-tools";
import { turnOutcome } from "../src/view-turn-messages";

vi.mock("vscode", () => ({
  Uri: { file: (fsPath: string) => ({ fsPath, scheme: "file" }) },
  workspace: {
    get workspaceFolders() {
      return [{ uri: { fsPath: "/ws/project" }, name: "project" }];
    },
  },
}));

function fixture() {
  const shared = createSharedToolRuntime({
    permission: "ask-each",
    snapshotsRoot: Uri.file("/snapshots"),
    runId: "test-run",
  });
  const events: AgentActivityEvent[] = [];
  const replies: unknown[] = [];
  async function run(...calls: ModelToolCall[]) {
    const stream: ProviderClient["stream"] = (_config, _key, messages) => {
      replies.push(messages.at(-1));
      const call = calls.shift();
      return Promise.resolve({
        content: call ? "" : "Done",
        toolCalls: call ? [call] : [],
        completed: true,
        stopped: false,
      });
    };
    return new AgentRunner({ stream }, { list: () => shared.tools }).run({
      config: {
        protocolId: "openai-compatible-chat",
        baseUrl: "https://example.com",
        modelId: "m",
      },
      apiKey: "test",
      history: [],
      workspaceNames: (workspace.workspaceFolders ?? []).map((folder) => folder.name),
      signal: new AbortController().signal,
      onDelta: () => undefined,
      requestApproval: () => Promise.resolve(true),
      onEvent: (event) => events.push(event),
    });
  }
  return { shared, events, replies, run };
}

const command = {
  id: "c1",
  name: "run_command",
  arguments: JSON.stringify({ cwd: ".", program: "node", args: ["--version"] }),
};
const failed = { success: false, exit_code: 7, stdout: "", stderr: "private diagnostic" };

describe("shared tool results in the extension agent", () => {
  it("keeps a nonzero command's output for the model without counting it as evidence", async () => {
    const { shared, run, events, replies } = fixture();
    vi.spyOn(shared.storage, "runCommand").mockResolvedValue(failed);
    const result = await run(command);
    expect(replies.at(-1)).toMatchObject({
      role: "tool",
      content: `exit_code: 7\n--- stdout ---\n\n--- stderr ---\n${failed.stderr}`,
    });
    expect(events).toContainEqual({
      kind: "tool-failed",
      tool: command.name,
      reason: "exit_code: 7",
    });
    expect(events.some((e) => e.kind === "tool-completed" || e.kind === "verification")).toBe(
      false,
    );
    expect(result.unresolvedFailures).toEqual(["run_command (exit_code: 7)"]);
    expect(turnOutcome(result, false, "Stopped").status).toBe("incomplete");
    expect(JSON.stringify({ result, events })).not.toContain(failed.stderr);
  });

  it("clears the failure after a successful retry and counts just the success", async () => {
    const { shared, run } = fixture();
    vi.spyOn(shared.storage, "runCommand")
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ success: true, exit_code: 0, stdout: "OK", stderr: "" });
    const result = await run(command, { ...command, id: "c2" });
    expect(result.unresolvedFailures).toBeUndefined();
    expect(result.content).toContain("1 approved verification");
  });

  it("does not claim a workspace change for a failed write with diagnostic text", async () => {
    const { shared, run, replies } = fixture();
    const git = vi.spyOn(shared.storage, "gitStatus");
    const result = await run({
      id: "w",
      name: "write_file",
      arguments: JSON.stringify({ path: "../outside.txt", content: "x" }),
    });
    expect(replies.at(-1)).toMatchObject({ role: "tool", content: "Path not allowed" });
    expect(result.unresolvedFailures).toEqual(["write_file (path_blocked)"]);
    expect(git).not.toHaveBeenCalled();
    expect(result.content).not.toContain("Verification evidence");
  });

  it("checks Git at the workspace root after a confirmed write", async () => {
    const { shared, run } = fixture();
    vi.spyOn(shared.executor, "execute").mockResolvedValueOnce({ success: true, output: "wrote" });
    const git = vi.spyOn(shared.storage, "gitStatus").mockResolvedValue({
      is_repo: true,
      branch: "main",
      entries: [{ status: "M", file: "a.ts" }],
    });
    const result = await run({
      id: "w",
      name: "write_file",
      arguments: JSON.stringify({ path: "a.ts", content: "x" }),
    });
    expect(git.mock.calls[0]?.[0]).toBe("/ws/project");
    expect(result.content).toContain("M\ta.ts");
  });

  it("does not claim a clean tree when Git is unavailable", async () => {
    const { shared, run } = fixture();
    shared.tools = shared.tools.filter((tool) => tool.name !== "git_status");
    vi.spyOn(shared.executor, "execute").mockResolvedValueOnce({ success: true, output: "wrote" });
    const result = await run({
      id: "w",
      name: "write_file",
      arguments: JSON.stringify({ path: "a.ts", content: "x" }),
    });
    expect(result.content).toContain("Git status unavailable.");
    expect(result.content).not.toContain("Git status is clean");
  });

  it("only verifies the workspace that was written, even with nested roots", async () => {
    const folders = workspace.workspaceFolders;
    const nested = { uri: Uri.file("/ws/project/nested"), name: "nested", index: 1 };
    const mock = vi
      .spyOn(workspace, "workspaceFolders", "get")
      .mockReturnValue([...(folders ?? []), nested]);
    try {
      const { shared, run } = fixture();
      const write = vi.spyOn(shared.executor, "execute");
      write.mockResolvedValueOnce({ success: true, output: "wrote" });
      write.mockResolvedValueOnce({ success: true, output: "patched" });
      const git = vi.spyOn(shared.storage, "gitStatus").mockResolvedValue({
        is_repo: true,
        branch: "current",
        entries: [],
      });
      await run(
        {
          id: "w",
          name: "write_file",
          arguments: '{"path":"/ws/project/nested/a.ts","content":"x"}',
        },
        {
          id: "p",
          name: "apply_patch",
          arguments: '{"path":"nested/a.ts","old_content":"x","new_content":"y"}',
        },
      );
      expect(git.mock.calls.map(([root]) => root)).toEqual(["/ws/project/nested"]);
    } finally {
      mock.mockRestore();
    }
  });
});
