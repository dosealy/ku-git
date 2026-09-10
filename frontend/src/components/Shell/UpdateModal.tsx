import {useTranslation} from 'react-i18next';
import {useUpdateStore} from '../../state/updateStore';

// changelog 按空行分段，每段第一行（去掉 # 前缀）加粗当小标题
function renderChangelog(notes: string) {
    return notes
        .split(/\n\s*\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((seg, i) => {
            const lines = seg.split('\n');
            const title = lines[0].replace(/^#+\s*/, '');
            const body = lines.slice(1).join('\n').trim();
            return (
                <div className="update-seg" key={i}>
                    <div className="update-seg-title">{title}</div>
                    {body && <div className="update-seg-body">{body}</div>}
                </div>
            );
        });
}

export function UpdateModal() {
    const {t} = useTranslation();
    const modalOpen = useUpdateStore((s) => s.modalOpen);
    const setModalOpen = useUpdateStore((s) => s.setModalOpen);
    const status = useUpdateStore((s) => s.status);
    const current = useUpdateStore((s) => s.current);
    const latest = useUpdateStore((s) => s.latest);
    const info = useUpdateStore((s) => s.info);
    const written = useUpdateStore((s) => s.written);
    const total = useUpdateStore((s) => s.total);
    const error = useUpdateStore((s) => s.error);
    const applying = useUpdateStore((s) => s.applying);
    const applyError = useUpdateStore((s) => s.applyError);
    const download = useUpdateStore((s) => s.download);
    const cancel = useUpdateStore((s) => s.cancel);
    const apply = useUpdateStore((s) => s.apply);

    if (!modalOpen) return null;

    const close = () => setModalOpen(false);
    const pct = total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 0;
    const notes = info?.releaseNotes ?? '';

    return (
        <div className="modal-overlay" onClick={close}>
            <div className="modal modal-update" onClick={(e) => e.stopPropagation()}>
                <div className="modal-update-head">
                    <h3>
                        {status === 'ready'
                            ? t('update.ready')
                            : status === 'failed'
                                ? t('update.available')
                                : t('update.foundTitle', {version: latest})}
                    </h3>
                    <button className="modal-update-close" onClick={close} aria-label={t('common.close')}>
                        ✕
                    </button>
                </div>

                {status !== 'ready' && status !== 'failed' && (
                    <div className="update-version-row">
                        <span className="update-version-old">v{current || '–'}</span>
                        <span className="update-version-arrow">→</span>
                        <span className="update-version-new">v{latest || info?.version || '–'}</span>
                    </div>
                )}

                {notes && <div className="update-changelog">{renderChangelog(notes)}</div>}

                {status === 'downloading' && (
                    <div className="update-progress-wrap">
                        <div className="update-progress-bar">
                            <div className="update-progress-fill" style={{width: `${pct}%`}} />
                        </div>
                        <span className="update-progress-pct">{pct}%</span>
                    </div>
                )}

                {status === 'failed' && (
                    <div className="update-error-banner">{t('update.failedDetail', {error: error})}</div>
                )}

                {status === 'ready' && applyError && (
                    <div className="update-error-banner">{t('update.applyFailed', {error: applyError})}</div>
                )}

                <div className="modal-actions">
                    {status === 'checked' && (
                        <>
                            <button onClick={close}>{t('update.later')}</button>
                            <button className="primary-btn" onClick={() => void download()}>
                                {t('update.actionUpdate')}
                            </button>
                        </>
                    )}
                    {status === 'downloading' && (
                        <button onClick={() => void cancel()}>{t('update.actionCancel')}</button>
                    )}
                    {status === 'ready' && (
                        <>
                            <button onClick={close} disabled={applying}>
                                {t('update.later')}
                            </button>
                            <button className="primary-btn" disabled={applying} onClick={() => void apply()}>
                                {applying ? t('update.applying') : t('update.actionInstall')}
                            </button>
                        </>
                    )}
                    {status === 'failed' && (
                        <>
                            <button onClick={close}>{t('update.later')}</button>
                            <button className="primary-btn" onClick={() => void download()}>
                                {t('update.actionRetry')}
                            </button>
                        </>
                    )}
                    {status === 'idle' && (
                        <button className="primary-btn" onClick={close}>
                            {t('update.upToDate')}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
