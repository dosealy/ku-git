import {useLayoutEffect, useState} from 'react';
import {editor} from 'monaco-editor/editor';
import {HunkButton} from './HunkButton';
import type {Hunk} from '../../../bindings/kugit/internal/gitmodel/models';

interface Frame {
    index: number;
    top: number;
    height: number;
}

function bounds(pane: editor.ICodeEditor, start: number, count: number) {
    // Space between surrounding unchanged lines includes Monaco's alignment
    // padding and the deleted-line view zones in unified mode.
    const before = count ? start - 1 : start;
    const after = before + count + 1;
    const lineHeight = pane.getOption(editor.EditorOption.lineHeight);
    const total = pane.getModel()?.getLineCount() ?? 0;
    const top = before > 0 ? pane.getTopForLineNumber(before) + lineHeight : 0;
    const bottom = after <= total ? pane.getTopForLineNumber(after) :
        pane.getTopForLineNumber(Math.max(1,total)) + lineHeight;
    return [top - pane.getScrollTop(), bottom - pane.getScrollTop()];
}

export function HunkFrames({view, hunks, sideBySide, action}: {
    view: editor.IStandaloneDiffEditor;
    hunks: Hunk[];
    sideBySide: boolean;
    action: {label:string; busy:boolean; apply:(index:number)=>void};
}) {
    const [frames,setFrames] = useState<Frame[]>([]);
    useLayoutEffect(() => {
        const left = view.getOriginalEditor();
        const right = view.getModifiedEditor();
        let ticket = 0;
        const measure = () => {
            const height = right.getLayoutInfo().height;
            const visible: Frame[] = [];
            for (const [index,hunk] of hunks.entries()) {
                const [rt,rb] = bounds(right,hunk.newStart,hunk.newLines);
                const [lt,lb] = sideBySide ? bounds(left,hunk.oldStart,hunk.oldLines) : [rt,rb];
                const top = Math.min(lt,rt);
                const bottom = Math.max(lb,rb);
                if (bottom > 0 && top < height && bottom > top) visible.push({index,top,height:bottom-top});
            }
            setFrames(visible);
        };
        const schedule = () => {
            cancelAnimationFrame(ticket);
            ticket = requestAnimationFrame(measure);
        };
        const listeners = [left,right].flatMap(pane => [
            pane.onDidScrollChange(schedule),pane.onDidLayoutChange(schedule),
            pane.onDidChangeViewZones(schedule),pane.onDidChangeHiddenAreas(schedule),
            pane.onDidContentSizeChange(schedule),
        ]);
        listeners.push(view.onDidUpdateDiff(schedule));
        schedule();
        return () => {
            listeners.forEach(listener => listener.dispose());
            cancelAnimationFrame(ticket);
        };
    }, [view,hunks,sideBySide]);
    return <div className="hunk-frame-layer">
        {frames.map(({index,top,height}) => <div key={index} className="editor-hunk-frame" style={{top,height}}>
            <HunkButton hunk={hunks[index]} index={index} action={action}/>
        </div>)}
    </div>;
}
