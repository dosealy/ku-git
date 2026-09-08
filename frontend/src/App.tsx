import {useEffect, useState} from 'react';
import './App.css';
import {CheckEnvironment, CheckUpdate, CurrentVersion, GetPlatformInfo, UpdateBaseURL, WatchRepo} from '../bindings/kugit/internal/service/reposervice';
import {Events} from '@wailsio/runtime';
import type * as service from '../bindings/kugit/internal/service/models';
import {AppShell} from './components/Shell/AppShell';
import {AuthPrompt} from './components/Shell/AuthPrompt';
import {ErrorBoundary} from './components/Shell/ErrorBoundary';
import {MenuBar} from './components/Shell/MenuBar';
import {Toolbar} from './components/Shell/Toolbar';
import {ToastHost} from './components/Shell/ToastHost';
import {OutputDrawer} from './components/Shell/OutputDrawer';
import {useActiveRepoStore} from './state/activeRepoStore';
import {AskProvider} from './state/askStore';
import {useThemeStore} from './state/themeStore';
import {useProgressStore, type ProgressEvent} from './state/progressStore';
import {useOutputStore} from './state/outputStore';
import {useLicenseStore} from './state/licenseStore';
import {useTelemetryStore} from './state/telemetryStore';
import {useUpdateNoticeStore} from './state/updateNoticeStore';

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
    return '已同步';
}

function repoStateLabel(state: string): string {
    switch (state) {
        case 'merging':
            return '⚠ 合并中';
        case 'rebasing':
            return '⚠ 变基中';
        case 'cherry_picking':
            return '⚠ Cherry-pick 中';
        default:
            return '';
    }
}

function StatusBar({gitVersion}: {gitVersion: string}) {
    const summary = useActiveRepoStore((s) => s.summary);
    const theme = useThemeStore((s) => s.theme);
    const toggleTheme = useThemeStore((s) => s.toggle);
    const active = useProgressStore((s) => s.active);
    const lastError = useProgressStore((s) => s.error);
    const lastOutput = useOutputStore((s) => s.entries[s.entries.length - 1]);
    const [outputOpen, setOutputOpen] = useState(false);
    const hasError = lastError !== null || (lastOutput && !lastOutput.ok);
    const hasUpdate = useUpdateNoticeStore((s) => s.hasUpdate);
    const latestVersion = useUpdateNoticeStore((s) => s.latestVersion);

    // op ids are English verbs chosen by the backend; show the localized
    // noun in the status bar so an idle glance reads naturally.
    const opNames: Record<string, string> = {fetch: '获取', pull: '拉取', push: '推送', clone: '克隆', submodule: '子模块'};
    const opName = (op: string) => opNames[op] ?? op;

    const opLabel = active
        ? active.phase
            ? `${opName(active.op)} · ${active.phase}`
            : opName(active.op)
        : lastError
        ? `失败：${opName(lastError.op)}`
        : lastOutput
        ? lastOutput.ok
            ? `已完成：${opName(lastOutput.op)}`
            : `失败：${opName(lastOutput.op)}`
        : '空闲';
    const opDetail = active
        ? active.percent >= 0
            ? `${active.percent}%`
            : '进行中…'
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

    return (
        <div className="status-bar">
            <div className="sb-left">
                {summary ? (
                    <>
                        <span className="sb-badge">🌿 {summary.branch || '(未知分支)'}</span>
                        <span>{summary.upstream ? aheadBehindLabel(summary) : '未设置追踪'}</span>
                        {summary.repoState && (
                            <span className="sb-warning" title="仓库当前处于中间状态，部分操作可能会被 git 拒绝">
                                {repoStateLabel(summary.repoState)}
                            </span>
                        )}
                    </>
                ) : (
                    <span>未选择仓库</span>
                )}
                <span className={`sb-op ${opClass}`} title={opDetail}>
                    <span className="sb-op-dot" />
                    <span className="sb-op-label">{opLabel}</span>
                    {opDetail && <span className="sb-op-detail">· {opDetail}</span>}
                </span>
            </div>
            <div className="sb-right">
                {hasUpdate && (
                    <span
                        className="sb-update-badge"
                        title={`有可用更新 v${latestVersion}，点击关于菜单查看详情`}
                    >
                        🆕 v{latestVersion}
                    </span>
                )}
                <button
                    className={`sb-output-btn ${hasError ? 'has-error' : ''}`}
                    onClick={() => setOutputOpen((v) => !v)}
                    title="打开/关闭输出面板"
                >
                    输出{hasError ? ' · 错误' : ''}
                </button>
                <button className="theme-toggle" onClick={toggleTheme} title="切换主题">
                    {theme === 'dark' ? '🌙' : '☀️'}
                </button>
                <span>{gitVersion}</span>
            </div>
            {outputOpen && <OutputDrawer onClose={() => setOutputOpen(false)} />}
        </div>
    );
}

function App() {
    const [env, setEnv] = useState<EnvState>({status: 'checking'});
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
                info: {gitFound: false, gitVersion: '', error: '环境检测超时（10s 内无响应），请重试。'},
            });
        }, 10000);
        CheckEnvironment().then((info) => {
            window.clearTimeout(timeout);
            setEnv(info.gitFound ? {status: 'ready', info} : {status: 'missing', info});
        });
        return () => window.clearTimeout(timeout);
    }, []);

    // 启动时加载功能开关（当前为预览模式，全部可用）
    useEffect(() => {
        useLicenseStore.getState().load();
    }, []);

    // 启动时启动心跳：随机 instance_id + 60s 间隔 POST /heartbeat，
    // 失败永远吞掉——绝不影响 UI。
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [baseURL, version, platform] = await Promise.all([
                    UpdateBaseURL(),
                    CurrentVersion(),
                    GetPlatformInfo(),
                ]);
                if (cancelled) return;
                useTelemetryStore.getState().start(baseURL, version, platform.os, platform.arch);
            } catch {
                // 静默：环境检测失败时心跳毫无意义
            }
        })();
        return () => {
            cancelled = true;
            useTelemetryStore.getState().stop();
        };
    }, []);

    // 启动时静默检查更新，结果写到状态栏角标。
    useEffect(() => {
        // 仅在不是 dev build 时检查；dev build 与"发布版"版本号不可比。
        CurrentVersion().then((v) => {
            if (!v || v === 'dev') return;
            CheckUpdate()
                .then((res) => {
                    if (res && res.hasUpdate && res.info) {
                        useUpdateNoticeStore.getState().setAvailable(res.info.version);
                    } else {
                        useUpdateNoticeStore.getState().clear();
                    }
                })
                .catch(() => {
                    // 网络问题不要打扰用户
                });
        });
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
                <p>正在检测 git 环境…</p>
            </div>
        );
    }

    if (env.status === 'missing') {
        return (
            <div id="App" className="centered error-screen">
                <h1>未检测到 git</h1>
                <p>KuGit 需要系统安装 git 并加入 PATH 才能运行。</p>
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
                    重试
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
                </div>
            </AskProvider>
        </ErrorBoundary>
    );
}

export default App;
