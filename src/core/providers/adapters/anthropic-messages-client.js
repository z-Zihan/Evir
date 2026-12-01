import { z } from "zod";
import { anthropicOptions } from "./request-options";
import { ProviderErrorType, } from "../stream-events";
import { asNumber, asRecord, asString, mapThrownError, responseError, sseEvents, uuid, } from "./openai-chat-utils";
const authSchema = z.object({
    baseUrl: z.string().url().optional(),
    apiKey: z.string().min(1),
});
function messagesEndpoint(baseUrl) {
    const clean = baseUrl.replace(/\/+$/, "");
    if (clean.endsWith("/messages"))
        return clean;
    return clean.endsWith("/v1") ? `${clean}/messages` : `${clean}/v1/messages`;
}
function requestMessages(messages) {
    const system = [];
    const conversation = [];
    for (const value of messages) {
        const message = asRecord(value);
        if (asString(message?.role) === "system") {
            const content = asString(message?.content);
            if (content)
                system.push(content);
        }
        else {
            conversation.push(value);
        }
    }
    return { messages: conversation, ...(system.length > 0 ? { system: system.join("\n\n") } : {}) };
}
function streamError(payload) {
    const error = asRecord(payload?.error);
    const providerType = asString(error?.type);
    return {
        type: providerType === "authentication_error"
            ? ProviderErrorType.AUTH_FAILED
            : providerType === "rate_limit_error"
                ? ProviderErrorType.RATE_LIMITED
                : ProviderErrorType.PROVIDER_ERROR,
        message: asString(error?.message) ?? "Anthropic stream returned an error",
        retryable: providerType === "overloaded_error" || providerType === "rate_limit_error",
        ...(providerType ? { providerDetails: { type: providerType } } : {}),
    };
}
export class AnthropicMessagesClient {
    id;
    connection;
    constructor(id, defaultBaseUrl, initial) {
        this.id = id;
        this.connection = {
            providerId: initial?.providerId ?? "anthropic",
            baseUrl: initial?.baseUrl ?? defaultBaseUrl,
            apiKey: initial?.apiKey ?? "",
        };
    }
    async testConnection(config) {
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
        }
        catch (error) {
            return { ok: false, error: mapThrownError(error) };
        }
    }
    async *stream(params) {
        let responseId = uuid();
        let finishReason = "stop";
        let started = false;
        let streamStarted = false;
        try {
            const response = await this.request({
                model: params.modelId,
                ...anthropicOptions(params.options).body,
                max_tokens: anthropicOptions(params.options).maxTokens,
                ...requestMessages(params.messages),
                stream: true,
            }, params.signal);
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
                let payload;
                try {
                    payload = JSON.parse(sse.data);
                }
                catch {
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
                    responseId = asString(asRecord(root?.message)?.id) ?? responseId;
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
                    if (text)
                        yield { type: "text-delta", text };
                }
                else if (eventType === "message_delta") {
                    finishReason = asString(asRecord(root?.delta)?.stop_reason) ?? finishReason;
                    const usage = asRecord(root?.usage);
                    const outputTokens = asNumber(usage?.output_tokens);
                    if (outputTokens !== undefined)
                        yield { type: "usage", usage: { outputTokens } };
                }
                else if (eventType === "error") {
                    yield { type: "error", error: streamError(root) };
                    return;
                }
                else if (eventType === "message_stop") {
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
        }
        catch (error) {
            yield { type: "error", error: mapThrownError(error, params.signal, streamStarted) };
        }
    }
    request(body, signal) {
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
