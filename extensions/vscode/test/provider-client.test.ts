import { type AddressInfo, createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderClient } from "../src/provider-client";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function sseServer(chunks: string[]): Promise<string> {
  const server = createServer((socket) => {
    socket.once("data", () => {
      socket.write(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
      );
      for (const chunk of chunks) socket.write(`data: ${chunk}\n\n`);
      socket.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/v1`;
}

describe("ProviderClient", () => {
  it("reuses the Evir provider adapter for real incremental SSE", async () => {
    const baseUrl = await sseServer([
      JSON.stringify({ id: "r1", choices: [{ delta: { content: "Hel" } }] }),
      JSON.stringify({ id: "r1", choices: [{ delta: { content: "lo" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]);
    const deltas: string[] = [];
    const result = await new ProviderClient().stream(
      {
        protocolId: "openai-compatible-chat",
        baseUrl,
        modelId: "test-model",
      },
      "test-key",
      [{ role: "user", content: "Hi" }],
      undefined,
      new AbortController().signal,
      (content) => deltas.push(content),
    );

    expect(result).toMatchObject({ content: "Hello", completed: true, stopped: false });
    expect(deltas).toEqual(["Hel", "Hello"]);
  });
});

describe("ProviderClient idle timeout", () => {
  it("aborts a provider that accepts the connection but never answers", async () => {
    // A server that swallows the request and never writes a byte (keep the socket so close() works).
    const sockets = new Set<import("node:net").Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const client = new ProviderClient(200);
    const started = Date.now();
    const turn = await client.stream(
      {
        protocolId: "openai-chat-completions",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "m",
      },
      "key",
      [{ role: "user", content: "hi" }],
      undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(turn.completed).toBe(false);
    expect(turn.error).toMatch(/idle timeout|stopped responding/i);
    for (const socket of sockets) socket.destroy();
  });

  it("keeps a slow-but-alive stream going (timer resets on every event)", async () => {
    const server = createServer((socket) => {
      socket.once("data", () => {
        socket.write(
          "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        );
        // Three deltas, each 100 ms apart — longer than any single gap, well under the idle window.
        const chunks = [
          'data: {"choices":[{"delta":{"content":"a"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"b"}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ];
        let index = 0;
        const tick = () => {
          const chunk = chunks[index++];
          if (chunk === undefined) return void socket.end();
          socket.write(chunk);
          setTimeout(tick, 100);
        };
        tick();
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const client = new ProviderClient(250);
    const turn = await client.stream(
      {
        protocolId: "openai-chat-completions",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        modelId: "m",
      },
      "key",
      [{ role: "user", content: "hi" }],
      undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(turn.error).toBeUndefined();
    expect(turn.content).toBe("ab");
  });
});

describe("ProviderClient usage", () => {
  it("returns the provider-reported usage of the call", async () => {
    const baseUrl = await sseServer([
      JSON.stringify({ id: "r1", choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }),
      JSON.stringify({
        id: "r1",
        choices: [],
        usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
      }),
      "[DONE]",
    ]);
    const result = await new ProviderClient().stream(
      { protocolId: "openai-compatible-chat", baseUrl, modelId: "test-model" },
      "test-key",
      [{ role: "user", content: "Hi" }],
      undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(result.usage).toMatchObject({ inputTokens: 11, outputTokens: 2, totalTokens: 13 });
  });

  it("leaves usage absent when the provider sent none", async () => {
    const baseUrl = await sseServer([
      JSON.stringify({ id: "r1", choices: [{ delta: { content: "Hi" }, finish_reason: "stop" }] }),
      "[DONE]",
    ]);
    const result = await new ProviderClient().stream(
      { protocolId: "openai-compatible-chat", baseUrl, modelId: "test-model" },
      "test-key",
      [{ role: "user", content: "Hi" }],
      undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(result.usage).toBeUndefined();
  });
});

describe("ProviderClient per-profile idle timeout", () => {
  async function silentServer(): Promise<{ baseUrl: string; destroy: () => void }> {
    const sockets = new Set<import("node:net").Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      destroy: () => {
        for (const socket of sockets) socket.destroy();
      },
    };
  }

  async function slowServer(gapMs: number): Promise<string> {
    const server = createServer((socket) => {
      socket.once("data", () => {
        socket.write(
          "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        );
        const chunks = [
          'data: {"choices":[{"delta":{"content":"a"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"b"}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        ];
        let index = 0;
        const tick = () => {
          const chunk = chunks[index++];
          if (chunk === undefined) return void socket.end();
          socket.write(chunk);
          setTimeout(tick, gapMs);
        };
        // Cold start: the first byte comes only after one gap, like a local model loading.
        setTimeout(tick, gapMs);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/v1`;
  }

  it("uses the profile's idleTimeoutSeconds instead of the 30 s default", async () => {
    const silent = await silentServer();
    const started = Date.now();
    // Default constructor = 30 s; only the profile's 0.2 s can end this within the test window.
    const turn = await new ProviderClient().stream(
      {
        protocolId: "openai-chat-completions",
        baseUrl: silent.baseUrl,
        modelId: "m",
        idleTimeoutSeconds: 0.2,
      },
      "key",
      [{ role: "user", content: "hi" }],
      undefined,
      new AbortController().signal,
      () => undefined,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(turn.completed).toBe(false);
    expect(turn.stopped).toBe(false);
    expect(turn.error).toBe("Provider stopped responding (idle timeout).");
    silent.destroy();
  });

  it("a larger profile value keeps a slow cold-starting stream alive", async () => {
    const baseUrl = await slowServer(150);
    const config = { protocolId: "openai-chat-completions" as const, baseUrl, modelId: "m" };
    const run = (extra: { idleTimeoutSeconds?: number }) =>
      new ProviderClient(80).stream(
        { ...config, ...extra },
        "key",
        [{ role: "user", content: "hi" }],
        undefined,
        new AbortController().signal,
        () => undefined,
      );
    // Without the field the (injected) default applies and the 150 ms gap trips it…
    const fallback = await run({});
    expect(fallback.error).toBe("Provider stopped responding (idle timeout).");
    // …with the profile's 0.6 s the same stream completes.
    const turn = await run({ idleTimeoutSeconds: 0.6 });
    expect(turn.error).toBeUndefined();
    expect(turn.content).toBe("ab");
    expect(turn.completed).toBe(true);
  });
});
