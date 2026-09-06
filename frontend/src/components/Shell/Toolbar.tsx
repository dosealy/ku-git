import {Fragment, useState, type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import {
    AbortMerge,
    Fetch,
    Merge as MergeService,
    Pull,
    Push,
} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useAsk} from '../../state/askStore';
import {addRepoWithInit} from '../../actions/repoActions';
import {useBranchTreeStore} from '../../state/branchTreeStore';
import {useLayoutStore} from '../../state/layoutStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {useProgressStore} from '../../state/progressStore';
import {useStageActionStore} from '../../state/stageActionStore';
import {useStageSelectionStore} from '../../state/stageSelectionStore';
import {showPanel} from './panelActions';
import {MergeConfirmDialog} from './MergeConfirmDialog';
import {formatError} from '../../i18n/formatError';
import {
    ArrowDownIcon,
    ArrowUpIcon,
    BranchIcon,
    CheckIcon,
    CloseIcon,
    CommitIcon,
    DiffIcon,
    DiscardIcon,
    FetchIcon,
    FileIcon,
    FolderIcon,
    FolderPlusIcon,
    FolderTreeIcon,
    HistoryIcon,
    IgnoreIcon,
    InfoIcon,
    MergeAbortIcon,
    MergeIcon,
    MinusIcon,
    PlusIcon,
    RefreshIcon,
    TrashIcon,
} from './Icons';

interface ToolbarButton {
    icon: ReactNode;
    title: string;
    onClick?: () => void;
    disabled?: boolean;
    text?: string;
    danger?: boolean;
}

export function Toolbar() {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const summary = useActiveRepoStore((s) => s.summary);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const updateSummary = useActiveRepoStore((s) => s.updateSummary);
    const selectedBranch = useBranchTreeStore((s) => s.selectedBranch);
    const clearSelectedBranch = useBranchTreeStore((s) => s.setSelectedBranch);
    const [mergeConfirm, setMergeConfirm] = useState<{source: string; sourceRemote: boolean; target: string} | null>(null);
    const model = useLayoutStore((s) => s.model);
    const setModel = useLayoutStore((s) => s.setModel);
    const log = useActivityLogStore((s) => s.log);
    const ask = useAsk();
    const activeOp = useProgressStore((s) => s.active);
    const requestStage = useStageActionStore((s) => s.requestStage);
    const requestUnstage = useStageActionStore((s) => s.requestUnstage);
    const requestDelete = useStageActionStore((s) => s.requestDelete);
    const requestCommit = useStageActionStore((s) => s.requestCommit);
    const requestIgnore = useStageActionStore((s) => s.requestIgnore);
    const requestDiscard = useStageActionStore((s) => s.requestDiscard);

    // Field-level selectors instead of subscribing to the whole store:
    // StagePanel republishes the selection summary after every status
    // refresh, and a whole-store subscription would re-render Toolbar
    // (20+ buttons) each time even when the used fields didn't change.
    const selectedCount = useStageSelectionStore((s) => s.selectedCount);
    const canCommitSelected = useStageSelectionStore((s) => s.canCommitSelected);
    const hasStagedSelected = useStageSelectionStore((s) => s.hasStagedSelected);
    const hasUnstagedSelected = useStageSelectionStore((s) => s.hasUnstagedSelected);
    const hasUntrackedSelected = useStageSelectionStore((s) => s.hasUntrackedSelected);
    const hasUnstagedChangesSelected = useStageSelectionStore((s) => s.hasUnstagedChangesSelected);
    const totalHasStaged = useStageSelectionStore((s) => s.totalHasStaged);
    const totalHasConflicts = useStageSelectionStore((s) => s.totalHasConflicts);
    const noRepo = !repoPath;
    const stageDisabled = noRepo || selectedCount === 0 || !hasUnstagedSelected;
    const unstageDisabled = noRepo || selectedCount === 0 || !hasStagedSelected;
    const deleteDisabled =
        noRepo || selectedCount === 0 || (!hasUntrackedSelected && !hasUnstagedChangesSelected);
    // 忽略按钮：只要选中了任何「能被忽略」的文件（未跟踪 / 已修改 / 已暂存且有未暂存修改）
    // 都启用。纯已暂存（不含未暂存）的文件也允许：先自动取消暂存再加 gitignore。
    const ignoreDisabled = noRepo || selectedCount === 0;
    // 放弃更改：仅对选中的已跟踪且有未暂存修改的文件有效。
    const discardDisabled = noRepo || selectedCount === 0 || !hasUnstagedChangesSelected;
    // 冲突未解决时提交必然失败（unmerged paths），先禁用；
    // 合并/cherry-pick 进行中且冲突已全部解决时，即使暂存区没有可见
    // 改动也允许提交——「用我方解决」写入的内容与 HEAD 完全一致，文件
    // 会从 git status 里消失，但 MERGE_HEAD / CHERRY_PICK_HEAD 还在，
    // 只有提交一次才能结束。变基（rebasing）除外：普通提交不推进
    // rebase，需要 --continue。
    const canConcludeOp =
        (summary?.repoState === 'merging' || summary?.repoState === 'cherry_picking') &&
        !totalHasConflicts;
    const commitDisabled =
        noRepo ||
        totalHasConflicts ||
        (!totalHasStaged && !canConcludeOp) ||
        (selectedCount > 0 && !canCommitSelected && !canConcludeOp);

    const selectTab = (tabId: string) => {
        const newModel = showPanel(model, tabId);
        if (newModel) setModel(newModel);
    };

    const addRepo = async () => {
        await addRepoWithInit('', bumpRefresh);
    };

    const runNetworkOp = async (op: 'fetch' | 'pull' | 'push', fn: (path: string) => Promise<void>, label: string) => {
        if (!repoPath || activeOp) return;
        useProgressStore.getState().start(op);
        try {
            await fn(repoPath);
            useProgressStore.getState().finish();
            log(t('log.opDone', {op: label}));
            bumpRefresh();
        } catch (err) {
            useProgressStore.getState().fail(op, formatError(err));
            log(t('log.opFailed', {op: label, error: formatError(err)}));
            // 拉取/合并冲突以错误返回，但仓库状态已变（MERGE_HEAD、
            // 冲突文件……）——失败分支同样刷新，冲突列表才能立刻出现。
            bumpRefresh();
        }
    };

    const runUserOp = async (op: string, fn: () => Promise<unknown>, label: string) => {
        if (!repoPath || activeOp) return;
        useProgressStore.getState().start(op);
        try {
            const result = await fn();
            useProgressStore.getState().finish();
            log(t('log.opDone', {op: label}));
            // AbortMerge returns an updated RepoSummary; merge that into the
            // store so the "merging" state badge disappears immediately.
            if (result && typeof result === 'object' && 'branch' in (result as Record<string, unknown>)) {
                updateSummary(result as Parameters<typeof updateSummary>[0]);
            }
            bumpRefresh();
        } catch (err) {
            useProgressStore.getState().fail(op, formatError(err));
            log(t('log.opFailed', {op: label, error: formatError(err)}));
            // 合并冲突等"预期失败"同样改变了仓库状态，必须刷新。
            bumpRefresh();
        }
    };

    const startMerge = () => {
        if (!repoPath || activeOp) return;
        // The merge source is whichever branch the user clicked in the
        // branch tree; the target is the currently checked-out branch.
        // Refusing to merge into HEAD with HEAD itself as the source
        // prevents the no-op "git merge dev" while on dev.
        if (!selectedBranch) {
            log(t('log.selectSourceBranch'));
            return;
        }
        if (isMerging) return;
        const target = summary?.branch;
        if (!target) {
            log(t('log.noHeadBranch'));
            return;
        }
        if (selectedBranch.name === target) {
            log(t('log.sourceEqualsTarget', {name: target}));
            return;
        }
        setMergeConfirm({source: selectedBranch.name, sourceRemote: selectedBranch.remote, target});
    };

    const executeMerge = async () => {
        if (!repoPath || !mergeConfirm) return;
        const {source, target} = mergeConfirm;
        setMergeConfirm(null);
        runUserOp(
            'merge',
            async () => {
                await MergeService(repoPath, source);
                return null;
            },
            t('log.mergeInto', {source, target}),
        );
        // Clear the selected branch after the merge kicks off, regardless
        // of success — the user almost certainly wants to pick a fresh
        // source next time anyway, and the source branch has now been
        // merged into the target so it no longer represents the intent.
        clearSelectedBranch(null);
    };

    const cancelMerge = () => {
        setMergeConfirm(null);
    };

    const abortMerge = async () => {
        if (!repoPath || activeOp) return;
        const ok = await ask(t('toolbar.abortMergeTitle'), t('toolbar.abortMergeBody'), t('toolbar.abortMergeConfirm'));
        if (!ok) return;
        runUserOp(
            'merge-abort',
            async () => AbortMerge(repoPath),
            t('toolbar.abortMerge'),
        );
    };

    const networkOpsDisabled = !repoPath || !!activeOp;
    const isMerging = summary?.repoState === 'merging';
    const mergeButtonTitle = !repoPath
        ? t('toolbar.mergeHint.noRepo')
        : isMerging
        ? t('toolbar.mergeHint.alreadyMerging')
        : !selectedBranch
        ? t('log.selectSourceBranch')
        : selectedBranch.name === summary?.branch
        ? t('toolbar.mergeHint.sameSource')
        : t('toolbar.mergeHint.ready', {source: selectedBranch.name, target: summary?.branch ?? ''});

    const groups: ToolbarButton[][] = [
        [
            {icon: <FolderPlusIcon />, title: t('toolbar.addRepo'), onClick: addRepo},
            {icon: <RefreshIcon />, title: t('toolbar.refresh'), onClick: bumpRefresh},
        ],
        [
            {icon: <ArrowDownIcon />, title: t('toolbar.pull'), onClick: () => runNetworkOp('pull', Pull, t('toolbar.pullVerb')), disabled: networkOpsDisabled},
            {icon: <ArrowUpIcon />, title: t('toolbar.push'), onClick: () => runNetworkOp('push', Push, t('toolbar.pushVerb')), disabled: networkOpsDisabled},
            {icon: <FetchIcon />, title: t('toolbar.fetch'), onClick: () => runNetworkOp('fetch', Fetch, t('toolbar.fetchVerb')), disabled: networkOpsDisabled},
        ],
        [
            {icon: <PlusIcon />, title: t('toolbar.stageSelected'), onClick: requestStage, disabled: stageDisabled, text: t('toolbar.stageText')},
            {icon: <MinusIcon />, title: t('toolbar.unstageSelected'), onClick: requestUnstage, disabled: unstageDisabled, text: t('toolbar.unstageText')},
            {icon: <IgnoreIcon />, title: t('toolbar.ignoreSelected'), onClick: requestIgnore, disabled: ignoreDisabled, text: t('toolbar.ignoreText')},
            {icon: <DiscardIcon />, title: t('toolbar.discardSelected'), onClick: requestDiscard, disabled: discardDisabled, text: t('toolbar.discardText'), danger: true},
            {icon: <TrashIcon />, title: t('toolbar.deleteSelected'), onClick: requestDelete, disabled: deleteDisabled, text: t('toolbar.deleteText'), danger: true},
            {icon: <CommitIcon />, title: t('toolbar.commit'), onClick: requestCommit, disabled: commitDisabled, text: t('toolbar.commitText')},
            {icon: <MergeIcon />, title: mergeButtonTitle, onClick: startMerge, disabled: noRepo || !!activeOp || isMerging || !selectedBranch || selectedBranch.name === summary?.branch, text: t('toolbar.mergeText')},
            {
                icon: <MergeAbortIcon />,
                title: t('toolbar.abortMerge'),
                onClick: abortMerge,
                disabled: !isMerging,
                text: t('toolbar.abortText'),
                danger: true,
            },
        ],
        [
            {icon: <FolderIcon />, title: t('menu.view.repos'), onClick: () => selectTab('tab-repos')},
            {icon: <BranchIcon />, title: t('menu.view.branches'), onClick: () => selectTab('tab-branches')},
            {icon: <FolderTreeIcon />, title: t('menu.view.worktree'), onClick: () => selectTab('tab-worktree')},
            {icon: <FileIcon />, title: t('menu.view.stage'), onClick: () => selectTab('tab-stage')},
            {icon: <HistoryIcon />, title: t('menu.view.graph'), onClick: () => selectTab('tab-graph')},
            {icon: <DiffIcon />, title: t('menu.view.diff'), onClick: () => selectTab('tab-diff')},
            {icon: <InfoIcon />, title: t('menu.view.commitDetail'), onClick: () => selectTab('tab-commit-detail')},
        ],
    ];

    return (
        <div className="tool-bar">
            {groups.map((group, gi) => (
                <Fragment key={gi}>
                    {gi > 0 && <div className="tb-divider" />}
                    {group.map((btn) => (
                        <button
                            key={btn.title}
                            className={`icon-btn ${btn.text ? 'with-text' : ''} ${btn.danger ? 'danger' : ''}`}
                            title={btn.title}
                            disabled={btn.disabled}
                            onClick={btn.onClick}
                        >
                            <span className="icon-btn-icon">{btn.icon}</span>
                            {btn.text && <span className="icon-btn-text">{btn.text}</span>}
                        </button>
                    ))}
                </Fragment>
            ))}
            {mergeConfirm && (
                <MergeConfirmDialog
                    details={mergeConfirm}
                    onConfirm={executeMerge}
                    onCancel={cancelMerge}
                />
            )}
        </div>
    );
}
