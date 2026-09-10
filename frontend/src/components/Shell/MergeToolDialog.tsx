import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';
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
    const {t} = useTranslation();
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
                setError(t('mergetool.customNameRequired'));
                return;
            }
        } else if (choice !== 'auto') {
            tool = choice;
            path = info.tools?.find((t) => t.tool === choice)?.path ?? '';
        }
        setSaving(true);
        try {
            await SetMergeToolConfig(repoPath, tool, path);
            log(tool ? t('mergetool.configuredLog', {tool}) : t('mergetool.autoRestoredLog'));
            toast.success(tool ? t('mergetool.savedCustom', {tool}) : t('mergetool.savedAuto'));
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
                    <h3>{t('mergetool.title')}</h3>
                    <button className="modal-close" title={t('common.close')} onClick={() => !saving && onClose()}>
                        ×
                    </button>
                </div>
                <div className="modal-form">
                    <p className="mt-hint">
                        {t('mergetool.hint')}
                    </p>
                    {!info ? (
                        <div className="empty-hint">{t('common.loading')}</div>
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
                                    <div className="mt-name">{t('mergetool.autoDetect')}</div>
                                    <div className="mt-desc">
                                        {detectedLabels
                                            ? t('mergetool.autoDetectDesc', {tools: detectedLabels})
                                            : t('mergetool.autoDetectNone')}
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
                                    <div className="mt-name">{t('mergetool.custom')}</div>
                                    <div className="mt-desc">
                                        {t('mergetool.customDesc')}
                                    </div>
                                </div>
                            </label>
                            {choice === 'custom' && (
                                <div className="mt-custom">
                                    <input
                                        autoFocus
                                        value={customTool}
                                        onChange={(e) => setCustomTool(e.target.value)}
                                        placeholder={t('mergetool.namePlaceholder')}
                                        disabled={saving}
                                    />
                                    <input
                                        value={customPath}
                                        onChange={(e) => setCustomPath(e.target.value)}
                                        placeholder={t('mergetool.pathPlaceholder')}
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
                        {t('common.cancel')}
                    </button>
                    <button className="primary-btn" onClick={() => void save()} disabled={saving || !info}>
                        {t('common.save')}
                    </button>
                </div>
            </div>
        </div>
    );
}
