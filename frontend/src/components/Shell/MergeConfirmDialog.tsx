import {useTranslation} from 'react-i18next';

interface MergeDetails {
    source: string;
    sourceRemote: boolean;
    target: string;
}

interface Props {
    details: MergeDetails;
    onConfirm: () => void;
    onCancel: () => void;
}

export function MergeConfirmDialog({details, onConfirm, onCancel}: Props) {
    const {t} = useTranslation();
    const {source, sourceRemote, target} = details;
    return (
        <div className="modal-overlay">
            <div className="modal merge-confirm-dialog" onClick={(e) => e.stopPropagation()}>
                <h3>{t('merge.title')}</h3>
                <p className="merge-flow">
                    <span className={`merge-source ${sourceRemote ? 'remote' : 'local'}`}>
                        {source}
                        {sourceRemote && <span className="merge-source-tag">{t('merge.remoteTag')}</span>}
                    </span>
                    <span className="merge-arrow" aria-hidden>
                        {t('merge.arrow')}
                    </span>
                    <span className="merge-target">
                        {target}
                        <span className="merge-source-tag">{t('merge.currentTag')}</span>
                    </span>
                </p>
                <p className="merge-explain">
                    {t('merge.explainPrefix')}<code>{target}</code>{t('merge.explainMiddle')}<code>git merge {source}</code>{t('merge.explainSuffix')}
                </p>
                <div className="modal-actions">
                    <button onClick={onCancel}>{t('common.cancel')}</button>
                    <button className="primary-btn" onClick={onConfirm}>
                        {t('merge.confirm')}
                    </button>
                </div>
            </div>
        </div>
    );
}
