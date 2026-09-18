import {useEffect, useRef, useState} from 'react';
import {Model} from 'flexlayout-react';
import {useTranslation} from 'react-i18next';
import {Application} from '@wailsio/runtime';
import {OpenInExplorer} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useThemeStore} from '../../state/themeStore';
import {useProgressStore} from '../../state/progressStore';
import {useLayoutStore} from '../../state/layoutStore';
import {LAYOUT_STORAGE_KEY} from '../../state/layoutStorageKey';
import {addRepoWithInit} from '../../actions/repoActions';
import {showPanel} from './panelActions';
import {defaultLayout} from './layoutConfig';
import {AboutModal} from './AboutModal';
import {AddRemoteDialog} from './AddRemoteDialog';
import {CloneDialog} from './CloneDialog';
import {CredentialsDialog} from './CredentialsDialog';
import {GitignoreDialog} from '../StagePanel/GitignoreDialog';
import {MergeToolDialog} from './MergeToolDialog';
import {LanguageSwitcher} from '../Settings/LanguageSwitcher';

interface MenuItem {
    label: string;
    onClick?: () => void;
    disabled?: boolean;
    disabledHint?: string;
}

interface MenuSeparator {
    separator: true;
}

type MenuEntry = MenuItem | MenuSeparator;

function isSeparator(entry: MenuEntry): entry is MenuSeparator {
    return 'separator' in entry;
}

interface Menu {
    label: string;
    items: MenuEntry[];
}

export function MenuBar({gitVersion}: {gitVersion: string}) {
    const {t} = useTranslation();
    const [openMenu, setOpenMenu] = useState<string | null>(null);
    const [showAbout, setShowAbout] = useState(false);
    const [addingRemote, setAddingRemote] = useState(false);
    const [showingClone, setShowingClone] = useState(false);
    const [showingCredentials, setShowingCredentials] = useState(false);
    const [showingMergeTool, setShowingMergeTool] = useState(false);
    const [editingGitignore, setEditingGitignore] = useState(false);
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const toggleTheme = useThemeStore((s) => s.toggle);
    const activeOp = useProgressStore((s) => s.active);
    const model = useLayoutStore((s) => s.model);
    const setModel = useLayoutStore((s) => s.setModel);
    const menuBarRef = useRef<HTMLDivElement>(null);

    // A click on the menu bar strip itself never reaches us from *outside*
    // the strip: the dropdown-close handler on .menu-bar only sees clicks
    // that bubble up through it, so clicking a panel body or blank canvas
    // left the menu open forever. Instead, while a menu is open, watch for
    // pointerdown anywhere in the window and close unless the press landed
    // inside the menu bar (its own handlers then manage toggling).
    // pointerdown (not click) fires before any item's onClick, so an item
    // click still runs its action instead of being dismissed early.
    useEffect(() => {
        if (openMenu === null) return;
        const onPointerDown = (e: PointerEvent) => {
            if (menuBarRef.current && e.target instanceof Node && menuBarRef.current.contains(e.target)) {
                return;
            }
            setOpenMenu(null);
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpenMenu(null);
        };
        window.addEventListener('pointerdown', onPointerDown);
        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('pointerdown', onPointerDown);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [openMenu]);

    const selectTab = (tabId: string) => {
        const newModel = showPanel(model, tabId);
        if (newModel) setModel(newModel);
    };

    const addRepo = async () => {
        await addRepoWithInit('', bumpRefresh);
    };

    const openInExplorer = async () => {
        if (!repoPath) return;
        try {
            await OpenInExplorer(repoPath);
        } catch (err) {
            // 菜单入口没有常驻的错误展示区域，失败时仅记录日志。
            console.error(t('menu.errors.openExplorer'), err);
        }
    };

    const resetLayout = () => {
        // Reset in-memory and persisted layout without reloading the page:
        // a full page reload in the Wails WebView2 host occasionally leaves
        // the Wails JS bridge mid-init, which then wedges the app on the
        // "正在检测 git 环境…" screen until the user kills and restarts the
        // process. Replacing the model in place lets flexlayout
        // re-render the default layout immediately.
        setModel(Model.fromJson(defaultLayout));
        try {
            localStorage.removeItem(LAYOUT_STORAGE_KEY);
        } catch {
            // localStorage can be disabled in some privacy modes; not
            // fatal — the in-memory reset still takes effect.
        }
    };

    // "menu.X" names refer to the top-level menu strip; "menu.X.Y" are
    // individual items in that menu. disabledHint keys are shared with
    // the corresponding context menu so both surfaces stay in sync.
    const noRepoHint = t('menu.disabled.noRepo');
    const cloneBusyHint = t('menu.disabled.cloneBusy');
    const menus: Menu[] = [
        {
            label: t('shell.menu.file'),
            items: [
                {
                    label: t('menu.file.editGitignore'),
                    disabled: !repoPath,
                    disabledHint: noRepoHint,
                    onClick: () => setEditingGitignore(true),
                },
                {
                    label: t('menu.file.openInExplorer'),
                    disabled: !repoPath,
                    disabledHint: noRepoHint,
                    onClick: openInExplorer,
                },
                {separator: true},
                {label: t('menu.file.quit'), onClick: () => Application.Quit()},
            ],
        },
        {
            label: t('shell.menu.repository'),
            items: [
                {label: t('menu.repo.add'), onClick: addRepo},
                {
                    label: t('menu.repo.clone'),
                    disabled: activeOp?.op === 'clone',
                    disabledHint: cloneBusyHint,
                    onClick: () => setShowingClone(true),
                },
                {
                    label: t('menu.repo.addRemote'),
                    disabled: !repoPath,
                    disabledHint: noRepoHint,
                    onClick: () => setAddingRemote(true),
                },
                {label: t('menu.repo.refresh'), onClick: bumpRefresh},
            ],
        },
        {
            label: t('shell.menu.view'),
            items: [
                {label: t('menu.view.repos'), onClick: () => selectTab('tab-repos')},
                {label: t('menu.view.branches'), onClick: () => selectTab('tab-branches')},
                {label: t('menu.view.worktree'), onClick: () => selectTab('tab-worktree')},
                {label: t('menu.view.stage'), onClick: () => selectTab('tab-stage')},
                {label: t('menu.view.fileBrowser'), onClick: () => selectTab('tab-file-browser')},
                {label: t('menu.view.graph'), onClick: () => selectTab('tab-graph')},
                {label: t('menu.view.diff'), onClick: () => selectTab('tab-diff')},
                {label: t('menu.view.commitDetail'), onClick: () => selectTab('tab-commit-detail')},
                {label: t('menu.view.toggleTheme'), onClick: toggleTheme},
                {label: t('menu.view.resetLayout'), onClick: resetLayout},
            ],
        },
        {
            label: t('shell.menu.tools'),
            items: [
                {
                    label: t('menu.tools.credentials'),
                    onClick: () => setShowingCredentials(true),
                },
                {
                    label: t('menu.tools.mergeTool'),
                    disabled: !repoPath,
                    disabledHint: noRepoHint,
                    onClick: () => setShowingMergeTool(true),
                },
            ],
        },
        {
            label: t('shell.menu.help'),
            items: [
                {label: t('menu.help.about'), onClick: () => setShowAbout(true)},
            ],
        },
    ];

    return (
        <div className="menu-bar" ref={menuBarRef} onClick={() => setOpenMenu(null)}>
            {menus.map((menu) => (
                <div key={menu.label} className="menu-bar-item-wrap">
                    <span
                        className={`menu-bar-item ${openMenu === menu.label ? 'open' : ''}`}
                        onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenu(openMenu === menu.label ? null : menu.label);
                        }}
                    >
                        {menu.label}
                    </span>
                    {openMenu === menu.label && (
                        <div className="menu-dropdown" onClick={(e) => e.stopPropagation()}>
                            {menu.items.map((item, i) =>
                                isSeparator(item) ? (
                                    <div key={`separator-${i}`} className="menu-dropdown-separator" />
                                ) : (
                                    <div
                                        key={item.label}
                                        className={`menu-dropdown-item ${item.disabled ? 'disabled' : ''}`}
                                        title={item.disabledHint}
                                        onClick={() => {
                                            if (item.disabled) return;
                                            item.onClick?.();
                                            setOpenMenu(null);
                                        }}
                                    >
                                        {item.label}
                                    </div>
                                ),
                            )}
                        </div>
                    )}
                </div>
            ))}
            <LanguageSwitcher />
            {showAbout && <AboutModal gitVersion={gitVersion} onClose={() => setShowAbout(false)} />}
            {addingRemote && (
                <AddRemoteDialog
                    repoPath={repoPath}
                    onClose={(added) => {
                        setAddingRemote(false);
                        if (added) bumpRefresh();
                    }}
                />
            )}
            {showingClone && (
                <CloneDialog
                    onClose={() => {
                        setShowingClone(false);
                        // A finished clone already added the repo via
                        // CloneRepository -> AddRepoToList; the tree only
                        // needs a refresh pass to show it.
                        bumpRefresh();
                    }}
                />
            )}
            {showingCredentials && <CredentialsDialog onClose={() => setShowingCredentials(false)} />}
            {showingMergeTool && repoPath && (
                <MergeToolDialog repoPath={repoPath} onClose={() => setShowingMergeTool(false)} />
            )}
            {editingGitignore && repoPath && (
                <GitignoreDialog
                    repoPath={repoPath}
                    onClose={() => setEditingGitignore(false)}
                    onSaved={bumpRefresh}
                />
            )}
        </div>
    );
}
