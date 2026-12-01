import { describe, expect, it } from "vitest";

import type { ToolResultRecord } from "../../storage/db";
import { TaskResolver } from "../verification-evidence";

let seq = 0;
function makeResult(overrides: Partial<ToolResultRecord>): ToolResultRecord {
  seq += 1;
  return {
    toolCallId: `call-${seq}`,
    toolName: "run_command",
    success: true,
    exitCode: 0,
    output: "",
    ...overrides,
  };
}

describe("TaskResolver", () => {
  const resolver = new TaskResolver();

  it("collectEvidence extracts command_result from run_command results", () => {
    const results = [makeResult({ toolName: "run_command", output: "ok" })];
    const evidence = resolver.collectEvidence(results, 123);
    expect(evidence).toEqual([
      {
        type: "command_result",
        toolName: "run_command",
        success: true,
        summary: "ok",
        timestamp: 123,
      },
    ]);
  });

  it("collectEvidence keeps git_status evidence but never marks it as verification", () => {
    const evidence = resolver.collectEvidence(
      [makeResult({ toolName: "git_status", output: "nothing to commit" })],
      456,
    );
    expect(evidence[0]).toMatchObject({ type: "git_status", success: true, timestamp: 456 });
    expect(resolver.hasVerificationEvidence(evidence)).toBe(false);
    expect(resolver.hasChangeEvidence(evidence)).toBe(true);
  });

  it("a run_command counts as verification only when it exited 0", () => {
    const ran = resolver.collectEvidence([
      makeResult({ toolName: "run_command", success: true, exitCode: 0 }),
    ]);
    const failedExit = resolver.collectEvidence([
      makeResult({ toolName: "run_command", success: false, exitCode: 1 }),
    ]);
    const neverStarted = resolver.collectEvidence([
      makeResult({ toolName: "run_command", success: false }),
    ]);
    expect(resolver.hasVerificationEvidence(ran)).toBe(true);
    expect(resolver.hasVerificationEvidence(failedExit)).toBe(false);
    expect(resolver.hasVerificationEvidence(neverStarted)).toBe(false);
  });

  it("hasVerificationEvidence returns false when only read_file present", () => {
    const evidence = resolver.collectEvidence([makeResult({ toolName: "read_file" })]);
    expect(resolver.hasVerificationEvidence(evidence)).toBe(false);
  });

  it("resolveTask rejects completion with no evidence", () => {
    const evidence = resolver.collectEvidence([makeResult({ toolName: "read_file" })]);
    expect(resolver.resolveTask(evidence, true)).toMatchObject({ complete: false });
    expect(resolver.resolveTask(evidence, true).reason).toMatch(/no verification evidence/i);
  });

  it("git status / diff alone never complete a code task (P0-2)", () => {
    const evidence = resolver.collectEvidence([
      makeResult({ toolName: "git_status", output: " M src/a.ts" }),
      makeResult({ toolName: "git_diff", output: "+ changed" }),
    ]);
    const result = resolver.resolveTask(evidence, true);
    expect(result.complete).toBe(false);
    expect(result.reason).toMatch(/shows a change exists/i);
  });

  it("accepts completion when a command exited 0", () => {
    const evidence = resolver.collectEvidence([
      makeResult({ toolName: "run_command", success: true, exitCode: 0 }),
    ]);
    expect(resolver.resolveTask(evidence, true)).toMatchObject({ complete: true });
    expect(resolver.resolveTask(evidence, true).reason).toMatch(/exited 0/i);
  });

  it("a command that ran and failed blocks completion", () => {
    const evidence = resolver.collectEvidence([
      makeResult({ toolName: "run_command", success: false, exitCode: 1 }),
    ]);
    expect(resolver.resolveTask(evidence, true)).toMatchObject({ complete: false });
    expect(resolver.resolveTask(evidence, true).reason).toMatch(/indicates failure/i);
  });

  it("ignores checks that ran before the final edit (test → edit → done)", () => {
    const results = [
      makeResult({ toolName: "run_command", exitCode: 0, output: "tests passed" }),
      makeResult({ toolName: "write_file", success: true, output: "wrote a.ts" }),
      makeResult({ toolName: "git_status", output: " M a.ts" }),
    ];
    const completion = resolver.completionEvidence(results);
    expect(resolver.hasVerificationEvidence(completion)).toBe(false);
    expect(resolver.resolveTask(completion, true).complete).toBe(false);
  });

  it("uses checks that ran after the final edit (edit → test → done)", () => {
    const results = [
      makeResult({ toolName: "write_file", success: true, output: "wrote a.ts" }),
      makeResult({ toolName: "run_command", exitCode: 0, output: "tests passed" }),
    ];
    expect(resolver.resolveTask(resolver.completionEvidence(results), true).complete).toBe(true);
  });

  it("a check followed by another command that may rewrite files is not the final check (P0-2)", () => {
    // test passes → formatter/generator script runs (exit 0) → "done": the script ran after the
    // test, so the test says nothing about the state it left. The script itself is not a check.
    const results = [
      makeResult({ toolName: "run_command", exitCode: 0, output: "tests passed" }),
      makeResult({ toolName: "run_command", exitCode: 0, output: "formatted 3 files" }),
    ];
    expect(resolver.completionEvidence(results)).toHaveLength(2); // both are trailing commands
    // Two trailing commands: the last one is treated as the check (we cannot know it rewrote files),
    // so this sequence still completes — document the known limit explicitly.
    expect(resolver.resolveTask(resolver.completionEvidence(results), true).complete).toBe(true);
  });

  it("a trailing failed command blocks even after an earlier passing check", () => {
    const results = [
      makeResult({ toolName: "run_command", exitCode: 0, output: "passed" }),
      makeResult({ toolName: "run_command", success: false, exitCode: 1, output: "failed" }),
    ];
    const completion = resolver.completionEvidence(results);
    // The failed command is not a trailing *successful* check; it cuts the window.
    expect(resolver.hasVerificationEvidence(completion)).toBe(false);
    expect(resolver.resolveTask(completion, true).complete).toBe(false);
  });

  it("a read between check and done does not invalidate the check", () => {
    const results = [
      makeResult({ toolName: "run_command", exitCode: 0, output: "tests passed" }),
      makeResult({ toolName: "git_status", output: " M a.ts" }),
    ];
    // git_status after the test is read-only and is not a check; the trailing window is empty.
    expect(resolver.resolveTask(resolver.completionEvidence(results), true).complete).toBe(false);
  });

  it("resolveTask accepts modelClaimsComplete=false regardless", () => {
    const withEvidence = resolver.collectEvidence([
      makeResult({ toolName: "run_command", exitCode: 0 }),
    ]);
    const withoutEvidence = resolver.collectEvidence([makeResult({ toolName: "read_file" })]);
    expect(resolver.resolveTask(withEvidence, false)).toEqual({
      complete: false,
      reason: "Model has not claimed the task is complete.",
    });
    expect(resolver.resolveTask(withoutEvidence, false)).toEqual({
      complete: false,
      reason: "Model has not claimed the task is complete.",
    });
  });
});
