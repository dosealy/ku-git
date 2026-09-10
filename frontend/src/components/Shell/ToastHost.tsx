import {useTranslation} from 'react-i18next';
import {useToastStore} from '../../state/toastStore';

// 右上角通知堆栈：错误（红）需手动关闭或 10s 超时；成功（绿）/信息自动
// 消失。错误正文可滚动，保留 git 输出的 hint 等完整信息。
export function ToastHost() {
    const {t} = useTranslation();
    const toasts = useToastStore((s) => s.toasts);
    const dismiss = useToastStore((s) => s.dismiss);
    if (toasts.length === 0) return null;
    return (
        <div className="toast-host">
            {toasts.map((toast) => (
                <div key={toast.id} className={`toast toast-${toast.kind}`} onClick={() => dismiss(toast.id)} title={t('toast.clickToClose')}>
                    <pre className="toast-text">{toast.text}</pre>
                    {toast.kind === 'error' && <button className="toast-close">✕</button>}
                </div>
            ))}
        </div>
    );
}
