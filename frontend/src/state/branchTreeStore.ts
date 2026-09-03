import {create} from 'zustand';

export interface SelectedBranch {
    /** The branch name, e.g. "feature/login" or "origin/main". */
    name: string;
    /** Whether this is a remote-tracking branch like "origin/main". */
    remote: boolean;
}

interface BranchTreeState {
    /** The branch the user clicked in the branch tree. Used as the source
     * of a merge initiated from the toolbar (i.e. the branch that will be
     * merged INTO the currently checked-out branch). Cleared on repo
     * change or after a successful merge. */
    selectedBranch: SelectedBranch | null;
    setSelectedBranch: (b: SelectedBranch | null) => void;
}

export const useBranchTreeStore = create<BranchTreeState>((set) => ({
    selectedBranch: null,
    setSelectedBranch: (b) => set({selectedBranch: b}),
}));
