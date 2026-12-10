/**
 * Composer slash commands (`/new`, `/export`, `/plan`, `/agent`, `/help`). Pure so parsing,
 * filtering, key handling and the execution wiring are unit-testable without a DOM; the webview
 * (ChatView / SlashMenu) and the host (`/help` text) both build on it.
 *
 * Rules:
 * - The menu only shows while the whole draft is a single `/word` (no whitespace yet).
 * - A command only runs when it IS the whole input; `/plan look at this` and unknown `/foo` are
 *   ordinary messages and are sent as usual.
 */
import type { Strings } from "./localization";
import type { ConversationMode } from "./types";

export const SLASH_COMMANDS = ["new", "export", "plan", "agent", "help"] as const;
export type SlashCommandId = (typeof SLASH_COMMANDS)[number];

/** The text typed after `/` while the draft is still a single command word; otherwise undefined. */
export function slashQuery(draft: string): string | undefined {
  const match = /^\/(\S*)$/.exec(draft);
  return match ? (match[1] ?? "").toLowerCase() : undefined;
}

/** Commands whose name starts with the typed prefix (menu order), or [] when the menu is off. */
export function matchSlashCommands(draft: string): SlashCommandId[] {
  const query = slashQuery(draft);
  if (query === undefined) return [];
  return SLASH_COMMANDS.filter((id) => id.startsWith(query));
}

/** The command when the entire (trimmed) input is exactly `/name`; otherwise undefined. */
export function exactSlashCommand(draft: string): SlashCommandId | undefined {
  const match = /^\/(\S+)$/.exec(draft.trim());
  const name = match?.[1]?.toLowerCase();
  return SLASH_COMMANDS.find((id) => id === name);
}

export function slashCommandDescription(labels: Strings, id: SlashCommandId): string {
  switch (id) {
    case "new":
      return labels.slashNew;
    case "export":
      return labels.slashExport;
    case "plan":
      return labels.slashPlan;
    case "agent":
      return labels.slashAgent;
    case "help":
      return labels.slashHelp;
  }
}

/** One-line command list for the `/help` information message. */
export function formatSlashHelp(labels: Strings): string {
  const list = SLASH_COMMANDS.map((id) => `/${id} — ${slashCommandDescription(labels, id)}`);
  return `${labels.slashHelpTitle}: ${list.join(" · ")}`;
}

/** What the composer state allows right now (mirrors the header / mode buttons' disabled rules). */
export interface SlashContext {
  /** Same as the header export button: an active conversation with messages. */
  activeSessionId?: string | undefined;
  messageCount: number;
  /** The Plan / Agent buttons' disclosure: non-empty means both are disabled, with this reason. */
  agentBlockedReason: string;
}

/** Why a command cannot run now (shown in the menu and as a notice), or undefined if it can. */
export function slashBlockedReason(
  id: SlashCommandId,
  context: SlashContext,
  labels: Strings,
): string | undefined {
  if ((id === "plan" || id === "agent") && context.agentBlockedReason)
    return context.agentBlockedReason;
  if (id === "export" && (!context.activeSessionId || context.messageCount === 0))
    return labels.exportNothing;
  return undefined;
}

/** The existing UI paths each command reuses (same as the header / mode buttons). */
export interface SlashDeps {
  newSession: () => void;
  exportSession: (id: string) => void;
  setMode: (mode: ConversationMode) => void;
  showHelp: () => void;
  /** A command that cannot run says why instead of doing nothing. */
  notify: (message: string) => void;
}

/** Runs one command; returns false when it was blocked (and a notice was shown instead). */
export function executeSlashCommand(
  id: SlashCommandId,
  context: SlashContext,
  labels: Strings,
  deps: SlashDeps,
): boolean {
  const blocked = slashBlockedReason(id, context, labels);
  if (blocked) {
    deps.notify(labels.slashUnavailable.replace("{command}", id).replace("{reason}", blocked));
    return false;
  }
  switch (id) {
    case "new":
      deps.newSession();
      break;
    case "export":
      if (context.activeSessionId) deps.exportSession(context.activeSessionId);
      break;
    case "plan":
    case "agent":
      deps.setMode(id);
      break;
    case "help":
      deps.showHelp();
      break;
  }
  return true;
}

export type SlashKeyResult =
  { kind: "move"; index: number } | { kind: "run" } | { kind: "close" } | { kind: "pass" };

/**
 * Key handling while the menu is open: ↑/↓ wrap the selection, Enter / Tab run it, Esc closes.
 * Anything during IME composition passes through (the Enter that confirms a candidate must
 * not run a command), as do Shift+Enter / Shift+Tab and other keys.
 */
export function slashMenuKey(
  input: { key: string; isComposing: boolean; shiftKey: boolean },
  count: number,
  index: number,
): SlashKeyResult {
  if (input.isComposing || count === 0) return { kind: "pass" };
  switch (input.key) {
    case "ArrowDown":
      return { kind: "move", index: (index + 1) % count };
    case "ArrowUp":
      return { kind: "move", index: (index - 1 + count) % count };
    case "Enter":
    case "Tab":
      return input.shiftKey ? { kind: "pass" } : { kind: "run" };
    case "Escape":
      return { kind: "close" };
    default:
      return { kind: "pass" };
  }
}
