import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Columns2,
  Download,
  Eye,
  FileUp,
  Layers,
  Loader2,
  Maximize2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DesignPlanAsset, DesignProposal } from '../shared/bimSchema';
import type { FloorplanQaReport, JobStageSnapshot } from '../shared/jobProgress';
import type { GenerateSchemeBDesignPlanParams } from '../hooks/useAiPipeline';
import { RENDER_STYLE_PRESETS, type RenderStyleId } from '../lib/renderPromptBuilder';

export interface DesignPlanStudioModalProps {
  open: boolean;
  plans: DesignPlanAsset[];
  proposals?: DesignProposal[];
  activeProposalId?: string | null;
  defaultStyleId?: RenderStyleId;
  initialPlanId?: string | null;
  originalFloorplanUrl?: string | null;
  activeCanvasPlanId?: string | null;
  jointParsingPlanId: string | null;
  isGenerating: boolean;
  generateProgress: string | null;
  generateStages?: JobStageSnapshot[];
  qaHistory?: FloorplanQaReport[];
  canGenerate: boolean;
  onClose: () => void;
  onJointParse: (plan: DesignPlanAsset) => void;
  onImportExternalPlan?: (file: File) => void;
  onDeletePlan: (plan: DesignPlanAsset) => void;
  onToggleCanvasUnderlay: (plan: DesignPlanAsset | null) => void;
  onLocateProposal?: (proposalId: string) => void;
  onGenerateSchemeB?: (params: GenerateSchemeBDesignPlanParams) => void;
  onRegenerate?: (count: number) => void;
}

function triggerImageDownload(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export const DesignPlanStudioModal: React.FC<DesignPlanStudioModalProps> = ({
  open,
  plans,
  proposals = [],
  activeProposalId,
  defaultStyleId = 'modern_minimal',
  initialPlanId,
  originalFloorplanUrl,
  activeCanvasPlanId,
  jointParsingPlanId,
  isGenerating,
  generateProgress,
  generateStages = [],
  qaHistory = [],
  canGenerate,
  onClose,
  onJointParse,
  onImportExternalPlan,
  onDeletePlan,
  onToggleCanvasUnderlay,
  onLocateProposal,
  onGenerateSchemeB,
  onRegenerate,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(initialPlanId || plans[0]?.id || null);
  const [compareMode, setCompareMode] = useState(false);
  const [splitRatio, setSplitRatio] = useState(50);
  const [zoom, setZoom] = useState(1);

  const [selectedProposalId, setSelectedProposalId] = useState<string>(
    activeProposalId || proposals[0]?.proposal_id || ''
  );
  const [selectedStyleId, setSelectedStyleId] = useState<RenderStyleId>(defaultStyleId);
  const [maxQaRetries, setMaxQaRetries] = useState<number>(2);
  const [moodboard, setMoodboard] = useState<{
    name: string;
    base64: string;
    mimeType: string;
    previewUrl: string;
  } | null>(null);
  const [showZoningPreview, setShowZoningPreview] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);
  const moodboardInputRef = useRef<HTMLInputElement | null>(null);
  const externalPlanInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (initialPlanId && plans.some((p) => p.id === initialPlanId)) {
      setSelectedId(initialPlanId);
    } else if (!selectedId || !plans.some((p) => p.id === selectedId)) {
      setSelectedId(plans[0]?.id || null);
    }
  }, [open, initialPlanId, plans, selectedId]);

  useEffect(() => {
    if (activeProposalId && proposals.some((p) => p.proposal_id === activeProposalId)) {
      setSelectedProposalId(activeProposalId);
    } else if (!selectedProposalId && proposals[0]?.proposal_id) {
      setSelectedProposalId(proposals[0].proposal_id);
    }
  }, [activeProposalId, proposals, selectedProposalId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowRight' && plans.length > 1) {
        const idx = plans.findIndex((p) => p.id === selectedId);
        const next = plans[(idx + 1 + plans.length) % plans.length];
        if (next) setSelectedId(next.id);
      } else if (e.key === 'ArrowLeft' && plans.length > 1) {
        const idx = plans.findIndex((p) => p.id === selectedId);
        const prev = plans[(idx - 1 + plans.length) % plans.length];
        if (prev) setSelectedId(prev.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, plans, selectedId]);

  if (!open) return null;

  const activePlan = plans.find((p) => p.id === selectedId) || plans[0] || null;
  const activeIndex = activePlan ? plans.findIndex((p) => p.id === activePlan.id) : -1;
  const isBusyParsing = Boolean(activePlan && jointParsingPlanId === activePlan.id);
  const isOnCanvas = Boolean(activePlan && activeCanvasPlanId === activePlan.id);

  const updateSplitFromClientX = (clientX: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitRatio(Math.max(4, Math.min(96, Math.round(pct * 10) / 10)));
  };

  const handleDownloadOne = (plan: DesignPlanAsset) => {
    const ext = plan.mimeType === 'image/jpeg' ? 'jpg' : plan.mimeType === 'image/webp' ? 'webp' : 'png';
    const safeName = plan.planName.replace(/[\\/:*?"<>|]/g, '_');
    triggerImageDownload(plan.imageDataUrl, `${safeName}_2D彩平图.${ext}`);
  };

  const handleDownloadAll = () => {
    plans.forEach((plan, idx) => {
      window.setTimeout(() => handleDownloadOne(plan), idx * 180);
    });
  };

  const handleMoodboardFile = async (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const m = /^data:([^;,]+);base64,(.*)$/i.exec(dataUrl);
      if (m?.[2]) {
        setMoodboard({
          name: file.name,
          mimeType: m[1].toLowerCase(),
          base64: m[2],
          previewUrl: dataUrl,
        });
      }
    };
    reader.readAsDataURL(file);
  };

  const triggerSchemeBGenerate = () => {
    if (onGenerateSchemeB) {
      onGenerateSchemeB({
        proposalId: selectedProposalId || undefined,
        styleId: selectedStyleId,
        moodboardBase64: moodboard?.base64,
        moodboardMimeType: moodboard?.mimeType,
        maxQaRetries,
        enableVisionQa: maxQaRetries > 0,
      });
    } else {
      onRegenerate?.(1);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      style={{ backgroundColor: 'rgba(18, 18, 16, 0.72)', backdropFilter: 'blur(6px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="2D 平面设计彩平图看图与对比台"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <input
        ref={moodboardInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleMoodboardFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={externalPlanInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && onImportExternalPlan) onImportExternalPlan(f);
          e.target.value = '';
        }}
      />

      <div
        className="w-full max-w-6xl h-[90vh] rounded-sm border shadow-2xl flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--surface-paper)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-primary)',
        }}
      >
        {/* Architectural Plate Header */}
        <div
          className="shrink-0 px-5 h-13 border-b flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--surface-card)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              className="px-2 py-0.5 rounded-xs font-mono text-[10px] font-semibold tracking-wider uppercase shrink-0"
              style={{
                backgroundColor: 'var(--card-blue-bg)',
                color: 'var(--card-blue)',
              }}
            >
              SCHEME B · 2D STUDIO
            </span>
            <h2 className="font-display text-sm sm:text-base font-bold truncate">
              {activePlan ? activePlan.planName : '强几何约束 2D 彩平工作台'}
            </h2>
            {activePlan && (
              <span
                className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-xs text-[10px] font-mono border shrink-0"
                style={{
                  backgroundColor: activePlan.proposalId ? 'var(--status-pass-bg)' : 'var(--surface-subtle)',
                  borderColor: activePlan.proposalId ? 'var(--status-pass)' : 'var(--border-hairline)',
                  color: activePlan.proposalId ? 'var(--status-pass)' : 'var(--ink-secondary)',
                }}
              >
                {activePlan.proposalId ? (
                  <>
                    <CheckCircle2 className="w-3 h-3" />
                    已绑定矢量方案
                  </>
                ) : (
                  '外部/草稿彩平'
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onImportExternalPlan && (
              <button
                type="button"
                onClick={() => externalPlanInputRef.current?.click()}
                className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-paper)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                <FileUp className="w-3.5 h-3.5" />
                导入外部彩平图
              </button>
            )}

            {plans.length > 1 && (
              <button
                type="button"
                onClick={handleDownloadAll}
                className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                style={{
                  backgroundColor: 'var(--surface-card)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                <Download className="w-3.5 h-3.5" />
                全部下载 ({plans.length})
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭彩平图看图台"
              className="w-8 h-8 rounded-sm flex items-center justify-center hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Drafting Workspace */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Left / Main Drafting Plate Viewer */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col studio-drafting-paper relative">
            {/* Floating Viewport Controls Bar */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-2 z-10 flex-wrap">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setCompareMode(false);
                    setShowZoningPreview(false);
                  }}
                  className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: !compareMode && !showZoningPreview ? 'var(--card-blue)' : 'var(--surface-card)',
                    borderColor: !compareMode && !showZoningPreview ? 'var(--card-blue)' : 'var(--border-hairline)',
                    color: !compareMode && !showZoningPreview ? '#FFFFFF' : 'var(--ink-primary)',
                  }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  彩平高清
                </button>
                {activePlan?.constraintPreviewUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompareMode(false);
                      setShowZoningPreview((v) => !v);
                    }}
                    className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: showZoningPreview ? 'var(--card-blue)' : 'var(--surface-card)',
                      borderColor: showZoningPreview ? 'var(--card-blue)' : 'var(--border-hairline)',
                      color: showZoningPreview ? '#FFFFFF' : 'var(--ink-primary)',
                    }}
                  >
                    <Layers className="w-3.5 h-3.5" />
                    约束色块图
                  </button>
                )}
                {originalFloorplanUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowZoningPreview(false);
                      setCompareMode((v) => !v);
                    }}
                    className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: compareMode ? 'var(--card-blue)' : 'var(--surface-card)',
                      borderColor: compareMode ? 'var(--card-blue)' : 'var(--border-hairline)',
                      color: compareMode ? '#FFFFFF' : 'var(--ink-primary)',
                    }}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    原图 / 彩平对比
                  </button>
                )}
              </div>

              <div
                className="inline-flex items-center rounded-sm border overflow-hidden"
                style={{
                  backgroundColor: 'var(--surface-card)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                  title="缩小"
                  className="w-7 h-7 flex items-center justify-center hover:opacity-75 cursor-pointer"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(1)}
                  title="重置 100%"
                  className="px-2 h-7 text-[11px] font-mono border-x cursor-pointer"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))}
                  title="放大"
                  className="w-7 h-7 flex items-center justify-center hover:opacity-75 cursor-pointer"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Plate Image Stage */}
            <div
              className="flex-1 min-h-0 overflow-auto flex items-center justify-center px-5 pb-5"
              onWheel={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  e.preventDefault();
                  const delta = e.deltaY < 0 ? 0.15 : -0.15;
                  setZoom((z) => Math.max(0.5, Math.min(2.5, Number((z + delta).toFixed(2)))));
                }
              }}
            >
              {activePlan ? (
                <div
                  className="relative rounded-xs border shadow-lg p-3 sm:p-4 transition-transform duration-150"
                  style={{
                    backgroundColor: 'var(--surface-card)',
                    borderColor: 'var(--border-hairline)',
                    transform: `scale(${zoom})`,
                    transformOrigin: 'center center',
                  }}
                >
                  <div
                    className="flex items-center justify-between text-[10px] font-mono pb-2 mb-2 border-b tracking-wider"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                  >
                    <span>
                      PLATE {String(activeIndex + 1).padStart(2, '0')} / {String(plans.length).padStart(2, '0')}
                    </span>
                    <span className="truncate max-w-[260px]">{activePlan.planName}</span>
                    <span>{showZoningPreview ? 'ZONING GUIDE' : 'ORTHOGRAPHIC 2D'}</span>
                  </div>

                  <div
                    ref={stageRef}
                    className="relative select-none overflow-hidden rounded-xs border max-h-[58vh]"
                    style={{ borderColor: 'var(--border-hairline)' }}
                    onPointerMove={(e) => {
                      if (compareMode && draggingSplitRef.current) {
                        updateSplitFromClientX(e.clientX);
                      }
                    }}
                    onPointerUp={() => {
                      draggingSplitRef.current = false;
                    }}
                    onPointerLeave={() => {
                      draggingSplitRef.current = false;
                    }}
                  >
                    <img
                      src={
                        showZoningPreview && activePlan.constraintPreviewUrl
                          ? activePlan.constraintPreviewUrl
                          : activePlan.imageDataUrl
                      }
                      alt={activePlan.planName}
                      draggable={false}
                      className="block max-h-[56vh] max-w-full w-auto h-auto object-contain"
                    />

                    {compareMode && originalFloorplanUrl && (
                      <>
                        <img
                          src={originalFloorplanUrl}
                          alt="原始户型底图"
                          draggable={false}
                          className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                          style={{
                            clipPath: `inset(0 ${100 - splitRatio}% 0 0)`,
                            backgroundColor: 'var(--surface-card)',
                          }}
                        />
                        <div
                          className="absolute top-0 bottom-0 w-0.5 cursor-ew-resize"
                          style={{
                            left: `${splitRatio}%`,
                            backgroundColor: 'var(--card-blue)',
                          }}
                          onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            draggingSplitRef.current = true;
                            updateSplitFromClientX(e.clientX);
                          }}
                        >
                          <div
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full border shadow-md flex items-center justify-center text-white"
                            style={{
                              backgroundColor: 'var(--card-blue)',
                              borderColor: '#FFFFFF',
                            }}
                          >
                            <Columns2 className="w-3.5 h-3.5" />
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-center space-y-2 py-16">
                  <p className="font-display text-base font-semibold">暂无已保存的 2D 彩平图</p>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    在右侧选择矢量布局方案与装修风格，即可生成严格 90° 正投影 2D 彩平图。
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Right Sidebar: Scheme B Generator Config + QA Report + Saved Plate List */}
          <aside
            className="w-full lg:w-88 shrink-0 border-t lg:border-t-0 lg:border-l flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--surface-card)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {/* Scheme B Generator Controls */}
            {canGenerate && (
              <div
                className="p-3.5 border-b space-y-2.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase tracking-wider text-blue-600 font-semibold">
                    方案 B · 强约束彩平生成
                  </span>
                  <span className="text-[10px] font-mono" style={{ color: 'var(--ink-secondary)' }}>
                    SSOT -&gt; 2K
                  </span>
                </div>

                {proposals.length > 0 && (
                  <select
                    value={selectedProposalId}
                    onChange={(e) => setSelectedProposalId(e.target.value)}
                    aria-label="选择目标矢量方案"
                    className="w-full h-7.5 px-2 text-xs rounded-sm border focus:outline-none"
                    style={{
                      backgroundColor: 'var(--surface-paper)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    {proposals.map((p) => (
                      <option key={p.proposal_id} value={p.proposal_id}>
                        {p.proposal_name}（{p.furniture_blocks.length} 件家具）
                      </option>
                    ))}
                  </select>
                )}

                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={selectedStyleId}
                    onChange={(e) => setSelectedStyleId(e.target.value as RenderStyleId)}
                    aria-label="选择彩平图风格"
                    className="h-7.5 px-2 text-xs rounded-sm border focus:outline-none"
                    style={{
                      backgroundColor: 'var(--surface-paper)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    {RENDER_STYLE_PRESETS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>

                  <select
                    value={maxQaRetries}
                    onChange={(e) => setMaxQaRetries(Number(e.target.value))}
                    aria-label="QA 自动修正重试次数"
                    className="h-7.5 px-2 text-xs rounded-sm border focus:outline-none"
                    style={{
                      backgroundColor: 'var(--surface-paper)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <option value={2}>QA 质检重试 ≤2次</option>
                    <option value={1}>QA 质检重试 ≤1次</option>
                    <option value={0}>仅像素校验 (省Token)</option>
                  </select>
                </div>

                {/* Optional Moodboard upload */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => moodboardInputRef.current?.click()}
                    className="flex-1 h-7 px-2 rounded-sm border text-[11px] flex items-center justify-center gap-1 cursor-pointer truncate"
                    style={{
                      backgroundColor: 'var(--surface-paper)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <FileUp className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      {moodboard ? `参考色卡: ${moodboard.name}` : '可选上传 Moodboard 参考图'}
                    </span>
                  </button>
                  {moodboard && (
                    <button
                      type="button"
                      onClick={() => setMoodboard(null)}
                      title="清除参考图"
                      className="w-7 h-7 rounded-sm border flex items-center justify-center cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={triggerSchemeBGenerate}
                  className="w-full h-8.5 px-3 rounded-sm text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: 'var(--card-blue)' }}
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span className="truncate">{generateProgress || '生成中...'}</span>
                    </>
                  ) : (
                    <>
                      <Wand2 className="w-3.5 h-3.5" />
                      按矢量布局渲染 2D 彩平图
                    </>
                  )}
                </button>

                {generateStages.length > 0 && (isGenerating || qaHistory.length > 0) && (
                  <div
                    className="p-2 rounded-sm border space-y-1 text-[10px]"
                    style={{
                      backgroundColor: 'var(--surface-paper)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {generateStages.map((st) => (
                      <div key={st.id} className="flex items-center justify-between gap-1">
                        <span
                          className={`truncate ${
                            st.status === 'completed'
                              ? 'text-emerald-600'
                              : st.status === 'running'
                                ? 'text-blue-600 font-medium'
                                : 'opacity-65'
                          }`}
                          title={st.detail || st.label}
                        >
                          {st.status === 'completed' ? '✓ ' : st.status === 'running' ? '◌ ' : '· '}
                          {st.detail || st.label}
                        </span>
                        {typeof st.durationMs === 'number' && (
                          <span className="font-mono text-[9px] opacity-60 shrink-0">
                            {(st.durationMs / 1000).toFixed(1)}s
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Active Plan Metadata & QA Badge */}
            {activePlan && (
              <div
                className="p-3.5 border-b space-y-2.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {typeof activePlan.qaScore === 'number' && (
                  <div
                    className="p-2 rounded-sm border flex items-center justify-between gap-2 text-[11px]"
                    style={{
                      backgroundColor: activePlan.qaPassed
                        ? 'var(--status-pass-bg)'
                        : 'var(--surface-subtle)',
                      borderColor: activePlan.qaPassed
                        ? 'var(--status-pass)'
                        : 'var(--border-hairline)',
                      color: activePlan.qaPassed ? 'var(--status-pass)' : 'var(--ink-primary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-1 font-medium truncate">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{activePlan.qaReportSummary || `QA ${activePlan.qaScore}/100`}</span>
                    </span>
                  </div>
                )}

                {activePlan.degradationApplied && activePlan.degradationApplied.length > 0 && (
                  <div className="text-[10px] font-mono opacity-70 truncate" title={activePlan.degradationApplied.join(', ')}>
                    能力适配：{activePlan.degradationApplied.join(', ')}
                  </div>
                )}

                <p className="text-[11px] leading-relaxed opacity-85">
                  {activePlan.directionFocus || '严格对齐原始承重墙与外窗轮廓生成的正投影 2D 平面布置彩平图。'}
                </p>

                <div className="space-y-1.5">
                  {activePlan.proposalId && onLocateProposal && (
                    <button
                      type="button"
                      onClick={() => {
                        onLocateProposal(activePlan.proposalId!);
                        onClose();
                      }}
                      className="w-full h-8 px-3 rounded-sm border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--status-pass-bg)',
                        borderColor: 'var(--status-pass)',
                        color: 'var(--status-pass)',
                      }}
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                      切换到关联 BIM 方案
                    </button>
                  )}

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleCanvasUnderlay(isOnCanvas ? null : activePlan)}
                      className="h-8 px-2 rounded-sm border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: isOnCanvas ? 'var(--card-blue-bg)' : 'var(--surface-paper)',
                        borderColor: isOnCanvas ? 'var(--card-blue)' : 'var(--border-hairline)',
                        color: isOnCanvas ? 'var(--card-blue)' : 'var(--ink-primary)',
                      }}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      {isOnCanvas ? '取消叠放' : '叠放到画布'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadOne(activePlan)}
                      className="h-8 px-2 rounded-sm border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: 'var(--surface-paper)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      下载高清图
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={Boolean(jointParsingPlanId)}
                      onClick={() => onJointParse(activePlan)}
                      className="text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      style={{ color: 'var(--card-blue)' }}
                    >
                      {isBusyParsing ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      {isBusyParsing ? '反解析中...' : '反解析为新 BIM 方案'}
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeletePlan(activePlan)}
                      className="text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                      style={{ color: 'var(--card-red)' }}
                    >
                      <Trash2 className="w-3 h-3" />
                      删除
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Saved Plate List */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="text-[10px] font-mono uppercase tracking-wider" style={{ color: 'var(--ink-secondary)' }}>
                  项目彩平图库 ({plans.length})
                </span>
                <span className="text-[10px]" style={{ color: 'var(--ink-secondary)' }}>
                  ← → 切换
                </span>
              </div>

              {plans.map((plan, idx) => {
                const isSelected = activePlan?.id === plan.id;
                const onCanvas = activeCanvasPlanId === plan.id;
                return (
                  <button
                    key={plan.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(plan.id);
                      setZoom(1);
                    }}
                    className="w-full text-left p-2 rounded-sm border flex items-center gap-2.5 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isSelected ? 'var(--card-blue-bg)' : 'var(--surface-paper)',
                      borderColor: isSelected ? 'var(--card-blue)' : 'var(--border-hairline)',
                    }}
                  >
                    <img
                      src={plan.imageDataUrl}
                      alt={plan.planName}
                      className="w-16 h-12 object-cover rounded-xs border shrink-0 bg-white"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold truncate">{plan.planName}</span>
                        <span className="font-mono text-[10px] opacity-60 shrink-0">
                          #{String(idx + 1).padStart(2, '0')}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="text-[10px] px-1.5 py-0.2 rounded-xs font-mono"
                          style={{
                            backgroundColor: plan.proposalId ? 'var(--status-pass-bg)' : 'var(--surface-subtle)',
                            color: plan.proposalId ? 'var(--status-pass)' : 'var(--ink-secondary)',
                          }}
                        >
                          {plan.proposalId ? '已绑定 BIM' : '草稿'}
                        </span>
                        {typeof plan.qaScore === 'number' && (
                          <span className="text-[10px] font-mono opacity-75">
                            QA {plan.qaScore}
                          </span>
                        )}
                        {onCanvas && (
                          <span
                            className="text-[10px] px-1.5 py-0.2 rounded-xs font-mono"
                            style={{
                              backgroundColor: 'var(--card-blue-bg)',
                              color: 'var(--card-blue)',
                            }}
                          >
                            画布叠放中
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};

export default DesignPlanStudioModal;
