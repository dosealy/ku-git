import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {CurrentVersion} from '../../../bindings/kugit/internal/service/reposervice';
import {useTelemetryStore} from '../../state/telemetryStore';
import {useUpdateStore} from '../../state/updateStore';
import {UpdatePanel} from './UpdatePanel';

export function AboutModal({gitVersion, onClose}: {gitVersion: string; onClose: () => void}) {
    const {t} = useTranslation();
    const [version, setVersion] = useState('');
    // changelog 直接来自权威状态行，与角标/弹框看到的永远一致
    const info = useUpdateStore((s) => s.info);
    const refresh = useUpdateStore((s) => s.refresh);
    const telemetryEnabled = useTelemetryStore((s) => s.enabled);
    const setTelemetryEnabled = useTelemetryStore((s) => s.setEnabled);
    useEffect(() => {
        CurrentVersion().then(setVersion).catch(() => setVersion('dev'));
        // 打开关于页时同步一次状态行，保证与状态栏角标看到的一致
        void refresh();
    }, []);
    return (
        <div className="modal-overlay">
            <div className="modal modal-about" onClick={(e) => e.stopPropagation()}>
                <h3>{t('about.title')}</h3>
                <p>{t('app.tagline')}</p>
                {version && <p>{t('about.version', {version})}</p>}
                <p style={{marginTop: '0.5em', opacity: 0.7}}>{gitVersion}</p>
                <hr className="modal-divider" />
                <label className="form-check">
                    <input
                        type="checkbox"
                        checked={telemetryEnabled}
                        onChange={(e) => setTelemetryEnabled(e.target.checked)}
                    />
                    {t('settings.telemetry')}
                </label>
                <p className="modal-hint">{t('settings.telemetryDesc')}</p>
                <hr className="modal-divider" />
                <UpdatePanel />
                {info?.releaseNotes && (
                    <details className="about-changelog">
                        <summary>{t('update.changelog')}</summary>
                        <p className="about-changelog-version">
                            {t('update.latestVersion')}: v{info.version}
                        </p>
                        <pre className="update-notes">{info.releaseNotes}</pre>
                    </details>
                )}
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
        </div>
    );
}
