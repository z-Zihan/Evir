/**
 * MCP over stdio for the extension host (Node), implementing the shared `McpTransport` contract
 * the desktop's Tauri transport fulfils. JSON-RPC 2.0 messages, newline-delimited, over the
 * child's stdin/stdout — the MCP stdio transport spec. Notifications from the server are fanned
 * out to listeners; stderr is kept for diagnostics.
 *
 * The child is spawned in its own process group so disconnect() reaches the whole tree.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { McpTransport } from "../../../src/core/mcp/transports";
import type { McpRequestOptions } from "../../../src/core/mcp/transports";
import type { StdioMcpServer } from "../../../src/core/mcp/types";
import { MCP_STDIO_NOTIFICATION_EVENT } from "../../../src/core/mcp/events";

type Listener = (method: string, params?: Record<string, unknown>) => void;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class NodeStdioMcpTransport implements McpTransport {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<Listener>();
  private buffer = "";
  private closed = false;
  private stderrTail = "";

  private constructor(
    private readonly server: StdioMcpServer,
    private readonly child: ChildProcess,
    readonly pid: number,
    private readonly stdin: NodeJS.WritableStream,
    stdout: NodeJS.ReadableStream,
    stderr: NodeJS.ReadableStream,
  ) {
    stdout.on("data", (chunk: string) => this.onData(chunk));
    stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.once("exit", (code, signal) => this.onExit(code, signal));
  }

  static open(server: StdioMcpServer): NodeStdioMcpTransport {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...process.env, ...(server.env ?? {}) })) {
      if (typeof value === "string") env[key] = value;
    }
    const child = spawn(server.command, server.args ?? [], {
      cwd: server.cwd || undefined,
      env,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (child.pid === undefined || !child.stdin || !child.stdout || !child.stderr) {
      child.kill("SIGKILL");
      throw new Error(`Could not start ${server.command}`);
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    return new NodeStdioMcpTransport(
      server,
      child,
      child.pid,
      child.stdin,
      child.stdout,
      child.stderr,
    );
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        continue; // not JSON (a banner on stdout, for instance)
      }
      this.onMessage(message);
    }
  }

  private onMessage(message: unknown): void {
    if (!message || typeof message !== "object") return;
    const record = message as {
      id?: unknown;
      result?: unknown;
      error?: unknown;
      method?: unknown;
      params?: unknown;
    };
    if (record.id !== undefined && ("result" in record || "error" in record)) {
      const id = typeof record.id === "number" ? record.id : Number(record.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if ("error" in record && record.error) {
        const error = record.error as { message?: string; code?: number };
        pending.reject(new Error(error.message ?? `MCP error ${error.code ?? ""}`.trim()));
      } else {
        pending.resolve(record.result);
      }
      return;
    }
    if (typeof record.method === "string") {
      for (const listener of this.listeners)
        listener(record.method, record.params as Record<string, unknown> | undefined);
    }
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.closed = true;
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(
        new Error(
          `MCP server exited (${signal ?? code ?? "?"})${this.stderrTail ? `: ${this.stderrTail.trim().split("\n").at(-1)}` : ""}`,
        ),
      );
    }
    for (const listener of this.listeners)
      listener(MCP_STDIO_NOTIFICATION_EVENT, { serverId: this.server.id, exited: true });
  }

  async request(
    method: string,
    params: Record<string, unknown> = {},
    options: McpRequestOptions = {},
  ): Promise<unknown> {
    if (this.closed) throw new Error("MCP server is not running");
    const id = this.nextId++;
    const message = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, options.timeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      options.signal?.addEventListener(
        "abort",
        () => {
          const pending = this.pending.get(id);
          if (pending) {
            this.pending.delete(id);
            clearTimeout(pending.timer);
            pending.reject(new Error("MCP request cancelled"));
          }
        },
        { once: true },
      );
      this.stdin.write(message, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error(`MCP write failed: ${error.message}`));
        }
      });
    });
  }

  async notify(method: string, params: Record<string, unknown> = {}): Promise<void> {
    if (this.closed || !this.stdin.writable) return;
    await new Promise<void>((resolve) =>
      this.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n", () => resolve()),
    );
  }

  onNotification(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setProtocolVersion(): void {
    // The version is sent per request by the client; nothing to store here.
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const kill = (kind: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && this.child.pid !== undefined)
          process.kill(-this.child.pid, kind);
        else this.child.kill(kind);
      } catch {
        /* gone */
      }
    };
    try {
      this.stdin.end();
    } catch {
      /* ignore */
    }
    kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    kill("SIGKILL");
  }
}
