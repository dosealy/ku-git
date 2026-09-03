import {useEffect, useState} from 'react';

interface Props {
    title: string;
    options: string[];
    onPick: (value: string) => void;
    onCancel: () => void;
}

export function RemoteBranchPicker({title, options, onPick, onCancel}: Props) {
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
                    placeholder="筛选…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                />
                <ul className="picker-list">
                    {filtered.length === 0 && <li className="picker-empty">无匹配项</li>}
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
                    <button onClick={onCancel}>取消</button>
                </div>
            </div>
        </div>
    );
}
