import {create} from 'zustand';

interface UpdateNoticeState {
    hasUpdate: boolean;
    latestVersion: string;
    setAvailable: (latest: string) => void;
    clear: () => void;
}

const LAST_SEEN_KEY = 'fast-git.last-seen-update';

export const useUpdateNoticeStore = create<UpdateNoticeState>((set) => ({
    hasUpdate: false,
    latestVersion: '',
    setAvailable: (latest) => {
        try {
            const last = localStorage.getItem(LAST_SEEN_KEY);
            if (last === latest) {
                // User has already seen this version in the badge.
                set({hasUpdate: false, latestVersion: latest});
                return;
            }
            localStorage.setItem(LAST_SEEN_KEY, latest);
        } catch {
            // ignore
        }
        set({hasUpdate: true, latestVersion: latest});
    },
    clear: () => set({hasUpdate: false, latestVersion: ''}),
}));
