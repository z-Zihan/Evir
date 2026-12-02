/**
 * Text-format tool calls.
 *
 * Some OpenAI-"compatible" endpoints (GLM/Z.ai in particular) emit tool calls as plain text —
 * `<tool_call>list_dir\n{"path":"."}</tool_call>` — instead of `delta.tool_calls`, especially when
 * the model was trained on that format. Left alone, the user sees raw `<tool_call>` text and
 * nothing executes. This module turns such text into the same events the structured path yields.
 *
 * Streaming-safe: text arrives in fragments, so an incremental scanner keeps a buffer, emits
 * text-delta only for content that is provably outside a call, and emits the call once its
 * closing tag arrives. A `<tool_call>` that never closes is flushed as text at the end.
 */

export type ParsedTextToolCall = { toolCallId: string; toolName: string; arguments: string };

const OPEN = "<tool_call>";
const CLOSE = "</tool_call>";

export class TextToolCallScanner {
  private buffer = "";
  private callIndex = 0;
  private inCall = false;

  /** Feed a text fragment; returns the plain text that can be shown and the calls completed by it. */
  push(fragment: string): { text: string; calls: ParsedTextToolCall[] } {
    this.buffer += fragment;
    let text = "";
    const calls: ParsedTextToolCall[] = [];
    for (;;) {
      if (this.inCall) {
        const close = this.buffer.indexOf(CLOSE);
        if (close < 0) break; // wait for the rest of the call
        const body = this.buffer.slice(0, close);
        this.buffer = this.buffer.slice(close + CLOSE.length);
        this.inCall = false;
        const call = parseCall(body, this.callIndex++);
        if (call) calls.push(call);
        else text += OPEN + body + CLOSE; // malformed → show as-is
        continue;
      }
      const open = this.buffer.indexOf(OPEN);
      if (open < 0) {
        // Hold back a possible partial opening tag at the tail (e.g. "<tool" split across chunks).
        const hold = partialSuffix(this.buffer, OPEN);
        const emit = this.buffer.slice(0, this.buffer.length - hold);
        this.buffer = this.buffer.slice(this.buffer.length - hold);
        text += emit;
        break;
      }
      text += this.buffer.slice(0, open);
      this.buffer = this.buffer.slice(open + OPEN.length);
      this.inCall = true;
    }
    return { text, calls };
  }

  /** At end of stream: anything left is text (an unclosed call is shown, never executed). */
  flush(): string {
    const rest = this.inCall ? OPEN + this.buffer : this.buffer;
    this.buffer = "";
    this.inCall = false;
    return rest;
  }
}

function parseCall(body: string, index: number): ParsedTextToolCall | undefined {
  const trimmed = body.trim();
  if (!trimmed) return undefined;
  // Form 1: name on the first line, JSON arguments after.
  const newline = trimmed.indexOf("\n");
  if (newline > 0 && !trimmed.startsWith("{")) {
    const name = trimmed.slice(0, newline).trim();
    const args = trimmed.slice(newline + 1).trim();
    if (isValidName(name) && looksLikeJson(args)) {
      return { toolCallId: `text-call-${index}`, toolName: name, arguments: args };
    }
    return undefined;
  }
  // Form 2: a JSON object with name + arguments.
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        name?: unknown;
        arguments?: unknown;
        parameters?: unknown;
      };
      const name = typeof parsed.name === "string" ? parsed.name : undefined;
      const raw = parsed.arguments ?? parsed.parameters;
      const args = typeof raw === "string" ? raw : raw !== undefined ? JSON.stringify(raw) : "{}";
      if (name && isValidName(name))
        return { toolCallId: `text-call-${index}`, toolName: name, arguments: args };
    } catch {
      return undefined;
    }
  }
  // Form 3: name(args...) — GLM sometimes drops the JSON braces.
  const m = /^([A-Za-z_][\w-]*)\s*\((.*)\)\s*$/s.exec(trimmed);
  if (m && isValidName(m[1]!)) {
    const args = m[2]!.trim();
    return {
      toolCallId: `text-call-${index}`,
      toolName: m[1]!,
      arguments: looksLikeJson(args) ? args : "{}",
    };
  }
  return undefined;
}

function isValidName(name: string): boolean {
  return /^[A-Za-z_][\w.-]{0,127}$/.test(name);
}

function looksLikeJson(value: string): boolean {
  const first = value.trim()[0];
  return first === "{" || first === "[";
}

/** Length of the longest suffix of `text` that is a proper prefix of `tag`. */
function partialSuffix(text: string, tag: string): number {
  const max = Math.min(text.length, tag.length - 1);
  for (let length = max; length > 0; length -= 1) {
    if (tag.startsWith(text.slice(text.length - length))) return length;
  }
  return 0;
}
