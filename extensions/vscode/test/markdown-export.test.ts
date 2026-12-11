import { describe, expect, it } from "vitest";
import {
  conversationToMarkdown,
  markdownFileName,
  TOOL_SUMMARY_MAX,
  type ExportableConversation,
} from "../src/markdown-export";
import type { ConversationMessage } from "../src/types";

const CREATED = Date.UTC(2026, 11, 9, 8, 30, 0);
const EXPORTED = Date.UTC(2026, 11, 10, 12, 0, 0);

function msg(
  role: ConversationMessage["role"],
  content: string,
  extra: Partial<ConversationMessage> = {},
): ConversationMessage {
  return { id: crypto.randomUUID(), role, content, createdAt: CREATED, ...extra };
}

function conv(
  messages: ConversationMessage[],
  extra: Partial<ExportableConversation> = {},
): ExportableConversation {
  return {
    title: "Fix the build",
    createdAt: CREATED,
    updatedAt: CREATED + 60_000,
    messages,
    ...extra,
  };
}

describe("conversationToMarkdown", () => {
  it("renders title with date, metadata, role sections and footer", () => {
    const md = conversationToMarkdown(
      conv([msg("user", "Why does `pnpm build` fail?"), msg("assistant", "Because **X**.")], {
        mode: "agent",
      }),
      { exportedAt: EXPORTED, model: "Fast (gpt-5)" },
    );
    expect(md).toBe(
      [
        "# Fix the build — 2026-12-09",
        "",
        "> Mode: agent | Model: Fast (gpt-5) | Created: 2026-12-09T08:30:00.000Z | Updated: 2026-12-09T08:31:00.000Z | Messages: 2",
        "",
        "## User",
        "",
        "Why does `pnpm build` fail?",
        "",
        "## Assistant",
        "",
        "Because **X**.",
        "",
        "---",
        "*Exported from Evir on 2026-12-10T12:00:00.000Z*",
        "",
      ].join("\n"),
    );
  });

  it("handles an empty conversation and a blank title", () => {
    const md = conversationToMarkdown(conv([], { title: "   " }), { exportedAt: EXPORTED });
    expect(md.startsWith("# Untitled conversation — 2026-12-09\n")).toBe(true);
    expect(md).toContain("Messages: 0");
    expect(md).toContain("_This conversation has no messages._");
    expect(md).not.toContain("Model:");
    expect(md).not.toContain("## ");
  });

  it("collapses tool messages into a single truncated summary line", () => {
    const longOutput = "line one\n" + "x".repeat(5_000) + "\nlast";
    const md = conversationToMarkdown(
      conv([
        msg("user", "list files"),
        msg("tool", longOutput, { name: "read`_file\n", toolCallId: "c1" }),
        msg("tool", "", { toolCallId: "c2" }),
        msg("assistant", "Done."),
      ]),
      { exportedAt: EXPORTED },
    );
    const toolLines = md.split("\n").filter((line) => line.startsWith("> Tool call"));
    expect(toolLines).toHaveLength(2);
    expect(toolLines[0]).toMatch(/^> Tool call `read_file` — line one x+…$/);
    expect(toolLines[0]!.length).toBeLessThan(TOOL_SUMMARY_MAX + 40);
    expect(toolLines[1]).toBe("> Tool call `tool`");
    expect(md).not.toContain("## Tool");
    expect(md).not.toContain("last");
  });

  it("keeps long assistant Markdown verbatim (code fences intact, CRLF normalized)", () => {
    const body = "Intro\r\n\r\n```ts\nconst a = 1;\n# not a heading\n```\n" + "y".repeat(50_000);
    const md = conversationToMarkdown(conv([msg("assistant", body + "\n\n")]), {
      exportedAt: EXPORTED,
    });
    expect(md).toContain("```ts\nconst a = 1;\n# not a heading\n```");
    expect(md).toContain("y".repeat(50_000));
    expect(md).not.toContain("\r");
  });

  it("marks empty user/assistant bodies instead of leaving a bare heading", () => {
    const md = conversationToMarkdown(conv([msg("assistant", "  ")]), { exportedAt: EXPORTED });
    expect(md).toContain("## Assistant\n\n_(empty)_\n");
  });
});

describe("export date", () => {
  // Node re-reads process.env.TZ on assignment, so the local-time behaviour is testable.
  const withTimeZone = (zone: string, run: () => void) => {
    const previous = process.env.TZ;
    process.env.TZ = zone;
    try {
      run();
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  };
  // 2026-12-11T17:30Z is 01:30 on 2026-12-12 in Shanghai and 09:30 on 2026-12-11 in Los Angeles.
  const lateUtc = Date.UTC(2026, 11, 11, 17, 30, 0);

  it("uses the local date in the heading and file name, not the UTC date", () => {
    withTimeZone("Asia/Shanghai", () => {
      const md = conversationToMarkdown(conv([], { createdAt: lateUtc }), { exportedAt: lateUtc });
      expect(md.startsWith("# Fix the build — 2026-12-12\n")).toBe(true);
      expect(markdownFileName({ title: "Fix the build", createdAt: lateUtc })).toBe(
        "Fix the build-2026-12-12.md",
      );
    });
    withTimeZone("America/Los_Angeles", () => {
      expect(markdownFileName({ title: "Fix the build", createdAt: lateUtc })).toBe(
        "Fix the build-2026-12-11.md",
      );
    });
  });
});

describe("markdownFileName", () => {
  it("uses the title and creation date", () => {
    expect(markdownFileName({ title: "Fix the build", createdAt: CREATED })).toBe(
      "Fix the build-2026-12-09.md",
    );
  });

  it("replaces reserved characters and trims unsafe ends", () => {
    expect(markdownFileName({ title: ' ../a:b*c?"d<e>|f\u0001. ', createdAt: CREATED })).toBe(
      "a-b-c--d-e--f-2026-12-09.md",
    );
  });

  it("falls back when the title is empty or only unsafe characters", () => {
    expect(markdownFileName({ title: "", createdAt: CREATED })).toBe(
      "Untitled conversation-2026-12-09.md",
    );
    expect(markdownFileName({ title: "...", createdAt: CREATED })).toBe(
      "conversation-2026-12-09.md",
    );
  });

  it("caps very long titles", () => {
    const name = markdownFileName({ title: "z".repeat(500), createdAt: CREATED });
    expect(name).toBe(`${"z".repeat(60)}-2026-12-09.md`);
  });
});
