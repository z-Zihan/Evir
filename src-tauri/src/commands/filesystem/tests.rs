use super::fs_search_files;
use crate::commands::infra::uuid_string;
use std::{fs, path::PathBuf};

struct Workspace(PathBuf);

impl Workspace {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "evir-search-{}-{}",
            std::process::id(),
            uuid_string()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn search(&self, pattern: &str) -> Vec<String> {
        let root = self.0.to_string_lossy().into_owned();
        fs_search_files(root.clone(), pattern.to_owned(), root).unwrap()
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn nested_search_stops_at_200_even_when_parent_has_more_matches() {
    let workspace = Workspace::new();
    // Whichever sibling read_dir returns first, its children fill the quota.
    for folder in ["docs-a", "docs-b"] {
        let dir = workspace.0.join(folder);
        fs::create_dir(&dir).unwrap();
        for i in 0..199 {
            fs::write(dir.join(format!("{i}.md")), "").unwrap();
        }
    }
    let results = workspace.search("");
    assert_eq!(results.len(), 200);
    assert!(results[1..]
        .iter()
        .all(|path| path.starts_with(&results[0])));
}

#[test]
fn search_preserves_depth_case_and_directory_exclusions() {
    let workspace = Workspace::new();
    for folder in [".git", "node_modules", "target", "a/b/c/d/e", "a/b/c/d/e/f"] {
        let dir = workspace.0.join(folder);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("Guide.md"), "").unwrap();
    }
    let results = workspace.search("GUIDE");
    assert_eq!(results.len(), 1);
    assert!(std::path::Path::new(&results[0]).ends_with("a/b/c/d/e/Guide.md"));
}

#[cfg(unix)]
#[test]
fn search_does_not_visit_symlinked_directories() {
    let workspace = Workspace::new();
    let outside = Workspace::new();
    fs::write(outside.0.join("external.md"), "").unwrap();
    std::os::unix::fs::symlink(&outside.0, workspace.0.join("link")).unwrap();
    assert!(workspace.search("external").is_empty());
}
