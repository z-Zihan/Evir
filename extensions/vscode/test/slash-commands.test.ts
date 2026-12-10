import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { strings } from "../src/localization";
import {
  exactSlashCommand,
  executeSlashCommand,
  formatSlashHelp,
  matchSlashCommands,
  slashBlockedReason,
  slashMenuKey,
  slashQuery,
  SLASH_COMMANDS,
  type SlashContext,
  type SlashDeps,
} from "../src/slash-commands";
import { webviewMessageSchema } from "../src/types";
import { SlashMenu } from "../src/webview/ui/SlashMenu";

const en = strings("en");
const ready: SlashContext = { activeSessionId: "s1", messageCount: 2, agentBlockedReason: "" };

describe("slash command parsing", () => {
  it("opens the menu only while the whole draft is a single /word", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/pl")).toBe("pl");
    expect(slashQuery("/PL")).toBe("pl");
    expect(slashQuery("")).toBeUndefined();
    expect(slashQuery("plan")).toBeUndefined();
    expect(slashQuery(" /plan")).toBeUndefined();
    expect(slashQuery("/plan ")).toBeUndefined();
    expect(slashQuery("/plan look at this")).toBeUndefined();
    expect(slashQuery("/plan\nmore")).toBeUndefined();
  });

  it("filters by prefix and hides when nothing matches", () => {
    expect(matchSlashCommands("/")).toEqual([...SLASH_COMMANDS]);
    expect(matchSlashCommands("/pl")).toEqual(["plan"]);
    expect(matchSlashCommands("/a")).toEqual(["agent"]);
    expect(matchSlashCommands("/e")).toEqual(["export"]);
    expect(matchSlashCommands("/plan")).toEqual(["plan"]);
    expect(matchSlashCommands("/foo")).toEqual([]);
    expect(matchSlashCommands("/plans")).toEqual([]);
    expect(matchSlashCommands("")).toEqual([]);
    expect(matchSlashCommands("hello /plan")).toEqual([]);
  });

  it("runs a command only when it is the whole input", () => {
    expect(exactSlashCommand("/plan")).toBe("plan");
    expect(exactSlashCommand("  /help \n")).toBe("help");
    expect(exactSlashCommand("/NEW")).toBe("new");
    expect(exactSlashCommand("/plan look at this")).toBeUndefined();
    expect(exactSlashCommand("/foo")).toBeUndefined();
    expect(exactSlashCommand("/pl")).toBeUndefined();
    expect(exactSlashCommand("/")).toBeUndefined();
    expect(exactSlashCommand("")).toBeUndefined();
    expect(exactSlashCommand("plan")).toBeUndefined();
  });
});

describe("slash command availability", () => {
  it("blocks Plan / Agent with the mode buttons' reason", () => {
    const blocked = { ...ready, agentBlockedReason: en.untrustedWorkspace };
    expect(slashBlockedReason("plan", blocked, en)).toBe(en.untrustedWorkspace);
    expect(slashBlockedReason("agent", blocked, en)).toBe(en.untrustedWorkspace);
    expect(slashBlockedReason("new", blocked, en)).toBeUndefined();
    expect(slashBlockedReason("plan", ready, en)).toBeUndefined();
  });

  it("blocks export like the header button (no conversation or no messages)", () => {
    expect(slashBlockedReason("export", ready, en)).toBeUndefined();
    expect(slashBlockedReason("export", { ...ready, messageCount: 0 }, en)).toBe(en.exportNothing);
    expect(slashBlockedReason("export", { ...ready, activeSessionId: undefined }, en)).toBe(
      en.exportNothing,
    );
  });
});

function deps() {
  return {
    newSession: vi.fn<SlashDeps["newSession"]>(),
    exportSession: vi.fn<SlashDeps["exportSession"]>(),
    setMode: vi.fn<SlashDeps["setMode"]>(),
    showHelp: vi.fn<SlashDeps["showHelp"]>(),
    notify: vi.fn<SlashDeps["notify"]>(),
  } satisfies SlashDeps;
}

describe("slash command execution wiring", () => {
  it("/new uses the new-session action", () => {
    const d = deps();
    expect(executeSlashCommand("new", ready, en, d)).toBe(true);
    expect(d.newSession).toHaveBeenCalledOnce();
  });

  it("/export exports the active conversation", () => {
    const d = deps();
    executeSlashCommand("export", ready, en, d);
    expect(d.exportSession).toHaveBeenCalledWith("s1");
  });

  it("/plan and /agent switch the mode", () => {
    const d = deps();
    executeSlashCommand("plan", ready, en, d);
    executeSlashCommand("agent", ready, en, d);
    expect(d.setMode.mock.calls).toEqual([["plan"], ["agent"]]);
  });

  it("/help asks the host to list the commands", () => {
    const d = deps();
    executeSlashCommand("help", ready, en, d);
    expect(d.showHelp).toHaveBeenCalledOnce();
  });

  it("a blocked command says why instead of doing nothing", () => {
    const d = deps();
    const blocked = { ...ready, agentBlockedReason: en.noTools, messageCount: 0 };
    expect(executeSlashCommand("agent", blocked, en, d)).toBe(false);
    expect(executeSlashCommand("export", blocked, en, d)).toBe(false);
    expect(d.setMode).not.toHaveBeenCalled();
    expect(d.exportSession).not.toHaveBeenCalled();
    expect(d.notify.mock.calls).toEqual([
      [`/agent is not available: ${en.noTools}`],
      [`/export is not available: ${en.exportNothing}`],
    ]);
  });

  it("the /help message is part of the validated protocol", () => {
    expect(webviewMessageSchema.safeParse({ type: "show-slash-help" }).success).toBe(true);
  });

  it("formats the help line in both languages", () => {
    const line = formatSlashHelp(en);
    for (const id of SLASH_COMMANDS) expect(line).toContain(`/${id} — `);
    expect(line.startsWith("Evir commands: ")).toBe(true);
    expect(formatSlashHelp(strings("zh"))).toContain("/plan — 切换到规划模式");
  });
});

describe("slash menu keys", () => {
  const key = (k: string, extra: Partial<{ isComposing: boolean; shiftKey: boolean }> = {}) => ({
    key: k,
    isComposing: false,
    shiftKey: false,
    ...extra,
  });

  it("moves the selection with ↑ / ↓ and wraps", () => {
    expect(slashMenuKey(key("ArrowDown"), 3, 0)).toEqual({ kind: "move", index: 1 });
    expect(slashMenuKey(key("ArrowDown"), 3, 2)).toEqual({ kind: "move", index: 0 });
    expect(slashMenuKey(key("ArrowUp"), 3, 0)).toEqual({ kind: "move", index: 2 });
    expect(slashMenuKey(key("ArrowUp"), 3, 2)).toEqual({ kind: "move", index: 1 });
  });

  it("runs on Enter or Tab, closes on Esc", () => {
    expect(slashMenuKey(key("Enter"), 2, 0)).toEqual({ kind: "run" });
    expect(slashMenuKey(key("Tab"), 2, 0)).toEqual({ kind: "run" });
    expect(slashMenuKey(key("Escape"), 2, 0)).toEqual({ kind: "close" });
  });

  it("ignores everything during IME composition", () => {
    for (const k of ["Enter", "Tab", "ArrowDown", "ArrowUp", "Escape"])
      expect(slashMenuKey(key(k, { isComposing: true }), 2, 0)).toEqual({ kind: "pass" });
  });

  it("passes Shift+Enter / Shift+Tab, other keys, and an empty menu through", () => {
    expect(slashMenuKey(key("Enter", { shiftKey: true }), 2, 0)).toEqual({ kind: "pass" });
    expect(slashMenuKey(key("Tab", { shiftKey: true }), 2, 0)).toEqual({ kind: "pass" });
    expect(slashMenuKey(key("a"), 2, 0)).toEqual({ kind: "pass" });
    expect(slashMenuKey(key("Enter"), 0, 0)).toEqual({ kind: "pass" });
  });
});

describe("slash menu rendering", () => {
  const render = (draft: string, context: SlashContext = ready, selected = 0, labels = en) =>
    renderToStaticMarkup(
      createElement(SlashMenu, {
        items: matchSlashCommands(draft),
        selected,
        context,
        labels,
        onRun: () => undefined,
        onHover: () => undefined,
      }),
    );

  it("is hidden without a slash draft or without matches", () => {
    expect(render("")).toBe("");
    expect(render("hello")).toBe("");
    expect(render("/foo")).toBe("");
    expect(render("/plan now")).toBe("");
  });

  it("lists every command for a bare /", () => {
    const html = render("/");
    expect(html).toContain('id="slash-menu"');
    expect(html).toContain('role="listbox"');
    expect(html.match(/role="option"/g)).toHaveLength(SLASH_COMMANDS.length);
    expect(html).toContain(en.slashHelp);
  });

  it("filters by prefix and marks the selection", () => {
    const html = render("/", ready, 2);
    expect(html).toMatch(/id="slash-option-plan"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="slash-option-new"[^>]*aria-selected="false"/);
    const filtered = render("/ag");
    expect(filtered.match(/role="option"/g)).toHaveLength(1);
    expect(filtered).toContain('data-command="agent"');
  });

  it("shows why a command is unavailable", () => {
    const html = render("/", { ...ready, agentBlockedReason: en.noTools });
    expect(html).toMatch(/id="slash-option-agent"[^>]*aria-disabled="true"/);
    expect(html).toContain(en.noTools);
    expect(html).not.toMatch(/id="slash-option-new"[^>]*aria-disabled/);
  });

  it("is localized", () => {
    expect(render("/", ready, 0, strings("zh"))).toContain("新建会话");
  });
});
