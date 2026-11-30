import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {Blame, DiffFileAtCommit, FileHistory} from '../../../bindings/kugit/internal/service/reposervice';
import {formatError} from '../../i18n/formatError';
import {DiffFullscreenContext, DiffView} from '../DiffView/DiffView';
import {highlightMatches, LineFindBox, useLineFind} from '../Shell/LineFind';

// 分割线可拖动范围：太窄看不清提交列表，太宽挤没差异区。
const SPLIT_DEFAULT = 25;
const SPLIT_MIN = 15;
const SPLIT_MAX = 70;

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
        FileHistory(repoPath, path)
            .then((h) => setHistory(h ?? []))
            .catch((err) => setError(formatError(err)))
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
        let active = true;
        setDiffLoading(true);
        DiffFileAtCommit(repoPath, selectedSha, path)
            .then((d) => active && setCommitDiff(d ?? null))
            .catch(() => active && setCommitDiff(null))
            .finally(() => active && setDiffLoading(false));
        return () => {active=false;};
    }, [repoPath, selectedSha, path]);

    useEffect(() => {
        if (tab !== 'blame' || blame !== null || !repoPath) return;
        setLoading(true);
        setError(null);
        Blame(repoPath, path)
            .then((b) => setBlame(b ?? []))
            .catch((err) => setError(formatError(err)))
            .finally(() => setLoading(false));
    }, [tab, repoPath, path, blame]);

    // Ctrl+F 在 Blame 内容区右上角弹出悬浮搜索框；只在 Blame 标签页生效。
    const blameLines = useMemo(() => (blame ? blame.map((l) => l.content) : null), [blame]);
    const find = useLineFind(blameLines, tab === 'blame' && blame !== null);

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
                            <DiffFullscreenContext.Provider value={maximized}><DiffView diff={commitDiff} loading={diffLoading} source={selectedSha ? {repo:repoPath,mode:"commit",b:selectedSha} : undefined} embedded /></DiffFullscreenContext.Provider>
                        </div>
                    </div>
                )}
                {tab === 'blame' && blame && (
                    <div className="find-host">
                        <LineFindBox find={find} />
                        <div className="blame-view">
                            {blame.map((l, i) => (
                                <div
                                    key={l.lineNo}
                                    ref={find.rowRef(i)}
                                    className={`blame-line ${find.matchSet.has(i) ? 'blame-line-match' : ''} ${i === find.activeLine ? 'blame-line-active-match' : ''}`}
                                >
                                    <span className="blame-meta" title={`${l.sha.slice(0, 7)} ${l.author}`}>
                                        <span className="blame-author">{l.author}</span>
                                        <span className="blame-date">{(l.date || '').slice(0, 10)}</span>
                                    </span>
                                    <span className="blame-lineno">{l.lineNo}</span>
                                    <span className="blame-content">{highlightMatches(l.content, find.query)}</span>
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
