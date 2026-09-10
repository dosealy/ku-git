import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {useOutputStore, type OutputEntry} from '../../state/outputStore';

interface Props {
    onClose: () => void;
}

type Filter = 'all' | 'errors' | 'success';

function timeLabel(ts: number): string {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

function Entry({entry}: {entry: OutputEntry}) {
    const {t} = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const hasDetail = entry.stdout.length > 0 || entry.stderr.length > 0 || entry.error.length > 0;
    const short = entry.error || (entry.stderr ? entry.stderr.split('\n').slice(-1)[0] : '') || entry.stdout.split('\n')[0] || t('output.noOutput');
    return (
        <div className={`output-entry ${entry.ok ? 'ok' : 'error'}`}>
            <div className="output-entry-head" onClick={() => hasDetail && setExpanded((v) => !v)}>
                <span className="output-entry-time">{timeLabel(entry.ts)}</span>
                <span className={`output-entry-badge ${entry.ok ? 'ok' : 'error'}`}>
                    {entry.ok ? '✓' : '✗'}
                </span>
                <span className="output-entry-op">{entry.op}</span>
                <span className="output-entry-cmd">{entry.command}</span>
                {!expanded && hasDetail && <span className="output-entry-short">{short}</span>}
            </div>
            {expanded && hasDetail && (
                <div className="output-entry-body">
                    {entry.stdout && (
                        <>
                            <div className="output-stream-label">stdout</div>
                            <pre className="output-stream stdout">{entry.stdout}</pre>
                        </>
                    )}
                    {entry.stderr && (
                        <>
                            <div className="output-stream-label">stderr</div>
                            <pre className="output-stream stderr">{entry.stderr}</pre>
                        </>
                    )}
                    {entry.error && (
                        <>
                            <div className="output-stream-label">error</div>
                            <pre className="output-stream error">{entry.error}</pre>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

export function OutputDrawer({onClose}: Props) {
    const {t} = useTranslation();
    const entries = useOutputStore((s) => s.entries);
    const clear = useOutputStore((s) => s.clear);
    const [filter, setFilter] = useState<Filter>('all');
    const [autoScroll, setAutoScroll] = useState(true);
    const listRef = useRef<HTMLDivElement>(null);

    const filtered = entries.filter((e) => {
        if (filter === 'all') return true;
        if (filter === 'errors') return !e.ok;
        return e.ok;
    });

    useEffect(() => {
        if (!autoScroll) return;
        const el = listRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [filtered.length, autoScroll]);

    return (
        <div className="output-drawer" role="region" aria-label={t('output.commandOutput')}>
            <div className="output-drawer-head">
                <div className="output-drawer-title">
                    {t('output.title', {count: entries.length})}
                </div>
                <div className="output-drawer-actions">
                    <div className="output-filter">
                        <button
                            className={filter === 'all' ? 'active' : ''}
                            onClick={() => setFilter('all')}
                        >
                            {t('output.all')}
                        </button>
                        <button
                            className={filter === 'errors' ? 'active' : ''}
                            onClick={() => setFilter('errors')}
                        >
                            {t('output.errors')}
                        </button>
                        <button
                            className={filter === 'success' ? 'active' : ''}
                            onClick={() => setFilter('success')}
                        >
                            {t('output.success')}
                        </button>
                    </div>
                    <label className="output-toggle">
                        <input
                            type="checkbox"
                            checked={autoScroll}
                            onChange={(e) => setAutoScroll(e.target.checked)}
                        />
                        {t('output.autoScroll')}
                    </label>
                    <button onClick={clear} disabled={entries.length === 0}>
                        {t('output.clear')}
                    </button>
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
            <div className="output-drawer-body" ref={listRef}>
                {filtered.length === 0 ? (
                    <div className="output-empty">{t('output.empty')}</div>
                ) : (
                    filtered.map((e) => <Entry key={e.id} entry={e} />)
                )}
            </div>
        </div>
    );
}
