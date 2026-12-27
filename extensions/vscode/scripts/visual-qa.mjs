import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";

const extensionPath = fileURLToPath(new URL("../", import.meta.url));
// Use the pinned test build when present; otherwise any VS Code the developer points at
// (EVIR_QA_CODE=/path/to/Code) or the regular installation — screenshots do not need the pin.
const pinned = fileURLToPath(
  new URL(
    "../.vscode-test/vscode-darwin-arm64-1.132.0/Visual Studio Code.app/Contents/MacOS/Code",
    import.meta.url,
  ),
);
const installed =
  process.platform === "darwin"
    ? "/Applications/Visual Studio Code.app/Contents/MacOS/Code"
    : undefined;
const executablePath =
  process.env.EVIR_QA_CODE ?? (existsSync(pinned) ? pinned : (installed ?? pinned));
const workspacePath = fileURLToPath(new URL("../artifacts/visual-workspace/", import.meta.url));
const outputPath = fileURLToPath(new URL("../artifacts/qa/", import.meta.url));
const profilePath = await mkdtemp(path.join(os.tmpdir(), "evir-vscode-qa-"));
const theme = process.env.EVIR_QA_THEME === "light" ? "light" : "dark";
const suffix =
  (theme === "light" ? "-light" : "") +
  (process.env.EVIR_QA_LANG ? "-" + process.env.EVIR_QA_LANG : "");
const screenshotPath = (name) => path.join(outputPath, `${name}${suffix}.png`);
// `evir.sendKey` in the test profile (below); steps that send a message press the matching key.
const enterSends = process.env.EVIR_QA_SEND_KEY !== "mod+enter";
const userDataPath = path.join(profilePath, "user-data");

await mkdir(workspacePath, { recursive: true });
await mkdir(outputPath, { recursive: true });
await mkdir(path.join(userDataPath, "User"), { recursive: true });
await writeFile(
  path.join(userDataPath, "User", "settings.json"),
  JSON.stringify({
    "workbench.colorTheme": theme === "light" ? "Default Light Modern" : "Default Dark Modern",
    "git.openRepositoryInParentFolders": "never",
    "workbench.startupEditor": "none",
    ...(process.env.EVIR_QA_LANG ? { "evir.language": process.env.EVIR_QA_LANG } : {}),
    // The host pushes the real settings at any time, so send-key behaviour must come from
    // settings.json rather than a mocked state message (which the next real state overwrites).
    "evir.sendKey": process.env.EVIR_QA_SEND_KEY ?? "enter",
  }),
);

// Guard: the webview is compiled to dist/webview.js (+ .css) by scripts/build.mjs. Make sure the
// build is present and parses before launching VS Code, so a broken build fails in a second.
{
  const script = await readFile(path.join(extensionPath, "dist", "webview.js"), "utf8");
  const style = await readFile(path.join(extensionPath, "dist", "webview.css"), "utf8");
  if (script.length < 10_000 || style.length < 1_000)
    throw new Error("dist/webview.{js,css} look empty — run node ./scripts/build.mjs");
  new Function(script); // throws on syntax errors
}
const sampleFile = path.join(workspacePath, "src", "example.ts");
await mkdir(path.dirname(sampleFile), { recursive: true });
const sampleLines = [
  "export const ready = true;",
  "",
  "// Commands are declared in package.json > contributes.commands.",
  "export function describe(commands: string[]): string[] {",
  '  return commands.map((id) => "- " + id + ": " + id.split(".").at(-1));',
  "}",
  "",
];
await writeFile(sampleFile, sampleLines.join("\n"));

let app;
try {
  app = await electron.launch({
    executablePath,
    args: [
      workspacePath,
      sampleFile,
      `--extensionDevelopmentPath=${extensionPath}`,
      `--user-data-dir=${userDataPath}`,
      `--extensions-dir=${path.join(profilePath, "extensions")}`,
      "--disable-updates",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
      "--no-sandbox",
    ],
  });
  let page = await app.firstWindow();
  await page.waitForTimeout(3000);
  const windows = app.windows();
  page = windows.at(-1) ?? page;
  await page.waitForLoadState("domcontentloaded");
  await page.bringToFront();
  await page.screenshot({ path: screenshotPath("vscode-initial-debug") });
  process.stdout.write(
    `VS Code windows: ${JSON.stringify(await Promise.all(windows.map((window) => window.title())))}\n`,
  );
  // Hide the built-in Chat side bar so only Evir is visible.
  await page.keyboard.press("F1");
  await page.keyboard.type("View: Toggle Secondary Side Bar Visibility");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);

  const evirActivity = page.locator('[aria-label="Evir"]').first();
  await evirActivity.waitFor({ state: "visible", timeout: 10_000 });
  await evirActivity.click();

  await page.screenshot({ path: screenshotPath("vscode-evir-open-debug") });
  const iframeList = page.locator("iframe.webview");
  await iframeList.first().waitFor({ state: "visible", timeout: 15_000 });
  const iframeMetadata = await iframeList.evaluateAll((elements) =>
    elements.map((element) => ({
      title: element.getAttribute("title"),
      src: element.getAttribute("src"),
    })),
  );
  process.stdout.write(`Webviews: ${JSON.stringify(iframeMetadata)}\n`);
  const evirIndex = iframeMetadata.findIndex((item) => item.title?.toLowerCase().includes("evir"));
  const iframe = iframeList.nth(evirIndex >= 0 ? evirIndex : 0);
  const frame = iframe.contentFrame();
  await frame.locator("body").waitFor({ state: "attached", timeout: 10_000 });
  process.stdout.write(
    `Evir frame: ${JSON.stringify({ url: await frame.locator("html").evaluate(() => location.href), body: (await frame.locator("body").innerHTML()).slice(0, 500) })}\n`,
  );
  const contentIframe = frame.locator("iframe").last();
  await contentIframe.waitFor({ state: "attached", timeout: 10_000 });
  const contentFrame = contentIframe.contentFrame();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await iframe.screenshot({ path: screenshotPath("evir-config") });

  await contentFrame.locator("#profile-name").fill("QA profile");
  await contentFrame.locator("#model-input").fill("qa-model");
  await contentFrame.locator("#reasoning").selectOption("medium");
  await contentFrame.locator("#api-key").fill("qa-temporary-key");
  // Base UI Checkbox renders a hidden <input id> plus a visible role="checkbox" control; click the
  // visible one (by its label text, as a user would) and read aria-checked.
  const toolCalling = contentFrame.getByRole("checkbox", { name: /tool|工具/ });
  await toolCalling.click();
  if ((await toolCalling.getAttribute("aria-checked")) !== "true")
    throw new Error("tool-calling checkbox did not toggle");
  await contentFrame.getByRole("button", { name: /Save|保存/ }).click();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "hidden" });
  await contentFrame.locator("#open-config").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-empty") });

  // The dialog is dismissable: the empty-state button opens it, ✕ closes it, a state refresh must not bring it back.
  await contentFrame.locator("#open-config").click();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-config") });
  await contentFrame.locator("#close-config").click();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "hidden" });
  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "state", configured: true, hasApiKey: true } }),
    );
  });
  if (await contentFrame.locator("#provider-dialog").evaluate((node) => node.open)) {
    throw new Error("Provider dialog re-opened by itself after being dismissed");
  }
  await contentFrame.locator("#open-config").click();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "visible" });
  await contentFrame.locator("#cancel-config").click();
  await contentFrame.locator("#provider-dialog").waitFor({ state: "hidden" });

  // Default mode is Agent when the workspace is trusted and the model is tool-capable.
  const defaultPressed = await contentFrame.locator("#agent-mode").getAttribute("aria-pressed");
  if (defaultPressed !== "true") throw new Error("Agent should be the default mode when available");

  // Conversations: a new one is a draft (no record until the first message) → send one →
  // rename → new again (draft, nothing in the list for it) → switch back.
  await contentFrame.locator("#new-session").click();
  await contentFrame.locator("#empty").waitFor({ state: "visible" });
  const titleAfterNew = await contentFrame.locator("#session-title").textContent();
  if (titleAfterNew.trim() !== "")
    throw new Error("A new conversation should have an empty title: " + titleAfterNew);
  // Draft: delete / rename have nothing to act on yet.
  if (!(await contentFrame.locator("#delete-session").evaluate((el) => el.disabled)))
    throw new Error("Delete should be disabled on a conversation without messages");
  await contentFrame.locator("#session-title").click();
  await contentFrame.locator("#sessions-dialog").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-sessions") });
  await contentFrame.locator("#close-sessions").click();
  // The first message creates the record (the provider call itself may fail; that is not under
  // test). Ask mode: Agent would first raise the consent dialog, a native modal.
  const modeBefore = await contentFrame.locator("#agent-mode").getAttribute("aria-pressed");
  if (modeBefore === "true") await contentFrame.locator("#ask-mode").click();
  await contentFrame.locator("#prompt").fill("hello from the conversation QA");
  // Send with the configured key: under `mod+enter` a bare Enter only inserts a newline.
  await contentFrame.locator("#prompt").press(enterSends ? "Enter" : "ControlOrMeta+Enter");
  await contentFrame
    .locator("#messages article")
    .filter({ hasText: "hello from the conversation QA" })
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  await contentFrame.locator("#stop").waitFor({ state: "hidden", timeout: 20_000 });
  if (modeBefore === "true") await contentFrame.locator("#agent-mode").click();
  await contentFrame.locator("#rename-session").click();
  await contentFrame.locator("#session-rename").fill("QA session");
  await contentFrame.locator("#session-rename").press("Enter");
  await contentFrame
    .locator("#session-title")
    .filter({ hasText: "QA session" })
    .waitFor({ state: "visible", timeout: 5000 });
  await contentFrame.locator("#new-session").click();
  await contentFrame.locator("#session-title").click();
  await contentFrame.locator("#sessions-dialog").waitFor({ state: "visible" });
  const rows = contentFrame.locator("#sessions-list .session-row");
  if ((await rows.count()) !== 1)
    throw new Error(
      "Expected 1 conversation in history (the new one is a draft), got " + (await rows.count()),
    );
  await rows.filter({ hasText: "QA session" }).click();
  await contentFrame.locator("#sessions-dialog").waitFor({ state: "hidden" });
  await contentFrame
    .locator("#session-title")
    .filter({ hasText: "QA session" })
    .waitFor({ state: "visible", timeout: 5000 });

  // A run in another conversation must not inject messages into the one being viewed.
  await contentFrame.locator("html").evaluate(() => {
    const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
    send({ type: "stream-start", messageId: "foreign-1", sessionId: "not-the-active-one" });
    send({
      type: "stream-delta",
      messageId: "foreign-1",
      content: "leaked",
      sessionId: "not-the-active-one",
    });
    send({
      type: "stream-end",
      messageId: "foreign-1",
      status: "complete",
      sessionId: "not-the-active-one",
    });
  });
  await page.waitForTimeout(300);
  if ((await contentFrame.locator("#messages").textContent()).includes("leaked"))
    throw new Error("A stream from another conversation leaked into the active view");
  // The composer must not stay in its running state (send hidden / stop shown) after a foreign run ends.
  if (
    !(await contentFrame.locator("#send").isVisible()) ||
    (await contentFrame.locator("#stop").isVisible())
  )
    throw new Error("A foreign stream-end must not leave the composer locked");

  // Mode toggle is per conversation and sticks after switching (no bounce back).
  await contentFrame.locator("#ask-mode").click();
  await contentFrame
    .locator('#ask-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 });
  await page.waitForTimeout(800);
  if ((await contentFrame.locator("#ask-mode").getAttribute("aria-pressed")) !== "true")
    throw new Error("Ask mode bounced back after state refresh");
  await contentFrame.locator("#agent-mode").click();
  await contentFrame
    .locator('#agent-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 });
  await page.waitForTimeout(800);
  if ((await contentFrame.locator("#agent-mode").getAttribute("aria-pressed")) !== "true")
    throw new Error("Agent mode bounced back after state refresh");

  // Toolbar model picker reflects the saved profile.
  const modelText = await contentFrame
    .locator("#model")
    .evaluate((node) => node.options[node.selectedIndex]?.textContent ?? "");
  if (!/QA profile/.test(modelText))
    throw new Error(`Model picker does not show the saved profile: ${modelText}`);

  // Settings dialog: language / send key / step limit / activity / feedback.
  await contentFrame.locator("#settings").click();
  await contentFrame.locator("#settings-dialog").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-settings") });
  // The default 298px sidebar used to clip Feedback and hide About in English.
  const settingsTabs = contentFrame.locator("#settings-dialog").getByRole("tab");
  await expect(settingsTabs).toHaveCount(5);
  for (const tab of await settingsTabs.all()) {
    await expect(tab).toBeInViewport({ ratio: 1 });
  }
  await contentFrame.locator("#setting-send-key").selectOption("enter");
  await contentFrame.locator("#setting-max-steps").fill("6");
  await contentFrame.locator("#setting-max-steps").press("Tab");
  await contentFrame.locator("#close-settings").click();
  await contentFrame.locator("#settings-dialog").waitFor({ state: "hidden" });

  // The composer must stay pinned to the bottom with a long conversation.
  await contentFrame.locator("html").evaluate(() => {
    const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
    const messages = Array.from({ length: 12 }, (_, i) => ({
      id: "long" + i,
      role: i % 2 ? "assistant" : "user",
      content:
        "Long message " +
        i +
        ": " +
        "a fairly long line of text to make the conversation scroll. ".repeat(12),
    }));
    send({
      type: "state",
      configured: true,
      hasApiKey: true,
      messages,
      settings: {
        language: "en",
        sendKey: "enter",
        maxSteps: 6,
        showActivity: true,
        autoApprove: { edits: false, safeCommands: false, allCommands: false },
        rules: "",
      },
    });
  });
  const pinned = await contentFrame.locator("html").evaluate(() => {
    const c = document.querySelector(".composer-wrap").getBoundingClientRect();
    const s = document.querySelector("#send").getBoundingClientRect();
    return {
      composerBottom: Math.round(c.bottom),
      sendVisible: s.top >= 0 && s.bottom <= window.innerHeight,
      innerHeight: window.innerHeight,
    };
  });
  if (pinned.composerBottom > pinned.innerHeight + 1 || !pinned.sendVisible) {
    throw new Error(`Composer is not pinned to the bottom: ${JSON.stringify(pinned)}`);
  }
  await iframe.screenshot({ path: screenshotPath("evir-long") });
  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "state", messages: [] } }));
  });
  // Outbound-message tap: the listener is registered once (idempotent), armed where asserted on.
  const armTap = () =>
    contentFrame.locator("html").evaluate(() => {
      if (!window.__qaTapArmed) {
        window.__qaTapArmed = true;
        window.addEventListener("evir-qa-out", (event) => {
          (window.__qaOut ??= []).push(event.detail);
          if (event.detail.type === "error") (window.__qaErrors ??= []).push(event.detail);
        });
      }
      window.__evirQaTap = true;
      window.__qaOut = [];
    });
  // Attachments land as removable chips above the composer, not as pasted text.
  await armTap();
  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "insert-text",
          text: "",
          attachment: { label: "src/example.ts", text: "@src/example.ts\n" },
        },
      }),
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "insert-text",
          text: "",
          attachment: { label: "README.md", text: "@README.md\n" },
        },
      }),
    );
  });
  await contentFrame.locator("#attachments").waitFor({ state: "visible", timeout: 3000 });
  if ((await contentFrame.locator("#attachments > *").count()) !== 2)
    throw new Error("expected two attachment chips");
  if ((await contentFrame.locator("#prompt").inputValue()) !== "")
    throw new Error("attachments must not be pasted into the composer");
  await contentFrame.locator("#attachments button[aria-label]").first().click();
  if ((await contentFrame.locator("#attachments > *").count()) !== 1)
    throw new Error("removing an attachment chip should leave one");
  await contentFrame.locator("#prompt").fill("what does this file do?");
  await contentFrame.locator("#send").click();
  const sentWithAttachment = await contentFrame
    .locator("html")
    .evaluate(() => window.__qaOut.filter((m) => m.type === "send").map((m) => m.text));
  if (
    !sentWithAttachment[0]?.startsWith("@README.md") ||
    !sentWithAttachment[0]?.endsWith("what does this file do?")
  )
    throw new Error(
      "attachment text should prefix the message: " + JSON.stringify(sentWithAttachment),
    );
  await contentFrame.locator("#attachments").waitFor({ state: "hidden", timeout: 3000 });
  await contentFrame.locator("html").evaluate(() => {
    window.__qaOut = [];
  });

  // Send key behaviour (from settings.json, see above). The UI mirrors outbound messages on
  // `evir-qa-out` when the tap is on.
  await armTap();
  const drained = async () =>
    contentFrame.locator("html").evaluate(() => {
      const out = window.__qaOut;
      window.__qaOut = [];
      return out;
    });
  const sent = async () => (await drained()).filter((message) => message.type === "send");
  // Any runtime error in the webview (e.g. an undefined reference in a handler) fails the run.
  const assertNoRuntimeErrors = async () => {
    const errors = await contentFrame.locator("html").evaluate(() => window.__qaErrors);
    if (errors?.length) throw new Error("webview runtime error(s): " + JSON.stringify(errors));
  };

  // Slash menu: hidden by default, opens on "/", filters by prefix, Esc closes, unknown hides,
  // Enter runs the highlighted command instead of sending, IME Enter does nothing.
  const slashMenu = contentFrame.locator("#slash-menu");
  const slashOptions = contentFrame.locator("#slash-menu [role=option]");
  await contentFrame.locator("#prompt").fill("");
  if (await slashMenu.count()) throw new Error("slash menu must be hidden by default");
  await contentFrame.locator("#prompt").fill("/");
  await slashMenu.waitFor({ state: "visible", timeout: 3000 });
  if ((await slashOptions.count()) !== 5) throw new Error("bare / should list all 5 commands");
  await iframe.screenshot({ path: screenshotPath("evir-slash-menu") });
  await contentFrame.locator("#prompt").press("ArrowDown");
  if ((await contentFrame.locator("#slash-option-export").getAttribute("aria-selected")) !== "true")
    throw new Error("ArrowDown should highlight the second command");
  await contentFrame.locator("#prompt").pressSequentially("he");
  if ((await slashOptions.count()) !== 1) throw new Error("/he should filter to /help");
  await contentFrame
    .locator("#prompt")
    .evaluate((node) =>
      node.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      ),
    );
  if ((await drained()).length !== 0) throw new Error("IME Enter must not run a slash command");
  await contentFrame.locator("#prompt").press("Escape");
  if (await slashMenu.count()) throw new Error("Esc should close the slash menu");
  await contentFrame.locator("#prompt").fill("/foo");
  if (await slashMenu.count()) throw new Error("unknown /foo should hide the slash menu");
  await contentFrame.locator("#prompt").fill("/he");
  await slashMenu.waitFor({ state: "visible", timeout: 3000 });
  await contentFrame.locator("#prompt").press("Enter");
  const afterSlash = await drained();
  if (
    afterSlash.some((m) => m.type === "send") ||
    !afterSlash.some((m) => m.type === "show-slash-help")
  )
    throw new Error(
      "Enter in the slash menu should run /help, not send: " + JSON.stringify(afterSlash),
    );
  if ((await contentFrame.locator("#prompt").inputValue()) !== "")
    throw new Error("running a slash command should clear the composer");
  if (enterSends) {
    // A command followed by text is an ordinary message.
    await contentFrame.locator("#prompt").fill("/plan look at this");
    await contentFrame.locator("#prompt").press("Enter");
    const plain = await sent();
    if (plain.length !== 1 || plain[0].text !== "/plan look at this")
      throw new Error("'/plan look at this' should be sent as a message: " + JSON.stringify(plain));
  }
  await assertNoRuntimeErrors();

  await contentFrame.locator("#prompt").fill("line one");
  await contentFrame.locator("#prompt").press("Shift+Enter");
  await contentFrame.locator("#prompt").type("line two");
  const ta = await contentFrame.locator("#prompt").inputValue();
  if (!/line one\nline two/.test(ta))
    throw new Error("Shift+Enter should insert a newline: " + JSON.stringify(ta));
  if ((await sent()).length !== 0) throw new Error("Shift+Enter must not send");

  // IME: the Enter that confirms a candidate must not send.
  await contentFrame.locator("#prompt").fill("中文");
  await contentFrame
    .locator("#prompt")
    .evaluate((node) =>
      node.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
      ),
    );
  if ((await sent()).length !== 0) throw new Error("Enter during IME composition must not send");

  if (enterSends) {
    await contentFrame.locator("#prompt").fill("line one\nline two");
    await contentFrame.locator("#prompt").press("Enter");
    const afterEnter = await sent();
    if (afterEnter.length !== 1 || !/line one\nline two/.test(afterEnter[0].text))
      throw new Error("Enter should send the draft: " + JSON.stringify(afterEnter));
  }
  // (mod+enter semantics are pinned by the enterAction unit tests; the EVIR_QA_SEND_KEY=mod+enter
  // run exists for the hint text in screenshots — the host's first state can land after our keystrokes.)
  await assertNoRuntimeErrors();
  await contentFrame.locator("html").evaluate(() => {
    window.__evirQaTap = false;
  });
  await contentFrame.locator("#prompt").fill("");

  await contentFrame.locator("#agent-mode").click();
  await contentFrame.locator("#mode-warning").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-agent-disclosure") });

  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: "approval",
          requestId: "00000000-0000-4000-8000-000000000000",
          title: "write_file",
          detail: "Replace src/example.ts (42 characters)\n\nexport const ready = true;",
          risk: "write",
        },
      }),
    );
  });
  await contentFrame.locator(".approval").waitFor({ state: "visible" });
  const approvalFocus = await contentFrame
    .locator("html")
    .evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  if (!/Deny|拒绝/.test(approvalFocus)) {
    throw new Error(`Approval should focus the safe denial action first: ${approvalFocus}`);
  }
  await iframe.screenshot({ path: screenshotPath("evir-approval") });
  await contentFrame.getByRole("button", { name: /Deny|拒绝/ }).click();

  // Synthetic conversation (no network) for Marketplace screenshots. Let any state the host
  // pushes after the previous step settle first — a state with a different activeSessionId
  // would (correctly) clear the in-flight stream we are about to fake.
  await page.waitForTimeout(800);
  await contentFrame.locator("html").evaluate(() => {
    const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
    send({
      type: "state",
      mode: "agent",
      activeSessionId: "s-shots",
      sessions: [
        { id: "s-shots", title: "Command reference", updatedAt: Date.now(), mode: "agent" },
      ],
      messages: [
        {
          id: "u1",
          role: "user",
          content:
            "Find where this extension registers its commands and summarize each one in a line. Then add the list to the README.",
        },
      ],
    });
    send({ type: "stream-start", messageId: "a1" });
    send({ type: "activity", event: "tool-completed", seq: 1, tool: "search_files", risk: "read" });
    send({ type: "activity", event: "tool-completed", seq: 2, tool: "read_file", risk: "read" });
    // Sub-agent delegation: its own card, keyed by label, "running" then "reported".
    send({
      type: "activity",
      event: "subagent-started",
      seq: 3,
      tool: "agent",
      label: "find config",
    });
    send({
      type: "activity",
      event: "subagent-completed",
      seq: 4,
      tool: "agent",
      label: "find config",
      approved: true,
    });
    send({
      type: "stream-delta",
      messageId: "a1",
      content:
        "Commands are declared in `package.json` under `contributes.commands` and activated from `src/extension.ts`.\n\n" +
        "- `evir.open` — opens the Evir view\n" +
        "- `evir.configureProvider` — protocol, base URL, model and API key\n" +
        "- `evir.newConversation` — starts a fresh conversation\n" +
        "- `evir.stop` — aborts the running request and any child process\n" +
        "- `evir.showLastDiff` / `evir.revertLastChange` — inspect or roll back the last file write\n\n" +
        "I'll add this list to the README now — you'll get an approval prompt before anything is written.",
    });
  });
  // Screenshot mid-stream (live text + tool cards), then the settled state the host pushes
  // after the run ends (assistant reply persisted), then the approval for the next step.
  await page.waitForTimeout(400);
  await iframe.screenshot({ path: screenshotPath("evir-streaming") });
  {
    const cards = await contentFrame
      .locator("#activity")
      .evaluate((root) =>
        [...root.querySelectorAll("section, div")]
          .map((el) => el.textContent ?? "")
          .filter((t) => /find config/.test(t)),
      );
    if (!cards.some((t) => /reported/.test(t)))
      throw new Error("sub-agent card should show its label and 'reported'");
  }
  await contentFrame.locator("html").evaluate(() => {
    const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
    send({ type: "stream-end" });
    send({
      type: "state",
      mode: "agent",
      activeSessionId: "s-shots",
      messages: [
        {
          id: "u1",
          role: "user",
          content:
            "Find where this extension registers its commands and summarize each one in a line. Then add the list to the README.",
        },
        {
          id: "a1",
          role: "assistant",
          createdAt: Date.now(),
          content:
            "Commands are declared in `package.json` under `contributes.commands` and activated from `src/extension.ts`.\n\n- `evir.open` — opens the Evir view\n- `evir.configureProvider` — protocol, base URL, model and API key\n\nI'll add this list to the README now — you'll get an approval prompt before anything is written.",
        },
      ],
    });
    send({
      type: "approval",
      requestId: "00000000-0000-4000-8000-000000000001",
      title: "write_file",
      detail:
        "Append to README.md (312 characters)\n\n## Commands\n- `evir.open` — opens the Evir view\n- `evir.configureProvider` — protocol, base URL, model and API key",
      risk: "write",
    });
  });
  await contentFrame.locator(".approval").waitFor({ state: "visible" });
  await iframe.screenshot({ path: screenshotPath("evir-chat") });
  await page.screenshot({ path: screenshotPath("vscode-evir-chat-debug") });
  // Assistant replies render as Markdown: inline code → <code>, list items → <li>.
  const md = await contentFrame.locator("#messages").evaluate((root) => ({
    code: root.querySelectorAll("code").length,
    li: root.querySelectorAll("li").length,
  }));
  if (md.code < 1 || md.li < 2)
    throw new Error("assistant reply should render as Markdown: " + JSON.stringify(md));
  await contentFrame.getByRole("button", { name: /Deny|拒绝/ }).click();
  // Back to a clean state for the layout/focus checks below.
  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "state", messages: [] } }));
  });

  await contentFrame.locator("#prompt").focus();
  await contentFrame.locator("#prompt").press("Tab");
  const focusedId = await contentFrame
    .locator("html")
    .evaluate(() => document.activeElement?.id ?? "");
  const fit = await contentFrame.locator("html").evaluate(() => {
    const composer = document.querySelector(".composer-wrap")?.getBoundingClientRect();
    const toolbar = document.querySelector(".toolbar")?.getBoundingClientRect();
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      composerBottom: composer?.bottom,
      toolbarTop: toolbar?.top,
    };
  });
  if (fit.scrollWidth > fit.innerWidth || (fit.composerBottom ?? Infinity) > fit.innerHeight) {
    throw new Error(`Evir webview does not fit its viewport: ${JSON.stringify(fit)}`);
  }
  // Composer order: prompt → attach → mode toggles → permission → model → send.
  if (focusedId !== "attach")
    throw new Error(`Unexpected keyboard focus after prompt: ${focusedId}`);
  // Send button sits inside the composer card with breathing room, not flush against its edge
  // (measured in the idle state; a hidden button has a zero rect).
  await contentFrame.locator("html").evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type: "state", messages: [], running: false } }),
    );
  });
  await contentFrame.locator("#send").waitFor({ state: "visible", timeout: 5000 });
  const composerGeometry = await contentFrame.locator("html").evaluate(() => {
    const card = document.querySelector(".composer").getBoundingClientRect();
    const send = document.querySelector("#send").getBoundingClientRect();
    return {
      insetRight: Math.round(card.right - send.right),
      insetBottom: Math.round(card.bottom - send.bottom),
      inside: send.left >= card.left && send.right <= card.right && send.bottom <= card.bottom,
    };
  });
  if (
    !composerGeometry.inside ||
    composerGeometry.insetRight < 6 ||
    composerGeometry.insetBottom < 6
  ) {
    throw new Error(
      "Send button must sit inside the composer with padding: " + JSON.stringify(composerGeometry),
    );
  }
  // Permission selector follows the mode: enabled only while Agent is active. The host may
  // bounce Agent back to Ask (untrusted / no workspace), so check against the settled state.
  await page.waitForTimeout(600);
  // enabled ⇔ Agent active AND not running (the send-key test above may have started a run).
  const permissionFollowsMode = async () =>
    contentFrame.locator("html").evaluate(() => {
      const agent = document.querySelector("#agent-mode").getAttribute("aria-pressed") === "true";
      const running = !document.querySelector("#stop").hidden;
      const disabled = document.querySelector("#permission").disabled;
      return disabled === !(agent && !running);
    });
  if (!(await permissionFollowsMode()))
    throw new Error("Permission selector does not follow the mode");
  if (await contentFrame.locator("#agent-mode").isEnabled()) {
    await contentFrame.locator("#agent-mode").click();
    await page.waitForTimeout(600); // let the host's state settle (it may legitimately bounce back to Ask)
    if (!(await permissionFollowsMode()))
      throw new Error("Permission selector does not follow the mode after switching");
  }
  if (await contentFrame.locator("#permission").isDisabled()) {
    // Agent unavailable here: the rest of the permission checks need it, so skip them.
  } else {
    await contentFrame.locator("#permission").selectOption("read-only");
    await page.waitForTimeout(800);
    if ((await contentFrame.locator("#permission").inputValue()) !== "read-only")
      throw new Error("Permission level did not stick after state refresh");
    await contentFrame.locator("#permission").selectOption("ask-each");
    await page.waitForTimeout(600);
  }

  process.stdout.write(
    `${JSON.stringify({ theme, fit, focusedId, approvalFocus, screenshots: outputPath }, null, 2)}\n`,
  );
} finally {
  if (app) await app.close().catch(() => undefined);
  await rm(profilePath, { recursive: true, force: true });
}
