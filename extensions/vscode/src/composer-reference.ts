/** Longest selection pasted verbatim; beyond that only the first lines plus a count. */
const MAX_INLINE_SELECTION_LINES = 12;

/** `path:line` + fenced snippet for a selection, so the model can locate it without re-reading. */
export function formatSelectionReference(
  relativePath: string,
  startLine: number,
  selectedText: string,
): string {
  const lines = selectedText.split(/\r?\n/);
  const body =
    lines.length > MAX_INLINE_SELECTION_LINES
      ? [
          ...lines.slice(0, MAX_INLINE_SELECTION_LINES),
          `… (${lines.length - MAX_INLINE_SELECTION_LINES} more lines)`,
        ]
      : lines;
  return `\`${relativePath}:${startLine}\`\n\`\`\`\n${body.join("\n")}\n\`\`\`\n`;
}

/** What Enter should do in the composer. Pure so the send-key rules can be unit-tested. */
export function enterAction(input: {
  sendKey: string;
  shiftKey: boolean;
  modKey: boolean;
  isComposing: boolean;
}): "send" | "newline" | "ignore" {
  if (input.isComposing) return "ignore"; // IME candidate confirmation
  if (input.modKey) return "send"; // ⌘/Ctrl+Enter always sends
  if (input.sendKey === "mod+enter") return "newline";
  return input.shiftKey ? "newline" : "send";
}

/**
 * Reference text for a workspace resource: root-relative in multi-root workspaces (two
 * `src/a.ts` must not collide), the full URI for anything that is not a `file` resource
 * (untitled, notebook cells, virtual documents) so the scheme survives.
 */
export function displayReference(scheme: string, uri: string, relativePath: () => string): string {
  return scheme === "file" ? relativePath() : uri;
}
