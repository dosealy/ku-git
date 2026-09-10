import {AddRepoToList, AddRepositoryDialog, InitRepository} from '../../bindings/kugit/internal/service/reposervice';
import type * as service from '../../bindings/kugit/internal/service/models';
import {useActivityLogStore} from '../state/activityLogStore';
import {ask} from '../state/askStore';
import i18n from '../i18n';

// “不是 git 仓库”的统一提示：确认后 git init 并注册。
// 返回注册成功的 summary（用户取消或失败时为 null）。
async function offerInit(dir: string, groupId: string): Promise<service.RepoSummary | null> {
    const log = useActivityLogStore.getState().log;
    const ok = await ask(
        i18n.t('actions.initRepoTitle'),
        i18n.t('actions.initRepoPrompt', {dir}),
        i18n.t('actions.initConfirm'),
    );
    if (!ok) {
        log(i18n.t('actions.initCancelled', {dir}));
        return null;
    }
    try {
        const repo = await InitRepository(dir, groupId);
        log(i18n.t('actions.initAdded', {dir}));
        return repo;
    } catch (err) {
        log(i18n.t('actions.initFailed', {err: String(err)}));
        return null;
    }
}

// 统一的“添加仓库…”入口（菜单栏/工具栏/仓库面板共用）：
// 打开目录对话框 -> 是仓库则注册；不是则询问是否初始化。
// 返回注册成功的 summary 供调用方决定是否设为激活仓库。
export async function addRepoWithInit(
    groupId: string,
    refresh: () => void,
): Promise<service.RepoSummary | null> {
    const log = useActivityLogStore.getState().log;
    let outcome: service.AddRepoOutcome | null;
    try {
        outcome = await AddRepositoryDialog(groupId);
    } catch (err) {
        log(i18n.t('actions.addRepoFailed', {err: String(err)}));
        return null;
    }
    // null = 用户在目录对话框点了取消。
    if (!outcome) return null;
    if (outcome.notGit && outcome.dir) {
        const repo = await offerInit(outcome.dir, groupId);
        if (repo) refresh();
        return repo;
    }
    if (outcome.repo) {
        log(i18n.t('actions.repoAdded', {name: outcome.repo.name}));
        refresh();
        return outcome.repo;
    }
    return null;
}

// 无对话框版本：直接注册一个已知目录（子模块等入口）。
// 返回注册成功的 summary；不是 git 仓库时同样走初始化确认。
export async function registerRepoDir(
    dir: string,
    groupId: string,
    refresh?: () => void,
): Promise<service.RepoSummary | null> {
    const log = useActivityLogStore.getState().log;
    let outcome: service.AddRepoOutcome | null;
    try {
        outcome = await AddRepoToList(dir, groupId);
    } catch (err) {
        log(i18n.t('actions.addRepoFailed', {err: String(err)}));
        return null;
    }
    if (!outcome) return null;
    if (outcome.notGit && outcome.dir) {
        const repo = await offerInit(outcome.dir, groupId);
        if (repo) refresh?.();
        return repo;
    }
    if (outcome.repo) {
        log(i18n.t('actions.repoAdded', {name: outcome.repo.name}));
        refresh?.();
        return outcome.repo;
    }
    return null;
}
