mod ax_snapshot;
mod background_tasks;
#[cfg(all(test, unix))]
mod background_tasks_tests;
mod browser_commands;
mod browser_runtime;
mod browser_workbench;
#[cfg(test)]
mod browser_workbench_tests;
mod cdp;
mod command_env;
mod commands;
mod computer_pointer;
#[cfg(test)]
mod computer_pointer_tests;
mod computer_screen;
#[cfg(test)]
mod computer_screen_tests;
mod computer_use;
mod dev_server;
mod diagnostics;
#[cfg(test)]
mod diagnostics_tests;
mod ego_runtime;
pub mod knowledge_fts;
mod mcp_stdio;
mod mcp_stdio_process;
#[cfg(all(test, unix))]
mod mcp_stdio_process_tests;
mod native_log;
mod preview_sandbox;
mod profiles;
#[cfg(test)]
mod profiles_tests;
mod secret_vault;
#[cfg(test)]
mod secret_vault_tests;
mod storage;

#[cfg(test)]
mod storage_tests;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Single instance must be the first registered plugin: a second launch
    // focuses the existing window instead of racing on the SQLite database and
    // the secret vault file.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));
    let builder = preview_sandbox::register_preview_scheme(builder);
    builder
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            // Warm up the resolved command environment (login-shell PATH) in
            // the background so the first run_command/dev-server start does
            // not pay the probe latency (§20).
            std::thread::spawn(|| {
                command_env::resolve_command_environment();
            });
            let app_data_dir = app.path().app_data_dir().map_err(|error| {
                eprintln!("Failed to get app data dir: {error}");
                error
            })?;
            std::fs::create_dir_all(&app_data_dir).map_err(|error| {
                eprintln!("Failed to create app data dir: {error}");
                error
            })?;
            // Profiles first (§51-55): the registry decides which profile's
            // DB / vault / logs this session serves; the first run migrates
            // the legacy single-user files into the default profile.
            let registry = profiles::ensure_registry(&app_data_dir).map_err(|error| {
                let message = error.to_string();
                eprintln!("Failed to init profile registry: {message}");
                std::convert::Into::<Box<dyn std::error::Error>>::into(message)
            })?;
            let active_profile = profiles::active_profile(&registry).map_err(|error| {
                let message = error.to_string();
                eprintln!("No active profile: {message}");
                std::convert::Into::<Box<dyn std::error::Error>>::into(message)
            })?;
            native_log::init(&profiles::profile_logs_dir(
                &app_data_dir,
                &active_profile.id,
            ));
            native_log::log(
                "app.started",
                serde_json::json!({
                    "version": app.package_info().version.to_string(),
                    "profileId": active_profile.id,
                }),
            );
            let db_path = profiles::profile_db_path(&app_data_dir, &active_profile.id);
            let conn = storage::init_db_at(&db_path).map_err(|error| {
                eprintln!("Failed to init database: {error}");
                error
            })?;
            app.manage(storage::DatabaseState::new(conn));
            app.manage(mcp_stdio::McpStdioState::default());
            app.manage(preview_sandbox::PreviewArtifactState::default());
            app.manage(browser_workbench::BrowserWorkbenchState::default());
            app.manage(browser_commands::BrowserAgentState::default());
            app.manage(dev_server::DevServerState::default());
            app.manage(background_tasks::BackgroundTaskRegistry::default());
            // Background local Automations scheduler (Phase 4): evaluates due
            // 5-field cron automations every 30s and emits `evir://automation-due`.
            let scheduler_handle = app.handle().clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(30));
                commands::tick_due_automations(&scheduler_handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_init,
            commands::profiles_list,
            commands::profiles_create,
            commands::profiles_update,
            commands::profiles_set_active,
            commands::profiles_delete,
            commands::profile_paths,
            commands::plugin_read_manifest,
            commands::plugin_read_skills,
            commands::plugin_inspect_package,
            commands::plugin_install_package,
            commands::plugin_install_git,
            commands::plugin_read_asset,
            commands::plugin_remove_cache,
            commands::plugin_scan_workspace,
            commands::plugin_fetch_marketplace,
            commands::automations_validate_cron,
            commands::db_query,
            commands::db_update,
            commands::entity_get,
            commands::entity_list,
            commands::entity_put,
            commands::knowledge_fts_search,
            commands::entity_put_many,
            commands::entity_delete,
            commands::entity_delete_many,
            commands::entity_clear,
            commands::entity_apply,
            commands::keychain_set,
            commands::keychain_get,
            commands::keychain_delete,
            commands::shared_provider_profiles_read,
            commands::shared_provider_profiles_write,
            commands::fs_read_file,
            commands::fs_read_file_base64,
            commands::fs_write_file,
            commands::fs_list_dir,
            commands::fs_file_info,
            commands::fs_real_path,
            commands::git_worktree_create,
            commands::git_worktree_merge,
            commands::git_worktree_remove,
            commands::fs_apply_patch,
            commands::fs_delete_file,
            commands::fs_move_file,
            commands::fs_search_files,
            commands::fs_grep,
            commands::fs_glob,
            commands::run_command,
            commands::cancel_command,
            commands::git_status,
            commands::git_diff,
            commands::git_log,
            commands::git_branches,
            commands::git_checkout,
            commands::git_stage,
            commands::git_unstage,
            commands::git_commit,
            commands::git_discard_file,
            commands::fs_create_directory,
            commands::fs_file_stat,
            commands::fs_reveal_in_file_manager,
            commands::fs_create_snapshot,
            commands::fs_seal_snapshot,
            commands::fs_restore_snapshot,
            mcp_stdio::mcp_stdio_start,
            mcp_stdio::mcp_stdio_request,
            mcp_stdio::mcp_stdio_send,
            mcp_stdio::mcp_stdio_status,
            mcp_stdio::mcp_stdio_stop,
            command_env::command_environment_info,
            diagnostics::diagnostics_logs_overview,
            diagnostics::diagnostics_export_zip,
            preview_sandbox::preview_artifact_register,
            preview_sandbox::preview_artifact_revoke,
            computer_use::computer_screenshot,
            computer_use::computer_click,
            computer_use::computer_type,
            computer_use::computer_key,
            computer_use::computer_frontmost_app,
            computer_use::computer_scroll,
            computer_use::computer_double_click,
            computer_use::computer_right_click,
            computer_use::computer_drag,
            browser_workbench::browser_workbench_open,
            browser_workbench::browser_tab_new,
            browser_workbench::browser_tab_activate,
            browser_workbench::browser_tab_close,
            browser_workbench::browser_tab_navigate,
            browser_workbench::browser_tab_history,
            browser_workbench::browser_tab_list,
            browser_workbench::browser_layout_update,
            browser_workbench::browser_clear_site_data,
            browser_workbench::browser_panel_tab_new,
            browser_workbench::browser_panel_tab_activate,
            browser_workbench::browser_panel_tab_close,
            browser_workbench::browser_panel_tab_navigate,
            browser_workbench::browser_panel_tab_history,
            browser_workbench::browser_panel_tab_list,
            browser_workbench::browser_panel_layout_update,
            browser_workbench::browser_panel_annotate,
            browser_commands::browser_screenshot_read,
            dev_server::dev_server_start,
            dev_server::dev_server_stop,
            dev_server::dev_server_list,
            background_tasks::background_task_start,
            background_tasks::background_task_status,
            background_tasks::background_task_output,
            background_tasks::background_task_wait,
            background_tasks::background_task_stop,
            browser_commands::browser_agent_status,
            browser_commands::browser_agent_start,
            browser_commands::browser_agent_stop,
            browser_commands::browser_open,
            browser_commands::browser_navigate,
            browser_commands::browser_history,
            browser_commands::browser_snapshot,
            browser_commands::browser_click,
            browser_commands::browser_fill,
            browser_commands::browser_select,
            browser_commands::browser_press,
            browser_commands::browser_scroll,
            browser_commands::browser_get_text,
            browser_commands::browser_url,
            browser_commands::browser_screenshot,
            browser_commands::browser_tabs,
            browser_commands::browser_switch_tab,
            browser_commands::browser_close_tab,
            browser_commands::browser_wait,
            browser_commands::browser_wait_for_load,
            ego_runtime::ego_browser_status,
            ego_runtime::ego_browser_run,
            ego_runtime::ego_browser_stop,
        ])
        .on_window_event(|window, event| {
            // §86: crossing displays changes the window scale factor; child
            // WKWebViews keep stale geometry until their bounds are re-sent.
            if matches!(event, tauri::WindowEvent::ScaleFactorChanged { .. })
                && matches!(window.label(), "main" | "browser-workbench")
            {
                browser_workbench::schedule_layout_reconciliation(window.app_handle());
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                let app = window.app_handle();
                if window.label() == "browser-workbench" {
                    // Content webviews belong to the workbench window; close
                    // them all so no orphan remote webview survives.
                    let labels: Vec<String> = app
                        .webviews()
                        .keys()
                        .filter(|label| label.starts_with("browser-content-"))
                        .cloned()
                        .collect();
                    for label in labels {
                        if let Some(webview) = app.get_webview(&label) {
                            let _ = webview.close();
                        }
                    }
                }
                if window.label() == "main" {
                    // Panel content webviews are children of the main window.
                    let labels: Vec<String> = app
                        .webviews()
                        .keys()
                        .filter(|label| label.starts_with("browser-panel-content-"))
                        .cloned()
                        .collect();
                    for label in labels {
                        if let Some(webview) = app.get_webview(&label) {
                            let _ = webview.close();
                        }
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Evir")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Dev servers are child process groups: Evir must not leave
                // orphan `npm run dev` processes behind (§48).
                dev_server::kill_all(app);
                // Background tasks never outlive Evir and are not persisted:
                // after a restart their ids answer not_found.
                background_tasks::kill_all(app);
                // Stdio MCP child process groups must terminate cleanly on exit.
                mcp_stdio::kill_all(app);
            }
        });
}
