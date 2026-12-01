import { beforeEach, describe, expect, it, vi } from "vitest";
import { COMPUTER_TOOLS } from "../builtin/computer-tools";
import {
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
    ...(permissionContext ? { permissionContext } : {}),
  } as EvirRuntime;
}

function desktopRuntime(permissionContext?: PermissionContext): EvirRuntime {
  return runtimeFor("desktop", ["chat", "computerUse"], permissionContext);
}

const TOOL_BY_ID = new Map(COMPUTER_TOOLS.map((tool) => [tool.id, tool]));

function tool(id: string): ToolDefinition {
  const definition = TOOL_BY_ID.get(id);
  if (!definition) throw new Error(`missing ${id}`);
  return definition;
}

const V2_POINTER_TOOLS = [
  "computer_scroll",
  "computer_double_click",
  "computer_right_click",
  "computer_drag",
] as const;

beforeEach(() => {
  invokeMock.mockReset();
});

describe("computer-use tool surface", () => {
  it("exposes read-only capture plus gated desktop control, all behind computerUse", () => {
    expect(COMPUTER_TOOLS.map(({ id }) => id).sort()).toEqual([
      "computer_click",
      "computer_double_click",
      "computer_drag",
      "computer_frontmost_app",
      "computer_key",
      "computer_right_click",
      "computer_screenshot",
      "computer_scroll",
      "computer_type",
    ]);
    for (const tool of COMPUTER_TOOLS) {
      expect(tool.requiredCapability).toBe("computerUse");
      expect(tool.source).toBe("evir-local");
    }
    expect(TOOL_BY_ID.get("computer_screenshot")?.riskLevel).toBe("L1");
    expect(TOOL_BY_ID.get("computer_frontmost_app")?.riskLevel).toBe("L1");
    // Synthetic input leaves any sandbox: it must trigger the approval flow.
    for (const id of ["computer_click", "computer_type", "computer_key", ...V2_POINTER_TOOLS]) {
      expect(TOOL_BY_ID.get(id)?.riskLevel).toBe("L3");
    }
  });

  it("stays unavailable on web and on desktop runtimes without the capability", async () => {
    const screenshot = TOOL_BY_ID.get("computer_screenshot");
    if (!screenshot) throw new Error("missing computer_screenshot");

    const web = await screenshot.execute({}, runtimeFor("web", ["chat"]));
    expect(web.success).toBe(false);
    expect(web.error).toBe(TOOL_NOT_AVAILABLE);
    expect(invokeMock).not.toHaveBeenCalled();

    const noCapability = await screenshot.execute(
      {},
      runtimeFor("desktop", ["chat", "browserAutomation"]),
    );
    expect(noCapability.success).toBe(false);
    expect(noCapability.error).toBe(TOOL_NOT_AVAILABLE);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("passes parsed arguments to the desktop command and compacts the result", async () => {
    invokeMock.mockResolvedValue({ path: "/tmp/shot.png", width: 1920, height: 1080 });
    const click = TOOL_BY_ID.get("computer_click");
    if (!click) throw new Error("missing computer_click");

    const result = await click.execute({ x: 120, y: 340 }, desktopRuntime());

    expect(invokeMock).toHaveBeenCalledWith("computer_click", { x: 120, y: 340 });
    expect(result).toEqual({
      success: true,
      output: JSON.stringify({ path: "/tmp/shot.png", width: 1920, height: 1080 }),
    });
  });

  it("rejects malformed arguments before reaching the desktop", async () => {
    const click = TOOL_BY_ID.get("computer_click");
    const type = TOOL_BY_ID.get("computer_type");
    const key = TOOL_BY_ID.get("computer_key");
    if (!click || !type || !key) throw new Error("missing computer tools");

    const outOfRange = await click.execute({ x: 99_999, y: 10 }, desktopRuntime());
    expect(outOfRange.success).toBe(false);
    expect(outOfRange.error).toBe("invalid_args");

    const empty = await type.execute({ text: "" }, desktopRuntime());
    expect(empty.success).toBe(false);
    expect(empty.error).toBe("invalid_args");

    const badModifier = await key.execute(
      { key: "return", modifiers: ["hyper"] },
      desktopRuntime(),
    );
    expect(badModifier.success).toBe(false);
    expect(badModifier.error).toBe("invalid_args");

    const unknownArgs = await TOOL_BY_ID.get("computer_screenshot")?.execute(
      { region: "full" },
      desktopRuntime(),
    );
    expect(unknownArgs?.success).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("reports desktop-side failures (permissions, unsupported platform) as tool errors", async () => {
    invokeMock.mockRejectedValue(
      new Error(
        "osascript failed (exit Some(1)); Accessibility permission is required for synthetic input",
      ),
    );
    const key = TOOL_BY_ID.get("computer_key");
    if (!key) throw new Error("missing computer_key");

    const result = await key.execute({ key: "Escape" }, desktopRuntime());

    expect(result.success).toBe(false);
    expect(result.error).toBe("computer_error");
    expect(result.output).toContain("Accessibility permission is required");
  });

  it("honours abort signals without invoking the desktop", async () => {
    const controller = new AbortController();
    controller.abort();
    const screenshot = TOOL_BY_ID.get("computer_screenshot");
    if (!screenshot) throw new Error("missing computer_screenshot");

    const result = await screenshot.execute({}, desktopRuntime(), controller.signal);

    expect(result).toEqual({ success: false, output: "Aborted", error: "aborted" });
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("computer-use v3 screenshot options (region / display)", () => {
  it("stays L1 with optional region/display and no approval card", () => {
    const screenshot = tool("computer_screenshot");
    expect(screenshot.riskLevel).toBe("L1");
    expect(screenshot.resolveApproval).toBeUndefined();
    expect(screenshot.schema).toMatchObject({
      additionalProperties: false,
      properties: {
        region: { required: ["x", "y", "width", "height"], additionalProperties: false },
        display: { anyOf: [{ type: "integer" }, { type: "string", enum: ["main"] }] },
      },
    });
    expect(screenshot.schema).not.toHaveProperty("required");
    expect(validateToolForExecution(screenshot, "plan", desktopRuntime(), false, {})).toBe(null);
  });

  it("keeps the v1 call and passes region/display straight through", async () => {
    invokeMock.mockResolvedValue({ path: "/tmp/shot.png", width: 600, height: 400 });
    const screenshot = tool("computer_screenshot");
    await screenshot.execute({}, desktopRuntime());
    await screenshot.execute(
      { region: { x: 10, y: 20, width: 300, height: 200 }, display: 3 },
      desktopRuntime(),
    );
    await screenshot.execute({ display: "main" }, desktopRuntime());

    expect(invokeMock.mock.calls).toEqual([
      ["computer_screenshot", {}],
      ["computer_screenshot", { region: { x: 10, y: 20, width: 300, height: 200 }, display: 3 }],
      ["computer_screenshot", { display: "main" }],
    ]);
  });

  it("rejects regions and displays outside the Rust-side bounds before reaching the desktop", async () => {
    const region = (overrides: Record<string, unknown>) => ({
      region: { x: 0, y: 0, width: 10, height: 10, ...overrides },
    });
    const invalid: Record<string, unknown>[] = [
      region({ x: -1 }),
      region({ y: -1 }),
      region({ x: 20_001 }),
      region({ width: 0 }),
      region({ height: 0 }),
      region({ width: 20_001 }),
      region({ height: 1.5 }),
      region({ z: 1 }),
      { region: { x: 0, y: 0, width: 10 } },
      { display: "secondary" },
      { display: "Main" },
      { display: -1 },
      { display: 2.5 },
      { display: 4_294_967_296 },
      { display: "main", monitor: 2 },
    ];
    for (const args of invalid) {
      const result = await tool("computer_screenshot").execute(args, desktopRuntime());
      expect(result, JSON.stringify(args)).toMatchObject({ success: false, error: "invalid_args" });
    }
    expect(invokeMock).not.toHaveBeenCalled();

    invokeMock.mockResolvedValue({ path: "/tmp/shot.png" });
    const bounds = await tool("computer_screenshot").execute(
      {
        region: { x: 20_000, y: 20_000, width: 20_000, height: 20_000 },
        display: 4_294_967_295,
      },
      desktopRuntime(),
    );
    expect(bounds.success).toBe(true);
  });
});

describe("computer-use v2 pointer tools (scroll / double click / right click / drag)", () => {
  it("are L3 desktop control behind computerUse, gated like click/type/key", () => {
    for (const id of V2_POINTER_TOOLS) {
      const definition = tool(id);
      expect(definition.riskLevel).toBe("L3");
      expect(definition.requiredCapability).toBe("computerUse");
      expect(definition.source).toBe("evir-local");
      expect(definition.resolveRiskLevel).toBeUndefined();
    }
  });

  it("always asks for approval in Agent mode and is never allowed in read-only modes", () => {
    const args: Record<string, Record<string, unknown>> = {
      computer_scroll: { direction: "down", amount: 3 },
      computer_double_click: { x: 10, y: 20 },
      computer_right_click: { x: 10, y: 20 },
      computer_drag: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    };
    for (const id of V2_POINTER_TOOLS) {
      for (const profile of ["ask", "workspace"] as const) {
        expect(
          validateToolForExecution(
            tool(id),
            "agent",
            desktopRuntime({ profile, roots: ["/tmp/project"] }),
            false,
            args[id],
          ),
        ).toBe(TOOL_PERMISSION_REQUIRED);
      }
      expect(validateToolForExecution(tool(id), "agent", desktopRuntime(), true, args[id])).toBe(
        null,
      );
      expect(validateToolForExecution(tool(id), "plan", desktopRuntime(), false, args[id])).toBe(
        TOOL_NOT_ALLOWED,
      );
    }
  });

  it("shows the exact action and coordinates on the approval card", () => {
    expect(tool("computer_scroll").resolveApproval?.({ direction: "up", amount: 5 })).toEqual({
      target: "scroll up 5 line(s) at the current pointer position",
      impact: "local-process-access",
      reversible: true,
    });
    expect(tool("computer_double_click").resolveApproval?.({ x: 120, y: 340 })).toEqual({
      target: "double-click at (120, 340) on the real desktop",
      impact: "local-process-access",
      reversible: false,
    });
    expect(tool("computer_right_click").resolveApproval?.({ x: 7, y: 8 })?.target).toBe(
      "right-click at (7, 8) on the real desktop",
    );
    expect(
      tool("computer_drag").resolveApproval?.({
        from: { x: 10, y: 20 },
        to: { x: 300, y: 400 },
        steps: 15,
        duration_ms: 600,
      }),
    ).toEqual({
      target: "drag from (10, 20) to (300, 400) over 600ms in 15 steps on the real desktop",
      impact: "local-process-access",
      reversible: false,
    });
    expect(
      tool("computer_drag").resolveApproval?.({ from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })?.target,
    ).toBe("drag from (1, 2) to (3, 4) over 300ms in 20 steps on the real desktop");
    // Malformed calls still get an honest card instead of throwing.
    expect(tool("computer_right_click").resolveApproval?.({ x: "a" })?.target).toBe(
      "right-click at (invalid coordinates) on the real desktop",
    );
    expect(tool("computer_scroll").resolveApproval?.({ direction: "sideways" })?.target).toBe(
      "scroll (invalid arguments)",
    );
  });

  it("passes validated arguments straight to the matching desktop command", async () => {
    invokeMock.mockResolvedValue({ action: "ok" });
    await tool("computer_scroll").execute({ direction: "up", amount: 2 }, desktopRuntime());
    await tool("computer_double_click").execute({ x: 1, y: 2 }, desktopRuntime());
    await tool("computer_right_click").execute({ x: 3, y: 4 }, desktopRuntime());
    await tool("computer_drag").execute(
      { from: { x: 5, y: 6 }, to: { x: 7, y: 8 }, steps: 10, duration_ms: 250 },
      desktopRuntime(),
    );

    expect(invokeMock.mock.calls).toEqual([
      ["computer_scroll", { direction: "up", amount: 2 }],
      ["computer_double_click", { x: 1, y: 2 }],
      ["computer_right_click", { x: 3, y: 4 }],
      ["computer_drag", { from: { x: 5, y: 6 }, to: { x: 7, y: 8 }, steps: 10, duration_ms: 250 }],
    ]);
  });

  it("rejects arguments outside the Rust-side bounds before reaching the desktop", async () => {
    const invalid: [string, Record<string, unknown>][] = [
      ["computer_scroll", { direction: "left", amount: 3 }],
      ["computer_scroll", { direction: "up", amount: 0 }],
      ["computer_scroll", { direction: "up", amount: 51 }],
      ["computer_scroll", { direction: "up", amount: 1.5 }],
      ["computer_double_click", { x: -1, y: 10 }],
      ["computer_right_click", { x: 10, y: 20_001 }],
      ["computer_right_click", { x: 10, y: 20, button: "middle" }],
      ["computer_drag", { from: { x: 1, y: 2 } }],
      ["computer_drag", { from: { x: 1, y: 2 }, to: { x: 99_999, y: 4 } }],
      ["computer_drag", { from: { x: 1, y: 2, z: 0 }, to: { x: 3, y: 4 } }],
      ["computer_drag", { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, steps: 0 }],
      ["computer_drag", { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, steps: 101 }],
      ["computer_drag", { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, duration_ms: 5_001 }],
      ["computer_drag", { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, duration_ms: -1 }],
    ];
    for (const [id, args] of invalid) {
      const result = await tool(id).execute(args, desktopRuntime());
      expect(result, `${id} ${JSON.stringify(args)}`).toMatchObject({
        success: false,
        error: "invalid_args",
      });
    }
    expect(invokeMock).not.toHaveBeenCalled();

    const bounds = await tool("computer_drag").execute(
      { from: { x: 0, y: 0 }, to: { x: 20_000, y: 20_000 }, steps: 100, duration_ms: 5_000 },
      desktopRuntime(),
    );
    expect(bounds.error).not.toBe("invalid_args");
  });

  it("stays unavailable without the desktop computerUse capability", async () => {
    const web = await tool("computer_right_click").execute(
      { x: 1, y: 2 },
      runtimeFor("web", ["chat"]),
    );
    expect(web.error).toBe(TOOL_NOT_AVAILABLE);
    const noCapability = await tool("computer_scroll").execute(
      { direction: "down", amount: 1 },
      runtimeFor("desktop", ["chat"]),
    );
    expect(noCapability.error).toBe(TOOL_NOT_AVAILABLE);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
