import {useEffect, useState} from 'react';
import {
    DeleteCredential,
    GenerateSSHKey,
    ListCredentials,
    ListSSHKeys,
    ReadSSHPublicKey,
    SaveCredential,
} from '../../../bindings/kugit/internal/service/reposervice';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {useActivityLogStore} from '../../state/activityLogStore';
import {toast} from '../../state/toastStore';

// 凭据与 SSH 密钥管理弹窗（工具菜单入口），两个 tab：
// - 凭据：列出 DPAPI 加密存储的 HTTPS 凭据（认证失败弹框保存的也在其中，
//   git 认证成功后回写的也在这里），可新增/覆盖/删除；密码永不回显，
//   "添加 / 覆盖"即整条覆盖。
// - SSH 密钥：列出 ~/.ssh/*.pub，可生成 ed25519 新密钥、一键复制公钥
//   （粘贴到 GitHub/GitLab 的 SSH Keys 页）。
export function CredentialsDialog({onClose}: {onClose: () => void}) {
    const log = useActivityLogStore((s) => s.log);
    const [tab, setTab] = useState<'creds' | 'ssh'>('creds');
    const [creds, setCreds] = useState<gitcli.CredentialInfo[] | null>(null);
    const [keys, setKeys] = useState<service.SSHKeyInfo[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    // 凭据表单（新增或覆盖已有条目）。
    const [host, setHost] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');

    // SSH 生成表单。
    const [keyName, setKeyName] = useState('');
    const [keyComment, setKeyComment] = useState('');
    const [keyPass, setKeyPass] = useState('');
    const [busy, setBusy] = useState(false);

    const reload = () => {
        ListCredentials()
            .then((list) => setCreds(list ?? []))
            .catch((err) => setError(String(err)));
        ListSSHKeys()
            .then((list) => setKeys(list ?? []))
            .catch((err) => setError(String(err)));
    };

    useEffect(reload, []);

    const saveCred = async () => {
        if (!host.trim() || !username.trim() || !password) return;
        setBusy(true);
        setError(null);
        try {
            await SaveCredential('https', host.trim(), username.trim(), password);
            log(`已保存 ${host.trim()} 的凭据`);
            setHost('');
            setUsername('');
            setPassword('');
            reload();
        } catch (err) {
            setError(String(err));
        } finally {
            setBusy(false);
        }
    };

    const removeCred = async (info: gitcli.CredentialInfo) => {
        setBusy(true);
        setError(null);
        try {
            await DeleteCredential(info.protocol ?? 'https', info.host);
            log(`已删除 ${info.host} 的凭据`);
            reload();
        } catch (err) {
            setError(String(err));
        } finally {
            setBusy(false);
        }
    };

    const copyKey = async (name: string) => {
        try {
            const pub = await ReadSSHPublicKey(name);
            await navigator.clipboard.writeText(pub);
            toast.success(`已复制公钥 ${name}，粘贴到服务器的 SSH Keys 设置页即可`);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const generate = async () => {
        setBusy(true);
        setError(null);
        try {
            const pub = await GenerateSSHKey(keyName.trim(), keyComment.trim(), keyPass);
            await navigator.clipboard.writeText(pub).catch(() => undefined);
            toast.success('已生成密钥并复制公钥到剪贴板');
            log(`已生成 SSH 密钥 ${keyName.trim() || 'id_ed25519_kugit'}`);
            setKeyName('');
            setKeyComment('');
            setKeyPass('');
            reload();
        } catch (err) {
            setError(String(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="modal-overlay">
            <div className="modal credentials-modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-head">
                    <h3>凭据与 SSH 密钥</h3>
                    <button className="modal-close" disabled={busy} title="关闭" onClick={onClose}>
                        ×
                    </button>
                </div>
                <div className="modal-tabs">
                    <button className={tab === 'creds' ? 'active' : ''} onClick={() => setTab('creds')}>
                        HTTPS 凭据
                    </button>
                    <button className={tab === 'ssh' ? 'active' : ''} onClick={() => setTab('ssh')}>
                        SSH 密钥
                    </button>
                </div>
                <div className="modal-form credentials-form">
                    {error && <pre className="detail">{error}</pre>}

                    {tab === 'creds' ? (
                        <>
                            <p className="modal-hint">
                                密码本地加密存储，git 认证时自动使用；clone 等操作认证失败弹框里保存的凭据也出现在这里。
                            </p>
                            {creds === null ? (
                                <p className="modal-hint">加载中…</p>
                            ) : creds.length === 0 ? (
                                <p className="modal-hint">暂无已存凭据。认证失败时会自动弹出输入框，也可在下方手动添加。</p>
                            ) : (
                                <ul className="credentials-list">
                                    {creds.map((c) => (
                                        <li key={`${c.protocol}-${c.host}-${c.username}`} title={`${c.protocol}://${c.host}`}>
                                            <span className="cred-host">{c.host}</span>
                                            <span className="cred-user">{c.username}</span>
                                            <button
                                                disabled={busy}
                                                title="删除此凭据（git 认证失败时也会自动清除失效凭据）"
                                                onClick={() => void removeCred(c)}
                                            >
                                                删除
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <div className="credentials-add-form">
                                <input placeholder="主机（如 gitlab.com）" value={host} onChange={(e) => setHost(e.target.value)} />
                                <input placeholder="用户名" value={username} onChange={(e) => setUsername(e.target.value)} />
                                <input
                                    type="password"
                                    placeholder="密码 / PAT"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && void saveCred()}
                                />
                                <button
                                    className="primary-btn"
                                    disabled={busy || !host.trim() || !username.trim() || !password}
                                    onClick={() => void saveCred()}
                                >
                                    添加 / 覆盖
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="modal-hint">位于 ~/.ssh，用于 git@ 远程。</p>
                            {keys === null ? (
                                <p className="modal-hint">加载中…</p>
                            ) : keys.length === 0 ? (
                                <p className="modal-hint">未发现 SSH 密钥，可在下方生成。</p>
                            ) : (
                                <ul className="credentials-list">
                                    {keys.map((k) => (
                                        <li key={k.name} title={k.path}>
                                            <span className="cred-host">{k.name}</span>
                                            <span className="cred-user">
                                                {k.type}
                                                {k.comment ? ` · ${k.comment}` : ''}
                                            </span>
                                            <button disabled={busy} title="复制公钥到剪贴板" onClick={() => void copyKey(k.name)}>
                                                复制公钥
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <div className="credentials-add-form">
                                <input placeholder="名称（默认 id_ed25519_kugit）" value={keyName} onChange={(e) => setKeyName(e.target.value)} />
                                <input placeholder="备注（通常填邮箱）" value={keyComment} onChange={(e) => setKeyComment(e.target.value)} />
                                <input
                                    type="password"
                                    placeholder="口令（可空）"
                                    value={keyPass}
                                    onChange={(e) => setKeyPass(e.target.value)}
                                />
                                <button
                                    className="primary-btn"
                                    disabled={busy || (!keyName.trim() && !!keys?.some((k) => k.name === 'id_ed25519_kugit'))}
                                    onClick={() => void generate()}
                                >
                                    生成 ed25519 密钥
                                </button>
                            </div>
                            <p className="modal-hint">
                                生成后公钥会自动复制到剪贴板；把 SSH 远程地址写成 git@host:group/repo.git 即可使用新密钥。
                            </p>
                        </>
                    )}
                </div>
                <div className="modal-actions">
                    <div className="modal-actions-spacer" />
                    <button disabled={busy} onClick={onClose}>
                        关闭
                    </button>
                </div>
            </div>
        </div>
    );
}
