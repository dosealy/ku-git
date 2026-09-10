import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {ReadGitignore, WriteGitignore} from '../../../bindings/kugit/internal/service/reposervice';

// .gitignore 编辑弹窗：纯文本编辑 + 保存。读取当前内容作为初始值，
// 保存时整文件覆盖。
interface Props {
    repoPath: string;
    onClose: () => void;
    onSaved: () => void;
}

export function GitignoreDialog({repoPath, onClose, onSaved}: Props) {
    const {t} = useTranslation();
    const [content, setContent] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        ReadGitignore(repoPath)
            .then((text) => setContent(text ?? ''))
            .catch((err) => setError(String(err)))
            .finally(() => setLoading(false));
    }, [repoPath]);

    const save = async () => {
        setSaving(true);
        setError(null);
        try {
            await WriteGitignore(repoPath, content);
            onSaved();
            onClose();
        } catch (err) {
            setError(String(err));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="modal-overlay">
            <div className="modal gitignore-modal" onClick={(e) => e.stopPropagation()}>
                <h3>{t('gitignore.title')}</h3>
                {error && <pre className="detail">{error}</pre>}
                {loading ? (
                    <p className="modal-hint">{t('common.loading')}</p>
                ) : (
                    <textarea
                        className="gitignore-editor"
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        spellCheck={false}
                        placeholder={t('gitignore.placeholder')}
                    />
                )}
                <div className="modal-actions">
                    <button onClick={onClose} disabled={saving}>
                        {t('common.cancel')}
                    </button>
                    <button className="primary-btn" onClick={() => void save()} disabled={saving || loading}>
                        {saving ? t('gitignore.saving') : t('common.save')}
                    </button>
                </div>
            </div>
        </div>
    );
}
