import {create} from 'zustand';
import i18n from '../i18n';

export interface OutputEntry {
    id: number;
    op: string;
    dir: string;
    command: string;
    stdout: string;
    stderr: string;
    ok: boolean;
    error: string;
    ts: number;
}

interface OutputState {
    entries: OutputEntry[];
    nextId: number;
    append: (e: Omit<OutputEntry, 'id' | 'ts'>) => void;
    clear: () => void;
}

const MAX_ENTRIES = 500;
// Per-field cap for a single entry's captured output. Entry count alone
// doesn't bound memory: one `git clone`-style command (or a verbose
// push/fetch) can produce tens of MB of output, and keeping the full
// string per entry lets the store grow into the hundreds of MB with the
// same 500 entries. 64KB is far more than a human can read in one panel
// entry; anything beyond is dropped with a marker.
const MAX_FIELD_LEN = 64 * 1024;

function capField(text: string): string {
    if (text.length <= MAX_FIELD_LEN) return text;
    return `${text.slice(0, MAX_FIELD_LEN)}\n${i18n.t('actions.outputTruncated', {count: text.length})}`;
}

// 事件来自后端 JSON：Go 的 `omitempty` 会把空字符串字段整个省略
// （如成功命令没有 error），wails 传到 JS 后就是 undefined。Entry 组件
// 直接调 .length/.split，undefined 会让 React 整树崩溃（白屏），所以
// 入口统一规范化为空字符串。
function str(v: unknown): string {
    return typeof v === 'string' ? v : '';
}

export const useOutputStore = create<OutputState>((set) => ({
    entries: [],
    nextId: 1,
    append: (e) =>
        set((s) => {
            const entry: OutputEntry = {
                ...e,
                op: str(e.op),
                dir: str(e.dir),
                command: str(e.command),
                stdout: capField(str(e.stdout)),
                stderr: capField(str(e.stderr)),
                error: str(e.error),
                ok: !!e.ok,
                id: s.nextId,
                ts: Date.now(),
            };
            const entries = [...s.entries, entry];
            // cap memory usage; drop oldest first
            if (entries.length > MAX_ENTRIES) {
                entries.splice(0, entries.length - MAX_ENTRIES);
            }
            return {entries, nextId: s.nextId + 1};
        }),
    clear: () => set({entries: []}),
}));
