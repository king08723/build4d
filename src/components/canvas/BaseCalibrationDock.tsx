import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Lock,
  Pipette,
  Ruler,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { CalibrationMeta } from '../../shared/bimSchema';
import type { ProofingTool } from '../../store/useViewportStore';

export interface BaseCalibrationDockProps {
  calibration?: CalibrationMeta;
  unverifiedLoadCount: number;
  totalLoadCount: number;
  ghostMepCount: number;
  activeTool: ProofingTool;
  darkCanvas?: boolean;
  onSelectTool: (tool: ProofingTool) => void;
  onConfirmAllLoadBearing: () => void;
  onFocusNextGhostMep?: () => void;
  onLockBaseline: () => void;
}

export const BaseCalibrationDock: React.FC<BaseCalibrationDockProps> = ({
  calibration,
  unverifiedLoadCount,
  totalLoadCount,
  ghostMepCount,
  activeTool,
  darkCanvas = false,
  onSelectTool,
  onConfirmAllLoadBearing,
  onFocusNextGhostMep,
  onLockBaseline,
}) => {
  const [softConfirmOpen, setSoftConfirmOpen] = useState(false);

  const calBadgeText =
    calibration?.source === 'user_calibrated'
      ? '已人工锁尺'
      : calibration?.source === 'ocr_area'
        ? '面积自动定尺'
        : calibration?.source === 'ocr_dimension'
          ? '标注自动定尺'
          : '先验估算';

  const calTitle = calibration?.referenceSummary || '建议选墙输入实测毫米长度进行全局校准';
  const allLoadVerified = unverifiedLoadCount === 0;

  const handleRequestLock = () => {
    if (unverifiedLoadCount > 0 && !softConfirmOpen) {
      setSoftConfirmOpen(true);
      return;
    }
    setSoftConfirmOpen(false);
    onLockBaseline();
  };

  return (
    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 pointer-events-none max-w-[calc(100%-340px)] flex flex-col items-center gap-1.5">
      {/* Inline Soft Compliance Gate (never a blocking full-screen modal) */}
      {softConfirmOpen && unverifiedLoadCount > 0 && (
        <div
          role="alertdialog"
          aria-label="承重结构核对提醒"
          className={`pointer-events-auto flex items-center gap-2.5 px-3 py-1.5 rounded-lg border text-[11px] backdrop-blur-md transition-all ${
            darkCanvas
              ? 'bg-[#221E18]/95 border-amber-400/40 text-amber-200 shadow-lg'
              : 'bg-[#FDF6EB]/96 border-[#C57B27]/40 text-[#7A4910] shadow-md'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5 text-[#C57B27] shrink-0" />
          <span className="whitespace-nowrap">
            尚有 <strong className="font-mono tabular-nums">{unverifiedLoadCount}</strong> 道承重墙由 AI 初步识别，拆改施工前请核对物业结构图
          </span>
          <button
            type="button"
            onClick={() => {
              onConfirmAllLoadBearing();
              setSoftConfirmOpen(false);
            }}
            className="h-6 px-2 rounded bg-[#C57B27] hover:bg-[#ad6a1f] text-white font-medium whitespace-nowrap cursor-pointer transition-colors"
          >
            全部确认并继续
          </button>
          <button
            type="button"
            onClick={() => {
              setSoftConfirmOpen(false);
              onLockBaseline();
            }}
            className={`h-6 px-2 rounded border font-medium whitespace-nowrap cursor-pointer transition-colors ${
              darkCanvas
                ? 'border-white/15 text-slate-200 hover:bg-white/10'
                : 'border-[#C57B27]/35 bg-white text-[#7A4910] hover:bg-amber-50'
            }`}
          >
            已核对，直接锁定
          </button>
          <button
            type="button"
            onClick={() => setSoftConfirmOpen(false)}
            aria-label="继续检查"
            className="w-5 h-5 rounded flex items-center justify-center opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {/* Primary Bottom-Center Calibration & Verification Dock */}
      <div
        className={`pointer-events-auto h-9 flex items-center gap-1.5 px-2 rounded-lg border text-[11px] overflow-x-auto backdrop-blur-md ${
          darkCanvas
            ? 'bg-[#181B20]/94 border-white/12 text-slate-200 shadow-md'
            : 'bg-white/96 border-[#DCD7CC] text-[#1C1B18] shadow-sm'
        }`}
      >
        {/* Step 1: Scale Calibration */}
        <div className="flex items-center gap-1 shrink-0" title={calTitle}>
          <span
            className={`h-6 px-2 rounded flex items-center gap-1 font-medium whitespace-nowrap ${
              calibration?.source === 'user_calibrated'
                ? darkCanvas
                  ? 'bg-emerald-500/18 text-emerald-300'
                  : 'bg-[#ECF5F0] text-[#2F6F4E]'
                : calibration?.source === 'ocr_area' || calibration?.source === 'ocr_dimension'
                  ? darkCanvas
                    ? 'bg-blue-500/18 text-blue-300'
                    : 'bg-[#EDF3F5] text-[#1E4D5C]'
                  : darkCanvas
                    ? 'bg-amber-500/18 text-amber-300'
                    : 'bg-[#FDF6EB] text-[#C57B27]'
            }`}
          >
            <Ruler className="w-3 h-3 shrink-0" />
            <span>{calBadgeText}</span>
          </span>

          <button
            type="button"
            onClick={() =>
              onSelectTool(activeTool === 'calibrate_wall' ? 'select' : 'calibrate_wall')
            }
            title="点击画布中任意一面墙体，输入真实毫米长度完成全图等比校准"
            className={`h-6 px-2 rounded font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
              activeTool === 'calibrate_wall'
                ? 'bg-[#1E4D5C] text-white'
                : darkCanvas
                  ? 'hover:bg-white/10 text-slate-200'
                  : 'hover:bg-slate-100 text-slate-700'
            }`}
          >
            单边定尺
          </button>

          <button
            type="button"
            onClick={() =>
              onSelectTool(activeTool === 'calibrate_scale' ? 'select' : 'calibrate_scale')
            }
            title="在图面两点拉尺，按实测毫米校准全图"
            className={`h-6 px-2 rounded font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
              activeTool === 'calibrate_scale'
                ? 'bg-[#C84B31] text-white'
                : darkCanvas
                  ? 'hover:bg-white/10 text-slate-300'
                  : 'hover:bg-slate-100 text-slate-600'
            }`}
          >
            拉尺
          </button>
        </div>

        <span
          aria-hidden="true"
          className={`h-4 w-px shrink-0 ${darkCanvas ? 'bg-white/12' : 'bg-[#DCD7CC]'}`}
        />

        {/* Step 2: Load-bearing verification */}
        <div className="flex items-center gap-1 shrink-0">
          {totalLoadCount > 0 ? (
            allLoadVerified ? (
              <span
                className={`h-6 px-2 rounded flex items-center gap-1 font-medium whitespace-nowrap ${
                  darkCanvas ? 'text-emerald-300' : 'text-[#2F6F4E]'
                }`}
              >
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                承重已核对
              </span>
            ) : (
              <>
                <span
                  title="半透明斜纹承重墙由 AI 初步识别，拆改施工前请务必核对物业建筑结构图"
                  className={`h-6 px-2 rounded flex items-center gap-1 font-medium whitespace-nowrap ${
                    darkCanvas
                      ? 'bg-amber-500/18 text-amber-300'
                      : 'bg-[#FDF6EB] text-[#C57B27]'
                  }`}
                >
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span className="font-mono tabular-nums">{unverifiedLoadCount}</span> 道承重待核
                </span>
                <button
                  type="button"
                  onClick={onConfirmAllLoadBearing}
                  title="确认所有标黑/斜纹承重墙无误"
                  className={`h-6 px-2 rounded font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                    darkCanvas
                      ? 'hover:bg-white/10 text-slate-200'
                      : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <Check className="w-3 h-3" />
                  全部确认
                </button>
              </>
            )
          ) : (
            <span className="px-1.5 text-slate-400 whitespace-nowrap">未标承重墙</span>
          )}
        </div>

        {/* Step 3: Ghost MEP cue (if any wet-zone shafts await placement) */}
        {ghostMepCount > 0 && (
          <>
            <span
              aria-hidden="true"
              className={`h-4 w-px shrink-0 ${darkCanvas ? 'bg-white/12' : 'bg-[#DCD7CC]'}`}
            />
            <button
              type="button"
              onClick={onFocusNextGhostMep}
              title="点击画布中虚线管井可一键实体化并拖动至准确角落"
              className={`h-6 px-2 rounded font-medium flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors shrink-0 ${
                darkCanvas
                  ? 'bg-fuchsia-500/18 text-fuchsia-300 hover:bg-fuchsia-500/28'
                  : 'bg-fuchsia-50 text-fuchsia-700 hover:bg-fuchsia-100'
              }`}
            >
              <Pipette className="w-3 h-3 shrink-0" />
              <span className="font-mono tabular-nums">{ghostMepCount}</span> 处建议管井
            </button>
          </>
        )}

        <span
          aria-hidden="true"
          className={`h-4 w-px shrink-0 ${darkCanvas ? 'bg-white/12' : 'bg-[#DCD7CC]'}`}
        />

        {/* Lock Baseline Primary Action */}
        <button
          type="button"
          onClick={handleRequestLock}
          className="h-6 px-2.5 rounded bg-[#1E4D5C] hover:bg-[#173B47] text-white font-semibold flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors shrink-0"
        >
          <Lock className="w-3 h-3 shrink-0" />
          锁定底图并进入方案
        </button>
      </div>
    </div>
  );
};
