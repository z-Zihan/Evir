import { describe, expect, it, vi } from "vitest";

const files = new Map<string, Uint8Array>();
vi.mock("vscode", () => ({
  Uri: {
    joinPath: (base: { fsPath: string }, ...rest: string[]) => ({
      fsPath: [base.fsPath, ...rest].join("/"),
      scheme: "file",
    }),
  },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: "/ws/project", scheme: "file" }, name: "project" }],
    fs: {
      readFile: async (uri: { fsPath: string }) =>
        files.get(uri.fsPath) ?? Promise.reject(new Error("ENOENT")),
    },
    getConfiguration: () => ({ get: (_k: string, d: unknown) => d }),
  },
}));

const { loadRules } = await import("../src/rules");

describe("project rules", () => {
  it("reads <workspace>/.evir/rules.md and the global setting, project first", async () => {
    files.set("/ws/project/.evir/rules.md", Buffer.from("# Team\n- Use pnpm."));
    const rules = await loadRules();
    expect(rules.text).toContain("Use pnpm");
    expect(rules.sources).toEqual(["project/.evir/rules.md"]);
    files.delete("/ws/project/.evir/rules.md");
    const none = await loadRules();
    expect(none.text).toBe("");
  });
});

describe("systemInstruction", () => {
  it("appends project rules under a heading and keeps the mode hint", async () => {
    const { systemInstruction } = await import("../src/agent-runner");
    const text = systemInstruction(["project"], "agent", "# Team rules\n- Say arr.");
    expect(text).toContain("You are in Agent mode");
    expect(text).toContain("# Project rules");
    expect(text).toContain("Say arr.");
    const plan = systemInstruction(["project"], "plan");
    expect(plan).toContain("You are in Plan mode");
    expect(plan).not.toContain("# Project rules");
  });
});
