import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {AddRemote} from '../../../bindings/kugit/internal/service/reposervice';
import {useActivityLogStore} from '../../state/activityLogStore';
import {formatError} from '../../i18n/formatError';

interface Props {
    repoPath: string | null;
    onClose: (added: boolean) => void;
}

// Remote names are short aliases (origin, upstream, foo-bar); anything
// carrying a scheme, a host spec or a path separator is a URL that
// landed in the wrong input.
const REMOTE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function looksLikeUrl(v: string): boolean {
    return /^(https?:\/\/|ssh:\/\/|git@|[A-Za-z]:[\\/]|\/|\.\.?[\\/])/i.test(v.trim());
}

// Values pasted from Markdown / chat often carry wrapping backticks or
// quotes ("`https://...`"), which git rejects as part of the value.
function stripWrappingQuotes(v: string): string {
    return v.trim().replace(/^[`'"]+/, '').replace(/[`'"]+$/, '');
}

export function AddRemoteDialog({repoPath, onClose}: Props) {
    const {t} = useTranslation();
    const [name, setName] = useState('');
    const [url, setUrl] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const log = useActivityLogStore((s) => s.log);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const cleanName = stripWrappingQuotes(name);
    const cleanUrl = stripWrappingQuotes(url);

    const nameIsUrl = !!cleanName && looksLikeUrl(cleanName);
    const swapped =
        nameIsUrl && !!cleanUrl && !looksLikeUrl(cleanUrl) && REMOTE_NAME_RE.test(cleanUrl);

    let nameError: string | null = null;
    if (nameIsUrl) nameError = t('dialog.addRemote.nameIsUrl');
    else if (cleanName && !REMOTE_NAME_RE.test(cleanName)) nameError = t('dialog.addRemote.badName');

    const swap = () => {
        setName(stripWrappingQuotes(url));
        setUrl(stripWrappingQuotes(name));
        setError(null);
    };

    const submit = async () => {
        if (!repoPath || submitting) return;
        if (!cleanName || !cleanUrl || nameError) return;
        setSubmitting(true);
        setError(null);
        try {
            await AddRemote(repoPath, cleanName, cleanUrl);
            log(t('dialog.addRemote.added', {name: cleanName}));
            onClose(true);
        } catch (err) {
            setError(formatError(err));
        } finally {
            setSubmitting(false);
        }
    };

    const canSubmit = !!repoPath && !!cleanName && !!cleanUrl && !nameError && !submitting;

    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>{t('dialog.addRemote.title')}</h3>
                <div className="modal-form">
                    <label className="modal-label">{t('dialog.addRemote.name')}</label>
                    <input
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && submit()}
                        placeholder={t('dialog.addRemote.namePlaceholder')}
                        disabled={submitting}
                    />
                    <label className="modal-label">{t('dialog.addRemote.url')}</label>
                    <input
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && submit()}
                        placeholder={t('dialog.addRemote.urlPlaceholder')}
                        disabled={submitting}
                    />
                    {swapped ? (
                        <p className="modal-hint">
                            {t('dialog.addRemote.swapHint')}{' '}
                            <button type="button" onClick={swap}>
                                {t('dialog.addRemote.swap')}
                            </button>
                        </p>
                    ) : (
                        nameError && (
                            <p className="modal-hint modal-warn">{nameError}</p>
                        )
                    )}
                    {error && <pre className="detail">{error}</pre>}
                </div>
                <div className="modal-actions">
                    <button onClick={() => onClose(false)} disabled={submitting}>
                        {t('common.cancel')}
                    </button>
                    <button className="primary-btn" onClick={submit} disabled={!canSubmit}>
                        {t('dialog.addRemote.submit')}
                    </button>
                </div>
            </div>
        </div>
    );
}
