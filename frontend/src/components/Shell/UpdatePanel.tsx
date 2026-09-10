import {useTranslation} from 'react-i18next';
import {useUpdateStore} from '../../state/updateStore';

// 关于页内的紧凑更新面板：与状态栏角标/更新弹框共享同一个权威状态行，
// 所以在这里下载到一半关掉关于页再打开，按钮状态不会"失忆"。
export function UpdatePanel() {
    const {t} = useTranslation();
    const status = useUpdateStore((s) => s.status);
    const latest = useUpdateStore((s) => s.latest);
    const written = useUpdateStore((s) => s.written);
    const total = useUpdateStore((s) => s.total);
    const error = useUpdateStore((s) => s.error);
    const checking = useUpdateStore((s) => s.checking);
    const checkError = useUpdateStore((s) => s.checkError);
    const applying = useUpdateStore((s) => s.applying);
    const applyError = useUpdateStore((s) => s.applyError);
    const checkNow = useUpdateStore((s) => s.checkNow);
    const download = useUpdateStore((s) => s.download);
    const cancel = useUpdateStore((s) => s.cancel);
    const apply = useUpdateStore((s) => s.apply);

    const pct = total > 0 ? Math.min(100, Math.round((written / total) * 100)) : 0;
    const busy = checking || status === 'downloading' || applying;

    return (
        <div className="update-panel">
            <div className="update-panel-row">
                <button disabled={busy} onClick={() => void checkNow()}>
                    {checking ? t('update.checking') : t('update.check')}
                </button>
            </div>
            {checkError && (
                <div className="update-error-banner">{t('update.checkFailed', {error: checkError})}</div>
            )}
            {status === 'checked' && (
                <div className="update-status-banner">
                    <span>
                        {t('update.available')} · v{latest}
                    </span>
                    <button className="primary-btn" onClick={() => void download()}>
                        {t('update.actionUpdate')}
                    </button>
                </div>
            )}
            {status === 'downloading' && (
                <div className="update-status-banner">
                    <div className="update-progress-wrap">
                        <div className="update-progress-bar">
                            <div className="update-progress-fill" style={{width: `${pct}%`}} />
                        </div>
                        <span className="update-progress-pct">{pct}%</span>
                    </div>
                    <button onClick={() => void cancel()}>{t('update.actionCancel')}</button>
                </div>
            )}
            {status === 'ready' && (
                <>
                    <div className="update-status-banner">
                        <span>{t('update.ready')}</span>
                        <button className="primary-btn" disabled={applying} onClick={() => void apply()}>
                            {applying ? t('update.applying') : t('update.actionInstall')}
                        </button>
                    </div>
                    {applyError && (
                        <div className="update-error-banner">{t('update.applyFailed', {error: applyError})}</div>
                    )}
                </>
            )}
            {status === 'failed' && (
                <div className="update-status-banner update-status-failed">
                    <span>{t('update.failedDetail', {error})}</span>
                    <button className="primary-btn" onClick={() => void download()}>
                        {t('update.actionRetry')}
                    </button>
                </div>
            )}
        </div>
    );
}
