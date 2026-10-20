import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ReadWorkingFile} from '../../../bindings/kugit/internal/service/reposervice';

// 独立的"查看文件内容"弹窗：直接读工作区当前文件内容显示，不依赖任何
// 提交历史——新文件没有提交，git blame/log 都帮不上忙，但内容还是能
// 直接从磁盘读到。故意不并进文件历史/Blame 那个弹窗，保持单一用途。
interface Props {
    repoPath: string;
    path: string;
    onClose: () => void;
}

// 复用 FileHistoryDialog 的高亮实现：把 content 里所有匹配 query 的子串
// （大小写不敏感）包一层 <mark>。query 为空时原样返回。
function highlightMatches(content: string, query: string) {
    const lower = content.toLowerCase();
    const q = query.toLowerCase();
    const parts: React.ReactNode[] = [];
    let start = 0;
    let idx = lower.indexOf(q, start);
    let key = 0;
    while (idx !== -1) {
        if (idx > start) parts.push(content.slice(start, idx));
        parts.push(
            <mark key={key++} className="blame-search-hit">
                {content.slice(idx, idx + q.length)}
            </mark>,
        );
        start = idx + q.length;
        idx = lower.indexOf(q, start);
    }
    if (start < content.length) parts.push(content.slice(start));
    return parts;
}

export function FileContentDialog({repoPath, path, onClose}: Props) {
    const {t} = useTranslation();
    const [content, setContent] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [maximized, setMaximized] = useState(false);
    const [search, setSearch] = useState('');
    const [matchIndex, setMatchIndex] = useState(0);
    const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

    useEffect(() => {
        if (!repoPath) return;
        setLoading(true);
        setError(null);
        setSearch('');
        setMatchIndex(0);
        ReadWorkingFile(repoPath, path)
            .then((c) => setContent(c ?? ''))
            .catch((err) => setError(String(err)))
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

    const query = search.trim().toLowerCase();
    const matches = useMemo(() => {
        if (!query || !lines) return [];
        const idxs: number[] = [];
        lines.forEach((line, i) => {
            if (line.toLowerCase().includes(query)) idxs.push(i);
        });
        return idxs;
    }, [lines, query]);
    const matchSet = useMemo(() => new Set(matches), [matches]);
    const activeLine = matches.length > 0 ? matches[matchIndex % matches.length] : -1;

    useEffect(() => {
        setMatchIndex(0);
    }, [query]);
    useEffect(() => {
        if (activeLine < 0) return;
        rowRefs.current[activeLine]?.scrollIntoView({block: 'center', behavior: 'smooth'});
    }, [activeLine]);

    const gotoMatch = (delta: 1 | -1) => {
        if (matches.length === 0) return;
        setMatchIndex((i) => (i + delta + matches.length) % matches.length);
    };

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
                    <>
                        <div className="blame-search-bar">
                            <input
                                className="blame-search-input"
                                type="text"
                                placeholder={t('filehistory.blameSearchPlaceholder')}
                                value={search}
                                autoFocus
                                onChange={(e) => setSearch(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        gotoMatch(e.shiftKey ? -1 : 1);
                                    } else if (e.key === 'Escape' && search) {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setSearch('');
                                    }
                                }}
                            />
                            {query && (
                                <span className="blame-search-count">
                                    {matches.length > 0
                                        ? t('filehistory.blameSearchCount', {current: matchIndex + 1, total: matches.length})
                                        : t('filehistory.blameSearchNoMatch')}
                                </span>
                            )}
                            <button
                                className="blame-search-nav"
                                disabled={matches.length === 0}
                                title={t('filehistory.blameSearchPrev')}
                                onClick={() => gotoMatch(-1)}
                            >
                                ↑
                            </button>
                            <button
                                className="blame-search-nav"
                                disabled={matches.length === 0}
                                title={t('filehistory.blameSearchNext')}
                                onClick={() => gotoMatch(1)}
                            >
                                ↓
                            </button>
                        </div>
                        <div className="blame-view">
                            {lines.map((line, i) => (
                                <div
                                    key={i}
                                    ref={(el) => {
                                        rowRefs.current[i] = el;
                                    }}
                                    className={`blame-line content-line ${matchSet.has(i) ? 'blame-line-match' : ''} ${i === activeLine ? 'blame-line-active-match' : ''}`}
                                >
                                    <span className="blame-lineno">{i + 1}</span>
                                    <span className="blame-content">{query ? highlightMatches(line, query) : line}</span>
                                </div>
                            ))}
                        </div>
                    </>
                )}
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
        </div>
    );
}
