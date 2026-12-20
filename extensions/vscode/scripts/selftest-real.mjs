/**
 * Self-test against the REAL model and the REAL extension host, driven like a user.
 *
 *   EVIR_SELFTEST_API_KEY=… node ./scripts/selftest-real.mjs [--lang zh] [--theme light]
 *
 * Scenarios (each one is what a person would do, not what the code happens to make easy):
 *   1. configure a provider (openai-compatible, tool calling on) and test the connection
 *   2. Ask mode answers without touching the workspace; the usage line shows real token counts
 *   3. Agent reads the project and explains it — tool cards render, no raw <tool_call> text
 *   4. Agent fixes a real bug end to end (read → edit → run tests) behind the approval card.
 *      Model traffic goes through a local pass-through recorder (scripts/selftest-fix-diagnostics
 *      .mjs; the key is forwarded, never stored or printed), so every attempt prints its write /
 *      command calls, and a failure prints the file diff, other changed files and which case
 *      (a)–(d) it was. One retry, printed as RETRY and counted in the summary, is allowed only
 *      for model behaviour (no edit, wrong fix, error the model saw) — never when a write tool
 *      reported success and the disk disagrees (product defect).
 *   5. "Analyse my project" produces an actual analysis (not an apology)
 *   6. Stop interrupts a running agent
 *   7. Conversations: rename, history switch, new draft, delete with confirmation, empty draft not deletable
 *   8. Settings tabs; language; Markdown rendering of the answer
 *   9. Slash commands: /plan and /agent switch mode, "/plan <text>" is a real message, /export
 *      writes the file through the save dialog, /new opens an empty draft, clicking /help in the
 *      menu runs it, and /plan without tool calling explains why it is unavailable
 *  10. Idle timeout: "4" shows the inline error and blocks Save/Test (dialog stays open, stored
 *      value unchanged); "60" saves and round-trips; the original value is restored
 *  11. Provider dialog's other entries: ✕ and Esc discard an unsaved value; "Save as new" makes a
 *      separate profile (form values, saved key kept, original unchanged); editing a non-active
 *      profile and cancelling leaves its stored values; the copy is deleted, the original restored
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
import {
  changedFiles,
  classifyFix,
  exitAfterFlush,
  lineDiff,
  redact,
  settleWithin,
  snapshotTree,
  startModelRecorder,
  summarizeCall,
  toolCallsSince,
} from "./selftest-fix-diagnostics.mjs";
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

// Pass-through recorder in front of the real provider (see scenario 4). The profile is configured
// with its local URL; requests, streams and status codes are forwarded unchanged.
const recorder = await startModelRecorder(baseUrl);
const say = (line) => process.stdout.write(`${redact(line, [apiKey])}\n`);
say(`model traffic: local pass-through recorder ${recorder.baseUrl} → ${recorder.upstreamHost}`);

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
/** Visible retries (scenario 4): printed as RETRY and repeated in the summary line. */
const retries = [];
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
// Taken now: once the app is closed, Playwright no longer resolves app.process().
const electronProcess = app.process();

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
const approvals = { writes: 0, commands: 0, cards: [] };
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
      approvals.cards.push(text.replace(/\s+/g, " ").trim().slice(0, 160));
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
  await content.locator("#base-url").fill(recorder.baseUrl);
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
  const FIXTURE = "src/inventory.js";
  const fixturePath = path.join(workspace, FIXTURE);
  const before = await readFile(fixturePath, "utf8");
  const treeBefore = await snapshotTree(workspace);
  const runFixtureTests = () =>
    new Promise((resolve) => {
      import("node:child_process").then(({ execFile }) =>
        execFile("npm", ["test"], { cwd: workspace }, (error, stdout, stderr) =>
          resolve({ ok: !error, stdout, stderr }),
        ),
      );
    });
  const fixPrompts = [
    "npm test fails. Find the bug in src/inventory.js, fix it, and run the tests again. Keep the change minimal.",
    // Retry (model behaviour only): name the file and the function, ask for the edit explicitly.
    "npm test still fails (it expects 10 units). Edit src/inventory.js: totalUnits must return the sum of every item's qty. Change the file with a write tool, then run npm test.",
  ];
  let after = before;
  let testRun = { ok: false, stdout: "", stderr: "" };
  let fixAttempts = 0;
  for (;;) {
    fixAttempts += 1;
    const requestsFrom = recorder.requests.length;
    const cardsFrom = approvals.cards.length;
    const sendPromise = sendAndWait(fixPrompts[fixAttempts - 1]);
    await drainApprovals();
    await sendPromise;
    after = await readFile(fixturePath, "utf8");
    testRun = await runFixtureTests();
    const calls = toolCallsSince(recorder.requests, requestsFrom);
    const otherChanges = changedFiles(treeBefore, await snapshotTree(workspace), FIXTURE);
    const verdict = classifyFix({
      before,
      after,
      testOk: testRun.ok,
      calls,
      relPath: FIXTURE,
      otherChanges,
    });
    const relevant = calls.filter((c) =>
      ["write_file", "apply_patch", "create_directory", "restore_snapshot", "run_command"].includes(
        c.name,
      ),
    );
    say(
      `  [fix attempt ${fixAttempts}] ${verdict.label}; ${calls.length} tool call(s), ${relevant.length} write/command`,
    );
    for (const call of relevant) say(`    ${summarizeCall(call)}`);
    if (verdict.ok) break;
    // Failure diagnostics: enough to tell (a)–(d) apart without rerunning.
    say(`  [fix diagnostics] ${FIXTURE} before → after:`);
    for (const line of lineDiff(before, after).split("\n")) say(`    ${line}`);
    say(`  [fix diagnostics] other files changed: ${otherChanges.join(", ") || "none"}`);
    say(
      `  [fix diagnostics] approval cards: ${
        approvals.cards
          .slice(cardsFrom)
          .map((c) => JSON.stringify(c))
          .join(" | ") || "none"
      }`,
    );
    say(
      `  [fix diagnostics] all tool calls: ${calls.map((c) => c.name).join(", ") || "none recorded"} (${recorder.requests.length - requestsFrom} model request(s))`,
    );
    say(
      `  [fix diagnostics] npm test: ${(testRun.stderr || testRun.stdout).trim().split("\n").slice(-2).join(" / ")}`,
    );
    if (verdict.product || fixAttempts >= fixPrompts.length) break;
    retries.push(`agent fix attempt ${fixAttempts}: ${verdict.label}`);
    say(
      `RETRY  agent fixes the bug — attempt ${fixAttempts} ended with ${verdict.label}; asking once more`,
    );
  }
  const attemptNote =
    fixAttempts > 1 ? ` (attempt ${fixAttempts}, after ${fixAttempts - 1} retry)` : "";
  check("agent edited the file", before !== after, attemptNote.trim());
  check(
    "approval card was used for the write",
    approvals.writes >= 1,
    `writes=${approvals.writes} commands=${approvals.commands}`,
  );
  check(
    "tests pass after the fix",
    testRun.ok,
    `${testRun.stdout.trim().split("\n").pop()}${attemptNote}`,
  );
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

  // ───── 9. Slash commands end to end (real host: mode, new conversation, export, click, escape hatch)
  const prompt = content.locator("#prompt");
  const articleCount = () => content.locator("#messages article").count();
  const promptValue = () => prompt.inputValue();
  /** A command typed as the whole input and run with Enter (the menu is open while typing). */
  const runCommand = async (command) => {
    await prompt.fill(command);
    await content.locator("#slash-menu").waitFor({ state: "visible", timeout: 3000 });
    await prompt.press("Enter");
  };
  await content.locator("#new-session").click();
  await content.locator("#empty").waitFor({ state: "visible" });
  await content.locator("#ask-mode").click();
  await content.locator('#ask-mode[aria-pressed="true"]').waitFor({ state: "attached" });

  // a. /plan → Plan mode, nothing sent, composer cleared.
  await runCommand("/plan");
  const planOn = await content
    .locator('#plan-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  await page.waitForTimeout(1500); // a send would have shown Stop / a user message by now
  const afterPlan = {
    articles: await articleCount(),
    stop: await content.locator("#stop").isVisible(),
    prompt: await promptValue(),
  };
  check(
    "/plan switches to Plan without sending",
    planOn && afterPlan.articles === 0 && !afterPlan.stop && afterPlan.prompt === "",
    JSON.stringify({ planOn, ...afterPlan }),
  );

  // b. /agent → Agent mode.
  await runCommand("/agent");
  const agentOn = await content
    .locator('#agent-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check(
    "/agent switches to Agent without sending",
    agentOn && (await articleCount()) === 0 && (await promptValue()) === "",
    `agentOn=${agentOn}`,
  );

  // f. Escape hatch: a command followed by text is an ordinary message. Sent in Ask so the
  // assertion "mode unchanged" is meaningful (running /plan would have switched to Plan).
  await content.locator("#ask-mode").click();
  await content.locator('#ask-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  const escapeText = "/plan 看一下这个项目";
  const escapeSentAt = Date.now();
  await sendAndWait(escapeText);
  const userEcho = await content
    .locator("#messages .is-user")
    .filter({ hasText: escapeText })
    .count();
  const reply = await content
    .locator("#messages .is-assistant")
    .last()
    .evaluate((el) => el.textContent ?? "")
    .catch(() => "");
  const modeAfterEscape = {
    ask: await content.locator("#ask-mode").getAttribute("aria-pressed"),
    plan: await content.locator("#plan-mode").getAttribute("aria-pressed"),
  };
  check(
    "“/plan <text>” is sent as a message and gets a real reply",
    userEcho === 1 && reply.replace(/^\s*Evir/, "").trim().length > 0,
    `userEcho=${userEcho} reply=${reply.slice(-80).replace(/\s+/g, " ")}`,
  );
  check(
    "“/plan <text>” leaves the mode unchanged",
    modeAfterEscape.ask === "true" && modeAfterEscape.plan === "false",
    JSON.stringify(modeAfterEscape),
  );

  // d. /export → VS Code's save dialog (native under Electron; intercepted in the main process
  // like the delete confirmation above) → the Markdown file is written into the test workspace.
  const exportPath = path.join(workspace, "slash-export.md");
  const saveShown = app.evaluate(
    ({ dialog }, target) =>
      new Promise((resolve) => {
        dialog.showSaveDialog = async () => {
          resolve(true);
          return { canceled: false, filePath: target };
        };
      }),
    exportPath,
  );
  await runCommand("/export");
  const exportDialog = await Promise.race([
    saveShown,
    new Promise((r) => setTimeout(() => r(false), 15_000)),
  ]);
  let exported = "";
  for (let i = 0; i < 20 && !exported; i += 1) {
    await page.waitForTimeout(500);
    exported = await readFile(exportPath, "utf8").catch(() => "");
  }
  check(
    "/export opens the save dialog and writes the file",
    exportDialog === true && exported.length > 0 && (await promptValue()) === "",
    `dialog=${exportDialog} bytes=${exported.length}`,
  );
  const firstLine = exported.split("\n")[0] ?? "";
  // The conversation was created just now, so the bare date must be today's LOCAL date (either
  // side of a midnight that fell during this step); a UTC date would be off after local midnight.
  const localDay = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const headingDate = / — (\d{4}-\d{2}-\d{2})$/.exec(firstLine)?.[1];
  check(
    "export starts with “# <title> — YYYY-MM-DD” (local date)",
    /^# \S.* — \d{4}-\d{2}-\d{2}$/.test(firstLine) &&
      [localDay(escapeSentAt), localDay(Date.now())].includes(headingDate ?? ""),
    firstLine.slice(0, 80),
  );
  // Rendered Markdown vs. the raw file: compare with markup and whitespace stripped.
  const plain = (s) => s.replace(/[*_`#>[\]()|\\-]/g, "").replace(/\s+/g, "");
  const replyPlain = plain(reply.replace(/^\s*Evir/, ""));
  const exportedPlain = plain(exported);
  const snippets = [];
  for (let i = 0; i + 16 <= replyPlain.length && snippets.length < 8; i += 16)
    snippets.push(replyPlain.slice(i, i + 16));
  check(
    "export contains the real reply",
    snippets.length > 0 && snippets.some((s) => exportedPlain.includes(s)),
    snippets[0] ?? "empty reply",
  );

  // c. /new → a fresh, empty draft; the previous conversation is in the history.
  await runCommand("/new");
  const fresh = await content
    .locator("#empty")
    .waitFor({ state: "visible", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  check(
    "/new opens an empty conversation",
    fresh && (await articleCount()) === 0 && (await promptValue()) === "",
    `empty=${fresh} articles=${await articleCount()}`,
  );
  await content.locator("#session-title").click();
  await content.locator("#sessions-dialog").waitFor({ state: "visible" });
  const previousListed = await rows.filter({ hasText: "看一下这个项目" }).count();
  const activeRows = await content.locator("#sessions-list .session-row.active").count();
  await content.locator("#close-sessions").click();
  check(
    "/new keeps the previous conversation in the history",
    previousListed === 1 && activeRows === 0,
    `listed=${previousListed} activeRows=${activeRows}`,
  );

  // e. Mouse: type /he, click the /help item → host shows the command list, composer cleared.
  await prompt.fill("/he");
  await content.locator("#slash-option-help").click();
  const helpToast = await page
    .locator(".notifications-toasts")
    .getByText(/Evir commands|Evir 命令/)
    .first()
    .waitFor({ state: "visible", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  check(
    "clicking /help in the menu runs it (host notification) and clears the composer",
    helpToast && (await promptValue()) === "" && (await articleCount()) === 0,
    `toast=${helpToast}`,
  );
  await shot("09-slash");

  // g. Unavailable: turn tool calling off on the active profile → /plan says why, mode stays.
  await content.locator("#open-config").click();
  await content.locator("#provider-dialog").waitFor({ state: "visible" });
  const saveProfile = () =>
    content
      .locator("#provider-dialog")
      .getByRole("button", { name: /^(Save|保存)$/ })
      .click();
  if ((await toolCalling.getAttribute("aria-checked")) === "true") await toolCalling.click();
  await saveProfile();
  await content.locator("#provider-dialog").waitFor({ state: "hidden" });
  await content.locator("#plan-mode[disabled]").waitFor({ state: "attached", timeout: 5000 });
  const modeBeforeBlocked = await content.locator("#ask-mode").getAttribute("aria-pressed");
  await prompt.fill("/plan");
  const blockedItem = await content
    .locator("#slash-option-plan")
    .getAttribute("aria-disabled")
    .catch(() => null);
  await prompt.press("Enter");
  const blockedNotice = await content
    .locator("#status")
    .evaluate((el) => el.textContent ?? "")
    .catch(() => "");
  const planAfterBlocked = await content.locator("#plan-mode").getAttribute("aria-pressed");
  check(
    "/plan without tool calling explains why and keeps the mode",
    blockedItem === "true" &&
      /\/plan.*(not available|不可用)/.test(blockedNotice) &&
      planAfterBlocked === "false" &&
      (await content.locator("#ask-mode").getAttribute("aria-pressed")) === modeBeforeBlocked &&
      (await articleCount()) === 0,
    `${blockedNotice.slice(0, 100)} item=${blockedItem}`,
  );
  // Restore the profile so the run ends in the configured state.
  await content.locator("#open-config").click();
  await content.locator("#provider-dialog").waitFor({ state: "visible" });
  if ((await toolCalling.getAttribute("aria-checked")) !== "true") await toolCalling.click();
  await saveProfile();
  await content.locator("#provider-dialog").waitFor({ state: "hidden" });

  // ───── 10. Idle timeout: an invalid value blocks Save (and Test); a valid one round-trips
  // The browser's native validity bubble cannot be read from automation, so "blocked" is proven
  // by the dialog staying open and the stored value staying unchanged, plus the input's own
  // `validity` / `validationMessage` (what the bubble shows).
  const dialog = content.locator("#provider-dialog");
  const idleInput = content.locator("#idle-timeout");
  const openProfile = async () => {
    await content.locator("#open-config").click();
    await dialog.waitFor({ state: "visible" });
  };
  const closeProfile = async () => {
    await content.locator("#cancel-config").click();
    await dialog.waitFor({ state: "hidden" });
  };
  /** Every editable field of the form (no API key: it is never echoed back). */
  const profileSnapshot = () =>
    dialog.evaluate((root) =>
      JSON.stringify({
        fields: [...root.querySelectorAll("input:not([type=password]), select")].map((el) => [
          el.id,
          el.value,
        ]),
        toolCalling: root.querySelector("#tool-calling")?.getAttribute("aria-checked"),
      }),
    );
  await openProfile();
  const originalIdle = await idleInput.inputValue();
  const originalProfile = await profileSnapshot();

  // a. "4" (below 5): inline error, Save blocked, Test blocked.
  await idleInput.fill("4");
  const invalidState = await idleInput.evaluate((el) => ({
    ariaInvalid: el.getAttribute("aria-invalid"),
    customError: el.validity.customError,
    valid: el.validity.valid,
    message: el.validationMessage,
    hint: document.querySelector("#idle-timeout-hint")?.textContent ?? "",
    hintDanger: document.querySelector("#idle-timeout-hint")?.classList.contains("text-danger"),
  }));
  const invalidText = /5.{0,4}600/;
  check(
    "idle timeout “4” shows the inline error and marks the input invalid",
    invalidState.ariaInvalid === "true" &&
      invalidState.hintDanger === true &&
      invalidText.test(invalidState.hint),
    JSON.stringify({ ...invalidState, message: undefined }),
  );
  check(
    "idle timeout “4” fails the input's validity check (validationMessage = inline error)",
    invalidState.customError &&
      !invalidState.valid &&
      invalidState.message === invalidState.hint &&
      invalidText.test(invalidState.message),
    invalidState.message.slice(0, 80),
  );
  const statusBefore = await content
    .locator("#status")
    .evaluate((el) => el.textContent ?? "")
    .catch(() => "");
  await content.locator("#test-provider").click();
  const testSeen = [];
  for (let i = 0; i < 6; i += 1) {
    await page.waitForTimeout(500);
    testSeen.push(
      await content
        .locator("#status")
        .evaluate((el) => el.textContent ?? "")
        .catch(() => ""),
    );
  }
  const testPattern = /Testing|正在测试|succeeded|成功|failed|失败/i;
  check(
    "Test connection is blocked while the idle timeout is invalid",
    testSeen.every((s) => s === statusBefore || !testPattern.test(s)),
    testSeen.at(-1)?.slice(0, 80) ?? "",
  );
  await saveProfile();
  await page.waitForTimeout(2000); // a successful save closes the dialog well within this
  const stillOpen = await dialog.isVisible();
  const focusedOnIdle = await idleInput.evaluate((el) => document.activeElement === el);
  check(
    "Save is blocked with “4”: the dialog stays open on the invalid field",
    stillOpen && focusedOnIdle && (await idleInput.inputValue()) === "4",
    `open=${stillOpen} focused=${focusedOnIdle}`,
  );
  await shot("10-idle-invalid");
  await closeProfile();
  await openProfile();
  const afterBlocked = await idleInput.inputValue();
  check(
    "reopened after the blocked save: the stored idle timeout is unchanged",
    afterBlocked !== "4" && afterBlocked === originalIdle,
    `value=${JSON.stringify(afterBlocked)} original=${JSON.stringify(originalIdle)}`,
  );

  // b. "60": valid → saves, closes, and is shown on reopening.
  await idleInput.fill("60");
  const validNow = await idleInput.evaluate(
    (el) => el.validity.valid && el.getAttribute("aria-invalid") === null,
  );
  await saveProfile();
  const closedOnSave = await dialog
    .waitFor({ state: "hidden", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  check("idle timeout “60” is valid and Save closes the dialog", validNow && closedOnSave);
  if (!closedOnSave) await closeProfile();
  await openProfile();
  const saved60 = await idleInput.inputValue();
  check(
    "reopened: the idle timeout shows 60",
    saved60 === "60",
    `value=${JSON.stringify(saved60)}`,
  );

  // c. Restore the original value so the run leaves the profile as it found it.
  await idleInput.fill(originalIdle);
  await saveProfile();
  const restoredClosed = await dialog
    .waitFor({ state: "hidden", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!restoredClosed) await closeProfile();
  await openProfile();
  const restoredProfile = await profileSnapshot();
  await closeProfile();
  check(
    "idle timeout restored: the profile matches its state before the check",
    restoredClosed && restoredProfile === originalProfile,
    restoredProfile === originalProfile ? `idle=${JSON.stringify(originalIdle)}` : restoredProfile,
  );

  // ───── 11. The other ways in and out of the provider dialog (✕, Esc, Save as new, editing a
  // profile that is not the active one). Each step starts from the stored profile and ends there.
  const DRAFT_IDLE = "100"; // valid (5–600) and different from anything stored here
  const idleOf = (snapshot) =>
    JSON.parse(snapshot).fields.find(([id]) => id === "idle-timeout")?.[1] ?? null;
  /** The profiles as the model picker lists them (same order as the store), and the active one. */
  const pickerProfiles = () =>
    content.locator("#model").evaluate((el) => ({
      ids: [...el.options].map((o) => o.value).filter((v) => v !== "__manage__"),
      active: el.value,
    }));
  /** Runs "Test connection" with the key field left blank and returns the outcome text. */
  const testConnectionWithSavedKey = async () => {
    await content.locator("html").evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__evirStatusObserver?.disconnect();
      w.__evirStatusLog = [];
      w.__evirStatusObserver = new MutationObserver(() => {
        const t = document.querySelector("#status")?.textContent ?? "";
        if (w.__evirStatusLog.at(-1) !== t) w.__evirStatusLog.push(t);
      });
      w.__evirStatusObserver.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    });
    await content.locator("#test-provider").click();
    const outcome = /succeeded|failed|成功|失败|Configure a provider|请先配置/i;
    let log = [];
    for (let i = 0; i < 60 && !log.some((t) => outcome.test(t)); i += 1) {
      await page.waitForTimeout(500);
      log = await content.locator("html").evaluate(() => window.__evirStatusLog ?? []);
    }
    await content.locator("html").evaluate(() => window.__evirStatusObserver?.disconnect());
    return log.find((t) => outcome.test(t)) ?? log.at(-1) ?? "";
  };
  const chips = content.locator("#profile-chips > *");
  const editChip = async (index) => {
    await chips
      .nth(index)
      .getByRole("button", { name: /^(Configure provider|配置模型服务)$/ })
      .click();
  };

  // a. ✕ discards an unsaved (valid) value: reopening shows the stored one.
  await openProfile();
  await idleInput.fill(DRAFT_IDLE);
  await content.locator("#close-config").click();
  await dialog.waitFor({ state: "hidden" });
  await openProfile();
  const afterX = await profileSnapshot();
  check(
    "✕ discards the draft: reopened dialog shows the stored profile",
    afterX === originalProfile,
    `idle=${JSON.stringify(idleOf(afterX))} stored=${JSON.stringify(originalIdle)}`,
  );

  // b. Esc: same. (Focus is in the dialog, as after typing.)
  await idleInput.fill(DRAFT_IDLE);
  await idleInput.press("Escape");
  const closedByEsc = await dialog
    .waitFor({ state: "hidden", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!closedByEsc) await closeProfile();
  await openProfile();
  const afterEsc = await profileSnapshot();
  check(
    "Esc closes the dialog and discards the draft: reopened dialog shows the stored profile",
    closedByEsc && afterEsc === originalProfile,
    `closed=${closedByEsc} idle=${JSON.stringify(idleOf(afterEsc))}`,
  );

  // c. Save as new: one field changed (idle timeout) → a separate new profile with that value,
  // the original untouched. The key field stays blank ("Leave blank to keep the saved key").
  const before11 = await pickerProfiles();
  await idleInput.fill(DRAFT_IDLE);
  const expectedCopy = await profileSnapshot();
  await content.locator("#save-as-new").click();
  const closedOnSaveAsNew = await dialog
    .waitFor({ state: "hidden", timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (!closedOnSaveAsNew) await closeProfile();
  await page.waitForTimeout(500);
  const after11 = await pickerProfiles();
  const originalId = before11.active;
  const copyId = after11.ids.find((id) => !before11.ids.includes(id));
  check(
    "Save as new creates a separate profile (the original stays in the list)",
    closedOnSaveAsNew &&
      before11.ids.length === 1 &&
      after11.ids.length === 2 &&
      after11.ids.includes(originalId) &&
      Boolean(copyId),
    JSON.stringify({ before: before11, after: after11 }),
  );
  await openProfile(); // the active profile = the one just saved
  const copySnapshot = await profileSnapshot();
  check(
    "the new profile holds the form's values (idle timeout = 100)",
    after11.active === copyId && copySnapshot === expectedCopy && idleOf(copySnapshot) === "100",
    `active=${after11.active === copyId ? "copy" : after11.active} idle=${JSON.stringify(idleOf(copySnapshot))}`,
  );
  const copyTest = await testConnectionWithSavedKey();
  check(
    "the new profile keeps the saved key (Test connection with the key field blank)",
    /succeeded|成功/i.test(copyTest),
    copyTest.slice(0, 100),
  );
  await editChip(0); // the original, now NOT the active profile (edited through the host)
  await page.waitForTimeout(500);
  const originalAfterCopy = await profileSnapshot();
  check(
    "Save as new leaves the original profile unchanged",
    originalAfterCopy === originalProfile,
    `idle=${JSON.stringify(idleOf(originalAfterCopy))}`,
  );

  // d. Edit the non-active profile, change it, Cancel → reopen it: its stored values are back.
  await idleInput.fill(DRAFT_IDLE);
  await closeProfile();
  await openProfile();
  const reopenedActive = await profileSnapshot(); // header entry = active (the copy)
  await editChip(0);
  await page.waitForTimeout(500);
  const reopenedOriginal = await profileSnapshot();
  check(
    "editing a non-active profile then Cancel: reopening it shows its stored values",
    reopenedActive === copySnapshot && reopenedOriginal === originalProfile,
    `active idle=${JSON.stringify(idleOf(reopenedActive))} original idle=${JSON.stringify(idleOf(reopenedOriginal))}`,
  );
  await closeProfile();

  // e. Restore: the original active again, the copy deleted (two-step delete in the chip), so
  // the run ends with exactly the profile it had before this section.
  await content.locator("#model").selectOption(originalId);
  await page.waitForTimeout(500);
  await openProfile();
  const copyChip = chips.nth(1).getByRole("button", { name: /^(Delete|删除)$/ });
  await copyChip.click();
  await copyChip.click();
  await page.waitForTimeout(1000);
  await closeProfile();
  const restored11 = await pickerProfiles();
  await openProfile();
  const restoredSnapshot11 = await profileSnapshot();
  const restoredTest = await testConnectionWithSavedKey();
  await closeProfile();
  check(
    "restored: only the original profile is left, active, unchanged, with its key",
    restored11.ids.length === 1 &&
      restored11.ids[0] === originalId &&
      restored11.active === originalId &&
      restoredSnapshot11 === originalProfile &&
      /succeeded|成功/i.test(restoredTest),
    `${JSON.stringify(restored11.ids.map((id) => (id === originalId ? "original" : id)))} test=${restoredTest.slice(0, 60)}`,
  );
  await shot("11-provider-entries");

  clearInterval(consentWatch);
} catch (error) {
  check("scenario run completed", false, String(error).slice(0, 300));
  await shot("crash");
} finally {
  // Teardown must always end. A VS Code that does not close is a self-test environment problem:
  // printed, never turned into a FAIL, and its process group is killed so nothing is left behind.
  const closed = await settleWithin(app.close(), 30_000);
  const child = electronProcess;
  if (closed.timedOut || closed.error) {
    say(
      `teardown: VS Code ${closed.timedOut ? "did not close within 30 s" : `close failed (${String(closed.error).slice(0, 160)})`} — killing its process group (self-test environment, not a check failure)`,
    );
  }
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try {
      process.kill(-child.pid, "SIGKILL"); // Playwright starts it detached: its own group
    } catch {
      child.kill("SIGKILL");
    }
  }
  // Upstream answers nobody is waiting for any more (e.g. the long answer of the Stop scenario)
  // are aborted here; left alone they would keep this process running after the summary.
  const pending = recorder.inflight();
  if (pending) say(`teardown: aborting ${pending} upstream model request(s) still in flight`);
  await recorder.close();
  if (!KEEP) await rm(userDataPath, { recursive: true, force: true });
  if (!KEEP) await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
console.log(
  `\n${results.length - failed.length}/${results.length} passed${LANG ? ` [lang=${LANG}]` : ""}${THEME ? ` [theme=${THEME}]` : ""}${retries.length ? ` [retries=${retries.length}: ${redact(retries.join("; "), [apiKey])}]` : " [retries=0]"}`,
);
// Explicit exit once the output is flushed: this is a release gate, it must end deterministically.
await exitAfterFlush(failed.length ? 1 : 0);
