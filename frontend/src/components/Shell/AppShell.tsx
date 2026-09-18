import {useEffect, useRef} from 'react';
import {Actions, Layout, Model, Node, TabNode} from 'flexlayout-react';
import 'flexlayout-react/style/light.css';
import {RepoTreePanel} from '../RepoTree/RepoTreePanel';
import {BranchTreePanel} from '../BranchTree/BranchTreePanel';
import {WorktreePanel} from '../Worktree/WorktreePanel';
import {StagePanel} from '../StagePanel/StagePanel';
import {FileBrowserPanel} from '../FileBrowser/FileBrowserPanel';
import {DiffViewContainer} from '../DiffView/DiffViewContainer';
import {CommitGraphView} from '../CommitGraph/CommitGraphView';
import {CommitDetailPanel} from '../CommitGraph/CommitDetailPanel';
import {useLayoutStore} from '../../state/layoutStore';
import {LAYOUT_STORAGE_KEY} from '../../state/layoutStorageKey';
import {PanelErrorBoundary} from './PanelErrorBoundary';
import {defaultLayout} from './layoutConfig';
import {formatError} from '../../i18n/formatError';
import i18nInstance from '../../i18n';

// Map each registered panel component to its i18n name key. This is the
// single source of truth for "what should this tab be called right now".
// factory() and the languageChanged handler both go through tName() so
// they can never drift apart.
const PANEL_NAME_KEYS: Record<string, string> = {
    repos: 'shell.panels.repos',
    branches: 'shell.panels.branches',
    worktree: 'shell.panels.worktree',
    stage: 'shell.panels.stage',
    fileBrowser: 'shell.panels.fileBrowser',
    diff: 'shell.panels.diff',
    graph: 'shell.panels.graph',
    commitDetail: 'shell.panels.commitDetail',
};

function tName(component: string | undefined): string {
    if (!component) return '';
    const key = PANEL_NAME_KEYS[component];
    if (!key) return component;
    const translated = i18nInstance.t(key);
    // i18next returns the key itself when no translation is registered;
    // fall back to the component name so the tab still has *something*
    // readable rather than the raw i18n path.
    return translated === key ? component : (translated as string);
}

function loadModel(): Model {
    const stored = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (stored) {
        try {
            // The storage key is bumped whenever the default layout's structure
            // changes, so stale shapes never reach this branch. If the JSON is
            // somehow still invalid, fall through to the default layout below.
            return Model.fromJson(JSON.parse(stored));
        } catch {
            // fall through to default layout if the stored shape is invalid
        }
    }
    return Model.fromJson(defaultLayout);
}

// Rename every tab in the model so its visible name matches the current
// language. flexlayout-react renders tab titles straight from the node's
// `name` attribute, so the only way to make tabs follow language
// changes is to rewrite the attribute. We use the official Actions.renameTab
// path (not setName directly) so flexlayout's reducer fires and the
// change is reflected in any subsequent toJson() / persistence cycle.
//
// Migration note: this also handles the v13 → v14 transition where tab
// `name` values were hardcoded Chinese strings instead of i18n keys. For
// any tab whose current name is a known component → key mapping, we
// resolve the key and translate fresh; if the name isn't recognised
// (e.g. a user-renamed tab) we leave it alone.
function relocalizeTabNames(model: Model): void {
    const visit = (node: Node) => {
        if (node.getType() === 'tab') {
            const tab = node as TabNode;
            const id = tab.getId();
            const component = tab.getComponent() ?? '';
            if (!id || !component) return;
            const newName = tName(component);
            if (newName !== component && newName !== tab.getName()) {
                model.doAction(Actions.renameTab(id, newName));
            }
        }
        node.getChildren().forEach(visit);
    };
    const root = model.getRootRow();
    if (root) visit(root);
}

// factory is a plain function invoked by flexlayout's <Layout>, not a
// React component, so we can't call hooks here. We read t() via the
// i18n instance directly. Tab labels shown on the factory's PanelErrorBoundary
// are pass-through display strings; the actual tab strip title is rewritten
// imperatively in relocalizeTabNames() (see AppShell below) so language
// switches don't have to remount any of the panel children.
function factory(node: TabNode) {
    const wrap = (label: string, element: React.ReactNode) => (
        <PanelErrorBoundary label={label}>{element}</PanelErrorBoundary>
    );
    const label = tName(node.getComponent());
    try {
        switch (node.getComponent()) {
            case 'repos':
                return wrap(label, <RepoTreePanel />);
            case 'branches':
                return wrap(label, <BranchTreePanel />);
            case 'worktree':
                return wrap(label, <WorktreePanel />);
            case 'stage':
                return wrap(label, <StagePanel />);
            case 'fileBrowser':
                return wrap(label, <FileBrowserPanel />);
            case 'diff':
                return wrap(label, <DiffViewContainer />);
            case 'graph':
                return wrap(label, <CommitGraphView />);
            case 'commitDetail':
                return wrap(label, <CommitDetailPanel />);
            default:
                return (
                    <div className="panel empty-hint">
                        {i18nInstance.t('shell.unknownPanel')}: <code>{node.getComponent() || '(empty)'}</code>
                    </div>
                );
        }
    } catch (err) {
        return (
            <div className="panel" style={{padding: '0.8rem'}}>
                <div style={{color: 'var(--error, #c0392b)', fontWeight: 600, marginBottom: '0.4rem'}}>
                    {formatError(err, 'shell.renderError')}
                </div>
                <pre className="detail" style={{whiteSpace: 'pre-wrap', fontSize: '0.75rem', opacity: 0.85}}>
                    {String(err instanceof Error ? err.stack || err.message : err)}
                </pre>
            </div>
        );
    }
}

export function AppShell() {
    // model 存于 layoutStore,作为唯一来源。子布局标签丢失时 MenuBar/Toolbar
    // 会用新的 Model 替换它,Layout 会随之重新渲染(重置布局)。
    const model = useLayoutStore((s) => s.model);
    const setModel = useLayoutStore((s) => s.setModel);
    const saveTimer = useRef<number | undefined>(undefined);

    useEffect(() => {
        if (!model) setModel(loadModel());
        // Cancel any pending debounced persistence on unmount or model
        // replacement (e.g. "Reset Layout"). Without this, a layout
        // change made just before reset could still land in localStorage
        // 300ms later, overwriting the reset state with a stale value.
        return () => {
            if (saveTimer.current !== undefined) {
                window.clearTimeout(saveTimer.current);
                saveTimer.current = undefined;
            }
        };
    }, [model, setModel]);

    const handleModelChange = (m: Model) => {
        // Debounce persistence — onModelChange fires on every drag/resize tick.
        window.clearTimeout(saveTimer.current);
        saveTimer.current = window.setTimeout(() => {
            localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(m.toJson()));
            saveTimer.current = undefined;
        }, 300);
    };

    // Tab titles come from each TabNode's `name` attribute, not from
    // our React tree, so they don't automatically re-render when the
    // language changes. We translate them imperatively here: any time
    // i18n reports a new language, walk the model and issue a rename
    // action per tab. flexlayout-react dispatches its own React update
    // in response to the action, so the panel contents underneath each
    // tab (RepoTreePanel, StagePanel, …) are NOT re-mounted — only the
    // tab strip re-renders. This matters because those panels hold
    // Git service state and would otherwise refetch the world.
    useEffect(() => {
        const handler = () => {
            const current = useLayoutStore.getState().model;
            if (current) relocalizeTabNames(current);
        };
        i18nInstance.on('languageChanged', handler);
        // First mount: if the model already exists (came from a fast
        // localStorage hit), translate its tabs right now so we never
        // paint raw i18n keys for a frame.
        const initial = useLayoutStore.getState().model;
        if (initial) relocalizeTabNames(initial);
        return () => {
            i18nInstance.off('languageChanged', handler);
        };
    }, []);

    if (!model) return null;

    return (
        <div className="app-shell">
            <Layout model={model} factory={factory} onModelChange={handleModelChange} />
        </div>
    );
}
