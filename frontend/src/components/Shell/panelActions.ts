import {Actions, DockLocation, Model} from 'flexlayout-react';

interface PanelDef {
    tabId: string;
    name: string;
    component: string;
    /** Default container to restore the tab into when it has been closed. */
    homeId: string;
    /**
     * Same-side fallback when the home tabset itself was closed: putting
     * the tab in its sibling keeps it on the correct side of the window
     * instead of wherever the active tabset happens to be.
     */
    siblingHome?: string;
}

// All six panels live directly in the main layout tree (three-column
// layout, no borders / subLayouts), so a closed tab is always restorable
// with a plain addTab - no model rebuilds needed.
const PANELS: PanelDef[] = [
    {tabId: 'tab-repos', name: '仓库', component: 'repos', homeId: 'tabset-repos', siblingHome: 'tabset-branches'},
    {tabId: 'tab-branches', name: '分支', component: 'branches', homeId: 'tabset-branches', siblingHome: 'tabset-repos'},
    {tabId: 'tab-worktree', name: '工作树', component: 'worktree', homeId: 'tabset-branches', siblingHome: 'tabset-repos'},
    {tabId: 'tab-stage', name: '文件', component: 'stage', homeId: 'tabset-files', siblingHome: 'tabset-graph'},
    {tabId: 'tab-graph', name: '提交历史', component: 'graph', homeId: 'tabset-graph', siblingHome: 'tabset-files'},
    {tabId: 'tab-diff', name: '差异', component: 'diff', homeId: 'tabset-diff', siblingHome: 'tabset-commit-detail'},
    {tabId: 'tab-commit-detail', name: '提交详情', component: 'commitDetail', homeId: 'tabset-commit-detail', siblingHome: 'tabset-diff'},
];

/**
 * 显示面板：标签存在则选中；已关闭则 addTab 恢复。
 * 容器选择顺序：默认 home tabset -> 同列 sibling tabset -> 当前活动
 * tabset -> 布局里第一个 tabset（极端情况：用户把整个布局拖空）。
 *
 * 返回 null 表示原地处理完成。本布局没有 subLayout，永远不需要替换
 * 整个 Model（旧 border/subLayout 版本在 subLayout 外层标签被关时必须
 * 重建模型，那套逻辑已随 v12 布局移除）。
 */
export function showPanel(model: Model | null, tabId: string): Model | null {
    if (!model) return null;

    const def = PANELS.find((p) => p.tabId === tabId);
    if (!def) return null;

    if (model.getNodeById(tabId)) {
        model.doAction(Actions.selectTab(tabId));
        return null;
    }

    const home =
        model.getNodeById(def.homeId) ??
        (def.siblingHome ? model.getNodeById(def.siblingHome) : undefined) ??
        model.getActiveTabset() ??
        model.getFirstTabSet();
    if (!home) return null;

    model.doAction(
        Actions.addTab(
            {type: 'tab', id: def.tabId, name: def.name, component: def.component},
            home.getId(),
            DockLocation.CENTER,
            -1,
            true,
        ),
    );
    return null;
}
