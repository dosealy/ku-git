import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';

interface Props {
    title: string;
    options: string[];
    onPick: (value: string) => void;
    onCancel: () => void;
}

export function RemoteBranchPicker({title, options, onPick, onCancel}: Props) {
    const {t} = useTranslation();
    const [filter, setFilter] = useState('');

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onCancel();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onCancel]);

    const filtered = options.filter((o) => o.toLowerCase().includes(filter.toLowerCase()));

    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>{title}</h3>
                <input
                    autoFocus
                    className="modal-filter"
                    placeholder={t('common.filterPlaceholder')}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                />
                <ul className="picker-list">
                    {filtered.length === 0 && <li className="picker-empty">{t('common.noMatches')}</li>}
                    {filtered.map((o) => (
                        <li
                            key={o}
                            className="picker-item"
                            onClick={() => onPick(o)}
                            title={o}
                        >
                            {o}
                        </li>
                    ))}
                </ul>
                <div className="modal-actions">
                    <button onClick={onCancel}>{t('common.cancel')}</button>
                </div>
            </div>
        </div>
    );
}
