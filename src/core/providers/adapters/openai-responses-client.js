import { z } from "zod";
import { openaiResponsesOptions } from "./request-options";
import { ProviderErrorType, } from "../stream-events";
import { asNumber, asRecord, asString, mapThrownError, responseError } from "./openai-chat-utils";
import { responsesEndpoint, responsesInput, responseSseEvents, responsesStreamError, uuid, } from "./openai-responses-utils";
const authSchema = z.object({
    baseUrl: z.string().url().optional(),
    apiKey: z.string().min(1),
});
export class OpenAIResponsesClient {
    id;
    connection;
    constructor(id, defaultBaseUrl, initial) {
        this.id = id;
        this.connection = {
            providerId: initial?.providerId ?? "openai",
            baseUrl: initial?.baseUrl ?? defaultBaseUrl,
            apiKey: initial?.apiKey ?? "",
        };
    }
    configure(config) {
        this.connection = { ...config, baseUrl: config.baseUrl.replace(/\/+$/, "") };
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
        this.configure({
            providerId: config.providerId,
            baseUrl: auth.data.baseUrl ?? this.connection.baseUrl,
            apiKey: auth.data.apiKey,
        });
        try {
            const response = await this.request({
                model: config.modelId,
                input: [{ role: "user", content: [{ type: "input_text", text: "Hi" }] }],
                stream: false,
                max_output_tokens: 1,
            });
            return response.ok ? { ok: true } : { ok: false, error: await responseError(response) };
        }
        catch (error) {
            return { ok: false, error: mapThrownError(error) };
        }
    }
    async *stream(params) {
        let responseId = uuid();
        let streamStarted = false;
        try {
            const { input, instructions } = responsesInput(params.messages);
            const response = await this.request({
                model: params.modelId,
                input,
                ...(instructions ? { instructions } : {}),
                stream: true,
                ...openaiResponsesOptions(params.options),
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
            yield {
                type: "response-start",
                responseId,
                modelId: params.modelId,
                providerId: this.connection.providerId,
            };
            streamStarted = true;
            for await (const sse of responseSseEvents(response.body)) {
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
                if (eventType === "response.output_text.delta") {
                    const delta = asString(root?.delta);
                    if (delta)
                        yield { type: "text-delta", text: delta };
                }
                else if (eventType === "response.completed") {
                    const completed = asRecord(root?.response);
                    responseId = asString(completed?.id) ?? responseId;
                    const usage = asRecord(completed?.usage);
                    if (usage) {
                        const inputTokens = asNumber(usage.input_tokens);
                        const outputTokens = asNumber(usage.output_tokens);
                        const totalTokens = asNumber(usage.total_tokens);
                        yield {
                            type: "usage",
                            usage: {
                                ...(inputTokens !== undefined ? { inputTokens } : {}),
                                ...(outputTokens !== undefined ? { outputTokens } : {}),
                                ...(totalTokens !== undefined ? { totalTokens } : {}),
                            },
                        };
                    }
                    yield {
                        type: "response-complete",
                        responseId,
                        finishReason: asString(completed?.status) ?? "completed",
                    };
                    return;
                }
                else if (eventType === "response.failed" || eventType === "error") {
                    yield { type: "error", error: responsesStreamError(root) };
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
        return fetch(responsesEndpoint(this.connection.baseUrl), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${this.connection.apiKey}`,
            },
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
        });
    }
}
