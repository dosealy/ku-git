import {CompareView} from '../DiffView/CompareView';
import {useEffect, useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {
    Checkout,
    CheckoutRemote,
    CreateBranch,
    CreateTag,
    DeleteBranch,
    DeleteRemoteBranch,
    DeleteRemoteTag,
    DeleteTag,
    FetchRemote,
    FetchTags,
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
import i18n from '../../i18n';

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
    if (diff < minute) return i18n.t('branchtree.justNow');
    if (diff < 60 * minute) return i18n.t('branchtree.minutesAgo', {count: Math.floor(diff / minute)});
    if (diff < 24 * 60 * minute) return i18n.t('branchtree.hoursAgo', {count: Math.floor(diff / (60 * minute))});
    return new Date(t).toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'});
}

export function BranchTreePanel() {
    const {t} = useTranslation();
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
    // 待删除的远程分支（null = 关闭确认框）。
    const [deleteRemoteBranchConfirm, setDeleteRemoteBranchConfirm] = useState<{remote: string; branch: string} | null>(null);
    const [removeRemoteConfirm, setRemoveRemoteConfirm] = useState<string | null>(null);
    const [trackingPicker, setTrackingPicker] = useState<string | null>(null);
    // "推送到…" 对话框：保存待推送的本地分支（null = 关闭）。
    const [pushToRemote, setPushToRemote] = useState<string | null>(null);

    const [tags, setTags] = useState<service.TagInfo[] | null>(null);
    // 贮藏（stash）：有条目才显示分组。
    const [stashes, setStashes] = useState<gitcli.StashEntry[]>([]);
    const [preview, setPreview] = useState<{repo:string;sha:string} | null>(null);
    const [stashMenu, setStashMenu] = useState<{x: number; y: number; index: number} | null>(null);
    const [tagMenu, setTagMenu] = useState<{x: number; y: number; tag: string} | null>(null);
    const [creatingTag, setCreatingTag] = useState(false);
    const [newTagName, setNewTagName] = useState('');
    const [newTagMessage, setNewTagMessage] = useState('');
    const [deleteTagConfirm, setDeleteTagConfirm] = useState<string | null>(null);
    const [pushTagRemote, setPushTagRemote] = useState<string | null>(null);
    // 删除远程标签分两步：先选 remote（待选的标签名），再二次确认。
    const [deleteRemoteTagPick, setDeleteRemoteTagPick] = useState<string | null>(null);
    const [deleteRemoteTagConfirm, setDeleteRemoteTagConfirm] = useState<{remote: string; tag: string} | null>(null);
    const [fetchingTags, setFetchingTags] = useState(false);
    // 获取标签时与远程冲突（同名不同提交）的本地标签名；null = 不显示确认框。
    const [tagFetchConflicts, setTagFetchConflicts] = useState<string[] | null>(null);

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
            log(t('branchtree.checkedOutBranch', {branch}));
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
            log(t('branchtree.createdBranch', {branch: newBranchName.trim()}));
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
            log(t('branchtree.renamedBranch', {oldName, newName: renameValue.trim()}));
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
            log(t('branchtree.deletedBranch', {branch}));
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

    // 删除远程分支：默认仅删除本地跟踪引用，勾选「同步删除远程」后同时删除远程仓库上的分支。
    const confirmDeleteRemoteBranch = async (alsoDeleteRemote: boolean) => {
        if (!repoPath || !deleteRemoteBranchConfirm) return;
        const {remote, branch} = deleteRemoteBranchConfirm;
        setDeleteRemoteBranchConfirm(null);
        const ref = `${remote}/${branch}`;
        try {
            const result = await DeleteRemoteBranch(repoPath, remote, branch, alsoDeleteRemote);
            setBranches(result);
            if (alsoDeleteRemote) {
                log(t('branchtree.deletedRemoteBranchOnServer', {ref}));
            } else {
                log(t('branchtree.deletedRemoteBranchLocal', {ref}));
            }
        } catch (err) {
            toast.error(String(err));
        }
    };

    const mergeBranch = async () => {
        if (!repoPath || !mergeConfirm) return;
        const branch = mergeConfirm;
        setMergeConfirm(null);
        try {
            await Merge(repoPath, branch);
            log(t('branchtree.mergedToCurrent', {branch}));
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
            // 冲突是"预期失败"：MERGE_HEAD 与冲突文件已就位，必须刷新
            // 才能让文件面板立刻显示冲突列表。
            bumpRefresh();
        }
    };

    // 把当前分支变基到所选分支。冲突时 git 会停在中途，错误信息里
    // 通常带解决指引，经 toast 展示。
    const rebaseBranch = async () => {
        if (!repoPath || !rebaseConfirm) return;
        const branch = rebaseConfirm;
        setRebaseConfirm(null);
        try {
            await Rebase(repoPath, branch);
            log(t('branchtree.rebasedTo', {branch}));
            refresh();
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
            log(t('branchtree.rebaseInterrupted'));
            bumpRefresh();
        }
    };

    const checkoutRemoteBranch = async (remote: string, branch: string) => {
        if (!repoPath) return;
        const ref = `${remote}/${branch}`;
        try {
            const summary = await CheckoutRemote(repoPath, ref);
            if (summary) updateSummary(summary);
            log(t('branchtree.checkedOutRemoteBranch', {ref}));
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const pullRemoteBranch = async (remote: string, branch: string) => {
        if (!repoPath) return;
        try {
            await PullBranch(repoPath, remote, branch);
            log(t('branchtree.pulledRef', {ref: `${remote}/${branch}`}));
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
                label: t('branch.switch'),
                disabled: isHead,
                title: isHead ? t('branchtree.alreadyCurrent') : t('branchtree.switchTo', {branch}),
                onClick: () => {
                    setMenu(null);
                    void checkout(branch);
                },
            },
            {
                // 拉取该分支的上游：当前分支与工具栏的"拉取"一致
                // （git pull），其他分支用 fetch 快进更新该分支本身。
                label: t('toolbar.pullVerb'),
                disabled: !hasUpstream,
                title: hasUpstream ? t('branchtree.pullFromUpstream') : t('branchtree.needTrackingFirst'),
                onClick: () => {
                    setMenu(null);
                    void pullFromUpstream(branch);
                },
            },
            {
                // 推送到该分支的上游（"origin/main" 中的 origin）。只有
                // 设置了上游追踪的分支才允许直接推，否则走"推送到…"
                // 让用户先选一个 remote/远端分支。
                label: t('toolbar.pushVerb'),
                disabled: !hasUpstream,
                title: hasUpstream
                    ? t('branchtree.pushToUpstreamTitle')
                    : t('branchtree.needTrackingOrPushTo'),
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
                label: t('branchtree.pushToMenu'),
                disabled: (remotes ?? []).length === 0,
                title:
                    (remotes ?? []).length === 0
                        ? t('branchtree.noRemotesHint')
                        : t('branchtree.chooseRemoteToPush'),
                onClick: () => {
                    setMenu(null);
                    setPushToRemote(branch);
                },
            },
            {
                label: t('branchtree.setUpstreamMenu'),
                onClick: () => setTrackingPicker(branch),
            },
        ];
        if (hasUpstream) {
            items.push({
                label: t('branchtree.unsetUpstreamMenu'),
                onClick: () => unsetUpstream(branch),
            });
        }
        items.push({
            label: t('branchtree.renameMenu'),
            onClick: () => {
                setRenaming(branch);
                setRenameValue(branch);
            },
        });
        items.push({
            label: t('branchtree.mergeIntoCurrent'),
            onClick: () => setMergeConfirm(branch),
        });
        items.push({
            label: t('branchtree.rebaseOnto'),
            disabled: isHead,
            title: isHead ? t('branchtree.cannotRebaseSelf') : t('branchtree.rebaseOntoHint', {branch}),
            onClick: () => setRebaseConfirm(branch),
        });
        items.push({label: t('branchtree.deleteBranchMenu'), danger: true, onClick: () => requestDelete(branch)});
        return items;
    };

    const openRemoteMenu = (e: React.MouseEvent, remote: gitcli.Remote) => {
        e.preventDefault();
        setRemoteMenu({x: e.clientX, y: e.clientY, name: remote.name, url: remote.fetchUrl});
    };

    const copyToClipboard = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            log(t('branchtree.copiedToClipboard', {text}));
        } catch (err) {
            toast.error(t('branchtree.copyFailed', {error: String(err)}));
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
            log(t('branchtree.deletedRemote', {name: removeRemoteConfirm}));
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
            log(t('branchtree.setTracking', {branch, remoteBranch}));
        } catch (err) {
            toast.error(String(err));
        }
    };

    const unsetUpstream = async (branch: string) => {
        if (!repoPath) return;
        try {
            const updated = await UnsetUpstreamRemote(repoPath, branch);
            if (updated) setBranches(updated);
            log(t('branchtree.unsetTracking', {branch}));
        } catch (err) {
            toast.error(String(err));
        }
    };

    const fetchRemote = async (remote: string) => {
        if (!repoPath) return;
        try {
            await FetchRemote(repoPath, remote);
            log(t('branchtree.fetchedRemote', {remote}));
            refresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    // "推送"快捷项：从 upstream（"origin/main"）解析出 remote 名与远端
    // 分支名，推 `git push <remote> <branch>:<upstream 的远端分支>`，这样
    // 无论该本地分支是否是当前 HEAD 都能推，且目标始终是 upstream 指向
    // 的远端分支——本地分支与追踪分支不同名（如 dev 追踪 origin/main）
    // 时也不会推错。如果该分支没有 upstream，菜单项本身就会被禁用，
    // 所以这里不用再兜底。
    const pushToUpstream = async (branch: string) => {
        if (!repoPath) return;
        const info = branches?.local.find((b) => b.name === branch);
        if (!info || !info.upstream) return;
        const slash = info.upstream.indexOf('/');
        if (slash <= 0) {
            toast.error(t('branchtree.cannotParseUpstream', {upstream: info.upstream}));
            return;
        }
        const remote = info.upstream.slice(0, slash);
        const remoteBranch = info.upstream.slice(slash + 1);
        runPush('push', branch, remote, remoteBranch);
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
            toast.error(t('branchtree.cannotParseUpstream', {upstream: info.upstream}));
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
            log(t('branchtree.pulledRef', {ref: info.upstream + (info.isHead ? '' : ` → ${branch}`)}));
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
    // branch 参数，并在完成后 bumpRefresh 让 ahead/behind 立刻更新。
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
            log(t('branchtree.pushedRef', {local: localBranch, remote, remoteBranch}));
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
            log(t('branchtree.createdTag', {tag: newTagName.trim()}));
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
            log(t('branchtree.deletedTag', {tag: name}));
            setDeleteTagConfirm(null);
        } catch (err) {
            toast.error(String(err));
        }
    };

    const pushTagTo = async (remote: string, name: string) => {
        if (!repoPath) return;
        try {
            await PushTag(repoPath, remote, name);
            log(t('branchtree.pushedTag', {tag: name, remote}));
        } catch (err) {
            toast.error(String(err));
        }
    };

    // 从所有远程获取标签（git fetch --all --tags）：不删除本地标签。
    // 与远程同名但指向不同提交的标签默认不覆盖，列出来让用户确认后再
    // 用远程版本强制覆盖（force）。
    const fetchRemoteTags = async (force = false) => {
        if (!repoPath || fetchingTags) return;
        setFetchingTags(true);
        try {
            const result = await FetchTags(repoPath, force);
            if (result?.tags) setTags(result.tags);
            const rejected = result?.rejected ?? [];
            if (rejected.length > 0) {
                setTagFetchConflicts(rejected);
            } else {
                log(t('branchtree.fetchedTags'));
            }
        } catch (err) {
            toast.error(String(err));
        } finally {
            setFetchingTags(false);
        }
    };

    const confirmDeleteRemoteTag = async () => {
        if (!repoPath || !deleteRemoteTagConfirm) return;
        const {remote, tag} = deleteRemoteTagConfirm;
        setDeleteRemoteTagConfirm(null);
        try {
            await DeleteRemoteTag(repoPath, remote, tag);
            log(t('branchtree.deletedRemoteTag', {tag, remote}));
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
                log(t('branchtree.stashPopped', {index}));
            } else {
                await StashApply(repoPath, index);
                log(t('branchtree.stashApplied', {index}));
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
            log(t('branchtree.stashDropped', {index}));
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
        return <div className="panel branch-tree-panel empty-hint">{t('branchtree.noRepoSelected')}</div>;
    }

    // 面板级 error 仅用于“分支数据加载失败”（refresh 的 catch）。操作类
    // 错误（推送/合并/检出等）走右上角 toast，避免整个分支树被错误页顶掉。
    if (error) {
        return (
            <div className="panel branch-tree-panel">
                <div className="panel-error-title">{t('branchtree.loadFailed')}</div>
                <pre className="detail">{error}</pre>
                <button onClick={refresh}>{t('common.retry')}</button>
            </div>
        );
    }

    if (!branches || !remotes) {
        return <div className="panel branch-tree-panel empty-hint">{t('common.loading')}</div>;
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
                    <span className="tree-row-main">{t('branchtree.local')}</span>
                    <button
                        className="sort-toggle-btn"
                        title={
                            sortBy === 'name'
                                ? t('branchtree.sortByNameTitle')
                                : t('branchtree.sortByDateTitle')
                        }
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleSort();
                        }}
                    >
                        {sortBy === 'name' ? 'A-Z' : t('branchtree.sortByDate')}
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
                                            ? t('branchtree.currentBranchNoMerge')
                                            : selectedBranch?.name === b.name && !selectedBranch.remote
                                            ? t('branchtree.selectedAsMergeSource')
                                            : t('branchtree.clickToSelectMergeSource', {branch: b.name})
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
                                                    ? t('branchtree.inSyncWith', {upstream: b.upstream})
                                                    : t('branchtree.aheadBehindOf', {
                                                          upstream: b.upstream,
                                                          ahead: b.ahead,
                                                          behind: b.behind,
                                                      })
                                            }
                                        >
                                            {aheadBehindText(b.ahead, b.behind)}
                                        </span>
                                    )}
                                    {b.upstream && <span className="branch-upstream">{b.upstream}</span>}
                                    {b.isHead && <span className="branch-badge">HEAD</span>}
                                    {checkingOut === b.name && <span className="branch-badge">{t('branchtree.switchingBadge')}</span>}
                                </li>
                            )
                        )}
                        {branches.local.length === 0 && <li className="tree-row empty">{t('branchtree.noLocalBranches')}</li>}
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
                                                            ? t('branchtree.selectedAsMergeSource')
                                                            : t('branchtree.clickToSelectMergeSourceOnly')
                                                    }
                                                >
                                                    <span className="chev" />
                                                    <span className="branch-name">{branchName}</span>
                                                </li>
                                            );
                                        })}
                                        {(remoteBranchGroups.get(r.name) ?? []).length === 0 && (
                                            <li className="tree-row empty">{t('branchtree.emptyRemoteBranches')}</li>
                                        )}
                                    </ul>
                                )}
                            </li>
                        ))}
                    </ul>
                )}

                <div className="tree-row tree-group-header" onClick={() => toggleCollapse('tag')}>
                    <span className="chev">{collapsed.has('tag') ? '▸' : '▾'}</span>
                    <span className="tree-row-main">{t('branchtree.tags')}</span>
                    <span className="group-actions">
                        <button
                            className="sort-toggle-btn"
                            title={
                                sortBy === 'name'
                                    ? t('branchtree.sortByNameTitle')
                                    : t('branchtree.sortByDateTitle')
                            }
                            onClick={(e) => {
                                e.stopPropagation();
                                toggleSort();
                            }}
                        >
                            {sortBy === 'name' ? 'A-Z' : t('branchtree.sortByDate')}
                        </button>
                        <button
                            title={t('branchtree.fetchTags')}
                            disabled={fetchingTags}
                            onClick={(e) => {
                                e.stopPropagation();
                                void fetchRemoteTags(false);
                            }}
                        >
                            ↓
                        </button>
                        <button
                            title={t('branchtree.newTag')}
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
                        {sortedTags.map((tag) => (
                            <li
                                key={tag.name}
                                className="tree-row branch-row"
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setTagMenu({x: e.clientX, y: e.clientY, tag: tag.name});
                                }}
                                onDoubleClick={() => checkout(tag.name)}
                                title={t('branchtree.doubleClickCheckout', {
                                    tag: tag.name,
                                    sha: tag.sha.slice(0, 7),
                                })}
                            >
                                <span className="chev" />
                                <span className="branch-name">{tag.name}</span>
                                <span className="tag-type-badge">{tag.type === 'tag' ? t('branchtree.annotated') : t('branchtree.lightweight')}</span>
                                <span className="branch-upstream">{tag.sha.slice(0, 7)}</span>
                            </li>
                        ))}
                        {sortedTags.length === 0 && <li className="tree-row empty">{t('branchtree.noTags')}</li>}
                    </ul>
                )}

                {/* 贮藏：仅当存在条目时显示。 */}
                {stashes.length > 0 && (
                    <>
                        <div className="tree-row tree-group-header" onClick={() => toggleCollapse('stash')}>
                            <span className="chev">{collapsed.has('stash') ? '▸' : '▾'}</span>
                            <span className="tree-row-main">{t('branchtree.stashes')}</span>
                            <span className="group-count">{stashes.length}</span>
                        </div>
                        {!collapsed.has('stash') && (
                            <ul className="tree-children">
                                {stashes.map((s) => (
                                    <li
                                        key={s.sha + s.index}
                                        onDoubleClick={() => repoPath && setPreview({repo:repoPath,sha:s.sha})}
                                        className="tree-row branch-row"
                                        onContextMenu={(e) => {
                                            e.preventDefault();
                                            setStashMenu({x: e.clientX, y: e.clientY, index: s.index});
                                        }}
                                        title={`${s.branchName || t('branchtree.unknownBranch')} · ${s.description || ''} · ${s.sha.slice(0, 7)}`}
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
                            label: t('branchtree.copyUrl'),
                            disabled: !remoteMenu.url,
                            onClick: () => {
                                const url = remoteMenu.url;
                                setRemoteMenu(null);
                                void copyRemoteUrl(url);
                            },
                        },
                        {
                            label: t('branchtree.deleteRemoteMenu'),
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
                            label: t('branchtree.mergeIntoCurrent'),
                            onClick: () => setMergeConfirm(`${remoteBranchMenu.remote}/${remoteBranchMenu.branch}`),
                        },
                        {
                            label: t('branchtree.checkout'),
                            onClick: () => checkoutRemoteBranch(remoteBranchMenu.remote, remoteBranchMenu.branch),
                        },
                        {
                            label: t('toolbar.pullVerb'),
                            onClick: () => pullRemoteBranch(remoteBranchMenu.remote, remoteBranchMenu.branch),
                        },
                        {
                            label: t('toolbar.fetchVerb'),
                            onClick: () => {
                                const {remote} = remoteBranchMenu;
                                setRemoteBranchMenu(null);
                                void fetchRemote(remote);
                            },
                        },
                        {
                            label: t('branchtree.deleteRemoteBranchMenu'),
                            danger: true,
                            onClick: () => {
                                setDeleteRemoteBranchConfirm({remote: remoteBranchMenu.remote, branch: remoteBranchMenu.branch});
                                setRemoteBranchMenu(null);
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
                            label: t('branchtree.checkoutTag'),
                            onClick: () => {
                                const {tag} = tagMenu;
                                setTagMenu(null);
                                void checkout(tag);
                            },
                        },
                        {
                            label: t('branchtree.pushToMenu'),
                            onClick: () => {
                                setPushTagRemote(tagMenu.tag);
                                setTagMenu(null);
                            },
                        },
                        {
                            label: t('branchtree.deleteTagMenu'),
                            danger: true,
                            onClick: () => {
                                setDeleteTagConfirm(tagMenu.tag);
                                setTagMenu(null);
                            },
                        },
                        {
                            label: t('branchtree.deleteRemoteTagMenu'),
                            danger: true,
                            disabled: (remotes?.length ?? 0) === 0,
                            onClick: () => {
                                setDeleteRemoteTagPick(tagMenu.tag);
                                setTagMenu(null);
                            },
                        },
                    ]}
                    onClose={() => setTagMenu(null)}
                />
            )}

            {preview && preview.repo === repoPath && <div className="modal-overlay"><div className="modal file-history-modal">
                <CompareView sha1={preview.sha} sha2={preview.sha} stash close={() => setPreview(null)} />
            </div></div>}
            {stashMenu && (
                <ContextMenu
                    x={stashMenu.x}
                    y={stashMenu.y}
                    items={[
                        {
                            label: t('branchtree.stashApplyKeep'),
                            onClick: () => {
                                const {index} = stashMenu;
                                setStashMenu(null);
                                void applyStash(index, false);
                            },
                        },
                        {
                            label: t('branchtree.stashPopMenu'),
                            onClick: () => {
                                const {index} = stashMenu;
                                setStashMenu(null);
                                void applyStash(index, true);
                            },
                        },
                        {
                            label: t('branchtree.discardMenu'),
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
                            label: t('branchtree.newBranchMenu'),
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
                    title={t('branchtree.mergeConfirmTitle')}
                    message={t('branchtree.mergeConfirmMessage', {
                        branch: mergeConfirm,
                        head: headBranch ? `（${headBranch}）` : '',
                    })}
                    confirmLabel={t('branch.merge')}
                    onConfirm={mergeBranch}
                    onCancel={() => setMergeConfirm(null)}
                />
            )}

            {rebaseConfirm && (
                <ConfirmDialog
                    title={t('branchtree.rebaseConfirmTitle')}
                    message={t('branchtree.rebaseConfirmMessage', {
                        head: headBranch ? `（${headBranch}）` : '',
                        branch: rebaseConfirm,
                    })}
                    confirmLabel={t('branchtree.rebase')}
                    onConfirm={rebaseBranch}
                    onCancel={() => setRebaseConfirm(null)}
                />
            )}

            {deleteConfirm && !deleteConfirm.force && (
                <ConfirmDialog
                    title={t('branchtree.deleteBranchConfirmTitle')}
                    message={t('branchtree.deleteBranchConfirmMessage', {branch: deleteConfirm.branch})}
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmDelete}
                    onCancel={() => setDeleteConfirm(null)}
                />
            )}
            {deleteConfirm && deleteConfirm.force && (
                <ConfirmDialog
                    title={t('branchtree.branchNotFullyMerged')}
                    message={t('branchtree.forceDeleteMessage', {branch: deleteConfirm.branch})}
                    confirmLabel={t('branchtree.forceDelete')}
                    onConfirm={confirmDelete}
                    onCancel={() => setDeleteConfirm(null)}
                />
            )}

            {deleteRemoteBranchConfirm && (
                <ConfirmDialog
                    title={t('branchtree.deleteRemoteBranchConfirmTitle')}
                    message={t('branchtree.deleteRemoteBranchConfirmMessage', {ref: `${deleteRemoteBranchConfirm.remote}/${deleteRemoteBranchConfirm.branch}`})}
                    checkboxLabel={t('branchtree.deleteRemoteBranchCheckbox')}
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmDeleteRemoteBranch}
                    onCancel={() => setDeleteRemoteBranchConfirm(null)}
                />
            )}

            {removeRemoteConfirm && (
                <ConfirmDialog
                    title={t('branchtree.deleteRemoteConfirmTitle')}
                    message={t('branchtree.deleteRemoteConfirmMessage', {name: removeRemoteConfirm})}
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmRemoveRemote}
                    onCancel={() => setRemoveRemoteConfirm(null)}
                />
            )}

            {trackingPicker && (
                <RemoteBranchPicker
                    title={t('branchtree.pickTrackingTitle', {branch: trackingPicker})}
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
                        <h3>{t('branchtree.newTagTitle')}</h3>
                        <div className="modal-form">
                            <label className="modal-label">{t('branchtree.tagNameLabel')}</label>
                            <input
                                autoFocus
                                value={newTagName}
                                onChange={(e) => setNewTagName(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && newTagMessage.trim() && createTag()}
                                placeholder={t('branchtree.tagNamePlaceholder')}
                            />
                            <label className="modal-label">{t('branchtree.tagMessageLabel')}</label>
                            <textarea
                                value={newTagMessage}
                                onChange={(e) => setNewTagMessage(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && createTag()}
                                placeholder={t('branchtree.tagMessagePlaceholder')}
                                rows={3}
                            />
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setCreatingTag(false)}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                onClick={createTag}
                                disabled={!newTagName.trim()}
                            >
                                {t('common.create')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {creating && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('branchtree.newLocalBranchTitle')}</h3>
                        <div className="modal-form">
                            <label className="modal-label">{t('branchtree.branchNameLabel')}</label>
                            <input
                                autoFocus
                                value={newBranchName}
                                onChange={(e) => setNewBranchName(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && createBranch()}
                                placeholder={t('branchtree.branchNamePlaceholder')}
                            />
                            <p className="modal-hint">{t('branchtree.createBranchHint')}</p>
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setCreating(false)}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                onClick={createBranch}
                                disabled={!newBranchName.trim()}
                            >
                                {t('common.create')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {deleteTagConfirm && (
                <ConfirmDialog
                    title={t('branchtree.deleteTagConfirmTitle')}
                    message={t('branchtree.deleteTagConfirmMessage', {tag: deleteTagConfirm})}
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmDeleteTag}
                    onCancel={() => setDeleteTagConfirm(null)}
                />
            )}

            {pushTagRemote && (
                <RemoteBranchPicker
                    title={t('branchtree.pushTagTitle', {tag: pushTagRemote})}
                    options={remotes?.map((r) => r.name) ?? []}
                    onPick={(remote) => {
                        const name = pushTagRemote;
                        setPushTagRemote(null);
                        void pushTagTo(remote, name);
                    }}
                    onCancel={() => setPushTagRemote(null)}
                />
            )}

            {tagFetchConflicts && (
                <ConfirmDialog
                    title={t('branchtree.tagConflictTitle')}
                    message={t('branchtree.tagConflictMessage', {tags: tagFetchConflicts.join(', ')})}
                    confirmLabel={t('branchtree.tagConflictOverwrite')}
                    onConfirm={() => {
                        setTagFetchConflicts(null);
                        void fetchRemoteTags(true);
                    }}
                    onCancel={() => setTagFetchConflicts(null)}
                />
            )}

            {deleteRemoteTagPick && (
                <RemoteBranchPicker
                    title={t('branchtree.deleteRemoteTagPickTitle', {tag: deleteRemoteTagPick})}
                    options={remotes?.map((r) => r.name) ?? []}
                    onPick={(remote) => {
                        const tag = deleteRemoteTagPick;
                        setDeleteRemoteTagPick(null);
                        setDeleteRemoteTagConfirm({remote, tag});
                    }}
                    onCancel={() => setDeleteRemoteTagPick(null)}
                />
            )}

            {deleteRemoteTagConfirm && (
                <ConfirmDialog
                    title={t('branchtree.deleteRemoteTagConfirmTitle')}
                    message={t('branchtree.deleteRemoteTagConfirmMessage', deleteRemoteTagConfirm)}
                    confirmLabel={t('common.delete')}
                    onConfirm={confirmDeleteRemoteTag}
                    onCancel={() => setDeleteRemoteTagConfirm(null)}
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
