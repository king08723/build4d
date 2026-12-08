import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import {
  CAD_LAYERS,
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type Beam,
  type BimDocument,
  type CadLayerId,
  type CeilingZone,
  type CrossDisciplineClash,
  type CurtainBox,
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
  type SyncTargetSheet,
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
import { CadCanvas, type ProofingTool } from './components/CadCanvas';
import { LeftSidebar } from './components/LeftSidebar';
import { RightInspector } from './components/RightInspector';
import { CodeExportModal } from './components/CodeExportModal';
import { BoqWorkspace } from './components/BoqWorkspace';
import {
  DEV_FIXTURES_ENABLED,
  buildSample88BimDocument,
  clearWorkspaceCache,
  loadWorkspaceCache,
  saveWorkspaceCache,
} from './dev/sampleFloorplan88';

const INITIAL_LAYER_VISIBILITY = CAD_LAYERS.reduce(
  (acc, l) => {
    acc[l.id] = true;
    return acc;
  },
  {} as Record<CadLayerId, boolean>
);

const EMPTY_BIM_DOCUMENT: BimDocument = {
  meta: {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 0,
    scale_mm_per_px: 12.45,
    project_name: '未命名户型工程',
    baseline_locked: false,
    slab_height_mm: 2850,
    floor_buildup_mm: 50,
  },
  base_structure: {
    walls: [],
    openings: [],
    beams: [],
    mep_nodes: [],
    rooms: [],
  },
  design_proposals: [],
};

const MAX_HISTORY = 50;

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
    throw new Error('无法连接到本地推理服务，请刷新页面后重试');
  }

  const startRaw = await startRes.text();
  let startPayload: { jobId?: string; progress?: string; error?: string } = {};
  try {
    startPayload = startRaw ? JSON.parse(startRaw) : {};
  } catch {
    throw new Error(`服务器返回异常响应（HTTP ${startRes.status}），请刷新页面后重试`);
  }

  if (!startRes.ok || !startPayload.jobId) {
    throw new Error(startPayload.error || `任务启动失败（HTTP ${startRes.status}）`);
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
      throw new Error(pollPayload.error || `查询任务状态失败（HTTP ${pollRes.status}）`);
    }

    if (pollPayload.progress) {
      onProgress?.(pollPayload.progress);
    }

    if (pollPayload.status === 'completed' && pollPayload.result !== undefined) {
      return pollPayload.result;
    }

    if (pollPayload.status === 'failed') {
      throw new Error(pollPayload.error || 'AI 推理任务执行失败，请重试');
    }
  }

  throw new Error('AI 深度推理耗时过长，请稍后重试');
}

export default function App() {
  const initialCacheRef = useRef<ReturnType<typeof loadWorkspaceCache> | undefined>(undefined);
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = DEV_FIXTURES_ENABLED ? loadWorkspaceCache() : null;
  }
  const initialCache = initialCacheRef.current;

  const [history, setHistory] = useState<{
    past: BimDocument[];
    present: BimDocument;
    future: BimDocument[];
  }>(() => ({
    past: [],
    present: initialCache?.doc || EMPTY_BIM_DOCUMENT,
    future: [],
  }));
  const doc = history.present;
  const dragSnapshotPendingRef = useRef(false);

  const [aiOriginalProposals, setAiOriginalProposals] = useState<Record<string, DesignProposal>>(() => {
    const map: Record<string, DesignProposal> = {};
    for (const p of initialCache?.doc?.design_proposals || []) {
      map[p.proposal_id] = JSON.parse(JSON.stringify(p));
    }
    return map;
  });
  const [stage, setStage] = useState<WorkflowStage>(() => {
    const cached = initialCache?.stage as string | undefined;
    if (cached === 'base' || cached === 'design' || cached === 'boq') return cached;
    if (cached === 'export') return 'design';
    return 'base';
  });
  const [activeProposalId, setActiveProposalId] = useState<string | null>(
    () => initialCache?.activeProposalId ?? initialCache?.doc?.design_proposals?.[0]?.proposal_id ?? null
  );
  const [visibleLayers, setVisibleLayers] = useState<Record<CadLayerId, boolean>>(
    INITIAL_LAYER_VISIBILITY
  );
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity>(null);
  const [activeTool, setActiveTool] = useState<ProofingTool>('select');
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);

  // Stage 1: Hybrid Vision state
  const [cvResult, setCvResult] = useState<CvPreAnalysisResult | null>(null);
  const [targetWidthMm, setTargetWidthMm] = useState<string>('');
  const [isParsing, setIsParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [rectificationStats, setRectificationStats] = useState<RectificationStats | null>(null);

  // Stage 2: AI Spatial Planning & Refinement state
  const [clientBrief, setClientBrief] = useState<string>(
    '三口之家改善居住，希望扩大客餐厅采光通透感，保留独立书房兼客卧，卫生间尽量实现干湿分离，并增加入户与卧室通顶收纳。'
  );
  const [isGeneratingProposals, setIsGeneratingProposals] = useState(false);
  const [designProgress, setDesignProgress] = useState<string | null>(null);
  const [designError, setDesignError] = useState<string | null>(null);
  const [focusPoint, setFocusPoint] = useState<Point2D | null>(null);
  const [showRenovationOverlay, setShowRenovationOverlay] = useState(true);
  const [showMepOverlay, setShowMepOverlay] = useState(false);
  const [linkFurnitureMove, setLinkFurnitureMove] = useState(true);
  const [pendingFurnitureBlock, setPendingFurnitureBlock] = useState<string>('SOFA_3SEAT_2400');
  const [pendingFurnitureRotation, setPendingFurnitureRotation] = useState<number>(0);
  const [pendingMepKind, setPendingMepKind] = useState<ProposalMepPointKind>('socket_5hole');
  const [pendingHvacKind, setPendingHvacKind] = useState<HvacVentKind>('supply_return');
  const [pendingLuminaireKind, setPendingLuminaireKind] = useState<LuminaireKind>('downlight');
  const [newDoorType, setNewDoorType] = useState<'door' | 'sliding_door'>('door');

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

  useEffect(() => {
    if (!DEV_FIXTURES_ENABLED) return;
    if (doc.base_structure.walls.length === 0) return;
    saveWorkspaceCache({
      doc,
      stage,
      activeProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      savedAt: Date.now(),
    });
  }, [doc, stage, activeProposalId, boqSettings, boqUnitPriceOverrides]);

  // Stage 2 integrated Export & Code Modal state
  const [designSheet, setDesignSheet] = useState<ExportSheetId>('layout');
  const [showQuadPreview, setShowQuadPreview] = useState(false);
  const [dxfOptions, setDxfOptions] = useState<DxfExportOptions>(DEFAULT_DXF_OPTIONS);
  const [codeModalOpen, setCodeModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const sheetMode: DrawingSheetMode =
    stage === 'base' ? 'original' : showQuadPreview ? 'quad' : designSheet;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  }, []);

  // Commit a discrete document edit onto the Undo/Redo history stack
  const commitDoc = useCallback((updater: (prev: BimDocument) => BimDocument) => {
    dragSnapshotPendingRef.current = false;
    setHistory((h) => {
      const next = updater(h.present);
      if (next === h.present) return h;
      return {
        past: [...h.past.slice(-(MAX_HISTORY - 1)), h.present],
        present: next,
        future: [],
      };
    });
  }, []);

  // Update document during continuous drag (pushes 1 snapshot on first drag delta)
  const updateDocDuringDrag = useCallback((updater: (prev: BimDocument) => BimDocument) => {
    setHistory((h) => {
      const next = updater(h.present);
      if (next === h.present) return h;
      if (dragSnapshotPendingRef.current) {
        dragSnapshotPendingRef.current = false;
        return {
          past: [...h.past.slice(-(MAX_HISTORY - 1)), h.present],
          present: next,
          future: [],
        };
      }
      return { ...h, present: next };
    });
  }, []);

  // Direct update without recording history (meta lock toggle, initial load, etc.)
  const setDocNoHistory = useCallback((updater: (prev: BimDocument) => BimDocument) => {
    setHistory((h) => ({ ...h, present: updater(h.present) }));
  }, []);

  const handleBeginDragHistory = useCallback(() => {
    dragSnapshotPendingRef.current = true;
  }, []);

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const handleUndo = useCallback(() => {
    dragSnapshotPendingRef.current = false;
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const previous = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: previous,
        future: [h.present, ...h.future.slice(0, MAX_HISTORY - 1)],
      };
    });
    setSelectedEntity(null);
  }, []);

  const handleRedo = useCallback(() => {
    dragSnapshotPendingRef.current = false;
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return {
        past: [...h.past.slice(-(MAX_HISTORY - 1)), h.present],
        present: next,
        future: h.future.slice(1),
      };
    });
    setSelectedEntity(null);
  }, []);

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
    return evaluateProposalCompliance(doc.base_structure, activeProposal);
  }, [doc.base_structure, activeProposal]);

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
    () => calculateBimBoq(doc, activeProposal, effectiveBoqSettings, boqUnitPriceOverrides),
    [doc, activeProposal, effectiveBoqSettings, boqUnitPriceOverrides]
  );

  const allProposalBoqReports = useMemo(
    () =>
      doc.design_proposals.map((p) =>
        calculateBimBoq(doc, p, effectiveBoqSettings, boqUnitPriceOverrides)
      ),
    [doc, effectiveBoqSettings, boqUnitPriceOverrides]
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
    setStage(next);
    setActiveTool('select');
    setFocusPoint(null);
    if (next !== 'design') {
      setShowQuadPreview(false);
    }
    if (next === 'boq') {
      setLeftPanelOpen(true);
    }
  };

  // Stage 1 Handlers
  const handleLoadSample88 = (includeProposals: boolean) => {
    const sampleDoc = buildSample88BimDocument(includeProposals);
    const originalsMap: Record<string, DesignProposal> = {};
    for (const p of sampleDoc.design_proposals) {
      originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
    }
    setHistory({ past: [], present: sampleDoc, future: [] });
    setAiOriginalProposals(originalsMap);
    setRectificationStats(null);
    setParseError(null);
    setDesignError(null);
    setSelectedEntity(null);
    setFocusPoint(null);
    setActiveTool('select');
    if (includeProposals && sampleDoc.design_proposals.length > 0) {
      setActiveProposalId(sampleDoc.design_proposals[0].proposal_id);
      setStage('design');
      showToast('已载入 88.7㎡ 样板工程与 3 套预设方案（0 Token 离线模式）');
    } else {
      setActiveProposalId(null);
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
      setHistory({ past: [], present: nextDoc, future: [] });
      setAiOriginalProposals(originalsMap);
      setActiveProposalId(normalizedProposals[0]?.proposal_id ?? null);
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
    setHistory({ past: [], present: EMPTY_BIM_DOCUMENT, future: [] });
    setAiOriginalProposals({});
    setActiveProposalId(null);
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
      const payload = await runAsyncJob<{ document?: BimDocument; stats?: RectificationStats }>(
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
      setHistory({ past: [], present: payload.document, future: [] });
      setAiOriginalProposals({});
      setRectificationStats(payload.stats || null);
      setActiveProposalId(null);
      setSelectedEntity(null);
      setStage('base');
      showToast('矢量化与正交规整完成，请校对承重墙红线并锁定基准');
      return true;
    } catch (err) {
      setParseError(err instanceof Error ? err.message : '解析请求失败');
      return false;
    } finally {
      setIsParsing(false);
      setParseProgress(null);
    }
  };

  // Stage 2 Proofing Handlers
  const handleToggleLayer = (id: CadLayerId) => {
    setVisibleLayers((prev) => ({ ...prev, [id]: !prev[id] }));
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

  const handleUpdateBeam = (updated: Beam) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        beams: prev.base_structure.beams.map((b) => (b.id === updated.id ? updated : b)),
      },
    }));
  };

  const handleUpdateMep = (updated: MepNode) => {
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        mep_nodes: prev.base_structure.mep_nodes.map((m) => (m.id === updated.id ? updated : m)),
      },
    }));
  };

  const handleAddMepNode = (center: Point2D) => {
    const nextId = `pipe_${String(doc.base_structure.mep_nodes.length + 1).padStart(2, '0')}`;
    const node: MepNode = {
      id: nextId,
      type: 'sewage_stack',
      center,
      radius: 55,
      movable: false,
    };
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        mep_nodes: [...prev.base_structure.mep_nodes, node],
      },
    }));
    setSelectedEntity({ kind: 'mep', id: nextId });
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
    if (!activeProposal || selectedEntity?.kind !== 'new_opening') return;
    const idx = selectedEntity.index;
    const cycle: Record<Exclude<Opening['swing_dir'], null>, Exclude<Opening['swing_dir'], null>> = {
      left_in: 'right_in',
      right_in: 'right_out',
      right_out: 'left_out',
      left_out: 'left_in',
    };
    commitActiveProposal((p) => ({
      ...p,
      new_openings: p.new_openings.map((op, i) =>
        i === idx && op.swing_dir ? { ...op, swing_dir: cycle[op.swing_dir] } : op
      ),
    }));
  }, [activeProposal, selectedEntity, commitActiveProposal]);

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
    } else if (selectedEntity.kind === 'mep' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteMep(selectedEntity.id);
    }
  }, [
    selectedEntity,
    stage,
    doc.meta.baseline_locked,
    handleDeleteFurniture,
    handleDeleteMepPoint,
    handleDeleteNewWall,
    handleDeleteNewOpening,
    handleDeleteCeilingZone,
    handleDeleteCurtainBox,
    handleDeleteHvacVent,
    handleDeleteLuminaire,
    handleDeleteWall,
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
      setStage('design');
      setSelectedEntity(null);
      showToast(`已生成 ${nextProposals.length} 套互斥平面方案并通过红线校验`);
    } catch (err) {
      setDesignError(err instanceof Error ? err.message : '方案生成请求失败');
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
    if (doc.base_structure.walls.length === 0) {
      showToast('请先载入或解析户型底图，再导出 Excel 工程算量表');
      return;
    }
    exportBoqToExcel(boqReport, allProposalBoqReports);
    showToast('已导出多工作表 Excel 预算底表 (.xlsx)，含实时计算公式');
  }, [doc.base_structure.walls.length, boqReport, allProposalBoqReports, showToast]);

  const handleDownloadBoqCsv = useCallback(() => {
    if (doc.base_structure.walls.length === 0) {
      showToast('请先载入或解析户型底图，再导出 CSV 工程量明细');
      return;
    }
    exportBoqToCsv(boqReport);
    showToast('已导出工程量明细 CSV 文件');
  }, [doc.base_structure.walls.length, boqReport, showToast]);

  const navItems: { id: WorkflowStage; label: string }[] = [
    { id: 'base', label: '1. 户型底图' },
    { id: 'design', label: '2. AI 方案' },
    { id: 'boq', label: '3. 工程算量' },
  ];

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-50 text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-6 flex items-center justify-between gap-8">
        {/* Zone 1: Single-element brand wordmark */}
        <div className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          图构 CAD
        </div>

        {/* Zone 2: 3 clean single-line workflow navigation links */}
        <nav className="flex items-center gap-8 text-sm font-medium">
          {navItems.map((item) => {
            const active = stage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleStageChange(item.id)}
                className={`py-4 -my-px border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="shrink-0">
          {stage === 'boq' ? (
            <button
              type="button"
              onClick={handleDownloadBoqExcel}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              导出 Excel
            </button>
          ) : (
            <button
              type="button"
              onClick={handleDownloadDxf}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              导出 DXF
            </button>
          )}
        </div>
      </header>

      {/* Main 3-Column Engineering Workspace */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div
          className={`shrink-0 h-full overflow-hidden transition-[width] duration-200 ease-out ${
            leftPanelOpen ? 'w-[292px]' : 'w-0 pointer-events-none'
          }`}
          aria-hidden={!leftPanelOpen}
        >
          <LeftSidebar
            stage={stage}
            document={doc}
            activeProposalId={activeProposal?.proposal_id || null}
            onSelectProposal={(id) => {
              setActiveProposalId(id);
              setActiveTool('select');
              setSelectedEntity(null);
              setFocusPoint(null);
            }}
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
            onDownloadBoqExcel={handleDownloadBoqExcel}
            onDownloadBoqCsv={handleDownloadBoqCsv}
            dxfOptions={dxfOptions}
            onDxfOptionsChange={setDxfOptions}
            showQuadPreview={showQuadPreview}
            onToggleQuadPreview={setShowQuadPreview}
            onDownloadDxf={handleDownloadDxf}
            onDownloadJson={handleDownloadJson}
            onOpenCodeModal={() => setCodeModalOpen(true)}
          />
        </div>

        {stage === 'boq' ? (
          <BoqWorkspace
            hasFloorplan={doc.base_structure.walls.length > 0}
            report={boqReport}
            allProposalReports={allProposalBoqReports}
            activeProposalId={activeProposal?.proposal_id || null}
            unitPriceOverrides={boqUnitPriceOverrides}
            isConstructionStale={isConstructionStale}
            hasDeepConstructionPlans={Boolean(
              activeProposal?.paving_plan && activeProposal?.ceiling_plan
            )}
            onSelectProposal={(id) => {
              setActiveProposalId(id);
              setSelectedEntity(null);
            }}
            onUpdateUnitPrice={handleUpdateBoqUnitPrice}
            onSyncConstructionPlans={() => handleSyncConstructionPlans(true, 'all')}
            onDownloadExcel={handleDownloadBoqExcel}
            onDownloadCsv={handleDownloadBoqCsv}
            onGoToBaseStage={() => handleStageChange('base')}
            onLoadSample88={DEV_FIXTURES_ENABLED ? () => handleLoadSample88(true) : undefined}
          />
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
          onSelectEntity={setSelectedEntity}
          activeTool={activeTool}
          isBaselineLocked={Boolean(doc.meta.baseline_locked)}
          showRenovationOverlay={showRenovationOverlay}
          showMepOverlay={showMepOverlay}
          pendingFurnitureBlock={pendingFurnitureBlock}
          pendingFurnitureRotation={pendingFurnitureRotation}
          pendingMepKind={pendingMepKind}
          pendingHvacKind={pendingHvacKind}
          pendingLuminaireKind={pendingLuminaireKind}
          newDoorType={newDoorType}
          onToggleWallLoadBearing={handleToggleWallLoadBearing}
          onUpdateWallEndpoint={handleUpdateWallEndpoint}
          onAddWall={handleAddWall}
          onAddMepNode={handleAddMepNode}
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
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          overlayBitmapUrl={cvResult?.previewDataUrl || null}
          focusPoint={focusPoint}
          leftPanelOpen={leftPanelOpen}
          rightPanelOpen={rightPanelOpen}
          onToggleLeftPanel={() => setLeftPanelOpen((v) => !v)}
          onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
          isConstructionStale={isConstructionStale}
          onSyncConstructionPlans={(preserve) => handleSyncConstructionPlans(preserve, 'all')}
          clashCountBySheet={clashCountBySheet}
          onGoToBaselineStage={() => handleStageChange('base')}
        />

        <div
          className={`shrink-0 h-full overflow-hidden transition-[width] duration-200 ease-out ${
            rightPanelOpen ? 'w-[280px]' : 'w-0 pointer-events-none'
          }`}
          aria-hidden={!rightPanelOpen}
        >
          <RightInspector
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
            onUpdateBeam={handleUpdateBeam}
            onUpdateMep={handleUpdateMep}
            onDeleteMep={handleDeleteMep}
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
            onUpdateMeta={(patch) =>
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
              })
            }
          />
        </div>
          </>
        )}
      </div>

      {/* Transient Notification Banner */}
      {toastMessage && (
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium shadow-lg pointer-events-none">
          {toastMessage}
        </div>
      )}

      {/* BIM JSON & Milestone 1 Python Starter Modal */}
      <CodeExportModal open={codeModalOpen} onClose={() => setCodeModalOpen(false)} document={doc} />
    </div>
  );
}
