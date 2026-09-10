import {useState} from 'react';
import {useTranslation} from 'react-i18next';

interface Props {
    sha: string;
    subject: string;
    onClose: () => void;
    onDetached: () => void;
    onCreateBranch: (branchName: string) => void;
}

// 检出历史提交的确认弹窗。直接检出会进入分离 HEAD 状态——
// 在此状态下的提交不属于任何分支，切换分支后可能丢失。
// �推荐"创建新分支再检出"，也允许用户直接检出。
export function CheckoutConfirmDialog({sha, subject, onClose, onDetached, onCreateBranch}: Props) {
    const {t} = useTranslation();
    const [branchName, setBranchName] = useState('');
    const shortSha = sha.slice(0, 7);

    const canCreate = branchName.trim() !== '';

    const submitCreate = () => {
        if (!canCreate) return;
        onCreateBranch(branchName.trim());
    };

    return (
        <div className="modal-overlay">
            <div className="modal" onClick={(e) => e.stopPropagation()}>
                <h3>{t('checkout.title', {sha: shortSha})}</h3>
                {subject && <p className="modal-hint">{subject}</p>}
                <p className="modal-hint">
                    {t('checkout.detachedPrefix')}<strong>{t('checkout.detachedHead')}</strong>{t('checkout.detachedSuffix')}
                </p>
                <div className="modal-form">
                    <label className="modal-label">{t('checkout.createBranchLabel')}</label>
                    <div style={{display: 'flex', gap: '0.5rem'}}>
                        <input
                            autoFocus
                            value={branchName}
                            onChange={(e) => setBranchName(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && canCreate && submitCreate()}
                            placeholder={t('checkout.branchPlaceholder')}
                        />
                        <button
                            className="primary-btn"
                            disabled={!canCreate}
                            onClick={submitCreate}
                        >
                            {t('checkout.createAndCheckout')}
                        </button>
                    </div>
                </div>
                <div className="modal-actions">
                    <button onClick={onClose}>{t('common.cancel')}</button>
                    <button onClick={() => { onClose(); onDetached(); }}>
                        {t('checkout.detachedButton')}
                    </button>
                </div>
            </div>
        </div>
    );
}
