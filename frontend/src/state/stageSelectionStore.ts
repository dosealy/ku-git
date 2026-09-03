import {create} from 'zustand';

export interface StageSelectionState {
    selectedCount: number;
    canCommitSelected: boolean;
    hasStagedSelected: boolean;
    hasUnstagedSelected: boolean;
    hasUntrackedSelected: boolean;
    hasUnstagedChangesSelected: boolean;
    totalHasStaged: boolean;
    totalHasConflicts: boolean;
    set: (s: Partial<StageSelectionState>) => void;
}

const empty: Omit<StageSelectionState, 'set'> = {
    selectedCount: 0,
    canCommitSelected: false,
    hasStagedSelected: false,
    hasUnstagedSelected: false,
    hasUntrackedSelected: false,
    hasUnstagedChangesSelected: false,
    totalHasStaged: false,
    totalHasConflicts: false,
};

export const useStageSelectionStore = create<StageSelectionState>((set, get) => ({
    ...empty,
    set: (s) => {
        // Skip no-op updates: StagePanel republishes the selection summary
        // on every status refresh (the `status` object is a fresh reference
        // each time, so the publishing effect re-runs even when nothing
        // changed). Without this check every refresh re-renders every
        // subscriber (e.g. Toolbar's 20+ buttons) although all values are
        // identical - a pure amplification of the refresh storm.
        let changed = false;
        for (const key of Object.keys(s) as (keyof StageSelectionState)[]) {
            if (key !== 'set' && get()[key] !== s[key]) {
                changed = true;
                break;
            }
        }
        if (changed) set(s);
    },
}));
