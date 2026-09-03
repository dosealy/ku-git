// LanguageSwitcher — inline pill switcher docked at the right end of the menu bar.
// Writes to localStorage via setLanguage() and i18n.changeLanguage
// fires a re-render across the whole app.

import {useTranslation} from 'react-i18next'
import {SUPPORTED_LANGUAGES, currentLanguage, setLanguage, type LanguageCode} from '../../i18n'

const LANG_LABELS: Record<LanguageCode, string> = {
    'zh-CN': '中文',
    'en-US': 'English',
}

export function LanguageSwitcher() {
    const {i18n} = useTranslation()
    const active = currentLanguage()

    const onPick = async (code: LanguageCode) => {
        if (code === active) return
        await setLanguage(code)
    }

    return (
        <div role="radiogroup" aria-label="Language" className="lang-switcher">
            {SUPPORTED_LANGUAGES.map((code) => (
                <button
                    key={code}
                    type="button"
                    role="radio"
                    aria-checked={code === active}
                    className={'lang-option' + (code === active ? ' active' : '')}
                    onClick={() => onPick(code)}
                >
                    {LANG_LABELS[code]}
                </button>
            ))}
        </div>
    )
}
