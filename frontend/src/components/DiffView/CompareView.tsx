import {useEffect, useState} from 'react';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {DiffFileBetween, ListCompareFiles} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {DiffView} from './DiffView';

interface Props {
    sha1: string;
    sha2: string;
}

// git diff --name-status 的状态字母 → 中文说明（截断/复制等复合状态保留原文）。
function statusLabel(status: string): string {
    if (status.startsWith('A')) return '新增';
    if (status.startsWith('D')) return '删除';
    if (status.startsWith('M')) return '修改';
    if (status.startsWith('R')) return '重命名';
    return status;
}

export function CompareView({sha1, sha2}: Props) {
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const setCompareSelection = useActiveRepoStore((s) => s.setCompareSelection);
    const [entries, setEntries] = useState<service.CompareEntry[] | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [diff, setDiff] = useState<gitmodel.FileDiff | null>(null);
    const [filesLoading, setFilesLoading] = useState(false);
    const [diffLoading, setDiffLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!repoPath) return;
        setSelected(null);
        setDiff(null);
        setError(null);
        setFilesLoading(true);
        ListCompareFiles(repoPath, sha1, sha2)
            .then((list) => {
                setEntries(list ?? []);
                if (list && list.length > 0) setSelected(list[0].path);
            })
            .catch((err) => setError(String(err)))
            .finally(() => setFilesLoading(false));
    }, [repoPath, sha1, sha2]);

    useEffect(() => {
        if (!repoPath || !selected) {
            setDiff(null);
            return;
        }
        setDiffLoading(true);
        DiffFileBetween(repoPath, sha1, sha2, selected)
            .then(setDiff)
            .finally(() => setDiffLoading(false));
    }, [repoPath, sha1, sha2, selected]);

    return (
        <div className="compare-view">
            <div className="compare-banner">
                <span className="compare-banner-text">
                    比较 <code>{sha1.slice(0, 7)}</code>…<code>{sha2.slice(0, 7)}</code>
                    {entries ? `（${entries.length} 个文件）` : ''}
                </span>
                <button className="compare-exit" title="退出比较，回到普通差异视图" onClick={() => setCompareSelection(null)}>
                    退出比较
                </button>
            </div>
            {error && <div className="diff-banner">{error}</div>}
            {filesLoading && <div className="compare-files">加载中…</div>}
            {entries && entries.length === 0 && <div className="diff-banner">这两个提交之间没有文件差异</div>}
            {entries && entries.length > 0 && (
                <div className="compare-files">
                    {entries.map((e) => (
                        <button
                            key={e.path}
                            className={`compare-file-chip ${selected === e.path ? 'selected' : ''}`}
                            title={e.path}
                            onClick={() => setSelected(e.path)}
                        >
                            <span className="compare-file-status">{statusLabel(e.status)}</span>
                            <span className="compare-file-path">{e.path}</span>
                        </button>
                    ))}
                </div>
            )}
            <DiffView diff={diff} loading={diffLoading} embedded/>
        </div>
    );
}
