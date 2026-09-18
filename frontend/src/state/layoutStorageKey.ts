// Bumped when the default layout's tab/border set changes (see AppShell.tsx),
// so existing users pick up new panels instead of being stuck on an old
// persisted shape that doesn't have them. Shared by AppShell (load/save) and
// the "重置面板布局" menu action (clear), so both always agree on the key.
//
// v14: "文件"(stage) 面板改名"变更"；同一 tabset 新增"文件"(fileBrowser)
// 面板——浏览仓库树里选中目录下的全部文件，而不仅是有改动的文件。
// v13: 左列分支 tabset 新增"工作树"常驻面板 tab。
// v12: three-column main-layout layout (SmartGit style). The side columns
// are plain vertical rows in the main tree - not borders, not subLayouts -
// so every tab can be dragged anywhere. v10/v11 border+subLayout shapes are
// discarded; showPanel restores are plain addTab again.
export const LAYOUT_STORAGE_KEY = 'kugit-layout-v14';
