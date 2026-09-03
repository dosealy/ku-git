import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {EventsOff, EventsOn} from '../../../wailsjs/runtime/runtime';
import {
    ApplyUpdate,
    CheckUpdate,
    CurrentVersion,
    DownloadUpdate,
} from '../../../wailsjs/go/service/RepoService';
import {updater} from '../../../wailsjs/go/models';
import {formatError} from '../../i18n/formatError';
import {LanguageSwitcher} from '../Settings/LanguageSwitcher';

type Phase =
    | {kind: 'idle'}
    | {kind: 'checking'}
    | {kind: 'up-to-date'; current: string; latest: string}
    | {kind: 'available'; current: string; info: updater.UpdateInfo}
    | {kind: 'downloading'; info: updater.UpdateInfo; written: number; total: number}
    | {kind: 'downloaded'; info: updater.UpdateInfo; localPath: string}
    | {kind: 'applying'}
    | {kind: 'error'; message: string};

function formatBytes(n: number): string {
    if (n <= 0) return '0 B';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function UpdatePanel({compact = false}: {compact?: boolean}) {
    const {t} = useTranslation();
    const [phase, setPhase] = useState<Phase>({kind: 'idle'});
    const [current, setCurrent] = useState<string>('');

    useEffect(() => {
        CurrentVersion().then(setCurrent).catch(() => setCurrent('dev'));
    }, []);

    useEffect(() => {
        EventsOn('update:progress', (p: {written: number; total: number}) => {
            setPhase((prev) => {
                if (prev.kind !== 'downloading') return prev;
                return {...prev, written: p.written, total: p.total};
            });
        });
        return () => EventsOff('update:progress');
    }, []);

    const check = async () => {
        setPhase({kind: 'checking'});
        try {
            const res = await CheckUpdate();
            if (res.hasUpdate && res.info) {
                setPhase({kind: 'available', current: res.current, info: res.info});
            } else {
                setPhase({kind: 'up-to-date', current: res.current, latest: res.latest});
            }
        } catch (e) {
            setPhase({kind: 'error', message: formatError(e, 'update.error')});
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
            setPhase({kind: 'error', message: formatError(e, 'update.error')});
        }
    };

    const apply = async () => {
        if (phase.kind !== 'downloaded') return;
        setPhase({kind: 'applying'});
        try {
            await ApplyUpdate(phase.localPath);
        } catch (e) {
            setPhase({kind: 'error', message: formatError(e, 'update.error')});
        }
    };

    const skip = () => {
        if (phase.kind !== 'available') return;
        try {
            localStorage.setItem('fast-git.skipped-version', phase.info.version);
        } catch {
            // ignore
        }
        setPhase({kind: 'up-to-date', current: phase.current, latest: phase.info.version});
    };

    // The settings block at the bottom is always visible so the
    // language switcher is reachable from any phase.
    const settingsBlock = (
        <div className="settings-block">
            <h3 className="settings-heading">{t('settings.title')}</h3>
            <div className="settings-row">
                <div>
                    <div className="settings-label">{t('settings.language')}</div>
                    <div className="settings-desc">{t('settings.languageDesc')}</div>
                </div>
                <LanguageSwitcher/>
            </div>
        </div>
    );

    if (phase.kind === 'idle') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.currentVersion')}</span>
                    <span className="update-value">v{current || 'dev'}</span>
                </div>
                <button onClick={check}>{t('update.available')}</button>
                {settingsBlock}
            </div>
        );
    }
    if (phase.kind === 'checking') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.currentVersion')}</span>
                    <span className="update-value">v{current || 'dev'}</span>
                </div>
                <p className="update-status">{t('update.checking')}</p>
                {settingsBlock}
            </div>
        );
    }
    if (phase.kind === 'up-to-date') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.currentVersion')}</span>
                    <span className="update-value">v{phase.current || 'dev'}</span>
                </div>
                <p className="update-status update-status-ok">
                    {t('update.upToDate')}（v{phase.latest}）
                </p>
                {settingsBlock}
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
                {!compact && (
                    <p className="update-size">大小：{formatBytes(phase.info.size)}</p>
                )}
                <div className="update-actions">
                    <button onClick={download} className="update-primary">
                        {t('update.download')}
                    </button>
                    <button onClick={skip}>{t('update.later')}</button>
                </div>
                {settingsBlock}
            </div>
        );
    }
    if (phase.kind === 'downloading') {
        const pct = phase.total > 0 ? Math.min(100, Math.round((phase.written / phase.total) * 100)) : 0;
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.downloading')} v{phase.info.version}</span>
                    <span className="update-value">
                        {formatBytes(phase.written)} / {formatBytes(phase.total)}
                    </span>
                </div>
                <div className="update-progress">
                    <div className="update-progress-bar" style={{width: `${pct}%`}} />
                </div>
                <p className="update-status">{pct}%</p>
            </div>
        );
    }
    if (phase.kind === 'downloaded') {
        return (
            <div className="update-panel">
                <div className="update-row">
                    <span className="update-label">{t('update.ready')}</span>
                    <span className="update-value">v{phase.info.version}</span>
                </div>
                <div className="update-actions">
                    <button onClick={apply} className="update-primary">
                        {t('update.download')}
                    </button>
                </div>
            </div>
        );
    }
    if (phase.kind === 'applying') {
        return (
            <div className="update-panel">
                <p className="update-status">{t('update.ready')}</p>
            </div>
        );
    }
    return (
        <div className="update-panel">
            <p className="update-status update-status-error">{phase.message}</p>
            <div className="update-actions">
                <button onClick={check}>{t('common.retry')}</button>
            </div>
            {settingsBlock}
        </div>
    );
}
