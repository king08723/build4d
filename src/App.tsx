import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Camera,
  Check,
  ChevronDown,
  CloudCheck,
  CloudOff,
  Code2,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Image as ImageIcon,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Moon,
  Save,
  SlidersHorizontal,
  Sun,
  Wand2,
} from 'lucide-react';
import {
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type Beam,
  type BimDocument,
  type CadLayerId,
  type CeilingZone,
  type CrossDisciplineClash,
  type CurtainBox,
  type DataProvenance,
  type DesignProposal,
  type DrawingSheetMode,
  type ExportSheetId,
  type FurnitureBlock,
  type HvacVent,
  type HvacVentKind,
  type LightingCircuit,
  type LuminaireKind,
  type LuminairePoint,
  type MepNode,
  type NewWall,
  type Opening,
  type PavingZone,
  type Point2D,
  type ProposalMepPoint,
  type ProposalMepPointKind,
  type SelectedEntity,
  type ThresholdStone,
  type Wall,
  type WorkflowStage,
  polygonCentroid,
  wallLengthMm,
} from './shared/bimSchema';
import { getBlockDefinition } from './shared/cadBlocks';
import { type CvPreAnalysisResult, analyzeFloorplanBitmap } from './lib/cvPreAnalyzer';
import type { RectificationStats } from './lib/floorplanRectifier';
import { enforceAndSolveProposal, evaluateProposalCompliance } from './lib/ergonomicSolver';
import {
  DEFAULT_OPENING_SPECS,
  computeOpeningPlacementOnWall,
  createDefaultRoomPolygon,
} from './lib/baseEditorHelpers';
import {
  type SyncTargetSheet,
  applyRoomElevationUpdate,
  applyScaleCalibrationToDoc,
  enrichProposalWithConstructionPlans,
  evaluateCrossDisciplineClashes,
  isConstructionPlanStale,
} from './lib/constructionSync';
import { rebuildLightingCircuits } from './lib/ceilingSolver';
import {
  optimizeSinglePavingZone,
  recalculatePavingZoneMetrics,
  summarizePavingPlan,
} from './lib/pavingSolver';
import { DEFAULT_DXF_OPTIONS, type DxfExportOptions, exportBimToDxf } from './lib/dxfExporter';
import {
  DEFAULT_BOQ_SETTINGS,
  type BoqCalculationSettings,
  calculateBimBoq,
} from './lib/boqCalculator';
import { exportBoqToCsv, exportBoqToExcel } from './lib/boqExcelExporter';
import {
  type ClipboardSummary,
  type EntityClipboardState,
  buildClipboardPayload,
  canCopyEntity,
  executeClipboardPaste,
} from './lib/entityClipboard';
import { CadCanvas } from './components/CadCanvas';
import { LeftSidebar } from './components/LeftSidebar';
import { RightInspector } from './components/RightInspector';
import { CodeExportModal } from './components/CodeExportModal';
import { AuthModal, type AuthSuccessPayload } from './components/AuthModal';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { ProjectsModal } from './components/ProjectsModal';
import { BoqWorkspace } from './components/BoqWorkspace';
import type { Model3dExportActions } from './components/Model3dWorkspace';
import type { RenderExportActions, RenderSlotSyncState } from './components/RenderWorkspace';
import type { GeneratedRenderItem, RenderStyleId } from './lib/renderPromptBuilder';
import type { FixedRenderSlotId } from './lib/renderCameraSolver';
import type {
  AuthUser,
  ModelSlotId,
  ProjectSummary,
  PublicUserModelConfig,
} from './shared/modelConfig';
import { DesignPlanStudioModal } from './components/DesignPlanStudioModal';
import {
  applyQuickFixToDocument,
  applySiteChecklistToggle,
  applyVerifyActionToDocument,
} from './lib/triColorAuditActions';
import type { BimQuickFix, BimVerifyAction } from './lib/rules';
import type { DesignPlanAsset, SiteChecklistItem } from './shared/bimSchema';
import { EMPTY_BIM_DOCUMENT, useBimStore } from './store/useBimStore';
import { useViewportStore } from './store/useViewportStore';
import { useWorkflowStore } from './store/useWorkflowStore';
import { useRenderStore } from './store/useRenderStore';

const Model3dWorkspace = lazy(() => import('./components/Model3dWorkspace'));
const RenderWorkspace = lazy(() => import('./components/RenderWorkspace'));
import {
  DEV_FIXTURES_ENABLED,
  buildSample88BimDocument,
  clearWorkspaceCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
} from './dev/sampleFloorplan88';

const isDownstreamStage = (s: WorkflowStage): boolean =>
  s === 'boq' || s === 'model3d' || s === 'render';

const EXPORT_SHEET_META: { id: ExportSheetId; code: string; label: string }[] = [
  { id: 'original', code: 'A-01', label: '原图' },
  { id: 'demolition', code: 'A-02', label: '拆墙' },
  { id: 'construction', code: 'A-03', label: '新建' },
  { id: 'layout', code: 'A-04', label: '布置' },
  { id: 'mep', code: 'A-05', label: '水电' },
  { id: 'ceiling', code: 'A-06', label: '吊顶' },
  { id: 'lighting', code: 'A-07', label: '灯控' },
  { id: 'paving', code: 'A-08', label: '铺贴' },
];

function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Moves an A-05 MEP point and propagates single-source-of-truth updates in real time:
 * - Lighting switches / bedside 2-way switches -> bound A-07 circuit switch_positions & arcs
 * - Floor drains -> bound A-08 wet-zone drain_slope_arrow endpoint
 */
function applyMepPointMoveWithCrossLinks(
  p: DesignProposal,
  index: number,
  nextPos: Point2D
): DesignProposal {
  const mepList = p.mep_points || [];
  const target = mepList[index];
  if (!target) return p;
  const oldPos = target.position;
  const nextMepPoints = mepList.map((mp, i) =>
    i === index ? { ...mp, position: nextPos, source: 'manual' as const } : mp
  );

  let nextCeilingPlan = p.ceiling_plan;
  if (
    nextCeilingPlan &&
    (target.kind === 'switch_panel' || target.label.includes('床头'))
  ) {
    let circuitChanged = false;
    const updatedCircuits = nextCeilingPlan.circuits.map((c) => {
      const mepIds = c.switch_mep_ids
        ? [...c.switch_mep_ids]
        : c.switch_positions.map(() => null as string | null);
      let localChanged = false;
      const updatedPositions = c.switch_positions.map((sp, sIdx) => {
        const boundMatch = mepIds[sIdx] === target.id;
        const legacyNear =
          !mepIds[sIdx] && Math.hypot(sp[0] - oldPos[0], sp[1] - oldPos[1]) <= 160;
        if (boundMatch || legacyNear) {
          mepIds[sIdx] = target.id;
          localChanged = true;
          return nextPos;
        }
        return sp;
      });
      if (!localChanged) return c;
      circuitChanged = true;
      return {
        ...c,
        switch_positions: updatedPositions,
        switch_mep_ids: mepIds,
      };
    });
    if (circuitChanged) {
      nextCeilingPlan = {
        ...nextCeilingPlan,
        circuits: rebuildLightingCircuits(updatedCircuits, nextCeilingPlan.luminaires),
      };
    }
  }

  let nextPavingPlan = p.paving_plan;
  if (nextPavingPlan && target.kind === 'drain_outlet') {
    let pavingChanged = false;
    const updatedZones = nextPavingPlan.zones.map((z) => {
      if (!z.drain_slope_arrow) return z;
      const boundMatch = z.drain_mep_id === target.id;
      const legacyNear =
        !z.drain_mep_id &&
        Math.hypot(z.drain_slope_arrow.to[0] - oldPos[0], z.drain_slope_arrow.to[1] - oldPos[1]) <= 160;
      if (!boundMatch && !legacyNear) return z;
      pavingChanged = true;
      return {
        ...z,
        drain_mep_id: target.id,
        drain_slope_arrow: {
          ...z.drain_slope_arrow,
          to: nextPos,
        },
      };
    });
    if (pavingChanged) {
      nextPavingPlan = {
        ...nextPavingPlan,
        zones: updatedZones,
      };
    }
  }

  return {
    ...p,
    mep_points: nextMepPoints,
    ceiling_plan: nextCeilingPlan,
    paving_plan: nextPavingPlan,
  };
}

/**
 * Moves an A-04 furniture block and optionally translates its hosted A-05 MEP points
 * and A-07 luminaires (e.g., dining pendant, bedside outlets/lights, TV spotlights) together.
 */
function applyFurnitureMoveWithCrossLinks(
  p: DesignProposal,
  index: number,
  nextCenter: Point2D,
  linkHosted: boolean
): DesignProposal {
  const prevFurn = p.furniture_blocks[index];
  if (!prevFurn) return p;
  const dx = Math.round(nextCenter[0] - prevFurn.insert_point[0]);
  const dy = Math.round(nextCenter[1] - prevFurn.insert_point[1]);

  let nextProposal: DesignProposal = {
    ...p,
    furniture_blocks: p.furniture_blocks.map((f, i) =>
      i === index ? { ...f, insert_point: nextCenter } : f
    ),
  };

  if (!linkHosted || (dx === 0 && dy === 0)) {
    return nextProposal;
  }

  // 1. Shift hosted A-05 MEP points (and cascade switches/drains into A-07/A-08)
  const mepList = nextProposal.mep_points || [];
  for (let i = 0; i < mepList.length; i++) {
    const mp = mepList[i];
    if (mp.host_furniture_index === index) {
      const shiftedPos: Point2D = [mp.position[0] + dx, mp.position[1] + dy];
      nextProposal = applyMepPointMoveWithCrossLinks(nextProposal, i, shiftedPos);
    }
  }

  // 2. Shift hosted A-07 luminaires and rebuild switching arcs
  if (nextProposal.ceiling_plan) {
    let lumChanged = false;
    const nextLuminaires = nextProposal.ceiling_plan.luminaires.map((lt) => {
      if (lt.host_furniture_index !== index) return lt;
      lumChanged = true;
      return {
        ...lt,
        position: [lt.position[0] + dx, lt.position[1] + dy] as Point2D,
        end_position: lt.end_position
          ? ([lt.end_position[0] + dx, lt.end_position[1] + dy] as Point2D)
          : undefined,
      };
    });
    if (lumChanged) {
      nextProposal = {
        ...nextProposal,
        ceiling_plan: {
          ...nextProposal.ceiling_plan,
          luminaires: nextLuminaires,
          circuits: rebuildLightingCircuits(nextProposal.ceiling_plan.circuits, nextLuminaires),
        },
      };
    }
  }

  return nextProposal;
}

class ApiJobError extends Error {
  status: number;
  code?: string;
  slot?: ModelSlotId;
  constructor(
    status: number,
    message: string,
    extra?: { code?: string; slot?: ModelSlotId }
  ) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.slot = extra?.slot;
  }
}

async function runAsyncJob<T>(
  startUrl: string,
  body: unknown,
  onProgress?: (text: string) => void
): Promise<T> {
  let startRes: Response;
  try {
    startRes = await fetch(startUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('无法连接到推理服务，请刷新页面后重试');
  }

  const startRaw = await startRes.text();
  let startPayload: {
    jobId?: string;
    progress?: string;
    error?: string;
    code?: string;
    slot?: ModelSlotId;
  } = {};
  try {
    startPayload = startRaw ? JSON.parse(startRaw) : {};
  } catch {
    throw new ApiJobError(
      startRes.status,
      `服务器返回异常响应（HTTP ${startRes.status}），请刷新页面后重试`
    );
  }

  if (!startRes.ok || !startPayload.jobId) {
    throw new ApiJobError(
      startRes.status,
      startPayload.error || `任务启动失败（HTTP ${startRes.status}）`,
      { code: startPayload.code, slot: startPayload.slot }
    );
  }

  if (startPayload.progress) {
    onProgress?.(startPayload.progress);
  }

  const jobId = startPayload.jobId;
  const maxWaitMs = 8 * 60 * 1000;
  const startedAt = Date.now();
  let consecutiveNetErrors = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 2000));

    let pollRes: Response;
    try {
      pollRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        cache: 'no-store',
      });
      consecutiveNetErrors = 0;
    } catch {
      consecutiveNetErrors += 1;
      if (consecutiveNetErrors >= 5) {
        throw new Error('与服务器的连接中断，请检查网络或刷新页面后重试');
      }
      continue;
    }

    const pollRaw = await pollRes.text();
    let pollPayload: {
      status?: 'running' | 'completed' | 'failed';
      progress?: string;
      result?: T;
      error?: string;
      errorStatus?: number;
      code?: string;
      slot?: ModelSlotId;
    } = {};
    try {
      pollPayload = pollRaw ? JSON.parse(pollRaw) : {};
    } catch {
      consecutiveNetErrors += 1;
      if (consecutiveNetErrors >= 5) {
        throw new Error(`服务器返回异常响应（HTTP ${pollRes.status}），请刷新页面后重试`);
      }
      continue;
    }

    if (!pollRes.ok) {
      throw new ApiJobError(
        pollRes.status,
        pollPayload.error || `查询任务状态失败（HTTP ${pollRes.status}）`,
        { code: pollPayload.code, slot: pollPayload.slot }
      );
    }

    if (pollPayload.progress) {
      onProgress?.(pollPayload.progress);
    }

    if (pollPayload.status === 'completed' && pollPayload.result !== undefined) {
      return pollPayload.result;
    }

    if (pollPayload.status === 'failed') {
      throw new ApiJobError(
        pollPayload.errorStatus || 500,
        pollPayload.error || 'AI 推理任务执行失败，请重试',
        { code: pollPayload.code, slot: pollPayload.slot }
      );
    }
  }

  throw new Error('AI 深度推理耗时过长，请稍后重试');
}

const LAST_ACTIVE_PROJECT_KEY = 'build4d_last_project_id_v1';

function readUrlProjectId(): string | null {
  try {
    const id = new URLSearchParams(window.location.search).get('project')?.trim();
    return id || null;
  } catch {
    return null;
  }
}

function syncUrlProjectId(projectId: string | null) {
  try {
    const url = new URL(window.location.href);
    if (projectId) {
      url.searchParams.set('project', projectId);
    } else {
      url.searchParams.delete('project');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore restricted history APIs
  }
}

function readLastActiveProjectId(): string | null {
  try {
    return window.localStorage.getItem(LAST_ACTIVE_PROJECT_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

function writeLastActiveProjectId(projectId: string | null) {
  try {
    if (projectId) {
      window.localStorage.setItem(LAST_ACTIVE_PROJECT_KEY, projectId);
    } else {
      window.localStorage.removeItem(LAST_ACTIVE_PROJECT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export default function App() {
  const initialCacheRef = useRef<ReturnType<typeof loadWorkspaceCache> | undefined>(undefined);
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = DEV_FIXTURES_ENABLED ? loadWorkspaceCache() : null;
  }
  const initialCache = initialCacheRef.current;

  // Hydrate Zustand stores once from optional dev localStorage cache
  const storeHydratedRef = useRef(false);
  if (!storeHydratedRef.current) {
    storeHydratedRef.current = true;
    if (initialCache?.doc) {
      const cached = initialCache.stage as string | undefined;
      const hasCachedFinalized = Boolean(
        initialCache.finalizedProposalId &&
          initialCache.doc.design_proposals?.some(
            (p) => p.proposal_id === initialCache.finalizedProposalId
          )
      );
      const resolvedStage: WorkflowStage =
        cached === 'base' || cached === 'design'
          ? cached
          : cached === 'boq' || cached === 'model3d' || cached === 'render'
            ? hasCachedFinalized
              ? cached
              : 'design'
            : cached === 'export'
              ? 'design'
              : 'base';
      useBimStore.getState().resetDocument(initialCache.doc, {
        activeProposalId:
          initialCache.activeProposalId ?? initialCache.doc.design_proposals?.[0]?.proposal_id ?? null,
        finalizedProposalId: initialCache.finalizedProposalId ?? null,
      });
      useWorkflowStore.setState({
        stage: resolvedStage,
        leftDrawerTab: resolvedStage === 'design' ? 'ai' : 'import',
      });
    }
  }

  // Domain Store 1: BIM SSOT & Undo/Redo History
  const doc = useBimStore((s) => s.doc);
  const canUndo = useBimStore((s) => s.past.length > 0);
  const canRedo = useBimStore((s) => s.future.length > 0);
  const aiOriginalProposals = useBimStore((s) => s.aiOriginalProposals);
  const activeProposalId = useBimStore((s) => s.activeProposalId);
  const finalizedProposalId = useBimStore((s) => s.finalizedProposalId);
  const resetDocument = useBimStore((s) => s.resetDocument);
  const commitDoc = useBimStore((s) => s.commitDoc);
  const handleBeginDragHistory = useBimStore((s) => s.beginDragHistory);
  const updateDocDuringDrag = useBimStore((s) => s.updateDocDuringDrag);
  const setDocNoHistory = useBimStore((s) => s.setDocNoHistory);
  const undoBim = useBimStore((s) => s.undo);
  const redoBim = useBimStore((s) => s.redo);
  const setAiOriginalProposals = useBimStore((s) => s.setAiOriginalProposals);
  const setActiveProposalId = useBimStore((s) => s.setActiveProposalId);
  const setFinalizedProposalId = useBimStore((s) => s.setFinalizedProposalId);

  // Domain Store 2: Viewport & Drafting Tools
  const visibleLayers = useViewportStore((s) => s.visibleLayers);
  const selectedEntity = useViewportStore((s) => s.selectedEntity);
  const activeTool = useViewportStore((s) => s.activeTool);
  const focusPoint = useViewportStore((s) => s.focusPoint);
  const designSheet = useViewportStore((s) => s.designSheet);
  const showQuadPreview = useViewportStore((s) => s.showQuadPreview);
  const showRenovationOverlay = useViewportStore((s) => s.showRenovationOverlay);
  const showMepOverlay = useViewportStore((s) => s.showMepOverlay);
  const linkFurnitureMove = useViewportStore((s) => s.linkFurnitureMove);
  const pendingFurnitureBlock = useViewportStore((s) => s.pendingFurnitureBlock);
  const pendingFurnitureRotation = useViewportStore((s) => s.pendingFurnitureRotation);
  const pendingMepKind = useViewportStore((s) => s.pendingMepKind);
  const pendingHvacKind = useViewportStore((s) => s.pendingHvacKind);
  const pendingLuminaireKind = useViewportStore((s) => s.pendingLuminaireKind);
  const pendingOpeningType = useViewportStore((s) => s.pendingOpeningType);
  const newDoorType = useViewportStore((s) => s.newDoorType);
  const toggleLayer = useViewportStore((s) => s.toggleLayer);
  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const setFocusPoint = useViewportStore((s) => s.setFocusPoint);
  const setDesignSheet = useViewportStore((s) => s.setDesignSheet);
  const setShowQuadPreview = useViewportStore((s) => s.setShowQuadPreview);
  const setShowRenovationOverlay = useViewportStore((s) => s.setShowRenovationOverlay);
  const setShowMepOverlay = useViewportStore((s) => s.setShowMepOverlay);
  const setLinkFurnitureMove = useViewportStore((s) => s.setLinkFurnitureMove);
  const setPendingFurnitureBlock = useViewportStore((s) => s.setPendingFurnitureBlock);
  const setPendingFurnitureRotation = useViewportStore((s) => s.setPendingFurnitureRotation);
  const setPendingMepKind = useViewportStore((s) => s.setPendingMepKind);
  const setPendingHvacKind = useViewportStore((s) => s.setPendingHvacKind);
  const setPendingLuminaireKind = useViewportStore((s) => s.setPendingLuminaireKind);
  const setPendingOpeningType = useViewportStore((s) => s.setPendingOpeningType);
  const setNewDoorType = useViewportStore((s) => s.setNewDoorType);

  // Domain Store 3: Workflow & AI Pipeline UI State
  const stage = useWorkflowStore((s) => s.stage);
  const leftPanelOpen = useWorkflowStore((s) => s.leftPanelOpen);
  const rightPanelOpen = useWorkflowStore((s) => s.rightPanelOpen);
  const leftDrawerTab = useWorkflowStore((s) => s.leftDrawerTab);
  const appTheme = useWorkflowStore((s) => s.appTheme);
  const toastMessage = useWorkflowStore((s) => s.toastMessage);
  const cvResult = useWorkflowStore((s) => s.cvResult);
  const rectifiedOverlayUrl = useWorkflowStore((s) => s.rectifiedOverlayUrl);
  const targetWidthMm = useWorkflowStore((s) => s.targetWidthMm);
  const isParsing = useWorkflowStore((s) => s.isParsing);
  const parseProgress = useWorkflowStore((s) => s.parseProgress);
  const parseError = useWorkflowStore((s) => s.parseError);
  const rectificationStats = useWorkflowStore((s) => s.rectificationStats);
  const clientBrief = useWorkflowStore((s) => s.clientBrief);
  const isGeneratingProposals = useWorkflowStore((s) => s.isGeneratingProposals);
  const designProgress = useWorkflowStore((s) => s.designProgress);
  const designError = useWorkflowStore((s) => s.designError);
  const setStage = useWorkflowStore((s) => s.setStage);
  const setLeftPanelOpen = useWorkflowStore((s) => s.setLeftPanelOpen);
  const setRightPanelOpen = useWorkflowStore((s) => s.setRightPanelOpen);
  const setLeftDrawerTab = useWorkflowStore((s) => s.setLeftDrawerTab);
  const setAppTheme = useWorkflowStore((s) => s.setAppTheme);
  const setToastMessage = useWorkflowStore((s) => s.setToastMessage);
  const setCvResult = useWorkflowStore((s) => s.setCvResult);
  const setRectifiedOverlayUrl = useWorkflowStore((s) => s.setRectifiedOverlayUrl);
  const setTargetWidthMm = useWorkflowStore((s) => s.setTargetWidthMm);
  const setIsParsing = useWorkflowStore((s) => s.setIsParsing);
  const setParseProgress = useWorkflowStore((s) => s.setParseProgress);
  const setParseError = useWorkflowStore((s) => s.setParseError);
  const setRectificationStats = useWorkflowStore((s) => s.setRectificationStats);
  const setClientBrief = useWorkflowStore((s) => s.setClientBrief);
  const setIsGeneratingProposals = useWorkflowStore((s) => s.setIsGeneratingProposals);
  const setDesignProgress = useWorkflowStore((s) => s.setDesignProgress);
  const setDesignError = useWorkflowStore((s) => s.setDesignError);

  // Domain Store 4: Stage 5 Render Gallery & Style State
  const renderGallery = useRenderStore((s) => s.renderGallery);
  const renderStyleId = useRenderStore((s) => s.renderStyleId);
  const renderSyncStates = useRenderStore((s) => s.renderSyncStates);
  const setRenderGallery = useRenderStore((s) => s.setRenderGallery);
  const setRenderStyleId = useRenderStore((s) => s.setRenderStyleId);
  const setRenderSyncStates = useRenderStore((s) => s.setRenderSyncStates);

  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [isGeneratingDesignPlans, setIsGeneratingDesignPlans] = useState(false);
  const [designPlanProgress, setDesignPlanProgress] = useState<string | null>(null);
  const [designPlanCandidates, setDesignPlanCandidates] = useState<DesignPlanAsset[]>([]);
  const [designPlanStudioOpen, setDesignPlanStudioOpen] = useState(false);
  const [designPlanStudioInitialId, setDesignPlanStudioInitialId] = useState<string | null>(null);
  const [canvasDesignPlanId, setCanvasDesignPlanId] = useState<string | null>(null);
  const [jointParsingPlanId, setJointParsingPlanId] = useState<string | null>(null);

  useEffect(() => {
    window.document.documentElement.dataset.theme = appTheme;
    try {
      window.localStorage.setItem('build4d_theme_v1', appTheme);
    } catch {
      // Ignore storage errors
    }
  }, [appTheme]);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const model3dExportersRef = useRef<Model3dExportActions | null>(null);
  const handleRegisterModel3dExporters = useCallback((actions: Model3dExportActions | null) => {
    model3dExportersRef.current = actions;
  }, []);
  const renderExportersRef = useRef<RenderExportActions | null>(null);
  const handleRegisterRenderExporters = useCallback((actions: RenderExportActions | null) => {
    renderExportersRef.current = actions;
  }, []);

  // Auth, Model Router & Cloud Projects State
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authBootChecked, setAuthBootChecked] = useState(false);
  const [cloudSessionReady, setCloudSessionReady] = useState(false);
  const [inviteRequired, setInviteRequired] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authReasonHint, setAuthReasonHint] = useState<string | null>(null);

  const [modelConfig, setModelConfig] = useState<PublicUserModelConfig | null>(null);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [modelHighlightSlot, setModelHighlightSlot] = useState<ModelSlotId | null>(null);
  const [modelReasonHint, setModelReasonHint] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const [loadingProjectId, setLoadingProjectId] = useState<string | null>(null);
  const [storageUsedBytes, setStorageUsedBytes] = useState(0);
  const [storageQuotaBytes, setStorageQuotaBytes] = useState(500 * 1024 * 1024);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const hydratingProjectRef = useRef(false);
  const creatingProjectPromiseRef = useRef<Promise<string | null> | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = activeProjectId;
  const authUserRef = useRef<AuthUser | null>(null);
  authUserRef.current = authUser;
  const docRef = useRef<BimDocument>(doc);
  docRef.current = doc;
  const renderGalleryRef = useRef<GeneratedRenderItem[]>(renderGallery);
  renderGalleryRef.current = renderGallery;

  useEffect(() => {
    if (stage === 'base' && (leftDrawerTab === 'ai' || leftDrawerTab === 'audit')) {
      setLeftDrawerTab('import');
    } else if (stage === 'design' && leftDrawerTab === 'import') {
      setLeftDrawerTab('ai');
    }
  }, [stage, leftDrawerTab]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [exportMenuOpen]);

  // Stage 3: BOQ Calculation & Pricing state
  const [boqSettings, setBoqSettings] = useState<BoqCalculationSettings>(() => ({
    ...DEFAULT_BOQ_SETTINGS,
    ...(initialCache?.boqSettings || {}),
    slabHeightMm:
      initialCache?.doc?.meta?.slab_height_mm ||
      initialCache?.boqSettings?.slabHeightMm ||
      DEFAULT_BOQ_SETTINGS.slabHeightMm,
    floorBuildupMm:
      initialCache?.doc?.meta?.floor_buildup_mm ??
      initialCache?.boqSettings?.floorBuildupMm ??
      DEFAULT_BOQ_SETTINGS.floorBuildupMm,
  }));
  const [boqUnitPriceOverrides, setBoqUnitPriceOverrides] = useState<Record<string, number>>(
    () => initialCache?.boqUnitPriceOverrides || {}
  );

  const validFinalizedProposalId = useMemo(
    () =>
      finalizedProposalId && doc.design_proposals.some((p) => p.proposal_id === finalizedProposalId)
        ? finalizedProposalId
        : null,
    [doc.design_proposals, finalizedProposalId]
  );

  const finalizedProposal = useMemo(
    () =>
      validFinalizedProposalId
        ? doc.design_proposals.find((p) => p.proposal_id === validFinalizedProposalId) || null
        : null,
    [doc.design_proposals, validFinalizedProposalId]
  );

  // ponytail: single guard so stages 3/4/5 are never active without a finalized proposal
  useEffect(() => {
    if (isDownstreamStage(stage) && !finalizedProposal) {
      setStage(doc.design_proposals.length > 0 ? 'design' : 'base');
    }
  }, [stage, finalizedProposal, doc.design_proposals.length]);

  // Cloud-first SSOT: only persist localStorage draft when NOT logged in
  useEffect(() => {
    if (!DEV_FIXTURES_ENABLED) return;
    if (!authBootChecked || authUser) return;
    if (doc.base_structure.walls.length === 0) return;
    saveWorkspaceCache({
      doc,
      stage,
      activeProposalId,
      finalizedProposalId: validFinalizedProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      savedAt: Date.now(),
    });
  }, [authBootChecked, authUser, doc, stage, activeProposalId, validFinalizedProposalId, boqSettings, boqUnitPriceOverrides]);

  // Keep URL (?project=<id>) and lastActiveProjectId synced once cloud session is initialized
  useEffect(() => {
    if (!authBootChecked || !authUser || !cloudSessionReady) return;
    syncUrlProjectId(activeProjectId);
    writeLastActiveProjectId(activeProjectId);
  }, [authBootChecked, authUser, cloudSessionReady, activeProjectId]);

  // Stage 2 integrated Export & Code Modal state
  const [dxfOptions, setDxfOptions] = useState<DxfExportOptions>(DEFAULT_DXF_OPTIONS);
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [entityClipboard, setEntityClipboard] = useState<EntityClipboardState | null>(null);

  const sheetMode: DrawingSheetMode =
    stage === 'base' ? 'original' : showQuadPreview ? 'quad' : designSheet;

  const handleCanvasSelectEntity = useCallback(
    (entity: SelectedEntity) => {
      setSelectedEntity(entity);
      if (stage === 'base' || stage === 'design') {
        setRightPanelOpen(Boolean(entity));
      }
    },
    [stage]
  );

  // 2D editing stages ("1. 户型底图" & "2. AI 方案"): expand right inspector when an entity is selected, collapse when unselected or focus is lost
  useEffect(() => {
    if (stage !== 'base' && stage !== 'design') return;
    setRightPanelOpen(Boolean(selectedEntity));
  }, [stage, selectedEntity]);

  useEffect(() => {
    if ((stage !== 'base' && stage !== 'design') || (!selectedEntity && !rightPanelOpen)) return;

    const handlePointerDownOutside = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('[data-cad-canvas="true"]') || target.closest('[data-right-inspector="true"]')) {
        return;
      }
      setSelectedEntity(null);
      setRightPanelOpen(false);
    };

    const handleWindowBlur = () => {
      const activeEl = document.activeElement as HTMLElement | null;
      if (activeEl?.closest('[data-right-inspector="true"]')) {
        return;
      }
      setSelectedEntity(null);
      setRightPanelOpen(false);
    };

    window.addEventListener('pointerdown', handlePointerDownOutside);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDownOutside);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [stage, selectedEntity, rightPanelOpen]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  const handleAiError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiJobError) {
        if (err.code === 'AUTH_REQUIRED' || err.status === 401) {
          setAuthReasonHint(err.message || '请先登录后再调用 AI 服务');
          setAuthModalOpen(true);
          return;
        }
        if (err.code === 'MODEL_CONFIG_REQUIRED') {
          setModelHighlightSlot(err.slot || null);
          setModelReasonHint(err.message);
          setModelModalOpen(true);
          return;
        }
      }
      showToast(err instanceof Error ? err.message : '操作失败，请重试');
    },
    [showToast]
  );

  const buildWorkspaceMetaPayload = useCallback(
    () => ({
      stage,
      activeProposalId,
      finalizedProposalId: validFinalizedProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      clientBrief,
      renderStyleId,
    }),
    [stage, activeProposalId, validFinalizedProposalId, boqSettings, boqUnitPriceOverrides, clientBrief, renderStyleId]
  );

  const loadProjectDetail = useCallback(
    async (projectId: string) => {
      setLoadingProjectId(projectId);
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
          cache: 'no-store',
        });
        const data = (await res.json()) as {
          project?: ProjectSummary & {
            doc: BimDocument;
            workspaceMeta?: Record<string, unknown>;
          };
          renders?: GeneratedRenderItem[];
          designPlans?: DesignPlanAsset[];
          error?: string;
        };
        if (!res.ok || !data.project) {
          throw new Error(data.error || '加载云端项目失败');
        }

        hydratingProjectRef.current = true;
        // Clear legacy localStorage draft so cloud stays the single source of truth
        clearWorkspaceCache();
        const loadedDoc = data.project.doc;
        const meta = (data.project.workspaceMeta || {}) as {
          stage?: WorkflowStage;
          activeProposalId?: string | null;
          finalizedProposalId?: string | null;
          boqSettings?: Partial<BoqCalculationSettings>;
          boqUnitPriceOverrides?: Record<string, number>;
          clientBrief?: string;
          renderStyleId?: RenderStyleId;
        };

        const originalsMap: Record<string, DesignProposal> = {};
        for (const p of loadedDoc.design_proposals || []) {
          originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
        }

        const loadedRenders = data.renders || [];
        const syncMap: Record<string, RenderSlotSyncState> = {};
        for (const r of loadedRenders) {
          syncMap[r.slotId] = { status: 'saved' };
        }

        resetDocument(loadedDoc, {
          originalsMap,
          activeProposalId:
            meta.activeProposalId ?? loadedDoc.design_proposals?.[0]?.proposal_id ?? null,
          finalizedProposalId: meta.finalizedProposalId ?? null,
        });
        setActiveProjectId(data.project.id);
        if (meta.boqSettings) {
          setBoqSettings((prev) => ({ ...prev, ...meta.boqSettings }));
        }
        if (meta.boqUnitPriceOverrides) {
          setBoqUnitPriceOverrides(meta.boqUnitPriceOverrides);
        }
        if (typeof meta.clientBrief === 'string' && meta.clientBrief.trim()) {
          setClientBrief(meta.clientBrief);
        }
        if (meta.renderStyleId) {
          setRenderStyleId(meta.renderStyleId);
        }
        setRenderGallery(loadedRenders);
        setRenderSyncStates(syncMap);
        setDesignPlanCandidates(Array.isArray(data.designPlans) ? data.designPlans : []);
        setCanvasDesignPlanId(null);
        setSelectedEntity(null);
        setFocusPoint(null);
        setParseError(null);
        setDesignError(null);
        setStage(
          meta.stage || (loadedDoc.design_proposals?.length > 0 ? 'design' : 'base')
        );
        setCloudSyncStatus('saved');
        setTimeout(() => {
          hydratingProjectRef.current = false;
        }, 120);
      } catch (err) {
        hydratingProjectRef.current = false;
        showToast(err instanceof Error ? err.message : '加载云端项目失败');
      } finally {
        setLoadingProjectId(null);
      }
    },
    [showToast]
  );

  const loadCloudSession = useCallback(
    async (_user: AuthUser, forceCloudHydration: boolean) => {
      try {
        const [modelRes, projRes] = await Promise.all([
          fetch('/api/settings/models', { cache: 'no-store' }),
          fetch('/api/projects', { cache: 'no-store' }),
        ]);

        if (modelRes.ok) {
          const modelData = (await modelRes.json()) as PublicUserModelConfig;
          setModelConfig(modelData);
        }
        if (projRes.ok) {
          const projData = (await projRes.json()) as {
            projects?: ProjectSummary[];
            storageUsedBytes?: number;
            storageQuotaBytes?: number;
          };
          const list = projData.projects || [];
          setProjects(list);
          if (typeof projData.storageUsedBytes === 'number') {
            setStorageUsedBytes(projData.storageUsedBytes);
          }
          if (typeof projData.storageQuotaBytes === 'number') {
            setStorageQuotaBytes(projData.storageQuotaBytes);
          }

          if (list.length > 0 && !activeProjectIdRef.current) {
            const urlProjectId = readUrlProjectId();
            const lastProjectId = readLastActiveProjectId();
            const preferred =
              (urlProjectId && list.find((p) => p.id === urlProjectId)?.id) ||
              (lastProjectId && list.find((p) => p.id === lastProjectId)?.id) ||
              (forceCloudHydration || docRef.current.base_structure.walls.length === 0
                ? list[0].id
                : null);

            if (preferred) {
              await loadProjectDetail(preferred);
            }
          }
        }
      } catch {
        // Ignore transient startup network failures
      } finally {
        setCloudSessionReady(true);
      }
    },
    [loadProjectDetail]
  );

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data: {
        user?: AuthUser | null;
        inviteRequired?: boolean;
        storageUsedBytes?: number;
        storageQuotaBytes?: number;
      }) => {
        if (cancelled) return;
        setInviteRequired(Boolean(data.inviteRequired));
        if (typeof data.storageUsedBytes === 'number') {
          setStorageUsedBytes(data.storageUsedBytes);
        }
        if (typeof data.storageQuotaBytes === 'number') {
          setStorageQuotaBytes(data.storageQuotaBytes);
        }
        if (data.user) {
          setAuthUser(data.user);
          void loadCloudSession(data.user, true);
        } else {
          setCloudSessionReady(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCloudSessionReady(true);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthBootChecked(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadCloudSession]);

  const createCloudProjectFromCurrent = useCallback(
    async (targetDoc: BimDocument, explicitName?: string): Promise<string | null> => {
      if (!authUserRef.current) return null;
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: explicitName || targetDoc.meta.project_name || '未命名户型工程',
          doc: targetDoc,
          workspaceMeta: buildWorkspaceMetaPayload(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: ProjectSummary & { doc: BimDocument };
        error?: string;
      };
      if (!res.ok || !data.project) {
        throw new Error(data.error || '创建云端项目失败');
      }
      const summary: ProjectSummary = {
        id: data.project.id,
        name: data.project.name,
        usableAreaM2: data.project.usableAreaM2,
        wallCount: data.project.wallCount,
        proposalCount: data.project.proposalCount,
        renderCount: data.project.renderCount,
        createdAt: data.project.createdAt,
        updatedAt: data.project.updatedAt,
      };
      clearWorkspaceCache();
      activeProjectIdRef.current = summary.id;
      setProjects((prev) => [summary, ...prev.filter((p) => p.id !== summary.id)]);
      setActiveProjectId(summary.id);
      setCloudSyncStatus('saved');
      return summary.id;
    },
    [buildWorkspaceMetaPayload]
  );

  // Single-Flight Mutex: guarantees concurrent saves or batch renders bind to ONE project
  const ensureActiveProjectId = useCallback(
    async (targetDoc?: BimDocument): Promise<string | null> => {
      if (activeProjectIdRef.current) return activeProjectIdRef.current;
      if (!authUserRef.current) return null;
      if (creatingProjectPromiseRef.current) {
        return creatingProjectPromiseRef.current;
      }
      const docToSave = targetDoc || docRef.current;
      if (docToSave.base_structure.walls.length === 0) return null;

      setCloudSyncStatus('saving');
      const pending = createCloudProjectFromCurrent(docToSave)
        .catch((err) => {
          setCloudSyncStatus('error');
          throw err;
        })
        .finally(() => {
          creatingProjectPromiseRef.current = null;
        });

      creatingProjectPromiseRef.current = pending;
      return pending;
    },
    [createCloudProjectFromCurrent]
  );

  // Stage 1 auto-provisioning: once logged in and valid walls exist, auto-create cloud project
  useEffect(() => {
    if (!authBootChecked || !cloudSessionReady || !authUser) return;
    if (activeProjectId || hydratingProjectRef.current || loadingProjectId) return;
    if (doc.base_structure.walls.length === 0) return;

    void ensureActiveProjectId(doc).catch(() => {
      // Error state already reflected in cloudSyncStatus
    });
  }, [
    authBootChecked,
    cloudSessionReady,
    authUser,
    activeProjectId,
    loadingProjectId,
    doc,
    ensureActiveProjectId,
  ]);

  const flushCloudSave = useCallback(async () => {
    if (!authUserRef.current) {
      setAuthReasonHint('请先登录后同步到云端工程库');
      setAuthModalOpen(true);
      return;
    }
    if (docRef.current.base_structure.walls.length === 0) {
      showToast('当前画布暂无户型结构可保存');
      return;
    }
    setCloudSyncStatus('saving');
    try {
      const pid = await ensureActiveProjectId(docRef.current);
      if (!pid) return;
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: docRef.current.meta.project_name,
          doc: docRef.current,
          workspaceMeta: buildWorkspaceMetaPayload(),
        }),
      });
      if (!res.ok) {
        setCloudSyncStatus('error');
        showToast('云端保存失败，请稍后重试');
        return;
      }
      const data = (await res.json()) as { project?: ProjectSummary };
      if (data.project) {
        setProjects((prev) => {
          const others = prev.filter((p) => p.id !== data.project!.id);
          return [data.project!, ...others];
        });
      }
      setCloudSyncStatus('saved');
      showToast('项目已立即同步至云端');
    } catch (err) {
      setCloudSyncStatus('error');
      showToast(err instanceof Error ? err.message : '云端保存失败');
    }
  }, [ensureActiveProjectId, buildWorkspaceMetaPayload, showToast]);

  // Debounced auto-save active cloud project (1500ms)
  useEffect(() => {
    if (!authUser || !activeProjectId) return;
    if (hydratingProjectRef.current) return;
    if (doc.base_structure.walls.length === 0) return;

    setCloudSyncStatus('saving');
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: doc.meta.project_name,
            doc,
            workspaceMeta: buildWorkspaceMetaPayload(),
          }),
        });
        if (!res.ok) {
          setCloudSyncStatus('error');
          return;
        }
        const data = (await res.json()) as { project?: ProjectSummary };
        if (data.project) {
          setProjects((prev) => {
            const others = prev.filter((p) => p.id !== data.project!.id);
            return [data.project!, ...others];
          });
        }
        setCloudSyncStatus('saved');
      } catch {
        setCloudSyncStatus('error');
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [
    authUser,
    activeProjectId,
    doc,
    buildWorkspaceMetaPayload,
  ]);

  // Guard tab close / refresh when a cloud save or render upload is in progress or failed
  const hasPendingCloudWrites = useMemo(() => {
    if (cloudSyncStatus === 'saving') return true;
    return Object.values(renderSyncStates).some(
      (s) => s?.status === 'saving' || s?.status === 'error'
    );
  }, [cloudSyncStatus, renderSyncStates]);

  useEffect(() => {
    if (!hasPendingCloudWrites) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasPendingCloudWrites]);

  const uploadRenderToCloud = useCallback(
    async (item: GeneratedRenderItem) => {
      if (!authUserRef.current) return;
      setRenderSyncStates((prev) => ({
        ...prev,
        [item.slotId]: { status: 'saving' },
      }));
      try {
        const targetProjectId = await ensureActiveProjectId(docRef.current);
        if (!targetProjectId) {
          throw new Error('未能创建或绑定云端项目');
        }

        const res = await fetch(
          `/api/projects/${encodeURIComponent(targetProjectId)}/renders`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          }
        );
        const data = (await res.json().catch(() => ({}))) as {
          render?: GeneratedRenderItem;
          storageUsedBytes?: number;
          storageQuotaBytes?: number;
          error?: string;
        };
        if (!res.ok || !data.render) {
          throw new Error(data.error || '效果图云端落盘失败');
        }
        const persistedRender = data.render;
        setRenderGallery((prev) => [
          persistedRender,
          ...prev.filter((r) => r.slotId !== persistedRender.slotId),
        ]);
        setRenderSyncStates((prev) => ({
          ...prev,
          [persistedRender.slotId]: { status: 'saved' },
        }));
        if (typeof data.storageUsedBytes === 'number') {
          setStorageUsedBytes(data.storageUsedBytes);
        }
        if (typeof data.storageQuotaBytes === 'number') {
          setStorageQuotaBytes(data.storageQuotaBytes);
        }
        setProjects((prev) =>
          prev.map((p) => {
            if (p.id !== targetProjectId) return p;
            const slotCount = new Set([
              ...renderGalleryRef.current.map((r) => r.slotId),
              persistedRender.slotId,
            ]).size;
            return { ...p, renderCount: slotCount, updatedAt: Date.now() };
          })
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '效果图云端保存失败';
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'error', error: msg },
        }));
        showToast(`${msg}（可点击卡片上的“重试归档”或先导出 PNG）`);
      }
    },
    [ensureActiveProjectId, showToast]
  );

  const handleAddRender = useCallback(
    (
      item: GeneratedRenderItem,
      options?: {
        alreadyPersisted?: boolean;
        persistError?: string;
        storageUsedBytes?: number;
        storageQuotaBytes?: number;
      }
    ) => {
      // Fixed 5-slot model: overwrite same slotId in place (no history archive)
      setRenderGallery((prev) => [item, ...prev.filter((r) => r.slotId !== item.slotId)]);

      if (options?.alreadyPersisted) {
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'saved' },
        }));
        if (typeof options.storageUsedBytes === 'number') {
          setStorageUsedBytes(options.storageUsedBytes);
        }
        if (typeof options.storageQuotaBytes === 'number') {
          setStorageQuotaBytes(options.storageQuotaBytes);
        }
        const targetProjectId = activeProjectIdRef.current;
        if (targetProjectId) {
          setProjects((prev) =>
            prev.map((p) => {
              if (p.id !== targetProjectId) return p;
              const slotCount = new Set([
                ...renderGalleryRef.current.map((r) => r.slotId),
                item.slotId,
              ]).size;
              return { ...p, renderCount: slotCount, updatedAt: Date.now() };
            })
          );
        }
        return;
      }

      if (options?.persistError) {
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'error', error: options.persistError },
        }));
        showToast(`${options.persistError}（可点击卡片上的“重试归档”或先导出 PNG）`);
        return;
      }

      if (!authUserRef.current) return;
      void uploadRenderToCloud(item);
    },
    [showToast, uploadRenderToCloud]
  );

  const handleRetryRenderSync = useCallback(
    (slotId: string) => {
      const target = renderGalleryRef.current.find((r) => r.slotId === slotId);
      if (!target) return;
      void uploadRenderToCloud(target);
    },
    [uploadRenderToCloud]
  );

  const handleDeleteRender = useCallback((id: string) => {
    const target = renderGalleryRef.current.find((item) => item.id === id);
    const nextGallery = renderGalleryRef.current.filter((item) => item.id !== id);
    setRenderGallery(nextGallery);
    if (target) {
      setRenderSyncStates((prev) => {
        const next = { ...prev };
        delete next[target.slotId];
        return next;
      });
    }
    const pid = activeProjectIdRef.current;
    if (!authUserRef.current || !pid) return;
    setProjects((prev) =>
      prev.map((p) => (p.id === pid ? { ...p, renderCount: nextGallery.length } : p))
    );
    void fetch(`/api/projects/${encodeURIComponent(pid)}/renders/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    })
      .then((res) => res.json())
      .then((data: { storageUsedBytes?: number }) => {
        if (typeof data.storageUsedBytes === 'number') {
          setStorageUsedBytes(data.storageUsedBytes);
        }
      })
      .catch(() => {
        // Ignore silent delete error
      });
  }, []);

  const handleAuthSuccess = (payload: AuthSuccessPayload) => {
    setAuthUser(payload.user);
    setInviteRequired(payload.inviteRequired);
    setStorageUsedBytes(payload.storageUsedBytes);
    setStorageQuotaBytes(payload.storageQuotaBytes);
    setAuthModalOpen(false);
    setAuthReasonHint(null);
    setCloudSessionReady(false);
    showToast(`欢迎回来，${payload.user.name}`);
    void loadCloudSession(payload.user, docRef.current.base_structure.walls.length === 0);
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network error
    }
    setAuthUser(null);
    setModelConfig(null);
    setProjects([]);
    setActiveProjectId(null);
    setRenderSyncStates({});
    syncUrlProjectId(null);
    writeLastActiveProjectId(null);
    setCloudSyncStatus('idle');
    setStorageUsedBytes(0);
    setProjectsModalOpen(false);
    setModelModalOpen(false);
    showToast('已退出登录');
  };

  const handleCreateBlankProject = () => {
    clearWorkspaceCache();
    activeProjectIdRef.current = null;
    setActiveProjectId(null);
    syncUrlProjectId(null);
    writeLastActiveProjectId(null);
    setCloudSyncStatus('idle');
    resetDocument(EMPTY_BIM_DOCUMENT, {
      originalsMap: {},
      activeProposalId: null,
      finalizedProposalId: null,
    });
    setRectifiedOverlayUrl(null);
    setRenderGallery([]);
    setRenderSyncStates({});
    setDesignPlanCandidates([]);
    setCanvasDesignPlanId(null);
    setSelectedEntity(null);
    setFocusPoint(null);
    setCvResult(null);
    setRectificationStats(null);
    setParseError(null);
    setDesignError(null);
    setStage('base');
    showToast('已新建空白工程画布');
  };

  const handleSaveCurrentAsProject = async () => {
    if (!authUser) {
      setAuthReasonHint('请先登录后再保存项目到云端');
      setAuthModalOpen(true);
      return;
    }
    if (doc.base_structure.walls.length === 0) {
      showToast('当前画布暂无户型结构');
      return;
    }
    try {
      const baseName = doc.meta.project_name || '未命名户型工程';
      const nextName = activeProjectId ? `${baseName}（副本）` : baseName;
      await createCloudProjectFromCurrent(doc, nextName);
      showToast(`已保存云端项目：${nextName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存项目失败');
    }
  };

  const handleRenameProject = async (projectId: string, nextName: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: nextName }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      project?: ProjectSummary;
      error?: string;
    };
    if (!res.ok || !data.project) {
      showToast(data.error || '重命名失败');
      return;
    }
    setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project! : p)));
    if (projectId === activeProjectId) {
      setDocNoHistory((prev) => ({
        ...prev,
        meta: { ...prev.meta, project_name: nextName },
      }));
    }
    showToast('项目名称已更新');
  };

  const handleDeleteProject = async (projectId: string) => {
    const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as {
      storageUsedBytes?: number;
      error?: string;
    };
    if (!res.ok) {
      showToast(data.error || '删除项目失败');
      return;
    }
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    if (typeof data.storageUsedBytes === 'number') {
      setStorageUsedBytes(data.storageUsedBytes);
    }
    if (projectId === activeProjectId) {
      handleCreateBlankProject();
    } else {
      showToast('已删除云端项目并释放图片配额');
    }
  };

  const handleUndo = useCallback(() => {
    undoBim();
    setSelectedEntity(null);
  }, [undoBim, setSelectedEntity]);

  const handleRedo = useCallback(() => {
    redoBim();
    setSelectedEntity(null);
  }, [redoBim, setSelectedEntity]);

  const activeProposal = useMemo(
    () =>
      doc.design_proposals.find((p) => p.proposal_id === activeProposalId) ||
      doc.design_proposals[0] ||
      null,
    [doc.design_proposals, activeProposalId]
  );

  const canResetProposal = useMemo(() => {
    if (!activeProposal) return false;
    const orig = aiOriginalProposals[activeProposal.proposal_id];
    if (!orig) return false;
    return JSON.stringify(activeProposal) !== JSON.stringify(orig);
  }, [activeProposal, aiOriginalProposals]);

  const complianceReport = useMemo(() => {
    if (!activeProposal) return null;
    return evaluateProposalCompliance(doc.base_structure, activeProposal, doc.meta);
  }, [doc.base_structure, doc.meta, activeProposal]);

  const isConstructionStale = useMemo(
    () => isConstructionPlanStale(doc.meta, doc.base_structure, activeProposal),
    [doc.meta, doc.base_structure, activeProposal]
  );

  const crossClashes = useMemo(
    () => evaluateCrossDisciplineClashes(doc.base_structure, activeProposal),
    [doc.base_structure, activeProposal]
  );

  const clashCountBySheet = useMemo(() => {
    const counts: Partial<Record<ExportSheetId, number>> = {};
    for (const c of crossClashes) {
      counts[c.sheet] = (counts[c.sheet] || 0) + 1;
    }
    return counts;
  }, [crossClashes]);

  const effectiveBoqSettings = useMemo<BoqCalculationSettings>(
    () => ({
      ...boqSettings,
      slabHeightMm: doc.meta.slab_height_mm || boqSettings.slabHeightMm,
      floorBuildupMm: doc.meta.floor_buildup_mm ?? boqSettings.floorBuildupMm,
    }),
    [boqSettings, doc.meta.slab_height_mm, doc.meta.floor_buildup_mm]
  );

  const boqReport = useMemo(
    () => calculateBimBoq(doc, finalizedProposal, effectiveBoqSettings, boqUnitPriceOverrides),
    [doc, finalizedProposal, effectiveBoqSettings, boqUnitPriceOverrides]
  );

  // ponytail: enrich only the finalized proposal when entering BOQ / 3D / Render stage if missing deep plans
  useEffect(() => {
    if (
      (stage !== 'boq' && stage !== 'model3d' && stage !== 'render') ||
      doc.base_structure.walls.length === 0 ||
      !finalizedProposal ||
      (finalizedProposal.paving_plan && finalizedProposal.ceiling_plan)
    ) {
      return;
    }
    setDocNoHistory((prev) => ({
      ...prev,
      design_proposals: prev.design_proposals.map((p) =>
        p.proposal_id !== finalizedProposal.proposal_id || (p.paving_plan && p.ceiling_plan)
          ? p
          : enrichProposalWithConstructionPlans(prev.meta, prev.base_structure, p, {
              preserveManualMep: true,
              targetSheet: 'all',
            }).proposal
      ),
    }));
  }, [stage, doc.base_structure.walls.length, finalizedProposal, setDocNoHistory]);

  const handleSelectProposal = useCallback((id: string) => {
    setActiveProposalId(id);
    setActiveTool('select');
    setSelectedEntity(null);
    setFocusPoint(null);
  }, []);

  const handleToggleFinalizeProposal = useCallback(
    (proposalId: string) => {
      const target = doc.design_proposals.find((p) => p.proposal_id === proposalId);
      if (!target) return;
      if (validFinalizedProposalId === proposalId) {
        setFinalizedProposalId(null);
        showToast('已解除定案锁定，可继续比选 3 套方案');
      } else {
        setFinalizedProposalId(proposalId);
        setActiveProposalId(proposalId);
        showToast(`已定案：「${target.proposal_name}」`);
      }
    },
    [doc.design_proposals, validFinalizedProposalId, showToast]
  );

  const handleUpdateBoqSettings = useCallback(
    (patch: Partial<BoqCalculationSettings>) => {
      setBoqSettings((prev) => ({ ...prev, ...patch }));
      if (patch.slabHeightMm !== undefined || patch.floorBuildupMm !== undefined) {
        setDocNoHistory((prev) => {
          const nextMeta = {
            ...prev.meta,
            ...(patch.slabHeightMm !== undefined ? { slab_height_mm: patch.slabHeightMm } : {}),
            ...(patch.floorBuildupMm !== undefined ? { floor_buildup_mm: patch.floorBuildupMm } : {}),
          };
          return {
            ...prev,
            meta: nextMeta,
          };
        });
      }
    },
    [setDocNoHistory]
  );

  const handleUpdateBoqUnitPrice = useCallback((itemId: string, price: number | null) => {
    setBoqUnitPriceOverrides((prev) => {
      if (price === null) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: price };
    });
  }, []);

  const handleResetBoqPrices = useCallback(() => {
    setBoqUnitPriceOverrides({});
    showToast('已恢复当前档位的默认参考单价');
  }, [showToast]);

  const handleStageChange = (next: WorkflowStage) => {
    if (isDownstreamStage(next) && !finalizedProposal) {
      showToast('请先在「2. AI 方案」中点击「设为定案」确定方案');
      return;
    }
    if (isDownstreamStage(next) && finalizedProposal && activeProposalId !== finalizedProposal.proposal_id) {
      setActiveProposalId(finalizedProposal.proposal_id);
    }
    setStage(next);
    setActiveTool('select');
    setFocusPoint(null);
    if (next !== 'design') {
      setShowQuadPreview(false);
    }
    if (next === 'base' && (leftDrawerTab === 'ai' || leftDrawerTab === 'audit')) {
      setLeftDrawerTab('import');
    } else if (next === 'design' && leftDrawerTab === 'import') {
      setLeftDrawerTab('ai');
    }
  };

  // Stage 1 Handlers
  const handleLoadSample88 = (includeProposals: boolean) => {
    const sampleDoc = buildSample88BimDocument(includeProposals);
    const originalsMap: Record<string, DesignProposal> = {};
    for (const p of sampleDoc.design_proposals) {
      originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
    }
    resetDocument(sampleDoc, {
      originalsMap,
      finalizedProposalId: null,
      activeProposalId:
        includeProposals && sampleDoc.design_proposals.length > 0
          ? sampleDoc.design_proposals[0].proposal_id
          : null,
    });
    setRectifiedOverlayUrl(null);
    setRectificationStats(null);
    setParseError(null);
    setDesignError(null);
    setSelectedEntity(null);
    setFocusPoint(null);
    setActiveTool('select');
    setRenderGallery([]);
    if (includeProposals && sampleDoc.design_proposals.length > 0) {
      setStage('design');
      showToast('已载入 88.7㎡ 样板工程与 3 套预设方案（0 Token 离线模式）');
    } else {
      setStage('base');
      showToast('已载入 88.7㎡ 样板底图（0 Token 离线模式）');
    }
  };

  const handleImportBimJson = async (file: File) => {
    setParseError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BimDocument;
      if (!parsed?.base_structure?.walls || !Array.isArray(parsed.base_structure.walls)) {
        throw new Error('JSON 文件缺少有效的 base_structure.walls 结构');
      }
      const normalizedProposals = (parsed.design_proposals || []).map((p) => {
        if (p.ceiling_plan && p.paving_plan && p.mep_points) return p;
        return enrichProposalWithConstructionPlans(parsed.meta, parsed.base_structure, p, {
          preserveManualMep: true,
        }).proposal;
      });
      const nextDoc: BimDocument = {
        ...parsed,
        design_proposals: normalizedProposals,
      };
      const originalsMap: Record<string, DesignProposal> = {};
      for (const p of normalizedProposals) {
        originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
      }
      resetDocument(nextDoc, {
        originalsMap,
        activeProposalId: normalizedProposals[0]?.proposal_id ?? null,
        finalizedProposalId: null,
      });
      setRectifiedOverlayUrl(null);
      setRenderGallery([]);
      setSelectedEntity(null);
      setFocusPoint(null);
      setStage(normalizedProposals.length > 0 ? 'design' : 'base');
      showToast(`已导入本地工程：${nextDoc.meta.project_name || file.name}`);
    } catch (err) {
      setParseError(err instanceof Error ? `JSON 导入失败：${err.message}` : 'JSON 导入失败');
    }
  };

  const handleResetWorkspace = () => {
    clearWorkspaceCache();
    resetDocument(EMPTY_BIM_DOCUMENT, {
      originalsMap: {},
      activeProposalId: null,
      finalizedProposalId: null,
    });
    setRectifiedOverlayUrl(null);
    setRenderGallery([]);
    setSelectedEntity(null);
    setFocusPoint(null);
    setCvResult(null);
    setRectificationStats(null);
    setParseError(null);
    setDesignError(null);
    setStage('base');
    showToast('已清空本地缓存并重置工程');
  };

  const handleUploadFile = async (file: File) => {
    setParseError(null);
    try {
      const analysis = await analyzeFloorplanBitmap(file);
      setCvResult(analysis);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : '位图预分析失败');
    }
  };

  const handleRunHybridParse = async (): Promise<boolean> => {
    if (!cvResult) return false;
    setIsParsing(true);
    setParseProgress('正在提交视觉解析任务...');
    setParseError(null);
    try {
      const widthNum = Number(targetWidthMm);
      const payload = await runAsyncJob<{
        document?: BimDocument;
        stats?: RectificationStats;
        rectifiedImageDataUrl?: string;
      }>(
        '/api/jobs/parse-floorplan',
        {
          imageBase64: cvResult.base64Payload,
          mimeType: cvResult.mimeType,
          targetTotalWidthMm: Number.isFinite(widthNum) && widthNum >= 3000 ? widthNum : undefined,
          cvHints: {
            widthPx: cvResult.widthPx,
            heightPx: cvResult.heightPx,
            aspectRatio: cvResult.aspectRatio,
            solidBlackRatio: cvResult.solidBlackRatio,
            detectedVerticalAxesNorm: cvResult.detectedVerticalAxesNorm,
            detectedHorizontalAxesNorm: cvResult.detectedHorizontalAxesNorm,
          },
          projectName: doc.meta.project_name || '解析户型工程',
        },
        (msg) => setParseProgress(msg)
      );
      if (!payload.document) {
        throw new Error('混合视觉解析未返回有效底图数据');
      }
      resetDocument(payload.document, {
        originalsMap: {},
        activeProposalId: null,
        finalizedProposalId: null,
      });
      setRectifiedOverlayUrl(payload.rectifiedImageDataUrl || null);
      setRectificationStats(payload.stats || null);
      setRenderGallery([]);
      setSelectedEntity(null);
      setStage('base');
      if (authUserRef.current) {
        void createCloudProjectFromCurrent(payload.document).catch(() => {
          // Ignore silent cloud creation error
        });
      }
      showToast('矢量化与正交规整完成，请校对承重墙红线并锁定基准');
      return true;
    } catch (err) {
      setParseError(err instanceof Error ? err.message : '解析请求失败');
      handleAiError(err);
      return false;
    } finally {
      setIsParsing(false);
      setParseProgress(null);
    }
  };

  // Stage 2 Proofing Handlers
  const handleToggleLayer = (id: CadLayerId) => {
    toggleLayer(id);
  };

  const handleToggleBaselineLock = () => {
    const nextLocked = !doc.meta.baseline_locked;
    setDocNoHistory((prev) => ({
      ...prev,
      meta: { ...prev.meta, baseline_locked: nextLocked },
    }));
    setActiveTool('select');
    if (nextLocked) {
      setStage('design');
      showToast('原始结构基准已锁定，进入 AI 方案设计');
    } else {
      showToast('原始结构基准已解锁，可继续微调墙体与管井');
    }
  };

  const handleToggleWallLoadBearing = (wallId: string) => {
    if (doc.meta.baseline_locked) return;
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: prev.base_structure.walls.map((w) =>
          w.id === wallId
            ? {
                ...w,
                is_load_bearing: !w.is_load_bearing,
                demolishable: w.is_load_bearing,
                thickness: !w.is_load_bearing ? Math.max(200, w.thickness) : Math.min(120, w.thickness),
              }
            : w
        ),
      },
    }));
  };

  const handleUpdateWall = (updated: Wall) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: prev.base_structure.walls.map((w) => (w.id === updated.id ? updated : w)),
      },
    }));
  };

  const handleUpdateWallEndpoint = (wallId: string, which: 'start' | 'end', nextPt: Point2D) => {
    updateDocDuringDrag((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: prev.base_structure.walls.map((w) =>
          w.id === wallId ? { ...w, [which]: nextPt } : w
        ),
      },
    }));
  };

  const handleTranslateWall = (wallId: string, start: Point2D, end: Point2D) => {
    updateDocDuringDrag((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: prev.base_structure.walls.map((w) =>
          w.id === wallId ? { ...w, start, end } : w
        ),
      },
    }));
  };

  const handleAddWall = (start: Point2D, end: Point2D) => {
    const nextId = `w_${String(doc.base_structure.walls.length + 1).padStart(2, '0')}`;
    const newWall: Wall = {
      id: nextId,
      start,
      end,
      thickness: 120,
      is_load_bearing: false,
      demolishable: true,
    };
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: [...prev.base_structure.walls, newWall],
      },
    }));
    setSelectedEntity({ kind: 'wall', id: nextId });
  };

  const handleDeleteWall = useCallback(
    (wallId: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.filter((w) => w.id !== wallId),
          openings: prev.base_structure.openings.filter((o) => o.wall_id !== wallId),
        },
      }));
      setSelectedEntity(null);
    },
    [commitDoc]
  );

  const handleUpdateOpening = (updated: Opening) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        openings: prev.base_structure.openings.map((o) => (o.id === updated.id ? updated : o)),
      },
    }));
  };

  const handleUpdateOpeningDrag = (
    openingId: string,
    patch: { offset_from_start?: number; width?: number }
  ) => {
    updateDocDuringDrag((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        openings: prev.base_structure.openings.map((o) =>
          o.id === openingId ? { ...o, ...patch, source: 'verified' } : o
        ),
      },
    }));
  };

  const handleAddBaseOpening = (wallId: string, clickWorldPt: Point2D) => {
    if (doc.meta.baseline_locked) return;
    const hostWall = doc.base_structure.walls.find((w) => w.id === wallId);
    if (!hostWall) return;
    const spec = DEFAULT_OPENING_SPECS[pendingOpeningType];
    const placed = computeOpeningPlacementOnWall(hostWall, clickWorldPt, spec.width);
    if (!placed) {
      showToast('该墙段过短（不足 300mm），无法放置门窗洞口');
      return;
    }
    const existingIds = new Set(doc.base_structure.openings.map((o) => o.id));
    let seq = doc.base_structure.openings.length + 1;
    const prefix = spec.type === 'window' || spec.type === 'bay_window' ? 'win' : 'door';
    let nextId = `${prefix}_${String(seq).padStart(2, '0')}`;
    while (existingIds.has(nextId)) {
      seq += 1;
      nextId = `${prefix}_${String(seq).padStart(2, '0')}`;
    }
    const newOpening: Opening = {
      id: nextId,
      wall_id: wallId,
      type: spec.type,
      offset_from_start: placed.offset_from_start,
      width: placed.width,
      height: spec.height,
      sill_height_ld: spec.sill_height_ld,
      swing_dir: spec.swing_dir,
      source: 'verified',
    };
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        openings: [...prev.base_structure.openings, newOpening],
      },
    }));
    setSelectedEntity({ kind: 'opening', id: nextId });
    setRightPanelOpen(true);
    showToast(`已添加${spec.label}（${placed.width}×${spec.height}mm），可拖动移位或调宽`);
  };

  const handleDeleteOpening = useCallback(
    (openingId: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.filter((o) => o.id !== openingId),
        },
      }));
      setSelectedEntity(null);
      showToast('已删除该门窗洞口');
    },
    [commitDoc, setSelectedEntity, showToast]
  );

  const handleUpdateBeam = (updated: Beam) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        beams: prev.base_structure.beams.map((b) => (b.id === updated.id ? updated : b)),
      },
    }));
  };

  const handleUpdateBeamEndpoint = (beamId: string, which: 'start' | 'end', nextPt: Point2D) => {
    updateDocDuringDrag((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        beams: prev.base_structure.beams.map((b) =>
          b.id === beamId ? { ...b, [which]: nextPt, source: 'verified' } : b
        ),
      },
    }));
  };

  const handleAddBeam = (start: Point2D, end: Point2D) => {
    const existingIds = new Set(doc.base_structure.beams.map((b) => b.id));
    let seq = doc.base_structure.beams.length + 1;
    let nextId = `beam_${String(seq).padStart(2, '0')}`;
    while (existingIds.has(nextId)) {
      seq += 1;
      nextId = `beam_${String(seq).padStart(2, '0')}`;
    }
    const newBeam: Beam = {
      id: nextId,
      start,
      end,
      width_lk: 240,
      height_lg: 360,
      source: 'verified',
      is_custom: true,
    };
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        beams: [...prev.base_structure.beams, newBeam],
      },
    }));
    setSelectedEntity({ kind: 'beam', id: nextId });
    setRightPanelOpen(true);
    showToast(`已补充结构梁 ${nextId}（LK240×LG360），可在右侧直接调整截面`);
  };

  const handleDeleteBeam = useCallback(
    (id: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          beams: prev.base_structure.beams.filter((b) => b.id !== id),
        },
      }));
      setSelectedEntity(null);
    },
    [commitDoc, setSelectedEntity]
  );

  const handleUpdateRoom = useCallback(
    (
      roomId: string,
      patch: { elevation_mm?: number; elevation_source?: DataProvenance; original_label?: string }
    ) => {
      commitDoc((prev) => applyRoomElevationUpdate(prev, roomId, patch));
    },
    [commitDoc]
  );

  const handleAddRoom = useCallback(
    (center: Point2D) => {
      if (doc.meta.baseline_locked) return;
      const existingIds = new Set(doc.base_structure.rooms.map((r) => r.id));
      let seq = doc.base_structure.rooms.length + 1;
      let nextId = `room_${String(seq).padStart(2, '0')}`;
      while (existingIds.has(nextId)) {
        seq += 1;
        nextId = `room_${String(seq).padStart(2, '0')}`;
      }
      const nextRoom = {
        id: nextId,
        original_label: `新房间 ${seq}`,
        polygon: createDefaultRoomPolygon(center),
        elevation_mm: 0,
        elevation_source: 'verified' as const,
        adjacent_room_ids: [],
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: [...prev.base_structure.rooms, nextRoom],
        },
      }));
      setActiveTool('select');
      setSelectedEntity({ kind: 'room', id: nextId });
      setRightPanelOpen(true);
      showToast('已添加矩形房间，可拖动顶点调整轮廓或在右侧改名');
    },
    [doc.meta.baseline_locked, doc.base_structure.rooms, commitDoc, setActiveTool, setSelectedEntity, setRightPanelOpen, showToast]
  );

  const handleDeleteRoom = useCallback(
    (roomId: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: prev.base_structure.rooms.filter((r) => r.id !== roomId),
        },
      }));
      setSelectedEntity(null);
      showToast('已删除该房间区域');
    },
    [commitDoc, setSelectedEntity, showToast]
  );

  const handleUpdateRoomPolygon = useCallback(
    (roomId: string, polygon: Point2D[], isDrag = false) => {
      const updater = (prev: BimDocument): BimDocument => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: prev.base_structure.rooms.map((r) =>
            r.id === roomId ? { ...r, polygon } : r
          ),
        },
      });
      if (isDrag) {
        updateDocDuringDrag(updater);
      } else {
        commitDoc(updater);
      }
    },
    [commitDoc, updateDocDuringDrag]
  );

  const handleApplyScaleCalibration = useCallback(
    (ratio: number, measuredMm: number, targetMm: number) => {
      if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return;
      commitDoc((prev) => applyScaleCalibrationToDoc(prev, ratio));
      showToast(`比例尺已校准（${measuredMm}mm → ${targetMm}mm，缩放系数 ${ratio.toFixed(3)}）`);
    },
    [commitDoc, showToast]
  );

  const handleUpdateMep = (updated: MepNode) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        mep_nodes: prev.base_structure.mep_nodes.map((m) => (m.id === updated.id ? updated : m)),
      },
    }));
  };

  const handleMoveMepNode = (mepId: string, center: Point2D) => {
    updateDocDuringDrag((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        mep_nodes: prev.base_structure.mep_nodes.map((m) =>
          m.id === mepId ? { ...m, center, source: 'verified' } : m
        ),
      },
    }));
  };

  const handleAddMepNode = (center: Point2D) => {
    const existingIds = new Set(doc.base_structure.mep_nodes.map((m) => m.id));
    let seq = doc.base_structure.mep_nodes.length + 1;
    let nextId = `pipe_${String(seq).padStart(2, '0')}`;
    while (existingIds.has(nextId)) {
      seq += 1;
      nextId = `pipe_${String(seq).padStart(2, '0')}`;
    }
    const node: MepNode = {
      id: nextId,
      type: 'sewage_stack',
      center,
      radius: 55,
      movable: false,
      source: 'verified',
    };
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        mep_nodes: [...prev.base_structure.mep_nodes, node],
      },
    }));
    setSelectedEntity({ kind: 'mep', id: nextId });
    setRightPanelOpen(true);
  };

  const handleDeleteMep = useCallback(
    (id: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.filter((m) => m.id !== id),
        },
      }));
      setSelectedEntity(null);
    },
    [commitDoc]
  );

  // Stage 2 AI Proposal & Refinement Handlers
  const commitActiveProposal = useCallback(
    (updater: (p: DesignProposal) => DesignProposal) => {
      if (!activeProposal) return;
      const targetId = activeProposal.proposal_id;
      commitDoc((prev) => ({
        ...prev,
        design_proposals: prev.design_proposals.map((p) =>
          p.proposal_id === targetId ? updater(p) : p
        ),
      }));
    },
    [activeProposal, commitDoc]
  );

  const dragActiveProposal = useCallback(
    (updater: (p: DesignProposal) => DesignProposal) => {
      if (!activeProposal) return;
      const targetId = activeProposal.proposal_id;
      updateDocDuringDrag((prev) => ({
        ...prev,
        design_proposals: prev.design_proposals.map((p) =>
          p.proposal_id === targetId ? updater(p) : p
        ),
      }));
    },
    [activeProposal, updateDocDuringDrag]
  );

  const handleMoveFurniture = (index: number, nextCenter: Point2D) => {
    dragActiveProposal((p) =>
      applyFurnitureMoveWithCrossLinks(p, index, nextCenter, linkFurnitureMove)
    );
  };

  const handleUpdateFurniture = (index: number, furn: FurnitureBlock) => {
    commitActiveProposal((p) => ({
      ...p,
      furniture_blocks: p.furniture_blocks.map((f, i) => (i === index ? furn : f)),
    }));
  };

  const handleDeleteFurniture = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: p.furniture_blocks.filter((_, i) => i !== index),
        mep_points: p.mep_points?.map((mp) => {
          if (mp.host_furniture_index === undefined) return mp;
          if (mp.host_furniture_index === index) return { ...mp, host_furniture_index: undefined };
          if (mp.host_furniture_index > index) {
            return { ...mp, host_furniture_index: mp.host_furniture_index - 1 };
          }
          return mp;
        }),
        ceiling_plan: p.ceiling_plan
          ? {
              ...p.ceiling_plan,
              luminaires: p.ceiling_plan.luminaires.map((lt) => {
                if (lt.host_furniture_index === undefined) return lt;
                if (lt.host_furniture_index === index) {
                  return { ...lt, host_furniture_index: undefined };
                }
                if (lt.host_furniture_index > index) {
                  return { ...lt, host_furniture_index: lt.host_furniture_index - 1 };
                }
                return lt;
              }),
            }
          : undefined,
      }));
      setSelectedEntity(null);
    },
    [commitActiveProposal]
  );

  const handleToggleDemolishWall = (wallId: string) => {
    if (!activeProposal) return;
    const wall = doc.base_structure.walls.find((w) => w.id === wallId);
    if (!wall) return;
    if (wall.is_load_bearing) {
      showToast('该墙体为承重墙，结构红线严禁拆除');
      return;
    }
    const alreadyDemo = activeProposal.demolished_walls.some((d) => d.wall_id === wallId);
    commitActiveProposal((p) => ({
      ...p,
      demolished_walls: alreadyDemo
        ? p.demolished_walls.filter((d) => d.wall_id !== wallId)
        : [...p.demolished_walls, { wall_id: wallId, segment: [wall.start, wall.end] }],
    }));
    showToast(
      alreadyDemo
        ? '已恢复保留该非承重墙（已同步至 A-02 墙体拆除图）'
        : '已标记拆除该非承重墙（已同步至 A-02 墙体拆除图）'
    );
  };

  const handleAddNewWall = (start: Point2D, end: Point2D) => {
    if (!activeProposal) return;
    const nextIdx = activeProposal.new_walls.length;
    const newWall: NewWall = {
      id: `nw_${String(nextIdx + 1).padStart(2, '0')}`,
      start,
      end,
      thickness: 120,
      material: 'light_brick',
    };
    commitActiveProposal((p) => ({
      ...p,
      new_walls: [...p.new_walls, newWall],
    }));
    setSelectedEntity({ kind: 'new_wall', index: nextIdx });
    showToast('已绘制新建隔墙（已同步至 A-03 新建墙体图）');
  };

  const handleUpdateNewWall = (index: number, updated: NewWall) => {
    commitActiveProposal((p) => ({
      ...p,
      new_walls: p.new_walls.map((nw, i) => (i === index ? updated : nw)),
    }));
  };

  const handleUpdateNewWallEndpoint = (index: number, which: 'start' | 'end', nextPt: Point2D) => {
    dragActiveProposal((p) => ({
      ...p,
      new_walls: p.new_walls.map((nw, i) => (i === index ? { ...nw, [which]: nextPt } : nw)),
    }));
  };

  const handleDeleteNewWall = useCallback(
    (index: number) => {
      commitActiveProposal((p) => {
        const targetWall = p.new_walls[index];
        return {
          ...p,
          new_walls: p.new_walls.filter((_, i) => i !== index),
          new_openings: targetWall
            ? p.new_openings.filter((op) => op.wall_id !== targetWall.id)
            : p.new_openings,
        };
      });
      setSelectedEntity(null);
      showToast('已删除该新建隔墙');
    },
    [commitActiveProposal, showToast]
  );

  const handleAddDoorOnWall = (
    wallId: string,
    wallStart: Point2D,
    wallEnd: Point2D,
    isLoadBearing: boolean,
    clickWorldPt: Point2D
  ) => {
    if (!activeProposal) return;
    if (isLoadBearing) {
      showToast('承重墙为结构红线，严禁新开洞口');
      return;
    }
    const doorWidth = newDoorType === 'sliding_door' ? 1500 : 850;
    const len = wallLengthMm(wallStart, wallEnd);
    if (len < doorWidth + 160) {
      showToast(`该墙段长度仅 ${Math.round(len)}mm，不足以开启 ${doorWidth}mm 门洞`);
      return;
    }
    const ux = (wallEnd[0] - wallStart[0]) / len;
    const uy = (wallEnd[1] - wallStart[1]) / len;
    const proj = (clickWorldPt[0] - wallStart[0]) * ux + (clickWorldPt[1] - wallStart[1]) * uy;
    const clamped = Math.max(80, Math.min(len - doorWidth - 80, proj - doorWidth / 2));
    const offset = Math.max(80, Math.min(len - doorWidth - 80, Math.round(clamped / 50) * 50));

    const nextIdx = activeProposal.new_openings.length;
    const newOpening: Opening = {
      id: `nd_${String(nextIdx + 1).padStart(2, '0')}`,
      wall_id: wallId,
      type: newDoorType,
      offset_from_start: offset,
      width: doorWidth,
      height: 2100,
      sill_height_ld: 0,
      swing_dir: newDoorType === 'sliding_door' ? null : 'left_in',
    };
    commitActiveProposal((p) => ({
      ...p,
      new_openings: [...p.new_openings, newOpening],
    }));
    setSelectedEntity({ kind: 'new_opening', index: nextIdx });
    showToast(
      `已开启 ${newDoorType === 'sliding_door' ? '推拉门' : '平开门'}（已同步至 A-03 与 A-04 图纸）`
    );
  };

  const handleUpdateNewOpening = (index: number, updated: Opening) => {
    commitActiveProposal((p) => ({
      ...p,
      new_openings: p.new_openings.map((op, i) => (i === index ? updated : op)),
    }));
  };

  const handleDeleteNewOpening = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        new_openings: p.new_openings.filter((_, i) => i !== index),
      }));
      setSelectedEntity(null);
      showToast('已删除该新开门洞');
    },
    [commitActiveProposal, showToast]
  );

  const detectRoomIdAtPoint = (pt: Point2D): string => {
    const rooms = doc.base_structure.rooms;
    for (const r of rooms) {
      if (r.polygon.length >= 3 && pointInPolygon(pt, r.polygon)) {
        return r.id;
      }
    }
    let bestId = rooms[0]?.id || 'r_living';
    let bestDist = Infinity;
    for (const r of rooms) {
      const c = polygonCentroid(r.polygon);
      const d = Math.hypot(c[0] - pt[0], c[1] - pt[1]);
      if (d < bestDist) {
        bestDist = d;
        bestId = r.id;
      }
    }
    return bestId;
  };

  const handlePlaceFurnitureAt = (blockName: string, center: Point2D, rotationDeg: number) => {
    if (!activeProposal) return;
    const def = getBlockDefinition(blockName);
    const newBlock: FurnitureBlock = {
      block_name: def.block_name,
      room_id: detectRoomIdAtPoint(center),
      insert_point: center,
      rotation_deg: rotationDeg,
      width: def.defaultWidth,
      depth: def.defaultDepth,
    };
    const nextIdx = activeProposal.furniture_blocks.length;
    commitActiveProposal((p) => ({
      ...p,
      furniture_blocks: [...p.furniture_blocks, newBlock],
    }));
    setSelectedEntity({ kind: 'furniture', index: nextIdx });
    showToast(`已放置 ${def.label}（可继续点击放置，或按 Esc 返回选择）`);
  };

  const handleInsertFurnitureBlock = (blockName: string) => {
    if (!activeProposal) return;
    setPendingFurnitureBlock(blockName);
    setPendingFurnitureRotation(0);
    setStage('design');
    setActiveTool('place_furniture');
    const def = getBlockDefinition(blockName);
    showToast(`已切换至放置「${def.label}」，请在画布上点击位置（按 R 旋转）`);
  };

  const handleRotateSelectedFurniture = useCallback(() => {
    if (activeTool === 'place_furniture') {
      setPendingFurnitureRotation((r) => (r + 90) % 360);
      return;
    }
    if (!activeProposal) return;
    if (selectedEntity?.kind === 'furniture') {
      const idx = selectedEntity.index;
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: p.furniture_blocks.map((f, i) =>
          i === idx ? { ...f, rotation_deg: (f.rotation_deg + 90) % 360 } : f
        ),
      }));
    } else if (selectedEntity?.kind === 'hvac_vent') {
      const idx = selectedEntity.index;
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                  i === idx
                    ? { ...v, rotation_deg: (v.rotation_deg + 90) % 360, source: 'manual' as const }
                    : v
                ),
              },
            }
          : p
      );
    }
  }, [activeTool, activeProposal, selectedEntity, commitActiveProposal]);

  const handleDuplicateSelectedFurniture = useCallback(() => {
    if (!activeProposal || selectedEntity?.kind !== 'furniture') return;
    const source = activeProposal.furniture_blocks[selectedEntity.index];
    if (!source) return;
    const clone: FurnitureBlock = {
      ...source,
      insert_point: [source.insert_point[0] + 250, source.insert_point[1] + 250],
    };
    const nextIdx = activeProposal.furniture_blocks.length;
    commitActiveProposal((p) => ({
      ...p,
      furniture_blocks: [...p.furniture_blocks, clone],
    }));
    setSelectedEntity({ kind: 'furniture', index: nextIdx });
    showToast('已复制当前家具图块');
  }, [activeProposal, selectedEntity, commitActiveProposal, showToast]);

  const handleFlipSelectedOpening = useCallback(() => {
    const cycle: Record<Exclude<Opening['swing_dir'], null>, Exclude<Opening['swing_dir'], null>> = {
      left_in: 'right_in',
      right_in: 'right_out',
      right_out: 'left_out',
      left_out: 'left_in',
    };
    if (selectedEntity?.kind === 'opening') {
      const targetId = selectedEntity.id;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.map((op) =>
            op.id === targetId && (op.type === 'door' || op.type === 'entry_door')
              ? {
                  ...op,
                  swing_dir: cycle[op.swing_dir || 'left_in'],
                  source: 'verified',
                }
              : op
          ),
        },
      }));
      return;
    }
    if (!activeProposal || selectedEntity?.kind !== 'new_opening') return;
    const idx = selectedEntity.index;
    commitActiveProposal((p) => ({
      ...p,
      new_openings: p.new_openings.map((op, i) =>
        i === idx && op.swing_dir ? { ...op, swing_dir: cycle[op.swing_dir] } : op
      ),
    }));
  }, [activeProposal, selectedEntity, commitActiveProposal, commitDoc]);

  const handleSyncConstructionPlans = useCallback(
    (preserveManualMep: boolean, targetSheet: SyncTargetSheet = 'all') => {
      if (!activeProposal) return;
      const summary = enrichProposalWithConstructionPlans(
        doc.meta,
        doc.base_structure,
        activeProposal,
        { preserveManualMep, targetSheet }
      );
      commitActiveProposal(() => summary.proposal);
      if (targetSheet === 'all' || targetSheet === 'mep') {
        setShowMepOverlay(true);
      }
      const preservedTotal =
        summary.preservedManualMep +
        summary.preservedManualCeilingCount +
        summary.preservedManualLightingCount +
        summary.preservedManualPavingCount;
      const sheetNameMap: Record<SyncTargetSheet, string> = {
        all: 'A-05~A-08',
        mep: 'A-05 水电点位图',
        ceiling: 'A-06 天花吊顶图',
        lighting: 'A-07 灯位灯控图',
        paving: 'A-08 地面铺贴图',
      };
      showToast(
        `已同步 ${sheetNameMap[targetSheet]}（重建 ${summary.postRoomCount} 空间${
          preservedTotal > 0 ? ` · 保留 ${preservedTotal} 项手动锁定` : ''
        }）`
      );
    },
    [activeProposal, doc.meta, doc.base_structure, commitActiveProposal, showToast]
  );

  const handleSelectDesignSheet = useCallback(
    (nextSheet: ExportSheetId) => {
      setDesignSheet(nextSheet);
      setActiveTool(
        nextSheet === 'demolition'
          ? 'toggle_demolish'
          : nextSheet === 'construction'
            ? 'draw_new_wall'
            : 'select'
      );
      setSelectedEntity(null);
      if (
        activeProposal &&
        (nextSheet === 'ceiling' || nextSheet === 'lighting' || nextSheet === 'paving' || nextSheet === 'mep') &&
        (!activeProposal.ceiling_plan || !activeProposal.paving_plan)
      ) {
        const summary = enrichProposalWithConstructionPlans(
          doc.meta,
          doc.base_structure,
          activeProposal,
          { preserveManualMep: true }
        );
        commitActiveProposal(() => summary.proposal);
      }
    },
    [activeProposal, doc.meta, doc.base_structure, commitActiveProposal]
  );

  const handleAddMepPointAt = useCallback(
    (kind: ProposalMepPointKind, position: Point2D) => {
      if (!activeProposal) return;
      const meta = MEP_POINT_META[kind];
      const existing = activeProposal.mep_points || [];
      const prefix = meta.system === 'electrical' ? 'el' : 'pl';
      const nextNum = existing.filter((p) => p.system === meta.system).length + 1;
      const newPt: ProposalMepPoint = {
        id: `${prefix}_m${String(nextNum).padStart(2, '0')}`,
        system: meta.system,
        kind,
        position,
        elevation_mm: meta.defaultElevationMm,
        label: meta.label,
        circuit_note: meta.defaultNote,
        source: 'manual',
      };
      const nextIdx = existing.length;
      commitActiveProposal((p) => ({
        ...p,
        mep_points: [...(p.mep_points || []), newPt],
      }));
      setShowMepOverlay(true);
      setSelectedEntity({ kind: 'mep_point', index: nextIdx });
      showToast(`已添加「${meta.label} H+${meta.defaultElevationMm}」（已同步至 A-05 水电点位图）`);
    },
    [activeProposal, commitActiveProposal, showToast]
  );

  const handleUpdateMepPoint = useCallback(
    (index: number, updated: ProposalMepPoint) => {
      commitActiveProposal((p) => ({
        ...p,
        mep_points: (p.mep_points || []).map((mp, i) =>
          i === index ? { ...updated, source: 'manual' } : mp
        ),
      }));
    },
    [commitActiveProposal]
  );

  const handleMoveMepPoint = useCallback(
    (index: number, nextPos: Point2D) => {
      dragActiveProposal((p) => applyMepPointMoveWithCrossLinks(p, index, nextPos));
    },
    [dragActiveProposal]
  );

  const handleDeleteMepPoint = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        mep_points: (p.mep_points || []).filter((_, i) => i !== index),
      }));
      setSelectedEntity(null);
      showToast('已删除该水电点位');
    },
    [commitActiveProposal, showToast]
  );

  const handleDuplicateSelectedMepPoint = useCallback(() => {
    if (!activeProposal || selectedEntity?.kind !== 'mep_point') return;
    const list = activeProposal.mep_points || [];
    const src = list[selectedEntity.index];
    if (!src) return;
    const prefix = src.system === 'electrical' ? 'el' : 'pl';
    const nextNum = list.filter((p) => p.system === src.system).length + 1;
    const clone: ProposalMepPoint = {
      ...src,
      id: `${prefix}_m${String(nextNum).padStart(2, '0')}`,
      position: [src.position[0] + 200, src.position[1] + 200],
      source: 'manual',
    };
    const nextIdx = list.length;
    commitActiveProposal((p) => ({
      ...p,
      mep_points: [...(p.mep_points || []), clone],
    }));
    setSelectedEntity({ kind: 'mep_point', index: nextIdx });
    showToast('已复制当前水电点位');
  }, [activeProposal, selectedEntity, commitActiveProposal, showToast]);

  // A-06 天花吊顶编辑处理函数（编辑自动标记 source: 'manual' 锁定防覆盖，显式切换锁状态时尊重目标值）
  const handleUpdateCeilingZone = useCallback(
    (index: number, updated: CeilingZone) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                zones: p.ceiling_plan.zones.map((z, i) => {
                  if (i !== index) return z;
                  const explicitToggle = updated.source !== z.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleDeleteCeilingZone = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                zones: p.ceiling_plan.zones.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该吊顶分区');
    },
    [commitActiveProposal, showToast]
  );

  const handleUpdateCurtainBox = useCallback(
    (index: number, updated: CurtainBox) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                curtain_boxes: p.ceiling_plan.curtain_boxes.map((cb, i) => {
                  if (i !== index) return cb;
                  const explicitToggle = updated.source !== cb.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleDeleteCurtainBox = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                curtain_boxes: p.ceiling_plan.curtain_boxes.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该窗帘盒');
    },
    [commitActiveProposal, showToast]
  );

  const handleAddHvacVentAt = useCallback(
    (kind: HvacVentKind, center: Point2D) => {
      if (!activeProposal?.ceiling_plan) return;
      const meta = HVAC_VENT_META[kind];
      const existing = activeProposal.ceiling_plan.hvac_vents;
      const newVent: HvacVent = {
        id: `hv_m${String(existing.length + 1).padStart(2, '0')}`,
        room_id: detectRoomIdAtPoint(center),
        kind,
        center,
        width_mm: meta.defaultWidthMm,
        depth_mm: meta.defaultDepthMm,
        rotation_deg: 0,
        label: meta.label,
        source: 'manual',
      };
      const nextIdx = existing.length;
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: [...p.ceiling_plan.hvac_vents, newVent],
              },
            }
          : p
      );
      setSelectedEntity({ kind: 'hvac_vent', index: nextIdx });
      showToast(`已添加「${meta.label}」并自动锁定（按 R 旋转，拖拽调整位置）`);
    },
    [activeProposal, commitActiveProposal, showToast]
  );

  const handleUpdateHvacVent = useCallback(
    (index: number, updated: HvacVent) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) => {
                  if (i !== index) return v;
                  const explicitToggle = updated.source !== v.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleMoveHvacVent = useCallback(
    (index: number, nextCenter: Point2D) => {
      dragActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                  i === index ? { ...v, center: nextCenter, source: 'manual' } : v
                ),
              },
            }
          : p
      );
    },
    [dragActiveProposal]
  );

  const handleDeleteHvacVent = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该风口 / 检修口');
    },
    [commitActiveProposal, showToast]
  );

  const handleDuplicateSelectedHvacVent = useCallback(() => {
    if (!activeProposal?.ceiling_plan || selectedEntity?.kind !== 'hvac_vent') return;
    const list = activeProposal.ceiling_plan.hvac_vents;
    const src = list[selectedEntity.index];
    if (!src) return;
      const clone: HvacVent = {
        ...src,
        id: `hv_m${String(list.length + 1).padStart(2, '0')}`,
        center: [src.center[0] + 250, src.center[1] + 250],
        source: 'manual',
      };
      const nextIdx = list.length;
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: [...p.ceiling_plan.hvac_vents, clone],
              },
            }
          : p
      );
      setSelectedEntity({ kind: 'hvac_vent', index: nextIdx });
      showToast('已复制当前风口 / 检修口');
    }, [activeProposal, selectedEntity, commitActiveProposal, showToast]);

  // A-07 灯位灯控编辑处理函数
  const handleAddLuminaireAt = useCallback(
    (kind: LuminaireKind, position: Point2D) => {
      if (!activeProposal?.ceiling_plan) return;
      const plan = activeProposal.ceiling_plan;
      const meta = LUMINAIRE_META[kind];
      const roomId = detectRoomIdAtPoint(position);
      const matchedZone = plan.zones.find((z) => z.room_id === roomId);
      const matchedCircuit =
        (matchedZone && plan.circuits.find((c) => c.room_label === matchedZone.room_label)) ||
        plan.circuits[0];
      const circuitId = matchedCircuit?.id || 'C1';
      const newLt: LuminairePoint = {
        id: `lt_m${String(plan.luminaires.length + 1).padStart(2, '0')}`,
        room_id: roomId,
        kind,
        position,
        end_position: kind === 'linear_strip' ? [position[0] + 1200, position[1]] : undefined,
        circuit_id: circuitId,
        watt_spec: meta.defaultWattSpec,
        label: meta.label,
        source: 'manual',
      };
      const nextIdx = plan.luminaires.length;
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = [...p.ceiling_plan.luminaires, newLt];
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
      setSelectedEntity({ kind: 'luminaire', index: nextIdx });
      showToast(`已布置「${meta.label}」并接入 ${circuitId} 回路（已锁定防覆盖）`);
    },
    [activeProposal, commitActiveProposal, showToast]
  );

  const handleUpdateLuminaire = useCallback(
    (index: number, updated: LuminairePoint) => {
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) => {
          if (i !== index) return lt;
          const explicitToggle = updated.source !== lt.source && updated.source !== undefined;
          return { ...updated, source: explicitToggle ? updated.source : 'manual' };
        });
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
    },
    [commitActiveProposal]
  );

  const handleMoveLuminaire = useCallback(
    (index: number, nextPos: Point2D, nextEndPos?: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) =>
          i === index
            ? {
                ...lt,
                position: nextPos,
                end_position: nextEndPos !== undefined ? nextEndPos : lt.end_position,
                source: 'manual' as const,
              }
            : lt
        );
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
    },
    [dragActiveProposal]
  );

  const handleDeleteLuminaire = useCallback(
    (index: number) => {
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.filter((_, i) => i !== index);
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
      setSelectedEntity(null);
      showToast('已删除该灯具并重算灯控连线');
    },
    [commitActiveProposal, showToast]
  );

  const handleDuplicateSelectedLuminaire = useCallback(() => {
    if (!activeProposal?.ceiling_plan || selectedEntity?.kind !== 'luminaire') return;
    const list = activeProposal.ceiling_plan.luminaires;
    const src = list[selectedEntity.index];
    if (!src) return;
    const clone: LuminairePoint = {
      ...src,
      id: `lt_m${String(list.length + 1).padStart(2, '0')}`,
      position: [src.position[0] + 250, src.position[1] + 250],
      end_position: src.end_position
        ? [src.end_position[0] + 250, src.end_position[1] + 250]
        : undefined,
      source: 'manual',
    };
    const nextIdx = list.length;
    commitActiveProposal((p) => {
      if (!p.ceiling_plan) return p;
      const nextLuminaires = [...p.ceiling_plan.luminaires, clone];
      return {
        ...p,
        ceiling_plan: {
          ...p.ceiling_plan,
          luminaires: nextLuminaires,
          circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
        },
      };
    });
    setSelectedEntity({ kind: 'luminaire', index: nextIdx });
    showToast('已复制当前灯具');
  }, [activeProposal, selectedEntity, commitActiveProposal, showToast]);

  const handleMoveLightingSwitch = useCallback(
    (circuitIndex: number, switchIndex: number, nextPos: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const targetCircuit = p.ceiling_plan.circuits[circuitIndex];
        const oldSwPos = targetCircuit?.switch_positions[switchIndex];
        let boundMepId = targetCircuit?.switch_mep_ids?.[switchIndex] || null;
        const mepList = p.mep_points || [];

        // Fallback binding for legacy cached proposals without switch_mep_ids
        if (!boundMepId && oldSwPos) {
          const nearSw = mepList.find(
            (mp) =>
              (mp.kind === 'switch_panel' || mp.label.includes('床头')) &&
              Math.hypot(mp.position[0] - oldSwPos[0], mp.position[1] - oldSwPos[1]) <= 160
          );
          if (nearSw) boundMepId = nearSw.id;
        }

        // Single-source-of-truth: move bound A-05 MEP switch AND any other circuit sharing the same switch ID
        const nextMepPoints = boundMepId
          ? mepList.map((mp) =>
              mp.id === boundMepId ? { ...mp, position: nextPos, source: 'manual' as const } : mp
            )
          : p.mep_points;

        const nextCircuits = p.ceiling_plan.circuits.map((c, ci) => {
          const mepIds = c.switch_mep_ids
            ? [...c.switch_mep_ids]
            : c.switch_positions.map(() => null as string | null);
          let changed = false;
          const nextPositions = c.switch_positions.map((sp, si) => {
            if (ci === circuitIndex && si === switchIndex) {
              if (boundMepId) mepIds[si] = boundMepId;
              changed = true;
              return nextPos;
            }
            if (boundMepId && mepIds[si] === boundMepId) {
              changed = true;
              return nextPos;
            }
            return sp;
          });
          return changed ? { ...c, switch_positions: nextPositions, switch_mep_ids: mepIds } : c;
        });

        return {
          ...p,
          mep_points: nextMepPoints,
          ceiling_plan: {
            ...p.ceiling_plan,
            circuits: rebuildLightingCircuits(nextCircuits, p.ceiling_plan.luminaires),
          },
        };
      });
    },
    [dragActiveProposal]
  );

  const handleUpdateLightingCircuitControl = useCallback(
    (circuitId: string, controlType: LightingCircuit['control_type']) => {
      const targetCount = controlType === '3-way' ? 3 : controlType === '2-way' ? 2 : 1;
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextCircuits = p.ceiling_plan.circuits.map((c) => {
          if (c.id !== circuitId) return c;
          const sw = [...c.switch_positions];
          const mepIds = c.switch_mep_ids
            ? [...c.switch_mep_ids]
            : sw.map(() => null as string | null);
          const firstLight = p.ceiling_plan?.luminaires.find((l) => l.circuit_id === circuitId);
          while (sw.length < targetCount) {
            const anchor = sw[sw.length - 1] || firstLight?.position || [1000, 1000];
            sw.push([Math.round(anchor[0] + 600), Math.round(anchor[1] + 450)]);
            mepIds.push(null);
          }
          return {
            ...c,
            control_type: controlType,
            switch_positions: sw.slice(0, targetCount),
            switch_mep_ids: mepIds.slice(0, targetCount),
          };
        });
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            circuits: rebuildLightingCircuits(nextCircuits, p.ceiling_plan.luminaires),
          },
        };
      });
      showToast(
        `回路 ${circuitId} 已切换为${controlType === '3-way' ? '三控' : controlType === '2-way' ? '双控' : '单控'}（可拖动画布开关位置）`
      );
    },
    [commitActiveProposal, showToast]
  );

  // A-08 地面铺贴编辑处理函数（自动标记手动锁定，防止同步时被重置）
  const handleUpdatePavingZone = useCallback(
    (index: number, updated: PavingZone) => {
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => {
          if (i !== index) return z;
          const explicitToggle = updated.source !== z.source && updated.source !== undefined;
          return recalculatePavingZoneMetrics({
            ...updated,
            source: explicitToggle ? updated.source : 'manual',
          });
        });
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
    },
    [commitActiveProposal]
  );

  const handleMovePavingStartPoint = useCallback(
    (zoneIndex: number, nextPoint: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => {
          if (i !== zoneIndex) return z;
          const dx = nextPoint[0] - z.start_point[0];
          const dy = nextPoint[1] - z.start_point[1];
          const nextOrigin: Point2D = [
            Math.round(z.grid_origin[0] + dx),
            Math.round(z.grid_origin[1] + dy),
          ];
          return recalculatePavingZoneMetrics({
            ...z,
            start_point: nextPoint,
            grid_origin: nextOrigin,
            source: 'manual',
          });
        });
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
    },
    [dragActiveProposal]
  );

  const handleOptimizePavingZone = useCallback(
    (index: number) => {
      const target = activeProposal?.paving_plan?.zones[index];
      if (!target) return;
      const opt = { ...optimizeSinglePavingZone(target), source: 'manual' as const };
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => (i === index ? opt : z));
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
      showToast(`已为「${opt.room_label}」自动优化起铺点（当前预估损耗 ${opt.waste_percent}%）`);
    },
    [activeProposal, commitActiveProposal, showToast]
  );

  const handleUpdateThreshold = useCallback(
    (index: number, updated: ThresholdStone) => {
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        return {
          ...p,
          paving_plan: {
            ...p.paving_plan,
            thresholds: p.paving_plan.thresholds.map((th, i) => {
              if (i !== index) return th;
              const explicitToggle = updated.source !== th.source && updated.source !== undefined;
              return { ...updated, source: explicitToggle ? updated.source : 'manual' };
            }),
          },
        };
      });
    },
    [commitActiveProposal]
  );

  const handleQuickSelectEntity = useCallback(
    (entity: SelectedEntity, targetSheet?: 'ceiling' | 'lighting' | 'paving') => {
      setStage('design');
      if (targetSheet) {
        setDesignSheet(targetSheet);
        setActiveTool('select');
        if (activeProposal && (!activeProposal.ceiling_plan || !activeProposal.paving_plan)) {
          const summary = enrichProposalWithConstructionPlans(
            doc.meta,
            doc.base_structure,
            activeProposal,
            { preserveManualMep: true }
          );
          commitActiveProposal(() => summary.proposal);
        }
      }
      setSelectedEntity(entity);
    },
    [activeProposal, doc.meta, doc.base_structure, commitActiveProposal]
  );

  const handleFocusClash = useCallback(
    (clash: CrossDisciplineClash) => {
      setStage('design');
      setDesignSheet(clash.sheet);
      setActiveTool('select');
      if (clash.sheet === 'mep') {
        setShowMepOverlay(true);
      }
      setFocusPoint(clash.focusPoint);
      setSelectedEntity(clash.entity ?? null);
    },
    []
  );

  const handleDeleteSelectedEntity = useCallback(() => {
    if (!selectedEntity) return;
    if (selectedEntity.kind === 'furniture') {
      handleDeleteFurniture(selectedEntity.index);
    } else if (selectedEntity.kind === 'mep_point') {
      handleDeleteMepPoint(selectedEntity.index);
    } else if (selectedEntity.kind === 'new_wall') {
      handleDeleteNewWall(selectedEntity.index);
    } else if (selectedEntity.kind === 'new_opening') {
      handleDeleteNewOpening(selectedEntity.index);
    } else if (selectedEntity.kind === 'ceiling_zone') {
      handleDeleteCeilingZone(selectedEntity.index);
    } else if (selectedEntity.kind === 'curtain_box') {
      handleDeleteCurtainBox(selectedEntity.index);
    } else if (selectedEntity.kind === 'hvac_vent') {
      handleDeleteHvacVent(selectedEntity.index);
    } else if (selectedEntity.kind === 'luminaire') {
      handleDeleteLuminaire(selectedEntity.index);
    } else if (selectedEntity.kind === 'wall' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteWall(selectedEntity.id);
    } else if (selectedEntity.kind === 'opening' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteOpening(selectedEntity.id);
    } else if (selectedEntity.kind === 'room' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteRoom(selectedEntity.id);
    } else if (selectedEntity.kind === 'beam') {
      const targetBeam = doc.base_structure.beams.find((b) => b.id === selectedEntity.id);
      if (targetBeam && (targetBeam.is_custom || !doc.meta.baseline_locked)) {
        handleDeleteBeam(selectedEntity.id);
      }
    } else if (selectedEntity.kind === 'mep') {
      handleDeleteMep(selectedEntity.id);
    }
  }, [
    selectedEntity,
    stage,
    doc.meta.baseline_locked,
    doc.base_structure.beams,
    handleDeleteFurniture,
    handleDeleteMepPoint,
    handleDeleteNewWall,
    handleDeleteNewOpening,
    handleDeleteCeilingZone,
    handleDeleteCurtainBox,
    handleDeleteHvacVent,
    handleDeleteLuminaire,
    handleDeleteWall,
    handleDeleteOpening,
    handleDeleteRoom,
    handleDeleteBeam,
    handleDeleteMep,
  ]);

  const handleResetProposal = () => {
    if (!activeProposal) return;
    const orig = aiOriginalProposals[activeProposal.proposal_id];
    if (!orig) return;
    const cloned: DesignProposal = JSON.parse(JSON.stringify(orig));
    commitActiveProposal(() => cloned);
    setSelectedEntity(null);
    setFocusPoint(null);
    showToast('已还原至 AI 原始生成方案（按 Ctrl+Z 可撤销还原）');
  };

  const canCopySelected = useMemo(
    () => canCopyEntity(doc, activeProposal, stage, selectedEntity),
    [doc, activeProposal, stage, selectedEntity]
  );

  const clipboardSummary = useMemo<ClipboardSummary | null>(
    () =>
      entityClipboard
        ? {
            domain: entityClipboard.payload.domain,
            kind: entityClipboard.payload.kind,
            label: entityClipboard.payload.label,
          }
        : null,
    [entityClipboard]
  );

  const handleCopySelectedEntity = useCallback((): boolean => {
    const res = buildClipboardPayload(doc, activeProposal, stage, selectedEntity);
    if (!res.ok) {
      if (res.message) showToast(res.message);
      return false;
    }
    setEntityClipboard({ payload: res.payload, pasteCount: 0 });
    showToast(`已复制「${res.payload.label}」（按 Ctrl+V 黏贴，或右键黏贴到此处）`);
    return true;
  }, [doc, activeProposal, stage, selectedEntity, showToast]);

  const handlePasteEntity = useCallback(
    (targetWorldPt?: Point2D): boolean => {
      if (stage !== 'base' && stage !== 'design') return false;
      if (!entityClipboard) {
        showToast('剪贴板为空，请先选中元素并复制（Ctrl+C）');
        return false;
      }
      const res = executeClipboardPaste({
        clipboard: entityClipboard,
        doc,
        activeProposal,
        stage,
        designSheet,
        selectedEntity,
        targetWorldPt,
      });
      if (!res.ok) {
        showToast(res.message);
        return false;
      }
      setEntityClipboard((prev) => (prev ? { ...prev, pasteCount: res.nextPasteCount } : prev));
      setActiveTool('select');
      if (res.domain === 'base') {
        commitDoc(() => res.nextDoc);
        setSelectedEntity(res.nextSelected);
        showToast(res.message);
        return true;
      }
      if (showQuadPreview) {
        setShowQuadPreview(false);
      }
      if (res.targetSheet) {
        setDesignSheet(res.targetSheet);
      }
      commitActiveProposal(() => res.nextProposal);
      setSelectedEntity(res.nextSelected);
      showToast(res.message);
      return true;
    },
    [
      stage,
      entityClipboard,
      doc,
      activeProposal,
      designSheet,
      selectedEntity,
      showQuadPreview,
      commitDoc,
      commitActiveProposal,
      setActiveTool,
      setSelectedEntity,
      setShowQuadPreview,
      setDesignSheet,
      showToast,
    ]
  );

  const handleCloneSelectedEntity = useCallback((): boolean => {
    const copied = buildClipboardPayload(doc, activeProposal, stage, selectedEntity);
    if (!copied.ok) {
      if (copied.message) showToast(copied.message);
      return false;
    }
    const freshClipboard: EntityClipboardState = { payload: copied.payload, pasteCount: 0 };
    const res = executeClipboardPaste({
      clipboard: freshClipboard,
      doc,
      activeProposal,
      stage,
      designSheet,
      selectedEntity: null,
    });
    if (!res.ok) {
      setEntityClipboard(freshClipboard);
      showToast(res.message);
      return false;
    }
    setEntityClipboard({ payload: copied.payload, pasteCount: res.nextPasteCount });
    setActiveTool('select');
    if (res.domain === 'base') {
      commitDoc(() => res.nextDoc);
      setSelectedEntity(res.nextSelected);
      showToast(res.message.replace('已黏贴', '已克隆'));
      return true;
    }
    if (showQuadPreview) {
      setShowQuadPreview(false);
    }
    if (res.targetSheet) {
      setDesignSheet(res.targetSheet);
    }
    commitActiveProposal(() => res.nextProposal);
    setSelectedEntity(res.nextSelected);
    showToast(res.message.replace('已黏贴', '已克隆'));
    return true;
  }, [
    doc,
    activeProposal,
    stage,
    selectedEntity,
    designSheet,
    showQuadPreview,
    commitDoc,
    commitActiveProposal,
    setActiveTool,
    setSelectedEntity,
    setShowQuadPreview,
    setDesignSheet,
    showToast,
  ]);

  // Global keyboard shortcuts for CAD/BIM editing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const code = e.code;

      if (mod && (key === 'z' || code === 'KeyZ') && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if ((mod && (key === 'z' || code === 'KeyZ') && e.shiftKey) || (mod && (key === 'y' || code === 'KeyY'))) {
        e.preventDefault();
        handleRedo();
        return;
      }

      if ((stage === 'base' || stage === 'design') && mod && !e.shiftKey && !e.altKey) {
        if (key === 'c' || code === 'KeyC') {
          const nativeTextSelection = window.getSelection?.()?.toString();
          if (nativeTextSelection && nativeTextSelection.trim().length > 0) {
            return;
          }
          if (selectedEntity) {
            e.preventDefault();
            handleCopySelectedEntity();
          }
          return;
        }
        if (key === 'v' || code === 'KeyV') {
          if (entityClipboard) {
            e.preventDefault();
            handlePasteEntity();
          }
          return;
        }
        if (key === 'd' || code === 'KeyD') {
          if (selectedEntity) {
            e.preventDefault();
            handleCloneSelectedEntity();
          }
          return;
        }
      }

      if (e.key === 'Escape') {
        setActiveTool('select');
        setSelectedEntity(null);
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEntity) {
          e.preventDefault();
          handleDeleteSelectedEntity();
        }
        return;
      }

      if ((key === 'r' || code === 'KeyR') && !mod && !e.altKey) {
        if (
          activeTool === 'place_furniture' ||
          selectedEntity?.kind === 'furniture' ||
          selectedEntity?.kind === 'hvac_vent'
        ) {
          e.preventDefault();
          handleRotateSelectedFurniture();
        }
        return;
      }

      if ((e.key === '[' || e.key === '【' || code === 'BracketLeft') && !mod && !e.altKey) {
        e.preventDefault();
        setLeftPanelOpen((v) => !v);
        return;
      }

      if ((e.key === ']' || e.key === '】' || code === 'BracketRight') && !mod && !e.altKey) {
        e.preventDefault();
        setRightPanelOpen((v) => !v);
        return;
      }

      if (
        (selectedEntity?.kind === 'furniture' ||
          selectedEntity?.kind === 'mep_point' ||
          selectedEntity?.kind === 'hvac_vent' ||
          selectedEntity?.kind === 'luminaire') &&
        activeProposal &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 50;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const idx = selectedEntity.index;
        if (selectedEntity.kind === 'furniture') {
          commitActiveProposal((p) => {
            const cur = p.furniture_blocks[idx];
            if (!cur) return p;
            return applyFurnitureMoveWithCrossLinks(
              p,
              idx,
              [cur.insert_point[0] + dx, cur.insert_point[1] + dy],
              linkFurnitureMove
            );
          });
        } else if (selectedEntity.kind === 'mep_point') {
          commitActiveProposal((p) => {
            const cur = (p.mep_points || [])[idx];
            if (!cur) return p;
            return applyMepPointMoveWithCrossLinks(p, idx, [
              cur.position[0] + dx,
              cur.position[1] + dy,
            ]);
          });
        } else if (selectedEntity.kind === 'hvac_vent') {
          commitActiveProposal((p) =>
            p.ceiling_plan
              ? {
                  ...p,
                  ceiling_plan: {
                    ...p.ceiling_plan,
                    hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                      i === idx
                        ? { ...v, center: [v.center[0] + dx, v.center[1] + dy], source: 'manual' }
                        : v
                    ),
                  },
                }
              : p
          );
        } else if (selectedEntity.kind === 'luminaire') {
          commitActiveProposal((p) => {
            if (!p.ceiling_plan) return p;
            const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) =>
              i === idx
                ? {
                    ...lt,
                    position: [lt.position[0] + dx, lt.position[1] + dy] as Point2D,
                    end_position: lt.end_position
                      ? ([lt.end_position[0] + dx, lt.end_position[1] + dy] as Point2D)
                      : undefined,
                    source: 'manual' as const,
                  }
                : lt
            );
            return {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                luminaires: nextLuminaires,
                circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
              },
            };
          });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTool,
    activeProposal,
    selectedEntity,
    linkFurnitureMove,
    handleUndo,
    handleRedo,
    handleCopySelectedEntity,
    handlePasteEntity,
    handleCloneSelectedEntity,
    entityClipboard,
    stage,
    handleDeleteSelectedEntity,
    handleRotateSelectedFurniture,
    commitActiveProposal,
  ]);

  const handleGenerateProposals = async () => {
    setIsGeneratingProposals(true);
    setDesignProgress('正在提交 AI 方案规划任务...');
    setDesignError(null);
    try {
      const payload = await runAsyncJob<{ proposals?: DesignProposal[] }>(
        '/api/jobs/generate-proposals',
        {
          document: {
            meta: doc.meta,
            base_structure: doc.base_structure,
            design_proposals: [],
          },
          clientBrief,
        },
        (msg) => setDesignProgress(msg)
      );
      const nextProposals: DesignProposal[] = payload.proposals || [];
      if (nextProposals.length === 0) {
        throw new Error('模型未生成有效方案，请重试');
      }
      const originalsMap: Record<string, DesignProposal> = {};
      for (const p of nextProposals) {
        originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
      }
      setAiOriginalProposals(originalsMap);
      commitDoc((prev) => ({
        ...prev,
        meta: { ...prev.meta, baseline_locked: true },
        design_proposals: nextProposals,
      }));
      setActiveProposalId(nextProposals[0].proposal_id);
      setFinalizedProposalId(null);
      setRenderGallery([]);
      setStage('design');
      setSelectedEntity(null);
      showToast(`已生成 ${nextProposals.length} 套互斥平面方案并通过红线校验`);
    } catch (err) {
      setDesignError(err instanceof Error ? err.message : '方案生成请求失败');
      handleAiError(err);
    } finally {
      setIsGeneratingProposals(false);
      setDesignProgress(null);
    }
  };

  const handleAutoSolveCollisions = () => {
    if (!activeProposal) return;
    const solved = enforceAndSolveProposal(doc.base_structure, activeProposal);
    const enriched = enrichProposalWithConstructionPlans(doc.meta, doc.base_structure, solved, {
      preserveManualMep: true,
    }).proposal;
    commitActiveProposal(() => enriched);
    setFocusPoint(null);
    showToast('已执行毫米级防碰撞求解并同步更新 A-05~A-08 施工深化图');
  };

  // Stage 4 Export Handlers
  const handleDownloadDxf = () => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先上传并解析原始户型图（或绘制墙体），再导出 DXF 图纸');
      return;
    }
    const dxfContent = exportBimToDxf(doc, activeProposal, dxfOptions);
    const blob = new Blob([dxfContent], { type: 'application/dxf;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${doc.meta.project_name || 'floorplan'}_${activeProposal?.proposal_id || 'base'}_施工图.dxf`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${dxfOptions.sheets.length} 张施工级标准 DXF 图纸（支持 AutoCAD / 天正 / SketchUp）`);
  };

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(doc, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = window.document.createElement('a');
    a.href = url;
    a.download = `${doc.meta.project_name || 'floorplan'}_2.5D_BIM.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('2.5D BIM JSON 数据契约已导出');
  };

  const handleDownloadBoqExcel = useCallback(() => {
    if (doc.base_structure.walls.length === 0 || !finalizedProposal) {
      showToast('请先在「2. AI 方案」中设为定案，再导出 Excel 工程算量表');
      return;
    }
    exportBoqToExcel(boqReport);
    showToast(`已导出定案方案「${finalizedProposal.proposal_name}」Excel 预算底表 (.xlsx)`);
  }, [doc.base_structure.walls.length, finalizedProposal, boqReport, showToast]);

  const handleDownloadBoqCsv = useCallback(() => {
    if (doc.base_structure.walls.length === 0 || !finalizedProposal) {
      showToast('请先在「2. AI 方案」中设为定案，再导出 CSV 工程量明细');
      return;
    }
    exportBoqToCsv(boqReport);
    showToast(`已导出定案方案「${finalizedProposal.proposal_name}」工程量明细 CSV`);
  }, [doc.base_structure.walls.length, finalizedProposal, boqReport, showToast]);

  const handleUpdateMeta = useCallback(
    (patch: Partial<BimDocument['meta']>) => {
      setDocNoHistory((prev) => {
        const nextMeta = { ...prev.meta, ...patch };
        const zChanged =
          patch.slab_height_mm !== undefined || patch.floor_buildup_mm !== undefined;
        return {
          ...prev,
          meta: nextMeta,
          design_proposals: zChanged
            ? prev.design_proposals.map((p) =>
                p.ceiling_plan
                  ? enrichProposalWithConstructionPlans(nextMeta, prev.base_structure, p, {
                      preserveManualMep: true,
                      targetSheet: 'ceiling',
                    }).proposal
                  : p
              )
            : prev.design_proposals,
        };
      });
    },
    [setDocNoHistory]
  );

  // Phase 3.3: Tri-Color Audit Panel Pure Reducers (with Undo/Redo via commitDoc)
  const handleFocusAuditIssue = useCallback(
    (pt?: Point2D, entity?: SelectedEntity) => {
      if (stage !== 'design') {
        setStage('design');
      }
      if (pt) setFocusPoint(pt);
      if (entity) {
        setSelectedEntity(entity);
        setRightPanelOpen(true);
      }
    },
    [stage, setStage, setFocusPoint, setSelectedEntity, setRightPanelOpen]
  );

  const handleExecuteAuditQuickFix = useCallback(
    (quickFix: BimQuickFix) => {
      if (!activeProposal) return;
      let summary = '';
      commitDoc((prev) => {
        const res = applyQuickFixToDocument(prev, activeProposal.proposal_id, quickFix);
        summary = res.summary;
        return res.changed ? res.document : prev;
      });
      if (summary) showToast(summary);
    },
    [activeProposal, commitDoc, showToast]
  );

  const handleVerifyAuditMeasurement = useCallback(
    (verifyAction: BimVerifyAction, measuredValue: number) => {
      if (!activeProposal) return;
      let summary = '';
      commitDoc((prev) => {
        const res = applyVerifyActionToDocument(
          prev,
          activeProposal.proposal_id,
          verifyAction,
          measuredValue
        );
        summary = res.summary;
        if (!res.changed) return prev;
        if (
          verifyAction.targetType === 'meta' &&
          (verifyAction.field === 'slab_height_mm' || verifyAction.field === 'floor_buildup_mm')
        ) {
          return {
            ...res.document,
            design_proposals: res.document.design_proposals.map((p) =>
              p.ceiling_plan
                ? enrichProposalWithConstructionPlans(res.document.meta, res.document.base_structure, p, {
                    preserveManualMep: true,
                    targetSheet: 'ceiling',
                  }).proposal
                : p
            ),
          };
        }
        return res.document;
      });
      if (summary) showToast(`${summary}，已即时重算三色体检`);
    },
    [activeProposal, commitDoc, showToast]
  );

  const handleToggleSiteChecklistItem = useCallback(
    (
      allRuleItems: SiteChecklistItem[],
      itemId: string,
      patch: { checked?: boolean; verifiedNote?: string }
    ) => {
      if (!activeProposal) return;
      commitDoc((prev) =>
        applySiteChecklistToggle(prev, activeProposal.proposal_id, allRuleItems, itemId, patch)
      );
    },
    [activeProposal, commitDoc]
  );

  // Phase 1 Step B/C Dual-Image Colored Design Plans + Joint Alignment Parsing
  const getOriginalFloorplanBase64 = useCallback((): { base64: string; mimeType: string } | null => {
    if (rectifiedOverlayUrl) {
      const m = /^data:([^;,]+);base64,(.*)$/i.exec(rectifiedOverlayUrl);
      if (m && m[2]) return { mimeType: m[1], base64: m[2] };
    }
    if (cvResult?.base64Payload) {
      return { base64: cvResult.base64Payload, mimeType: cvResult.mimeType || 'image/jpeg' };
    }
    return null;
  }, [rectifiedOverlayUrl, cvResult]);

  const resolveDesignPlanBase64 = useCallback(
    async (plan: DesignPlanAsset): Promise<{ base64: string; mimeType: string }> => {
      if (plan.imageBase64) {
        return { base64: plan.imageBase64, mimeType: plan.mimeType || 'image/png' };
      }
      const dataMatch = /^data:([^;,]+);base64,(.*)$/i.exec(plan.imageDataUrl);
      if (dataMatch && dataMatch[2]) {
        return { mimeType: dataMatch[1], base64: dataMatch[2] };
      }
      const resp = await fetch(plan.imageDataUrl, { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`读取已保存彩平图失败（HTTP ${resp.status}）`);
      }
      const blob = await resp.blob();
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = () => reject(new Error('读取彩平图数据失败'));
        reader.readAsDataURL(blob);
      });
      return { base64, mimeType: blob.type || plan.mimeType || 'image/png' };
    },
    []
  );

  const openDesignPlanStudio = useCallback((planId?: string) => {
    setDesignPlanStudioInitialId(planId || null);
    setDesignPlanStudioOpen(true);
  }, []);

  const handleGenerateDesignPlans = useCallback(
    async (count: number) => {
      const orig = getOriginalFloorplanBase64();
      if (!orig) {
        showToast('请先上传原始户型图（Step A），再生成 2D 平面设计彩平图');
        return;
      }
      if (isGeneratingDesignPlans) return;
      setIsGeneratingDesignPlans(true);
      setDesignPlanProgress(`正在生成 ${count} 张平面设计彩平图...`);
      try {
        const res = await runAsyncJob<{
          designPlans?: Array<{
            planId: string;
            planName: string;
            directionFocus: string;
            imageBase64: string;
            mimeType: string;
            imageDataUrl: string;
          }>;
        }>(
          '/api/jobs/generate-design-plans',
          {
            originalImageBase64: orig.base64,
            originalMimeType: orig.mimeType,
            document: doc,
            clientBrief,
            count,
          },
          (msg) => setDesignPlanProgress(msg)
        );
        const rawPlans = res.designPlans || [];
        if (rawPlans.length === 0) {
          throw new Error('未生成有效彩平图，请重试');
        }
        const batchId = `batch_${Date.now().toString(36)}`;
        const now = Date.now();
        let nextAssets: DesignPlanAsset[] = rawPlans.map((p, idx) => ({
          id: `dplan_${now.toString(36)}_${idx}`,
          planId: p.planId,
          planName: p.planName,
          directionFocus: p.directionFocus,
          mimeType: p.mimeType || 'image/png',
          imageBase64: p.imageBase64,
          imageDataUrl: p.imageDataUrl,
          proposalId: null,
          batchId,
          createdAt: now + idx,
          persisted: false,
        }));

        let savedToCloud = false;
        if (authUserRef.current) {
          try {
            const targetProjectId = await ensureActiveProjectId(docRef.current);
            if (targetProjectId) {
              const saveRes = await fetch(
                `/api/projects/${encodeURIComponent(targetProjectId)}/design-plans`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    replaceUnlinkedDrafts: true,
                    plans: nextAssets.map((a) => ({
                      planId: a.planId,
                      planName: a.planName,
                      directionFocus: a.directionFocus,
                      imageDataUrl: a.imageDataUrl,
                      batchId: a.batchId,
                      createdAt: a.createdAt,
                    })),
                  }),
                }
              );
              if (saveRes.ok) {
                const saveData = (await saveRes.json()) as {
                  designPlans?: DesignPlanAsset[];
                  storageUsedBytes?: number;
                  storageQuotaBytes?: number;
                };
                if (Array.isArray(saveData.designPlans) && saveData.designPlans.length > 0) {
                  nextAssets = saveData.designPlans;
                  savedToCloud = true;
                }
                if (typeof saveData.storageUsedBytes === 'number') {
                  setStorageUsedBytes(saveData.storageUsedBytes);
                }
                if (typeof saveData.storageQuotaBytes === 'number') {
                  setStorageQuotaBytes(saveData.storageQuotaBytes);
                }
              }
            }
          } catch {
            // Keep generated assets in session state if cloud persistence fails
          }
        }

        if (savedToCloud) {
          setDesignPlanCandidates(nextAssets);
        } else {
          setDesignPlanCandidates((prev) => [
            ...nextAssets,
            ...prev.filter((p) => Boolean(p.proposalId)),
          ]);
        }

        const focusAsset =
          nextAssets.find((p) => p.batchId === batchId) || nextAssets[0] || null;
        setDesignPlanStudioInitialId(focusAsset?.id || null);
        setDesignPlanStudioOpen(true);
        showToast(
          savedToCloud
            ? `已生成并保存 ${rawPlans.length} 张 2D 彩平图，已自动打开高清对比台`
            : `已生成 ${rawPlans.length} 张 2D 彩平图，已打开高清对比台（登录后可自动云端保存）`
        );
      } catch (err) {
        handleAiError(err);
        showToast(err instanceof Error ? err.message : '彩平图生成失败');
      } finally {
        setIsGeneratingDesignPlans(false);
        setDesignPlanProgress(null);
      }
    },
    [
      getOriginalFloorplanBase64,
      isGeneratingDesignPlans,
      doc,
      clientBrief,
      ensureActiveProjectId,
      showToast,
      handleAiError,
    ]
  );

  const handleJointParseDesignPlan = useCallback(
    async (plan: DesignPlanAsset) => {
      const orig = getOriginalFloorplanBase64();
      if (!orig || doc.base_structure.walls.length === 0) {
        showToast('双图联解析需要先完成原始户型骨架识别');
        return;
      }
      if (jointParsingPlanId) return;
      setJointParsingPlanId(plan.id);
      try {
        const planPayload = await resolveDesignPlanBase64(plan);
        const res = await runAsyncJob<{ proposal?: DesignProposal }>(
          '/api/jobs/joint-parse-proposal',
          {
            originalImageBase64: orig.base64,
            originalMimeType: orig.mimeType,
            designPlanImageBase64: planPayload.base64,
            designPlanMimeType: planPayload.mimeType,
            designPlanImageUrl: plan.persisted ? plan.imageDataUrl : undefined,
            document: doc,
            proposalId: `prop_joint_${Date.now().toString(36)}`,
            proposalName: `${plan.planName}（双图联解析）`,
            clientBrief,
          },
          (msg) => showToast(msg)
        );
        if (!res.proposal) {
          throw new Error('双图联解析未返回有效 BIM 方案');
        }
        const enriched = enrichProposalWithConstructionPlans(
          doc.meta,
          doc.base_structure,
          res.proposal,
          { preserveManualMep: false }
        ).proposal;

        commitDoc((prev) => ({
          ...prev,
          meta: { ...prev.meta, baseline_locked: true },
          design_proposals: [enriched, ...prev.design_proposals],
        }));

        // Lock this design plan to the parsed proposal so future draft regeneration preserves it
        setDesignPlanCandidates((prev) =>
          prev.map((item) =>
            item.id === plan.id ? { ...item, proposalId: enriched.proposal_id } : item
          )
        );
        if (activeProjectId && plan.persisted) {
          void fetch(
            `/api/projects/${encodeURIComponent(activeProjectId)}/design-plans/${encodeURIComponent(plan.id)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ proposalId: enriched.proposal_id }),
            }
          ).catch(() => {});
        }

        setActiveProposalId(enriched.proposal_id);
        setFinalizedProposalId(enriched.proposal_id);
        setCanvasDesignPlanId(plan.id);
        setDesignPlanStudioOpen(false);
        setStage('design');
        setLeftDrawerTab('audit');
        setLeftPanelOpen(true);
        showToast(`「${enriched.proposal_name}」双图联解析完成，彩平图已锁定并关联至画布底图`);
      } catch (err) {
        handleAiError(err);
        showToast(err instanceof Error ? err.message : '双图联解析失败');
      } finally {
        setJointParsingPlanId(null);
      }
    },
    [
      getOriginalFloorplanBase64,
      resolveDesignPlanBase64,
      doc,
      jointParsingPlanId,
      clientBrief,
      commitDoc,
      activeProjectId,
      setActiveProposalId,
      setFinalizedProposalId,
      setStage,
      setLeftDrawerTab,
      setLeftPanelOpen,
      showToast,
      handleAiError,
    ]
  );

  const handleDeleteDesignPlan = useCallback(
    async (plan: DesignPlanAsset) => {
      if (activeProjectId && plan.persisted) {
        try {
          const res = await fetch(
            `/api/projects/${encodeURIComponent(activeProjectId)}/design-plans/${encodeURIComponent(plan.id)}`,
            { method: 'DELETE' }
          );
          if (res.ok) {
            const data = (await res.json()) as {
              storageUsedBytes?: number;
              storageQuotaBytes?: number;
            };
            if (typeof data.storageUsedBytes === 'number') {
              setStorageUsedBytes(data.storageUsedBytes);
            }
            if (typeof data.storageQuotaBytes === 'number') {
              setStorageQuotaBytes(data.storageQuotaBytes);
            }
          }
        } catch {
          showToast('删除云端彩平图失败，请稍后重试');
          return;
        }
      }
      setDesignPlanCandidates((prev) => prev.filter((item) => item.id !== plan.id));
      setCanvasDesignPlanId((curr) => (curr === plan.id ? null : curr));
      showToast(`已删除「${plan.planName}」`);
    },
    [activeProjectId, showToast]
  );

  const navItems: { id: WorkflowStage; label: string }[] = [
    { id: 'base', label: '1. 户型底图' },
    { id: 'design', label: '2. AI 方案' },
    { id: 'boq', label: '3. 工程算量' },
    { id: 'model3d', label: '4. 3D 白模' },
    { id: 'render', label: '5. 装修效果图' },
  ];

  const handleToggleDxfSheet = (sheetId: ExportSheetId) => {
    setDxfOptions((prev) => {
      const exists = prev.sheets.includes(sheetId);
      if (exists && prev.sheets.length <= 1) return prev;
      return {
        ...prev,
        sheets: exists ? prev.sheets.filter((s) => s !== sheetId) : [...prev.sheets, sheetId],
      };
    });
  };

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col"
      style={{ backgroundColor: 'var(--surface-paper)', color: 'var(--ink-primary)' }}
    >
      {/* Architectural Studio 48px Top Bar: Brand + Dual Mode Switch + Workflow + Export */}
      <header
        className="h-12 shrink-0 border-b px-4 flex items-center justify-between gap-4 z-30"
        style={{
          backgroundColor: 'var(--surface-card)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {/* Zone 1: Brand & Minimal Status + Dual Mode Toggle Pill */}
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <div
            className="font-display text-sm font-bold tracking-tight whitespace-nowrap"
            style={{ color: 'var(--ink-primary)' }}
          >
            图构 CAD
          </div>
          {doc.base_structure.walls.length > 0 && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px" style={{ backgroundColor: 'var(--border-hairline)' }} />
              <span
                className="hidden sm:inline-flex items-center text-[11px] font-mono tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {doc.meta.usable_area_m2 > 0
                  ? `${doc.meta.usable_area_m2.toFixed(1)} m²`
                  : `${doc.base_structure.walls.length} 墙`}
              </span>
            </>
          )}
        </div>

        {/* Zone 2: 5-Stage Professional CAD Deepening Workflow Switcher */}
        <nav className="flex items-center gap-5 text-xs font-medium">
            {navItems.map((item) => {
              const active = stage === item.id;
              const locked = isDownstreamStage(item.id) && !finalizedProposal;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={locked}
                  title={locked ? '请先在「2. AI 方案」中设为定案' : undefined}
                  onClick={() => handleStageChange(item.id)}
                  className={`h-12 border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1 ${
                    locked
                      ? 'border-transparent text-slate-300 cursor-not-allowed'
                      : active
                        ? 'font-semibold cursor-pointer'
                        : 'border-transparent hover:opacity-100 opacity-75 cursor-pointer'
                  }`}
                  style={{
                    borderBottomColor: active && !locked ? 'var(--card-blue)' : 'transparent',
                    color: locked
                      ? undefined
                      : active
                        ? 'var(--card-blue)'
                        : 'var(--ink-secondary)',
                  }}
                >
                  {locked && <Lock className="w-3 h-3 shrink-0" />}
                  {item.label}
                </button>
              );
            })}
            {(designPlanCandidates.length > 0 || Boolean(rectifiedOverlayUrl || cvResult?.base64Payload)) && (
              <button
                type="button"
                disabled={isGeneratingDesignPlans}
                onClick={() => {
                  if (designPlanCandidates.length > 0) {
                    openDesignPlanStudio();
                  } else {
                    void handleGenerateDesignPlans(2);
                  }
                }}
                title={
                  designPlanCandidates.length > 0
                    ? '打开 2D 平面设计彩平图库与高清对比台'
                    : '基于原始户型图生成 2D 平面设计彩平图'
                }
                className="h-7 px-2.5 rounded-sm border text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor:
                    designPlanCandidates.length > 0 ? 'var(--card-blue-bg)' : 'var(--surface-card)',
                  borderColor:
                    designPlanCandidates.length > 0 ? 'var(--card-blue)' : 'var(--border-hairline)',
                  color: 'var(--card-blue)',
                }}
              >
                {isGeneratingDesignPlans ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : designPlanCandidates.length > 0 ? (
                  <ImageIcon className="w-3.5 h-3.5" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" />
                )}
                {isGeneratingDesignPlans
                  ? designPlanProgress || '彩平出图中...'
                  : designPlanCandidates.length > 0
                    ? `2D 彩平图 (${designPlanCandidates.length})`
                    : '生成 2D 彩平图'}
              </button>
            )}
          </nav>

        {/* Zone 3: Cloud Account + Model Config + Theme Toggle + Export Split Action */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {authUser ? (
            <>
              <div className="inline-flex items-center rounded-md border border-slate-200/90 bg-slate-50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setProjectsModalOpen(true)}
                  title="查看与切换云端项目"
                  className="h-7 px-2 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer max-w-[168px]"
                >
                  <FolderKanban className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="truncate hidden md:inline">
                    {projects.find((p) => p.id === activeProjectId)?.name || '我的项目'}
                  </span>
                  {activeProjectId && (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-mono shrink-0 ${
                        cloudSyncStatus === 'saving'
                          ? 'text-amber-600'
                          : cloudSyncStatus === 'error'
                            ? 'text-rose-600'
                            : 'text-emerald-600'
                      }`}
                      title={
                        cloudSyncStatus === 'saving'
                          ? '云端同步中'
                          : cloudSyncStatus === 'error'
                            ? '云端同步失败'
                            : '已归档至云端'
                      }
                    >
                      {cloudSyncStatus === 'saving' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : cloudSyncStatus === 'error' ? (
                        <CloudOff className="w-3 h-3" />
                      ) : (
                        <CloudCheck className="w-3 h-3" />
                      )}
                    </span>
                  )}
                </button>
                {doc.base_structure.walls.length > 0 && (
                  <button
                    type="button"
                    disabled={cloudSyncStatus === 'saving'}
                    onClick={() => void flushCloudSave()}
                    title={cloudSyncStatus === 'error' ? '重试云端保存' : '立即同步当前工程至云端'}
                    className="h-7 px-1.5 border-l border-slate-200/90 hover:bg-slate-100 text-slate-500 hover:text-blue-600 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45"
                  >
                    <Save className="w-3 h-3" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  setModelHighlightSlot(null);
                  setModelReasonHint(null);
                  setModelModalOpen(true);
                }}
                title="配置 AI 模型与 API Key"
                className="relative h-7 px-2 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="hidden sm:inline">模型设置</span>
                {modelConfig && !modelConfig.hasAnyConfiguredKey && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                    title="尚未配置个人 API Key"
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleLogout()}
                title={`当前账号：${authUser.email}（点击退出登录）`}
                className="h-7 px-2 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-600 text-[11px] flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span className="hidden lg:inline max-w-[72px] truncate">{authUser.name}</span>
                <LogOut className="w-3 h-3 shrink-0" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAuthReasonHint(null);
                setAuthModalOpen(true);
              }}
              className="h-7 px-2.5 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5 text-blue-600" />
              登录 / 注册
            </button>
          )}

          <button
            type="button"
            onClick={() => setAppTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            aria-label={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            className="h-7 w-7 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer"
          >
            {appTheme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <div ref={exportMenuRef} className="relative flex items-center">
            {stage === 'boq' ? (
              <button
                type="button"
                onClick={handleDownloadBoqExcel}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                导出 Excel
              </button>
            ) : stage === 'model3d' ? (
              <button
                type="button"
                onClick={() => {
                  if (!model3dExportersRef.current) {
                    showToast('请先载入户型模型后再导出 GLB');
                    return;
                  }
                  void model3dExportersRef.current.exportGlb();
                }}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Box className="w-3.5 h-3.5" />
                导出 GLB
              </button>
            ) : stage === 'render' ? (
              <button
                type="button"
                onClick={() => {
                  if (!renderExportersRef.current) {
                    showToast('请先在「2. AI 方案」中选定定案方案并生成效果图');
                    return;
                  }
                  renderExportersRef.current.downloadActivePng();
                }}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                下载效果图 PNG
              </button>
            ) : (
              <button
                type="button"
                onClick={handleDownloadDxf}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                导出 DXF
              </button>
            )}
            <button
              type="button"
              onClick={() => setExportMenuOpen((v) => !v)}
              title="导出选项与数据契约"
              aria-label="展开导出选项"
              className="h-7 px-1.5 text-white bg-blue-600 hover:bg-blue-700 border-l border-blue-500/70 rounded-r-md transition-colors flex items-center justify-center cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {exportMenuOpen && (
              <div className="absolute right-0 top-9 z-40 w-64 bg-white rounded-lg border border-slate-200/90 shadow-lg p-3 space-y-3">
                {stage !== 'boq' && stage !== 'model3d' && stage !== 'render' && (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                        <span>DXF 出图范围</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {dxfOptions.sheets.length}/{EXPORT_SHEET_META.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {EXPORT_SHEET_META.map((s) => {
                          const selected = dxfOptions.sheets.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => handleToggleDxfSheet(s.id)}
                              title={`${s.code} ${s.label}`}
                              className={`h-6 px-1 rounded text-[10px] font-mono font-medium border transition-colors cursor-pointer flex items-center justify-center gap-0.5 ${
                                selected
                                  ? 'bg-blue-50 border-blue-300 text-blue-700'
                                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                              }`}
                            >
                              {selected && <Check className="w-2.5 h-2.5 shrink-0" />}
                              {s.code}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1 pt-2 border-t border-slate-100 text-xs text-slate-700">
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含尺寸标注</span>
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeDimensions}
                          onChange={(e) =>
                            setDxfOptions((prev) => ({
                              ...prev,
                              includeDimensions: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含房间标签</span>
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeRoomTags}
                          onChange={(e) =>
                            setDxfOptions((prev) => ({
                              ...prev,
                              includeRoomTags: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含图签图框</span>
                        <input
                          type="checkbox"
                          checked={dxfOptions.includeTitleBlocks}
                          onChange={(e) =>
                            setDxfOptions((prev) => ({
                              ...prev,
                              includeTitleBlocks: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                    </div>
                  </>
                )}

                <div className={`space-y-1 ${stage !== 'boq' && stage !== 'model3d' && stage !== 'render' ? 'pt-2 border-t border-slate-100' : ''}`}>
                  {stage === 'render' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!renderExportersRef.current) {
                            showToast('请先选定定案方案并生成效果图');
                            return;
                          }
                          renderExportersRef.current.downloadActivePng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-blue-600" />
                        下载当前效果图 (.png)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!renderExportersRef.current) {
                            showToast('请先选定定案方案');
                            return;
                          }
                          renderExportersRef.current.downloadClayPng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-slate-500" />
                        保存当前视角白模底图 (.png)
                      </button>
                    </>
                  )}
                  {stage === 'model3d' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          model3dExportersRef.current.exportObj();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Box className="w-3.5 h-3.5 text-slate-500" />
                        导出 OBJ 模型 (.obj)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          model3dExportersRef.current.exportSketchUpDae();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-blue-600" />
                        导出 SketchUp 模型 (.dae)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          model3dExportersRef.current.exportSketchUpRuby();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5 text-slate-500" />
                        下载 SketchUp 图层脚本 (.rb)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          if (!model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          model3dExportersRef.current.capturePng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-slate-500" />
                        保存当前视角白模 PNG
                      </button>
                    </>
                  )}
                  {stage === 'boq' && (
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        handleDownloadBoqCsv();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-slate-500" />
                      导出工程量 CSV
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleDownloadJson();
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5 text-slate-500" />
                    导出 BIM JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      setCodeModalOpen(true);
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <Code2 className="w-3.5 h-3.5 text-slate-500" />
                    数据与 Python 脚本
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Canvas-First Main Workspace */}
      <div className="relative flex-1 flex min-h-0 overflow-hidden">
        {stage === 'render' ? (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-[#F3EFE7] text-xs text-[#57524A]">
                正在初始化客户装修效果图画廊...
              </div>
            }
          >
            <RenderWorkspace
              document={doc}
              finalizedProposal={finalizedProposal}
              wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
              gallery={renderGallery}
              styleId={renderStyleId}
              onStyleIdChange={setRenderStyleId}
              activeProjectName={
                projects.find((p) => p.id === activeProjectId)?.name ||
                doc.meta.project_name ||
                '未命名户型工程'
              }
              isCloudAuthenticated={Boolean(authUser)}
              renderSyncStates={renderSyncStates}
              onAddRender={handleAddRender}
              onRetryRenderSync={handleRetryRenderSync}
              onDeleteRender={handleDeleteRender}
              onOpenProjectsModal={() => setProjectsModalOpen(true)}
              onGoToDesignStage={() => handleStageChange('design')}
              onGoToModel3dStage={() => handleStageChange('model3d')}
              onRegisterExporters={handleRegisterRenderExporters}
              onNotify={showToast}
              runRenderJob={async (payload, onProgress) => {
                try {
                  let enrichedPayload = payload;
                  if (
                    authUserRef.current &&
                    payload.editMode !== 'inpaint' &&
                    payload.persistMeta
                  ) {
                    const targetProjectId = await ensureActiveProjectId(docRef.current);
                    if (targetProjectId) {
                      enrichedPayload = {
                        ...payload,
                        persistTarget: {
                          ...payload.persistMeta,
                          projectId: targetProjectId,
                        },
                      };
                    }
                  }
                  return await runAsyncJob<{
                    imageBase64: string;
                    mimeType: string;
                    modelNotes?: string;
                    savedRender?: GeneratedRenderItem;
                    persistError?: string;
                    storageUsedBytes?: number;
                    storageQuotaBytes?: number;
                  }>('/api/jobs/generate-render', enrichedPayload, onProgress);
                } catch (err) {
                  handleAiError(err);
                  throw err;
                }
              }}
            />
          </Suspense>
        ) : stage === 'model3d' ? (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-[#EEF1F5] text-xs text-slate-500">
                正在初始化 3D BIM 白模引擎...
              </div>
            }
          >
            <Model3dWorkspace
              document={doc}
              finalizedProposal={finalizedProposal}
              wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
              onUpdateMeta={handleUpdateMeta}
              onUpdateOpening={handleUpdateOpening}
              onUpdateNewOpening={handleUpdateNewOpening}
              onUpdateBeam={handleUpdateBeam}
              onUpdateMepPoint={handleUpdateMepPoint}
              onGoToBaseStage={() => handleStageChange('base')}
              onGoToDesignStage={() => handleStageChange('design')}
              onGoToRenderStage={() => handleStageChange('render')}
              onLoadSample88={DEV_FIXTURES_ENABLED ? () => handleLoadSample88(true) : undefined}
              onRegisterExporters={handleRegisterModel3dExporters}
              onNotify={showToast}
            />
          </Suspense>
        ) : stage === 'boq' ? (
          <>
            <LeftSidebar
              stage={stage}
              isOpen={leftPanelOpen}
              onToggleOpen={setLeftPanelOpen}
              activeTab={leftDrawerTab}
              onSelectTab={setLeftDrawerTab}
              document={doc}
              activeProposalId={activeProposal?.proposal_id || null}
              finalizedProposalId={validFinalizedProposalId}
              onSelectProposal={handleSelectProposal}
              onToggleFinalizeProposal={handleToggleFinalizeProposal}
              visibleLayers={visibleLayers}
              onToggleLayer={handleToggleLayer}
              activeTool={activeTool}
              onSelectTool={setActiveTool}
              onToggleBaselineLock={handleToggleBaselineLock}
              cvResult={cvResult}
              targetWidthMm={targetWidthMm}
              onTargetWidthChange={setTargetWidthMm}
              isParsing={isParsing}
              parseProgress={parseProgress}
              parseError={parseError}
              rectificationStats={rectificationStats}
              onUploadFile={handleUploadFile}
              onRunHybridParse={handleRunHybridParse}
              onLoadSample88={DEV_FIXTURES_ENABLED ? handleLoadSample88 : undefined}
              onImportBimJson={DEV_FIXTURES_ENABLED ? handleImportBimJson : undefined}
              onResetWorkspace={DEV_FIXTURES_ENABLED ? handleResetWorkspace : undefined}
              clientBrief={clientBrief}
              onClientBriefChange={setClientBrief}
              isGeneratingProposals={isGeneratingProposals}
              designProgress={designProgress}
              designError={designError}
              onGenerateProposals={handleGenerateProposals}
              complianceReport={complianceReport}
              onAutoSolveCollisions={handleAutoSolveCollisions}
              onFocusPoint={(pt) => {
                setFocusPoint(pt);
                setStage('design');
              }}
              onFocusIssue={handleFocusAuditIssue}
              onExecuteQuickFix={handleExecuteAuditQuickFix}
              onVerifyMeasurement={handleVerifyAuditMeasurement}
              onToggleChecklistItem={handleToggleSiteChecklistItem}
              showRenovationOverlay={showRenovationOverlay}
              onToggleRenovationOverlay={setShowRenovationOverlay}
              showMepOverlay={showMepOverlay}
              onToggleMepOverlay={setShowMepOverlay}
              pendingFurnitureBlock={pendingFurnitureBlock}
              onSelectPendingFurnitureBlock={(blockName) => {
                setPendingFurnitureBlock(blockName);
                setPendingFurnitureRotation(0);
              }}
              pendingMepKind={pendingMepKind}
              onSelectPendingMepKind={setPendingMepKind}
              designSheet={designSheet}
              pendingHvacKind={pendingHvacKind}
              onSelectPendingHvacKind={setPendingHvacKind}
              pendingLuminaireKind={pendingLuminaireKind}
              onSelectPendingLuminaireKind={setPendingLuminaireKind}
              onAutoGenerateMepPoints={handleSyncConstructionPlans}
              isConstructionStale={isConstructionStale}
              linkFurnitureMove={linkFurnitureMove}
              onToggleLinkFurnitureMove={setLinkFurnitureMove}
              crossClashes={crossClashes}
              onFocusClash={handleFocusClash}
              onGoToBaselineStage={() => handleStageChange('base')}
              newDoorType={newDoorType}
              onNewDoorTypeChange={setNewDoorType}
              pendingOpeningType={pendingOpeningType}
              onPendingOpeningTypeChange={setPendingOpeningType}
              canUndo={canUndo}
              canRedo={canRedo}
              canResetProposal={canResetProposal}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onResetProposal={handleResetProposal}
              boqSettings={effectiveBoqSettings}
              onUpdateBoqSettings={handleUpdateBoqSettings}
              boqCustomPriceCount={Object.keys(boqUnitPriceOverrides).length}
              onResetBoqPrices={handleResetBoqPrices}
              onGoToDesignStage={() => handleStageChange('design')}
              dxfOptions={dxfOptions}
              onDxfOptionsChange={setDxfOptions}
              showQuadPreview={showQuadPreview}
              onToggleQuadPreview={setShowQuadPreview}
              onDownloadDxf={handleDownloadDxf}
              onDownloadJson={handleDownloadJson}
              onOpenCodeModal={() => setCodeModalOpen(true)}
            />
            <BoqWorkspace
              hasFloorplan={doc.base_structure.walls.length > 0}
              hasFinalizedProposal={Boolean(finalizedProposal)}
              report={boqReport}
              unitPriceOverrides={boqUnitPriceOverrides}
              isConstructionStale={isConstructionStale}
              hasDeepConstructionPlans={Boolean(
                finalizedProposal?.paving_plan && finalizedProposal?.ceiling_plan
              )}
              paramsOpen={leftPanelOpen}
              onToggleParams={() => setLeftPanelOpen((v) => !v)}
              onUpdateUnitPrice={handleUpdateBoqUnitPrice}
              onSyncConstructionPlans={() => handleSyncConstructionPlans(true, 'all')}
              onDownloadCsv={handleDownloadBoqCsv}
              onGoToBaseStage={() => handleStageChange('base')}
              onGoToDesignStage={() => handleStageChange('design')}
              onLoadSample88={DEV_FIXTURES_ENABLED ? () => handleLoadSample88(true) : undefined}
            />
          </>
        ) : (
          <>
            <CadCanvas
              document={doc}
              activeProposal={activeProposal}
              sheetMode={sheetMode}
              designSheet={stage === 'design' ? designSheet : undefined}
              onSelectDesignSheet={stage === 'design' ? handleSelectDesignSheet : undefined}
              previewSheets={dxfOptions.sheets}
              visibleLayers={visibleLayers}
              selectedEntity={selectedEntity}
              onSelectEntity={handleCanvasSelectEntity}
              activeTool={activeTool}
              isBaselineLocked={Boolean(doc.meta.baseline_locked)}
              showRenovationOverlay={showRenovationOverlay}
              showMepOverlay={showMepOverlay}
              pendingFurnitureBlock={pendingFurnitureBlock}
              pendingFurnitureRotation={pendingFurnitureRotation}
              pendingMepKind={pendingMepKind}
              pendingHvacKind={pendingHvacKind}
              pendingLuminaireKind={pendingLuminaireKind}
              pendingOpeningType={pendingOpeningType}
              newDoorType={newDoorType}
              onToggleWallLoadBearing={handleToggleWallLoadBearing}
              onUpdateWallEndpoint={handleUpdateWallEndpoint}
              onTranslateWall={handleTranslateWall}
              onAddWall={handleAddWall}
              onAddBaseOpening={handleAddBaseOpening}
              onUpdateOpeningDrag={handleUpdateOpeningDrag}
              onAddBeam={handleAddBeam}
              onUpdateBeamEndpoint={handleUpdateBeamEndpoint}
              onAddMepNode={handleAddMepNode}
              onMoveMepNode={handleMoveMepNode}
              onAddRoom={handleAddRoom}
              onUpdateRoomPolygon={handleUpdateRoomPolygon}
              onApplyScaleCalibration={handleApplyScaleCalibration}
              onSelectTool={setActiveTool}
              onMoveFurniture={handleMoveFurniture}
              onToggleDemolishWall={handleToggleDemolishWall}
              onAddNewWall={handleAddNewWall}
              onUpdateNewWallEndpoint={handleUpdateNewWallEndpoint}
              onPlaceFurnitureAt={handlePlaceFurnitureAt}
              onAddDoorOnWall={handleAddDoorOnWall}
              onAddMepPointAt={handleAddMepPointAt}
              onMoveMepPoint={handleMoveMepPoint}
              onDuplicateSelectedMepPoint={handleDuplicateSelectedMepPoint}
              onAddHvacVentAt={handleAddHvacVentAt}
              onMoveHvacVent={handleMoveHvacVent}
              onDuplicateSelectedHvacVent={handleDuplicateSelectedHvacVent}
              onAddLuminaireAt={handleAddLuminaireAt}
              onMoveLuminaire={handleMoveLuminaire}
              onDuplicateSelectedLuminaire={handleDuplicateSelectedLuminaire}
              onMoveLightingSwitch={handleMoveLightingSwitch}
              onMovePavingStartPoint={handleMovePavingStartPoint}
              onBeginDragHistory={handleBeginDragHistory}
              onRotateSelectedFurniture={handleRotateSelectedFurniture}
              onDuplicateSelectedFurniture={handleDuplicateSelectedFurniture}
              onFlipSelectedOpening={handleFlipSelectedOpening}
              onDeleteSelectedEntity={handleDeleteSelectedEntity}
              canCopySelected={canCopySelected}
              clipboardSummary={clipboardSummary}
              onCopySelectedEntity={handleCopySelectedEntity}
              onPasteEntity={handlePasteEntity}
              onCloneSelectedEntity={handleCloneSelectedEntity}
              canUndo={canUndo}
              canRedo={canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              overlayBitmapUrl={rectifiedOverlayUrl || cvResult?.previewDataUrl || null}
              designPlanUnderlayUrl={
                designPlanCandidates.find((p) => p.id === canvasDesignPlanId)?.imageDataUrl ||
                activeProposal?.design_plan_image_url ||
                null
              }
              designPlanUnderlayLabel={
                designPlanCandidates.find((p) => p.id === canvasDesignPlanId)?.planName ||
                (activeProposal?.design_plan_image_url ? activeProposal.proposal_name : null)
              }
              focusPoint={focusPoint}
              leftPanelOpen={leftPanelOpen}
              rightPanelOpen={rightPanelOpen}
              darkCanvas={appTheme === 'dark'}
              onToggleLeftPanel={() => setLeftPanelOpen((v) => !v)}
              onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
              isConstructionStale={isConstructionStale}
              onSyncConstructionPlans={(preserve) => handleSyncConstructionPlans(preserve, 'all')}
              clashCountBySheet={clashCountBySheet}
              onGoToBaselineStage={() => handleStageChange('base')}
              ruleIssues={complianceReport?.issues}
            />

            <LeftSidebar
              stage={stage}
              isOpen={leftPanelOpen}
              onToggleOpen={setLeftPanelOpen}
              activeTab={leftDrawerTab}
              onSelectTab={setLeftDrawerTab}
              document={doc}
              activeProposalId={activeProposal?.proposal_id || null}
              finalizedProposalId={validFinalizedProposalId}
              onSelectProposal={handleSelectProposal}
              onToggleFinalizeProposal={handleToggleFinalizeProposal}
              visibleLayers={visibleLayers}
              onToggleLayer={handleToggleLayer}
              activeTool={activeTool}
              onSelectTool={setActiveTool}
              onToggleBaselineLock={handleToggleBaselineLock}
              cvResult={cvResult}
              targetWidthMm={targetWidthMm}
              onTargetWidthChange={setTargetWidthMm}
              isParsing={isParsing}
              parseProgress={parseProgress}
              parseError={parseError}
              rectificationStats={rectificationStats}
              onUploadFile={handleUploadFile}
              onRunHybridParse={handleRunHybridParse}
              onLoadSample88={DEV_FIXTURES_ENABLED ? handleLoadSample88 : undefined}
              onImportBimJson={DEV_FIXTURES_ENABLED ? handleImportBimJson : undefined}
              onResetWorkspace={DEV_FIXTURES_ENABLED ? handleResetWorkspace : undefined}
              clientBrief={clientBrief}
              onClientBriefChange={setClientBrief}
              isGeneratingProposals={isGeneratingProposals}
              designProgress={designProgress}
              designError={designError}
              onGenerateProposals={handleGenerateProposals}
              complianceReport={complianceReport}
              onAutoSolveCollisions={handleAutoSolveCollisions}
              onFocusPoint={(pt) => {
                setFocusPoint(pt);
                setStage('design');
              }}
              onFocusIssue={handleFocusAuditIssue}
              onExecuteQuickFix={handleExecuteAuditQuickFix}
              onVerifyMeasurement={handleVerifyAuditMeasurement}
              onToggleChecklistItem={handleToggleSiteChecklistItem}
              showRenovationOverlay={showRenovationOverlay}
              onToggleRenovationOverlay={setShowRenovationOverlay}
              showMepOverlay={showMepOverlay}
              onToggleMepOverlay={setShowMepOverlay}
              pendingFurnitureBlock={pendingFurnitureBlock}
              onSelectPendingFurnitureBlock={(blockName) => {
                setPendingFurnitureBlock(blockName);
                setPendingFurnitureRotation(0);
              }}
              pendingMepKind={pendingMepKind}
              onSelectPendingMepKind={setPendingMepKind}
              designSheet={designSheet}
              pendingHvacKind={pendingHvacKind}
              onSelectPendingHvacKind={setPendingHvacKind}
              pendingLuminaireKind={pendingLuminaireKind}
              onSelectPendingLuminaireKind={setPendingLuminaireKind}
              onAutoGenerateMepPoints={handleSyncConstructionPlans}
              isConstructionStale={isConstructionStale}
              linkFurnitureMove={linkFurnitureMove}
              onToggleLinkFurnitureMove={setLinkFurnitureMove}
              crossClashes={crossClashes}
              onFocusClash={handleFocusClash}
              onGoToBaselineStage={() => handleStageChange('base')}
              newDoorType={newDoorType}
              onNewDoorTypeChange={setNewDoorType}
              pendingOpeningType={pendingOpeningType}
              onPendingOpeningTypeChange={setPendingOpeningType}
              canUndo={canUndo}
              canRedo={canRedo}
              canResetProposal={canResetProposal}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onResetProposal={handleResetProposal}
              boqSettings={effectiveBoqSettings}
              onUpdateBoqSettings={handleUpdateBoqSettings}
              boqCustomPriceCount={Object.keys(boqUnitPriceOverrides).length}
              onResetBoqPrices={handleResetBoqPrices}
              onGoToDesignStage={() => handleStageChange('design')}
              dxfOptions={dxfOptions}
              onDxfOptionsChange={setDxfOptions}
              showQuadPreview={showQuadPreview}
              onToggleQuadPreview={setShowQuadPreview}
              onDownloadDxf={handleDownloadDxf}
              onDownloadJson={handleDownloadJson}
              onOpenCodeModal={() => setCodeModalOpen(true)}
            />

            <RightInspector
              isOpen={rightPanelOpen}
              onClose={() => setRightPanelOpen(false)}
              darkCanvas={appTheme === 'dark'}
              document={doc}
              activeProposal={activeProposal}
              selectedEntity={selectedEntity}
              isBaselineLocked={Boolean(doc.meta.baseline_locked) || stage !== 'base'}
              onUpdateWall={handleUpdateWall}
              onDeleteWall={handleDeleteWall}
              onUpdateNewWall={handleUpdateNewWall}
              onDeleteNewWall={handleDeleteNewWall}
              onUpdateNewOpening={handleUpdateNewOpening}
              onDeleteNewOpening={handleDeleteNewOpening}
              onUpdateOpening={handleUpdateOpening}
              onDeleteOpening={handleDeleteOpening}
              onUpdateBeam={handleUpdateBeam}
              onDeleteBeam={handleDeleteBeam}
              onUpdateMep={handleUpdateMep}
              onDeleteMep={handleDeleteMep}
              onUpdateRoom={handleUpdateRoom}
              onDeleteRoom={handleDeleteRoom}
              onUpdateFurniture={handleUpdateFurniture}
              onDeleteFurniture={handleDeleteFurniture}
              onUpdateMepPoint={handleUpdateMepPoint}
              onDeleteMepPoint={handleDeleteMepPoint}
              onUpdateCeilingZone={handleUpdateCeilingZone}
              onDeleteCeilingZone={handleDeleteCeilingZone}
              onUpdateCurtainBox={handleUpdateCurtainBox}
              onDeleteCurtainBox={handleDeleteCurtainBox}
              onUpdateHvacVent={handleUpdateHvacVent}
              onDeleteHvacVent={handleDeleteHvacVent}
              onUpdateLuminaire={handleUpdateLuminaire}
              onDeleteLuminaire={handleDeleteLuminaire}
              onUpdateLightingCircuitControl={handleUpdateLightingCircuitControl}
              onUpdatePavingZone={handleUpdatePavingZone}
              onOptimizePavingZone={handleOptimizePavingZone}
              onUpdateThreshold={handleUpdateThreshold}
              onQuickSelectEntity={handleQuickSelectEntity}
              onInsertFurnitureBlock={handleInsertFurnitureBlock}
              onUpdateMeta={handleUpdateMeta}
            />
          </>
        )}
      </div>

      {/* Transient Notification Banner */}
      {toastMessage && (
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium shadow-lg pointer-events-none">
          {toastMessage}
        </div>
      )}

      {/* 2D Colored Design Plan Architectural Studio Modal */}
      <DesignPlanStudioModal
        open={designPlanStudioOpen}
        plans={designPlanCandidates}
        initialPlanId={designPlanStudioInitialId}
        originalFloorplanUrl={rectifiedOverlayUrl || cvResult?.previewDataUrl || null}
        activeCanvasPlanId={canvasDesignPlanId}
        jointParsingPlanId={jointParsingPlanId}
        isGenerating={isGeneratingDesignPlans}
        generateProgress={designPlanProgress}
        canGenerate={Boolean(rectifiedOverlayUrl || cvResult?.base64Payload)}
        onClose={() => setDesignPlanStudioOpen(false)}
        onJointParse={(plan) => void handleJointParseDesignPlan(plan)}
        onDeletePlan={(plan) => void handleDeleteDesignPlan(plan)}
        onToggleCanvasUnderlay={(plan) => {
          setCanvasDesignPlanId(plan ? plan.id : null);
          showToast(
            plan
              ? `已将「${plan.planName}」叠放到 2D CAD 画布底图，可在底部工具栏切换原图/彩平与透明度`
              : '已取消 2D 彩平图画布叠放'
          );
        }}
        onLocateProposal={(pid) => {
          setActiveProposalId(pid);
          setStage('design');
        }}
        onRegenerate={(count) => void handleGenerateDesignPlans(count)}
      />

      {/* BIM JSON & Milestone 1 Python Starter Modal */}
      <CodeExportModal open={codeModalOpen} onClose={() => setCodeModalOpen(false)} document={doc} />

      <AuthModal
        open={authModalOpen}
        inviteRequired={inviteRequired}
        reasonHint={authReasonHint}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={handleAuthSuccess}
      />

      <ModelSettingsModal
        open={modelModalOpen}
        config={modelConfig}
        highlightSlot={modelHighlightSlot}
        reasonHint={modelReasonHint}
        onClose={() => setModelModalOpen(false)}
        onSaved={(next) => setModelConfig(next)}
        onNotify={showToast}
      />

      <ProjectsModal
        open={projectsModalOpen}
        projects={projects}
        activeProjectId={activeProjectId}
        hasCurrentWalls={doc.base_structure.walls.length > 0}
        storageUsedBytes={storageUsedBytes}
        storageQuotaBytes={storageQuotaBytes}
        loadingProjectId={loadingProjectId}
        onClose={() => setProjectsModalOpen(false)}
        onSelectProject={(pid) => {
          setProjectsModalOpen(false);
          void loadProjectDetail(pid);
        }}
        onCreateBlankProject={handleCreateBlankProject}
        onSaveCurrentAsProject={() => void handleSaveCurrentAsProject()}
        onRenameProject={handleRenameProject}
        onDeleteProject={handleDeleteProject}
      />
    </div>
  );
}
