/**
 * MCP servers for the extension: the desktop's McpClient + tool definitions, with a Node stdio
 * transport and server configs stored in globalState (Desktop keeps them in its structured
 * storage; here a small JSON document is enough).
 *
 * Lifecycle: servers are started lazily on the first Agent run that needs tools (and on
 * "connect" from the settings UI); they stay up while the extension is active and are stopped on
 * dispose. Every MCP tool is exposed to the runner as an ExtensionTool with risk "execute"
 * (stdio) or "write" (http) so the approval policy applies exactly like local tools.
 */
import * as vscode from "vscode";
import { McpClient, type McpClientSnapshot } from "../../../src/core/mcp/mcp-client";
import { createDefinition } from "../../../src/core/mcp/tool-adapter";
import { HttpMcpTransport } from "../../../src/core/mcp/transports";
import type { McpServerConfig } from "../../../src/core/mcp/types";
import { NodeStdioMcpTransport } from "./node-stdio-mcp-transport";
import type { ExtensionTool } from "./workspace-tools";

const SERVERS_KEY = "evir.mcp.servers";

export interface McpServerEntry {
  id: string;
  name: string;
  transport: "stdio" | "streamable-http";
  /** stdio */
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** http */
  url?: string;
  headers?: Record<string, string>;
  /** Off servers are kept but never started. */
  enabled: boolean;
}

export interface McpServerStatus {
  id: string;
  state: McpClientSnapshot["state"];
  toolCount: number;
  error?: string;
}

function toConfig(entry: McpServerEntry): McpServerConfig {
  if (entry.transport === "stdio") {
    return {
      id: entry.id,
      name: entry.name,
      transport: "stdio",
      enabled: true,
      command: entry.command ?? "",
      args: entry.args ?? [],
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
      env: entry.env ?? {},
      envSecretRefs: {},
    };
  }
  return {
    id: entry.id,
    name: entry.name,
    transport: "streamable-http",
    enabled: true,
    url: entry.url ?? "",
    headerSecretRefs: {},
    ...(entry.headers && Object.keys(entry.headers).length ? { headers: entry.headers } : {}),
  };
}

export class McpManager implements vscode.Disposable {
  private readonly clients = new Map<string, McpClient>();
  private readonly statuses = new Map<string, McpServerStatus>();
  private readonly changeListeners = new Set<() => void>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  list(): McpServerEntry[] {
    const raw = this.context.globalState.get<unknown>(SERVERS_KEY);
    if (!raw || typeof raw !== "object") return [];
    const parsed = raw as { servers?: McpServerEntry[] };
    return Array.isArray(parsed.servers) ? parsed.servers : [];
  }

  async save(entries: McpServerEntry[]): Promise<void> {
    await this.context.globalState.update(SERVERS_KEY, { version: 1, servers: entries });
    // Stop servers that were removed or disabled.
    for (const [id, client] of this.clients) {
      const entry = entries.find((e) => e.id === id);
      if (!entry || !entry.enabled) {
        await client.disconnect();
        this.clients.delete(id);
        this.statuses.delete(id);
      }
    }
    this.emit();
  }

  status(): McpServerStatus[] {
    return this.list().map((entry) => {
      const status = this.statuses.get(entry.id);
      const client = this.clients.get(entry.id);
      const snapshot = client?.getSnapshot();
      if (status) return status;
      return snapshot?.error
        ? {
            id: entry.id,
            state: snapshot.state,
            toolCount: snapshot.tools.length,
            error: snapshot.error,
          }
        : {
            id: entry.id,
            state: snapshot?.state ?? "disconnected",
            toolCount: snapshot?.tools.length ?? 0,
          };
    });
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Start every enabled server that is not up yet; resolve once each has settled. */
  async activateAll(): Promise<void> {
    const entries = this.list().filter((e) => e.enabled);
    await Promise.all(entries.map((entry) => this.activate(entry.id)));
  }

  async activate(id: string): Promise<void> {
    const entry = this.list().find((e) => e.id === id);
    if (!entry) return;
    let client = this.clients.get(id);
    if (!client) {
      client = new McpClient({
        openTransport: (server) =>
          Promise.resolve(
            server.transport === "stdio"
              ? NodeStdioMcpTransport.open(server)
              : new HttpMcpTransport(server),
          ),
      });
      const created = client;
      created.subscribe(() => {
        const snapshot = created.getSnapshot();
        this.statuses.set(
          id,
          snapshot.error
            ? { id, state: snapshot.state, toolCount: snapshot.tools.length, error: snapshot.error }
            : { id, state: snapshot.state, toolCount: snapshot.tools.length },
        );
        this.emit();
      });
      this.clients.set(id, client);
    }
    const active = client;
    const snapshot = active.getSnapshot();
    if (snapshot.state === "ready") return;
    if (snapshot.state === "starting") {
      // Another caller is connecting; wait for it instead of racing a second connect().
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const now = active.getSnapshot().state;
        if (now === "ready" || now === "error") return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return;
    }
    this.statuses.set(id, { id, state: "starting", toolCount: 0 });
    this.emit();
    try {
      await active.connect(toConfig(entry));
      await active.listTools();
    } catch (error) {
      this.statuses.set(id, {
        id,
        state: "error",
        toolCount: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.emit();
  }

  async disconnect(id: string): Promise<void> {
    const client = this.clients.get(id);
    if (client) {
      await client.disconnect();
      this.clients.delete(id);
      this.statuses.delete(id);
    }
    this.emit();
  }

  /** Every tool of every ready server, wrapped for the runner. */
  tools(): ExtensionTool[] {
    const out: ExtensionTool[] = [];
    for (const [id, client] of this.clients) {
      const entry = this.list().find((e) => e.id === id);
      if (!entry) continue;
      const snapshot = client.getSnapshot();
      if (snapshot.state !== "ready") continue;
      const config = toConfig(entry);
      for (const tool of snapshot.tools) {
        const definition = createDefinition(config, tool, client);
        out.push({
          name: definition.name,
          description: definition.description,
          parameters: definition.schema,
          // stdio servers are local processes (execute), http servers are remote calls (write):
          // both always go through the approval policy.
          risk: entry.transport === "stdio" ? "execute" : "write",
          execute: async (raw, signal) => {
            const args = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
            const result = await definition.execute(args, {} as never, signal);
            if (!result.success) throw new Error(result.output || "MCP tool failed");
            return result.output;
          },
        });
      }
    }
    return out;
  }

  async dispose(): Promise<void> {
    // Drop listeners first: disconnecting below publishes "stopping"/"disconnected" (and an
    // in-flight activate() may still settle), and nobody should be notified after dispose.
    this.changeListeners.clear();
    for (const client of this.clients.values()) await client.disconnect().catch(() => undefined);
    this.clients.clear();
    this.statuses.clear();
  }

  private emit(): void {
    for (const listener of this.changeListeners) listener();
  }
}
