import {create} from 'zustand';

/**
 * A counter that the StagePanel listens to; whenever the toolbar asks for a
 * stage / unstage / delete / commit action the relevant counter is bumped,
 * and the panel reacts in a useEffect that also reads the latest selection.
 *
 * Using a counter (rather than a callback) keeps the toolbar free of any
 * knowledge about the panel's internals, and makes the data flow
 * unidirectional: toolbar → store → panel.
 */
interface StageActionState {
    stageRequest: number;
    unstageRequest: number;
    deleteRequest: number;
    commitRequest: number;
    ignoreRequest: number;
    discardRequest: number;
    requestStage: () => void;
    requestUnstage: () => void;
    requestDelete: () => void;
    requestCommit: () => void;
    requestIgnore: () => void;
    requestDiscard: () => void;
}

export const useStageActionStore = create<StageActionState>((set) => ({
    stageRequest: 0,
    unstageRequest: 0,
    deleteRequest: 0,
    commitRequest: 0,
    ignoreRequest: 0,
    discardRequest: 0,
    requestStage: () => set((s) => ({stageRequest: s.stageRequest + 1})),
    requestUnstage: () => set((s) => ({unstageRequest: s.unstageRequest + 1})),
    requestDelete: () => set((s) => ({deleteRequest: s.deleteRequest + 1})),
    requestCommit: () => set((s) => ({commitRequest: s.commitRequest + 1})),
    requestIgnore: () => set((s) => ({ignoreRequest: s.ignoreRequest + 1})),
    requestDiscard: () => set((s) => ({discardRequest: s.discardRequest + 1})),
}));
