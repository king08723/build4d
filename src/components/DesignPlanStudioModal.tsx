import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Columns2,
  Download,
  Eye,
  Layers,
  Loader2,
  Maximize2,
  Sparkles,
  Trash2,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { DesignPlanAsset } from '../shared/bimSchema';

export interface DesignPlanStudioModalProps {
  open: boolean;
  plans: DesignPlanAsset[];
  initialPlanId?: string | null;
  originalFloorplanUrl?: string | null;
  activeCanvasPlanId?: string | null;
  jointParsingPlanId: string | null;
  isGenerating: boolean;
  generateProgress: string | null;
  canGenerate: boolean;
  onClose: () => void;
  onJointParse: (plan: DesignPlanAsset) => void;
  onDeletePlan: (plan: DesignPlanAsset) => void;
  onToggleCanvasUnderlay: (plan: DesignPlanAsset | null) => void;
  onLocateProposal?: (proposalId: string) => void;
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
  initialPlanId,
  originalFloorplanUrl,
  activeCanvasPlanId,
  jointParsingPlanId,
  isGenerating,
  generateProgress,
  canGenerate,
  onClose,
  onJointParse,
  onDeletePlan,
  onToggleCanvasUnderlay,
  onLocateProposal,
  onRegenerate,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(initialPlanId || plans[0]?.id || null);
  const [compareMode, setCompareMode] = useState(false);
  const [splitRatio, setSplitRatio] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [regenCount, setRegenCount] = useState(2);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (initialPlanId && plans.some((p) => p.id === initialPlanId)) {
      setSelectedId(initialPlanId);
    } else if (!selectedId || !plans.some((p) => p.id === selectedId)) {
      setSelectedId(plans[0]?.id || null);
    }
  }, [open, initialPlanId, plans, selectedId]);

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
      <div
        className="w-full max-w-6xl h-[88vh] rounded-sm border shadow-2xl flex flex-col overflow-hidden"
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
              2D PLATE STUDIO
            </span>
            <h2 className="font-display text-sm sm:text-base font-bold truncate">
              {activePlan ? activePlan.planName : '2D 平面设计彩平图册'}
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
                    已联解析并锁定保留
                  </>
                ) : (
                  '最新草稿 · 随项目保存'
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {canGenerate && onRegenerate && (
              <div
                className="hidden sm:inline-flex items-center rounded-sm border overflow-hidden"
                style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--surface-paper)' }}
              >
                <select
                  value={regenCount}
                  onChange={(e) => setRegenCount(Number(e.target.value))}
                  aria-label="重新生成彩平图数量"
                  className="h-7 px-1.5 text-[11px] font-mono bg-transparent border-r focus:outline-none cursor-pointer"
                  style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-primary)' }}
                >
                  <option value={1}>1 张</option>
                  <option value={2}>2 张</option>
                  <option value={3}>3 张</option>
                </select>
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => onRegenerate(regenCount)}
                  className="h-7 px-2.5 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  style={{ color: 'var(--card-blue)' }}
                >
                  {isGenerating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                  {isGenerating ? generateProgress || '生成中...' : '重新生成草稿'}
                </button>
              </div>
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

        {/* Main Drafting Workspace: Asymmetric Plate Stage + Right Plate Sheet Sidebar */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Left / Main Drafting Plate Viewer */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col studio-drafting-paper relative">
            {/* Floating Viewport Controls Bar */}
            <div className="px-4 py-2.5 flex items-center justify-between gap-2 z-10">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCompareMode(false)}
                  className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: !compareMode ? 'var(--card-blue)' : 'var(--surface-card)',
                    borderColor: !compareMode ? 'var(--card-blue)' : 'var(--border-hairline)',
                    color: !compareMode ? '#FFFFFF' : 'var(--ink-primary)',
                  }}
                >
                  <Eye className="w-3.5 h-3.5" />
                  单图高清
                </button>
                {originalFloorplanUrl && (
                  <button
                    type="button"
                    onClick={() => setCompareMode(true)}
                    className="h-7 px-2.5 rounded-sm border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
                    style={{
                      backgroundColor: compareMode ? 'var(--card-blue)' : 'var(--surface-card)',
                      borderColor: compareMode ? 'var(--card-blue)' : 'var(--border-hairline)',
                      color: compareMode ? '#FFFFFF' : 'var(--ink-primary)',
                    }}
                  >
                    <Columns2 className="w-3.5 h-3.5" />
                    原图 / 彩平分屏对比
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
                  {/* Architectural Plate Corner Stamp */}
                  <div
                    className="flex items-center justify-between text-[10px] font-mono pb-2 mb-2 border-b tracking-wider"
                    style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
                  >
                    <span>
                      PLATE {String(activeIndex + 1).padStart(2, '0')} / {String(plans.length).padStart(2, '0')}
                    </span>
                    <span className="truncate max-w-[260px]">{activePlan.planName}</span>
                    <span>ORTHOGRAPHIC 2D</span>
                  </div>

                  {/* Image / Split Curtain Container */}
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
                      src={activePlan.imageDataUrl}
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
                        <span
                          className="absolute top-2 left-2 px-2 py-0.5 rounded-xs text-[10px] font-mono font-semibold text-white pointer-events-none"
                          style={{ backgroundColor: 'rgba(28, 27, 24, 0.72)' }}
                        >
                          原始底图
                        </span>
                        <span
                          className="absolute top-2 right-2 px-2 py-0.5 rounded-xs text-[10px] font-mono font-semibold text-white pointer-events-none"
                          style={{ backgroundColor: 'var(--card-blue)' }}
                        >
                          2D 彩平图
                        </span>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-center space-y-2 py-16">
                  <p className="font-display text-base font-semibold">暂无已保存的 2D 彩平图</p>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    上传原始户型图后，点击上方「重新生成草稿」即可生成正投影彩平方案。
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Right Editorial Metadata, Actions & Plate Filmstrip */}
          <aside
            className="w-full lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-l flex flex-col overflow-hidden"
            style={{
              backgroundColor: 'var(--surface-card)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {activePlan && (
              <div
                className="p-4 border-b space-y-3"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="space-y-1">
                  <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: 'var(--ink-secondary)' }}>
                    设计方向说明
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
                    {activePlan.directionFocus || '严格对齐原始承重墙与外窗轮廓生成的正投影 2D 平面布置彩平图。'}
                  </p>
                </div>

                {/* Primary Actions */}
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    disabled={Boolean(jointParsingPlanId)}
                    onClick={() => onJointParse(activePlan)}
                    className="w-full h-9 px-3 rounded-sm text-xs font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-opacity hover:opacity-95"
                    style={{ backgroundColor: 'var(--card-blue)' }}
                  >
                    {isBusyParsing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {isBusyParsing
                      ? '正在双图对齐联解析为 BIM...'
                      : activePlan.proposalId
                        ? '重新联解析为新 BIM 方案'
                        : '双图联解析为可施工 BIM'}
                  </button>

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
                      切换到已生成的 BIM 方案
                    </button>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => onToggleCanvasUnderlay(isOnCanvas ? null : activePlan)}
                      className="h-8 px-2.5 rounded-sm border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
                      style={{
                        backgroundColor: isOnCanvas ? 'var(--card-blue-bg)' : 'var(--surface-paper)',
                        borderColor: isOnCanvas ? 'var(--card-blue)' : 'var(--border-hairline)',
                        color: isOnCanvas ? 'var(--card-blue)' : 'var(--ink-primary)',
                      }}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      {isOnCanvas ? '取消画布叠放' : '叠放到 CAD 画布'}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDownloadOne(activePlan)}
                      className="h-8 px-2.5 rounded-sm border text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer"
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

                  <button
                    type="button"
                    onClick={() => onDeletePlan(activePlan)}
                    className="w-full h-7 px-2.5 rounded-sm text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer hover:opacity-80"
                    style={{ color: 'var(--card-red)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    删除此彩平图
                  </button>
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
                  方向键 ← → 切换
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
                          {plan.proposalId ? '已转 BIM' : '草稿'}
                        </span>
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
