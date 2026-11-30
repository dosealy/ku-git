import type {Hunk} from '../../../bindings/kugit/internal/gitmodel/models';

function lines(start: number, count: number) {
    if (!count) return '∅';
    return count === 1 ? String(start) : `${start}–${start + count - 1}`;
}

export function HunkButton({hunk, index, action}: {
    hunk: Hunk;
    index: number;
    action: {label:string; busy:boolean; apply:(index:number)=>void};
}) {
    const scope = `−${lines(hunk.oldStart,hunk.oldLines)}  +${lines(hunk.newStart,hunk.newLines)}`;
    return <button className="hunk-apply" title={`${action.label} (${scope})`}
        disabled={action.busy} onClick={() => action.apply(index)}>
        <span className="hunk-scope">{scope}</span> {action.label}
    </button>;
}
