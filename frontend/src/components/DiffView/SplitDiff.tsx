import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import {editor, languages} from 'monaco-editor/editor';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import 'monaco-editor/features/diffEditor/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/codicon/register';
import 'monaco-editor/languages/definitions/yaml/register';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/javascript/register';
import 'monaco-editor/languages/definitions/typescript/register';
import 'monaco-editor/languages/definitions/go/register';
import 'monaco-editor/languages/definitions/python/register';
import 'monaco-editor/languages/definitions/css/register';
import 'monaco-editor/languages/definitions/html/register';
import 'monaco-editor/languages/definitions/xml/register';
import {FullDiffTexts} from '../../../bindings/kugit/internal/service/reposervice';
import type {FileDiff} from '../../../bindings/kugit/internal/gitmodel/models';
import {formatError} from '../../i18n/formatError';
import {useThemeStore} from '../../state/themeStore';
import {ChangeConnectors} from './ChangeConnectors';
import {HunkFrames} from './HunkFrames';
import {ArrowDownIcon, ArrowUpIcon} from '../Shell/Icons';
import './splitDiff.css';

self.MonacoEnvironment = {getWorker: () => new EditorWorker()};

export interface SplitSource {
    repo: string;
    mode: string;
    a?: string;
    b?: string;
}
interface Props {
    renderHeader:(tools:ReactNode)=>ReactNode;
    sideBySide: boolean;
    source: SplitSource;
    diff: FileDiff;
    action?: {label:string; busy:boolean; apply:(index:number)=>void};
}

export default function SplitDiff({source:{repo,mode,a='',b=''},diff,action,sideBySide,renderHeader}: Props) {
    const {t} = useTranslation();
    const host = useRef<HTMLDivElement>(null);
    const view = useRef<editor.IStandaloneDiffEditor | null>(null);
    const [fold,setFold] = useState(false);
    const [trim,setTrim] = useState(false);
    const [count,setCount] = useState(0);
    const framing = !!action;
    const [status,setStatus] = useState<string | null>('common.loading');
    const path = diff.path;
    const theme = useThemeStore(state => state.theme);
    useEffect(() => {
        editor.setTheme(theme === 'dark' ? 'vs-dark' : 'vs');
    }, [theme]);
    useEffect(() => {
        let active = true;
        let cleanup = () => {};
        setStatus('common.loading');
        setCount(0);
        FullDiffTexts(repo,path,mode,a,b).then(({original,modified}) => {
            if (!active) return;
            const language = languages.getLanguages().find(l => l.extensions?.includes('.' + path.split('.').pop()?.toLowerCase()))?.id;
            const left = editor.createModel(original,language ?? 'plaintext');
            const right = editor.createModel(modified,language ?? 'plaintext');
            const instance = editor.createDiffEditor(host.current!, {
                readOnly:true, originalEditable:false, automaticLayout:true, renderSideBySide:true,
                useInlineViewWhenSpaceIsLimited:false, enableSplitViewResizing:false,
                ignoreTrimWhitespace:false, renderSideBySideInlineBreakpoint:0,
                wordWrap:'off', diffWordWrap:'off', lineNumbers:'on',
                minimap:{enabled:false}, scrollBeyondLastLine:false, fontSize:13, lineHeight:21,
                renderOverviewRuler:true, renderMarginRevertIcon:false, renderGutterMenu:false, stickyScroll:{enabled:false},
                theme:useThemeStore.getState().theme === 'dark' ? 'vs-dark' : 'vs',
            });
            view.current = instance;
            instance.getModifiedEditor().updateOptions({glyphMargin:true});
            let first = true;
            const updated = instance.onDidUpdateDiff(() => {
                setCount(instance.getLineChanges()?.length ?? 0);
                if (first) { first=false; instance.revealFirstDiff(); }
            });
            const viewModel = instance.createViewModel({original:left, modified:right});
            instance.setModel(viewModel);
            setStatus(null);
            cleanup = () => {
                updated.dispose();
                view.current = null;
                instance.setModel(null);
                instance.dispose();
                viewModel.dispose();
                left.dispose();
                right.dispose();
            };
        }).catch(err => { if (active) setStatus(formatError(err)); });
        return () => { active=false; cleanup(); };
    }, [repo,path,mode,a,b,diff]);
    useEffect(() => {
        view.current?.updateOptions({renderSideBySide:sideBySide, ignoreTrimWhitespace:trim && !framing, hideUnchangedRegions:{enabled:fold && !framing,contextLineCount:3}});
    }, [sideBySide,fold,trim,framing,status]);
    const labels: Record<string,[string,string]> = {
        worktree:[t('split.index'),t('split.worktree')],new:[t('split.empty'),t('split.worktree')],
        index:['HEAD',t('split.index')],commit:[t('split.parent'),b.slice(0,8)],
        base:[t('split.base'),b.slice(0,8)],stash:[b.slice(0,8)+'^1',b.slice(0,8)],
        untracked:[t('split.empty'),b.slice(0,8)+'^3'],direct:[a.slice(0,8),b.slice(0,8)]
    };
    return <section className="split-viewer" aria-label={t('split.fullscreen')} onKeyDownCapture={e => {
            if (e.key==='F7') {e.preventDefault();e.stopPropagation();view.current?.goToDiff(e.shiftKey?'previous':'next');}
        }}>
        {renderHeader(<div className="split-tools">
            <div className="diff-icon-group">
                <button className="icon-btn" aria-label={t('split.previous')} aria-keyshortcuts="Shift+F7"
                    title={`${t('split.previous')} (Shift+F7)`} disabled={!count} onClick={() => view.current?.goToDiff('previous')}>
                    <ArrowUpIcon/>
                </button>
                <button className="icon-btn" aria-label={t('split.next')} aria-keyshortcuts="F7"
                    title={`${t('split.next')} (F7)`} disabled={!count} onClick={() => view.current?.goToDiff('next')}>
                    <ArrowDownIcon/>
                </button>
            </div>
            {status === null && <span>{t('split.count',{count})}</span>}
            <label title={framing ? t('review.fullHunk') : undefined}><input type="checkbox" disabled={framing} checked={fold && !framing} onChange={e=>setFold(e.target.checked)}/>{t('split.fold')}</label>
            <label title={framing ? t('review.fullHunk') : undefined}><input type="checkbox" disabled={framing} checked={trim && !framing} onChange={e=>setTrim(e.target.checked)}/>{t('split.trim')}</label>
        </div>)}
        <div className="split-labels">{sideBySide ? labels[mode].map((label,i)=><span key={i}>{label}</span>) : <span>{labels[mode].join(' → ')}</span>}</div>
        <div className="split-body"><div className="split-editor" ref={host}/>{sideBySide && status === null && view.current && <ChangeConnectors view={view.current}/>}
            {action && status === null && view.current &&
                <HunkFrames view={view.current} hunks={diff.hunks} sideBySide={sideBySide} action={action}/>}
            {status && <div className="split-status">{t(status,{defaultValue:status})}</div>}
        </div>
    </section>;
}
