import { HARNESS_MIDDLEWARE_ORDER, } from "./types";
const orderIndex = new Map(HARNESS_MIDDLEWARE_ORDER.map((id, index) => [id, index]));
export class HarnessMiddlewareRegistry {
    entries = new Map();
    register(middleware, ownerId) {
        this.validateRegistration(middleware, ownerId);
        this.entries.set(middleware.id, { middleware, ownerId, protected: false });
        return () => {
            const current = this.entries.get(middleware.id);
            if (current?.ownerId === ownerId && !current.protected)
                this.entries.delete(middleware.id);
        };
    }
    registerProtected(middleware, ownerId) {
        this.validateRegistration(middleware, ownerId);
        this.entries.set(middleware.id, { middleware, ownerId, protected: true });
    }
    async dispatch(event) {
        const middleware = this.orderedEntries();
        const invoke = async (index, current) => {
            const entry = middleware[index];
            if (!entry)
                return current;
            let called = false;
            return entry.middleware.execute(current, async (nextEvent) => {
                if (called)
                    throw new Error(`Harness middleware called next() twice: ${entry.middleware.id}`);
                called = true;
                return invoke(index + 1, nextEvent);
            });
        };
        return (await invoke(0, event));
    }
    inspect() {
        return this.orderedEntries().map(({ middleware, ownerId, protected: isProtected }) => ({
            id: middleware.id,
            version: middleware.version,
            ownerId,
            protected: isProtected,
        }));
    }
    orderedEntries() {
        return [...this.entries.values()].sort((left, right) => (orderIndex.get(left.middleware.id) ?? Number.MAX_SAFE_INTEGER) -
            (orderIndex.get(right.middleware.id) ?? Number.MAX_SAFE_INTEGER) ||
            left.middleware.id.localeCompare(right.middleware.id));
    }
    validateRegistration(middleware, ownerId) {
        if (!orderIndex.has(middleware.id))
            throw new Error(`Unknown harness middleware: ${middleware.id}`);
        if (!middleware.version.trim())
            throw new Error(`Harness middleware has no version: ${middleware.id}`);
        if (!ownerId.trim())
            throw new Error(`Harness middleware has no owner: ${middleware.id}`);
        const existing = this.entries.get(middleware.id);
        if (existing) {
            const kind = existing.protected ? "protected harness middleware" : "harness middleware";
            throw new Error(`Cannot replace ${kind}: ${middleware.id}`);
        }
    }
}
