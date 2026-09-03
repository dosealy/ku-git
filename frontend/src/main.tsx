import React from 'react'
import {createRoot} from 'react-dom/client'
import './style.css'
import App from './App'
import {applyTheme, resolveInitialTheme} from './theme'
import {initI18n} from './i18n'
import {I18nextProvider} from 'react-i18next'
import i18n from './i18n'

// 顺序很重要: 主题先 (避免首屏闪色) -> i18n 初始化 (避免首屏闪中/英文)
// initI18n 内部会读 localStorage, 必须同步执行, 否则 App 第一次 render
// 时 i18n.language 还是 undefined, 走不到任何翻译。
initI18n()

applyTheme(resolveInitialTheme())

const container = document.getElementById('root')
const root = createRoot(container!)

root.render(
    <React.StrictMode>
        <I18nextProvider i18n={i18n}>
            <App/>
        </I18nextProvider>
    </React.StrictMode>
)
