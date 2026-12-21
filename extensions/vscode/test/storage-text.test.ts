import { describe, expect, it } from "vitest";
import { parseGitStatus, replaceFirstOccurrence } from "../src/storage-text";

describe("replaceFirstOccurrence", () => {
  it("replaces only the first occurrence", () => {
    expect(replaceFirstOccurrence("a\na\n", "a", "b")).toBe("b\na\n");
  });

  it("throws the patch error when old_content is absent (no CRLF/LF normalisation)", () => {
    expect(() => replaceFirstOccurrence("a {\r\n}", "a {\n}", "x")).toThrow(
      "old_content not found in file — patch cannot be applied",
    );
  });

  it("treats `$` sequences in the replacement literally", () => {
    expect(replaceFirstOccurrence("x-y", "x", "$& $1 $$ $`")).toBe("$& $1 $$ $`-y");
  });
});

describe("parseGitStatus", () => {
  it("reads the branch without its upstream and the porcelain entries", () => {
    expect(
      parseGitStatus("## feature/x...origin/feature/x [ahead 1]\nMM a.ts\r\n D b.ts\n"),
    ).toEqual({
      is_repo: true,
      branch: "feature/x",
      entries: [
        { status: "MM", file: "a.ts" },
        { status: "D", file: "b.ts" },
      ],
    });
  });

  it("no branch header → branch null; blank and path-less lines are dropped", () => {
    expect(parseGitStatus("?? new.txt\n\nM \n")).toEqual({
      is_repo: true,
      branch: null,
      entries: [{ status: "??", file: "new.txt" }],
    });
  });

  it("a branch with no upstream is kept whole", () => {
    expect(parseGitStatus("## main\n").branch).toBe("main");
  });
});
