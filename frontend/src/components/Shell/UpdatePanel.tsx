import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {Events} from '@wailsio/runtime';
import {
    ApplyUpdate,
    CheckUpdate,
    DownloadUpdate,
} from '../../../bindings/kugit/internal/service/reposervice';
import type * as updater from '../../../bindings/kugit/internal/updater/models';

type Phase =
    | {kind: 'idle'}
    | {kind: 'checking'}
    | {kind: 'up-to-date'}
    | {kind: 'available'; info: updater.UpdateInfo}
    | {kind: 'downloading'; info: updater.UpdateInfo; written: number; total: number}
    | {kind: 'downloaded'; info: updater.UpdateInfo; localPath: string}
    | {kind: 'applying'}
    | {kind: 'error'};

function formatBytes(n: number): string {
    if (n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function UpdatePanel() {
    const {t} = useTranslation();
    const [phase, setPhase] = useState<Phase>({kind: 'idle'});

    useEffect(() => {
        return Events.On('update:progress', (ev) => {
            const p = ev.data as {written: number; total: number};
            setPhase((prev) => {
                if (prev.kind !== 'downloading') return prev;
                return {...prev, written: p.written, total: p.total};
            });
        });
    }, []);

    const check = async () => {
        setPhase({kind: 'checking'});
        try {
            const res = await CheckUpdate();
            if (res && res.hasUpdate && res.info) {
                setPhase({kind: 'available', info: res.info});
            } else {
                setPhase({kind: 'up-to-date'});
            }
        } catch (e) {
            console.error(e);
            setPhase({kind: 'error'});
        }
    };

    const download = async () => {
        if (phase.kind !== 'available' && phase.kind !== 'downloading') return;
        const info = phase.info;
        setPhase({kind: 'downloading', info, written: 0, total: info.size || 0});
        try {
            const localPath = await DownloadUpdate(info);
            setPhase({kind: 'downloaded', info, localPath});
        } catch (e) {
            console.error(e);
            setPhase({kind: 'error'});
        }
    };

    const apply = async () => {
        if (phase.kind !== 'downloaded') return;
        const {localPath, info} = phase;
        setPhase({kind: 'applying'});
        try {
            await ApplyUpdate(localPath, info);
        } catch (e) {
            console.error(e);
            setPhase({kind: 'error'});
        }
    };

    const skip = () => {
        if (phase.kind !== 'available') return;
        try {
            localStorage.setItem('kugit.skipped-version', phase.info.version);
        } catch {
            // ignore
        }
        setPhase({kind: 'up-to-date'});
    };

    if (phase.kind === 'idle') {
        return (
            <div className="update-panel">
                <button onClick={check} className="primary-btn">{t('update.check')}</button>
            </div>
        );
    }
    if (phase.kind === 'checking') {
        return (
            <div className="update-panel">
                <p className="update-status">{t('update.checking')}</p>
            </div>
        );
    }
    if (phase.kind === 'up-to-date') {
        return (
            <div className="update-panel">
                <p className="update-status update-status-ok">{t('update.upToDate')}</p>
            </div>
        );
    }
    if (phase.kind === 'available') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.available')}</span>
                    <span className="update-value">v{phase.info.version}</span>
                </div>
                {phase.info.releaseNotes && (
                    <pre className="update-notes">{phase.info.releaseNotes}</pre>
                )}
                <p className="update-size">{t('update.size', {size: formatBytes(phase.info.size)})}</p>
                <div className="update-actions">
                    <button onClick={download} className="primary-btn">
                        {t('update.download')}
                    </button>
                    <button onClick={skip}>{t('update.later')}</button>
                </div>
            </div>
        );
    }
    if (phase.kind === 'downloading') {
        const pct = phase.total > 0 ? Math.min(100, Math.round((phase.written / phase.total) * 100)) : 0;
        return (
            <div className="update-panel">
                <p className="update-status">
                    {t('update.downloading')} {formatBytes(phase.written)} / {formatBytes(phase.total)}
                </p>
                <div className="update-progress">
                    <div className="update-progress-bar" style={{width: `${pct}%`}} />
                </div>
            </div>
        );
    }
    if (phase.kind === 'downloaded') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.available')}</span>
                    <span className="update-value">v{phase.info.version}</span>
                </div>
                <p className="update-status update-status-ok">{t('update.ready')}</p>
                <div className="update-actions">
                    <button onClick={apply} className="primary-btn">
                        {t('update.apply')}
                    </button>
                </div>
            </div>
        );
    }
    if (phase.kind === 'applying') {
        return (
            <div className="update-panel">
                <p className="update-status">{t('update.applying')}</p>
            </div>
        );
    }
    return (
        <div className="update-panel">
            <p className="update-status update-status-error">
                {t('update.error')}
                <span className="update-retry" onClick={check}>{t('common.retry')}</span>
            </p>
        </div>
    );
}
