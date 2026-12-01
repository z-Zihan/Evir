import type { ToolResultRecord } from "../storage/db";

export interface VerificationEvidence {
  type: "command_result" | "file_diff" | "git_status" | "assertion";
  toolName: string;
  success: boolean;
  summary: string;
  timestamp: number;
}

/** Tools whose *successful exit* can stand as verification of a code change. */
const VERIFYING_TOOLS = new Set(["run_command"]);

/** Read-only Git tools: they prove a change exists, never that it is correct. */
const CHANGE_EVIDENCE_TOOLS = new Set(["git_status", "git_diff"]);

function evidenceTypeForTool(toolName: string): VerificationEvidence["type"] {
  switch (toolName) {
    case "run_command":
      return "command_result";
    case "git_diff":
      return "file_diff";
    case "git_status":
      return "git_status";
    default:
      return "assertion";
  }
}

function summarize(result: ToolResultRecord): string {
  const preview = result.output.slice(0, 200).trim();
  return preview.length > 0 ? preview : result.success ? "completed" : "failed";
}

/**
 * A `run_command` counts as passing verification only when the process
 * actually ran and exited 0. `ToolResult.success` alone is not enough:
 * a denied call or a missing binary never started (no exit code), and a
 * command that ran and failed must not read as "checked".
 */
function verified(result: ToolResultRecord): boolean {
  return result.success && result.exitCode === 0;
}

export class TaskResolver {
  collectEvidence(toolResults: ToolResultRecord[], timestamp = Date.now()): VerificationEvidence[] {
    return toolResults.map((result) => ({
      type: evidenceTypeForTool(result.toolName),
      toolName: result.toolName,
      // For the verifying tool, success means "exit 0"; other tools keep their own flag.
      success: VERIFYING_TOOLS.has(result.toolName) ? verified(result) : result.success,
      summary: summarize(result),
      timestamp: result.completedAt ?? timestamp,
    }));
  }

  /**
   * The trailing run of successful `run_command` results — the checks that ran
   * after every other tool call, so they saw the final state of the workspace.
   * Anything before the last non-verifying tool call (an edit, a read, a failed
   * command) is excluded: it cannot speak for what came after it.
   */
  trailingChecks(toolResults: ToolResultRecord[]): ToolResultRecord[] {
    let start = toolResults.length;
    for (let index = toolResults.length - 1; index >= 0; index -= 1) {
      const result = toolResults[index]!;
      if (result.toolName === "run_command" && verified(result)) {
        start = index;
        continue;
      }
      break;
    }
    return toolResults.slice(start);
  }

  /** Evidence for the completion decision: only the trailing successful checks. */
  completionEvidence(toolResults: ToolResultRecord[]): VerificationEvidence[] {
    return this.collectEvidence(this.trailingChecks(toolResults));
  }

  hasVerificationEvidence(evidence: VerificationEvidence[]): boolean {
    return evidence.some((item) => VERIFYING_TOOLS.has(item.toolName) && item.success);
  }

  /** Read-only Git evidence proves a change exists — informative, never sufficient alone. */
  hasChangeEvidence(evidence: VerificationEvidence[]): boolean {
    return evidence.some((item) => CHANGE_EVIDENCE_TOOLS.has(item.toolName) && item.success);
  }

  resolveTask(
    evidence: VerificationEvidence[],
    modelClaimsComplete: boolean,
    allEvidence: VerificationEvidence[] = evidence,
  ): { complete: boolean; reason: string } {
    if (!modelClaimsComplete) {
      return { complete: false, reason: "Model has not claimed the task is complete." };
    }
    const verifying = evidence.filter((item) => VERIFYING_TOOLS.has(item.toolName));
    if (verifying.length === 0) {
      // Explain the common weak case: the run only looked at git.
      const gitOnly =
        this.hasChangeEvidence(allEvidence) && !this.hasVerificationEvidence(allEvidence);
      return {
        complete: false,
        reason: gitOnly
          ? "Model claimed completion but only Git status/diff was collected after the last change; that shows a change exists, not that it works. Run the project's checks (tests, typecheck, build) after the final edit."
          : "Model claimed completion but no verification evidence (a run_command that exited 0 after the last change) was found.",
      };
    }
    const failed = verifying.filter((item) => !item.success);
    if (failed.length > 0) {
      return {
        complete: false,
        reason: `Verification evidence indicates failure: ${failed.map((item) => item.toolName).join(", ")}.`,
      };
    }
    return {
      complete: true,
      reason: "Model claimed completion and a verification command exited 0 after the last change.",
    };
  }
}

export const taskResolver = new TaskResolver();
