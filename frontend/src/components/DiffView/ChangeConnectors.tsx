import {useLayoutEffect, useState} from 'react';
import type {editor} from 'monaco-editor/editor';

interface Ribbon {
    key: number;
    kind: 'added' | 'deleted' | 'changed';
    path: string;
}

function edges(pane: editor.ICodeEditor, start: number, end: number) {
    const scroll = pane.getScrollTop();
    if (end === 0) {
        // An empty range starts immediately after the preceding real line.
        const point = (start === 0 ? 0 : pane.getBottomForLineNumber(start)) - scroll;
        return [point, point];
    }
    return [pane.getTopForLineNumber(start) - scroll, pane.getBottomForLineNumber(end) - scroll];
}

export function ChangeConnectors({view}: {view: editor.IStandaloneDiffEditor}) {
    const [geometry,setGeometry] = useState({left:0, width:0, ribbons:[] as Ribbon[]});
    useLayoutEffect(() => {
        const leftPane = view.getOriginalEditor();
        const rightPane = view.getModifiedEditor();
        let frame = 0;
        const measure = () => {
            const layout = rightPane.getLayoutInfo();
            const left = rightPane.getContainerDomNode().getBoundingClientRect().left -
                view.getContainerDomNode().getBoundingClientRect().left + layout.glyphMarginLeft;
            const width = layout.glyphMarginWidth;
            const middle = width / 2;
            const ribbons: Ribbon[] = [];
            for (const [key, change] of (view.getLineChanges() ?? []).entries()) {
                const [a,b] = edges(leftPane,change.originalStartLineNumber,change.originalEndLineNumber);
                const [c,d] = edges(rightPane,change.modifiedStartLineNumber,change.modifiedEndLineNumber);
                if (Math.max(b,d) < 0 || Math.min(a,c) > layout.height) continue;
                const kind = change.originalEndLineNumber === 0 ? 'added' :
                    change.modifiedEndLineNumber === 0 ? 'deleted' : 'changed';
                ribbons.push({key, kind, path:`M0 ${a} C${middle} ${a} ${middle} ${c} ${width} ${c} V${d} C${middle} ${d} ${middle} ${b} 0 ${b} Z`});
            }
            setGeometry({left,width,ribbons});
        };
        const schedule = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(measure);
        };
        const listeners = [leftPane,rightPane].flatMap(pane => [
            pane.onDidScrollChange(schedule),pane.onDidLayoutChange(schedule),
            pane.onDidChangeViewZones(schedule),pane.onDidChangeHiddenAreas(schedule),
            pane.onDidContentSizeChange(schedule),
        ]);
        listeners.push(view.onDidUpdateDiff(schedule));
        schedule();
        return () => {
            listeners.forEach(listener => listener.dispose());
            cancelAnimationFrame(frame);
        };
    }, [view]);
    return <svg className="split-connectors" style={{left:geometry.left,width:geometry.width}} aria-hidden="true">
        {geometry.ribbons.map(ribbon => <path key={ribbon.key} className={ribbon.kind} d={ribbon.path}/>)}
    </svg>;
}
