import {create} from 'zustand';
import {useActiveRepoStore} from './activeRepoStore';

interface CommitGraphState {
    selectedSHA: string | null;
    setSelectedSHA: (sha: string | null) => void;
}

export const useCommitGraphStore = create<CommitGraphState>((set) => ({
    selectedSHA: null,
    setSelectedSHA: (sha) => {
        // A previous commit's selected file no longer makes sense once the
        // user moves to a different commit; otherwise the diff panel
        // would keep showing the old commit's diff for a path that may
        // not have changed in the new one, looking like "no changes".
        useActiveRepoStore.getState().setSelectedCommitFile(null);
        set({selectedSHA: sha});
    },
}));
