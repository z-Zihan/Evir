import { createConfiguredAdapter } from "../../../src/core/providers/adapter-registry";
import type {
  ProviderStreamEvent,
  ProviderStreamOptions,
} from "../../../src/core/providers/stream-events";
import type { TokenBreakdown } from "../../../src/core/usage/types";
import { idleTimeoutMs } from "./idle-timeout";
import type { ProviderConfig } from "./types";
import { mergeCallUsage } from "./usage";

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ProviderTurn {
  content: string;
  toolCalls: ModelToolCall[];
  completed: boolean;
  stopped: boolean;
  error?: string;
  /** Provider-reported token usage for this call (absent when the provider sent none). */
  usage?: TokenBreakdown;
}

export class ProviderClient {
  /** Fallback for profiles without `idleTimeoutSeconds` (tests inject a small value). */
  constructor(private readonly defaultIdleTimeoutMs = idleTimeoutMs(undefined)) {}
  async test(
    config: Pick<ProviderConfig, "protocolId" | "baseUrl" | "modelId">,
    apiKey: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const adapter = this.createAdapter(config, apiKey);
    if (!adapter) return { ok: false, error: `Unsupported protocol: ${config.protocolId}` };
    const result = await adapter.testConnection({
      providerId: "evir-vscode",
      modelId: config.modelId,
      authConfig: { baseUrl: config.baseUrl, apiKey },
    });
    return result.ok
      ? { ok: true }
      : { ok: false, error: result.error?.message ?? "Unknown error" };
  }

  async stream(
    config: Pick<ProviderConfig, "protocolId" | "baseUrl" | "modelId" | "idleTimeoutSeconds">,
    apiKey: string,
    messages: unknown[],
    tools: unknown[] | undefined,
    signal: AbortSignal,
    onDelta: (content: string) => void,
    options?: ProviderStreamOptions,
  ): Promise<ProviderTurn> {
    const adapter = this.createAdapter(config, apiKey);
    if (!adapter) {
      return {
        content: "",
        toolCalls: [],
        completed: false,
        stopped: false,
        error: `Unsupported protocol: ${config.protocolId}`,
      };
    }

    let content = "";
    let completed = false;
    let error: string | undefined;
    let usage: TokenBreakdown | undefined;
    const calls = new Map<string, ModelToolCall>();
    // Idle timeout: a provider that stops sending (or never starts) must not leave the composer
    // locked until the user presses Stop. Reschedules on every event, so long streams keep going.
    // The profile's own value wins; profiles saved before the field existed keep the default.
    const timeoutMs =
      config.idleTimeoutSeconds !== undefined
        ? config.idleTimeoutSeconds * 1000
        : this.defaultIdleTimeoutMs;
    const idle = new AbortController();
    const combined = AbortSignal.any([signal, idle.signal]);
    let idleTimer = setTimeout(() => idle.abort(new Error("Provider idle timeout")), timeoutMs);
    const bump = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => idle.abort(new Error("Provider idle timeout")), timeoutMs);
    };
    try {
      for await (const event of adapter.stream({
        modelId: config.modelId,
        messages,
        ...(tools?.length ? { tools } : {}),
        signal: combined,
        ...(options && (options.reasoningEffort || options.temperature !== undefined)
          ? { options }
          : {}),
      })) {
        bump();
        this.consumeEvent(event, calls, (text) => {
          content += text;
          onDelta(content);
        });
        if (event.type === "response-complete") completed = true;
        if (event.type === "error") error = event.error.message;
        if (event.type === "usage") usage = mergeCallUsage(usage, event.usage);
      }
    } finally {
      clearTimeout(idleTimer);
    }
    // The adapter reports any abort as "cancelled"; say plainly when it was the idle timeout.
    if (idle.signal.aborted && !signal.aborted)
      error = "Provider stopped responding (idle timeout).";
    return {
      content,
      toolCalls: [...calls.values()],
      completed,
      stopped: signal.aborted,
      ...(error ? { error } : {}),
      ...(usage ? { usage } : {}),
    };
  }

  private createAdapter(config: Pick<ProviderConfig, "protocolId" | "baseUrl">, apiKey: string) {
    return createConfiguredAdapter(config.protocolId, {
      providerId: "evir-vscode",
      baseUrl: config.baseUrl,
      apiKey,
    });
  }

  private consumeEvent(
    event: ProviderStreamEvent,
    calls: Map<string, ModelToolCall>,
    onText: (text: string) => void,
  ): void {
    if (event.type === "text-delta") onText(event.text);
    if (event.type === "tool-call-start") {
      calls.set(event.toolCallId, {
        id: event.toolCallId,
        name: event.toolName,
        arguments: "",
      });
    }
    if (event.type === "tool-call-arguments-delta") {
      const call = calls.get(event.toolCallId);
      if (call) call.arguments += event.argumentsDelta;
    }
  }
}
