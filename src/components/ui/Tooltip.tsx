import React, { useEffect, useRef, useState } from 'react';

export interface TooltipProps {
  content: string;
  shortcut?: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  delayMs?: number;
  children: React.ReactElement;
}

/**
 * Lightweight instant CAD Tooltip (180ms hover delay) with styled <kbd> shortcut badge.
 */
export const Tooltip: React.FC<TooltipProps> = ({
  content,
  shortcut,
  side = 'bottom',
  delayMs = 180,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | null>(null);

  const show = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setOpen(true), delayMs);
  };

  const hide = () => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setOpen(false);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const posClass =
    side === 'top'
      ? 'bottom-full left-1/2 -translate-x-1/2 mb-1.5'
      : side === 'left'
        ? 'right-full top-1/2 -translate-y-1/2 mr-1.5'
        : side === 'right'
          ? 'left-full top-1/2 -translate-y-1/2 ml-1.5'
          : 'top-full left-1/2 -translate-x-1/2 mt-1.5';

  return (
    <span
      className="relative inline-flex items-center"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      onPointerDown={hide}
    >
      {children}
      {open && content && (
        <span
          role="tooltip"
          className={`pointer-events-none absolute z-50 ${posClass} px-2 py-1 rounded-md bg-slate-900/95 text-white text-[11px] font-medium whitespace-nowrap shadow-lg flex items-center gap-1.5 border border-white/10`}
        >
          <span>{content}</span>
          {shortcut && (
            <kbd className="px-1 py-0.5 rounded bg-white/15 text-slate-200 font-mono text-[10px] leading-none">
              {shortcut}
            </kbd>
          )}
        </span>
      )}
    </span>
  );
};
