export type McpTransport = "stdio" | "streamable-http";

export interface McpServerBase {
  id: string;
  name: string;
  transport: McpTransport;
  enabled: boolean;
}

export interface StdioMcpServer extends McpServerBase {
  transport: "stdio";
  command: string;
  args: string[];
  cwd?: string | undefined;
  envSecretRefs: Record<string, string>;
  /** Plain environment variables (merged under secret refs). */
  env?: Record<string, string> | undefined;
}

export interface HttpMcpServer extends McpServerBase {
  transport: "streamable-http";
  url: string;
  headerSecretRefs: Record<string, string>;
  /** Static extra headers (merged after secret refs). */
  headers?: Record<string, string> | undefined;
}

export type McpServerConfig = StdioMcpServer | HttpMcpServer;

export interface McpTool {
  name: string;
  description?: string | undefined;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown> | undefined;
}
