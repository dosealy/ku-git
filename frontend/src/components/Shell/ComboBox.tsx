import {useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';

interface Props {
    value: string;
    onChange: (v: string) => void;
    options: string[];
    placeholder?: string;
    autoFocus?: boolean;
    emptyHint?: string;
    /** Enter 且未选中下拉项时回调（如提交整个对话框）。 */
    onEnter?: () => void;
}

// 原生 <datalist> 的弹层宽度/样式由浏览器控制，CSS 完全无法干预，
// 也没法做键盘高亮导航。这个组件用绝对定位弹层实现同样的
// "输入 + 补全" 体验：弹层 left:0 / right:0 锚定在包裹容器上，
// 宽度永远与输入框一致。
export function ComboBox({value, onChange, options, placeholder, autoFocus, emptyHint, onEnter}: Props) {
    const {t} = useTranslation();
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(0);
    const rootRef = useRef<HTMLDivElement>(null);

    const filtered =
        value === ''
            ? options
            : options.filter((o) => o.toLowerCase().includes(value.toLowerCase()));

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
        };
        // 用 mousedown 而不是 click 收起：选项的 onClick 发生在
        // mousedown 之后，若在 mousedown 就收起，点击目标会被卸载而
        // 永远收不到 click。
        window.addEventListener('mousedown', onDown);
        return () => window.removeEventListener('mousedown', onDown);
    }, [open]);

    useEffect(() => setActiveIndex(0), [value, open]);

    const pick = (opt: string) => {
        onChange(opt);
        setOpen(false);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape' && open) {
            // 只关下拉，不冒泡给对话框的"Esc 取消整个对话框"。
            e.stopPropagation();
            setOpen(false);
            return;
        }
        if (!open) {
            if (e.key === 'ArrowDown' && filtered.length > 0) {
                e.preventDefault();
                setOpen(true);
            }
            return;
        }
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => Math.max(i - 1, 0));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (filtered[activeIndex] !== undefined) pick(filtered[activeIndex]);
            else onEnter?.();
        }
    };

    return (
        <div className="combobox" ref={rootRef}>
            <input
                autoFocus={autoFocus}
                value={value}
                placeholder={placeholder}
                onChange={(e) => {
                    onChange(e.target.value);
                    setOpen(true);
                }}
                onFocus={() => setOpen(true)}
                onKeyDown={onKeyDown}
            />
            {open && (
                <ul className="combobox-list">
                    {filtered.length === 0 && <li className="picker-empty">{emptyHint ?? t('common.noMatches')}</li>}
                    {filtered.map((o, i) => (
                        <li
                            key={o}
                            className={`combobox-item${i === activeIndex ? ' active' : ''}`}
                            // 阻止 mousedown 抢走焦点：否则点击选项时 input
                            // 先失焦触发外部点击收起，click 就到不了选项上。
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setActiveIndex(i)}
                            onClick={() => pick(o)}
                        >
                            {o}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
