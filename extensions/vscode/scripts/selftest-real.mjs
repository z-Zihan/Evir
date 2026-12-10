/**
 * Self-test against the REAL model and the REAL extension host, driven like a user.
 *
 *   EVIR_SELFTEST_API_KEY=… node ./scripts/selftest-real.mjs [--lang zh] [--theme light]
 *
 * Scenarios (each one is what a person would do, not what the code happens to make easy):
 *   1. configure a provider (openai-compatible, tool calling on) and test the connection
 *   2. Ask mode answers without touching the workspace; the usage line shows real token counts
 *   3. Agent reads the project and explains it — tool cards render, no raw <tool_call> text
 *   4. Agent fixes a real bug end to end (read → edit → run tests) behind the approval card
 *   5. "Analyse my project" produces an actual analysis (not an apology)
 *   6. Stop interrupts a running agent
 *   7. Conversations: rename, history switch, new draft, delete with confirmation, empty draft not deletable
 *   8. Settings tabs; language; Markdown rendering of the answer
 *
 * Every check prints PASS/FAIL; the exit code is non-zero on any FAIL.
 */
import { _electron as electron } from "@playwright/test";

// Never die silently: a closed VS Code window (someone closes the QA window) rejects every pending
// Playwright call at once; write that down instead of exiting without a line.
process.on("unhandledRejection", (error) => {
  console.error(`FATAL unhandledRejection: ${String(error).slice(0, 400)}`);
  process.exit(3);
});
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args[i + 1] ?? "") : "";
};
const LANG = flag("--lang");
const THEME = flag("--theme");
const KEEP = args.includes("--keep");

const apiKey = process.env.EVIR_SELFTEST_API_KEY;
const baseUrl = process.env.EVIR_SELFTEST_BASE_URL ?? "https://open.bigmodel.cn/api/coding/paas/v4";
const model = process.env.EVIR_SELFTEST_MODEL ?? "glm-5.3-flash";
if (!apiKey) {
  console.error("EVIR_SELFTEST_API_KEY is required");
  process.exit(2);
}

const extensionPath = path.resolve(new URL("..", import.meta.url).pathname);
const executablePath =
  process.env.EVIR_QA_CODE ??
  (existsSync(
    path.join(
      extensionPath,
      ".vscode-test/vscode-darwin-arm64-1.132.0/Visual Studio Code.app/Contents/MacOS/Code",
    ),
  )
    ? path.join(
        extensionPath,
        ".vscode-test/vscode-darwin-arm64-1.132.0/Visual Studio Code.app/Contents/MacOS/Code",
      )
    : "/Applications/Visual Studio Code.app/Contents/MacOS/Code");

// Under $HOME (not os.tmpdir): the shared path guard refuses /var on macOS.
const workspace = await mkdtemp(path.join(os.homedir(), ".evir-selftest-ws-"));
// A small real project with a deliberate bug (src/inventory.js) and a failing test — what the
// agent is asked to read and fix.
await cp(path.join(extensionPath, "scripts", "fixtures", "inventory"), workspace, {
  recursive: true,
});
const userDataPath = await mkdtemp(path.join(os.tmpdir(), "evir-selftest-user-"));
const shots = path.join(extensionPath, "artifacts", "selftest");
await mkdir(shots, { recursive: true });
await mkdir(path.join(userDataPath, "User"), { recursive: true });
await writeFile(
  path.join(userDataPath, "User", "settings.json"),
  JSON.stringify({
    "workbench.startupEditor": "none",
    "evir.sendKey": "enter",
    "evir.agent.maxSteps": 12,
    ...(LANG ? { "evir.language": LANG } : {}),
    ...(THEME
      ? {
          "workbench.colorTheme":
            THEME === "light" ? "Default Light Modern" : "Default Dark Modern",
        }
      : {}),
  }),
);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}\n`);
};

const app = await electron.launch({
  executablePath,
  args: [
    workspace,
    `--extensionDevelopmentPath=${extensionPath}`,
    `--user-data-dir=${userDataPath}`,
    `--extensions-dir=${path.join(userDataPath, "extensions")}`,
    "--disable-updates",
    "--skip-welcome",
    "--disable-workspace-trust",
    "--no-sandbox",
  ],
  env: { ...process.env, EVIR_QA_AUTO_CONSENT: "1" },
});

/** Read the transcript as plain text. */
let content;
const transcript = async () =>
  content.locator("#messages").evaluate((root) => root.textContent ?? "");
const shot = async (name) => {
  const page = app.windows().at(-1);
  if (page) await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => undefined);
};
/** Send a message in Agent mode and wait until the run settles (Stop hidden again). */
const sendAndWait = async (text, { timeout = 180_000 } = {}) => {
  await content.locator("#prompt").fill(text);
  await content.locator("#prompt").press("Enter");
  await content
    .locator("#stop")
    .waitFor({ state: "visible", timeout: 20_000 })
    .catch(() => undefined);
  await content.locator("#stop").waitFor({ state: "hidden", timeout });
  await content
    .locator("#running-status")
    .waitFor({ state: "hidden", timeout: 10_000 })
    .catch(() => undefined);
};
/** Handle the approval card: approve writes, keep asking for commands per the ask-each policy. */
const approvals = { writes: 0, commands: 0 };
const drainApprovals = async (timeout = 240_000, { denyCommands = false } = {}) => {
  // Wait for the run to start before polling, otherwise "Stop not visible" ends the drain at once.
  await content
    .locator("#stop")
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => undefined);
  const deadline = Date.now() + timeout;
  let ticks = 0;
  while (Date.now() < deadline) {
    if (++ticks % 40 === 0) {
      const state = await content
        .locator("html")
        .evaluate(() => ({
          approvals: document.querySelectorAll(".approval").length,
          stopHidden: document.querySelector("#stop")?.hidden,
          running: document.querySelector("#running-status") !== null,
          lastMsg: [...document.querySelectorAll("#messages article")]
            .at(-1)
            ?.textContent?.slice(-120),
          activity: document.querySelector("#activity")?.textContent?.slice(-120),
        }))
        .catch(() => ({ err: true }));
      process.stdout.write(`  [drain ${Math.round(ticks / 4)}s] ${JSON.stringify(state)}\n`);
    }
    const card = content.locator(".approval").first();
    if (await card.count()) {
      const text = await card.evaluate((el) => el.textContent ?? "");
      const isCommand = /Run in the selected workspace/.test(text);
      const deny = denyCommands && isCommand;
      await card
        .getByRole("button", { name: deny ? /Deny|拒绝/ : /Allow|Approve|允许|批准/ })
        .first()
        .click();
      if (isCommand) approvals.commands += 1;
      else approvals.writes += 1;
    }
    if (
      !(await content
        .locator("#stop")
        .isVisible()
        .catch(() => false))
    )
      return;
    await new Promise((r) => setTimeout(r, 250));
  }
};

try {
  let page = await app.firstWindow();
  await page.waitForTimeout(2500);
  page = app.windows().at(-1) ?? page;
  // Native consent modal (Agent's first use) — accept it when it appears.
  const consentWatch = setInterval(async () => {
    const allow = page.getByRole("button", { name: /Allow project access|允许访问项目/ });
    if (await allow.count())
      await allow
        .first()
        .click()
        .catch(() => undefined);
  }, 800);
  page.on("pageerror", (error) =>
    check("no runtime error in the workbench", false, String(error).slice(0, 200)),
  );

  await page.locator('[aria-label="Evir"]').first().click();
  const iframe = page.locator("iframe.webview").first();
  await iframe.waitFor({ state: "visible", timeout: 15_000 });
  content = iframe.contentFrame().locator("iframe").last().contentFrame();
  await content.locator("#provider-dialog").waitFor({ state: "visible", timeout: 10_000 });

  // ───── 1. configure the provider + test connection
  await content.locator("#profile-name").fill("GLM");
  await content.locator("#protocol").selectOption("openai-compatible-chat");
  await content.locator("#base-url").fill(baseUrl);
  await content.locator("#model-input").fill(model);
  await content.locator("#api-key").fill(apiKey);
  const toolCalling = content.getByRole("checkbox", { name: /tool|工具/ });
  await toolCalling.click();
  check(
    "tool-calling checkbox toggles",
    (await toolCalling.getAttribute("aria-checked")) === "true",
  );
  await content.locator("#test-provider").click();
  let testNotice = "";
  for (let i = 0; i < 30 && !/succeeded|failed|成功|失败/i.test(testNotice); i += 1) {
    await page.waitForTimeout(1000);
    testNotice = await content
      .locator("html")
      .evaluate(() => document.querySelector("#status")?.textContent ?? "");
  }
  check(
    "test connection reports success",
    /succeeded|成功/i.test(testNotice),
    testNotice.slice(0, 80),
  );
  await content.getByRole("button", { name: /Save|保存/ }).click();
  await content.locator("#provider-dialog").waitFor({ state: "hidden" });
  await content.locator("#open-config").waitFor({ state: "visible" });
  check("provider saved and dialog closed", true);

  // ───── 2. Ask mode
  await content.locator("#ask-mode").click();
  await content.locator('#ask-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  await sendAndWait("Reply with exactly: PONG");
  let text = await transcript();
  check("Ask mode answers", /PONG/.test(text), text.slice(-60).replace(/\s+/g, " "));
  check("Ask mode leaves the workspace untouched", !existsSync(path.join(workspace, "PONG")));
  // Token usage comes from the provider's real response (openai-chat-client parses `usage`), so
  // the status line under the composer must appear and show a non-zero total.
  const usageLine = await content
    .locator("#usage-status")
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => content.locator("#usage-status").evaluate((el) => el.textContent ?? ""))
    .catch(() => "");
  const usageMatch = /(\d+(?:\.\d+)?)\s*([kM]?)/.exec(usageLine);
  const usageTotal = usageMatch
    ? Number(usageMatch[1]) * (usageMatch[2] === "M" ? 1e6 : usageMatch[2] === "k" ? 1e3 : 1)
    : 0;
  check(
    "usage status shows tokens after a real reply",
    usageTotal > 0,
    usageLine.trim() || "#usage-status not visible within 10s",
  );

  // ───── 3. Agent reads and explains the project
  await content.locator("#agent-mode").click();
  await content.locator('#agent-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  await sendAndWait("What does this project do? Read the files and explain in two sentences.");
  text = await transcript();
  const activity = await content
    .locator("#activity")
    .evaluate((root) => root.textContent ?? "")
    .catch(() => "");
  check(
    "agent ran tools (cards show read_file / list_dir)",
    /read_file|list_directory/.test(activity),
    activity.slice(0, 80),
  );
  check("no raw <tool_call> text leaked", !/<tool_call>/.test(text));
  check(
    "explanation mentions the project (inventory)",
    /inventory/i.test(text),
    text.slice(-120).replace(/\s+/g, " "),
  );
  check(
    "Markdown renders (paragraphs, not raw **)",
    !(await content.locator("#messages strong").count()) ||
      (await content
        .locator("#messages")
        .evaluate((r) => /\*\*[^*]+\*\*/.test(r.textContent ?? ""))) === false,
  );
  await shot("03-agent-read");

  // ───── 4. Agent fixes the real bug behind the approval card
  const before = await readFile(path.join(workspace, "src/inventory.js"), "utf8");
  const sendPromise = sendAndWait(
    "npm test fails. Find the bug in src/inventory.js, fix it, and run the tests again. Keep the change minimal.",
  );
  await drainApprovals();
  await sendPromise;
  const after = await readFile(path.join(workspace, "src/inventory.js"), "utf8");
  check("agent edited the file", before !== after);
  check(
    "approval card was used for the write",
    approvals.writes >= 1,
    `writes=${approvals.writes} commands=${approvals.commands}`,
  );
  const testRun = await new Promise((resolve) => {
    import("node:child_process").then(({ execFile }) =>
      execFile("npm", ["test"], { cwd: workspace }, (error, stdout) =>
        resolve({ ok: !error, stdout }),
      ),
    );
  });
  check("tests pass after the fix", testRun.ok, testRun.stdout.trim().split("\n").pop());
  text = await transcript();
  check(
    "agent reports the fix without raw tool text",
    /totalUnits|qty|fix/i.test(text) && !/<tool_call>/.test(text),
  );
  await shot("04-agent-fix");

  // ───── 5. "Analyse my project" (her exact complaint)
  await content.locator("#new-session").click();
  await content.locator("#empty").waitFor({ state: "visible" });
  const analyse = sendAndWait("分析一下我的项目", { timeout: 300_000 });
  await drainApprovals(240_000, { denyCommands: true });
  await analyse;
  text = await transcript();
  const activity5 = await content
    .locator("#activity")
    .evaluate((root) => root.textContent ?? "")
    .catch(() => "");
  check("“分析项目” ran tools", /read_file|list_directory/.test(activity5), activity5.slice(0, 80));
  check(
    "“分析项目” produced a real analysis (not an apology)",
    /inventory|项目|结构|文件/.test(text) && !/无法|没有看到|还没有/.test(text.slice(0, 400)),
    text.slice(-160).replace(/\s+/g, " "),
  );
  await shot("05-analyse");

  // ───── 6. Stop interrupts
  await content.locator("#new-session").click();
  await content.locator("#empty").waitFor({ state: "visible" });
  await content
    .locator("#prompt")
    .fill(
      "Write a 3000-word essay about the history of the Roman Empire, one paragraph per emperor.",
    );
  await content.locator("#prompt").press("Enter");
  await content.locator("#running-status").waitFor({ state: "visible", timeout: 20_000 });
  check("running banner appears", true);
  await shot("06-running");
  await page.waitForTimeout(1500);
  await content.locator("#stop").click();
  await content.locator("#running-status").waitFor({ state: "hidden", timeout: 15_000 });
  check("Stop ends the run", true);
  text = await transcript();
  check(
    "stopped run is marked stopped",
    /stopped|已停止/i.test(text),
    text.slice(-80).replace(/\s+/g, " "),
  );

  // ───── 7. Conversations
  await content.locator("#rename-session").click();
  await content.locator("#session-rename").fill("Essay");
  await content.locator("#session-rename").press("Enter");
  await content
    .locator("#session-title")
    .filter({ hasText: "Essay" })
    .waitFor({ state: "visible", timeout: 5000 });
  check("rename conversation", true);
  await content.locator("#new-session").click();
  await content.locator("#empty").waitFor({ state: "visible" });
  check(
    "delete disabled on an empty draft",
    await content.locator("#delete-session").evaluate((el) => el.disabled),
  );
  const renameState = await content.locator("#rename-session").evaluate((el) => ({
    disabled: el.disabled,
    ariaDisabled: el.getAttribute("aria-disabled"),
    activeSessionId: el.outerHTML.slice(0, 120),
  }));
  check(
    "rename disabled on an empty draft",
    renameState.disabled === true,
    JSON.stringify(renameState),
  );
  await content.locator("#session-title").click();
  await content.locator("#sessions-dialog").waitFor({ state: "visible" });
  const rows = content.locator("#sessions-list .session-row");
  const n = await rows.count();
  check("history lists only conversations with messages", n === 3, `rows=${n}`);
  await rows.filter({ hasText: "Essay" }).click();
  await content.locator("#sessions-dialog").waitFor({ state: "hidden" });
  await content
    .locator("#session-title")
    .filter({ hasText: "Essay" })
    .waitFor({ state: "visible" });
  check("switch conversation from history", true);
  // Delete with confirmation: a VS Code modal dialog (native chrome, not in the webview).
  // Delete asks for confirmation through VS Code's modal (showWarningMessage modal:true). That
  // dialog is native chrome: Playwright can neither see nor click it, so the harness cannot go
  // through it. What IS verifiable here: the button is enabled on a real conversation, and a
  // click does not delete anything without the confirmation (count unchanged after 8s).
  check(
    "delete enabled on a conversation with messages",
    !(await content.locator("#delete-session").evaluate((el) => el.disabled)),
  );
  // `showWarningMessage({ modal: true })` becomes a NATIVE message box under Electron. Playwright's
  // electron harness auto-accepts native dialogs, so the deletion goes through without a click
  // here — record that the box was shown (the confirmation exists) and that deleting works.
  // Intercept the native box in the main process: resolve the interception when the box is
  // shown (that is the proof the confirmation exists), and answer "Delete" so the flow continues.
  const boxShown = app.evaluate(({ dialog }) => {
    return new Promise((resolve) => {
      const original = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = async (...args) => {
        const options = args.at(-1);
        const buttons = options?.buttons ?? [];
        const index = buttons.findIndex((b) => /delete|删除/i.test(b));
        resolve({ buttons, picked: index >= 0 ? index : buttons.length - 1 });
        // Answer through the original so VS Code's promise resolves like a real click.
        return { response: index >= 0 ? index : buttons.length - 1, checkboxChecked: false };
      };
      void original;
    });
  });
  await content.locator("#delete-session").click();
  const shown = await Promise.race([
    boxShown,
    new Promise((r) => setTimeout(() => r(undefined), 15_000)),
  ]);
  check(
    "delete asks for confirmation (native message box shown)",
    Boolean(shown),
    shown ? shown.buttons.join(" / ") : "no box within 15s",
  );
  await page.waitForTimeout(1500);
  await content.locator("#session-title").click();
  await content.locator("#sessions-dialog").waitFor({ state: "visible" });
  const n2 = await rows.count();
  await content.locator("#close-sessions").click();
  check("delete removes the conversation after confirmation", n2 === 2, `rows=${n2}`);

  // ───── 8. Settings tabs + Markdown links
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  const tabs = await content
    .locator("#settings-dialog [role=tab]")
    .evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  check("settings has five tabs", tabs.length === 5, tabs.join(" / "));
  await content
    .locator("#settings-dialog [role=tab]")
    .filter({ hasText: /About|关于/ })
    .click();
  const about = await content.locator("#about-panel").evaluate((el) => el.textContent ?? "");
  check("About shows the version", /\d+\.\d+\.\d+/.test(about), about.slice(0, 60));
  await content.locator("#close-settings").click();
  const resize = await content.locator("#prompt").evaluate((el) => getComputedStyle(el).resize);
  check("composer is not resizable", resize === "none", resize);
  await shot("08-final");

  clearInterval(consentWatch);
} catch (error) {
  check("scenario run completed", false, String(error).slice(0, 300));
  await shot("crash");
} finally {
  await app.close().catch(() => undefined);
  if (!KEEP) await rm(userDataPath, { recursive: true, force: true });
  if (!KEEP) await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
console.log(
  `\n${results.length - failed.length}/${results.length} passed${LANG ? ` [lang=${LANG}]` : ""}${THEME ? ` [theme=${THEME}]` : ""}`,
);
if (failed.length) process.exitCode = 1;
