//! Extended Git operations: history/log, branch listing & checkout,
//! stage/unstage, commit, and single-file working-tree discard.

use std::path::Path;
use std::process::Command as StdCommand;

use serde::Serialize;

use super::infra::validate_path_in_workspace;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitCommitEntry {
    pub hash: String,
    pub short_hash: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GitBranchesResult {
    pub current: Option<String>,
    pub branches: Vec<String>,
}

fn is_inside_git_repo(dir: &Path) -> bool {
    dir.ancestors()
        .any(|ancestor| ancestor.join(".git").exists())
}

fn git_run(dir: &Path, args: &[&str]) -> Result<String, String> {
    if !is_inside_git_repo(dir) {
        return Err("Not a git repository".to_owned());
    }
    let output = StdCommand::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .envs(crate::command_env::subprocess_env_for_cwd(dir))
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn ensure_safe_relative_file(workspace: &Path, file_path: &str) -> Result<String, String> {
    let trimmed = file_path.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') || trimmed.contains('\0') {
        return Err("invalid relative file path".to_owned());
    }
    let candidate = workspace.join(trimmed);
    validate_path_in_workspace(
        candidate.to_string_lossy().as_ref(),
        workspace.to_string_lossy().as_ref(),
    )?;
    Ok(trimmed.replace('\\', "/"))
}

#[tauri::command(async)]
pub(crate) fn git_log(
    path: String,
    workspace_root: String,
    max_count: Option<usize>,
) -> Result<Vec<GitCommitEntry>, String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    if !is_inside_git_repo(&dir) {
        return Ok(Vec::new());
    }
    let limit = max_count.unwrap_or(20).clamp(1, 100).to_string();
    let raw = git_run(
        &dir,
        &[
            "log",
            "-n",
            &limit,
            "--pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%s",
        ],
    )?;
    let entries = raw
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() < 5 {
                return None;
            }
            Some(GitCommitEntry {
                hash: parts[0].to_owned(),
                short_hash: parts[1].to_owned(),
                author: parts[2].to_owned(),
                date: parts[3].to_owned(),
                subject: parts[4].to_owned(),
            })
        })
        .collect();
    Ok(entries)
}

#[tauri::command(async)]
pub(crate) fn git_branches(
    path: String,
    workspace_root: String,
) -> Result<GitBranchesResult, String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    if !is_inside_git_repo(&dir) {
        return Ok(GitBranchesResult {
            current: None,
            branches: Vec::new(),
        });
    }
    let raw = git_run(&dir, &["branch", "--format=%(HEAD)\t%(refname:short)"])?;
    let mut current = None;
    let mut branches = Vec::new();
    for line in raw.lines() {
        if let Some((head, name)) = line.split_once('\t') {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            if head.trim() == "*" {
                current = Some(name.to_owned());
            }
            branches.push(name.to_owned());
        }
    }
    Ok(GitBranchesResult { current, branches })
}

#[tauri::command(async)]
pub(crate) fn git_checkout(
    path: String,
    branch: String,
    create: Option<bool>,
    workspace_root: String,
) -> Result<(), String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    let clean_branch = branch.trim();
    if clean_branch.is_empty()
        || clean_branch.starts_with('-')
        || clean_branch.contains("..")
        || clean_branch.contains('\0')
    {
        return Err("invalid git branch name".to_owned());
    }
    if create.unwrap_or(false) {
        git_run(&dir, &["checkout", "-b", clean_branch])?;
    } else {
        git_run(&dir, &["checkout", clean_branch])?;
    }
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn git_stage(
    path: String,
    files: Vec<String>,
    workspace_root: String,
) -> Result<(), String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    if files.is_empty() {
        git_run(&dir, &["add", "-A"])?;
        return Ok(());
    }
    let mut safe_paths = Vec::with_capacity(files.len());
    for file in &files {
        safe_paths.push(ensure_safe_relative_file(&dir, file)?);
    }
    let mut args = Vec::with_capacity(safe_paths.len() + 2);
    args.push("add");
    args.push("--");
    for p in &safe_paths {
        args.push(p.as_str());
    }
    git_run(&dir, &args)?;
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn git_unstage(
    path: String,
    files: Vec<String>,
    workspace_root: String,
) -> Result<(), String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    if files.is_empty() {
        git_run(&dir, &["reset", "HEAD"])?;
        return Ok(());
    }
    let mut safe_paths = Vec::with_capacity(files.len());
    for file in &files {
        safe_paths.push(ensure_safe_relative_file(&dir, file)?);
    }
    let mut args = Vec::with_capacity(safe_paths.len() + 3);
    args.push("reset");
    args.push("HEAD");
    args.push("--");
    for p in &safe_paths {
        args.push(p.as_str());
    }
    git_run(&dir, &args)?;
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn git_commit(
    path: String,
    message: String,
    workspace_root: String,
) -> Result<String, String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    let clean = message.trim();
    if clean.is_empty() {
        return Err("commit message is required".to_owned());
    }
    git_run(&dir, &["commit", "-m", clean])
}

#[tauri::command(async)]
pub(crate) fn git_discard_file(
    path: String,
    file: String,
    workspace_root: String,
) -> Result<(), String> {
    let dir = validate_path_in_workspace(&path, &workspace_root)?;
    let safe = ensure_safe_relative_file(&dir, &file)?;
    // Try tracked restore first; if untracked, remove the regular file inside workspace.
    if git_run(&dir, &["checkout", "--", &safe]).is_err() {
        let target = dir.join(&safe);
        if target.is_file() {
            std::fs::remove_file(&target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::git::git_status;

    fn temp_repo(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("evir-gitops-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        let init = StdCommand::new("git")
            .arg("-C")
            .arg(&dir)
            .args(["init"])
            .envs(crate::command_env::subprocess_env_for_cwd(&dir))
            .output()
            .unwrap();
        assert!(init.status.success());
        git_run(&dir, &["config", "user.email", "evir@example.com"]).unwrap();
        git_run(&dir, &["config", "user.name", "Evir Test"]).unwrap();
        // Pin line-ending conversion in the repo-local config so the test does
        // not depend on the machine's global git config (Windows runners ship
        // `core.autocrlf=true`, which would check files out as CRLF).
        // `core.eol=lf` also covers a global attributes file marking `text`.
        git_run(&dir, &["config", "core.autocrlf", "false"]).unwrap();
        git_run(&dir, &["config", "core.eol", "lf"]).unwrap();
        dir
    }

    #[test]
    fn git_status_works_from_subdirectory_and_ops_round_trip() {
        let root = temp_repo("roundtrip");
        std::fs::write(root.join("nested/hello.txt"), "v1\n").unwrap();
        let root_str = root.to_string_lossy().into_owned();
        let sub = root.join("nested");
        let sub_str = sub.to_string_lossy().into_owned();

        let sub_status = git_status(sub_str.clone(), root_str.clone()).unwrap();
        assert!(sub_status.is_repo);

        git_stage(sub_str.clone(), vec!["hello.txt".into()], root_str.clone()).unwrap();
        git_commit(sub_str.clone(), "initial commit".into(), root_str.clone()).unwrap();
        let log = git_log(sub_str.clone(), root_str.clone(), Some(5)).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].subject, "initial commit");

        std::fs::write(root.join("nested/hello.txt"), "v2\n").unwrap();
        git_discard_file(
            root_str.clone(),
            "nested/hello.txt".into(),
            root_str.clone(),
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(root.join("nested/hello.txt")).unwrap(),
            "v1\n"
        );

        let branches = git_branches(root_str.clone(), root_str.clone()).unwrap();
        assert!(branches.current.is_some());
        let _ = std::fs::remove_dir_all(&root);
    }
}
