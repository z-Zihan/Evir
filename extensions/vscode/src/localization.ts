import { en } from "./locales/en";
import { zh } from "./locales/zh";

export type Strings = typeof en;
export type Language = "en" | "zh";

const catalogs: Record<Language, Strings> = { en, zh };

/** Resolves the language for the current session (set by the extension from `evir.language`). */
export type LanguageResolver = () => Language | undefined;
let resolver: LanguageResolver | undefined;

export function setLanguageResolver(next: LanguageResolver | undefined): void {
  resolver = next;
}

/**
 * `evir.language`: "auto" follows the VS Code display language (zh* → Chinese,
 * everything else English); "en" / "zh" force a catalog. An explicit argument
 * always wins (used by tests).
 */
export function resolveLanguage(
  setting: string | undefined,
  displayLanguage: string | undefined,
): Language {
  if (setting === "zh" || setting === "en") {
    return setting;
  }
  return displayLanguage?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

/** English is the fallback catalog. */
export function strings(language?: Language): Strings {
  return catalogs[language ?? resolver?.() ?? "en"];
}
