import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {CommitDetail} from '../../../bindings/kugit/internal/service/reposervice';
import i18n from '../../i18n';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useCommitGraphStore} from '../../state/commitGraphStore';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import {FileHistoryDialog} from '../StagePanel/FileHistoryDialog';

function formatDate(iso: string): string {
    try {
        return new Date(iso).toLocaleString(i18n.language);
    } catch {
        return iso;
    }
}

// git show --numstat renders renames as "<old> => <new>". We want the
// caller to see the new path everywhere; the old path is informative for
// tooltips but not for the primary label.
function basename(path: string): string {
    const idx = path.lastIndexOf('/');
    return idx === -1 ? path : path.slice(idx + 1);
}

export function CommitDetailPanel() {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const selectedSHA = useCommitGraphStore((s) => s.selectedSHA);
    const selectedCommitFile = useActiveRepoStore((s) => s.selectedCommitFile);
    const setSelectedCommitFile = useActiveRepoStore((s) => s.setSelectedCommitFile);
    const [detail, setDetail] = useState<gitmodel.CommitDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [menu, setMenu] = useState<{x: number; y: number; path: string} | null>(null);
    const [historyPath, setHistoryPath] = useState<string | null>(null);

    useEffect(() => {
        if (!repoPath || !selectedSHA) {
            setDetail(null);
            return;
        }
        setError(null);
        CommitDetail(repoPath, selectedSHA)
            .then(setDetail)
            .catch((err) => setError(String(err)));
    }, [repoPath, selectedSHA]);

    if (!selectedSHA) {
        return <div className="panel empty-hint">{t('graph.detail.emptyHint')}</div>;
    }
    if (error) {
        return (
            <div className="panel">
                <pre className="detail">{error}</pre>
            </div>
        );
    }
    if (!detail) {
        return <div className="panel empty-hint">{t('common.loading')}</div>;
    }

    const {commit, files} = detail;

    return (
        <div className="panel commit-detail-panel">
            <div className="commit-detail-header">
                <div className="commit-detail-sha">{commit.sha}</div>
                <div className="commit-detail-subject">{commit.subject}</div>
                {commit.body && <div className="commit-detail-body">{commit.body}</div>}
                <div className="commit-detail-meta">
                    <span>
                        👤 {commit.author} &lt;{commit.authorEmail}&gt;
                    </span>
                    <span>📅 {formatDate(commit.authorDate)}</span>
                </div>
            </div>
            <div className="tree-row tree-group-header">
                <span className="folder-icon">📁</span>
                <span className="tree-row-main">{t('graph.detail.changedFiles', {count: files?.length ?? 0})}</span>
            </div>
            <ul className="tree-children">
                {(files ?? []).map((f) => {
                    const isSelected =
                        selectedCommitFile?.sha === commit.sha && selectedCommitFile?.path === f.path;
                    const name = basename(f.path);
                    return (
                        <li
                            key={f.path}
                            className={`tree-row commit-detail-file ${isSelected ? 'selected' : ''} ${f.binary ? 'disabled' : ''}`}
                            onClick={() => {
                                if (f.binary) return;
                                setSelectedCommitFile({sha: commit.sha, path: f.path});
                            }}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                setMenu({x: e.clientX, y: e.clientY, path: f.path});
                            }}
                            title={f.binary ? t('graph.detail.binaryTitle') : f.path}
                        >
                            <span className="tree-row-main">{name}</span>
                            {f.binary ? (
                                <span className="file-stat-binary">{t('graph.detail.binary')}</span>
                            ) : (
                                <>
                                    {f.added > 0 && <span className="file-stat-added">+{f.added}</span>}
                                    {f.deleted > 0 && <span className="file-stat-deleted">-{f.deleted}</span>}
                                </>
                            )}
                        </li>
                    );
                })}
                {(files ?? []).length === 0 && <li className="tree-row empty">{t('graph.detail.noChanges')}</li>}
            </ul>
            {menu && (
                <ContextMenu
                    x={menu.x}
                    y={menu.y}
                    items={
                        [
                            {
                                label: t('stage.menuFileHistory'),
                                title: t('stage.menuFileHistoryTitle'),
                                onClick: () => setHistoryPath(menu.path),
                            },
                        ] satisfies ContextMenuItem[]
                    }
                    onClose={() => setMenu(null)}
                />
            )}
            {historyPath && repoPath && (
                <FileHistoryDialog repoPath={repoPath} path={historyPath} onClose={() => setHistoryPath(null)} />
            )}
        </div>
    );
}
