export function isMac() {
    return /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
}
export function currentPlatform() {
    if (isMac())
        return "macos";
    if (/Win/.test(globalThis.navigator?.platform ?? ""))
        return "windows";
    return "web";
}
