import {create} from 'zustand';

export type ToastKind = 'error' | 'success' | 'info';

export interface ToastEntry {
    id: number;
    kind: ToastKind;
    text: string;
}

interface ToastState {
    toasts: ToastEntry[];
    push: (kind: ToastKind, text: string) => void;
    dismiss: (id: number) => void;
}

// 同时最多显示的条数：超出时丢掉最老的，避免长时间堆积。
const MAX_TOASTS = 4;

// 错误常带 wails 包装的 "Error: " 前缀（Go error -> JS Error 的字符串），
// 展示前去掉，并把行首行尾的空白清理干净。
export function cleanToastText(raw: string): string {
    return raw.replace(/^\s*Error:\s*/, '').trim();
}

let nextId = 1;

// 右上角浮动通知：错误（红色，需手动关或 10s 自动消失）、成功（绿色 3s）、
// 信息（默认 4s）。供 toast.error()/toast.success()/toast.info() 在任意
// 模块中调用（非组件代码也可用，如 actions、store 回调）。
export const useToastStore = create<ToastState>((set) => ({
    toasts: [],
    push: (kind, text) =>
        set((state) => {
            const toasts = [...state.toasts, {id: nextId++, kind, text}];
            if (toasts.length > MAX_TOASTS) toasts.splice(0, toasts.length - MAX_TOASTS);
            // 在 set 内启动定时器不理想，但可以接受：直接引用 dismiss。
            const id = toasts[toasts.length - 1].id;
            const ttl = kind === 'error' ? 10_000 : kind === 'success' ? 3_000 : 4_000;
            setTimeout(() => useToastStore.getState().dismiss(id), ttl);
            return {toasts};
        }),
    dismiss: (id) =>
        set((state) => ({toasts: state.toasts.filter((t) => t.id !== id)})),
}));

export const toast = {
    error: (text: string) => useToastStore.getState().push('error', cleanToastText(text)),
    success: (text: string) => useToastStore.getState().push('success', text),
    info: (text: string) => useToastStore.getState().push('info', text),
};
