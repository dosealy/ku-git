import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {useTranslation} from 'react-i18next';
import {ApplyDiffHunk, DiffFile, DiffFileAtCommit} from '../../../bindings/kugit/internal/service/reposervice';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {WorkingCopyIcon, StagedCopyIcon} from '../Shell/Icons';
import {CompareView} from './CompareView';
import {Actions, type TabNode} from 'flexlayout-react';
import {DiffView, DiffFullscreenContext} from './DiffView';
import {formatError} from '../../i18n/formatError';
import {toast} from '../../state/toastStore';
import {useActiveRepoStore} from '../../state/activeRepoStore';

export function DiffViewContainer({node}: {node: TabNode}) {
    const model = node.getModel();
    const subscribe = useCallback((notify: () => void) => {
        model.addChangeListener(notify);
        return () => model.removeChangeListener(notify);
    }, [model]);
    const maximized = useSyncExternalStore(subscribe, () =>
        model.getMaximizedTabset(node.getLayoutId())?.getSelectedNode() === node);
    return <DiffFullscreenContext.Provider value={maximized}>
        <div className={maximized ? 'diff-dock-maximized' : undefined} style={maximized ? undefined : {display:'contents'}}
            onKeyDown={e => {
                if (maximized && !e.defaultPrevented && e.key === 'Escape') {
                    const tabset = model.getMaximizedTabset(node.getLayoutId());
                    if (tabset) model.doAction(Actions.maximizeToggle(tabset.getId(),node.getLayoutId()));
                }
            }}>
            <DiffPanel/>
        </div>
    </DiffFullscreenContext.Provider>;
}

function DiffPanel() {
    const repo = useActiveRepoStore(s => s.repoPath);
    const file = useActiveRepoStore(s => s.selectedFile);
    const commit = useActiveRepoStore(s => s.selectedCommitFile);
    const compare = useActiveRepoStore(s => s.compareSelection);
    if (repo && compare) return <CompareView key={repo + compare.sha1 + compare.sha2} {...compare}/>;
    const path = commit?.path ?? file?.path;
    if (!repo || !path || file?.ignored) return <DiffView diff={null} loading={false}/>;
    return <FilePatch key={JSON.stringify([repo,path,commit?.sha])} repo={repo} path={path}
        untracked={!!file?.untracked} sha={commit?.sha} initiallyStaged={!!file?.staged && !file.unstaged} editable={!!file && !file.conflicted && !file.untracked}/>;
}

function FilePatch({repo,path,sha,initiallyStaged,editable,untracked}: {
    repo:string; path:string; sha?:string; initiallyStaged:boolean; editable:boolean; untracked:boolean;
}) {
    const {t} = useTranslation();
    const refresh = useActiveRepoStore(s => s.refreshToken);
    const [staged,setStaged] = useState(initiallyStaged);
    const [diff,setDiff] = useState<gitmodel.FileDiff | null>(null);
    const [loading,setLoading] = useState(true);
    const [busy,setBusy] = useState(false);
    const [error,setError] = useState('');
    useEffect(() => {
        let active = true;
        setLoading(true);
        setError('');
        setDiff(null);
        const request = sha ? DiffFileAtCommit(repo,sha,path) : DiffFile(repo,path,staged);
        request.then(d => {if (active) setDiff(d);})
            .catch(e => {if (active) setError(formatError(e));})
            .finally(() => {if (active) setLoading(false);});
        return () => {active = false;};
    }, [repo,path,sha,staged,refresh]);

    const apply = async (index:number) => {
        if (!diff?.patchId || busy) return;
        setBusy(true);
        try { await ApplyDiffHunk(repo,path,staged,diff.patchId,index); }
        catch(e) { toast.error(formatError(e)); }
        finally {
            setBusy(false);
            useActiveRepoStore.getState().bumpRefresh();
        }
    };
    const sourceControls = editable && !sha && <div className="diff-icon-group" role="group" aria-label={t('split.source')}>
        <button className="icon-btn" title={t('review.unstaged')} aria-label={t('review.unstaged')}
            aria-pressed={!staged} disabled={busy} onClick={() => setStaged(false)}><WorkingCopyIcon/></button>
        <button className="icon-btn" title={t('review.staged')} aria-label={t('review.staged')}
            aria-pressed={staged} disabled={busy} onClick={() => setStaged(true)}><StagedCopyIcon/></button>
    </div>;
    return <DiffView sourceControls={sourceControls} path={path} error={error}
        source={{repo, mode:sha ? "commit" : untracked ? "new" : staged ? "index" : "worktree", b:sha}}
        diff={diff} loading={loading} action={editable && !sha && diff?.patchId ?
            {label:t(staged ? 'review.unstage' : 'review.stage'),busy,apply} : undefined}/>;
}
