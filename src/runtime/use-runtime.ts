import { createRuntime } from "./create-runtime";
import { loadComponentConfiguration } from "../features/settings/component-configuration";
import type { EvirRuntime } from "./types";

// Lazy: merely importing this module (transitively reachable from core
// helpers) must not construct the tool registry, harness, and workflow
// registries at load time.
let runtime: EvirRuntime | undefined;
let componentConfigLoaded = false;

function resolveRuntime(): EvirRuntime {
  if (!runtime) {
    runtime = createRuntime();
  }
  return runtime;
}

/**
 * Sync persisted component switches into the live runtime after storage has
 * been initialized. Safe to call more than once; later calls are no-ops unless
 * `force` is set.
 */
export async function syncComponentConfiguration(force = false): Promise<void> {
  const active = resolveRuntime();
  if (componentConfigLoaded && !force) return;
  try {
    const configuration = await loadComponentConfiguration();
    if (Object.keys(configuration).length > 0) {
      active.componentRuntime?.patchConfiguration(configuration);
    }
    componentConfigLoaded = true;
  } catch {
    // A failed load must never block startup: defaults stay in effect.
  }
}

export function isNativeDesktopRuntime(): boolean {
  return resolveRuntime().target === "desktop" && "__TAURI_INTERNALS__" in globalThis;
}

export function getRuntime() {
  return resolveRuntime();
}

export const useRuntime = getRuntime;
