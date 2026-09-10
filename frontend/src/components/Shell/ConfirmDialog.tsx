import {useTranslation} from 'react-i18next';

interface Props {
    title: string;
    message: string;
    confirmLabel?: string;
    onConfirm: () => void;
    onCancel: () => void;
}

export function ConfirmDialog({title, message, confirmLabel, onConfirm, onCancel}: Props) {
    const {t} = useTranslation();
    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>{title}</h3>
                <p>{message}</p>
                <div className="modal-actions">
                    <button onClick={onCancel}>{t('common.cancel')}</button>
                    <button className="danger-btn" onClick={onConfirm}>
                        {confirmLabel ?? t('common.confirm')}
                    </button>
                </div>
            </div>
        </div>
    );
}
