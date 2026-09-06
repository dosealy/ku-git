import {useEffect, useState} from 'react';
import {GetMergeToolConfig, SetMergeToolConfig} from '../../../bindings/kugit/internal/service/reposervice';
import type * as gitcli from '../../../bindings/kugit/internal/gitcli/models';
import {useActivityLogStore} from '../../state/activityLogStore';
import {toast} from '../../state/toastStore';

// 外部合并工具配置弹窗（工具菜单入口）。冲突文件右键菜单里的
// "外部合并工具"用的就是这里选的程序。选择写入 git 全局配置，
// 命令行里的 git mergetool 同样生效：
// - 自动检测（推荐）：清除 merge.tool，每次使用时按本机安装情况
//   临时注入，不写配置文件；
// - 具体工具：写 merge.tool + mergetool.<tool>.path；
// - 自定义：手填 git 认识的工具名（如 vimdiff），路径留空表示
//   工具已在 PATH 里。
export function MergeToolDialog({repoPath, onClose}: {repoPath: string; onClose: () => void}) {
    const log = useActivityLogStore((s) => s.log);
    const [info, setInfo] = useState<gitcli.MergeToolInfo | null>(null);
    const [choice, setChoice] = useState('auto');
    const [customTool, setCustomTool] = useState('');
    const [customPath, setCustomPath] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        GetMergeToolConfig(repoPath)
            .then((v) => {
                setInfo(v);
                const configured = v?.tool ?? '';
                const tools = v?.tools ?? [];
                if (configured && !tools.some((t) => t.tool === configured)) {
                    // 配置过的工具不在探测列表里（自定义路径或已卸载）：
                    // 预选自定义并回填现有值，用户能看到并调整。
                    setChoice('custom');
                    setCustomTool(configured);
                    setCustomPath(v?.path ?? '');
                } else if (configured) {
                    setChoice(configured);
                }
            })
            .catch((err) => setError(String(err)));
    }, [repoPath]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !saving) onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose, saving]);

    const save = async () => {
        if (!info || saving) return;
        setError(null);
        let tool = '';
        let path = '';
        if (choice === 'custom') {
            tool = customTool.trim();
            path = customPath.trim();
            if (!tool) {
                setError('请填写自定义工具名（git 支持的名字，如 vimdiff）');
                return;
            }
        } else if (choice !== 'auto') {
            tool = choice;
            path = info.tools?.find((t) => t.tool === choice)?.path ?? '';
        }
        setSaving(true);
        try {
            await SetMergeToolConfig(repoPath, tool, path);
            log(tool ? `外部合并工具已配置为 ${tool}` : '外部合并工具已恢复自动检测');
            toast.success(tool ? `已保存：外部合并工具设为 ${tool}` : '已保存：恢复自动检测');
            onClose();
        } catch (err) {
            setError(String(err));
        } finally {
            setSaving(false);
        }
    };

    const detectedLabels = (info?.tools ?? []).map((t) => t.label).join('、');

    return (
        <div className="modal-overlay">
            <div className="modal mt-modal" onClick={(e) => e.stopPropagation()}>
                <div className="modal-head">
                    <h3>外部合并工具</h3>
                    <button className="modal-close" title="关闭" onClick={() => !saving && onClose()}>
                        ×
                    </button>
                </div>
                <div className="modal-form">
                    <p className="mt-hint">
                        解决合并冲突时右键菜单「外部合并工具」使用的程序。
                        选择会写入 git 全局配置，命令行里的 git mergetool 同样生效。
                    </p>
                    {!info ? (
                        <div className="empty-hint">加载中…</div>
                    ) : (
                        <>
                            <label className="mt-option">
                                <input
                                    type="radio"
                                    checked={choice === 'auto'}
                                    onChange={() => setChoice('auto')}
                                    disabled={saving}
                                />
                                <div>
                                    <div className="mt-name">自动检测（推荐）</div>
                                    <div className="mt-desc">
                                        {detectedLabels
                                            ? `每次使用时在本机探测已安装的工具，当前探测到：${detectedLabels}`
                                            : '本机未探测到常见合并工具，建议安装 VS Code / WinMerge / KDiff3，或选择自定义'}
                                    </div>
                                </div>
                            </label>
                            {(info.tools ?? []).map((t) => (
                                <label key={t.tool} className="mt-option">
                                    <input
                                        type="radio"
                                        checked={choice === t.tool}
                                        onChange={() => setChoice(t.tool)}
                                        disabled={saving}
                                    />
                                    <div>
                                        <div className="mt-name">{t.label}</div>
                                        <div className="mt-desc" title={t.path}>
                                            {t.path}
                                        </div>
                                    </div>
                                </label>
                            ))}
                            <label className="mt-option">
                                <input
                                    type="radio"
                                    checked={choice === 'custom'}
                                    onChange={() => setChoice('custom')}
                                    disabled={saving}
                                />
                                <div>
                                    <div className="mt-name">自定义…</div>
                                    <div className="mt-desc">
                                        填 git 支持的工具名（如 vimdiff、araxis）；路径留空表示工具已在 PATH 里
                                    </div>
                                </div>
                            </label>
                            {choice === 'custom' && (
                                <div className="mt-custom">
                                    <input
                                        autoFocus
                                        value={customTool}
                                        onChange={(e) => setCustomTool(e.target.value)}
                                        placeholder="工具名，如 vimdiff"
                                        disabled={saving}
                                    />
                                    <input
                                        value={customPath}
                                        onChange={(e) => setCustomPath(e.target.value)}
                                        placeholder="可执行文件路径（可选）"
                                        disabled={saving}
                                    />
                                </div>
                            )}
                        </>
                    )}
                    {error && <pre className="detail">{error}</pre>}
                </div>
                <div className="modal-actions">
                    <button onClick={() => onClose()} disabled={saving}>
                        取消
                    </button>
                    <button className="primary-btn" onClick={() => void save()} disabled={saving || !info}>
                        保存
                    </button>
                </div>
            </div>
        </div>
    );
}
