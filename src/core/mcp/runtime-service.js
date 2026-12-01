import { McpClient } from "./mcp-client";
import { parseMcpServerConfig } from "./mcp-repository";
import { McpToolPublisher } from "./tool-adapter";
const RECONNECT_INITIAL_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 30_000;
const RECONNECT_MAX_ATTEMPTS = 5;
function componentId(serverId) {
    const safe = serverId
        .toLowerCase()
        .replace(/[^a-z0-9.-]/g, "-")
        .replace(/^-+|-+$/g, "");
    let hash = 0;
    for (const char of serverId)
        hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    return `mcp.server.${safe || "server"}.${hash.toString(16)}`;
}
function asSnapshot(serverId, snapshot) {
    return { serverId, ...snapshot };
}
export class McpRuntimeService {
    componentRuntime;
    createClient;
    repository;
    definitions = new Set();
    configuration;
    servers = new Map();
    snapshots = new Map();
    listeners = new Set();
    desired = new Map();
    reconnects = new Map();
    constructor(componentRuntime, initialConfiguration = {}, createClient = () => new McpClient(), repository) {
        this.componentRuntime = componentRuntime;
        this.createClient = createClient;
        this.repository = repository;
        this.configuration = { ...initialConfiguration };
    }
    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }
    async listResources(serverId) {
        const runtime = this.servers.get(serverId);
        if (!runtime)
            throw new Error(`MCP server not active: ${serverId}`);
        return runtime.client.listResources();
    }
    async readResourceText(serverId, uri) {
        const runtime = this.servers.get(serverId);
        if (!runtime)
            throw new Error(`MCP server not active: ${serverId}`);
        return runtime.client.readResourceText(uri);
    }
    getSnapshot(serverId) {
        return this.snapshots.get(serverId);
    }
    publish(serverId, snapshot) {
        const previous = this.snapshots.get(serverId);
        const value = asSnapshot(serverId, {
            ...snapshot,
            ...(snapshot.lastReadyAt === undefined && previous?.lastReadyAt !== undefined
                ? { lastReadyAt: previous.lastReadyAt }
                : {}),
        });
        this.snapshots.set(serverId, value);
        for (const listener of this.listeners)
            listener(value);
    }
    definition(server) {
        const id = componentId(server.id);
        return {
            manifest: {
                id,
                version: "1.0.0",
                kind: "infrastructure",
                targets: ["desktop"],
                provides: [`mcp-server:${server.id}`],
                requires: ["capability:localMcp"],
                defaultEnabled: false,
                trust: "builtin",
            },
            parseConfig: () => server,
            activate: (context, config) => this.activateServer(context, config),
        };
    }
    activateServer(context, server) {
        const client = this.createClient();
        const publisher = new McpToolPublisher(context, server, client);
        const unsubscribe = client.subscribe((snapshot) => {
            this.publish(server.id, snapshot);
            if (snapshot.state === "ready") {
                void publisher.replace(snapshot.tools).catch((error) => {
                    this.publish(server.id, {
                        ...snapshot,
                        state: "error",
                        tools: [],
                        error: error instanceof Error ? error.message : "MCP tool registration failed",
                    });
                });
            }
            else if (snapshot.state === "error" || snapshot.state === "disconnected") {
                void publisher.clear();
                if (snapshot.state === "error")
                    this.scheduleReconnect(server);
            }
        });
        const ready = client.connect(server).then(() => publisher.waitForIdle());
        this.servers.set(server.id, { server, client, publisher, ready, unsubscribe });
        return () => {
            unsubscribe();
            this.servers.delete(server.id);
            void publisher.clear();
            void client.disconnect();
        };
    }
    async enable(server) {
        const validated = parseMcpServerConfig(server);
        const current = this.servers.get(validated.id);
        const currentState = this.snapshots.get(validated.id)?.state;
        if (current &&
            JSON.stringify(current.server) === JSON.stringify(validated) &&
            currentState !== "error" &&
            currentState !== "disconnected") {
            await current.ready;
            const snapshot = this.snapshots.get(validated.id);
            if (snapshot)
                return snapshot;
        }
        if (current)
            await this.deactivate(validated.id);
        this.desired.set(validated.id, validated);
        this.clearReconnect(validated.id);
        return this.activate(validated);
    }
    async test(server) {
        const validated = parseMcpServerConfig(server);
        const active = this.snapshots.get(validated.id);
        if (active?.state === "ready")
            return active;
        const client = this.createClient();
        try {
            await client.connect(validated);
            return asSnapshot(validated.id, client.getSnapshot());
        }
        finally {
            await client.disconnect();
        }
    }
    async activate(server) {
        const id = componentId(server.id);
        const definition = this.definition(server);
        if (this.definitions.has(id))
            this.componentRuntime.replace(definition);
        else {
            this.componentRuntime.register(definition);
            this.definitions.add(id);
        }
        this.configuration[id] = { enabled: true, config: server };
        this.componentRuntime.reconcile(this.configuration);
        const runtime = this.servers.get(server.id);
        if (!runtime)
            throw new Error(`MCP component did not activate: ${server.id}`);
        await runtime.ready;
        const snapshot = this.snapshots.get(server.id);
        if (!snapshot)
            throw new Error(`MCP server produced no runtime state: ${server.id}`);
        return snapshot;
    }
    async disable(serverId) {
        this.desired.delete(serverId);
        this.clearReconnect(serverId);
        await this.deactivate(serverId);
    }
    async deactivate(serverId) {
        const id = componentId(serverId);
        const runtime = this.servers.get(serverId);
        if (runtime) {
            await runtime.client.disconnect();
            await runtime.publisher.clear();
        }
        this.configuration[id] = { enabled: false };
        this.componentRuntime.reconcile(this.configuration);
    }
    async restart(server) {
        const validated = parseMcpServerConfig(server);
        await this.disable(validated.id);
        return this.enable(validated);
    }
    async activatePersisted() {
        if (!this.repository)
            return;
        const servers = await this.repository.listEnabled();
        await Promise.allSettled(servers.map((server) => {
            const state = this.snapshots.get(server.id)?.state;
            return state === "ready" || state === "starting" || state === "initializing"
                ? Promise.resolve()
                : this.enable(server);
        }));
    }
    scheduleReconnect(server) {
        if (!this.desired.has(server.id))
            return;
        const previous = this.reconnects.get(server.id);
        if (previous?.timer || (previous?.attempt ?? 0) >= RECONNECT_MAX_ATTEMPTS)
            return;
        const attempt = (previous?.attempt ?? 0) + 1;
        const delay = Math.min(RECONNECT_INITIAL_DELAY_MS * 2 ** (attempt - 1), RECONNECT_MAX_DELAY_MS);
        const current = this.snapshots.get(server.id);
        if (current)
            this.publish(server.id, { ...current, state: "reconnecting", tools: [] });
        const timer = globalThis.setTimeout(() => {
            this.reconnects.set(server.id, { attempt });
            void this.reconnect(server);
        }, delay);
        this.reconnects.set(server.id, { attempt, timer });
    }
    async reconnect(server) {
        if (!this.desired.has(server.id))
            return;
        try {
            await this.deactivate(server.id);
            await this.activate(server);
            this.clearReconnect(server.id);
        }
        catch {
            this.scheduleReconnect(server);
        }
    }
    clearReconnect(serverId) {
        const reconnect = this.reconnects.get(serverId);
        if (reconnect?.timer)
            globalThis.clearTimeout(reconnect.timer);
        this.reconnects.delete(serverId);
    }
    async dispose() {
        for (const serverId of this.reconnects.keys())
            this.clearReconnect(serverId);
        this.desired.clear();
        await Promise.all([...this.servers.keys()].map((serverId) => this.deactivate(serverId)));
        for (const id of this.definitions)
            this.configuration[id] = { enabled: false };
        this.componentRuntime.reconcile(this.configuration);
        this.snapshots.clear();
    }
}
