import { describe, expect, it } from "vitest";

import { formatSelectionReference } from "../src/composer-reference";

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
