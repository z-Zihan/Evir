/**
 * Diagnostics for selftest-real.mjs scenario 4 ("Agent fixes a real bug").
 *
 * When that scenario fails, the run must say WHICH of these happened:
 *   (a) the model did not edit, wrote the same text back, or changed the wrong place;
 *   (b) a write tool reported success but the file on disk did not change (product defect);
 *   (c) an approved write call was rejected or ignored (bad arguments, no match) —
 *       an error the model saw is model behaviour, a "success" that did nothing is (b);
 *   (d) the model changed other files.
 *
 * Inputs come from a local pass-through recorder in front of the real provider: every chat
 * request carries the run's full message list, so the last request of a run holds each tool
 * call's arguments and each tool result. Nothing here ever sees the API key (it travels in the
 * Authorization header, which the recorder forwards and never stores); callers still pass the
 * key to `redact` as a second line of defence.
 */
import { createServer } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const WRITE_TOOLS = new Set(["write_file", "apply_patch", "create_directory", "restore_snapshot"]);

/**
 * Local HTTP server that forwards every request to `upstreamBase` and keeps the parsed
 * `messages` of chat requests in memory. Responses (SSE included) are streamed through as-is.
 *
 * An upstream request lives no longer than its client: when the client goes away (Stop, VS Code
 * closed) the upstream fetch is aborted instead of being drained to the end — a long answer the
 * model keeps generating would otherwise hold a socket open and keep the self-test process alive
 * after its summary. `close()` aborts whatever is still in flight and drops every connection.
 */
export async function startModelRecorder(upstreamBase) {
  const upstream = new URL(`${upstreamBase.replace(/\/+$/, "")}/`);
  const requests = [];
  /** Upstream fetches still in flight. */
  const inflight = new Set();
  const server = createServer((req, res) => {
    const chunks = [];
    const upstreamAbort = new AbortController();
    inflight.add(upstreamAbort);
    res.on("close", () => {
      inflight.delete(upstreamAbort);
      if (!res.writableFinished) upstreamAbort.abort();
    });
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      const body = Buffer.concat(chunks);
      try {
        const parsed = JSON.parse(body.toString("utf8"));
        if (Array.isArray(parsed?.messages))
          requests.push({ at: Date.now(), messages: parsed.messages });
      } catch {
        /* not JSON (or empty): nothing to record */
      }
      try {
        const headers = {};
        for (const [name, value] of Object.entries(req.headers)) {
          if (["host", "content-length", "connection", "accept-encoding"].includes(name)) continue;
          if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(", ") : value;
        }
        const target = new URL((req.url ?? "/").replace(/^\/+/, ""), upstream);
        const response = await fetch(target, {
          method: req.method,
          headers,
          signal: upstreamAbort.signal,
          ...(req.method === "GET" || req.method === "HEAD" ? {} : { body }),
        });
        const out = {};
        response.headers.forEach((value, name) => {
          if (
            !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(
              name,
            )
          )
            out[name] = value;
        });
        res.writeHead(response.status, out);
        if (response.body) for await (const chunk of response.body) res.write(chunk);
        res.end();
      } catch (error) {
        // Aborted because the client left (or the recorder is closing): nobody to answer.
        if (upstreamAbort.signal.aborted || res.destroyed) return;
        if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
        res.end(`selftest recorder: upstream request failed (${String(error).slice(0, 120)})`);
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    upstreamHost: upstream.host,
    requests,
    /** Upstream requests still in flight (0 once every client has gone). */
    inflight: () => inflight.size,
    close: () =>
      new Promise((resolve) => {
        for (const controller of inflight) controller.abort();
        inflight.clear();
        server.close(() => resolve(undefined));
        server.closeAllConnections();
      }),
  };
}

/**
 * Wait for `promise` at most `ms`: `{ timedOut: false, value }` or `{ timedOut: true }`.
 * A rejection counts as settled (`error` is set). The timer never keeps the process alive.
 */
export async function settleWithin(promise, ms) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      Promise.resolve(promise).then(
        (value) => ({ timedOut: false, value }),
        (error) => ({ timedOut: false, error }),
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Exit with `code` once everything already written to stdout/stderr has been flushed. A release
 * gate script must end deterministically; a stray handle must never keep it running.
 */
export async function exitAfterFlush(code, proc = process) {
  const flush = (stream) =>
    new Promise((resolve) => {
      if (!stream || stream.destroyed || !stream.writable) return resolve(undefined);
      stream.write("", () => resolve(undefined));
    });
  await Promise.all([flush(proc.stdout), flush(proc.stderr)]);
  proc.exit(code);
}

const parseArgs = (raw) => {
  if (raw && typeof raw === "object") return raw;
  try {
    return JSON.parse(String(raw ?? ""));
  } catch {
    return { __unparsed: String(raw ?? "") };
  }
};

/**
 * Tool calls of the run(s) recorded from `fromIndex` on: the last request's messages after its
 * last user message, paired with their results (`result` is undefined if no reply was recorded).
 */
export function toolCallsSince(requests, fromIndex) {
  const last = requests.slice(fromIndex).at(-1);
  if (!last) return [];
  const messages = last.messages;
  let start = 0;
  messages.forEach((m, i) => {
    if (m?.role === "user") start = i + 1;
  });
  const results = new Map();
  for (const m of messages.slice(start))
    if (m?.role === "tool" && m.tool_call_id) results.set(m.tool_call_id, String(m.content ?? ""));
  const calls = [];
  for (const m of messages.slice(start)) {
    for (const call of m?.role === "assistant" ? (m.tool_calls ?? []) : []) {
      calls.push({
        name: call?.function?.name ?? "?",
        args: parseArgs(call?.function?.arguments),
        result: results.get(call?.id),
      });
    }
  }
  return calls;
}

const reportsSuccess = (call) =>
  typeof call.result === "string" &&
  /^(patched |wrote \d+ bytes|created directory|file restored)/.test(call.result);

const targetsFile = (call, relPath) => {
  const p = String(call.args?.path ?? call.args?.file_path ?? "").replace(/\\/g, "/");
  return p === relPath || p.endsWith(`/${relPath}`);
};

/** A write that cannot change the file: identical replacement or the original content. */
const isNoOp = (call, before) =>
  (call.name === "apply_patch" && call.args.old_content === call.args.new_content) ||
  (call.name === "write_file" && call.args.content === before);

/**
 * Classify one attempt. `product: true` means the evidence points at Evir, not the model —
 * the caller must not retry that away.
 */
export function classifyFix({ before, after, testOk, calls, relPath, otherChanges = [] }) {
  if (before !== after && testOk) return { ok: true, label: "fixed" };
  const writes = calls.filter((c) => WRITE_TOOLS.has(c.name));
  const onTarget = writes.filter((c) => targetsFile(c, relPath));
  const succeeded = onTarget.filter(reportsSuccess);
  // The LAST successful write decides: a later write of the original text undoes an earlier one.
  if (succeeded.length > 0 && before === after && !isNoOp(succeeded.at(-1), before)) {
    return {
      ok: false,
      product: true,
      label: `(b/c) PRODUCT: ${succeeded.map((c) => c.name).join(", ")} reported success on ${relPath} but the file on disk is unchanged`,
    };
  }
  if (succeeded.length > 0 && before === after)
    return { ok: false, label: "(a) the model's last write was a no-op (same text written back)" };
  if (onTarget.length > 0 && succeeded.length === 0)
    return {
      ok: false,
      label: `(a/c) every write to ${relPath} came back as an error the model saw: ${clip(onTarget[0].result ?? "no result", 160)}`,
    };
  if (writes.length > 0 && onTarget.length === 0)
    return {
      ok: false,
      label: `(d) the model wrote other files only: ${writes.map((c) => c.args?.path ?? c.name).join(", ")}`,
    };
  if (otherChanges.length > 0 && before === after)
    return {
      ok: false,
      label: `(d) other files changed, ${relPath} did not: ${otherChanges.join(", ")}`,
    };
  if (writes.length === 0 && before === after)
    return { ok: false, label: "(a) the model made no write call (answered without editing)" };
  return {
    ok: false,
    label: `(a) ${relPath} changed but the tests still fail (wrong or partial fix)`,
  };
}

export const clip = (text, max) => {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * What an apply_patch call changes: the part of old_content/new_content that differs (common
 * head and tail dropped), plus the sizes — a long shared prefix would otherwise hide the edit.
 */
function patchChange(oldText, newText) {
  if (oldText === newText) return `[IDENTICAL old/new, ${oldText.length} chars]`;
  let head = 0;
  while (head < oldText.length && head < newText.length && oldText[head] === newText[head])
    head += 1;
  let tail = 0;
  while (
    tail < oldText.length - head &&
    tail < newText.length - head &&
    oldText.at(-1 - tail) === newText.at(-1 - tail)
  )
    tail += 1;
  const removed = oldText.slice(head, oldText.length - tail);
  const added = newText.slice(head, newText.length - tail);
  return `old ${oldText.length}→new ${newText.length} chars, at ${head}: -${JSON.stringify(clip(removed, 120))} +${JSON.stringify(clip(added, 120))}`;
}

/** One line per tool call: name, the arguments that matter, and the start of the result. */
export function summarizeCall(call) {
  const a = call.args ?? {};
  let detail;
  if (call.name === "apply_patch")
    detail = `${a.path} ${patchChange(String(a.old_content ?? ""), String(a.new_content ?? ""))}`;
  else if (call.name === "write_file")
    detail = `${a.path} (${String(a.content ?? "").length} chars) ${JSON.stringify(clip(a.content ?? "", 140))}`;
  else if (call.name === "run_command") detail = `${a.program} ${(a.args ?? []).join(" ")}`;
  else detail = JSON.stringify(a).slice(0, 160);
  const result = call.result === undefined ? "(no result recorded)" : clip(call.result, 160);
  return `${call.name} ${detail} → ${result}`;
}

/** Minimal line diff: common head/tail kept as context, the differing middle shown -/+. */
export function lineDiff(before, after, context = 2) {
  if (before === after) return "(no change)";
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail))
    tail += 1;
  const out = [`@@ line ${head + 1} @@`];
  for (const line of a.slice(Math.max(0, head - context), head)) out.push(`  ${line}`);
  for (const line of a.slice(head, a.length - tail)) out.push(`- ${line}`);
  for (const line of b.slice(head, b.length - tail)) out.push(`+ ${line}`);
  for (const line of a.slice(a.length - tail, a.length - tail + context)) out.push(`  ${line}`);
  return out.join("\n");
}

/** path → content for every file under `root` (skips node_modules/.git, files > 256 KB). */
export async function snapshotTree(root) {
  const files = new Map();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        const content = await readFile(full).catch(() => undefined);
        if (content && content.length <= 256 * 1024)
          files.set(path.relative(root, full), content.toString("utf8"));
      }
    }
  };
  await walk(root);
  return files;
}

/** Files added, removed or changed between two snapshots, except `ignore`. */
export function changedFiles(beforeTree, afterTree, ignore) {
  const names = new Set([...beforeTree.keys(), ...afterTree.keys()]);
  return [...names]
    .filter((name) => name !== ignore && beforeTree.get(name) !== afterTree.get(name))
    .map((name) =>
      !beforeTree.has(name) ? `+${name}` : !afterTree.has(name) ? `-${name}` : `~${name}`,
    )
    .sort();
}

/** Replace every occurrence of each secret with [REDACTED]. */
export function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets)
    if (secret && secret.length >= 8) out = out.split(secret).join("[REDACTED]");
  return out;
}
