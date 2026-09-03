import {useEffect, useLayoutEffect, useRef, useState} from 'react';

export interface ContextMenuItem {
    label: string;
    onClick?: () => void;
    disabled?: boolean;
    danger?: boolean;
    title?: string;
    /** If present, hover reveals a submenu with these items instead of firing onClick. */
    submenu?: ContextMenuItem[];
}

interface Props {
    x: number;
    y: number;
    items: ContextMenuItem[];
    onClose: () => void;
}

interface Position {
    left: number;
    top: number;
}

const VIEWPORT_PADDING = 8;

export function ContextMenu({x, y, items, onClose}: Props) {
    const menuRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<Position | null>(null);

    useLayoutEffect(() => {
        const el = menuRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        let left = x;
        let top = y;
        if (left + rect.width + VIEWPORT_PADDING > vw) {
            left = Math.max(VIEWPORT_PADDING, vw - rect.width - VIEWPORT_PADDING);
        }
        if (top + rect.height + VIEWPORT_PADDING > vh) {
            top = Math.max(VIEWPORT_PADDING, vh - rect.height - VIEWPORT_PADDING);
        }
        if (left < VIEWPORT_PADDING) left = VIEWPORT_PADDING;
        if (top < VIEWPORT_PADDING) top = VIEWPORT_PADDING;
        setPos({left, top});
    }, [x, y, items]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    return (
        <div className="context-menu-overlay" onClick={onClose} onContextMenu={(e) => e.preventDefault()}>
            <div
                ref={menuRef}
                className="context-menu"
                style={pos ? {left: pos.left, top: pos.top, visibility: 'visible'} : {left: 0, top: 0, visibility: 'hidden'}}
                onClick={(e) => e.stopPropagation()}
            >
                {items.map((item) => (
                    <ContextMenuRow key={item.label} item={item} onClose={onClose} />
                ))}
            </div>
        </div>
    );
}

function ContextMenuRow({item, onClose}: {item: ContextMenuItem; onClose: () => void}) {
    const [open, setOpen] = useState(false);
    const [subPos, setSubPos] = useState<Position | null>(null);
    const subRef = useRef<HTMLDivElement>(null);
    const rowRef = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        if (!open) return;
        const el = subRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        const parentRect = rowRef.current?.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // Prefer right-side; flip left if there's not enough room.
        let left = (parentRect?.right ?? 0) + 2;
        if (left + rect.width + VIEWPORT_PADDING > vw) {
            left = (parentRect?.left ?? 0) - rect.width - 2;
        }
        let top = parentRect?.top ?? 0;
        if (top + rect.height + VIEWPORT_PADDING > vh) {
            top = Math.max(VIEWPORT_PADDING, vh - rect.height - VIEWPORT_PADDING);
        }
        if (left < VIEWPORT_PADDING) left = VIEWPORT_PADDING;
        if (top < VIEWPORT_PADDING) top = VIEWPORT_PADDING;
        setSubPos({left, top});
    }, [open]);

    if (!item.submenu) {
        return (
            <div
                ref={rowRef}
                className={`context-menu-item ${item.disabled ? 'disabled' : ''} ${item.danger ? 'danger' : ''}`}
                title={item.title}
                onClick={() => {
                    if (item.disabled) return;
                    item.onClick?.();
                    onClose();
                }}
            >
                {item.label}
            </div>
        );
    }

    return (
        <div
            ref={rowRef}
            className="context-menu-item has-submenu"
            onMouseEnter={() => setOpen(true)}
            onMouseLeave={() => setOpen(false)}
        >
            {item.label}
            <span className="submenu-arrow">▶</span>
            {open && (
                <div
                    ref={subRef}
                    className="context-menu context-menu--sub"
                    style={subPos ? {left: subPos.left, top: subPos.top, visibility: 'visible'} : {left: 0, top: 0, visibility: 'hidden'}}
                    onClick={(e) => e.stopPropagation()}
                >
                    {item.submenu.map((sub) => (
                        <ContextMenuRow key={sub.label} item={sub} onClose={onClose} />
                    ))}
                </div>
            )}
        </div>
    );
}
