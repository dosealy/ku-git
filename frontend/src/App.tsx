import {useEffect, useState} from 'react';
import './App.css';
import {useTranslation} from 'react-i18next';
import i18n from './i18n';
import {CheckEnvironment, CurrentVersion, GetPlatformInfo, TelemetryDeviceID, UpdateBaseURL, WatchRepo} from '../bindings/kugit/internal/service/reposervice';
import {Events} from '@wailsio/runtime';
import type * as service from '../bindings/kugit/internal/service/models';
import {AppShell} from './components/Shell/AppShell';
import {AuthPrompt} from './components/Shell/AuthPrompt';
import {ErrorBoundary} from './components/Shell/ErrorBoundary';
import {MenuBar} from './components/Shell/MenuBar';
import {Toolbar} from './components/Shell/Toolbar';
import {ToastHost} from './components/Shell/ToastHost';
import {OutputDrawer} from './components/Shell/OutputDrawer';
import {UpdateModal} from './components/Shell/UpdateModal';
import {useActiveRepoStore} from './state/activeRepoStore';
import {AskProvider} from './state/askStore';
import {useThemeStore} from './state/themeStore';
import {useProgressStore, type ProgressEvent} from './state/progressStore';
import {useOutputStore} from './state/outputStore';
import {useTelemetryStore} from './state/telemetryStore';
import {useUpdateStore} from './state/updateStore';

type EnvState =
    | {status: 'checking'}
    | {status: 'ready'; info: service.EnvironmentInfo}
    | {status: 'missing'; info: service.EnvironmentInfo};

// 领先/落后与仓库树/分支面板同款（SmartGit 风格）：数字在箭头外侧--
// 领先 2 >，落后 < 1，分叉 2 > < 1。
function aheadBehindLabel(summary: service.RepoSummary): string {
    if (summary.ahead > 0 && summary.behind > 0) return `${summary.ahead} > < ${summary.behind}`;
    if (summary.ahead > 0) return `${summary.ahead} >`;
    if (summary.behind > 0) return `< ${summary.behind}`;
    return i18n.t('status.synced');
}

function repoStateLabel(state: string): string {
    switch (state) {
        case 'merging':
            return i18n.t('status.merging');
        case 'rebasing':
            return i18n.t('status.rebasing');
        case 'cherry_picking':
            return i18n.t('app.cherryPicking');
        default:
            return '';
    }
}

// 日间/夜间模式图标（Feather 风格线条 SVG，随 currentColor 着色，比 emoji 基线稳定）
function SunIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="5" />
            <line x1="12" y1="1" x2="12" y2="3" />
            <line x1="12" y1="21" x2="12" y2="23" />
            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
            <line x1="1" y1="12" x2="3" y2="12" />
            <line x1="21" y1="12" x2="23" y2="12" />
            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
        </svg>
    );
}

function MoonIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
    );
}

// 分支徽章图标（Feather 风格 git-branch 线条 SVG）
function GitBranchIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="6" y1="3" x2="6" y2="15" />
            <circle cx="18" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <path d="M18 9a9 9 0 0 1-9 9" />
        </svg>
    );
}

function StatusBar({gitVersion}: {gitVersion: string}) {
    const {t} = useTranslation();
    const summary = useActiveRepoStore((s) => s.summary);
    const theme = useThemeStore((s) => s.theme);
    const toggleTheme = useThemeStore((s) => s.toggle);
    const active = useProgressStore((s) => s.active);
    const lastError = useProgressStore((s) => s.error);
    const lastOutput = useOutputStore((s) => s.entries[s.entries.length - 1]);
    const [outputOpen, setOutputOpen] = useState(false);
    const hasError = lastError !== null || (lastOutput && !lastOutput.ok);
    const updateStatus = useUpdateStore((s) => s.status);
    const updateLatest = useUpdateStore((s) => s.latest);
    const openUpdateModal = useUpdateStore((s) => s.setModalOpen);

    // op ids are English verbs chosen by the backend; show the localized
    // noun in the status bar so an idle glance reads naturally.
    const opNames: Record<string, string> = {fetch: t('toolbar.fetchVerb'), pull: t('toolbar.pullVerb'), push: t('toolbar.pushVerb'), clone: t('clone.clone'), submodule: t('app.opSubmodule')};
    const opName = (op: string) => opNames[op] ?? op;

    const opLabel = active
        ? active.phase
            ? `${opName(active.op)} · ${active.phase}`
            : opName(active.op)
        : lastError
        ? t('app.opFailed', {op: opName(lastError.op)})
        : lastOutput
        ? lastOutput.ok
            ? t('app.opDone', {op: opName(lastOutput.op)})
            : t('app.opFailed', {op: opName(lastOutput.op)})
        : t('app.idle');
    const opDetail = active
        ? active.percent >= 0
            ? `${active.percent}%`
            : t('app.inProgress')
        : lastError
        ? lastError.message
        : lastOutput
        ? lastOutput.command
        : '';
    const opClass = active
        ? 'busy'
        : lastError || (lastOutput && !lastOutput.ok)
        ? 'error'
        : lastOutput
        ? 'ok'
        : '';

    // 角标三态：颜色即信息——蓝(呼吸)=有新版本，绿=已就绪可装，红=失败。
    // 无更新时不渲染（idle），点击打开更新弹框而不是跳设置页。
    const badgeTitle =
        updateStatus === 'ready'
            ? t('update.ready')
            : updateStatus === 'failed'
            ? t('update.badgeFailed')
            : updateStatus === 'downloading'
            ? t('update.downloading')
            : t('app.updateAvailableHint', {version: updateLatest});

    return (
        <div className="status-bar">
            <div className="sb-left">
                {summary ? (
                    <>
                        <span className="sb-badge">
                            <GitBranchIcon />
                            {summary.branch || t('app.unknownBranch')}
                        </span>
                        <span>{summary.upstream ? aheadBehindLabel(summary) : t('app.noUpstream')}</span>
                        {summary.repoState && (
                            <span className="sb-warning" title={t('app.repoStateHint')}>
                                {repoStateLabel(summary.repoState)}
                            </span>
                        )}
                    </>
                ) : (
                    <span>{t('app.noRepoSelected')}</span>
                )}
                <span className={`sb-op ${opClass}`} title={opDetail}>
                    <span className="sb-op-dot" />
                    <span className="sb-op-label">{opLabel}</span>
                    {opDetail && <span className="sb-op-detail">· {opDetail}</span>}
                </span>
            </div>
            <div className="sb-right">
                <button
                    className={`sb-output-btn ${hasError ? 'has-error' : ''}`}
                    onClick={() => setOutputOpen((v) => !v)}
                    title={t('app.toggleOutput')}
                >
                    {hasError ? t('app.outputError') : t('app.output')}
                </button>
                {updateStatus !== 'idle' && (
                    <span
                        className={`sb-update-badge ${
                            updateStatus === 'ready'
                                ? 'is-ready'
                                : updateStatus === 'failed'
                                ? 'is-failed'
                                : updateStatus === 'checked'
                                ? 'is-new pulse'
                                : 'is-new'
                        }`}
                        onClick={() => openUpdateModal(true)}
                        title={badgeTitle}
                    />
                )}
                <button className="theme-toggle" onClick={toggleTheme} title={t('menu.view.toggleTheme')}>
                    {theme === 'dark' ? <MoonIcon /> : <SunIcon />}
                </button>
                <span>{gitVersion}</span>
            </div>
            {outputOpen && <OutputDrawer onClose={() => setOutputOpen(false)} />}
        </div>
    );
}

function App() {
    const [env, setEnv] = useState<EnvState>({status: 'checking'});
    const {t} = useTranslation();
    const initTheme = useThemeStore((s) => s.init);
    const repoPath = useActiveRepoStore((s) => s.repoPath);
    const bumpRefresh = useActiveRepoStore((s) => s.bumpRefresh);

    useEffect(() => {
        // Bounded wait so a wedged Wails bridge (e.g. after a page reload
        // in the WebView2 host) shows a recoverable "超时" screen instead
        // of leaving the user stuck on "正在检测 git 环境…" forever.
        const timeout = window.setTimeout(() => {
            setEnv({
                status: 'missing',
                info: {gitFound: false, gitVersion: '', error: t('app.envCheckTimeout')},
            });
        }, 10000);
        CheckEnvironment().then((info) => {
            window.clearTimeout(timeout);
            setEnv(info.gitFound ? {status: 'ready', info} : {status: 'missing', info});
        });
        return () => window.clearTimeout(timeout);
    }, []);

    // 启动时启动心跳：随机 instance_id + 60s 间隔 POST /heartbeat，
    // 失败永远吞掉——绝不影响 UI。
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                let legacyID = '';
                try { legacyID = localStorage.getItem('kugit.instance-id') ?? ''; } catch { /* Storage may be unavailable. */ }
                const [baseURL, version, platform, deviceID] = await Promise.all([
                    UpdateBaseURL(),
                    CurrentVersion(),
                    GetPlatformInfo(),
                    TelemetryDeviceID(legacyID),
                ]);
                if (cancelled) return;
                useTelemetryStore.getState().start(baseURL, version, platform.os, platform.arch, deviceID);
            } catch {
                // 静默：环境检测失败时心跳毫无意义
            }
        })();
        return () => {
            cancelled = true;
            useTelemetryStore.getState().stop();
        };
    }, []);

    // 更新事件订阅 + 持久化状态还原：状态栏角标、更新弹框、关于页面板
    // 全部共用这一份权威状态，任何入口看到的内容和进度永远一致。
    useEffect(() => {
        return useUpdateStore.getState().init();
    }, []);

    // 启动后静默检查一次，之后每 6 小时轮询。
    // 检查失败是软失败：一律静默吞掉，绝不打扰用户。
    useEffect(() => {
        void useUpdateStore.getState().silentCheck();
        const id = window.setInterval(() => {
            void useUpdateStore.getState().silentCheck();
        }, 6 * 60 * 60 * 1000);
        return () => window.clearInterval(id);
    }, []);

    useEffect(initTheme, [initTheme]);

    // Chromium's page zoom is the *default action* of a ctrl+wheel (and
    // trackpad pinch) event: preventing it cancels the zoom. This is a
    // desktop app with a fixed-size UI, so zooming only produces blurry
    // re-rasterized text and broken layouts. passive: false is mandatory
    // - passive listeners are contractually barred from preventDefault.
    useEffect(() => {
        const onWheel = (e: WheelEvent) => {
            if (e.ctrlKey) e.preventDefault();
        };
        window.addEventListener('wheel', onWheel, {passive: false});
        return () => window.removeEventListener('wheel', onWheel);
    }, []);

    // Switch the backend's fsnotify watch to whichever repo is active, so
    // external `git` commands (or edits from another tool) refresh the UI.
    useEffect(() => {
        WatchRepo(repoPath ?? '').catch(() => {
            // best-effort: live refresh is a convenience, not core functionality
        });
    }, [repoPath]);

    useEffect(() => {
        // Use getState() rather than the hook value so the effect runs
        // exactly once for the lifetime of the app: zustand actions are
        // stable references, but selectors that return them are
        // re-evaluated on every store update. Depending on them here
        // would re-subscribe (off/on) on every store change, with a
        // brief window where events between Off and On are missed.
        return Events.On('repo:changed', (ev) => {
            const changedPath = ev.data as string;
            const s = useActiveRepoStore.getState();
            if (changedPath !== s.repoPath) return;
            // Echo suppression: every mutation we run ourselves (commit,
            // pull, checkout, ...) already calls bumpRefresh() explicitly
            // right after its RPC resolves, and the fsnotify watcher then
            // reports the same .git change ~400ms later (its debounce).
            // Without this guard each user action triggers *two* full
            // refresh storms (one explicit + one watcher echo), doubling
            // subprocess load per operation. Real external edits (IDE,
            // CLI git) have no recent manual bump and pass through.
            if (Date.now() - s.lastBumpAt < 800) return;
            s.bumpRefresh();
        });
    }, []);

    useEffect(() => {
        return Events.On('git:progress', (ev) => {
            useProgressStore.getState().update(ev.data as ProgressEvent);
        });
    }, []);

    useEffect(() => {
        // Each git invocation (anywhere in the app) arrives here, including
        // non-network commands. The store caps history at MAX_ENTRIES so
        // long sessions don't grow unbounded.
        return Events.On('git:output', (ev) => {
            useOutputStore.getState().append(ev.data);
        });
    }, []);

    // Chromium's default action for Ctrl+A is "select all text in the
    // document". That is wanted inside a real text field (dialog inputs,
    // commit message textarea), but with focus on body / a panel / a
    // button it paints a blue text-selection over the entire UI. So: let
    // the native behavior through only when the keydown targets a text
    // input, and cancel it otherwise. The file list's own Ctrl+A handler
    // (select-all rows) still runs: preventDefault cancels the *default
    // action* only, never the React handlers waiting on the same event.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'a' && e.key !== 'A') return;
            if (!(e.ctrlKey || e.metaKey)) return;
            const t = e.target as HTMLElement | null;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
            e.preventDefault();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, []);

    if (env.status === 'checking') {
        return (
            <div id="App" className="centered">
                <p>{t('app.envChecking')}</p>
            </div>
        );
    }

    if (env.status === 'missing') {
        return (
            <div id="App" className="centered error-screen">
                <h1>{t('app.gitNotFound')}</h1>
                <p>{t('app.gitRequired')}</p>
                <p className="hint">
                    Windows: <code>winget install Git.Git</code> &nbsp;|&nbsp;
                    macOS: <code>brew install git</code> &nbsp;|&nbsp;
                    Linux: <code>apt install git</code>
                </p>
                {env.info.error && <pre className="detail">{env.info.error}</pre>}
                <button
                    className="primary-btn"
                    onClick={() => setEnv({status: 'checking'})}
                    style={{marginTop: '0.8rem'}}
                >
                    {t('common.retry')}
                </button>
            </div>
        );
    }

    return (
        <ErrorBoundary>
            <AskProvider>
                <div id="App" className="app-root">
                    <MenuBar gitVersion={env.info.gitVersion} />
                    <Toolbar />
                    <AppShell />
                    <StatusBar gitVersion={env.info.gitVersion} />
                    <ToastHost />
                    <AuthPrompt />
                    <UpdateModal />
                </div>
            </AskProvider>
        </ErrorBoundary>
    );
}

export default App;
