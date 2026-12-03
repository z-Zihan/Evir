/**
 * Real-host integration: the extension's agent run uses the SHARED Evir tools (desktop's
 * LOCAL_FILE_TOOLS + ToolExecutor on the VS Code storage adapter). A local OpenAI-compatible
 * server makes the model call `read_file` for a file in the QA workspace, then answer. We
 * assert the tool actually ran in VS Code (the file's content reached the model) and the
 * transcript shows the tool card + final reply.
 *
 *   node ./scripts/qa-shared-tools.mjs
 */
import { _electron as electron } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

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

// Under $HOME, not os.tmpdir(): on macOS tmpdir is /var/folders/…, and the shared tools'
// path guard (same as the desktop) refuses /var as a system prefix.
const workspace = await mkdtemp(path.join(os.homedir(), ".evir-qa-ws-"));
await mkdir(path.join(workspace, "src"), { recursive: true });
const SECRET_LINE =
  "export const QA_SHARED_TOOLS_MARKER = '7f3a9c'; // read by the shared read_file tool";
await writeFile(path.join(workspace, "src", "marker.ts"), `${SECRET_LINE}\n`);

// --- fake OpenAI-compatible chat server: turn 1 → tool call read_file; turn 2 → final answer.
const seen = { requests: [], toolResultSeen: false };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const parsed = JSON.parse(body || "{}");
    const messages = parsed.messages ?? [];
    seen.requests.push(messages);
    const hasToolResult = messages.some((m) => m.role === "tool");

    if (hasToolResult) {
      const toolMessage = messages.find((m) => m.role === "tool");
      seen.toolResultSeen = String(toolMessage?.content ?? "").includes("7f3a9c");
      const answer = seen.toolResultSeen
        ? "The marker file exports QA_SHARED_TOOLS_MARKER = '7f3a9c'."
        : "I could not read the marker.";
      const sse = `data: ${JSON.stringify({ id: "r2", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: answer }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(sse);
      return;
    }
    const call = {
      id: "call_read_1",
      type: "function",
      function: { name: "read_file", arguments: JSON.stringify({ path: "src/marker.ts" }) },
    };
    const sse =
      `data: ${JSON.stringify({ id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, ...call }] }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ id: "r1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n` +
      `data: [DONE]\n\n`;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(sse);
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const userDataPath = await mkdtemp(path.join(os.tmpdir(), "evir-shared-tools-user-"));
await mkdir(path.join(userDataPath, "User"), { recursive: true });
await writeFile(
  path.join(userDataPath, "User", "settings.json"),
  JSON.stringify({
    "workbench.startupEditor": "none",
    "evir.sendKey": "enter",
    "evir.agent.maxSteps": 4,
  }),
);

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

let failed = undefined;
try {
  let page = await app.firstWindow();
  await page.waitForTimeout(2500);
  page = app.windows().at(-1) ?? page;
  await page.locator('[aria-label="Evir"]').first().click();
  const iframe = page.locator("iframe.webview").first();
  await iframe.waitFor({ state: "visible", timeout: 15_000 });
  const content = iframe.contentFrame().locator("iframe").last().contentFrame();
  await content.locator("#provider-dialog").waitFor({ state: "visible", timeout: 10_000 });
  // Configure the fake provider with tool calling on.
  await content.locator("#profile-name").fill("QA shared tools");
  await content.locator("#protocol").selectOption("openai-compatible-chat");
  await content.locator("#base-url").fill(`http://127.0.0.1:${port}/v1`);
  await content.locator("#model-input").fill("qa-model");
  await content.locator("#api-key").fill("qa-key");
  const toolCalling = content.getByRole("checkbox", { name: /tool|工具/ });
  await toolCalling.click();
  if ((await toolCalling.getAttribute("aria-checked")) !== "true")
    throw new Error("tool-calling did not toggle");
  await content.getByRole("button", { name: /Save|保存/ }).click();
  await content.locator("#provider-dialog").waitFor({ state: "hidden" });
  // Ask mode first: proves the provider path works (no consent gate, no tools).
  await content.locator("#ask-mode").click();
  await content
    .locator('#ask-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 });
  await content.locator("#prompt").fill("ping");
  await content.locator("#prompt").press("Enter");
  await page.waitForTimeout(2500);
  const askMessages = await content.locator("#messages article").count();
  if (askMessages < 2)
    throw new Error(`Ask-mode sanity run did not produce a reply (${askMessages} articles)`);
  // Agent mode + ask-each (read_file is a read → no prompt).
  await content.locator("#agent-mode").click();
  await content
    .locator('#agent-mode[aria-pressed="true"]')
    .waitFor({ state: "attached", timeout: 5000 });
  // The mock model answers within milliseconds, so poll the DOM at a high rate instead of
  // waiting for the banner: record whether the running banner / tool card ever showed up.
  await content.locator("body").evaluate(() => {
    const win = window;
    win.__evirSeen ??= new Set();
    const observe = () => {
      for (const id of ["running-status", "stop"])
        if (document.getElementById(id) && !document.getElementById(id)?.hidden)
          win.__evirSeen.add(id);
      const activity = document.getElementById("activity");
      if (activity && /read_file/.test(activity.textContent ?? "")) win.__evirSeen.add("tool-card");
    };
    new MutationObserver(observe).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    observe();
  });
  await content.locator("#prompt").fill("What does src/marker.ts export?");
  await content.locator("#prompt").press("Enter");
  await iframe
    .screenshot({ path: path.join(extensionPath, "artifacts", "qa-shared-tools.png") })
    .catch(() => undefined);
  await content.locator("#stop").waitFor({ state: "hidden", timeout: 30_000 });
  await content.locator("#running-status").waitFor({ state: "hidden", timeout: 5_000 });
  const seenUi = await content.locator("body").evaluate(() => [...(window.__evirSeen ?? [])]);
  // Read the transcript now: the later steps (settings, new conversation) change the view.
  const transcript = await content.locator("#messages").evaluate((root) => root.textContent ?? "");
  const toolCard = await content
    .locator("#activity")
    .evaluate((root) => root.textContent ?? "")
    .catch(() => "");
  // The composer must not be user-resizable (VS Code gives webview textareas a drag handle by default).
  const textareaResize = await content
    .locator("#prompt")
    .evaluate((el) => getComputedStyle(el).resize);
  // Settings: three tabs, About shows the version; the dialog keeps its ids.
  await content.locator("#settings").click();
  await content.locator("#settings-dialog").waitFor({ state: "visible" });
  const tabs = await content
    .locator("#settings-dialog [role=tab]")
    .evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  await content
    .locator("#settings-dialog [role=tab]")
    .filter({ hasText: /About|关于/ })
    .click();
  const aboutVersion = await content.locator("#about-panel").evaluate((el) => el.textContent ?? "");
  await content.locator("#close-settings").click();
  // Deleting a conversation that has no messages is disabled.
  await content.locator("#new-session").click();
  await content
    .locator("#messages article")
    .first()
    .waitFor({ state: "detached", timeout: 5_000 })
    .catch(() => undefined);
  const deleteDisabledOnEmpty = await content
    .locator("#delete-session")
    .evaluate((el) => el.disabled);

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !seen.toolResultSeen)
    await new Promise((r) => setTimeout(r, 200));
  await page.waitForTimeout(500);
  const result = {
    toolResultReachedModel: seen.toolResultSeen,
    readToolCard: /read_file/.test(toolCard),
    finalAnswer: /7f3a9c/.test(transcript),
    runningBannerShown: seenUi.includes("running-status"),
    stopShownWhileRunning: seenUi.includes("stop"),
    toolCardShown: seenUi.includes("tool-card"),
    textareaNotResizable: textareaResize === "none",
    settingsTabs: tabs.length >= 5 ? true : tabs,
    aboutShowsVersion: /\d+\.\d+\.\d+/.test(aboutVersion),
    deleteDisabledOnEmpty,
    requests: seen.requests.length,
  };
  console.log(JSON.stringify(result));
  const bad = Object.entries(result).filter(([k, v]) => (k === "requests" ? v < 2 : v !== true));
  if (bad.length) {
    failed = JSON.stringify(bad);
    console.error("SHARED TOOLS QA FAILED:", failed);
    process.exitCode = 1;
  } else {
    console.error("SHARED TOOLS QA OK — desktop tool set ran inside VS Code");
  }
} catch (error) {
  failed = String(error);
  console.error("SHARED TOOLS QA ERROR:", failed);
  process.exitCode = 1;
} finally {
  await app.close().catch(() => undefined);
  await new Promise((resolve) => server.close(resolve));
  await rm(userDataPath, { recursive: true, force: true });
  await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
}
