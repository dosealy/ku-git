import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {DiffFileBetween, ListCompareFiles} from '../../../bindings/kugit/internal/service/reposervice';
import i18n from '../../i18n';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {DiffFullscreenContext, DiffView} from './DiffView';

interface Props {
    sha1: string;
    sha2: string;
    stash?: boolean;
    close?: () => void;
}

// git diff --name-status 的状态字母 → 中文说明（截断/复制等复合状态保留原文）。
function statusLabel(status: string): string {
    if (status.startsWith('A')) return i18n.t('diff.status.added');
    if (status.startsWith('D')) return i18n.t('diff.status.deleted');
    if (status.startsWith('M')) return i18n.t('diff.status.modified');
    if (status.startsWith('R')) return i18n.t('diff.status.renamed');
    return status;
}

export function CompareView({sha1, sha2, stash, close}: Props) {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const setCompareSelection = useActiveRepoStore((s) => s.setCompareSelection);
    const [maximized,setMaximized] = useState(false);
    const [fromBase, setFromBase] = useState(false);
    const mode = stash ? "stash" : fromBase ? "base" : "direct";
    const [entries, setEntries] = useState<service.CompareEntry[] | null>(null);
    const [selected, setSelected] = useState<service.CompareEntry | null>(null);
    const [diff, setDiff] = useState<gitmodel.FileDiff | null>(null);
    const [filesLoading, setFilesLoading] = useState(false);
    const [diffLoading, setDiffLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!repoPath) return;
        let active = true;
        setEntries(null);
        setSelected(null);
        setDiff(null);
        setError(null);
        setFilesLoading(true);
        ListCompareFiles(repoPath, sha1, sha2, mode)
            .then((list) => {
                if (!active) return;
                setEntries(list ?? []);
                if (list && list.length > 0) setSelected(list[0]);
            })
            .catch((err) => active && setError(String(err)))
            .finally(() => active && setFilesLoading(false));
        return () => {active = false;};
    }, [repoPath, sha1, sha2, mode]);

    useEffect(() => {
        if (!repoPath || !selected) {
            setDiff(null);
            return;
        }
        let active = true;
        setDiffLoading(true);
        setError(null);
        setDiff(null);
        DiffFileBetween(repoPath, sha1, sha2, selected.path, selected.status === "?" ? "untracked" : mode)
            .then(d => active && setDiff(d))
            .catch(err => active && setError(String(err)))
            .finally(() => active && setDiffLoading(false));
        return () => {active = false;};
    }, [repoPath, sha1, sha2, selected, mode]);

    const viewer = <DiffView diff={diff} loading={diffLoading} embedded source={repoPath && selected ?
        {repo:repoPath,mode:selected.status === "?" ? "untracked" : mode,a:sha1,b:sha2} : undefined}/>;
    return (
        <div className={maximized ? 'compare-view stash-maximized' : 'compare-view'} onKeyDown={e => {
            if (maximized && e.key === 'Escape' && !e.defaultPrevented) setMaximized(false);
        }}>
            <div className="compare-banner">
                <span className="compare-banner-text">
                    {stash ? t('review.stash') : t('diff.compare.comparing')} {!stash && <><code>{sha1.slice(0, 7)}</code> → </>}<code>{sha2.slice(0, 7)}</code>
                    {entries ? t('diff.compare.fileCount', {count: entries.length}) : ''}
                </span>
                {!stash && <label><input type="checkbox" checked={fromBase} onChange={e => setFromBase(e.target.checked)} />{t('review.fromBase')}</label>}
                {stash && <button title={t(maximized ? 'filehistory.restoreTitle' : 'split.fullscreen')}
                    onClick={() => setMaximized(v => !v)}>⛶</button>}
                <button className="compare-exit" title={t('diff.compare.exitTitle')} onClick={close ?? (() => setCompareSelection(null))}>
                    {t('diff.compare.exit')}
                </button>
            </div>
            {error && <div className="diff-banner">{error}</div>}
            {filesLoading && <div className="compare-files">{t('common.loading')}</div>}
            {entries && entries.length === 0 && <div className="diff-banner">{t('diff.compare.noDifferences')}</div>}
            <div className={stash ? "stash-review" : "compare-content"}>
                {entries && entries.length > 0 && (
                    <div className="compare-files">
                        {entries.map((e) => (
                            <button
                                key={e.status + e.path}
                                className={`compare-file-chip ${selected === e ? 'selected' : ''}`}
                                aria-pressed={selected === e}
                                title={e.path}
                                onClick={() => setSelected(e)}
                            >
                                <span className="compare-file-status">{e.status === "?" ? t("review.untracked") : statusLabel(e.status)}</span>
                                <span className="compare-file-path">{e.path}</span>
                            </button>
                        ))}
                    </div>
                )}
                {stash ? <div className="stash-diff"><DiffFullscreenContext.Provider value={maximized}>{viewer}</DiffFullscreenContext.Provider></div> : viewer}
            </div>
        </div>
    );
}
