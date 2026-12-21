/**
 * Child-process execution for the VS Code storage adapter: each command runs in its own process
 * group so Stop/timeout reaches the whole tree, with output capped per stream.
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { CommandResult } from "../../../src/runtime/workspace-storage-port";

const COMMAND_OUTPUT_CAP = 256 * 1024;

/** SIGTERM every tracked child's group, wait 2 s, SIGKILL, then forget them. */
export async function cancelProcesses(active: Set<ChildProcess>): Promise<void> {
  const signal = (kind: NodeJS.Signals) => {
    for (const child of active) {
      try {
        if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, kind);
        else child.kill(kind);
      } catch {
        /* gone */
      }
    }
  };
  signal("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  signal("SIGKILL");
  active.clear();
}

/** Run `program args` in `workdir` (already authorized); the child is tracked in `active` until it closes. */
export function runInProcessGroup(
  active: Set<ChildProcess>,
  workdir: string,
  program: string,
  args: string[],
  timeoutMs: number,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve) => {
    // Own process group so Stop/timeout reaches the whole tree (P0-4).
    const child = spawn(program, args, {
      cwd: workdir,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    active.add(child);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const append = (target: "stdout" | "stderr") => (chunk: Buffer) => {
      const current = target === "stdout" ? stdout : stderr;
      const remaining = COMMAND_OUTPUT_CAP - Buffer.byteLength(current);
      const text = remaining > 0 ? chunk.subarray(0, remaining).toString("utf8") : "";
      if (target === "stdout") stdout += text;
      else stderr += text;
    };
    child.stdout.on("data", append("stdout"));
    child.stderr.on("data", append("stderr"));
    const group = process.platform === "win32" || child.pid === undefined ? undefined : -child.pid;
    const killTree = (kind: NodeJS.Signals) => {
      try {
        if (group === undefined) child.kill(kind);
        else process.kill(group, kind);
      } catch {
        /* already gone */
      }
    };
    let escalate: NodeJS.Timeout | undefined;
    const stop = () => {
      killTree("SIGTERM");
      escalate = setTimeout(() => killTree("SIGKILL"), 2_000);
      escalate.unref();
    };
    const timer = setTimeout(stop, timeoutMs);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr || error.message, exit_code: null, success: false });
    });
    child.once("close", (code) => {
      active.delete(child);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (escalate) clearTimeout(escalate);
      resolve({ stdout, stderr, exit_code: code, success: code === 0 });
    });
  });
}
