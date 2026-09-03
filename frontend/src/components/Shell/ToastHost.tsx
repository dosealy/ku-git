import {useToastStore} from '../../state/toastStore';

// 右上角通知堆栈：错误（红）需手动关闭或 10s 超时；成功（绿）/信息自动
// 消失。错误正文可滚动，保留 git 输出的 hint 等完整信息。
export function ToastHost() {
    const toasts = useToastStore((s) => s.toasts);
    const dismiss = useToastStore((s) => s.dismiss);
    if (toasts.length === 0) return null;
    return (
        <div className="toast-host">
            {toasts.map((t) => (
                <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)} title="点击关闭">
                    <pre className="toast-text">{t.text}</pre>
                    {t.kind === 'error' && <button className="toast-close">✕</button>}
                </div>
            ))}
        </div>
    );
}
