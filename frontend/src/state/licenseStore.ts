import {create} from 'zustand';
import {GetFeatureFlags} from '../../bindings/kugit/internal/service/reposervice';

/**
 * 功能名称常量 —— 与后端 internal/license/license.go 中的 Feature 常量一一对应。
 * 当后端新增功能时，在此处同步添加。
 */
export const Feature = {
    // 免费功能
    Clone: 'clone',
    Commit: 'commit',
    Branch: 'branch',
    Merge: 'merge',
    Graph: 'graph',
    Diff: 'diff',
    Gitignore: 'gitignore',
    Credentials: 'credentials',
    Refresh: 'refresh',
    // 付费功能
    ConflictResolver: 'conflict_resolver',
    Worktree: 'worktree',
    FileHistory: 'file_history',
    WordDiff: 'word_diff',
    CompareCommits: 'compare_commits',
    InteractiveRebase: 'interactive_rebase',
} as const;

export type FeatureKey = (typeof Feature)[keyof typeof Feature];

interface LicenseState {
    /** 当前许可证层级："free" | "pro" */
    tier: string;
    /** 功能开关映射：feature key → 是否可用 */
    flags: Record<string, boolean>;
    /** 后端是否已启用强制门控（false = 预览模式，全部可用） */
    enforce: boolean;
    /** 是否已完成初始化加载 */
    loaded: boolean;

    /** 从后端拉取功能开关，在应用启动时调用一次 */
    load: () => Promise<void>;
    /** 查询某功能是否可用 */
    hasFeature: (key: FeatureKey) => boolean;
    /** 是否为付费用户 */
    isPro: () => boolean;
}

export const useLicenseStore = create<LicenseState>((set, get) => ({
    tier: 'free',
    flags: {},
    enforce: false,
    loaded: false,

    load: async () => {
        try {
            const result = await GetFeatureFlags();
            set({
                tier: result.tier || 'free',
                flags: result.flags || {},
                enforce: result.enforce ?? false,
                loaded: true,
            });
        } catch {
            // 后端调用失败时，默认全部可用（不阻塞用户）
            set({tier: 'free', flags: {}, enforce: false, loaded: true});
        }
    },

    hasFeature: (key: FeatureKey) => {
        const {flags, enforce} = get();
        if (!enforce) return true;
        return flags[key] ?? false;
    },

    isPro: () => {
        return get().tier === 'pro';
    },
}));
