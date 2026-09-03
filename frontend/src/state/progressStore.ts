import {create} from 'zustand';

export interface ProgressEvent {
    op: string;
    phase?: string;
    percent: number;
    raw: string;
}

interface ActiveOp {
    op: string;
    phase: string;
    percent: number;
}

interface ProgressState {
    active: ActiveOp | null;
    error: {op: string; message: string} | null;
    start: (op: string) => void;
    update: (evt: ProgressEvent) => void;
    finish: () => void;
    fail: (op: string, message: string) => void;
    dismissError: () => void;
}

// During a long-running push/pull/fetch, git can emit dozens of
// `--progress` lines per second (every fetched object, every percent
// update). Each `git:progress` event is fed straight into the store, so
// without throttling the StatusBar/Toolbar/MenuBar (which all subscribe
// to `active`) would re-render on every single line and visibly stall
// the UI. We coalesce updates to roughly one per animation frame and
// also drop redundant events that carry no new information (same
// percent / same phase as the last write for this op).
const PROGRESS_THROTTLE_MS = 80;

export const useProgressStore = create<ProgressState>((set, get) => {
    let lastWritten = {phase: '', percent: -2};
    let lastWriteAt = 0;
    let pending: ProgressEvent | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flush = () => {
        flushTimer = null;
        const evt = pending;
        pending = null;
        if (!evt) return;
        const active = get().active;
        if (!active || active.op !== evt.op) return;
        const phase = evt.phase ?? '';
        const percent = evt.percent;
        // Skip writes that carry no new information — common with git
        // progress which often re-emits the same "Total N (delta M),
        // reused X" line, and with phase-less heartbeat ticks.
        if (phase === active.phase && percent === active.percent) return;
        lastWritten = {phase, percent};
        lastWriteAt = Date.now();
        set({active: {op: evt.op, phase, percent}});
    };

    return {
        active: null,
        error: null,
        start: (op) => {
            if (flushTimer !== null) {
                clearTimeout(flushTimer);
                flushTimer = null;
            }
            pending = null;
            lastWritten = {phase: '', percent: -2};
            lastWriteAt = 0;
            set({active: {op, phase: '', percent: -1}, error: null});
        },
        update: (evt) => {
            // Fast path: nothing in flight, drop the event without
            // touching the store. Returning `{}` from `set` would still
            // call every subscriber (zustand's Object.is check is
            // against the merged state, not the patch), so we must
            // short-circuit before calling set at all.
            if (!get().active || get().active!.op !== evt.op) return;
            const now = Date.now();
            // First event for this op, or enough time has passed:
            // write immediately so the status bar updates without
            // waiting another 80ms on top of an already long network op.
            if (now - lastWriteAt >= PROGRESS_THROTTLE_MS) {
                pending = evt;
                flush();
                return;
            }
            // Otherwise queue a coalesced flush; multiple events
            // arriving within the throttle window collapse to one
            // update with the most recent payload.
            pending = evt;
            if (flushTimer === null) {
                flushTimer = setTimeout(flush, PROGRESS_THROTTLE_MS - (now - lastWriteAt));
            }
        },
        finish: () => {
            if (flushTimer !== null) {
                clearTimeout(flushTimer);
                flushTimer = null;
            }
            pending = null;
            set({active: null});
        },
        fail: (op, message) => {
            if (flushTimer !== null) {
                clearTimeout(flushTimer);
                flushTimer = null;
            }
            pending = null;
            set({active: null, error: {op, message}});
        },
        dismissError: () => set({error: null}),
    };
});
