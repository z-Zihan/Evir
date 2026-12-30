/**
 * Shared zero-dependency Unified Diff parser powering Desktop Multi-File Diff
 * & Review Workbench (Phase 3) AND CLI/VS Code diff renderers (Phase 4).
 */

export interface ParsedDiffLine {
  type: "context" | "add" | "del" | "hunk" | "meta";
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ParsedDiffLine[];
}

export interface ParsedFileDiff {
  path: string;
  oldPath?: string;
  status: "added" | "deleted" | "renamed" | "modified" | "untracked";
  isBinary: boolean;
  additions: number;
  deletions: number;
  hunks: ParsedDiffHunk[];
}

export function parseUnifiedDiff(diffText: string): ParsedFileDiff[] {
  if (!diffText.trim()) return [];
  const files: ParsedFileDiff[] = [];
  const rawLines = diffText.split(/\r?\n/);

  let current: ParsedFileDiff | null = null;
  let currentHunk: ParsedDiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const flushHunk = () => {
    if (current && currentHunk) {
      current.hunks.push(currentHunk);
      currentHunk = null;
    }
  };

  const flushFile = () => {
    flushHunk();
    if (current) {
      files.push(current);
      current = null;
    }
  };

  for (const line of rawLines) {
    if (line.startsWith("diff --git ")) {
      flushFile();
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const path = match?.[2] ?? match?.[1] ?? "unknown";
      current = {
        path,
        status: "modified",
        isBinary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      continue;
    }

    if (!current) {
      if (line.startsWith("--- ")) {
        const nextPath = line.slice(4).replace(/^a\//, "").trim();
        current = {
          path: nextPath === "/dev/null" ? "unknown" : nextPath,
          status: "modified",
          isBinary: false,
          additions: 0,
          deletions: 0,
          hunks: [],
        };
      }
      continue;
    }

    if (line.startsWith("new file mode")) {
      current.status = "added";
      continue;
    }
    if (line.startsWith("deleted file mode")) {
      current.status = "deleted";
      continue;
    }
    if (line.startsWith("rename from ")) {
      current.status = "renamed";
      current.oldPath = line.slice("rename from ".length).trim();
      continue;
    }
    if (line.startsWith("rename to ")) {
      current.path = line.slice("rename to ".length).trim();
      continue;
    }
    if (line.startsWith("--- ")) {
      const oldP = line.slice(4).trim();
      if (oldP === "/dev/null") current.status = "added";
      else current.oldPath = oldP.replace(/^a\//, "");
      continue;
    }
    if (line.startsWith("+++ ")) {
      const newP = line.slice(4).trim();
      if (newP === "/dev/null") current.status = "deleted";
      else current.path = newP.replace(/^b\//, "");
      continue;
    }
    if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) {
      current.isBinary = true;
      continue;
    }

    if (line.startsWith("@@")) {
      flushHunk();
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      const oldStart = match ? Number(match[1]) : 1;
      const oldLines = match && match[2] !== undefined ? Number(match[2]) : 1;
      const newStart = match ? Number(match[3]) : 1;
      const newLines = match && match[4] !== undefined ? Number(match[4]) : 1;
      oldLine = oldStart;
      newLine = newStart;
      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [{ type: "hunk", content: line }],
      };
      continue;
    }

    if (!currentHunk) {
      if (line.startsWith("index ") || line.startsWith("similarity index")) {
        continue;
      }
      continue;
    }

    if (line.startsWith("+")) {
      current.additions += 1;
      currentHunk.lines.push({ type: "add", content: line.slice(1), newLine: newLine++ });
    } else if (line.startsWith("-")) {
      current.deletions += 1;
      currentHunk.lines.push({ type: "del", content: line.slice(1), oldLine: oldLine++ });
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push({
        type: "context",
        content: line.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
    } else if (line.startsWith("\\ No newline at end of file")) {
      currentHunk.lines.push({ type: "meta", content: line });
    }
  }

  flushFile();
  return files;
}
