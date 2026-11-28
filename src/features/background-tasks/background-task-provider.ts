/**
 * Desktop background-task bridge: the only place that touches Tauri for the
 * `background_task_*` commands, so `core/tools/builtin/background-task-tools`
 * stays runtime-agnostic and testable with a plain mock. The IPC module is
 * imported lazily — a static import would pull Tauri into every module graph
 * that reaches the tool components (use-runtime included).
 */
export async function invokeBackgroundTaskCommand<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { tauriInvoke } = await import("../../runtime/tauri-ipc");
  return tauriInvoke<T>(command, args);
}
