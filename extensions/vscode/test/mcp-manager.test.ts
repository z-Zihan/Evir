import { describe, expect, it, vi } from "vitest";

vi.mock("vscode", () => ({}));

const { McpManager } = await import("../src/mcp-manager");

function makeManager() {
  let stored: unknown;
  const context = {
    globalState: {
      get: () => stored,
      update: (_key: string, value: unknown) => {
        stored = value;
        return Promise.resolve();
      },
    },
  } as unknown as ConstructorParameters<typeof McpManager>[0];
  return new McpManager(context);
}

describe("McpManager change listeners", () => {
  it("notifies listeners until they unsubscribe", async () => {
    const manager = makeManager();
    const listener = vi.fn();
    const unsubscribe = manager.onChange(listener);
    await manager.save([]);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    await manager.save([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("drops every listener on dispose", async () => {
    const manager = makeManager();
    const listener = vi.fn();
    manager.onChange(listener);
    await manager.dispose();
    await manager.save([]);
    await manager.disconnect("missing");
    expect(listener).not.toHaveBeenCalled();
  });
});
