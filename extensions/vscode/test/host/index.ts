import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { createSharedToolRuntime } from "../../src/shared-tools";

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension("zZihan.evir");
  assert.ok(extension, "The Evir extension should be discoverable by its manifest ID");
  await extension.activate();
  assert.equal(extension.isActive, true, "The Evir extension should activate successfully");

  const commands = await vscode.commands.getCommands(true);
  for (const command of [
    "evir.open",
    "evir.configureProvider",
    "evir.newConversation",
    "evir.stop",
    "evir.showLastDiff",
    "evir.revertLastChange",
  ]) {
    assert.ok(commands.includes(command), `Expected registered command: ${command}`);
  }

  await vscode.commands.executeCommand("evir.newConversation");
  await vscode.commands.executeCommand("evir.open");

  await sharedWriteToolsReachDisk();
}

/**
 * The agent's write tools must change the file ON DISK (what `npm test`, git and the user's
 * other tools read), not only VS Code's in-memory document. A mocked `vscode.workspace` cannot
 * show this, so it is checked in the real extension host: apply_patch / write_file through the
 * shared tool runtime, then the bytes are read back with node:fs.
 */
async function sharedWriteToolsReachDisk(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, "The host test needs a workspace folder");
  const dir = path.join(folder.uri.fsPath, "write-tools");
  await fs.mkdir(dir, { recursive: true });
  const shared = createSharedToolRuntime({
    permission: "ask-each",
    snapshotsRoot: vscode.Uri.file(path.join(dir, ".snapshots")),
    runId: `host-${Date.now()}`,
  });
  const tool = (name: string) => {
    const found = shared.tools.find((candidate) => candidate.name === name);
    assert.ok(found, `shared tool ${name} is registered`);
    return found;
  };
  const signal = new AbortController().signal;
  const source = "export function total(items) {\n  return items.length;\n}\n";
  const fixed =
    "export function total(items) {\n  return items.reduce((s, i) => s + i.qty, 0);\n}\n";

  // 1. apply_patch on a file that is not open in any editor.
  const closed = path.join(dir, "closed.js");
  await fs.writeFile(closed, source);
  const patchOut = await tool("apply_patch").execute(
    {
      path: closed,
      old_content: "return items.length;",
      new_content: "return items.reduce((s, i) => s + i.qty, 0);",
    },
    signal,
  );
  assert.match(patchOut, /^patched /, `apply_patch reports success: ${patchOut}`);
  assert.equal(await fs.readFile(closed, "utf8"), fixed, "apply_patch changed the file on disk");

  // 2. apply_patch on a file open (clean) in an editor: disk changes and the editor follows.
  const open = path.join(dir, "open.js");
  await fs.writeFile(open, source);
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(open));
  await vscode.window.showTextDocument(document);
  await tool("apply_patch").execute(
    {
      path: open,
      old_content: "return items.length;",
      new_content: "return items.reduce((s, i) => s + i.qty, 0);",
    },
    signal,
  );
  assert.equal(await fs.readFile(open, "utf8"), fixed, "apply_patch on an open file reached disk");

  // 3. CRLF file: old_content with \n does not match → a reported failure, never a silent success.
  const crlf = path.join(dir, "crlf.js");
  await fs.writeFile(crlf, source.replace(/\n/g, "\r\n"));
  const crlfOut = await tool("apply_patch")
    .execute(
      {
        path: crlf,
        old_content: "{\n  return items.length;",
        new_content: "{\n  return 0;",
      },
      signal,
    )
    .catch((error: unknown) => String(error));
  assert.doesNotMatch(crlfOut, /^patched /, `CRLF mismatch is not reported as patched: ${crlfOut}`);
  assert.equal(
    await fs.readFile(crlf, "utf8"),
    source.replace(/\n/g, "\r\n"),
    "CRLF file untouched",
  );

  // 4. write_file replaces the content on disk.
  const written = path.join(dir, "written.js");
  await fs.writeFile(written, source);
  await tool("write_file").execute({ path: written, content: fixed }, signal);
  assert.equal(await fs.readFile(written, "utf8"), fixed, "write_file changed the file on disk");

  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
}
