import {useState} from 'react';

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
                <h3>检出 {shortSha}</h3>
                {subject && <p className="modal-hint">{subject}</p>}
                <p className="modal-hint">
                    直接检出此提交将进入<strong>分离 HEAD</strong>状态——
                    在此状态下的新提交不属于任何分支，切换分支后可能丢失。
                </p>
                <div className="modal-form">
                    <label className="modal-label">从此提交创建新分支并检出</label>
                    <div style={{display: 'flex', gap: '0.5rem'}}>
                        <input
                            autoFocus
                            value={branchName}
                            onChange={(e) => setBranchName(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && canCreate && submitCreate()}
                            placeholder="例如：fix-bug-xxx"
                        />
                        <button
                            className="primary-btn"
                            disabled={!canCreate}
                            onClick={submitCreate}
                        >
                            创建并检出
                        </button>
                    </div>
                </div>
                <div className="modal-actions">
                    <button onClick={onClose}>取消</button>
                    <button onClick={() => { onClose(); onDetached(); }}>
                        直接检出（分离 HEAD）
                    </button>
                </div>
            </div>
        </div>
    );
}
