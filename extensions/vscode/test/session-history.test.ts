import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { ExtensionContext, QuickPickItem } from "vscode";
import { ConversationStore } from "../src/conversation-store";
import { setLanguageResolver, strings } from "../src/localization";
import { ProviderStore } from "../src/provider-store";
import { UsageStore } from "../src/usage-store";
import { ViewSessions } from "../src/view-sessions";
import type { State } from "../src/webview/main";
import { SessionsDialog } from "../src/webview/ui/Dialogs";

const modes = ["ask", "plan", "agent"] as const;
const showQuickPick = vi.hoisted(() => vi.fn<(items: QuickPickItem[]) => void>());
vi.mock("vscode", () => ({ window: { showQuickPick } }));
vi.mock("../src/webview/main", () => ({ post: vi.fn() }));

afterEach(() => setLanguageResolver(undefined));

it.each(["en", "zh"] as const)("labels saved modes in the %s history picker", async (language) => {
  setLanguageResolver(() => language);
  const labels = strings(language);
  const storage = { get: () => undefined, update: () => Promise.resolve() };
  const context = { workspaceState: storage, globalState: storage } as unknown as ExtensionContext;
  const conversationStore = new ConversationStore(context);
  const stores = {
    conversationStore,
    providerStore: new ProviderStore(context),
    usage: new UsageStore(context),
  };
  for (const mode of modes) {
    await conversationStore.startDraft();
    await conversationStore.append(
      { id: mode, role: "user", content: mode, createdAt: 1 },
      { mode },
    );
  }
  await new ViewSessions(stores, vi.fn(), vi.fn()).history();
  const items = showQuickPick.mock.lastCall?.[0];
  for (const mode of modes) {
    expect(items?.find((item) => item.label.endsWith(mode))?.detail).toContain(
      ` · ${labels[mode]}`,
    );
  }
});

it.each(["en", "zh"] as const)("labels saved modes in the %s history dialog", (language) => {
  const labels = strings(language);
  for (const mode of modes) {
    const state = { sessions: [{ id: "s", title: "Test", updatedAt: 1, mode }] } as State;
    const html = renderToStaticMarkup(createElement(SessionsDialog, { state, labels }));
    expect(html).toContain(` · ${labels[mode]}`);
  }
});
