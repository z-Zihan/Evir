/**
 * Project rules — extra standing instructions for the agent, like Continue's `rules` or
 * Cline's `.clinerules`. Two sources, concatenated in this order:
 *   1. `<workspace>/.evir/rules.md` (per project, committed with the repo)
 *   2. the `evir.rules` setting (global)
 * Both are optional; the agent's built-in instruction always comes first.
 */
import * as vscode from "vscode";

export const RULES_FILE = ".evir/rules.md";
const MAX_RULES_CHARS = 20_000;

export async function loadRules(): Promise<{ text: string; sources: string[] }> {
  const parts: string[] = [];
  const sources: string[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme !== "file") continue;
    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(folder.uri, RULES_FILE));
      const text = Buffer.from(bytes).toString("utf8").trim();
      if (text) {
        parts.push(text);
        sources.push(`${folder.name}/${RULES_FILE}`);
      }
    } catch {
      /* no project rules */
    }
  }
  const global = vscode.workspace.getConfiguration("evir").get<string>("rules", "").trim();
  if (global) {
    parts.push(global);
    sources.push("evir.rules");
  }
  const text = parts.join("\n\n");
  return { text: text.slice(0, MAX_RULES_CHARS), sources };
}
