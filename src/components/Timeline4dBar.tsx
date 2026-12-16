import React, { useEffect, useState } from 'react';
import { Clock, Pause, Play, X } from 'lucide-react';
import type { ConstructionPhase } from '../shared/bimSchema';
import {
  CONSTRUCTION_PHASE_STEPS,
  countIssuesForPhase,
} from '../lib/phase4dEngine';
import type { BimIssue } from '../lib/rules/types';

export interface Timeline4dBarProps {
  activePhase: ConstructionPhase | null;
  onlyCurrentPhase: boolean;
  issues: BimIssue[];
  onChangePhase: (phase: ConstructionPhase | null) => void;
  onToggleOnlyCurrent: (only: boolean) => void;
}

export const Timeline4dBar: React.FC<Timeline4dBarProps> = ({
  activePhase,
  onlyCurrentPhase,
  issues,
  onChangePhase,
  onToggleOnlyCurrent,
}) => {
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      const idx = activePhase
        ? CONSTRUCTION_PHASE_STEPS.findIndex((s) => s.phase === activePhase)
        : -1;
      const nextIdx = (idx + 1) % CONSTRUCTION_PHASE_STEPS.length;
      onChangePhase(CONSTRUCTION_PHASE_STEPS[nextIdx].phase);
    }, 1600);
    return () => window.clearInterval(timer);
  }, [playing, activePhase, onChangePhase]);

  if (!activePhase) {
    return (
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20">
        <button
          type="button"
          onClick={() => onChangePhase('demolition')}
          className="h-8 px-3 rounded-full border border-slate-300/90 bg-white/95 hover:bg-white text-slate-800 text-xs font-medium shadow-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
        >
          <Clock className="w-3.5 h-3.5 text-blue-600" />
          开启 4D 施工工序预演（7 阶段）
        </button>
      </div>
    );
  }

  const currentStep =
    CONSTRUCTION_PHASE_STEPS.find((s) => s.phase === activePhase) ||
    CONSTRUCTION_PHASE_STEPS[0];
  const counts = countIssuesForPhase(issues, currentStep.phase);

  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 w-[min(780px,calc(100%-24px))] rounded-lg border border-slate-200/95 bg-white/95 backdrop-blur-sm shadow-lg px-3 py-2 space-y-2">
      {/* Top row: phase title, risk counts, playback & close */}
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setPlaying((v) => !v)}
            title={playing ? '暂停工序播放' : '自动播放 4D 工序'}
            className="h-6 w-6 rounded bg-blue-600 hover:bg-blue-700 text-white flex items-center justify-center shrink-0 cursor-pointer"
          >
            {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          </button>
          <span className="font-semibold text-slate-900 whitespace-nowrap">
            {currentStep.label}
          </span>
          <span className="text-[11px] text-slate-500 truncate hidden sm:inline">
            {currentStep.hint}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-mono tabular-nums">
            {counts.red > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold">
                红 {counts.red}
              </span>
            )}
            {counts.yellow > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 font-semibold">
                黄 {counts.yellow}
              </span>
            )}
            {counts.blue > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 font-semibold">
                核查 {counts.blue}
              </span>
            )}
          </span>

          <label className="inline-flex items-center gap-1 text-slate-600 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              checked={onlyCurrentPhase}
              onChange={(e) => onToggleOnlyCurrent(e.target.checked)}
              className="accent-blue-600 rounded"
            />
            仅看当期
          </label>

          <button
            type="button"
            onClick={() => {
              setPlaying(false);
              onChangePhase(null);
            }}
            title="退出 4D 工序模式（恢复完工全景）"
            className="h-6 w-6 rounded hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Bottom row: 7-stage step rail */}
      <div className="grid grid-cols-7 gap-1">
        {CONSTRUCTION_PHASE_STEPS.map((s) => {
          const isCurrent = s.phase === activePhase;
          const isCompleted = s.step < currentStep.step;
          return (
            <button
              key={s.phase}
              type="button"
              onClick={() => {
                setPlaying(false);
                onChangePhase(s.phase);
              }}
              className={`h-6 px-1 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                isCurrent
                  ? 'bg-blue-600 text-white shadow-xs'
                  : isCompleted
                    ? 'bg-blue-50 text-blue-700 hover:bg-blue-100'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {s.step}.{s.shortLabel}
            </button>
          );
        })}
      </div>
    </div>
  );
};
