import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
let workspaceDir = "";
vi.mock("vscode", () => ({
    Uri: {
        file: (p) => ({ fsPath: p, scheme: "file", toString: () => `file://${p}` }),
    },
    workspace: {
        workspaceFolders: [],
        getWorkspaceFolder: () => undefined,
        fs: {},
    },
    window: {},
}));
const { WorkspaceTools } = await import("../src/workspace-tools");
function alive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
describe("run_command process tree (P0-4)", () => {
    beforeEach(async () => {
        workspaceDir = await mkdtemp(path.join(tmpdir(), "evir-tree-"));
        const vscode = await import("vscode");
        vscode.workspace.workspaceFolders = [{ uri: vscode.Uri.file(workspaceDir), name: "tree", index: 0 }];
    });
    afterEach(async () => {
        await rm(workspaceDir, { recursive: true, force: true });
    });
    it("Stop kills the grandchildren a command spawned, not only the direct child", async () => {
        await writeFile(path.join(workspaceDir, "child.sh"), 
        // The grandchild ignores SIGTERM on purpose: only the SIGKILL escalation can end it.
        'trap "" TERM\nsleep 30 &\necho $! > grandchild.pid\nwait\n');
        await writeFile(path.join(workspaceDir, "parent.sh"), "bash child.sh\n");
        const tools = new WorkspaceTools({ record: () => Promise.resolve() });
        const tool = tools.list().find((candidate) => candidate.name === "run_command");
        if (!tool)
            throw new Error("run_command missing");
        const controller = new AbortController();
        const run = tool.execute({ workspaceFolder: "tree", program: "bash", args: ["parent.sh"], timeoutMs: 60_000 }, controller.signal);
        const pidFile = path.join(workspaceDir, "grandchild.pid");
        const startDeadline = Date.now() + 10_000;
        while (Date.now() < startDeadline) {
            const content = await readFile(pidFile, "utf8").catch(() => "");
            if (content.trim())
                break;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const grandchildPid = Number((await readFile(pidFile, "utf8").catch(() => "")).trim());
        expect(Number.isFinite(grandchildPid)).toBe(true);
        expect(alive(grandchildPid)).toBe(true);
        controller.abort();
        await expect(run).rejects.toThrow(/stopped by user/i);
        const killDeadline = Date.now() + 6_000;
        while (alive(grandchildPid) && Date.now() < killDeadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(alive(grandchildPid)).toBe(false);
    }, 20_000);
});
