import { z } from "zod";
import type { ToolDefinition } from "../../providers/tool-registry";

const MAX_FETCH_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 16_000;
const HARD_MAX_CHARS = 40_000;
const DEFAULT_TIMEOUT_MS = 15_000;

const webFetchArgsSchema = z.object({
  url: z.string().url(),
  max_chars: z.number().int().min(500).max(HARD_MAX_CHARS).optional(),
});

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "169.254.169.254"
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) {
    return true;
  }
  return false;
}

/** Lightweight HTML → plain text sanitizer for fetched web documentation. */
export function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const WEB_FETCH_TOOLS: ToolDefinition[] = [
  {
    id: "web_fetch",
    name: "web_fetch",
    description:
      "Fetch a public HTTP(S) documentation or web page URL and return its cleaned text content (blocks localhost and private network addresses).",
    riskLevel: "L1",
    source: "evir-local",
    schema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public HTTP(S) URL to fetch" },
        max_chars: {
          type: "integer",
          description: "Maximum characters to return (default 16000, max 40000)",
        },
      },
      required: ["url"],
    },
    execute: async (args, _runtime, signal) => {
      const parsed = webFetchArgsSchema.safeParse(args);
      if (!parsed.success) {
        return {
          success: false,
          output: parsed.error.issues[0]?.message ?? "Invalid URL",
          error: "tool_error",
        };
      }
      let target: URL;
      try {
        target = new URL(parsed.data.url);
      } catch {
        return { success: false, output: "Invalid URL", error: "tool_error" };
      }
      if (target.protocol !== "https:" && target.protocol !== "http:") {
        return {
          success: false,
          output: "Only http and https URLs are supported",
          error: "tool_error",
        };
      }
      if (isBlockedHost(target.hostname)) {
        return {
          success: false,
          output: `Blocked private or loopback host: ${target.hostname}`,
          error: "ssrf_blocked",
        };
      }
      const controller = new AbortController();
      const timer = globalThis.setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
      const onParentAbort = () => controller.abort();
      signal?.addEventListener("abort", onParentAbort, { once: true });
      try {
        const response = await fetch(target.toString(), {
          method: "GET",
          redirect: "follow",
          signal: controller.signal,
          headers: {
            "User-Agent": "Evir-Desktop-Agent/0.1",
            Accept: "text/html, text/plain, application/json, text/markdown;q=0.9, */*;q=0.5",
          },
        });
        if (!response.ok) {
          return {
            success: false,
            output: `HTTP ${response.status} ${response.statusText} for ${target.toString()}`,
            error: "http_error",
          };
        }
        const reader = response.body?.getReader();
        let rawBytes = 0;
        const chunks: Uint8Array[] = [];
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              rawBytes += value.byteLength;
              chunks.push(value);
              if (rawBytes >= MAX_FETCH_BYTES) {
                await reader.cancel().catch(() => undefined);
                break;
              }
            }
          }
        }
        const combined = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const bodyText = new TextDecoder("utf-8", { fatal: false }).decode(combined);
        const contentType = response.headers.get("content-type") ?? "";
        const cleaned = contentType.toLowerCase().includes("html")
          ? stripHtmlToText(bodyText)
          : bodyText;
        const cap = parsed.data.max_chars ?? DEFAULT_MAX_CHARS;
        const output =
          cleaned.length > cap
            ? `${cleaned.slice(0, cap)}\n... [truncated at ${cap} chars]`
            : cleaned;
        return { success: true, output: output || "(empty response)" };
      } catch (error) {
        return {
          success: false,
          output: error instanceof Error ? error.message : "Fetch failed",
          error: "tool_error",
        };
      } finally {
        globalThis.clearTimeout(timer);
        signal?.removeEventListener("abort", onParentAbort);
      }
    },
  },
];
