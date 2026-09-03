// i18n is the frontend's internationalisation entry point.
//
// Lifecycle:
//   1. main.tsx imports { initI18n } and calls it before render() so the
//      first paint already has translations available.
//   2. App wraps the tree in <I18nextProvider> so any component can call
//      useTranslation() / t() without prop-drilling.
//   3. The language switcher in the settings panel calls
//      i18n.changeLanguage(code) which fires the languageChanged event;
//      every component re-renders because t() subscribes to that event.
//
// Why react-i18next: it has the smallest API surface of the React
// adapters and supports the {{placeholder}} interpolation syntax the
// locale files use. The catalog is JSON (loaded statically) so bundle
// splitting is unnecessary at the current size — we'll switch to
// backend loading when the locales grow past ~50 KB each.

import i18n from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import {initReactI18next} from 'react-i18next'

import zhCN from './locales/zh-CN.json'
import enUS from './locales/en-US.json'
import {gitErrorZh, gitErrorEn} from './locales/gitErrors'

export const SUPPORTED_LANGUAGES = ['zh-CN', 'en-US'] as const
export type LanguageCode = typeof SUPPORTED_LANGUAGES[number]
export const DEFAULT_LANGUAGE: LanguageCode = 'zh-CN'

// localStorage key persisted by the language switcher. Read by
// LanguageDetector and by the settings panel.
export const LANG_STORAGE_KEY = 'fast-git.lang'

// initI18n is idempotent. main.tsx calls it before render; tests can
// also call it. If i18next is already initialised we reconfigure
// (useful for the in-page switcher to also pre-load a brand-new
// locale on demand).
export function initI18n() {
    if (i18n.isInitialized) return i18n
    return i18n
        .use(LanguageDetector)
        .use(initReactI18next)
        .init({
            // Order matters: the detector picks the first match from
            // supportedLngs. localStorage takes precedence over
            // navigator.language so a user's manual choice wins.
            detection: {
                order: ['localStorage', 'navigator'],
                lookupLocalStorage: LANG_STORAGE_KEY,
                caches: ['localStorage'],
            },
            fallbackLng: DEFAULT_LANGUAGE,
            supportedLngs: [...SUPPORTED_LANGUAGES],
            // Disable suspense — we ship the locales statically so
            // they're available synchronously, and a Suspense fallback
            // would flash untranslated UI on first paint.
            react: {useSuspense: false},
            interpolation: {escapeValue: false},
            // gitErrors are flat maps with dotted keys (e.g.
            // "git.error.generic"). i18next resolves flat dotted keys
            // inside a namespace (ignoreJSONStructure defaults to
            // true), so we merge them into the default "translation"
            // namespace rather than a separate "git" namespace —
            // formatError.ts then looks them up without a prefix.
            resources: {
                'zh-CN': {
                    translation: {...zhCN, ...gitErrorZh},
                },
                'en-US': {
                    translation: {...enUS, ...gitErrorEn},
                },
            },
        })
}

// setLanguage is the one canonical entry point for switching. It
// writes localStorage so the choice survives a reload and is
// picked up by the detector next time the app starts.
export async function setLanguage(code: LanguageCode): Promise<void> {
    localStorage.setItem(LANG_STORAGE_KEY, code)
    await i18n.changeLanguage(code)
}

// currentLanguage returns the active language code, falling back to
// DEFAULT_LANGUAGE if i18next hasn't picked one yet (e.g. during
// first-render). Use this in components that need the raw code
// (e.g. for the language switcher's "active" highlight).
export function currentLanguage(): LanguageCode {
    const code = (i18n.language || DEFAULT_LANGUAGE) as LanguageCode
    return (SUPPORTED_LANGUAGES as readonly string[]).includes(code) ? code : DEFAULT_LANGUAGE
}

export default i18n
