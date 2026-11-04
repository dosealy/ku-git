import {Actions, Model, Node, TabNode} from 'flexlayout-react';
import i18nInstance from '../../i18n';
import {defaultLayout} from './layoutConfig';

// Map each registered panel component to its i18n name key. This is the
// single source of truth for "what should this tab be called right now".
// factory(), the languageChanged handler and the layout reset all go through
// tName() so they can never drift apart.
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

export function tName(component: string | undefined): string {
    if (!component) return '';
    const key = PANEL_NAME_KEYS[component];
    if (!key) return component;
    const translated = i18nInstance.t(key);
    // i18next returns the key itself when no translation is registered;
    // fall back to the component name so the tab still has *something*
    // readable rather than the raw i18n path.
    return translated === key ? component : (translated as string);
}

// Rename every tab in the model so its visible name matches the current
// language. flexlayout-react renders tab titles straight from the node's
// `name` attribute, so the only way to make tabs follow language
// changes is to rewrite the attribute. We use the official Actions.renameTab
// path (not setName directly) so flexlayout's reducer fires and the
// change is reflected in any subsequent toJson() / persistence cycle.
//
// Each tab's name is derived from its component's i18n key; tabs whose
// component has no registered key are left alone.
export function relocalizeTabNames(model: Model): void {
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

// The default layout as a model whose tab names are already translated.
// defaultLayout stores i18n keys as tab names, so a model built straight from
// it would show raw keys until the next language change.
export function createDefaultModel(): Model {
    const model = Model.fromJson(defaultLayout);
    relocalizeTabNames(model);
    return model;
}
