import { create } from "zustand";
export const useIpcRetryStore = create((set) => ({
    retries: {},
    beginRetry: (key, info) => set((state) => ({ retries: { ...state.retries, [key]: info } })),
    endRetry: (key) => set((state) => {
        if (!(key in state.retries))
            return state;
        const retries = { ...state.retries };
        delete retries[key];
        return { retries };
    }),
}));
/** Imperative seam for non-React callers (the storage adapter). */
export const ipcRetryStore = {
    begin: (key, info) => {
        useIpcRetryStore.getState().beginRetry(key, info);
    },
    end: (key) => {
        useIpcRetryStore.getState().endRetry(key);
    },
};
