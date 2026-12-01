/**
 * Persisted component switches (`settings/componentConfiguration`).
 *
 * Opt-in components ship disabled, so a switch that survives a restart is the
 * only way a user can ever reach them. The stored value is the whole map:
 * anything malformed is dropped instead of guessed at, so a corrupt row can
 * never enable a component by accident.
 */
export const COMPONENT_CONFIGURATION_KEY = "componentConfiguration";
/**
 * Resolved through a dynamic import on purpose: structured-storage reads the
 * runtime, and use-runtime imports this module, so a static edge here closes a
 * runtime import cycle (caught by scripts/cycle-audit.mjs, §32-38).
 */
async function storage() {
    const { getStructuredStorage } = await import("../../runtime/structured-storage");
    return getStructuredStorage();
}
export function normalizeComponentConfiguration(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return {};
    const normalized = {};
    for (const [id, raw] of Object.entries(value)) {
        if (!raw || typeof raw !== "object")
            continue;
        const enabled = raw.enabled;
        if (typeof enabled !== "boolean")
            continue;
        normalized[id] = { enabled };
    }
    return normalized;
}
export async function loadComponentConfiguration() {
    const record = await (await storage()).read("settings", COMPONENT_CONFIGURATION_KEY);
    return normalizeComponentConfiguration(record?.value);
}
export async function saveComponentConfiguration(configuration) {
    await (await storage()).write("settings", COMPONENT_CONFIGURATION_KEY, {
        name: COMPONENT_CONFIGURATION_KEY,
        value: configuration,
    });
}
