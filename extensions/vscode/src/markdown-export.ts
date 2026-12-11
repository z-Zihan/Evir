import type { ConversationMessage } from "./types";

/**
 * Conversation → Markdown (pure; no vscode import so it is unit-testable).
 *
 * Layout follows the Desktop exporter (src/features/chat/conversation-export.ts): a title,
 * a metadata quote, one `## Role` section per message, and an "Exported from Evir" footer.
 * Desktop's module is not imported directly — it depends on the Desktop runtime/storage
 * singletons — so only the format is mirrored here. Unlike Desktop, message bodies are kept
 * verbatim: assistant replies are Markdown already, and escaping them would break code blocks.
 * Tool messages collapse to a one-line summary so a long tool output never floods the file.
 */
export interface ExportableConversation {
  title: string;
  mode?: string | undefined;
  createdAt: number;
  updatedAt: number;
  messages: readonly ConversationMessage[];
}

export interface MarkdownExportOptions {
  /** Timestamp printed in the footer (injected for deterministic tests). */
  exportedAt: number;
  /** Model label for the metadata line, e.g. "gpt-5 (OpenAI)". */
  model?: string | undefined;
}

export const TOOL_SUMMARY_MAX = 120;
const UNTITLED = "Untitled conversation";

/**
 * YYYY-MM-DD in the user's local time zone. The heading and file name carry a bare date with no
 * zone marker, so it must be the date the user saw (UTC would print "yesterday" for anyone east
 * of Greenwich exporting after local midnight). Full timestamps in the metadata stay ISO/UTC.
 */
function localDate(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Strips characters that would break the inline-code span around the tool name. */
function safeToolName(name: string | undefined): string {
  const clean = (name ?? "").replace(/[`\r\n]/g, "").trim();
  return clean || "tool";
}

function displayTitle(title: string): string {
  return title.replace(/\s+/g, " ").trim() || UNTITLED;
}

export function conversationToMarkdown(
  conversation: ExportableConversation,
  options: MarkdownExportOptions,
): string {
  const title = displayTitle(conversation.title);
  const lines: string[] = [`# ${title} — ${localDate(conversation.createdAt)}`, ""];
  const meta = [
    conversation.mode ? `Mode: ${conversation.mode}` : undefined,
    options.model ? `Model: ${options.model}` : undefined,
    `Created: ${new Date(conversation.createdAt).toISOString()}`,
    `Updated: ${new Date(conversation.updatedAt).toISOString()}`,
    `Messages: ${conversation.messages.length}`,
  ].filter((part): part is string => part !== undefined);
  lines.push(`> ${meta.join(" | ")}`, "");

  if (conversation.messages.length === 0) {
    lines.push("_This conversation has no messages._", "");
  }

  for (const message of conversation.messages) {
    if (message.role === "tool") {
      const summary = oneLine(message.content, TOOL_SUMMARY_MAX);
      lines.push(
        `> Tool call \`${safeToolName(message.name)}\`${summary ? ` — ${summary}` : ""}`,
        "",
      );
      continue;
    }
    lines.push(`## ${message.role === "user" ? "User" : "Assistant"}`, "");
    const body = message.content.replace(/\r\n/g, "\n").trimEnd();
    lines.push(body || "_(empty)_", "");
  }

  lines.push("---", `*Exported from Evir on ${new Date(options.exportedAt).toISOString()}*`, "");
  return lines.join("\n");
}

/** Default file name: `<title>-<YYYY-MM-DD>.md`, safe on Windows/macOS/Linux. */
export function markdownFileName(
  conversation: Pick<ExportableConversation, "title" | "createdAt">,
): string {
  const base =
    [...displayTitle(conversation.title)]
      // Reserved on Windows plus control characters; dots/spaces at the ends are invalid there too.
      .map((char) => (char.charCodeAt(0) < 0x20 || '<>:"/\\|?*'.includes(char) ? "-" : char))
      .join("")
      .replace(/\s+/g, " ")
      .replace(/^[.\s-]+|[.\s-]+$/g, "")
      .slice(0, 60)
      .trim() || "conversation";
  return `${base}-${localDate(conversation.createdAt)}.md`;
}
