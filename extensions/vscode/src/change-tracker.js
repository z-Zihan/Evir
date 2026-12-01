import { createHash } from "node:crypto";
import * as vscode from "vscode";
import { z } from "zod";
const CHANGE_KEY = "evir.workspace.lastChange";
const changeSchema = z.object({
    target: z.string(),
    snapshot: z.string(),
    existed: z.boolean(),
    afterHash: z.string(),
    /** Hash of the pre-change content the snapshot must still match when reverting. */
    beforeHash: z.string().optional(),
});
function hash(content) {
    return createHash("sha256").update(content).digest("hex");
}
export class ChangeTracker {
    context;
    constructor(context) {
        this.context = context;
    }
    /**
     * Snapshots the pre-change content under a path derived from this
     * workspace's storage URI, so two open workspaces never overwrite each
     * other's rollback copy (P0-3). The stored record also carries the hash of
     * that content: a revert refuses to write a snapshot that no longer matches
     * (e.g. a stale file left by an older version of the extension).
     */
    async record(target, before, existed, after) {
        const snapshot = this.snapshotUri();
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(this.context.globalStorageUri, "changes"));
        await vscode.workspace.fs.writeFile(snapshot, before);
        const change = {
            target: target.toString(),
            snapshot: snapshot.toString(),
            existed,
            afterHash: hash(after),
            beforeHash: hash(before),
        };
        await this.context.workspaceState.update(CHANGE_KEY, change);
    }
    async showDiff() {
        const change = this.get();
        if (!change) {
            void vscode.window.showInformationMessage("Evir has no recorded workspace change.");
            return;
        }
        const target = vscode.Uri.parse(change.target);
        await vscode.commands.executeCommand("vscode.diff", vscode.Uri.parse(change.snapshot), target, `Evir change: ${vscode.workspace.asRelativePath(target)}`);
    }
    async revert() {
        const change = this.get();
        if (!change) {
            void vscode.window.showInformationMessage("Evir has no recorded workspace change.");
            return;
        }
        const target = vscode.Uri.parse(change.target);
        let current;
        try {
            current = await vscode.workspace.fs.readFile(target);
        }
        catch {
            current = new Uint8Array();
        }
        if (hash(current) !== change.afterHash) {
            const choice = await vscode.window.showWarningMessage("The file changed after Evir wrote it. Reverting may discard newer work.", { modal: true }, "Revert anyway");
            if (choice !== "Revert anyway")
                return;
        }
        if (change.existed) {
            let snapshot;
            try {
                snapshot = await vscode.workspace.fs.readFile(vscode.Uri.parse(change.snapshot));
            }
            catch {
                void vscode.window.showErrorMessage("Evir cannot restore this change: the saved copy of the original file is missing.");
                return;
            }
            // Only a snapshot whose hash matches the record may be written back. Records
            // from before 0.3.1 have no beforeHash and pointed at a file shared by every
            // workspace — restoring them could write another project's content into this file.
            if (!change.beforeHash || hash(snapshot) !== change.beforeHash) {
                void vscode.window.showErrorMessage(change.beforeHash
                    ? "Evir cannot restore this change: the saved copy of the original file does not match the recorded change."
                    : "Evir cannot restore this change: it was recorded by an older version without a verified snapshot. Show the diff instead and restore manually.");
                return;
            }
            await vscode.workspace.fs.writeFile(target, snapshot);
        }
        else {
            await vscode.workspace.fs.delete(target, { useTrash: true });
        }
        await this.context.workspaceState.update(CHANGE_KEY, undefined);
        void vscode.window.showInformationMessage("Evir reverted the last recorded change.");
    }
    /** Per-workspace snapshot file: keyed by the workspace storage URI, so workspaces never share one. */
    snapshotUri() {
        const scope = this.context.storageUri?.toString() ?? this.context.extensionPath;
        const digest = createHash("sha256").update(scope).digest("hex").slice(0, 16);
        return vscode.Uri.joinPath(this.context.globalStorageUri, `changes`, `${digest}.before`);
    }
    get() {
        const parsed = changeSchema.safeParse(this.context.workspaceState.get(CHANGE_KEY));
        return parsed.success ? parsed.data : undefined;
    }
}
