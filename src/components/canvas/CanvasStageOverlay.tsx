import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Circle,
  FileUp,
  Layers,
  Loader2,
  Pencil,
  RefreshCw,
  Settings,
  Sparkles,
} from 'lucide-react';
import type { JobStageSnapshot } from '../../shared/jobProgress';
import type { ModelSlotId } from '../../shared/modelConfig';
import type { ParseErrorDetail } from '../../store/useWorkflowStore';

export interface CanvasStageOverlayProps {
  hasWalls: boolean;
  isParsing: boolean;
  parseProgress: string | null;
  parseStages: JobStageSnapshot[];
  parseErrorDetail: ParseErrorDetail | null;
  darkCanvas?: boolean;
  onUploadAndParseFile: (file: File) => void;
  onRetryParse: () => void;
  onOpenModelSettings: (slot?: ModelSlotId) => void;
  onManualTraceWithUnderlay: (detail: ParseErrorDetail) => void;
  onStartDrawWall: () => void;
}

export const CanvasStageOverlay: React.FC<CanvasStageOverlayProps> = ({
  hasWalls,
  isParsing,
  parseProgress,
  parseStages,
  parseErrorDetail,
  darkCanvas = false,
  onUploadAndParseFile,
  onRetryParse,
  onOpenModelSettings,
  onManualTraceWithUnderlay,
  onStartDrawWall,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // 1. Parsing progress card (centered, non-modal, live 5-color preview)
  if (isParsing) {
    const semanticStage = parseStages.find((s) => s.previewDataUrl);
    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none p-6">
        <div
          role="status"
          aria-live="polite"
          className={`pointer-events-auto w-full max-w-lg rounded-xl border p-4 backdrop-blur-md transition-all ${
            darkCanvas
              ? 'bg-[#1A1916]/94 border-white/12 text-[#F3F0E8] shadow-2xl'
              : 'bg-white/96 border-[#DCD7CC] text-[#1C1B18] shadow-xl'
          }`}
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-current/10">
            <div className="flex items-center gap-2 min-w-0">
              <Loader2 className="w-4 h-4 text-[#1E4D5C] dark:text-[#58A4BC] animate-spin shrink-0" />
              <span className="text-xs font-semibold truncate">
                {parseProgress || '正在执行 5 色语义翻译与确定性 CV 矢量化...'}
              </span>
            </div>
            <span className="text-[10px] font-mono uppercase tracking-wider opacity-60 shrink-0">
              semantic_cv_v2
            </span>
          </div>

          <div className={`mt-3 grid gap-3 ${semanticStage?.previewDataUrl ? 'grid-cols-[1fr_148px]' : 'grid-cols-1'}`}>
            <div className="space-y-2">
              {parseStages.map((st) => (
                <div key={st.id} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span
                      className={`flex items-center gap-1.5 min-w-0 truncate ${
                        st.status === 'completed'
                          ? darkCanvas
                            ? 'text-emerald-300'
                            : 'text-[#2F6F4E]'
                          : st.status === 'running'
                            ? darkCanvas
                              ? 'text-sky-300 font-medium'
                              : 'text-[#1E4D5C] font-medium'
                            : st.status === 'failed'
                              ? darkCanvas
                                ? 'text-red-300 font-medium'
                                : 'text-[#C84B31] font-medium'
                              : 'opacity-55'
                      }`}
                    >
                      {st.status === 'completed' ? (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      ) : st.status === 'running' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : st.status === 'failed' ? (
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Circle className="w-2.5 h-2.5 shrink-0 opacity-50" />
                      )}
                      <span className="truncate">{st.label}</span>
                    </span>
                    {typeof st.durationMs === 'number' && (
                      <span className="font-mono tabular-nums text-[10px] opacity-65 shrink-0">
                        {(st.durationMs / 1000).toFixed(1)}s
                      </span>
                    )}
                  </div>
                  {st.detail && (
                    <div className="pl-5 text-[10px] opacity-70 truncate" title={st.detail}>
                      {st.detail}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {semanticStage?.previewDataUrl && (
              <div className="rounded-lg border border-current/12 overflow-hidden bg-white flex flex-col">
                <img
                  src={semanticStage.previewDataUrl}
                  alt="5 色语义底图实时预览"
                  className="w-full h-28 object-contain bg-white"
                />
                <div className="px-2 py-1 text-[10px] font-medium text-slate-600 bg-slate-50 border-t border-slate-200/80 text-center">
                  5 色语义结构预览
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 2. Actionable Inline Diagnostic Card (only when canvas has no walls and an error occurred)
  if (!hasWalls && parseErrorDetail) {
    const isMissingKey = parseErrorDetail.code === 'MODEL_CONFIG_REQUIRED';
    const isSidecarDown =
      parseErrorDetail.code === 'CV_SIDECAR_UNAVAILABLE' ||
      parseErrorDetail.code === 'CV_SIDECAR_ERROR';
    const hasComparison =
      Boolean(parseErrorDetail.originalPreviewDataUrl) &&
      Boolean(parseErrorDetail.failedSemanticPreviewDataUrl);

    return (
      <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none p-6">
        <div
          role="alert"
          className={`pointer-events-auto w-full max-w-xl rounded-xl border p-4 backdrop-blur-md ${
            darkCanvas
              ? 'bg-[#1A1916]/96 border-red-400/35 text-[#F3F0E8] shadow-2xl'
              : 'bg-white/98 border-[#C84B31]/35 text-[#1C1B18] shadow-xl'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#C84B31] shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold">
                {isMissingKey
                  ? '尚未配置语义底图翻译模型'
                  : isSidecarDown
                    ? '本地几何矢量化引擎未连接'
                    : '5 色语义底图未通过几何质检'}
              </div>
              <div className="text-[11px] opacity-80 mt-1 leading-relaxed">
                {parseErrorDetail.message}
              </div>
              {parseErrorDetail.reasons && parseErrorDetail.reasons.length > 0 && (
                <ul className="mt-2 space-y-1 text-[11px] opacity-85 list-disc pl-4">
                  {parseErrorDetail.reasons.map((r, idx) => (
                    <li key={idx}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {hasComparison && (
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-current/12 overflow-hidden bg-white">
                <img
                  src={parseErrorDetail.originalPreviewDataUrl}
                  alt="规范化原图"
                  className="w-full h-36 object-contain bg-white"
                />
                <div className="px-2 py-1 text-[10px] font-medium text-slate-600 bg-slate-50 border-t border-slate-200/80 text-center">
                  原图（规范化 2048px）
                </div>
              </div>
              <div className="rounded-lg border border-current/12 overflow-hidden bg-white">
                <img
                  src={parseErrorDetail.failedSemanticPreviewDataUrl}
                  alt="未通过质检的 5 色图"
                  className="w-full h-36 object-contain bg-white"
                />
                <div className="px-2 py-1 text-[10px] font-medium text-[#C84B31] bg-red-50/70 border-t border-red-200/80 text-center">
                  未通过质检的 5 色输出
                </div>
              </div>
            </div>
          )}

          <div className="mt-3.5 pt-3 border-t border-current/10 flex flex-wrap items-center justify-end gap-2">
            {isMissingKey ? (
              <button
                type="button"
                onClick={() => onOpenModelSettings(parseErrorDetail.slot || 'purifier')}
                className="h-7 px-3 rounded-md bg-[#1E4D5C] hover:bg-[#173B47] text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Settings className="w-3.5 h-3.5" />
                去配置语义翻译模型（推荐火山方舟 Seedream）
              </button>
            ) : (
              <>
                {parseErrorDetail.rectifiedImageDataUrl && (
                  <button
                    type="button"
                    onClick={() => onManualTraceWithUnderlay(parseErrorDetail)}
                    className={`h-7 px-2.5 rounded-md border text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                      darkCanvas
                        ? 'border-white/15 hover:bg-white/10 text-slate-200'
                        : 'border-[#DCD7CC] hover:bg-slate-50 text-[#1C1B18]'
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    叠原图底图手动描墙
                  </button>
                )}
                <button
                  type="button"
                  onClick={onRetryParse}
                  className="h-7 px-3 rounded-md bg-[#1E4D5C] hover:bg-[#173B47] text-white text-[11px] font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重新生成 5 色图
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3. Interactive Drag & Drop Empty Workbench
  if (!hasWalls) {
    return (
      <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none p-6">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadAndParseFile(f);
            e.target.value = '';
          }}
        />
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) onUploadAndParseFile(f);
          }}
          className={`pointer-events-auto w-full max-w-md rounded-xl border-2 border-dashed p-6 text-center backdrop-blur-md transition-colors ${
            isDragOver
              ? 'border-[#1E4D5C] bg-[#EDF3F5]/90 dark:bg-[#1E4D5C]/25'
              : darkCanvas
                ? 'bg-[#1A1916]/90 border-white/15 text-[#F3F0E8]'
                : 'bg-white/94 border-[#C9C2B5] text-[#1C1B18]'
          }`}
        >
          <div className="mx-auto w-9 h-9 rounded-lg bg-[#EDF3F5] dark:bg-white/10 text-[#1E4D5C] dark:text-[#58A4BC] flex items-center justify-center">
            <FileUp className="w-4 h-4" />
          </div>
          <h2 className="mt-3 text-sm font-semibold tracking-tight">
            拖入或选择户型底图开始解析
          </h2>
          <p className="mt-1 text-[11px] opacity-70">
            支持营销彩平图 · CAD 线稿 · 现场拍照 · 手绘草图（PNG / JPG / WebP）
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3.5 rounded-md bg-[#1E4D5C] hover:bg-[#173B47] text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              上传并一键识别底图
            </button>
            <button
              type="button"
              onClick={onStartDrawWall}
              className={`h-8 px-3 rounded-md border text-xs font-medium flex items-center gap-1 cursor-pointer transition-colors ${
                darkCanvas
                  ? 'border-white/15 hover:bg-white/10 text-slate-300'
                  : 'border-[#DCD7CC] hover:bg-slate-50 text-[#5C5850]'
              }`}
            >
              <Pencil className="w-3 h-3" />
              直接手动绘墙
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
};
