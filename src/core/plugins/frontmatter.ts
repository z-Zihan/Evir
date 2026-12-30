import { parse as parseYaml } from "yaml";
import type { PluginInterpolationContext, PluginSettingValue } from "./types";

export interface ParsedFrontmatterDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

/**
 * Parse standard Markdown YAML frontmatter (Agent Skills `SKILL.md`,
 * Claude Code `commands/*.md` & `agents/*.md`). Handles LF and CRLF cleanly.
 */
export function parseMarkdownFrontmatter(raw: string): ParsedFrontmatterDocument {
  const normalized = raw.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const closingIndex = normalized.indexOf("\n---", 4);
  if (closingIndex === -1) {
    return { frontmatter: {}, body: normalized.trim() };
  }
  const yamlBlock = normalized.slice(4, closingIndex);
  const afterMarker = normalized.slice(closingIndex + 4);
  const body = afterMarker.replace(/^\n+/, "").trim();
  try {
    const parsed: unknown = parseYaml(yamlBlock);
    const frontmatter =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { frontmatter, body };
  } catch {
    return { frontmatter: {}, body: normalized.trim() };
  }
}

/**
 * Expand Claude Code / Codex / Evir standard template variables:
 * - `${EVIR_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_ROOT}`, `${CODEX_PLUGIN_ROOT}`
 * - `${EVIR_PLUGIN_DATA}`, `${CLAUDE_PLUGIN_DATA}`
 * - `${user_config.<key>}`, `${EVIR_USER_CONFIG_<KEY>}`
 * - `$ARGUMENTS`, `$1`..`$9` (for command templates)
 */
export function interpolatePluginVars(
  template: string,
  context: PluginInterpolationContext,
): string {
  const config = context.userConfig ?? {};
  let out = template
    .replaceAll("${EVIR_PLUGIN_ROOT}", context.pluginRoot)
    .replaceAll("${CLAUDE_PLUGIN_ROOT}", context.pluginRoot)
    .replaceAll("${CODEX_PLUGIN_ROOT}", context.pluginRoot)
    .replaceAll("${EVIR_PLUGIN_DATA}", context.pluginDataDir)
    .replaceAll("${CLAUDE_PLUGIN_DATA}", context.pluginDataDir);

  // ${user_config.key}
  out = out.replace(/\$\{user_config\.([a-zA-Z0-9_-]+)\}/g, (_, key: string) => {
    const val = lookupUserConfig(config, key);
    return val !== undefined ? String(val) : "";
  });

  // ${EVIR_USER_CONFIG_KEY}
  out = out.replace(/\$\{EVIR_USER_CONFIG_([A-Za-z0-9_]+)\}/g, (_, key: string) => {
    const normalized = key.toLowerCase().replace(/_/g, "-");
    const val = lookupUserConfig(config, normalized) ?? lookupUserConfig(config, key.toLowerCase());
    return val !== undefined ? String(val) : "";
  });

  if (context.args !== undefined) {
    out = out.replaceAll("$ARGUMENTS", context.args);
  }
  if (context.positionalArgs && context.positionalArgs.length > 0) {
    out = out.replace(/\$([1-9])/g, (full, indexStr: string) => {
      const idx = Number(indexStr) - 1;
      return context.positionalArgs?.[idx] ?? full;
    });
  } else {
    // Strip dangling unmatched $1..$9 placeholders when no positional args passed
    out = out.replace(/\$([1-9])(?![A-Za-z0-9_])/g, "");
  }
  return out;
}

function lookupUserConfig(
  config: Record<string, PluginSettingValue>,
  key: string,
): PluginSettingValue | undefined {
  if (key in config) return config[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(config)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function interpolateRecord(
  record: Record<string, string> | undefined,
  context: PluginInterpolationContext,
): Record<string, string> | undefined {
  if (!record) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = interpolatePluginVars(value, context);
  }
  return result;
}
