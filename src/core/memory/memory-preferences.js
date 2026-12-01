import { z } from "zod";
export const MEMORY_ENABLED_SETTING = "memory.enabled";
const memoryEnabledSchema = z.boolean();
export async function isMemoryEnabled(storage) {
    const setting = await storage.read("settings", MEMORY_ENABLED_SETTING);
    const parsed = memoryEnabledSchema.safeParse(setting?.value);
    return parsed.success ? parsed.data : true;
}
export async function setMemoryEnabled(storage, enabled) {
    await storage.write("settings", MEMORY_ENABLED_SETTING, {
        name: MEMORY_ENABLED_SETTING,
        value: enabled,
    });
}
