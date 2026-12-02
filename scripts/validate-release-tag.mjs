import { readFile } from "node:fs/promises";

/**
 * Validates a `v<MAJOR>.<MINOR>.<PATCH>` tag for the DESKTOP / CLI release (release.yml).
 *
 * The VS Code extension is versioned and published on its own cadence
 * (publish-vscode.yml, workflow_dispatch, Marketplace) and is deliberately not part of this
 * check — forcing it to move in lock-step with the desktop would mean shipping no-change
 * extension "releases" every time the desktop bumps.
 */
const tag = process.argv[2];
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

if (!tag || !stableTag.test(tag)) {
  process.stderr.write(
    "Invalid release tag. Expected stable SemVer v<MAJOR>.<MINOR>.<PATCH>, for example v0.2.0.\n",
  );
  process.exitCode = 1;
} else {
  const version = tag.slice(1);
  const manifests = ["package.json", "packages/cli/package.json"];
  const mismatches = [];

  for (const manifest of manifests) {
    const parsed = JSON.parse(await readFile(new URL(`../${manifest}`, import.meta.url), "utf8"));
    if (parsed.version !== version) mismatches.push(`${manifest}: ${parsed.version ?? "missing"}`);
  }

  // Cargo.toml / tauri.conf.json must agree with the root package.json for the desktop build.
  const cargo = await readFile(new URL("../src-tauri/Cargo.toml", import.meta.url), "utf8");
  const cargoVersion = /^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1];
  if (cargoVersion !== version)
    mismatches.push(`src-tauri/Cargo.toml: ${cargoVersion ?? "missing"}`);
  const tauriConf = JSON.parse(
    await readFile(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"),
  );
  if (tauriConf.version !== version)
    mismatches.push(`src-tauri/tauri.conf.json: ${tauriConf.version ?? "missing"}`);

  if (mismatches.length > 0) {
    process.stderr.write(
      `Tag ${tag} does not match every desktop/cli package version (${version} required):\n${mismatches.join("\n")}\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write(`Validated Evir desktop/cli release tag ${tag}.\n`);
  }
}
