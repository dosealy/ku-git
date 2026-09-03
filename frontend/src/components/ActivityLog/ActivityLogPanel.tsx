import {useActivityLogStore} from '../../state/activityLogStore';

export function ActivityLogPanel() {
    const entries = useActivityLogStore((s) => s.entries);

    return (
        <div className="panel activity-log-panel">
            {entries.length === 0 && <p className="empty-hint">暂无操作记录</p>}
            {[...entries].reverse().map((e, i) => (
                <div key={i} className="log-line">
                    <span className="log-time">{e.time}</span>
                    {e.text}
                </div>
            ))}
        </div>
    );
}
