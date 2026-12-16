import React, { useEffect, useState } from 'react';

export interface NumericCommitInputProps {
  value: number;
  onCommit: (nextValue: number) => void;
  min?: number;
  max?: number;
  step?: number;
  shiftStep?: number;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

/**
 * Draft-state numeric input for CAD/BIM inspectors (Spec 3):
 * - Typing never fires commitDoc per keystroke (zero Undo pollution, no transient clamping flicker).
 * - Commits atomically on Enter or Blur (only when changed), Esc reverts, ArrowUp/Down steps by step / shiftStep.
 */
export const NumericCommitInput: React.FC<NumericCommitInputProps> = ({
  value,
  onCommit,
  min = -100000,
  max = 100000,
  step = 10,
  shiftStep = 100,
  disabled = false,
  className = '',
  'aria-label': ariaLabel,
}) => {
  const [draft, setDraft] = useState(() => String(Math.round(value)));
  const [focused, setFocused] = useState(false);
  const [invalidFlash, setInvalidFlash] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(Math.round(value)));
    }
  }, [value, focused]);

  const commitDraft = () => {
    const parsed = Number(draft.trim());
    if (!Number.isFinite(parsed) || draft.trim() === '') {
      setDraft(String(Math.round(value)));
      setInvalidFlash(true);
      window.setTimeout(() => setInvalidFlash(false), 320);
      return;
    }
    const clamped = Math.max(min, Math.min(max, Math.round(parsed)));
    setDraft(String(clamped));
    if (clamped !== Math.round(value)) {
      onCommit(clamped);
    }
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      aria-label={ariaLabel}
      disabled={disabled}
      value={draft}
      onFocus={(e) => {
        setFocused(true);
        e.currentTarget.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        commitDraft();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitDraft();
          e.currentTarget.blur();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          setDraft(String(Math.round(value)));
          setFocused(false);
          e.currentTarget.blur();
          return;
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const delta = (e.shiftKey ? shiftStep : step) * (e.key === 'ArrowUp' ? 1 : -1);
          const base = Number.isFinite(Number(draft)) ? Number(draft) : value;
          const next = Math.max(min, Math.min(max, Math.round(base + delta)));
          setDraft(String(next));
          if (next !== Math.round(value)) {
            onCommit(next);
          }
        }
      }}
      className={`${className} ${invalidFlash ? 'ring-2 ring-amber-400 border-amber-400' : ''}`}
    />
  );
};
