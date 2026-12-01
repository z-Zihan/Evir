import { createConfiguredAdapter } from "../../../src/core/providers/adapter-registry";
export class ProviderClient {
    async test(config, apiKey) {
        const adapter = this.createAdapter(config, apiKey);
        if (!adapter)
            return { ok: false, error: `Unsupported protocol: ${config.protocolId}` };
        const result = await adapter.testConnection({
            providerId: "evir-vscode",
            modelId: config.modelId,
            authConfig: { baseUrl: config.baseUrl, apiKey },
        });
        return result.ok
            ? { ok: true }
            : { ok: false, error: result.error?.message ?? "Unknown error" };
    }
    async stream(config, apiKey, messages, tools, signal, onDelta, options) {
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
        let error;
        const calls = new Map();
        for await (const event of adapter.stream({
            modelId: config.modelId,
            messages,
            ...(tools?.length ? { tools } : {}),
            signal,
            ...(options && (options.reasoningEffort || options.temperature !== undefined)
                ? { options }
                : {}),
        })) {
            this.consumeEvent(event, calls, (text) => {
                content += text;
                onDelta(content);
            });
            if (event.type === "response-complete")
                completed = true;
            if (event.type === "error")
                error = event.error.message;
        }
        return {
            content,
            toolCalls: [...calls.values()],
            completed,
            stopped: signal.aborted,
            ...(error ? { error } : {}),
        };
    }
    createAdapter(config, apiKey) {
        return createConfiguredAdapter(config.protocolId, {
            providerId: "evir-vscode",
            baseUrl: config.baseUrl,
            apiKey,
        });
    }
    consumeEvent(event, calls, onText) {
        if (event.type === "text-delta")
            onText(event.text);
        if (event.type === "tool-call-start") {
            calls.set(event.toolCallId, {
                id: event.toolCallId,
                name: event.toolName,
                arguments: "",
            });
        }
        if (event.type === "tool-call-arguments-delta") {
            const call = calls.get(event.toolCallId);
            if (call)
                call.arguments += event.argumentsDelta;
        }
    }
}
