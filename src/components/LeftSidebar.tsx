import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  DoorOpen,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileUp,
  Hammer,
  Layers,
  Lightbulb,
  Lock,
  MousePointer2,
  PenLine,
  PlusCircle,
  Redo2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sofa,
  Sparkles,
  Undo2,
  Unlock,
  Wind,
  Wrench,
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
  type Point2D,
  type ProposalMepPointKind,
  type WorkflowStage,
} from '../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../shared/cadBlocks';
import type { CvPreAnalysisResult } from '../lib/cvPreAnalyzer';
import type { RectificationStats } from '../lib/floorplanRectifier';
import type { SyncTargetSheet } from '../lib/constructionSync';
import type { DxfExportOptions } from '../lib/dxfExporter';
import type { BoqCalculationSettings, BoqPricingTier } from '../lib/boqCalculator';
import type { ProofingTool } from './CadCanvas';

interface LeftSidebarProps {
  stage: WorkflowStage;
  document: BimDocument;
  activeProposalId: string | null;
  onSelectProposal: (id: string) => void;
  visibleLayers: Record<CadLayerId, boolean>;
  onToggleLayer: (id: CadLayerId) => void;
  activeTool: ProofingTool;
  onSelectTool: (tool: ProofingTool) => void;
  onToggleBaselineLock: () => void;
  // Stage 1 CV + Gemini Vision props
  cvResult: CvPreAnalysisResult | null;
  targetWidthMm: string;
  onTargetWidthChange: (val: string) => void;
  isParsing: boolean;
  parseProgress?: string | null;
  parseError: string | null;
  rectificationStats: RectificationStats | null;
  onUploadFile: (file: File) => void;
  onRunHybridParse: () => Promise<boolean>;
  // Dev zero-token fixture & snapshot props (easily removable via DEV_FIXTURES_ENABLED)
  onLoadSample88?: (includeProposals: boolean) => void;
  onImportBimJson?: (file: File) => void;
  onResetWorkspace?: () => void;
  // Stage 3 AI Spatial Planning props
  clientBrief: string;
  onClientBriefChange: (val: string) => void;
  isGeneratingProposals: boolean;
  designProgress?: string | null;
  designError: string | null;
  onGenerateProposals: () => void;
  complianceReport: ComplianceReport | null;
  onAutoSolveCollisions: () => void;
  onFocusPoint: (pt: Point2D) => void;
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
  onDownloadBoqExcel: () => void;
  onDownloadBoqCsv: () => void;
  // Stage 2 integrated Export props
  dxfOptions: DxfExportOptions;
  onDxfOptionsChange: (next: DxfExportOptions) => void;
  showQuadPreview?: boolean;
  onToggleQuadPreview?: (val: boolean) => void;
  onDownloadDxf: () => void;
  onDownloadJson: () => void;
  onOpenCodeModal: () => void;
}

const BRIEF_TAGS = [
  'LDK 餐厨一体开放公区',
  '卫生间干湿三分离',
  '保留独立书房兼客卧',
  '玄关+餐边极致通顶收纳',
  '主卧套房配步入式衣帽间',
];

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  stage,
  document,
  activeProposalId,
  onSelectProposal,
  visibleLayers,
  onToggleLayer,
  activeTool,
  onSelectTool,
  onToggleBaselineLock,
  cvResult,
  targetWidthMm,
  onTargetWidthChange,
  isParsing,
  parseProgress,
  parseError,
  rectificationStats,
  onUploadFile,
  onRunHybridParse,
  onLoadSample88,
  onImportBimJson,
  onResetWorkspace,
  clientBrief,
  onClientBriefChange,
  isGeneratingProposals,
  designProgress,
  designError,
  onGenerateProposals,
  complianceReport,
  onAutoSolveCollisions,
  onFocusPoint,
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
  canUndo,
  canRedo,
  canResetProposal,
  onUndo,
  onRedo,
  onResetProposal,
  boqSettings,
  onUpdateBoqSettings,
  boqCustomPriceCount,
  onResetBoqPrices,
  onDownloadBoqExcel,
  onDownloadBoqCsv,
  dxfOptions,
  onDxfOptionsChange,
  showQuadPreview = false,
  onToggleQuadPreview,
  onDownloadDxf,
  onDownloadJson,
  onOpenCodeModal,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const isLocked = Boolean(document.meta.baseline_locked);
  const hasWalls = document.base_structure.walls.length > 0;
  const hasProposals = document.design_proposals.length > 0;
  const activeProposal =
    document.design_proposals.find((p) => p.proposal_id === activeProposalId) ||
    document.design_proposals[0] ||
    null;
  const mepPoints = activeProposal?.mep_points || [];
  const elecCount = mepPoints.filter((p) => p.system === 'electrical').length;
  const plumbCount = mepPoints.length - elecCount;

  const [layersExpanded, setLayersExpanded] = useState(false);
  const [exportExpanded, setExportExpanded] = useState(false);
  const [proposalListExpanded, setProposalListExpanded] = useState<boolean>(true);
  const [importExpanded, setImportExpanded] = useState<boolean>(!hasWalls);
  const [proofingExpanded, setProofingExpanded] = useState<boolean>(hasWalls);
  const [generatorExpanded, setGeneratorExpanded] = useState<boolean>(!hasProposals);
  const [furnCategory, setFurnCategory] = useState<'all' | 'living' | 'bedroom' | 'wet' | 'storage'>('all');

  const prevHasWallsRef = useRef(hasWalls);
  const prevGeneratingRef = useRef(isGeneratingProposals);
  const prevHasProposalsRef = useRef(hasProposals);

  useEffect(() => {
    if (!prevHasWallsRef.current && hasWalls) {
      setImportExpanded(false);
      setProofingExpanded(true);
    } else if (prevHasWallsRef.current && !hasWalls) {
      setImportExpanded(true);
      setProofingExpanded(false);
    }
    prevHasWallsRef.current = hasWalls;
  }, [hasWalls]);

  useEffect(() => {
    const justFinishedGenerating = prevGeneratingRef.current && !isGeneratingProposals;
    if ((justFinishedGenerating && hasProposals && !designError) || (!prevHasProposalsRef.current && hasProposals)) {
      setGeneratorExpanded(false);
      setProposalListExpanded(true);
    } else if (prevHasProposalsRef.current && !hasProposals) {
      setGeneratorExpanded(true);
    }
    prevGeneratingRef.current = isGeneratingProposals;
    prevHasProposalsRef.current = hasProposals;
  }, [isGeneratingProposals, hasProposals, designError]);

  const loadCount = document.base_structure.walls.filter((w) => w.is_load_bearing).length;
  const nonLoadCount = document.base_structure.walls.length - loadCount;

  const toggleSheetOption = (sheet: ExportSheetId) => {
    const exists = dxfOptions.sheets.includes(sheet);
    const next = exists
      ? dxfOptions.sheets.filter((s) => s !== sheet)
      : [...dxfOptions.sheets, sheet];
    if (next.length > 0) {
      onDxfOptionsChange({ ...dxfOptions, sheets: next });
    }
  };

  return (
    <aside className="w-[292px] h-full shrink-0 bg-white border-r border-slate-200 flex flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* STAGE 1: UNIFIED FLOORPLAN IMPORT + STRUCTURE PROOFING */}
        {stage === 'base' && (
          <>
            <section className="space-y-3">
              <button
                type="button"
                onClick={() => setImportExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
              >
                <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  {importExpanded ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  1. 导入户型图
                </span>
                {hasWalls && (
                  <span className="text-xs text-blue-600 group-hover:text-blue-700 font-medium whitespace-nowrap">
                    {importExpanded ? '收起' : '重新上传'}
                  </span>
                )}
              </button>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setImportExpanded(true);
                    onUploadFile(file);
                  }
                  e.target.value = '';
                }}
              />

              <input
                ref={jsonInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file && onImportBimJson) {
                    onImportBimJson(file);
                    setImportExpanded(false);
                    setProofingExpanded(true);
                  }
                  e.target.value = '';
                }}
              />

              {importExpanded && (
                <>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    上传黑白 CAD 原始户型图（PNG/JPG），自动识别承重墙、隔墙与门窗并转成矢量底图。
                  </p>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-4 px-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 hover:bg-slate-100 hover:border-blue-500 transition-colors flex flex-col items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <FileUp className="w-5 h-5 text-slate-500" />
                    <span className="text-xs font-medium text-slate-700">点击上传原始户型图</span>
                    <span className="text-[11px] text-slate-400">PNG · JPG · WebP</span>
                  </button>

                  {onLoadSample88 && (
                    <div className="p-2.5 rounded-lg border border-amber-200 bg-amber-50/70 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-amber-900">
                          开发调试样板（0 Token）
                        </span>
                        {hasWalls && onResetWorkspace && (
                          <button
                            type="button"
                            onClick={onResetWorkspace}
                            className="text-[11px] text-amber-700 hover:text-amber-900 underline cursor-pointer"
                          >
                            清空缓存
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onLoadSample88(true);
                          setImportExpanded(false);
                          setProofingExpanded(true);
                        }}
                        className="w-full py-1.5 px-2.5 text-xs font-medium text-amber-950 bg-amber-200/80 hover:bg-amber-200 rounded-md transition-colors cursor-pointer"
                      >
                        载入 88.7㎡ 样板（含 3 套方案）
                      </button>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onLoadSample88(false);
                            setImportExpanded(false);
                            setProofingExpanded(true);
                          }}
                          className="py-1.5 px-2 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-md transition-colors cursor-pointer"
                        >
                          仅载入底图
                        </button>
                        {onImportBimJson && (
                          <button
                            type="button"
                            onClick={() => jsonInputRef.current?.click()}
                            className="py-1.5 px-2 text-[11px] font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-md transition-colors cursor-pointer"
                          >
                            导入 BIM JSON
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {cvResult && (
                    <div className="space-y-3 pt-2 border-t border-slate-200">
                      <div className="rounded-md overflow-hidden border border-slate-200 bg-white">
                        <img
                          src={cvResult.previewDataUrl}
                          alt="上传户型预览"
                          referrerPolicy="no-referrer"
                          className="w-full h-28 object-contain bg-white"
                        />
                      </div>

                      <div className="flex items-center justify-between text-xs text-slate-500 font-mono tabular-nums">
                        <span>{cvResult.widthPx}×{cvResult.heightPx} px</span>
                        <span>承重像素 {(cvResult.solidBlackRatio * 100).toFixed(1)}%</span>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          外围总宽校准（mm，留空则自动读图）
                        </label>
                        <input
                          type="number"
                          value={targetWidthMm}
                          onChange={(e) => onTargetWidthChange(e.target.value)}
                          placeholder="留空自动识别尺寸，或手动填如 12600"
                          className="w-full px-3 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md focus:outline-none focus:border-blue-600"
                        />
                      </div>

                      <button
                        type="button"
                        disabled={isParsing}
                        onClick={async () => {
                          const ok = await onRunHybridParse();
                          if (ok) {
                            setImportExpanded(false);
                            setProofingExpanded(true);
                          }
                        }}
                        className="w-full py-2.5 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {isParsing ? (
                          <>
                            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span className="truncate">{parseProgress || '识别与正交规整中...'}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3.5 h-3.5" />
                            执行 AI 识别并生成底图
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}

              {parseError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
                  {parseError}
                </div>
              )}

              {rectificationStats && hasWalls && !importExpanded && (
                <div className="text-[11px] text-slate-500 font-mono tabular-nums pl-5">
                  已规整 {rectificationStats.orthogonalizedWalls} 段墙体 · 比例 {rectificationStats.scaleFactorApplied}
                </div>
              )}
            </section>

            {/* Structure Proofing & Lock */}
            <section className="pt-4 border-t border-slate-200 space-y-3">
              <button
                type="button"
                onClick={() => setProofingExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  {proofingExpanded ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  校对承重红线
                </span>
                <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
                  {!hasWalls ? '待生成底图' : isLocked ? '已锁定' : '可编辑'}
                </span>
              </button>

              {proofingExpanded && (
                <>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    核对承重墙与排污立管位置，也可直接手动画墙；锁定后 AI 生成方案将严格保护红线。
                  </p>

                  {/* Proofing Tool Segmented Buttons */}
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { id: 'select' as const, label: '选择 / 拖拽', icon: MousePointer2 },
                      { id: 'toggle_load' as const, label: '切承重墙', icon: ShieldAlert },
                      { id: 'draw_wall' as const, label: '正交绘墙', icon: PenLine },
                      { id: 'add_mep' as const, label: '标排污立管', icon: PlusCircle },
                    ].map((tool) => {
                      const Icon = tool.icon;
                      const active = activeTool === tool.id;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          disabled={isLocked && tool.id !== 'select'}
                          onClick={() => onSelectTool(tool.id)}
                          className={`px-2.5 py-2 text-xs font-medium rounded-md border flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 ${
                            active
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          {tool.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Structure Summary */}
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="py-2 bg-slate-50 rounded-md">
                      <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">{loadCount}</div>
                      <div className="text-[11px] text-slate-500">承重墙</div>
                    </div>
                    <div className="py-2 bg-slate-50 rounded-md">
                      <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">{nonLoadCount}</div>
                      <div className="text-[11px] text-slate-500">普通墙</div>
                    </div>
                    <div className="py-2 bg-slate-50 rounded-md">
                      <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                        {document.base_structure.mep_nodes.length}
                      </div>
                      <div className="text-[11px] text-slate-500">管井烟道</div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={onToggleBaselineLock}
                    className={`w-full py-2.5 px-4 text-xs font-medium rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer ${
                      isLocked
                        ? 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-300'
                        : 'bg-blue-600 text-white hover:bg-blue-700'
                    }`}
                  >
                    {isLocked ? (
                      <>
                        <Unlock className="w-3.5 h-3.5" />
                        解锁底图继续修改
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5" />
                        锁定底图并进入 AI 方案
                      </>
                    )}
                  </button>
                </>
              )}
            </section>

            {/* Collapsible 9-Layer CAD Switcher */}
            <section className="pt-4 border-t border-slate-200 space-y-2">
              <button
                type="button"
                onClick={() => setLayersExpanded((v) => !v)}
                className="w-full flex items-center justify-between text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-500" />
                  CAD 图层显示（{CAD_LAYERS.length}层）
                </span>
                {layersExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                )}
              </button>

              {layersExpanded && (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                  {CAD_LAYERS.map((layer) => {
                    const vis = visibleLayers[layer.id];
                    return (
                      <button
                        key={layer.id}
                        type="button"
                        onClick={() => onToggleLayer(layer.id)}
                        className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left bg-white hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-xs shrink-0 border border-slate-300"
                            style={{ backgroundColor: layer.lightColor }}
                          />
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-slate-800 truncate">{layer.label}</div>
                            <div className="text-[10px] font-mono text-slate-400 truncate">{layer.id}</div>
                          </div>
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
              )}
            </section>
          </>
        )}

        {/* STAGE 2: AI SPATIAL PLANNING & COMPLIANCE AUDIT */}
        {stage === 'design' && (
          <>
            <section className="space-y-3">
              <button
                type="button"
                onClick={() => setGeneratorExpanded((v) => !v)}
                className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
              >
                <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                  {generatorExpanded ? (
                    <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  2. 业主需求与 AI 方案
                </span>
                {hasProposals && (
                  <span className="text-xs text-blue-600 group-hover:text-blue-700 font-medium whitespace-nowrap">
                    {generatorExpanded ? '收起' : '重新生成'}
                  </span>
                )}
              </button>

              {generatorExpanded && (
                <>
                  <p className="text-xs text-slate-500 leading-relaxed">
                    输入居住诉求，生成 3 套互斥拆改与布置方案，并自动校验承重红线与人体工学净距。
                  </p>

                  <textarea
                    rows={3}
                    value={clientBrief}
                    onChange={(e) => onClientBriefChange(e.target.value)}
                    placeholder="输入家庭结构、收纳偏好、厨卫改造及书房需求..."
                    className="w-full p-2.5 text-xs text-slate-800 border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600 resize-none leading-relaxed"
                  />

                  <div className="flex flex-wrap gap-1.5">
                    {BRIEF_TAGS.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() =>
                          onClientBriefChange(clientBrief.includes(tag) ? clientBrief : `${clientBrief}${clientBrief ? '；' : ''}${tag}`)
                        }
                        className="px-2 py-1 text-[11px] text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
                      >
                        + {tag}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={isGeneratingProposals}
                    onClick={onGenerateProposals}
                    className="w-full py-2.5 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {isGeneratingProposals ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                        <span className="truncate">{designProgress || 'AI 推理生成三套互斥方案中...'}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5" />
                        生成三套互斥拆改方案
                      </>
                    )}
                  </button>
                </>
              )}

              {designError && (
                <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 leading-relaxed">
                  {designError}
                </div>
              )}
            </section>

            {/* Proposal Switcher (Auto-collapses after user picks a proposal) */}
            <section className="pt-4 border-t border-slate-200 space-y-2">
              <button
                type="button"
                onClick={() =>
                  document.design_proposals.length > 0 && setProposalListExpanded((v) => !v)
                }
                className={`w-full flex items-center justify-between text-left ${
                  document.design_proposals.length > 0 ? 'cursor-pointer' : 'cursor-default'
                }`}
              >
                <h3 className="text-xs font-semibold text-slate-800">方案比选</h3>
                <span className="flex items-center gap-1 text-xs font-mono tabular-nums text-slate-500">
                  {document.design_proposals.length} 套方案
                  {document.design_proposals.length > 0 &&
                    (proposalListExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    ))}
                </span>
              </button>

              {document.design_proposals.length === 0 ? (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
                  暂无生成方案，请点击上方按钮生成三套互斥平面布置方案。
                </div>
              ) : !proposalListExpanded && activeProposal ? (
                <button
                  type="button"
                  onClick={() => setProposalListExpanded(true)}
                  className="w-full text-left px-3 py-2 rounded-lg border border-blue-200 bg-blue-50/40 hover:bg-blue-50 transition-colors flex items-center justify-between gap-2 cursor-pointer"
                >
                  <span className="text-xs font-medium text-slate-900 truncate">
                    {activeProposal.proposal_name}
                  </span>
                  <span className="text-[11px] text-blue-600 shrink-0">切换</span>
                </button>
              ) : (
                <div className="space-y-2">
                  {document.design_proposals.map((prop: DesignProposal) => {
                    const active = prop.proposal_id === activeProposalId;
                    return (
                      <button
                        key={prop.proposal_id}
                        type="button"
                        onClick={() => {
                          onSelectProposal(prop.proposal_id);
                          setProposalListExpanded(false);
                        }}
                        className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                          active
                            ? 'border-blue-600 bg-blue-50/50'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900">{prop.proposal_name}</div>
                        <p className="text-[11px] text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                          {prop.design_rationale}
                        </p>
                        <div className="mt-2 text-[11px] font-mono tabular-nums text-slate-500">
                          拆墙 {prop.demolished_walls.length} · 新建 {prop.new_walls.length} · 图块{' '}
                          {prop.furniture_blocks.length}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Proposal Refinement Tools (A-02 Demolish / A-03 New Wall & Door / A-04 Furniture) */}
            {document.design_proposals.length > 0 && (
              <section className="pt-4 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-800">方案微调工具</h3>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!canUndo}
                      onClick={onUndo}
                      title="撤销 (Ctrl+Z)"
                      className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!canRedo}
                      onClick={onRedo}
                      title="重做 (Ctrl+Shift+Z)"
                      className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-35 cursor-pointer"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>
                    {canResetProposal && (
                      <button
                        type="button"
                        onClick={onResetProposal}
                        title="恢复为 AI 初始方案"
                        className="px-1.5 py-1 rounded-md border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-100 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        还原
                      </button>
                    )}
                  </div>
                </div>

                {designSheet === 'original' ? (
                  <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-800">
                      <Lock className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                      <span>A-01 原始结构为只读对照</span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-relaxed">
                      多套 AI 方案共享同一结构底图。如需修改承重墙、原始隔墙或管道井，请返回「1 户型校对」。
                    </p>
                    {onGoToBaselineStage && (
                      <button
                        type="button"
                        onClick={onGoToBaselineStage}
                        className="w-full py-1.5 px-2.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-md transition-colors cursor-pointer"
                      >
                        前往「1 户型校对」编辑底图
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5">
                    {(designSheet === 'demolition'
                      ? [
                          { id: 'toggle_demolish' as const, label: '点选拆墙 / 恢复', icon: Hammer },
                          { id: 'select' as const, label: '选择查看', icon: MousePointer2 },
                        ]
                      : designSheet === 'construction'
                        ? [
                            { id: 'draw_new_wall' as const, label: '画新建墙', icon: PenLine },
                            { id: 'add_door' as const, label: '开新门洞', icon: DoorOpen },
                            { id: 'select' as const, label: '选择 / 调端点', icon: MousePointer2 },
                          ]
                        : designSheet === 'mep'
                          ? [
                              { id: 'select' as const, label: '选择 / 移点位', icon: MousePointer2 },
                              { id: 'place_mep_point' as const, label: '水电配点', icon: Zap },
                            ]
                          : designSheet === 'ceiling'
                            ? [
                                { id: 'select' as const, label: '选择 / 移风口', icon: MousePointer2 },
                                { id: 'place_hvac_vent' as const, label: '添风口 / 检修口', icon: Wind },
                              ]
                            : designSheet === 'lighting'
                              ? [
                                  { id: 'select' as const, label: '选择 / 移灯位', icon: MousePointer2 },
                                  { id: 'place_luminaire' as const, label: '布置灯具', icon: Lightbulb },
                                ]
                              : designSheet === 'paving'
                                ? [{ id: 'select' as const, label: '点选铺贴 / 拖起铺点', icon: MousePointer2 }]
                                : [
                                    { id: 'select' as const, label: '选择 / 移家具', icon: MousePointer2 },
                                    { id: 'place_furniture' as const, label: '添家具', icon: Sofa },
                                    { id: 'toggle_demolish' as const, label: '点选拆墙', icon: Hammer },
                                    { id: 'draw_new_wall' as const, label: '画新建墙', icon: PenLine },
                                    { id: 'add_door' as const, label: '开新门洞', icon: DoorOpen },
                                    { id: 'place_mep_point' as const, label: '水电配点', icon: Zap },
                                  ]
                    ).map((tool) => {
                      const Icon = tool.icon;
                      const active = activeTool === tool.id;
                      const fullSpan =
                        designSheet === 'paving' ||
                        (designSheet === 'construction' && tool.id === 'select');
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => onSelectTool(tool.id)}
                          className={`px-2.5 py-2 text-xs font-medium rounded-md border flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                            fullSpan ? 'col-span-2 justify-center' : ''
                          } ${
                            active
                              ? 'bg-slate-900 text-white border-slate-900'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          {tool.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {designSheet === 'demolition' && activeProposal && (
                  <div className="flex items-center justify-between text-[11px] px-0.5 text-slate-500">
                    <span>已标记拆除 {activeProposal.demolished_walls.length} 段非承重墙</span>
                    <span className="text-amber-700">承重墙红线自动保护</span>
                  </div>
                )}

                {designSheet === 'construction' && activeProposal && (
                  <div className="flex items-center justify-between text-[11px] px-0.5 text-slate-500">
                    <span>
                      新建墙 {activeProposal.new_walls.length} 段 · 新开门洞 {activeProposal.new_openings.length} 处
                    </span>
                    <span className="text-slate-400">可拖红点调墙长</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onAutoGenerateMepPoints(true, 'all')}
                    title="同步刷新 A-05~A-08（自动保留已锁定的手动修改）"
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md border flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                      isConstructionStale
                        ? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100'
                        : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    {isConstructionStale ? '待同步深化图' : '同步深化图'}
                  </button>
                  <button
                    type="button"
                    onClick={onAutoSolveCollisions}
                    className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                    自动避让
                  </button>
                </div>

                {(designSheet === 'mep' ||
                  designSheet === 'ceiling' ||
                  designSheet === 'lighting' ||
                  designSheet === 'paving') && (
                  <div className="flex items-center justify-between text-[11px] px-0.5">
                    <span className="text-slate-400">手动修改项已自动锁定防覆盖</span>
                    <button
                      type="button"
                      onClick={() => onAutoGenerateMepPoints(true, designSheet)}
                      className="text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap cursor-pointer"
                    >
                      仅刷新当前图
                    </button>
                  </div>
                )}

                {/* Inline Furniture Picker when place_furniture is active */}
                {activeTool === 'place_furniture' && (
                  <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
                    <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                      {(
                        [
                          { id: 'all', label: '全部' },
                          { id: 'living', label: '客餐厅' },
                          { id: 'bedroom', label: '卧室' },
                          { id: 'wet', label: '厨卫' },
                          { id: 'storage', label: '收纳' },
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat.id}
                          type="button"
                          onClick={() => setFurnCategory(cat.id)}
                          className={`px-2 py-1 text-[11px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                            furnCategory === cat.id
                              ? 'bg-slate-900 text-white'
                              : 'bg-white text-slate-600 border border-slate-200 hover:text-slate-900'
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>

                    <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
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
                              className={`w-full px-2 py-1.5 rounded-md border text-left flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer ${
                                picked
                                  ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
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
                  </div>
                )}

                {/* Inline Door Type Selector when add_door is active */}
                {activeTool === 'add_door' && (
                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => onNewDoorTypeChange('door')}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        newDoorType === 'door'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      平开门 850mm
                    </button>
                    <button
                      type="button"
                      onClick={() => onNewDoorTypeChange('sliding_door')}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        newDoorType === 'sliding_door'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      推拉门 1500mm
                    </button>
                  </div>
                )}

                {/* Inline MEP Point Picker when place_mep_point is active */}
                {activeTool === 'place_mep_point' && (
                  <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-slate-700">选择点位类型（点击墙面落点）</span>
                      {mepPoints.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onAutoGenerateMepPoints(false)}
                          className="text-[11px] text-blue-600 hover:text-blue-700 font-medium whitespace-nowrap cursor-pointer"
                        >
                          全部重算
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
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
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 text-xs">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{
                                  backgroundColor:
                                    meta.system === 'electrical' ? '#EA580C' : '#0284C7',
                                }}
                              />
                              <span className="truncate">{meta.label}</span>
                            </div>
                            <div className="text-[10px] font-mono tabular-nums text-slate-400 pl-3.5 mt-0.5">
                              {meta.shortCode} · H+{meta.defaultElevationMm}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Inline HVAC Vent Picker when place_hvac_vent is active (A-06) */}
                {activeTool === 'place_hvac_vent' && (
                  <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-700">选择风口 / 检修口（点击画布落位）</div>
                    <div className="space-y-1">
                      {(Object.keys(HVAC_VENT_META) as HvacVentKind[]).map((kind) => {
                        const meta = HVAC_VENT_META[kind];
                        const picked = pendingHvacKind === kind;
                        return (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => onSelectPendingHvacKind?.(kind)}
                            className={`w-full px-2.5 py-1.5 rounded-md border text-left flex items-center justify-between text-xs transition-colors cursor-pointer ${
                              picked
                                ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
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
                  </div>
                )}

                {/* Inline Luminaire Picker when place_luminaire is active (A-07) */}
                {activeTool === 'place_luminaire' && (
                  <div className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-700">选择灯具类型（点击画布布置并自动入回路）</div>
                    <div className="grid grid-cols-2 gap-1.5">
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
                                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <div className="text-xs truncate">{meta.label}</div>
                            <div className="text-[10px] font-mono text-slate-400 truncate mt-0.5">
                              {meta.defaultWattSpec}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="space-y-1.5 pt-0.5">
                  <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showRenovationOverlay}
                      onChange={(e) => onToggleRenovationOverlay(e.target.checked)}
                      className="rounded border-slate-300 accent-blue-600"
                    />
                    画布叠加显示拆改标注（黄虚线 / 红斜线）
                  </label>

                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showMepOverlay}
                        onChange={(e) => onToggleMepOverlay(e.target.checked)}
                        className="rounded border-slate-300 accent-blue-600"
                      />
                      画布叠加显示水电点位
                    </label>
                    {mepPoints.length > 0 && (
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        电 {elecCount} · 水 {plumbCount}
                      </span>
                    )}
                  </div>

                  {onToggleLinkFurnitureMove && (
                    <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={linkFurnitureMove}
                        onChange={(e) => onToggleLinkFurnitureMove(e.target.checked)}
                        className="rounded border-slate-300 accent-blue-600"
                      />
                      拖动家具联动宿主水电与灯位
                    </label>
                  )}
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  {activeTool === 'place_furniture'
                    ? '在上方选好家具后，直接点击画布落位（自动贴墙吸附，按 R 可旋转）。'
                    : activeTool === 'toggle_demolish'
                      ? '点击画布上的非承重墙切换拆除或恢复，承重墙受保护不可拆除。'
                      : activeTool === 'draw_new_wall'
                        ? '在画布上点击起点与终点拉出正交新建隔墙。'
                        : activeTool === 'add_door'
                          ? '点击任意非承重墙或新建红墙，在点击位置新开门洞。'
                          : activeTool === 'place_mep_point'
                            ? '点击墙面或地面即可放置插座/开关/水口，自动贴墙吸附，选中可在右侧改标高 H。'
                            : activeTool === 'place_hvac_vent'
                              ? '点击画布放置风口或检修口，选中后可拖拽、按 R 旋转 90° 或在右侧改尺寸。'
                              : activeTool === 'place_luminaire'
                                ? '点击画布布置灯具，系统会自动归入所在房间回路并连好开关控制弧线。'
                                : designSheet === 'ceiling'
                                  ? '点击任意吊顶区或窗帘盒可在右侧修改标高与样式；直接拖拽空调风口或检修口可调整位置。'
                                  : designSheet === 'lighting'
                                    ? '直接拖拽灯具或开关可实时调整位置与回路弧线；选中灯具可在右侧修改回路与单/双控。'
                                    : designSheet === 'paving'
                                      ? '点击房间可在右侧切换瓷砖/地板与规格，拖动红十字「起铺点」实时移砖缝，点击门洞可改过门石/压条。'
                                      : '选中电器或衣柜自动显示开门操作净区，受阻时红斜线预警；支持 Ctrl+Z 撤销。'}
                </p>
              </section>
            )}

            {/* Deterministic Architectural & Ergonomic Compliance Audit */}
            {complianceReport && (
              <section className="pt-4 border-t border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">红线与人体工学校验</h3>
                  <span className="text-xs font-mono tabular-nums text-slate-600">
                    通过 {complianceReport.passedCount}/{complianceReport.checks.length}
                  </span>
                </div>

                <div className="space-y-1.5">
                  {complianceReport.checks.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => item.focusPoint && onFocusPoint(item.focusPoint)}
                      className={`w-full text-left p-2.5 rounded-md border text-xs transition-colors ${
                        item.focusPoint ? 'cursor-pointer hover:bg-slate-50' : 'cursor-default'
                      } border-slate-200 bg-white`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-800 flex items-center gap-1.5">
                          {item.status === 'pass' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : item.status === 'warn' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          ) : (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          )}
                          {item.title}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">{item.ruleCode}</span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">{item.detail}</p>
                    </button>
                  ))}
                </div>

                {(complianceReport.failCount > 0 || complianceReport.warnCount > 0) && (
                  <button
                    type="button"
                    onClick={onAutoSolveCollisions}
                    className="w-full py-2 px-3 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    执行毫米级防碰撞自动求解
                  </button>
                )}
              </section>
            )}

            {/* Cross-Discipline Clash Audit (A-01 ~ A-08) */}
            {activeProposal && (
              <section className="pt-4 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">跨专业碰撞校核（A-01~A-08）</h3>
                  <span
                    className={`text-xs font-mono tabular-nums ${
                      crossClashes.length === 0 ? 'text-emerald-600' : 'text-red-600 font-medium'
                    }`}
                  >
                    {crossClashes.length === 0 ? '0 冲突' : `${crossClashes.length} 处待处理`}
                  </span>
                </div>

                {crossClashes.length === 0 ? (
                  <div className="p-2.5 rounded-md border border-slate-200 bg-white text-xs text-slate-600 flex items-center gap-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>梁底避让、门洞避让、涉水安全与开关对位均通过</span>
                  </div>
                ) : (
                  <div className="space-y-1.5">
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
                          className="w-full text-left p-2.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-xs transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-slate-800 flex items-center gap-1.5">
                              {clash.severity === 'fail' ? (
                                <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              )}
                              {clash.title}
                            </span>
                            <span className="text-[10px] font-mono text-blue-600 shrink-0">{sheetTag}</span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">{clash.detail}</p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {/* Compact Collapsible CAD / BIM Drawing Export */}
            {hasWalls && (
              <section className="pt-4 border-t border-slate-200 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setExportExpanded((v) => !v)}
                  className="w-full flex items-center justify-between text-xs font-semibold text-slate-800 hover:text-slate-900 cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Download className="w-3.5 h-3.5 text-blue-600" />
                    导出图纸
                  </span>
                  <span className="flex items-center gap-1.5 text-[11px] font-normal font-mono tabular-nums text-slate-500">
                    {dxfOptions.sheets.length}张 · DXF/JSON
                    {exportExpanded ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                  </span>
                </button>

                {exportExpanded && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1 p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                      {(
                        [
                          { key: 'original', label: 'A-01 原始结构' },
                          { key: 'demolition', label: 'A-02 墙体拆除' },
                          { key: 'construction', label: 'A-03 新建墙体' },
                          { key: 'layout', label: 'A-04 平面布置' },
                          { key: 'mep', label: 'A-05 水电点位' },
                          { key: 'ceiling', label: 'A-06 天花吊顶' },
                          { key: 'lighting', label: 'A-07 灯位灯控' },
                          { key: 'paving', label: 'A-08 地面铺贴' },
                        ] as const
                      ).map((item) => (
                        <label
                          key={item.key}
                          className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer py-0.5 whitespace-nowrap"
                        >
                          <input
                            type="checkbox"
                            checked={dxfOptions.sheets.includes(item.key)}
                            onChange={() => toggleSheetOption(item.key)}
                            className="rounded border-slate-300 accent-blue-600"
                          />
                          {item.label}
                        </label>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeDimensions}
                          onChange={(e) =>
                            onDxfOptionsChange({ ...dxfOptions, includeDimensions: e.target.checked })
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                        尺寸链
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeRoomTags}
                          onChange={(e) =>
                            onDxfOptionsChange({ ...dxfOptions, includeRoomTags: e.target.checked })
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                        房间标注
                      </label>
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeTitleBlocks}
                          onChange={(e) =>
                            onDxfOptionsChange({ ...dxfOptions, includeTitleBlocks: e.target.checked })
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                        图框
                      </label>
                      {onToggleQuadPreview && (
                        <label className="flex items-center gap-1 cursor-pointer text-blue-700">
                          <input
                            type="checkbox"
                            checked={showQuadPreview}
                            onChange={(e) => onToggleQuadPreview(e.target.checked)}
                            className="rounded border-slate-300 accent-blue-600"
                          />
                          多图并排预览
                        </label>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={onDownloadDxf}
                      className="w-full py-2 px-3 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      导出 .DXF 施工图
                    </button>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={onDownloadJson}
                        className="py-1.5 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <FileJson className="w-3 h-3" />
                        BIM JSON
                      </button>
                      <button
                        type="button"
                        onClick={onOpenCodeModal}
                        className="py-1.5 px-2.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <Code2 className="w-3 h-3" />
                        Python 代码
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* STAGE 3: BIM AUTOMATED BOQ & COST ESTIMATION */}
        {stage === 'boq' && (
          <>
            <section className="space-y-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">3. 自动工程算量（BOQ）</h2>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  直连毫米级 BIM 墙体、门窗洞口、房间多边形与定制图块，自动计算工程量并一键导出 Excel 预算底表。
                </p>
              </div>

              {/* Active Proposal Switcher */}
              {document.design_proposals.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-700">核算方案</div>
                  <div className="space-y-1">
                    {document.design_proposals.map((p) => {
                      const active = p.proposal_id === activeProposal?.proposal_id;
                      return (
                        <button
                          key={p.proposal_id}
                          type="button"
                          onClick={() => onSelectProposal(p.proposal_id)}
                          className={`w-full text-left px-2.5 py-2 rounded-lg border text-xs transition-colors cursor-pointer ${
                            active
                              ? 'border-blue-600 bg-blue-50/70 text-blue-900 font-medium'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="truncate">{p.proposal_name}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Geometric Calculation Parameters */}
              <div className="space-y-2.5 border border-slate-200 rounded-lg p-3 bg-slate-50">
                <div className="text-xs font-semibold text-slate-700">BIM 算量几何基准</div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 block">建筑层高 (mm)</span>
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
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 block">地面铺贴厚 (mm)</span>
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
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 block">通顶衣柜高 (mm)</span>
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
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-slate-500 block">卫生间防水高 (mm)</span>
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
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md text-slate-900 focus:outline-none focus:border-blue-500"
                    />
                  </label>
                </div>

                <label className="space-y-1 block">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>工程管理费率 (%)</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {boqSettings.managementFeePercent}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={15}
                    step={1}
                    value={boqSettings.managementFeePercent}
                    onChange={(e) =>
                      onUpdateBoqSettings({ managementFeePercent: Number(e.target.value) })
                    }
                    className="w-full accent-blue-600 cursor-pointer"
                  />
                </label>

                <div className="pt-1.5 border-t border-slate-200 space-y-1.5">
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={boqSettings.deductSkirtingBehindTallCabinets}
                      onChange={(e) =>
                        onUpdateBoqSettings({ deductSkirtingBehindTallCabinets: e.target.checked })
                      }
                      className="rounded border-slate-300 accent-blue-600"
                    />
                    自动扣除通顶衣柜/高柜背后踢脚线
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={boqSettings.includeMepAndLighting}
                      onChange={(e) =>
                        onUpdateBoqSettings({ includeMepAndLighting: e.target.checked })
                      }
                      className="rounded border-slate-300 accent-blue-600"
                    />
                    纳入水电点位与灯具安装估算
                  </label>
                </div>
              </div>

              {/* Reference Unit Price Tier */}
              <div className="space-y-2 border border-slate-200 rounded-lg p-3 bg-white">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700">参考综合单价档位</span>
                  {boqCustomPriceCount > 0 && (
                    <button
                      type="button"
                      onClick={onResetBoqPrices}
                      className="text-[11px] text-blue-600 hover:text-blue-700 font-medium cursor-pointer"
                    >
                      重置 {boqCustomPriceCount} 项改价
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      { id: 'economy', label: '经济实用' },
                      { id: 'standard', label: '品质改善' },
                      { id: 'premium', label: '高端全案' },
                    ] as { id: BoqPricingTier; label: string }[]
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onUpdateBoqSettings({ pricingTier: t.id })}
                      className={`py-1.5 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                        boqSettings.pricingTier === t.id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  可在右侧清单中直接编辑任意分项单价，导出的 Excel 含实时公式，打开即可二次调价。
                </p>
              </div>

              <button
                type="button"
                onClick={onDownloadBoqExcel}
                className="w-full py-2.5 px-4 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                导出 Excel 预算底表 (.xlsx)
              </button>

              <button
                type="button"
                onClick={onDownloadBoqCsv}
                className="w-full py-2 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FileText className="w-3.5 h-3.5 text-slate-500" />
                导出工程量明细 (.CSV)
              </button>
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
