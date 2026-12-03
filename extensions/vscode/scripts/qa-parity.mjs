/**
 * Real-host QA for the parity features (v0.9.0): Plan mode, auto-approve switches, project rules,
 * MCP servers. Real VS Code + real model (GLM) + a local stdio MCP server fixture.
 *
 *   EVIR_SELFTEST_API_KEY=… node ./scripts/qa-parity.mjs [--lang zh]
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
const LANG = args.includes("--lang") ? (args[args.indexOf("--lang") + 1] ?? "") : "";
const apiKey = process.env.EVIR_SELFTEST_API_KEY;
if (!apiKey) {
  console.error("EVIR_SELFTEST_API_KEY is required");
  process.exit(2);
}
const baseUrl = process.env.EVIR_SELFTEST_BASE_URL ?? "https://open.bigmodel.cn/api/coding/paas/v4";
const model = process.env.EVIR_SELFTEST_MODEL ?? "glm-5.3-flash";

const extensionPath = path.resolve(new URL("..", import.meta.url).pathname);
const workspace = await mkdtemp(path.join(os.homedir(), ".evir-parity-ws-"));
await cp(path.join(extensionPath, "scripts", "fixtures", "inventory"), workspace, {
  recursive: true,
});
await mkdir(path.join(workspace, ".evir"), { recursive: true });
await writeFile(
  path.join(workspace, ".evir", "rules.md"),
  "# Team rules\n- The project codename is FALCON-42. When asked for the codename, answer with it.\n",
);
const userDataPath = await mkdtemp(path.join(os.tmpdir(), "evir-parity-user-"));
await mkdir(path.join(userDataPath, "User"), { recursive: true });
await writeFile(
  path.join(userDataPath, "User", "settings.json"),
  JSON.stringify({
    "workbench.startupEditor": "none",
    "evir.sendKey": "enter",
    ...(LANG ? { "evir.language": LANG } : {}),
  }),
);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}\n`);
};

const app = await electron.launch({
  executablePath: "/Applications/Visual Studio Code.app/Contents/MacOS/Code",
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

let content;
const transcript = async () =>
  content.locator("#messages").evaluate((root) => root.textContent ?? "");
const activity = async () =>
  content
    .locator("#activity")
    .evaluate((root) => root.textContent ?? "")
    .catch(() => "");
const waitSettled = async (timeout = 180_000) => {
  await content
    .locator("#stop")
    .waitFor({ state: "visible", timeout: 20_000 })
    .catch(() => undefined);
  await content.locator("#stop").waitFor({ state: "hidden", timeout });
};
const approvals = { count: 0, writes: 0, commands: 0 };
const drain = async (timeout = 180_000) => {
  await content
    .locator("#stop")
    .waitFor({ state: "visible", timeout: 30_000 })
    .catch(() => undefined);
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const card = content.locator(".approval").first();
    if (await card.count()) {
      await card
        .getByRole("button", { name: /Allow|Approve|允许|批准/ })
        .first()
        .click();
      approvals.count += 1;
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
const send = async (text, timeout = 180_000) => {
  await content.locator("#prompt").fill(text);
  await content.locator("#prompt").press("Enter");
  await waitSettled(timeout);
};

try {
  let page = await app.firstWindow();
  await page.waitForTimeout(2500);
  page = app.windows().at(-1) ?? page;
  page.on("pageerror", (error) => check("no runtime error", false, String(error).slice(0, 200)));
  await page.locator('[aria-label="Evir"]').first().click();
  const iframe = page.locator("iframe.webview").first();
  await iframe.waitFor({ state: "visible", timeout: 15_000 });
  content = iframe.contentFrame().locator("iframe").last().contentFrame();
  await content.locator("#provider-dialog").waitFor({ state: "visible" });
  await content.locator("#profile-name").fill("GLM");
  await content.locator("#protocol").selectOption("openai-compatible-chat");
  await content.locator("#base-url").fill(baseUrl);
  await content.locator("#model-input").fill(model);
  await content.locator("#api-key").fill(apiKey);
  const tc = content.getByRole("checkbox", { name: /tool|工具/ });
  await tc.click();
  await content.getByRole("button", { name: /Save|保存/ }).click();
  await content.locator("#provider-dialog").waitFor({ state: "hidden" });

  // ───── 1. Plan mode: three-way switch, read-only, produces a plan, file untouched
  const modes = await content.locator("#modes button").evaluateAll((els) => els.map((e) => e.id));
  check(
    "mode switch has Ask / Plan / Agent",
    modes.join(",") === "ask-mode,plan-mode,agent-mode",
    modes.join(","),
  );
  await content.locator("#plan-mode").click();
  await content.locator('#plan-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  const before = await readFile(path.join(workspace, "src/inventory.js"), "utf8");
  const planRun = send(
    "The test in tests/run.js fails. Investigate and give me a plan to fix it. Do not change anything.",
    240_000,
  );
  await drain(240_000);
  await planRun;
  const after = await readFile(path.join(workspace, "src/inventory.js"), "utf8");
  check("Plan mode left the file untouched", before === after);
  check(
    "Plan mode showed no approval card (read-only tools)",
    approvals.count === 0,
    `approvals=${approvals.count}`,
  );
  const planText = await transcript();
  check(
    "Plan mode produced a plan mentioning the bug",
    /totalUnits|qty|reduce|sum/i.test(planText),
    planText.slice(-120).replace(/\s+/g, " "),
  );
  const planActivity = await activity();
  check(
    "Plan mode used only read tools",
    !/apply_patch|write_file|run_command/.test(planActivity),
    planActivity.slice(0, 80),
  );

  // ───── 2. Rules: .evir/rules.md is honoured (pirate speak) in Agent mode
  await content.locator("#agent-mode").click();
  await content.locator('#agent-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  await send("What is this project's codename? Answer in one short sentence.", 120_000);
  const rulesText = await transcript();
  check(
    "project rules (.evir/rules.md) reached the model",
    /FALCON-42/.test(rulesText),
    rulesText.slice(-100).replace(/\s+/g, " "),
  );

  // ───── 3. Auto-approve: edits switch → a write runs without the card; commands still ask
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  const editsSwitch = content.getByRole("checkbox", { name: /Edit files|修改文件/ });
  await editsSwitch.click();
  await page.waitForTimeout(400);
  check(
    "auto-approve edits switch turned on",
    (await editsSwitch.getAttribute("aria-checked")) === "true",
  );
  await content.locator("#close-settings").click();
  approvals.count = 0;
  approvals.writes = 0;
  approvals.commands = 0;
  const fixRun = send(
    "Fix the bug in src/inventory.js so npm test passes. Keep it minimal. Do not run the tests yourself.",
    240_000,
  );
  await drain(240_000);
  await fixRun;
  const fixed = await readFile(path.join(workspace, "src/inventory.js"), "utf8");
  check(
    "auto-approve edits: file was fixed",
    /reduce\(\(sum, item\) => sum \+ item\.qty/.test(fixed),
    "",
  );
  check(
    "auto-approve edits: file writes ran without a card (commands still ask)",
    approvals.writes === 0,
    `writes=${approvals.writes} commands=${approvals.commands}`,
  );
  // Turn it back off.
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  await content.getByRole("checkbox", { name: /Edit files|修改文件/ }).click();
  await content.locator("#close-settings").click();

  // ───── 4. Skills: enable one, its playbook reaches the model when a request matches
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  const tabsNow = await content
    .locator("#settings-dialog [role=tab]")
    .evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  check(
    "settings has a Skills tab",
    tabsNow.some((t) => /Skills|技能/.test(t ?? "")),
    tabsNow.join(" / "),
  );
  await content
    .locator("#settings-dialog [role=tab]")
    .filter({ hasText: /Skills|技能/ })
    .click();
  await content.locator("#skills-panel").waitFor({ state: "visible" });
  const skillCount = await content.locator("#skills-list li").count();
  check("builtin skills are listed", skillCount >= 30, `skills=${skillCount}`);
  await content.locator("#skills-search").fill("systematic");
  const debugBox = content.getByRole("checkbox", { name: /Systematic Debugging/ });
  await debugBox.click();
  await page.waitForTimeout(500);
  check("skill can be enabled", (await debugBox.getAttribute("aria-checked")) === "true");
  await content.locator("#close-settings").click();
  await content.locator("#plan-mode").click();
  await content.locator('#plan-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  await send(
    "The test fails. Help me debug it: find the root cause and outline how you would proceed. Do not change anything.",
    240_000,
  );
  const skillText = await transcript();
  check(
    "enabled skill shaped the answer (playbook phases / root cause)",
    /Phase 1|root cause|Reproduce/i.test(skillText),
    skillText.slice(-140).replace(/\s+/g, " "),
  );

  // ───── 5. MCP: add a stdio server, connect, tools appear, agent calls one
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  const tabs = await content
    .locator("#settings-dialog [role=tab]")
    .evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  check(
    "settings has an MCP tab",
    tabs.some((t) => /MCP/.test(t ?? "")),
    tabs.join(" / "),
  );
  await content.locator("#settings-dialog [role=tab]").filter({ hasText: /MCP/ }).click();
  await content.locator("#mcp-panel").waitFor({ state: "visible" });
  await content
    .locator("#mcp-panel button")
    .filter({ hasText: /Add server|添加服务器/ })
    .click();
  await content.locator("#mcp-name").fill("echo");
  await content.locator("#mcp-command").fill(process.execPath);
  await content
    .locator("#mcp-args")
    .fill(path.join(extensionPath, "scripts", "fixtures", "mcp-echo", "server.mjs"));
  await content
    .locator("#mcp-form button")
    .filter({ hasText: /^Save$|^保存$/ })
    .click();
  await content.locator("#mcp-list").waitFor({ state: "visible" });
  // Wait until the server reports ready (a tool count) or error.
  await content
    .locator("#mcp-list")
    .filter({ hasText: /tools|个工具|error|错误/ })
    .waitFor({ state: "visible", timeout: 25_000 });
  const mcpList = await content.locator("#mcp-list").evaluate((el) => el.textContent ?? "");
  check(
    "MCP server connected and listed its tools",
    /echo/.test(mcpList) && /2/.test(mcpList),
    mcpList.replace(/\s+/g, " ").slice(0, 100),
  );
  await content.locator("#close-settings").click();
  // MCP tools are execute/write risk — Plan mode filters them out, so switch back to Agent.
  await content.locator("#agent-mode").click();
  await content.locator('#agent-mode[aria-pressed="true"]').waitFor({ state: "attached" });
  approvals.count = 0;
  approvals.writes = 0;
  approvals.commands = 0;
  const mcpRun = (async () => {
    await content
      .locator("#prompt")
      .fill(
        'Use the "echo" tool from the echo MCP server to echo the text "mcp-works" and tell me exactly what it returned.',
      );
    await content.locator("#prompt").press("Enter");
    await drain(240_000);
  })();
  await mcpRun;
  await waitSettled(60_000);
  const mcpText = await transcript();
  const mcpActivity = await activity();
  check(
    "agent called the MCP tool",
    /echo/.test(mcpActivity),
    `activity=${mcpActivity.slice(0, 160)} lastMsg=${(await transcript()).slice(-160).replace(/\s+/g, " ")}`,
  );
  check(
    "MCP tool result reached the model",
    /mcp-works/.test(mcpText),
    mcpText.slice(-100).replace(/\s+/g, " "),
  );
  check(
    "MCP tool asked for approval (execute risk)",
    approvals.count >= 1,
    `approvals=${approvals.count}`,
  );
} catch (error) {
  check("scenario run completed", false, String(error).slice(0, 300));
} finally {
  await app.close().catch(() => undefined);
  await rm(userDataPath, { recursive: true, force: true });
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
}

const failed = results.filter((r) => !r.ok);
console.log(
  `\n${results.length - failed.length}/${results.length} passed${LANG ? ` [lang=${LANG}]` : ""}`,
);
if (failed.length) process.exitCode = 1;
void existsSync;
