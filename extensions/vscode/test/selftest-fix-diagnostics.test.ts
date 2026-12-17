import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  changedFiles,
  classifyFix,
  lineDiff,
  redact,
  startModelRecorder,
  summarizeCall,
  toolCallsSince,
  type RecordedCall,
} from "../scripts/selftest-fix-diagnostics.mjs";

// selftest-real.mjs scenario 4 relies on these to say WHICH failure it was (a)–(d) and to retry
// only model behaviour, never a product defect.
const BEFORE = "export function totalUnits(inv) {\n  return inv.items.length;\n}\n";
const FIXED =
  "export function totalUnits(inv) {\n  return inv.items.reduce((s, i) => s + i.qty, 0);\n}\n";
const REL = "src/inventory.js";
const patch = (result: string | undefined, old = "inv.items.length", next = "x"): RecordedCall => ({
  name: "apply_patch",
  args: { path: REL, old_content: old, new_content: next },
  result,
});

describe("classifyFix", () => {
  const base = { before: BEFORE, relPath: REL };

  it("passes a changed file with green tests", () => {
    expect(classifyFix({ ...base, after: FIXED, testOk: true, calls: [] })).toMatchObject({
      ok: true,
    });
  });

  it("(b) a write that reported success while the disk is unchanged is a product defect", () => {
    const verdict = classifyFix({
      ...base,
      after: BEFORE,
      testOk: false,
      calls: [patch(`patched /ws/${REL}`)],
    });
    expect(verdict).toMatchObject({ ok: false, product: true });
    expect(verdict.label).toMatch(/^\(b\/c\) PRODUCT/);
  });

  it("(a) identical replacement / original content written back is the model, not the product", () => {
    const same = patch(`patched /ws/${REL}`, "inv.items.length", "inv.items.length");
    const sameVerdict = classifyFix({ ...base, after: BEFORE, testOk: false, calls: [same] });
    expect(sameVerdict.ok).toBe(false);
    expect(sameVerdict.product).toBeUndefined();
    expect(sameVerdict.label).toMatch(/^\(a\) .*no-op/);
    const rewrite: RecordedCall = {
      name: "write_file",
      args: { path: REL, content: BEFORE },
      result: "wrote 60 bytes to x",
    };
    expect(
      classifyFix({ ...base, after: BEFORE, testOk: false, calls: [rewrite] }).product,
    ).toBeUndefined();
  });

  it("(a/c) a rejected write the model saw is model behaviour (retryable)", () => {
    const verdict = classifyFix({
      ...base,
      after: BEFORE,
      testOk: false,
      calls: [patch("old_content not found in file — patch cannot be applied")],
    });
    expect(verdict.product).toBeUndefined();
    expect(verdict.label).toMatch(/^\(a\/c\).*old_content not found/);
  });

  it("(d) writes to other files only", () => {
    const other: RecordedCall = {
      name: "write_file",
      args: { path: "src/other.js", content: "x" },
      result: "wrote 1 bytes to /ws/src/other.js",
    };
    expect(classifyFix({ ...base, after: BEFORE, testOk: false, calls: [other] }).label).toMatch(
      /^\(d\)/,
    );
    expect(
      classifyFix({ ...base, after: BEFORE, testOk: false, calls: [], otherChanges: ["+notes.md"] })
        .label,
    ).toMatch(/^\(d\)/);
  });

  it("(a) no write call at all, and a wrong fix", () => {
    expect(classifyFix({ ...base, after: BEFORE, testOk: false, calls: [] }).label).toMatch(
      /no write call/,
    );
    expect(
      classifyFix({ ...base, after: FIXED, testOk: false, calls: [patch(`patched /ws/${REL}`)] })
        .label,
    ).toMatch(/tests still fail/);
  });
});

describe("toolCallsSince / summaries", () => {
  it("pairs the last request's tool calls (after its last user message) with their results", () => {
    const requests = [
      {
        at: 1,
        messages: [
          { role: "user", content: "explain" },
          {
            role: "assistant",
            tool_calls: [{ id: "old", function: { name: "read_file", arguments: "{}" } }],
          },
        ],
      },
      {
        at: 2,
        messages: [
          { role: "user", content: "explain" },
          { role: "user", content: "npm test fails" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "c1",
                function: {
                  name: "apply_patch",
                  arguments: JSON.stringify({ path: REL, old_content: "a", new_content: "a" }),
                },
              },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: `patched /ws/${REL}` },
          {
            role: "assistant",
            tool_calls: [
              {
                id: "c2",
                function: { name: "run_command", arguments: '{"program":"npm","args":["test"]}' },
              },
            ],
          },
        ],
      },
    ];
    const calls = toolCallsSince(requests, 1);
    expect(calls.map((c) => c.name)).toEqual(["apply_patch", "run_command"]);
    expect(calls[0]?.result).toBe(`patched /ws/${REL}`);
    expect(calls[1]?.result).toBeUndefined();
    expect(summarizeCall(calls[0]!)).toMatch(/\[IDENTICAL old\/new, 1 chars\] → patched/);
    expect(summarizeCall(calls[1]!)).toMatch(/^run_command npm test → \(no result recorded\)/);
    expect(toolCallsSince(requests, 2)).toEqual([]);
    const real = summarizeCall({
      name: "apply_patch",
      args: {
        path: REL,
        old_content: "/** doc */\n  return inv.items.length;",
        new_content: "/** doc */\n  return inv.items.reduce((s, i) => s + i.qty, 0);",
      },
      result: "patched",
    });
    expect(real).toContain('-"length" +"reduce((s, i) => s + i.qty, 0)"');
  });

  it("lineDiff shows the changed line; changedFiles lists other files; redact hides the key", () => {
    expect(lineDiff(BEFORE, FIXED)).toContain("-   return inv.items.length;");
    expect(lineDiff(BEFORE, FIXED)).toContain(
      "+   return inv.items.reduce((s, i) => s + i.qty, 0);",
    );
    expect(lineDiff(BEFORE, BEFORE)).toBe("(no change)");
    const a = new Map([
      [REL, BEFORE],
      ["README.md", "r"],
    ]);
    const b = new Map([
      [REL, FIXED],
      ["README.md", "r2"],
      ["new.js", ""],
    ]);
    expect(changedFiles(a, b, REL)).toEqual(["+new.js", "~README.md"]);
    expect(redact("key sk-0123456789abcdef here", ["sk-0123456789abcdef"])).toBe(
      "key [REDACTED] here",
    );
  });
});

describe("startModelRecorder", () => {
  it("forwards requests (status, streamed body) and records chat messages, not headers", async () => {
    let seenAuth = "";
    const upstream = createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        res.writeHead(201, { "content-type": "text/event-stream" });
        res.write(`data: ${req.url} ${body.length}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const port = (upstream.address() as AddressInfo).port;
    const recorder = await startModelRecorder(`http://127.0.0.1:${port}/api/v4/`);
    try {
      const payload = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hi" }] });
      const response = await fetch(`${recorder.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: "Bearer secret-key-123", "content-type": "application/json" },
        body: payload,
      });
      expect(response.status).toBe(201);
      expect(await response.text()).toBe(
        `data: /api/v4/chat/completions ${payload.length}\n\ndata: [DONE]\n\n`,
      );
      expect(seenAuth).toBe("Bearer secret-key-123");
      expect(recorder.requests).toHaveLength(1);
      expect(recorder.requests[0]?.messages).toEqual([{ role: "user", content: "hi" }]);
      expect(JSON.stringify(recorder.requests)).not.toContain("secret-key-123");
    } finally {
      await recorder.close();
      await new Promise((r) => upstream.close(r));
    }
  });
});
