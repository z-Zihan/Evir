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
