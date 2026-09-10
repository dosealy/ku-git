import {useTranslation} from 'react-i18next';
import {useActivityLogStore} from '../../state/activityLogStore';

export function ActivityLogPanel() {
    const entries = useActivityLogStore((s) => s.entries);
    const {t} = useTranslation();

    return (
        <div className="panel activity-log-panel">
            {entries.length === 0 && <p className="empty-hint">{t('log.empty')}</p>}
            {[...entries].reverse().map((e, i) => (
                <div key={i} className="log-line">
                    <span className="log-time">{e.time}</span>
                    {e.text}
                </div>
            ))}
        </div>
    );
}
