#!/usr/bin/env node
/**
 * Prints the `## <version>` section of a CHANGELOG (keep-a-changelog style) to stdout.
 * Falls back to a one-line pointer when the section is missing, so a release never blocks
 * on the notes. Usage: node scripts/extract-changelog.mjs <changelog> <version>
 */
import { readFile } from "node:fs/promises";

const [, , file, version] = process.argv;
if (!file || !version) {
  process.stderr.write("usage: extract-changelog.mjs <changelog> <version>\n");
  process.exit(2);
}
const text = await readFile(file, "utf8");
const lines = text.split("\n");
const start = lines.findIndex((line) =>
  new RegExp(`^## \\[?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]?\\s*$`).test(line),
);
if (start < 0) {
  process.stdout.write(`See [CHANGELOG](${file}) for details.\n`);
  process.exit(0);
}
const end = lines.findIndex((line, index) => index > start && /^## /.test(line));
process.stdout.write(
  lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join("\n")
    .trim() + "\n",
);
