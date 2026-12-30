//! Workspace search commands: `.gitignore`-aware native `fs_grep` (content
//! search with regex/literal support and context lines) and `fs_glob`
//! (pattern matching across workspace files).

use std::fs::File;
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use glob::Pattern;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};

use super::infra::validate_path_in_workspace;

const DEFAULT_MAX_GREP_RESULTS: usize = 150;
const HARD_MAX_GREP_RESULTS: usize = 500;
const DEFAULT_MAX_GLOB_RESULTS: usize = 400;
const HARD_MAX_GLOB_RESULTS: usize = 2_000;
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;
const DEFAULT_CONTEXT_LINES: usize = 0;
const MAX_CONTEXT_LINES: usize = 5;

const ALWAYS_IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    ".next",
    ".evir-worktrees",
    "__pycache__",
    ".venv",
    "venv",
];

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrepOptions {
    pub is_regex: Option<bool>,
    pub ignore_case: Option<bool>,
    pub include: Option<String>,
    pub max_results: Option<usize>,
    pub context_lines: Option<usize>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GrepMatch {
    pub file: String,
    pub line_number: usize,
    pub line: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GlobEntry {
    pub path: String,
    pub relative_path: String,
    pub modified: Option<u64>,
}

struct IgnoreRules {
    patterns: Vec<IgnoreRule>,
}

#[derive(Clone)]
struct IgnoreRule {
    negated: bool,
    dir_only: bool,
    anchored: bool,
    pattern: Pattern,
}

impl IgnoreRules {
    fn load(dir: &Path) -> Self {
        let mut patterns = Vec::new();
        for file_name in [".gitignore", ".ignore"] {
            let Ok(content) = std::fs::read_to_string(dir.join(file_name)) else {
                continue;
            };
            for raw_line in content.lines() {
                if let Some(rule) = parse_ignore_rule(raw_line) {
                    patterns.push(rule);
                }
            }
        }
        Self { patterns }
    }

    fn is_ignored(&self, name: &str, rel: &str, is_dir: bool) -> bool {
        let mut ignored = false;
        for rule in &self.patterns {
            if rule.dir_only && !is_dir {
                continue;
            }
            let matches = if rule.anchored {
                rule.pattern.matches(rel)
            } else {
                rule.pattern.matches(name) || rule.pattern.matches(rel)
            };
            if matches {
                ignored = !rule.negated;
            }
        }
        ignored
    }
}

fn parse_ignore_rule(raw: &str) -> Option<IgnoreRule> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let (negated, body) = match trimmed.strip_prefix('!') {
        Some(rest) => (true, rest.trim()),
        None => (false, trimmed),
    };
    if body.is_empty() {
        return None;
    }
    let dir_only = body.ends_with('/');
    let without_slash = body.trim_end_matches('/');
    let anchored = without_slash.contains('/');
    let cleaned = without_slash.strip_prefix('/').unwrap_or(without_slash);
    let pattern = Pattern::new(cleaned).ok()?;
    Some(IgnoreRule {
        negated,
        dir_only,
        anchored,
        pattern,
    })
}

fn is_binary_prefix(bytes: &[u8]) -> bool {
    bytes.iter().take(1024).any(|&b| b == 0)
}

fn relative_display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn collect_workspace_files(
    base: &Path,
    include_glob: Option<&Pattern>,
    limit: usize,
) -> Vec<PathBuf> {
    let mut files = Vec::new();
    walk_files(
        base,
        base,
        &IgnoreRules::load(base),
        include_glob,
        limit,
        &mut files,
    );
    files
}

fn walk_files(
    root: &Path,
    dir: &Path,
    inherited: &IgnoreRules,
    include_glob: Option<&Pattern>,
    limit: usize,
    out: &mut Vec<PathBuf>,
) {
    if out.len() >= limit {
        return;
    }
    let mut rules = IgnoreRules::load(dir);
    rules.patterns.extend(inherited.patterns.iter().cloned());
    let mut combined = IgnoreRules { patterns: rules.patterns };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= limit {
            return;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = relative_display(root, &path);
        let is_dir = file_type.is_dir();
        if is_dir {
            if ALWAYS_IGNORED_DIRS.contains(&name.as_str()) {
                continue;
            }
            if combined.is_ignored(&name, &rel, true) {
                continue;
            }
            walk_files(root, &path, &combined, include_glob, limit, out);
        } else if file_type.is_file() {
            if combined.is_ignored(&name, &rel, false) {
                continue;
            }
            if let Some(glob_pat) = include_glob {
                if !glob_pat.matches(&rel) && !glob_pat.matches(&name) {
                    continue;
                }
            }
            out.push(path);
        }
    }
    let _ = &mut combined;
}

#[tauri::command(async)]
pub(crate) fn fs_grep(
    path: String,
    pattern: String,
    workspace_root: String,
    options: Option<GrepOptions>,
) -> Result<Vec<GrepMatch>, String> {
    if pattern.is_empty() {
        return Err("search pattern is required".to_owned());
    }
    let base = validate_path_in_workspace(&path, &workspace_root)?;
    let opts = options.unwrap_or_default();
    let max_results = opts
        .max_results
        .unwrap_or(DEFAULT_MAX_GREP_RESULTS)
        .clamp(1, HARD_MAX_GREP_RESULTS);
    let context = opts
        .context_lines
        .unwrap_or(DEFAULT_CONTEXT_LINES)
        .min(MAX_CONTEXT_LINES);
    let include_glob = opts
        .include
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(Pattern::new)
        .transpose()
        .map_err(|e| format!("invalid include glob: {e}"))?;
    let is_regex = opts.is_regex.unwrap_or(true);
    let ignore_case = opts.ignore_case.unwrap_or(false);
    let regex_pattern = if is_regex {
        pattern.clone()
    } else {
        regex::escape(&pattern)
    };
    let re = RegexBuilder::new(&regex_pattern)
        .case_insensitive(ignore_case)
        .size_limit(1 << 20)
        .build()
        .map_err(|e| format!("invalid regex: {e}"))?;

    let target_files = if base.is_file() {
        vec![base.clone()]
    } else {
        collect_workspace_files(&base, include_glob.as_ref(), 20_000)
    };
    let mut matches = Vec::new();
    let mut buf = Vec::new();
    for file_path in target_files {
        if matches.len() >= max_results {
            break;
        }
        buf.clear();
        let Ok(file) = File::open(&file_path) else {
            continue;
        };
        if file
            .take(MAX_GREP_FILE_BYTES + 1)
            .read_to_end(&mut buf)
            .is_err()
            || (buf.len() as u64) > MAX_GREP_FILE_BYTES
            || is_binary_prefix(&buf)
        {
            continue;
        }
        let text = String::from_utf8_lossy(&buf);
        let lines: Vec<&str> = text.lines().collect();
        let display = relative_display(&base, &file_path);
        for (idx, line) in lines.iter().enumerate() {
            if re.is_match(line) {
                let before_start = idx.saturating_sub(context);
                let after_end = (idx + 1 + context).min(lines.len());
                matches.push(GrepMatch {
                    file: if base.is_file() {
                        relative_display(Path::new(&workspace_root), &file_path)
                    } else {
                        display.clone()
                    },
                    line_number: idx + 1,
                    line: (*line).to_owned(),
                    before: lines[before_start..idx].iter().map(|s| (*s).to_owned()).collect(),
                    after: lines[idx + 1..after_end]
                        .iter()
                        .map(|s| (*s).to_owned())
                        .collect(),
                });
                if matches.len() >= max_results {
                    break;
                }
            }
        }
    }
    Ok(matches)
}

#[tauri::command(async)]
pub(crate) fn fs_glob(
    path: String,
    pattern: String,
    workspace_root: String,
    max_results: Option<usize>,
) -> Result<Vec<GlobEntry>, String> {
    if pattern.trim().is_empty() {
        return Err("glob pattern is required".to_owned());
    }
    let base = validate_path_in_workspace(&path, &workspace_root)?;
    let normalized_pat = pattern.trim().strip_prefix("./").unwrap_or(pattern.trim());
    let compiled = Pattern::new(normalized_pat)
        .map_err(|e| format!("invalid glob pattern: {e}"))?;
    let limit = max_results
        .unwrap_or(DEFAULT_MAX_GLOB_RESULTS)
        .clamp(1, HARD_MAX_GLOB_RESULTS);
    let candidates = collect_workspace_files(&base, None, 25_000);
    let mut matched = Vec::new();
    for file_path in candidates {
        let rel = relative_display(&base, &file_path);
        let name = file_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        if compiled.matches(&rel)
            || (!normalized_pat.contains('/') && compiled.matches(&name))
        {
            let modified = std::fs::metadata(&file_path).ok().and_then(|m| {
                m.modified().ok().and_then(|t| {
                    t.duration_since(UNIX_EPOCH)
                        .ok()
                        .and_then(|d| u64::try_from(d.as_millis()).ok())
                })
            });
            matched.push(GlobEntry {
                path: file_path.to_string_lossy().into_owned(),
                relative_path: rel,
                modified,
            });
        }
    }
    matched.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.relative_path.cmp(&b.relative_path)));
    matched.truncate(limit);
    Ok(matched)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("evir-fssearch-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).expect("mkdir src");
        std::fs::create_dir_all(dir.join("ignored_dir")).expect("mkdir ignored_dir");
        dir
    }

    #[test]
    fn grep_respects_gitignore_and_returns_context() {
        let root = temp_workspace("grep");
        std::fs::write(root.join(".gitignore"), "ignored_dir/\n*.log\n").unwrap();
        std::fs::write(root.join("src/app.ts"), "line1\nconst target = 42;\nline3\n").unwrap();
        std::fs::write(root.join("ignored_dir/skip.ts"), "const target = 99;\n").unwrap();
        std::fs::write(root.join("debug.log"), "const target = 100;\n").unwrap();

        let root_str = root.to_string_lossy().into_owned();
        let matches = fs_grep(
            root_str.clone(),
            "target = \\d+".into(),
            root_str.clone(),
            Some(GrepOptions {
                context_lines: Some(1),
                ..Default::default()
            }),
        )
        .expect("grep");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].file, "src/app.ts");
        assert_eq!(matches[0].line_number, 2);
        assert_eq!(matches[0].before, vec!["line1"]);
        assert_eq!(matches[0].after, vec!["line3"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn glob_matches_nested_patterns_and_honors_gitignore() {
        let root = temp_workspace("glob");
        std::fs::write(root.join(".gitignore"), "ignored_dir/\n").unwrap();
        std::fs::write(root.join("src/index.ts"), "export {};\n").unwrap();
        std::fs::write(root.join("src/readme.md"), "# hi\n").unwrap();
        std::fs::write(root.join("ignored_dir/secret.ts"), "nope\n").unwrap();

        let root_str = root.to_string_lossy().into_owned();
        let found = fs_glob(root_str.clone(), "src/**/*.ts".into(), root_str, None).expect("glob");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].relative_path, "src/index.ts");
        let _ = std::fs::remove_dir_all(&root);
    }
}
