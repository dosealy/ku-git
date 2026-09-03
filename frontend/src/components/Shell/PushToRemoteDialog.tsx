import {useEffect, useMemo, useState} from 'react';
import {ComboBox} from './ComboBox';

interface Props {
    // 本地分支名（仅用于对话框标题展示）
    localBranch: string;
    // 所有 remote 名称（用于第一项的补全候选）
    remotes: string[];
    // 远端分支候选项，例如 ["origin/main", "origin/dev", ...]
    // -- 客户端会按选中的 remote 过滤出对应的远端分支名供下拉提示。
    remoteBranches: string[];
    // 来自当前 upstream 的远端分支名（"origin/main"），用于预填默认值。
    // 找不到匹配 remote 时对话框会回退到仅显示本地分支名作为推荐名。
    defaultRemoteBranch?: string;
    onConfirm: (remote: string, remoteBranch: string) => void;
    onCancel: () => void;
}

export function PushToRemoteDialog({
    localBranch,
    remotes,
    remoteBranches,
    defaultRemoteBranch,
    onConfirm,
    onCancel,
}: Props) {
    const [remote, setRemote] = useState<string>(() => {
        if (defaultRemoteBranch) {
            const slash = defaultRemoteBranch.indexOf('/');
            if (slash > 0) {
                const r = defaultRemoteBranch.slice(0, slash);
                if (remotes.includes(r)) return r;
            }
        }
        return remotes[0] ?? '';
    });
    const [remoteBranch, setRemoteBranch] = useState<string>(() => {
        if (defaultRemoteBranch) {
            const slash = defaultRemoteBranch.indexOf('/');
            if (slash > 0) return defaultRemoteBranch.slice(slash + 1);
        }
        return localBranch;
    });

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onCancel();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onCancel]);

    // 候选远端分支名：只显示当前选中 remote 名下的分支。这样补全
    // 提示不会混进其他 remote 的同名分支，避免误选。
    const candidateBranches = useMemo(() => {
        if (!remote) return [];
        const prefix = `${remote}/`;
        const out: string[] = [];
        for (const b of remoteBranches) {
            if (b.startsWith(prefix)) out.push(b.slice(prefix.length));
        }
        return out;
    }, [remote, remoteBranches]);

    const canConfirm = remote.trim() !== '' && remoteBranch.trim() !== '';
    const confirm = () => onConfirm(remote.trim(), remoteBranch.trim());

    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>推送 {localBranch} 到远程</h3>
                <div className="modal-form">
                    <label className="modal-label">远程仓库</label>
                    <ComboBox
                        autoFocus
                        value={remote}
                        onChange={setRemote}
                        options={remotes}
                        placeholder={remotes.length > 0 ? '如 origin' : '请先在"远程"分组里添加远程仓库'}
                        emptyHint="无远程仓库"
                        onEnter={canConfirm ? confirm : undefined}
                    />

                    <label className="modal-label">远程分支名</label>
                    <ComboBox
                        value={remoteBranch}
                        onChange={setRemoteBranch}
                        options={candidateBranches}
                        placeholder="留空则与本地同名（git push <remote> <branch>）"
                        emptyHint="输入新分支名（不存在会创建）"
                        onEnter={canConfirm ? confirm : undefined}
                    />
                    <p className="modal-hint">
                        不存在的分支名会作为新分支创建；下拉列出该远程已有的分支。
                    </p>
                </div>
                <div className="modal-actions">
                    <button onClick={onCancel}>取消</button>
                    <button className="primary-btn" disabled={!canConfirm} onClick={confirm}>
                        推送
                    </button>
                </div>
            </div>
        </div>
    );
}
