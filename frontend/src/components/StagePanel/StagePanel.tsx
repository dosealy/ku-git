import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import i18n from '../../i18n';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {
    AmendLastCommit,
    CleanUntracked,
    Commit,
    DiscardChanges,
    MergeCommitMessage,
    OpenMergeTool,
    ResolveConflictOurs,
    ResolveConflictTheirs,
    RevealPathInExplorer,
    Stage,
    StashPush,
    Status,
    Unstage,
    UndoLastOperation,
} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {useStageActionStore} from '../../state/stageActionStore';
import {useStageSelectionStore} from '../../state/stageSelectionStore';
import {toast} from '../../state/toastStore';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import {ConfirmDialog} from '../Shell/ConfirmDialog';
import {CommitDialog} from '../Shell/CommitDialog';
import {ConflictResolveDialog} from './ConflictResolveDialog';
import {FileContentDialog} from '../FileBrowser/FileContentDialog';
import {FileHistoryDialog} from './FileHistoryDialog';
import {GitignoreDialog} from './GitignoreDialog';

function describeState(entry: gitmodel.StatusEntry): string {
    if (entry.conflicted) return i18n.t('stage.stateConflicted');
    if (entry.untracked) return i18n.t('stage.stateUntracked');
    if (entry.ignored) return i18n.t('stage.stateIgnored');
    if (entry.staged && entry.unstaged) return i18n.t('stage.statePartial');
    if (entry.staged) return i18n.t('stage.stateStaged');
    return i18n.t('stage.stateUnstaged');
}

function stateClass(entry: gitmodel.StatusEntry): string {
    if (entry.conflicted) return 'conflicted';
    if (entry.untracked) return 'untracked';
    if (entry.ignored) return 'ignored';
    if (entry.staged && entry.unstaged) return 'partial';
    if (entry.staged) return 'staged';
    return 'unstaged';
}

type PendingConfirm =
    | {kind: 'discard'; paths: string[]}
    | {kind: 'clean'; paths: string[]};

export function StagePanel() {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const selectedFile = useActiveRepoStore((s) => s.selectedFile);
    const setSelectedFile = useActiveRepoStore((s) => s.setSelectedFile);
    const refreshToken = useActiveRepoStore((s) => s.refreshToken);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const folderFilter = useActiveRepoStore((s) => s.folderFilter);
    const setFolderFilter = useActiveRepoStore((s) => s.setFolderFilter);
    const summary = useActiveRepoStore((s) => s.summary);
    const log = useActivityLogStore((s) => s.log);

    const [status, setStatus] = useState<gitmodel.StatusResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [committing, setCommitting] = useState(false);
    const [menu, setMenu] = useState<{x: number; y: number; entry: gitmodel.StatusEntry | null} | null>(null);
    const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
    const [commitOpen, setCommitOpen] = useState(false);
    // 提交对话框的预填内容（结束合并/cherry-pick 时用 git 预备的默认消息）。
    const [commitInitial, setCommitInitial] = useState({subject: '', body: ''});
    // Stash（贮藏）：名称输入弹窗（true = 打开）+ 输入中的名称 + 是否连同
    // 未跟踪文件一起贮藏（git 默认不带，需要 --include-untracked）。
    const [stashForm, setStashForm] = useState(false);
    const [stashMessage, setStashMessage] = useState('');
    const [stashIncludeUntracked, setStashIncludeUntracked] = useState(false);
    // 文件历史弹窗：显示指定路径的历史/Blame。
    const [historyPath, setHistoryPath] = useState<string | null>(null);
    const [contentPath, setContentPath] = useState<string | null>(null);
    // 撤销上次操作（reset --hard HEAD@{1}）的确认弹窗。
    const [undoConfirm, setUndoConfirm] = useState(false);
    // .gitignore 编辑弹窗。
    const [gitignoreOpen, setGitignoreOpen] = useState(false);
    // 内置冲突解决器：当前正在解决的冲突文件路径。
    const [conflictPath, setConflictPath] = useState<string | null>(null);

    const openFileHistory = (path: string) => setHistoryPath(path);

    // 右键"在资源管理器中打开"：path 是仓库相对路径，交给后端拼绝对路径
    // 并做仓库归属校验（RevealPathInExplorer 同时接受文件与目录）。
    const revealInExplorer = async (path: string) => {
        if (!repoPath) return;
        try {
            await RevealPathInExplorer(repoPath, path);
        } catch (err) {
            toast.error(String(err));
        }
    };

    // Toolbar-driven action requests. We snapshot the current request count
    // and only react to a value that's strictly larger than the last one we
    // handled, so unrelated re-renders don't replay the action.
    const stageReq = useStageActionStore((s) => s.stageRequest);
    const unstageReq = useStageActionStore((s) => s.unstageRequest);
    const deleteReq = useStageActionStore((s) => s.deleteRequest);
    const commitReq = useStageActionStore((s) => s.commitRequest);
    const discardReq = useStageActionStore((s) => s.discardRequest);
    const [handled, setHandled] = useState({stage: 0, unstage: 0, del: 0, commit: 0, discard: 0});

    // Always the latest repoPath; lets in-flight Status responses be
    // dropped when the user switched repos before they resolved (a slow
    // disk on a big repo + a quick repo switch would otherwise overwrite
    // the new repo's file list with the old repo's).
    const repoPathRef = useRef<string | null>(repoPath);
    useEffect(() => {
        repoPathRef.current = repoPath;
    }, [repoPath]);

    const refresh = () => {
        if (!repoPath) {
            setStatus(null);
            setSelectedPaths(new Set());
            return;
        }
        const path = repoPath;
        setError(null);
        Status(path)
            .then((result) => {
                if (repoPathRef.current === path) setStatus(result);
            })
            .catch((err) => {
                if (repoPathRef.current === path) setError(String(err));
            });
    };

    useEffect(refresh, [repoPath, refreshToken]);

    useEffect(() => {
        setSelectedPaths(new Set());
    }, [repoPath]);

    // The visible list: all entries, or only those under folderFilter (set
    // by clicking a folder in the repo tree). Recomputed via useMemo so
    // unrelated re-renders don't re-derive it and the selection-pruning
    // effect below can depend on a stable reference.
    const entries = useMemo(() => {
        const all = status?.entries ?? [];
        if (!folderFilter) return all;
        const prefix = `${folderFilter}/`;
        return all.filter((e) => e.path.startsWith(prefix));
    }, [status, folderFilter]);

    // Prune the selection to the *visible* list: rows hidden by the folder
    // filter must not stay selected, or a "stage selected" would silently
    // act on files the user cannot currently see. Rows that vanished from a
    // fresh status are dropped for the same reason.
    useEffect(() => {
        if (!status) return;
        const valid = new Set(entries.map((e) => e.path));
        setSelectedPaths((prev) => {
            let changed = false;
            const next = new Set<string>();
            for (const p of prev) {
                if (valid.has(p)) next.add(p);
                else changed = true;
            }
            return changed ? next : prev;
        });
    }, [entries, status]);

    // The header row is sticky inside .file-list-scroll; rows grow to
    // max-content (long paths) so the scroller scrolls horizontally. CSS
    // alone cannot size the header to the *rows'* total width (it only
    // knows its own short labels), so mirror the list's scroll width onto
    // the header's min-width here: the header background then spans the
    // full scrollable width and its columns stay in view while scrolled.
    const fileScrollRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const wrap = fileScrollRef.current;
        if (!wrap) return;
        const header = wrap.querySelector<HTMLElement>('.file-list-header');
        const list = wrap.querySelector<HTMLElement>('.file-list');
        if (!header || !list) return;
        const sync = () => {
            header.style.minWidth = `${Math.max(list.scrollWidth, wrap.clientWidth)}px`;
        };
        sync();
        const ro = new ResizeObserver(sync);
        ro.observe(wrap);
        return () => ro.disconnect();
    }, [entries, status]);

    const withRefresh = async (action: () => Promise<unknown>, logText: string) => {
        if (!repoPath) return;
        try {
            await action();
            log(logText);
            refresh();
        } catch (err) {
            setError(String(err));
        }
    };

    const stagePath = (path: string) => withRefresh(() => Stage(repoPath!, [path]), t('stage.stagedPath', {path}));
    const unstagePath = (path: string) => withRefresh(() => Unstage(repoPath!, [path]), t('stage.unstagedPath', {path}));

    const selectedEntries = entries.filter((e) => selectedPaths.has(e.path));
    const selectedCount = selectedEntries.length;

    const hasStagedSelected = selectedEntries.some((e) => e.staged);
    const hasUnstagedSelected = selectedEntries.some((e) => !e.staged);
    const hasUntrackedSelected = selectedEntries.some((e) => e.untracked);
    const hasUnstagedChangesSelected = selectedEntries.some((e) => e.unstaged && !e.untracked);
    const canCommitSelected = selectedCount > 0 && selectedEntries.every((e) => e.staged);

    const targetForStage = (): gitmodel.StatusEntry[] => {
        if (selectedCount === 0) return [];
        return selectedEntries.filter((e) => !e.staged || e.unstaged);
    };

    const targetForUnstage = (): gitmodel.StatusEntry[] => {
        if (selectedCount === 0) return [];
        return selectedEntries.filter((e) => e.staged);
    };

    const stageSelected = async () => {
        const targets = targetForStage();
        if (targets.length === 0) return;
        await withRefresh(
            () => Stage(repoPath!, targets.map((e) => e.path)),
            t('stage.stagedFiles', {count: targets.length}),
        );
    };

    const unstageSelected = async () => {
        const targets = targetForUnstage();
        if (targets.length === 0) return;
        await withRefresh(
            () => Unstage(repoPath!, targets.map((e) => e.path)),
            t('stage.unstagedFiles', {count: targets.length}),
        );
    };

    const deleteSelected = () => {
        if (selectedCount === 0) return;
        const untracked = selectedEntries.filter((e) => e.untracked).map((e) => e.path);
        const modified = selectedEntries.filter((e) => e.unstaged && !e.untracked).map((e) => e.path);
        if (untracked.length > 0) {
            setConfirm({kind: 'clean', paths: untracked});
            return;
        }
        if (modified.length > 0) {
            setConfirm({kind: 'discard', paths: modified});
        }
    };

    // 仅放弃已跟踪文件的工作区更改（不删未跟踪），与 Delete 行为解耦。
    const discardSelected = () => {
        if (selectedCount === 0) return;
        const modified = selectedEntries.filter((e) => e.unstaged && !e.untracked).map((e) => e.path);
        if (modified.length === 0) return;
        setConfirm({kind: 'discard', paths: modified});
    };

    // 合并/cherry-pick 进行中且冲突已全部解决：即使暂存区没有任何可见
    // 改动也必须能提交——「用我方解决」写入的内容与 HEAD 完全一致，
    // 文件会从 git status 里消失，但 MERGE_HEAD / CHERRY_PICK_HEAD 还
    // 在，只有提交一次（git 允许创建与 HEAD 同树的合并提交）才能结束。
    // 变基（rebasing）除外：普通提交不会推进 rebase，需要 --continue。
    const concludingOp =
        summary?.repoState === 'merging' || summary?.repoState === 'cherry_picking';

    const handleCommitClick = () => {
        const hasConflicts = (status?.entries ?? []).some((e) => e.conflicted);
        // 冲突未解决时 git commit 必然失败（unmerged paths），别开对话框。
        if (hasConflicts) return;
        if (selectedCount === 0) {
            const hasAnyStaged = (status?.entries ?? []).some((e) => e.staged);
            if (!hasAnyStaged && !concludingOp) return;
        }
        void openCommitDialog();
    };

    const openCommitDialog = async () => {
        if (!repoPath) return;
        let initialSubject = '';
        let initialBody = '';
        if (concludingOp) {
            try {
                // 用 git 预备的默认消息（"Merge branch 'x' …"）预填，去掉
                // "# Conflicts:" 之类的注释行。
                const raw = await MergeCommitMessage(repoPath);
                const lines = raw.split('\n');
                initialSubject = (lines[0] ?? '').trim();
                initialBody = lines
                    .slice(1)
                    .filter((l) => !l.trimStart().startsWith('#'))
                    .join('\n')
                    .trim();
            } catch {
                // 读不到就留空，用户自己填。
            }
        }
        setCommitInitial({subject: initialSubject, body: initialBody});
        setCommitOpen(true);
    };

    const performCommit = async (message: string, amend: boolean) => {
        if (!repoPath || !message.trim()) return;
        setCommitting(true);
        setError(null);
        try {
            if (amend) {
                // Amend：把已暂存的改动并入上一次提交并替换提交信息。
                await AmendLastCommit(repoPath, message.trim());
                log(t('stage.amendedCommit', {message: message.trim()}));
            } else {
                await Commit(repoPath, message.trim());
                log(t('stage.committed', {message: message.trim()}));
            }
            setCommitOpen(false);
            // bumpRefresh alone re-runs the status effect below; calling
            // refresh() as well would fetch Status twice back-to-back.
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        } finally {
            setCommitting(false);
        }
    };

    // --- Stash 操作：命名贮藏（Ctrl+S 或右键菜单入口）---

    const doStashPush = async () => {
        if (!repoPath) return;
        try {
            await StashPush(repoPath, stashMessage.trim(), stashIncludeUntracked);
            log(stashMessage.trim() ? t('stage.stashedNamed', {message: stashMessage.trim()}) : t('stage.stashedDefault'));
            setStashMessage('');
            setStashIncludeUntracked(false);
            setStashForm(false);
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        }
    };

    // --- 冲突解决 ---

    const resolveConflict = async (path: string, side: 'ours' | 'theirs') => {
        if (!repoPath) return;
        setError(null);
        try {
            if (side === 'ours') {
                await ResolveConflictOurs(repoPath, path);
                log(t('stage.resolvedOurs', {path}));
            } else {
                await ResolveConflictTheirs(repoPath, path);
                log(t('stage.resolvedTheirs', {path}));
            }
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        }
    };

    const openMergeTool = async () => {
        if (!repoPath) return;
        try {
            // git 以 --wait 启动合并工具：此调用会阻塞到用户在外部
            // 窗口里解决完并关闭工具才返回，所以回来后直接刷新，
            // 已解决的文件会自动出现在暂存区。
            const message = await OpenMergeTool(repoPath);
            bumpRefresh();
            log(message);
            toast.success(message);
        } catch (err) {
            toast.error(String(err));
        }
    };

    // --- 撤销上次操作（reflog 兜底）---

    const doUndo = async () => {
        if (!repoPath) return;
        setUndoConfirm(false);
        setError(null);
        try {
            const target = await UndoLastOperation(repoPath);
            log(t('stage.undoneLastOp', {sha: target.sha.slice(0, 7), action: target.action}));
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        }
    };

    // React to toolbar-driven requests. Each effect only fires when its
    // counter advances past the last value we handled.
    useEffect(() => {
        if (stageReq > handled.stage) {
            setHandled((h) => ({...h, stage: stageReq}));
            void stageSelected();
        }
    }, [stageReq, handled.stage]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (unstageReq > handled.unstage) {
            setHandled((h) => ({...h, unstage: unstageReq}));
            void unstageSelected();
        }
    }, [unstageReq, handled.unstage]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (deleteReq > handled.del) {
            setHandled((h) => ({...h, del: deleteReq}));
            deleteSelected();
        }
    }, [deleteReq, handled.del]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (commitReq > handled.commit) {
            setHandled((h) => ({...h, commit: commitReq}));
            handleCommitClick();
        }
    }, [commitReq, handled.commit]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (discardReq > handled.discard) {
            setHandled((h) => ({...h, discard: discardReq}));
            discardSelected();
        }
    }, [discardReq, handled.discard]); // eslint-disable-line react-hooks/exhaustive-deps

    // Publish the current selection / state to a global store so the
    // toolbar (which lives outside this panel) can enable / disable the
    // Stage / Unstage / Delete / Commit buttons based on what's selected.
    useEffect(() => {
        useStageSelectionStore.getState().set({
            selectedCount,
            canCommitSelected,
            hasStagedSelected,
            hasUnstagedSelected,
            hasUntrackedSelected,
            hasUnstagedChangesSelected,
            totalHasStaged: (status?.entries ?? []).some((e) => e.staged),
            totalHasConflicts: (status?.entries ?? []).some((e) => e.conflicted),
        });
    }, [
        selectedCount,
        canCommitSelected,
        hasStagedSelected,
        hasUnstagedSelected,
        hasUntrackedSelected,
        hasUnstagedChangesSelected,
        status,
    ]);

    const confirmDiscard = async () => {
        if (!confirm) return;
        const {kind, paths} = confirm;
        setConfirm(null);
        if (kind === 'discard') {
            await withRefresh(
                () => DiscardChanges(repoPath!, paths),
                t('stage.discardedLog', {count: paths.length}),
            );
        } else {
            await withRefresh(
                () => CleanUntracked(repoPath!, paths),
                t('stage.deletedLog', {count: paths.length}),
            );
        }
    };

    // Explorer-style selection model (no checkboxes):
    //   plain click  -> replace selection with this row, remember it as
    //                   the shift-range anchor
    //   ctrl+click   -> toggle this row, and move the anchor to it
    //   shift+click  -> select the range anchor..row (replacing); with
    //                   ctrl held the range is added to the current
    //                   selection instead
    //   ctrl+A / Esc -> select all / clear (handled on the focusable list)
    // The anchor is deliberately NOT the last member of the selection set:
    // after ctrl-clicking several rows, shift-click should still span from
    // the last clicked row, not from whichever row happens to sit last in
    // the set's iteration order.
    const anchorRef = useRef<string | null>(null);

    const onRowClick = (e: React.MouseEvent, entry: gitmodel.StatusEntry) => {
        const all = entries.map((en) => en.path);
        const idx = all.indexOf(entry.path);
        setSelectedPaths((prev) => {
            if (e.shiftKey) {
                const anchor = anchorRef.current;
                const a = anchor !== null ? all.indexOf(anchor) : -1;
                if (a === -1 || idx === -1) return new Set([entry.path]);
                const [lo, hi] = a < idx ? [a, idx] : [idx, a];
                const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<string>();
                for (let i = lo; i <= hi; i++) next.add(all[i]);
                return next;
            }
            if (e.ctrlKey || e.metaKey) {
                const next = new Set(prev);
                if (next.has(entry.path)) next.delete(entry.path);
                else next.add(entry.path);
                return next;
            }
            return new Set([entry.path]);
        });
        if (!e.shiftKey) anchorRef.current = entry.path;
        setSelectedFile(entry);
    };

    const onListKeyDown = (e: React.KeyboardEvent) => {
        if (entries.length === 0) return;
        if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
            // App.tsx installs a capture-phase guard that cancels the
            // native document-wide text selection for non-input targets;
            // this local preventDefault is belt-and-suspenders and keeps
            // the handler self-contained if that guard ever changes.
            // "All" means the visible (possibly folder-filtered) rows.
            e.preventDefault();
            setSelectedPaths(new Set(entries.map((en) => en.path)));
            return;
        }
        // Ctrl+S：把当前工作区更改命名贮藏。仅当列表获得焦点时触发，
        // 避免和提交对话框等输入场景的浏览器默认保存行为冲突。
        if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
            e.preventDefault();
            setStashMessage('');
            setStashIncludeUntracked(false);
            setStashForm(true);
            return;
        }
        if (e.key === 'Escape' && selectedPaths.size > 0) {
            setSelectedPaths(new Set());
        }
    };

    const openMenu = (e: React.MouseEvent, entry: gitmodel.StatusEntry | null) => {
        e.preventDefault();
        // 阻止冒泡：行级菜单触发时不再打开空白处的面板菜单。
        e.stopPropagation();
        if (!entry || entry.ignored) {
            setMenu({x: e.clientX, y: e.clientY, entry: null});
            return;
        }
        // Right-clicking outside the current selection selects that row,
        // like Explorer; right-clicking inside it keeps the whole selection
        // so batch actions (discard all selected...) stay available.
        if (!selectedPaths.has(entry.path)) {
            setSelectedPaths(new Set([entry.path]));
            anchorRef.current = entry.path;
        }
        setMenu({x: e.clientX, y: e.clientY, entry});
    };

    // 统一右键菜单：不管在行上还是空白处右键，菜单逻辑一致。
    // n=0 → 仅全局动作；n=1 → 单文件操作；n>1 → 批量操作（数量体现在 label）。
    const buildMenuItems = (): ContextMenuItem[] => {
        if (selectedCount === 0) {
            return [
                {label: t('stage.menuUndo'), title: t('stage.menuUndoTitle'), onClick: () => setUndoConfirm(true)},
                {label: t('stage.menuEditGitignore'), title: t('stage.menuEditGitignoreTitle'), onClick: () => setGitignoreOpen(true)},
            ];
        }

        const n = selectedCount;
        const single = n === 1 ? selectedEntries[0] : null;
        const items: ContextMenuItem[] = [];

        // 冲突解决（仅单文件时有意义）
        if (single?.conflicted) {
            items.push(
                {label: t('stage.menuResolveConflict'), title: t('stage.menuResolveConflictTitle'), onClick: () => setConflictPath(single.path)},
                {label: t('stage.menuResolveOurs'), title: t('stage.menuResolveOursTitle'), onClick: () => resolveConflict(single.path, 'ours')},
                {label: t('stage.menuResolveTheirs'), title: t('stage.menuResolveTheirsTitle'), onClick: () => resolveConflict(single.path, 'theirs')},
                {label: t('stage.menuMergeTool'), title: t('stage.menuMergeToolTitle'), onClick: openMergeTool},
            );
        }

        // 暂存
        const stageable = selectedEntries.filter((e) => e.unstaged && !e.untracked && !e.conflicted);
        if (stageable.length > 0) {
            items.push({label: n === 1 ? t('stage.stage') : t('stage.stageFiles', {count: stageable.length}), onClick: () => void stageSelected()});
        }
        // 取消暂存
        const unstageable = selectedEntries.filter((e) => e.staged);
        if (unstageable.length > 0) {
            items.push({label: n === 1 ? t('stage.unstage') : t('stage.unstageFiles', {count: unstageable.length}), onClick: () => void unstageSelected()});
        }
        // 贮藏（单文件入口，因为贮藏是整体操作）
        if (single && !single.conflicted) {
            items.push({label: t('stage.menuStash'), title: t('stage.menuStashTitle'), onClick: () => {setStashMessage(''); setStashIncludeUntracked(false); setStashForm(true);}});
        }
        // 文件历史（仅单文件）
        if (single) {
            items.push({label: t('stage.menuFileHistory'), title: t('stage.menuFileHistoryTitle'), onClick: () => openFileHistory(single.path)});
            items.push({label: t('filebrowser.menuContent'), title: t('filebrowser.menuContentTitle'), onClick: () => setContentPath(single.path)});
            items.push({label: t('repotree.openInExplorer'), onClick: () => revealInExplorer(single.path)});
        }
        // 放弃更改（已跟踪且有未暂存修改）
        const discardable = selectedEntries.filter((e) => e.unstaged && !e.untracked);
        if (discardable.length > 0) {
            items.push({
                label: n === 1 ? t('stage.menuDiscardOne') : t('stage.menuDiscardMany', {count: discardable.length}),
                danger: true,
                onClick: discardSelected,
            });
        }
        // 删除（未跟踪文件）
        const untrackedFiles = selectedEntries.filter((e) => e.untracked);
        if (untrackedFiles.length > 0) {
            items.push({
                label: n === 1 ? t('stage.menuDeleteOne') : t('stage.menuDeleteMany', {count: untrackedFiles.length}),
                danger: true,
                onClick: () => setConfirm({kind: 'clean', paths: untrackedFiles.map((e) => e.path)}),
            });
        }

        // 全局动作
        items.push(
            {label: t('stage.menuUndo'), title: t('stage.menuUndoTitle'), onClick: () => setUndoConfirm(true)},
            {label: t('stage.menuEditGitignore'), title: t('stage.menuEditGitignoreTitle'), onClick: () => setGitignoreOpen(true)},
        );
        return items;
    };

    if (!repoPath) {
        return <div className="panel empty-hint">{t('stage.noRepo')}</div>;
    }
    if (error) {
        return (
            <div className="panel">
                <pre className="detail">{error}</pre>
                <button onClick={refresh}>{t('common.retry')}</button>
            </div>
        );
    }
    if (!status) {
        return <div className="panel empty-hint">{t('common.loading')}</div>;
    }

    const totalHasStaged = (status.entries ?? []).some((e) => e.staged);
    // git stash 在"没有可贮藏的更改"时是静默成功（退出码 0，什么也不存），
    // 所以只能提前算好有没有东西可存，而不是靠调用后的报错来判断。
    // 未勾选"包含未跟踪文件"时，未跟踪条目不算数。
    const hasStashableChanges = (status.entries ?? []).some(
        (e) => !e.ignored && (!e.untracked || stashIncludeUntracked),
    );

    return (
        <div className="stage-panel">
            {folderFilter && (
                <div className="stage-filter-bar" title={folderFilter}>
                    <span className="stage-filter-icon" aria-hidden>▦</span>
                    <span className="stage-filter-path">{folderFilter}/</span>
                    <span className="stage-filter-count">
                        {t('stage.filterCount', {shown: entries.length, total: status.entries?.length ?? 0})}
                    </span>
                    <button className="stage-filter-clear" title={t('stage.clearFilter')} onClick={() => setFolderFilter(null)}>
                        ×
                    </button>
                </div>
            )}
            <div className="file-list-scroll" ref={fileScrollRef} onContextMenu={(e) => openMenu(e, null)}>
                <div className="file-list-header" aria-hidden>
                    <span className="file-name">{t('stage.colName')}</span>
                    <span className="state">{t('stage.colState')}</span>
                    <span className="path">{t('stage.colPath')}</span>
                </div>
                {/* tabIndex makes the list keyboard-focusable: clicking a row
                    moves focus here (Chromium focuses the nearest focusable
                    ancestor of the click target), which is what lets the
                    Ctrl+A / Escape handlers below receive keystrokes without
                    stealing them globally from dialogs and inputs. */}
                <ul className="file-list" tabIndex={0} onKeyDown={onListKeyDown}>
                {entries.length === 0 && (
                    <li className="empty">
                        {folderFilter ? t('stage.noChangesUnder', {folder: folderFilter}) : t('stage.cleanTree')}
                    </li>
                )}
                {entries.map((entry) => {
                    const checked = selectedPaths.has(entry.path);
                    const isHighlighted = selectedFile?.path === entry.path && !checked;
                    return (
                        <li
                            key={entry.path}
                            className={`${checked ? 'selected' : ''} ${isHighlighted ? 'focused' : ''}`}
                            onClick={(e) => onRowClick(e, entry)}
                            onContextMenu={(e) => openMenu(e, entry)}
                        >
                            <span className="file-name">{entry.path.split('/').pop() || entry.path}</span>
                            <span className={`state state-${stateClass(entry)}`}>{describeState(entry)}</span>
                            <span className="path">{entry.path}</span>
                        </li>
                    );
                })}
                </ul>
            </div>

            {menu && (
                <ContextMenu
                    x={menu.x}
                    y={menu.y}
                    items={buildMenuItems()}
                    onClose={() => setMenu(null)}
                />
            )}

            {confirm && (
                <ConfirmDialog
                    title={confirm.kind === 'discard' ? t('stage.confirmDiscardTitle') : t('stage.confirmDeleteTitle')}
                    message={
                        confirm.kind === 'discard'
                            ? t('stage.discardConfirmBody', {count: confirm.paths.length, paths: confirm.paths.slice(0, 8).join('\n'), more: confirm.paths.length > 8 ? t('stage.confirmMore', {count: confirm.paths.length - 8}) : ''})
                            : t('stage.deleteConfirmBody', {count: confirm.paths.length, paths: confirm.paths.slice(0, 8).join('\n'), more: confirm.paths.length > 8 ? t('stage.confirmMore', {count: confirm.paths.length - 8}) : ''})
                    }
                    confirmLabel={confirm.kind === 'discard' ? t('stage.confirmDiscardTitle') : t('common.delete')}
                    onConfirm={confirmDiscard}
                    onCancel={() => setConfirm(null)}
                />
            )}

            {commitOpen && (
                <CommitDialog
                    entries={selectedCount > 0 ? selectedEntries : entries.filter((e) => e.staged)}
                    branch={status.branch || '(detached)'}
                    onCancel={() => setCommitOpen(false)}
                    onConfirm={performCommit}
                    committing={committing}
                    initialSubject={commitInitial.subject}
                    initialBody={commitInitial.body}
                    concludingOp={concludingOp && !totalHasStaged}
                />
            )}

            {historyPath && (
                <FileHistoryDialog
                    repoPath={repoPath}
                    path={historyPath}
                    onClose={() => setHistoryPath(null)}
                />
            )}

            {contentPath && (
                <FileContentDialog repoPath={repoPath} path={contentPath} onClose={() => setContentPath(null)} />
            )}

            {conflictPath && (
                <ConflictResolveDialog
                    repoPath={repoPath}
                    path={conflictPath}
                    onClose={() => setConflictPath(null)}
                    onSaved={(p) => {
                        setConflictPath(null);
                        log(t('stage.resolvedConflict', {path: p}));
                        toast.success(t('stage.resolvedAndStaged', {path: p}));
                        bumpRefresh();
                    }}
                />
            )}

            {gitignoreOpen && (
                <GitignoreDialog
                    repoPath={repoPath}
                    onClose={() => setGitignoreOpen(false)}
                    onSaved={() => {
                        log(t('stage.gitignoreSaved'));
                        bumpRefresh();
                    }}
                />
            )}

            {undoConfirm && (
                <ConfirmDialog
                    title={t('stage.undoTitle')}
                    message={t('stage.undoConfirmBody')}
                    confirmLabel={t('stage.undoConfirmLabel')}
                    onConfirm={() => void doUndo()}
                    onCancel={() => setUndoConfirm(false)}
                />
            )}

            {stashForm && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('stage.stashFormTitle')}</h3>
                        <div className="modal-form">
                            <label className="modal-label">{t('stage.stashNameLabel')}</label>
                            <input
                                className="modal-input"
                                placeholder={t('stage.stashNamePlaceholder')}
                                value={stashMessage}
                                autoFocus
                                onChange={(e) => setStashMessage(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && hasStashableChanges) {
                                        e.preventDefault();
                                        void doStashPush();
                                    }
                                }}
                            />
                            <label className="form-check">
                                <input
                                    type="checkbox"
                                    checked={stashIncludeUntracked}
                                    onChange={(e) => setStashIncludeUntracked(e.target.checked)}
                                />
                                {t('stage.stashIncludeUntracked')}
                            </label>
                            <p className="modal-hint">
                                {t('stage.stashFormHint')}
                            </p>
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setStashForm(false)}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                disabled={!hasStashableChanges}
                                title={hasStashableChanges ? undefined : t('stage.stashNothingToSave')}
                                onClick={() => void doStashPush()}
                            >
                                {t('stage.stashAction')}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
