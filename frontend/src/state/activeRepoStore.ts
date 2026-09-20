import {create} from 'zustand';
import type * as gitmodel from '../../bindings/kugit/internal/gitmodel/models';
import type * as service from '../../bindings/kugit/internal/service/models';
import {useBranchTreeStore} from './branchTreeStore';
import {useCommitGraphStore} from './commitGraphStore';

export interface CommitFileSelection {
    sha: string;
    path: string;
}

/** 两个提交之间的比较会话：diff 面板切换到比较视图。 */
export interface CompareSelection {
    sha1: string;
    sha2: string;
}

interface ActiveRepoState {
    repoPath: string | null;
    summary: service.RepoSummary | null;
    selectedFile: gitmodel.StatusEntry | null;
    /** File clicked from the commit-detail panel - diff is fetched at this SHA. */
    selectedCommitFile: CommitFileSelection | null;
    /** Active compare-two-commits session; takes over the diff panel when set. */
    compareSelection: CompareSelection | null;
    /** First pick of "compare with..." in the commit graph context menu. */
    compareBase: string | null;
    /** bumped by the toolbar's "刷新" action; panels include it in their fetch effect deps */
    refreshToken: number;
    /** Date.now() of the last explicit bumpRefresh (user action / refresh button). */
    lastBumpAt: number;
    /**
     * Repo-relative folder path (forward slashes) clicked in the repo tree,
     * or null. While set, the change-list panel only shows entries under
     * that folder. Switching repos clears it - filters never silently
     * survive into another repo's context.
     */
    folderFilter: string | null;
    setActiveRepo: (path: string, summary?: service.RepoSummary) => void;
    updateSummary: (summary: service.RepoSummary) => void;
    setSelectedFile: (entry: gitmodel.StatusEntry | null) => void;
    setSelectedCommitFile: (sel: CommitFileSelection | null) => void;
    setCompareSelection: (sel: CompareSelection | null) => void;
    setCompareBase: (sha: string | null) => void;
    setFolderFilter: (path: string | null) => void;
    bumpRefresh: () => void;
}

export const useActiveRepoStore = create<ActiveRepoState>((set) => ({
    repoPath: null,
    summary: null,
    selectedFile: null,
    selectedCommitFile: null,
    compareSelection: null,
    compareBase: null,
    refreshToken: 0,
    lastBumpAt: 0,
    folderFilter: null,
    setActiveRepo: (path, summary) => {
        useBranchTreeStore.getState().setSelectedBranch(null);
        // 提交图的选中 SHA 也必须在切仓库时清掉：CommitDetailPanel 的
        // effect 以 [repoPath, selectedSHA] 为依赖，留着上一个仓库的
        // SHA 会在新仓库里查一个它压根没有的提交，报 "fatal: bad
        // object <sha>"。setSelectedSHA(null) 顺带清 selectedCommitFile，
        // 但那个字段下面这行 set() 也会覆盖，不冲突。
        useCommitGraphStore.getState().setSelectedSHA(null);
        set({repoPath: path, summary: summary ?? null, selectedFile: null, selectedCommitFile: null, compareSelection: null, compareBase: null, folderFilter: null});
    },
    updateSummary: (summary) => set({summary}),
    setSelectedFile: (entry) => set({selectedFile: entry, selectedCommitFile: null, compareSelection: null}),
    setSelectedCommitFile: (sel) => set({selectedCommitFile: sel, selectedFile: null, compareSelection: null}),
    setCompareSelection: (sel) => set({compareSelection: sel, selectedFile: null, selectedCommitFile: null}),
    setCompareBase: (sha) => set({compareBase: sha}),
    setFolderFilter: (path) => set({folderFilter: path, selectedFile: null, selectedCommitFile: null, compareSelection: null}),
    bumpRefresh: () => set((s) => ({refreshToken: s.refreshToken + 1, lastBumpAt: Date.now()})),
}));
