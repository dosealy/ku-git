import {Fragment} from 'react';
import {useTranslation} from 'react-i18next';
import type * as gitmodel from '../../../bindings/kugit/internal/gitmodel/models';
import {useActiveRepoStore} from '../../state/activeRepoStore';
import {wordDiff, type WordToken} from './wordDiff';

interface Props {
    diff: gitmodel.FileDiff | null;
    loading: boolean;
    /** 嵌入模式（比较视图内）：去掉独立面板的滚动容器样式，由外层控制布局。 */
    embedded?: boolean;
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

export function DiffView({diff, loading, embedded}: Props) {
    const {t} = useTranslation();
    const selectedCommitFile = useActiveRepoStore((s) => s.selectedCommitFile);
    const atCommit = !!selectedCommitFile && !embedded;
    const cls = embedded ? 'diff-view-embedded' : 'diff-view';
    if (loading) return <div className={`${cls} empty`}>{t('common.loading')}</div>;
    if (!diff) return <div className={`${cls} empty`}>{embedded ? t('diff.empty.embedded') : t('diff.empty.selectFile')}</div>;
    if (diff.binary) return <div className={`${cls} empty`}>{t('diff.empty.binary')}</div>;
    // Backend may return `hunks: null` for untracked or large files where no
    // structured diff was produced. Treat that the same as an empty array.
    const hunks = diff.hunks ?? [];
    if (hunks.length === 0) {
        return (
            <div className={cls}>
                <div className="diff-banner">{t('diff.empty.noVisibleChanges')}</div>
            </div>
        );
    }

    return (
        <div className={cls}>
            {atCommit && (
                <div className="diff-banner" title={t('diff.banner.atCommitTitle')}>
                    {t('diff.banner.atCommitPrefix')} <code>{selectedCommitFile!.sha.slice(0, 7)}</code> {t('diff.banner.atCommitMiddle')} <code>{diff.path}</code> {t('diff.banner.atCommitSuffix')}
                </div>
            )}
            {hunks.map((hunk, hi) => (
                <div key={hi} className="hunk">
                    <div className="hunk-header">
                        @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@ {hunk.header}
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
        </div>
    );
}
