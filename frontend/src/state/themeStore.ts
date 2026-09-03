import {create} from 'zustand';
import {applyTheme, resolveInitialTheme, setTheme as persistTheme, watchSystemTheme, type Theme} from '../theme';

interface ThemeState {
    theme: Theme;
    toggle: () => void;
    init: () => () => void;
}

export const useThemeStore = create<ThemeState>((set, get) => ({
    theme: resolveInitialTheme(),
    toggle: () => {
        const next: Theme = get().theme === 'dark' ? 'light' : 'dark';
        persistTheme(next);
        set({theme: next});
    },
    init: () => {
        applyTheme(get().theme);
        // 系统主题变化时除了更新 store，还要同步 DOM 属性和原生标题栏
        // （applyTheme 一并处理），否则页面停留在旧主题。
        return watchSystemTheme((t) => {
            applyTheme(t);
            set({theme: t});
        });
    },
}));
