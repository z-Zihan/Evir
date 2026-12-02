/**
 * Build for the VS Code extension.
 *  - extension.js  : host side (Node), bundled with esbuild.
 *  - webview.js    : React app for the webview, bundled as an IIFE with the shared shadcn components.
 *  - webview.css   : Tailwind output (only the classes the components use), tokens mapped to --vscode-*.
 * Both webview artefacts are read at runtime by webview-html.ts and inlined into the HTML (CSP).
 */
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(here, "..");
const repoRoot = path.resolve(extensionRoot, "../..");
// Tailwind's node packages are transitive deps of the desktop; resolve them from the repo root.
const rootRequire = createRequire(path.join(repoRoot, "package.json"));
// Tailwind's node packages are transitive deps of the desktop (under @tailwindcss/vite); resolve
// them from there rather than relying on hoisting.
const viteRequire = createRequire(rootRequire.resolve("@tailwindcss/vite"));
const { compile } = await import(viteRequire.resolve("@tailwindcss/node"));
const { Scanner } = await import(viteRequire.resolve("@tailwindcss/oxide"));
const dist = path.join(extensionRoot, "dist");

await mkdir(dist, { recursive: true });
await mkdir(path.join(extensionRoot, "artifacts"), { recursive: true });

await build({
  entryPoints: [path.join(extensionRoot, "src/extension.ts")],
  outfile: path.join(dist, "extension.js"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode"],
  sourcemap: false,
  minify: true,
  logLevel: "info",
});

await build({
  entryPoints: [path.join(extensionRoot, "test/host/index.ts")],
  outfile: path.join(dist, "test/host/index.js"),
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node20",
  external: ["vscode"],
  sourcemap: false,
  minify: false,
  logLevel: "info",
});

// Webview JS: React + the desktop's shared shadcn components (zero extra dependencies — the
// desktop already ships React 19, Tailwind 4, Base UI, lucide, cva, tailwind-merge).
await build({
  entryPoints: [path.join(extensionRoot, "src/webview/main.tsx")],
  outfile: path.join(dist, "webview.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  sourcemap: false,
  logLevel: "info",
  alias: { "@": path.join(repoRoot, "src") },
  // The shared components' runtime deps (react, base-ui, lucide, cva…) live in the repo root's
  // node_modules; the extension's own node_modules only has its host-side deps.
  nodePaths: [path.join(repoRoot, "node_modules")],
  define: { "process.env.NODE_ENV": '"production"' },
});

// Webview CSS: scan the shared components + our webview sources for class candidates, then compile.
const scanner = new Scanner({
  sources: [
    { base: repoRoot, pattern: "src/components/ui/**/*.tsx", negated: false },
    { base: extensionRoot, pattern: "src/webview/**/*.{ts,tsx}", negated: false },
  ],
});
const candidates = [...(await scanner.scan()).values()].flat();
const theme = await readFile(path.join(extensionRoot, "src/webview/theme.css"), "utf8");
const compiler = await compile(theme, {
  base: path.join(extensionRoot, "src/webview"),
  onDependency: () => undefined,
  optimize: { minify: true },
});
const built = await compiler.build(candidates);
const css = (Array.isArray(built) ? built.join("\n") : String(built)).replaceAll(
  '@charset "UTF-8";',
  "",
);
await writeFile(path.join(dist, "webview.css"), css);
console.log(
  `  dist/webview.css  ${(css.length / 1024).toFixed(1)}kb  (${candidates.length} class candidates)`,
);

// The repo's builtin Agent Skills (skills/builtin/<id>/manifest.json + SKILL.md) ship inside the
// vsix so the extension can route to them like the desktop does.
const skillsSource = path.join(extensionRoot, "..", "..", "skills", "builtin");
const skillsTarget = path.join(dist, "skills", "builtin");
await cp(skillsSource, skillsTarget, {
  recursive: true,
  filter: (src) => !src.endsWith("THIRD_PARTY_NOTICES.md"),
});
console.log(`  dist/skills/builtin  copied`);
