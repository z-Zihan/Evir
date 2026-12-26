import type { WorkspaceStoragePort } from "../../../runtime/workspace-storage-port";
import type { ToolCallContext } from "../../providers/tool-registry";

const DOC_EXTENSIONS = [".md", ".mdx", ".txt", ".rst", ".adoc"];
const MAX_FILES = 200;
const MAX_HITS = 80;

/** Search in storage order, with at most one file read in flight. */
export async function searchProjectDocs(
  storage: Pick<WorkspaceStoragePort, "searchFiles" | "readFile">,
  root: string,
  pattern: string,
  correlation: ToolCallContext,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const candidates = await storage.searchFiles(root, "", correlation);
  signal?.throwIfAborted();
  const needle = pattern.toLowerCase();
  const hits: string[] = [];
  let filesRead = 0;
  for (const doc of candidates) {
    const lower = doc.toLowerCase();
    if (!DOC_EXTENSIONS.some((extension) => lower.endsWith(extension))) continue;
    const content = await storage.readFile(doc, correlation).catch(() => "");
    signal?.throwIfAborted();
    collectMatches(doc, content, needle, hits);
    filesRead++;
    if (hits.length >= MAX_HITS || filesRead >= MAX_FILES) break;
  }
  return hits.join("\n") || "no matches in project docs";
}

/** Avoid allocating an array of every line in a potentially large file. */
function collectMatches(doc: string, content: string, needle: string, hits: string[]): void {
  let start = 0;
  let lineNumber = 1;
  while (start < content.length && hits.length < MAX_HITS) {
    const newline = content.indexOf("\n", start);
    const line = content.slice(start, newline === -1 ? content.length : newline);
    if (line.toLowerCase().includes(needle)) {
      hits.push(`${doc}:${lineNumber}: ${line.trim().slice(0, 160)}`);
    }
    if (newline === -1) break;
    start = newline + 1;
    lineNumber++;
  }
}
