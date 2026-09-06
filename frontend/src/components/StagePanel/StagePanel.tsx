import {useEffect, useMemo, useRef, useState} from 'react';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {
    AddToGitignore,
    AmendLastCommit,
    CleanUntracked,
    Commit,
    DiscardChanges,
    MergeCommitMessage,
    OpenMergeTool,
    ResolveConflictOurs,
    ResolveConflictTheirs,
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
import {FileHistoryDialog} from './FileHistoryDialog';
import {GitignoreDialog} from './GitignoreDialog';

function describeState(entry: gitmodel.StatusEntry): string {
    if (entry.conflicted) return '冲突';
    if (entry.untracked) return '未跟踪';
    if (entry.ignored) return '已忽略';
    if (entry.staged && entry.unstaged) return '部分暂存';
    if (entry.staged) return '已暂存';
    return '未暂存';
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
    // Stash（贮藏）：名称输入弹窗（true = 打开）+ 输入中的名称。
    const [stashForm, setStashForm] = useState(false);
    const [stashMessage, setStashMessage] = useState('');
    // 文件历史弹窗：显示指定路径的历史/Blame。
    const [historyPath, setHistoryPath] = useState<string | null>(null);
    // 撤销上次操作（reset --hard HEAD@{1}）的确认弹窗。
    const [undoConfirm, setUndoConfirm] = useState(false);
    // .gitignore 编辑弹窗。
    const [gitignoreOpen, setGitignoreOpen] = useState(false);
    // 内置冲突解决器：当前正在解决的冲突文件路径。
    const [conflictPath, setConflictPath] = useState<string | null>(null);

    const openFileHistory = (path: string) => setHistoryPath(path);

    // Toolbar-driven action requests. We snapshot the current request count
    // and only react to a value that's strictly larger than the last one we
    // handled, so unrelated re-renders don't replay the action.
    const stageReq = useStageActionStore((s) => s.stageRequest);
    const unstageReq = useStageActionStore((s) => s.unstageRequest);
    const deleteReq = useStageActionStore((s) => s.deleteRequest);
    const commitReq = useStageActionStore((s) => s.commitRequest);
    const ignoreReq = useStageActionStore((s) => s.ignoreRequest);
    const discardReq = useStageActionStore((s) => s.discardRequest);
    const [handled, setHandled] = useState({stage: 0, unstage: 0, del: 0, commit: 0, ignore: 0, discard: 0});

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
    // act on files the user cannot currently see. Same reasoning as the
    // pre-filter pruning of rows that vanished from a fresh status.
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

    const stagePath = (path: string) => withRefresh(() => Stage(repoPath!, [path]), `已暂存 ${path}`);
    const unstagePath = (path: string) => withRefresh(() => Unstage(repoPath!, [path]), `已取消暂存 ${path}`);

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
            `已暂存 ${targets.length} 个文件`,
        );
    };

    const unstageSelected = async () => {
        const targets = targetForUnstage();
        if (targets.length === 0) return;
        await withRefresh(
            () => Unstage(repoPath!, targets.map((e) => e.path)),
            `已取消暂存 ${targets.length} 个文件`,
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

    // 把选中的文件加入 .gitignore。对于已暂存的文件，先自动取消暂存
    // （否则 gitignore 对它不生效），再追加 pattern。未跟踪的直接加。
    const ignoreSelected = async () => {
        if (selectedCount === 0 || !repoPath) return;
        // 纯「已暂存」条目（无未暂存修改）需要先 unstage，才可能被 .gitignore 生效。
        // 同时有 staged+unstaged 的条目，也先 unstage 全部 staged 部分。
        const stagedPaths = selectedEntries.filter((e) => e.staged).map((e) => e.path);
        const targets = selectedEntries.map((e) => e.path);
        setError(null);
        try {
            if (stagedPaths.length > 0) {
                await Unstage(repoPath, stagedPaths);
            }
            // 逐个写入（后端 AddToGitignore 是单 pattern 接口；避免重复 pattern 可在
            // 后端做，或前端这里直接顺序调。若需要批量接口以后再加 AddManyToGitignore。）
            for (const p of targets) {
                await AddToGitignore(repoPath, p);
            }
            log(`已把 ${targets.length} 个条目加入 .gitignore${stagedPaths.length > 0 ? `（已先取消暂存 ${stagedPaths.length} 个）` : ''}`);
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        }
    };

    // 忽略单个条目（右键菜单）——直接复用批量逻辑（集合只有一项）。
    const ignoreOne = async (path: string) => {
        if (!repoPath) return;
        const one = entries.find((e) => e.path === path);
        if (!one) return;
        setError(null);
        try {
            if (one.staged) await Unstage(repoPath, [path]);
            await AddToGitignore(repoPath, path);
            log(`已把 ${path} 加入 .gitignore${one.staged ? '（已先取消暂存）' : ''}`);
            bumpRefresh();
        } catch (err) {
            setError(String(err));
        }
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
                log(`已修改上一次提交：${message.trim()}`);
            } else {
                await Commit(repoPath, message.trim());
                log(`已提交：${message.trim()}`);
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
            await StashPush(repoPath, stashMessage.trim());
            log(stashMessage.trim() ? `已贮藏：${stashMessage.trim()}` : '已贮藏工作区更改');
            setStashMessage('');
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
                log(`已用我方版本解决冲突：${path}`);
            } else {
                await ResolveConflictTheirs(repoPath, path);
                log(`已用对方版本解决冲突：${path}`);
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
            log(`已撤销上次操作，回到 ${target.sha.slice(0, 7)}（${target.action}）`);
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
        if (ignoreReq > handled.ignore) {
            setHandled((h) => ({...h, ignore: ignoreReq}));
            void ignoreSelected();
        }
    }, [ignoreReq, handled.ignore]); // eslint-disable-line react-hooks/exhaustive-deps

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
                `已放弃 ${paths.length} 个文件的更改`,
            );
        } else {
            await withRefresh(
                () => CleanUntracked(repoPath!, paths),
                `已删除 ${paths.length} 个未跟踪文件`,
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
                {label: '撤销上次操作…', title: '把 HEAD 重置到上一次操作之前（reflog HEAD@{1}，硬重置）', onClick: () => setUndoConfirm(true)},
                {label: '编辑 .gitignore…', title: '编辑 .gitignore 忽略规则', onClick: () => setGitignoreOpen(true)},
            ];
        }

        const n = selectedCount;
        const single = n === 1 ? selectedEntries[0] : null;
        const items: ContextMenuItem[] = [];

        // 冲突解决（仅单文件时有意义）
        if (single?.conflicted) {
            items.push(
                {label: '解决冲突…', title: '打开内置冲突解决器：逐块选择保留哪一侧', onClick: () => setConflictPath(single.path)},
                {label: '用我方版本解决', title: '保留当前分支的版本并标记为已解决', onClick: () => resolveConflict(single.path, 'ours')},
                {label: '用对方版本解决', title: '采用被合并分支的版本并标记为已解决', onClick: () => resolveConflict(single.path, 'theirs')},
                {label: '外部合并工具', title: '启动 git 配置的合并工具手动解决', onClick: openMergeTool},
            );
        }

        // 暂存
        const stageable = selectedEntries.filter((e) => e.unstaged && !e.untracked && !e.conflicted);
        if (stageable.length > 0) {
            items.push({label: n === 1 ? '暂存' : `暂存 ${stageable.length} 个文件`, onClick: () => void stageSelected()});
        }
        // 取消暂存
        const unstageable = selectedEntries.filter((e) => e.staged);
        if (unstageable.length > 0) {
            items.push({label: n === 1 ? '取消暂存' : `取消暂存 ${unstageable.length} 个文件`, onClick: () => void unstageSelected()});
        }
        // 贮藏（单文件入口，因为贮藏是整体操作）
        if (single && !single.conflicted) {
            items.push({label: '贮藏…', title: '把当前工作区更改存入贮藏（Ctrl+S）', onClick: () => {setStashMessage(''); setStashForm(true);}});
        }
        // 文件历史（仅单文件）
        if (single) {
            items.push({label: '文件历史…', title: '查看此文件的提交历史与 Blame', onClick: () => openFileHistory(single.path)});
        }
        // 忽略
        items.push({
            label: n === 1 ? '添加到 .gitignore' : `忽略 ${n} 个文件（添加到 .gitignore）`,
            title: n === 1 ? '把此文件加入 .gitignore 忽略规则' : '已暂存的文件会先自动取消暂存，再把路径追加到 .gitignore',
            onClick: () => void ignoreSelected(),
        });
        // 放弃更改（已跟踪且有未暂存修改）
        const discardable = selectedEntries.filter((e) => e.unstaged && !e.untracked);
        if (discardable.length > 0) {
            items.push({
                label: n === 1 ? '放弃更改…' : `放弃 ${discardable.length} 个文件的更改…`,
                danger: true,
                onClick: discardSelected,
            });
        }
        // 删除（未跟踪文件）
        const untrackedFiles = selectedEntries.filter((e) => e.untracked);
        if (untrackedFiles.length > 0) {
            items.push({
                label: n === 1 ? '删除文件…' : `删除 ${untrackedFiles.length} 个未跟踪文件…`,
                danger: true,
                onClick: () => setConfirm({kind: 'clean', paths: untrackedFiles.map((e) => e.path)}),
            });
        }

        // 全局动作
        items.push(
            {label: '撤销上次操作…', title: '把 HEAD 重置到上一次操作之前（reflog HEAD@{1}，硬重置）', onClick: () => setUndoConfirm(true)},
            {label: '编辑 .gitignore…', title: '编辑 .gitignore 忽略规则', onClick: () => setGitignoreOpen(true)},
        );
        return items;
    };

    if (!repoPath) {
        return <div className="panel empty-hint">请先在左侧"仓库"面板选择一个仓库</div>;
    }
    if (error) {
        return (
            <div className="panel">
                <pre className="detail">{error}</pre>
                <button onClick={refresh}>重试</button>
            </div>
        );
    }
    if (!status) {
        return <div className="panel empty-hint">加载中…</div>;
    }

    const totalHasStaged = (status.entries ?? []).some((e) => e.staged);

    return (
        <div className="stage-panel">
            {folderFilter && (
                <div className="stage-filter-bar" title={folderFilter}>
                    <span className="stage-filter-icon" aria-hidden>▦</span>
                    <span className="stage-filter-path">{folderFilter}/</span>
                    <span className="stage-filter-count">
                        {entries.length}/{status.entries?.length ?? 0} 个变更
                    </span>
                    <button className="stage-filter-clear" title="清除目录过滤" onClick={() => setFolderFilter(null)}>
                        ×
                    </button>
                </div>
            )}
            <div className="file-list-scroll" ref={fileScrollRef} onContextMenu={(e) => openMenu(e, null)}>
                <div className="file-list-header" aria-hidden>
                    <span className="file-name">名称</span>
                    <span className="state">状态</span>
                    <span className="path">路径</span>
                </div>
                {/* tabIndex makes the list keyboard-focusable: clicking a row
                    moves focus here (Chromium focuses the nearest focusable
                    ancestor of the click target), which is what lets the
                    Ctrl+A / Escape handlers below receive keystrokes without
                    stealing them globally from dialogs and inputs. */}
                <ul className="file-list" tabIndex={0} onKeyDown={onListKeyDown}>
                {entries.length === 0 && (
                    <li className="empty">
                        {folderFilter ? `「${folderFilter}」下没有变更` : '工作区干净'}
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
                    title={confirm.kind === 'discard' ? '放弃更改' : '删除文件'}
                    message={
                        confirm.kind === 'discard'
                            ? `确定要放弃 ${confirm.paths.length} 个文件的未暂存更改吗？此操作不可撤销。\n\n${confirm.paths.slice(0, 8).join('\n')}${confirm.paths.length > 8 ? `\n…及其他 ${confirm.paths.length - 8} 个` : ''}`
                            : `确定要删除 ${confirm.paths.length} 个未跟踪文件吗？此操作不可撤销。\n\n${confirm.paths.slice(0, 8).join('\n')}${confirm.paths.length > 8 ? `\n…及其他 ${confirm.paths.length - 8} 个` : ''}`
                    }
                    confirmLabel={confirm.kind === 'discard' ? '放弃更改' : '删除'}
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

            {conflictPath && (
                <ConflictResolveDialog
                    repoPath={repoPath}
                    path={conflictPath}
                    onClose={() => setConflictPath(null)}
                    onSaved={(p) => {
                        setConflictPath(null);
                        log(`已解决冲突：${p}`);
                        toast.success(`已解决并暂存：${p}`);
                        bumpRefresh();
                    }}
                />
            )}

            {gitignoreOpen && (
                <GitignoreDialog
                    repoPath={repoPath}
                    onClose={() => setGitignoreOpen(false)}
                    onSaved={() => {
                        log('已保存 .gitignore');
                        bumpRefresh();
                    }}
                />
            )}

            {undoConfirm && (
                <ConfirmDialog
                    title="撤销上次操作"
                    message="确定要撤销吗？将把当前分支硬重置到 reflog 中 HEAD 的上一个位置（HEAD@{1}），未提交的更改会一并丢失。误操作 reset/revert 后可用此功能找回。"
                    confirmLabel="撤销"
                    onConfirm={() => void doUndo()}
                    onCancel={() => setUndoConfirm(false)}
                />
            )}

            {stashForm && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>贮藏当前更改</h3>
                        <div className="modal-form">
                            <label className="modal-label">贮藏名称</label>
                            <input
                                className="modal-input"
                                placeholder="例如：登录页改到一半"
                                value={stashMessage}
                                autoFocus
                                onChange={(e) => setStashMessage(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        void doStashPush();
                                    }
                                }}
                            />
                            <p className="modal-hint">
                                将保存全部已暂存与未暂存的更改（未跟踪文件除外）；条目会出现在左侧分支树的"贮藏"分组中。
                            </p>
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setStashForm(false)}>取消</button>
                            <button className="primary-btn" onClick={() => void doStashPush()}>
                                贮藏
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
