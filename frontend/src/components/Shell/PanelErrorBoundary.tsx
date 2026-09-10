import {Component, type ReactNode} from 'react';
import i18n from '../../i18n';

interface Props {
    children: ReactNode;
    fallback?: ReactNode;
    label?: string;
}

interface State {
    err: Error | null;
}

/**
 * Lightweight ErrorBoundary used to wrap top-level panels inside flexlayout
 * tab slots. flexlayout swallows render errors and displays its own
 * "Error rendering component" string, which makes debugging painful. With
 * this boundary the real error / stack is shown instead, so we can tell
 * at a glance whether a problem comes from a hook, a missing prop, or a
 * malformed binding response.
 */
export class PanelErrorBoundary extends Component<Props, State> {
    state: State = {err: null};

    static getDerivedStateFromError(err: Error): State {
        return {err};
    }

    componentDidCatch(err: Error, info: {componentStack?: string}) {
        // Surface to the browser console too — handy when the panel is in a
        // small border tab and the on-screen message is hard to spot.
        // eslint-disable-next-line no-console
        console.error(`[${this.props.label ?? 'panel'}] render error`, err, info.componentStack);
    }

    render() {
        if (this.state.err) {
            if (this.props.fallback) return this.props.fallback;
            return (
                <div className="panel" style={{padding: '0.8rem'}}>
                    <div
                        style={{
                            color: 'var(--error, #c0392b)',
                            fontWeight: 600,
                            marginBottom: '0.4rem',
                        }}
                    >
                        {this.props.label ?? i18n.t('panelerror.fallbackLabel')} {i18n.t('panelerror.renderFailed')}
                    </div>
                    <pre
                        className="detail"
                        style={{whiteSpace: 'pre-wrap', fontSize: '0.75rem', opacity: 0.85}}
                    >
                        {String(this.state.err.stack || this.state.err.message || this.state.err)}
                    </pre>
                </div>
            );
        }
        return this.props.children;
    }
}
