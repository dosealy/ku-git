interface MergeDetails {
    source: string;
    sourceRemote: boolean;
    target: string;
}

interface Props {
    details: MergeDetails;
    onConfirm: () => void;
    onCancel: () => void;
}

export function MergeConfirmDialog({details, onConfirm, onCancel}: Props) {
    const {source, sourceRemote, target} = details;
    return (
        <div className="modal-overlay">
            <div className="modal merge-confirm-dialog" onClick={(e) => e.stopPropagation()}>
                <h3>合并分支</h3>
                <p className="merge-flow">
                    <span className={`merge-source ${sourceRemote ? 'remote' : 'local'}`}>
                        {source}
                        {sourceRemote && <span className="merge-source-tag">远程</span>}
                    </span>
                    <span className="merge-arrow" aria-hidden>
                        → 将被合并到 →
                    </span>
                    <span className="merge-target">
                        {target}
                        <span className="merge-source-tag">当前</span>
                    </span>
                </p>
                <p className="merge-explain">
                    Git 会在 <code>{target}</code> 上执行 <code>git merge {source}</code>。
                    如果两边的改动有冲突，合并会停在冲突状态，工具栏会出现"中止合并"按钮供你放弃这次合并。
                </p>
                <div className="modal-actions">
                    <button onClick={onCancel}>取消</button>
                    <button className="primary-btn" onClick={onConfirm}>
                        确认合并
                    </button>
                </div>
            </div>
        </div>
    );
}
