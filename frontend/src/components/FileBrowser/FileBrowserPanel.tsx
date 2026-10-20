import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import {ListDirFiles, RevealPathInExplorer} from '../../../bindings/kugit/internal/service/reposervice';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {toast} from '../../state/toastStore';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import {FileHistoryDialog} from '../StagePanel/FileHistoryDialog';
import {FileContentDialog} from './FileContentDialog';

// 文件面板：浏览"仓库"面板里当前选中目录下的全部文件（不只是有改动
// 的文件——那是"变更"面板的职责）。folderFilter 是仓库树点击目录时
// 写入的同一个全局状态，为空即仓库根目录。
export function FileBrowserPanel() {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const folderFilter = useActiveRepoStore((s) => s.folderFilter);
    const refreshToken = useActiveRepoStore((s) => s.refreshToken);
    const [files, setFiles] = useState<gitcli.DirFileEntry[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [menu, setMenu] = useState<{x: number; y: number; path: string} | null>(null);
    const [historyPath, setHistoryPath] = useState<string | null>(null);
    const [blamePath, setBlamePath] = useState<string | null>(null);
    const [contentPath, setContentPath] = useState<string | null>(null);

    useEffect(() => {
        if (!repoPath) {
            setFiles(null);
            return;
        }
        setError(null);
        ListDirFiles(repoPath, folderFilter ?? '')
            .then((f) => setFiles(f ?? []))
            .catch((err) => setError(String(err)));
    }, [repoPath, folderFilter, refreshToken]);

    // path 是仓库相对路径，交给后端拼绝对路径并做仓库归属校验
    // （RevealPathInExplorer 同时接受文件与目录）。
    const revealInExplorer = async (path: string) => {
        if (!repoPath) return;
        try {
            await RevealPathInExplorer(repoPath, path);
        } catch (err) {
            toast.error(String(err));
        }
    };

    if (!repoPath) {
        return <div className="panel empty-hint">{t('filebrowser.noRepo')}</div>;
    }

    return (
        <div className="panel file-browser-panel">
            <div className="file-browser-path" title={folderFilter || '/'}>
                <span className="folder-icon" aria-hidden>
                    📁
                </span>
                <span className="file-browser-path-text">{folderFilter ? `${folderFilter}/` : t('filebrowser.root')}</span>
            </div>
            {error && <pre className="detail">{error}</pre>}
            <ul className="tree-children file-browser-list">
                {(files ?? []).map((f) => (
                    <li
                        key={f.path}
                        className="tree-row"
                        onContextMenu={(e) => {
                            e.preventDefault();
                            setMenu({x: e.clientX, y: e.clientY, path: f.path});
                        }}
                        title={f.path}
                    >
                        <span className="tree-row-main">{f.name}</span>
                    </li>
                ))}
                {files && files.length === 0 && <li className="tree-row empty">{t('filebrowser.empty')}</li>}
            </ul>
            {menu && (
                <ContextMenu
                    x={menu.x}
                    y={menu.y}
                    items={
                        [
                            {label: t('filebrowser.menuBlame'), onClick: () => setBlamePath(menu.path)},
                            {
                                label: t('stage.menuFileHistory'),
                                title: t('stage.menuFileHistoryTitle'),
                                onClick: () => setHistoryPath(menu.path),
                            },
                            {
                                label: t('filebrowser.menuContent'),
                                title: t('filebrowser.menuContentTitle'),
                                onClick: () => setContentPath(menu.path),
                            },
                            {label: t('repotree.openInExplorer'), onClick: () => revealInExplorer(menu.path)},
                        ] satisfies ContextMenuItem[]
                    }
                    onClose={() => setMenu(null)}
                />
            )}
            {historyPath && (
                <FileHistoryDialog repoPath={repoPath} path={historyPath} onClose={() => setHistoryPath(null)} />
            )}
            {blamePath && (
                <FileHistoryDialog
                    repoPath={repoPath}
                    path={blamePath}
                    initialTab="blame"
                    onClose={() => setBlamePath(null)}
                />
            )}
            {contentPath && (
                <FileContentDialog repoPath={repoPath} path={contentPath} onClose={() => setContentPath(null)} />
            )}
        </div>
    );
}
