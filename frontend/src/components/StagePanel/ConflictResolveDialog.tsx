import {useEffect, useMemo, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ReadConflictFile, ResolveConflictContent} from '../../../bindings/kugit/internal/service/reposervice';
import i18n from '../../i18n';
import {toast} from '../../state/toastStore';

/**
 * 内置冲突解决器：把工作区文件里的冲突标记
 *   <<<<<<< ours   /  ||||||| base（diff3 样式才有）/  =======  /  >>>>>>> theirs
 * 解析成结构化的"冲突块"，用户逐块选择保留哪一侧（或两者、或共同
 * 祖先），也可整体切换为手动编辑最终内容。保存 = 写回工作区文件 +
 * `git add`（标记已解决）。
 *
 * 解析兼容 CRLF 行尾与 UTF-8 BOM，保存时保持文件原有的行尾风格。
 * 手动编辑模式显示原始冲突内容（两侧版本与标记都在）：删掉标记和
 * 不需要的一侧即为最终结果；与逐块选择模式可双向切换（重解析）。
 * 解析失败的文件（标记被手工改动过 / 没有标记）自动落到手动编辑模
 * 式；二进制 / 非 UTF-8 / 符号链接冲突由后端直接报错并引导去外部
 * 合并工具——这类内容经 string 往返会损坏。
 */

type ConflictSide = 'ours' | 'theirs' | 'both' | 'base';

interface ConflictBlock {
    /** 标记行在原文件中的 1-based 行号（含首尾标记行）。 */
    startLine: number;
    endLine: number;
    /** 标记行上携带的标签（如 HEAD / branch-a）。 */
    oursLabel: string;
    theirsLabel: string;
    /** 共同祖先版本（仅 merge.conflictStyle=diff3 时非空）。 */
    baseLines: string[] | null;
    oursLines: string[];
    theirsLines: string[];
}

type Segment =
    | {kind: 'text'; lines: string[]}
    | {kind: 'conflict'; block: ConflictBlock};

interface ParseResult {
    /** false = 标记不配对（文件被手工改坏），只能手动编辑。 */
    ok: boolean;
    /** ok=false 时给用户看的具体原因（含行号）。 */
    failReason: string | null;
    segments: Segment[];
    conflictCount: number;
}

const MARKER_START = '<<<<<<<';
const MARKER_BASE = '|||||||';
const MARKER_SEP = '=======';
const MARKER_END = '>>>>>>>';

function isMarker(line: string, marker: string): boolean {
    return line === marker || line.startsWith(marker + ' ');
}

/** 文件的主导行尾（CRLF / LF），保存时按它写回，避免整文件行尾被改写。 */
function detectEol(raw: string): string {
    let crlf = 0;
    let lf = 0;
    for (let i = 0; i < raw.length; i++) {
        if (raw.charCodeAt(i) === 10) {
            if (i > 0 && raw.charCodeAt(i - 1) === 13) crlf++;
            else lf++;
        }
    }
    return crlf > lf ? '\r\n' : '\n';
}

function parseConflict(raw: string): ParseResult {
    // BOM 只会粘在第一行行首，先剥掉再解析；保存时在 resultText 里补回。
    const body = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
    // 按 \r?\n 拆行：否则 CRLF 行尾下 "=======\r" 会被当成普通内容行，
    // 整个冲突块解析失败（Windows + autocrlf 检出的冲突文件很常见）。
    const lines = body.split(/\r?\n/);
    const segments: Segment[] = [];
    let conflictCount = 0;
    let failReason: string | null = null;
    let text: string[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        if (isMarker(line, MARKER_START)) {
            if (text.length > 0) {
                segments.push({kind: 'text', lines: text});
                text = [];
            }
            const startLine = i + 1;
            const oursLabel = line.slice(MARKER_START.length).trim();
            i++;
            const oursLines: string[] = [];
            while (i < lines.length && !isMarker(lines[i], MARKER_BASE) && !isMarker(lines[i], MARKER_SEP)) {
                oursLines.push(lines[i]);
                i++;
            }
            if (i >= lines.length) {
                failReason = i18n.t('conflict.parseFailMissingEnd', {line: startLine, markers: `${MARKER_SEP} / ${MARKER_END}`});
                break;
            }
            let baseLines: string[] | null = null;
            if (isMarker(lines[i], MARKER_BASE)) {
                i++;
                baseLines = [];
                while (i < lines.length && !isMarker(lines[i], MARKER_SEP)) {
                    baseLines.push(lines[i]);
                    i++;
                }
                if (i >= lines.length) {
                    failReason = i18n.t('conflict.parseFailMissingSep', {line: startLine, marker: MARKER_SEP});
                    break;
                }
            }
            i++; // 跳过 =======
            const theirsLines: string[] = [];
            while (i < lines.length && !isMarker(lines[i], MARKER_END)) {
                theirsLines.push(lines[i]);
                i++;
            }
            if (i >= lines.length) {
                failReason = i18n.t('conflict.parseFailMissingEnd', {line: startLine, markers: MARKER_END});
                break;
            }
            const endLine = i + 1;
            const theirsLabel = lines[i].slice(MARKER_END.length).trim();
            i++;
            conflictCount++;
            segments.push({
                kind: 'conflict',
                block: {startLine, endLine, oursLabel, theirsLabel, baseLines, oursLines, theirsLines},
            });
            continue;
        }
        // 冲突块之外出现孤立标记：结构已不可靠，交给手动模式。
        if (isMarker(line, MARKER_SEP) || isMarker(line, MARKER_END) || isMarker(line, MARKER_BASE)) {
            failReason = i18n.t('conflict.parseFailOrphan', {line: i + 1, marker: line.slice(0, MARKER_START.length)});
            break;
        }
        text.push(line);
        i++;
    }
    if (failReason !== null) {
        return {ok: false, failReason, segments: [], conflictCount: 0};
    }
    if (text.length > 0) {
        segments.push({kind: 'text', lines: text});
    }
    return {ok: true, failReason: null, segments, conflictCount};
}

function sideLines(block: ConflictBlock, side: ConflictSide): string[] {
    switch (side) {
        case 'ours':
            return block.oursLines;
        case 'theirs':
            return block.theirsLines;
        case 'base':
            return block.baseLines ?? [];
        case 'both':
            return [...block.oursLines, ...block.theirsLines];
    }
}

function renderLines(lines: string[]): string {
    return lines.length > 0 ? lines.join('\n') : i18n.t('conflict.emptyLines');
}

interface Props {
    repoPath: string;
    path: string;
    onClose: () => void;
    /** 保存并暂存成功后回调（父级刷新状态、关弹窗、toast）。 */
    onSaved: (path: string) => void;
}

export function ConflictResolveDialog({repoPath, path, onClose, onSaved}: Props) {
    const {t} = useTranslation();
    const [raw, setRaw] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    // 冲突块序号（按出现顺序，从 0 起）→ 选择。
    const [choices, setChoices] = useState<Record<number, ConflictSide>>({});
    const [manual, setManual] = useState(false);
    const [manualText, setManualText] = useState('');
    const [saving, setSaving] = useState(false);
    // 全屏（铺满窗口）开关。
    const [maximized, setMaximized] = useState(false);
    // 上一处/下一处导航：当前定位的冲突块序号。
    const [current, setCurrent] = useState(0);
    // 手动模式下带冲突标记保存的二次确认（文本一变即复位）。
    const [saveArmed, setSaveArmed] = useState(false);
    // 冲突块序号 → DOM 元素，导航滚动定位用。
    const blockRefs = useRef<(HTMLDivElement | null)[]>([]);

    useEffect(() => {
        ReadConflictFile(repoPath, path)
            .then((content) => {
                setRaw(content);
                const p = parseConflict(content);
                if (!p.ok || p.conflictCount === 0) {
                    // 没有可结构化的冲突块：直接进手动编辑模式。
                    setManualText(content);
                    setManual(true);
                }
            })
            .catch((err) => setError(String(err)));
    }, [repoPath, path]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || saving) return;
            // Esc 语义：先退出全屏，再关弹窗。
            if (maximized) setMaximized(false);
            else onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [saving, onClose, maximized]);

    // 文件内容（或从手动模式带回的内容）变化后：定位到第一处冲突。
    useEffect(() => {
        if (raw === null) return;
        setCurrent(0);
        requestAnimationFrame(() => {
            blockRefs.current[0]?.scrollIntoView({block: 'center'});
        });
    }, [raw]);

    const parsed = useMemo(() => (raw === null ? null : parseConflict(raw)), [raw]);
    const eol = useMemo(() => (raw === null ? '\n' : detectEol(raw)), [raw]);
    const blocks = useMemo(
        () => parsed?.segments.flatMap((s) => (s.kind === 'conflict' ? [s.block] : [])) ?? [],
        [parsed],
    );
    const structured = !manual && parsed !== null && parsed.ok && parsed.conflictCount > 0;

    // 手动模式下对当前文本的实时解析：驱动提示文案与“返回逐块选择”
    // 是否可用；markers = 剩余疑似冲突标记的行数（保存前二次确认用）。
    const manualInfo = useMemo(() => {
        if (!manual) return null;
        const p = parseConflict(manualText);
        const body = manualText.startsWith('\uFEFF') ? manualText.slice(1) : manualText;
        let markers = 0;
        for (const l of body.split(/\r?\n/)) {
            if (
                isMarker(l, MARKER_START) ||
                isMarker(l, MARKER_BASE) ||
                isMarker(l, MARKER_SEP) ||
                isMarker(l, MARKER_END)
            ) {
                markers++;
            }
        }
        return {parsed: p, markers};
    }, [manual, manualText]);
    const canBackToStructured = manualInfo !== null && manualInfo.parsed.ok && manualInfo.parsed.conflictCount > 0;

    const resultText = useMemo(() => {
        if (raw === null) return '';
        if (manual) {
            // textarea 里的换行统一是 \n；按文件原本的行尾风格写回。
            return manualText.split(/\r?\n/).join(eol);
        }
        const out: string[] = [];
        let ci = 0;
        for (const seg of parsed!.segments) {
            if (seg.kind === 'text') {
                out.push(...seg.lines);
            } else {
                out.push(...sideLines(seg.block, choices[ci] ?? 'ours'));
                ci++;
            }
        }
        // 保留行尾风格与可能存在的 UTF-8 BOM，避免“解决一处冲突、整文件 diff”。
        return (raw.startsWith('\uFEFF') ? '\uFEFF' : '') + out.join(eol);
    }, [raw, parsed, choices, manual, manualText, eol]);

    const choose = (index: number, side: ConflictSide) => {
        setChoices((prev) => ({...prev, [index]: side}));
        // 点选的同时更新导航位置指示。
        setCurrent(index);
    };

    const gotoConflict = (index: number) => {
        if (index < 0 || index >= blocks.length) return;
        setCurrent(index);
        blockRefs.current[index]?.scrollIntoView({behavior: 'smooth', block: 'center'});
    };

    const setAllChoices = (side: ConflictSide) => {
        const next: Record<number, ConflictSide> = {};
        for (let i = 0; i < blocks.length; i++) next[i] = side;
        setChoices(next);
    };

    const startManual = () => {
        if (raw === null) return;
        // 手动编辑显示原始冲突内容：两侧版本与标记都在，用户自行删掉
        // 标记和不需要的一侧；内容未改时可“返回逐块选择”找回选择结果。
        setManualText(raw);
        setSaveArmed(false);
        setManual(true);
    };

    const backToStructured = () => {
        setSaveArmed(false);
        if (manualText === raw) {
            // 没改过：直接回去，之前的逐块选择结果原样保留。
            setManual(false);
            requestAnimationFrame(() => {
                const idx = Math.max(0, Math.min(current, blocks.length - 1));
                blockRefs.current[idx]?.scrollIntoView({behavior: 'smooth', block: 'center'});
            });
            return;
        }
        // 手改过：用当前内容重新解析、重建结构化视图；冲突数量变了则
        // 之前的逐块选择不再按序号对应，清空重来。
        if (manualInfo!.parsed.conflictCount !== blocks.length) setChoices({});
        setRaw(manualText);
        setManual(false);
    };

    const save = async () => {
        if (saving) return;
        if (manual && (manualInfo?.markers ?? 0) > 0 && !saveArmed) {
            // 还有冲突标记：第一次点击只切换到确认状态，防误保存。
            setSaveArmed(true);
            return;
        }
        setSaving(true);
        try {
            await ResolveConflictContent(repoPath, path, resultText);
            onSaved(path);
        } catch (err) {
            toast.error(String(err));
            setSaving(false);
        }
    };

    if (error) {
        return (
            <div className="modal-overlay">
                <div className="modal cf-modal">
                    <h3>{t('conflict.title', {path})}</h3>
                    <pre className="detail">{error}</pre>
                    <div className="modal-actions">
                        <button onClick={onClose}>{t('common.close')}</button>
                    </div>
                </div>
            </div>
        );
    }
    if (raw === null) {
        return (
            <div className="modal-overlay">
                <div className="modal cf-modal">
                    <p>{t('conflict.reading')}</p>
                </div>
            </div>
        );
    }

    const remainingMarkers = manualInfo?.markers ?? 0;
    let saveLabel = t('conflict.saveAndStage');
    if (saving) {
        saveLabel = t('conflict.saving');
    } else if (manual && remainingMarkers > 0 && saveArmed) {
        saveLabel = t('conflict.saveArmedLabel', {count: remainingMarkers});
    }

    let conflictIndex = -1;

    return (
        <div className="modal-overlay">
            <div className={`modal cf-modal ${maximized ? 'maximized' : ''}`}>
                <div className="modal-head">
                    <h3>{t('conflict.title', {path: path.split('/').pop()})}</h3>
                    <span className="cf-count">
                        {structured
                            ? t('conflict.countLabel', {count: blocks.length})
                            : canBackToStructured
                              ? t('conflict.manualRemaining', {count: manualInfo!.parsed.conflictCount})
                              : t('conflict.manualMode')}
                    </span>
                    <button
                        className="modal-close cf-expand"
                        title={maximized ? t('conflict.restoreTitle') : t('conflict.maximizeTitle')}
                        onClick={() => setMaximized((v) => !v)}
                    >
                        {maximized ? t('conflict.restore') : t('conflict.maximize')}
                    </button>
                    <button className="modal-close" title={t('common.close')} onClick={onClose}>
                        ✕
                    </button>
                </div>
                <div className="cf-subtitle">{path}</div>
                {structured && blocks.length > 1 && (
                    <div className="cf-toolbar">
                        <div className="cf-nav">
                            <button
                                disabled={current <= 0}
                                title={t('conflict.prevTitle')}
                                onClick={() => gotoConflict(current - 1)}
                            >
                                {t('conflict.prev')}
                            </button>
                            <span className="cf-nav-pos">
                                {current + 1}/{blocks.length}
                            </span>
                            <button
                                disabled={current >= blocks.length - 1}
                                title={t('conflict.nextTitle')}
                                onClick={() => gotoConflict(current + 1)}
                            >
                                {t('conflict.next')}
                            </button>
                        </div>
                        <div className="cf-batch">
                            <span className="cf-batch-label">{t('conflict.batchLabel')}</span>
                            <button onClick={() => setAllChoices('ours')}>{t('conflict.allOurs')}</button>
                            <button onClick={() => setAllChoices('theirs')}>{t('conflict.allTheirs')}</button>
                            <button title={t('conflict.resetTitle')} onClick={() => setChoices({})}>
                                {t('conflict.reset')}
                            </button>
                        </div>
                    </div>
                )}
                <div className="cf-body">
                    {structured ? (
                        parsed!.segments.map((seg, i) => {
                            if (seg.kind === 'text') {
                                if (!seg.lines.some((l) => l.trim() !== '')) return null;
                                return (
                                    <div key={i} className="cf-text">
                                        <div className="cf-text-label">{t('conflict.context')}</div>
                                        <pre>{seg.lines.join('\n')}</pre>
                                    </div>
                                );
                            }
                            conflictIndex++;
                            const ci = conflictIndex;
                            const b = seg.block;
                            const side = choices[ci] ?? 'ours';
                            const baseOnly = b.baseLines !== null;
                            return (
                                <div
                                    key={i}
                                    className={`cf-conflict ${ci === current ? 'current' : ''}`}
                                    ref={(el) => {
                                        blockRefs.current[ci] = el;
                                    }}
                                >
                                    <div className="cf-head">
                                        <span className="cf-index">
                                            {t('conflict.blockIndex', {index: ci + 1, total: blocks.length, start: b.startLine, end: b.endLine})}
                                        </span>
                                        <div className="cf-choices">
                                            <button
                                                className={`cf-choice ${side === 'ours' ? 'active' : ''}`}
                                                onClick={() => choose(ci, 'ours')}
                                            >
                                                {t('conflict.choiceOurs', {label: b.oursLabel || 'ours'})}
                                            </button>
                                            <button
                                                className={`cf-choice ${side === 'theirs' ? 'active' : ''}`}
                                                onClick={() => choose(ci, 'theirs')}
                                            >
                                                {t('conflict.choiceTheirs', {label: b.theirsLabel || 'theirs'})}
                                            </button>
                                            <button
                                                className={`cf-choice ${side === 'both' ? 'active' : ''}`}
                                                title={t('conflict.choiceBothTitle')}
                                                onClick={() => choose(ci, 'both')}
                                            >
                                                {t('conflict.choiceBoth')}
                                            </button>
                                            {baseOnly && (
                                                <button
                                                    className={`cf-choice ${side === 'base' ? 'active' : ''}`}
                                                    title={t('conflict.choiceBaseTitle')}
                                                    onClick={() => choose(ci, 'base')}
                                                >
                                                    {t('conflict.choiceBase')}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="cf-panes">
                                        <div
                                            className={`cf-pane ours ${side === 'ours' || side === 'both' ? 'selected' : ''}`}
                                            title={t('conflict.paneOursTitle')}
                                            onClick={() => choose(ci, 'ours')}
                                        >
                                            <div className="cf-pane-label">{t('conflict.paneOurs', {label: b.oursLabel || 'ours'})}</div>
                                            <pre>{renderLines(b.oursLines)}</pre>
                                        </div>
                                        <div
                                            className={`cf-pane theirs ${side === 'theirs' || side === 'both' ? 'selected' : ''}`}
                                            title={t('conflict.paneTheirsTitle')}
                                            onClick={() => choose(ci, 'theirs')}
                                        >
                                            <div className="cf-pane-label">{t('conflict.paneTheirs', {label: b.theirsLabel || 'theirs'})}</div>
                                            <pre>{renderLines(b.theirsLines)}</pre>
                                        </div>
                                    </div>
                                    {baseOnly && (
                                        <div className="cf-base">
                                            <div className="cf-pane-label">{t('conflict.baseLabel')}</div>
                                            <pre>{renderLines(b.baseLines!)}</pre>
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    ) : (
                        <div className="cf-manual">
                            {manualInfo !== null && !manualInfo.parsed.ok && (
                                <div className="cf-warning">
                                    {t('conflict.manualBrokenHint', {reason: manualInfo.parsed.failReason ?? t('conflict.markersUnpaired')})}
                                </div>
                            )}
                            {manualInfo !== null && manualInfo.parsed.ok && manualInfo.markers > 0 && (
                                <div className="cf-warning">
                                    {t('conflict.manualMarkersHint', {count: manualInfo.parsed.conflictCount})}
                                </div>
                            )}
                            {manualInfo !== null &&
                                manualInfo.parsed.ok &&
                                manualInfo.markers === 0 &&
                                manualInfo.parsed.conflictCount === 0 && (
                                    <div className="cf-warning">
                                        {t('conflict.manualCleanHint')}
                                    </div>
                                )}
                            <textarea
                                className="cf-textarea"
                                value={manualText}
                                spellCheck={false}
                                onChange={(e) => {
                                    setManualText(e.target.value);
                                    setSaveArmed(false);
                                }}
                            />
                        </div>
                    )}
                </div>
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.cancel')}</button>
                    {structured && (
                        <button
                            onClick={startManual}
                            title={t('conflict.manualAllTitle')}
                        >
                            {t('conflict.manualAll')}
                        </button>
                    )}
                    {manual && canBackToStructured && (
                        <button
                            onClick={backToStructured}
                            title={t('conflict.backToStructuredTitle')}
                        >
                            {t('conflict.backToStructured')}
                        </button>
                    )}
                    <button
                        className={`primary-btn ${manual && saveArmed ? 'cf-armed' : ''}`}
                        disabled={saving}
                        onClick={() => void save()}
                    >
                        {saveLabel}
                    </button>
                </div>
                <p className="cf-hint">
                    {structured
                        ? t('conflict.hintStructured')
                        : t('conflict.hintManual')}
                </p>
            </div>
        </div>
    );
}
