import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { MeasurementMode, Point2D, SelectedEntity } from '../shared/bimSchema';
import type { UnifiedAuditResult } from '../lib/rules/unifiedAuditEngine';

export type PreflightExportKind = 'dxf' | 'pdf';

export interface ExportPreflightDialogProps {
  open: boolean;
  exportKind: PreflightExportKind;
  measurementMode: MeasurementMode;
  calibratedWallCount: number;
  totalWallCount: number;
  audit: UnifiedAuditResult;
  sheetCount: number;
  onClose: () => void;
  onConfirmExport: () => void;
  onFocusIssue?: (pt?: Point2D, entity?: SelectedEntity) => void;
}

export const ExportPreflightDialog: React.FC<ExportPreflightDialogProps> = ({
  open,
  exportKind,
  measurementMode,
  calibratedWallCount,
  totalWallCount,
  audit,
  sheetCount,
  onClose,
  onConfirmExport,
  onFocusIssue,
}) => {
  const [riskAck, setRiskAck] = useState(false);

  useEffect(() => {
    if (open) setRiskAck(false);
  }, [open, exportKind]);

  if (!open) return null;

  const isEstimated = measurementMode !== 'measured';
  const hasRed = audit.redCount > 0;
  const needsAck = isEstimated || hasRed;
  const redIssues = audit.issues.filter((i) => i.severity === 'red' && !i.waived);

  const kindLabel = exportKind === 'pdf' ? '矢量施工图册 (.pdf)' : `施工级 DXF (${sheetCount} 张)`;
  const modeStamp = isEstimated ? '[估算草案 - 严禁直接用于施工]' : '[实测精准施工版]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 backdrop-blur-[2px] p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-lg border border-slate-200 bg-white shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {needsAck ? (
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            )}
            <h2 className="text-sm font-semibold text-slate-900">
              出图前门禁预检 · {kindLabel}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 text-xs">
          {/* Measurement Mode Status Banner */}
          <div
            className={`p-2.5 rounded-md border flex items-center justify-between gap-2 ${
              isEstimated
                ? 'bg-amber-50/80 border-amber-200 text-amber-900'
                : 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
            }`}
          >
            <div className="space-y-0.5">
              <div className="font-semibold">
                当前量房状态：{isEstimated ? '估算草案模式' : '实测精准模式'}
              </div>
              <div className="text-[11px] opacity-85">
                图签将自动印制：<span className="font-mono font-semibold">{modeStamp}</span>
              </div>
            </div>
            <span className="font-mono tabular-nums text-[11px] px-2 py-0.5 rounded bg-white/80 border border-current/15 shrink-0">
              已校准 {calibratedWallCount}/{totalWallCount} 墙
            </span>
          </div>

          {/* Tri-Color Audit Summary Grid */}
          <div className="grid grid-cols-3 gap-2">
            <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/60">
              <div className="text-[11px] text-slate-500">红灯硬伤</div>
              <div
                className={`text-lg font-mono tabular-nums font-bold ${
                  audit.redCount > 0 ? 'text-rose-600' : 'text-emerald-600'
                }`}
              >
                {audit.redCount}
              </div>
            </div>
            <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/60">
              <div className="text-[11px] text-slate-500">未豁免黄灯</div>
              <div className="text-lg font-mono tabular-nums font-bold text-amber-600">
                {audit.yellowCount}
                {audit.yellowWaivedCount > 0 && (
                  <span className="ml-1 text-[10px] font-normal text-slate-500">
                    (已豁免 {audit.yellowWaivedCount})
                  </span>
                )}
              </div>
            </div>
            <div className="p-2.5 rounded-md border border-slate-200 bg-slate-50/60">
              <div className="text-[11px] text-slate-500">待现场核查</div>
              <div className="text-lg font-mono tabular-nums font-bold text-sky-600">
                {audit.blueUncheckedCount}
              </div>
            </div>
          </div>

          {/* Red Hard-Clash Preview List */}
          {redIssues.length > 0 && (
            <div className="rounded-md border border-rose-200 bg-rose-50/50 p-2.5 space-y-1.5 max-h-36 overflow-y-auto">
              <div className="text-[11px] font-semibold text-rose-700 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                以下 {redIssues.length} 项硬伤建议先修复再出图：
              </div>
              {redIssues.slice(0, 5).map((issue) => (
                <div
                  key={issue.id}
                  className="flex items-center justify-between gap-2 text-[11px] text-slate-700 bg-white/90 rounded px-2 py-1 border border-rose-100"
                >
                  <span className="truncate">
                    <span className="font-mono font-semibold text-rose-600 mr-1">
                      {issue.ruleCode}
                    </span>
                    {issue.title}
                  </span>
                  {onFocusIssue && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onFocusIssue(issue.focusPoint, issue.entity);
                      }}
                      className="text-blue-600 hover:underline shrink-0 cursor-pointer"
                    >
                      去定位
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Soft Gate Risk Acknowledgement Checkbox */}
          {needsAck ? (
            <label className="flex items-start gap-2 p-2.5 rounded-md border border-slate-200 bg-slate-50 cursor-pointer">
              <input
                type="checkbox"
                checked={riskAck}
                onChange={(e) => setRiskAck(e.target.checked)}
                className="mt-0.5 accent-blue-600 rounded"
              />
              <span className="text-[11px] leading-relaxed text-slate-700">
                我已知晓上述尺寸估算或冲突风险，仍继续导出（导出图纸图签将自动标注当前模式与红/黄灯状态）。
              </span>
            </label>
          ) : (
            <div className="flex items-center gap-2 p-2.5 rounded-md border border-emerald-200 bg-emerald-50/60 text-emerald-800 text-[11px]">
              <ClipboardCheck className="w-4 h-4 shrink-0" />
              实测精准模式且红灯已清零，可直接导出正式施工图。
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
          >
            返回修改
          </button>
          <button
            type="button"
            disabled={needsAck && !riskAck}
            onClick={() => {
              onConfirmExport();
              onClose();
            }}
            className="h-8 px-3.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            {exportKind === 'pdf' ? (
              <FileText className="w-3.5 h-3.5" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            确认导出 {exportKind === 'pdf' ? 'PDF' : 'DXF'}
          </button>
        </div>
      </div>
    </div>
  );
};
