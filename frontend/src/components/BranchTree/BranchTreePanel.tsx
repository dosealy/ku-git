import {useEffect, useMemo, useState} from 'react';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {
    Checkout,
    CheckoutRemote,
    CreateBranch,
    CreateTag,
    DeleteBranch,
    DeleteTag,
    FetchRemote,
    ListBranches,
    ListRemotes,
    ListStash,
    ListTags,
    Merge,
    Pull,
    PullBranch,
    PullTrackingBranch,
    PushBranch,
    PushTag,
    Rebase,
    RemoveRemote,
    RenameBranch,
    SetUpstreamToRemote,
    StashApply,
    StashDrop,
    StashPop,
    UnsetUpstreamRemote,
} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {toast} from '../../state/toastStore';
import {useBranchTreeStore} from '../../state/branchTreeStore';
import {useProgressStore} from '../../state/progressStore';
import {ConfirmDialog} from '../Shell/ConfirmDialog';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import {PushToRemoteDialog} from '../Shell/PushToRemoteDialog';
import {RemoteBranchPicker} from '../Shell/RemoteBranchPicker';

interface DeleteConfirmState {
    branch: string;
    force: boolean;
}

function groupRemoteBranches(remoteBranches: string[]): Map<string, string[]> {
    const groups = new Map<string, string[]>();
    for (const b of remoteBranches) {
        const idx = b.indexOf('/');
        const remoteName = idx === -1 ? b : b.slice(0, idx);
        const branchName = idx === -1 ? b : b.slice(idx + 1);
        if (!groups.has(remoteName)) groups.set(remoteName, []);
        groups.get(remoteName)!.push(branchName);
    }
    return groups;
}

// 领先/落后用 SmartGit 风格显示:数字在箭头外侧--
// 领先 2 >,落后 < 1,分叉 2 > < 1,与上游完全一致时显示 =。
// 与仓库树/状态栏同款。仅在分支配置了上游时才调用。
function aheadBehindText(ahead: number, behind: number): string {
    if (ahead > 0 && behind > 0) return `${ahead} > < ${behind}`;
    if (ahead > 0) return `${ahead} >`;
    if (behind > 0) return `< ${behind}`;
    return '=';
}

// 远程仓库的悬停提示:fetch 优先,若与 push 不同则同时展示 push。
function remoteTitle(remote: gitcli.Remote): string {
    const lines: string[] = [];
    if (remote.fetchUrl) lines.push(`fetch: ${remote.fetchUrl}`);
    if (remote.pushUrl && remote.pushUrl !== remote.fetchUrl) {
        lines.push(`push: ${remote.pushUrl}`);
    }
    return lines.length > 0 ? lines.join('\n') : remote.name;
}

// 贮藏时间显示：相对时间（刚刚/x 分钟前/x 小时前/日期）。
function formatStashDate(iso: string): string {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (Number.isNaN(t)) return '';
    const diff = Date.now() - t;
    const minute = 60_000;
    if (diff < minute) return '刚刚';
    if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
    if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
    return new Date(t).toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'});
}

export function BranchTreePanel() {
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const updateSummary = useActiveRepoStore((s) => s.updateSummary);
    const refreshToken = useActiveRepoStore((s) => s.refreshToken);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const log = useActivityLogStore((s) => s.log);
    const selectedBranch = useBranchTreeStore((s) => s.selectedBranch);
    const setSelectedBranch = useBranchTreeStore((s) => s.setSelectedBranch);

    const [branches, setBranches] = useState<service.BranchList | null>(null);
    const [remotes, setRemotes] = useState<gitcli.Remote[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [checkingOut, setCheckingOut] = useState<string | null>(null);
    const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
    // 排序方式：name（字母序，git 原生）或 date（最近提交时间倒序）。
    // localStorage 持久化，标签与分支共用一个开关。
    const [sortBy, setSortBy] = useState<'name' | 'date'>(() =>
        localStorage.getItem('fg-branch-sort') === 'date' ? 'date' : 'name',
    );
    const toggleSort = () => {
        setSortBy((v) => {
            const next = v === 'name' ? 'date' : 'name';
            localStorage.setItem('fg-branch-sort', next);
            return next;
        });
    };

    const [menu, setMenu] = useState<{x: number; y: number; branch: string} | null>(null);
    const [localGroupMenu, setLocalGroupMenu] = useState<{x: number; y: number} | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [creating, setCreating] = useState(false);
    const [newBranchName, setNewBranchName] = useState('');
    const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
    const [mergeConfirm, setMergeConfirm] = useState<string | null>(null);
    const [rebaseConfirm, setRebaseConfirm] = useState<string | null>(null);

    const [remoteMenu, setRemoteMenu] = useState<{x: number; y: number; name: string; url: string} | null>(null);
    const [remoteBranchMenu, setRemoteBranchMenu] = useState<{x: number; y: number; remote: string; branch: string} | null>(null);
    const [removeRemoteConfirm, setRemoveRemoteConfirm] = useState<string | null>(null);
    const [trackingPicker, setTrackingPicker] = useState<string | null>(null);
    // "推送到…" 对话框：保存待推送的本地分支（null = 关闭）。
    const [pushToRemote, setPushToRemote] = useState<string | null>(null);

    const [tags, setTags] = useState<service.TagInfo[] | null>(null);
    // 贮藏（stash）：有条目才显示分组。
    const [stashes, setStashes] = useState<gitcli.StashEntry[]>([]);
    const [stashMenu, setStashMenu] = useState<{x: number; y: number; index: number} | null>(null);
    const [tagMenu, setTagMenu] = useState<{x: number; y: number; tag: string} | null>(null);
    const [creatingTag, setCreatingTag] = useState(false);
    const [newTagName, setNewTagName] = useState('');
    const [newTagMessage, setNewTagMessage] = useState('');
    const [deleteTagConfirm, setDeleteTagConfirm] = useState<string | null>(null);
    const [pushTagRemote, setPushTagRemote] = useState<string | null>(null);

    const toggleCollapse = (key: string) => {
        setCollapsed((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    };

    const refresh = () => {
        if (!repoPath) {
            setBranches(null);
            setRemotes(null);
            setTags(null);
            setStashes([]);
            return;
        }
        setError(null);
        Promise.all([ListBranches(repoPath), ListRemotes(repoPath), ListTags(repoPath), ListStash(repoPath)])
            .then(([b, r, t, st]) => {
                setBranches(b);
                setRemotes(r);
                setTags(t ?? []);
                setStashes(st ?? []);
            })
            .catch((err) => setError(String(err)));
    };

    useEffect(refresh, [repoPath, refreshToken]);

    const checkout = async (branch: string) => {
        if (!repoPath) return;
        setCheckingOut(branch);
        try {
            const summary = await Checkout(repoPath, branch);
            if (summary) updateSummary(summary);
            log(`已切换到分支 ${branch}`);
            refresh();
        } catch (err) {
            toast.error(String(err));
        } finally {
            setCheckingOut(null);
        }
    };

    const createBranch = async () => {
        if (!repoPath || !newBranchName.trim()) {
            setCreating(false);
            return;
        }
        try {
            const result = await CreateBranch(repoPath, newBranchName.trim(), '');
            setBranches(result);
            log(`已新建分支 ${newBranchName.trim()}`);
            setNewBranchName('');
            setCreating(false);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const confirmRename = async (oldName: string) => {
        if (!repoPath || !renameValue.trim() || renameValue.trim() === oldName) {
            setRenaming(null);
            return;
        }
        try {
            const result = await RenameBranch(repoPath, oldName, renameValue.trim());
            setBranches(result);
            log(`已将分支 ${oldName} 重命名为 ${renameValue.trim()}`);
        } catch (err) {
            toast.error(String(err));
        }
        setRenaming(null);
    };

    const requestDelete = (branch: string) => {
        setMenu(null);
        setDeleteConfirm({branch, force: false});
    };

    const confirmDelete = async () => {
        if (!repoPath || !deleteConfirm) return;
        const {branch, force} = deleteConfirm;
        try {
            const result = await DeleteBranch(repoPath, branch, force);
            setBranches(result);
            log(`已删除分支 ${branch}`);
            setDeleteConfirm(null);
        } catch (err) {
            const message = String(err);
            if (!force && message.toLowerCase().includes('not fully merged')) {
                setDeleteConfirm({branch, force: true});
            } else {
                toast.error(message);
                setDeleteConfirm(null);
            }
        }
    };

    const mergeBranch = async () => {
        if (!repoPath || !mergeConfirm) return;
        const branch = mergeConfirm;
        setMergeConfirm(null);
        try {
            await Merge(repoPath, branch);
            log(`已将 ${branch} 合并到当前分支`);
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
            // 冲突是"预期失败"：MERGE_HEAD 与冲突文件已就位，必须刷新
            // 才能让文件面板立刻显示冲突列表。
            bumpRefresh();
        }
    };

    // 把当前分支变基到所选分支。冲突时 git 会停在中途——错误信息里
    // 通常带解决指引；这里提示用户可用命令行处理（界面化的冲突
    // 解决是后续工作）。
    const rebaseBranch = async () => {
        if (!repoPath || !rebaseConfirm) return;
        const branch = rebaseConfirm;
        setRebaseConfirm(null);
        try {
            await Rebase(repoPath, branch);
            log(`已将当前分支变基到 ${branch}`);
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
            log(`变基中断：请解决冲突后在命令行执行 git rebase --continue，或 git rebase --abort 放弃`);
            bumpRefresh();
        }
    };

    const checkoutRemoteBranch = async (remote: string, branch: string) => {
        if (!repoPath) return;
        const ref = `${remote}/${branch}`;
        try {
            const summary = await CheckoutRemote(repoPath, ref);
            if (summary) updateSummary(summary);
            log(`已检出远程分支 ${ref}`);
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const pullRemoteBranch = async (remote: string, branch: string) => {
        if (!repoPath) return;
        try {
            await PullBranch(repoPath, remote, branch);
            log(`已拉取 ${remote}/${branch}`);
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
            // 拉取可能产生合并冲突：失败分支也要刷新状态。
            bumpRefresh();
        }
    };

    const openRemoteBranchMenu = (e: React.MouseEvent, remote: string, branch: string) => {
        e.preventDefault();
        setRemoteBranchMenu({x: e.clientX, y: e.clientY, remote, branch});
    };

    const openMenu = (e: React.MouseEvent, branch: string) => {
        e.preventDefault();
        setMenu({x: e.clientX, y: e.clientY, branch});
    };

    const openLocalGroupMenu = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setLocalGroupMenu({x: e.clientX, y: e.clientY});
    };

    const menuItems = (branch: string, hasUpstream: boolean, isHead: boolean): ContextMenuItem[] => {
        const items: ContextMenuItem[] = [
            {
                label: '切换',
                disabled: isHead,
                title: isHead ? '已是当前分支' : `切换到 ${branch}`,
                onClick: () => {
                    setMenu(null);
                    void checkout(branch);
                },
            },
            {
                // 拉取该分支的上游：当前分支与工具栏的"拉取"一致
                // （git pull），其他分支用 fetch 快进更新该分支本身。
                label: '拉取',
                disabled: !hasUpstream,
                title: hasUpstream ? '从上游分支拉取' : '请先为该分支设置追踪分支',
                onClick: () => {
                    setMenu(null);
                    void pullFromUpstream(branch);
                },
            },
            {
                // 推送到该分支的上游（"origin/main" 中的 origin）。只有
                // 设置了上游追踪的分支才允许直接推，否则走"推送到…"
                // 让用户先选一个 remote/远端分支。
                label: '推送',
                disabled: !hasUpstream,
                title: hasUpstream ? '推送到当前的上游分支' : '请先为该分支设置追踪分支，或使用"推送到…"',
                onClick: () => {
                    setMenu(null);
                    void pushToUpstream(branch);
                },
            },
            {
                // 自定义远端仓库 + 远端分支名。哪怕该分支已设置
                // upstream，这里也能换一个目标（例如推到一个临时
                // review 分支）。当仓库里还没有任何 remote 时
                // 也会被禁用。
                label: '推送到…',
                disabled: (remotes ?? []).length === 0,
                title:
                    (remotes ?? []).length === 0
                        ? '请先在远程分组里添加远程仓库'
                        : '选择远程仓库与远端分支名后推送',
                onClick: () => {
                    setMenu(null);
                    setPushToRemote(branch);
                },
            },
            {
                label: '设置追踪分支…',
                onClick: () => setTrackingPicker(branch),
            },
        ];
        if (hasUpstream) {
            items.push({
                label: '解除追踪分支',
                onClick: () => unsetUpstream(branch),
            });
        }
        items.push({
            label: '重命名…',
            onClick: () => {
                setRenaming(branch);
                setRenameValue(branch);
            },
        });
        items.push({
            label: '合并到当前分支',
            onClick: () => setMergeConfirm(branch),
        });
        items.push({
            label: '变基到此分支',
            disabled: isHead,
            title: isHead ? '不能对当前分支自身变基' : `把当前分支的提交变基到 ${branch}`,
            onClick: () => setRebaseConfirm(branch),
        });
        items.push({label: '删除分支…', danger: true, onClick: () => requestDelete(branch)});
        return items;
    };

    const openRemoteMenu = (e: React.MouseEvent, remote: gitcli.Remote) => {
        e.preventDefault();
        setRemoteMenu({x: e.clientX, y: e.clientY, name: remote.name, url: remote.fetchUrl});
    };

    const copyToClipboard = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            log(`已复制到剪贴板：${text}`);
        } catch (err) {
            toast.error(`复制失败：${String(err)}`);
        }
    };

    const copyRemoteUrl = async (url: string) => {
        if (!url) return;
        await copyToClipboard(url);
    };

    const confirmRemoveRemote = async () => {
        if (!repoPath || !removeRemoteConfirm) return;
        try {
            const result = await RemoveRemote(repoPath, removeRemoteConfirm);
            setRemotes(result);
            log(`已删除远程仓库 ${removeRemoteConfirm}`);
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
        setRemoveRemoteConfirm(null);
    };

    const pickUpstream = async (branch: string, remoteBranch: string) => {
        if (!repoPath) return;
        try {
            const updated = await SetUpstreamToRemote(repoPath, branch, remoteBranch);
            if (updated) setBranches(updated);
            log(`已将 ${branch} 设置为跟踪 ${remoteBranch}`);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const unsetUpstream = async (branch: string) => {
        if (!repoPath) return;
        try {
            const updated = await UnsetUpstreamRemote(repoPath, branch);
            if (updated) setBranches(updated);
            log(`已解除 ${branch} 的上游追踪`);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const fetchRemote = async (remote: string) => {
        if (!repoPath) return;
        try {
            await FetchRemote(repoPath, remote);
            log(`已获取 ${remote} 的最新引用`);
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    // "推送"快捷项：从 upstream（"origin/main"）解析出 remote 名，然后
    // 显式调用 `git push <remote> <branch>`，这样无论该本地分支是否
    // 是当前 HEAD 都能推。如果该分支没有 upstream，菜单项本身就会被
    // 禁用，所以这里不用再兜底。
    const pushToUpstream = async (branch: string) => {
        if (!repoPath) return;
        const info = branches?.local.find((b) => b.name === branch);
        if (!info || !info.upstream) return;
        const slash = info.upstream.indexOf('/');
        if (slash <= 0) {
            toast.error(`无法从上游 "${info.upstream}" 解析出远程仓库名`);
            return;
        }
        const remote = info.upstream.slice(0, slash);
        runPush('push', branch, remote, branch);
    };

    // "拉取"快捷项：与 pushToUpstream 对称，从 upstream（"origin/main"）
    // 解析出远程仓库名。当前分支走 git pull（可以产生合并提交）；其他
    // 分支用 fetch refspec 快进更新该分支本身——git 原生语义保证分叉
    // （非快进）时直接报错，不会覆盖该分支上的提交。
    const pullFromUpstream = async (branch: string) => {
        if (!repoPath) return;
        const info = branches?.local.find((b) => b.name === branch);
        if (!info || !info.upstream) return;
        const slash = info.upstream.indexOf('/');
        if (slash <= 0) {
            toast.error(`无法从上游 "${info.upstream}" 解析出远程仓库名`);
            return;
        }
        const remote = info.upstream.slice(0, slash);
        const remoteBranch = info.upstream.slice(slash + 1);
        if (useProgressStore.getState().active) return;
        useProgressStore.getState().start('pull');
        try {
            if (info.isHead) {
                await Pull(repoPath);
            } else {
                await PullTrackingBranch(repoPath, remote, branch, remoteBranch);
            }
            log(`已拉取 ${info.upstream}${info.isHead ? '' : ` → ${branch}`}`);
            useProgressStore.getState().finish();
            refresh();
            bumpRefresh();
        } catch (err) {
            const message = String(err);
            useProgressStore.getState().fail('pull', message);
            toast.error(message);
            // 拉取可能产生合并冲突：失败分支也要刷新状态。
            bumpRefresh();
        }
    };

    // 通用推送：和 Toolbar 的 runNetworkOp 类似，但接收任意 remote /
    // branch 参数，并在完成后 bumbRefresh 让 ahead/behind 立刻更新。
    // 失败（如远端有新提交被拒绝）用 toast 提示，分支树保持原样。
    const runPush = async (op: string, localBranch: string, remote: string, remoteBranch: string) => {
        if (!repoPath) return;
        if (useProgressStore.getState().active) return;
        useProgressStore.getState().start(op);
        try {
            // `git push <remote> <localBranch>` 在远端默认用同名分支。
            // 如果用户指定的远端分支与本地同名，可以省略 :remoteBranch；
            // 这里始终显式传 refspec 形式，覆盖"重命名远端分支"等场景。
            await PushBranch(repoPath, remote, `${localBranch}:${remoteBranch}`);
            log(`已推送 ${localBranch} → ${remote}/${remoteBranch}`);
            useProgressStore.getState().finish();
            refresh();
            bumpRefresh();
        } catch (err) {
            const message = String(err);
            useProgressStore.getState().fail(op, message);
            toast.error(message);
        }
    };

    const createTag = async () => {
        if (!repoPath || !newTagName.trim()) {
            setCreatingTag(false);
            return;
        }
        try {
            const updated = await CreateTag(repoPath, newTagName.trim(), 'HEAD', newTagMessage.trim());
            if (updated) setTags(updated);
            log(`已创建标签 ${newTagName.trim()}`);
            setNewTagName('');
            setNewTagMessage('');
            setCreatingTag(false);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const confirmDeleteTag = async () => {
        if (!repoPath || !deleteTagConfirm) return;
        const name = deleteTagConfirm;
        try {
            const updated = await DeleteTag(repoPath, name);
            if (updated) setTags(updated);
            log(`已删除标签 ${name}`);
            setDeleteTagConfirm(null);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const pushTagTo = async (remote: string, name: string) => {
        if (!repoPath) return;
        try {
            await PushTag(repoPath, remote, name);
            log(`已将标签 ${name} 推送到 ${remote}`);
        } catch (err) {
            toast.error(String(err));
        }
    };

    // --- 贮藏（stash）操作：应用（保留）/ 弹出（移除）/ 丢弃 ---

    const applyStash = async (index: number, pop: boolean) => {
        if (!repoPath) return;
        try {
            if (pop) {
                await StashPop(repoPath, index);
                log(`已弹出贮藏 @{${index}}`);
            } else {
                await StashApply(repoPath, index);
                log(`已应用贮藏 @{${index}}（保留在列表中）`);
            }
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const dropStash = async (index: number) => {
        if (!repoPath) return;
        try {
            await StashDrop(repoPath, index);
            log(`已丢弃贮藏 @{${index}}`);
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    // 排序必须在所有早退 return 之前以 useMemo 计算，否则无仓库时
    // 跳过这些 hook、有仓库时又执行，React 会报 hooks 数量不一致（#310）。
    // 排序后的本地分支：date 模式按最近提交时间倒序（新的在上），
    // name 模式保持 git 的字母序。HEAD 分支始终置顶。
    const sortedLocal = useMemo(() => {
        const local = branches?.local ?? [];
        if (sortBy === 'name') return local;
        return [...local].sort((a, b) => {
            if (a.isHead !== b.isHead) return a.isHead ? -1 : 1;
            return (b.date ?? '').localeCompare(a.date ?? '');
        });
    }, [branches, sortBy]);

    // 排序后的标签：date 模式按创建时间倒序。
    const sortedTags = useMemo(() => {
        if (sortBy === 'name') return tags ?? [];
        return [...(tags ?? [])].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
    }, [tags, sortBy]);

    if (!repoPath) {
        return <div className="panel branch-tree-panel empty-hint">请先在左侧"仓库"面板选择一个仓库</div>;
    }

    // 这里的 error 仅指“分支数据加载失败”（refresh 的 catch）。操作失败
    // （推送/合并/检出等）不再进这里，改走右上角 toast，避免整个分支
    // 树被错误页顶掉。
    if (error) {
        return (
            <div className="panel branch-tree-panel">
                <div className="panel-error-title">分支数据加载失败：</div>
                <pre className="detail">{error}</pre>
                <button onClick={refresh}>重试</button>
            </div>
        );
    }

    if (!branches || !remotes) {
        return <div className="panel branch-tree-panel empty-hint">加载中…</div>;
    }

    const remoteBranchGroups = groupRemoteBranches(branches.remote);
    const knownRemoteNames = new Set(remotes.map((r) => r.name));
    const effectiveRemotes = [...remotes];
    for (const name of remoteBranchGroups.keys()) {
        if (!knownRemoteNames.has(name)) {
            effectiveRemotes.push({name, fetchUrl: '', pushUrl: ''} as gitcli.Remote);
        }
    }

    const headBranch = branches.local.find((b) => b.isHead)?.name ?? null;

    return (
        <div className="panel branch-tree-panel">
            <div className="panel-body">
                <div
                    className="tree-row tree-group-header"
                    onClick={() => toggleCollapse('local')}
                    onContextMenu={openLocalGroupMenu}
                >
                    <span className="chev">{collapsed.has('local') ? '▸' : '▾'}</span>
                    <span className="tree-row-main">本地</span>
                    <button
                        className="sort-toggle-btn"
                        title={sortBy === 'name' ? '当前：按名称排序。点击切换为按日期' : '当前：按日期排序。点击切换为按名称'}
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleSort();
                        }}
                    >
                        {sortBy === 'name' ? 'A-Z' : '时间'}
                    </button>
                </div>
                {!collapsed.has('local') && (
                    <ul className="tree-children">
                        {sortedLocal.map((b) =>
                            renaming === b.name ? (
                                <li key={b.name} className="tree-row">
                                    <input
                                        autoFocus
                                        value={renameValue}
                                        onChange={(e) => setRenameValue(e.target.value)}
                                        onKeyDown={(e) => e.key === 'Enter' && confirmRename(b.name)}
                                        onBlur={() => confirmRename(b.name)}
                                    />
                                </li>
                            ) : (
                                <li
                                    key={b.name}
                                    className={`tree-row branch-row ${b.isHead ? 'head' : ''} ${
                                        !b.isHead && selectedBranch?.name === b.name && !selectedBranch.remote
                                            ? 'selected'
                                            : ''
                                    }`}
                                    onClick={() => {
                                        if (b.isHead) return;
                                        setSelectedBranch({name: b.name, remote: false});
                                    }}
                                    onDoubleClick={() => !b.isHead && checkout(b.name)}
                                    onContextMenu={(e) => openMenu(e, b.name)}
                                    title={
                                        b.isHead
                                            ? '当前分支（无法作为合并源）'
                                            : selectedBranch?.name === b.name && !selectedBranch.remote
                                            ? '已选为合并源（点击工具栏的 Merge 即可发起）'
                                            : `单击选为合并源；双击切换到 ${b.name}`
                                    }
                                >
                                    <span className="chev" />
                                    <span className="branch-name">{b.name}</span>
                                    {b.upstream && (
                                        <span
                                            className={`branch-track${
                                                b.ahead === 0 && b.behind === 0 ? ' synced' : ''
                                            }`}
                                            title={
                                                b.ahead === 0 && b.behind === 0
                                                    ? `与 ${b.upstream} 一致`
                                                    : `相对 ${b.upstream}：领先 ${b.ahead}，落后 ${b.behind}`
                                            }
                                        >
                                            {aheadBehindText(b.ahead, b.behind)}
                                        </span>
                                    )}
                                    {b.upstream && <span className="branch-upstream">{b.upstream}</span>}
                                    {b.isHead && <span className="branch-badge">HEAD</span>}
                                    {checkingOut === b.name && <span className="branch-badge">切换中…</span>}
                                </li>
                            )
                        )}
                        {branches.local.length === 0 && <li className="tree-row empty">无本地分支</li>}
                    </ul>
                )}

                {effectiveRemotes.length > 0 && (
                    <ul className="tree-children">
                        {effectiveRemotes.map((r) => (
                            <li key={r.name}>
                                <div
                                    className="tree-row tree-group-header"
                                    onClick={() => toggleCollapse(`remote:${r.name}`)}
                                    onContextMenu={(e) => openRemoteMenu(e, r)}
                                    title={remoteTitle(r)}
                                >
                                    <span className="chev">{collapsed.has(`remote:${r.name}`) ? '▸' : '▾'}</span>
                                    <span className="tree-row-main">{r.name}</span>
                                </div>
                                {!collapsed.has(`remote:${r.name}`) && (
                                    <ul className="tree-children tree-children-nested">
                                        {(remoteBranchGroups.get(r.name) ?? []).map((branchName) => {
                                            const full = `${r.name}/${branchName}`;
                                            const isSelected =
                                                selectedBranch?.name === full && selectedBranch.remote;
                                            return (
                                                <li
                                                    key={branchName}
                                                    className={`tree-row branch-row ${isSelected ? 'selected' : ''}`}
                                                    onClick={() => setSelectedBranch({name: full, remote: true})}
                                                    onContextMenu={(e) => openRemoteBranchMenu(e, r.name, branchName)}
                                                    title={
                                                        isSelected
                                                            ? '已选为合并源（点击工具栏的 Merge 即可发起）'
                                                            : '单击选为合并源'
                                                    }
                                                >
                                                    <span className="chev" />
                                                    <span className="branch-name">{branchName}</span>
                                                </li>
                                            );
                                        })}
                                        {(remoteBranchGroups.get(r.name) ?? []).length === 0 && (
                                            <li className="tree-row empty">（尚无分支，试试"获取"）</li>
                                        )}
                                    </ul>
                                )}
                            </li>
                        ))}
                    </ul>
                )}

                <div className="tree-row tree-group-header" onClick={() => toggleCollapse('tag')}>
                    <span className="chev">{collapsed.has('tag') ? '▸' : '▾'}</span>
                    <span className="tree-row-main">标签</span>
                    <span className="group-actions">
                        <button
                            className="sort-toggle-btn"
                            title={sortBy === 'name' ? '当前：按名称排序。点击切换为按日期' : '当前：按日期排序。点击切换为按名称'}
                            onClick={(e) => {
                                e.stopPropagation();
                                toggleSort();
                            }}
                        >
                            {sortBy === 'name' ? 'A-Z' : '时间'}
                        </button>
                        <button
                            title="新建标签"
                            onClick={(e) => {
                                e.stopPropagation();
                                setCreatingTag(true);
                            }}
                        >
                            +
                        </button>
                    </span>
                </div>

                {!collapsed.has('tag') && (
                    <ul className="tree-children">
                        {sortedTags.map((t) => (
                            <li
                                key={t.name}
                                className="tree-row branch-row"
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setTagMenu({x: e.clientX, y: e.clientY, tag: t.name});
                                }}
                                onDoubleClick={() => checkout(t.name)}
                                title={`双击检出 ${t.name} (${t.sha.slice(0, 7)})`}
                            >
                                <span className="chev" />
                                <span className="branch-name">{t.name}</span>
                                <span className="tag-type-badge">{t.type === 'tag' ? '含说明' : '轻量'}</span>
                                <span className="branch-upstream">{t.sha.slice(0, 7)}</span>
                            </li>
                        ))}
                        {sortedTags.length === 0 && <li className="tree-row empty">无标签</li>}
                    </ul>
                )}

                {/* 贮藏：仅当存在条目时显示（用户要求）。 */}
                {stashes.length > 0 && (
                    <>
                        <div className="tree-row tree-group-header" onClick={() => toggleCollapse('stash')}>
                            <span className="chev">{collapsed.has('stash') ? '▸' : '▾'}</span>
                            <span className="tree-row-main">贮藏</span>
                            <span className="group-count">{stashes.length}</span>
                        </div>
                        {!collapsed.has('stash') && (
                            <ul className="tree-children">
                                {stashes.map((s) => (
                                    <li
                                        key={s.index}
                                        className="tree-row branch-row"
                                        onContextMenu={(e) => {
                                            e.preventDefault();
                                            setStashMenu({x: e.clientX, y: e.clientY, index: s.index});
                                        }}
                                        title={`${s.branchName || '未知分支'} · ${s.description || ''} · ${s.sha.slice(0, 7)}`}
                                    >
                                        <span className="chev" />
                                        <span className="branch-name">{s.description || s.sha.slice(0, 7)}</span>
                                        <span className="branch-upstream">{formatStashDate(s.date)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                )}
            </div>

            {menu && (
                <ContextMenu
                    x={menu.x}
                    y={menu.y}
                    items={(() => {
                        const b = branches.local.find((x) => x.name === menu.branch);
                        return menuItems(menu.branch, !!b?.upstream, !!b?.isHead);
                    })()}
                    onClose={() => setMenu(null)}
                />
            )}

            {remoteMenu && (
                <ContextMenu
                    x={remoteMenu.x}
                    y={remoteMenu.y}
                    items={[
                        {
                            label: '复制地址',
                            disabled: !remoteMenu.url,
                            onClick: () => {
                                const url = remoteMenu.url;
                                setRemoteMenu(null);
                                void copyRemoteUrl(url);
                            },
                        },
                        {
                            label: '删除远程仓库…',
                            danger: true,
                            onClick: () => setRemoveRemoteConfirm(remoteMenu.name),
                        },
                    ]}
                    onClose={() => setRemoteMenu(null)}
                />
            )}

            {remoteBranchMenu && (
                <ContextMenu
                    x={remoteBranchMenu.x}
                    y={remoteBranchMenu.y}
                    items={[
                        {
                            label: '合并到当前分支',
                            onClick: () => setMergeConfirm(`${remoteBranchMenu.remote}/${remoteBranchMenu.branch}`),
                        },
                        {
                            label: '检出',
                            onClick: () => checkoutRemoteBranch(remoteBranchMenu.remote, remoteBranchMenu.branch),
                        },
                        {
                            label: '拉取',
                            onClick: () => pullRemoteBranch(remoteBranchMenu.remote, remoteBranchMenu.branch),
                        },
                        {
                            label: '获取',
                            onClick: () => {
                                const {remote} = remoteBranchMenu;
                                setRemoteBranchMenu(null);
                                void fetchRemote(remote);
                            },
                        },
                    ]}
                    onClose={() => setRemoteBranchMenu(null)}
                />
            )}

            {tagMenu && (
                <ContextMenu
                    x={tagMenu.x}
                    y={tagMenu.y}
                    items={[
                        {
                            label: '检出此标签',
                            onClick: () => {
                                const {tag} = tagMenu;
                                setTagMenu(null);
                                void checkout(tag);
                            },
                        },
                        {
                            label: '推送到…',
                            onClick: () => {
                                setPushTagRemote(tagMenu.tag);
                                setTagMenu(null);
                            },
                        },
                        {
                            label: '删除标签…',
                            danger: true,
                            onClick: () => {
                                setDeleteTagConfirm(tagMenu.tag);
                                setTagMenu(null);
                            },
                        },
                    ]}
                    onClose={() => setTagMenu(null)}
                />
            )}

            {stashMenu && (
                <ContextMenu
                    x={stashMenu.x}
                    y={stashMenu.y}
                    items={[
                        {
                            label: '应用（保留在列表）',
                            onClick: () => {
                                const {index} = stashMenu;
                                setStashMenu(null);
                                void applyStash(index, false);
                            },
                        },
                        {
                            label: '弹出（恢复并移除）',
                            onClick: () => {
                                const {index} = stashMenu;
                                setStashMenu(null);
                                void applyStash(index, true);
                            },
                        },
                        {
                            label: '丢弃…',
                            danger: true,
                            onClick: () => {
                                const {index} = stashMenu;
                                setStashMenu(null);
                                void dropStash(index);
                            },
                        },
                    ]}
                    onClose={() => setStashMenu(null)}
                />
            )}

            {localGroupMenu && (
                <ContextMenu
                    x={localGroupMenu.x}
                    y={localGroupMenu.y}
                    items={[
                        {
                            label: '新建分支…',
                            onClick: () => {
                                setNewBranchName('');
                                setCreating(true);
                                setLocalGroupMenu(null);
                            },
                        },
                    ]}
                    onClose={() => setLocalGroupMenu(null)}
                />
            )}

            {mergeConfirm && (
                <ConfirmDialog
                    title="合并分支"
                    message={`确定要将 ${mergeConfirm} 合并到当前分支${headBranch ? `（${headBranch}）` : ''}吗？`}
                    confirmLabel="合并"
                    onConfirm={mergeBranch}
                    onCancel={() => setMergeConfirm(null)}
                />
            )}

            {rebaseConfirm && (
                <ConfirmDialog
                    title="变基分支"
                    message={`确定要将当前分支${headBranch ? `（${headBranch}）` : ''}变基到 ${rebaseConfirm} 吗？当前分支独有的提交会被逐一重放到 ${rebaseConfirm} 之上，提交 SHA 将发生改变。若已推送到远程，之后需要强制推送。`}
                    confirmLabel="变基"
                    onConfirm={rebaseBranch}
                    onCancel={() => setRebaseConfirm(null)}
                />
            )}

            {deleteConfirm && !deleteConfirm.force && (
                <ConfirmDialog
                    title="删除分支"
                    message={`确定要删除分支 ${deleteConfirm.branch} 吗？`}
                    confirmLabel="删除"
                    onConfirm={confirmDelete}
                    onCancel={() => setDeleteConfirm(null)}
                />
            )}
            {deleteConfirm && deleteConfirm.force && (
                <ConfirmDialog
                    title="分支未完全合并"
                    message={`分支 ${deleteConfirm.branch} 尚未完全合并到当前分支，强制删除后其中未合并的提交将无法通过分支找回。确定要强制删除吗？`}
                    confirmLabel="强制删除"
                    onConfirm={confirmDelete}
                    onCancel={() => setDeleteConfirm(null)}
                />
            )}

            {removeRemoteConfirm && (
                <ConfirmDialog
                    title="删除远程仓库"
                    message={`确定要删除远程仓库 ${removeRemoteConfirm} 吗？这只会移除本地的远程配置，不会影响远程服务器上的仓库。`}
                    confirmLabel="删除"
                    onConfirm={confirmRemoveRemote}
                    onCancel={() => setRemoveRemoteConfirm(null)}
                />
            )}

            {trackingPicker && (
                <RemoteBranchPicker
                    title={`为 ${trackingPicker} 选择追踪的远程分支`}
                    options={branches.remote}
                    onPick={(remoteBranch) => {
                        const target = trackingPicker;
                        setTrackingPicker(null);
                        void pickUpstream(target, remoteBranch);
                    }}
                    onCancel={() => setTrackingPicker(null)}
                />
            )}

            {creatingTag && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>新建标签（在 HEAD）</h3>
                        <div className="modal-form">
                            <label className="modal-label">标签名</label>
                            <input
                                autoFocus
                                value={newTagName}
                                onChange={(e) => setNewTagName(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && newTagMessage.trim() && createTag()}
                                placeholder="如 v1.0.0"
                            />
                            <label className="modal-label">说明（留空则为轻量标签）</label>
                            <textarea
                                value={newTagMessage}
                                onChange={(e) => setNewTagMessage(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && createTag()}
                                placeholder="可选：含说明的标签（annotated）"
                                rows={3}
                            />
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setCreatingTag(false)}>取消</button>
                            <button
                                className="primary-btn"
                                onClick={createTag}
                                disabled={!newTagName.trim()}
                            >
                                创建
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {creating && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>新建本地分支</h3>
                        <div className="modal-form">
                            <label className="modal-label">分支名</label>
                            <input
                                autoFocus
                                value={newBranchName}
                                onChange={(e) => setNewBranchName(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && createBranch()}
                                placeholder="如 feature/login"
                            />
                            <p className="modal-hint">将从当前 HEAD 创建新分支</p>
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setCreating(false)}>取消</button>
                            <button
                                className="primary-btn"
                                onClick={createBranch}
                                disabled={!newBranchName.trim()}
                            >
                                创建
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {deleteTagConfirm && (
                <ConfirmDialog
                    title="删除标签"
                    message={`确定要删除本地标签 ${deleteTagConfirm} 吗？远程上的同名标签不会被删除。`}
                    confirmLabel="删除"
                    onConfirm={confirmDeleteTag}
                    onCancel={() => setDeleteTagConfirm(null)}
                />
            )}

            {pushTagRemote && (
                <RemoteBranchPicker
                    title={`将标签 ${pushTagRemote} 推送到…`}
                    options={remotes?.map((r) => r.name) ?? []}
                    onPick={(remote) => {
                        const name = pushTagRemote;
                        setPushTagRemote(null);
                        void pushTagTo(remote, name);
                    }}
                    onCancel={() => setPushTagRemote(null)}
                />
            )}

            {pushToRemote && (
                <PushToRemoteDialog
                    localBranch={pushToRemote}
                    remotes={remotes?.map((r) => r.name) ?? []}
                    remoteBranches={branches.remote}
                    defaultRemoteBranch={
                        branches.local.find((b) => b.name === pushToRemote)?.upstream
                    }
                    onConfirm={(remote, remoteBranch) => {
                        const local = pushToRemote;
                        setPushToRemote(null);
                        runPush('push', local, remote, remoteBranch);
                    }}
                    onCancel={() => setPushToRemote(null)}
                />
            )}
        </div>
    );
}
