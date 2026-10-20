import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {Blame, DiffFileAtCommit, FileHistory} from '../../../bindings/kugit/internal/service/reposervice';
import {DiffView} from '../DiffView/DiffView';

// 分割线可拖动范围：太窄看不清提交列表，太宽挤没差异区。
const SPLIT_DEFAULT = 25;
const SPLIT_MIN = 15;
const SPLIT_MAX = 70;

// 把 content 里所有匹配 query 的子串（大小写不敏感）包一层 <mark>。
// query 为空时原样返回，调用方已经保证不会传空字符串进来。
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

// 文件历史/Blame 弹窗：两个标签页。
// - 历史：git log --follow，每行显示作者/日期/主题/增删行数
// - Blame：每行标注最后修改它的提交（作者 日期）+ 行内容
interface Props {
    repoPath: string;
    path: string;
    onClose: () => void;
    /** Which tab to open on ("查看 Blame" 菜单项直接跳到 blame，其余入口默认历史)。 */
    initialTab?: 'history' | 'blame';
}

export function FileHistoryDialog({repoPath, path, onClose, initialTab}: Props) {
    const {t} = useTranslation();
    const [tab, setTab] = useState<'history' | 'blame'>(initialTab ?? 'history');
    const [history, setHistory] = useState<gitcli.FileHistoryEntry[] | null>(null);
    const [blame, setBlame] = useState<gitcli.BlameLine[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [maximized, setMaximized] = useState(false);
    // 提交历史标签页右侧的"该提交对此文件的差异"：选中一行提交即加载。
    const [selectedSha, setSelectedSha] = useState<string | null>(null);
    const [commitDiff, setCommitDiff] = useState<gitmodel.FileDiff | null>(null);
    const [diffLoading, setDiffLoading] = useState(false);
    // 提交列表 / 差异分割线：百分比 + 拖动状态。splitRef 是分栏容器本身，
    // 用它的宽度把鼠标 X 坐标换算成百分比。
    const [splitPercent, setSplitPercent] = useState(SPLIT_DEFAULT);
    const [resizing, setResizing] = useState(false);
    const splitRef = useRef<HTMLDivElement>(null);
    // Blame 搜索：内容子串匹配（大小写不敏感），当前命中项高亮 + 滚入视野。
    const [blameSearch, setBlameSearch] = useState('');
    const [blameMatchIndex, setBlameMatchIndex] = useState(0);
    const blameRowRefs = useRef<Array<HTMLDivElement | null>>([]);

    const onResizerMouseDown = (e: React.MouseEvent) => {
        e.preventDefault();
        const container = splitRef.current;
        if (!container) return;
        setResizing(true);
        const move = (ev: MouseEvent) => {
            const rect = container.getBoundingClientRect();
            const pct = ((ev.clientX - rect.left) / rect.width) * 100;
            setSplitPercent(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct)));
        };
        const up = () => {
            setResizing(false);
            document.body.style.removeProperty('cursor');
            document.body.style.removeProperty('user-select');
            window.removeEventListener('mousemove', move);
            window.removeEventListener('mouseup', up);
        };
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
    };

    // Esc 还原全屏（非全屏时不拦截 Esc，交给其他可能的处理者）。
    useEffect(() => {
        if (!maximized) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMaximized(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [maximized]);

    // 历史随打开即拉；blame 懒加载——只有切到该标签时才跑（大文件的
    // blame 输出可能不小，没必要每次都取）。
    useEffect(() => {
        if (!repoPath) return;
        setLoading(true);
        setError(null);
        setSelectedSha(null);
        setCommitDiff(null);
        // path 变了但组件没重新挂载（比如没关弹窗直接右键了另一个文件），
        // 这里必须把 blame 一并清空：下面的 Blame 拉取 effect 是靠
        // "blame === null" 判断要不要重新拉的，不清掉就会一直显示上一个
        // 文件的 blame。搜索状态同理清空，不然搜索词/命中位置对不上新文件。
        setBlame(null);
        setBlameSearch('');
        setBlameMatchIndex(0);
        FileHistory(repoPath, path)
            .then((h) => setHistory(h ?? []))
            .catch((err) => setError(String(err)))
            .finally(() => setLoading(false));
    }, [repoPath, path]);

    // 默认选中最新一条提交，右侧差异区不至于空白。
    useEffect(() => {
        if (selectedSha || !history || history.length === 0) return;
        setSelectedSha(history[0].sha);
    }, [history, selectedSha]);

    useEffect(() => {
        if (!repoPath || !selectedSha) {
            setCommitDiff(null);
            return;
        }
        setDiffLoading(true);
        DiffFileAtCommit(repoPath, selectedSha, path)
            .then((d) => setCommitDiff(d ?? null))
            .catch(() => setCommitDiff(null))
            .finally(() => setDiffLoading(false));
    }, [repoPath, selectedSha, path]);

    useEffect(() => {
        if (tab !== 'blame' || blame !== null || !repoPath) return;
        setLoading(true);
        setError(null);
        Blame(repoPath, path)
            .then((b) => setBlame(b ?? []))
            .catch((err) => setError(String(err)))
            .finally(() => setLoading(false));
    }, [tab, repoPath, path, blame]);

    // 搜索词命中的行号（在 blame 数组里的下标），大小写不敏感子串匹配。
    const blameQuery = blameSearch.trim().toLowerCase();
    const blameMatches = useMemo(() => {
        if (!blameQuery || !blame) return [];
        const idxs: number[] = [];
        blame.forEach((l, i) => {
            if (l.content.toLowerCase().includes(blameQuery)) idxs.push(i);
        });
        return idxs;
    }, [blame, blameQuery]);
    const blameMatchSet = useMemo(() => new Set(blameMatches), [blameMatches]);
    const activeBlameLine = blameMatches.length > 0 ? blameMatches[blameMatchIndex % blameMatches.length] : -1;

    // 搜索词一变就回到第一个命中；命中位置一变就把那一行滚入视野。
    useEffect(() => {
        setBlameMatchIndex(0);
    }, [blameQuery]);
    useEffect(() => {
        if (activeBlameLine < 0) return;
        blameRowRefs.current[activeBlameLine]?.scrollIntoView({block: 'center', behavior: 'smooth'});
    }, [activeBlameLine]);

    const gotoBlameMatch = (delta: 1 | -1) => {
        if (blameMatches.length === 0) return;
        setBlameMatchIndex((i) => (i + delta + blameMatches.length) % blameMatches.length);
    };

    return (
        <div className="modal-overlay">
            <div
                className={`modal file-history-modal ${maximized ? 'maximized' : ''}`}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="modal-head">
                    <h3>{t('filehistory.title', {path})}</h3>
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
                <div className="modal-tabs">
                    <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
                        {t('filehistory.historyTab')}
                    </button>
                    <button className={tab === 'blame' ? 'active' : ''} onClick={() => setTab('blame')}>
                        Blame
                    </button>
                </div>
                {error && <pre className="detail">{error}</pre>}
                {loading && <p className="modal-hint">{t('common.loading')}</p>}
                {tab === 'history' && history && (
                    <div className="file-history-split" ref={splitRef}>
                        <ul className="file-history-list" style={{flexBasis: `${splitPercent}%`}}>
                            {history.length === 0 && <li className="empty">{t('filehistory.emptyHistory')}</li>}
                            {history.map((h) => (
                                <li
                                    key={h.sha}
                                    className={`file-history-row ${selectedSha === h.sha ? 'selected' : ''}`}
                                    onClick={() => setSelectedSha(h.sha)}
                                >
                                    <span className="fh-meta">
                                        <span className="fh-author">{h.author}</span>
                                        <span className="fh-date">{(h.date || '').slice(0, 10)}</span>
                                    </span>
                                    <span className="fh-subject">{h.subject}</span>
                                    <span className="fh-nums">
                                        {h.additions > 0 && <span className="fh-add">+{h.additions}</span>}
                                        {h.deletions > 0 && <span className="fh-del">-{h.deletions}</span>}
                                    </span>
                                </li>
                            ))}
                        </ul>
                        <div
                            className={`file-history-resizer ${resizing ? 'dragging' : ''}`}
                            onMouseDown={onResizerMouseDown}
                        />
                        <div className="file-history-diff">
                            <DiffView diff={commitDiff} loading={diffLoading} embedded />
                        </div>
                    </div>
                )}
                {tab === 'blame' && blame && (
                    <>
                        <div className="blame-search-bar">
                            <input
                                className="blame-search-input"
                                type="text"
                                placeholder={t('filehistory.blameSearchPlaceholder')}
                                value={blameSearch}
                                onChange={(e) => setBlameSearch(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        gotoBlameMatch(e.shiftKey ? -1 : 1);
                                    } else if (e.key === 'Escape' && blameSearch) {
                                        // 先清搜索词；搜索框已空时才把 Esc 交还给外层
                                        // （比如全屏还原的快捷键）。
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setBlameSearch('');
                                    }
                                }}
                            />
                            {blameQuery && (
                                <span className="blame-search-count">
                                    {blameMatches.length > 0
                                        ? t('filehistory.blameSearchCount', {current: blameMatchIndex + 1, total: blameMatches.length})
                                        : t('filehistory.blameSearchNoMatch')}
                                </span>
                            )}
                            <button
                                className="blame-search-nav"
                                disabled={blameMatches.length === 0}
                                title={t('filehistory.blameSearchPrev')}
                                onClick={() => gotoBlameMatch(-1)}
                            >
                                ↑
                            </button>
                            <button
                                className="blame-search-nav"
                                disabled={blameMatches.length === 0}
                                title={t('filehistory.blameSearchNext')}
                                onClick={() => gotoBlameMatch(1)}
                            >
                                ↓
                            </button>
                        </div>
                        <div className="blame-view">
                            {blame.map((l, i) => (
                                <div
                                    key={l.lineNo}
                                    ref={(el) => {
                                        blameRowRefs.current[i] = el;
                                    }}
                                    className={`blame-line ${blameMatchSet.has(i) ? 'blame-line-match' : ''} ${i === activeBlameLine ? 'blame-line-active-match' : ''}`}
                                >
                                    <span className="blame-meta" title={`${l.sha.slice(0, 7)} ${l.author}`}>
                                        <span className="blame-author">{l.author}</span>
                                        <span className="blame-date">{(l.date || '').slice(0, 10)}</span>
                                    </span>
                                    <span className="blame-lineno">{l.lineNo}</span>
                                    <span className="blame-content">
                                        {blameQuery ? highlightMatches(l.content, blameQuery) : l.content}
                                    </span>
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
