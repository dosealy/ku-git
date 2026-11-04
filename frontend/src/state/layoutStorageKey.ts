// The key is versioned: bump the suffix whenever the default layout's
// tab/border set changes (see AppShell.tsx), so existing users pick up new
// panels instead of being stuck on an old persisted shape that doesn't have
// them. Shared by AppShell (load/save) and the "重置面板布局" menu action
// (clear), so both always agree on the key.
//
// Layout shape: three columns (SmartGit style). The side columns are plain
// vertical rows in the main tree - not borders, not subLayouts - so every
// tab can be dragged anywhere; showPanel restores are plain addTab.
export const LAYOUT_STORAGE_KEY = 'kugit-layout-v14';
