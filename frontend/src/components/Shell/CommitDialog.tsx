import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import i18n from '../../i18n';

function describeState(entry: gitmodel.StatusEntry): string {
    if (entry.conflicted) return i18n.t('stage.stateConflicted');
    if (entry.untracked) return i18n.t('stage.stateUntracked');
    if (entry.staged && entry.unstaged) return i18n.t('stage.statePartial');
    if (entry.staged) return i18n.t('stage.stateStaged');
    return i18n.t('stage.stateUnstaged');
}

interface CommitDialogProps {
    entries: gitmodel.StatusEntry[];
    branch: string;
    onCancel: () => void;
    onConfirm: (message: string, amend: boolean) => void;
    committing: boolean;
    // 预填的提交信息（结束合并/cherry-pick 时为 git 预备的默认消息）。
    initialSubject?: string;
    initialBody?: string;
    // 正在结束一个暂存区无可见改动的合并/cherry-pick（例如全部冲突都
    // 用"我方"解决——内容与 HEAD 一致，git status 不显示）。
    concludingOp?: boolean;
}

const SUBJECT_PREFIXES = ['feat', 'fix', 'docs', 'style', 'refactor', 'test', 'chore', 'perf', 'build', 'ci'];

// 最近提交消息：localStorage 持久化（跨会话保留），最多 20 条。
const RECENT_KEY = 'fg-recent-commit-messages';
const RECENT_CAP = 20;

interface RecentMessage {
    subject: string;
    body: string;
}

function loadRecent(): RecentMessage[] {
    try {
        const raw = localStorage.getItem(RECENT_KEY);
        const list = raw ? (JSON.parse(raw) as RecentMessage[]) : [];
        return Array.isArray(list) ? list.slice(0, RECENT_CAP) : [];
    } catch {
        return [];
    }
}

function saveRecent(list: RecentMessage[]) {
    try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, RECENT_CAP)));
    } catch {
        // localStorage 不可用（隐私模式等）时静默降级为不保存。
    }
}

export function CommitDialog({entries, branch, onCancel, onConfirm, committing, initialSubject, initialBody, concludingOp}: CommitDialogProps) {
    const {t} = useTranslation();
    const [subject, setSubject] = useState(initialSubject ?? '');
    const [body, setBody] = useState(initialBody ?? '');
    const [amend, setAmend] = useState(false);
    const subjectRef = useRef<HTMLInputElement>(null);
    const [recentOpen, setRecentOpen] = useState(false);
    const [recent, setRecent] = useState<RecentMessage[]>([]);

    useEffect(() => {
        subjectRef.current?.focus();
        setRecent(loadRecent());
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onCancel();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onCancel]);

    const fullMessage = body.trim() ? `${subject.trim()}\n\n${body.trim()}` : subject.trim();
    const canSubmit = subject.trim().length > 0 && !committing;

    const submit = () => {
        if (!canSubmit) return;
        // 记入最近消息（去重，最新的排最前）。
        const next = [{subject: subject.trim(), body: body.trim()},
            ...recent.filter((m) => m.subject !== subject.trim())];
        saveRecent(next);
        onConfirm(fullMessage, amend);
    };

    const applyRecent = (m: RecentMessage) => {
        setSubject(m.subject);
        setBody(m.body);
        setRecentOpen(false);
        subjectRef.current?.focus();
    };

    const onSubjectKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
        }
    };

    const insertPrefix = (prefix: string) => {
        const trimmed = subject.trimStart();
        if (trimmed.startsWith(`${prefix}:`) || trimmed.startsWith(`${prefix}(`)) return;
        setSubject(`${prefix}: ${trimmed}`);
    };

    return (
        <div className="modal-overlay">
            <div className="modal commit-dialog" onClick={(e) => e.stopPropagation()}>
                <div className="commit-dialog-header">
                    <h3>{t('commit.commitTo', {branch})}</h3>
                </div>

                <div className="commit-dialog-top">
                    <div className="commit-dialog-section-label">
                        {t('commit.filesToCommit')} <span className="commit-dialog-count">({entries.length})</span>
                    </div>
                    <ul className="commit-dialog-file-list">
                        {entries.length === 0 && (
                            <li className="empty">
                                {concludingOp
                                    ? t('commit.concludingOpEmpty')
                                    : t('commit.noFiles')}
                            </li>
                        )}
                        {entries.map((entry) => (
                            <li key={entry.path} className="commit-dialog-file-row">
                                <span className="state">{describeState(entry)}</span>
                                <span className="path">{entry.path}</span>
                            </li>
                        ))}
                    </ul>
                </div>

                <div className="commit-dialog-divider" />

                <div className="commit-dialog-bottom">
                    <div className="commit-dialog-section-label">
                        {t('commit.message')}
                        {recent.length > 0 && (
                            <button
                                type="button"
                                className="commit-dialog-recent-toggle"
                                onClick={() => setRecentOpen((v) => !v)}
                                title={t('commit.recentTitle')}
                            >
                                {t('commit.recent')} {recentOpen ? '▲' : '▼'}
                            </button>
                        )}
                    </div>
                    {recentOpen && (
                        <ul className="commit-dialog-recent-list">
                            {recent.map((m, i) => (
                                <li key={`${m.subject}-${i}`} onClick={() => applyRecent(m)} title={m.body || m.subject}>
                                    {m.subject}
                                </li>
                            ))}
                        </ul>
                    )}
                    <div className="commit-dialog-prefix-row">
                        {SUBJECT_PREFIXES.map((p) => (
                            <button
                                key={p}
                                className="commit-dialog-prefix-btn"
                                onClick={() => insertPrefix(p)}
                                type="button"
                                title={t('commit.prefixTitle', {prefix: p})}
                            >
                                {p}
                            </button>
                        ))}
                    </div>
                    <input
                        ref={subjectRef}
                        className="commit-dialog-subject"
                        placeholder={t('commit.subjectPlaceholder')}
                        value={subject}
                        onChange={(e) => setSubject(e.target.value)}
                        onKeyDown={onSubjectKey}
                    />
                    <textarea
                        className="commit-dialog-body"
                        placeholder={t('commit.bodyPlaceholder')}
                        value={body}
                        onChange={(e) => setBody(e.target.value)}
                        rows={4}
                    />
                    <label className="commit-dialog-amend">
                        <input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} />
                        {t('commit.amend')}
                    </label>
                </div>

                <div className="commit-dialog-actions">
                    <span className="commit-dialog-hint">{t('commit.shortcutHint')}</span>
                    <button onClick={onCancel} disabled={committing}>
                        {t('common.cancel')}
                    </button>
                    <button
                        className="primary-btn"
                        onClick={submit}
                        disabled={!canSubmit}
                    >
                        {committing ? t('commit.committing') : t('commit.commit')}
                    </button>
                </div>
            </div>
        </div>
    );
}
