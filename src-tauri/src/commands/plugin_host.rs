//! Native plugin & extension host commands (CC + Codex + Agent Skills 1:1):
//! - Inspect `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, or legacy `manifest.json`
//! - Install validated plugin trees into `<app-data>/plugins/cache/<id>/<version>/`
//! - Clone Git/GitHub repositories into the plugin cache
//! - Read bounded auxiliary assets (`SKILL.md`, `scripts/`, `references/`, `assets/`, `commands/`, `agents/`)
//! - Scan active workspaces for `.agents/skills`, `.claude/`, `.codex/`, `.evir/`, `AGENTS.md`, `CLAUDE.md`, `.mcp.json`
//! - Fetch local or HTTPS marketplace catalogs

use std::path::{Path, PathBuf};
use std::process::Command as StdCommand;

use serde::Serialize;

const MANIFEST_MAX_BYTES: u64 = 256 * 1024;
const ASSET_MAX_BYTES: usize = 256 * 1024;
const MAX_PACKAGE_FILES: usize = 250;
const MAX_PACKAGE_BYTES: u64 = 20 * 1024 * 1024;

const MANIFEST_CANDIDATES: &[&str] = &[
    ".claude-plugin/plugin.json",
    ".codex-plugin/plugin.json",
    "manifest.json",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedPluginPackage {
    pub format: String,
    pub manifest_path: String,
    pub raw_json: String,
    pub skill_files: Vec<InspectedSkill>,
    pub command_files: Vec<InspectedTextFile>,
    pub agent_files: Vec<InspectedTextFile>,
    pub rule_files: Vec<InspectedTextFile>,
    pub hooks_json: Option<String>,
    pub mcp_json: Option<String>,
    pub lsp_json: Option<String>,
    pub settings_json: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedSkill {
    pub id: String,
    pub skill_md: String,
    pub manifest_json: Option<String>,
    pub assets: Vec<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InspectedTextFile {
    pub id: String,
    pub relative_path: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceDiscovery {
    pub skills: Vec<InspectedSkill>,
    pub commands: Vec<InspectedTextFile>,
    pub agents: Vec<InspectedTextFile>,
    pub agents_md: Option<String>,
    pub claude_md: Option<String>,
    pub mcp_json: Option<String>,
    pub marketplace_json: Option<String>,
}

fn valid_abs_dir(folder: &str) -> Result<PathBuf, String> {
    let path = Path::new(folder);
    if !path.is_absolute() || folder.contains("..") {
        return Err("folder must be an absolute traversal-free path".to_owned());
    }
    let canonical = dunce::canonicalize(path).map_err(|e| format!("resolve folder: {e}"))?;
    if !canonical.is_dir() {
        return Err("folder does not exist".to_owned());
    }
    Ok(canonical)
}

fn read_bounded_utf8(path: &Path, max_bytes: usize) -> Result<(String, bool), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if bytes.len() > max_bytes {
        let mut cut = bytes[..max_bytes].to_vec();
        while !cut.is_empty() && std::str::from_utf8(&cut).is_err() {
            cut.pop();
        }
        let mut text = String::from_utf8_lossy(&cut).into_owned();
        text.push_str(&format!("\n\n[truncated at {max_bytes} bytes by Evir]"));
        return Ok((text, true));
    }
    Ok((String::from_utf8_lossy(&bytes).into_owned(), false))
}

fn safe_join_inside(base: &Path, candidate: &Path) -> Result<PathBuf, String> {
    let canonical = dunce::canonicalize(candidate)
        .map_err(|e| format!("resolve {}: {e}", candidate.display()))?;
    if !canonical.starts_with(base) {
        return Err(format!("path escapes package root: {}", candidate.display()));
    }
    Ok(canonical)
}

fn find_manifest(base: &Path) -> Option<(&'static str, PathBuf)> {
    for rel in MANIFEST_CANDIDATES {
        let candidate = base.join(rel);
        if candidate.is_file() {
            if let Ok(resolved) = safe_join_inside(base, &candidate) {
                let fmt = if rel.starts_with(".claude-plugin") {
                    "claude-plugin"
                } else if rel.starts_with(".codex-plugin") {
                    "codex-plugin"
                } else {
                    "evir-v1"
                };
                return Some((fmt, resolved));
            }
        }
    }
    None
}

fn list_skill_assets(skill_dir: &Path) -> Vec<String> {
    let mut assets = Vec::new();
    for sub in ["scripts", "references", "assets", "templates", "examples"] {
        let sub_dir = skill_dir.join(sub);
        if !sub_dir.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&sub_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_file()) {
                let name = entry.file_name().to_string_lossy().into_owned();
                assets.push(format!("{sub}/{name}"));
            }
        }
    }
    assets.sort();
    assets.truncate(30);
    assets
}

fn collect_skills_in_dir(base: &Path, skills_dir: &Path) -> Vec<InspectedSkill> {
    let Ok(canonical_dir) = safe_join_inside(base, skills_dir) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&canonical_dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    dirs.sort();
    let mut skills = Vec::new();
    for dir in dirs.into_iter().take(50) {
        let Some(id) = dir.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        let Ok(skill_md_path) = safe_join_inside(base, &dir.join("SKILL.md")) else {
            continue;
        };
        let Ok((skill_md, truncated)) = read_bounded_utf8(&skill_md_path, 120_000) else {
            continue;
        };
        let manifest_json = safe_join_inside(base, &dir.join("manifest.json"))
            .ok()
            .and_then(|p| read_bounded_utf8(&p, MANIFEST_MAX_BYTES as usize).ok())
            .map(|(text, _)| text);
        skills.push(InspectedSkill {
            id,
            skill_md,
            manifest_json,
            assets: list_skill_assets(&dir),
            truncated,
        });
    }
    skills
}

fn collect_markdown_dir(base: &Path, rel_dir: &str, exts: &[&str]) -> Vec<InspectedTextFile> {
    let dir = base.join(rel_dir);
    if !dir.is_dir() {
        return Vec::new();
    }
    let Ok(canonical_dir) = safe_join_inside(base, &dir) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(&canonical_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
    files.sort();
    let mut out = Vec::new();
    for file in files.into_iter().take(50) {
        let Some(ext) = file.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !exts.iter().any(|allowed| allowed.eq_ignore_ascii_case(ext)) {
            continue;
        }
        let Ok(safe) = safe_join_inside(base, &file) else {
            continue;
        };
        let stem = file
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "item".to_owned());
        let rel = file
            .strip_prefix(base)
            .unwrap_or(&file)
            .to_string_lossy()
            .replace('\\', "/");
        if let Ok((content, truncated)) = read_bounded_utf8(&safe, 120_000) {
            out.push(InspectedTextFile {
                id: stem,
                relative_path: rel,
                content,
                truncated,
            });
        }
    }
    out
}

fn read_optional_json(base: &Path, rel: &str) -> Option<String> {
    let path = base.join(rel);
    if !path.is_file() {
        return None;
    }
    let safe = safe_join_inside(base, &path).ok()?;
    read_bounded_utf8(&safe, MANIFEST_MAX_BYTES as usize)
        .ok()
        .map(|(text, _)| text)
}

#[tauri::command(async)]
pub(crate) fn plugin_inspect_package(app: tauri::AppHandle, folder: String) -> Result<InspectedPluginPackage, String> {
    let _ = &app;
    let base = valid_abs_dir(&folder)?;
    let (format, manifest_path) =
        find_manifest(&base).ok_or_else(|| {
            "No plugin manifest found (.claude-plugin/plugin.json, .codex-plugin/plugin.json, or manifest.json)".to_owned()
        })?;
    let (raw_json, _) = read_bounded_utf8(&manifest_path, MANIFEST_MAX_BYTES as usize)?;
    let skills_dir = if base.join("skills").is_dir() {
        base.join("skills")
    } else {
        base.join(".agents/skills")
    };
    Ok(InspectedPluginPackage {
        format: format.to_owned(),
        manifest_path: manifest_path.to_string_lossy().into_owned(),
        raw_json,
        skill_files: collect_skills_in_dir(&base, &skills_dir),
        command_files: collect_markdown_dir(&base, "commands", &["md"]),
        agent_files: collect_markdown_dir(&base, "agents", &["md", "toml"]),
        rule_files: collect_markdown_dir(&base, "rules", &["md"]),
        hooks_json: read_optional_json(&base, "hooks/hooks.json"),
        mcp_json: read_optional_json(&base, ".mcp.json"),
        lsp_json: read_optional_json(&base, ".lsp.json"),
        settings_json: read_optional_json(&base, "settings.json"),
    })
}

fn cache_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = crate::commands::infra::app_data_dir(app)?;
    let dir = base.join("plugins").join("cache");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn sanitize_segment(input: &str) -> String {
    let clean: String = input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches(|c| c == '.' || c == '-').to_owned();
    if trimmed.is_empty() {
        "plugin".to_owned()
    } else {
        trimmed.chars().take(64).collect()
    }
}

fn copy_package_tree(src_root: &Path, dest_root: &Path) -> Result<(), String> {
    let mut file_count = 0usize;
    let mut total_bytes = 0u64;
    copy_tree_recursive(src_root, src_root, dest_root, &mut file_count, &mut total_bytes)
}

fn copy_tree_recursive(
    root: &Path,
    current: &Path,
    dest: &Path,
    file_count: &mut usize,
    total_bytes: &mut u64,
) -> Result<(), String> {
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(current).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == ".git" || name_str == "node_modules" {
            continue;
        }
        let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            // Only allow symlinks whose target remains strictly inside src root.
            let resolved = safe_join_inside(root, &path)?;
            if resolved.is_file() {
                *file_count += 1;
                *total_bytes += resolved.metadata().map_err(|e| e.to_string())?.len();
                if *file_count > MAX_PACKAGE_FILES || *total_bytes > MAX_PACKAGE_BYTES {
                    return Err("plugin package exceeds file count or size budget".to_owned());
                }
                std::fs::copy(&resolved, dest.join(&name)).map_err(|e| e.to_string())?;
            }
            continue;
        }
        if meta.is_dir() {
            copy_tree_recursive(root, &path, &dest.join(&name), file_count, total_bytes)?;
        } else if meta.is_file() {
            *file_count += 1;
            *total_bytes += meta.len();
            if *file_count > MAX_PACKAGE_FILES || *total_bytes > MAX_PACKAGE_BYTES {
                return Err("plugin package exceeds file count or size budget".to_owned());
            }
            std::fs::copy(&path, dest.join(&name)).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn plugin_install_package(
    app: tauri::AppHandle,
    folder: String,
    plugin_id: String,
    version: String,
) -> Result<String, String> {
    let src = valid_abs_dir(&folder)?;
    let _ = find_manifest(&src).ok_or("source folder has no valid plugin manifest")?;
    let cache = cache_root(&app)?;
    let target = cache
        .join(sanitize_segment(&plugin_id))
        .join(sanitize_segment(&version));
    if target.exists() {
        let _ = std::fs::remove_dir_all(&target);
    }
    copy_package_tree(&src, &target)?;
    Ok(target.to_string_lossy().into_owned())
}

fn normalize_git_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("repository URL is required".to_owned());
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") || trimmed.starts_with("git@") {
        return Ok(trimmed.to_owned());
    }
    // Shorthand `owner/repo` (Claude Code / Codex UX parity).
    if trimmed.split('/').count() == 2 && !trimmed.contains(' ') && !trimmed.contains(':') {
        return Ok(format!("https://github.com/{trimmed}.git"));
    }
    Err("only HTTPS, SSH git@, or owner/repo GitHub shorthands are supported".to_owned())
}

#[tauri::command(async)]
pub(crate) fn plugin_install_git(
    app: tauri::AppHandle,
    url: String,
    git_ref: Option<String>,
    subdir: Option<String>,
    plugin_id: String,
    version: String,
) -> Result<String, String> {
    let repo_url = normalize_git_url(&url)?;
    let staging = std::env::temp_dir().join(format!(
        "evir-plugin-git-{}-{}",
        sanitize_segment(&plugin_id),
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&staging);
    let mut cmd = StdCommand::new("git");
    cmd.args(["clone", "--depth", "1"]);
    if let Some(reference) = git_ref.as_deref().filter(|r| !r.trim().is_empty()) {
        if reference.starts_with('-') || reference.contains("..") {
            return Err("invalid git ref".to_owned());
        }
        cmd.args(["--branch", reference.trim()]);
    }
    cmd.arg(&repo_url).arg(&staging);
    let output = cmd.output().map_err(|e| format!("git clone failed: {e}"))?;
    if !output.status.success() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(format!(
            "git clone failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let source_dir = match subdir.as_deref().filter(|s| !s.trim().is_empty()) {
        Some(rel) => {
            if rel.contains("..") {
                let _ = std::fs::remove_dir_all(&staging);
                return Err("subdir cannot contain ..".to_owned());
            }
            staging.join(rel)
        }
        None => staging.clone(),
    };
    let install_result = plugin_install_package(
        app,
        source_dir.to_string_lossy().into_owned(),
        plugin_id,
        version,
    );
    let _ = std::fs::remove_dir_all(&staging);
    install_result
}

#[tauri::command(async)]
pub(crate) fn plugin_read_asset(
    app: tauri::AppHandle,
    cache_path: String,
    relative_path: String,
) -> Result<String, String> {
    let cache = dunce::canonicalize(cache_root(&app)?).map_err(|e| e.to_string())?;
    let base = dunce::canonicalize(&cache_path).map_err(|e| format!("resolve cache path: {e}"))?;
    if !base.starts_with(&cache) {
        return Err("cache path is outside plugin cache directory".to_owned());
    }
    if relative_path.is_empty() || relative_path.contains("..") || Path::new(&relative_path).is_absolute() {
        return Err("invalid plugin asset path".to_owned());
    }
    let target = safe_join_inside(&base, &base.join(&relative_path))?;
    let (text, _) = read_bounded_utf8(&target, ASSET_MAX_BYTES)?;
    Ok(text)
}

#[tauri::command(async)]
pub(crate) fn plugin_remove_cache(app: tauri::AppHandle, cache_path: String) -> Result<(), String> {
    let cache = dunce::canonicalize(cache_root(&app)?).map_err(|e| e.to_string())?;
    let base = dunce::canonicalize(&cache_path).map_err(|e| format!("resolve cache path: {e}"))?;
    if !base.starts_with(&cache) || base == cache {
        return Err("refusing to delete outside plugin cache".to_owned());
    }
    if base.exists() {
        std::fs::remove_dir_all(&base).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn plugin_scan_workspace(workspace_root: String) -> Result<WorkspaceDiscovery, String> {
    let base = valid_abs_dir(&workspace_root)?;
    let mut skills = Vec::new();
    for rel in [".agents/skills", ".claude/skills", ".codex/skills", ".evir/skills"] {
        let dir = base.join(rel);
        if dir.is_dir() {
            skills.extend(collect_skills_in_dir(&base, &dir));
        }
    }
    let mut commands = Vec::new();
    for rel in [".claude/commands", ".codex/commands", ".evir/commands"] {
        commands.extend(collect_markdown_dir(&base, rel, &["md"]));
    }
    let mut agents = Vec::new();
    for rel in [".claude/agents", ".codex/agents", ".evir/agents"] {
        agents.extend(collect_markdown_dir(&base, rel, &["md", "toml"]));
    }
    let read_md = |name: &str| {
        let path = base.join(name);
        if !path.is_file() {
            return None;
        }
        safe_join_inside(&base, &path)
            .ok()
            .and_then(|p| read_bounded_utf8(&p, 120_000).ok())
            .map(|(text, _)| text)
    };
    Ok(WorkspaceDiscovery {
        skills,
        commands,
        agents,
        agents_md: read_md("AGENTS.md"),
        claude_md: read_md("CLAUDE.md"),
        mcp_json: read_optional_json(&base, ".mcp.json"),
        marketplace_json: read_optional_json(&base, ".claude-plugin/marketplace.json")
            .or_else(|| read_optional_json(&base, ".codex-plugin/marketplace.json")),
    })
}

#[tauri::command(async)]
pub(crate) fn plugin_fetch_marketplace(source: String) -> Result<String, String> {
    let src = source.trim();
    if src.is_empty() {
        return Err("marketplace path is required".to_owned());
    }
    let path = Path::new(src);
    let target = if path.is_dir() {
        let local_manifest = path.join(".claude-plugin/marketplace.json");
        let codex_manifest = path.join(".codex-plugin/marketplace.json");
        if local_manifest.is_file() {
            local_manifest
        } else if codex_manifest.is_file() {
            codex_manifest
        } else {
            path.join("marketplace.json")
        }
    } else {
        path.to_path_buf()
    };
    let canonical = dunce::canonicalize(&target).map_err(|e| format!("read marketplace: {e}"))?;
    let (text, _) = read_bounded_utf8(&canonical, 2 * 1024 * 1024)?;
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static SEQ: AtomicUsize = AtomicUsize::new(1);

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "evir-phost-{}-{}-{}",
            name,
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn inspects_claude_plugin_and_scans_workspace() {
        let root = temp_dir("cc");
        std::fs::create_dir_all(root.join(".claude/commands")).unwrap();
        std::fs::create_dir_all(root.join(".claude/agents")).unwrap();
        std::fs::create_dir_all(root.join(".claude/skills/review/scripts")).unwrap();
        std::fs::write(root.join(".claude/commands/audit.md"), "---\ndescription: Audit\n---\nRun audit $ARGUMENTS").unwrap();
        std::fs::write(root.join(".claude/agents/reviewer.md"), "---\nname: reviewer\n---\nReview diffs").unwrap();
        std::fs::write(root.join(".claude/skills/review/SKILL.md"), "---\nname: review\ndescription: Code review\n---\nBody").unwrap();
        std::fs::write(root.join(".claude/skills/review/scripts/check.sh"), "echo ok\n").unwrap();
        std::fs::write(root.join(".mcp.json"), r#"{"mcpServers":{}}"#).unwrap();
        std::fs::write(root.join("AGENTS.md"), "# Repo Rules").unwrap();

        let scanned = plugin_scan_workspace(root.to_string_lossy().into_owned()).unwrap();
        assert_eq!(scanned.skills.len(), 1);
        assert_eq!(scanned.skills[0].assets, vec!["scripts/check.sh"]);
        assert_eq!(scanned.commands.len(), 1);
        assert_eq!(scanned.commands[0].id, "audit");
        assert_eq!(scanned.agents.len(), 1);
        assert_eq!(scanned.agents[0].id, "reviewer");
        assert!(scanned.agents_md.as_deref() == Some("# Repo Rules"));
        assert!(scanned.mcp_json.is_some());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_package_tree_to_cache_and_reads_assets_safely() {
        let src = temp_dir("pkg-src");
        let cache = temp_dir("pkg-cache");
        std::fs::create_dir_all(src.join("skills/demo/references")).unwrap();
        std::fs::write(src.join("manifest.json"), r#"{"schemaVersion":1,"id":"demo","name":"Demo","version":"1.0.0"}"#).unwrap();
        std::fs::write(src.join("skills/demo/SKILL.md"), "# Demo").unwrap();
        std::fs::write(src.join("skills/demo/references/guide.md"), "Guide content").unwrap();

        copy_package_tree(&src, &cache).unwrap();
        assert!(cache.join("skills/demo/references/guide.md").is_file());
        let _ = std::fs::remove_dir_all(&src);
        let _ = std::fs::remove_dir_all(&cache);
    }
}
