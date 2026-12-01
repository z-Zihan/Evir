import { describe, expect, it } from "vitest";

import { displayReference, enterAction, formatSelectionReference } from "../src/composer-reference";

describe("addToChat reference", () => {
  it("formats a short selection as path:line plus a fenced snippet", () => {
    expect(formatSelectionReference("src/app.ts", 12, "const a = 1;\nconst b = 2;")).toBe(
      "`src/app.ts:12`\n```\nconst a = 1;\nconst b = 2;\n```\n",
    );
  });

  it("truncates long selections and says how many lines were left out", () => {
    const text = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
    const out = formatSelectionReference("src/app.ts", 1, text);
    expect(out).toContain("line 12\n");
    expect(out).not.toContain("line 13\n");
    expect(out).toContain("… (18 more lines)");
  });

  it("keeps Windows line endings from leaking into the snippet", () => {
    expect(formatSelectionReference("a.ts", 1, "x\r\ny")).toContain("```\nx\ny\n```");
  });
});

describe("composer Enter behaviour", () => {
  const base = { sendKey: "enter", shiftKey: false, modKey: false, isComposing: false };

  it("Enter sends by default; Shift+Enter is a newline", () => {
    expect(enterAction(base)).toBe("send");
    expect(enterAction({ ...base, shiftKey: true })).toBe("newline");
  });

  it("Cmd/Ctrl+Enter always sends, even in mod+enter mode", () => {
    expect(enterAction({ ...base, modKey: true })).toBe("send");
    expect(enterAction({ ...base, sendKey: "mod+enter", modKey: true })).toBe("send");
  });

  it("under mod+enter a plain Enter is a newline", () => {
    expect(enterAction({ ...base, sendKey: "mod+enter" })).toBe("newline");
  });

  it("never sends while an IME composition is in progress", () => {
    expect(enterAction({ ...base, isComposing: true })).toBe("ignore");
    expect(enterAction({ ...base, modKey: true, isComposing: true })).toBe("ignore");
  });
});

describe("resource reference", () => {
  it("uses the (root-qualified) relative path for files", () => {
    expect(displayReference("file", "file:///w/a.ts", () => "w/a.ts")).toBe("w/a.ts");
  });
  it("keeps the full URI for non-file resources so the scheme is not lost", () => {
    expect(displayReference("untitled", "untitled:Untitled-1", () => "x")).toBe(
      "untitled:Untitled-1",
    );
    expect(
      displayReference("vscode-notebook-cell", "vscode-notebook-cell:/a.ipynb#ch1", () => "x"),
    ).toBe("vscode-notebook-cell:/a.ipynb#ch1");
  });
});
