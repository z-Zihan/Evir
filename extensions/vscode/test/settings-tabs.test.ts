import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { strings } from "../src/localization";
import { EMPTY_TOTALS } from "../src/usage";
import type { State } from "../src/webview/main";
import { SettingsDialog } from "../src/webview/ui/Dialogs";

vi.mock("../src/webview/main", () => ({ post: vi.fn() }));

const state: State = {
  type: "state",
  configured: false,
  profiles: [],
  hasApiKey: false,
  version: "",
  messages: [],
  mcpServers: [],
  mcpStatus: [],
  skills: [],
  sessions: [],
  activeTitle: "",
  permission: "ask-each",
  settings: {
    language: "auto",
    sendKey: "enter",
    maxSteps: 10,
    showActivity: true,
    autoApprove: { edits: false, safeCommands: false, allCommands: false },
    rules: "",
    defaultMode: "agent",
  },
  running: false,
  workspaceTrusted: false,
  workspaceLocal: false,
  mode: "ask",
  usage: { session: EMPTY_TOTALS, total: EMPTY_TOTALS },
};

describe("settings tabs", () => {
  it.each(["en", "zh"] as const)("keeps all five %s tabs in one wrapping tablist", (language) => {
    const labels = strings(language);
    const html = renderToStaticMarkup(createElement(SettingsDialog, { state, labels }));
    const list = html.match(/<div[^>]*role="tablist"[^>]*>/g);
    expect(list).toHaveLength(1);
    expect(list?.[0]).toContain("flex-wrap");
    expect(list?.[0]).toContain('aria-labelledby="settings-title"');
    expect(Array.from(html.matchAll(/role="tab"[^>]*>([^<]+)</g), (match) => match[1])).toEqual([
      labels.settingsTabConversation,
      labels.settingsTabSkills,
      labels.settingsTabMcp,
      labels.settingsTabFeedback,
      labels.settingsTabAbout,
    ]);
  });
});
