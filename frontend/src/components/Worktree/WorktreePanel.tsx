import {useEffect, useState} from 'react';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import {ListWorktrees, RemoveWorktree} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {WorktreeDialog} from './WorktreeDialog';

// refname "refs/heads/xxx" -> "xxx"
function shortRef(ref: string): string {
    return ref.replace(/^refs\/heads\//, '');
}

// 工作树面板（常驻，与"分支"面板并列）：列出当前仓库的所有 worktree、
// 支持移除；"新建工作树"通过弹框完成（分支下拉 + 目录名）。与仓库树
// 右键的"工作树"入口联动。
export function WorktreePanel() {
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const log = useActivityLogStore((s) => s.log);
    const [worktrees, setWorktrees] = useState<gitcli.Worktree[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [creating, setCreating] = useState(false);

    // 拉取当前仓库的工作树列表。
    const reload = (path: string) => {
        setError(null);
        ListWorktrees(path)
            .then((list) => setWorktrees(list ?? []))
            .catch((err) => setError(String(err)));
    };

    useEffect(() => {
        if (!repoPath) {
            setWorktrees(null);
            return;
        }
        reload(repoPath);
    }, [repoPath]);

    const remove = async (path: string) => {
        if (!repoPath) return;
        setBusy(true);
        setError(null);
        try {
            await RemoveWorktree(repoPath, path);
            log('已移除工作树');
            reload(repoPath);
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        } finally {
            setBusy(false);
        }
    };

    if (!repoPath) {
        return <div className="panel empty-hint">请先在左侧"仓库"面板选择一个仓库</div>;
    }

    return (
        <div className="panel worktree-panel">
            <div className="panel-body">
                <div className="panel-toolbar">
                    <button className="primary-btn" onClick={() => setCreating(true)}>
                        新建工作树…
                    </button>
                </div>
                {error && <pre className="detail">{error}</pre>}
                {worktrees === null ? (
                    <p className="modal-hint">加载中…</p>
                ) : (
                    <ul className="worktree-list">
                        {worktrees.map((w) => (
                            <li key={w.path} className="worktree-row" title={w.path}>
                                <span className="wt-info">
                                    <span className="wt-path">{w.path}</span>
                                    <span className="wt-branch">
                                        {w.bare ? '（bare）' : w.detached ? '（分离 HEAD）' : shortRef(w.branch)}
                                        {w.isMain ? ' · 主工作树' : ''}
                                    </span>
                                </span>
                                {!w.isMain && !w.bare && (
                                    <button disabled={busy} onClick={() => void remove(w.path)}>
                                        移除
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {creating && (
                <WorktreeDialog
                    repoPath={repoPath}
                    onClose={() => setCreating(false)}
                    onCreated={() => {
                        reload(repoPath);
                        bumpRefresh();
                    }}
                />
            )}
        </div>
    );
}
