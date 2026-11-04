import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';

// 按行查找：Ctrl+F 在内容区右上角弹出悬浮搜索框，大小写不敏感的子串匹配，
// Enter / Shift+Enter 跳转下一个 / 上一个命中，Esc 关闭。Blame 与"查看文件
// 内容"两个弹窗共用。

// 把 content 里所有匹配 query 的子串（大小写不敏感）包一层 <mark>。
// query 为空时原样返回整行。
export function highlightMatches(content: string, query: string) {
    if (!query) return content;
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

export interface LineFind {
    open: boolean;
    text: string;
    /** 小写后的搜索词，空串表示没有在搜索。 */
    query: string;
    matches: number[];
    matchSet: Set<number>;
    /** 当前命中的行下标，没有命中时为 -1。 */
    activeLine: number;
    matchIndex: number;
    inputRef: React.RefObject<HTMLInputElement | null>;
    setText: (v: string) => void;
    goto: (delta: 1 | -1) => void;
    close: () => void;
    /** 行元素的 ref 回调，用来把当前命中行滚入视野。 */
    rowRef: (i: number) => (el: HTMLElement | null) => void;
}

// lines 是被搜索的每一行文本；换了内容（lines 引用变化）就关闭搜索并清空。
// enabled 为 false 时不响应 Ctrl+F（内容还没出现，或不在可搜索的标签页）。
export function useLineFind(lines: string[] | null, enabled: boolean): LineFind {
    const [open, setOpen] = useState(false);
    const [text, setText] = useState('');
    const [matchIndex, setMatchIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const rows = useRef<Array<HTMLElement | null>>([]);

    const query = text.toLowerCase();

    useEffect(() => {
        setOpen(false);
        setText('');
        setMatchIndex(0);
    }, [lines]);

    useEffect(() => {
        if (!enabled) return;
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
                // 拦掉 WebView 自带的页面查找，换成这里的悬浮搜索框。
                e.preventDefault();
                setOpen(true);
                // 已经打开时再按 Ctrl+F：重新聚焦并全选，方便直接改搜索词。
                requestAnimationFrame(() => {
                    inputRef.current?.focus();
                    inputRef.current?.select();
                });
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [enabled]);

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

    // 搜索词一变就回到第一个命中；命中位置一变就把那一行滚入视野。
    useEffect(() => {
        setMatchIndex(0);
    }, [query]);
    useEffect(() => {
        if (activeLine < 0) return;
        rows.current[activeLine]?.scrollIntoView({block: 'center', behavior: 'smooth'});
    }, [activeLine]);

    return {
        open,
        text,
        query,
        matches,
        matchSet,
        activeLine,
        matchIndex,
        inputRef,
        setText,
        goto: (delta) => {
            if (matches.length === 0) return;
            setMatchIndex((i) => (i + delta + matches.length) % matches.length);
        },
        close: () => {
            setOpen(false);
            setText('');
        },
        rowRef: (i) => (el) => {
            rows.current[i] = el;
        },
    };
}

// 悬浮在 .find-host（相对定位容器）右上角的搜索框；未打开时不渲染。
export function LineFindBox({find}: {find: LineFind}) {
    const {t} = useTranslation();
    if (!find.open) return null;
    return (
        <div className="find-box" role="search">
            <input
                ref={find.inputRef}
                className="find-input"
                type="text"
                placeholder={t('filehistory.blameSearchPlaceholder')}
                value={find.text}
                autoFocus
                onChange={(e) => find.setText(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        find.goto(e.shiftKey ? -1 : 1);
                    } else if (e.key === 'Escape') {
                        // 只关搜索框，不让 Esc 继续冒泡到"全屏还原"等外层处理。
                        e.preventDefault();
                        e.stopPropagation();
                        find.close();
                    }
                }}
            />
            {find.query && (
                <span className="find-count">
                    {find.matches.length > 0
                        ? t('filehistory.blameSearchCount', {current: find.matchIndex + 1, total: find.matches.length})
                        : t('filehistory.blameSearchNoMatch')}
                </span>
            )}
            <button
                className="find-nav"
                disabled={find.matches.length === 0}
                title={t('filehistory.blameSearchPrev')}
                onClick={() => find.goto(-1)}
            >
                ↑
            </button>
            <button
                className="find-nav"
                disabled={find.matches.length === 0}
                title={t('filehistory.blameSearchNext')}
                onClick={() => find.goto(1)}
            >
                ↓
            </button>
            <button className="find-nav" title={t('filehistory.blameSearchClose')} onClick={find.close}>
                ✕
            </button>
        </div>
    );
}
