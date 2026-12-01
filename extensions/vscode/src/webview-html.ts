import * as crypto from "node:crypto";
import type * as vscode from "vscode";
import type { Strings } from "./localization";
import type { ProviderConfig } from "./types";

function nonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

/** Inline Codicon-style icon (CSP forbids img-src; SVG elements are fine). */
function icon(
  name:
    | "add"
    | "edit"
    | "trash"
    | "gear"
    | "history"
    | "close"
    | "send"
    | "plus"
    | "sparkle"
    | "attach"
    | "shield",
): string {
  const paths: Record<string, string> = {
    add: '<path d="M9 3.5v5h5v1H9v5H8v-5H3v-1h5v-5h1z"/>',
    plus: '<path d="M9 3.5v5h5v1H9v5H8v-5H3v-1h5v-5h1z"/>',
    edit: '<path d="M13.6 3.4a1.2 1.2 0 0 0-1.7 0L4 11.3V14h2.7l7.9-7.9a1.2 1.2 0 0 0 0-1.7l-1-1zM12.8 4.9l.8.8-7.3 7.3H5.5v-.8l7.3-7.3zM3 15h12v1H3z"/>',
    trash:
      '<path d="M8 2.5a1.5 1.5 0 0 0-1.5 1.5H3v1h10V4h-3.5A1.5 1.5 0 0 0 8 2.5zM4 6v8.5A1.5 1.5 0 0 0 5.5 16h5a1.5 1.5 0 0 0 1.5-1.5V6h-1v8.5a.5.5 0 0 1-.5.5h-5a.5.5 0 0 1-.5-.5V6H4zm2.5 1.5v6h1v-6h-1zm2 0v6h1v-6h-1z"/>',
    gear: '<path d="M9 6.5A2.5 2.5 0 1 0 9 11.5 2.5 2.5 0 0 0 9 6.5zm0 1A1.5 1.5 0 1 1 9 10.5 1.5 1.5 0 0 1 9 7.5z"/><path d="M8 1.5h2l.3 1.8 1.2.5 1.5-1.1 1.4 1.4-1.1 1.5.5 1.2 1.8.3v2l-1.8.3-.5 1.2 1.1 1.5-1.4 1.4-1.5-1.1-1.2.5-.3 1.8H8l-.3-1.8-1.2-.5-1.5 1.1-1.4-1.4 1.1-1.5-.5-1.2-1.8-.3v-2l1.8-.3.5-1.2-1.1-1.5 1.4-1.4 1.5 1.1 1.2-.5.3-1.8zm1 1-.2 1.4-.2.8-.8.3-1.2.5-.7.3-.6-.5-1-.7-.3.3.7 1-.5.6-.3.7-1.4.2v.4l1.4.2.3.7.5.6-.5.6-.3.7 1-.7.6-.5.7.3 1.2.5.8.3.2.8.2 1.4h.4l.2-1.4.2-.8.8-.3 1.2-.5.7-.3.6.5 1 .7.3-.3-.7-1 .5-.6.3-.7 1.4-.2v-.4l-1.4-.2-.3-.7-.5-.6.5-.6.3-.7-1 .7-.6.5-.7-.3-1.2-.5-.8-.3-.2-.8L9.2 2.5z"/>',
    history:
      '<path d="M8.5 3a6 6 0 1 0 4.9 9.4l-.8-.6A5 5 0 1 1 8.5 4c1.5 0 2.8.6 3.8 1.6L10 7.5h5v-5l-1.9 1.9A6 6 0 0 0 8.5 3zm.5 3v3.3l2.5 1.5.5-.9-2-1.2V6H9z"/>',
    close:
      '<path d="M4 4.3l.3-.3h.4l4.3 4.3 4.3-4.3h.4l.3.3v.4L9.7 9l4.3 4.3v.4l-.3.3h-.4L9 9.7l-4.3 4.3h-.4l-.3-.3v-.4L8.3 9 4 4.7v-.4z"/>',
    send: '<path d="M3 3.5l12 5.5-12 5.5 2-5.5-2-5.5zm2.4 6.3l-.9 2.6 7.6-3.4H5.4zM4.5 5.6l.9 2.6h6.7l-7.6-2.6z"/>',
    sparkle:
      '<path d="M8 2l1.2 3.8L13 7l-3.8 1.2L8 12 6.8 8.2 3 7l3.8-1.2L8 2zm5 7l.6 1.9 1.9.6-1.9.6L13 14l-.6-1.9-1.9-.6 1.9-.6L13 9z"/>',
    attach:
      '<path d="M13.5 7.5l-5.3 5.3a2.5 2.5 0 0 1-3.5-3.5l5.3-5.3a1.7 1.7 0 0 1 2.4 2.4L7.1 11.7a.8.8 0 0 1-1.2-1.2l4.9-4.9-.7-.7-4.9 4.9a1.8 1.8 0 0 0 2.5 2.5l5.3-5.3a2.5 2.5 0 0 0-3.5-3.5L4.2 9.6a3.3 3.3 0 0 0 4.7 4.7l5.3-5.3-.7-.7z"/>',
    shield:
      '<path d="M9 1.5l6 2.2v4.1c0 3.6-2.5 6.9-6 8.7-3.5-1.8-6-5.1-6-8.7V3.7l6-2.2zm0 1.6L4.5 5v3c0 2.9 1.9 5.6 4.5 7.2 2.6-1.6 4.5-4.3 4.5-7.2V5L9 3.1z"/>',
  };
  return `<svg class="codicon" viewBox="0 0 18 18" width="16" height="16" aria-hidden="true" fill="currentColor">${paths[name]}</svg>`;
}

function html(value: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => entities[character] ?? character);
}

const PROTOCOLS: Array<{ id: ProviderConfig["protocolId"]; label: string }> = [
  { id: "openai-compatible-chat", label: "OpenAI-compatible Chat" },
  { id: "openai-chat-completions", label: "OpenAI Chat Completions" },
  { id: "openai-responses", label: "OpenAI Responses" },
  { id: "anthropic-messages", label: "Anthropic Messages" },
  { id: "gemini-generate-content", label: "Gemini GenerateContent" },
  { id: "ollama-native", label: "Ollama" },
];

export function webviewHtml(webview: vscode.Webview, text: Strings): string {
  const token = nonce();
  const labels = JSON.stringify(text).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${token}'; script-src 'nonce-${token}';">
  <title>Evir</title>
  <style nonce="${token}">
    :root { color-scheme: light dark; --radius: 6px; --gap: 10px; }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; overflow: hidden; }
    body { color: var(--vscode-foreground); background: var(--vscode-sideBar-background); font: var(--vscode-font-size)/1.5 var(--vscode-font-family); -webkit-font-smoothing: antialiased; }
    button, input, select, textarea { font: inherit; }
    .codicon { display: block; flex: none; }

    /* Bare buttons start from nothing; only the primary action is filled. */
    button { background: transparent; border: 0; color: inherit; }
    .btn, #send { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 0; border-radius: var(--radius); padding: 5px 12px; cursor: pointer; }
    .btn:hover, #send:hover { background: var(--vscode-button-hoverBackground); }
    .btn.secondary, #stop, dialog .secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    .btn.secondary:hover, #stop:hover { background: var(--vscode-button-secondaryHoverBackground); }
    button:disabled { cursor: not-allowed; opacity: .5; }
    button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
    .link-button { color: var(--vscode-textLink-foreground); background: transparent; border: 0; padding: 2px 0; cursor: pointer; font-weight: 500; }
    .link-button:hover { text-decoration: underline; background: transparent; }

    .icon-button { width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center; padding: 0; color: var(--vscode-icon-foreground); border-radius: 5px; cursor: pointer; }
    .icon-button:hover { background: var(--vscode-toolbar-hoverBackground); }
    .icon-button:disabled { opacity: .4; }

    .shell { height: 100vh; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }

    /* Row 1 — one quiet header line: conversation name on the left, actions on the right. */
    .toolbar { display: flex; align-items: center; gap: 2px; height: 36px; padding: 0 6px 0 10px; border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border); }
    .session-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; height: 26px; margin-right: 4px; padding: 0 6px 0 8px; border-radius: 5px; color: var(--vscode-foreground); cursor: pointer; text-align: left; }
    .session-title:hover { background: var(--vscode-toolbar-hoverBackground); }
    .session-title .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
    .session-title .label:empty::before { content: attr(data-placeholder); color: var(--vscode-descriptionForeground); font-weight: 400; }
    .session-title .codicon { color: var(--vscode-descriptionForeground); }
    .session-title:hover .codicon { color: var(--vscode-foreground); }
    #session-rename { flex: 1; min-width: 0; height: 26px; margin-right: 4px; padding: 0 8px; }

    /* Row 2 — conversation / empty state, centered like VS Code's chat welcome. */
    main { min-height: 0; overflow-y: auto; }
    .empty { display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; padding: 12px; text-align: center; }
    .empty-mark { display: inline-flex; width: 36px; height: 36px; align-items: center; justify-content: center; color: var(--vscode-descriptionForeground); }
    .empty-mark .codicon { width: 28px; height: 28px; }
    .empty h1 { margin: 6px 0 0; padding: 0 8px; font-size: 13px; font-weight: 600; line-height: normal; }
    .empty p { max-width: min(100%, 320px); margin: 6px 0 0; color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.5; }
    .examples { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; max-width: 360px; margin-top: 18px; }
    .example { padding: 4px 10px; color: var(--vscode-foreground); background: transparent; border: 1px solid var(--vscode-widget-border); border-radius: 12px; font-size: 12px; cursor: pointer; }
    .example:hover { background: var(--vscode-list-hoverBackground); border-color: var(--vscode-focusBorder); }
    .empty .link-button { margin-top: 18px; font-size: 12px; }

    .messages { display: grid; gap: 20px; padding: 16px 16px 8px; }
    .message { min-width: 0; }
    .message .role { margin-bottom: 4px; color: var(--vscode-descriptionForeground); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; }
    .message.user { border-left: 2px solid var(--vscode-focusBorder); padding-left: 12px; }
    .message pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }

    /* Row 3 — composer: one card; mode + model live in its bottom toolbar (Cline / Continue / VS Code all do this). */
    .composer-wrap { padding: 0 12px 10px; background: var(--vscode-sideBar-background); }
    .mode-warning { display: none; margin: 0; padding: 0 12px 4px; color: var(--vscode-descriptionForeground); font-size: 11px; line-height: 1.4; }
    .mode-warning.warning { color: var(--vscode-errorForeground); }
    .composer { border: 1px solid var(--vscode-input-border, var(--vscode-widget-border)); border-radius: var(--vscode-cornerRadius-large, 8px); background: var(--vscode-input-background); }
    .composer:focus-within { border-color: var(--vscode-focusBorder); }
    textarea { display: block; width: 100%; min-height: 64px; max-height: 220px; resize: vertical; border: 0; padding: 10px 12px 4px; color: var(--vscode-input-foreground); background: transparent; line-height: 1.5; }
    .composer textarea:focus-visible { outline: none; }
    /* Two rows, as in Cline / Codex sidebars: actions + send on the first, the model picker on its
       own line — so a narrow sidebar or a longer (localized) label never pushes the send button out. */
    .composer-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 6px 8px 6px 10px; }
    .composer-tools > .model-select { flex: 1 1 100%; order: 5; height: 24px; }
    .send-buttons { margin-left: auto; }
    .modes { display: inline-flex; padding: 2px; background: var(--vscode-dropdown-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-widget-border, transparent); border-radius: var(--radius); }
    .modes button { min-width: 46px; padding: 2px 9px; border-radius: 4px; color: var(--vscode-descriptionForeground); background: transparent; font-size: 12px; font-weight: 500; cursor: pointer; }
    .modes button:hover { color: var(--vscode-foreground); }
    .modes button[aria-pressed="true"] { color: var(--vscode-foreground); background: var(--vscode-list-activeSelectionBackground); }
    .model-select { flex: 1; min-width: 0; width: 0; height: 26px; padding: 0 6px; border: 1px solid transparent; border-radius: 5px; color: var(--vscode-descriptionForeground); background: transparent; text-overflow: ellipsis; font-size: 12px; }
    .model-select:hover, .model-select:focus { border-color: var(--vscode-widget-border); color: var(--vscode-foreground); background: var(--vscode-dropdown-background, var(--vscode-editorWidget-background)); }
    .send-buttons { display: flex; gap: 6px; flex: none; }
    #send.primary { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; padding: 0; border-radius: 50%; color: var(--vscode-button-foreground); background: var(--vscode-button-background); box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: opacity .12s ease; }
    #send.primary:disabled { opacity: .45; box-shadow: none; }
    .permission-select { flex: none; max-width: 112px; height: 24px; padding: 0 4px 0 6px; border: 1px solid transparent; border-radius: 5px; color: var(--vscode-descriptionForeground); background: transparent; font-size: 11px; text-overflow: ellipsis; }
    .permission-select:hover, .permission-select:focus { border-color: var(--vscode-widget-border); color: var(--vscode-foreground); background: var(--vscode-dropdown-background, var(--vscode-editorWidget-background)); }
    .permission-select[data-level="auto-write"] { color: var(--vscode-charts-yellow, #c4a000); }
    #send.primary:hover { background: var(--vscode-button-hoverBackground); }
    #send.primary .codicon { width: 14px; height: 14px; }
    .composer-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 0; padding: 0 8px 6px 10px; }
    .composer-foot:has(.status:empty):has(.send-hint:empty) { display: none; }
    .status { flex: 1; min-width: 0; min-height: 0; color: var(--vscode-descriptionForeground); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .status.error { white-space: normal; }
    .status:empty { display: none; }
    .status.error { color: var(--vscode-errorForeground); }
    .send-hint { color: var(--vscode-descriptionForeground); font-size: 11px; white-space: nowrap; }

    .banner { padding: 8px 10px; border-bottom: 1px solid var(--vscode-inputValidation-errorBorder); background: var(--vscode-inputValidation-errorBackground); font-size: 12px; }
    .banner strong { display: block; margin-bottom: 4px; }
    .banner button { margin-top: 6px; padding: 2px 8px; font-size: 12px; }
    .activity { display: grid; gap: 2px; margin: 0 0 8px; padding: 6px 8px; border: 1px solid var(--vscode-widget-border); border-radius: var(--radius); background: var(--vscode-editor-inactiveSelectionBackground, transparent); font-size: 12px; }
    .activity-row { display: flex; gap: 6px; align-items: baseline; color: var(--vscode-descriptionForeground); }
    .activity-row .name { color: var(--vscode-foreground); font-weight: 600; }
    .activity-row .risk { border: 1px solid var(--vscode-charts-yellow, #c4a000); padding: 0 4px; font-size: 10px; }
    .activity-row .state-ok { color: var(--vscode-testing-iconPassed, #73c991); }
    .activity-row .state-warn { color: var(--vscode-charts-yellow, #c4a000); }
    .activity-row .state-bad { color: var(--vscode-errorForeground); }
    .approval { margin: 0 0 8px; padding: 10px 12px; border: 1px solid var(--vscode-inputValidation-warningBorder); border-radius: var(--radius); background: var(--vscode-inputValidation-warningBackground); }
    .approval strong { display: block; margin-bottom: 4px; }
    .approval p { margin: 0 0 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .approval-actions { display: flex; gap: 6px; }

    /* Dialogs share the composer's surface language. */
    dialog { width: min(500px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow-y: auto; border: 1px solid var(--vscode-widget-border); border-radius: 8px; padding: 0; color: var(--vscode-foreground); background: var(--vscode-editorWidget-background); box-shadow: 0 8px 30px rgba(0,0,0,.35); }
    dialog::backdrop { background: rgba(0, 0, 0, .35); }
    .dialog-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 10px 12px 16px; border-bottom: 1px solid var(--vscode-widget-border); font-weight: 600; font-size: 13px; }
    form { display: grid; gap: 12px; padding: 16px; }
    label { display: grid; gap: 5px; }
    label span { color: var(--vscode-descriptionForeground); font-size: 12px; }
    input, select { width: 100%; min-height: 30px; border: 1px solid var(--vscode-input-border, transparent); border-radius: 5px; padding: 4px 8px; color: var(--vscode-input-foreground); background: var(--vscode-input-background); }
    .check { display: flex; align-items: center; gap: 8px; }
    .check input { width: auto; min-height: auto; }
    .hint { margin: -6px 0 0; color: var(--vscode-descriptionForeground); font-size: 11px; }
    .dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
    .dialog-actions .spacer { flex: 1; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 6px 2px 10px; border: 1px solid var(--vscode-widget-border); border-radius: 12px; font-size: 12px; }
    .chip.active { border-color: var(--vscode-focusBorder); }
    .chip button { padding: 0 5px; font-size: 11px; line-height: 18px; color: var(--vscode-foreground); }
    .chip button:hover { background: var(--vscode-toolbar-hoverBackground); }
    .section { border-top: 1px solid var(--vscode-widget-border); padding-top: 12px; margin-top: 4px; }
    .section h2 { margin: 0 0 10px; font-size: 11px; font-weight: 600; color: var(--vscode-descriptionForeground); text-transform: uppercase; letter-spacing: .06em; }
    textarea.plain { min-height: 80px; max-height: none; border: 1px solid var(--vscode-input-border, transparent); border-radius: 5px; background: var(--vscode-input-background); padding: 8px; }

    /* History dialog rows. */
    .sessions-list { display: grid; gap: 2px; padding: 8px; }
    .session-row { display: grid; grid-template-columns: 1fr auto; gap: 6px; align-items: center; padding: 8px 10px; border: 0; border-radius: 5px; cursor: pointer; }
    .session-row:hover, .session-row:focus-visible { background: var(--vscode-list-hoverBackground); }
    .session-row.active { background: var(--vscode-list-activeSelectionBackground); }
    .session-row .name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .session-row.active .name { color: var(--vscode-list-activeSelectionForeground); }
    .session-row .meta { color: var(--vscode-descriptionForeground); font-size: 11px; }
    .session-row input { min-height: 26px; padding: 2px 8px; }
    .session-row .actions { display: flex; gap: 2px; }
    .session-row .actions button { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; color: var(--vscode-icon-foreground); border-radius: 4px; font-size: 12px; }
    .session-row .actions button:hover { background: var(--vscode-toolbar-hoverBackground); }
    #sessions-dialog .dialog-actions { padding: 8px 12px 0; }
    dialog .btn, dialog button:not(.icon-button):not(.chip button):not(.session-row .actions button) { border-radius: var(--radius); padding: 5px 12px; color: var(--vscode-button-foreground); background: var(--vscode-button-background); cursor: pointer; }
    dialog button:hover:not(.icon-button) { background: var(--vscode-button-hoverBackground); }
    dialog button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
    dialog button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="toolbar">
      <button id="session-title" class="session-title" type="button" title="${html(text.history)}"><span class="label" data-placeholder="${html(text.newConversation)}"></span>${icon("history")}</button>
      <input id="session-rename" type="text" maxlength="120" aria-label="${html(text.renameConversation)}" hidden>
      <button id="new-session" class="icon-button" type="button" aria-label="${html(text.newConversation)}" title="${html(text.newConversation)}">${icon("plus")}</button>
      <button id="rename-session" class="icon-button" type="button" aria-label="${html(text.renameConversation)}" title="${html(text.renameConversation)}">${icon("edit")}</button>
      <button id="delete-session" class="icon-button" type="button" aria-label="${html(text.deleteConversation)}" title="${html(text.deleteConversation)}">${icon("trash")}</button>
      <button id="settings" class="icon-button" type="button" aria-label="${html(text.settingsTitle)}" title="${html(text.settingsTitle)}">${icon("gear")}</button>
    </header>
    <div id="load-error" class="banner" hidden>
      <strong>${html(text.loadErrorTitle)}</strong>
      <span id="load-error-detail"></span>
      <div>${html(text.loadErrorBody)}</div>
      <button id="reset-profiles" type="button" class="secondary">${html(text.resetProfiles)}</button>
    </div>
    <main id="scroll" tabindex="0" aria-label="Conversation">
      <section id="empty" class="empty">
        <div class="empty-mark">${icon("sparkle")}</div>
        <h1>${html(text.emptyTitle)}</h1>
        <p>${html(text.emptyBody)}</p>
        <div class="examples">
          <button type="button" class="example">${html(text.exampleExplain)}</button>
          <button type="button" class="example">${html(text.exampleTests)}</button>
        </div>
        <button id="open-config" type="button" class="link-button">${html(text.configure)}</button>
      </section>
      <section id="messages" class="messages" aria-live="polite"></section>
    </main>
    <footer class="composer-wrap">
      <section id="activity" class="activity" hidden aria-label="Agent activity"></section>
      <div id="approval-root"></div>
      <div class="composer">
        <textarea id="prompt" aria-label="${html(text.placeholderAsk)}" placeholder="${html(text.placeholderAsk)}"></textarea>
        <p id="mode-warning" class="mode-warning"></p>
        <div class="composer-tools">
          <button id="attach" class="icon-button" type="button" aria-label="${html(text.attachFile)}" title="${html(text.attachFile)}">${icon("attach")}</button>
          <div class="modes" role="group" aria-label="Mode">
            <button id="ask-mode" type="button" aria-pressed="true" title="${html(text.askHint)}">${html(text.ask)}</button>
            <button id="agent-mode" type="button" aria-pressed="false" title="${html(text.agentHint)}">${html(text.agent)}</button>
          </div>
          <select id="permission" class="permission-select" aria-label="${html(text.permissionLabel)}" title="${html(text.permissionLabel)}">
            <option value="ask-each">${html(text.permissionAskEach)}</option>
            <option value="auto-write">${html(text.permissionAutoWrite)}</option>
            <option value="read-only">${html(text.permissionReadOnly)}</option>
          </select>
          <select id="model" class="model-select" aria-label="${html(text.modelLabel)}" title="${html(text.modelLabel)}"></select>
          <div class="send-buttons">
            <button id="stop" class="secondary" type="button" hidden>${html(text.stop)}</button>
            <button id="send" class="primary" type="button" aria-label="${html(text.send)}" title="${html(text.send)}">${icon("send")}</button>
          </div>
        </div>
        <div class="composer-foot">
          <div id="status" class="status" role="status" aria-live="polite"></div>
          <span id="send-hint" class="send-hint"></span>
        </div>
      </div>
    </footer>
  </div>

  <dialog id="provider-dialog" aria-labelledby="provider-title">
    <div class="dialog-head"><span id="provider-title">${html(text.configure)}</span><button id="close-config" class="icon-button" type="button" aria-label="${html(text.close)}" title="${html(text.close)}">${icon("close")}</button></div>
    <form id="provider-form">
      <div id="profile-chips" class="chips"></div>
      <label><span>${html(text.profileName)}</span><input id="profile-name" required maxlength="40" autocomplete="off" placeholder="${html(text.profileNamePlaceholder)}"></label>
      <label><span>${html(text.protocol)}</span>
        <select id="protocol">
          ${PROTOCOLS.map((p) => `<option value="${p.id}">${p.label}</option>`).join("")}
        </select>
      </label>
      <label><span>${html(text.baseUrl)}</span><input id="base-url" type="url" required value="https://api.openai.com/v1"></label>
      <label><span>${html(text.model)}</span><input id="model-input" required autocomplete="off"></label>
      <label><span>${html(text.apiKey)}</span><input id="api-key" type="password" autocomplete="off"></label>
      <p class="hint">${html(text.apiKeyHint)}</p>
      <div class="two">
        <label><span>${html(text.reasoning)}</span>
          <select id="reasoning">
            <option value="off">${html(text.reasoningOff)}</option>
            <option value="low">${html(text.reasoningLow)}</option>
            <option value="medium">${html(text.reasoningMedium)}</option>
            <option value="high">${html(text.reasoningHigh)}</option>
          </select>
        </label>
        <label><span>${html(text.temperature)}</span><input id="temperature" type="number" min="0" max="2" step="0.1" placeholder="—"></label>
      </div>
      <label class="check"><input id="tool-calling" type="checkbox"><span>${html(text.toolCalling)}</span></label>
      <div class="dialog-actions">
        <button id="test-provider" class="ghost" type="button">${html(text.test)}</button>
        <div class="spacer"></div>
        <button id="save-as-new" class="secondary" type="button" hidden>${html(text.saveAsNew)}</button>
        <button id="cancel-config" class="secondary" type="button">${html(text.cancel)}</button>
        <button type="submit">${html(text.save)}</button>
      </div>
    </form>
  </dialog>

  <dialog id="sessions-dialog" aria-labelledby="sessions-title">
    <div class="dialog-head"><span id="sessions-title">${html(text.sessionsTitle)}</span><button id="close-sessions" class="icon-button" type="button" aria-label="${html(text.close)}" title="${html(text.close)}">${icon("close")}</button></div>
    <div class="dialog-actions" style="padding: 10px 14px 0"><button id="sessions-new" class="secondary" type="button">＋ ${html(text.newConversation)}</button></div>
    <div id="sessions-list" class="sessions-list"></div>
  </dialog>

  <dialog id="settings-dialog" aria-labelledby="settings-title">
    <div class="dialog-head"><span id="settings-title">${html(text.settingsTitle)}</span><button id="close-settings" class="icon-button" type="button" aria-label="${html(text.close)}" title="${html(text.close)}">${icon("close")}</button></div>
    <form id="settings-form">
      <label><span>${html(text.defaultMode)}</span>
        <select id="setting-default-mode"><option value="ask">${html(text.ask)}</option><option value="agent">${html(text.agent)}</option></select>
      </label>
      <label><span>${html(text.languageLabel)}</span>
        <select id="setting-language"><option value="auto">${html(text.languageAuto)}</option><option value="en">English</option><option value="zh">中文</option></select>
      </label>
      <label><span>${html(text.sendKey)}</span>
        <select id="setting-send-key"><option value="mod+enter">${html(text.sendKeyMod)}</option><option value="enter">${html(text.sendKeyEnter)}</option></select>
      </label>
      <div class="two">
        <label><span>${html(text.maxSteps)}</span><input id="setting-max-steps" type="number" min="1" max="50" step="1"></label>
        <label class="check" style="align-self:end"><input id="setting-show-activity" type="checkbox"><span>${html(text.showActivity)}</span></label>
      </div>
      <div class="section">
        <h2>${html(text.feedback)}</h2>
        <input id="fb-title" type="text" maxlength="120" placeholder="${html(text.feedbackTitlePlaceholder)}">
        <textarea id="fb-body" class="plain" rows="4" placeholder="${html(text.feedbackBodyPlaceholder)}"></textarea>
        <label class="check"><input id="fb-diag" type="checkbox" checked><span>${html(text.feedbackDiagnostics)}</span></label>
        <div class="dialog-actions" style="justify-content: space-between">
          <button id="fb-submit" class="secondary" type="button">${html(text.feedbackBrowser)}</button>
          <input id="fb-token" type="password" placeholder="${html(text.feedbackToken)}" style="flex:1; min-width: 120px">
          <button id="fb-token-save" class="ghost" type="button">${html(text.save)}</button>
          <button id="fb-token-clear" class="ghost" type="button">${html(text.clear)}</button>
        </div>
        <p class="hint" id="fb-hint"></p>
      </div>
      <div class="dialog-actions"><button id="settings-done" type="button">${html(text.done)}</button></div>
    </form>
  </dialog>
  <script nonce="${token}">
    // Surface runtime errors to the test harness (a ReferenceError inside a handler is otherwise silent).
    window.addEventListener("error", (event) => { if (window.__evirQaTap) window.dispatchEvent(new CustomEvent("evir-qa-out", { detail: { type: "error", message: String(event.message), source: event.filename, line: event.lineno } })); });
    const vscode = acquireVsCodeApi();
    const labels = ${labels};
    const state = { configured: false, config: undefined, profiles: [], activeProfileId: undefined, hasApiKey: false, messages: [], sessions: [], activeSessionId: undefined, activeTitle: "", permission: "ask-each", running: false, mode: "ask", workspaceTrusted: false, workspaceLocal: false, workspaceName: undefined, settings: { language: "auto", sendKey: "mod+enter", maxSteps: 10, showActivity: true }, loadError: undefined };
    const byId = (id) => document.getElementById(id);
    const prompt = byId("prompt");
    const dialog = byId("provider-dialog");
    const settingsDialog = byId("settings-dialog");
    let configDismissed = false;
    let editingId = undefined;
    let fbBusy = false;
    let fbHasToken = false;
    dialog.addEventListener("close", () => { configDismissed = true; });

    function post(message) {
      vscode.postMessage(message);
      // Test tap: the QA harness mirrors outbound messages so it can assert on what the UI sends.
      if (window.__evirQaTap) window.dispatchEvent(new CustomEvent("evir-qa-out", { detail: message }));
    }
    function setStatus(message, level = "info") {
      const node = byId("status"); node.textContent = message; node.className = level === "error" ? "status error" : "status";
    }
    function renderMessages() {
      const root = byId("messages"); root.replaceChildren();
      byId("empty").hidden = state.messages.length > 0;
      for (const message of state.messages) {
        const article = document.createElement("article"); article.className = "message " + message.role; article.dataset.id = message.id;
        const role = document.createElement("div"); role.className = "role"; role.textContent = message.role === "user" ? labels.roleYou : message.role === "tool" ? (message.name || labels.roleTool) : labels.roleEvir;
        const content = document.createElement("pre"); content.textContent = message.content;
        article.append(role, content); root.append(article);
      }
      byId("scroll").scrollTop = byId("scroll").scrollHeight;
    }
    function renderModelSelect() {
      const select = byId("model");
      select.replaceChildren();
      for (const profile of state.profiles) {
        const option = document.createElement("option"); option.value = profile.id; option.textContent = profile.name + " · " + profile.modelId; select.append(option);
      }
      const manage = document.createElement("option"); manage.value = "__manage__"; manage.textContent = labels.manageModels; select.append(manage);
      select.value = state.activeProfileId && state.profiles.some((p) => p.id === state.activeProfileId) ? state.activeProfileId : "__manage__";
    }
    function updateModeAvailability() {
      let warning = "";
      if (!state.workspaceName) warning = labels.noWorkspace;
      else if (!state.workspaceTrusted) warning = labels.untrustedWorkspace;
      else if (!state.workspaceLocal) warning = labels.remoteWorkspace;
      else if (!state.config?.toolCalling) warning = labels.noTools;
      const agent = byId("agent-mode"); agent.disabled = Boolean(warning);
      if (state.mode === "agent" && warning) state.mode = "ask";
      byId("ask-mode").setAttribute("aria-pressed", String(state.mode === "ask"));
      agent.setAttribute("aria-pressed", String(state.mode === "agent"));
      const warningNode = byId("mode-warning"); warningNode.textContent = warning || (state.mode === "agent" ? labels.agentDisclosure : ""); warningNode.classList.toggle("warning", Boolean(warning)); warningNode.style.display = warning || state.mode === "agent" ? "block" : "none";
      prompt.placeholder = state.mode === "agent" ? labels.placeholderAgent : labels.placeholderAsk;
      prompt.setAttribute("aria-label", prompt.placeholder);
      byId("send-hint").textContent = state.settings.sendKey === "enter" ? labels.sendHintEnter : labels.sendHintMod;
      const perm = byId("permission");
      perm.value = state.permission; perm.dataset.level = state.permission; perm.disabled = state.mode !== "agent" || state.running;
      perm.title = state.mode === "agent" ? labels.permissionLabel : labels.permissionNeedsAgent;
    }
    function fillProfileForm(profile) {
      byId("profile-name").value = profile ? profile.name : "";
      byId("protocol").value = profile ? profile.protocolId : "openai-compatible-chat";
      byId("base-url").value = profile ? profile.baseUrl : "https://api.openai.com/v1";
      byId("model-input").value = profile ? profile.modelId : "";
      byId("reasoning").value = profile && profile.reasoningEffort ? profile.reasoningEffort : "off";
      byId("temperature").value = profile && profile.temperature !== undefined ? String(profile.temperature) : "";
      byId("tool-calling").checked = profile ? Boolean(profile.toolCalling) : false;
      byId("api-key").value = "";
      editingId = profile ? profile.id : undefined;
      byId("save-as-new").hidden = !editingId;
      renderChips();
    }
    function renderChips() {
      const root = byId("profile-chips"); root.replaceChildren();
      if (state.profiles.length < 2) return;
      for (const profile of state.profiles) {
        const chip = document.createElement("span"); chip.className = "chip" + (profile.id === editingId ? " active" : "") + (profile.id === state.activeProfileId ? " " + "active" : "");
        const name = document.createElement("span"); name.textContent = profile.name + (profile.id === state.activeProfileId ? " (" + labels.activeProfile + ")" : "");
        const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "✎"; edit.title = labels.configure; edit.addEventListener("click", () => fillProfileForm(profile));
        const del = document.createElement("button"); del.type = "button"; del.textContent = "×"; del.title = labels.deleteProfile;
        let armed = false;
        del.addEventListener("click", () => { if (!armed) { armed = true; del.textContent = "?"; setTimeout(() => { armed = false; del.textContent = "×"; }, 2500); return; } post({ type: "delete-profile", id: profile.id }); fillProfileForm(undefined); });
        chip.append(name, edit, del); root.append(chip);
      }
    }
    function renderSessions() {
      const title = byId("session-title");
      title.querySelector(".label").textContent = state.activeSessionId ? state.activeTitle || "" : "";
      const list = byId("sessions-list");
      list.replaceChildren();
      const profileName = (id) => (state.profiles.find((p) => p.id === id) || {}).name || "";
      if (list.querySelector("input")) return; // keep an in-progress rename intact
      for (const session of state.sessions) {
        const row = document.createElement("div"); row.className = "session-row" + (session.id === state.activeSessionId ? " active" : ""); row.dataset.id = session.id; row.tabIndex = 0; row.setAttribute("role", "button");
        const main = document.createElement("div");
        const name = document.createElement("div"); name.className = "name"; name.textContent = session.title || labels.untitled;
        const meta = document.createElement("div"); meta.className = "meta";
        meta.textContent = new Date(session.updatedAt).toLocaleString() + (session.mode ? " · " + (session.mode === "agent" ? labels.agent : labels.ask) : "") + (session.profileId && profileName(session.profileId) ? " · " + profileName(session.profileId) : "");
        main.append(name, meta);
        const actions = document.createElement("div"); actions.className = "actions";
        const rename = document.createElement("button"); rename.type = "button"; rename.textContent = "✎"; rename.title = labels.renameConversation;
        rename.addEventListener("click", (event) => { event.stopPropagation(); startRename(row, session); });
        const del = document.createElement("button"); del.type = "button"; del.textContent = "×"; del.title = labels.deleteConversation;
        let armed = false;
        del.addEventListener("click", (event) => { event.stopPropagation(); if (!armed) { armed = true; del.textContent = "?"; setTimeout(() => { armed = false; del.textContent = "×"; }, 2500); return; } post({ type: "delete-session", id: session.id }); });
        actions.append(rename, del);
        row.append(main, actions);
        const choose = () => { post({ type: "select-session", id: session.id }); byId("sessions-dialog").close(); };
        row.addEventListener("click", (event) => { if (event.target instanceof HTMLElement && event.target.closest(".actions")) return; choose(); });
        row.addEventListener("keydown", (event) => { if (event.target !== row) return; if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); } });
        list.append(row);
      }
    }
    function startRename(row, session) {
      const main = row.querySelector("div"); const input = document.createElement("input"); input.value = session.title || ""; input.maxLength = 120;
      main.replaceChildren(input); input.focus(); input.select();
      const commit = () => { const next = input.value.trim(); if (next && next !== session.title) post({ type: "rename-session", id: session.id, title: next }); renderSessions(); };
      input.addEventListener("click", (event) => event.stopPropagation());
      input.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); commit(); } if (event.key === "Escape") renderSessions(); });
      input.addEventListener("blur", commit);
    }
    function renderState() {
      renderMessages(); renderModelSelect(); updateModeAvailability(); renderSessions();
      byId("send").hidden = state.running; byId("stop").hidden = !state.running; prompt.disabled = state.running;
      byId("load-error").hidden = !state.loadError;
      byId("load-error-detail").textContent = state.loadError ? String(state.loadError) : "";
      if (!dialog.open && !editingId) fillProfileForm(state.config);
      renderSettingsForm();
      if (!state.configured && !dialog.open && !configDismissed && !state.loadError) dialog.showModal();
    }
    function renderSettingsForm() {
      const s = state.settings;
      byId("setting-default-mode").value = state.settings.defaultMode;
      byId("setting-language").value = s.language;
      byId("setting-send-key").value = s.sendKey;
      byId("setting-max-steps").value = String(s.maxSteps);
      byId("setting-show-activity").checked = Boolean(s.showActivity);
      byId("activity").hidden = !s.showActivity || !byId("activity").children.length;
      byId("fb-submit").textContent = fbHasToken ? labels.feedbackSubmit : labels.feedbackBrowser;
      byId("fb-hint").textContent = (fbHasToken ? labels.feedbackHasToken : labels.feedbackNoToken) + " " + labels.feedbackTokenHint;
    }
    function openConfig(editId) {
      configDismissed = false;
      const profile = editId ? state.profiles.find((p) => p.id === editId) : state.config;
      fillProfileForm(profile || (state.profiles[0] && state.profiles[0].id === state.activeProfileId ? state.profiles[0] : undefined));
      if (editId && profile) fillProfileForm(state.config && state.config.id === editId ? state.config : profile);
      if (!dialog.open) { dialog.showModal(); setTimeout(() => byId("profile-name").focus(), 0); }
    }
    function currentConfig(saveAsNew) {
      const temperature = byId("temperature").value;
      const id = saveAsNew ? undefined : editingId;
      return {
        ...(id ? { id } : {}),
        name: byId("profile-name").value.trim() || byId("model-input").value.trim() || "Model",
        protocolId: byId("protocol").value,
        baseUrl: byId("base-url").value,
        modelId: byId("model-input").value,
        reasoningEffort: byId("reasoning").value,
        ...(temperature !== "" && !Number.isNaN(Number(temperature)) ? { temperature: Number(temperature) } : {}),
        toolCalling: byId("tool-calling").checked,
      };
    }
    function sendPrompt() { const text = prompt.value.trim(); if (!text || state.running) return; post({ type: "send", text, mode: state.mode }); prompt.value = ""; }

    byId("settings").addEventListener("click", () => { if (!settingsDialog.open) settingsDialog.showModal(); });
    byId("new-session").addEventListener("click", () => post({ type: "new-session" }));
    byId("session-title").addEventListener("click", () => { if (!byId("sessions-dialog").open) byId("sessions-dialog").showModal(); renderSessions(); });
    byId("rename-session").addEventListener("click", () => {
      if (!state.activeSessionId) return;
      const input = byId("session-rename");
      byId("session-title").hidden = true; input.hidden = false; input.value = state.activeTitle || ""; input.focus(); input.select();
    });
    {
      const input = byId("session-rename");
      const finish = () => { input.hidden = true; byId("session-title").hidden = false; };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") { event.preventDefault(); const next = input.value.trim(); if (next && next !== state.activeTitle) post({ type: "rename-session", id: state.activeSessionId, title: next }); finish(); }
        if (event.key === "Escape") finish();
      });
      input.addEventListener("blur", finish);
    }
    byId("delete-session").addEventListener("click", () => { if (state.activeSessionId) post({ type: "delete-session", id: state.activeSessionId }); });
    byId("sessions-new").addEventListener("click", () => { post({ type: "new-session" }); byId("sessions-dialog").close(); });
    byId("close-sessions").addEventListener("click", () => byId("sessions-dialog").close());
    byId("close-settings").addEventListener("click", () => settingsDialog.close());
    byId("settings-done").addEventListener("click", () => settingsDialog.close());
    byId("model").addEventListener("change", () => { const v = byId("model").value; if (v === "__manage__") openConfig(); else if (v) post({ type: "select-profile", id: v }); });
    byId("cancel-config").addEventListener("click", () => dialog.close());
    byId("close-config").addEventListener("click", () => dialog.close());
    byId("open-config").addEventListener("click", () => openConfig());
    byId("provider-form").addEventListener("submit", (event) => { event.preventDefault(); post({ type: "configure", config: currentConfig(false), apiKey: byId("api-key").value }); });
    byId("save-as-new").addEventListener("click", () => { if (byId("provider-form").reportValidity()) post({ type: "configure", config: currentConfig(true), apiKey: byId("api-key").value }); });
    byId("test-provider").addEventListener("click", () => {
      if (byId("provider-form").reportValidity()) post({ type: "test-provider", config: currentConfig(false), apiKey: byId("api-key").value });
    });
    byId("reset-profiles").addEventListener("click", () => post({ type: "reset-profiles" }));
    byId("attach").addEventListener("click", () => post({ type: "attach" }));
    byId("permission").addEventListener("change", () => post({ type: "set-permission", level: byId("permission").value }));
    byId("ask-mode").addEventListener("click", () => { state.mode = "ask"; updateModeAvailability(); post({ type: "set-mode", mode: "ask" }); });
    byId("agent-mode").addEventListener("click", () => { if (!byId("agent-mode").disabled) { state.mode = "agent"; updateModeAvailability(); post({ type: "set-mode", mode: "agent" }); } });
    byId("send").addEventListener("click", sendPrompt); byId("stop").addEventListener("click", () => post({ type: "stop" }));
    // Mirrors enterAction() in composer-reference.ts (the webview script cannot import; keep in sync).
    function enterAction({ sendKey, shiftKey, modKey, isComposing }) {
      if (isComposing) return "ignore"; // IME candidate confirmation
      if (modKey) return "send"; // ⌘/Ctrl+Enter always sends
      if (sendKey === "mod+enter") return "newline";
      return shiftKey ? "newline" : "send";
    }
    prompt.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      const action = enterAction({ sendKey: state.settings.sendKey, shiftKey: event.shiftKey, modKey: event.metaKey || event.ctrlKey, isComposing: event.isComposing || event.keyCode === 229 });
      if (action === "send") { event.preventDefault(); sendPrompt(); }
    });
    for (const button of document.querySelectorAll(".example")) button.addEventListener("click", () => { prompt.value = button.textContent || ""; prompt.focus(); });
    byId("setting-default-mode").addEventListener("change", () => post({ type: "update-setting", key: "evir.defaultMode", value: byId("setting-default-mode").value }));
    byId("setting-language").addEventListener("change", () => post({ type: "update-setting", key: "evir.language", value: byId("setting-language").value }));
    byId("setting-send-key").addEventListener("change", () => post({ type: "update-setting", key: "evir.sendKey", value: byId("setting-send-key").value }));
    byId("setting-max-steps").addEventListener("change", () => post({ type: "update-setting", key: "evir.agent.maxSteps", value: Number(byId("setting-max-steps").value) || 10 }));
    byId("setting-show-activity").addEventListener("change", () => post({ type: "update-setting", key: "evir.agent.showActivity", value: byId("setting-show-activity").checked }));
    byId("fb-submit").addEventListener("click", () => {
      if (fbBusy) return;
      const title = byId("fb-title").value.trim();
      if (!title) { byId("fb-title").focus(); return; }
      fbBusy = true; byId("fb-submit").disabled = true;
      post({ type: "feedback", title, body: byId("fb-body").value, includeDiagnostics: byId("fb-diag").checked });
      setTimeout(() => { fbBusy = false; byId("fb-submit").disabled = false; if (state) renderSettingsForm(); }, 8000);
    });
    byId("fb-token-save").addEventListener("click", () => { const t = byId("fb-token").value.trim(); if (t) post({ type: "feedback-token", token: t }); });
    byId("fb-token-clear").addEventListener("click", () => post({ type: "feedback-token", token: "" }));
    window.addEventListener("message", ({ data }) => {
      if (data.type === "state") { Object.assign(state, data); renderState(); }
      if ("sessionId" in data && data.sessionId && data.sessionId !== state.activeSessionId) return; // a run in another conversation
      if (data.type === "focus") { byId("prompt").focus(); return; }
      if (data.type === "insert-text") {
        const prompt = byId("prompt");
        prompt.value = (prompt.value ? prompt.value.replace(/ *$/, "") + "\\n" : "") + data.text;
        prompt.focus();
        prompt.setSelectionRange(prompt.value.length, prompt.value.length);
        return;
      }
      if (data.type === "stream-start") { state.running = true; state.messages.push({ id: data.messageId, role: "assistant", content: "", createdAt: Date.now() }); byId("activity").replaceChildren(); byId("activity").hidden = true; renderState(); }
      if (data.type === "stream-delta") { const message = state.messages.find((item) => item.id === data.messageId); if (message) message.content = data.content; renderMessages(); }
      if (data.type === "stream-end") { state.running = false; renderState(); }
      if (data.type === "notice") { setStatus(data.message, data.level); if (data.level !== "error" && dialog.open && data.message === labels.configured) { dialog.close(); editingId = undefined; } }
      if (data.type === "open-config") openConfig(data.editId);
      if (data.type === "open-settings") { if (!settingsDialog.open) settingsDialog.showModal(); }
      if (data.type === "feedback-token") { fbHasToken = Boolean(data.hasToken); renderSettingsForm(); }
      if (data.type === "activity") {
        const root = byId("activity");
        let row = root.querySelector('.activity-row[data-tool="' + (data.tool || "verification") + '"][data-seq="' + data.seq + '"]');
        if (!row) {
          row = document.createElement("div"); row.className = "activity-row"; row.dataset.tool = data.tool || "verification"; row.dataset.seq = data.seq;
          const name = document.createElement("span"); name.className = "name";
          name.textContent = data.tool || labels.verificationDone;
          row.append(name);
          if (data.risk) { const risk = document.createElement("span"); risk.className = "risk"; risk.textContent = labels["risk" + (data.risk === "read" ? "Read" : data.risk === "write" ? "Write" : "Execute")]; row.append(risk); }
          const state = document.createElement("span"); state.className = "state"; row.append(state);
          root.append(row);
        }
        const stateNode = row.querySelector(".state");
        const map = { "tool-started": "…", "approval-waiting": labels.toolWaitingApproval, "approval-resolved": data.approved ? labels.toolApproved : labels.toolDenied, "tool-completed": labels.toolDone, "tool-failed": labels.toolFailed, verification: labels.verificationDone };
        if (stateNode) {
          stateNode.textContent = map[data.event] ?? "";
          stateNode.className = "state " + (data.event === "tool-failed" || (data.event === "approval-resolved" && !data.approved) ? "state-bad" : data.event === "approval-waiting" ? "state-warn" : data.event === "tool-started" ? "" : "state-ok");
        }
        if (data.reason && stateNode) stateNode.textContent += ": " + data.reason;
        root.hidden = !state.settings.showActivity;
      }
      if (data.type === "approval") {
        const root = byId("approval-root"); const box = document.createElement("section"); box.className = "approval";
        const title = document.createElement("strong"); title.textContent = labels.approval + ": " + data.title;
        const detail = document.createElement("p"); detail.textContent = data.detail;
        const actions = document.createElement("div"); actions.className = "approval-actions";
        const deny = document.createElement("button"); deny.type = "button"; deny.className = "secondary"; deny.textContent = labels.deny;
        const approve = document.createElement("button"); approve.type = "button"; approve.textContent = labels.approve;
        deny.addEventListener("click", () => { post({ type: "deny", requestId: data.requestId }); box.remove(); });
        approve.addEventListener("click", () => { post({ type: "approve", requestId: data.requestId }); box.remove(); });
        actions.append(deny, approve); box.append(title, detail, actions); root.replaceChildren(box); deny.focus();
      }
    });
    post({ type: "ready" });
  </script>
</body>
</html>`;
}
