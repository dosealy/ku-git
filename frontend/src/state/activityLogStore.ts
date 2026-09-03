import {create} from 'zustand';

export interface ActivityLogEntry {
    time: string;
    text: string;
}

interface ActivityLogState {
    entries: ActivityLogEntry[];
    log: (text: string) => void;
}

const MAX_ENTRIES = 200;

export const useActivityLogStore = create<ActivityLogState>((set) => ({
    entries: [],
    log: (text) =>
        set((state) => {
            const time = new Date().toLocaleTimeString('zh-CN', {hour12: false});
            const entries = [...state.entries, {time, text}];
            if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
            return {entries};
        }),
}));
