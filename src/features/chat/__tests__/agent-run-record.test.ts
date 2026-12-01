import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HarnessMiddlewareRegistry } from "../../../core/harness/middleware-registry";
import { db } from "../../../core/storage/db";
import type { EvirRuntime } from "../../../runtime/types";
import type { AgentLoopResult } from "../agent-loop";
import {
  applyAutomaticVerification,
  buildAgentRunRecord,
  finalizeAutomaticVerification,
  rollbackAgentRun,
} from "../agent-run-record";

function resultWith(toolName?: string, success = true): AgentLoopResult {
  return {
    turns: [
      {
        stream: { content: "Done", status: "complete" },
        ...(toolName
          ? {
              toolCalls: [{ id: "call-1", toolName, arguments: {} }],
              toolResults: [
                {
                  toolCallId: "call-1",
                  toolName,
                  success,
                  output: "result",
                  // run_command always reports the real exit code (runCommand in local-file-tools).
                  ...(toolName === "run_command" ? { exitCode: success ? 0 : 1 } : {}),
                },
              ],
            }
          : {}),
      },
    ],
    maxIterationsReached: false,
    messages: [],
    agentRun: { id: "run-1", snapshots: [], fileReferences: [] },
  };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()));
});

describe("Agent run completion evidence", () => {
  it("replaces an approval placeholder with the executed tool result", async () => {
    const pending = await buildAgentRunRecord(resultWith("write_file", false), "conversation-1");
    const approved = await buildAgentRunRecord(
      {
        ...resultWith("write_file"),
        turns: [
          {
            stream: { content: "", status: "complete" },
            toolCalls: [{ id: "call-1", toolName: "write_file", arguments: {} }],
            toolResults: [
              {
                toolCallId: "call-1",
                toolName: "write_file",
                success: true,
                output: "wrote file",
              },
            ],
          },
        ],
      },
      "conversation-1",
      undefined,
      { previous: pending },
    );

    expect(approved.toolResults).toEqual([
      expect.objectContaining({ toolCallId: "call-1", success: true, output: "wrote file" }),
    ]);
  });

  it("completes answer/read-only runs on the model's claim (§17)", async () => {
    const record = await buildAgentRunRecord(resultWith(), "conversation-1");
    expect(record.status).toBe("completed");
    expect(record.resolution.complete).toBe(true);
    expect(record.resolution.reason).toContain("Answer/read-only");
  });

  it("does not mark model text alone as complete after mutating tools ran", async () => {
    const record = await buildAgentRunRecord(resultWith("write_file"), "conversation-1");
    expect(record.status).toBe("needs_verification");
    expect(record.resolution.complete).toBe(false);
  });

  it("a failed mutating attempt never takes the answer-run shortcut", async () => {
    const record = await buildAgentRunRecord(resultWith("run_command", false), "conversation-1");
    expect(record.resolution.complete).toBe(false);
    expect(record.status).toBe("failed");
  });

  it("falls back to needs_verification when Verification middleware is disabled", async () => {
    const harnessMiddlewareRegistry = new HarnessMiddlewareRegistry();
    const runtime: EvirRuntime = {
      target: "desktop",
      capabilities: new Set(),
      has: () => false,
      harnessMiddlewareRegistry,
    };
    const record = await buildAgentRunRecord(resultWith("run_command"), "conversation-1", runtime);

    expect(record.status).toBe("needs_verification");
    expect(record.verificationEvidence).toEqual([]);
    expect(record.resolution).toEqual({
      complete: false,
      reason: "Verification middleware is disabled or unavailable.",
    });
  });

  it("accepts successful command evidence and rejects failed verification", async () => {
    const passed = await buildAgentRunRecord(resultWith("run_command"), "conversation-1");
    const failed = await buildAgentRunRecord(resultWith("run_command", false), "conversation-1");
    expect(passed.status).toBe("completed");
    expect(passed.resolution.complete).toBe(true);
    expect(failed.status).toBe("failed");
    expect(failed.resolution.complete).toBe(false);
  });

  it("does not complete on edit + git status alone (P0-2)", async () => {
    // The realistic weak-evidence run: the model edited a file, looked at git status, said done.
    const edited = resultWith("write_file");
    edited.turns[0]!.toolResults!.push({
      toolCallId: "call-2",
      toolName: "git_status",
      success: true,
      output: " M src/a.ts",
    });
    const record = await buildAgentRunRecord(edited, "conversation-1");
    expect(record.status).toBe("needs_verification");
    expect(record.resolution.reason).toMatch(/shows a change exists/i);
  });

  it("does not complete on a command that never started (no exit code)", async () => {
    const result = resultWith("run_command");
    const record = result.turns[0]?.toolResults?.[0];
    if (record) delete record.exitCode;
    const neverStarted = await buildAgentRunRecord(result, "conversation-1");
    expect(neverStarted.status).toBe("needs_verification");
  });

  it("incorporates automatic workspace verification", async () => {
    const record = await buildAgentRunRecord(resultWith(), "conversation-1");
    const verified = applyAutomaticVerification(record, {
      command: "pnpm check",
      exitCode: 0,
      status: "passed",
      durationMs: 10,
      stdoutPreview: "ok",
      stderrPreview: "",
    });
    expect(verified.status).toBe("completed");
    expect(verified.resolution.complete).toBe(true);
  });

  it("keeps files, snapshots, and tool evidence across an orchestrated continuation", async () => {
    const first = await buildAgentRunRecord(
      {
        ...resultWith("write_file"),
        agentRun: {
          id: "worker-run",
          snapshots: [
            {
              snapshot_id: "snapshot-1",
              file_path: "/tmp/output.txt",
              existed: false,
              original_hash: null,
            },
          ],
          fileReferences: [
            {
              path: "/tmp/output.txt",
              contentHash: "written",
              lastReadAt: 1,
              summary: "created output",
              stale: false,
            },
          ],
        },
      },
      "conversation-1",
      undefined,
      { runId: "run-1" },
    );
    const continued = await buildAgentRunRecord(
      {
        ...resultWith("git_status"),
        agentRun: { id: "run-1", snapshots: [], fileReferences: [] },
        turns: [
          {
            stream: { content: "Verified", status: "complete" },
            toolCalls: [{ id: "call-2", toolName: "git_status", arguments: {} }],
            toolResults: [
              {
                toolCallId: "call-2",
                toolName: "git_status",
                success: true,
                output: "?? output.txt",
              },
            ],
          },
        ],
      },
      "conversation-1",
      undefined,
      { previous: first },
    );

    expect(continued.id).toBe("run-1");
    expect(continued.toolCalls.map(({ toolName }) => toolName)).toEqual([
      "write_file",
      "git_status",
    ]);
    expect(continued.toolResults.map(({ toolName }) => toolName)).toEqual([
      "write_file",
      "git_status",
    ]);
    expect(continued.snapshots).toHaveLength(1);
    expect(continued.fileReferences).toHaveLength(1);
  });
});

describe("Agent run rollback", () => {
  it("restores snapshots in reverse order and records rollback", async () => {
    const restoreSnapshot = vi.fn(() => Promise.resolve(true));
    const runtime = {
      target: "desktop",
      capabilities: new Set(["filesystem"]),
      has: () => true,
      storage: { restoreSnapshot },
    } as unknown as EvirRuntime;
    const base = await buildAgentRunRecord(resultWith("git_diff"), "conversation-1");
    const record = {
      ...base,
      snapshots: [
        { snapshot_id: "one", file_path: "/tmp/one", existed: true, original_hash: "a" },
        { snapshot_id: "two", file_path: "/tmp/two", existed: false, original_hash: null },
      ],
    };

    const rolledBack = await rollbackAgentRun(record, runtime);

    expect(restoreSnapshot).toHaveBeenNthCalledWith(1, "two", "run-1", "/tmp/two");
    expect(restoreSnapshot).toHaveBeenNthCalledWith(2, "one", "run-1", "/tmp/one");
    expect(rolledBack.status).toBe("rolled_back");
    expect(await db.agentRuns.get("run-1")).toMatchObject({ status: "rolled_back" });
  });
});

describe("finalizeAutomaticVerification", () => {
  function needsVerificationRecord(): Awaited<ReturnType<typeof buildAgentRunRecord>> {
    return {
      id: "run-auto-1",
      conversationId: "conversation-1",
      status: "needs_verification",
      // Auto-verification only applies after real workspace changes.
      toolCalls: [
        { id: "call-w", toolName: "write_file", arguments: { path: "/tmp/workspace/a.ts" } },
      ],
      toolResults: [
        {
          toolCallId: "call-w",
          toolName: "write_file",
          success: true,
          output: "written",
        },
      ],
      snapshots: [],
      fileReferences: [],
      verificationEvidence: [],
      resolution: { complete: false, reason: "no verification evidence" },
      maxIterationsReached: false,
      createdAt: 1,
      updatedAt: 1,
    };
  }

  function desktopRuntime(): EvirRuntime {
    return {
      target: "desktop",
      capabilities: new Set(["filesystem"]),
      has: () => true,
      storage: {} as EvirRuntime["storage"],
      getWorkspaceRoot: () => "/tmp/workspace",
    } as unknown as EvirRuntime;
  }

  it("runs the workspace checker, promotes needs_verification to completed, and persists", async () => {
    const runVerificationImpl = vi.fn().mockResolvedValue({
      command: "pnpm check",
      exitCode: 0,
      status: "passed",
      durationMs: 120,
      stdoutPreview: "ok",
      stderrPreview: "",
    });
    const record = needsVerificationRecord();

    const updated = await finalizeAutomaticVerification(
      record,
      desktopRuntime(),
      runVerificationImpl,
    );

    expect(runVerificationImpl).toHaveBeenCalledWith("/tmp/workspace", expect.anything());
    expect(updated.status).toBe("completed");
    expect(updated.resolution.complete).toBe(true);
    expect(updated.verificationEvidence.at(-1)?.summary).toContain("automatic: pnpm check: passed");
    const persisted = await db.agentRuns.get("run-auto-1");
    expect(persisted?.status).toBe("completed");
  });

  it("keeps failed verification as failed with evidence recorded", async () => {
    const runVerificationImpl = vi.fn().mockResolvedValue({
      command: "pnpm check",
      exitCode: 1,
      status: "failed",
      durationMs: 200,
      stdoutPreview: "",
      stderrPreview: "error",
    });

    const updated = await finalizeAutomaticVerification(
      needsVerificationRecord(),
      desktopRuntime(),
      runVerificationImpl,
    );

    expect(updated.status).toBe("failed");
    expect(updated.resolution.complete).toBe(false);
    const persisted = await db.agentRuns.get("run-auto-1");
    expect(persisted?.status).toBe("failed");
  });

  it("leaves skipped verification and other statuses untouched without persisting", async () => {
    const skippedImpl = vi.fn().mockResolvedValue({
      command: "skipped (no project config found)",
      exitCode: null,
      status: "skipped",
      durationMs: 0,
      stdoutPreview: "",
      stderrPreview: "",
    });
    const skippedRecord = needsVerificationRecord();
    const skippedUpdated = await finalizeAutomaticVerification(
      skippedRecord,
      desktopRuntime(),
      skippedImpl,
    );
    expect(skippedUpdated).toBe(skippedRecord);
    expect(skippedImpl).toHaveBeenCalledTimes(1);
    expect(await db.agentRuns.get("run-auto-1")).toBeUndefined();

    const untouchedImpl = vi.fn();
    const failedRecord = { ...needsVerificationRecord(), status: "failed" as const };
    expect(await finalizeAutomaticVerification(failedRecord, desktopRuntime(), untouchedImpl)).toBe(
      failedRecord,
    );
    expect(untouchedImpl).not.toHaveBeenCalled();
  });
});
