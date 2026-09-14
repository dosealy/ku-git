import {useState} from 'react';
import {useTranslation} from 'react-i18next';

interface Props {
    title: string;
    message: string;
    confirmLabel?: string;
    checkboxLabel?: string;
    onConfirm: (checked: boolean) => void;
    onCancel: () => void;
}

export function ConfirmDialog({title, message, confirmLabel, checkboxLabel, onConfirm, onCancel}: Props) {
    const {t} = useTranslation();
    const [checked, setChecked] = useState(false);
    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>{title}</h3>
                <p>{message}</p>
                {checkboxLabel && (
                    <label className="confirm-dialog-checkbox">
                        <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                        {checkboxLabel}
                    </label>
                )}
                <div className="modal-actions">
                    <button onClick={onCancel}>{t('common.cancel')}</button>
                    <button className="danger-btn" onClick={() => onConfirm(checked)}>
                        {confirmLabel ?? t('common.confirm')}
                    </button>
                </div>
            </div>
        </div>
    );
}
