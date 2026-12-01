import * as crypto from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as vscode from "vscode";
import type { Strings } from "./localization";

/**
 * The webview is a React app (src/webview) compiled by scripts/build.mjs into dist/webview.js and
 * dist/webview.css. Everything is inlined behind a nonce: the CSP forbids any other source, and
 * the two artefacts are the only things this function needs.
 */
export async function webviewHtml(webview: vscode.Webview, text: Strings): Promise<string> {
  const token = crypto.randomBytes(16).toString("hex");
  // Bundled as CJS, so no import.meta.url: resolve from this module's location at runtime.
  // The bundle is emitted to dist/, next to the webview artefacts.
  const dist = __dirname;
  const [script, style] = await Promise.all([
    readFile(path.join(dist, "webview.js"), "utf8"),
    readFile(path.join(dist, "webview.css"), "utf8"),
  ]);
  const labels = JSON.stringify(text).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}';">
  <title>Evir</title>
  <style nonce="${token}">${style}</style>
</head>
<body>
  <div id="root"></div>
  <script nonce="${token}">window.__EVIR_LABELS = ${labels};</script>
  <script nonce="${token}">${script}</script>
</body>
</html>`;
}
