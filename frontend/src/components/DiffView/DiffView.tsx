import type {SplitSource} from './SplitDiff';
import {createContext, Fragment, lazy, Suspense, useContext, useState, type ReactNode} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {UnifiedDiffIcon, SplitDiffIcon} from '../Shell/Icons';
import {HunkButton} from './HunkButton';
import {wordDiff, type WordToken} from './wordDiff';

const SplitDiff = lazy(() => import('./SplitDiff'));

export const DiffFullscreenContext = createContext(false);

interface Props {
    source?: SplitSource;
    sourceControls?: ReactNode;
    path?: string;
    error?: string;
    diff: gitmodel.FileDiff | null;
    loading: boolean;
    /** 嵌入模式（比较视图内）：去掉独立面板的滚动容器样式，由外层控制布局。 */
    embedded?: boolean;
    action?: {label:string; busy:boolean; apply:(index:number)=>void};
}

// 一个 diff 行：要么是普通行，要么是带词级高亮 token 的行。
interface RenderLine {
    type: string;
    oldLineNo?: number;
    newLineNo?: number;
    content: string;
    tokens?: WordToken[]; // 有值时按词渲染
}

// 把 hunk 的原始行转成渲染行：连续的 del 块紧跟连续的 add 块时，
// 按 GitHub 风格逐行配对做词级 diff，多出来的行保持整行高亮。
function buildRenderLines(lines: gitmodel.DiffLine[]): RenderLine[] {
    const out: RenderLine[] = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (line.type === 'del') {
            const dels: gitmodel.DiffLine[] = [];
            while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
            const adds: gitmodel.DiffLine[] = [];
            while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
            const pairs = Math.min(dels.length, adds.length);
            for (let k = 0; k < pairs; k++) {
                const {del, add} = wordDiff(dels[k].content, adds[k].content);
                out.push({...dels[k], tokens: del});
                out.push({...adds[k], tokens: add});
            }
            for (let k = pairs; k < dels.length; k++) out.push(dels[k]);
            for (let k = pairs; k < adds.length; k++) out.push(adds[k]);
            continue;
        }
        out.push(line);
        i++;
    }
    return out;
}

export function DiffView(props: Props) {
    const maximized = useContext(DiffFullscreenContext);
    const [blockMode, setBlockMode] = useState(false);
    return <DiffContent blockMode={blockMode} setBlockMode={setBlockMode} key={maximized ? 'expanded' : 'compact'} {...props} maximized={maximized}/>;
}

function DiffContent({diff, loading, embedded, action, source, sourceControls, path, error, maximized, blockMode, setBlockMode}: Props & {maximized:boolean; blockMode:boolean; setBlockMode:(enabled:boolean)=>void}) {
    const {t} = useTranslation();
    const [sideBySide, setSideBySide] = useState(true);
    const selectedCommitFile = useActiveRepoStore((s) => s.selectedCommitFile);
    const atCommit = !!selectedCommitFile && !embedded;
    const cls = embedded ? 'diff-view-embedded' : 'diff-view';
    const hunks = diff?.hunks ?? [];
    const showEditor = maximized && source && diff && !loading && !error && !diff.binary && (hunks.length > 0 || source.mode === 'new');
    const filename = path ?? diff?.path;
    const blockAction = blockMode ? action : undefined;
    const renderHeader = (tools?: ReactNode) => (sourceControls || showEditor) && <header className={tools ? "diff-file-bar with-navigation" : "diff-file-bar"}>
        <strong title={filename}>{filename}</strong>
        {tools}
        <div className="diff-file-actions">
            {action && <label className="diff-block-toggle">
                <input type="checkbox" checked={blockMode} onChange={e => setBlockMode(e.target.checked)}/>
                {t('review.blockMode')}
            </label>}
            {sourceControls}
            {showEditor && <div className="diff-icon-group" role="group" aria-label={t('split.mode')}>
                <button className="icon-btn" title={t('split.single')} aria-label={t('split.single')}
                    aria-pressed={!sideBySide} onClick={() => setSideBySide(false)}><UnifiedDiffIcon/></button>
                <button className="icon-btn" title={t('split.double')} aria-label={t('split.double')}
                    aria-pressed={sideBySide} onClick={() => setSideBySide(true)}><SplitDiffIcon/></button>
            </div>}
        </div>
    </header>;
    if (error) return <>{renderHeader()}<div className="diff-banner">{error}</div></>;
    if (loading || !diff || diff.binary) {
        const message = loading ? 'common.loading' : diff?.binary ? 'diff.empty.binary' :
            embedded ? 'diff.empty.embedded' : 'diff.empty.selectFile';
        return <>{renderHeader()}<div className={`${cls} empty`}>{t(message)}</div></>;
    }
    if (showEditor) return <Suspense fallback={<div className="diff-banner">{t('common.loading')}</div>}>
        <SplitDiff renderHeader={renderHeader} source={source} diff={diff} action={blockAction} sideBySide={sideBySide}/>
    </Suspense>;
    return (<>{renderHeader()}
        <div className={cls}>
            {!hunks.length && <div className="diff-banner">{t('diff.empty.noVisibleChanges')}</div>}
            {atCommit && (
                <div className="diff-banner" title={t('diff.banner.atCommitTitle')}>
                    {t('diff.banner.atCommitPrefix')} <code>{selectedCommitFile!.sha.slice(0, 7)}</code> {t('diff.banner.atCommitMiddle')} <code>{diff.path}</code> {t('diff.banner.atCommitSuffix')}
                </div>
            )}
            {hunks.map((hunk, hi) => (
                <div key={hi} className={blockAction ? "hunk hunk-framed" : "hunk"}>
                    <div className="hunk-header">
                        <span>@@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@ {hunk.header}</span>
                        {blockAction && <HunkButton hunk={hunk} index={hi} action={blockAction}/>}
                    </div>
                    {buildRenderLines(hunk.lines ?? []).map((line, li) => (
                        <div key={li} className={`diff-line diff-line-${line.type}`}>
                            <span className="line-no">{line.oldLineNo || ''}</span>
                            <span className="line-no">{line.newLineNo || ''}</span>
                            <span className="marker">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
                            <span className="content">
                                {line.tokens ? (
                                    line.tokens.map((t, ti) => (
                                        <Fragment key={ti}>
                                            {t.changed ? <span className="word-changed">{t.text}</span> : t.text}
                                        </Fragment>
                                    ))
                                ) : (
                                    line.content
                                )}
                            </span>
                        </div>
                    ))}
                </div>
            ))}
        </div></>
    );
}
