import React, { useState } from 'react';
import { Check, RotateCcw, Ruler, X } from 'lucide-react';
import type { Point2D } from '../../shared/bimSchema';

export interface ScaleCalibrationOverlayProps {
  pointA: Point2D | null;
  pointB: Point2D | null;
  cursorWorld: Point2D;
}

export const ScaleCalibrationOverlay: React.FC<ScaleCalibrationOverlayProps> = ({
  pointA,
  pointB,
  cursorWorld,
}) => {
  if (!pointA) return null;
  const target = pointB || cursorWorld;
  const distMm = Math.round(Math.hypot(target[0] - pointA[0], target[1] - pointA[1]));
  const midX = (pointA[0] + target[0]) / 2;
  const midY = (pointA[1] + target[1]) / 2;

  return (
    <g pointerEvents="none">
      <line
        x1={pointA[0]}
        y1={pointA[1]}
        x2={target[0]}
        y2={target[1]}
        stroke="#C84B31"
        strokeWidth={24}
        strokeDasharray={pointB ? undefined : '90 60'}
      />
      <circle cx={pointA[0]} cy={pointA[1]} r={90} fill="#C84B31" stroke="#FFFFFF" strokeWidth={24} />
      {pointB && (
        <circle cx={pointB[0]} cy={pointB[1]} r={90} fill="#C84B31" stroke="#FFFFFF" strokeWidth={24} />
      )}
      {distMm > 20 && (
        <g transform={`translate(${midX}, ${midY - 140})`}>
          <rect
            x={-480}
            y={-130}
            width={960}
            height={220}
            rx={48}
            fill="#1C1B18"
            opacity={0.9}
          />
          <text
            x={0}
            y={25}
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize={135}
            fontWeight={600}
            fontFamily="JetBrains Mono, monospace"
          >
            {`${distMm} mm`}
          </text>
        </g>
      )}
    </g>
  );
};

export interface ScaleCalibrationHudProps {
  pointA: Point2D | null;
  pointB: Point2D | null;
  darkCanvas?: boolean;
  onResetPoints: () => void;
  onCancel: () => void;
  onApplyScaleRatio: (ratio: number, measuredMm: number, targetMm: number) => void;
}

export const ScaleCalibrationHud: React.FC<ScaleCalibrationHudProps> = ({
  pointA,
  pointB,
  darkCanvas = false,
  onResetPoints,
  onCancel,
  onApplyScaleRatio,
}) => {
  const [targetMmText, setTargetMmText] = useState<string>('');

  const measuredMm =
    pointA && pointB ? Math.round(Math.hypot(pointB[0] - pointA[0], pointB[1] - pointA[1])) : 0;

  const parsedTarget = Number(targetMmText);
  const canApply =
    Boolean(pointA && pointB) &&
    measuredMm >= 50 &&
    Number.isFinite(parsedTarget) &&
    parsedTarget >= 200 &&
    parsedTarget <= 50000;

  const handleApply = () => {
    if (!canApply) return;
    const ratio = parsedTarget / measuredMm;
    if (ratio < 0.1 || ratio > 10) return;
    onApplyScaleRatio(ratio, measuredMm, Math.round(parsedTarget));
    setTargetMmText('');
  };

  return (
    <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 pointer-events-auto">
      <div
        className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs shadow-lg backdrop-blur-md ${
          darkCanvas
            ? 'bg-[#181B20]/95 border-white/15 text-slate-200'
            : 'bg-white/95 border-slate-200/90 text-slate-800'
        }`}
      >
        <Ruler className="w-3.5 h-3.5 text-[#C84B31] shrink-0" />
        <span className="font-semibold whitespace-nowrap">两点拉尺微调</span>
        <span aria-hidden="true" className="h-3.5 w-px bg-current opacity-15" />

        {!pointA ? (
          <span className="text-[11px] opacity-80 whitespace-nowrap">
            请在已知尺寸的墙段上点击 <strong>起点 A</strong>
          </span>
        ) : !pointB ? (
          <span className="text-[11px] opacity-80 whitespace-nowrap">
            已选 A，请点击 <strong>终点 B</strong>
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono tabular-nums whitespace-nowrap">
              图面 {measuredMm}mm → 实际
            </span>
            <input
              type="number"
              min={200}
              max={50000}
              step={50}
              placeholder="如 3600"
              value={targetMmText}
              onChange={(e) => setTargetMmText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleApply();
              }}
              className={`w-24 h-6 px-2 rounded border text-xs font-mono tabular-nums focus:outline-none focus:border-blue-600 ${
                darkCanvas
                  ? 'bg-white/10 border-white/15 text-white'
                  : 'bg-slate-50 border-slate-300 text-slate-900'
              }`}
              autoFocus
            />
            <span className="text-[11px] font-mono">mm</span>
            <button
              type="button"
              disabled={!canApply}
              onClick={handleApply}
              className="h-6 px-2 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <Check className="w-3 h-3" />
              校准
            </button>
          </div>
        )}

        {(pointA || pointB) && (
          <button
            type="button"
            onClick={() => {
              onResetPoints();
              setTargetMmText('');
            }}
            title="重选两点"
            className={`w-6 h-6 rounded flex items-center justify-center cursor-pointer ${
              darkCanvas ? 'hover:bg-white/10' : 'hover:bg-slate-100'
            }`}
          >
            <RotateCcw className="w-3 h-3" />
          </button>
        )}

        <button
          type="button"
          onClick={onCancel}
          title="退出拉尺 (Esc)"
          className={`w-6 h-6 rounded flex items-center justify-center cursor-pointer ${
            darkCanvas ? 'hover:bg-white/10' : 'hover:bg-slate-100'
          }`}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
