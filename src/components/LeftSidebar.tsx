import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  DoorOpen,
  Eye,
  EyeOff,
  FileUp,
  Hammer,
  HelpCircle,
  Layers,
  Lightbulb,
  Loader2,
  Lock,
  Maximize2,
  Minus,
  MousePointer2,
  PenLine,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sofa,
  Sparkles,
  Square,
  Unlock,
  Wind,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  CAD_LAYERS,
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type BimDocument,
  type CadLayerId,
  type ComplianceReport,
  type CrossDisciplineClash,
  type DesignProposal,
  type ExportSheetId,
  type HvacVentKind,
  type LuminaireKind,
  type OpeningType,
  type Point2D,
  type ProposalMepPointKind,
  type SelectedEntity,
  type SiteChecklistItem,
  type WorkflowStage,
} from '../shared/bimSchema';
import { MAX_HISTORY_PROPOSALS } from '../hooks/useAiPipeline';
import { CAD_BLOCK_LIBRARY } from '../shared/cadBlocks';
import type { CvPreAnalysisResult } from '../lib/cvPreAnalyzer';
import type { JobStageSnapshot } from '../shared/jobProgress';
import type { ParsePipelineMeta } from '../store/useWorkflowStore';
import type { RectificationStats } from '../lib/floorplanRectifier';
import type { SyncTargetSheet } from '../lib/constructionSync';
import type { DxfExportOptions } from '../lib/dxfExporter';
import type { BoqCalculationSettings, BoqPricingTier } from '../lib/boqCalculator';
import type { BimIssue, BimQuickFix, BimVerifyAction } from '../lib/rules';
import { DEFAULT_OPENING_SPECS, OPENING_TYPE_LIST } from '../lib/baseEditorHelpers';
import type { ProofingTool } from './CadCanvas';
import { TriColorAuditPanel } from './TriColorAuditPanel';

export type LeftDrawerTab = 'import' | 'ai' | 'audit' | 'layers';

interface LeftSidebarProps {
  stage: WorkflowStage;
  isOpen: boolean;
  onToggleOpen: (open: boolean) => void;
  activeTab: LeftDrawerTab;
  onSelectTab: (tab: LeftDrawerTab) => void;
  document: BimDocument;
  activeProposalId: string | null;
  onSelectProposal: (id: string) => void;
  onDeleteHistoryProposal?: (id: string) => void;
  visibleLayers: Record<CadLayerId, boolean>;
  onToggleLayer: (id: CadLayerId) => void;
  activeTool: ProofingTool;
  onSelectTool: (tool: ProofingTool) => void;
  onToggleBaselineLock: () => void;
  // Stage 1 CV + Gemini Vision props
  cvResult: CvPreAnalysisResult | null;
  isParsing: boolean;
  parseProgress?: string | null;
  parseStages?: JobStageSnapshot[];
  parseMeta?: ParsePipelineMeta | null;
  parseError: string | null;
  rectificationStats: RectificationStats | null;
  onUploadFile: (file: File) => void;
  onRunHybridParse: () => Promise<boolean>;
  // Stage 2 AI Spatial Planning props
  clientBrief: string;
  onClientBriefChange: (val: string) => void;
  isGeneratingProposals: boolean;
  designProgress?: string | null;
  designError: string | null;
  onGenerateProposals: () => void;
  complianceReport: ComplianceReport | null;
  onAutoSolveCollisions: () => void;
  onFocusPoint: (pt: Point2D) => void;
  onFocusIssue?: (pt?: Point2D, entity?: SelectedEntity) => void;
  onExecuteQuickFix?: (quickFix: BimQuickFix) => void;
  onVerifyMeasurement?: (verifyAction: BimVerifyAction, measuredValue: number) => void;
  onToggleChecklistItem?: (
    allRuleItems: SiteChecklistItem[],
    itemId: string,
    patch: { checked?: boolean; verifiedNote?: string }
  ) => void;
  onWaiveIssue?: (issue: BimIssue, reason: string) => void;
  onUnwaiveIssue?: (issueId: string) => void;
  showRenovationOverlay: boolean;
  onToggleRenovationOverlay: (val: boolean) => void;
  showMepOverlay: boolean;
  onToggleMepOverlay: (val: boolean) => void;
  pendingFurnitureBlock: string;
  onSelectPendingFurnitureBlock: (blockName: string) => void;
  pendingMepKind: ProposalMepPointKind;
  onSelectPendingMepKind: (kind: ProposalMepPointKind) => void;
  designSheet?: ExportSheetId;
  pendingHvacKind?: HvacVentKind;
  onSelectPendingHvacKind?: (kind: HvacVentKind) => void;
  pendingLuminaireKind?: LuminaireKind;
  onSelectPendingLuminaireKind?: (kind: LuminaireKind) => void;
  onAutoGenerateMepPoints: (preserveManual: boolean, targetSheet?: SyncTargetSheet) => void;
  isConstructionStale?: boolean;
  linkFurnitureMove?: boolean;
  onToggleLinkFurnitureMove?: (val: boolean) => void;
  crossClashes?: CrossDisciplineClash[];
  onFocusClash?: (clash: CrossDisciplineClash) => void;
  onGoToBaselineStage?: () => void;
  newDoorType: 'door' | 'sliding_door';
  onNewDoorTypeChange: (t: 'door' | 'sliding_door') => void;
  pendingOpeningType?: OpeningType;
  onPendingOpeningTypeChange?: (t: OpeningType) => void;
  canUndo: boolean;
  canRedo: boolean;
  canResetProposal: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onResetProposal: () => void;
  // Stage 3 BOQ props
  boqSettings: BoqCalculationSettings;
  onUpdateBoqSettings: (patch: Partial<BoqCalculationSettings>) => void;
  boqCustomPriceCount: number;
  onResetBoqPrices: () => void;
  onGoToDesignStage?: () => void;
  // Export props (also accessible in top bar popover)
  dxfOptions: DxfExportOptions;
  onDxfOptionsChange: (next: DxfExportOptions) => void;
  showQuadPreview?: boolean;
  onToggleQuadPreview?: (val: boolean) => void;
  onDownloadDxf: () => void;
  onDownloadJson: () => void;
  onOpenCodeModal: () => void;
}

const BRIEF_TAGS = [
  'LDK 餐厨一体',
  '卫浴干湿分离',
  '独立书房客卧',
  '通顶收纳',
  '主卧衣帽间',
];

const PLACEMENT_TOOLS: ProofingTool[] = [
  'add_opening',
  'place_furniture',
  'add_door',
  'place_mep_point',
  'place_hvac_vent',
  'place_luminaire',
];

interface RailIconButtonProps {
  label: string;
  shortcut?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}

const RailIconButton: React.FC<RailIconButtonProps> = ({
  label,
  shortcut,
  active = false,
  disabled = false,
  onClick,
  className,
  children,
}) => (
  <div className="relative group">
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      className={
        className ??
        `w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
          active
            ? 'bg-blue-600 text-white'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
        }`
      }
    >
      {children}
    </button>
    <div
      role="tooltip"
      className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2.5 z-30 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-150 ease-out whitespace-nowrap px-2 py-1 rounded-md bg-slate-900 text-white text-[11px] font-medium shadow-md flex items-center gap-1.5"
    >
      <span>{label}</span>
      {shortcut && (
        <kbd className="px-1 py-px text-[10px] font-mono bg-white/15 text-slate-200 rounded">
          {shortcut}
        </kbd>
      )}
    </div>
  </div>
);

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  stage,
  isOpen,
  onToggleOpen,
  activeTab,
  onSelectTab,
  document,
  activeProposalId,
  onSelectProposal,
  onDeleteHistoryProposal,
  visibleLayers,
  onToggleLayer,
  activeTool,
  onSelectTool,
  onToggleBaselineLock,
  cvResult,
  isParsing,
  parseProgress,
  parseStages = [],
  parseMeta,
  parseError,
  rectificationStats,
  onUploadFile,
  onRunHybridParse,
  clientBrief,
  onClientBriefChange,
  isGeneratingProposals,
  designProgress,
  designError,
  onGenerateProposals,
  complianceReport,
  onAutoSolveCollisions,
  onFocusPoint,
  onFocusIssue,
  onExecuteQuickFix,
  onVerifyMeasurement,
  onToggleChecklistItem,
  onWaiveIssue,
  onUnwaiveIssue,
  showRenovationOverlay,
  onToggleRenovationOverlay,
  showMepOverlay,
  onToggleMepOverlay,
  pendingFurnitureBlock,
  onSelectPendingFurnitureBlock,
  pendingMepKind,
  onSelectPendingMepKind,
  designSheet = 'layout',
  pendingHvacKind = 'supply_return',
  onSelectPendingHvacKind,
  pendingLuminaireKind = 'downlight',
  onSelectPendingLuminaireKind,
  onAutoGenerateMepPoints,
  isConstructionStale = false,
  linkFurnitureMove = true,
  onToggleLinkFurnitureMove,
  crossClashes = [],
  onFocusClash,
  onGoToBaselineStage,
  newDoorType,
  onNewDoorTypeChange,
  pendingOpeningType = 'window',
  onPendingOpeningTypeChange,
  canResetProposal,
  onResetProposal,
  boqSettings,
  onUpdateBoqSettings,
  boqCustomPriceCount,
  onResetBoqPrices,
  onGoToDesignStage,
  showQuadPreview = false,
  onToggleQuadPreview,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [semanticLightboxOpen, setSemanticLightboxOpen] = useState(false);

  const liveSemanticPreviewUrl =
    parseMeta?.semanticPreviewDataUrl ||
    parseStages.find((st) => st.previewDataUrl)?.previewDataUrl ||
    null;

  useEffect(() => {
    if (!semanticLightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSemanticLightboxOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [semanticLightboxOpen]);

  const isLocked = Boolean(document.meta.baseline_locked);
  const hasWalls = document.base_structure.walls.length > 0;
  const hasProposals = document.design_proposals.length > 0;
  const activeProposal =
    document.design_proposals.find((p) => p.proposal_id === activeProposalId) ||
    document.design_proposals[0] ||
    null;
  const historyProposals = activeProposal
    ? document.design_proposals
        .filter((p) => p.proposal_id !== activeProposal.proposal_id)
        .slice(0, MAX_HISTORY_PROPOSALS)
    : [];
  const isHistoryFull = historyProposals.length >= MAX_HISTORY_PROPOSALS;

  const mepPoints = activeProposal?.mep_points || [];
  const elecCount = mepPoints.filter((p) => p.system === 'electrical').length;
  const plumbCount = mepPoints.length - elecCount;
  const loadCount = document.base_structure.walls.filter((w) => w.is_load_bearing).length;
  const nonLoadCount = document.base_structure.walls.length - loadCount;
  const visibleLayerCount = CAD_LAYERS.filter((l) => visibleLayers[l.id]).length;

  const complianceAlerts = (complianceReport?.failCount || 0) + (complianceReport?.warnCount || 0);
  const totalAlerts = complianceAlerts + crossClashes.length;

  const [generatorOpen, setGeneratorOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFullModalOpen, setHistoryFullModalOpen] = useState(false);
  const [pendingSwitchId, setPendingSwitchId] = useState<string | null>(null);

  useEffect(() => {
    if (!historyFullModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryFullModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyFullModalOpen]);
  const [infoPopover, setInfoPopover] = useState<{
    proposalId: string;
    displayTitle: string;
    isCurrent: boolean;
    top: number;
    left: number;
    pinned: boolean;
  } | null>(null);
  const infoPopoverRef = useRef<HTMLDivElement | null>(null);
  const infoCloseTimerRef = useRef<number | null>(null);
  const [furnCategory, setFurnCategory] = useState<'all' | 'living' | 'bedroom' | 'wet' | 'storage'>('all');
  const [toolPopoverDismissed, setToolPopoverDismissed] = useState(false);

  const clearInfoCloseTimer = () => {
    if (infoCloseTimerRef.current !== null) {
      window.clearTimeout(infoCloseTimerRef.current);
      infoCloseTimerRef.current = null;
    }
  };

  const scheduleCloseUnpinnedPopover = () => {
    clearInfoCloseTimer();
    infoCloseTimerRef.current = window.setTimeout(() => {
      setInfoPopover((prev) => (prev && !prev.pinned ? null : prev));
    }, 120);
  };

  const openProposalInfoPopover = (
    el: HTMLElement,
    prop: DesignProposal,
    displayTitle: string,
    isCurrent: boolean,
    pinned: boolean
  ) => {
    clearInfoCloseTimer();
    const rect = el.getBoundingClientRect();
    const popoverWidth = 256;
    const margin = 12;
    const preferredLeft = rect.right + 10;
    const left =
      preferredLeft + popoverWidth <= window.innerWidth - margin
        ? preferredLeft
        : Math.max(margin, rect.left - popoverWidth - 10);
    const estimatedHeight = 140;
    const top = Math.min(
      Math.max(margin, rect.top - 8),
      Math.max(margin, window.innerHeight - estimatedHeight - margin)
    );
    setInfoPopover({
      proposalId: prop.proposal_id,
      displayTitle,
      isCurrent,
      top,
      left,
      pinned,
    });
  };

  useEffect(() => {
    return () => clearInfoCloseTimer();
  }, []);

  useEffect(() => {
    if (!infoPopover && !pendingSwitchId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setInfoPopover(null);
        setPendingSwitchId(null);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!infoPopover) return;
      const target = e.target as Node | null;
      if (infoPopoverRef.current && target && infoPopoverRef.current.contains(target)) {
        return;
      }
      if (target instanceof Element && target.closest('[data-proposal-info-trigger="true"]')) {
        return;
      }
      setInfoPopover(null);
    };
    const onScrollOrResize = () => {
      if (infoPopover) setInfoPopover(null);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [infoPopover, pendingSwitchId]);

  const activeInfoProposal = infoPopover
    ? document.design_proposals.find((p) => p.proposal_id === infoPopover.proposalId) || null
    : null;

  const formatProposalTitle = (prop: DesignProposal, indexInDoc: number): string => {
    const raw = (prop.proposal_name || '').trim();
    const codeLetter = String.fromCharCode(65 + (indexInDoc % 26));
    const fallbackPrefix = `方案${codeLetter}`;
    if (!raw) return `${fallbackPrefix}：未命名方案`;
    if (/^(方案\s*[A-Za-z0-9]+|[A-Z]\d*)[：:\s-]/.test(raw)) {
      return raw;
    }
    return `${fallbackPrefix}：${raw}`;
  };

  useEffect(() => {
    setToolPopoverDismissed(false);
  }, [activeTool]);

  const handleRailDrawerClick = (tab: LeftDrawerTab) => {
    if (isOpen && activeTab === tab) {
      onToggleOpen(false);
    } else {
      onSelectTab(tab);
      onToggleOpen(true);
    }
  };

  const handleRailToolClick = (tool: ProofingTool) => {
    onSelectTool(tool);
    if (PLACEMENT_TOOLS.includes(tool)) {
      setToolPopoverDismissed(false);
      // Close the left drawer so the compact contextual picker sits cleanly beside the rail
      if (isOpen) onToggleOpen(false);
    }
  };

  // =========================================================================
  // STAGE 3: BOQ COLLAPSIBLE PARAMETER DRAWER
  // =========================================================================
  if (stage === 'boq') {
    if (!isOpen) return null;
    return (
      <aside className="w-[264px] h-full shrink-0 bg-white border-r border-slate-200/80 flex flex-col overflow-hidden">
        <div className="h-10 px-3.5 border-b border-slate-200/80 flex items-center justify-between shrink-0">
          <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
            算量参数
          </span>
          <button
            type="button"
            onClick={() => onToggleOpen(false)}
            title="收起面板 ([)"
            className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-4">
          {/* Finalized Proposal (read-only in Stage 3) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>当前方案</span>
              {onGoToDesignStage && (
                <button
                  type="button"
                  onClick={onGoToDesignStage}
                  className="text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                >
                  平面图
                </button>
              )}
            </div>
            <div className="h-7 px-2 rounded border border-blue-600/35 bg-blue-50/40 text-[11px] flex items-center justify-between gap-1.5">
              <span className="font-medium text-slate-900 truncate">
                {activeProposal ? activeProposal.proposal_name : '尚未生成方案'}
              </span>
              {activeProposal && (
                <span className="px-1 py-px text-[9px] font-semibold bg-blue-50 text-blue-700 border border-blue-600/40 rounded-xs shrink-0">
                  当前
                </span>
              )}
            </div>
          </div>

          {/* Geometry Parameters */}
          <div className="pt-3 border-t border-slate-200/80 space-y-2.5">
            <div className="text-[11px] font-medium text-slate-500">几何基准 (mm)</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">层高</span>
                <input
                  type="number"
                  min={2200}
                  max={4500}
                  step={50}
                  value={boqSettings.slabHeightMm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 2200) {
                      onUpdateBoqSettings({ slabHeightMm: v });
                    }
                  }}
                  className="w-full h-7 px-2 text-xs font-mono tabular-nums bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">地厚</span>
                <input
                  type="number"
                  min={0}
                  max={200}
                  step={10}
                  value={boqSettings.floorBuildupMm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0) {
                      onUpdateBoqSettings({ floorBuildupMm: v });
                    }
                  }}
                  className="w-full h-7 px-2 text-xs font-mono tabular-nums bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">衣柜高</span>
                <input
                  type="number"
                  min={1800}
                  max={3200}
                  step={50}
                  value={boqSettings.wardrobeHeightMm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 1800) {
                      onUpdateBoqSettings({ wardrobeHeightMm: v });
                    }
                  }}
                  className="w-full h-7 px-2 text-xs font-mono tabular-nums bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-slate-500 block">防水高</span>
                <input
                  type="number"
                  min={300}
                  max={3000}
                  step={100}
                  value={boqSettings.bathWaterproofHeightMm}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 300) {
                      onUpdateBoqSettings({ bathWaterproofHeightMm: v });
                    }
                  }}
                  className="w-full h-7 px-2 text-xs font-mono tabular-nums bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600"
                />
              </label>
            </div>

            <label className="space-y-1 block pt-1">
              <div className="flex items-center justify-between text-[11px] text-slate-500">
                <span>管理费率</span>
                <span className="font-mono tabular-nums text-slate-800 font-medium">
                  {boqSettings.managementFeePercent}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={15}
                step={1}
                value={boqSettings.managementFeePercent}
                onChange={(e) => onUpdateBoqSettings({ managementFeePercent: Number(e.target.value) })}
                className="w-full accent-blue-600 cursor-pointer"
              />
            </label>

            <div className="space-y-1.5 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={boqSettings.deductSkirtingBehindTallCabinets}
                  onChange={(e) =>
                    onUpdateBoqSettings({ deductSkirtingBehindTallCabinets: e.target.checked })
                  }
                  className="rounded border-slate-300 accent-blue-600"
                />
                扣柜背踢脚线
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={boqSettings.includeMepAndLighting}
                  onChange={(e) => onUpdateBoqSettings({ includeMepAndLighting: e.target.checked })}
                  className="rounded border-slate-300 accent-blue-600"
                />
                纳入水电与灯具
              </label>
            </div>
          </div>

          {/* Pricing Tier */}
          <div className="pt-3 border-t border-slate-200/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-500">单价档位</span>
              {boqCustomPriceCount > 0 && (
                <button
                  type="button"
                  onClick={onResetBoqPrices}
                  className="text-[11px] text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                >
                  重置({boqCustomPriceCount})
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'economy', label: '经济' },
                  { id: 'standard', label: '改善' },
                  { id: 'premium', label: '高端' },
                ] as { id: BoqPricingTier; label: string }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onUpdateBoqSettings({ pricingTier: t.id })}
                  className={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                    boqSettings.pricingTier === t.id
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  // =========================================================================
  // STAGE 1 & STAGE 2: FLOATING SLIM ICON RAIL + CONTEXTUAL PICKER + DRAWER
  // =========================================================================
  const designTools: {
    id: ProofingTool;
    label: string;
    shortcut?: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] =
    designSheet === 'demolition'
      ? [
          { id: 'toggle_demolish', label: '拆墙/恢复', icon: Hammer },
          { id: 'select', label: '选择', shortcut: 'V', icon: MousePointer2 },
        ]
      : designSheet === 'construction'
        ? [
            { id: 'select', label: '选择/调端点', shortcut: 'V', icon: MousePointer2 },
            { id: 'draw_new_wall', label: '画新建墙', shortcut: 'W', icon: PenLine },
            { id: 'add_door', label: '开新门洞', shortcut: 'D', icon: DoorOpen },
          ]
        : designSheet === 'mep'
          ? [
              { id: 'select', label: '选择/移点位', shortcut: 'V', icon: MousePointer2 },
              { id: 'place_mep_point', label: '水电配点', shortcut: 'E', icon: Zap },
              { id: 'add_mep', label: '标管井/空调孔', icon: PlusCircle },
            ]
          : designSheet === 'ceiling'
            ? [
                { id: 'select', label: '选择/移风口', shortcut: 'V', icon: MousePointer2 },
                { id: 'draw_beam', label: '补充画横梁', shortcut: 'B', icon: Wrench },
                { id: 'place_hvac_vent', label: '风口/检修口', icon: Wind },
              ]
            : designSheet === 'lighting'
              ? [
                  { id: 'select', label: '选择/移灯位', shortcut: 'V', icon: MousePointer2 },
                  { id: 'place_luminaire', label: '布置灯具', icon: Lightbulb },
                ]
              : designSheet === 'paving'
                ? [{ id: 'select', label: '选区/拖起铺点', shortcut: 'V', icon: MousePointer2 }]
                : [
                    { id: 'select', label: '选择/移家具', shortcut: 'V', icon: MousePointer2 },
                    { id: 'place_furniture', label: '添家具', shortcut: 'F', icon: Sofa },
                    { id: 'toggle_demolish', label: '点选拆墙', icon: Hammer },
                    { id: 'draw_new_wall', label: '画新建墙', shortcut: 'W', icon: PenLine },
                    { id: 'add_door', label: '开新门洞', shortcut: 'D', icon: DoorOpen },
                    { id: 'draw_beam', label: '补充画横梁', shortcut: 'B', icon: Wrench },
                    { id: 'add_mep', label: '标管井/空调孔', icon: PlusCircle },
                    { id: 'place_mep_point', label: '水电配点', shortcut: 'E', icon: Zap },
                  ];

  const baseTools: {
    id: ProofingTool;
    label: string;
    shortcut?: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'select', label: '选择/拖拽', shortcut: 'V', icon: MousePointer2 },
    { id: 'toggle_load', label: '切承重墙', icon: ShieldAlert },
    { id: 'draw_wall', label: '绘墙（支持斜墙与折线）', shortcut: 'W', icon: PenLine },
    { id: 'add_opening', label: '添门窗', shortcut: 'D', icon: DoorOpen },
    { id: 'draw_beam', label: '补充画横梁', shortcut: 'B', icon: Wrench },
    { id: 'add_mep', label: '标管井/空调孔', shortcut: 'E', icon: PlusCircle },
    { id: 'add_room', label: '添房间', icon: Square },
  ];

  const showToolPopover =
    !isOpen &&
    !toolPopoverDismissed &&
    PLACEMENT_TOOLS.includes(activeTool) &&
    ((stage === 'base' && !isLocked && activeTool === 'add_opening') ||
      (stage === 'design' && hasProposals));

  const drawerTitleMap: Record<LeftDrawerTab, string> = {
    import: '底图导入',
    ai: 'AI 方案',
    audit: '校核告警',
    layers: '图层管理',
  };

  return (
    <>
      {/* Hidden File Inputs (Always mounted so handlers never detach) */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            onSelectTab('import');
            onToggleOpen(true);
            onUploadFile(file);
          }
          e.target.value = '';
        }}
      />

      {/* FLOATING SLIM ICON RAIL (Figma / Linear Tool Rail) */}
      <div className="absolute left-3 top-3 z-20 flex flex-col gap-1.5 pointer-events-none">
        {/* Drawer Switcher Group */}
        <div className="pointer-events-auto flex flex-col items-center gap-0.5 p-1 rounded-lg bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-sm">
          {stage === 'base' ? (
            <>
              <RailIconButton
                label="底图导入与识别"
                shortcut="["
                active={isOpen && activeTab === 'import'}
                onClick={() => handleRailDrawerClick('import')}
              >
                <FileUp className="w-4 h-4" />
              </RailIconButton>
              <RailIconButton
                label={`CAD 图层 (${visibleLayerCount}/${CAD_LAYERS.length})`}
                active={isOpen && activeTab === 'layers'}
                onClick={() => handleRailDrawerClick('layers')}
              >
                <Layers className="w-4 h-4" />
              </RailIconButton>
            </>
          ) : (
            <>
              <RailIconButton
                label="AI 方案与需求"
                shortcut="["
                active={isOpen && activeTab === 'ai'}
                onClick={() => handleRailDrawerClick('ai')}
              >
                <Sparkles className="w-4 h-4" />
              </RailIconButton>
              <RailIconButton
                label={totalAlerts > 0 ? `校核告警 (${totalAlerts} 项)` : '红线与碰撞校核'}
                active={isOpen && activeTab === 'audit'}
                onClick={() => handleRailDrawerClick('audit')}
                className={`relative w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                  isOpen && activeTab === 'audit'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <ShieldAlert className="w-4 h-4" />
                {totalAlerts > 0 && (
                  <span
                    className={`absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full text-[9px] font-mono tabular-nums font-semibold flex items-center justify-center ${
                      isOpen && activeTab === 'audit'
                        ? 'bg-white text-blue-600'
                        : 'bg-red-600 text-white'
                    }`}
                  >
                    {totalAlerts > 9 ? '9+' : totalAlerts}
                  </span>
                )}
              </RailIconButton>
              <RailIconButton
                label={`CAD 图层与叠加 (${visibleLayerCount}/${CAD_LAYERS.length})`}
                active={isOpen && activeTab === 'layers'}
                onClick={() => handleRailDrawerClick('layers')}
              >
                <Layers className="w-4 h-4" />
              </RailIconButton>
            </>
          )}
        </div>

        {/* Direct CAD Tool Group */}
        {(stage === 'base' || hasProposals) && (
          <div className="pointer-events-auto flex flex-col items-center gap-0.5 p-1 rounded-lg bg-white/95 backdrop-blur-md border border-slate-200/90 shadow-sm">
            {stage === 'base' ? (
              <>
                {baseTools.map((tool) => {
                  const Icon = tool.icon;
                  const active = activeTool === tool.id;
                  const disabled = isLocked && tool.id !== 'select';
                  return (
                    <RailIconButton
                      key={tool.id}
                      label={disabled ? `${tool.label}（底图已锁定）` : tool.label}
                      shortcut={disabled ? undefined : tool.shortcut}
                      active={active}
                      disabled={disabled}
                      onClick={() => handleRailToolClick(tool.id)}
                    >
                      <Icon className="w-4 h-4" />
                    </RailIconButton>
                  );
                })}
                <span className="w-5 h-px bg-slate-200 my-0.5" aria-hidden="true" />
                <RailIconButton
                  label={isLocked ? '解锁底图继续修改' : '锁定底图并进入 AI 方案'}
                  onClick={onToggleBaselineLock}
                  className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                    isLocked
                      ? 'bg-slate-900 text-white hover:bg-slate-800'
                      : 'text-blue-600 hover:bg-blue-50'
                  }`}
                >
                  {isLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
                </RailIconButton>
              </>
            ) : designSheet === 'original' ? (
              <RailIconButton
                label="A-01 只读对照，点击返回底图校对"
                onClick={() => onGoToBaselineStage?.()}
                className="w-8 h-8 rounded-md flex items-center justify-center text-amber-600 hover:bg-amber-50 transition-colors cursor-pointer"
              >
                <Lock className="w-4 h-4" />
              </RailIconButton>
            ) : (
              <>
                {designTools.map((tool) => {
                  const Icon = tool.icon;
                  const active = activeTool === tool.id;
                  return (
                    <RailIconButton
                      key={tool.id}
                      label={tool.label}
                      shortcut={tool.shortcut}
                      active={active}
                      onClick={() => handleRailToolClick(tool.id)}
                    >
                      <Icon className="w-4 h-4" />
                    </RailIconButton>
                  );
                })}

                <span className="w-5 h-px bg-slate-200 my-0.5" aria-hidden="true" />

                <RailIconButton
                  label={isConstructionStale ? '深化图待同步（点击同步 A-05~A-08）' : '同步深化图 A-05~A-08'}
                  onClick={() => onAutoGenerateMepPoints(true, 'all')}
                  className={`relative w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                    isConstructionStale
                      ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </RailIconButton>

                <RailIconButton
                  label="自动避让求解"
                  onClick={onAutoSolveCollisions}
                >
                  <Wrench className="w-3.5 h-3.5" />
                </RailIconButton>

                {canResetProposal && (
                  <RailIconButton
                    label="还原 AI 原始方案"
                    onClick={onResetProposal}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </RailIconButton>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* CONTEXTUAL FLOATING SUB-POPOVER FOR ACTIVE PLACEMENT TOOLS */}
      {showToolPopover && (
        <div className="absolute left-15 top-3 z-20 w-[240px] max-h-[calc(100%-76px)] bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-lg shadow-md flex flex-col overflow-hidden">
          <div className="h-9 px-3 border-b border-slate-200/80 flex items-center justify-between shrink-0">
            <span className="text-xs font-semibold text-slate-900">
              {activeTool === 'add_opening'
                ? '底图添门窗'
                : activeTool === 'place_furniture'
                  ? '放置家具'
                  : activeTool === 'add_door'
                    ? '新开门洞'
                    : activeTool === 'place_mep_point'
                      ? '水电点位'
                      : activeTool === 'place_hvac_vent'
                        ? '风口 / 检修口'
                        : '布置灯具'}
            </span>
            <div className="flex items-center gap-1">
              {activeTool === 'place_mep_point' && mepPoints.length > 0 && (
                <button
                  type="button"
                  onClick={() => onAutoGenerateMepPoints(false)}
                  title="全部重算水电点位"
                  className="px-1.5 py-0.5 text-[10px] font-medium text-blue-600 hover:bg-blue-50 rounded cursor-pointer"
                >
                  重算
                </button>
              )}
              <button
                type="button"
                onClick={() => setToolPopoverDismissed(true)}
                title="收起面板"
                className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="p-2.5 overflow-y-auto space-y-2">
            {activeTool === 'add_opening' && (
              <div className="space-y-1.5">
                <p className="text-[10px] text-slate-500 leading-relaxed">
                  选择门窗图例后，直接点击画布任意原始墙体即可开洞（含外墙/承重墙）。
                </p>
                <div className="space-y-1">
                  {OPENING_TYPE_LIST.map((t) => {
                    const spec = DEFAULT_OPENING_SPECS[t];
                    const picked = pendingOpeningType === t;
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => onPendingOpeningTypeChange?.(t)}
                        className={`w-full px-2 py-1.5 rounded-md border flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                          picked
                            ? 'border-blue-600 bg-blue-50/90 text-blue-800'
                            : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <svg
                          viewBox="0 0 36 22"
                          className="w-9 h-5.5 shrink-0"
                          aria-hidden="true"
                        >
                          {t === 'window' && (
                            <>
                              <rect x="3" y="7" width="30" height="8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                              <line x1="3" y1="10" x2="33" y2="10" stroke="currentColor" strokeWidth="1.1" />
                              <line x1="3" y1="12.5" x2="33" y2="12.5" stroke="currentColor" strokeWidth="1.1" />
                            </>
                          )}
                          {t === 'bay_window' && (
                            <>
                              <rect x="3" y="4" width="30" height="13" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="1.5" />
                              <line x1="3" y1="8.5" x2="33" y2="8.5" stroke="currentColor" strokeWidth="1.1" />
                              <line x1="3" y1="12.5" x2="33" y2="12.5" stroke="currentColor" strokeWidth="1.1" />
                            </>
                          )}
                          {(t === 'door' || t === 'entry_door') && (
                            <>
                              <line x1="6" y1="17" x2="6" y2="4" stroke="currentColor" strokeWidth={t === 'entry_door' ? '2.4' : '1.6'} />
                              <path d="M 19 17 A 13 13 0 0 0 6 4" fill="none" stroke="currentColor" strokeWidth="1.1" strokeDasharray="2.5 2" />
                              <line x1="3" y1="17" x2="6" y2="17" stroke="currentColor" strokeWidth="1.6" />
                              <line x1="19" y1="17" x2="33" y2="17" stroke="currentColor" strokeWidth="1.6" />
                            </>
                          )}
                          {t === 'sliding_door' && (
                            <>
                              <line x1="4" y1="7" x2="4" y2="15" stroke="currentColor" strokeWidth="1.5" />
                              <line x1="32" y1="7" x2="32" y2="15" stroke="currentColor" strokeWidth="1.5" />
                              <line x1="4" y1="9.5" x2="20" y2="9.5" stroke="currentColor" strokeWidth="1.7" />
                              <line x1="16" y1="12.5" x2="32" y2="12.5" stroke="currentColor" strokeWidth="1.7" />
                            </>
                          )}
                        </svg>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium leading-tight">{spec.label}</div>
                          <div className="text-[10px] font-mono tabular-nums text-slate-400">
                            {spec.width}×{spec.height}
                            {spec.sill_height_ld > 0 ? ` · LD${spec.sill_height_ld}` : ''}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {activeTool === 'place_furniture' && (
              <>
                <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'living', label: '客餐' },
                      { id: 'bedroom', label: '卧室' },
                      { id: 'wet', label: '厨卫' },
                      { id: 'storage', label: '收纳' },
                    ] as const
                  ).map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setFurnCategory(cat.id)}
                      className={`flex-1 py-1 px-1.5 text-[11px] font-medium rounded whitespace-nowrap cursor-pointer transition-colors ${
                        furnCategory === cat.id
                          ? 'bg-white text-slate-900 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {cat.label}
                    </button>
                  ))}
                </div>
                <div className="space-y-0.5 max-h-64 overflow-y-auto">
                  {Object.values(CAD_BLOCK_LIBRARY)
                    .filter((blk) => {
                      if (furnCategory === 'all') return true;
                      if (furnCategory === 'living') return blk.category === 'living' || blk.category === 'dining';
                      if (furnCategory === 'bedroom') return blk.category === 'bedroom';
                      if (furnCategory === 'wet') return blk.category === 'kitchen' || blk.category === 'bath';
                      return blk.category === 'storage' || blk.category === 'study';
                    })
                    .map((blk) => {
                      const picked = pendingFurnitureBlock === blk.block_name;
                      return (
                        <button
                          key={blk.block_name}
                          type="button"
                          onClick={() => onSelectPendingFurnitureBlock(blk.block_name)}
                          className={`w-full px-2 py-1.5 rounded-md text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                            picked
                              ? 'bg-blue-50 text-blue-700 font-medium'
                              : 'text-slate-700 hover:bg-slate-100/80'
                          }`}
                        >
                          <span className="truncate">{blk.label}</span>
                          <span className="text-[10px] font-mono tabular-nums text-slate-400 shrink-0">
                            {blk.defaultWidth}×{blk.defaultDepth}
                          </span>
                        </button>
                      );
                    })}
                </div>
              </>
            )}

            {activeTool === 'add_door' && (
              <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-md">
                <button
                  type="button"
                  onClick={() => onNewDoorTypeChange('door')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                    newDoorType === 'door'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  平开 850
                </button>
                <button
                  type="button"
                  onClick={() => onNewDoorTypeChange('sliding_door')}
                  className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                    newDoorType === 'sliding_door'
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  推拉 1500
                </button>
              </div>
            )}

            {activeTool === 'place_mep_point' && (
              <div className="grid grid-cols-2 gap-1">
                {(Object.keys(MEP_POINT_META) as ProposalMepPointKind[]).map((kind) => {
                  const meta = MEP_POINT_META[kind];
                  const picked = pendingMepKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => onSelectPendingMepKind(kind)}
                      className={`px-2 py-1.5 rounded-md border text-left transition-colors cursor-pointer ${
                        picked
                          ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                          : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center gap-1 text-[11px]">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{
                            backgroundColor: meta.system === 'electrical' ? '#EA580C' : '#0284C7',
                          }}
                        />
                        <span className="truncate">{meta.label}</span>
                      </div>
                      <div className="text-[10px] font-mono tabular-nums text-slate-400 pl-2.5">
                        {meta.shortCode} · H+{meta.defaultElevationMm}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {activeTool === 'place_hvac_vent' && (
              <div className="space-y-1">
                {(Object.keys(HVAC_VENT_META) as HvacVentKind[]).map((kind) => {
                  const meta = HVAC_VENT_META[kind];
                  const picked = pendingHvacKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => onSelectPendingHvacKind?.(kind)}
                      className={`w-full px-2 py-1.5 rounded-md text-left flex items-center justify-between text-xs transition-colors cursor-pointer ${
                        picked
                          ? 'bg-blue-50 text-blue-700 font-medium'
                          : 'text-slate-700 hover:bg-slate-100/80'
                      }`}
                    >
                      <span>{meta.label}</span>
                      <span className="text-[10px] font-mono tabular-nums text-slate-400">
                        {meta.defaultWidthMm}×{meta.defaultDepthMm}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}

            {activeTool === 'place_luminaire' && (
              <div className="grid grid-cols-2 gap-1">
                {(Object.keys(LUMINAIRE_META) as LuminaireKind[]).map((kind) => {
                  const meta = LUMINAIRE_META[kind];
                  const picked = pendingLuminaireKind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => onSelectPendingLuminaireKind?.(kind)}
                      className={`px-2 py-1.5 rounded-md border text-left transition-colors cursor-pointer ${
                        picked
                          ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                          : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="text-[11px] truncate">{meta.label}</div>
                      <div className="text-[10px] font-mono text-slate-400 truncate">
                        {meta.defaultWattSpec}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* COLLAPSIBLE FLOATING LEFT DRAWER */}
      {isOpen && (
        <aside className="absolute left-15 top-3 bottom-14 z-20 w-[276px] bg-white/95 backdrop-blur-md border border-slate-200/90 rounded-lg shadow-md flex flex-col overflow-hidden">
          {/* Drawer Header */}
          <div className="h-9 px-3 border-b border-slate-200/80 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-slate-900 truncate">
                {drawerTitleMap[activeTab]}
              </span>
              {activeTab === 'layers' && (
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  {visibleLayerCount}/{CAD_LAYERS.length}
                </span>
              )}
              {activeTab === 'audit' && (
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    totalAlerts > 0 ? 'text-red-600 font-medium' : 'text-emerald-600'
                  }`}
                >
                  {totalAlerts > 0 ? `${totalAlerts} 告警` : '全部通过'}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => onToggleOpen(false)}
              title="收起 ([)"
              aria-label="收起抽屉"
              className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Drawer Body */}
          <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3.5">
            {/* TAB: IMPORT (STAGE 1) */}
            {activeTab === 'import' && (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full py-3.5 px-3 rounded-md border border-dashed border-slate-300 bg-slate-50/70 hover:bg-slate-100/80 hover:border-blue-500 transition-colors flex flex-col items-center justify-center gap-1 cursor-pointer"
                >
                  <FileUp className="w-4 h-4 text-slate-500" />
                  <span className="text-xs font-medium text-slate-800">上传户型图</span>
                  <span className="text-[10px] text-slate-400 font-mono">PNG · JPG · WebP</span>
                </button>

                {cvResult && (
                  <div className="space-y-2.5 pt-2.5 border-t border-slate-200/80">
                    <div className="relative rounded-md overflow-hidden border border-slate-200/80 bg-white">
                      <img
                        src={cvResult.previewDataUrl}
                        alt="户型预览"
                        referrerPolicy="no-referrer"
                        className="w-full h-28 object-contain bg-white"
                      />
                      <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-slate-900/75 text-white text-[10px] font-medium">
                        {cvResult.sourceType === 'marketing_color'
                          ? '营销彩平'
                          : cvResult.sourceType === 'photo'
                            ? '拍照图'
                            : cvResult.sourceType === 'sketch'
                              ? '手绘草稿'
                              : '电子线稿'}
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={isParsing}
                      onClick={async () => {
                        const ok = await onRunHybridParse();
                        if (ok) onToggleOpen(false);
                      }}
                      className="w-full h-8 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-md transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isParsing ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                          <span className="truncate">{parseProgress || 'AI 识别中...'}</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3.5 h-3.5" />
                          AI 识别底图
                        </>
                      )}
                    </button>

                    {parseStages.length > 0 && (
                      <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1.5">
                        <div className="space-y-1">
                          {parseStages.map((st) => (
                            <div key={st.id} className="space-y-0.5">
                              <div className="flex items-center justify-between gap-2 text-[11px] leading-tight">
                                <span
                                  className={`flex items-center gap-1.5 min-w-0 truncate ${
                                    st.status === 'completed'
                                      ? 'text-emerald-700'
                                      : st.status === 'running'
                                        ? 'text-blue-700 font-medium'
                                        : st.status === 'failed'
                                          ? 'text-red-700 font-medium'
                                          : 'text-slate-500'
                                  }`}
                                  title={st.detail || st.label}
                                >
                                  {st.status === 'completed' ? (
                                    <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                                  ) : st.status === 'running' ? (
                                    <Loader2 className="w-3 h-3 text-blue-600 animate-spin shrink-0" />
                                  ) : st.status === 'skipped' ? (
                                    <Minus className="w-3 h-3 text-slate-400 shrink-0" />
                                  ) : st.status === 'failed' ? (
                                    <AlertTriangle className="w-3 h-3 text-red-600 shrink-0" />
                                  ) : (
                                    <Circle className="w-2.5 h-2.5 text-slate-300 shrink-0" />
                                  )}
                                  <span className="truncate">{st.label}</span>
                                </span>
                                {typeof st.durationMs === 'number' && (
                                  <span className="font-mono tabular-nums text-[10px] text-slate-500 shrink-0">
                                    {(st.durationMs / 1000).toFixed(1)}s
                                  </span>
                                )}
                              </div>
                              {st.detail && (st.status === 'running' || st.status === 'completed' || st.status === 'failed') && (
                                <div className="pl-[18px] text-[10px] text-slate-500 truncate" title={st.detail}>
                                  {st.detail}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {parseMeta?.translatorModel && (
                          <div className="pt-1.5 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-600">
                            <span className="font-mono truncate" title={`语义翻译模型: ${parseMeta.translatorModel}`}>
                              {parseMeta.translatorModel}
                              {typeof parseMeta.ocrItemCount === 'number'
                                ? ` · OCR ${parseMeta.ocrItemCount}项`
                                : ''}
                              {typeof parseMeta.cvLatencyMs === 'number'
                                ? ` · CV ${parseMeta.cvLatencyMs}ms`
                                : ''}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {liveSemanticPreviewUrl && (
                      <div className="space-y-1">
                        <div className="text-[10px] text-slate-600 flex items-center justify-between">
                          <span className="font-medium">5 色语义结构图</span>
                          <button
                            type="button"
                            onClick={() => setSemanticLightboxOpen(true)}
                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 rounded px-1 py-0.5 transition-colors cursor-pointer"
                          >
                            <Maximize2 className="w-2.5 h-2.5" />
                            放大对照
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => setSemanticLightboxOpen(true)}
                          className="group relative block w-full rounded-md overflow-hidden border border-slate-200/90 bg-white hover:border-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors cursor-pointer"
                          title="点击放大查看 5 色语义结构底图"
                        >
                          <img
                            src={liveSemanticPreviewUrl}
                            alt="5 色语义结构图预览"
                            className="w-full h-24 object-contain bg-white"
                          />
                        </button>
                      </div>
                    )}

                    {semanticLightboxOpen && liveSemanticPreviewUrl && (
                      <div
                        role="dialog"
                        aria-modal="true"
                        aria-label="5 色语义结构图全图预览"
                        className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-6"
                        onClick={() => setSemanticLightboxOpen(false)}
                      >
                        <div
                          className="max-w-4xl w-full bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900">
                                5 色正交语义结构底图（与原图像素对齐）
                              </div>
                              <div className="text-[11px] text-slate-500">
                                黑 = 承重/柱 · 蓝 = 隔墙 · 红 = 门洞 · 绿 = 窗/飘窗 · 黄 = 烟道/立管
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setSemanticLightboxOpen(false)}
                              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors cursor-pointer"
                              aria-label="关闭预览"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                          <div className="p-4 bg-slate-50 flex items-center justify-center max-h-[78vh] overflow-auto">
                            <img
                              src={liveSemanticPreviewUrl}
                              alt="5 色语义结构放大视图"
                              className="max-w-full max-h-[70vh] object-contain rounded border border-slate-200 bg-white"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {parseError && (
                  <div className="p-2 rounded-md bg-red-50 border border-red-200/80 text-[11px] text-red-700">
                    {parseError}
                  </div>
                )}

                {/* Structure Metrics & Baseline Lock */}
                {hasWalls && (
                  <div className="pt-3 border-t border-slate-200/80 space-y-2.5">
                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="py-1.5 bg-slate-50 rounded-md">
                        <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                          {loadCount}
                        </div>
                        <div className="text-[10px] text-slate-500">承重墙</div>
                      </div>
                      <div className="py-1.5 bg-slate-50 rounded-md">
                        <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                          {nonLoadCount}
                        </div>
                        <div className="text-[10px] text-slate-500">隔墙</div>
                      </div>
                      <div className="py-1.5 bg-slate-50 rounded-md">
                        <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                          {document.base_structure.mep_nodes.length}
                        </div>
                        <div className="text-[10px] text-slate-500">管井</div>
                      </div>
                    </div>

                    {rectificationStats && (
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums flex justify-between">
                        <span>正交规整 {rectificationStats.orthogonalizedWalls} 段</span>
                        <span>比例 {rectificationStats.scaleFactorApplied}</span>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={onToggleBaselineLock}
                      className={`w-full h-8 px-3 text-xs font-medium rounded-md transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                        isLocked
                          ? 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-200'
                          : 'bg-blue-600 text-white hover:bg-blue-700'
                      }`}
                    >
                      {isLocked ? (
                        <>
                          <Unlock className="w-3.5 h-3.5" />
                          解锁底图
                        </>
                      ) : (
                        <>
                          <Lock className="w-3.5 h-3.5" />
                          锁定并进入方案
                        </>
                      )}
                    </button>

                    {!isLocked && cvResult && parseMeta && (
                      <div className="flex items-center justify-between pt-0.5 text-[11px] text-slate-500">
                        <span>底图识别有偏差？</span>
                        <button
                          type="button"
                          disabled={isParsing}
                          onClick={async () => {
                            const ok = await onRunHybridParse();
                            if (ok) onToggleOpen(false);
                          }}
                          className="text-blue-600 hover:text-blue-700 disabled:opacity-50 font-medium cursor-pointer transition-colors"
                        >
                          重新解析底图
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* TAB: AI PROPOSALS & BRIEF (STAGE 2) */}
            {activeTab === 'ai' && (
              <>
                {/* Current Proposal */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-slate-500">当前方案</span>
                    <div className="flex items-center gap-2">
                      {canResetProposal && (
                        <button
                          type="button"
                          onClick={onResetProposal}
                          className="text-[11px] text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                        >
                          还原
                        </button>
                      )}
                    </div>
                  </div>

                  {!activeProposal ? (
                    <div className="py-3 px-2.5 rounded-md bg-slate-50 text-[11px] text-slate-500 text-center">
                      尚未生成方案
                    </div>
                  ) : (
                    (() => {
                      const docIdx = Math.max(
                        0,
                        document.design_proposals.findIndex(
                          (p) => p.proposal_id === activeProposal.proposal_id
                        )
                      );
                      const displayTitle = formatProposalTitle(activeProposal, docIdx);
                      const isPinned =
                        infoPopover?.proposalId === activeProposal.proposal_id &&
                        infoPopover.pinned;
                      return (
                        <div className="w-full text-left p-2.5 rounded-md border border-blue-600 bg-blue-50/40">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1 min-w-0">
                              <span
                                className="text-xs font-semibold text-slate-900 truncate"
                                title={displayTitle}
                              >
                                {displayTitle}
                              </span>
                              <button
                                type="button"
                                data-proposal-info-trigger="true"
                                aria-label="查看当前方案详情"
                                onMouseEnter={(e) => {
                                  if (infoPopover?.pinned && infoPopover.proposalId !== activeProposal.proposal_id) {
                                    return;
                                  }
                                  openProposalInfoPopover(
                                    e.currentTarget,
                                    activeProposal,
                                    displayTitle,
                                    true,
                                    Boolean(isPinned)
                                  );
                                }}
                                onMouseLeave={scheduleCloseUnpinnedPopover}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isPinned) {
                                    setInfoPopover(null);
                                  } else {
                                    openProposalInfoPopover(
                                      e.currentTarget,
                                      activeProposal,
                                      displayTitle,
                                      true,
                                      true
                                    );
                                  }
                                }}
                                className={`p-0.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                                  isPinned
                                    ? 'text-blue-700 bg-blue-100'
                                    : 'text-slate-400 hover:text-blue-600 hover:bg-blue-100/70'
                                }`}
                              >
                                <HelpCircle className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <span className="px-1.5 py-0.5 text-[9px] font-semibold bg-blue-50 text-blue-700 border border-blue-600/40 rounded-xs shrink-0">
                              当前
                            </span>
                          </div>
                        </div>
                      );
                    })()
                  )}
                </div>

                {/* Collapsible Client Brief & Generator (expanded by default) */}
                <div className="pt-3 border-t border-slate-200/80 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setGeneratorOpen((v) => !v)}
                    className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    <span className="flex items-center gap-1">
                      {generatorOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      )}
                      需求参数
                    </span>
                    {hasProposals && (
                      <span className="text-blue-600">{generatorOpen ? '收起' : '生成新方案'}</span>
                    )}
                  </button>

                  {generatorOpen && (
                    <div className="space-y-2">
                      <textarea
                        rows={3}
                        value={clientBrief}
                        onChange={(e) => onClientBriefChange(e.target.value)}
                        placeholder="家庭结构、收纳、厨卫及书房诉求..."
                        className="w-full p-2 text-xs text-slate-800 bg-slate-50/70 border border-slate-200 rounded-md focus:bg-white focus:outline-none focus:border-blue-600 resize-none leading-relaxed"
                      />

                      <div className="flex flex-wrap gap-1">
                        {BRIEF_TAGS.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() =>
                              onClientBriefChange(
                                clientBrief.includes(tag)
                                  ? clientBrief
                                  : `${clientBrief}${clientBrief ? '；' : ''}${tag}`
                              )
                            }
                            className="px-1.5 py-0.5 text-[10px] text-slate-600 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer"
                          >
                            +{tag}
                          </button>
                        ))}
                      </div>

                      <button
                        type="button"
                        disabled={isGeneratingProposals}
                        onClick={() => {
                          if (isHistoryFull) {
                            setHistoryFullModalOpen(true);
                            return;
                          }
                          onGenerateProposals();
                        }}
                        className="w-full h-8 px-3 text-xs font-medium rounded-md transition-colors flex items-center justify-center gap-1.5 cursor-pointer text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
                      >
                        {isGeneratingProposals ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span className="truncate">{designProgress || '生成中...'}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            生成 AI 方案
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  {designError && (
                    <div className="p-2 rounded-md bg-red-50 border border-red-200/80 text-[11px] text-red-700">
                      {designError}
                    </div>
                  )}
                </div>

                {/* History Proposals (up to 5, collapsed by default, placed below generator) */}
                {activeProposal && (
                  <div className="pt-3 border-t border-slate-200/80 space-y-1.5">
                    <button
                      type="button"
                      onClick={() => setHistoryOpen((v) => !v)}
                      className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      <span className="flex items-center gap-1">
                        {historyOpen ? (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        历史方案
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400">
                        {historyProposals.length}
                      </span>
                    </button>

                    {historyOpen &&
                      (historyProposals.length === 0 ? (
                        <div className="py-2 px-2.5 rounded-md bg-slate-50 text-[11px] text-slate-400 text-center">
                          暂无历史方案（再次生成后原方案将自动归档）
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          {historyProposals.map((prop: DesignProposal) => {
                            const docIdx = Math.max(
                              0,
                              document.design_proposals.findIndex(
                                (p) => p.proposal_id === prop.proposal_id
                              )
                            );
                            const displayTitle = formatProposalTitle(prop, docIdx);
                            const isConfirming = pendingSwitchId === prop.proposal_id;
                            const isPinned =
                              infoPopover?.proposalId === prop.proposal_id && infoPopover.pinned;

                            return (
                              <div
                                key={prop.proposal_id}
                                className={`w-full text-left p-2 rounded-md border transition-colors ${
                                  isConfirming
                                    ? 'border-blue-400 bg-blue-50/30'
                                    : 'border-slate-200/80 bg-white hover:border-blue-300 hover:bg-slate-50/60'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-1">
                                  <div className="flex items-center gap-1 flex-1 min-w-0">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPendingSwitchId((prev) =>
                                          prev === prop.proposal_id ? null : prop.proposal_id
                                        )
                                      }
                                      className="text-xs font-medium text-slate-800 hover:text-blue-700 truncate text-left cursor-pointer"
                                      title={`点击切换加载「${displayTitle}」`}
                                    >
                                      {displayTitle}
                                    </button>
                                    <button
                                      type="button"
                                      data-proposal-info-trigger="true"
                                      aria-label={`查看历史方案 ${displayTitle} 详情`}
                                      onMouseEnter={(e) => {
                                        if (infoPopover?.pinned && infoPopover.proposalId !== prop.proposal_id) {
                                          return;
                                        }
                                        openProposalInfoPopover(
                                          e.currentTarget,
                                          prop,
                                          displayTitle,
                                          false,
                                          Boolean(isPinned)
                                        );
                                      }}
                                      onMouseLeave={scheduleCloseUnpinnedPopover}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (isPinned) {
                                          setInfoPopover(null);
                                        } else {
                                          openProposalInfoPopover(
                                            e.currentTarget,
                                            prop,
                                            displayTitle,
                                            false,
                                            true
                                          );
                                        }
                                      }}
                                      className={`p-0.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                                        isPinned
                                          ? 'text-blue-700 bg-blue-100'
                                          : 'text-slate-400 hover:text-blue-600 hover:bg-blue-50'
                                      }`}
                                    >
                                      <HelpCircle className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  {onDeleteHistoryProposal && (
                                    <button
                                      type="button"
                                      title="删除该历史方案"
                                      aria-label={`删除历史方案 ${displayTitle}`}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (pendingSwitchId === prop.proposal_id) {
                                          setPendingSwitchId(null);
                                        }
                                        if (infoPopover?.proposalId === prop.proposal_id) {
                                          setInfoPopover(null);
                                        }
                                        onDeleteHistoryProposal(prop.proposal_id);
                                      }}
                                      className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>

                                {isConfirming && (
                                  <div className="mt-2 pt-2 border-t border-blue-200/70 flex items-center justify-between gap-2">
                                    <span className="text-[11px] text-slate-600">
                                      确认切换加载此方案？
                                    </span>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setPendingSwitchId(null);
                                        }}
                                        className="px-2 py-0.5 text-[10px] font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded cursor-pointer"
                                      >
                                        取消
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setPendingSwitchId(null);
                                          setInfoPopover(null);
                                          onSelectProposal(prop.proposal_id);
                                        }}
                                        className="px-2 py-0.5 text-[10px] font-medium text-white bg-blue-600 hover:bg-blue-700 rounded cursor-pointer"
                                      >
                                        确认切换
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                  </div>
                )}
              </>
            )}

            {/* TAB: COMPLIANCE & CLASH AUDIT (STAGE 2) */}
            {activeTab === 'audit' && (
              <>
                {/* Quick Actions */}
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAutoGenerateMepPoints(true, 'all')}
                    className={`h-7 px-2 text-[11px] font-medium rounded-md border flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                      isConstructionStale
                        ? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <RefreshCw className="w-3 h-3" />
                    同步深化
                  </button>
                  <button
                    type="button"
                    onClick={onAutoSolveCollisions}
                    className="h-7 px-2 text-[11px] font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 flex items-center justify-center gap-1 transition-colors cursor-pointer"
                  >
                    <Wrench className="w-3 h-3" />
                    自动避让
                  </button>
                </div>

                {(designSheet === 'mep' ||
                  designSheet === 'ceiling' ||
                  designSheet === 'lighting' ||
                  designSheet === 'paving') && (
                  <button
                    type="button"
                    onClick={() => onAutoGenerateMepPoints(true, designSheet)}
                    className="w-full h-7 text-[11px] font-medium text-blue-600 bg-blue-50/60 hover:bg-blue-50 rounded-md transition-colors cursor-pointer"
                  >
                    仅刷新当前图纸（保留手动锁）
                  </button>
                )}

                {/* Cross-Discipline Clashes */}
                {activeProposal && (
                  <div className="pt-2.5 border-t border-slate-200/80 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-600">跨专业碰撞</span>
                      <span
                        className={`font-mono tabular-nums ${
                          crossClashes.length === 0 ? 'text-emerald-600' : 'text-red-600 font-medium'
                        }`}
                      >
                        {crossClashes.length} 处
                      </span>
                    </div>

                    {crossClashes.length === 0 ? (
                      <div className="py-2 px-2.5 rounded-md bg-slate-50 text-[11px] text-slate-500 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        无跨专业冲突
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden">
                        {crossClashes.map((clash) => {
                          const sheetTag =
                            clash.sheet === 'mep'
                              ? 'A-05'
                              : clash.sheet === 'ceiling'
                                ? 'A-06'
                                : clash.sheet === 'lighting'
                                  ? 'A-07'
                                  : 'A-08';
                          return (
                            <button
                              key={clash.id}
                              type="button"
                              onClick={() => onFocusClash?.(clash)}
                              className="w-full text-left p-2 bg-white hover:bg-slate-50 text-xs transition-colors cursor-pointer"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium text-slate-800 flex items-center gap-1.5 truncate">
                                  {clash.severity === 'fail' ? (
                                    <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                                  ) : (
                                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  )}
                                  <span className="truncate">{clash.title}</span>
                                </span>
                                <span className="text-[10px] font-mono text-blue-600 shrink-0">
                                  {sheetTag}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                                {clash.detail}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Tri-Color Pre-Construction Audit Drawer (Red / Yellow / Blue) */}
                {complianceReport && complianceReport.issues ? (
                  <div className="pt-2.5 border-t border-slate-200/80 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-700">三色防踩坑体检</span>
                        {activeProposal?.audit_report && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-mono text-[9px] font-semibold tabular-nums">
                            V2 {activeProposal.audit_report.scores.overall}分
                          </span>
                        )}
                      </div>
                      <span className="font-mono tabular-nums text-[10px] text-slate-500">
                        红{complianceReport.redCount ?? 0} · 黄{complianceReport.yellowCount ?? 0} · 蓝
                        {complianceReport.blueCount ?? 0}
                      </span>
                    </div>
                    <TriColorAuditPanel
                      document={document}
                      proposal={activeProposal}
                      issues={complianceReport.issues}
                      ruleChecklist={complianceReport.siteChecklist || []}
                      onFocusIssue={(pt, entity) => {
                        if (onFocusIssue) {
                          onFocusIssue(pt, entity);
                        } else if (pt) {
                          onFocusPoint(pt);
                        }
                      }}
                      onExecuteQuickFix={(qf) => onExecuteQuickFix?.(qf)}
                      onVerifyMeasurement={(va, val) => onVerifyMeasurement?.(va, val)}
                      onToggleChecklistItem={(allItems, id, patch) =>
                        onToggleChecklistItem?.(allItems, id, patch)
                      }
                      onWaiveIssue={onWaiveIssue}
                      onUnwaiveIssue={onUnwaiveIssue}
                    />
                  </div>
                ) : complianceReport ? (
                  <div className="pt-2.5 border-t border-slate-200/80 space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-medium text-slate-600">红线与人体工学</span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {complianceReport.passedCount}/{complianceReport.checks.length}
                      </span>
                    </div>

                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden">
                      {complianceReport.checks.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => item.focusPoint && onFocusPoint(item.focusPoint)}
                          className={`w-full text-left p-2 bg-white text-xs transition-colors ${
                            item.focusPoint ? 'cursor-pointer hover:bg-slate-50' : 'cursor-default'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-800 flex items-center gap-1.5 truncate">
                              {item.status === 'pass' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                              ) : item.status === 'warn' ? (
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              ) : (
                                <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                              )}
                              <span className="truncate">{item.title}</span>
                            </span>
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {item.ruleCode}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                            {item.detail}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}

            {/* TAB: LAYERS & OVERLAYS */}
            {activeTab === 'layers' && (
              <>
                {stage === 'design' && hasProposals && (
                  <div className="space-y-1.5 pb-3 border-b border-slate-200/80">
                    <div className="text-[11px] font-medium text-slate-500 mb-1">画布叠加</div>
                    <label className="flex items-center justify-between py-0.5 text-xs text-slate-700 cursor-pointer">
                      <span>拆改标注</span>
                      <input
                        type="checkbox"
                        checked={showRenovationOverlay}
                        onChange={(e) => onToggleRenovationOverlay(e.target.checked)}
                        className="rounded border-slate-300 accent-blue-600"
                      />
                    </label>
                    <label className="flex items-center justify-between py-0.5 text-xs text-slate-700 cursor-pointer">
                      <span className="flex items-center gap-1.5">
                        水电点位
                        {mepPoints.length > 0 && (
                          <span className="text-[10px] font-mono tabular-nums text-slate-400">
                            {elecCount}电/{plumbCount}水
                          </span>
                        )}
                      </span>
                      <input
                        type="checkbox"
                        checked={showMepOverlay}
                        onChange={(e) => onToggleMepOverlay(e.target.checked)}
                        className="rounded border-slate-300 accent-blue-600"
                      />
                    </label>
                    {onToggleLinkFurnitureMove && (
                      <label className="flex items-center justify-between py-0.5 text-xs text-slate-700 cursor-pointer">
                        <span>家具联动水电灯位</span>
                        <input
                          type="checkbox"
                          checked={linkFurnitureMove}
                          onChange={(e) => onToggleLinkFurnitureMove(e.target.checked)}
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                    )}
                    {onToggleQuadPreview && (
                      <label className="flex items-center justify-between py-0.5 text-xs text-slate-700 cursor-pointer">
                        <span>多图并排预览</span>
                        <input
                          type="checkbox"
                          checked={showQuadPreview}
                          onChange={(e) => onToggleQuadPreview(e.target.checked)}
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                    )}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-slate-500 mb-1">
                    CAD 图层 ({visibleLayerCount}/{CAD_LAYERS.length})
                  </div>
                  <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden">
                    {CAD_LAYERS.map((layer) => {
                      const vis = visibleLayers[layer.id];
                      return (
                        <button
                          key={layer.id}
                          type="button"
                          onClick={() => onToggleLayer(layer.id)}
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 text-left bg-white hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2 h-2 rounded-xs shrink-0"
                              style={{ backgroundColor: layer.lightColor }}
                            />
                            <span
                              className={`text-[11px] truncate ${
                                vis ? 'text-slate-800 font-medium' : 'text-slate-400 line-through'
                              }`}
                            >
                              {layer.label}
                            </span>
                          </div>
                          {vis ? (
                            <Eye className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          ) : (
                            <EyeOff className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </aside>
      )}
      {infoPopover &&
        activeInfoProposal &&
        typeof window !== 'undefined' &&
        createPortal(
          <div
            ref={infoPopoverRef}
            role="tooltip"
            onMouseEnter={clearInfoCloseTimer}
            onMouseLeave={scheduleCloseUnpinnedPopover}
            style={{
              position: 'fixed',
              top: infoPopover.top,
              left: infoPopover.left,
              width: 256,
              zIndex: 70,
            }}
            className="rounded-lg border border-slate-200 bg-white/98 backdrop-blur-xs shadow-lg p-3 space-y-1.5 text-left"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900 leading-snug">
                {infoPopover.displayTitle}
              </div>
              {infoPopover.pinned && (
                <button
                  type="button"
                  aria-label="关闭方案提示"
                  onClick={() => setInfoPopover(null)}
                  className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            {activeInfoProposal.design_rationale && (
              <div className="space-y-1">
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  {activeInfoProposal.design_rationale}
                </p>
                <p className="text-[9px] font-medium text-slate-400">
                  设计说明由 AI 生成，其中数字未经实测（unverified）
                </p>
              </div>
            )}
            <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-500">
              <span>
                拆 {activeInfoProposal.demolished_walls.length} · 建{' '}
                {activeInfoProposal.new_walls.length} · 块{' '}
                {activeInfoProposal.furniture_blocks.length}
              </span>
              {infoPopover.isCurrent && (
                <span className="font-sans text-[10px] text-blue-600">
                  3D / 算量 / 效果图同步
                </span>
              )}
            </div>
          </div>,
          window.document.body
        )}
      {historyFullModalOpen &&
        typeof window !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-full-modal-title"
            onClick={() => setHistoryFullModalOpen(false)}
            className="fixed inset-0 z-[80] bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <h3
                  id="history-full-modal-title"
                  className="text-sm font-semibold text-slate-900"
                >
                  历史方案已满
                </h3>
                <button
                  type="button"
                  aria-label="关闭弹窗"
                  onClick={() => setHistoryFullModalOpen(false)}
                  className="p-1 -m-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                当前历史方案存储已满，请先删除部分历史方案后再生成新方案。
              </p>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setHistoryFullModalOpen(false)}
                  className="h-8 px-3 rounded-md text-xs font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 transition-colors cursor-pointer"
                >
                  知道了
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setHistoryFullModalOpen(false);
                    setHistoryOpen(true);
                  }}
                  className="h-8 px-3 rounded-md text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors cursor-pointer"
                >
                  去删除
                </button>
              </div>
            </div>
          </div>,
          window.document.body
        )}
    </>
  );
};
