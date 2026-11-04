import {useEffect, useMemo, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ReadWorkingFile} from '../../../bindings/kugit/internal/service/reposervice';
import {formatError} from '../../i18n/formatError';
import {highlightMatches, LineFindBox, useLineFind} from '../Shell/LineFind';

// 独立的"查看文件内容"弹窗：直接读工作区当前文件内容显示，不依赖任何
// 提交历史——新文件没有提交，git blame/log 都帮不上忙，但内容还是能
// 直接从磁盘读到。故意不并进文件历史/Blame 那个弹窗，保持单一用途。
// Ctrl+F 在右上角悬浮出现搜索框。
interface Props {
    repoPath: string;
    path: string;
    onClose: () => void;
}

export function FileContentDialog({repoPath, path, onClose}: Props) {
    const {t} = useTranslation();
    const [content, setContent] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [maximized, setMaximized] = useState(false);

    useEffect(() => {
        if (!repoPath) return;
        setLoading(true);
        setError(null);
        setContent(null);
        ReadWorkingFile(repoPath, path)
            .then((c) => setContent(c ?? ''))
            .catch((err) => setError(formatError(err)))
            .finally(() => setLoading(false));
    }, [repoPath, path]);

    // Esc 还原全屏（非全屏时不拦截，交给其他可能的处理者）。
    useEffect(() => {
        if (!maximized) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMaximized(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [maximized]);

    const lines = useMemo(() => (content !== null ? content.split('\n') : null), [content]);
    const find = useLineFind(lines, lines !== null);

    return (
        <div className="modal-overlay">
            <div
                className={`modal file-content-modal ${maximized ? 'maximized' : ''}`}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="modal-head">
                    <h3>{t('filecontent.title', {path})}</h3>
                    <button
                        className="modal-close"
                        title={maximized ? t('filehistory.restoreTitle') : t('filehistory.maximizeTitle')}
                        onClick={() => setMaximized((v) => !v)}
                    >
                        <span className={`fh-expand-icon ${maximized ? 'is-maximized' : ''}`} aria-hidden>
                            ⛶
                        </span>
                    </button>
                </div>
                {error && <pre className="detail">{error}</pre>}
                {loading && <p className="modal-hint">{t('common.loading')}</p>}
                {lines && (
                    <div className="find-host">
                        <LineFindBox find={find} />
                        <div className="blame-view">
                            {lines.map((line, i) => (
                                <div
                                    key={i}
                                    ref={find.rowRef(i)}
                                    className={`blame-line content-line ${find.matchSet.has(i) ? 'blame-line-match' : ''} ${i === find.activeLine ? 'blame-line-active-match' : ''}`}
                                >
                                    <span className="blame-lineno">{i + 1}</span>
                                    <span className="blame-content">{highlightMatches(line, find.query)}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
        </div>
    );
}
