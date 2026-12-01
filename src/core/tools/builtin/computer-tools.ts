import { z } from "zod";
import type {
  ToolApprovalDetails,
  ToolDefinition,
  ToolResult,
} from "../../providers/tool-registry";
import type { EvirRuntime } from "../../../runtime/types";
import { TOOL_NOT_AVAILABLE } from "../tool-executor";
import { redactLogValue } from "../../logging/redaction";
import { logger } from "../../logging/logger";

/**
 * Desktop computer-use (CUA) tools — opt-in (`evir.tools.computer-use` is
 * disabled by default) and macOS-only in v1.
 *
 * Permission tiers (validated by ToolExecutor against the run profile):
 * - L1 read-only: screenshot (saved to app data, returns path + dimensions;
 *   v3 adds an optional `region` and `display`) and frontmost-app lookup.
 * - L3 desktop control: click / type / key, and (v2) scroll / double_click /
 *   right_click / drag. Synthetic input drives the real pointer and keyboard
 *   outside any sandbox, so it always needs the approval conversation —
 *   unlike browser_click, which stays inside the agent browser. The v2 tools
 *   show the exact action and coordinates on the approval card.
 *
 * Screen content is untrusted external input: it never grants permissions and
 * is never echoed back beyond the saved path.
 */

const MAX_TOOL_OUTPUT_CHARS = 4_000;

const SCREEN_BOUNDS = { min: 0, max: 20_000 } as const;

/** Mirrors the Rust bounds in `src-tauri/src/computer_pointer.rs`. */
const SCROLL_AMOUNT_MAX = 50;
const DRAG_STEPS_DEFAULT = 20;
const DRAG_STEPS_MAX = 100;
const DRAG_DURATION_DEFAULT_MS = 300;
const DRAG_DURATION_MAX_MS = 5_000;

/** Mirrors the Rust bounds in `src-tauri/src/computer_screen.rs`. */
const REGION_SIZE_MAX = 20_000;
const DISPLAY_ID_MAX = 4_294_967_295;

function unavailable(): ToolResult {
  return {
    success: false,
    output: "This tool requires the Evir desktop computer-use runtime (opt-in, macOS).",
    error: TOOL_NOT_AVAILABLE,
  };
}

function toolError(error: unknown): ToolResult {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Computer operation failed";
  const redacted = redactLogValue(rawMessage);
  logger.warn("computer-use", "computer.tool-failed", {
    message: typeof redacted === "string" ? redacted.slice(0, 300) : "redacted",
  });
  return {
    success: false,
    output: typeof redacted === "string" ? redacted.slice(0, 500) : "Computer operation failed",
    error: "computer_error",
  };
}

function compact(value: unknown): string {
  const text = JSON.stringify(value, null, 0) ?? "";
  return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}…` : text;
}

async function runComputerCommand(
  command: string,
  args: Record<string, unknown>,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  if (runtime.target !== "desktop" || !runtime.has("computerUse")) return unavailable();
  if (signal?.aborted) return { success: false, output: "Aborted", error: "aborted" };
  try {
    const { invokeComputerCommand } =
      await import("../../../features/computer-use/computer-provider");
    const result = await invokeComputerCommand<unknown>(command, args);
    return { success: true, output: compact(result) };
  } catch (error) {
    return toolError(error);
  }
}

const emptyArgs = z.object({}).strict();
const screenshotArgs = z
  .object({
    region: z
      .object({
        x: z.number().int().min(SCREEN_BOUNDS.min).max(SCREEN_BOUNDS.max),
        y: z.number().int().min(SCREEN_BOUNDS.min).max(SCREEN_BOUNDS.max),
        width: z.number().int().min(1).max(REGION_SIZE_MAX),
        height: z.number().int().min(1).max(REGION_SIZE_MAX),
      })
      .strict()
      .optional(),
    display: z.union([z.number().int().min(0).max(DISPLAY_ID_MAX), z.literal("main")]).optional(),
  })
  .strict();
const clickArgs = z
  .object({
    x: z.number().int().min(SCREEN_BOUNDS.min).max(SCREEN_BOUNDS.max),
    y: z.number().int().min(SCREEN_BOUNDS.min).max(SCREEN_BOUNDS.max),
  })
  .strict();
const scrollArgs = z
  .object({
    direction: z.enum(["up", "down"]),
    amount: z.number().int().min(1).max(SCROLL_AMOUNT_MAX),
  })
  .strict();
const dragArgs = z
  .object({
    from: clickArgs,
    to: clickArgs,
    steps: z.number().int().min(1).max(DRAG_STEPS_MAX).optional(),
    duration_ms: z.number().int().min(0).max(DRAG_DURATION_MAX_MS).optional(),
  })
  .strict();
const typeArgs = z.object({ text: z.string().min(1).max(2_000) }).strict();
const keyArgs = z
  .object({
    key: z.string().min(1).max(32),
    modifiers: z
      .array(z.enum(["command", "option", "control", "shift"]))
      .max(4)
      .optional(),
  })
  .strict();

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>) {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    return {
      success: false,
      output: `Invalid arguments: ${parsed.error.issues[0]?.message ?? "schema"}`,
      error: "invalid_args",
    } satisfies ToolResult;
  }
  return parsed.data;
}

function isToolResult(value: unknown): value is ToolResult {
  return typeof value === "object" && value !== null && "success" in value && "output" in value;
}

async function executeWith(
  schema: z.ZodType,
  args: Record<string, unknown>,
  command: string,
  runtime: EvirRuntime,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const parsed = parseArgs(schema, args);
  if (isToolResult(parsed)) return parsed;
  return runComputerCommand(command, parsed as Record<string, unknown>, runtime, signal);
}

const POINT_SCHEMA = {
  type: "object",
  properties: {
    x: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
    y: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
  },
  required: ["x", "y"],
  additionalProperties: false,
} as const;

function pointText(value: unknown): string {
  const parsed = clickArgs.safeParse(value);
  return parsed.success ? `(${parsed.data.x}, ${parsed.data.y})` : "(invalid coordinates)";
}

/** Approval card for pointer actions: what will happen, and exactly where. */
function pointerApproval(label: string): (args: Record<string, unknown>) => ToolApprovalDetails {
  return (args) => ({
    target: `${label} at ${pointText(args)} on the real desktop`,
    impact: "local-process-access",
    reversible: false,
  });
}

function scrollApproval(args: Record<string, unknown>): ToolApprovalDetails {
  const parsed = scrollArgs.safeParse(args);
  return {
    target: parsed.success
      ? `scroll ${parsed.data.direction} ${parsed.data.amount} line(s) at the current pointer position`
      : "scroll (invalid arguments)",
    impact: "local-process-access",
    reversible: true,
  };
}

function dragApproval(args: Record<string, unknown>): ToolApprovalDetails {
  const parsed = dragArgs.safeParse(args);
  const timing = parsed.success
    ? ` over ${parsed.data.duration_ms ?? DRAG_DURATION_DEFAULT_MS}ms in ${parsed.data.steps ?? DRAG_STEPS_DEFAULT} steps`
    : "";
  return {
    target: `drag from ${pointText(args.from)} to ${pointText(args.to)}${timing} on the real desktop`,
    impact: "local-process-access",
    reversible: false,
  };
}

export const COMPUTER_TOOLS: readonly ToolDefinition[] = [
  {
    id: "computer_screenshot",
    name: "computer_screenshot",
    description:
      'Capture the screen as a PNG (saved under Evir app data) and return its path and dimensions. With no arguments it captures the whole main display. `display` picks a display by ID or "main"; `region` captures only that rectangle, in points relative to the chosen display (an extent past the display edge is clipped). When either is set the result also lists the active displays and their IDs. Use it to see desktop state the browser tools cannot reach; pair with computer_frontmost_app to know what you are looking at.',
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "computerUse",
    schema: {
      type: "object",
      properties: {
        region: {
          type: "object",
          properties: {
            x: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
            y: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
            width: { type: "integer", minimum: 1, maximum: REGION_SIZE_MAX },
            height: { type: "integer", minimum: 1, maximum: REGION_SIZE_MAX },
          },
          required: ["x", "y", "width", "height"],
          additionalProperties: false,
        },
        display: {
          anyOf: [
            { type: "integer", minimum: 0, maximum: DISPLAY_ID_MAX },
            { type: "string", enum: ["main"] },
          ],
        },
      },
      additionalProperties: false,
    },
    execute: (args, runtime, signal) =>
      executeWith(screenshotArgs, args, "computer_screenshot", runtime, signal),
  },
  {
    id: "computer_frontmost_app",
    name: "computer_frontmost_app",
    description:
      "Return the name of the frontmost macOS application. Read-only; use before click/type so input goes to the intended app.",
    source: "evir-local",
    riskLevel: "L1",
    requiredCapability: "computerUse",
    schema: { type: "object", properties: {}, additionalProperties: false },
    execute: (args, runtime, signal) =>
      executeWith(emptyArgs, args, "computer_frontmost_app", runtime, signal),
  },
  {
    id: "computer_click",
    name: "computer_click",
    description:
      "Left-click at absolute screen coordinates. Moves the real pointer outside any sandbox — take a screenshot first and confirm the target.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    schema: {
      type: "object",
      properties: {
        x: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
        y: { type: "integer", minimum: SCREEN_BOUNDS.min, maximum: SCREEN_BOUNDS.max },
      },
      required: ["x", "y"],
      additionalProperties: false,
    },
    execute: (args, runtime, signal) =>
      executeWith(clickArgs, args, "computer_click", runtime, signal),
  },
  {
    id: "computer_type",
    name: "computer_type",
    description:
      "Type text into whatever currently has focus. Goes through the real keyboard — the frontmost app receives it, so verify focus first.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    schema: {
      type: "object",
      properties: { text: { type: "string", minLength: 1, maxLength: 2000 } },
      required: ["text"],
      additionalProperties: false,
    },
    execute: (args, runtime, signal) =>
      executeWith(typeArgs, args, "computer_type", runtime, signal),
  },
  {
    id: "computer_key",
    name: "computer_key",
    description:
      "Press a key (return, tab, escape, delete, space, arrows, home/end, page up/down, f1-f12) with optional command/option/control/shift modifiers.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    schema: {
      type: "object",
      properties: {
        key: { type: "string", minLength: 1, maxLength: 32 },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["command", "option", "control", "shift"] },
          maxItems: 4,
        },
      },
      required: ["key"],
      additionalProperties: false,
    },
    execute: (args, runtime, signal) => executeWith(keyArgs, args, "computer_key", runtime, signal),
  },
  {
    id: "computer_scroll",
    name: "computer_scroll",
    description:
      "Scroll the mouse wheel up or down by `amount` lines at the current pointer position (it does not move the pointer). Take a screenshot afterwards to see the result.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    approval: {
      target: "scroll the real desktop",
      impact: "local-process-access",
      reversible: true,
    },
    resolveApproval: scrollApproval,
    schema: {
      type: "object",
      properties: {
        direction: { type: "string", enum: ["up", "down"] },
        amount: { type: "integer", minimum: 1, maximum: SCROLL_AMOUNT_MAX },
      },
      required: ["direction", "amount"],
      additionalProperties: false,
    },
    execute: (args, runtime, signal) =>
      executeWith(scrollArgs, args, "computer_scroll", runtime, signal),
  },
  {
    id: "computer_double_click",
    name: "computer_double_click",
    description:
      "Double-click (left button) at absolute screen coordinates — same coordinate space as computer_click. Opens files and selects words, so confirm the target with a screenshot first.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    approval: {
      target: "double-click on the real desktop",
      impact: "local-process-access",
      reversible: false,
    },
    resolveApproval: pointerApproval("double-click"),
    schema: POINT_SCHEMA,
    execute: (args, runtime, signal) =>
      executeWith(clickArgs, args, "computer_double_click", runtime, signal),
  },
  {
    id: "computer_right_click",
    name: "computer_right_click",
    description:
      "Right-click at absolute screen coordinates (same coordinate space as computer_click), usually to open a context menu. Take a screenshot afterwards before choosing a menu item.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    approval: {
      target: "right-click on the real desktop",
      impact: "local-process-access",
      reversible: false,
    },
    resolveApproval: pointerApproval("right-click"),
    schema: POINT_SCHEMA,
    execute: (args, runtime, signal) =>
      executeWith(clickArgs, args, "computer_right_click", runtime, signal),
  },
  {
    id: "computer_drag",
    name: "computer_drag",
    description:
      "Press the left button at `from`, move smoothly to `to` in `steps` moves over `duration_ms`, then release (defaults: 20 steps, 300ms). Moves files, windows and selections for real — confirm both points with a screenshot first.",
    source: "evir-local",
    riskLevel: "L3",
    requiredCapability: "computerUse",
    approval: {
      target: "drag on the real desktop",
      impact: "local-process-access",
      reversible: false,
    },
    resolveApproval: dragApproval,
    schema: {
      type: "object",
      properties: {
        from: POINT_SCHEMA,
        to: POINT_SCHEMA,
        steps: { type: "integer", minimum: 1, maximum: DRAG_STEPS_MAX },
        duration_ms: { type: "integer", minimum: 0, maximum: DRAG_DURATION_MAX_MS },
      },
      required: ["from", "to"],
      additionalProperties: false,
    },
    execute: (args, runtime, signal) =>
      executeWith(dragArgs, args, "computer_drag", runtime, signal),
  },
];
