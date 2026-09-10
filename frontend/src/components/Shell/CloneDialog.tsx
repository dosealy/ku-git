import {useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';
import {CloneRepository, ListCloneBranches, PickDirectory} from '../../../bindings/kugit/internal/service/reposervice';
import {useProgressStore} from '../../state/progressStore';
import {useActivityLogStore} from '../../state/activityLogStore';

// Local mirror of the backend's CloneBranchInfo (branches + which one
// HEAD points at). A local interface keeps the dialog independent of
// binding-regeneration order during builds.
interface CloneBranchInfo {
    branches: string[];
    defaultBranch: string;
}

// The wizard remembers the last destination parent dir: cloning is a
// repeated workflow and users almost always clone into the same root
// (e.g. D:\repos). Saved both when picked via the browse dialog and when
// a clone starts from a manually typed path.
const CLONE_DIR_KEY = 'fg:clone-parent-dir';

function loadLastCloneDir(): string {
    try {
        return localStorage.getItem(CLONE_DIR_KEY) ?? '';
    } catch {
        // localStorage can be unavailable in privacy modes; fall back to
        // an empty (unremembered) state, never a crash.
        return '';
    }
}

function saveLastCloneDir(dir: string): void {
    try {
        localStorage.setItem(CLONE_DIR_KEY, dir);
    } catch {
        // Same as above: remembering is best-effort.
    }
}

function deriveName(url: string): string {
    const t = url.trim().replace(/\/+$/, '');
    if (!t) return '';
    let name = t;
    const i = name.lastIndexOf('/');
    if (i >= 0) name = name.slice(i + 1);
    name = name.replace(/\.git$/, '');
    return name;
}

const STEPS = ['clone.stepUrl', 'clone.stepBranch', 'clone.stepDest'];

export function CloneDialog({onClose}: {onClose: () => void}) {
    const {t} = useTranslation();
    const [step, setStep] = useState(0);
    const [url, setUrl] = useState('');
    // Prefilled from the last clone's destination; updated on browse-pick
    // and when a clone starts (manual typing counts too).
    const [dir, setDir] = useState(loadLastCloneDir());
    // Final folder name: prefilled from the URL, freely editable. Empty
    // input = let git derive it from the URL (the hint shows the same
    // derivation, so the preview never lies).
    const [name, setName] = useState('');
    // "" = all branches; otherwise the chosen branch (cloned with
    // --branch X --single-branch).
    const [branch, setBranch] = useState('');
    const [branches, setBranches] = useState<string[]>([]);
    const [defaultBranch, setDefaultBranch] = useState('');
    const [branchFilter, setBranchFilter] = useState('');
    const [loadingBranches, setLoadingBranches] = useState(false);
    const [branchError, setBranchError] = useState<string | null>(null);
    const [recursive, setRecursive] = useState(false);
    const [shallow, setShallow] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [running, setRunning] = useState(false);

    const activeOp = useProgressStore((s) => s.active);
    const log = useActivityLogStore((s) => s.log);
    // Remembers the URL each fetch was issued for, so a slow response
    // after "back, edit URL, next" can't install branches from the old
    // URL into the new step.
    const fetchUrlRef = useRef('');

    const loadBranches = (u: string) => {
        fetchUrlRef.current = u;
        setLoadingBranches(true);
        setBranchError(null);
        setBranches([]);
        setDefaultBranch('');
        setBranchFilter('');
        setBranch('');
        ListCloneBranches(u)
            .then((info: CloneBranchInfo | null) => {
                if (fetchUrlRef.current !== u) return;
                setBranches(info?.branches ?? []);
                setDefaultBranch(info?.defaultBranch ?? '');
            })
            .catch((err) => {
                if (fetchUrlRef.current !== u) return;
                setBranchError(String(err));
            })
            .finally(() => {
                if (fetchUrlRef.current === u) setLoadingBranches(false);
            });
    };

    const nextFromStep1 = () => {
        const u = url.trim();
        if (!u) return;
        setStep(1);
        loadBranches(u);
    };

    const nextFromStep2 = () => setStep(2);

    const pickDir = async () => {
        try {
            const chosen = await PickDirectory(t('clone.pickParentDirTitle'));
            if (chosen) {
                setDir(chosen);
                saveLastCloneDir(chosen);
            }
        } catch (err) {
            setError(String(err));
        }
    };

    const start = async () => {
        if (!url.trim() || !dir || running) return;
        setRunning(true);
        setError(null);
        saveLastCloneDir(dir);
        try {
            const summary = await CloneRepository(
                url.trim(),
                dir,
                name.trim(),
                branch,
                shallow ? 1 : 0,
                recursive,
                '',
            );
            if (summary) log(t('clone.clonedLog', {name: summary.name}));
            onClose();
        } catch (err) {
            setError(String(err));
            log(t('log.opFailed', {op: t('clone.clone'), error: String(err)}));
        } finally {
            setRunning(false);
        }
    };

    const phase = running && activeOp?.op === 'clone' ? activeOp.phase : '';
    const percent = running && activeOp?.op === 'clone' ? activeOp.percent : -1;

    const shownBranches = branches.filter((b) =>
        branchFilter.trim() ? b.toLowerCase().includes(branchFilter.trim().toLowerCase()) : true,
    );
    const showFilter = branches.length > 12;

    return (
        // Deliberately no overlay-click-to-close: a stray click during a
        // running clone would silently dismiss the only progress view.
        // Closing is an explicit ✕ (disabled while running).
        <div className="modal-overlay">
            <div className="modal clone-wizard">
                <div className="modal-head">
                    <h3>{t('clone.title')}</h3>
                    <button
                        className="modal-close"
                        disabled={running}
                        title={running ? t('clone.closeWhileRunning') : t('common.close')}
                        onClick={onClose}
                    >
                        ×
                    </button>
                </div>

                <ol className="wizard-steps">
                    {STEPS.map((s, i) => (
                        <li key={s} className={i === step ? 'current' : i < step ? 'done' : ''}>
                            {i < step ? '✓ ' : ''}
                            {t(s)}
                        </li>
                    ))}
                </ol>

                {step === 0 && (
                    <div className="wizard-pane">
                        <label className="form-label">
                            {t('clone.url')}
                            <input
                                autoFocus
                                value={url}
                                onChange={(e) => setUrl(e.target.value)}
                                placeholder="https://github.com/user/repo.git"
                                onKeyDown={(e) => e.key === 'Enter' && nextFromStep1()}
                            />
                        </label>
                        <p className="form-hint">{t('clone.urlHint')}</p>
                    </div>
                )}

                {step === 1 && (
                    <div className="wizard-pane">
                        <p className="wizard-url" title={url}>{url}</p>
                        {loadingBranches && <p className="wizard-loading">{t('clone.loadingBranches')}</p>}
                        {branchError && !loadingBranches && (
                            <div className="wizard-error">
                                <pre className="detail">{branchError}</pre>
                                <div className="wizard-error-actions">
                                    <button onClick={() => loadBranches(url.trim())}>{t('common.retry')}</button>
                                    <button onClick={nextFromStep2}>{t('clone.skipAndCloneAll')}</button>
                                </div>
                            </div>
                        )}
                        {!loadingBranches && !branchError && (
                            <>
                                {showFilter && (
                                    <input
                                        className="wizard-filter"
                                        autoFocus
                                        value={branchFilter}
                                        onChange={(e) => setBranchFilter(e.target.value)}
                                        placeholder={t('clone.filterBranches', {count: branches.length})}
                                    />
                                )}
                                <ul className="branch-picker">
                                    <li
                                        className={branch === '' ? 'selected' : ''}
                                        onClick={() => setBranch('')}
                                    >
                                        <span className="branch-name">{t('clone.allBranches')}</span>
                                        <span className="branch-note">{t('clone.allBranchesNote')}</span>
                                    </li>
                                    {shownBranches.map((b) => (
                                        <li
                                            key={b}
                                            className={branch === b ? 'selected' : ''}
                                            onClick={() => setBranch(b)}
                                        >
                                            <span className="branch-name">{b}</span>
                                            {b === defaultBranch && <span className="branch-note">{t('clone.default')}</span>}
                                        </li>
                                    ))}
                                    {branches.length === 0 && (
                                        <li className="branch-empty">{t('clone.noRemoteBranches')}</li>
                                    )}
                                </ul>
                                {branch && (
                                    <p className="form-hint">
                                        {t('clone.singleBranchHint', {branch})}
                                    </p>
                                )}
                            </>
                        )}
                    </div>
                )}

                {step === 2 && (
                    <div className="wizard-pane">
                        <label className="form-label">
                            {t('clone.parentDir')}
                            <div className="modal-row">
                                <input
                                    autoFocus
                                    value={dir}
                                    disabled={running}
                                    onChange={(e) => setDir(e.target.value)}
                                    placeholder="D:\repos"
                                />
                                <button disabled={running} onClick={() => void pickDir()}>
                                    {t('clone.browse')}
                                </button>
                            </div>
                        </label>
                        <label className="form-label">
                            {t('clone.folderName')}
                            <input
                                value={name}
                                disabled={running}
                                onChange={(e) => setName(e.target.value)}
                                placeholder={deriveName(url) || t('clone.autoName')}
                            />
                        </label>
                        <p className="form-hint">
                            {t('clone.destPreview', {dir: dir ? `${dir}\\` : '…', name: name.trim() || deriveName(url) || t('clone.autoNameFallback')})}
                        </p>

                        <label className="form-check">
                            <input
                                type="checkbox"
                                checked={recursive}
                                disabled={running}
                                onChange={(e) => setRecursive(e.target.checked)}
                            />
                            {t('clone.recursive')}
                        </label>
                        <label className="form-check">
                            <input
                                type="checkbox"
                                checked={shallow}
                                disabled={running}
                                onChange={(e) => setShallow(e.target.checked)}
                            />
                            {t('clone.shallow')}
                        </label>

                        {phase && (
                            <div className="clone-progress">
                                {percent >= 0 ? `${phase} ${percent}%` : phase}
                            </div>
                        )}
                        {error && <pre className="detail">{error}</pre>}
                    </div>
                )}

                <div className="modal-actions">
                    {step > 0 && !running && (
                        <button onClick={() => setStep(step - 1)}>{t('clone.prev')}</button>
                    )}
                    <div className="modal-actions-spacer" />
                    {step < 2 && (
                        <button
                            className="primary-btn"
                            disabled={step === 0 ? !url.trim() : loadingBranches}
                            onClick={step === 0 ? nextFromStep1 : nextFromStep2}
                        >
                            {t('clone.next')}
                        </button>
                    )}
                    {step === 2 && (
                        <>
                            <button disabled={running} onClick={onClose}>{t('common.cancel')}</button>
                            <button
                                className="primary-btn"
                                disabled={running || !url.trim() || !dir}
                                onClick={() => void start()}
                            >
                                {running ? t('clone.inProgress') : t('clone.clone')}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
