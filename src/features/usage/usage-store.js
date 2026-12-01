import { create } from "zustand";
import { getStructuredStorage } from "../../runtime/structured-storage";
export const useUsageStore = create((set, get) => ({
    records: [],
    loadRecords: async () => {
        const records = await getStructuredStorage().readAll("usage_records");
        records.sort((a, b) => b.createdAt - a.createdAt);
        set({ records });
    },
    addRecord: async (record) => {
        await getStructuredStorage().write("usage_records", record.id, record);
        set(({ records }) => ({ records: [record, ...records.filter(({ id }) => id !== record.id)] }));
    },
    getTotalTokens: () => get().records.reduce((total, record) => total + (record.totalTokens ?? 0), 0),
}));
