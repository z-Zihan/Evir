/**
 * Settings → MCP servers: list, add/edit form (stdio command+args / HTTP url+headers), enable
 * toggle, connect/disconnect, remove. State lives on the host (mcp-manager.ts); the webview posts
 * the whole server list on save and connect/disconnect by id.
 */
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, Field, Input, Select } from "./primitives";
import { Checkbox } from "./primitives";
import { post, type State } from "../main";
import type { Strings } from "../../localization";

type Draft = {
  id: string;
  name: string;
  transport: "stdio" | "streamable-http";
  command: string;
  args: string;
  cwd: string;
  url: string;
  headers: string;
  enabled: boolean;
};

const EMPTY: Draft = {
  id: "",
  name: "",
  transport: "stdio",
  command: "",
  args: "",
  cwd: "",
  url: "",
  headers: "",
  enabled: true,
};

function parseLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseHeaders(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of parseLines(text)) {
    const colon = line.indexOf(":");
    if (colon > 0) out[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return Object.keys(out).length ? out : undefined;
}

export function McpSettings({ state, labels }: { state: State; labels: Strings }) {
  const servers = state.mcpServers ?? [];
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // Dismiss the form error once the user edits the form.
  useEffect(() => setFormError(null), [draft]);

  const save = (next: typeof servers) => {
    post({
      type: "mcp-save",
      servers: next.map((s) => ({
        id: s.id,
        name: s.name,
        transport: s.transport,
        command: s.command,
        args: s.args,
        cwd: s.cwd,
        env: s.env,
        url: s.url,
        headers: s.headers,
        enabled: s.enabled,
      })),
    });
  };

  const submit = () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      setFormError(labels.mcpErrName);
      return;
    }
    if (draft.transport === "stdio" && !draft.command.trim()) {
      setFormError(labels.mcpErrCommand);
      return;
    }
    if (draft.transport === "streamable-http" && !/^https?:\/\//.test(draft.url.trim())) {
      setFormError(labels.mcpErrUrl);
      return;
    }
    const id = draft.id || `mcp-${Math.random().toString(36).slice(2, 10)}`;
    const entry = {
      id,
      name: draft.name.trim(),
      transport: draft.transport,
      command: draft.transport === "stdio" ? draft.command.trim() : undefined,
      args: draft.transport === "stdio" ? parseLines(draft.args) : undefined,
      cwd: draft.transport === "stdio" && draft.cwd.trim() ? draft.cwd.trim() : undefined,
      url: draft.transport === "streamable-http" ? draft.url.trim() : undefined,
      headers: draft.transport === "streamable-http" ? parseHeaders(draft.headers) : undefined,
      enabled: draft.enabled,
    };
    const others = servers.filter((s) => s.id !== id);
    save([...others, entry]);
    setDraft(null);
    post({ type: "mcp-connect", id });
  };

  const statusOf = (id: string) => state.mcpStatus?.find((s) => s.id === id);

  return (
    <div id="mcp-panel" className="grid gap-3 p-4">
      <p className="text-[11.5px] leading-relaxed text-muted">{labels.mcpIntro}</p>

      {servers.length > 0 && (
        <ul id="mcp-list" className="grid gap-1.5">
          {servers.map((server) => {
            const status = statusOf(server.id);
            return (
              <li
                key={server.id}
                className="flex items-center gap-3 rounded-lg border border-border bg-surface px-2.5 py-2"
              >
                <Checkbox
                  aria-label={labels.mcpEnabled}
                  checked={server.enabled}
                  onCheckedChange={(checked) =>
                    save(
                      servers.map((s) =>
                        s.id === server.id ? { ...s, enabled: Boolean(checked) } : s,
                      ),
                    )
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-[12.5px] font-medium">
                    <span className="truncate">{server.name}</span>
                    <Badge variant="secondary">{server.transport}</Badge>
                    {status && status.state === "ready" && (
                      <Badge variant="outline">
                        {status.toolCount} {labels.mcpTools}
                      </Badge>
                    )}
                    {status && status.state === "error" && (
                      <Badge variant="danger">{labels.mcpError}</Badge>
                    )}
                    {status && status.state === "starting" && (
                      <Badge variant="outline">{labels.mcpStarting}</Badge>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted">
                    {server.transport === "stdio"
                      ? [server.command, ...(server.args ?? [])].join(" ")
                      : server.url}
                  </div>
                  {status?.error && (
                    <div className="mt-0.5 line-clamp-2 text-[11px] text-danger">
                      {status.error}
                    </div>
                  )}
                </div>
                {server.enabled &&
                  (status?.state === "ready" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-muted"
                      onClick={() => post({ type: "mcp-disconnect", id: server.id })}
                    >
                      {labels.mcpDisconnect}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-muted"
                      onClick={() => post({ type: "mcp-connect", id: server.id })}
                    >
                      {labels.mcpConnect}
                    </Button>
                  ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted"
                  onClick={() =>
                    setDraft({
                      id: server.id,
                      name: server.name,
                      transport: server.transport,
                      command: server.command ?? "",
                      args: (server.args ?? []).join("\n"),
                      cwd: server.cwd ?? "",
                      url: server.url ?? "",
                      headers: Object.entries(server.headers ?? {})
                        .map(([k, v]) => `${k}: ${v}`)
                        .join("\n"),
                      enabled: server.enabled,
                    })
                  }
                >
                  {labels.edit}
                </Button>
                <Button
                  type="button"
                  variant="ghost-destructive"
                  size="sm"
                  onClick={() => {
                    post({ type: "mcp-disconnect", id: server.id });
                    save(servers.filter((s) => s.id !== server.id));
                  }}
                >
                  {labels.delete}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {draft ? (
        <div id="mcp-form" className="grid gap-2.5 rounded-lg border border-border p-3">
          <div className="grid grid-cols-2 gap-2.5">
            <Field caption={labels.mcpName} htmlFor="mcp-name">
              <Input
                id="mcp-name"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </Field>
            <Field caption={labels.mcpTransport} htmlFor="mcp-transport">
              <Select
                id="mcp-transport"
                value={draft.transport}
                onChange={(e) =>
                  setDraft({ ...draft, transport: e.target.value as Draft["transport"] })
                }
              >
                <option value="stdio">stdio (local command)</option>
                <option value="streamable-http">streamable-http (URL)</option>
              </Select>
            </Field>
          </div>
          {draft.transport === "stdio" ? (
            <>
              <Field caption={labels.mcpCommand} htmlFor="mcp-command">
                <Input
                  id="mcp-command"
                  placeholder="npx"
                  value={draft.command}
                  onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                />
              </Field>
              <Field caption={labels.mcpArgs} htmlFor="mcp-args">
                <Input
                  id="mcp-args"
                  placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/tmp"}
                  value={draft.args}
                  onChange={(e) => setDraft({ ...draft, args: e.target.value })}
                />
              </Field>
            </>
          ) : (
            <>
              <Field caption={labels.mcpUrl} htmlFor="mcp-url">
                <Input
                  id="mcp-url"
                  placeholder="https://mcp.example.com/mcp"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                />
              </Field>
              <Field caption={labels.mcpHeaders} htmlFor="mcp-headers">
                <Input
                  id="mcp-headers"
                  placeholder={"Authorization: Bearer …"}
                  value={draft.headers}
                  onChange={(e) => setDraft({ ...draft, headers: e.target.value })}
                />
              </Field>
            </>
          )}
          {formError && (
            <p id="mcp-form-error" className="text-[11.5px] text-danger">
              {formError}
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted"
              onClick={() => setDraft(null)}
            >
              {labels.cancel}
            </Button>
            <Button type="button" variant="primary" size="sm" onClick={submit}>
              {labels.save}
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setDraft({ ...EMPTY })}
          >
            {labels.mcpAdd}
          </Button>
        </div>
      )}
    </div>
  );
}
