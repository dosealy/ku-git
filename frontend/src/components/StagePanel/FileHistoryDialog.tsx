import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import {Blame, FileHistory} from '../../../bindings/kugit/internal/service/reposervice';

// 文件历史/Blame 弹窗：两个标签页。
// - 历史：git log --follow，每行显示作者/日期/主题/增删行数
// - Blame：每行标注最后修改它的提交（作者 日期）+ 行内容
interface Props {
    repoPath: string;
    path: string;
    onClose: () => void;
}

export function FileHistoryDialog({repoPath, path, onClose}: Props) {
    const {t} = useTranslation();
    const [tab, setTab] = useState<'history' | 'blame'>('history');
    const [history, setHistory] = useState<gitcli.FileHistoryEntry[] | null>(null);
    const [blame, setBlame] = useState<gitcli.BlameLine[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    // 历史随打开即拉；blame 懒加载——只有切到该标签时才跑（大文件的
    // blame 输出可能不小，没必要每次都取）。
    useEffect(() => {
        if (!repoPath) return;
        setLoading(true);
        setError(null);
        FileHistory(repoPath, path)
            .then((h) => setHistory(h ?? []))
            .catch((err) => setError(String(err)))
            .finally(() => setLoading(false));
    }, [repoPath, path]);

    useEffect(() => {
        if (tab !== 'blame' || blame !== null || !repoPath) return;
        setLoading(true);
        setError(null);
        Blame(repoPath, path)
            .then((b) => setBlame(b ?? []))
            .catch((err) => setError(String(err)))
            .finally(() => setLoading(false));
    }, [tab, repoPath, path, blame]);

    return (
        <div className="modal-overlay">
            <div className="modal file-history-modal" onClick={(e) => e.stopPropagation()}>
                <h3>{t('filehistory.title', {path})}</h3>
                <div className="modal-tabs">
                    <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>
                        {t('filehistory.historyTab')}
                    </button>
                    <button className={tab === 'blame' ? 'active' : ''} onClick={() => setTab('blame')}>
                        Blame
                    </button>
                </div>
                {error && <pre className="detail">{error}</pre>}
                {loading && <p className="modal-hint">{t('common.loading')}</p>}
                {tab === 'history' && history && (
                    <ul className="file-history-list">
                        {history.length === 0 && <li className="empty">{t('filehistory.emptyHistory')}</li>}
                        {history.map((h) => (
                            <li key={h.sha} className="file-history-row">
                                <span className="fh-meta">
                                    <span className="fh-author">{h.author}</span>
                                    <span className="fh-date">{(h.date || '').slice(0, 10)}</span>
                                </span>
                                <span className="fh-subject">{h.subject}</span>
                                <span className="fh-nums">
                                    {h.additions > 0 && <span className="fh-add">+{h.additions}</span>}
                                    {h.deletions > 0 && <span className="fh-del">-{h.deletions}</span>}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {tab === 'blame' && blame && (
                    <div className="blame-view">
                        {blame.map((l) => (
                            <div key={l.lineNo} className="blame-line">
                                <span className="blame-meta" title={`${l.sha.slice(0, 7)} ${l.author}`}>
                                    <span className="blame-author">{l.author}</span>
                                    <span className="blame-date">{(l.date || '').slice(0, 10)}</span>
                                </span>
                                <span className="blame-lineno">{l.lineNo}</span>
                                <span className="blame-content">{l.content}</span>
                            </div>
                        ))}
                    </div>
                )}
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.close')}</button>
                </div>
            </div>
        </div>
    );
}
