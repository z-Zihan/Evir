import type { TFunction } from "i18next";
import type { McpTool, McpTransport } from "../../core/mcp/types";
import type { ToolResult } from "../../core/providers/tool-registry";

/** Shared view-model for the MCP server form + server cards (§6 split). */

export interface McpFormState {
  name: string;
  transport: McpTransport;
  command: string;
  args: string;
  cwd: string;
  env: string;
  url: string;
  headers: string;
}

export const EMPTY_MCP_FORM: McpFormState = {
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  cwd: "",
  env: "",
  url: "",
  headers: "",
};

export type McpFormErrors = Partial<Record<"name" | "command" | "url", string>>;

export interface McpToolTestState {
  input: string;
  running?: boolean | undefined;
  error?: string | undefined;
  result?: ToolResult | undefined;
}

export const MAX_SCHEMA_PREVIEW_CHARS = 4_000;
export const MAX_CONFIRMATION_ARGS_CHARS = 500;

export function toolTestKey(serverId: string, toolName: string): string {
  return `${serverId}\0${toolName}`;
}

export function schemaPreview(tool: McpTool): string {
  const value = JSON.stringify(tool.inputSchema, null, 2);
  return value.length <= MAX_SCHEMA_PREVIEW_CHARS
    ? value
    : `${value.slice(0, MAX_SCHEMA_PREVIEW_CHARS)}\n…`;
}

export function validateMcpForm(form: McpFormState, t: TFunction): McpFormErrors {
  const next: McpFormErrors = {};
  if (!form.name.trim()) next.name = t("mcp.required");
  if (form.transport === "stdio" && !form.command.trim()) next.command = t("mcp.required");
  if (form.transport === "streamable-http") {
    try {
      const url = new URL(form.url);
      if (url.protocol !== "http:" && url.protocol !== "https:") next.url = t("mcp.invalidUrl");
    } catch {
      next.url = form.url.trim() ? t("mcp.invalidUrl") : t("mcp.required");
    }
  }
  return next;
}

export type McpServerConfigInput = ReturnType<typeof buildMcpConfig>;

/** Parse one-arg-per-line (preferred) or legacy comma-separated arguments. */
export function parseMcpArgs(raw: string): string[] {
  if (raw.includes("\n")) {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function formatMcpKeyValueLines(entries?: Record<string, string>): string {
  if (!entries) return "";
  return Object.entries(entries)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

export function formatMcpHeaderLines(entries?: Record<string, string>): string {
  if (!entries) return "";
  return Object.entries(entries)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

export function parseMcpEnvLines(raw: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key) env[key] = value;
  }
  return env;
}

export function parseMcpHeaderLines(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const colon = trimmed.indexOf(":");
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const value = trimmed.slice(colon + 1).trim();
    if (key) headers[key] = value;
  }
  return headers;
}

export function buildMcpConfig(
  form: McpFormState,
  existingSecrets?: {
    envSecretRefs?: Record<string, string>;
    headerSecretRefs?: Record<string, string>;
  },
) {
  if (form.transport === "stdio") {
    const env = parseMcpEnvLines(form.env);
    return {
      name: form.name.trim(),
      transport: "stdio" as const,
      command: form.command.trim(),
      args: parseMcpArgs(form.args),
      ...(form.cwd.trim() ? { cwd: form.cwd.trim() } : {}),
      ...(Object.keys(env).length > 0 ? { env } : {}),
      envSecretRefs: existingSecrets?.envSecretRefs ?? {},
    };
  }
  const headers = parseMcpHeaderLines(form.headers);
  return {
    name: form.name.trim(),
    transport: "streamable-http" as const,
    url: form.url.trim(),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    headerSecretRefs: existingSecrets?.headerSecretRefs ?? {},
  };
}
