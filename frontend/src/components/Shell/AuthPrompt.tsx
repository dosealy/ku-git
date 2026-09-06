import {useEffect, useRef, useState} from 'react';
import {Events} from '@wailsio/runtime';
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
                const where = evt.host ? `（${evt.host}）` : '';
                toast.info(`SSH 认证失败${where}：请到 工具 -> 凭据与 SSH 密钥 生成密钥并把公钥添加到服务器`);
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
    }, []);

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
                    <h3>需要认证</h3>
                </div>
                <div className="modal-form">
                    {prompt.rejected ? (
                        <p className="modal-hint auth-rejected">服务器拒绝了刚才输入的凭据，请检查用户名和密码。</p>
                    ) : (
                        <p className="modal-hint">
                            git 无法完成认证。填写后点击重试，将自动继续刚才的操作；成功后凭据会被记住。
                            企业 GitLab 若开启了两步验证，请在此使用个人访问令牌（PAT）代替登录密码。
                        </p>
                    )}
                    <label className="modal-label">主机</label>
                    <input
                        autoFocus
                        value={prompt.host}
                        placeholder="例如 gitlab.com"
                        onChange={(e) => setPrompt({...prompt, host: e.target.value})}
                    />
                    <label className="modal-label">用户名</label>
                    <input
                        value={prompt.username}
                        placeholder="登录用户名"
                        onChange={(e) => setPrompt({...prompt, username: e.target.value})}
                    />
                    <label className="modal-label">密码 / 访问令牌</label>
                    <input
                        type="password"
                        value={prompt.password}
                        placeholder="密码或 PAT（本地加密存储）"
                        onChange={(e) => setPrompt({...prompt, password: e.target.value})}
                        onKeyDown={(e) => e.key === 'Enter' && canSubmit && !busy && void submit()}
                    />
                    <pre className="detail auth-prompt-stderr" title="失败详情">{prompt.message}</pre>
                </div>
                <div className="modal-actions">
                    <div className="modal-actions-spacer" />
                    <button disabled={busy} onClick={() => void cancel()}>
                        取消
                    </button>
                    <button className="primary-btn" disabled={busy || !canSubmit} onClick={() => void submit()}>
                        重试
                    </button>
                </div>
            </div>
        </div>
    );
}
