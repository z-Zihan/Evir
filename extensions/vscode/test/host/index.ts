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
  await dirtyEditorBlocksWrites(dir, tool, signal, source);
}

type ToolLookup = (name: string) => {
  execute(args: unknown, signal: AbortSignal): Promise<string>;
};

/**
 * A file open with UNSAVED changes must not be written behind the editor's back. Observed in this
 * host before the fix: the tool said "patched"/"wrote", the disk changed, the dirty document kept
 * the user's text (diverged), and `document.save()` then failed with "File Modified Since".
 * Now: the tool reports an error, disk and document are untouched; after the user saves, the
 * retry succeeds and the editor follows the disk. The dirty file sits in a NON-active tab.
 */
async function dirtyEditorBlocksWrites(
  dir: string,
  tool: ToolLookup,
  signal: AbortSignal,
  source: string,
): Promise<void> {
  for (const name of ["apply_patch", "write_file"]) {
    const file = path.join(dir, `dirty-${name}.js`);
    await fs.writeFile(file, source);
    const uri = vscode.Uri.file(file);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const edit = new vscode.WorkspaceEdit();
    edit.insert(uri, new vscode.Position(0, 0), "// user edit\n");
    assert.ok(await vscode.workspace.applyEdit(edit), "user edit applied");
    const userText = `// user edit\n${source}`;
    assert.equal(document.isDirty, true, "document is dirty before the tool call");
    // Another file becomes the active editor: the dirty one is only in a background tab.
    const other = path.join(dir, `active-${name}.js`);
    await fs.writeFile(other, "// active\n");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(other), {
      preview: false,
    });
    assert.notEqual(vscode.window.activeTextEditor?.document.uri.fsPath, file);

    const args =
      name === "apply_patch"
        ? { path: file, old_content: "return items.length;", new_content: "return 42;" }
        : { path: file, content: "// written by agent\n" };
    const refused = await tool(name)
      .execute(args, signal)
      .catch((error: unknown) => String(error));
    assert.match(refused, /has unsaved changes in the editor\. Save or revert them, then retry\./);
    assert.equal(await fs.readFile(file, "utf8"), source, `${name}: disk untouched while dirty`);
    assert.equal(document.isDirty, true, `${name}: document still dirty`);
    assert.equal(document.getText(), userText, `${name}: user's unsaved text kept`);

    assert.equal(await document.save(), true, "user saves");
    const ok = await tool(name).execute(args, signal);
    assert.match(ok, name === "apply_patch" ? /^patched / : /^wrote \d+ bytes/);
    const expected =
      name === "apply_patch"
        ? userText.replace("return items.length;", "return 42;")
        : args.content;
    assert.equal(await fs.readFile(file, "utf8"), expected, `${name}: retry reached disk`);
    for (let i = 0; i < 40 && document.getText() !== expected; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(document.getText(), expected, `${name}: clean editor reloaded from disk`);
    assert.equal(document.isDirty, false, `${name}: document clean after the retry`);
  }
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  await dirtyEditorPathAliases(dir, tool, signal, source);
}

interface AliasCase {
  label: string;
  /** The file on disk (written with node:fs, canonical spelling). */
  real: string;
  /** How the user's editor opened it. */
  docPath: string;
  /** How the tool call names it. */
  toolPath: string;
  skip: string | undefined;
}

/**
 * The same file named two ways — different letter case on a case-insensitive filesystem, or
 * through a symlinked directory — must still be recognised as the dirty document. Each case opens
 * the file in an editor under one spelling, makes it dirty, then calls write_file with the other
 * spelling. Observations are logged ("[path-alias]") so the pre-fix behaviour is visible in the run.
 */
async function dirtyEditorPathAliases(
  dir: string,
  tool: ToolLookup,
  signal: AbortSignal,
  source: string,
): Promise<void> {
  const base = path.join(dir, "alias");
  const realDir = path.join(base, "real");
  const linkDir = path.join(base, "link");
  await fs.mkdir(realDir, { recursive: true });
  const linkExists = await fs.lstat(linkDir).then(
    (stat) => stat.isSymbolicLink(),
    () => false,
  );
  if (!linkExists) await fs.symlink("real", linkDir, "dir");

  const probe = path.join(base, "case-probe.js");
  await fs.writeFile(probe, "");
  const caseInsensitive = await fs.stat(path.join(base, "CASE-PROBE.js")).then(
    () => true,
    () => false,
  );
  const caseSkip = caseInsensitive
    ? undefined
    : "filesystem is case-sensitive: differently-cased paths are different files";

  const cases: AliasCase[] = [
    {
      label: "case: tool upper-cases the file name",
      real: path.join(base, "case-a.js"),
      docPath: path.join(base, "case-a.js"),
      toolPath: path.join(base, "CASE-A.js"),
      skip: caseSkip,
    },
    {
      label: "case: editor opened an upper-cased spelling",
      real: path.join(base, "case-b.js"),
      docPath: path.join(base, "CASE-B.js"),
      toolPath: path.join(base, "case-b.js"),
      skip: caseSkip,
    },
    {
      label: "case: tool upper-cases a directory inside the workspace",
      real: path.join(base, "case-c.js"),
      docPath: path.join(base, "case-c.js"),
      toolPath: path.join(dir, "ALIAS", "case-c.js"),
      skip: caseSkip,
    },
    {
      label: "symlink: tool writes through the linked directory",
      real: path.join(realDir, "link-a.js"),
      docPath: path.join(realDir, "link-a.js"),
      toolPath: path.join(linkDir, "link-a.js"),
      skip: undefined,
    },
    {
      label: "symlink: editor opened the file through the linked directory",
      real: path.join(realDir, "link-b.js"),
      docPath: path.join(linkDir, "link-b.js"),
      toolPath: path.join(realDir, "link-b.js"),
      skip: undefined,
    },
  ];

  const bypassed: string[] = [];
  for (const c of cases) {
    if (c.skip) {
      console.log(`[path-alias] SKIP ${c.label}: ${c.skip}`);
      continue;
    }
    await fs.writeFile(c.real, source);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(c.docPath));
    await vscode.window.showTextDocument(document, { preview: false });
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), "// user edit\n");
    assert.ok(await vscode.workspace.applyEdit(edit), `${c.label}: user edit applied`);
    assert.equal(document.isDirty, true, `${c.label}: document is dirty`);

    const out = await tool("write_file")
      .execute({ path: c.toolPath, content: "// written by agent\n" }, signal)
      .then(
        // The shared tool reports a refusal as its output text; a success reads "wrote N bytes".
        (output) => ({ output, refused: !/^wrote \d+ bytes/.test(output) }),
        (error: unknown) => ({ output: String(error), refused: true }),
      );
    const diskNow = await fs.readFile(c.real, "utf8");
    const diskChanged = diskNow !== source;
    console.log(
      `[path-alias] ${c.label}: document.uri.fsPath=${path.relative(dir, document.uri.fsPath)} ` +
        `tool=${path.relative(dir, c.toolPath)} → ${out.refused ? "REFUSED" : "WROTE"} ` +
        `(disk ${diskChanged ? "changed" : "untouched"}): ${out.output.split("\n")[0]}`,
    );
    if (!out.refused || diskChanged) bypassed.push(c.label);
    else assert.match(out.output, /has unsaved changes in the editor\. Save or revert them/);

    // Drop the user's edit so the next case (and closeAllEditors) starts clean.
    await vscode.window.showTextDocument(document, { preview: false });
    await vscode.commands.executeCommand("workbench.action.files.revert");
    assert.equal(document.isDirty, false, `${c.label}: reverted`);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  }
  assert.deepEqual(bypassed, [], "a dirty document must be recognised under every path spelling");
}
