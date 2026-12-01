import { z } from "zod";
import { MCP_STDIO_NOTIFICATION_EVENT } from "./events";
import { DEFAULT_MCP_REQUEST_TIMEOUT_MS, MAX_MCP_RESPONSE_BYTES, McpNotificationSchema, McpProtocolError, parseSseJsonRpc, unwrapJsonRpcResponse, } from "./protocol";
// This module is core: it must not import Tauri. Callers inject the desktop
// invoke/listen implementations (src/runtime wires the real ones); HTTP
// servers without secret refs never need invoke at all.
async function resolveSecretRefs(refs, invoke) {
    const resolved = {};
    const entries = Object.entries(refs);
    if (entries.length === 0)
        return resolved;
    if (!invoke) {
        throw new Error("MCP secret references require a desktop keychain (invoke) bridge");
    }
    await Promise.all(entries.map(async ([key, reference]) => {
        const value = await invoke("keychain_get", { key: reference });
        if (value !== null)
            resolved[key] = value;
    }));
    return resolved;
}
function abortError() {
    return new DOMException("MCP request cancelled", "AbortError");
}
async function withAbort(promise, signal, abort) {
    if (!signal)
        return promise;
    if (signal.aborted) {
        abort();
        throw abortError();
    }
    return new Promise((resolve, reject) => {
        const onAbort = () => {
            abort();
            reject(abortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    });
}
const StdioNotificationEventSchema = z.object({
    serverId: z.string(),
    message: McpNotificationSchema,
});
export class StdioMcpTransport {
    server;
    invoke;
    pid;
    nextId = 1;
    notificationListeners = new Set();
    unlisten;
    closed = false;
    constructor(server, invoke, pid) {
        this.server = server;
        this.invoke = invoke;
        this.pid = pid;
    }
    static async open(server, invoke, listen) {
        const env = await resolveSecretRefs(server.envSecretRefs, invoke);
        const started = await invoke("mcp_stdio_start", {
            request: {
                serverId: server.id,
                command: server.command,
                args: server.args,
                cwd: server.cwd ?? null,
                env,
            },
        });
        const transport = new StdioMcpTransport(server, invoke, started.pid);
        transport.unlisten = await listen(MCP_STDIO_NOTIFICATION_EVENT, (event) => {
            const parsed = StdioNotificationEventSchema.safeParse(event.payload);
            if (!parsed.success || parsed.data.serverId !== server.id)
                return;
            for (const listener of transport.notificationListeners) {
                listener(parsed.data.message.method, parsed.data.message.params);
            }
        });
        return transport;
    }
    async request(method, params = {}, options = {}) {
        if (this.closed)
            throw new McpProtocolError("MCP transport is closed");
        const id = this.nextId++;
        const request = { jsonrpc: "2.0", id, method, params };
        const pending = this.invoke("mcp_stdio_request", {
            serverId: this.server.id,
            request,
            timeoutMs: options.timeoutMs ?? DEFAULT_MCP_REQUEST_TIMEOUT_MS,
        });
        const response = await withAbort(pending, options.signal, () => {
            void this.close();
        });
        return unwrapJsonRpcResponse(response, id);
    }
    async notify(method, params = {}) {
        if (this.closed)
            throw new McpProtocolError("MCP transport is closed");
        await this.invoke("mcp_stdio_send", {
            serverId: this.server.id,
            message: { jsonrpc: "2.0", method, params },
        });
    }
    onNotification(listener) {
        this.notificationListeners.add(listener);
        return () => this.notificationListeners.delete(listener);
    }
    setProtocolVersion() { }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        this.unlisten?.();
        this.unlisten = undefined;
        this.notificationListeners.clear();
        await this.invoke("mcp_stdio_stop", { serverId: this.server.id });
    }
}
export async function boundedText(response) {
    const declaredLength = response.headers.get("Content-Length");
    const length = declaredLength === null ? undefined : Number(declaredLength);
    if (length !== undefined && Number.isFinite(length) && length > MAX_MCP_RESPONSE_BYTES) {
        throw new McpProtocolError("MCP response exceeds the size limit");
    }
    if (!response.body)
        return "";
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > MAX_MCP_RESPONSE_BYTES) {
                await reader.cancel();
                throw new McpProtocolError("MCP response exceeds the size limit");
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(bytes);
}
export function eventData(event) {
    const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
    return data || undefined;
}
export async function consumeNotificationStream(response, notify) {
    if (!response.body)
        throw new McpProtocolError("MCP event stream has no response body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            if (new TextEncoder().encode(buffer).byteLength > MAX_MCP_RESPONSE_BYTES) {
                throw new McpProtocolError("MCP event exceeds the size limit");
            }
            const events = buffer.split(/\r?\n\r?\n/);
            buffer = events.pop() ?? "";
            for (const event of events) {
                const data = eventData(event);
                if (!data)
                    continue;
                let value;
                try {
                    value = JSON.parse(data);
                }
                catch {
                    throw new McpProtocolError("Invalid JSON in MCP event stream");
                }
                const parsed = McpNotificationSchema.safeParse(value);
                if (!parsed.success)
                    continue;
                notify(parsed.data.method, parsed.data.params);
            }
        }
    }
    finally {
        reader.releaseLock();
    }
}
export class HttpMcpTransport {
    server;
    nextId = 1;
    sessionId;
    protocolVersion;
    closed = false;
    headerPromise;
    notificationListeners = new Set();
    eventStreamAbort;
    eventStream;
    constructor(server, invoke) {
        this.server = server;
        this.headerPromise = resolveSecretRefs(server.headerSecretRefs, invoke);
    }
    async headers() {
        return {
            ...(await this.headerPromise),
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
            ...(this.protocolVersion ? { "MCP-Protocol-Version": this.protocolVersion } : {}),
        };
    }
    emitNotification(method, params) {
        for (const listener of this.notificationListeners)
            listener(method, params);
    }
    async post(body, options, consume) {
        if (this.closed)
            throw new McpProtocolError("MCP transport is closed");
        if (options.signal?.aborted)
            throw abortError();
        const controller = new AbortController();
        let timedOut = false;
        const timeout = globalThis.setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, options.timeoutMs ?? DEFAULT_MCP_REQUEST_TIMEOUT_MS);
        const onAbort = () => controller.abort();
        options.signal?.addEventListener("abort", onAbort, { once: true });
        try {
            const response = await fetch(this.server.url, {
                method: "POST",
                headers: await this.headers(),
                body: JSON.stringify(body),
                signal: controller.signal,
            });
            if (!response.ok)
                throw new McpProtocolError(`MCP server responded with HTTP ${response.status}`);
            const sessionId = response.headers.get("Mcp-Session-Id");
            if (sessionId)
                this.sessionId = sessionId;
            return await consume(response);
        }
        catch (error) {
            if (options.signal?.aborted)
                throw abortError();
            if (timedOut)
                throw new McpProtocolError("MCP request timed out");
            throw error;
        }
        finally {
            globalThis.clearTimeout(timeout);
            options.signal?.removeEventListener("abort", onAbort);
        }
    }
    async request(method, params = {}, options = {}) {
        const id = this.nextId++;
        return this.post({ jsonrpc: "2.0", id, method, params }, options, async (response) => {
            const text = await boundedText(response);
            const contentType = response.headers.get("Content-Type") ?? "";
            if (contentType.includes("text/event-stream")) {
                return parseSseJsonRpc(text, id, (notificationMethod, notificationParams) => this.emitNotification(notificationMethod, notificationParams));
            }
            let parsed;
            try {
                parsed = JSON.parse(text);
            }
            catch {
                throw new McpProtocolError("Invalid JSON response from MCP server");
            }
            return unwrapJsonRpcResponse(parsed, id);
        });
    }
    async notify(method, params = {}) {
        await this.post({ jsonrpc: "2.0", method, params }, {}, async (response) => {
            if (response.status === 202 || response.status === 204)
                return;
            await boundedText(response);
        });
    }
    onNotification(listener) {
        this.notificationListeners.add(listener);
        return () => this.notificationListeners.delete(listener);
    }
    setProtocolVersion(version) {
        this.protocolVersion = version;
        this.startEventStream();
    }
    startEventStream() {
        if (this.closed || this.eventStream)
            return;
        const controller = new AbortController();
        this.eventStreamAbort = controller;
        this.eventStream = (async () => {
            const response = await fetch(this.server.url, {
                method: "GET",
                headers: { ...(await this.headers()), Accept: "text/event-stream" },
                signal: controller.signal,
            });
            if (response.status === 404 || response.status === 405)
                return;
            if (!response.ok) {
                throw new McpProtocolError(`MCP event stream responded with HTTP ${response.status}`);
            }
            const contentType = response.headers.get("Content-Type") ?? "";
            if (!contentType.includes("text/event-stream")) {
                throw new McpProtocolError("MCP event stream returned an unsupported content type");
            }
            await consumeNotificationStream(response, (method, params) => this.emitNotification(method, params));
            if (!this.closed)
                this.emitNotification("evir/transport_closed");
        })()
            .catch(() => {
            if (!this.closed && !controller.signal.aborted) {
                this.emitNotification("evir/transport_closed");
            }
        })
            .finally(() => {
            if (this.eventStreamAbort === controller) {
                this.eventStreamAbort = undefined;
                this.eventStream = undefined;
            }
        });
    }
    async close() {
        if (this.closed)
            return;
        this.closed = true;
        this.eventStreamAbort?.abort();
        await this.eventStream;
        this.notificationListeners.clear();
        if (this.sessionId) {
            const controller = new AbortController();
            const timeout = globalThis.setTimeout(() => controller.abort(), DEFAULT_MCP_REQUEST_TIMEOUT_MS);
            try {
                await fetch(this.server.url, {
                    method: "DELETE",
                    headers: await this.headers(),
                    signal: controller.signal,
                });
            }
            catch {
                // Session deletion is best effort after local ownership has ended.
            }
            finally {
                globalThis.clearTimeout(timeout);
            }
        }
        this.sessionId = undefined;
    }
}
