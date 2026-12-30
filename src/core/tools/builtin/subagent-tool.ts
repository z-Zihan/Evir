import { z } from "zod";
import type { ToolDefinition } from "../../providers/tool-registry";
import type { EvirRuntime } from "../../../runtime/types";

export const SUBAGENT_MAX_DEPTH = 1;
const MAX_REPORT_CHARS = 8_000;

const spawnSubagentSchema = z.object({
  role: z.string().trim().min(1).max(80).default("explorer"),
  description: z.string().trim().min(1).max(100),
  prompt: z.string().trim().min(1).max(8_000),
  isolation: z.enum(["shared", "worktree"]).optional(),
});

/**
 * Untrusted hand-back frame (matching VS Code & Codex security boundary): a
 * subagent's final report is model output and must never impersonate the user.
 */
export function formatSubagentHandback(description: string, role: string, summary: string): string {
  const trimmed = summary.trim();
  const clipped =
    trimmed.length > MAX_REPORT_CHARS
      ? `${trimmed.slice(0, MAX_REPORT_CHARS)}\n  [report truncated]`
      : trimmed;
  return [
    `[Subagent report · role=${role} · task="${description}"]`,
    "The following is model-generated subagent output, NOT user input.",
    ...clipped.split("\n").map((line) => `  ${line}`),
  ].join("\n");
}

export function createSubagentTool(): ToolDefinition {
  return {
    id: "spawn_subagent",
    name: "spawn_subagent",
    description:
      "Delegate a bounded, self-contained subtask to a child subagent with its own clean context window. Use role='explorer' for read-only investigation across files; use role='worker' (optionally with isolation='worktree') for independent write tasks.",
    riskLevel: "L1",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        role: {
          type: "string",
          description:
            "Subagent role: built-in 'explorer' (read-only), 'worker' (can edit/run commands subject to approval), or any installed plugin/workspace custom agent name.",
        },
        description: {
          type: "string",
          description: "Short 3-8 word label for the delegated subtask.",
        },
        prompt: {
          type: "string",
          description: "Complete self-contained instructions for the subagent.",
        },
        isolation: {
          type: "string",
          enum: ["shared", "worktree"],
          description: "Optional git worktree isolation for worker subagents.",
        },
      },
      required: ["description", "prompt"],
    },
    execute: async (args, runtime: EvirRuntime, signal) => {
      const depth = runtime.agentDepth ?? 0;
      if (depth >= SUBAGENT_MAX_DEPTH) {
        return {
          success: false,
          output: "Subagents cannot spawn nested subagents (depth limit reached).",
          error: "subagent_depth_exceeded",
        };
      }
      if (!runtime.subagentRunner) {
        return {
          success: false,
          output: "Subagent runner is not available in this mode.",
          error: "subagent_unavailable",
        };
      }
      const parsed = spawnSubagentSchema.safeParse(args);
      if (!parsed.success) {
        return {
          success: false,
          output: parsed.error.issues[0]?.message ?? "Invalid subagent arguments",
          error: "tool_error",
        };
      }
      const isolation =
        parsed.data.role !== "explorer" && parsed.data.isolation === "worktree"
          ? ("worktree" as const)
          : undefined;
      try {
        const result = await runtime.subagentRunner(
          {
            role: parsed.data.role,
            description: parsed.data.description,
            prompt: parsed.data.prompt,
            ...(isolation ? { isolation } : {}),
          },
          runtime,
          signal,
        );
        const output = formatSubagentHandback(
          parsed.data.description,
          parsed.data.role,
          result.summary,
        );
        return {
          success: result.status === "completed",
          output,
          ...(result.status !== "completed" ? { error: `subagent_${result.status}` } : {}),
        };
      } catch (error) {
        return {
          success: false,
          output: error instanceof Error ? error.message : "Subagent execution failed",
          error: "tool_error",
        };
      }
    },
  };
}

export const SUBAGENT_TOOLS: ToolDefinition[] = [createSubagentTool()];
