import { describe, expect, it } from "vitest";

import { TextToolCallScanner } from "../adapters/text-tool-calls";

function drain(fragments: string[]) {
  const scanner = new TextToolCallScanner();
  let text = "";
  const calls: Array<{ toolCallId: string; toolName: string; arguments: string }> = [];
  for (const fragment of fragments) {
    const out = scanner.push(fragment);
    text += out.text;
    calls.push(...out.calls);
  }
  text += scanner.flush();
  return { text, calls };
}

describe("TextToolCallScanner", () => {
  it("parses the GLM form: name on its own line, JSON after", () => {
    const { text, calls } = drain([
      '好的，我来看一下。\n<tool_call>list_dir\n{"path":"."}\n</tool_call>',
    ]);
    expect(text).toBe("好的，我来看一下。\n");
    expect(calls).toEqual([
      { toolCallId: "text-call-0", toolName: "list_dir", arguments: '{"path":"."}' },
    ]);
  });

  it("handles tags and arguments split across arbitrary chunk boundaries", () => {
    const full =
      '<tool_call>read_file\n{"path":"src/a.ts","startLine":1,"endLine":40}\n</tool_call>';
    for (const size of [1, 2, 3, 5, 7, 11, 50]) {
      const fragments: string[] = [];
      for (let i = 0; i < full.length; i += size) fragments.push(full.slice(i, i + size));
      const { text, calls } = drain(fragments);
      expect(text, `chunk ${size}`).toBe("");
      expect(
        calls.map((c) => c.toolName),
        `chunk ${size}`,
      ).toEqual(["read_file"]);
      expect(JSON.parse(calls[0]!.arguments), `chunk ${size}`).toEqual({
        path: "src/a.ts",
        startLine: 1,
        endLine: 40,
      });
    }
  });

  it("supports the JSON-object form and name(args) form", () => {
    const a = drain(['<tool_call>{"name":"search_files","arguments":{"pattern":"x"}}</tool_call>']);
    expect(a.calls[0]).toMatchObject({ toolName: "search_files", arguments: '{"pattern":"x"}' });
    const b = drain(['<tool_call>git_status(unified_path=".")</tool_call>']);
    expect(b.calls[0]).toMatchObject({ toolName: "git_status", arguments: "{}" });
  });

  it("parses several calls in one stream and keeps surrounding text", () => {
    const { text, calls } = drain([
      "First ",
      "<tool_call>a\n{}\n</tool_call>",
      " middle ",
      '<tool_call>b\n{"x":1}\n</tool_call>',
      " last",
    ]);
    expect(text).toBe("First  middle  last");
    expect(calls.map((c) => c.toolName)).toEqual(["a", "b"]);
    expect(new Set(calls.map((c) => c.toolCallId)).size).toBe(2);
  });

  it("never executes an unclosed or malformed call — it is shown as text", () => {
    const unclosed = drain(["<tool_call>delete_everything\n{}\n"]);
    expect(unclosed.calls).toEqual([]);
    expect(unclosed.text).toContain("<tool_call>delete_everything");
    const malformed = drain(["<tool_call>not a call at all</tool_call>"]);
    expect(malformed.calls).toEqual([]);
    expect(malformed.text).toContain("<tool_call>");
  });

  it("holds back a partial opening tag so text around it is not mangled", () => {
    const { text, calls } = drain(["a <tool", "_call>x\n{}\n</tool_call> b"]);
    expect(text).toBe("a  b");
    expect(calls.map((c) => c.toolName)).toEqual(["x"]);
  });
});
