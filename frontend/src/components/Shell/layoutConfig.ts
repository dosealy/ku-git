import type {IJsonModel} from 'flexlayout-react';

/**
 * 默认布局：三列主布局（SmartGit 式）。
 *
 * 根 row 水平方向（默认，不设置 rootOrientationVertical），三个子 row
 * 方向自动与父交替（flexlayout RowNode.getOrientation = flip(parent)），
 * 因此左/中/右三列各自垂直排列：
 *
 *   row(HORZ)
 *   ├── row(VERT) 左列:   仓库(上) + 分支(下)
 *   ├── row(VERT) 中列:   row(HORZ){文件(左，窄) | 变更(右)}(上) + 提交历史(下)
 *   └── row(VERT) 右列:   差异(上) + 提交详情(下)
 *
 * 为什么不用 border/subLayout：这是 flexlayout 的三选一取舍。border 标签列
 * 能收起整列但内部 tab 只能层叠无法上下分割；subLayout 内部能自由分割但
 * 内部 tab 被锁死（canDockToLayout 拒绝跨 subLayout 移动）。只有"普通
 * row"两者兼得：七个 tab 全在主布局树里，任意拖拽（拖进左列、拖到中间、
 * 拖出成新分割都行）。代价是没有边缘标签列和整列收起。
 *
 * 左/右列的 weight 是相对比例（左右各 21、中间 58，左右各约五分之一），
 * 用户可拖分割线自由调整。
 */
export const defaultLayout: IJsonModel = {
    global: {},
    layout: {
        type: 'row',
        children: [
            {
                type: 'row',
                id: 'row-left',
                weight: 21,
                children: [
                    {
                        type: 'tabset',
                        weight: 200,
                        id: 'tabset-repos',
                        children: [
                            {type: 'tab', id: 'tab-repos', name: 'shell.panels.repos', component: 'repos'},
                        ],
                    },
                    {
                        type: 'tabset',
                        weight: 100,
                        id: 'tabset-branches',
                        children: [
                            {type: 'tab', id: 'tab-branches', name: 'shell.panels.branches', component: 'branches'},
                            {type: 'tab', id: 'tab-worktree', name: 'shell.panels.worktree', component: 'worktree'},
                        ],
                    },
                ],
            },
            {
                type: 'row',
                id: 'row-center',
                weight: 58,
                children: [
                    {
                        type: 'row',
                        id: 'row-center-top',
                        weight: 200,
                        children: [
                            {
                                type: 'tabset',
                                weight: 21,
                                id: 'tabset-file-browser',
                                children: [
                                    {type: 'tab', id: 'tab-file-browser', name: 'shell.panels.fileBrowser', component: 'fileBrowser'},
                                ],
                            },
                            {
                                type: 'tabset',
                                weight: 79,
                                id: 'tabset-stage',
                                children: [
                                    {type: 'tab', id: 'tab-stage', name: 'shell.panels.stage', component: 'stage'},
                                ],
                            },
                        ],
                    },
                    {
                        type: 'tabset',
                        weight: 100,
                        id: 'tabset-graph',
                        children: [
                            {type: 'tab', id: 'tab-graph', name: 'shell.panels.graph', component: 'graph'},
                        ],
                    },
                ],
            },
            {
                type: 'row',
                id: 'row-right',
                weight: 21,
                children: [
                    {
                        type: 'tabset',
                        weight: 200,
                        id: 'tabset-diff',
                        children: [
                            {type: 'tab', id: 'tab-diff', name: 'shell.panels.diff', component: 'diff'},
                        ],
                    },
                    {
                        type: 'tabset',
                        weight: 100,
                        id: 'tabset-commit-detail',
                        children: [
                            {type: 'tab', id: 'tab-commit-detail', name: 'shell.panels.commitDetail', component: 'commitDetail'},
                        ],
                    },
                ],
            },
        ],
    },
};
