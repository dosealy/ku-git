import {WindowSetDarkTheme, WindowSetLightTheme} from '../wailsjs/runtime/runtime';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'fastgit-theme';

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

// 原生标题栏跟随应用主题（Windows 的 DWM 深色标题栏）。Wails 运行时
// 注入完成前调用会抛错；应用挂载时 init 可能早于 bridge 就绪，失败后
// 延时重试一次即可覆盖两种时序。
function syncNativeTitleBar(theme: Theme) {
    const apply = (): boolean => {
        try {
            if (theme === 'dark') WindowSetDarkTheme();
            else WindowSetLightTheme();
            return true;
        } catch {
            return false;
        }
    };
    if (!apply()) setTimeout(apply, 800);
}

export function applyTheme(theme: Theme) {
    document.documentElement.setAttribute('data-theme', theme);
    syncNativeTitleBar(theme);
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
