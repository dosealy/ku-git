import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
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
    const {t} = useTranslation();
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
            log(t('credentials.savedLog', {host: host.trim()}));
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
            log(t('credentials.deletedLog', {host: info.host}));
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
            toast.success(t('credentials.copiedPubKey', {name}));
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
            toast.success(t('credentials.generatedToast'));
            log(t('credentials.generatedLog', {name: keyName.trim() || 'id_ed25519_kugit'}));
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
                    <h3>{t('credentials.title')}</h3>
                    <button className="modal-close" disabled={busy} title={t('common.close')} onClick={onClose}>
                        ×
                    </button>
                </div>
                <div className="modal-tabs">
                    <button className={tab === 'creds' ? 'active' : ''} onClick={() => setTab('creds')}>
                        {t('credentials.tabCreds')}
                    </button>
                    <button className={tab === 'ssh' ? 'active' : ''} onClick={() => setTab('ssh')}>
                        {t('credentials.tabSsh')}
                    </button>
                </div>
                <div className="modal-form credentials-form">
                    {error && <pre className="detail">{error}</pre>}

                    {tab === 'creds' ? (
                        <>
                            <p className="modal-hint">
                                {t('credentials.credsHint')}
                            </p>
                            {creds === null ? (
                                <p className="modal-hint">{t('common.loading')}</p>
                            ) : creds.length === 0 ? (
                                <p className="modal-hint">{t('credentials.noCreds')}</p>
                            ) : (
                                <ul className="credentials-list">
                                    {creds.map((c) => (
                                        <li key={`${c.protocol}-${c.host}-${c.username}`} title={`${c.protocol}://${c.host}`}>
                                            <span className="cred-host">{c.host}</span>
                                            <span className="cred-user">{c.username}</span>
                                            <button
                                                disabled={busy}
                                                title={t('credentials.deleteCredTitle')}
                                                onClick={() => void removeCred(c)}
                                            >
                                                {t('common.delete')}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <div className="credentials-add-form">
                                <input placeholder={t('credentials.hostPlaceholder')} value={host} onChange={(e) => setHost(e.target.value)} />
                                <input placeholder={t('auth.username')} value={username} onChange={(e) => setUsername(e.target.value)} />
                                <input
                                    type="password"
                                    placeholder={t('credentials.passwordPlaceholder')}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && void saveCred()}
                                />
                                <button
                                    className="primary-btn"
                                    disabled={busy || !host.trim() || !username.trim() || !password}
                                    onClick={() => void saveCred()}
                                >
                                    {t('credentials.addOrUpdate')}
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <p className="modal-hint">{t('credentials.sshHint')}</p>
                            {keys === null ? (
                                <p className="modal-hint">{t('common.loading')}</p>
                            ) : keys.length === 0 ? (
                                <p className="modal-hint">{t('credentials.noKeys')}</p>
                            ) : (
                                <ul className="credentials-list">
                                    {keys.map((k) => (
                                        <li key={k.name} title={k.path}>
                                            <span className="cred-host">{k.name}</span>
                                            <span className="cred-user">
                                                {k.type}
                                                {k.comment ? ` · ${k.comment}` : ''}
                                            </span>
                                            <button disabled={busy} title={t('credentials.copyPubKeyTitle')} onClick={() => void copyKey(k.name)}>
                                                {t('credentials.copyPubKey')}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            <div className="credentials-add-form">
                                <input placeholder={t('credentials.keyNamePlaceholder')} value={keyName} onChange={(e) => setKeyName(e.target.value)} />
                                <input placeholder={t('credentials.keyCommentPlaceholder')} value={keyComment} onChange={(e) => setKeyComment(e.target.value)} />
                                <input
                                    type="password"
                                    placeholder={t('credentials.passphrasePlaceholder')}
                                    value={keyPass}
                                    onChange={(e) => setKeyPass(e.target.value)}
                                />
                                <button
                                    className="primary-btn"
                                    disabled={busy || (!keyName.trim() && !!keys?.some((k) => k.name === 'id_ed25519_kugit'))}
                                    onClick={() => void generate()}
                                >
                                    {t('credentials.generateKey')}
                                </button>
                            </div>
                            <p className="modal-hint">
                                {t('credentials.sshUsageHint')}
                            </p>
                        </>
                    )}
                </div>
                <div className="modal-actions">
                    <div className="modal-actions-spacer" />
                    <button disabled={busy} onClick={onClose}>
                        {t('common.close')}
                    </button>
                </div>
            </div>
        </div>
    );
}
