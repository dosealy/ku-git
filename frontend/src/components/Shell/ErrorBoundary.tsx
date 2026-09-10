import {Component, type ErrorInfo, type ReactNode} from 'react';
import i18n from '../../i18n';

// 顶层错误边界：React 18 中组件渲染抛错会卸载整棵树（WebView 表现为
// 白屏，无任何提示）。此前“点输出面板偶发白屏”就是 undefined.length
// 一类错误直接炸掉了整个 UI。边界把崩溃收敛为可读的错误页 + 重载
// 按钮（wails 的 WebView 里 window.location.reload() 即恢复整个前端）。
// 类组件是 React 官方唯一支持 Error Boundary 的写法（hook 无对应能力）。
interface Props {
    children: ReactNode;
}

interface State {
    error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
    state: State = {error: null};

    static getDerivedStateFromError(error: Error): State {
        return {error};
    }

    componentDidCatch(error: Error, info: ErrorInfo) {
        // 打到 console 保留完整组件栈，方便 wails devtools 排查。
        console.error('UI crashed:', error, info.componentStack);
    }

    render() {
        if (!this.state.error) return this.props.children;
        return (
            <div id="App" className="centered error-screen">
                <h1>{i18n.t('error.title')}</h1>
                <pre className="detail">{String(this.state.error)}</pre>
                <button
                    className="primary-btn"
                    style={{marginTop: '0.8rem'}}
                    onClick={() => window.location.reload()}
                >
                    {i18n.t('error.reload')}
                </button>
            </div>
        );
    }
}
