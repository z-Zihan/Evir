import { ProviderErrorType } from "../stream-events";
export function asRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? value
        : undefined;
}
/** Correlation id for tool calls and SSE events across all protocol adapters. */
export function uuid() {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
export function asString(value) {
    return typeof value === "string" ? value : undefined;
}
export function asNumber(value) {
    return typeof value === "number" ? value : undefined;
}
export function chatEndpoint(baseUrl) {
    const clean = baseUrl.replace(/\/+$/, "");
    if (clean.endsWith("/chat/completions"))
        return clean;
    return `${clean}/chat/completions`;
}
function classifyMessage(message) {
    const normalized = message.toLowerCase();
    if (normalized.includes("context") && normalized.includes("length")) {
        return ProviderErrorType.CONTEXT_OVERFLOW;
    }
    const cjkBalance = /余额不足|账户欠费|账号欠费|请充值|资源包/.test(message) ||
        /配额.*用完|额度.*(不足|用完)/.test(message);
    if (cjkBalance ||
        (normalized.includes("insufficient") &&
            (normalized.includes("quota") || normalized.includes("balance")))) {
        return ProviderErrorType.INSUFFICIENT_BALANCE;
    }
    if (normalized.includes("tool") && normalized.includes("support")) {
        return ProviderErrorType.TOOL_CALL_UNSUPPORTED;
    }
    return undefined;
}
export function mapHttpError(status, message, providerDetails = {}) {
    const messageType = classifyMessage(message);
    const details = { status, ...providerDetails };
    if (messageType) {
        return { type: messageType, message, retryable: false, providerDetails: details };
    }
    if (status === 401 || status === 403) {
        return {
            type: ProviderErrorType.AUTH_FAILED,
            message,
            retryable: false,
            providerDetails: details,
        };
    }
    if (status === 404) {
        return {
            type: ProviderErrorType.MODEL_NOT_FOUND,
            message,
            retryable: false,
            providerDetails: details,
        };
    }
    if (status === 429) {
        return {
            type: ProviderErrorType.RATE_LIMITED,
            message,
            retryable: true,
            providerDetails: details,
        };
    }
    return {
        type: status >= 500 ? ProviderErrorType.PROVIDER_ERROR : ProviderErrorType.PROTOCOL_INCOMPATIBLE,
        message,
        retryable: status >= 500,
        providerDetails: details,
    };
}
export function mapThrownError(error, signal, streamStarted = false) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
        return { type: ProviderErrorType.CANCELLED, message: "Request cancelled", retryable: false };
    }
    if (error instanceof TypeError) {
        // Browsers surface mid-stream drops and CORS failures as the same TypeError.
        // Once response data has already arrived, a CORS preflight rejection is no
        // longer possible — classify as a lost connection instead.
        if (streamStarted) {
            return {
                type: ProviderErrorType.NETWORK_ERROR,
                message: "Connection lost while receiving the response",
                retryable: true,
            };
        }
        return { type: ProviderErrorType.CORS_BLOCKED, message: error.message, retryable: false };
    }
    return {
        type: ProviderErrorType.NETWORK_ERROR,
        message: error instanceof Error ? error.message : "Network request failed",
        retryable: true,
    };
}
export async function responseError(response) {
    const responseText = await response.text();
    let payload;
    try {
        payload = JSON.parse(responseText);
    }
    catch {
        payload = undefined;
    }
    const root = asRecord(payload);
    const nested = asRecord(root?.error);
    const message = asString(nested?.message) ??
        asString(root?.message) ??
        `Provider returned HTTP ${response.status}`;
    const code = asString(nested?.code) ?? asString(root?.code);
    const errorType = asString(nested?.type) ?? asString(root?.type);
    const param = asString(nested?.param) ?? asString(root?.param);
    const requestId = response.headers.get("x-request-id") ?? response.headers.get("x-requestid") ?? undefined;
    return mapHttpError(response.status, message, {
        ...(code ? { code } : {}),
        ...(errorType ? { errorType } : {}),
        ...(param ? { param } : {}),
        ...(requestId ? { requestId } : {}),
        responseFormat: payload === undefined ? "non-json" : "json",
    });
}
export async function* dataLines(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            for (const line of lines) {
                if (line.startsWith("data:"))
                    yield line.slice(5).trimStart();
            }
            if (done)
                break;
        }
        if (buffer.startsWith("data:"))
            yield buffer.slice(5).trimStart();
    }
    finally {
        reader.releaseLock();
    }
}
/**
 * Shared SSE parser for `text/event-stream` bodies (Anthropic and OpenAI
 * Responses both use named events + JSON data payloads). Line-oriented: an
 * empty line dispatches the accumulated event, with a final flush at EOF.
 */
export async function* sseEvents(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let event;
    let data = [];
    try {
        while (true) {
            const { done, value } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? "";
            if (done && buffer)
                lines.push(buffer);
            for (const line of lines) {
                if (line === "") {
                    if (data.length > 0)
                        yield { ...(event ? { event } : {}), data: data.join("\n") };
                    event = undefined;
                    data = [];
                }
                else if (line.startsWith("event:")) {
                    event = line.slice(6).trim();
                }
                else if (line.startsWith("data:")) {
                    data.push(line.slice(5).trimStart());
                }
            }
            if (done)
                break;
        }
        if (data.length > 0)
            yield { ...(event ? { event } : {}), data: data.join("\n") };
    }
    finally {
        reader.releaseLock();
    }
}
