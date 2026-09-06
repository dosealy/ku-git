import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {CurrentVersion} from '../../../bindings/kugit/internal/service/reposervice';
import {useLicenseStore} from '../../state/licenseStore';
import {UpdatePanel} from './UpdatePanel';

export function AboutModal({gitVersion, onClose}: {gitVersion: string; onClose: () => void}) {
    const {t} = useTranslation();
    const [version, setVersion] = useState('');
    const tier = useLicenseStore((s) => s.tier);
    const enforce = useLicenseStore((s) => s.enforce);
    useEffect(() => {
        CurrentVersion().then(setVersion).catch(() => setVersion('dev'));
    }, []);
    const tierLabel = enforce
        ? (tier === 'pro' ? t('about.tierPro') : t('about.tierCommunity'))
        : t('about.tierPreview');
    return (
        <div className="modal-overlay">
            <div className="modal modal-about" onClick={(e) => e.stopPropagation()}>
                <h3>{t('about.title')}</h3>
                <p>{t('app.tagline')}</p>
                {version && <p>{t('about.version', {version})}</p>}
                <p style={{marginTop: '0.5em', opacity: 0.7}}>{gitVersion}</p>
                <p style={{opacity: 0.7}}>{tierLabel}</p>
                <hr className="modal-divider" />
                <UpdatePanel />
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
        </div>
    );
}
