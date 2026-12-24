//! Workspace-boundary regression tests for the desktop file commands, driven
//! through the real command functions against on-disk symlink fixtures.
//!
//! The containment check (`validate_path_in_workspace`) resolves the real
//! location a path lands on: an existing target via `canonicalize`, a missing
//! target via its nearest existing ancestor plus the missing tail. These tests
//! pin that every command routed through it refuses symlinks leading out of
//! the workspace — for existing targets, for not-yet-existing files under an
//! outward directory link, and for dangling links — while links that resolve
//! back inside the workspace keep working. Each check reads the outside files
//! back to prove nothing was read, written, or created there.
//!
//! Fixtures live in unique directories under `std::env::temp_dir()` and are
//! left in place on purpose. Symlink creation needs Unix here; Windows CI
//! skips the module (creating symlinks there needs Developer Mode/admin).

#![cfg(unix)]

use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};

use super::filesystem::{
    fs_apply_patch, fs_create_directory, fs_file_info, fs_file_stat, fs_list_dir, fs_read_file,
    fs_read_file_base64, fs_search_files, fs_write_file,
};
use super::git::{git_diff, git_status};
use super::infra::validate_path_in_workspace;
use super::processes::run_command;
use super::snapshots::restore_snapshot_in;

const OUTSIDE_ORIGINAL: &str = "outside-original";

struct Fixture {
    base: PathBuf,
    workspace: PathBuf,
    outside: PathBuf,
}

impl Fixture {
    /// workspace/
    ///   sub/inner.txt
    ///   link-dir      -> outside/          (outward directory link)
    ///   link-file     -> outside/secret.txt (outward file link)
    ///   link-inside   -> workspace/sub      (link back inside)
    ///   dangling-file -> outside/dangling.txt (missing)
    ///   dangling-dir  -> outside/missing-dir  (missing)
    /// outside/secret.txt
    fn new(label: &str) -> Self {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "evir-desktop-boundary-{label}-{}-{nanos}",
            std::process::id()
        ));
        let workspace = base.join("workspace");
        let outside = base.join("outside");
        std::fs::create_dir_all(workspace.join("sub")).expect("workspace fixture");
        std::fs::create_dir_all(&outside).expect("outside fixture");
        std::fs::write(outside.join("secret.txt"), OUTSIDE_ORIGINAL).expect("outside file");
        std::fs::write(workspace.join("sub/inner.txt"), "inner-original").expect("inside file");
        symlink(&outside, workspace.join("link-dir")).expect("outward dir link");
        symlink(outside.join("secret.txt"), workspace.join("link-file")).expect("outward link");
        symlink(workspace.join("sub"), workspace.join("link-inside")).expect("inward link");
        symlink(
            outside.join("dangling.txt"),
            workspace.join("dangling-file"),
        )
        .expect("dangling file link");
        symlink(outside.join("missing-dir"), workspace.join("dangling-dir"))
            .expect("dangling dir link");
        Self {
            base,
            workspace,
            outside,
        }
    }

    fn root(&self) -> String {
        path_string(&self.workspace)
    }

    fn ws(&self, relative: &str) -> String {
        path_string(&self.workspace.join(relative))
    }

    fn assert_outside_untouched(&self) {
        assert_eq!(
            std::fs::read_to_string(self.outside.join("secret.txt")).expect("outside file"),
            OUTSIDE_ORIGINAL,
            "the file outside the workspace was modified ({})",
            self.base.display()
        );
        let mut entries: Vec<String> = std::fs::read_dir(&self.outside)
            .expect("outside dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        entries.sort();
        assert_eq!(
            entries,
            vec!["secret.txt".to_owned()],
            "something was created outside the workspace ({})",
            self.base.display()
        );
    }
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn assert_rejected<T>(label: &str, result: Result<T, String>) {
    match result {
        Ok(_) => panic!("{label}: expected the workspace boundary to reject it"),
        Err(error) => assert!(
            error.contains("outside selected workspace") || error.contains("symbolic link"),
            "{label}: rejected for an unexpected reason: {error}"
        ),
    }
}

#[test]
fn existing_targets_behind_outward_symlinks_are_rejected() {
    let fx = Fixture::new("existing");
    let root = fx.root();
    for path in [fx.ws("link-file"), fx.ws("link-dir/secret.txt")] {
        assert_rejected(
            "write_file",
            fs_write_file(path.clone(), "PWNED".into(), root.clone()),
        );
        assert_rejected(
            "apply_patch",
            fs_apply_patch(path.clone(), "outside".into(), "PWNED".into(), root.clone()),
        );
        assert_rejected("read_file", fs_read_file(path.clone(), root.clone()));
        assert_rejected(
            "read_file_base64",
            fs_read_file_base64(path.clone(), root.clone()),
        );
        assert_rejected("file_info", fs_file_info(path.clone(), root.clone()));
        assert_rejected("file_stat", fs_file_stat(path, root.clone()));
    }
    let dir = fx.ws("link-dir");
    assert_rejected("list_dir", fs_list_dir(dir.clone(), root.clone()));
    assert_rejected(
        "search_files",
        fs_search_files(dir.clone(), "secret".into(), root.clone()),
    );
    assert_rejected("git_status", git_status(dir.clone(), root.clone()));
    assert_rejected("git_diff", git_diff(dir, false, root));
    fx.assert_outside_untouched();
}

#[test]
fn missing_targets_under_an_outward_symlinked_directory_are_not_created() {
    let fx = Fixture::new("missing");
    let root = fx.root();
    assert_rejected(
        "write_file new file",
        fs_write_file(fx.ws("link-dir/new.js"), "PWNED".into(), root.clone()),
    );
    assert_rejected(
        "write_file nested new file",
        fs_write_file(fx.ws("link-dir/deep/new.js"), "PWNED".into(), root.clone()),
    );
    assert_rejected(
        "create_directory",
        fs_create_directory(fx.ws("link-dir/newdir/child"), root.clone()),
    );
    assert_rejected(
        "file_stat of a missing file",
        fs_file_stat(fx.ws("link-dir/new.js"), root),
    );
    fx.assert_outside_untouched();
}

#[test]
fn dangling_symlinks_are_rejected_instead_of_treated_as_missing() {
    let fx = Fixture::new("dangling");
    let root = fx.root();
    for path in [
        fx.ws("dangling-file"),
        fx.ws("dangling-dir/new.txt"),
        fx.ws("dangling-dir/deep/new.txt"),
    ] {
        assert_rejected(
            "validate_path_in_workspace",
            validate_path_in_workspace(&path, &root),
        );
        assert_rejected(
            "write_file",
            fs_write_file(path.clone(), "PWNED".into(), root.clone()),
        );
        assert_rejected("create_directory", fs_create_directory(path, root.clone()));
    }
    assert!(
        std::fs::symlink_metadata(fx.workspace.join("dangling-file"))
            .expect("link still present")
            .file_type()
            .is_symlink(),
        "the dangling link must be left as it was"
    );
    fx.assert_outside_untouched();
}

#[test]
fn snapshot_restore_does_not_follow_a_dangling_symlink_out_of_the_workspace() {
    let fx = Fixture::new("restore");
    // A sealed snapshot of workspace/restored.txt whose post-run state was
    // "absent"; the file has since been replaced by a dangling link that
    // points outside. Restoring copies the snapshot payload onto the target,
    // and `std::fs::copy` follows a destination symlink.
    let data_dir = fx.base.join("app-data");
    let run_dir = data_dir.join("snapshots/run-1");
    std::fs::create_dir_all(&run_dir).expect("snapshot store");
    let payload = run_dir.join("payload_restored.txt");
    std::fs::write(&payload, "snapshot-payload").expect("payload");
    let target = fx.workspace.join("restored.txt");
    symlink(fx.outside.join("restored.txt"), &target).expect("dangling restore link");
    let recorded_target = dunce::canonicalize(&fx.workspace)
        .expect("workspace real path")
        .join("restored.txt");
    let meta = serde_json::json!({
        "snapshot_id": "snap-1",
        "file_path": path_string(&recorded_target),
        "snapshot_path": path_string(&payload),
        "existed": true,
        "original_hash": null,
        "post_hash": null,
        "run_id": "run-1",
        "created_at": 0,
    });
    std::fs::write(run_dir.join("snap-1.json"), meta.to_string()).expect("meta");

    assert_rejected(
        "restore_snapshot",
        restore_snapshot_in(
            &data_dir,
            "snap-1",
            "run-1",
            &path_string(&target),
            &fx.root(),
        ),
    );
    fx.assert_outside_untouched();
}

#[test]
fn run_command_refuses_an_outward_symlinked_cwd() {
    let fx = Fixture::new("cwd");
    let marker = "evir-boundary-marker.txt";
    let result = tauri::async_runtime::block_on(run_command(
        "boundary-cwd".into(),
        fx.ws("link-dir"),
        "touch".into(),
        vec![marker.into()],
        Some(5_000),
        None,
        fx.root(),
    ));
    match result {
        Ok(_) => panic!("run_command: expected the outward cwd to be rejected"),
        Err(error) => assert!(
            error.message.contains("outside selected workspace"),
            "run_command: unexpected rejection: {}",
            error.message
        ),
    }
    fx.assert_outside_untouched();
}

#[test]
fn search_from_the_workspace_root_does_not_descend_outward_links() {
    let fx = Fixture::new("search");
    let hits = fs_search_files(fx.root(), "secret".into(), fx.root()).expect("search");
    assert!(hits.is_empty(), "search leaked outside entries: {hits:?}");
}

#[test]
fn symlinks_resolving_back_inside_the_workspace_still_work() {
    let fx = Fixture::new("inward");
    let root = fx.root();
    assert_eq!(
        fs_read_file(fx.ws("link-inside/inner.txt"), root.clone()).expect("read via inward link"),
        "inner-original"
    );
    fs_apply_patch(
        fx.ws("link-inside/inner.txt"),
        "original".into(),
        "patched".into(),
        root.clone(),
    )
    .expect("patch via inward link");
    fs_write_file(fx.ws("link-inside/new.txt"), "created".into(), root.clone())
        .expect("create via inward link");
    fs_create_directory(fx.ws("link-inside/newdir"), root.clone()).expect("mkdir via inward link");
    assert!(fs_list_dir(fx.ws("link-inside"), root).is_ok());
    assert_eq!(
        std::fs::read_to_string(fx.workspace.join("sub/inner.txt")).expect("inner"),
        "inner-patched"
    );
    assert_eq!(
        std::fs::read_to_string(fx.workspace.join("sub/new.txt")).expect("new"),
        "created"
    );
    assert!(fx.workspace.join("sub/newdir").is_dir());
    fx.assert_outside_untouched();
}
