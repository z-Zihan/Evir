import { z } from "zod";
import { anthropicOptions } from "./request-options";
import type { ProtocolAdapterId } from "../types";
import type { TokenBreakdown } from "../../usage/types";
import {
  ProviderErrorType,
  type ProtocolAdapter,
  type ProviderError,
  type ProviderStreamEvent,
  type ProviderStreamOptions,
} from "../stream-events";
import {
  asNumber,
  asRecord,
  asString,
  mapThrownError,
  responseError,
  sseEvents,
  uuid,
} from "./openai-chat-utils";

interface AnthropicConnectionConfig {
  providerId: string;
  baseUrl: string;
  apiKey: string;
}

const authSchema = z.object({
  baseUrl: z.string().url().optional(),
  apiKey: z.string().min(1),
});

function messagesEndpoint(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, "");
  if (clean.endsWith("/messages")) return clean;
  return clean.endsWith("/v1") ? `${clean}/messages` : `${clean}/v1/messages`;
}

function requestMessages(messages: unknown[]): { messages: unknown[]; system?: string } {
  const system: string[] = [];
  const conversation: unknown[] = [];
  for (const value of messages) {
    const message = asRecord(value);
    if (asString(message?.role) === "system") {
      const content = asString(message?.content);
      if (content) system.push(content);
    } else {
      conversation.push(value);
    }
  }
  return { messages: conversation, ...(system.length > 0 ? { system: system.join("\n\n") } : {}) };
}

function streamError(payload: Record<string, unknown> | undefined): ProviderError {
  const error = asRecord(payload?.error);
  const providerType = asString(error?.type);
  return {
    type:
      providerType === "authentication_error"
        ? ProviderErrorType.AUTH_FAILED
        : providerType === "rate_limit_error"
          ? ProviderErrorType.RATE_LIMITED
          : ProviderErrorType.PROVIDER_ERROR,
    message: asString(error?.message) ?? "Anthropic stream returned an error",
    retryable: providerType === "overloaded_error" || providerType === "rate_limit_error",
    ...(providerType ? { providerDetails: { type: providerType } } : {}),
  };
}

export class AnthropicMessagesClient implements ProtocolAdapter {
  private connection: AnthropicConnectionConfig;

  constructor(
    public readonly id: ProtocolAdapterId,
    defaultBaseUrl: string,
    initial?: Partial<AnthropicConnectionConfig>,
  ) {
    this.connection = {
      providerId: initial?.providerId ?? "anthropic",
      baseUrl: initial?.baseUrl ?? defaultBaseUrl,
      apiKey: initial?.apiKey ?? "",
    };
  }

  async testConnection(config: {
    providerId: string;
    modelId: string;
    authConfig: Record<string, unknown>;
  }): Promise<{ ok: boolean; error?: ProviderError }> {
    const auth = authSchema.safeParse(config.authConfig);
    if (!auth.success) {
      return {
        ok: false,
        error: {
          type: ProviderErrorType.AUTH_FAILED,
          message: auth.error.issues[0]?.message ?? "Invalid provider configuration",
          retryable: false,
        },
      };
    }
    this.connection = {
      providerId: config.providerId,
      baseUrl: (auth.data.baseUrl ?? this.connection.baseUrl).replace(/\/+$/, ""),
      apiKey: auth.data.apiKey,
    };
    try {
      const response = await this.request({
        model: config.modelId,
        max_tokens: 1,
        messages: [{ role: "user", content: "Reply OK" }],
        stream: false,
      });
      return response.ok ? { ok: true } : { ok: false, error: await responseError(response) };
    } catch (error) {
      return { ok: false, error: mapThrownError(error) };
    }
  }

  async *stream(params: {
    modelId: string;
    messages: unknown[];
    tools?: unknown[];
    signal?: AbortSignal;
    options?: ProviderStreamOptions;
  }): AsyncIterable<ProviderStreamEvent> {
    let responseId = uuid();
    let finishReason = "stop";
    let started = false;
    let streamStarted = false;
    // Anthropic splits usage: input (and cache) tokens arrive on message_start, output tokens
    // on message_delta. Remember the former and emit one merged usage event at message_delta.
    let promptUsage: TokenBreakdown = {};
    try {
      const response = await this.request(
        {
          model: params.modelId,
          ...anthropicOptions(params.options).body,
          max_tokens: anthropicOptions(params.options).maxTokens,
          ...requestMessages(params.messages),
          stream: true,
        },
        params.signal,
      );
      if (!response.ok) {
        yield { type: "error", error: await responseError(response) };
        return;
      }
      if (!response.body) {
        yield {
          type: "error",
          error: {
            type: ProviderErrorType.NETWORK_ERROR,
            message: "Provider returned no response stream",
            retryable: true,
          },
        };
        return;
      }
      for await (const sse of sseEvents(response.body)) {
        let payload: unknown;
        try {
          payload = JSON.parse(sse.data) as unknown;
        } catch {
          yield {
            type: "error",
            error: {
              type: ProviderErrorType.PROTOCOL_INCOMPATIBLE,
              message: "Provider returned invalid SSE JSON",
              retryable: false,
            },
          };
          return;
        }
        const root = asRecord(payload);
        const eventType = sse.event ?? asString(root?.type);
        if (eventType === "message_start") {
          const message = asRecord(root?.message);
          responseId = asString(message?.id) ?? responseId;
          promptUsage = anthropicPromptUsage(asRecord(message?.usage));
        }
        if (!started && eventType !== "ping") {
          started = true;
          yield {
            type: "response-start",
            responseId,
            modelId: params.modelId,
            providerId: this.connection.providerId,
          };
          streamStarted = true;
        }
        if (eventType === "content_block_delta") {
          const delta = asRecord(root?.delta);
          const text = asString(delta?.type) === "text_delta" ? asString(delta?.text) : undefined;
          if (text) yield { type: "text-delta", text };
        } else if (eventType === "message_delta") {
          finishReason = asString(asRecord(root?.delta)?.stop_reason) ?? finishReason;
          const usage = mergeAnthropicUsage(promptUsage, asRecord(root?.usage));
          if (usage) yield { type: "usage", usage };
        } else if (eventType === "error") {
          yield { type: "error", error: streamError(root) };
          return;
        } else if (eventType === "message_stop") {
          yield { type: "response-complete", responseId, finishReason };
          return;
        }
      }
      yield {
        type: "error",
        error: {
          type: ProviderErrorType.NETWORK_ERROR,
          message: "Provider stream ended before completion",
          retryable: true,
        },
      };
    } catch (error) {
      yield { type: "error", error: mapThrownError(error, params.signal, streamStarted) };
    }
  }

  private request(body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
    return fetch(messagesEndpoint(this.connection.baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.connection.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }
}

/** Prompt-side usage from `message_start.message.usage` (input plus prompt-cache reads/writes). */
function anthropicPromptUsage(usage: Record<string, unknown> | undefined): TokenBreakdown {
  const inputTokens = asNumber(usage?.input_tokens);
  const cachedInputTokens = asNumber(usage?.cache_read_input_tokens);
  const cacheWriteTokens = asNumber(usage?.cache_creation_input_tokens);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/**
 * Merges the remembered prompt usage with `message_delta.usage` (whose counts are cumulative and
 * win when present). `totalTokens` is only reported when both input and output are known; it
 * counts input, cache reads/writes and output — everything the request processed.
 */
function mergeAnthropicUsage(
  prompt: TokenBreakdown,
  delta: Record<string, unknown> | undefined,
): TokenBreakdown | undefined {
  const fromDelta = anthropicPromptUsage(delta);
  const merged: TokenBreakdown = { ...prompt, ...fromDelta };
  const outputTokens = asNumber(delta?.output_tokens);
  if (outputTokens !== undefined) merged.outputTokens = outputTokens;
  if (merged.inputTokens === undefined && merged.outputTokens === undefined) return undefined;
  if (merged.inputTokens !== undefined && merged.outputTokens !== undefined) {
    merged.totalTokens =
      merged.inputTokens +
      (merged.cachedInputTokens ?? 0) +
      (merged.cacheWriteTokens ?? 0) +
      merged.outputTokens;
  }
  return merged;
}
