import {useEffect, useRef, useState} from 'react';
import {Events} from '@wailsio/runtime';
import {useTranslation} from 'react-i18next';
import {CancelAuthPrompt, SubmitAuthCredential} from '../../../bindings/kugit/internal/service/reposervice';
import {toast} from '../../state/toastStore';

// auth:failed 事件载荷（后端 authFailedEvent；事件不走 wails 绑定生成，
// 这里手写对应接口）。host 为后端从 stderr 尽力解析的结果。
interface AuthFailedEvent {
    dir: string;
    host?: string;
    ssh?: boolean;
    command?: string;
    message: string;
}

interface PromptState {
    host: string;
    username: string;
    password: string;
    message: string;
    // true 表示这是"提交后仍被拒绝"的再次弹框：提示用户名/密码不对。
    rejected?: boolean;
}

// 认证失败全局提示：网络操作因凭据问题失败时（auth:failed 事件）：
// - SSH 公钥失败 -> toast 指引到"工具 -> 凭据与 SSH 密钥"生成/配置密钥
//   （用户名密码帮不上忙），后端也不会为此挂起重试；
// - HTTPS 失败 -> 弹输入框（host 预填、用户名/密码）。
//   "重试"保存凭据并唤醒后端挂起的原操作（克隆/推送等会自动重跑，
//   凭据经我们的 helper 供给 git）；被拒绝则 git 自动作废凭据并再次
//   触发本弹框，直到成功或"取消"（原操作以"已取消认证"收场）。
// 挂起重试是后端在原服务调用内部循环实现的，所以这里的"重试"并不
// 直接重发命令，只负责提供凭据。
export function AuthPrompt() {
    const {t} = useTranslation();
    const [prompt, setPrompt] = useState<PromptState | null>(null);
    const [busy, setBusy] = useState(false);
    // 最近一次"重试"提交的 host：紧接着的同 host 失败 = 凭据被拒。
    // 用 ref 而非 state：事件回调要立刻读到/改写它。
    const submittedHostRef = useRef<string | null>(null);
    // 同一 host 的 SSH 提示只弹一次（重试也不重复刷屏）。
    const seenSSHRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        return Events.On('auth:failed', (ev) => {
            const evt = ev.data as AuthFailedEvent;
            if (evt.ssh) {
                if (evt.host && seenSSHRef.current.has(evt.host)) return;
                if (evt.host) seenSSHRef.current.add(evt.host);
                toast.info(
                    evt.host
                        ? t('auth.sshFailedGuideHost', {host: evt.host})
                        : t('auth.sshFailedGuide')
                );
                return;
            }
            const host = evt.host ?? '';
            const rejected = submittedHostRef.current !== null && submittedHostRef.current === host;
            submittedHostRef.current = null;
            setPrompt((prev) => ({
                host: host || prev?.host || '',
                // 同 host 的失败保留用户名（大概率是对的，免得重输），
                // 换 host 则清空；密码永远清空。
                username: host && prev && prev.host === host ? prev.username : '',
                password: '',
                message: evt.message,
                rejected,
            }));
        });
    }, [t]);

    const submit = async () => {
        if (!prompt) return;
        const host = prompt.host.trim();
        const username = prompt.username.trim();
        if (!host || !username || !prompt.password) return;
        setBusy(true);
        try {
            await SubmitAuthCredential('https', host, username, prompt.password);
            // 先记 host 再关弹框：若凭据被拒，紧随其后的 auth:failed
            // 事件靠它展示"被拒绝"提示。
            submittedHostRef.current = host;
            setPrompt(null);
        } catch (err) {
            toast.error(String(err));
        } finally {
            setBusy(false);
        }
    };

    const cancel = async () => {
        setBusy(true);
        try {
            await CancelAuthPrompt();
        } catch {
            // 取消失败（如后端已无人等待）无伤大雅，忽略。
        } finally {
            submittedHostRef.current = null;
            setPrompt(null);
            setBusy(false);
        }
    };

    if (!prompt) return null;
    const canSubmit = prompt.host.trim() !== '' && prompt.username.trim() !== '' && prompt.password !== '';

    return (
        <div className="modal-overlay">
            <div className="modal auth-prompt-modal">
                <div className="modal-head">
                    <h3>{t('auth.required')}</h3>
                </div>
                <div className="modal-form">
                    {prompt.rejected ? (
                        <p className="modal-hint auth-rejected">{t('auth.rejectedHint')}</p>
                    ) : (
                        <p className="modal-hint">
                            {t('auth.hint')}
                        </p>
                    )}
                    <label className="modal-label">{t('auth.host')}</label>
                    <input
                        autoFocus
                        value={prompt.host}
                        placeholder={t('auth.hostPlaceholder')}
                        onChange={(e) => setPrompt({...prompt, host: e.target.value})}
                    />
                    <label className="modal-label">{t('auth.username')}</label>
                    <input
                        value={prompt.username}
                        placeholder={t('auth.usernamePlaceholder')}
                        onChange={(e) => setPrompt({...prompt, username: e.target.value})}
                    />
                    <label className="modal-label">{t('auth.passwordOrToken')}</label>
                    <input
                        type="password"
                        value={prompt.password}
                        placeholder={t('auth.passwordPlaceholder')}
                        onChange={(e) => setPrompt({...prompt, password: e.target.value})}
                        onKeyDown={(e) => e.key === 'Enter' && canSubmit && !busy && void submit()}
                    />
                    <pre className="detail auth-prompt-stderr" title={t('auth.failureDetails')}>{prompt.message}</pre>
                </div>
                <div className="modal-actions">
                    <div className="modal-actions-spacer" />
                    <button disabled={busy} onClick={() => void cancel()}>
                        {t('common.cancel')}
                    </button>
                    <button className="primary-btn" disabled={busy || !canSubmit} onClick={() => void submit()}>
                        {t('common.retry')}
                    </button>
                </div>
            </div>
        </div>
    );
}
