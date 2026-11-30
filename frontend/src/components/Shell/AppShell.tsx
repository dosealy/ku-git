import {useEffect, useRef} from 'react';
import {Layout, Model, TabNode} from 'flexlayout-react';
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
import {formatError} from '../../i18n/formatError';
import i18nInstance from '../../i18n';
import {createDefaultModel, relocalizeTabNames, tName} from './panelNames';

function loadModel(): Model {
    const stored = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (stored) {
        try {
            // The storage key is versioned with the default layout's structure,
            // so stale shapes are never read back.
            return Model.fromJson(JSON.parse(stored));
        } catch {
            // fall through to default layout if the stored shape is invalid
        }
    }
    return createDefaultModel();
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
                return wrap(label, <DiffViewContainer node={node}/>);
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
