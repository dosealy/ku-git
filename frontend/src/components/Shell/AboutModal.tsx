import {useLicenseStore} from '../../state/licenseStore';
import {UpdatePanel} from './UpdatePanel';

export function AboutModal({gitVersion, onClose}: {gitVersion: string; onClose: () => void}) {
    const tier = useLicenseStore((s) => s.tier);
    const enforce = useLicenseStore((s) => s.enforce);
    const tierLabel = enforce
        ? tier === 'pro' ? '专业版' : '社区版'
        : '社区版（预览模式 — 全功能可用）';
    return (
        <div className="modal-overlay">
            <div className="modal modal-about" onClick={(e) => e.stopPropagation()}>
                <h3>关于 fast-git</h3>
                <p>一个类似 SmartGit 的 Git 图形化客户端。</p>
                <p>基于 Wails v2 + React + flexlayout-react 构建。</p>
                <p>{gitVersion}</p>
                <p style={{marginTop: '0.5em', opacity: 0.7}}>{tierLabel}</p>
                <hr className="modal-divider" />
                <UpdatePanel />
                <button onClick={onClose}>关闭</button>
            </div>
        </div>
    );
}
