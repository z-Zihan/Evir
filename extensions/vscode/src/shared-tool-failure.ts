import type { ToolResult } from "../../../src/core/providers/tool-registry";

/** The model needs the diagnostic output. Activity and verification only need the failure code. */
export class SharedToolFailure extends Error {
  readonly reason: string;

  constructor(result: ToolResult) {
    const reason =
      result.exitCode !== undefined
        ? `exit_code: ${result.exitCode}`
        : (result.error ?? "tool_error");
    super(result.output || reason);
    this.reason = reason;
  }
}

export function toolFailureReason(error: unknown, fallback: string): string {
  if (error instanceof SharedToolFailure) return error.reason;
  return error instanceof Error ? error.message : fallback;
}
