import {SetDarkTitleBar} from '../bindings/kugit/app';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'kugit-theme';

function systemPrefersDark(): boolean {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function getStoredTheme(): Theme | null {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
}

export function resolveInitialTheme(): Theme {
    return getStoredTheme() ?? (systemPrefersDark() ? 'dark' : 'light');
}

// color-scheme 让 Chromium 用对应模式渲染滚动条、表单控件等原生外观。
// Wails v3 没有 WindowSetDarkTheme/WindowSetLightTheme 运行时 API，
// 原生标题栏通过 App 服务的 DWM 调用（SetDarkTitleBar）同步。
export function applyTheme(theme: Theme) {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme;
    SetDarkTitleBar(theme === 'dark').catch(() => {});
}

export function setTheme(theme: Theme) {
    localStorage.setItem(STORAGE_KEY, theme);
    applyTheme(theme);
}

export function watchSystemTheme(onChange: (theme: Theme) => void) {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
        if (getStoredTheme() === null) {
            onChange(e.matches ? 'dark' : 'light');
        }
    };
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
}
