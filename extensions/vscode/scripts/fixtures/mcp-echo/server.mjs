// Minimal MCP stdio server for tests: JSON-RPC 2.0 over newline-delimited stdio.
// Tools: echo(text) → text; add(a, b) → a + b. No dependencies.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
const tools = [
  {
    name: "echo",
    description: "Echo the given text back.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  },
  {
    name: "add",
    description: "Add two numbers.",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  },
];

createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "mcp-echo", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "notifications/initialized") return;
  if (method === "tools/list") {
    send({ jsonrpc: "2.0", id, result: { tools } });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    const a = params?.arguments ?? {};
    if (name === "echo") {
      send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: String(a.text) }], isError: false },
      });
      return;
    }
    if (name === "add") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: String(Number(a.a) + Number(a.b)) }],
          isError: false,
        },
      });
      return;
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool ${name}` } });
    return;
  }
  if (id !== undefined)
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } });
});
