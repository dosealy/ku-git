import type {CSSProperties} from 'react';

// Hand-drawn SVG icon set for the toolbar. Kept to 16x16 viewBox so the
// whole bar can size them with one font-size knob. All strokes use
// currentColor so the same icon picks up theme colors automatically.
// Naming follows what each button *does*, not the file it lives in.

interface IconProps {
    size?: number;
    className?: string;
    style?: CSSProperties;
}

function svgProps(p: IconProps) {
    const {size = 16, className, style} = p;
    return {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round' as const,
        strokeLinejoin: 'round' as const,
        className,
        style,
        'aria-hidden': true,
    };
}

export const FolderPlusIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M1.5 4.5a1 1 0 0 1 1-1h3l1.2 1.2H13.5a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1V4.5z" />
        <path d="M8 7.5v3.5" />
        <path d="M6.25 9.25h3.5" />
    </svg>
);

export const RefreshIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M2.5 8a5.5 5.5 0 0 1 9.39-3.89" />
        <path d="M13.5 8a5.5 5.5 0 0 1-9.39 3.89" />
        <path d="M12 2.5v2.4H9.6" />
        <path d="M4 13.5v-2.4H6.4" />
    </svg>
);

export const ArrowDownIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M8 2v11" />
        <path d="M4 9.5L8 13.5L12 9.5" />
    </svg>
);

export const ArrowUpIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M8 14V3" />
        <path d="M4 6.5L8 2.5L12 6.5" />
    </svg>
);

export const FetchIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M2 8c2 0 2-2.5 4-2.5S8 8 10 8s2-2.5 4-2.5" />
        <path d="M2 11.5c2 0 2-2 4-2s2 2 4 2 2-2 4-2" />
        <path d="M2 5c2 0 2-2 4-2s2 2 4 2 2-2 4-2" />
    </svg>
);

export const PlusIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M8 3v10" />
        <path d="M3 8h10" />
    </svg>
);

export const MinusIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3 8h10" />
    </svg>
);

export const CheckIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3 8.5L6.5 12L13 4.5" />
    </svg>
);

export const CloseIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M4 4l8 8" />
        <path d="M12 4l-8 8" />
    </svg>
);

export const TrashIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M2.5 4.5h11" />
        <path d="M6 4.5V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5" />
        <path d="M4 4.5l.7 8.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8L12 4.5" />
        <path d="M6.5 7v4" />
        <path d="M9.5 7v4" />
    </svg>
);

export const CommitIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={8} cy={8} r={2.5} />
        <path d="M8 5.5V2" />
        <path d="M8 13.5V10.5" />
        <path d="M3.5 2h3" />
        <path d="M9.5 13.5h3" />
    </svg>
);

export const FolderIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M1.5 4.5a1 1 0 0 1 1-1h3l1.2 1.2H13.5a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1V4.5z" />
    </svg>
);

// 工作树：一个主目录派生出两个检出目录，表达"多工作目录"的含义。
export const FolderTreeIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M1.5 3.5a1 1 0 0 1 1-1h2.4l1.1 1.2h3a1 1 0 0 1 1 1v1.8" />
        <path d="M1.5 3.5v8a1 1 0 0 0 1 1h2" />
        <rect x="7.5" y="7.5" width="7" height="6" rx="1" />
        <path d="M10 10.5h2M11 9.5v2" />
    </svg>
);

export const BranchIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={4} cy={3.5} r={1.2} />
        <circle cx={4} cy={12.5} r={1.2} />
        <circle cx={12} cy={6.5} r={1.2} />
        <path d="M4 4.7v6.6" />
        <path d="M4 9.5c0-2 2-2.5 4-2.5s4-.5 4-2.5V7.7" />
    </svg>
);

export const FileIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3.5 1.5h6L13 5v9a.5.5 0 0 1-.5.5H3.5a.5.5 0 0 1-.5-.5V2a.5.5 0 0 1 .5-.5z" />
        <path d="M9.5 1.5V5H13" />
        <path d="M5 8h6" />
        <path d="M5 10.5h6" />
        <path d="M5 13h4" />
    </svg>
);

export const HistoryIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={8} cy={8} r={6} />
        <path d="M8 4.5V8L10.5 9.5" />
        <path d="M8 1.5L9 3L7.5 3.5" />
    </svg>
);

export const DiffIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3 3h6L12 6v7H3z" />
        <path d="M5.5 7v3.5" />
        <path d="M9.5 5.5V9" />
        <path d="M7 12l1.5-1.5L7 9" />
    </svg>
);

export const InfoIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={8} cy={8} r={6} />
        <path d="M8 7.5V11.5" />
        <circle cx={8} cy={5} r={0.4} fill="currentColor" stroke="none" />
    </svg>
);

export const MergeIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={4} cy={3.5} r={1.2} />
        <circle cx={4} cy={12.5} r={1.2} />
        <circle cx={12} cy={12.5} r={1.2} />
        <path d="M4 4.7v6.6" />
        <path d="M4 9.5c0-2 2-2.5 4-2.5s4-.5 4-2.5v6.8" />
    </svg>
);

export const MergeAbortIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <circle cx={4} cy={3.5} r={1.2} />
        <circle cx={4} cy={12.5} r={1.2} />
        <circle cx={12} cy={12.5} r={1.2} />
        <path d="M4 4.7v6.6" />
        <path d="M4 9.5c0-2 2-2.5 4-2.5s4-.5 4-2.5v6.8" />
        <path d="M2 2l12 12" />
    </svg>
);

// "Ignore" icon: a document outline with a diagonal slash across it,
// the same visual vocabulary as merge-abort but smaller and document-shaped.
export const IgnoreIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3.5 2.5h5L12 6v7.5H3.5z" />
        <path d="M8.5 2.5V6h3.5" />
        <path d="M3 3l10 10" />
    </svg>
);

// "Discard" icon: a rounded-back arrow diving into a document, meaning
// revert / throw away working changes. Visual pair with TrashIcon for the
// toolbar: instead of deleting, we "roll back" to the last committed copy.
export const DiscardIcon = (p: IconProps) => (
    <svg {...svgProps(p)}>
        <path d="M3.5 3.5h9v7.5h-9z" />
        <path d="M7.5 2.5V5" />
        <path d="M5.5 3.5h4" />
        <path d="M4.5 9L7 11.5L9.5 9" />
        <path d="M7 7.2V11.5" />
    </svg>
);
