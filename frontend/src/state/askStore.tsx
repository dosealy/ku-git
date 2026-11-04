import {createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode} from 'react';
import {ConfirmDialog} from '../components/Shell/ConfirmDialog';

// 弹框请求：resolve(true) = 确认，resolve(false) = 取消。
type AskFn = (title: string, message: string, confirmLabel?: string) => Promise<boolean>;

// 模块级引用：Provider 挂载后指向真实实现。导出的 ask() 让非组件代码
// （actions、store 回调等）也能弹确认框；Provider 未挂载时静默取消。
let activeAsk: AskFn = () => Promise.resolve(false);

export function ask(title: string, message: string, confirmLabel?: string): Promise<boolean> {
    return activeAsk(title, message, confirmLabel);
}

const AskContext = createContext<AskFn>(() => Promise.resolve(false));

export const useAsk = () => useContext(AskContext);

interface PendingAsk {
    title: string;
    message: string;
    confirmLabel?: string;
    resolve: (ok: boolean) => void;
}

// 全局 Promise 化确认弹框 Provider：把同步回调式的 ConfirmDialog 包装成
// `await ask(title, message)`，避免使用 window.confirm（原生浏览器弹框与应用
// 自定义弹框风格不一致）。同时只显示一个：新请求会取消旧请求。
export function AskProvider({children}: {children: ReactNode}) {
    const [pending, setPending] = useState<PendingAsk | null>(null);

    const askFn = useCallback<AskFn>((title, message, confirmLabel) => {
        return new Promise<boolean>((resolve) => {
            setPending((prev) => {
                if (prev) prev.resolve(false); // 覆盖旧弹框：视为取消
                return {title, message, confirmLabel, resolve};
            });
        });
    }, []);

    useEffect(() => {
        activeAsk = askFn;
        return () => {
            activeAsk = () => Promise.resolve(false);
        };
    }, [askFn]);

    const settle = useCallback((ok: boolean) => {
        setPending((prev) => {
            if (prev) prev.resolve(ok);
            return null;
        });
    }, []);

    const value = useMemo(() => askFn, [askFn]);

    return (
        <AskContext.Provider value={value}>
            {children}
            {pending && (
                <ConfirmDialog
                    title={pending.title}
                    message={pending.message}
                    confirmLabel={pending.confirmLabel}
                    onConfirm={() => settle(true)}
                    onCancel={() => settle(false)}
                />
            )}
        </AskContext.Provider>
    );
}
