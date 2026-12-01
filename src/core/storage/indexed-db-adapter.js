import { db } from "./db";
// Web subset of the entity union in ./storage-port.ts (which also lists
// skills/backups/notifications/shortcuts/personalization — desktop-only; they
// have no Dexie store in db.ts and no TS writer). Keep this list in sync with
// the Dexie schema version stores in ./db.ts; the Rust allowlist lives in
// src-tauri/src/commands.rs STRUCTURED_ENTITIES.
const SUPPORTED_ENTITIES = [
    "projects",
    "providers",
    "conversations",
    "messages",
    "attachments",
    "usage_records",
    "mcp_servers",
    "settings",
    "agent_runs",
    "task_briefs",
    "plans",
    "run_steps",
    "run_events",
    "agent_assignments",
    "approvals",
    "tool_executions",
    "artifacts",
    "memories",
    "traces",
    "plugins",
    "knowledge_bases",
    "knowledge_sources",
    "knowledge_documents",
    "knowledge_chunks",
];
function isStoredRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isSupportedEntity(entity) {
    return SUPPORTED_ENTITIES.includes(entity);
}
export class IndexedDBAdapter {
    database;
    constructor(database = db) {
        this.database = database;
    }
    async read(entity, id) {
        return (await this.table(entity).get(id));
    }
    async readAll(entity) {
        return (await this.table(entity).toArray());
    }
    async write(entity, id, data) {
        if (!isStoredRecord(data)) {
            throw new TypeError(`Storage entity ${entity} must be an object`);
        }
        const key = entity === "settings" ? "name" : "id";
        await this.table(entity).put({ ...data, [key]: id });
    }
    async writeMany(entity, data) {
        if (!data.every(isStoredRecord)) {
            throw new TypeError(`Storage entity ${entity} must contain objects`);
        }
        await this.table(entity).bulkPut(data);
    }
    async delete(entity, id) {
        await this.table(entity).delete(id);
    }
    async deleteMany(entity, ids) {
        await this.table(entity).bulkDelete(ids);
    }
    async clear(entity) {
        await this.table(entity).clear();
    }
    async query(entity, filter) {
        if (!isStoredRecord(filter))
            return [];
        const entries = Object.entries(filter);
        const records = await this.table(entity).toArray();
        return records.filter((record) => entries.every(([key, value]) => record[key] === value));
    }
    async apply(mutations) {
        const tables = [...new Set(mutations.map(({ entity }) => this.table(entity)))];
        await this.database.transaction("rw", tables, async () => {
            for (const mutation of mutations) {
                const table = this.table(mutation.entity);
                if (mutation.type === "clear")
                    await table.clear();
                else if (mutation.type === "delete")
                    await table.delete(mutation.id);
                else {
                    const key = mutation.entity === "settings" ? "name" : "id";
                    await table.put({ ...mutation.data, [key]: mutation.id });
                }
            }
        });
    }
    table(entity) {
        if (!isSupportedEntity(entity)) {
            throw new Error(`IndexedDB storage does not support entity: ${entity}`);
        }
        const table = entity === "mcp_servers"
            ? this.database.mcpServers
            : entity === "agent_runs"
                ? this.database.agentRuns
                : entity === "task_briefs"
                    ? this.database.taskBriefs
                    : entity === "plans"
                        ? this.database.plans
                        : entity === "run_steps"
                            ? this.database.runSteps
                            : entity === "run_events"
                                ? this.database.runEvents
                                : entity === "agent_assignments"
                                    ? this.database.agentAssignments
                                    : entity === "approvals"
                                        ? this.database.approvals
                                        : entity === "tool_executions"
                                            ? this.database.toolExecutions
                                            : entity === "artifacts"
                                                ? this.database.artifacts
                                                : entity === "memories"
                                                    ? this.database.memories
                                                    : entity === "traces"
                                                        ? this.database.traces
                                                        : entity === "plugins"
                                                            ? this.database.plugins
                                                            : this.database[entity];
        return table;
    }
}
