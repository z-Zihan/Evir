/**
 * Agent browser provider selection: "evir" (the bundled CDP runtime, default)
 * or "ego-lite" (the external ego lite app driven through its `ego-browser`
 * CLI — user-installed, macOS-only, external integration validation pending).
 *
 * The choice is a profile-scoped preference (each Evir user can pick its own
 * provider) read synchronously so tool execution never constructs the app
 * runtime. Session isolation: the ego provider runs every operation inside a
 * task space named after the active profile (`evir-<profileId>`), so
 * concurrent profiles never share tabs or login contexts. Switching providers
 * never silently falls back: a missing ego setup surfaces as an explicit
 * tool error.
 */
import { getActiveProfileIdSync, readProfileScoped, writeProfileScoped, } from "../../core/profile/profile-scope";
const PROVIDER_KEY = "browser.agentProvider";
/** Evir browser command name → ego CLI operation. */
const EGO_OP_BY_COMMAND = {
    browser_open: "open",
    browser_navigate: "navigate",
    browser_history: "history",
    browser_snapshot: "snapshot",
    browser_screenshot: "screenshot",
    browser_click: "click",
    browser_fill: "fill",
    browser_press: "press",
    browser_scroll: "scroll",
    browser_get_text: "get_text",
    browser_url: "url",
    browser_tabs: "tabs",
    browser_switch_tab: "switch_tab",
    browser_close_tab: "close_tab",
    browser_wait: "wait",
};
/** Commands with no ego equivalent in v1 (explicit, never silently faked). */
export const EGO_UNSUPPORTED_COMMANDS = new Set(["browser_select"]);
/** Tool names the ego-lite provider must not advertise (EGO-2). */
export const EGO_TOOL_DENY_LIST = EGO_UNSUPPORTED_COMMANDS;
export function readAgentBrowserProvider() {
    try {
        return readProfileScoped(PROVIDER_KEY) === "ego-lite" ? "ego-lite" : "evir";
    }
    catch {
        return "evir";
    }
}
export function writeAgentBrowserProvider(provider) {
    writeProfileScoped(PROVIDER_KEY, provider);
}
/** Task space naming keeps ego sessions profile-scoped (§68). */
export function egoTaskSpaceName() {
    const profile = getActiveProfileIdSync().replace(/[^a-zA-Z0-9_-]/g, "-");
    return `evir-${profile.slice(0, 40) || "default"}`;
}
/** Translate Evir command args into ego operation params. */
function egoParams(command, args) {
    const source = args ?? {};
    if (command === "browser_click" || command === "browser_fill") {
        return {
            ref: source.element_ref,
            ...(command === "browser_fill" ? { text: source.text } : {}),
        };
    }
    if (command === "browser_switch_tab" || command === "browser_close_tab") {
        return { target_id: source.target_id };
    }
    return source;
}
/**
 * Route one Evir browser command to the active provider. Same signature as
 * tauriInvoke so browser-tools stays provider-agnostic.
 */
export async function invokeAgentBrowserCommand(command, args) {
    const { tauriInvoke } = await import("../../runtime/tauri-ipc");
    if (readAgentBrowserProvider() !== "ego-lite") {
        return tauriInvoke(command, args);
    }
    if (EGO_UNSUPPORTED_COMMANDS.has(command)) {
        throw new Error(`${command} is not supported by the Ego Lite provider yet — use browser_fill or a fresh browser_snapshot`);
    }
    const op = EGO_OP_BY_COMMAND[command];
    if (!op) {
        throw new Error(`${command} has no Ego Lite provider mapping`);
    }
    return tauriInvoke("ego_browser_run", {
        op,
        params: egoParams(command, args),
        space: egoTaskSpaceName(),
    });
}
