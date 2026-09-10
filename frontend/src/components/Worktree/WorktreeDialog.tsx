import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {AddWorktree, ListBranches, ListWorktrees} from '../../../bindings/kugit/internal/service/reposervice';
import {useActivityLogStore} from '../../state/activityLogStore';

// refname "refs/heads/xxx" -> "xxx"
function shortRef(ref: string): string {
    return ref.replace(/^refs\/heads\//, '');
}

// 新建工作树弹框：目标分支（下拉）+ 目录名（仓库同级的兄弟目录）。
// 分支选中后自动预填目录名（用户手动改过则不覆盖）；已被其他工作树
// 检出的分支在下拉中禁用（git 不允许重复检出）。创建成功后回调
// onCreated 让面板刷新列表，再关闭弹框。
export function WorktreeDialog({
    repoPath,
    onClose,
    onCreated,
}: {
    repoPath: string;
    onClose: () => void;
    onCreated: () => void;
}) {
    const log = useActivityLogStore((s) => s.log);
    const {t} = useTranslation();
    const [branchName, setBranchName] = useState('');
    const [dirName, setDirName] = useState('');
    const [localBranches, setLocalBranches] = useState<service.LocalBranchInfo[]>([]);
    const [remoteBranches, setRemoteBranches] = useState<string[]>([]);
    const [worktrees, setWorktrees] = useState<gitcli.Worktree[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        ListBranches(repoPath)
            .then((list) => {
                setLocalBranches(list?.local ?? []);
                setRemoteBranches(list?.remote ?? []);
            })
            .catch((err) => setError(String(err)));
        ListWorktrees(repoPath)
            .then((list) => setWorktrees(list ?? []))
            .catch(() => setWorktrees([]));
    }, [repoPath]);

    // 已被工作树检出的分支：git 不允许重复检出，下拉中禁用。
    const checkedOut = new Set(worktrees.map((w) => shortRef(w.branch)));

    // 选中分支时预填目录名（用户手动改过则不覆盖）。
    const onPickBranch = (name: string) => {
        const prevAuto = dirName.trim() === '' || dirName.trim() === branchName;
        setBranchName(name);
        if (prevAuto) setDirName(name);
    };

    const add = async () => {
        const b = branchName.trim();
        const d = dirName.trim();
        if (!b || !d) return;
        setBusy(true);
        setError(null);
        try {
            await AddWorktree(repoPath, `${repoPath}\\..\\${d}`, b);
            log(t('worktree.createdLog', {dir: d, branch: b}));
            onCreated();
            onClose();
        } catch (err) {
            setError(String(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="modal-overlay">
            <div className="modal worktree-modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-head">
                    <h3>{t('worktree.newWorktreeTitle')}</h3>
                    <button className="modal-close" disabled={busy} title={t('common.close')} onClick={onClose}>
                        ×
                    </button>
                </div>
                <div className="modal-form">
                    <label className="modal-label">{t('worktree.targetBranch')}</label>
                    <select
                        value={branchName}
                        onChange={(e) => onPickBranch(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void add()}
                    >
                        <option value="">{t('worktree.pickBranch')}</option>
                        <optgroup label={t('worktree.localBranches')}>
                            {localBranches.map((b) => (
                                <option key={b.name} value={b.name} disabled={checkedOut.has(b.name)}>
                                    {b.name}{b.isHead ? t('worktree.currentSuffix') : ''}{checkedOut.has(b.name) ? t('worktree.checkedOutSuffix') : ''}
                                </option>
                            ))}
                        </optgroup>
                        {remoteBranches.length > 0 && (
                            <optgroup label={t('worktree.remoteBranches')}>
                                {remoteBranches.map((b) => (
                                    <option key={b} value={b}>{b}</option>
                                ))}
                            </optgroup>
                        )}
                    </select>
                    <label className="modal-label">{t('worktree.dirName')}</label>
                    <input
                        placeholder={t('worktree.dirNamePlaceholder')}
                        value={dirName}
                        onChange={(e) => setDirName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && void add()}
                        autoFocus
                    />
                    <p className="modal-hint">
                        {t('worktree.hint')}
                    </p>
                    {error && <pre className="detail">{error}</pre>}
                </div>
                <div className="modal-actions">
                    <div className="modal-actions-spacer" />
                    <button disabled={busy} onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button
                        className="primary-btn"
                        disabled={busy || !branchName.trim() || !dirName.trim()}
                        onClick={() => void add()}
                    >
                        {t('common.create')}
                    </button>
                </div>
            </div>
        </div>
    );
}
