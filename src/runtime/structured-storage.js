import { IndexedDBAdapter } from "../core/storage/indexed-db-adapter";
import { getRuntime } from "./use-runtime";
const fallbackWebStorage = new IndexedDBAdapter();
export function getStructuredStorage() {
    return getRuntime().structuredStorage ?? fallbackWebStorage;
}
