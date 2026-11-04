import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as appstate from '../../../bindings/kugit/internal/appstate/models';
import type * as service from '../../../bindings/kugit/internal/service/models';
import {
    AddGroup,
    AddSubmodule,
    DeleteGroup,
    ListGroups,
    ListRemoteTrackingBranches,
    ListRepos,
    ListTreeEntries,
    MoveRepoToGroup,
    OpenInExplorer,
    RemoveRepoFromList,
    RenameGroup,
    SetTrackingBranch,
    UpdateSubmodules,
} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {toast} from '../../state/toastStore';
import {useProgressStore} from '../../state/progressStore';
import {addRepoWithInit} from '../../actions/repoActions';
import {useLayoutStore} from '../../state/layoutStore';
import {showPanel} from '../Shell/panelActions';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import i18n from '../../i18n';

// One node of the lazily-loaded folder tree under a repo (backend
// gitcli.TreeEntry). Local interface instead of importing the generated
// model: the fields are stable and this keeps the panel independent of
// binding regeneration order during builds.
interface TreeEntry {
    name: string;
    path: string;
    isSubmodule: boolean;
    submoduleState: string;
}

interface TreeNode {
    loaded: boolean;
    loading: boolean;
    children: TreeEntry[];
}

// 领先/落后与分支面板同款（SmartGit 风格）：数字在箭头外侧--
// 领先 2 >，落后 < 1，分叉 2 > < 1。
function aheadBehindLabel(repo: service.RepoSummary): string {
    if (repo.ahead > 0 && repo.behind > 0) return `${repo.ahead} > < ${repo.behind}`;
    if (repo.ahead > 0) return `${repo.ahead} >`;
    if (repo.behind > 0) return `< ${repo.behind}`;
    return i18n.t('status.synced');
}

export function RepoTreePanel() {
    const {t} = useTranslation();
    const [groups, setGroups] = useState<appstate.Group[]>([]);
    const [repos, setRepos] = useState<service.RepoSummary[]>([]);
    // 首次加载完成前列表为空，不能把它当成"没有仓库"展示。
    const [reposLoaded, setReposLoaded] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [menuFor, setMenuFor] = useState<{
        x: number;
        y: number;
        path: string;
    } | null>(null);
    const [groupMenu, setGroupMenu] = useState<{
        x: number;
        y: number;
        groupId: string;
    } | null>(null);
    const [ungroupedMenu, setUngroupedMenu] = useState<{x: number; y: number} | null>(null);
    const [emptyMenu, setEmptyMenu] = useState<{x: number; y: number} | null>(null);
    const [dirMenu, setDirMenu] = useState<{x: number; y: number; repoRoot: string; entry: TreeEntry} | null>(null);
    const [trackingFor, setTrackingFor] = useState<string | null>(null);
    const [trackingBranches, setTrackingBranches] = useState<string[]>([]);
    const [trackingLoading, setTrackingLoading] = useState(false);
    const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');

    // 添加子模块弹框（repoMenuItems 的"添加子模块…"入口）。
    const [addSub, setAddSub] = useState<{repoRoot: string} | null>(null);
    const [addSubUrl, setAddSubUrl] = useState('');
    const [addSubPath, setAddSubPath] = useState('');
    const [addSubError, setAddSubError] = useState<string | null>(null);
    const [addSubBusy, setAddSubBusy] = useState(false);

    const [newGroupPrompt, setNewGroupPrompt] = useState(false);
    const [newGroupName, setNewGroupName] = useState('');
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
    const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false);

    // Lazily-loaded folder trees. Key: `${repoPath}|${relPath}` (relPath
    // empty = repo root). One level per key: expanding a node fetches its
    // children once and caches them; re-expanding after collapse is
    // instant and costs no subprocess.
    const [treeNodes, setTreeNodes] = useState<Record<string, TreeNode>>({});
    const [treeOpen, setTreeOpen] = useState<Record<string, boolean>>({});
    const treeRequestedRef = useRef<Set<string>>(new Set());

    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const setActiveRepo = useActiveRepoStore((s) => s.setActiveRepo);
    const updateSummary = useActiveRepoStore((s) => s.updateSummary);
    const setFolderFilter = useActiveRepoStore((s) => s.setFolderFilter);
    const folderFilter = useActiveRepoStore((s) => s.folderFilter);
    const refreshToken = useActiveRepoStore((s) => s.refreshToken);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const log = useActivityLogStore((s) => s.log);

    const refresh = () => {
        Promise.all([ListGroups(), ListRepos()])
            .then(([g, r]) => {
                setGroups(g);
                setRepos(r);
                const active = r.find((repo) => repo.path === repoPath);
                if (active) updateSummary(active);
            })
            .catch((err) => setError(String(err)))
            .finally(() => setReposLoaded(true));
    };

    useEffect(refresh, [refreshToken]);

    const selectRepo = (repo: service.RepoSummary) => {
        setActiveRepo(repo.path, repo);
    };

    // 右键菜单里只有 path，从已加载列表里找回完整 summary；
    // 找不到时退化为仅切路径（summary 会由各面板自行拉取）。
    const repoSummaryFromPath = (path: string): service.RepoSummary =>
        repos.find((r) => r.path === path) ?? {path, name: path.split(/[\\/]/).pop() || path, ahead: 0, behind: 0};

    const treeKey = (repoRoot: string, relPath: string) => `${repoRoot}|${relPath}`;

    const loadTreeNode = (repoRoot: string, relPath: string) => {
        const key = treeKey(repoRoot, relPath);
        if (treeRequestedRef.current.has(key)) return;
        treeRequestedRef.current.add(key);
        setTreeNodes((n) => ({...n, [key]: {loaded: false, loading: true, children: []}}));
        ListTreeEntries(repoRoot, relPath)
            .then((children) => {
                setTreeNodes((n) => ({...n, [key]: {loaded: true, loading: false, children: children ?? []}}));
            })
            .catch((err) => {
                treeRequestedRef.current.delete(key);
                setTreeNodes((n) => ({...n, [key]: {loaded: true, loading: false, children: []}}));
                setError(String(err));
            });
    };

    const toggleTree = (repoRoot: string, relPath: string) => {
        const key = treeKey(repoRoot, relPath);
        const nextOpen = !treeOpen[key];
        setTreeOpen((o) => ({...o, [key]: nextOpen}));
        if (nextOpen) loadTreeNode(repoRoot, relPath);
    };

    // 子模块行的展开/折叠：行开合状态记在父仓库命名空间
    // （treeKey(repoRoot, 子模块相对路径)），而它的子树以子模块自己的
    // git 根为树根加载（treeKey(abs, '')）——这样嵌套子模块、目录过滤
    // 等行为在子模块内部原样生效。
    const toggleSubmoduleTree = (repoRoot: string, entry: TreeEntry) => {
        const abs = `${repoRoot}\\${entry.path.replace(/\//g, '\\')}`;
        const key = treeKey(repoRoot, entry.path);
        const nextOpen = !treeOpen[key];
        setTreeOpen((o) => ({...o, [key]: nextOpen}));
        if (nextOpen) loadTreeNode(abs, '');
    };

    const onFolderClick = (repoRoot: string, entry: TreeEntry) => {
        if (entry.isSubmodule) {
            void openSubmodule(repoRoot, entry);
            return;
        }
        // Clicking a folder of a repo that isn't active selects that repo
        // first (loading its data) and then applies the filter; the filter
        // write must come second because setActiveRepo clears it.
        if (repoPath !== repoRoot) {
            const repo = repos.find((r) => r.path === repoRoot);
            setActiveRepo(repoRoot, repo);
        }
        setFolderFilter(entry.path);
    };

    const openSubmodule = (repoRoot: string, entry: TreeEntry) => {
        // 未初始化的子模块目录还不存在（也没有 .git），不能打开——
        // 这里拦下并指到正确的入口。
        if (entry.submoduleState === 'uninit') {
            toast.info(t('repotree.submoduleUninitHint'));
            return;
        }
        // 子模块直接在父仓库的目录树下管理：后端所有操作都按路径工作，
        // 点击即把主面板切到子模块仓库上下文，不需要注册进仓库列表。
        // 列表里找不到时按路径合成 summary，分支/领先落后等信息由各
        // 面板自行拉取后经 updateSummary 回填。
        const abs = `${repoRoot}\\${entry.path.replace(/\//g, '\\')}`;
        const parent = repos.find((r) => r.path.toLowerCase() === repoRoot.toLowerCase());
        setDirMenu(null);
        setError(null);
        setActiveRepo(abs, {...repoSummaryFromPath(abs), groupId: parent?.groupId});
    };

    // 子模块初始化/添加会改变目录树内容（未初始化的子模块出现在磁盘上、
    // 状态前缀变化），丢弃该仓库的整棵树缓存并重载当前展开的节点。
    const invalidateTree = (repoRoot: string) => {
        const prefix = `${repoRoot}|`;
        const openKeys = Object.keys(treeOpen).filter((k) => k.startsWith(prefix) && treeOpen[k]);
        treeRequestedRef.current = new Set([...treeRequestedRef.current].filter((k) => !k.startsWith(prefix)));
        setTreeNodes((n) => Object.fromEntries(Object.entries(n).filter(([k]) => !k.startsWith(prefix))));
        for (const k of openKeys) loadTreeNode(repoRoot, k.slice(prefix.length));
    };

    const updateSubmodules = async (repoRoot: string, subPaths: string[]) => {
        // 与工具栏 push/pull 相同的全局并发守卫：同一时间只跑一个 git
        // 网络操作，同时让状态栏显示“子模块”进度（clone 可能很慢）。
        if (useProgressStore.getState().active) return;
        useProgressStore.getState().start('submodule');
        setError(null);
        try {
            await UpdateSubmodules(repoRoot, subPaths);
            useProgressStore.getState().finish();
            log(subPaths.length ? t('repotree.submodulesUpdatedList', {list: subPaths.join(', ')}) : t('repotree.submodulesUpdatedAll'));
            invalidateTree(repoRoot);
        } catch (err) {
            const message = String(err);
            useProgressStore.getState().fail('submodule', message);
            setError(message);
        }
    };

    const submitAddSubmodule = async () => {
        if (!addSub || addSubBusy || !addSubUrl.trim()) return;
        setAddSubBusy(true);
        setAddSubError(null);
        try {
            await AddSubmodule(addSub.repoRoot, addSubUrl.trim(), addSubPath.trim());
            log(t('repotree.submoduleAdded', {name: addSubPath.trim() || addSubUrl.trim()}));
            invalidateTree(addSub.repoRoot);
            setAddSub(null);
            setAddSubUrl('');
            setAddSubPath('');
        } catch (err) {
            setAddSubError(String(err));
        } finally {
            setAddSubBusy(false);
        }
    };

    // 统一的“添加仓库…”入口：走共享 repoActions 流程（结构化结果，
    // 非 git 目录弹自定义初始化确认框）。
    const addRepo = async (groupId: string) => {
        setEmptyMenu(null);
        setError(null);
        await addRepoWithInit(groupId, refresh);
    };

    const createGroup = async (name?: string) => {
        const trimmed = (name ?? newGroupName).trim();
        if (!trimmed) {
            setNewGroupPrompt(false);
            setNewGroupName('');
            return;
        }
        try {
            await AddGroup(trimmed);
            setNewGroupName('');
            setNewGroupPrompt(false);
            refresh();
        } catch (err) {
            setError(String(err));
        }
    };
    const confirmRename = async (groupId: string) => {
        if (renameValue.trim()) {
            await RenameGroup(groupId, renameValue.trim());
            refresh();
        }
        setRenamingGroup(null);
    };

    const removeGroup = async (groupId: string) => {
        setGroupMenu(null);
        await DeleteGroup(groupId);
        refresh();
    };

    const removeRepo = async (path: string) => {
        setMenuFor(null);
        await RemoveRepoFromList(path);
        refresh();
    };

    const moveRepo = async (path: string, groupId: string) => {
        setMenuFor(null);
        // Groups are a presentation-only concept: the backend just
        // records a string on the repo record. Re-fetching ListGroups or
        // ListRepos after a move would force us to re-run `git status`
        // for every repo (each call costs 100-500ms of disk I/O in
        // .git/index parsing), making the drop feel slow and flash the
        // whole tree. Optimistic local update + a single
        // fire-and-forget RPC, with rollback on failure, is enough.
        const previous = repos.find((r) => r.path === path);
        const previousGroupId = previous?.groupId ?? '';
        if (previous && previousGroupId !== (groupId || '')) {
            setRepos((rs) => rs.map((r) => (r.path === path ? {...r, groupId: groupId} : r)));
        }
        try {
            await MoveRepoToGroup(path, groupId);
        } catch (err) {
            setRepos((rs) => rs.map((r) => (r.path === path ? {...r, groupId: previousGroupId} : r)));
            setError(String(err));
        }
    };

    const openTrackingPicker = async (path: string) => {
        setMenuFor(null);
        setTrackingFor(path);
        setTrackingLoading(true);
        try {
            const branches = await ListRemoteTrackingBranches(path);
            setTrackingBranches(branches);
        } catch (err) {
            setError(String(err));
        } finally {
            setTrackingLoading(false);
        }
    };

    const pickTrackingBranch = async (branch: string) => {
        if (!trackingFor) return;
        try {
            const summary = await SetTrackingBranch(trackingFor, branch);
            log(t('repotree.trackingBranchSet', {branch}));
            if (trackingFor === repoPath && summary) updateSummary(summary);
        } catch (err) {
            setError(String(err));
        }
        setTrackingFor(null);
        refresh();
    };

    const copyToClipboard = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            log(t('repotree.copiedToClipboard', {text}));
        } catch (err) {
            setError(t('repotree.copyFailed', {error: String(err)}));
        }
    };

    // 在资源管理器中打开绝对路径目录。失败时把错误显示在面板顶部。
    const openInFileManager = async (dir: string) => {
        setError(null);
        try {
            await OpenInExplorer(dir);
        } catch (err) {
            setError(t('repotree.openExplorerFailed', {error: String(err)}));
        }
    };

    const reposInGroup = (groupId: string) => repos.filter((r) => r.groupId === groupId);
    const ungroupedRepos = repos.filter((r) => !r.groupId);

    // Drag-and-drop: a repo row sets its path in dataTransfer; any drop
    // target (a group header or the "ungrouped" container) calls
    // MoveRepoToGroup. Using dataTransfer instead of React state means
    // the drag preview still works if the source unmounts mid-drag, and
    // it sidesteps the cross-component state-passing question entirely.
    const draggingRef = useRef(false);

    const repoDragStart = (e: React.DragEvent, path: string) => {
        e.dataTransfer.setData('application/x-fg-repo', path);
        e.dataTransfer.effectAllowed = 'move';
        draggingRef.current = true;
    };

    const dragEnd = () => {
        draggingRef.current = false;
        setDragOverId(null);
        setDragOverUngrouped(false);
    };

    const dropOnGroup = async (e: React.DragEvent, groupId: string) => {
        e.preventDefault();
        clearDragMark();
        const path = e.dataTransfer.getData('application/x-fg-repo');
        if (path) await moveRepo(path, groupId);
        draggingRef.current = false;
    };

    const dropOnUngrouped = async (e: React.DragEvent) => {
        e.preventDefault();
        clearDragMark();
        const path = e.dataTransfer.getData('application/x-fg-repo');
        if (path) await moveRepo(path, '');
        draggingRef.current = false;
    };

    const allowDrop = (e: React.DragEvent) => {
        // Only accept the repo MIME, not arbitrary text drops.
        if (e.dataTransfer.types.includes('application/x-fg-repo')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        }
    };

    const [dragOverId, setDragOverId] = useState<string | null>(null);
    const [dragOverUngrouped, setDragOverUngrouped] = useState(false);

    const allowDropMark = (e: React.DragEvent, id: string) => {
        if (allowDrop_(e)) {
            setDragOverId(id);
        }
    };
    const allowDropUngroupedMark = (e: React.DragEvent) => {
        if (allowDrop_(e)) {
            setDragOverUngrouped(true);
        }
    };
    const allowDrop_ = (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes('application/x-fg-repo')) return false;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        return true;
    };
    const clearDragMark = () => {
        setDragOverId(null);
        setDragOverUngrouped(false);
    };

    const repoMenuItems = (path: string): ContextMenuItem[] => [
        {label: t('repotree.openInExplorer'), onClick: () => openInFileManager(path)},
        {
            label: t('shell.panels.worktree'),
            title: t('repotree.worktreeMenuTitle'),
            onClick: () => {
                // 选中该仓库并聚焦工作树面板（面板始终跟随当前激活仓库）。
                // 用 showPanel 而不是 Actions.selectTab：工作树 tab 被用户
                // 关掉后 selectTab 会静默失败，showPanel 会先重建 tab。
                selectRepo(repoSummaryFromPath(path));
                showPanel(useLayoutStore.getState().model, 'tab-worktree');
            },
        },
        {label: t('repotree.pickTrackingBranch'), onClick: () => openTrackingPicker(path)},
        {
            label: t('repotree.addSubmodule'),
            title: t('repotree.addSubmoduleTitle'),
            onClick: () => {
                setMenuFor(null);
                setAddSubUrl('');
                setAddSubPath('');
                setAddSubError(null);
                setAddSub({repoRoot: path});
            },
        },
        {
            label: t('repotree.updateAllSubmodules'),
            title: t('repotree.updateAllSubmodulesTitle'),
            onClick: () => {
                setMenuFor(null);
                void updateSubmodules(path, []);
            },
        },
        {
            label: t('repotree.moveToGroup'),
            submenu: [
                {label: t('repotree.noGroup'), onClick: () => moveRepo(path, '')},
                ...groups.map((g) => ({
                    label: g.name,
                    onClick: () => moveRepo(path, g.id),
                })),
            ],
        },
        {label: t('repotree.removeFromList'), danger: true, onClick: () => removeRepo(path)},
    ];

    const groupMenuItems = (groupId: string): ContextMenuItem[] => {
        const g = groups.find((x) => x.id === groupId);
        return [
            {
                label: t('repotree.renameGroup'),
                onClick: () => {
                    setGroupMenu(null);
                    setRenamingGroup(groupId);
                    setRenameValue(g?.name ?? '');
                },
            },
            {
                label: t('repotree.newGroup'),
                onClick: () => {
                    setGroupMenu(null);
                    setNewGroupPrompt(true);
                    setNewGroupName('');
                },
            },
            {
                label: t('repotree.addRepoToGroup'),
                onClick: () => {
                    setGroupMenu(null);
                    void addRepo(groupId);
                },
            },
            {label: t('repotree.deleteGroup'), danger: true, onClick: () => removeGroup(groupId)},
        ];
    };

    const ungroupedMenuItems: ContextMenuItem[] = [
        {
            label: t('repotree.newGroup'),
            onClick: () => {
                setUngroupedMenu(null);
                setNewGroupPrompt(true);
                setNewGroupName('');
            },
        },
        {label: t('menu.repo.add'), onClick: () => void addRepo('')},
    ];

    const dirMenuItems = (): ContextMenuItem[] => [
        // 子模块目录专有入口：未初始化时是“初始化”，其余状态是“更新”。
        // submoduleState 为 '' 表示普通目录或未在 .gitmodules 声明的嵌套
        // 仓库，不显示该项（它们不是主仓库登记的子模块）。
        ...(dirMenu?.entry.isSubmodule && dirMenu.entry.submoduleState !== ''
            ? [
                  {
                      label:
                          dirMenu.entry.submoduleState === 'uninit' ? t('repotree.initSubmodule') : t('repotree.updateSubmodule'),
                      title: 'git submodule update --init --recursive',
                      onClick: () => {
                          const m = dirMenu;
                          setDirMenu(null);
                          if (m) void updateSubmodules(m.repoRoot, [m.entry.path]);
                      },
                  },
              ]
            : []),
        {
            label: t('repotree.filterThisFolder'),
            disabled: dirMenu?.entry.isSubmodule,
            onClick: () => {
                const m = dirMenu;
                setDirMenu(null);
                if (m) onFolderClick(m.repoRoot, m.entry);
            },
        },
        {
            label: t('repotree.copyRelativePath'),
            onClick: () => {
                const m = dirMenu;
                setDirMenu(null);
                if (m) void copyToClipboard(m.entry.path);
            },
        },
        {
            label: t('repotree.openInExplorer'),
            disabled: dirMenu?.entry.submoduleState === 'uninit',
            title: dirMenu?.entry.submoduleState === 'uninit' ? t('repotree.uninitDirTooltip') : undefined,
            onClick: () => {
                const m = dirMenu;
                setDirMenu(null);
                if (m) {
                    const abs = `${m.repoRoot}\\${m.entry.path.replace(/\//g, '\\')}`;
                    void openInFileManager(abs);
                }
            },
        },
    ];

    const emptyAreaMenuItems: ContextMenuItem[] = [
        {label: t('repotree.newGroup'), onClick: () => {setEmptyMenu(null); setNewGroupPrompt(true); setNewGroupName('');}},
        {label: t('menu.repo.add'), onClick: () => void addRepo('')},
    ];

    // Recursive row renderer for the folder tree below a repo. depth only
    // feeds the loading/empty placeholders - visual indentation comes from
    // the nested <ul> padding, so every level indents by exactly one step.
    const renderEntryRow = (repoRoot: string, entry: TreeEntry) => {
        const key = treeKey(repoRoot, entry.path);
        const node = treeNodes[key];
        const open = !!treeOpen[key];
        const filtering = repoPath === repoRoot && folderFilter === entry.path;
        const abs = `${repoRoot}\\${entry.path.replace(/\//g, '\\')}`;
        // 子模块被打开为主面板当前仓库时行高亮：它不在仓库列表里，
        // 没有顶层的 repo-row 会亮，用这个反馈表明正在父仓库树下管理它。
        const subActive = entry.isSubmodule && !!repoPath && repoPath.toLowerCase() === abs.toLowerCase();
        // 子模块展开后它的子树缓存挂在它自己的根命名空间下。
        const childNode = entry.isSubmodule ? treeNodes[treeKey(abs, '')] : undefined;
        return (
            <li key={key}>
                <div
                    className={`tree-row dir-row${filtering || subActive ? ' active' : ''}`}
                    onClick={() => onFolderClick(repoRoot, entry)}
                    onContextMenu={(e) => {
                        // stopPropagation: the panel-body handler would
                        // otherwise replace this menu with the empty-area
                        // one right after it opens.
                        e.preventDefault();
                        e.stopPropagation();
                        setDirMenu({x: e.clientX, y: e.clientY, repoRoot, entry});
                    }}
                >
                    <span
                        className="folder-icon"
                        title={t('repotree.expandCollapse')}
                        onClick={(e) => {
                            // 未初始化的子模块目录还不存在，不拦截：
                            // 放行给行点击去提示初始化入口。
                            if (entry.isSubmodule && entry.submoduleState === 'uninit') return;
                            e.stopPropagation();
                            if (entry.isSubmodule) {
                                toggleSubmoduleTree(repoRoot, entry);
                            } else {
                                toggleTree(repoRoot, entry.path);
                            }
                        }}
                    >
                        {open ? '▾' : '▸'}
                    </span>
                    <span className="tree-row-main">
                        <span className="dir-name">{entry.name}</span>
                        {entry.isSubmodule && (
                            <span className="submodule-tag" title={t('repotree.submoduleTagTitle')}>
                                {t('repotree.submoduleTag')}
                            </span>
                        )}
                        {entry.submoduleState === 'uninit' && <span className="submodule-state">{t('repotree.submoduleUninit')}</span>}
                        {entry.submoduleState === 'conflict' && (
                            <span className="submodule-state submodule-state--danger">{t('repotree.submoduleConflict')}</span>
                        )}
                    </span>
                </div>
                {open && !entry.isSubmodule && (
                    <ul className="tree-children tree-children--indent">
                        {node?.loading && <li className="tree-row empty">{t('common.loading')}</li>}
                        {node?.loaded && node.children.length === 0 && (
                            <li className="tree-row empty">{t('repotree.noSubfolders')}</li>
                        )}
                        {node?.children.map((child) => renderEntryRow(repoRoot, child))}
                    </ul>
                )}
                {open && entry.isSubmodule && (
                    <ul className="tree-children tree-children--indent">
                        {childNode?.loading && <li className="tree-row empty">{t('common.loading')}</li>}
                        {childNode?.loaded && childNode.children.length === 0 && (
                            <li className="tree-row empty">{t('repotree.noSubfolders')}</li>
                        )}
                        {childNode?.children.map((child) => renderEntryRow(abs, child))}
                    </ul>
                )}
            </li>
        );
    };

    const renderRepoRow = (repo: service.RepoSummary) => {
        const key = treeKey(repo.path, '');
        const open = !!treeOpen[key];
        const node = treeNodes[key];
        return (
            <li key={repo.path}>
                <div
                    className={`tree-row repo-row ${repo.path === repoPath ? 'active' : ''}`}
                    onClick={() => selectRepo(repo)}
                    onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setMenuFor({x: e.clientX, y: e.clientY, path: repo.path});
                    }}
                    draggable
                    onDragStart={(e) => repoDragStart(e, repo.path)}
                    onDragEnd={dragEnd}
                >
                    <span
                        className="folder-icon"
                        title={t('repotree.expandFolder')}
                        onClick={(e) => {
                            e.stopPropagation();
                            toggleTree(repo.path, '');
                        }}
                    >
                        {open ? '▾' : '▸'}
                    </span>
                    <span className="tree-row-main">
                        <span className="repo-name">{repo.name}</span>
                        {repo.error ? (
                            <span className="repo-error" title={repo.error}>
                                {t('repotree.unavailable')}
                            </span>
                        ) : repo.upstream ? (
                            <span className="ahead-behind-badge" title={t('repotree.trackingUpstream', {branch: repo.upstream})}>
                                {aheadBehindLabel(repo)}
                            </span>
                        ) : (
                            <span className="no-upstream">{t('repotree.untracked')}</span>
                        )}
                    </span>
                    <button
                        className="tree-menu-btn"
                        title={t('common.more')}
                        onClick={(e) => {
                            e.stopPropagation();
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                            setMenuFor({x: rect.right, y: rect.bottom, path: repo.path});
                        }}
                    >
                        ⋮
                    </button>
                </div>
                {open && (
                    <ul className="tree-children tree-children--indent">
                        {node?.loading && <li className="tree-row empty">{t('common.loading')}</li>}
                        {node?.loaded && node.children.length === 0 && (
                            <li className="tree-row empty">{t('repotree.noSubfolders')}</li>
                        )}
                        {node?.children.map((entry) => renderEntryRow(repo.path, entry))}
                    </ul>
                )}
            </li>
        );
    };

    return (
        // No panel toolbar: the tab already says 仓库; add repo / add
        // remote / new group live in the menu bar's 仓库 menu and the
        // panel-body context menus.
        <div className="panel repo-tree-panel" onClick={() => setMenuFor(null)}>
            {error && <pre className="detail">{error}</pre>}

            {newGroupPrompt && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('repotree.newGroup')}</h3>
                        <input
                            autoFocus
                            value={newGroupName}
                            onChange={(e) => setNewGroupName(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void createGroup();
                                if (e.key === 'Escape') {setNewGroupPrompt(false); setNewGroupName('');}
                            }}
                            placeholder={t('repotree.groupNamePlaceholder')}
                        />
                        <div className="modal-actions">
                            <button onClick={() => {setNewGroupPrompt(false); setNewGroupName('');}}>{t('common.cancel')}</button>
                            <button className="primary-btn" onClick={() => void createGroup()}>{t('common.ok')}</button>
                        </div>
                    </div>
                </div>
            )}

            {addSub && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('repotree.addSubmoduleDialogTitle')}</h3>
                        <div className="modal-form">
                            <label className="modal-label">{t('repotree.submoduleUrlLabel')}</label>
                            <input
                                autoFocus
                                value={addSubUrl}
                                onChange={(e) => setAddSubUrl(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') void submitAddSubmodule();
                                    if (e.key === 'Escape') setAddSub(null);
                                }}
                                placeholder={t('repotree.submoduleUrlPlaceholder')}
                            />
                            <label className="modal-label">{t('repotree.submodulePathLabel')}</label>
                            <input
                                value={addSubPath}
                                onChange={(e) => setAddSubPath(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') void submitAddSubmodule();
                                    if (e.key === 'Escape') setAddSub(null);
                                }}
                                placeholder={t('repotree.submodulePathPlaceholder')}
                            />
                            {addSubError && <pre className="detail">{addSubError}</pre>}
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setAddSub(null)}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                disabled={addSubBusy || !addSubUrl.trim()}
                                onClick={() => void submitAddSubmodule()}
                            >
                                {addSubBusy ? t('repotree.adding') : t('common.ok')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* onContextMenu on the body: right-clicking any empty spot
                (below the groups, in padding, between rows) opens the
                general menu. Row/group handlers stopPropagation so their
                own menus win when the click lands on them. */}
            <div
                className="panel-body"
                onContextMenu={(e) => {
                    e.preventDefault();
                    setEmptyMenu({x: e.clientX, y: e.clientY});
                }}
            >
                {groups.map((g) => {
                    const isCollapsed = !!collapsed[g.id];
                    return (
                    <div
                        key={g.id}
                        className={`tree-group ${dragOverId === g.id ? 'drop-target' : ''}`}
                        onDragEnter={(e) => allowDropMark(e, g.id)}
                        onDragOver={(e) => allowDropMark(e, g.id)}
                        onDragLeave={() => {if (dragOverId === g.id) setDragOverId(null);}}
                        onDrop={(e) => void dropOnGroup(e, g.id)}
                    >
                        <div
                            className="tree-row tree-group-header"
                            onClick={() => {
                                if (renamingGroup === g.id) return;
                                setCollapsed((c) => ({...c, [g.id]: !c[g.id]}));
                            }}
                            onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setGroupMenu({x: e.clientX, y: e.clientY, groupId: g.id});
                            }}
                        >
                            {renamingGroup === g.id ? (
                                <input
                                    autoFocus
                                    value={renameValue}
                                    onChange={(e) => setRenameValue(e.target.value)}
                                    onKeyDown={(e) => e.key === 'Enter' && confirmRename(g.id)}
                                    onBlur={() => confirmRename(g.id)}
                                    onClick={(e) => e.stopPropagation()}
                                />
                            ) : (
                                <>
                                    <span className="folder-icon">{isCollapsed ? '▸' : '▾'}</span>
                                    <span className="tree-row-main">{g.name}</span>
                                    <span className="group-count">{reposInGroup(g.id).length}</span>
                                </>
                            )}
                        </div>
                        {!isCollapsed && (
                            <ul className="tree-children tree-children--indent">
                                {reposInGroup(g.id).map(renderRepoRow)}
                                {reposLoaded && reposInGroup(g.id).length === 0 && <li className="tree-row empty">{t('repotree.emptyGroup')}</li>}
                            </ul>
                        )}
                    </div>
                    );
                })}

                <div
                    className={`tree-ungrouped ${dragOverUngrouped ? 'drop-target' : ''}`}
                    onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setUngroupedMenu({x: e.clientX, y: e.clientY});
                    }}
                    onDragEnter={allowDropUngroupedMark}
                    onDragOver={allowDropUngroupedMark}
                    onDragLeave={() => setDragOverUngrouped(false)}
                    onDrop={(e) => void dropOnUngrouped(e)}
                >
                    <div
                        className="tree-row tree-group-header"
                        onClick={() => setUngroupedCollapsed((v) => !v)}
                    >
                        <span className="folder-icon">{ungroupedCollapsed ? '▸' : '▾'}</span>
                        <span className="tree-row-main">{t('repotree.noGroup')}</span>
                        <span className="group-count">{ungroupedRepos.length}</span>
                    </div>
                    {!ungroupedCollapsed && (
                        <ul className="tree-children tree-children--indent">
                            {ungroupedRepos.map(renderRepoRow)}
                            {!reposLoaded && <li className="tree-row empty">{t('repotree.loadingRepos')}</li>}
                            {reposLoaded && repos.length === 0 && <li className="tree-row empty">{t('repotree.emptyRepoList')}</li>}
                        </ul>
                    )}
                </div>
            </div>

            {menuFor && (
                <ContextMenu
                    x={menuFor.x}
                    y={menuFor.y}
                    items={repoMenuItems(menuFor.path)}
                    onClose={() => setMenuFor(null)}
                />
            )}
            {groupMenu && (
                <ContextMenu
                    x={groupMenu.x}
                    y={groupMenu.y}
                    items={groupMenuItems(groupMenu.groupId)}
                    onClose={() => setGroupMenu(null)}
                />
            )}
            {ungroupedMenu && (
                <ContextMenu
                    x={ungroupedMenu.x}
                    y={ungroupedMenu.y}
                    items={ungroupedMenuItems}
                    onClose={() => setUngroupedMenu(null)}
                />
            )}
            {emptyMenu && (
                <ContextMenu
                    x={emptyMenu.x}
                    y={emptyMenu.y}
                    items={emptyAreaMenuItems}
                    onClose={() => setEmptyMenu(null)}
                />
            )}
            {dirMenu && (
                <ContextMenu
                    x={dirMenu.x}
                    y={dirMenu.y}
                    items={dirMenuItems()}
                    onClose={() => setDirMenu(null)}
                />
            )}

            {trackingFor && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('repotree.pickTrackingBranchTitle')}</h3>
                        {trackingLoading && <p>{t('common.loading')}</p>}
                        {!trackingLoading && trackingBranches.length === 0 && (
                            <p>{t('repotree.noRemoteBranches')}</p>
                        )}
                        <ul className="tracking-branch-list">
                            {trackingBranches.map((b) => (
                                <li key={b} onClick={() => pickTrackingBranch(b)}>
                                    {b}
                                </li>
                            ))}
                        </ul>
                        <button onClick={() => setTrackingFor(null)}>{t('common.cancel')}</button>
                    </div>
                </div>
            )}
        </div>
    );
}
