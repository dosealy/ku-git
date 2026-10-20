import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useVirtualizer} from '@tanstack/react-virtual';
import {Actions} from 'flexlayout-react';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import type * as graph from '../../../bindings/kugit/internal/graph/models';
import {
    Checkout,
    CherryPick,
    CommitsBySHA,
    CreateBranch,
    CreateTag,
    ListRefDecorations,
    ListRemotes,
    LogTopology,
    PushTag,
    ResetToCommit,
    RevertCommit,
} from '../../../bindings/kugit/internal/service/reposervice';
import i18n from '../../i18n';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {useActivityLogStore} from '../../state/activityLogStore';
import {useCommitGraphStore} from '../../state/commitGraphStore';
import {useLayoutStore} from '../../state/layoutStore';
import {toast} from '../../state/toastStore';
import {ConfirmDialog} from '../Shell/ConfirmDialog';
import {CheckoutConfirmDialog} from '../Shell/CheckoutConfirmDialog';
import {ContextMenu, type ContextMenuItem} from '../Shell/ContextMenu';
import {RemoteBranchPicker} from '../Shell/RemoteBranchPicker';

const ROW_HEIGHT = 24;
const LANE_WIDTH = 16;
const DOT_RADIUS = 4;
const LANE_COLORS = ['#4b3fe3', '#27d2bf', '#e8463a', '#efaa17', '#1dc981', '#61afef', '#c678dd', '#e06c75'];
const INITIAL_WINDOW = 300;
const PAGE_SIZE = 500;
// commitCache is an LRU of fetched commit details keyed by SHA. Without
// an upper bound a long scroll through a 100k-commit repo would pin
// the full author/subject/date of every loaded row in memory, which
// scales into the hundreds of MB. We keep two pages worth of entries
// (the current one being scrolled plus the previous one for
// back-scroll); the rest is dropped oldest-first.
const COMMIT_CACHE_CAP = 2 * PAGE_SIZE;
const LOAD_MORE_THRESHOLD = 20; // rows from the bottom of the loaded window
// 顶部悬浮过滤条占位的高度（px）。行的绝对定位 top 与 canvas 的
// rowYAbs 都要加上这个偏移，保证圆点/连线与文字行对齐。
const FILTER_BAR_HEIGHT = 34;

function laneColor(lane: number): string {
    return LANE_COLORS[lane % LANE_COLORS.length];
}

// Chip order on a row: local branch tips first, then tags, then remote
// tracking tips ("dev  tag  origin/dev  subject…").
function kindOrder(kind: string): number {
    switch (kind) {
        case 'local':
            return 0;
        case 'tag':
            return 1;
        default:
            return 2;
    }
}

function formatDate(iso: string): string {
    try {
        return new Date(iso).toLocaleString(i18n.language, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        });
    } catch {
        return iso;
    }
}

export function CommitGraphView() {
    const {t} = useTranslation();
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const updateSummary = useActiveRepoStore((s) => s.updateSummary);
    const refreshToken = useActiveRepoStore((s) => s.refreshToken);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);
    const compareBase = useActiveRepoStore((s) => s.compareBase);
    const setCompareBase = useActiveRepoStore((s) => s.setCompareBase);
    const setCompareSelection = useActiveRepoStore((s) => s.setCompareSelection);
    const selectedSHA = useCommitGraphStore((s) => s.selectedSHA);
    const setSelectedSHA = useCommitGraphStore((s) => s.setSelectedSHA);
    const log = useActivityLogStore((s) => s.log);

    const [rows, setRows] = useState<graph.Row[]>([]);
    const [commitCache, setCommitCache] = useState<Map<string, gitmodel.Commit>>(new Map());
    const [maxCount, setMaxCount] = useState(INITIAL_WINDOW);
    const [hasMore, setHasMore] = useState(true);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [rowMenu, setRowMenu] = useState<{x: number; y: number; sha: string} | null>(null);
    // 提交历史过滤：关键字（匹配主题/作者）+ 模式（全部/仅作者）。
    // 纯前端过滤已加载窗口内的提交——配合无限滚动，用户想搜更早的
    // 历史时继续下拉加载即可。
    const [filterText, setFilterText] = useState('');
    const [filterByAuthor, setFilterByAuthor] = useState(false);
    const [tagForm, setTagForm] = useState<{sha: string; name: string; message: string} | null>(null);
    const [pushTagForm, setPushTagForm] = useState<{tag: string} | null>(null);
    // 重置模式选择弹窗（soft/mixed/hard 三选一）与还原确认弹窗。
    const [resetForm, setResetForm] = useState<{sha: string} | null>(null);
    const [revertConfirm, setRevertConfirm] = useState<{sha: string} | null>(null);
    const [cherryPickConfirm, setCherryPickConfirm] = useState<{sha: string} | null>(null);
    // 检出历史提交的确认弹窗：选择直接检出（分离 HEAD）还是创建新分支再检出。
    const [checkoutForm, setCheckoutForm] = useState<{sha: string; subject: string} | null>(null);
    const [remotes, setRemotes] = useState<gitcli.Remote[]>([]);
    // sha -> refs pointing at that commit (local branch tips, remote
    // tracking tips, tags — like `git log --decorate`). One git call via
    // ListRefDecorations; annotated tags are dereferenced on the backend,
    // so this is a plain grouping.
    const [decorationsBySHA, setDecorationsBySHA] = useState<Map<string, gitcli.Decoration[]>>(new Map());

    const scrollRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const prevRowCountRef = useRef(0);
    // maxCount of the previous *completed* topology fetch. Used to tell
    // "window grew but row count didn't" (=> history exhausted) apart from
    // "refresh with unchanged window" (=> says nothing about hasMore).
    const prevMaxCountRef = useRef(0);
    const fetchingSHAsRef = useRef<Set<string>>(new Set());
    // Negative cache: SHAs requested from CommitsBySHA that the backend did
    // not return (unparsable commit subjects, commits GC'd between the
    // topology fetch and the detail fetch). Without this, such a SHA looks
    // "missing" on every re-run of the effect below, and because the effect
    // depends on commitCache, the failed fetch -> new Map -> re-run cycle
    // closes into an infinite RPC loop at ~one git call per second.
    const attemptedSHAsRef = useRef<Set<string>>(new Set());
    // Always holds the latest repoPath. In-flight fetches compare their
    // captured repoPath against it so a response that lands after a repo
    // switch is dropped instead of overwriting the new repo's state.
    const repoPathRef = useRef<string | null>(repoPath);

    // Must be declared before the fetch effects: effects run in declaration
    // order, so this guarantees repoPathRef is already updated when they
    // (and their .then callbacks) read it on the same commit.
    useEffect(() => {
        repoPathRef.current = repoPath;
    }, [repoPath]);

    // Load remotes for the push-tag picker. Fetched once per repo and
    // refreshed when something (a tag push) might have changed them.
    useEffect(() => {
        if (!repoPath) {
            setRemotes([]);
            return;
        }
        ListRemotes(repoPath)
            .then((r) => {
                if (repoPathRef.current === repoPath) setRemotes(r ?? []);
            })
            .catch(() => {
                if (repoPathRef.current === repoPath) setRemotes([]);
            });
    }, [repoPath, refreshToken]);

    // Refs (branches + tags) for the row chips: refreshed with the same
    // cadence as the topology (a created/checked-out/fetched branch or a
    // created/deleted tag must show up without a manual reload). Failure
    // is non-fatal — rows just render without their chips.
    useEffect(() => {
        if (!repoPath) {
            setDecorationsBySHA(new Map());
            return;
        }
        ListRefDecorations(repoPath)
            .then((decos) => {
                if (repoPathRef.current !== repoPath) return;
                const next = new Map<string, gitcli.Decoration[]>();
                for (const d of decos ?? []) {
                    const list = next.get(d.sha);
                    if (list) list.push(d);
                    else next.set(d.sha, [d]);
                }
                setDecorationsBySHA(next);
            })
            .catch(() => {
                if (repoPathRef.current === repoPath) setDecorationsBySHA(new Map());
            });
    }, [repoPath, refreshToken]);

    const checkoutCommit = async (sha: string) => {
        if (!repoPath) return;
        try {
            const summary = await Checkout(repoPath, sha);
            if (summary) updateSummary(summary);
            log(t('graph.log.checkedOut', {sha: sha.slice(0, 7)}));
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const submitTag = async () => {
        if (!repoPath || !tagForm || !tagForm.name.trim()) {
            setTagForm(null);
            return;
        }
        const {sha, name, message} = tagForm;
        try {
            await CreateTag(repoPath, name.trim(), sha, message.trim());
            log(t('graph.log.tagCreated', {sha: sha.slice(0, 7), name: name.trim()}));
            setTagForm(null);
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const pushTagTo = async (remote: string, tag: string) => {
        if (!repoPath) return;
        try {
            await PushTag(repoPath, remote, tag);
            log(t('graph.log.tagPushed', {tag, remote}));
            setPushTagForm(null);
        } catch (err) {
            toast.error(String(err));
        }
    };

    // git revert：创建一个新提交撤销所选提交的更改，不动既有历史。
    const revertCommit = async (sha: string) => {
        if (!repoPath) return;
        try {
            await RevertCommit(repoPath, sha);
            log(t('graph.log.reverted', {sha: sha.slice(0, 7)}));
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    // git cherry-pick：把所选提交作为一个新提交摘到当前分支顶部。
    const cherryPickCommit = async (sha: string) => {
        if (!repoPath) return;
        try {
            await CherryPick(repoPath, sha);
            log(t('graph.log.cherryPicked', {sha: sha.slice(0, 7)}));
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    // git reset：把当前分支指到所选提交。mode 决定索引/工作区是否跟着走。
    const resetTo = async (sha: string, mode: 'soft' | 'mixed' | 'hard') => {
        if (!repoPath) return;
        try {
            const summary = await ResetToCommit(repoPath, sha, mode);
            if (summary) updateSummary(summary);
            log(t('graph.log.resetDone', {mode: resetModeLabel(mode), sha: sha.slice(0, 7)}));
            setResetForm(null);
            bumpRefresh();
        } catch (err) {
            toast.error(String(err));
        }
    };

    const copyText = async (text: string, what: string) => {
        try {
            await navigator.clipboard.writeText(text);
            log(t('graph.log.copied', {what}));
        } catch (err) {
            toast.error(t('graph.log.copyFailed', {error: String(err)}));
        }
    };

    // Reset everything when the active repo changes.
    useEffect(() => {
        setMaxCount(INITIAL_WINDOW);
        setHasMore(true);
        setCommitCache(new Map());
        prevRowCountRef.current = 0;
        prevMaxCountRef.current = 0;
        fetchingSHAsRef.current = new Set();
        attemptedSHAsRef.current = new Set();
    }, [repoPath]);

    // Topology fetch - cheap even at a large maxCount (see BenchmarkLayout),
    // so the whole loaded window is recomputed each time rather than
    // incrementally patched.
    useEffect(() => {
        if (!repoPath) {
            setRows([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        setError(null);
        LogTopology(repoPath, maxCount)
            .then((r) => {
                // Drop responses that landed after a repo switch.
                if (repoPathRef.current !== repoPath) return;
                const newRows = r ?? [];
                // End-of-history detection only applies when this fetch
                // actually expanded the window: a plain refresh
                // (refreshToken bump) that returns the same row count says
                // nothing about whether more history exists (the window is
                // simply full), and treating it as "no more" used to
                // permanently kill infinite scrolling after any
                // file-change-driven refresh.
                if (maxCount > prevMaxCountRef.current && newRows.length === prevRowCountRef.current) {
                    setHasMore(false);
                }
                prevMaxCountRef.current = maxCount;
                prevRowCountRef.current = newRows.length;
                setRows(newRows);
            })
            .catch((err) => {
                if (repoPathRef.current === repoPath) setError(String(err));
            })
            .finally(() => {
                if (repoPathRef.current === repoPath) setLoading(false);
            });
    }, [repoPath, refreshToken, maxCount]);

    // 过滤后的行：关键字为空时原样返回（保持引用稳定，不破坏 memo 链）。
    // 有过滤时只保留详情已加载且匹配的提交——图上的连线/dot 会因此稀疏，
    // 这是有意为之：过滤模式下用户关心的是匹配的提交本身。
    const visibleRows = useMemo(() => {
        const q = filterText.trim().toLowerCase();
        if (!q) return rows;
        return rows.filter((row) => {
            const commit = commitCache.get(row.sha);
            if (!commit) return false;
            if (filterByAuthor) {
                return (
                    commit.author?.toLowerCase().includes(q) ||
                    commit.authorEmail?.toLowerCase().includes(q)
                );
            }
            return (
                commit.subject?.toLowerCase().includes(q) ||
                commit.author?.toLowerCase().includes(q) ||
                row.sha.toLowerCase().includes(q)
            );
        });
    }, [rows, commitCache, filterText, filterByAuthor]);

    const virtualizer = useVirtualizer({
        count: visibleRows.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => ROW_HEIGHT,
        overscan: 15,
    });
    const virtualItems = virtualizer.getVirtualItems();

    // Viewport-scoped metadata: only fetch commit details for rows actually
    // in view (+ overscan), not the whole loaded window. The effect keys
    // on a stable SHA fingerprint string rather than the `virtualItems`
    // array reference, because TanStack Virtual returns a new array on
    // every scroll tick — depending on the array directly would fire this
    // effect (and re-evaluate the missing-SHA set) dozens of times per
    // second during a smooth scroll, even when the visible SHAs haven't
    // changed at all.
    const visibleSHAsKey = useMemo(() => {
        if (virtualItems.length === 0) return '';
        const shas: string[] = [];
        for (const item of virtualItems) {
            const sha = visibleRows[item.index]?.sha;
            if (sha) shas.push(sha);
        }
        return shas.join('|');
    }, [virtualItems, visibleRows]);

    useEffect(() => {
        if (!repoPath || !visibleSHAsKey) return;
        const missing: string[] = [];
        const seen = new Set<string>();
        for (const item of virtualItems) {
            const sha = visibleRows[item.index]?.sha;
            if (!sha || seen.has(sha)) continue;
            seen.add(sha);
            if (
                !commitCache.has(sha) &&
                !fetchingSHAsRef.current.has(sha) &&
                !attemptedSHAsRef.current.has(sha)
            ) {
                missing.push(sha);
            }
        }
        if (missing.length === 0) return;

        missing.forEach((s) => fetchingSHAsRef.current.add(s));
        CommitsBySHA(repoPath, missing)
            .then((commits) => {
                // Drop responses that landed after a repo switch - merging
                // another repo's commits into this cache would corrupt it.
                if (repoPathRef.current !== repoPath) return;
                const returned = commits ?? [];
                const returnedSHAs = new Set(returned.map((c) => c.sha));
                // Negative-cache every requested-but-missing SHA. This is
                // what breaks the retry loop: the backend legitimately
                // skips commits it cannot parse (control characters in the
                // subject) or that vanished, and retrying those forever
                // re-fires this effect at RPC latency.
                for (const s of missing) {
                    if (!returnedSHAs.has(s)) attemptedSHAsRef.current.add(s);
                }
                setCommitCache((prev) => {
                    // Only build a new Map when there is actually something
                    // to add: returning `prev` unchanged keeps the reference
                    // stable, which (since this effect lists commitCache in
                    // its deps) prevents a pointless re-run of itself on
                    // every fetch.
                    let next = prev;
                    for (const c of returned) {
                        if (!next.has(c.sha)) {
                            if (next === prev) next = new Map(prev);
                            next.set(c.sha, c);
                        }
                    }
                    if (next === prev) return prev;
                    // Enforce the LRU cap: JS Maps preserve insertion order,
                    // so iterating keys() yields the oldest entries first;
                    // those are the ones we evict.
                    if (next.size > COMMIT_CACHE_CAP) {
                        const drop = next.size - COMMIT_CACHE_CAP;
                        const it = next.keys();
                        for (let i = 0; i < drop; i++) {
                            const k = it.next().value as string | undefined;
                            if (k !== undefined) next.delete(k);
                        }
                    }
                    return next;
                });
            })
            .catch(() => {
                // Transient backend failure (RPC died mid-flight): leave
                // the SHAs unfetched - rows fall back to the short-sha
                // subject - and NOT negative-cached, so the next
                // visibility change retries them.
            })
            .finally(() => {
                for (const s of missing) fetchingSHAsRef.current.delete(s);
            });
        // visibleSHAsKey collapses all "the same set of rows is in view"
        // scroll ticks into a single dependency value, so this only fires
        // when the visible SHA set actually changes (or rows itself
        // changes).
    }, [visibleSHAsKey, repoPath, rows, commitCache]);

    // Infinite scroll: grow the loaded window once the user nears its end.
    // The in-flight guard + a stable `lastTriggeredAtRef` prevent the
    // classic feedback loop where rows.length == prevRowCountRef and
    // `loading` flips back to false just before the effect re-runs, which
    // would otherwise queue several `git log --max-count=N` calls back to
    // back and stall the UI on big repos. We also keep `loading` in the
    // deps so a fresh topology fetch that returned the same row count
    // can't immediately trigger another expansion before the user has
    // scrolled further.
    const lastTriggeredAtRef = useRef(0);
    useEffect(() => {
        if (!hasMore || loading || virtualItems.length === 0) return;
        const last = virtualItems[virtualItems.length - 1];
        if (last.index < rows.length - LOAD_MORE_THRESHOLD) return;
        const now = Date.now();
        // Coalesce: at most one expansion per second even if the effect
        // re-fires for unrelated reasons (rows swap, virtualItems swap).
        if (now - lastTriggeredAtRef.current < 1000) return;
        lastTriggeredAtRef.current = now;
        setMaxCount((c) => c + PAGE_SIZE);
    }, [virtualItems, rows.length, hasMore, loading]);

    // `maxLane` is computed from every row in the loaded window. Without
    // memoization this would re-spread `rows.map(...)` on every render
    // (including scroll-triggered ones), which on a 1000-row window is
    // ~100k function calls per second. We track maxLane incrementally as
    // rows change so the memo is a constant-time update rather than an
    // O(n) scan.
    const maxLane = useMemo(() => {
        let m = 0;
        for (const r of visibleRows) {
            if (r.lane > m) m = r.lane;
        }
        return m;
    }, [visibleRows]);
    const canvasWidth = (maxLane + 1) * LANE_WIDTH + LANE_WIDTH / 2;
    const scrollOffset = virtualizer.scrollOffset ?? 0;
    const viewportHeight = scrollRef.current?.clientHeight ?? 0;

    // Redraw only the currently-visible (+ overscan) rows, translated into
    // viewport-local coordinates — the canvas itself is a fixed, sticky,
    // viewport-sized element, not one giant canvas spanning the whole
    // scrollable history (which could exceed browser canvas size limits for
    // tens of thousands of rows).
    //
    // Sizing is split from drawing: assigning canvas.width/height *always*
    // clears the canvas and reallocates the pixel buffer (even when the
    // values are identical), so doing it inside the scroll-driven draw
    // effect below meant a full buffer realloc + repaint on every scroll
    // frame. This effect only fires when the lane count or viewport
    // actually changes; it also re-applies the DPR transform, which every
    // canvas.width assignment resets to the identity matrix.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || viewportHeight === 0) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.round(canvasWidth * dpr));
        canvas.height = Math.max(1, Math.round(viewportHeight * dpr));
        canvas.style.width = `${canvasWidth}px`;
        canvas.style.height = `${viewportHeight}px`;
        const ctx = canvas.getContext('2d');
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }, [canvasWidth, viewportHeight]);

    // Dependency note: depending on the `rows` *array reference* re-runs
    // this effect on every `setRows(...)`, which only happens on topology
    // fetches (repo switch / refresh / window growth) — never per scroll
    // frame — so redrawing then is both cheap and *required*: the lane
    // layout can change while the row count stays identical (e.g. a
    // refresh where one commit replaced another), and skipping the
    // redraw would leave stale lines on the canvas.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || viewportHeight === 0) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, canvasWidth, viewportHeight);

        const laneX = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;
        const rowYAbs = (rowIndex: number) => rowIndex * ROW_HEIGHT + ROW_HEIGHT / 2 + FILTER_BAR_HEIGHT;
        const toViewport = (yAbs: number) => yAbs - scrollOffset;

        // Edges must be drawn from ALL rows, not just the virtualized
        // visible ones: an edge can span dozens of rows (a branch lane
        // whose next commit is far away), so when its origin row is above
        // the overscan window and its target below, the segment crossing
        // the viewport would otherwise be missing — lane lines visibly
        // broke up while scrolling. The bezier's control points sit at
        // the vertical midpoint, which clamps the curve's y-range to
        // [y1, y2]; when both endpoints are on the same side of the
        // viewport the curve provably cannot intersect it, so those
        // edges are skipped with a cheap comparison. Rows number in the
        // thousands at most, a few comparisons each — well under 0.1ms.
        const margin = ROW_HEIGHT * 2;
        for (let i = 0; i < visibleRows.length; i++) {
            const row = visibleRows[i];
            if (!row) continue;
            const y1 = toViewport(rowYAbs(i));
            for (const edge of row.edges ?? []) {
                const targetRow = edge.toRow === -1 ? visibleRows.length : edge.toRow;
                const y2 = toViewport(rowYAbs(targetRow));
                if (y2 < -margin || y1 > viewportHeight + margin) continue;

                const x1 = laneX(edge.fromLane);
                const x2 = laneX(edge.toLane);
                const unresolved = edge.toRow === -1;
                ctx.strokeStyle = laneColor(edge.fromLane);
                ctx.lineWidth = 2;
                ctx.globalAlpha = unresolved ? 0.35 : 1;
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                if (edge.fromLane === edge.toLane) {
                    ctx.lineTo(x2, y2);
                } else {
                    ctx.bezierCurveTo(x1, (y1 + y2) / 2, x2, (y1 + y2) / 2, x2, y2);
                }
                ctx.stroke();
                ctx.globalAlpha = 1;
            }
        }
        // Dots belong to individual rows, so the virtualized slice is
        // exactly the right (and only sensible) source for them.
        for (const item of virtualItems) {
            const row = visibleRows[item.index];
            if (!row) continue;
            ctx.fillStyle = laneColor(row.lane);
            ctx.beginPath();
            ctx.arc(laneX(row.lane), toViewport(rowYAbs(item.index)), DOT_RADIUS, 0, Math.PI * 2);
            ctx.fill();
        }
    }, [virtualItems, visibleRows, canvasWidth, viewportHeight, scrollOffset]);

    if (!repoPath) {
        return <div className="panel empty-hint">{t('graph.empty.noRepo')}</div>;
    }
    if (error) {
        return (
            <div className="panel">
                <pre className="detail">{error}</pre>
            </div>
        );
    }
    if (loading && rows.length === 0) {
        return <div className="panel empty-hint">{t('common.loading')}</div>;
    }
    if (rows.length === 0) {
        return <div className="panel empty-hint">{t('graph.empty.noCommits')}</div>;
    }
    if (visibleRows.length === 0) {
        return (
            <div className="commit-graph-view">
                <div className="commit-graph-filter-bar">
                    <input
                        className="commit-graph-filter-input"
                        placeholder={t('graph.filter.placeholder')}
                        value={filterText}
                        onChange={(e) => setFilterText(e.target.value)}
                    />
                    <label className="commit-graph-filter-mode" title={t('graph.filter.authorOnlyTitle')}>
                        <input
                            type="checkbox"
                            checked={filterByAuthor}
                            onChange={(e) => setFilterByAuthor(e.target.checked)}
                        />
                        {t('graph.filter.authorOnly')}
                    </label>
                    <button className="commit-graph-filter-clear" onClick={() => setFilterText('')}>
                        {t('graph.filter.clear')}
                    </button>
                </div>
                <div className="panel empty-hint">
                    {t('graph.filter.noMatch', {query: filterText.trim()})}
                </div>
            </div>
        );
    }

    return (
        <div className="commit-graph-view">
            <div className="commit-graph-filter-bar">
                <input
                    className="commit-graph-filter-input"
                    placeholder={t('graph.filter.placeholder')}
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                />
                <label className="commit-graph-filter-mode" title={t('graph.filter.authorOnlyTitle')}>
                    <input
                        type="checkbox"
                        checked={filterByAuthor}
                        onChange={(e) => setFilterByAuthor(e.target.checked)}
                    />
                    {t('graph.filter.authorOnly')}
                </label>
                {filterText.trim() && (
                    <button className="commit-graph-filter-clear" onClick={() => setFilterText('')}>
                        {t('graph.filter.clear')}
                    </button>
                )}
            </div>
            {/* Non-scrolling overlay covering the whole view; only the lane
                area (left of canvasWidth) ever has drawn pixels, the rest
                stays transparent so the text rows underneath show through. */}
            <canvas ref={canvasRef} className="commit-graph-canvas-overlay" />
            <div ref={scrollRef} className="commit-graph-scroll-inner">
                <div className="commit-graph-spacer" style={{height: virtualizer.getTotalSize()}}>
                    {virtualItems.map((item) => {
                        const row = visibleRows[item.index];
                        const commit = commitCache.get(row.sha);
                        const isCompareBase = compareBase === row.sha;
                        return (
                            <div
                                key={item.key}
                                className={`commit-graph-row ${selectedSHA === row.sha ? 'selected' : ''} ${isCompareBase ? 'compare-base' : ''}`}
                                style={{position: 'absolute', top: item.start + FILTER_BAR_HEIGHT, left: canvasWidth, height: item.size}}
                                onClick={() => setSelectedSHA(row.sha)}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setRowMenu({x: e.clientX, y: e.clientY, sha: row.sha});
                                }}
                            >
                                {isCompareBase && (
                                    <span className="commit-compare-base-chip" title={t('graph.compare.baseChipTitle')}>
                                        {t('graph.compare.baseChip')}
                                    </span>
                                )}
                                {[...(decorationsBySHA.get(row.sha) ?? [])]
                                    .sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind))
                                    .map((d, i) => {
                                        if (d.kind === 'tag') {
                                            return (
                                                <span key={`t${i}`} className="commit-tag" title={t('graph.ref.tagTitle', {name: d.name})}>
                                                    {d.name}
                                                </span>
                                            );
                                        }
                                        return (
                                            <span
                                                key={`t${i}`}
                                                className={`commit-ref ${d.kind === 'local' ? 'commit-ref-local' : 'commit-ref-remote'}`}
                                                title={
                                                    d.kind === 'local'
                                                        ? t('graph.ref.branchTitle', {name: d.name})
                                                        : t('graph.ref.remoteBranchTitle', {name: d.name})
                                                }
                                            >
                                                {d.name}
                                            </span>
                                        );
                                    })}
                                <span className="commit-subject">{commit?.subject ?? row.sha.slice(0, 7)}</span>
                                <span className="commit-meta">
                                    {commit?.author}
                                    {commit ? ` · ${formatDate(commit.authorDate)}` : ''}
                                </span>
                                <span className="commit-sha">{row.sha.slice(0, 7)}</span>
                            </div>
                        );
                    })}
                </div>
            </div>

            {rowMenu && (
                <ContextMenu
                    x={rowMenu.x}
                    y={rowMenu.y}
                    items={buildRowMenuItems(rowMenu.sha, commitCache.get(rowMenu.sha)?.subject, compareBase, {
                        onCheckout: () => {
                            const sha = rowMenu.sha;
                            const subject = commitCache.get(sha)?.subject ?? '';
                            setRowMenu(null);
                            setCheckoutForm({sha, subject});
                        },
                        onRevert: () => {
                            setRevertConfirm({sha: rowMenu.sha});
                            setRowMenu(null);
                        },
                        onCherryPick: () => {
                            setCherryPickConfirm({sha: rowMenu.sha});
                            setRowMenu(null);
                        },
                        onReset: () => {
                            setResetForm({sha: rowMenu.sha});
                            setRowMenu(null);
                        },
                        onCreateTag: () => {
                            setTagForm({sha: rowMenu.sha, name: '', message: ''});
                            setRowMenu(null);
                        },
                        onCopySHA: () => {
                            const sha = rowMenu.sha;
                            setRowMenu(null);
                            void copyText(sha, t('graph.copy.commitId'));
                        },
                        onCopySubject: () => {
                            const subject = commitCache.get(rowMenu.sha)?.subject;
                            setRowMenu(null);
                            if (subject) void copyText(subject, t('graph.copy.commitSubject'));
                        },
                        onCompare: () => {
                            const sha = rowMenu.sha;
                            setRowMenu(null);
                            if (!compareBase) {
                                setCompareBase(sha);
                                log(t('graph.log.compareBaseSet', {sha: sha.slice(0, 7)}));
                            } else if (compareBase === sha) {
                                setCompareBase(null);
                            } else {
                                setCompareSelection({sha1: compareBase, sha2: sha});
                                setCompareBase(null);
                                log(t('graph.log.comparing', {sha1: compareBase.slice(0, 7), sha2: sha.slice(0, 7)}));
                                // 差异面板可能被收起/切走，比较结果落在那里，
                                // 主动选中差异 tab 确保用户能看到。
                                useLayoutStore.getState().model?.doAction(Actions.selectTab('tab-diff'));
                            }
                        },
                    })}
                    onClose={() => setRowMenu(null)}
                />
            )}

            {revertConfirm && (
                <ConfirmDialog
                    title={t('graph.revert.title')}
                    message={t('graph.revert.message', {sha: revertConfirm.sha.slice(0, 7)})}
                    confirmLabel={t('graph.revert.confirm')}
                    onConfirm={() => {
                        const sha = revertConfirm.sha;
                        setRevertConfirm(null);
                        void revertCommit(sha);
                    }}
                    onCancel={() => setRevertConfirm(null)}
                />
            )}

            {cherryPickConfirm && (
                <ConfirmDialog
                    title={t('graph.cherryPick.title')}
                    message={t('graph.cherryPick.message', {sha: cherryPickConfirm.sha.slice(0, 7)})}
                    confirmLabel={t('graph.cherryPick.confirm')}
                    onConfirm={() => {
                        const sha = cherryPickConfirm.sha;
                        setCherryPickConfirm(null);
                        void cherryPickCommit(sha);
                    }}
                    onCancel={() => setCherryPickConfirm(null)}
                />
            )}

            {checkoutForm && (
                <CheckoutConfirmDialog
                    sha={checkoutForm.sha}
                    subject={checkoutForm.subject}
                    onClose={() => setCheckoutForm(null)}
                    onDetached={() => {
                        const sha = checkoutForm.sha;
                        setCheckoutForm(null);
                        void checkoutCommit(sha);
                    }}
                    onCreateBranch={async (branchName) => {
                        const sha = checkoutForm.sha;
                        setCheckoutForm(null);
                        if (!repoPath) return;
                        try {
                            await CreateBranch(repoPath, branchName, sha);
                            const summary = await Checkout(repoPath, branchName);
                            if (summary) updateSummary(summary);
                            log(t('graph.log.branchCreatedAndCheckedOut', {name: branchName, sha: sha.slice(0, 7)}));
                            bumpRefresh();
                        } catch (err) {
                            toast.error(String(err));
                        }
                    }}
                />
            )}

            {resetForm && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('graph.reset.title', {sha: resetForm.sha.slice(0, 7)})}</h3>
                        <div className="modal-form">
                            <button
                                className="primary-btn"
                                onClick={() => void resetTo(resetForm.sha, 'soft')}
                            >
                                {t('graph.reset.soft')}
                            </button>
                            <p className="modal-hint">
                                {t('graph.reset.softHint')}
                            </p>
                            <button onClick={() => void resetTo(resetForm.sha, 'mixed')}>
                                {t('graph.reset.mixed')}
                            </button>
                            <p className="modal-hint">
                                {t('graph.reset.mixedHint')}
                            </p>
                            <button
                                onClick={() => void resetTo(resetForm.sha, 'hard')}
                                style={{color: 'var(--error, #c0392b)'}}
                            >
                                {t('graph.reset.hard')}
                            </button>
                            <p className="modal-hint">
                                {t('graph.reset.hardHint')}
                            </p>
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setResetForm(null)}>{t('common.cancel')}</button>
                        </div>
                    </div>
                </div>
            )}

            {tagForm && (
                <div className="modal-overlay">
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3>{t('graph.tag.title', {sha: tagForm.sha.slice(0, 7)})}</h3>
                        <div className="modal-form">
                            <label className="modal-label">{t('graph.tag.name')}</label>
                            <input
                                autoFocus
                                value={tagForm.name}
                                onChange={(e) => setTagForm({...tagForm, name: e.target.value})}
                                onKeyDown={(e) => e.key === 'Enter' && tagForm.name.trim() && submitTag()}
                                placeholder={t('graph.tag.namePlaceholder')}
                            />
                            <label className="modal-label">{t('graph.tag.message')}</label>
                            <textarea
                                value={tagForm.message}
                                onChange={(e) => setTagForm({...tagForm, message: e.target.value})}
                                onKeyDown={(e) => e.key === 'Enter' && e.ctrlKey && submitTag()}
                                placeholder={t('graph.tag.messagePlaceholder')}
                                rows={3}
                            />
                        </div>
                        <div className="modal-actions">
                            <button onClick={() => setTagForm(null)}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                onClick={submitTag}
                                disabled={!tagForm.name.trim()}
                            >
                                {t('common.create')}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {pushTagForm && (
                <RemoteBranchPicker
                    title={t('graph.pushTag.title', {tag: pushTagForm.tag})}
                    options={remotes.map((r) => r.name)}
                    onPick={(remote) => pushTagTo(remote, pushTagForm.tag)}
                    onCancel={() => setPushTagForm(null)}
                />
            )}
        </div>
    );
}

function buildRowMenuItems(
    sha: string,
    subject: string | undefined,
    compareBase: string | null,
    actions: {
        onCheckout: () => void;
        onRevert: () => void;
        onCherryPick: () => void;
        onReset: () => void;
        onCreateTag: () => void;
        onCopySHA: () => void;
        onCopySubject: () => void;
        onCompare: () => void;
    },
): ContextMenuItem[] {
    // 比较菜单项三态：未设基准 → 设基准；当前行是基准 → 清除；
    // 已有基准 → 与基准比较。
    let compareItem: ContextMenuItem;
    if (!compareBase) {
        compareItem = {
            label: i18n.t('graph.menu.setCompareBase'),
            title: i18n.t('graph.menu.setCompareBaseTitle'),
            onClick: actions.onCompare,
        };
    } else if (compareBase === sha) {
        compareItem = {label: i18n.t('graph.menu.clearCompareBase'), onClick: actions.onCompare};
    } else {
        compareItem = {
            label: i18n.t('graph.menu.compareWith', {sha: compareBase.slice(0, 7)}),
            title: i18n.t('graph.menu.compareWithTitle'),
            onClick: actions.onCompare,
        };
    }
    return [
        {label: i18n.t('graph.menu.checkout'), onClick: actions.onCheckout},
        {label: i18n.t('graph.menu.revert'), onClick: actions.onRevert, title: i18n.t('graph.menu.revertTitle')},
        {label: i18n.t('graph.menu.cherryPick'), onClick: actions.onCherryPick, title: i18n.t('graph.menu.cherryPickTitle')},
        {label: i18n.t('graph.menu.reset'), onClick: actions.onReset, title: i18n.t('graph.menu.resetTitle')},
        {label: i18n.t('graph.menu.createTag'), onClick: actions.onCreateTag},
        compareItem,
        {label: i18n.t('graph.menu.copySHA'), onClick: actions.onCopySHA},
        {
            label: i18n.t('graph.menu.copySubject'),
            disabled: !subject,
            title: subject ? undefined : i18n.t('graph.menu.subjectNotLoaded'),
            onClick: actions.onCopySubject,
        },
    ];
}

function resetModeLabel(mode: 'soft' | 'mixed' | 'hard'): string {
    switch (mode) {
        case 'soft':
            return i18n.t('graph.reset.modeSoft');
        case 'hard':
            return i18n.t('graph.reset.modeHard');
        default:
            return i18n.t('graph.reset.modeMixed');
    }
}
