import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  FlipHorizontal2,
  Grid3X3,
  Keyboard,
  Lock,
  Maximize2,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  RotateCw,
  Ruler,
  Scissors,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CAD_LAYERS,
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type BimDocument,
  type CadLayerId,
  type DesignProposal,
  type DrawingSheetMode,
  type ExportSheetId,
  type HvacVentKind,
  type LuminaireKind,
  type Opening,
  type OpeningType,
  type Point2D,
  type ProposalMepPoint,
  type ProposalMepPointKind,
  type SelectedEntity,
  type Wall,
  computeFilteredDimensionAxes,
  polygonAreaM2,
  polygonCentroid,
  polygonLabelAnchor,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import { evaluateClearanceZones } from '../lib/ergonomicSolver';
import {
  DEFAULT_OPENING_SPECS,
  insertRoomVertex,
  moveOpeningOnWall,
  projectPointAlongWall,
  removeRoomVertex,
  resizeOpeningOnWall,
  translateWallSegment,
} from '../lib/baseEditorHelpers';
import { snapPointToNearestWall } from '../lib/mepAutoGenerator';
import type { ClipboardSummary } from '../lib/entityClipboard';
import type { BimIssue } from '../lib/rules';
import { selectUnifiedAudit } from '../store/useAuditStore';
import {
  getActiveWallSegments,
  getDemolishedWallSegments,
  isOpeningDemolished,
} from '../lib/wallGeometry';
import {
  computeJoinedWallPolygon,
  formatWallPolygonPoints,
} from '../lib/wallJoinGeometry';
import type { JobStageSnapshot } from '../shared/jobProgress';
import type { ModelSlotId } from '../shared/modelConfig';
import type { ParseErrorDetail } from '../store/useWorkflowStore';
import {
  type NonNullSelectedEntity,
  type ProofingTool,
  isSameSelectedEntity,
  useViewportStore,
} from '../store/useViewportStore';
import { useBimStore } from '../store/useBimStore';
import {
  type SnapResult,
  type SnapSegment,
  computeGeometricSnap,
  projectPointAtExactLength,
} from '../lib/snapEngine';
import {
  type WallDragTopologySnapshot,
  applyAutoWeldedWallDrag,
  captureWallDragTopology,
} from '../lib/topologyDragSolver';
import {
  type DimensionAnchorMode,
  type WitnessDimensionItem,
  InlineWitnessDimensionsSvg,
  InlineWitnessPopover,
  useWitnessDimensions,
} from './canvas/InlineWitnessDimensions';
import { ScaleCalibrationHud } from './canvas/ScaleCalibrationTool';
import { AxisDimensionLayer } from './canvas/AxisDimensionLayer';
import { DragGhostLayer } from './canvas/DragGhostLayer';
import { BaseCalibrationDock } from './canvas/BaseCalibrationDock';
import { CanvasStageOverlay } from './canvas/CanvasStageOverlay';
import { Tooltip } from './ui/Tooltip';

export type { ProofingTool };

interface CadCanvasProps {
  document: BimDocument;
  activeProposal: DesignProposal | null;
  sheetMode: DrawingSheetMode;
  designSheet?: ExportSheetId;
  onSelectDesignSheet?: (sheet: ExportSheetId) => void;
  previewSheets: ExportSheetId[];
  visibleLayers: Record<CadLayerId, boolean>;
  selectedEntity: SelectedEntity;
  onSelectEntity: (entity: SelectedEntity) => void;
  activeTool: ProofingTool;
  isBaselineLocked: boolean;
  showRenovationOverlay: boolean;
  showMepOverlay: boolean;
  pendingFurnitureBlock: string;
  pendingFurnitureRotation: number;
  pendingMepKind: ProposalMepPointKind;
  pendingHvacKind?: HvacVentKind;
  pendingLuminaireKind?: LuminaireKind;
  pendingOpeningType?: OpeningType;
  newDoorType: 'door' | 'sliding_door';
  onToggleWallLoadBearing: (wallId: string) => void;
  onUpdateWallEndpoint: (wallId: string, which: 'start' | 'end', nextPt: Point2D) => void;
  onTranslateWall?: (wallId: string, start: Point2D, end: Point2D) => void;
  onAddWall: (start: Point2D, end: Point2D) => void;
  onAddBaseOpening?: (wallId: string, clickWorldPt: Point2D) => void;
  onUpdateOpeningDrag?: (openingId: string, patch: { offset_from_start?: number; width?: number }) => void;
  onAddBeam?: (start: Point2D, end: Point2D) => void;
  onUpdateBeamEndpoint?: (beamId: string, which: 'start' | 'end', nextPt: Point2D) => void;
  onAddMepNode: (center: Point2D) => void;
  onMoveMepNode?: (mepId: string, center: Point2D) => void;
  onAddRoom?: (center: Point2D) => void;
  onUpdateRoomPolygon?: (roomId: string, polygon: Point2D[], isDrag?: boolean) => void;
  onApplyScaleCalibration?: (ratio: number, measuredMm: number, targetMm: number) => void;
  onSelectTool?: (tool: ProofingTool) => void;
  onMoveFurniture: (index: number, nextCenter: Point2D) => void;
  onToggleDemolishWall: (wallId: string) => void;
  onAddNewWall: (start: Point2D, end: Point2D) => void;
  onUpdateNewWallEndpoint: (index: number, which: 'start' | 'end', nextPt: Point2D) => void;
  onPlaceFurnitureAt: (blockName: string, center: Point2D, rotationDeg: number) => void;
  onAddDoorOnWall: (
    wallId: string,
    wallStart: Point2D,
    wallEnd: Point2D,
    isLoadBearing: boolean,
    clickWorldPt: Point2D
  ) => void;
  onAddMepPointAt: (kind: ProposalMepPointKind, position: Point2D) => void;
  onMoveMepPoint: (index: number, nextPos: Point2D) => void;
  onDuplicateSelectedMepPoint: () => void;
  onAddHvacVentAt?: (kind: HvacVentKind, center: Point2D) => void;
  onMoveHvacVent?: (index: number, nextCenter: Point2D) => void;
  onDuplicateSelectedHvacVent?: () => void;
  onAddLuminaireAt?: (kind: LuminaireKind, position: Point2D) => void;
  onMoveLuminaire?: (index: number, nextPos: Point2D, nextEndPos?: Point2D) => void;
  onDuplicateSelectedLuminaire?: () => void;
  onMoveLightingSwitch?: (circuitIndex: number, switchIndex: number, nextPos: Point2D) => void;
  onMovePavingStartPoint?: (zoneIndex: number, nextPoint: Point2D) => void;
  onBeginDragHistory: () => void;
  onRotateSelectedFurniture: () => void;
  onDuplicateSelectedFurniture: () => void;
  onFlipSelectedOpening: () => void;
  onDeleteSelectedEntity: () => void;
  canCopySelected?: boolean;
  clipboardSummary?: ClipboardSummary | null;
  onCopySelectedEntity?: () => boolean;
  onPasteEntity?: (targetWorldPt?: Point2D) => boolean;
  onCloneSelectedEntity?: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  overlayBitmapUrl: string | null;
  semanticOverlayUrl?: string | null;
  designPlanUnderlayUrl?: string | null;
  designPlanUnderlayLabel?: string | null;
  workflowStage?: 'base' | 'design' | 'model3d' | 'boq' | 'render';
  isParsing?: boolean;
  parseProgress?: string | null;
  parseStages?: JobStageSnapshot[];
  parseErrorDetail?: ParseErrorDetail | null;
  focusPoint: Point2D | null;
  leftPanelOpen?: boolean;
  rightPanelOpen?: boolean;
  darkCanvas?: boolean;
  onToggleLeftPanel?: () => void;
  onToggleRightPanel?: () => void;
  isConstructionStale?: boolean;
  onSyncConstructionPlans?: (preserveManual: boolean) => void;
  clashCountBySheet?: Partial<Record<ExportSheetId, number>>;
  onGoToBaselineStage?: () => void;
  ruleIssues?: BimIssue[];
  onConfirmWallVerified?: (wallId: string) => void;
  onConfirmAllLoadBearing?: () => void;
  onSplitWallAtMidpoint?: (wallId: string) => void;
  onCalibrateScaleByWall?: (wallId: string, targetMm: number) => void;
  onSolveWallLength?: (
    wallId: string,
    targetLengthMm: number,
    linkCorners?: boolean,
    anchorEnd?: 'start' | 'center' | 'end'
  ) => { ok: boolean; reason?: string };
  onUpdateOpening?: (updated: Opening) => void;
  onMaterializeGhostMep?: (mepId: string) => void;
  onDismissGhostMep?: (mepId: string) => void;
  onUpdateOpeningType?: (openingId: string, nextType: OpeningType) => void;
  onToggleBaselineLock?: () => void;
  onUploadAndParseFile?: (file: File) => void;
  onRetryParse?: () => void;
  onOpenModelSettings?: (slot?: ModelSlotId) => void;
  onManualTraceWithUnderlay?: (detail: ParseErrorDetail) => void;
}

function getWallPolygonPoints(start: Point2D, end: Point2D, thickness: number): string {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (thickness / 2);
  const ny = (dx / len) * (thickness / 2);
  const pts: Point2D[] = [
    [start[0] + nx, start[1] + ny],
    [end[0] + nx, end[1] + ny],
    [end[0] - nx, end[1] - ny],
    [start[0] - nx, start[1] - ny],
  ];
  return pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
}

export const CadCanvas: React.FC<CadCanvasProps> = ({
  document,
  activeProposal,
  sheetMode,
  designSheet,
  onSelectDesignSheet,
  previewSheets,
  visibleLayers,
  selectedEntity,
  onSelectEntity,
  activeTool,
  isBaselineLocked,
  showRenovationOverlay,
  showMepOverlay,
  pendingFurnitureBlock,
  pendingFurnitureRotation,
  pendingMepKind,
  pendingHvacKind = 'supply_return',
  pendingLuminaireKind = 'downlight',
  pendingOpeningType = 'window',
  newDoorType,
  onToggleWallLoadBearing,
  onUpdateWallEndpoint,
  onTranslateWall,
  onAddWall,
  onAddBaseOpening,
  onUpdateOpeningDrag,
  onAddBeam,
  onUpdateBeamEndpoint,
  onAddMepNode,
  onMoveMepNode,
  onAddRoom,
  onUpdateRoomPolygon,
  onApplyScaleCalibration,
  onSelectTool,
  onMoveFurniture,
  onToggleDemolishWall,
  onAddNewWall,
  onUpdateNewWallEndpoint,
  onPlaceFurnitureAt,
  onAddDoorOnWall,
  onAddMepPointAt,
  onMoveMepPoint,
  onDuplicateSelectedMepPoint,
  onAddHvacVentAt,
  onMoveHvacVent,
  onDuplicateSelectedHvacVent,
  onAddLuminaireAt,
  onMoveLuminaire,
  onDuplicateSelectedLuminaire,
  onMoveLightingSwitch,
  onMovePavingStartPoint,
  onBeginDragHistory,
  onRotateSelectedFurniture,
  onDuplicateSelectedFurniture,
  onFlipSelectedOpening,
  onDeleteSelectedEntity,
  canCopySelected = false,
  clipboardSummary = null,
  onCopySelectedEntity,
  onPasteEntity,
  onCloneSelectedEntity,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  overlayBitmapUrl,
  semanticOverlayUrl = null,
  designPlanUnderlayUrl = null,
  designPlanUnderlayLabel = null,
  workflowStage = 'base',
  isParsing = false,
  parseProgress = null,
  parseStages = [],
  parseErrorDetail = null,
  focusPoint,
  leftPanelOpen = true,
  rightPanelOpen = true,
  darkCanvas = false,
  onToggleLeftPanel,
  onToggleRightPanel,
  isConstructionStale = false,
  onSyncConstructionPlans,
  clashCountBySheet,
  onGoToBaselineStage,
  ruleIssues,
  onConfirmWallVerified,
  onConfirmAllLoadBearing,
  onSplitWallAtMidpoint,
  onCalibrateScaleByWall,
  onSolveWallLength,
  onUpdateOpening,
  onMaterializeGhostMep,
  onDismissGhostMep,
  onUpdateOpeningType,
  onToggleBaselineLock,
  onUploadAndParseFile,
  onRetryParse,
  onOpenModelSettings,
  onManualTraceWithUnderlay,
}) => {
  const isReadOnlyDesignOriginal = designSheet === 'original';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    worldPt: Point2D;
  } | null>(null);
  const [justCopied, setJustCopied] = useState(false);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  const triggerCopyWithFeedback = () => {
    if (!onCopySelectedEntity) return;
    const ok = onCopySelectedEntity();
    if (ok) {
      setJustCopied(true);
      if (copyFeedbackTimerRef.current) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
      copyFeedbackTimerRef.current = window.setTimeout(() => {
        setJustCopied(false);
      }, 900);
    }
  };

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);
  const [showGrid, setShowGrid] = useState(true);
  const [showOverlay, setShowOverlay] = useState(false);
  const [overlaySource, setOverlaySource] = useState<'original' | 'semantic' | 'designPlan'>('original');
  const [overlayOpacity, setOverlayOpacity] = useState(0.35);
  const [inlineWallCalibOpen, setInlineWallCalibOpen] = useState(false);
  const [inlineWallLengthText, setInlineWallLengthText] = useState('');

  useEffect(() => {
    if (designPlanUnderlayUrl) {
      setOverlaySource('designPlan');
      setShowOverlay(true);
    } else if (overlaySource === 'designPlan') {
      setOverlaySource('original');
    }
  }, [designPlanUnderlayUrl, overlaySource]);

  useEffect(() => {
    if (workflowStage === 'base' && overlayBitmapUrl && !designPlanUnderlayUrl) {
      setOverlaySource('original');
      setShowOverlay(true);
      setOverlayOpacity(0.35);
    }
  }, [workflowStage, overlayBitmapUrl, designPlanUnderlayUrl]);

  useEffect(() => {
    if (activeTool === 'calibrate_wall' && selectedEntity?.kind === 'wall') {
      const w = document.base_structure.walls.find((x) => x.id === selectedEntity.id);
      if (w) {
        setInlineWallLengthText(String(Math.round(wallLengthMm(w.start, w.end))));
        setInlineWallCalibOpen(true);
      }
    } else {
      setInlineWallCalibOpen(false);
    }
  }, [activeTool, selectedEntity, document.base_structure.walls]);

  const effectiveOverlayUrl =
    overlaySource === 'designPlan' && designPlanUnderlayUrl
      ? designPlanUnderlayUrl
      : overlaySource === 'semantic' && semanticOverlayUrl
        ? semanticOverlayUrl
        : overlayBitmapUrl || semanticOverlayUrl || designPlanUnderlayUrl;

  const vKeyStateRef = useRef<{ downAt: number; prevShow: boolean; prevOpacity: number } | null>(null);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const shortcutsRef = useRef<HTMLDivElement | null>(null);

  // Camera state in mm world coordinates
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const isSpacePressedRef = useRef(false);
  const panPointerIdRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const panOrigin = useRef<{ clientX: number; clientY: number; panX: number; panY: number }>({
    clientX: 0,
    clientY: 0,
    panX: 0,
    panY: 0,
  });

  // Dragging handles (wall endpoints, furniture blocks, MEP points, ceiling/lighting/paving handles)
  type DragPayload =
    | { kind: 'wall_end'; wallId: string; which: 'start' | 'end' }
    | { kind: 'wall_body'; wallId: string; originWorld: Point2D; origStart: Point2D; origEnd: Point2D }
    | { kind: 'opening_move'; openingId: string; wallId: string; grabOffsetOnWall: number }
    | { kind: 'opening_resize'; openingId: string; wallId: string; side: 'start' | 'end' }
    | { kind: 'beam_end'; beamId: string; which: 'start' | 'end' }
    | { kind: 'mep_node'; mepId: string; offsetX: number; offsetY: number }
    | { kind: 'room_vertex'; roomId: string; vertexIndex: number }
    | { kind: 'new_wall_end'; index: number; which: 'start' | 'end' }
    | { kind: 'furniture'; index: number; offsetX: number; offsetY: number; duplicateOnDrop?: boolean }
    | { kind: 'mep_point'; index: number; duplicateOnDrop?: boolean }
    | { kind: 'hvac_vent'; index: number; offsetX: number; offsetY: number; duplicateOnDrop?: boolean }
    | {
        kind: 'luminaire';
        index: number;
        offsetX: number;
        offsetY: number;
        endDx?: number;
        endDy?: number;
        duplicateOnDrop?: boolean;
      }
    | { kind: 'luminaire_end'; index: number; which: 'start' | 'end' }
    | { kind: 'lighting_switch'; circuitIndex: number; switchIndex: number }
    | { kind: 'paving_start'; zoneIndex: number };

  const selectedEntities = useViewportStore((s) => s.selectedEntities);
  const setSelectedEntities = useViewportStore((s) => s.setSelectedEntities);
  const undoLabel = useBimStore((s) => s.past[s.past.length - 1]?.label);
  const redoLabel = useBimStore((s) => s.future[0]?.label);
  const isEntitySelected = (ent: NonNullSelectedEntity) =>
    selectedEntities.some((x) => isSameSelectedEntity(x, ent));
  // P2-2: Track pointer client coords for Tab overlapping-entity selection cycling
  const lastClientPosRef = useRef<{ x: number; y: number } | null>(null);

  const [dragState, setDragState] = useState<DragPayload | null>(null);
  // P0-3: 4px screen-space dead-zone before activating drag & writing history snapshot
  const dragOriginRef = useRef<{ clientX: number; clientY: number; activated: boolean }>({
    clientX: 0,
    clientY: 0,
    activated: false,
  });
  // P1-5: Alt+Drag duplicate drop target position (keeps original untouched during drag)
  const altDupPosRef = useRef<Point2D | null>(null);
  const [altDupActive, setAltDupActive] = useState(false);

  const beginPendingDrag = (e: React.PointerEvent, payload: DragPayload) => {
    dragOriginRef.current = { clientX: e.clientX, clientY: e.clientY, activated: false };
    altDupPosRef.current = null;
    setAltDupActive(false);
    setDragState(payload);
  };

  // Drawing a wall/beam & snapping guides & 2-point scale calibration & P1-1/2/3 states
  const [draftWallStart, setDraftWallStart] = useState<Point2D | null>(null);
  const [draftNumericBuffer, setDraftNumericBuffer] = useState('');
  const [geoSnapResult, setGeoSnapResult] = useState<SnapResult | null>(null);
  const [weldedCornerPoints, setWeldedCornerPoints] = useState<Point2D[]>([]);
  const wallTopologySnapRef = useRef<WallDragTopologySnapshot | null>(null);
  const [activeWitnessEdit, setActiveWitnessEdit] = useState<{
    item: WitnessDimensionItem;
    screenPos: { x: number; y: number };
  } | null>(null);
  const [witnessAnchorMode, setWitnessAnchorMode] = useState<DimensionAnchorMode>('start');
  const [liveDragHud, setLiveDragHud] = useState<{ x: number; y: number; text: string } | null>(null);
  const [marqueeBox, setMarqueeBox] = useState<{
    start: Point2D;
    end: Point2D;
    startClientX: number;
    startClientY: number;
  } | null>(null);
  const [scaleCalibA, setScaleCalibA] = useState<Point2D | null>(null);
  const [scaleCalibB, setScaleCalibB] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D>([0, 0]);
  const [cursorInCanvas, setCursorInCanvas] = useState(false);
  const [snapGuides, setSnapGuides] = useState<{ axis: 'x' | 'y'; pos: number }[]>([]);

  useEffect(() => {
    setDraftWallStart(null);
    setDraftNumericBuffer('');
    setGeoSnapResult(null);
    setWeldedCornerPoints([]);
    setActiveWitnessEdit(null);
    setLiveDragHud(null);
    setMarqueeBox(null);
    setSnapGuides([]);
    if (activeTool !== 'calibrate_scale') {
      setScaleCalibA(null);
      setScaleCalibB(null);
    }
  }, [activeTool, sheetMode]);

  const base = document.base_structure;
  const { bounds, xAxes, yAxes } = useMemo(
    () => computeFilteredDimensionAxes(base.walls, base.openings, 300),
    [base.walls, base.openings]
  );

  const layerColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const l of CAD_LAYERS) {
      map[l.id] = darkCanvas ? l.darkColor : l.lightColor;
    }
    return map;
  }, [darkCanvas]);

  const wallMap = useMemo(() => {
    const map = new Map<string, Wall>();
    for (const w of base.walls) map.set(w.id, w);
    return map;
  }, [base.walls]);

  const activeBaseWallSegments = useMemo(
    () => getActiveWallSegments(base, activeProposal, { includeNewWalls: false }),
    [base, activeProposal]
  );

  const demolishedWallSpans = useMemo(
    () => getDemolishedWallSegments(base, activeProposal),
    [base, activeProposal]
  );

  const clearanceZones = useMemo(
    () => (activeProposal ? evaluateClearanceZones(base, activeProposal, document.meta) : []),
    [base, activeProposal, document.meta]
  );

  const activeDimensionIssues = useMemo(() => {
    if (!activeProposal) return [];
    const list =
      ruleIssues ??
      selectUnifiedAudit(document, activeProposal, { includeBlueChecklist: false }).issues;
    return list.filter((i) => i.dimensionLine && i.severity !== 'blue' && !i.waived);
  }, [ruleIssues, document, activeProposal]);

  // Compute SVG viewBox
  const marginX = 2000;
  const marginY = 1800;
  const isQuad = sheetMode === 'quad';
  const activeExportSheets: ExportSheetId[] =
    previewSheets.length > 0
      ? previewSheets
      : ['original', 'demolition', 'construction', 'layout', 'mep', 'ceiling', 'lighting', 'paving'];
  const exportSheetKey = activeExportSheets.join(',');
  const quadStride = bounds.maxX + 3600;
  const exportCount = activeExportSheets.length;
  const baseViewW = isQuad
    ? exportCount === 1
      ? bounds.maxX + 3600
      : quadStride * exportCount + 2400
    : bounds.maxX + marginX * 2;
  const baseViewH = isQuad ? bounds.maxY + 4200 : bounds.maxY + marginY * 2;
  const baseOriginX = isQuad ? -1600 : -marginX;
  const baseOriginY = isQuad ? -1600 : -marginY;
  const viewW = baseViewW / zoom;
  const viewH = baseViewH / zoom;
  const viewX = baseOriginX + (baseViewW - viewW) / 2 - pan.x;
  const viewY = baseOriginY + (baseViewH - viewH) / 2 - pan.y;

  const cameraRef = useRef({
    zoom,
    pan,
    baseViewW,
    baseViewH,
    baseOriginX,
    baseOriginY,
    viewX,
    viewY,
    viewW,
    viewH,
    isQuad,
  });
  cameraRef.current = {
    zoom,
    pan,
    baseViewW,
    baseViewH,
    baseOriginX,
    baseOriginY,
    viewX,
    viewY,
    viewW,
    viewH,
    isQuad,
  };
  const focusAnimRafRef = useRef<number | null>(null);
  const cancelFocusAnim = () => {
    if (focusAnimRafRef.current !== null) {
      cancelAnimationFrame(focusAnimRafRef.current);
      focusAnimRafRef.current = null;
    }
  };

  // P0-2: Preserve zoom & pan when switching between A-01~A-08 single sheets;
  // only reset viewport when toggling quad mode (or changing quad sheet selection).
  useEffect(() => {
    setContextMenu(null);
  }, [sheetMode]);

  useEffect(() => {
    cancelFocusAnim();
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setContextMenu(null);
  }, [isQuad, isQuad ? exportSheetKey : 'single']);

  // P0-7: Smoothly pan/zoom 2D viewport when focusPoint updates from 3D split or audit list
  useEffect(() => {
    if (!focusPoint || isQuad) return;
    const cam = cameraRef.current;
    const padX = cam.viewW * 0.15;
    const padY = cam.viewH * 0.15;
    const inInnerView =
      focusPoint[0] >= cam.viewX + padX &&
      focusPoint[0] <= cam.viewX + cam.viewW - padX &&
      focusPoint[1] >= cam.viewY + padY &&
      focusPoint[1] <= cam.viewY + cam.viewH - padY;
    if (inInnerView && cam.zoom >= 1.8) return;

    cancelFocusAnim();
    const startZoom = cam.zoom;
    const startPanX = cam.pan.x;
    const startPanY = cam.pan.y;
    const targetZoom = Math.min(16, Math.max(startZoom, 2.0));
    const targetPanX = cam.baseOriginX + cam.baseViewW / 2 - focusPoint[0];
    const targetPanY = cam.baseOriginY + cam.baseViewH / 2 - focusPoint[1];
    const durationMs = 240;
    const startTime = performance.now();

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const ease = 1 - Math.pow(1 - t, 3);
      setZoom(Number((startZoom + (targetZoom - startZoom) * ease).toFixed(4)));
      setPan({
        x: startPanX + (targetPanX - startPanX) * ease,
        y: startPanY + (targetPanY - startPanY) * ease,
      });
      if (t < 1) {
        focusAnimRafRef.current = requestAnimationFrame(step);
      } else {
        focusAnimRafRef.current = null;
      }
    };
    focusAnimRafRef.current = requestAnimationFrame(step);
    return () => cancelFocusAnim();
  }, [focusPoint, isQuad]);

  const clientToWorld = (clientX: number, clientY: number): Point2D => {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const rect = svg.getBoundingClientRect();
    const scale = Math.min(rect.width / viewW, rect.height / viewH);
    const renderedW = viewW * scale;
    const renderedH = viewH * scale;
    const offsetLeft = rect.left + (rect.width - renderedW) / 2;
    const offsetTop = rect.top + (rect.height - renderedH) / 2;
    const wx = viewX + (clientX - offsetLeft) / scale;
    const wy = viewY + (clientY - offsetTop) / scale;
    return [Math.round(wx / 10) * 10, Math.round(wy / 10) * 10];
  };

  // P0-1: Cursor-centered wheel zoom (0.2x ~ 16x) + trackpad two-finger pan vs pinch-to-zoom
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelFocusAnim();
      setContextMenu(null);

      const cam = cameraRef.current;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const viewW1 = cam.baseViewW / cam.zoom;
      const viewH1 = cam.baseViewH / cam.zoom;
      const scale1 = Math.min(rect.width / viewW1, rect.height / viewH1) || 1;

      // Trackpad two-finger pan (non-pinch gesture carrying horizontal deltaX)
      if (!e.ctrlKey && Math.abs(e.deltaX) > 0) {
        const nextPan = {
          x: cam.pan.x - e.deltaX / scale1,
          y: cam.pan.y - e.deltaY / scale1,
        };
        cameraRef.current.pan = nextPan;
        setPan(nextPan);
        return;
      }

      const factor = e.ctrlKey
        ? Math.exp(-e.deltaY * 0.008)
        : e.deltaY < 0
          ? 1.12
          : 0.89;
      const nextZoom = Math.max(0.2, Math.min(16, Number((cam.zoom * factor).toFixed(4))));
      if (nextZoom === cam.zoom) return;

      // Lock world coordinate under cursor: worldBefore === worldAfter
      const viewX1 = cam.baseOriginX + (cam.baseViewW - viewW1) / 2 - cam.pan.x;
      const viewY1 = cam.baseOriginY + (cam.baseViewH - viewH1) / 2 - cam.pan.y;
      const offsetLeft1 = rect.left + (rect.width - viewW1 * scale1) / 2;
      const offsetTop1 = rect.top + (rect.height - viewH1 * scale1) / 2;
      const wx = viewX1 + (e.clientX - offsetLeft1) / scale1;
      const wy = viewY1 + (e.clientY - offsetTop1) / scale1;

      const viewW2 = cam.baseViewW / nextZoom;
      const viewH2 = cam.baseViewH / nextZoom;
      const scale2 = Math.min(rect.width / viewW2, rect.height / viewH2) || 1;
      const offsetLeft2 = rect.left + (rect.width - viewW2 * scale2) / 2;
      const offsetTop2 = rect.top + (rect.height - viewH2 * scale2) / 2;
      const viewX2 = wx - (e.clientX - offsetLeft2) / scale2;
      const viewY2 = wy - (e.clientY - offsetTop2) / scale2;

      const nextPan = {
        x: cam.baseOriginX + (cam.baseViewW - viewW2) / 2 - viewX2,
        y: cam.baseOriginY + (cam.baseViewH - viewH2) / 2 - viewY2,
      };
      cameraRef.current.zoom = nextZoom;
      cameraRef.current.pan = nextPan;
      setZoom(nextZoom);
      setPan(nextPan);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  const getMmPerPx = (): number => {
    const svg = svgRef.current;
    if (!svg) return 12;
    const rect = svg.getBoundingClientRect();
    const scale = Math.min(rect.width / viewW, rect.height / viewH);
    return scale > 0 ? 1 / scale : 12;
  };

  const snapSegments = useMemo<SnapSegment[]>(() => {
    const segs: SnapSegment[] = base.walls.map((w) => ({
      start: w.start,
      end: w.end,
      thickness: w.thickness,
    }));
    if (activeProposal?.new_walls) {
      for (const nw of activeProposal.new_walls) {
        segs.push({ start: nw.start, end: nw.end, thickness: nw.thickness });
      }
    }
    for (const b of base.beams) {
      segs.push({ start: b.start, end: b.end, thickness: b.width_lk });
    }
    return segs;
  }, [base.walls, base.beams, activeProposal?.new_walls]);

  // Track Spacebar pan, O key underlay quick-peek, G grid, 0/Shift+1 fit, +/- zoom, and P1-2 direct numeric input
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      return (
        el.tagName === 'INPUT' ||
        el.tagName === 'TEXTAREA' ||
        el.tagName === 'SELECT' ||
        el.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        if (!isSpacePressedRef.current) {
          isSpacePressedRef.current = true;
          setIsSpacePressed(true);
        }
        return;
      }

      // P2-2: Tab cycles through overlapping entities under cursor
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey && !draftWallStart && !isQuad) {
        const pos = lastClientPosRef.current;
        if (pos && typeof window.document.elementsFromPoint === 'function') {
          const els = window.document.elementsFromPoint(pos.x, pos.y);
          const candidates: NonNullSelectedEntity[] = [];
          for (const el of els) {
            const host = el.closest?.('[data-select-entity]');
            const raw = host?.getAttribute('data-select-entity');
            if (!raw) continue;
            try {
              const parsed = JSON.parse(raw) as NonNullSelectedEntity;
              if (
                parsed &&
                typeof parsed === 'object' &&
                'kind' in parsed &&
                !candidates.some((c) => isSameSelectedEntity(c, parsed))
              ) {
                candidates.push(parsed);
              }
            } catch {
              // Ignore malformed attribute
            }
          }
          if (candidates.length > 1) {
            e.preventDefault();
            const curIdx = candidates.findIndex((c) => isSameSelectedEntity(c, selectedEntity));
            const nextEnt = candidates[(curIdx + 1) % candidates.length];
            onSelectEntity(nextEnt);
            return;
          }
        }
      }

      // P1-2: Direct numeric length input while drafting a wall/beam
      if (draftWallStart && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (/^[0-9]$/.test(e.key) && draftNumericBuffer.length < 5) {
          e.preventDefault();
          setDraftNumericBuffer((prev) => prev + e.key);
          return;
        }
        if (e.key === 'Backspace' && draftNumericBuffer.length > 0) {
          e.preventDefault();
          setDraftNumericBuffer((prev) => prev.slice(0, -1));
          return;
        }
        if (e.key === 'Enter' && draftNumericBuffer.length > 0) {
          e.preventDefault();
          const targetLen = Number(draftNumericBuffer);
          if (Number.isFinite(targetLen) && targetLen >= 300 && targetLen <= 50000) {
            const refEnd = geoSnapResult?.point || cursorWorld;
            const exactEnd = projectPointAtExactLength(draftWallStart, refEnd, targetLen);
            if (activeTool === 'draw_new_wall') {
              onAddNewWall(draftWallStart, exactEnd);
              setDraftWallStart(exactEnd);
            } else if (activeTool === 'draw_beam') {
              onAddBeam?.(draftWallStart, exactEnd);
              setDraftWallStart(null);
            } else {
              onAddWall(draftWallStart, exactEnd);
              setDraftWallStart(exactEnd);
            }
          }
          setDraftNumericBuffer('');
          return;
        }
      }

      // P1-4: O key for underlay quick-peek / opacity cycling (frees V for Select tool)
      if ((e.key === 'o' || e.key === 'O') && !e.ctrlKey && !e.metaKey && !e.altKey && effectiveOverlayUrl) {
        if (e.repeat) return;
        vKeyStateRef.current = {
          downAt: Date.now(),
          prevShow: showOverlay,
          prevOpacity: overlayOpacity,
        };
        setShowOverlay(true);
        setOverlayOpacity(0.65);
        return;
      }

      // P1-4: G toggle grid, 0 / Shift+1 fit to screen, +/- zoom
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key === 'g' || e.key === 'G') {
          e.preventDefault();
          setShowGrid((g) => !g);
          return;
        }
        if (e.key === '0' || (e.shiftKey && (e.key === '!' || e.code === 'Digit1'))) {
          e.preventDefault();
          cancelFocusAnim();
          setZoom(1);
          setPan({ x: 0, y: 0 });
          return;
        }
        if (e.key === '=' || e.key === '+') {
          e.preventDefault();
          setZoom((z) => Math.min(16, Number((z * 1.2).toFixed(2))));
          return;
        }
        if (e.key === '-' || e.key === '_') {
          e.preventDefault();
          setZoom((z) => Math.max(0.2, Number((z * 0.83).toFixed(2))));
          return;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        if (isSpacePressedRef.current) {
          isSpacePressedRef.current = false;
          setIsSpacePressed(false);
        }
        return;
      }
      if (e.key === 'o' || e.key === 'O') {
        const st = vKeyStateRef.current;
        if (!st) return;
        vKeyStateRef.current = null;
        const heldMs = Date.now() - st.downAt;
        if (heldMs > 180) {
          setShowOverlay(st.prevShow);
          setOverlayOpacity(st.prevOpacity);
        } else {
          if (!st.prevShow) {
            setShowOverlay(true);
            setOverlayOpacity(0.35);
          } else if (st.prevOpacity < 0.48) {
            setShowOverlay(true);
            setOverlayOpacity(0.6);
          } else {
            setShowOverlay(false);
            setOverlayOpacity(0.35);
          }
        }
      }
    };

    const onWindowBlur = () => {
      if (isSpacePressedRef.current) {
        isSpacePressedRef.current = false;
        setIsSpacePressed(false);
      }
      if (vKeyStateRef.current) {
        setShowOverlay(vKeyStateRef.current.prevShow);
        setOverlayOpacity(vKeyStateRef.current.prevOpacity);
        vKeyStateRef.current = null;
      }
      setIsPanning(false);
      panPointerIdRef.current = null;
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    effectiveOverlayUrl,
    showOverlay,
    overlayOpacity,
    draftWallStart,
    draftNumericBuffer,
    geoSnapResult,
    cursorWorld,
    activeTool,
    onAddWall,
    onAddNewWall,
    onAddBeam,
  ]);

  // Close shortcuts popover on outside click or Escape
  useEffect(() => {
    if (!showShortcuts) return;
    const onPointerDownOutside = (e: MouseEvent) => {
      if (shortcutsRef.current && !shortcutsRef.current.contains(e.target as Node)) {
        setShowShortcuts(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowShortcuts(false);
    };
    window.addEventListener('mousedown', onPointerDownOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onPointerDownOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [showShortcuts]);

  // Sync 2D drag state to viewport store (pauses 3D split rebuild during active drag)
  // with window-level pointerup / pointercancel / blur / Escape safety handlers (P0-5)
  useEffect(() => {
    if (!dragState) {
      useViewportStore.getState().setIsDragging2D(false);
      return;
    }

    const commitAndRelease = () => {
      dragOriginRef.current.activated = false;
      setDragState(null);
      setSnapGuides([]);
      useBimStore.getState().endDragHistory();
      useViewportStore.getState().setIsDragging2D(false);
    };

    const cancelAndRevert = () => {
      dragOriginRef.current.activated = false;
      useBimStore.getState().cancelDragHistory();
      setDragState(null);
      setSnapGuides([]);
      useViewportStore.getState().setIsDragging2D(false);
    };

    const onEscDuringDrag = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelAndRevert();
      }
    };

    window.addEventListener('pointerup', commitAndRelease);
    window.addEventListener('pointercancel', cancelAndRevert);
    window.addEventListener('blur', cancelAndRevert);
    window.addEventListener('keydown', onEscDuringDrag, { capture: true });
    return () => {
      window.removeEventListener('pointerup', commitAndRelease);
      window.removeEventListener('pointercancel', cancelAndRevert);
      window.removeEventListener('blur', cancelAndRevert);
      window.removeEventListener('keydown', onEscDuringDrag, { capture: true });
      useViewportStore.getState().setIsDragging2D(false);
    };
  }, [dragState]);

  // P0-5: Hierarchical Escape for active draft wall/beam segment or 2-point ruler (keeps tool active)
  useEffect(() => {
    if (!draftWallStart && !scaleCalibA && !scaleCalibB) return;
    const onEscDraft = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (draftWallStart) {
        e.preventDefault();
        setDraftWallStart(null);
        return;
      }
      if (scaleCalibA || scaleCalibB) {
        e.preventDefault();
        setScaleCalibA(null);
        setScaleCalibB(null);
      }
    };
    window.addEventListener('keydown', onEscDraft, { capture: true });
    return () => window.removeEventListener('keydown', onEscDraft, { capture: true });
  }, [draftWallStart, scaleCalibA, scaleCalibB]);

  // Close canvas right-click context menu on outside interaction or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const onPointerDownOutside = (e: PointerEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDownOutside);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('pointerdown', onPointerDownOutside);
      window.removeEventListener('keydown', onEsc);
    };
  }, [contextMenu]);

  // Active solid walls for magnetic furniture-to-wall snapping (partial-wall demolition aware)
  const activeSolidWalls = useMemo(() => {
    return getActiveWallSegments(base, activeProposal, { includeNewWalls: true }).map((seg) => ({
      start: seg.start,
      end: seg.end,
      thickness: seg.thickness,
    }));
  }, [base, activeProposal]);

  // Spec 2: On-Canvas Click-to-Edit Witness Dimensions for selected Wall / Opening / Furniture
  const witnessItems = useWitnessDimensions({
    selectedEntity,
    base,
    activeProposal,
    activeSolidWalls,
    isBaselineLocked,
    isReadOnlyDesignOriginal,
    isQuad,
    mmPerPx: getMmPerPx(),
  });

  useEffect(() => {
    setActiveWitnessEdit(null);
  }, [selectedEntity]);

  const snapFurnitureCenter = (
    rawCenter: Point2D,
    width: number,
    depth: number,
    rotationDeg: number,
    excludeIndex?: number
  ): { center: Point2D; guides: { axis: 'x' | 'y'; pos: number }[] } => {
    const rad = ((rotationDeg % 360) * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const halfW = (width * cos + depth * sin) / 2;
    const halfH = (width * sin + depth * cos) / 2;

    const WALL_SNAP_MM = 140;
    const FURN_SNAP_MM = 100;
    const WALL_CLEARANCE = 20;

    let bestX = Math.round(rawCenter[0] / 50) * 50;
    let bestY = Math.round(rawCenter[1] / 50) * 50;
    let bestDx = WALL_SNAP_MM + 1;
    let bestDy = WALL_SNAP_MM + 1;
    let guideX: number | null = null;
    let guideY: number | null = null;

    // 1. Magnetic snap to active solid walls (flush with 20mm clearance)
    for (const w of activeSolidWalls) {
      const isVertical = Math.abs(w.start[0] - w.end[0]) <= 30;
      const isHorizontal = Math.abs(w.start[1] - w.end[1]) <= 30;
      if (isVertical) {
        const wx = (w.start[0] + w.end[0]) / 2;
        const wMinY = Math.min(w.start[1], w.end[1]);
        const wMaxY = Math.max(w.start[1], w.end[1]);
        if (rawCenter[1] + halfH >= wMinY - 150 && rawCenter[1] - halfH <= wMaxY + 150) {
          const rightFace = wx + w.thickness / 2 + WALL_CLEARANCE;
          const leftFace = wx - w.thickness / 2 - WALL_CLEARANCE;
          const candRight = rightFace + halfW;
          const candLeft = leftFace - halfW;
          const dRight = Math.abs(rawCenter[0] - candRight);
          if (dRight < bestDx) {
            bestDx = dRight;
            bestX = candRight;
            guideX = rightFace;
          }
          const dLeft = Math.abs(rawCenter[0] - candLeft);
          if (dLeft < bestDx) {
            bestDx = dLeft;
            bestX = candLeft;
            guideX = leftFace;
          }
        }
      }
      if (isHorizontal) {
        const wy = (w.start[1] + w.end[1]) / 2;
        const wMinX = Math.min(w.start[0], w.end[0]);
        const wMaxX = Math.max(w.start[0], w.end[0]);
        if (rawCenter[0] + halfW >= wMinX - 150 && rawCenter[0] - halfW <= wMaxX + 150) {
          const bottomFace = wy + w.thickness / 2 + WALL_CLEARANCE;
          const topFace = wy - w.thickness / 2 - WALL_CLEARANCE;
          const candBottom = bottomFace + halfH;
          const candTop = topFace - halfH;
          const dBottom = Math.abs(rawCenter[1] - candBottom);
          if (dBottom < bestDy) {
            bestDy = dBottom;
            bestY = candBottom;
            guideY = bottomFace;
          }
          const dTop = Math.abs(rawCenter[1] - candTop);
          if (dTop < bestDy) {
            bestDy = dTop;
            bestY = candTop;
            guideY = topFace;
          }
        }
      }
    }

    // 2. Magnetic center & edge alignment to nearby furniture blocks
    const others = activeProposal?.furniture_blocks || [];
    for (let j = 0; j < others.length; j++) {
      if (j === excludeIndex) continue;
      const o = others[j];
      const oRad = ((o.rotation_deg % 360) * Math.PI) / 180;
      const oHalfW = (o.width * Math.abs(Math.cos(oRad)) + o.depth * Math.abs(Math.sin(oRad))) / 2;
      const oHalfH = (o.width * Math.abs(Math.sin(oRad)) + o.depth * Math.abs(Math.cos(oRad))) / 2;
      const ox = o.insert_point[0];
      const oy = o.insert_point[1];

      const xCandidates: { cx: number; guide: number }[] = [
        { cx: ox, guide: ox },
        { cx: ox - oHalfW + halfW, guide: ox - oHalfW },
        { cx: ox + oHalfW - halfW, guide: ox + oHalfW },
        { cx: ox + oHalfW + 20 + halfW, guide: ox + oHalfW + 10 },
        { cx: ox - oHalfW - 20 - halfW, guide: ox - oHalfW - 10 },
      ];
      for (const c of xCandidates) {
        const d = Math.abs(rawCenter[0] - c.cx);
        if (d < Math.min(bestDx, FURN_SNAP_MM)) {
          bestDx = d;
          bestX = c.cx;
          guideX = c.guide;
        }
      }

      const yCandidates: { cy: number; guide: number }[] = [
        { cy: oy, guide: oy },
        { cy: oy - oHalfH + halfH, guide: oy - oHalfH },
        { cy: oy + oHalfH - halfH, guide: oy + oHalfH },
        { cy: oy + oHalfH + 20 + halfH, guide: oy + oHalfH + 10 },
        { cy: oy - oHalfH - 20 - halfH, guide: oy - oHalfH - 10 },
      ];
      for (const c of yCandidates) {
        const d = Math.abs(rawCenter[1] - c.cy);
        if (d < Math.min(bestDy, FURN_SNAP_MM)) {
          bestDy = d;
          bestY = c.cy;
          guideY = c.guide;
        }
      }
    }

    const guides: { axis: 'x' | 'y'; pos: number }[] = [];
    if (guideX !== null) guides.push({ axis: 'x', pos: Math.round(guideX) });
    if (guideY !== null) guides.push({ axis: 'y', pos: Math.round(guideY) });
    return { center: [Math.round(bestX), Math.round(bestY)], guides };
  };

  const startPan = (e: React.PointerEvent<SVGSVGElement>) => {
    cancelFocusAnim();
    setIsPanning(true);
    panPointerIdRef.current = e.pointerId;
    panOrigin.current = { clientX: e.clientX, clientY: e.clientY, panX: pan.x, panY: pan.y };
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }
  };

  const handlePointerDownCapture = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button === 2) {
      // Prevent right-button pointerdown from triggering entity drag or background deselect;
      // onContextMenu handles right-click hit selection and menu presentation.
      e.stopPropagation();
      return;
    }
    // Space + Left Mouse or Middle Mouse always grabs and pans the canvas above all entities
    // (P1-5: Alt + Left is released so Alt+Drag duplicates entities)
    if ((isSpacePressedRef.current && e.button === 0) || e.button === 1) {
      e.stopPropagation();
      e.preventDefault();
      setContextMenu(null);
      suppressNextClickRef.current = true;
      startPan(e);
    }
  };

  const handleSvgContextMenu = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isQuad) return;
    e.preventDefault();
    const worldPt = clientToWorld(e.clientX, e.clientY);
    const hitEl = (e.target as Element | null)?.closest?.('[data-select-entity]');
    if (hitEl) {
      const raw = hitEl.getAttribute('data-select-entity');
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as Exclude<SelectedEntity, null>;
          if (parsed && typeof parsed === 'object' && 'kind' in parsed) {
            onSelectEntity(parsed);
          }
        } catch {
          // Ignore malformed attribute
        }
      }
    }

    const rect = containerRef.current?.getBoundingClientRect();
    const menuW = 220;
    const menuH = 224;
    const rawX = rect ? e.clientX - rect.left : e.clientX;
    const rawY = rect ? e.clientY - rect.top : e.clientY;
    const x = rect ? Math.max(8, Math.min(rawX, rect.width - menuW - 8)) : rawX;
    const y = rect ? Math.max(8, Math.min(rawY, rect.height - menuH - 8)) : rawY;
    setContextMenu({ x, y, worldPt });
  };

  const handleClickCapture = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isSpacePressedRef.current || suppressNextClickRef.current) {
      e.stopPropagation();
      e.preventDefault();
      suppressNextClickRef.current = false;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const worldPt = clientToWorld(e.clientX, e.clientY);

    // Quad mode pans on left drag
    if (e.button === 0 && isQuad) {
      startPan(e);
      return;
    }

    if (activeTool === 'place_furniture' && activeProposal && !isQuad && e.button === 0) {
      const def = getBlockDefinition(pendingFurnitureBlock);
      const { center } = snapFurnitureCenter(
        worldPt,
        def.defaultWidth,
        def.defaultDepth,
        pendingFurnitureRotation
      );
      onPlaceFurnitureAt(pendingFurnitureBlock, center, pendingFurnitureRotation);
      // Spec 3: One-Shot placement auto-returns to select (hold Shift for continuous placement)
      if (!e.shiftKey) onSelectTool?.('select');
      return;
    }

    if (activeTool === 'place_mep_point' && activeProposal && !isQuad && e.button === 0) {
      const snapRadius = pendingMepKind === 'drain_outlet' ? 120 : 280;
      const { point } = snapPointToNearestWall(worldPt, base, activeProposal, snapRadius);
      onAddMepPointAt(pendingMepKind, point);
      if (!e.shiftKey) onSelectTool?.('select');
      return;
    }

    if (activeTool === 'place_hvac_vent' && activeProposal && !isQuad && e.button === 0 && onAddHvacVentAt) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddHvacVentAt(pendingHvacKind, snapped);
      if (!e.shiftKey) onSelectTool?.('select');
      return;
    }

    if (activeTool === 'place_luminaire' && activeProposal && !isQuad && e.button === 0 && onAddLuminaireAt) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddLuminaireAt(pendingLuminaireKind, snapped);
      if (!e.shiftKey) onSelectTool?.('select');
      return;
    }

    if (activeTool === 'calibrate_scale' && !isQuad && e.button === 0) {
      const snapped: Point2D = [Math.round(worldPt[0] / 10) * 10, Math.round(worldPt[1] / 10) * 10];
      if (!scaleCalibA) {
        setScaleCalibA(snapped);
      } else if (!scaleCalibB) {
        setScaleCalibB(snapped);
      } else {
        setScaleCalibA(snapped);
        setScaleCalibB(null);
      }
      return;
    }

    if (
      ((activeTool === 'draw_wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) ||
        (activeTool === 'draw_beam' && Boolean(onAddBeam)) ||
        (activeTool === 'draw_new_wall' &&
          activeProposal &&
          (sheetMode === 'construction' || sheetMode === 'layout'))) &&
      !isQuad &&
      e.button === 0
    ) {
      const snap = computeGeometricSnap(worldPt, snapSegments, {
        mmPerPx: getMmPerPx(),
        anchorPoint: draftWallStart,
        orthoLock: e.shiftKey,
        disableSnap: e.metaKey || e.ctrlKey,
        gridStepMm: 50,
      });
      if (!draftWallStart) {
        setDraftWallStart(snap.point);
        setDraftNumericBuffer('');
      } else {
        const endPt = snap.point;
        if (wallLengthMm(draftWallStart, endPt) >= 300) {
          if (activeTool === 'draw_new_wall') {
            onAddNewWall(draftWallStart, endPt);
            // P1-1: Continuous polyline wall drawing (Esc to end chain)
            setDraftWallStart(endPt);
          } else if (activeTool === 'draw_beam') {
            onAddBeam?.(draftWallStart, endPt);
            setDraftWallStart(null);
          } else {
            onAddWall(draftWallStart, endPt);
            setDraftWallStart(endPt);
          }
          setDraftNumericBuffer('');
        } else {
          setDraftWallStart(null);
          setDraftNumericBuffer('');
        }
      }
      return;
    }

    if (activeTool === 'add_mep' && !isQuad && e.button === 0) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddMepNode(snapped);
      if (!e.shiftKey) onSelectTool?.('select');
      return;
    }

    if (
      activeTool === 'add_room' &&
      !isQuad &&
      !isBaselineLocked &&
      !isReadOnlyDesignOriginal &&
      e.button === 0 &&
      onAddRoom
    ) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddRoom(snapped);
      return;
    }

    // P1-3: Background left-drag starts Marquee Selection (L->R Window / R->L Crossing) in select mode
    if (e.target === svgRef.current || (e.target as HTMLElement).dataset.bg === 'true') {
      if (e.button === 0 && activeTool === 'select' && !isQuad) {
        setMarqueeBox({
          start: worldPt,
          end: worldPt,
          startClientX: e.clientX,
          startClientY: e.clientY,
        });
      } else {
        onSelectEntity(null);
        startPan(e);
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    lastClientPosRef.current = { x: e.clientX, y: e.clientY };
    const worldPt = clientToWorld(e.clientX, e.clientY);
    setCursorWorld(worldPt);
    if (!cursorInCanvas) setCursorInCanvas(true);

    if (isPanning && svgRef.current) {
      const rect = svgRef.current.getBoundingClientRect();
      const scale = Math.min(rect.width / viewW, rect.height / viewH) || 1;
      const dxWorld = (e.clientX - panOrigin.current.clientX) / scale;
      const dyWorld = (e.clientY - panOrigin.current.clientY) / scale;
      setPan({ x: panOrigin.current.panX + dxWorld, y: panOrigin.current.panY + dyWorld });
      return;
    }

    // P1-3: Update Marquee Selection Box
    if (marqueeBox) {
      setMarqueeBox((prev) => (prev ? { ...prev, end: worldPt } : null));
      return;
    }

    // P1-1: Live geometric snap preview while drafting a wall / beam
    if (
      (activeTool === 'draw_wall' || activeTool === 'draw_new_wall' || activeTool === 'draw_beam') &&
      !isQuad
    ) {
      const snap = computeGeometricSnap(worldPt, snapSegments, {
        mmPerPx: getMmPerPx(),
        anchorPoint: draftWallStart,
        orthoLock: e.shiftKey,
        disableSnap: e.metaKey || e.ctrlKey,
        gridStepMm: 50,
      });
      setGeoSnapResult(snap);
      return;
    }

    if (activeTool === 'place_furniture' && activeProposal && !isQuad) {
      const def = getBlockDefinition(pendingFurnitureBlock);
      const { guides } = snapFurnitureCenter(
        worldPt,
        def.defaultWidth,
        def.defaultDepth,
        pendingFurnitureRotation
      );
      setSnapGuides(guides);
      return;
    }

    if (dragState && !isQuad) {
      const isAltDup = Boolean('duplicateOnDrop' in dragState && dragState.duplicateOnDrop);
      if (!dragOriginRef.current.activated) {
        const distPx = Math.hypot(
          e.clientX - dragOriginRef.current.clientX,
          e.clientY - dragOriginRef.current.clientY
        );
        if (distPx < 4) return;
        dragOriginRef.current.activated = true;
        if (isAltDup) {
          setAltDupActive(true);
        } else {
          onBeginDragHistory();
          useViewportStore.getState().setIsDragging2D(true);
          if (dragState.kind === 'wall_end' || dragState.kind === 'wall_body') {
            wallTopologySnapRef.current = captureWallDragTopology(
              useBimStore.getState().doc.base_structure,
              dragState.wallId,
              dragState.kind,
              dragState.kind === 'wall_end' ? dragState.which : undefined
            );
          }
        }
      }
      const mmPerPxNow = getMmPerPx();
      const disableSnap = e.metaKey || e.ctrlKey;
      const orthoLock = e.shiftKey;

      if (dragState.kind === 'wall_end' && !isBaselineLocked) {
        const topoSnap = wallTopologySnapRef.current;
        const w = wallMap.get(dragState.wallId);
        const otherPt = topoSnap
          ? dragState.which === 'start'
            ? topoSnap.origEnd
            : topoSnap.origStart
          : w
            ? dragState.which === 'start'
              ? w.end
              : w.start
            : null;
        const selfPt = topoSnap
          ? dragState.which === 'start'
            ? topoSnap.origStart
            : topoSnap.origEnd
          : w
            ? w[dragState.which]
            : null;
        const snap = computeGeometricSnap(worldPt, snapSegments, {
          mmPerPx: mmPerPxNow,
          anchorPoint: otherPt,
          excludePoint: selfPt,
          orthoLock,
          disableSnap,
          gridStepMm: 50,
        });
        setGeoSnapResult(snap);
        if (topoSnap && otherPt) {
          const nextStart = dragState.which === 'start' ? snap.point : topoSnap.origStart;
          const nextEnd = dragState.which === 'end' ? snap.point : topoSnap.origEnd;
          const res = applyAutoWeldedWallDrag(
            useBimStore.getState().doc.base_structure,
            topoSnap,
            nextStart,
            nextEnd,
            e.altKey
          );
          setWeldedCornerPoints(res.weldedPoints);
          if (res.blockedByOpening) {
            setLiveDragHud({
              x: (otherPt[0] + snap.point[0]) / 2,
              y: (otherPt[1] + snap.point[1]) / 2,
              text: '门洞空间不足（已锁定）',
            });
          } else {
            useBimStore.getState().updateDocDuringDrag((prev) => ({
              ...prev,
              base_structure: res.base,
            }));
            const segLen = Math.round(wallLengthMm(nextStart, nextEnd));
            const ang = Math.round(
              (Math.atan2(nextEnd[1] - nextStart[1], nextEnd[0] - nextStart[0]) * 180) / Math.PI
            );
            setLiveDragHud({
              x: (nextStart[0] + nextEnd[0]) / 2,
              y: (nextStart[1] + nextEnd[1]) / 2,
              text: e.altKey
                ? `独立拆离 · L ${segLen} mm`
                : `L ${segLen} mm · ${ang}°${res.weldedPoints.length > 0 ? ' · 墙角联动' : ''}`,
            });
          }
        } else {
          onUpdateWallEndpoint(dragState.wallId, dragState.which, snap.point);
        }
      } else if (dragState.kind === 'wall_body' && !isBaselineLocked && onTranslateWall) {
        const rawDx = worldPt[0] - dragState.originWorld[0];
        const rawDy = worldPt[1] - dragState.originWorld[1];
        const dx = orthoLock ? (Math.abs(rawDx) >= Math.abs(rawDy) ? rawDx : 0) : rawDx;
        const dy = orthoLock ? (Math.abs(rawDx) >= Math.abs(rawDy) ? 0 : rawDy) : rawDy;
        const { start, end } = translateWallSegment(dragState.origStart, dragState.origEnd, dx, dy);
        const topoSnap = wallTopologySnapRef.current;
        if (topoSnap) {
          const res = applyAutoWeldedWallDrag(
            useBimStore.getState().doc.base_structure,
            topoSnap,
            start,
            end,
            e.altKey
          );
          setWeldedCornerPoints(res.weldedPoints);
          if (res.blockedByOpening) {
            setLiveDragHud({
              x: (start[0] + end[0]) / 2,
              y: (start[1] + end[1]) / 2,
              text: '邻墙门洞空间不足',
            });
          } else {
            useBimStore.getState().updateDocDuringDrag((prev) => ({
              ...prev,
              base_structure: res.base,
            }));
            const dXmm = Math.round(start[0] - dragState.origStart[0]);
            const dYmm = Math.round(start[1] - dragState.origStart[1]);
            setLiveDragHud({
              x: (start[0] + end[0]) / 2,
              y: (start[1] + end[1]) / 2,
              text: e.altKey
                ? `独立平移 ΔX ${dXmm >= 0 ? '+' : ''}${dXmm} · ΔY ${dYmm >= 0 ? '+' : ''}${dYmm}`
                : `ΔX ${dXmm >= 0 ? '+' : ''}${dXmm} · ΔY ${dYmm >= 0 ? '+' : ''}${dYmm} mm${res.weldedPoints.length > 0 ? ' · 联动' : ''}`,
            });
          }
        } else {
          onTranslateWall(dragState.wallId, start, end);
        }
      } else if (dragState.kind === 'opening_move' && !isBaselineLocked && onUpdateOpeningDrag) {
        const hostWall = wallMap.get(dragState.wallId);
        const op = base.openings.find((o) => o.id === dragState.openingId);
        if (hostWall && op) {
          const nextOffset = moveOpeningOnWall(hostWall, op, worldPt, dragState.grabOffsetOnWall);
          onUpdateOpeningDrag(op.id, { offset_from_start: nextOffset });
        }
      } else if (dragState.kind === 'opening_resize' && !isBaselineLocked && onUpdateOpeningDrag) {
        const hostWall = wallMap.get(dragState.wallId);
        const op = base.openings.find((o) => o.id === dragState.openingId);
        if (hostWall && op) {
          const next = resizeOpeningOnWall(hostWall, op, dragState.side, worldPt);
          onUpdateOpeningDrag(op.id, next);
        }
      } else if (dragState.kind === 'beam_end' && onUpdateBeamEndpoint) {
        const b = base.beams.find((x) => x.id === dragState.beamId);
        const otherPt = b ? (dragState.which === 'start' ? b.end : b.start) : null;
        const snap = computeGeometricSnap(worldPt, snapSegments, {
          mmPerPx: mmPerPxNow,
          anchorPoint: otherPt,
          excludePoint: b ? b[dragState.which] : null,
          orthoLock,
          disableSnap,
          gridStepMm: 50,
        });
        setGeoSnapResult(snap);
        onUpdateBeamEndpoint(dragState.beamId, dragState.which, snap.point);
      } else if (dragState.kind === 'mep_node' && onMoveMepNode) {
        const snapped: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        onMoveMepNode(dragState.mepId, snapped);
      } else if (dragState.kind === 'room_vertex' && !isBaselineLocked && onUpdateRoomPolygon) {
        const room = base.rooms.find((r) => r.id === dragState.roomId);
        if (room && dragState.vertexIndex >= 0 && dragState.vertexIndex < room.polygon.length) {
          const snap = computeGeometricSnap(worldPt, snapSegments, {
            mmPerPx: mmPerPxNow,
            disableSnap,
            gridStepMm: 50,
          });
          setGeoSnapResult(snap);
          const nextPoly = room.polygon.map((pt, idx) =>
            idx === dragState.vertexIndex ? snap.point : pt
          );
          onUpdateRoomPolygon(room.id, nextPoly, true);
        }
      } else if (dragState.kind === 'new_wall_end') {
        const nw = activeProposal?.new_walls[dragState.index];
        const otherPt = nw ? (dragState.which === 'start' ? nw.end : nw.start) : null;
        const snap = computeGeometricSnap(worldPt, snapSegments, {
          mmPerPx: mmPerPxNow,
          anchorPoint: otherPt,
          excludePoint: nw ? nw[dragState.which] : null,
          orthoLock,
          disableSnap,
          gridStepMm: 50,
        });
        setGeoSnapResult(snap);
        onUpdateNewWallEndpoint(dragState.index, dragState.which, snap.point);
        if (otherPt) {
          const segLen = Math.round(wallLengthMm(otherPt, snap.point));
          setLiveDragHud({
            x: (otherPt[0] + snap.point[0]) / 2,
            y: (otherPt[1] + snap.point[1]) / 2,
            text: `新墙 L ${segLen} mm`,
          });
        }
      } else if (dragState.kind === 'furniture' && activeProposal) {
        const furn = activeProposal.furniture_blocks[dragState.index];
        const rawCenter: Point2D = [worldPt[0] - dragState.offsetX, worldPt[1] - dragState.offsetY];
        if (furn) {
          const { center, guides } = disableSnap
            ? { center: [Math.round(rawCenter[0]), Math.round(rawCenter[1])] as Point2D, guides: [] }
            : snapFurnitureCenter(
                rawCenter,
                furn.width,
                furn.depth,
                furn.rotation_deg,
                isAltDup ? undefined : dragState.index
              );
          setSnapGuides(guides);
          if (isAltDup) {
            altDupPosRef.current = center;
            setLiveDragHud({
              x: center[0],
              y: center[1],
              text: `复制放置 · ${center[0]}, ${center[1]} mm`,
            });
          } else {
            onMoveFurniture(dragState.index, center);
            setLiveDragHud({
              x: center[0],
              y: center[1],
              text: `${center[0]}, ${center[1]} mm`,
            });
          }
        }
      } else if (dragState.kind === 'mep_point' && activeProposal) {
        const mp = (activeProposal.mep_points || [])[dragState.index];
        const snapRadius = mp?.kind === 'drain_outlet' ? 120 : 280;
        const { point } = disableSnap
          ? { point: [Math.round(worldPt[0]), Math.round(worldPt[1])] as Point2D }
          : snapPointToNearestWall(worldPt, base, activeProposal, snapRadius);
        if (isAltDup) {
          altDupPosRef.current = point;
          setLiveDragHud({
            x: point[0],
            y: point[1],
            text: `复制点位 · ${point[0]}, ${point[1]} mm`,
          });
        } else {
          onMoveMepPoint(dragState.index, point);
        }
      } else if (dragState.kind === 'hvac_vent' && onMoveHvacVent) {
        const snapped: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        if (isAltDup) {
          altDupPosRef.current = snapped;
          setLiveDragHud({ x: snapped[0], y: snapped[1], text: `复制风口 · ${snapped[0]}, ${snapped[1]}` });
        } else {
          onMoveHvacVent(dragState.index, snapped);
        }
      } else if (dragState.kind === 'luminaire' && onMoveLuminaire) {
        const nextPos: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        if (isAltDup) {
          altDupPosRef.current = nextPos;
          setLiveDragHud({ x: nextPos[0], y: nextPos[1], text: `复制灯具 · ${nextPos[0]}, ${nextPos[1]}` });
        } else {
          const nextEnd: Point2D | undefined =
            dragState.endDx !== undefined && dragState.endDy !== undefined
              ? [nextPos[0] + dragState.endDx, nextPos[1] + dragState.endDy]
              : undefined;
          onMoveLuminaire(dragState.index, nextPos, nextEnd);
        }
      } else if (dragState.kind === 'luminaire_end' && activeProposal?.ceiling_plan && onMoveLuminaire) {
        const lt = activeProposal.ceiling_plan.luminaires[dragState.index];
        if (lt && lt.end_position) {
          const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
          if (dragState.which === 'start') {
            onMoveLuminaire(dragState.index, snapped, lt.end_position);
          } else {
            onMoveLuminaire(dragState.index, lt.position, snapped);
          }
        }
      } else if (dragState.kind === 'lighting_switch' && onMoveLightingSwitch) {
        const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
        onMoveLightingSwitch(dragState.circuitIndex, dragState.switchIndex, snapped);
      } else if (dragState.kind === 'paving_start' && onMovePavingStartPoint) {
        const snapped: Point2D = [Math.round(worldPt[0] / 25) * 25, Math.round(worldPt[1] / 25) * 25];
        onMovePavingStartPoint(dragState.zoneIndex, snapped);
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (panPointerIdRef.current !== null) {
      try {
        if (svgRef.current?.hasPointerCapture(panPointerIdRef.current)) {
          svgRef.current.releasePointerCapture(panPointerIdRef.current);
        }
      } catch {
        // Ignore
      }
      panPointerIdRef.current = null;
    }

    // P1-3: Finalize Marquee Box Selection (L->R Window enclosed / R->L Crossing intersecting)
    if (marqueeBox) {
      const box = marqueeBox;
      setMarqueeBox(null);
      const distPx = Math.hypot(e.clientX - box.startClientX, e.clientY - box.startClientY);
      if (distPx < 4) {
        if (!e.shiftKey) onSelectEntity(null);
      } else {
        const isCrossing = box.end[0] < box.start[0];
        const minX = Math.min(box.start[0], box.end[0]);
        const maxX = Math.max(box.start[0], box.end[0]);
        const minY = Math.min(box.start[1], box.end[1]);
        const maxY = Math.max(box.start[1], box.end[1]);
        const ptInBox = (p: Point2D) => p[0] >= minX && p[0] <= maxX && p[1] >= minY && p[1] <= maxY;
        const rectMatch = (x1: number, y1: number, x2: number, y2: number) =>
          isCrossing
            ? x2 >= minX && x1 <= maxX && y2 >= minY && y1 <= maxY
            : x1 >= minX && x2 <= maxX && y1 >= minY && y2 <= maxY;

        const hits: NonNullSelectedEntity[] = [];
        if (workflowStage === 'base' && !isBaselineLocked) {
          for (const w of base.walls) {
            if (
              rectMatch(
                Math.min(w.start[0], w.end[0]),
                Math.min(w.start[1], w.end[1]),
                Math.max(w.start[0], w.end[0]),
                Math.max(w.start[1], w.end[1])
              )
            ) {
              hits.push({ kind: 'wall', id: w.id });
            }
          }
          for (const b of base.beams) {
            if (
              rectMatch(
                Math.min(b.start[0], b.end[0]),
                Math.min(b.start[1], b.end[1]),
                Math.max(b.start[0], b.end[0]),
                Math.max(b.start[1], b.end[1])
              )
            ) {
              hits.push({ kind: 'beam', id: b.id });
            }
          }
          for (const m of base.mep_nodes) {
            if (ptInBox(m.center)) hits.push({ kind: 'mep', id: m.id });
          }
        } else if (activeProposal && !isReadOnlyDesignOriginal) {
          if (sheetMode === 'layout' || sheetMode === 'construction') {
            activeProposal.new_walls.forEach((nw, index) => {
              if (
                rectMatch(
                  Math.min(nw.start[0], nw.end[0]),
                  Math.min(nw.start[1], nw.end[1]),
                  Math.max(nw.start[0], nw.end[0]),
                  Math.max(nw.start[1], nw.end[1])
                )
              ) {
                hits.push({ kind: 'new_wall', index });
              }
            });
          }
          if (sheetMode === 'layout') {
            activeProposal.furniture_blocks.forEach((f, index) => {
              if (
                rectMatch(
                  f.insert_point[0] - f.width / 2,
                  f.insert_point[1] - f.depth / 2,
                  f.insert_point[0] + f.width / 2,
                  f.insert_point[1] + f.depth / 2
                )
              ) {
                hits.push({ kind: 'furniture', index });
              }
            });
          }
          if (sheetMode === 'layout' || sheetMode === 'mep') {
            (activeProposal.mep_points || []).forEach((mp, index) => {
              if (ptInBox(mp.position)) hits.push({ kind: 'mep_point', index });
            });
          }
          if (sheetMode === 'ceiling' && activeProposal.ceiling_plan) {
            activeProposal.ceiling_plan.hvac_vents.forEach((hv, index) => {
              if (ptInBox(hv.center)) hits.push({ kind: 'hvac_vent', index });
            });
          }
          if (sheetMode === 'lighting' && activeProposal.ceiling_plan) {
            activeProposal.ceiling_plan.luminaires.forEach((lt, index) => {
              if (ptInBox(lt.position)) hits.push({ kind: 'luminaire', index });
            });
          }
        }
        if (e.shiftKey) {
          setSelectedEntities([...selectedEntities, ...hits]);
        } else {
          setSelectedEntities(hits);
        }
      }
      return;
    }

    // P1-5: Commit Alt+Drag duplicate on drop (atomic 1-step Undo)
    if (
      dragState &&
      'duplicateOnDrop' in dragState &&
      dragState.duplicateOnDrop &&
      dragOriginRef.current.activated &&
      altDupPosRef.current &&
      activeProposal
    ) {
      const dropPos = altDupPosRef.current;
      if (dragState.kind === 'furniture') {
        const furn = activeProposal.furniture_blocks[dragState.index];
        if (furn) {
          onPlaceFurnitureAt(furn.block_name, dropPos, furn.rotation_deg);
        }
      } else if (dragState.kind === 'mep_point') {
        const mp = (activeProposal.mep_points || [])[dragState.index];
        if (mp) {
          onAddMepPointAt(mp.kind, dropPos);
        }
      } else if (dragState.kind === 'hvac_vent' && onAddHvacVentAt && activeProposal.ceiling_plan) {
        const hv = activeProposal.ceiling_plan.hvac_vents[dragState.index];
        if (hv) {
          onAddHvacVentAt(hv.kind, dropPos);
        }
      } else if (dragState.kind === 'luminaire' && onAddLuminaireAt && activeProposal.ceiling_plan) {
        const lt = activeProposal.ceiling_plan.luminaires[dragState.index];
        if (lt) {
          onAddLuminaireAt(lt.kind, dropPos);
        }
      }
    }

    const movedWhilePanning =
      isPanning &&
      Math.hypot(e.clientX - panOrigin.current.clientX, e.clientY - panOrigin.current.clientY) > 3;
    if (movedWhilePanning || suppressNextClickRef.current) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 0);
    }
    setIsPanning(false);
    dragOriginRef.current.activated = false;
    altDupPosRef.current = null;
    wallTopologySnapRef.current = null;
    setAltDupActive(false);
    setDragState(null);
    setLiveDragHud(null);
    setGeoSnapResult(null);
    setWeldedCornerPoints([]);
    useBimStore.getState().endDragHistory();
    if (activeTool !== 'place_furniture') {
      setSnapGuides([]);
    }
  };

  const handlePointerLeave = () => {
    setCursorInCanvas(false);
    if (panPointerIdRef.current === null) {
      setIsPanning(false);
      if (!dragOriginRef.current.activated) {
        setDragState(null);
        setSnapGuides([]);
      }
    }
  };

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Exterior 2-tier dimension chain axes are derived from computeFilteredDimensionAxes above.

  const renderOpening = (op: Opening, wall: Wall, interactive: boolean, newOpeningIndex?: number) => {
    if (!visibleLayers['06_DOOR_WIN']) return null;
    const len = wallLengthMm(wall.start, wall.end) || 1;
    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const angleDeg = (Math.atan2(uy, ux) * 180) / Math.PI;
    const sx = wall.start[0] + ux * op.offset_from_start;
    const sy = wall.start[1] + uy * op.offset_from_start;
    const isNew = newOpeningIndex !== undefined;
    const isSelected =
      interactive &&
      (isNew
        ? selectedEntity?.kind === 'new_opening' && selectedEntity.index === newOpeningIndex
        : selectedEntity?.kind === 'opening' && selectedEntity.id === op.id);
    const strokeCol = isSelected ? '#3B82F6' : layerColorMap['06_DOOR_WIN'];
    const bgFill = darkCanvas ? '#10151C' : '#FFFFFF';
    const thick = wall.thickness + 16;

    const canDirectDragOpening =
      interactive &&
      !isNew &&
      !isBaselineLocked &&
      !isReadOnlyDesignOriginal &&
      activeTool === 'select' &&
      Boolean(onUpdateOpeningDrag);
    const isDraggingThisOpening =
      !isNew &&
      (dragState?.kind === 'opening_move' || dragState?.kind === 'opening_resize') &&
      dragState.openingId === op.id;

    return (
      <g
        key={isNew ? `new_${op.id}_${newOpeningIndex}` : op.id}
        data-select-entity={
          interactive
            ? JSON.stringify(
                isNew ? { kind: 'new_opening', index: newOpeningIndex } : { kind: 'opening', id: op.id }
              )
            : undefined
        }
        transform={`translate(${sx}, ${sy}) rotate(${angleDeg})`}
        className={
          interactive
            ? canDirectDragOpening
              ? 'cursor-grab'
              : 'cursor-pointer'
            : undefined
        }
        onPointerDown={(e) => {
          if (!canDirectDragOpening || e.button !== 0) return;
          e.stopPropagation();
          onSelectEntity({ kind: 'opening', id: op.id });
          const pt = clientToWorld(e.clientX, e.clientY);
          const proj = projectPointAlongWall(wall, pt);
          beginPendingDrag(e, {
            kind: 'opening_move',
            openingId: op.id,
            wallId: wall.id,
            grabOffsetOnWall: proj - op.offset_from_start,
          });
        }}
        onClick={(e) => {
          if (!interactive || activeTool !== 'select') return;
          e.stopPropagation();
          if (isNew) {
            onSelectEntity({ kind: 'new_opening', index: newOpeningIndex });
          } else {
            onSelectEntity({ kind: 'opening', id: op.id });
          }
        }}
      >
        {/* Clear wall cutout */}
        <rect x={0} y={-thick / 2} width={op.width} height={thick} fill={bgFill} />

        {op.type === 'window' || op.type === 'bay_window' || op.type === 'french_window' ? (
          <>
            <rect
              x={0}
              y={-wall.thickness / 2}
              width={op.width}
              height={wall.thickness}
              fill={
                op.type === 'bay_window'
                  ? darkCanvas
                    ? '#1E293B'
                    : '#F1F5F9'
                  : op.type === 'french_window'
                    ? darkCanvas
                      ? 'rgba(56, 189, 248, 0.12)'
                      : 'rgba(14, 165, 233, 0.08)'
                    : 'none'
              }
              stroke={strokeCol}
              strokeWidth={18}
            />
            <line x1={0} y1={-32} x2={op.width} y2={-32} stroke={strokeCol} strokeWidth={14} />
            <line x1={0} y1={32} x2={op.width} y2={32} stroke={strokeCol} strokeWidth={14} />
            {visibleLayers['09_DIM_ANNO'] && (
              <text
                x={op.width / 2}
                y={-wall.thickness / 2 - 70}
                textAnchor="middle"
                fill={layerColorMap['09_DIM_ANNO']}
                fontSize={120}
                fontFamily="JetBrains Mono, monospace"
              >
                {`CK${op.width} LD${op.sill_height_ld}`}
              </text>
            )}
          </>
        ) : op.type === 'archway' ? (
          <>
            <line x1={0} y1={-wall.thickness / 2} x2={0} y2={wall.thickness / 2} stroke={strokeCol} strokeWidth={22} />
            <line
              x1={op.width}
              y1={-wall.thickness / 2}
              x2={op.width}
              y2={wall.thickness / 2}
              stroke={strokeCol}
              strokeWidth={22}
            />
            <line
              x1={0}
              y1={0}
              x2={op.width}
              y2={0}
              stroke={strokeCol}
              strokeWidth={12}
              strokeDasharray="60 40"
              opacity={0.7}
            />
          </>
        ) : op.type === 'sliding_door' ? (
          <>
            <line x1={0} y1={-25} x2={op.width * 0.56} y2={-25} stroke={strokeCol} strokeWidth={24} />
            <line x1={op.width * 0.44} y1={25} x2={op.width} y2={25} stroke={strokeCol} strokeWidth={24} />
            <line x1={0} y1={-wall.thickness / 2} x2={0} y2={wall.thickness / 2} stroke={strokeCol} strokeWidth={20} />
            <line
              x1={op.width}
              y1={-wall.thickness / 2}
              x2={op.width}
              y2={wall.thickness / 2}
              stroke={strokeCol}
              strokeWidth={20}
            />
          </>
        ) : (
          // Standard single swing door / entry door with 90° opening arc
          (() => {
            const dirY = op.swing_dir === 'left_out' || op.swing_dir === 'right_out' ? -1 : 1;
            const hingeRight = op.swing_dir === 'right_in' || op.swing_dir === 'right_out';
            const hx = hingeRight ? op.width : 0;
            const ex = hingeRight ? 0 : op.width;
            const sweepFlag = (hingeRight ? 0 : 1) ^ (dirY < 0 ? 1 : 0);
            return (
              <>
                <line x1={0} y1={-wall.thickness / 2} x2={0} y2={wall.thickness / 2} stroke={strokeCol} strokeWidth={20} />
                <line
                  x1={op.width}
                  y1={-wall.thickness / 2}
                  x2={op.width}
                  y2={wall.thickness / 2}
                  stroke={strokeCol}
                  strokeWidth={20}
                />
                {/* Door leaf */}
                <line
                  x1={hx}
                  y1={0}
                  x2={hx}
                  y2={dirY * op.width}
                  stroke={strokeCol}
                  strokeWidth={op.type === 'entry_door' ? 42 : 30}
                />
                {/* 90-degree swing arc */}
                <path
                  d={`M ${ex} 0 A ${op.width} ${op.width} 0 0 ${sweepFlag} ${hx} ${dirY * op.width}`}
                  fill="none"
                  stroke={strokeCol}
                  strokeWidth={14}
                  strokeDasharray="60 45"
                  opacity={0.85}
                />
              </>
            );
          })()
        )}

        {/* Opening Resize Diamond Grips & Live Drafting Callout */}
        {isSelected && canDirectDragOpening && (
          <>
            {(['start', 'end'] as const).map((side) => {
              const gx = side === 'start' ? 0 : op.width;
              return (
                <rect
                  key={side}
                  x={gx - 70}
                  y={-70}
                  width={140}
                  height={140}
                  transform={`rotate(45 ${gx} 0)`}
                  fill="#10B981"
                  stroke="#FFFFFF"
                  strokeWidth={26}
                  className="cursor-ew-resize"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    beginPendingDrag(e, {
                      kind: 'opening_resize',
                      openingId: op.id,
                      wallId: wall.id,
                      side,
                    });
                  }}
                />
              );
            })}
            {isDraggingThisOpening && (
              <g pointerEvents="none" transform={`translate(${op.width / 2}, ${-wall.thickness / 2 - 210})`}>
                <rect
                  x={-540}
                  y={-125}
                  width={1080}
                  height={210}
                  rx={40}
                  fill="#0F172A"
                  opacity={0.92}
                />
                <text
                  x={0}
                  y={25}
                  textAnchor="middle"
                  fill="#F8FAFC"
                  fontSize={120}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {`偏移 ${Math.round(op.offset_from_start)} · 宽 ${Math.round(op.width)}`}
                </text>
              </g>
            )}
          </>
        )}
      </g>
    );
  };

  const renderMepPointSymbol = (
    mp: ProposalMepPoint,
    index: number,
    interactive: boolean
  ) => {
    const layerId: CadLayerId = mp.system === 'electrical' ? '10_MEP_ELEC' : '11_MEP_PLUMB';
    if (!visibleLayers[layerId]) return null;
    const isSelected = interactive && isEntitySelected({ kind: 'mep_point', index });
    const strokeCol = isSelected ? '#3B82F6' : layerColorMap[layerId];
    const haloCol = darkCanvas ? '#10151C' : '#FFFFFF';
    const r = 82;

    return (
      <g
        key={`${mp.id}_${index}`}
        data-select-entity={interactive ? JSON.stringify({ kind: 'mep_point', index }) : undefined}
        transform={`translate(${mp.position[0]}, ${mp.position[1]})`}
        className={interactive ? 'cursor-move' : undefined}
        onPointerDown={(e) => {
          if (!interactive || e.button !== 0) return;
          if (activeTool === 'toggle_demolish' || activeTool === 'draw_new_wall' || activeTool === 'add_door') {
            return;
          }
          e.stopPropagation();
          onSelectEntity({ kind: 'mep_point', index });
          if (activeTool === 'select' || activeTool === 'place_mep_point') {
            beginPendingDrag(e, { kind: 'mep_point', index, duplicateOnDrop: e.altKey });
          }
        }}
      >
        {/* Invisible comfortable hit target */}
        <circle
          r={135}
          fill={isSelected ? 'rgba(59, 130, 246, 0.22)' : 'rgba(0,0,0,0.01)'}
          stroke={isSelected ? '#3B82F6' : 'none'}
          strokeWidth={18}
          strokeDasharray="45 30"
        />

        {(mp.kind === 'socket_5hole' ||
          mp.kind === 'socket_high_power' ||
          mp.kind === 'socket_splashproof') && (
          <>
            <path
              d={`M ${-r} 0 A ${r} ${r} 0 0 1 ${r} 0`}
              fill={darkCanvas ? 'rgba(251, 146, 60, 0.14)' : 'rgba(234, 88, 12, 0.1)'}
              stroke={strokeCol}
              strokeWidth={22}
            />
            <line x1={-r} y1={0} x2={r} y2={0} stroke={strokeCol} strokeWidth={20} />
            <line x1={0} y1={-r} x2={0} y2={-r - 68} stroke={strokeCol} strokeWidth={22} />
            {mp.kind === 'socket_high_power' && (
              <line x1={-38} y1={-r - 36} x2={38} y2={-r - 36} stroke={strokeCol} strokeWidth={18} />
            )}
            {mp.kind === 'socket_splashproof' && (
              <rect
                x={-r - 18}
                y={-r - 18}
                width={(r + 18) * 2}
                height={r + 36}
                fill="none"
                stroke={strokeCol}
                strokeWidth={14}
                strokeDasharray="36 24"
              />
            )}
          </>
        )}

        {mp.kind === 'data_network' && (
          <polygon
            points={`0,${-r} ${-r * 0.9},${r * 0.72} ${r * 0.9},${r * 0.72}`}
            fill={darkCanvas ? 'rgba(251, 146, 60, 0.14)' : 'rgba(234, 88, 12, 0.1)'}
            stroke={strokeCol}
            strokeWidth={22}
          />
        )}

        {mp.kind === 'switch_panel' && (
          <>
            <circle
              r={58}
              fill={darkCanvas ? '#10151C' : '#FFFFFF'}
              stroke={strokeCol}
              strokeWidth={22}
            />
            <line x1={40} y1={-40} x2={125} y2={-125} stroke={strokeCol} strokeWidth={22} />
            <line x1={125} y1={-125} x2={165} y2={-95} stroke={strokeCol} strokeWidth={20} />
          </>
        )}

        {mp.kind === 'dist_box_strong' && (
          <>
            <rect
              x={-130}
              y={-65}
              width={260}
              height={130}
              fill={darkCanvas ? 'rgba(251, 146, 60, 0.24)' : 'rgba(234, 88, 12, 0.16)'}
              stroke={strokeCol}
              strokeWidth={24}
            />
            <line x1={-130} y1={65} x2={130} y2={-65} stroke={strokeCol} strokeWidth={22} />
          </>
        )}

        {mp.kind === 'dist_box_weak' && (
          <>
            <rect
              x={-120}
              y={-60}
              width={240}
              height={120}
              fill={darkCanvas ? 'rgba(56, 189, 248, 0.2)' : 'rgba(2, 132, 199, 0.12)'}
              stroke={strokeCol}
              strokeWidth={22}
            />
            <line x1={-120} y1={-60} x2={120} y2={60} stroke={strokeCol} strokeWidth={18} />
            <line x1={-120} y1={60} x2={120} y2={-60} stroke={strokeCol} strokeWidth={18} />
          </>
        )}

        {mp.kind === 'water_cold_hot' && (
          <>
            <line x1={-56} y1={0} x2={56} y2={0} stroke={strokeCol} strokeWidth={16} />
            <circle
              cx={-58}
              cy={0}
              r={44}
              fill={darkCanvas ? 'rgba(249, 115, 22, 0.25)' : 'rgba(234, 88, 12, 0.18)'}
              stroke={isSelected ? '#3B82F6' : '#F97316'}
              strokeWidth={20}
            />
            <circle
              cx={58}
              cy={0}
              r={44}
              fill={darkCanvas ? 'rgba(56, 189, 248, 0.25)' : 'rgba(2, 132, 199, 0.18)'}
              stroke={strokeCol}
              strokeWidth={20}
            />
          </>
        )}

        {mp.kind === 'drain_outlet' && (
          <>
            <circle
              r={74}
              fill={darkCanvas ? 'rgba(56, 189, 248, 0.16)' : 'rgba(2, 132, 199, 0.1)'}
              stroke={strokeCol}
              strokeWidth={22}
            />
            <line x1={-52} y1={-52} x2={52} y2={52} stroke={strokeCol} strokeWidth={18} />
            <line x1={52} y1={-52} x2={-52} y2={52} stroke={strokeCol} strokeWidth={18} />
          </>
        )}

        <text
          x={118}
          y={36}
          fill={strokeCol}
          stroke={haloCol}
          strokeWidth={34}
          paintOrder="stroke"
          fontSize={106}
          fontWeight={600}
          fontFamily="JetBrains Mono, Noto Sans SC, monospace"
          pointerEvents="none"
        >
          {`${mp.circuit_code ? `[${mp.circuit_code}] ` : ''}${mp.label} H+${mp.elevation_mm}${mp.safety_warning ? ' !' : ''}`}
        </text>
      </g>
    );
  };

  const renderSingleSheet = (
    mode: ExportSheetId,
    offsetX: number,
    interactive: boolean,
    sheetTitle?: string
  ) => {
    const dimColor = layerColorMap['09_DIM_ANNO'];
    const beamColor = layerColorMap['05_BEAM_MEP'];

    return (
      <g key={`${mode}_${offsetX}`} transform={`translate(${offsetX}, 0)`}>
        {/* Sheet Frame in Quad View */}
        {sheetTitle && (
          <g>
            <rect
              x={-1300}
              y={-1300}
              width={bounds.maxX + 2600}
              height={bounds.maxY + 3000}
              fill="none"
              stroke={darkCanvas ? '#334155' : '#94A3B8'}
              strokeWidth={24}
            />
            <line
              x1={-1300}
              y1={bounds.maxY + 1150}
              x2={bounds.maxX + 1300}
              y2={bounds.maxY + 1150}
              stroke={darkCanvas ? '#334155' : '#94A3B8'}
              strokeWidth={18}
            />
            <text
              x={-1050}
              y={bounds.maxY + 1520}
              fill={darkCanvas ? '#E2E8F0' : '#0F172A'}
              fontSize={290}
              fontWeight={600}
              fontFamily="Plus Jakarta Sans, Noto Sans SC, sans-serif"
            >
              {sheetTitle}
            </text>
          </g>
        )}

        {/* Proportional reference bitmap overlay driven by meta.registration + 2x3 affine matrix */}
        {interactive && showOverlay && effectiveOverlayUrl && (() => {
          const reg = document.meta.registration;
          const m = overlaySource !== 'designPlan' ? reg?.underlayAlignMatrix : undefined;
          if (m && reg && (Math.abs(m[1]) > 1e-6 || Math.abs(m[3]) > 1e-6)) {
            const [a, b, tx, c, d, ty] = m;
            return (
              <image
                href={effectiveOverlayUrl}
                x={0}
                y={0}
                width={reg.imageWidthPx}
                height={reg.imageHeightPx}
                transform={`matrix(${a} ${c} ${b} ${d} ${tx} ${ty})`}
                opacity={overlayOpacity}
                preserveAspectRatio="none"
              />
            );
          }
          const imgX = reg ? reg.offsetXMm : 0;
          const imgY = reg ? reg.offsetYMm : 0;
          const imgW = reg ? reg.imageWidthPx * reg.scaleMmPerPx : Math.max(1000, bounds.maxX);
          const imgH = reg ? reg.imageHeightPx * reg.scaleMmPerPx : Math.max(1000, bounds.maxY);
          return (
            <image
              href={effectiveOverlayUrl}
              x={imgX}
              y={imgY}
              width={imgW}
              height={imgH}
              opacity={overlayOpacity}
              preserveAspectRatio="xMidYMid meet"
            />
          );
        })()}

        {/* Subtle room polygon shading & room labels (hidden on A-06 ceiling & A-08 paving which render their own detailed zones) */}
        {mode !== 'ceiling' &&
          mode !== 'paving' &&
          (() => {
            const usePostRooms =
              mode !== 'original' && mode !== 'demolition' && Boolean(activeProposal?.post_rooms?.length);
            const displayRooms = usePostRooms
              ? activeProposal!.post_rooms!.map((r) => ({
                  id: r.id,
                  label: r.label,
                  polygon: r.polygon,
                }))
              : base.rooms.map((r) => ({
                  id: r.id,
                  label: r.original_label,
                  polygon: r.polygon,
                }));

            return displayRooms.map((room) => {
              const pts = room.polygon.map((p) => `${p[0]},${p[1]}`).join(' ');
              const anchor = polygonLabelAnchor(room.polygon);
              const area = polygonAreaM2(room.polygon).toFixed(1);
              const isSelected = interactive && selectedEntity?.kind === 'room' && selectedEntity.id === room.id;
              return (
                <g key={room.id}>
                  <polygon
                    points={pts}
                    data-select-entity={
                      interactive ? JSON.stringify({ kind: 'room', id: room.id }) : undefined
                    }
                    fill={
                      isSelected
                        ? 'rgba(37, 99, 235, 0.14)'
                        : darkCanvas
                          ? 'rgba(30, 41, 59, 0.25)'
                          : 'rgba(241, 245, 249, 0.45)'
                    }
                    stroke="none"
                    onClick={(e) => {
                      if (!interactive || activeTool !== 'select') return;
                      e.stopPropagation();
                      onSelectEntity({ kind: 'room', id: room.id });
                    }}
                  />
                  {visibleLayers['09_DIM_ANNO'] && (
                    <g pointerEvents="none">
                      <text
                        x={anchor[0]}
                        y={anchor[1] - 40}
                        textAnchor="middle"
                        fill={darkCanvas ? '#CBD5E1' : '#334155'}
                        fontSize={210}
                        fontWeight={600}
                      >
                        {room.label}
                      </text>
                      <text
                        x={anchor[0]}
                        y={anchor[1] + 190}
                        textAnchor="middle"
                        fill={dimColor}
                        fontSize={160}
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {`${area} m²`}
                      </text>
                    </g>
                  )}
                </g>
              );
            });
          })()}

        {/* A-08 Floor Paving Grids, Start Points, Threshold Stones & Drain Slope Arrows (14_FLOOR_PAVE) */}
        {mode === 'paving' &&
          visibleLayers['14_FLOOR_PAVE'] &&
          activeProposal?.paving_plan &&
          (() => {
            const pp = activeProposal.paving_plan;
            const paveCol = layerColorMap['14_FLOOR_PAVE'];
            const haloCol = darkCanvas ? '#10151C' : '#FFFFFF';
            const canEditPaving = interactive && activeTool === 'select';
            return (
              <g pointerEvents={canEditPaving ? undefined : 'none'}>
                {pp.zones.map((z, zIdx) => {
                  const clipId = `pave_clip_${offsetX}_${z.id}_${zIdx}`;
                  const minX = Math.min(...z.polygon.map((p) => p[0]));
                  const maxXRoom = Math.max(...z.polygon.map((p) => p[0]));
                  const minY = Math.min(...z.polygon.map((p) => p[1]));
                  const maxYRoom = Math.max(...z.polygon.map((p) => p[1]));
                  const polyPts = z.polygon.map((p) => `${p[0]},${p[1]}`).join(' ');
                  const centroid = polygonCentroid(z.polygon);
                  const isSelected =
                    canEditPaving && selectedEntity?.kind === 'paving_zone' && selectedEntity.index === zIdx;

                  const isWood = z.material === 'wood_plank';
                  const isWet = z.material === 'anti_slip_tile';
                  const zoneFill = isWood
                    ? darkCanvas
                      ? 'rgba(180, 83, 9, 0.14)'
                      : 'rgba(245, 158, 11, 0.1)'
                    : isWet
                      ? darkCanvas
                        ? 'rgba(14, 165, 233, 0.14)'
                        : 'rgba(14, 165, 233, 0.08)'
                      : darkCanvas
                        ? 'rgba(45, 212, 191, 0.1)'
                        : 'rgba(15, 118, 110, 0.06)';
                  const lineStroke = isWood
                    ? darkCanvas
                      ? 'rgba(251, 191, 36, 0.36)'
                      : 'rgba(180, 83, 9, 0.35)'
                    : isWet
                      ? darkCanvas
                        ? 'rgba(56, 189, 248, 0.38)'
                        : 'rgba(2, 132, 199, 0.35)'
                      : darkCanvas
                        ? 'rgba(45, 212, 191, 0.36)'
                        : 'rgba(15, 118, 110, 0.32)';

                  const startRow = Math.floor((minY - z.grid_origin[1]) / z.tile_height_mm);
                  const endRow = Math.ceil((maxYRoom - z.grid_origin[1]) / z.tile_height_mm);
                  const startCol = Math.floor((minX - z.grid_origin[0]) / z.tile_width_mm);
                  const endCol = Math.ceil((maxXRoom - z.grid_origin[0]) / z.tile_width_mm);

                  const hLines: number[] = [];
                  for (let r = startRow; r <= endRow; r++) hLines.push(z.grid_origin[1] + r * z.tile_height_mm);

                  const vLines: number[] = [];
                  if (z.pattern === 'straight') {
                    for (let c = startCol; c <= endCol; c++) vLines.push(z.grid_origin[0] + c * z.tile_width_mm);
                  }

                  return (
                    <g key={z.id}>
                      <defs>
                        <clipPath id={clipId}>
                          <polygon points={polyPts} />
                        </clipPath>
                      </defs>
                      <polygon
                        points={polyPts}
                        fill={zoneFill}
                        stroke={isSelected ? '#3B82F6' : paveCol}
                        strokeWidth={isSelected ? 34 : 14}
                        opacity={0.95}
                        className={canEditPaving ? 'cursor-pointer' : undefined}
                        data-select-entity={
                          canEditPaving ? JSON.stringify({ kind: 'paving_zone', index: zIdx }) : undefined
                        }
                        onClick={(e) => {
                          if (!canEditPaving) return;
                          e.stopPropagation();
                          onSelectEntity({ kind: 'paving_zone', index: zIdx });
                        }}
                      />
                      <g clipPath={`url(#${clipId})`} pointerEvents="none">
                        {hLines.map((y, i) => (
                          <line
                            key={`ph_${i}`}
                            x1={minX - 200}
                            y1={y}
                            x2={maxXRoom + 200}
                            y2={y}
                            stroke={lineStroke}
                            strokeWidth={12}
                          />
                        ))}
                        {z.pattern === 'straight'
                          ? vLines.map((x, i) => (
                              <line
                                key={`pv_${i}`}
                                x1={x}
                                y1={minY - 200}
                                x2={x}
                                y2={maxYRoom + 200}
                                stroke={lineStroke}
                                strokeWidth={12}
                              />
                            ))
                          : hLines.slice(0, -1).map((y, rIdx) => {
                              // Staggered wood plank joints (工字拼)
                              const stagger = (rIdx % 2) * (z.tile_width_mm * 0.5);
                              const joints: number[] = [];
                              for (let c = startCol - 1; c <= endCol + 1; c++) {
                                joints.push(z.grid_origin[0] + c * z.tile_width_mm + stagger);
                              }
                              return joints.map((jx, jIdx) => (
                                <line
                                  key={`pj_${rIdx}_${jIdx}`}
                                  x1={jx}
                                  y1={y}
                                  x2={jx}
                                  y2={y + z.tile_height_mm}
                                  stroke={lineStroke}
                                  strokeWidth={12}
                                />
                              ));
                            })}
                      </g>

                      {/* Wet-zone floor slope arrow to floor drain */}
                      {z.drain_slope_arrow && (
                        <g pointerEvents="none">
                          <line
                            x1={z.drain_slope_arrow.from[0]}
                            y1={z.drain_slope_arrow.from[1]}
                            x2={z.drain_slope_arrow.to[0]}
                            y2={z.drain_slope_arrow.to[1]}
                            stroke="#38BDF8"
                            strokeWidth={22}
                            strokeDasharray="60 35"
                          />
                          <circle
                            cx={z.drain_slope_arrow.to[0]}
                            cy={z.drain_slope_arrow.to[1]}
                            r={52}
                            fill="#38BDF8"
                          />
                        </g>
                      )}

                      {/* Optimized Red-Cross Starting Point (Draggable in A-08) */}
                      <g
                        transform={`translate(${z.start_point[0]}, ${z.start_point[1]})`}
                        className={canEditPaving ? 'cursor-grab' : undefined}
                        onPointerDown={(e) => {
                          if (!canEditPaving || e.button !== 0) return;
                          e.stopPropagation();
                          onSelectEntity({ kind: 'paving_zone', index: zIdx });
                          beginPendingDrag(e, { kind: 'paving_start', zoneIndex: zIdx });
                        }}
                      >
                        <circle r={160} fill="transparent" />
                        <circle
                          r={115}
                          fill={isSelected ? 'rgba(59, 130, 246, 0.25)' : 'rgba(239, 68, 68, 0.22)'}
                          stroke={isSelected ? '#3B82F6' : '#EF4444'}
                          strokeWidth={isSelected ? 30 : 24}
                        />
                        <line x1={-175} y1={0} x2={175} y2={0} stroke="#EF4444" strokeWidth={24} />
                        <line x1={0} y1={-175} x2={0} y2={175} stroke="#EF4444" strokeWidth={24} />
                        <text
                          x={145}
                          y={40}
                          fill={darkCanvas ? '#FCA5A5' : '#DC2626'}
                          stroke={haloCol}
                          strokeWidth={34}
                          paintOrder="stroke"
                          fontSize={112}
                          fontWeight={700}
                          pointerEvents="none"
                        >
                          起铺点
                        </text>
                      </g>

                      {/* Paving Material & BOM Tag */}
                      <g pointerEvents="none">
                        <text
                          x={centroid[0]}
                          y={centroid[1] - 75}
                          textAnchor="middle"
                          fill={darkCanvas ? '#F8FAFC' : '#0F172A'}
                          stroke={haloCol}
                          strokeWidth={42}
                          paintOrder="stroke"
                          fontSize={170}
                          fontWeight={700}
                        >
                          {`${z.room_label}${z.elevation_offset_mm < 0 ? ` (${z.elevation_offset_mm}mm)` : ''}`}
                        </text>
                        <text
                          x={centroid[0]}
                          y={centroid[1] + 95}
                          textAnchor="middle"
                          fill={paveCol}
                          stroke={haloCol}
                          strokeWidth={36}
                          paintOrder="stroke"
                          fontSize={122}
                          fontWeight={600}
                        >
                          {z.material_label}
                        </text>
                        <text
                          x={centroid[0]}
                          y={centroid[1] + 245}
                          textAnchor="middle"
                          fill={dimColor}
                          stroke={haloCol}
                          strokeWidth={32}
                          paintOrder="stroke"
                          fontSize={110}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {`${z.area_m2}m² · 约${z.total_order_count}片 · 损耗${z.waste_percent}%`}
                        </text>
                      </g>
                    </g>
                  );
                })}

                {/* Doorway Threshold Stones & Transition Strips (All doorways clickable in A-08) */}
                {pp.thresholds.map((th, thIdx) => {
                  const isContinuous = th.kind === 'continuous';
                  if (isContinuous && !canEditPaving) return null;
                  const pts = th.polygon.map((p) => `${p[0]},${p[1]}`).join(' ');
                  const isStone = th.kind === 'threshold_stone';
                  const isSelected =
                    canEditPaving && selectedEntity?.kind === 'threshold' && selectedEntity.index === thIdx;
                  return (
                    <g
                      key={th.id}
                      data-select-entity={
                        canEditPaving ? JSON.stringify({ kind: 'threshold', index: thIdx }) : undefined
                      }
                      className={canEditPaving ? 'cursor-pointer' : undefined}
                      onClick={(e) => {
                        if (!canEditPaving) return;
                        e.stopPropagation();
                        onSelectEntity({ kind: 'threshold', index: thIdx });
                      }}
                    >
                      <polygon
                        points={pts}
                        fill={
                          isContinuous
                            ? isSelected
                              ? 'rgba(59, 130, 246, 0.22)'
                              : 'rgba(148, 163, 184, 0.12)'
                            : isStone
                              ? 'rgba(245, 158, 11, 0.38)'
                              : 'rgba(148, 163, 184, 0.5)'
                        }
                        stroke={isSelected ? '#3B82F6' : isContinuous ? '#64748B' : isStone ? '#F59E0B' : '#94A3B8'}
                        strokeWidth={isSelected ? 34 : 22}
                        strokeDasharray={isContinuous ? '55 35' : undefined}
                      />
                      {(!isContinuous || isSelected) && (
                        <text
                          x={th.center[0]}
                          y={th.center[1] - 95}
                          textAnchor="middle"
                          fill={isSelected ? '#60A5FA' : isStone ? (darkCanvas ? '#FCD34D' : '#B45309') : dimColor}
                          stroke={haloCol}
                          strokeWidth={30}
                          paintOrder="stroke"
                          fontSize={100}
                          fontWeight={600}
                          pointerEvents="none"
                        >
                          {th.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })()}

        {/* A-06 Reflected Ceiling Elevation Plan (12_CEILING_GEO) */}
        {(mode === 'ceiling' || mode === 'lighting') &&
          visibleLayers['12_CEILING_GEO'] &&
          activeProposal?.ceiling_plan &&
          (() => {
            const cp = activeProposal.ceiling_plan;
            const ceilCol = layerColorMap['12_CEILING_GEO'];
            const haloCol = darkCanvas ? '#10151C' : '#FFFFFF';
            const isLightingRef = mode === 'lighting';
            const canEditCeiling = interactive && mode === 'ceiling' && activeTool === 'select';
            return (
              <g pointerEvents={canEditCeiling ? undefined : 'none'} opacity={isLightingRef ? 0.52 : 1}>
                {cp.zones.map((zone, zIdx) => {
                  const pts = zone.polygon.map((p) => `${p[0]},${p[1]}`).join(' ');
                  const c = polygonCentroid(zone.polygon);
                  const isHvac = zone.kind === 'perimeter_hvac';
                  const isWet = zone.kind === 'wet_aluminum';
                  const isSelected =
                    canEditCeiling && selectedEntity?.kind === 'ceiling_zone' && selectedEntity.index === zIdx;
                  const fill = isHvac
                    ? darkCanvas
                      ? 'rgba(251, 191, 36, 0.2)'
                      : 'rgba(180, 83, 9, 0.14)'
                    : isWet
                      ? darkCanvas
                        ? 'rgba(56, 189, 248, 0.12)'
                        : 'rgba(2, 132, 199, 0.08)'
                      : darkCanvas
                        ? 'rgba(30, 41, 59, 0.24)'
                        : 'rgba(241, 245, 249, 0.45)';
                  return (
                    <g
                      key={zone.id}
                      data-select-entity={
                        canEditCeiling ? JSON.stringify({ kind: 'ceiling_zone', index: zIdx }) : undefined
                      }
                      className={canEditCeiling ? 'cursor-pointer' : undefined}
                      onClick={(e) => {
                        if (!canEditCeiling) return;
                        e.stopPropagation();
                        onSelectEntity({ kind: 'ceiling_zone', index: zIdx });
                      }}
                    >
                      <polygon
                        points={pts}
                        fill={fill}
                        stroke={isSelected ? '#3B82F6' : isHvac ? ceilCol : isWet ? '#38BDF8' : dimColor}
                        strokeWidth={isSelected ? 36 : isHvac ? 24 : 14}
                        strokeDasharray={isSelected ? undefined : isHvac ? undefined : '90 50'}
                      />
                      {!isLightingRef && (
                        <g pointerEvents="none">
                          <text
                            x={c[0]}
                            y={c[1] - 30}
                            textAnchor="middle"
                            fill={isSelected ? '#60A5FA' : isHvac ? ceilCol : darkCanvas ? '#F8FAFC' : '#0F172A'}
                            stroke={haloCol}
                            strokeWidth={36}
                            paintOrder="stroke"
                            fontSize={isHvac ? 128 : 165}
                            fontWeight={700}
                            fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                          >
                            {isHvac ? `空调边吊 H=+${zone.finish_elevation_mm}` : `${zone.room_label} H=+${zone.finish_elevation_mm}`}
                          </text>
                          {!isHvac && (
                            <text
                              x={c[0]}
                              y={c[1] + 145}
                              textAnchor="middle"
                              fill={dimColor}
                              stroke={haloCol}
                              strokeWidth={30}
                              paintOrder="stroke"
                              fontSize={115}
                            >
                              {zone.material_label}
                            </text>
                          )}
                        </g>
                      )}
                    </g>
                  );
                })}

                {/* Window Curtain Pelmets (窗帘盒) */}
                {cp.curtain_boxes.map((cb, cbIdx) => {
                  const pts = cb.polygon.map((p) => `${p[0]},${p[1]}`).join(' ');
                  const c = polygonCentroid(cb.polygon);
                  const isSelected =
                    canEditCeiling && selectedEntity?.kind === 'curtain_box' && selectedEntity.index === cbIdx;
                  return (
                    <g
                      key={cb.id}
                      data-select-entity={
                        canEditCeiling ? JSON.stringify({ kind: 'curtain_box', index: cbIdx }) : undefined
                      }
                      className={canEditCeiling ? 'cursor-pointer' : undefined}
                      onClick={(e) => {
                        if (!canEditCeiling) return;
                        e.stopPropagation();
                        onSelectEntity({ kind: 'curtain_box', index: cbIdx });
                      }}
                    >
                      <polygon
                        points={pts}
                        fill={
                          isSelected
                            ? 'rgba(59, 130, 246, 0.28)'
                            : darkCanvas
                              ? 'rgba(251, 191, 36, 0.25)'
                              : 'rgba(217, 119, 6, 0.16)'
                        }
                        stroke={isSelected ? '#3B82F6' : ceilCol}
                        strokeWidth={isSelected ? 34 : 22}
                        strokeDasharray="65 35"
                      />
                      {!isLightingRef && (
                        <text
                          x={c[0]}
                          y={c[1] + 40}
                          textAnchor="middle"
                          fill={isSelected ? '#60A5FA' : ceilCol}
                          stroke={haloCol}
                          strokeWidth={30}
                          paintOrder="stroke"
                          fontSize={105}
                          fontWeight={600}
                          pointerEvents="none"
                        >
                          {cb.label}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Central AC / ERV Supply-Return Vents & Inspection Hatches (Draggable in A-06) */}
                {cp.hvac_vents.map((hv, hvIdx) => {
                  const isSelected =
                    canEditCeiling && isEntitySelected({ kind: 'hvac_vent', index: hvIdx });
                  const strokeCol = isSelected ? '#3B82F6' : ceilCol;
                  return (
                    <g
                      key={hv.id}
                      data-select-entity={
                        canEditCeiling ? JSON.stringify({ kind: 'hvac_vent', index: hvIdx }) : undefined
                      }
                      transform={`translate(${hv.center[0]}, ${hv.center[1]}) rotate(${hv.rotation_deg})`}
                      className={canEditCeiling ? 'cursor-move' : undefined}
                      onPointerDown={(e) => {
                        if (!canEditCeiling || e.button !== 0) return;
                        e.stopPropagation();
                        onSelectEntity({ kind: 'hvac_vent', index: hvIdx });
                        const wpt = clientToWorld(e.clientX, e.clientY);
                        beginPendingDrag(e, {
                          kind: 'hvac_vent',
                          index: hvIdx,
                          offsetX: wpt[0] - hv.center[0],
                          offsetY: wpt[1] - hv.center[1],
                          duplicateOnDrop: e.altKey,
                        });
                      }}
                    >
                      <rect
                        x={-hv.width_mm / 2}
                        y={-hv.depth_mm / 2}
                        width={hv.width_mm}
                        height={hv.depth_mm}
                        fill={
                          isSelected
                            ? 'rgba(59, 130, 246, 0.25)'
                            : darkCanvas
                              ? 'rgba(15, 23, 42, 0.85)'
                              : '#FFFFFF'
                        }
                        stroke={strokeCol}
                        strokeWidth={isSelected ? 34 : 22}
                      />
                      {hv.kind === 'inspection_hatch' ? (
                        <>
                          <line
                            x1={-hv.width_mm / 2}
                            y1={-hv.depth_mm / 2}
                            x2={hv.width_mm / 2}
                            y2={hv.depth_mm / 2}
                            stroke={strokeCol}
                            strokeWidth={16}
                          />
                          <line
                            x1={-hv.width_mm / 2}
                            y1={hv.depth_mm / 2}
                            x2={hv.width_mm / 2}
                            y2={-hv.depth_mm / 2}
                            stroke={strokeCol}
                            strokeWidth={16}
                          />
                        </>
                      ) : (
                        <>
                          <line x1={-hv.width_mm / 2 + 40} y1={-35} x2={hv.width_mm / 2 - 40} y2={-35} stroke={strokeCol} strokeWidth={14} />
                          <line x1={-hv.width_mm / 2 + 40} y1={0} x2={hv.width_mm / 2 - 40} y2={0} stroke={strokeCol} strokeWidth={14} />
                          <line x1={-hv.width_mm / 2 + 40} y1={35} x2={hv.width_mm / 2 - 40} y2={35} stroke={strokeCol} strokeWidth={14} />
                        </>
                      )}
                      {!isLightingRef && (
                        <text
                          x={0}
                          y={-hv.depth_mm / 2 - 55}
                          textAnchor="middle"
                          fill={strokeCol}
                          stroke={haloCol}
                          strokeWidth={28}
                          paintOrder="stroke"
                          fontSize={96}
                          fontWeight={600}
                          pointerEvents="none"
                        >
                          {hv.label}
                        </text>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })()}

        {/* Beams (05_BEAM_MEP) */}
        {visibleLayers['05_BEAM_MEP'] &&
          base.beams.map((beam) => {
            const isSelected = interactive && selectedEntity?.kind === 'beam' && selectedEntity.id === beam.id;
            const col = isSelected ? '#3B82F6' : beamColor;
            const mx = (beam.start[0] + beam.end[0]) / 2;
            const my = (beam.start[1] + beam.end[1]) / 2;
            return (
              <g
                key={beam.id}
                data-select-entity={interactive ? JSON.stringify({ kind: 'beam', id: beam.id }) : undefined}
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive || activeTool !== 'select') return;
                  e.stopPropagation();
                  onSelectEntity({ kind: 'beam', id: beam.id });
                }}
              >
                <polygon
                  points={getWallPolygonPoints(beam.start, beam.end, beam.width_lk)}
                  fill={isSelected ? 'rgba(59, 130, 246, 0.14)' : 'transparent'}
                  pointerEvents="all"
                  stroke={col}
                  strokeWidth={18}
                  strokeDasharray="110 70"
                  opacity={0.85}
                />
                <text
                  x={mx}
                  y={my - beam.width_lk / 2 - 55}
                  textAnchor="middle"
                  fill={col}
                  fontSize={135}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {`LK${beam.width_lk}×LG${beam.height_lg}`}
                </text>
              </g>
            );
          })}

        {/* Structural & Partition Walls (partial-wall demolition aware via wallGeometry SSOT) */}
        {(() => {
          const wallSegmentsToRender =
            mode === 'original'
              ? base.walls.map((wall) => ({
                  id: wall.id,
                  sourceWallId: wall.id,
                  start: wall.start,
                  end: wall.end,
                  thickness: wall.thickness,
                  is_load_bearing: wall.is_load_bearing,
                }))
              : activeBaseWallSegments;
          return wallSegmentsToRender.map((seg) => {
          const isSelected = interactive && isEntitySelected({ kind: 'wall', id: seg.sourceWallId });
          const pts = formatWallPolygonPoints(computeJoinedWallPolygon(seg, wallSegmentsToRender));

          const canTranslateWall =
            interactive &&
            isSelected &&
            activeTool === 'select' &&
            !isBaselineLocked &&
            !isReadOnlyDesignOriginal &&
            Boolean(onTranslateWall);

          if (seg.is_load_bearing) {
            if (!visibleLayers['01_WALL_LOAD']) return null;
            const origWall = wallMap.get(seg.sourceWallId);
            const isUnverifiedLoad =
              workflowStage === 'base' && !isBaselineLocked && origWall?.user_verified === false;
            return (
              <g
                key={seg.id}
                data-select-entity={
                  interactive ? JSON.stringify({ kind: 'wall', id: seg.sourceWallId }) : undefined
                }
                className={
                  interactive
                    ? canTranslateWall
                      ? 'cursor-move'
                      : 'cursor-pointer'
                    : undefined
                }
                onPointerDown={(e) => {
                  if (!canTranslateWall || e.button !== 0) return;
                  if (!origWall) return;
                  e.stopPropagation();
                  beginPendingDrag(e, {
                    kind: 'wall_body',
                    wallId: origWall.id,
                    originWorld: clientToWorld(e.clientX, e.clientY),
                    origStart: origWall.start,
                    origEnd: origWall.end,
                  });
                }}
                onClick={(e) => {
                  if (!interactive) return;
                  if (activeTool === 'calibrate_wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                    e.stopPropagation();
                    onSelectEntity({ kind: 'wall', id: seg.sourceWallId });
                    return;
                  }
                  if (
                    activeTool === 'add_opening' &&
                    !isBaselineLocked &&
                    !isReadOnlyDesignOriginal &&
                    onAddBaseOpening
                  ) {
                    e.stopPropagation();
                    onAddBaseOpening(seg.sourceWallId, clientToWorld(e.clientX, e.clientY));
                    if (!e.shiftKey) onSelectTool?.('select');
                  } else if (activeTool === 'add_door' && (mode === 'layout' || mode === 'construction')) {
                    e.stopPropagation();
                    onAddDoorOnWall(
                      seg.sourceWallId,
                      origWall?.start || seg.start,
                      origWall?.end || seg.end,
                      true,
                      clientToWorld(e.clientX, e.clientY)
                    );
                    if (!e.shiftKey) onSelectTool?.('select');
                  } else if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                    e.stopPropagation();
                    onToggleDemolishWall(seg.sourceWallId);
                  } else if (activeTool === 'toggle_load' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                    e.stopPropagation();
                    onToggleWallLoadBearing(seg.sourceWallId);
                  } else if (activeTool === 'select') {
                    e.stopPropagation();
                    onSelectEntity({ kind: 'wall', id: seg.sourceWallId });
                  }
                }}
              >
                <polygon
                  points={pts}
                  fill={
                    isSelected
                      ? '#2563EB'
                      : isUnverifiedLoad
                        ? 'url(#loadBearingUnverifiedHatch)'
                        : layerColorMap['01_WALL_LOAD']
                  }
                  stroke={
                    isSelected
                      ? '#60A5FA'
                      : isUnverifiedLoad
                        ? '#C57B27'
                        : layerColorMap['01_WALL_LOAD']
                  }
                  strokeWidth={isUnverifiedLoad ? 24 : 18}
                />
              </g>
            );
          }

          if (!visibleLayers['02_WALL_ORIG']) return null;
          return (
            <g
              key={seg.id}
              data-select-entity={
                interactive ? JSON.stringify({ kind: 'wall', id: seg.sourceWallId }) : undefined
              }
              className={
                interactive
                  ? canTranslateWall
                    ? 'cursor-move'
                    : 'cursor-pointer'
                  : undefined
              }
              onPointerDown={(e) => {
                if (!canTranslateWall || e.button !== 0) return;
                const origWall = wallMap.get(seg.sourceWallId);
                if (!origWall) return;
                e.stopPropagation();
                beginPendingDrag(e, {
                  kind: 'wall_body',
                  wallId: origWall.id,
                  originWorld: clientToWorld(e.clientX, e.clientY),
                  origStart: origWall.start,
                  origEnd: origWall.end,
                });
              }}
              onClick={(e) => {
                if (!interactive) return;
                if (activeTool === 'calibrate_wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                  e.stopPropagation();
                  onSelectEntity({ kind: 'wall', id: seg.sourceWallId });
                  return;
                }
                if (
                  activeTool === 'add_opening' &&
                  !isBaselineLocked &&
                  !isReadOnlyDesignOriginal &&
                  onAddBaseOpening
                ) {
                  e.stopPropagation();
                  onAddBaseOpening(seg.sourceWallId, clientToWorld(e.clientX, e.clientY));
                } else if (activeTool === 'add_door' && (mode === 'layout' || mode === 'construction')) {
                  e.stopPropagation();
                  const origWall = wallMap.get(seg.sourceWallId);
                  onAddDoorOnWall(
                    seg.sourceWallId,
                    origWall?.start || seg.start,
                    origWall?.end || seg.end,
                    false,
                    clientToWorld(e.clientX, e.clientY)
                  );
                } else if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                  e.stopPropagation();
                  onToggleDemolishWall(seg.sourceWallId);
                } else if (activeTool === 'toggle_load' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                  e.stopPropagation();
                  onToggleWallLoadBearing(seg.sourceWallId);
                } else if (activeTool === 'select') {
                  e.stopPropagation();
                  onSelectEntity({ kind: 'wall', id: seg.sourceWallId });
                }
              }}
            >
              <polygon
                points={pts}
                fill={darkCanvas ? '#10151C' : '#FFFFFF'}
                stroke={isSelected ? '#3B82F6' : layerColorMap['02_WALL_ORIG']}
                strokeWidth={isSelected ? 32 : 22}
              />
            </g>
          );
          });
        })()}

        {/* Demolished Wall Spans (exact partial or full segments on A-02 or interactive Layout overlay) */}
        {(mode === 'demolition' ||
          (mode === 'layout' && interactive && (showRenovationOverlay || activeTool === 'toggle_demolish'))) &&
          visibleLayers['03_WALL_DEMO'] &&
          demolishedWallSpans.map((span) => {
            const pts = getWallPolygonPoints(span.start, span.end, span.thickness);
            const mx = (span.start[0] + span.end[0]) / 2;
            const my = (span.start[1] + span.end[1]) / 2;
            return (
              <g
                key={span.id}
                data-select-entity={
                  interactive ? JSON.stringify({ kind: 'wall', id: span.sourceWallId }) : undefined
                }
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive) return;
                  if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                    e.stopPropagation();
                    onToggleDemolishWall(span.sourceWallId);
                  } else if (activeTool === 'select') {
                    e.stopPropagation();
                    onSelectEntity({ kind: 'wall', id: span.sourceWallId });
                  }
                }}
              >
                <polygon
                  points={pts}
                  fill="rgba(250, 204, 21, 0.14)"
                  stroke={layerColorMap['03_WALL_DEMO']}
                  strokeWidth={24}
                  strokeDasharray="110 70"
                />
                <text
                  x={mx}
                  y={my - 90}
                  textAnchor="middle"
                  fill={layerColorMap['03_WALL_DEMO']}
                  fontSize={135}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                  pointerEvents="none"
                >
                  {`拆 L=${Math.round(span.lengthMm)}`}
                </text>
              </g>
            );
          })}

        {/* New Walls (04_WALL_NEW with ANSI31 diagonal hatch) */}
        {(mode === 'construction' ||
          mode === 'layout' ||
          mode === 'mep' ||
          mode === 'ceiling' ||
          mode === 'lighting' ||
          mode === 'paving') &&
          visibleLayers['04_WALL_NEW'] &&
          activeProposal?.new_walls.map((nw, idx) => {
            const isSelected = interactive && selectedEntity?.kind === 'new_wall' && selectedEntity.index === idx;
            const useHatch = mode === 'construction' || (interactive && mode === 'layout' && showRenovationOverlay);
            return (
              <polygon
                key={nw.id || `nw_${idx}`}
                data-select-entity={
                  interactive && (mode === 'layout' || mode === 'construction')
                    ? JSON.stringify({ kind: 'new_wall', index: idx })
                    : undefined
                }
                points={getWallPolygonPoints(nw.start, nw.end, nw.thickness)}
                fill={useHatch ? 'url(#ansi31Hatch)' : 'rgba(248, 113, 113, 0.25)'}
                stroke={isSelected ? '#3B82F6' : layerColorMap['04_WALL_NEW']}
                strokeWidth={isSelected ? 38 : 30}
                className={
                  interactive && (mode === 'layout' || mode === 'construction') ? 'cursor-pointer' : undefined
                }
                onClick={(e) => {
                  if (!interactive || (mode !== 'layout' && mode !== 'construction')) return;
                  e.stopPropagation();
                  if (activeTool === 'add_door') {
                    onAddDoorOnWall(
                      nw.id || `nw_${String(idx + 1).padStart(2, '0')}`,
                      nw.start,
                      nw.end,
                      false,
                      clientToWorld(e.clientX, e.clientY)
                    );
                  } else {
                    onSelectEntity({ kind: 'new_wall', index: idx });
                  }
                }}
              />
            );
          })}

        {/* Openings (Base Doors & Windows, partial-wall demolition aware) */}
        {base.openings.map((op) => {
          const wall = wallMap.get(op.wall_id);
          if (!wall) return null;
          if (mode !== 'original' && isOpeningDemolished(op, wall, activeProposal)) return null;
          return renderOpening(op, wall, interactive);
        })}

        {/* Proposal New Openings (Punched in Stage 2) */}
        {(mode === 'construction' ||
          mode === 'layout' ||
          mode === 'mep' ||
          mode === 'ceiling' ||
          mode === 'lighting' ||
          mode === 'paving') &&
          activeProposal?.new_openings.map((op, idx) => {
            let hostWall = wallMap.get(op.wall_id);
            if (hostWall && isOpeningDemolished(op, hostWall, activeProposal)) return null;
            if (!hostWall) {
              const nw = activeProposal.new_walls.find(
                (w, wIdx) => (w.id || `nw_${String(wIdx + 1).padStart(2, '0')}`) === op.wall_id
              );
              if (nw) {
                hostWall = {
                  id: nw.id || op.wall_id,
                  start: nw.start,
                  end: nw.end,
                  thickness: nw.thickness,
                  is_load_bearing: false,
                  demolishable: true,
                };
              }
            }
            if (!hostWall) return null;
            return renderOpening(
              op,
              hostWall,
              interactive && (mode === 'layout' || mode === 'construction'),
              idx
            );
          })}

        {/* MEP Nodes (Sewage Stacks, Flues, Water Risers, and Ghost Wet-Zone Hints) */}
        {visibleLayers['05_BEAM_MEP'] &&
          base.mep_nodes.map((node) => {
            if (node.is_suggested_ghost && (isBaselineLocked || workflowStage !== 'base')) {
              return null;
            }
            const isGhost = Boolean(node.is_suggested_ghost);
            const isSelected = interactive && selectedEntity?.kind === 'mep' && selectedEntity.id === node.id;
            const col = isSelected ? '#3B82F6' : beamColor;
            const canDragMep =
              interactive &&
              !isGhost &&
              activeTool === 'select' &&
              !isReadOnlyDesignOriginal &&
              Boolean(onMoveMepNode);

            if (isGhost) {
              const r = Math.max(130, node.radius);
              // Offset the ghost pill inward toward the containing room interior so it never
              // collides with perimeter walls or window annotations (e.g. CK860 LD900).
              let pillDx = 0;
              let pillDy = -r - 125;
              const hostRoom =
                (node.room_id ? base.rooms.find((rm) => rm.id === node.room_id) : undefined) ??
                base.rooms.find((rm) => {
                  if (!rm.polygon || rm.polygon.length < 3) return false;
                  const xs = rm.polygon.map((p) => p[0]);
                  const ys = rm.polygon.map((p) => p[1]);
                  return (
                    node.center[0] >= Math.min(...xs) - 120 &&
                    node.center[0] <= Math.max(...xs) + 120 &&
                    node.center[1] >= Math.min(...ys) - 120 &&
                    node.center[1] <= Math.max(...ys) + 120
                  );
                });
              if (hostRoom && hostRoom.polygon && hostRoom.polygon.length >= 3) {
                const xs = hostRoom.polygon.map((p) => p[0]);
                const ys = hostRoom.polygon.map((p) => p[1]);
                const minX = Math.min(...xs);
                const maxX = Math.max(...xs);
                const minY = Math.min(...ys);
                const maxY = Math.max(...ys);
                const rcy = (minY + maxY) * 0.5;
                // Place pill below ghost box if near top wall, above if near bottom wall
                pillDy = node.center[1] < rcy ? r + 125 : -r - 125;
                // Clamp pill horizontally inside the room bounds (pill half-width = 360mm)
                const pillHalfW = 360;
                const margin = 50;
                const roomSpanX = maxX - minX;
                if (roomSpanX <= pillHalfW * 2 + margin * 2) {
                  pillDx = Math.max(-340, Math.min(340, (minX + maxX) * 0.5 - node.center[0]));
                } else if (node.center[0] - pillHalfW < minX + margin) {
                  pillDx = Math.min(340, minX + margin - (node.center[0] - pillHalfW));
                } else if (node.center[0] + pillHalfW > maxX - margin) {
                  pillDx = Math.max(-340, maxX - margin - (node.center[0] + pillHalfW));
                }
              }
              return (
                <g
                  key={node.id}
                  transform={`translate(${node.center[0]}, ${node.center[1]})`}
                  className={interactive ? 'cursor-pointer group' : undefined}
                  onClick={(e) => {
                    if (!interactive) return;
                    e.stopPropagation();
                    onMaterializeGhostMep?.(node.id);
                  }}
                >
                  <rect
                    x={-r}
                    y={-r}
                    width={r * 2}
                    height={r * 2}
                    rx={28}
                    fill={darkCanvas ? 'rgba(232, 121, 249, 0.10)' : 'rgba(162, 28, 175, 0.07)'}
                    stroke={col}
                    strokeWidth={18}
                    strokeDasharray="60 40"
                  />
                  <g transform={`translate(${Math.round(pillDx)}, ${Math.round(pillDy)})`}>
                    <rect
                      x={-360}
                      y={-95}
                      width={720}
                      height={175}
                      rx={45}
                      fill={darkCanvas ? '#241B29' : '#FAF5FF'}
                      stroke={col}
                      strokeWidth={14}
                    />
                    <text
                      x={-40}
                      y={28}
                      textAnchor="middle"
                      fill={col}
                      fontSize={105}
                      fontWeight={600}
                    >
                      {node.type === 'flue' ? '+ 烟道' : '+ 立管'}
                    </text>
                    {onDismissGhostMep && (
                      <g
                        transform="translate(260, -8)"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDismissGhostMep(node.id);
                        }}
                      >
                        <circle r={62} fill="transparent" />
                        <line x1={-32} y1={-32} x2={32} y2={32} stroke={col} strokeWidth={18} />
                        <line x1={32} y1={-32} x2={-32} y2={32} stroke={col} strokeWidth={18} />
                      </g>
                    )}
                  </g>
                </g>
              );
            }

            return (
              <g
                key={node.id}
                data-select-entity={interactive ? JSON.stringify({ kind: 'mep', id: node.id }) : undefined}
                transform={`translate(${node.center[0]}, ${node.center[1]})`}
                className={interactive ? (canDragMep ? 'cursor-grab' : 'cursor-pointer') : undefined}
                onPointerDown={(e) => {
                  if (!canDragMep || e.button !== 0) return;
                  e.stopPropagation();
                  onSelectEntity({ kind: 'mep', id: node.id });
                  const pt = clientToWorld(e.clientX, e.clientY);
                  beginPendingDrag(e, {
                    kind: 'mep_node',
                    mepId: node.id,
                    offsetX: pt[0] - node.center[0],
                    offsetY: pt[1] - node.center[1],
                  });
                }}
                onClick={(e) => {
                  if (!interactive || activeTool !== 'select') return;
                  e.stopPropagation();
                  onSelectEntity({ kind: 'mep', id: node.id });
                }}
              >
                {node.type === 'flue' ? (
                  <>
                    <rect
                      x={-node.radius}
                      y={-node.radius}
                      width={node.radius * 2}
                      height={node.radius * 2}
                      fill={darkCanvas ? 'rgba(232, 121, 249, 0.14)' : 'rgba(162, 28, 175, 0.1)'}
                      stroke={col}
                      strokeWidth={22}
                    />
                    <line x1={-node.radius} y1={-node.radius} x2={node.radius} y2={node.radius} stroke={col} strokeWidth={16} />
                    <line x1={node.radius} y1={-node.radius} x2={-node.radius} y2={node.radius} stroke={col} strokeWidth={16} />
                    <text y={node.radius + 140} textAnchor="middle" fill={col} fontSize={120}>
                      烟道
                    </text>
                  </>
                ) : (
                  <>
                    <circle
                      r={Math.max(70, node.radius)}
                      fill={darkCanvas ? 'rgba(232, 121, 249, 0.22)' : 'rgba(162, 28, 175, 0.12)'}
                      stroke={col}
                      strokeWidth={22}
                    />
                    <line x1={-70} y1={0} x2={70} y2={0} stroke={col} strokeWidth={14} />
                    <line x1={0} y1={-70} x2={0} y2={70} stroke={col} strokeWidth={14} />
                    <text y={185} textAnchor="middle" fill={col} fontSize={115}>
                      {node.type === 'sewage_stack'
                        ? '立管'
                        : node.type === 'water_riser'
                          ? '给水'
                          : node.type === 'floor_drain'
                            ? '地漏'
                            : node.type === 'ac_hole'
                              ? '空调孔'
                              : node.type === 'gas_meter'
                                ? '燃气表'
                                : node.type === 'main_water_valve'
                                  ? '总水阀'
                                  : node.id}
                    </text>
                  </>
                )}
              </g>
            );
          })}

        {/* Furniture BLOCKs (on Layout sheet, and dimmed background on MEP / Lighting reference sheets) */}
        {(mode === 'layout' || mode === 'mep' || mode === 'lighting') &&
          activeProposal?.furniture_blocks.map((furn, index) => {
            const def = getBlockDefinition(furn.block_name);
            if (!visibleLayers[def.layer]) return null;
            const isRefSheet = mode === 'mep' || mode === 'lighting';
            const isSelected =
              !isRefSheet && interactive && isEntitySelected({ kind: 'furniture', index });
            const col = isSelected ? '#3B82F6' : layerColorMap[def.layer];
            const minDim = Math.min(furn.width, furn.depth);

            const furnPassThrough =
              isRefSheet ||
              activeTool === 'toggle_demolish' ||
              activeTool === 'draw_new_wall' ||
              activeTool === 'add_door' ||
              activeTool === 'place_furniture' ||
              activeTool === 'place_mep_point';
            return (
              <g
                key={`${furn.block_name}_${index}`}
                data-select-entity={
                  interactive && !isRefSheet ? JSON.stringify({ kind: 'furniture', index }) : undefined
                }
                transform={`translate(${furn.insert_point[0]}, ${furn.insert_point[1]}) rotate(${furn.rotation_deg})`}
                pointerEvents={furnPassThrough ? 'none' : undefined}
                opacity={mode === 'lighting' ? 0.24 : mode === 'mep' ? 0.34 : furnPassThrough ? 0.48 : 1}
                className={interactive && !furnPassThrough ? 'cursor-move' : undefined}
                onPointerDown={(e) => {
                  if (!interactive || isRefSheet || activeTool !== 'select' || e.button !== 0) return;
                  e.stopPropagation();
                  onSelectEntity({ kind: 'furniture', index });
                  const wpt = clientToWorld(e.clientX, e.clientY);
                  beginPendingDrag(e, {
                    kind: 'furniture',
                    index,
                    offsetX: wpt[0] - furn.insert_point[0],
                    offsetY: wpt[1] - furn.insert_point[1],
                    duplicateOnDrop: e.altKey,
                  });
                }}
              >
                {/* Invisible hit box */}
                <rect
                  x={-furn.width / 2}
                  y={-furn.depth / 2}
                  width={furn.width}
                  height={furn.depth}
                  fill={isSelected ? 'rgba(59, 130, 246, 0.18)' : 'rgba(148, 163, 184, 0.04)'}
                  stroke="none"
                />
                {def.primitives.map((prim, pIdx) => {
                  if (prim.kind === 'rect') {
                    return (
                      <rect
                        key={pIdx}
                        x={prim.x * furn.width}
                        y={prim.y * furn.depth}
                        width={prim.w * furn.width}
                        height={prim.h * furn.depth}
                        fill="none"
                        stroke={col}
                        strokeWidth={isSelected ? 24 : 16}
                      />
                    );
                  }
                  if (prim.kind === 'line') {
                    return (
                      <line
                        key={pIdx}
                        x1={prim.x1 * furn.width}
                        y1={prim.y1 * furn.depth}
                        x2={prim.x2 * furn.width}
                        y2={prim.y2 * furn.depth}
                        stroke={col}
                        strokeWidth={14}
                      />
                    );
                  }
                  if (prim.kind === 'circle') {
                    return (
                      <circle
                        key={pIdx}
                        cx={prim.cx * furn.width}
                        cy={prim.cy * furn.depth}
                        r={prim.r * minDim}
                        fill="none"
                        stroke={col}
                        strokeWidth={14}
                      />
                    );
                  }
                  return null;
                })}
              </g>
            );
          })}

        {/* Appliance & Fixture Clearance Zones: visible on selection OR automatically highlighted on conflict */}
        {mode === 'layout' &&
          interactive &&
          clearanceZones.map((zone) => {
            const isSelectedFurn =
              selectedEntity?.kind === 'furniture' && selectedEntity.index === zone.furnitureIndex;
            if (!zone.isConflicting && !isSelectedFurn) return null;
            const ptsStr = zone.poly.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
            const haloCol = darkCanvas ? '#10151C' : '#FFFFFF';
            return (
              <g key={`clr_${zone.furnitureIndex}`} pointerEvents="none">
                <polygon
                  points={ptsStr}
                  fill={zone.isConflicting ? 'url(#conflictHatch)' : 'rgba(56, 189, 248, 0.12)'}
                  stroke={zone.isConflicting ? '#EF4444' : '#38BDF8'}
                  strokeWidth={zone.isConflicting ? 22 : 18}
                  strokeDasharray="75 45"
                />
                <text
                  x={zone.center[0]}
                  y={zone.center[1] + 40}
                  textAnchor="middle"
                  fill={zone.isConflicting ? (darkCanvas ? '#FCA5A5' : '#B91C1C') : (darkCanvas ? '#7DD3FC' : '#0369A1')}
                  stroke={haloCol}
                  strokeWidth={36}
                  paintOrder="stroke"
                  fontSize={118}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                >
                  {zone.isConflicting ? `净区受阻 · ${zone.conflictReason || zone.zoneLabel}` : zone.zoneLabel}
                </text>
              </g>
            );
          })}

        {/* Terracotta Red / Amber Real Clearance Dimension Lines (ERG-04 / CLR-05 / AC-01 / MEP-01) */}
        {mode === 'layout' &&
          interactive &&
          activeDimensionIssues.length > 0 &&
          (() => {
            const isIssueFocused = (issue: BimIssue): boolean => {
              if (
                focusPoint &&
                issue.focusPoint &&
                Math.hypot(focusPoint[0] - issue.focusPoint[0], focusPoint[1] - issue.focusPoint[1]) < 120
              ) {
                return true;
              }
              if (selectedEntity && issue.entity && selectedEntity.kind === issue.entity.kind) {
                if ('id' in selectedEntity && 'id' in issue.entity) {
                  return selectedEntity.id === issue.entity.id;
                }
                if ('index' in selectedEntity && 'index' in issue.entity) {
                  return selectedEntity.index === issue.entity.index;
                }
              }
              return false;
            };

            const anyFocused = activeDimensionIssues.some(isIssueFocused);
            // Render focused issues last so they sit on top of staggered neighbors
            const ordered = [...activeDimensionIssues].sort((a, b) => {
              const fa = isIssueFocused(a) ? 1 : 0;
              const fb = isIssueFocused(b) ? 1 : 0;
              if (fa !== fb) return fa - fb;
              return a.severity === 'red' && b.severity !== 'red' ? 1 : -1;
            });

            const placedPills: Array<{ cx: number; cy: number; hw: number; hh: number }> = [];
            const pillH = 156;
            const hh = pillH / 2 + 24;
            const overlapArea = (
              ax: number,
              ay: number,
              ahw: number,
              ahh: number,
              b: { cx: number; cy: number; hw: number; hh: number }
            ) => {
              const ox = Math.max(0, Math.min(ax + ahw, b.cx + b.hw) - Math.max(ax - ahw, b.cx - b.hw));
              const oy = Math.max(0, Math.min(ay + ahh, b.cy + b.hh) - Math.max(ay - ahh, b.cy - b.hh));
              return ox * oy;
            };

            return ordered.map((issue) => {
              const dim = issue.dimensionLine;
              if (!dim) return null;
              const dx = dim.p2[0] - dim.p1[0];
              const dy = dim.p2[1] - dim.p1[1];
              const len = Math.hypot(dx, dy);
              if (len < 15) return null;
              const ux = dx / len;
              const uy = dy / len;
              const nx = -uy;
              const ny = ux;
              const arrowLen = Math.min(75, len * 0.25);
              const arrowHalf = Math.min(34, arrowLen * 0.45);
              const tickHalf = 55;
              const strokeCol = issue.severity === 'red' ? '#C84B31' : '#C57B27';
              const badgeBg = issue.severity === 'red' ? '#FCF0ED' : '#FDF6EB';
              const mx = (dim.p1[0] + dim.p2[0]) / 2;
              const my = (dim.p1[1] + dim.p2[1]) / 2;
              const a1L: Point2D = [
                dim.p1[0] + ux * arrowLen + nx * arrowHalf,
                dim.p1[1] + uy * arrowLen + ny * arrowHalf,
              ];
              const a1R: Point2D = [
                dim.p1[0] + ux * arrowLen - nx * arrowHalf,
                dim.p1[1] + uy * arrowLen - ny * arrowHalf,
              ];
              const a2L: Point2D = [
                dim.p2[0] - ux * arrowLen + nx * arrowHalf,
                dim.p2[1] - uy * arrowLen + ny * arrowHalf,
              ];
              const a2R: Point2D = [
                dim.p2[0] - ux * arrowLen - nx * arrowHalf,
                dim.p2[1] - uy * arrowLen - ny * arrowHalf,
              ];
              const opSymbol = dim.actualMm > dim.requiredMm ? '≤' : '≥';
              const labelText = dim.label
                ? `${dim.label} (需${opSymbol}${dim.requiredMm})`
                : `${dim.actualMm}mm (需${opSymbol}${dim.requiredMm})`;
              // CJK glyphs are ~1.6x wider than JetBrains Mono ASCII digits at fontSize=100
              let approxTextW = 84;
              for (const ch of labelText) {
                approxTextW += ch.charCodeAt(0) > 0x2e7f ? 104 : 64;
              }
              const pillW = Math.max(440, approxTextW);
              const hw = pillW / 2 + 24;

              // Lightweight collision-avoidance stagger along normal & vertical offsets
              const candidates: Array<[number, number]> = [
                [mx, my],
                [mx + nx * 210, my + ny * 210],
                [mx - nx * 210, my - ny * 210],
                [mx, my - 210],
                [mx, my + 210],
                [mx + nx * 410, my + ny * 410],
                [mx - nx * 410, my - ny * 410],
                [mx + 260, my - 240],
                [mx - 260, my + 240],
              ];
              let bestX = mx;
              let bestY = my;
              let bestScore = Infinity;
              for (const [cx, cy] of candidates) {
                let totalOverlap = 0;
                for (const prev of placedPills) {
                  totalOverlap += overlapArea(cx, cy, hw, hh, prev);
                }
                if (totalOverlap === 0) {
                  bestX = cx;
                  bestY = cy;
                  bestScore = 0;
                  break;
                }
                if (totalOverlap < bestScore) {
                  bestScore = totalOverlap;
                  bestX = cx;
                  bestY = cy;
                }
              }
              placedPills.push({ cx: bestX, cy: bestY, hw, hh });

              const staggered = Math.hypot(bestX - mx, bestY - my) > 45;
              const focused = isIssueFocused(issue);
              const groupOpacity = anyFocused && !focused ? 0.55 : 0.98;

              return (
                <g key={`dim_${issue.id}`} pointerEvents="none" opacity={groupOpacity}>
                  {/* Extension end ticks */}
                  <line
                    x1={dim.p1[0] - nx * tickHalf}
                    y1={dim.p1[1] - ny * tickHalf}
                    x2={dim.p1[0] + nx * tickHalf}
                    y2={dim.p1[1] + ny * tickHalf}
                    stroke={strokeCol}
                    strokeWidth={focused ? 24 : 18}
                  />
                  <line
                    x1={dim.p2[0] - nx * tickHalf}
                    y1={dim.p2[1] - ny * tickHalf}
                    x2={dim.p2[0] + nx * tickHalf}
                    y2={dim.p2[1] + ny * tickHalf}
                    stroke={strokeCol}
                    strokeWidth={focused ? 24 : 18}
                  />
                  {/* Main dimension line */}
                  <line
                    x1={dim.p1[0]}
                    y1={dim.p1[1]}
                    x2={dim.p2[0]}
                    y2={dim.p2[1]}
                    stroke={strokeCol}
                    strokeWidth={focused ? 28 : 22}
                  />
                  {/* Double arrowheads */}
                  <polygon
                    points={`${dim.p1[0]},${dim.p1[1]} ${a1L[0]},${a1L[1]} ${a1R[0]},${a1R[1]}`}
                    fill={strokeCol}
                  />
                  <polygon
                    points={`${dim.p2[0]},${dim.p2[1]} ${a2L[0]},${a2L[1]} ${a2R[0]},${a2R[1]}`}
                    fill={strokeCol}
                  />
                  {/* Subtle leader line when staggered away from cramped zone */}
                  {staggered && (
                    <line
                      x1={mx}
                      y1={my}
                      x2={bestX}
                      y2={bestY}
                      stroke={strokeCol}
                      strokeWidth={12}
                      strokeDasharray="36 24"
                      strokeOpacity={0.75}
                    />
                  )}
                  {/* Tabular-nums dimension badge */}
                  <rect
                    x={bestX - pillW / 2}
                    y={bestY - pillH / 2}
                    width={pillW}
                    height={pillH}
                    rx={30}
                    fill={darkCanvas ? '#1C1B18' : badgeBg}
                    stroke={strokeCol}
                    strokeWidth={focused ? 22 : 15}
                  />
                  <text
                    x={bestX}
                    y={bestY + 34}
                    textAnchor="middle"
                    fill={darkCanvas ? '#FCA5A5' : strokeCol}
                    fontSize={100}
                    fontWeight={700}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {labelText}
                  </text>
                </g>
              );
            });
          })()}

        {/* Residential MEP Points (10_MEP_ELEC & 11_MEP_PLUMB) */}
        {(mode === 'mep' || (mode === 'layout' && (showMepOverlay || activeTool === 'place_mep_point'))) &&
          (activeProposal?.mep_points || []).map((mp, idx) =>
            renderMepPointSymbol(mp, idx, interactive && (mode === 'layout' || mode === 'mep'))
          )}

        {/* A-07 Lighting Fixtures & Switching Circuits (13_LIGHT_CTRL) */}
        {mode === 'lighting' &&
          visibleLayers['13_LIGHT_CTRL'] &&
          activeProposal?.ceiling_plan &&
          (() => {
            const cp = activeProposal.ceiling_plan;
            const lightCol = layerColorMap['13_LIGHT_CTRL'];
            const swCol = layerColorMap['10_MEP_ELEC'];
            const haloCol = darkCanvas ? '#10151C' : '#FFFFFF';
            const canEditLighting = interactive && activeTool === 'select';
            return (
              <g pointerEvents={canEditLighting ? undefined : 'none'}>
                {/* Switching control Bezier arcs & draggable switch symbols */}
                {cp.circuits.map((cir, cIdx) => (
                  <g key={cir.id}>
                    {cir.arcs.map((arc, aIdx) => (
                      <path
                        key={`${cir.id}_a_${aIdx}`}
                        d={`M ${arc.from[0]} ${arc.from[1]} Q ${arc.control[0]} ${arc.control[1]} ${arc.to[0]} ${arc.to[1]}`}
                        fill="none"
                        stroke={lightCol}
                        strokeWidth={18}
                        strokeDasharray="70 45"
                        opacity={0.82}
                        pointerEvents="none"
                      />
                    ))}
                    {cir.switch_positions.map((sw, sIdx) => (
                      <g
                        key={`${cir.id}_sw_${sIdx}`}
                        transform={`translate(${sw[0]}, ${sw[1]})`}
                        className={canEditLighting ? 'cursor-move' : undefined}
                        onPointerDown={(e) => {
                          if (!canEditLighting || e.button !== 0) return;
                          e.stopPropagation();
                          beginPendingDrag(e, { kind: 'lighting_switch', circuitIndex: cIdx, switchIndex: sIdx });
                        }}
                      >
                        <circle r={130} fill="transparent" />
                        <circle r={58} fill={haloCol} stroke={swCol} strokeWidth={22} />
                        <line x1={38} y1={-38} x2={115} y2={-115} stroke={swCol} strokeWidth={22} />
                        <line x1={115} y1={-115} x2={155} y2={-85} stroke={swCol} strokeWidth={20} />
                        <text
                          x={110}
                          y={55}
                          fill={swCol}
                          stroke={haloCol}
                          strokeWidth={30}
                          paintOrder="stroke"
                          fontSize={96}
                          fontWeight={600}
                          fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                          pointerEvents="none"
                        >
                          {`${cir.id}${cir.control_type === '2-way' ? ' 双控' : cir.control_type === '3-way' ? ' 三控' : ''}`}
                        </text>
                      </g>
                    ))}
                  </g>
                ))}

                {/* Luminaire Symbols (Clickable & Draggable in A-07) */}
                {cp.luminaires.map((lt, lIdx) => {
                  const isSelected =
                    canEditLighting && isEntitySelected({ kind: 'luminaire', index: lIdx });
                  const col = isSelected ? '#3B82F6' : lightCol;
                  return (
                    <g key={lt.id}>
                      {lt.kind === 'linear_strip' && lt.end_position ? (
                        <g
                          data-select-entity={
                            canEditLighting ? JSON.stringify({ kind: 'luminaire', index: lIdx }) : undefined
                          }
                          className={canEditLighting ? 'cursor-move' : undefined}
                          onPointerDown={(e) => {
                            if (!canEditLighting || e.button !== 0) return;
                            e.stopPropagation();
                            onSelectEntity({ kind: 'luminaire', index: lIdx });
                            const wpt = clientToWorld(e.clientX, e.clientY);
                            beginPendingDrag(e, {
                              kind: 'luminaire',
                              index: lIdx,
                              offsetX: wpt[0] - lt.position[0],
                              offsetY: wpt[1] - lt.position[1],
                              endDx: lt.end_position![0] - lt.position[0],
                              endDy: lt.end_position![1] - lt.position[1],
                              duplicateOnDrop: e.altKey,
                            });
                          }}
                        >
                          <line
                            x1={lt.position[0]}
                            y1={lt.position[1]}
                            x2={lt.end_position[0]}
                            y2={lt.end_position[1]}
                            stroke="transparent"
                            strokeWidth={180}
                            strokeLinecap="round"
                          />
                          <line
                            x1={lt.position[0]}
                            y1={lt.position[1]}
                            x2={lt.end_position[0]}
                            y2={lt.end_position[1]}
                            stroke={col}
                            strokeWidth={isSelected ? 64 : 46}
                            strokeLinecap="round"
                            opacity={0.32}
                          />
                          <line
                            x1={lt.position[0]}
                            y1={lt.position[1]}
                            x2={lt.end_position[0]}
                            y2={lt.end_position[1]}
                            stroke={col}
                            strokeWidth={isSelected ? 30 : 22}
                            strokeLinecap="round"
                          />
                          <text
                            x={(lt.position[0] + lt.end_position[0]) / 2}
                            y={(lt.position[1] + lt.end_position[1]) / 2 - 75}
                            textAnchor="middle"
                            fill={col}
                            stroke={haloCol}
                            strokeWidth={32}
                            paintOrder="stroke"
                            fontSize={100}
                            fontWeight={600}
                            pointerEvents="none"
                          >
                            {`[${lt.circuit_id}] ${lt.label}`}
                          </text>
                          {isSelected && (
                            <>
                              <circle
                                cx={lt.position[0]}
                                cy={lt.position[1]}
                                r={95}
                                fill="#2563EB"
                                stroke="#FFFFFF"
                                strokeWidth={28}
                                className="cursor-grab"
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  beginPendingDrag(e, { kind: 'luminaire_end', index: lIdx, which: 'start' });
                                }}
                              />
                              <circle
                                cx={lt.end_position[0]}
                                cy={lt.end_position[1]}
                                r={95}
                                fill="#2563EB"
                                stroke="#FFFFFF"
                                strokeWidth={28}
                                className="cursor-grab"
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  beginPendingDrag(e, { kind: 'luminaire_end', index: lIdx, which: 'end' });
                                }}
                              />
                            </>
                          )}
                        </g>
                      ) : (
                        <g
                          data-select-entity={
                            canEditLighting ? JSON.stringify({ kind: 'luminaire', index: lIdx }) : undefined
                          }
                          transform={`translate(${lt.position[0]}, ${lt.position[1]})`}
                          className={canEditLighting ? 'cursor-move' : undefined}
                          onPointerDown={(e) => {
                            if (!canEditLighting || e.button !== 0) return;
                            e.stopPropagation();
                            onSelectEntity({ kind: 'luminaire', index: lIdx });
                            const wpt = clientToWorld(e.clientX, e.clientY);
                            beginPendingDrag(e, {
                              kind: 'luminaire',
                              index: lIdx,
                              offsetX: wpt[0] - lt.position[0],
                              offsetY: wpt[1] - lt.position[1],
                              duplicateOnDrop: e.altKey,
                            });
                          }}
                        >
                          <circle r={175} fill="transparent" />
                          {isSelected && (
                            <circle
                              r={lt.kind === 'bath_heater' ? 310 : lt.kind === 'panel_light' ? 230 : 155}
                              fill="rgba(59, 130, 246, 0.16)"
                              stroke="#3B82F6"
                              strokeWidth={24}
                              strokeDasharray="65 35"
                            />
                          )}
                          {lt.kind === 'downlight' && (
                            <>
                              <circle r={80} fill="rgba(253, 224, 71, 0.16)" stroke={col} strokeWidth={22} />
                              <circle r={32} fill={col} />
                            </>
                          )}
                          {(lt.kind === 'spotlight' || lt.kind === 'mirror_light') && (
                            <>
                              <circle r={72} fill="rgba(253, 224, 71, 0.16)" stroke={col} strokeWidth={22} />
                              <line x1={-50} y1={-50} x2={50} y2={50} stroke={col} strokeWidth={20} />
                              <line x1={50} y1={-50} x2={-50} y2={50} stroke={col} strokeWidth={20} />
                            </>
                          )}
                          {lt.kind === 'pendant' && (
                            <>
                              <circle r={145} fill="rgba(253, 224, 71, 0.18)" stroke={col} strokeWidth={24} />
                              <circle r={68} fill="none" stroke={col} strokeWidth={18} />
                              <line x1={-175} y1={0} x2={175} y2={0} stroke={col} strokeWidth={18} />
                              <line x1={0} y1={-175} x2={0} y2={175} stroke={col} strokeWidth={18} />
                            </>
                          )}
                          {lt.kind === 'panel_light' && (
                            <>
                              <rect x={-165} y={-165} width={330} height={330} fill="rgba(253, 224, 71, 0.12)" stroke={col} strokeWidth={22} />
                              <line x1={-165} y1={-165} x2={165} y2={165} stroke={col} strokeWidth={16} />
                            </>
                          )}
                          {lt.kind === 'bath_heater' && (
                            <>
                              <rect x={-280} y={-140} width={560} height={280} fill="rgba(251, 146, 60, 0.16)" stroke={col} strokeWidth={24} />
                              <line x1={-280} y1={-140} x2={280} y2={140} stroke={col} strokeWidth={18} />
                              <line x1={-280} y1={140} x2={280} y2={-140} stroke={col} strokeWidth={18} />
                            </>
                          )}
                          <text
                            x={110}
                            y={35}
                            fill={col}
                            stroke={haloCol}
                            strokeWidth={32}
                            paintOrder="stroke"
                            fontSize={96}
                            fontWeight={600}
                            fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                            pointerEvents="none"
                          >
                            {`[${lt.circuit_id}] ${lt.label}`}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
            );
          })()}

        {/* Exterior 2-Tier Dimension Chains & North Arrow (09_DIM_ANNO) */}
        <AxisDimensionLayer
          visible={Boolean(visibleLayers['09_DIM_ANNO'])}
          hasWalls={base.walls.length > 0}
          bounds={bounds}
          xAxes={xAxes}
          yAxes={yAxes}
          dimColor={dimColor}
          northAngleDeg={document.meta.north_angle_deg}
        />

        {/* Interactive Wall Endpoint Grip Handles (P2-2: Screen-constant radius) */}
        {interactive &&
          !isBaselineLocked &&
          !isReadOnlyDesignOriginal &&
          selectedEntity?.kind === 'wall' &&
          (() => {
            const w = wallMap.get(selectedEntity.id);
            if (!w) return null;
            const gripR = Math.max(36, Math.min(150, Math.round(getMmPerPx() * 6.5)));
            const gripStroke = Math.max(10, Math.round(gripR * 0.28));
            return (
              <g>
                {(['start', 'end'] as const).map((which) => (
                  <circle
                    key={which}
                    cx={w[which][0]}
                    cy={w[which][1]}
                    r={gripR}
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth={gripStroke}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      beginPendingDrag(e, { kind: 'wall_end', wallId: w.id, which });
                    }}
                  />
                ))}
              </g>
            );
          })()}

        {/* Interactive Beam Endpoint Grip Handles when beam is selected */}
        {interactive &&
          !isReadOnlyDesignOriginal &&
          selectedEntity?.kind === 'beam' &&
          onUpdateBeamEndpoint &&
          (() => {
            const b = base.beams.find((item) => item.id === selectedEntity.id);
            if (!b || (!b.is_custom && isBaselineLocked)) return null;
            const beamLen = Math.round(wallLengthMm(b.start, b.end));
            const mx = (b.start[0] + b.end[0]) / 2;
            const my = (b.start[1] + b.end[1]) / 2;
            const gripR = Math.max(36, Math.min(150, Math.round(getMmPerPx() * 6.5)));
            const gripStroke = Math.max(10, Math.round(gripR * 0.28));
            return (
              <g>
                {(['start', 'end'] as const).map((which) => (
                  <circle
                    key={which}
                    cx={b[which][0]}
                    cy={b[which][1]}
                    r={gripR}
                    fill="#C026D3"
                    stroke="#FFFFFF"
                    strokeWidth={gripStroke}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      beginPendingDrag(e, { kind: 'beam_end', beamId: b.id, which });
                    }}
                  />
                ))}
                {dragState?.kind === 'beam_end' && dragState.beamId === b.id && (
                  <g pointerEvents="none" transform={`translate(${mx}, ${my - b.width_lk / 2 - 220})`}>
                    <rect x={-360} y={-120} width={720} height={200} rx={36} fill="#0F172A" opacity={0.92} />
                    <text
                      x={0}
                      y={24}
                      textAnchor="middle"
                      fill="#F8FAFC"
                      fontSize={120}
                      fontWeight={600}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {`净长 ${beamLen} mm`}
                    </text>
                  </g>
                )}
              </g>
            );
          })()}

        {/* Interactive Room Polygon Vertex & Edge Midpoint Handles */}
        {interactive &&
          mode === 'original' &&
          !isBaselineLocked &&
          !isReadOnlyDesignOriginal &&
          selectedEntity?.kind === 'room' &&
          onUpdateRoomPolygon &&
          (() => {
            const room = base.rooms.find((r) => r.id === selectedEntity.id);
            if (!room || room.polygon.length < 3) return null;
            return (
              <g>
                <polygon
                  points={room.polygon.map((p) => `${p[0]},${p[1]}`).join(' ')}
                  fill="none"
                  stroke="#0284C7"
                  strokeWidth={28}
                  strokeDasharray="110 70"
                  pointerEvents="none"
                />
                {/* Edge midpoint '+' handles to insert vertex */}
                {room.polygon.map((pt, idx) => {
                  const nextPt = room.polygon[(idx + 1) % room.polygon.length];
                  const mx = (pt[0] + nextPt[0]) / 2;
                  const my = (pt[1] + nextPt[1]) / 2;
                  return (
                    <g
                      key={`rm_mid_${idx}`}
                      transform={`translate(${mx}, ${my})`}
                      className="cursor-copy"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateRoomPolygon(room.id, insertRoomVertex(room.polygon, idx), false);
                      }}
                    >
                      <circle
                        r={82}
                        fill="#FFFFFF"
                        stroke="#0284C7"
                        strokeWidth={24}
                        opacity={0.9}
                      />
                      <line x1={-36} y1={0} x2={36} y2={0} stroke="#0284C7" strokeWidth={22} />
                      <line x1={0} y1={-36} x2={0} y2={36} stroke="#0284C7" strokeWidth={22} />
                    </g>
                  );
                })}
                {/* Polygon vertex handles: drag to move, double-click/right-click to delete */}
                {room.polygon.map((pt, idx) => (
                  <circle
                    key={`rm_v_${idx}`}
                    cx={pt[0]}
                    cy={pt[1]}
                    r={108}
                    fill="#0284C7"
                    stroke="#FFFFFF"
                    strokeWidth={30}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      beginPendingDrag(e, { kind: 'room_vertex', roomId: room.id, vertexIndex: idx });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (room.polygon.length > 3) {
                        onUpdateRoomPolygon(room.id, removeRoomVertex(room.polygon, idx), false);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (room.polygon.length > 3) {
                        onUpdateRoomPolygon(room.id, removeRoomVertex(room.polygon, idx), false);
                      }
                    }}
                  />
                ))}
              </g>
            );
          })()}

        {/* Interactive New Wall Endpoint Grip Handles when new_wall is selected */}
        {interactive &&
          (mode === 'layout' || mode === 'construction') &&
          selectedEntity?.kind === 'new_wall' &&
          activeProposal &&
          (() => {
            const nw = activeProposal.new_walls[selectedEntity.index];
            if (!nw) return null;
            return (
              <g>
                {(['start', 'end'] as const).map((which) => (
                  <circle
                    key={which}
                    cx={nw[which][0]}
                    cy={nw[which][1]}
                    r={115}
                    fill="#EF4444"
                    stroke="#FFFFFF"
                    strokeWidth={32}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      beginPendingDrag(e, { kind: 'new_wall_end', index: selectedEntity.index, which });
                    }}
                  />
                ))}
              </g>
            );
          })()}

        {/* Spec 2: Click-to-Edit On-Canvas Witness Dimensions */}
        {interactive && selectedEntities.length <= 1 && !dragState && (
          <InlineWitnessDimensionsSvg
            items={witnessItems}
            mmPerPx={getMmPerPx()}
            darkCanvas={darkCanvas}
            activeItemId={activeWitnessEdit?.item.id ?? null}
            anchorMode={witnessAnchorMode}
            onSelectItem={(item, e) => {
              const rect = containerRef.current?.getBoundingClientRect();
              const x = rect ? e.clientX - rect.left : e.clientX;
              const y = rect ? e.clientY - rect.top : e.clientY;
              setActiveWitnessEdit({ item, screenPos: { x, y } });
            }}
          />
        )}

        {/* Isolated High-Frequency Drag & Placement Ghost Layer */}
        <DragGhostLayer
          interactive={interactive}
          mode={mode}
          activeTool={activeTool}
          base={base}
          activeProposal={activeProposal}
          bounds={bounds}
          marginX={marginX}
          marginY={marginY}
          cursorInCanvas={cursorInCanvas}
          cursorWorld={cursorWorld}
          snapGuides={snapGuides}
          snapFurnitureCenter={snapFurnitureCenter}
          pendingFurnitureBlock={pendingFurnitureBlock}
          pendingFurnitureRotation={pendingFurnitureRotation}
          pendingMepKind={pendingMepKind}
          pendingHvacKind={pendingHvacKind}
          pendingLuminaireKind={pendingLuminaireKind}
          layerColorMap={layerColorMap}
          draftWallStart={draftWallStart}
          draftWallEnd={geoSnapResult?.point ?? null}
          draftNumericBuffer={draftNumericBuffer}
          geoSnapResult={geoSnapResult}
          weldedCornerPoints={weldedCornerPoints}
          liveDragHud={liveDragHud}
          marqueeBox={marqueeBox ? { start: marqueeBox.start, end: marqueeBox.end } : null}
          mmPerPx={getMmPerPx()}
          scaleCalibA={scaleCalibA}
          scaleCalibB={scaleCalibB}
          focusPoint={focusPoint}
        />
      </g>
    );
  };

  const exportSheetTitles: Record<ExportSheetId, string> = {
    original: 'A-01 原始结构图',
    demolition: 'A-02 墙体拆除图',
    construction: 'A-03 新建墙体图',
    layout: `A-04 平面布置图${activeProposal ? ` · ${activeProposal.proposal_name}` : ''}`,
    mep: `A-05 水电点位图${activeProposal ? ` · ${activeProposal.proposal_name}` : ''}`,
    ceiling: `A-06 天花吊顶标高图${activeProposal ? ` · ${activeProposal.proposal_name}` : ''}`,
    lighting: `A-07 灯位与灯控回路图${activeProposal ? ` · ${activeProposal.proposal_name}` : ''}`,
    paving: `A-08 地面铺贴图${activeProposal ? ` · ${activeProposal.proposal_name}` : ''}`,
  };

  const currentViewLabel =
    sheetMode === 'quad'
      ? exportCount === 1
        ? exportSheetTitles[activeExportSheets[0]]
        : `施工图总览 (${exportCount}张)`
      : exportSheetTitles[sheetMode];

  // Compute contextual floating action bar for selected editable entity
  const floatingActionContext = useMemo(() => {
    if (isQuad || !selectedEntity) return null;
    if (selectedEntity.kind === 'furniture' && activeProposal) {
      const furn = activeProposal.furniture_blocks[selectedEntity.index];
      if (!furn) return null;
      const def = getBlockDefinition(furn.block_name);
      return {
        label: def.label,
        canRotate: true,
        canDuplicate: true,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'mep_point' && activeProposal) {
      const mp = (activeProposal.mep_points || [])[selectedEntity.index];
      if (!mp) return null;
      return {
        label: `${mp.label} H+${mp.elevation_mm}`,
        canRotate: false,
        canDuplicate: true,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'new_opening' && activeProposal) {
      const op = activeProposal.new_openings[selectedEntity.index];
      if (!op) return null;
      return {
        label: op.type === 'sliding_door' ? `新建推拉门 ${op.width}mm` : `新建平开门 ${op.width}mm`,
        canRotate: false,
        canDuplicate: false,
        canFlip: op.type !== 'sliding_door',
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'new_wall' && activeProposal) {
      const nw = activeProposal.new_walls[selectedEntity.index];
      if (!nw) return null;
      return {
        label: `新建隔墙 ${nw.id}`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
      const w = wallMap.get(selectedEntity.id);
      if (!w) return null;
      const lenMm = Math.round(wallLengthMm(w.start, w.end));
      return {
        label: `${w.is_load_bearing ? '承重墙' : '非承重墙'} ${w.id}`,
        wallId: w.id,
        wallLengthMm: lenMm,
        isLoadBearing: w.is_load_bearing,
        userVerified: w.user_verified !== false,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'opening') {
      const op = base.openings.find((item) => item.id === selectedEntity.id);
      if (!op) return null;
      const specLabel = DEFAULT_OPENING_SPECS[op.type]?.label || '门窗';
      return {
        label: `${specLabel} ${op.width}×${op.height}`,
        openingId: op.id,
        openingType: op.type,
        canRotate: false,
        canDuplicate: false,
        canFlip: op.type === 'door' || op.type === 'entry_door',
        canDelete: !isBaselineLocked && !isReadOnlyDesignOriginal,
      };
    }
    if (selectedEntity.kind === 'room') {
      const baseRoom = base.rooms.find((r) => r.id === selectedEntity.id);
      const postRoom = activeProposal?.post_rooms?.find((r) => r.id === selectedEntity.id);
      const label = baseRoom?.original_label || postRoom?.label;
      if (!label) return null;
      const area = postRoom ? postRoom.area_m2 : baseRoom ? polygonAreaM2(baseRoom.polygon) : 0;
      return {
        label: `${label} · ${area.toFixed(1)} m²`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: Boolean(baseRoom) && !isBaselineLocked && !isReadOnlyDesignOriginal,
      };
    }
    if (selectedEntity.kind === 'beam') {
      const b = base.beams.find((item) => item.id === selectedEntity.id);
      if (!b) return null;
      return {
        label: `结构梁 ${b.id} (LK${b.width_lk}×LG${b.height_lg})`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: Boolean(b.is_custom) || !isBaselineLocked,
      };
    }
    if (selectedEntity.kind === 'mep') {
      const m = base.mep_nodes.find((n) => n.id === selectedEntity.id);
      if (!m) return null;
      return {
        label: `管井设施 ${m.id}`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'hvac_vent' && activeProposal?.ceiling_plan) {
      const hv = activeProposal.ceiling_plan.hvac_vents[selectedEntity.index];
      if (!hv) return null;
      return {
        label: hv.label,
        canRotate: true,
        canDuplicate: true,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'ceiling_zone' && activeProposal?.ceiling_plan) {
      const cz = activeProposal.ceiling_plan.zones[selectedEntity.index];
      if (!cz) return null;
      return {
        label: `${cz.room_label} 吊顶 H+${cz.finish_elevation_mm}`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'curtain_box' && activeProposal?.ceiling_plan) {
      const cb = activeProposal.ceiling_plan.curtain_boxes[selectedEntity.index];
      if (!cb) return null;
      return {
        label: cb.label,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'luminaire' && activeProposal?.ceiling_plan) {
      const lt = activeProposal.ceiling_plan.luminaires[selectedEntity.index];
      if (!lt) return null;
      return {
        label: `[${lt.circuit_id}] ${lt.label}`,
        canRotate: false,
        canDuplicate: true,
        canFlip: false,
        canDelete: true,
      };
    }
    if (selectedEntity.kind === 'paving_zone' && activeProposal?.paving_plan) {
      const pz = activeProposal.paving_plan.zones[selectedEntity.index];
      if (!pz) return null;
      return {
        label: `${pz.room_label} · ${pz.tile_width_mm}×${pz.tile_height_mm}`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: false,
      };
    }
    if (selectedEntity.kind === 'threshold' && activeProposal?.paving_plan) {
      const th = activeProposal.paving_plan.thresholds[selectedEntity.index];
      if (!th) return null;
      return {
        label: `门洞收口 · ${th.label}`,
        canRotate: false,
        canDuplicate: false,
        canFlip: false,
        canDelete: false,
      };
    }
    return null;
  }, [isQuad, selectedEntity, activeProposal, isBaselineLocked, isReadOnlyDesignOriginal, wallMap, base.openings, base.rooms, base.mep_nodes, base.beams]);

  return (
    <div
      ref={containerRef}
      data-cad-canvas="true"
      className={`relative flex-1 flex flex-col overflow-hidden select-none ${
        darkCanvas ? 'bg-[#111317]' : 'bg-[#F8F9FB]'
      }`}
    >
      {/* Read-only Reference Notice when viewing A-01 inside Stage 2 */}
      {isReadOnlyDesignOriginal && !floatingActionContext && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div
            className={`pointer-events-auto h-8 flex items-center gap-2 px-2.5 rounded-lg border text-xs backdrop-blur-md ${
              darkCanvas
                ? 'bg-[#181B20]/90 border-white/10 text-slate-300 shadow-sm'
                : 'bg-white/95 border-slate-200/90 text-slate-700 shadow-xs'
            }`}
          >
            <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="whitespace-nowrap">A-01 只读</span>
            {onGoToBaselineStage && (
              <button
                type="button"
                onClick={onGoToBaselineStage}
                className={`px-2 py-0.5 rounded text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  darkCanvas
                    ? 'bg-white/10 hover:bg-white/15 text-blue-300'
                    : 'bg-slate-100 hover:bg-slate-200 text-blue-600'
                }`}
              >
                去底图编辑
              </button>
            )}
          </div>
        </div>
      )}

      {/* P1-3: Multi-Selection Contextual Banner */}
      {!isQuad && selectedEntities.length > 1 && activeTool !== 'calibrate_scale' && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div
            className={`pointer-events-auto h-8 flex items-center gap-2 px-3 rounded-lg border text-xs backdrop-blur-md ${
              darkCanvas
                ? 'bg-[#181B20]/92 border-blue-500/40 text-slate-200 shadow-md'
                : 'bg-white/95 border-blue-200 text-slate-700 shadow-sm'
            }`}
          >
            <span className="font-mono font-semibold text-blue-600">
              已选 {selectedEntities.length} 项
            </span>
            <span className="text-[11px] opacity-75">↑↓←→ 微调 · Del 批量删除 · Esc 取消</span>
          </div>
        </div>
      )}

      {/* Contextual Floating Quick-Action Bar on Entity Selection (mutually exclusive with 2-point scale HUD & multi-select) */}
      {floatingActionContext && selectedEntities.length <= 1 && activeTool !== 'calibrate_scale' && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div
            className={`pointer-events-auto h-8 flex items-center gap-0.5 px-1.5 rounded-lg border text-xs backdrop-blur-md ${
              darkCanvas
                ? 'bg-[#181B20]/92 border-white/10 text-slate-200 shadow-md'
                : 'bg-white/95 border-slate-200/90 text-slate-700 shadow-sm'
            }`}
          >
            <span className="px-2 text-[11px] font-medium font-mono tabular-nums whitespace-nowrap max-w-[200px] truncate">
              {floatingActionContext.label}
            </span>

            {/* Stage 1 Base Wall Quick Actions: Inline Length Scale Calibration, Toggle Load, Verify, Split */}
            {'wallId' in floatingActionContext && floatingActionContext.wallId && (
              <>
                <span
                  aria-hidden="true"
                  className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
                />
                {inlineWallCalibOpen && onCalibrateScaleByWall ? (
                  <form
                    className="flex items-center gap-1 px-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const val = Number(inlineWallLengthText);
                      if (Number.isFinite(val) && val >= 200 && val <= 50000) {
                        onCalibrateScaleByWall(floatingActionContext.wallId!, val);
                        setInlineWallCalibOpen(false);
                        if (activeTool === 'calibrate_wall') onSelectTool?.('select');
                      }
                    }}
                  >
                    <input
                      type="number"
                      min={200}
                      max={50000}
                      step={10}
                      autoFocus
                      value={inlineWallLengthText}
                      onChange={(e) => setInlineWallLengthText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setInlineWallCalibOpen(false);
                          if (activeTool === 'calibrate_wall') onSelectTool?.('select');
                        }
                      }}
                      className={`w-20 h-6 px-1.5 rounded border text-[11px] font-mono tabular-nums focus:outline-none focus:border-blue-500 ${
                        darkCanvas
                          ? 'bg-white/10 border-white/15 text-white'
                          : 'bg-slate-50 border-slate-300 text-slate-900'
                      }`}
                    />
                    <span className="text-[10px] font-mono opacity-75">mm</span>
                    <button
                      type="submit"
                      className="h-6 px-1.5 rounded bg-[#1E4D5C] hover:bg-[#173B47] text-white text-[10px] font-medium cursor-pointer"
                    >
                      定尺
                    </button>
                  </form>
                ) : (
                  onCalibrateScaleByWall && (
                    <button
                      type="button"
                      onClick={() => {
                        setInlineWallLengthText(String(floatingActionContext.wallLengthMm || 3000));
                        setInlineWallCalibOpen(true);
                      }}
                      title="输入该墙实测长度，全图等比全局定尺"
                      className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] font-mono tabular-nums whitespace-nowrap cursor-pointer transition-colors ${
                        darkCanvas ? 'hover:bg-white/10 text-sky-300' : 'hover:bg-slate-100 text-[#1E4D5C]'
                      }`}
                    >
                      <Ruler className="w-3 h-3" />
                      {floatingActionContext.wallLengthMm}mm
                    </button>
                  )
                )}
                <button
                  type="button"
                  onClick={() => onToggleWallLoadBearing(floatingActionContext.wallId!)}
                  title="切换承重墙 / 非承重隔墙"
                  className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                    floatingActionContext.isLoadBearing
                      ? darkCanvas
                        ? 'bg-white/12 text-white hover:bg-white/20'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                      : darkCanvas
                        ? 'hover:bg-white/10 text-slate-200'
                        : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  {floatingActionContext.isLoadBearing ? '切非承重' : '切承重'}
                </button>
                {floatingActionContext.isLoadBearing &&
                  !floatingActionContext.userVerified &&
                  onConfirmWallVerified && (
                    <button
                      type="button"
                      onClick={() => onConfirmWallVerified(floatingActionContext.wallId!)}
                      title="确认该承重墙无误"
                      className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        darkCanvas
                          ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                          : 'bg-[#ECF5F0] text-[#2F6F4E] hover:bg-emerald-100'
                      }`}
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      确认承重
                    </button>
                  )}
                {onSplitWallAtMidpoint && (
                  <button
                    type="button"
                    onClick={() => onSplitWallAtMidpoint(floatingActionContext.wallId!)}
                    title="从中点打断墙体，便于分段设置承重或拆改"
                    className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                      darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    <Scissors className="w-3 h-3" />
                    打断
                  </button>
                )}
              </>
            )}

            {/* Stage 1 Base Opening Quick Subtype Switch */}
            {'openingId' in floatingActionContext &&
              floatingActionContext.openingId &&
              !isBaselineLocked &&
              !isReadOnlyDesignOriginal &&
              onUpdateOpeningType && (
                <>
                  <span
                    aria-hidden="true"
                    className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
                  />
                  <select
                    aria-label="切换门窗类型"
                    value={floatingActionContext.openingType}
                    onChange={(e) =>
                      onUpdateOpeningType(
                        floatingActionContext.openingId!,
                        e.target.value as OpeningType
                      )
                    }
                    className={`h-6 px-1.5 rounded border text-[11px] cursor-pointer focus:outline-none ${
                      darkCanvas
                        ? 'bg-[#23211D] border-white/15 text-slate-200'
                        : 'bg-slate-50 border-slate-200 text-slate-800'
                    }`}
                  >
                    <option value="door">平开门</option>
                    <option value="entry_door">入户门</option>
                    <option value="sliding_door">推拉门</option>
                    <option value="archway">垭口</option>
                    <option value="window">普通窗</option>
                    <option value="bay_window">飘窗</option>
                    <option value="french_window">落地窗</option>
                  </select>
                </>
              )}

            <span
              aria-hidden="true"
              className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
            />
            {floatingActionContext.canRotate && (
              <button
                type="button"
                onClick={onRotateSelectedFurniture}
                title="旋转 90° (R)"
                className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <RotateCw className="w-3.5 h-3.5" />
                旋转
              </button>
            )}
            {canCopySelected && onCopySelectedEntity ? (
              <button
                type="button"
                onClick={triggerCopyWithFeedback}
                title="复制 (Ctrl+C / ⌘C)"
                className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                  justCopied
                    ? darkCanvas
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-emerald-50 text-emerald-700'
                    : darkCanvas
                      ? 'hover:bg-white/10 text-slate-200'
                      : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                {justCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {justCopied ? '已复制' : '复制'}
              </button>
            ) : (
              floatingActionContext.canDuplicate && (
                <button
                  type="button"
                  onClick={
                    selectedEntity?.kind === 'mep_point'
                      ? onDuplicateSelectedMepPoint
                      : selectedEntity?.kind === 'hvac_vent'
                        ? onDuplicateSelectedHvacVent
                        : selectedEntity?.kind === 'luminaire'
                          ? onDuplicateSelectedLuminaire
                          : onDuplicateSelectedFurniture
                  }
                  title="复制"
                  className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                    darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制
                </button>
              )
            )}
            {clipboardSummary && onPasteEntity && (
              <button
                type="button"
                onClick={() => onPasteEntity()}
                title={`黏贴「${clipboardSummary.label}」(Ctrl+V / ⌘V)`}
                className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                黏贴
              </button>
            )}
            {floatingActionContext.canFlip && (
              <button
                type="button"
                onClick={onFlipSelectedOpening}
                title="翻转开向"
                className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                翻转
              </button>
            )}
            {onToggleRightPanel && (
              <button
                type="button"
                onClick={onToggleRightPanel}
                title={rightPanelOpen ? '收起属性 (])' : '编辑属性 (])'}
                className={`h-6 px-1.5 rounded flex items-center gap-1 text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                  rightPanelOpen
                    ? 'bg-blue-600 text-white'
                    : darkCanvas
                      ? 'hover:bg-white/10 text-slate-200'
                      : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <PanelRight className="w-3.5 h-3.5" />
                属性
              </button>
            )}
            {floatingActionContext.canDelete && (
              <button
                type="button"
                onClick={onDeleteSelectedEntity}
                title="删除 (Delete)"
                className={`w-6 h-6 rounded flex items-center justify-center cursor-pointer transition-colors ${
                  darkCanvas
                    ? 'hover:bg-red-500/20 text-red-400'
                    : 'hover:bg-red-50 text-red-600'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Floating Top-Right Compact Viewport & Inspector Controls */}
      <div className="absolute top-3 right-3 z-20 flex flex-col items-end gap-2 pointer-events-none">
        <div
          className={`pointer-events-auto h-9 flex items-center gap-0.5 px-1 rounded-lg border backdrop-blur-md ${
            darkCanvas
              ? 'bg-[#181B20]/90 border-white/10 text-slate-300 shadow-sm'
              : 'bg-white/95 border-slate-200/90 text-slate-600 shadow-xs'
          }`}
        >
          {!isQuad && (
            <>
              <Tooltip content={undoLabel ? `撤销：${undoLabel}` : '撤销'} shortcut="Ctrl+Z">
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={!canUndo}
                  className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
                    darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
              <Tooltip content={redoLabel ? `重做：${redoLabel}` : '重做'} shortcut="Ctrl+Shift+Z">
                <button
                  type="button"
                  onClick={onRedo}
                  disabled={!canRedo}
                  className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
                    darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <Redo2 className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
              {clipboardSummary && onPasteEntity && (
                <button
                  type="button"
                  onClick={() => onPasteEntity()}
                  title={`黏贴「${clipboardSummary.label}」(Ctrl+V / ⌘V)`}
                  className={`h-7 px-2 text-[11px] font-medium rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                    darkCanvas
                      ? 'bg-white/8 hover:bg-white/15 text-slate-200'
                      : 'bg-slate-100/90 hover:bg-slate-200/80 text-slate-800'
                  }`}
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  黏贴
                </button>
              )}
              <span
                aria-hidden="true"
                className={`h-4 w-px mx-0.5 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
              />
            </>
          )}
          {onApplyScaleCalibration && onSelectTool && !isQuad && (
            <button
              type="button"
              onClick={() =>
                onSelectTool(activeTool === 'calibrate_scale' ? 'select' : 'calibrate_scale')
              }
              title="两点拉尺比例微调"
              className={`h-7 px-2 text-[11px] font-medium rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                activeTool === 'calibrate_scale'
                  ? 'bg-[#C84B31] text-white'
                  : darkCanvas
                    ? 'hover:bg-white/10 hover:text-white'
                    : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Ruler className="w-3.5 h-3.5" />
              拉尺
            </button>
          )}
          {effectiveOverlayUrl && (
            <button
              type="button"
              onClick={() => setShowOverlay((v) => !v)}
              title={
                overlaySource === 'designPlan' && designPlanUnderlayUrl
                  ? `叠放 2D 彩平图${designPlanUnderlayLabel ? `（${designPlanUnderlayLabel}）` : ''}`
                  : '叠图核对原图'
              }
              className={`h-7 px-2 text-[11px] font-medium rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                showOverlay
                  ? 'bg-blue-600 text-white'
                  : darkCanvas
                    ? 'hover:bg-white/10 hover:text-white'
                    : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              {overlaySource === 'designPlan' && designPlanUnderlayUrl ? '彩平底图' : '叠核'}
            </button>
          )}
          {showOverlay && overlayBitmapUrl && semanticOverlayUrl && !designPlanUnderlayUrl && (
            <button
              type="button"
              onClick={() =>
                setOverlaySource((s) => (s === 'semantic' ? 'original' : 'semantic'))
              }
              title="在原始户型图与 5 色语义结构图之间切换底图"
              className={`h-7 px-1.5 text-[10px] font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                darkCanvas
                  ? 'bg-white/10 text-slate-200 hover:bg-white/15'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {overlaySource === 'semantic' ? '语义图' : '原图'}
            </button>
          )}
          {showOverlay && overlayBitmapUrl && designPlanUnderlayUrl && (
            <button
              type="button"
              onClick={() =>
                setOverlaySource((s) => (s === 'designPlan' ? 'original' : 'designPlan'))
              }
              title="在原始户型图与 2D 彩平图之间切换底图"
              className={`h-7 px-1.5 text-[10px] font-mono rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                darkCanvas
                  ? 'bg-white/10 text-slate-200 hover:bg-white/15'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {overlaySource === 'designPlan' ? '切原图' : '切彩平'}
            </button>
          )}
          {effectiveOverlayUrl && showOverlay && (
            <input
              type="range"
              min={0.1}
              max={0.85}
              step={0.05}
              value={overlayOpacity}
              onChange={(e) => setOverlayOpacity(Number(e.target.value))}
              aria-label="底图透明度"
              className="w-14 mx-1 accent-blue-600"
            />
          )}
          <Tooltip content="1000mm 网格" shortcut="G">
            <button
              type="button"
              onClick={() => setShowGrid((g) => !g)}
              className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                showGrid
                  ? darkCanvas
                    ? 'bg-white/12 text-white'
                    : 'bg-slate-100 text-slate-900'
                  : darkCanvas
                    ? 'hover:bg-white/10'
                    : 'hover:bg-slate-100'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="缩小" shortcut="-">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.2, Number((z * 0.83).toFixed(2))))}
              className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="重置缩放适配全图" shortcut="0">
            <button
              type="button"
              onClick={resetViewport}
              className={`h-7 px-1.5 rounded-md text-[11px] font-mono tabular-nums cursor-pointer transition-colors ${
                darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {Math.round(zoom * 100)}%
            </button>
          </Tooltip>
          <Tooltip content="放大" shortcut="+">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(16, Number((z * 1.2).toFixed(2))))}
              className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          <Tooltip content="适配全图" shortcut="Shift+1">
            <button
              type="button"
              onClick={resetViewport}
              className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </Tooltip>
          {onToggleRightPanel && (
            <>
              <span
                aria-hidden="true"
                className={`h-4 w-px mx-0.5 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
              />
              <button
                type="button"
                onClick={onToggleRightPanel}
                title={rightPanelOpen ? '收起属性抽屉 (])' : '展开属性抽屉 (])'}
                className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
                  rightPanelOpen
                    ? 'bg-blue-600 text-white'
                    : darkCanvas
                      ? 'hover:bg-white/10 hover:text-white'
                      : 'hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Non-blocking 2-Point Scale Calibration Floating HUD */}
      {!isQuad && activeTool === 'calibrate_scale' && onApplyScaleCalibration && onSelectTool && (
        <ScaleCalibrationHud
          pointA={scaleCalibA}
          pointB={scaleCalibB}
          darkCanvas={darkCanvas}
          onResetPoints={() => {
            setScaleCalibA(null);
            setScaleCalibB(null);
          }}
          onCancel={() => {
            setScaleCalibA(null);
            setScaleCalibB(null);
            onSelectTool('select');
          }}
          onApplyScaleRatio={(ratio, measuredMm, targetMm) => {
            onApplyScaleCalibration(ratio, measuredMm, targetMm);
            setScaleCalibA(null);
            setScaleCalibB(null);
            onSelectTool('select');
          }}
        />
      )}

      {/* Main Precision SVG CAD Drafting Viewport */}
      <svg
        ref={svgRef}
        className={`w-full h-full ${
          altDupActive
            ? 'cursor-copy'
            : isPanning
              ? 'cursor-grabbing'
              : isSpacePressed
                ? 'cursor-grab'
              : activeTool === 'draw_wall' ||
                  activeTool === 'add_opening' ||
                  activeTool === 'draw_beam' ||
                  activeTool === 'draw_new_wall' ||
                  activeTool === 'add_mep' ||
                  activeTool === 'add_room' ||
                  activeTool === 'calibrate_scale' ||
                  activeTool === 'place_furniture' ||
                  activeTool === 'add_door' ||
                  activeTool === 'place_mep_point' ||
                  activeTool === 'place_hvac_vent' ||
                  activeTool === 'place_luminaire'
                ? 'cursor-crosshair'
                : 'cursor-default'
        }`}
        viewBox={`${viewX} ${viewY} ${viewW} ${viewH}`}
        onPointerDownCapture={handlePointerDownCapture}
        onClickCapture={handleClickCapture}
        onContextMenu={handleSvgContextMenu}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerLeave}
      >
        <defs>
          <pattern id="cadGridMajor" width="1000" height="1000" patternUnits="userSpaceOnUse">
            <path
              d="M 1000 0 L 0 0 0 1000"
              fill="none"
              stroke={darkCanvas ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.06)'}
              strokeWidth="14"
            />
          </pattern>
          <pattern id="ansi31Hatch" width="220" height="220" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="220"
              stroke={layerColorMap['04_WALL_NEW']}
              strokeWidth="22"
              opacity="0.75"
            />
          </pattern>
          <pattern id="conflictHatch" width="220" height="220" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <rect width="220" height="220" fill="rgba(239, 68, 68, 0.14)" />
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="220"
              stroke="#EF4444"
              strokeWidth="20"
              opacity="0.55"
            />
          </pattern>
          <pattern
            id="loadBearingUnverifiedHatch"
            width="180"
            height="180"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="180" height="180" fill="rgba(197, 123, 39, 0.16)" />
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="180"
              stroke="#C84B31"
              strokeWidth="26"
              opacity="0.62"
            />
          </pattern>
        </defs>

        {/* Infinite Grid Background */}
        {showGrid && (
          <rect
            data-bg="true"
            x={viewX - 2000}
            y={viewY - 2000}
            width={viewW + 4000}
            height={viewH + 4000}
            fill="url(#cadGridMajor)"
          />
        )}

        <g pointerEvents={isSpacePressed || isPanning ? 'none' : undefined}>
          {isQuad ? (
            <>
              {activeExportSheets.map((mode, idx) =>
                renderSingleSheet(mode, idx * quadStride, false, exportSheetTitles[mode])
              )}
            </>
          ) : (
            renderSingleSheet(sheetMode, 0, true)
          )}
        </g>
      </svg>

      {/* Spec 2: On-Canvas Inline Witness Dimension Editor Popover */}
      {activeWitnessEdit && !isQuad && (
        <InlineWitnessPopover
          item={activeWitnessEdit.item}
          screenPos={activeWitnessEdit.screenPos}
          anchorMode={witnessAnchorMode}
          onChangeAnchor={setWitnessAnchorMode}
          darkCanvas={darkCanvas}
          onClose={() => setActiveWitnessEdit(null)}
          onCommit={(item, targetMm, anchor, forceSingleWall) => {
            if (item.kind === 'wall_len' && item.wallId && onSolveWallLength) {
              return onSolveWallLength(item.wallId, targetMm, !forceSingleWall, anchor);
            }
            if (item.opening && onUpdateOpening && item.wallLenMm) {
              const op = item.opening;
              if (item.kind === 'opening_left') {
                const nextOff = Math.max(0, Math.min(Math.round(item.wallLenMm - op.width), targetMm));
                onUpdateOpening({ ...op, offset_from_start: nextOff, source: 'verified' });
                return { ok: true };
              }
              if (item.kind === 'opening_right') {
                const nextOff = Math.max(
                  0,
                  Math.min(Math.round(item.wallLenMm - op.width), Math.round(item.wallLenMm - targetMm - op.width))
                );
                onUpdateOpening({ ...op, offset_from_start: nextOff, source: 'verified' });
                return { ok: true };
              }
              if (item.kind === 'opening_width') {
                const clampedW = Math.max(300, Math.min(Math.round(item.wallLenMm), targetMm));
                const delta = clampedW - op.width;
                let nextOff = op.offset_from_start;
                if (anchor === 'end') {
                  nextOff = op.offset_from_start - delta;
                } else if (anchor === 'center') {
                  nextOff = op.offset_from_start - Math.round(delta / 2);
                }
                nextOff = Math.max(0, Math.min(Math.round(item.wallLenMm - clampedW), nextOff));
                onUpdateOpening({ ...op, offset_from_start: nextOff, width: clampedW, source: 'verified' });
                return { ok: true };
              }
            }
            if (
              (item.kind === 'furn_clear_x' || item.kind === 'furn_clear_y') &&
              item.furnIndex !== undefined &&
              item.furnAxisSign !== undefined &&
              item.furnWallFace !== undefined &&
              item.furnHalfExtent !== undefined &&
              activeProposal
            ) {
              const furn = activeProposal.furniture_blocks[item.furnIndex];
              if (!furn) return { ok: false, reason: '未找到家具' };
              const nextCoord = Math.round(
                item.furnWallFace + item.furnAxisSign * (targetMm + item.furnHalfExtent)
              );
              const nextCenter: Point2D =
                item.kind === 'furn_clear_x'
                  ? [nextCoord, furn.insert_point[1]]
                  : [furn.insert_point[0], nextCoord];
              onBeginDragHistory();
              onMoveFurniture(item.furnIndex, nextCenter);
              useBimStore.getState().endDragHistory();
              return { ok: true };
            }
            return { ok: false, reason: '当前图元不支持内联修改' };
          }}
        />
      )}

      {/* Precision Canvas Right-Click Context Menu */}
      {contextMenu && !isQuad && (
        <div
          ref={contextMenuRef}
          role="menu"
          aria-label="画布快捷操作菜单"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className={`absolute z-30 w-[216px] rounded-xl border p-1 text-xs backdrop-blur-md shadow-xl ${
            darkCanvas
              ? 'bg-[#181B20]/96 border-white/12 text-slate-200'
              : 'bg-white/98 border-slate-200/90 text-slate-700'
          }`}
        >
          <div
            className={`px-2.5 py-1.5 flex items-center justify-between gap-2 border-b mb-1 ${
              darkCanvas ? 'border-white/10 text-slate-400' : 'border-slate-100 text-slate-500'
            }`}
          >
            <span className="text-[11px] font-medium truncate">
              {floatingActionContext ? floatingActionContext.label : '画布位置'}
            </span>
            <span className="text-[10px] font-mono tabular-nums shrink-0">
              {contextMenu.worldPt[0]}, {contextMenu.worldPt[1]}
            </span>
          </div>

          <button
            type="button"
            role="menuitem"
            disabled={!canCopySelected || !onCopySelectedEntity}
            onClick={() => {
              triggerCopyWithFeedback();
              setContextMenu(null);
            }}
            className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] transition-colors ${
              canCopySelected && onCopySelectedEntity
                ? darkCanvas
                  ? 'hover:bg-white/10 text-slate-100 cursor-pointer'
                  : 'hover:bg-slate-100 text-slate-800 cursor-pointer'
                : 'opacity-40 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2">
              <Copy className="w-3.5 h-3.5 shrink-0" />
              <span>复制</span>
            </span>
            <kbd className="font-mono text-[10px] opacity-60">Ctrl+C</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!clipboardSummary || !onPasteEntity}
            onClick={() => {
              const target = contextMenu.worldPt;
              setContextMenu(null);
              onPasteEntity?.(target);
            }}
            className={`w-full min-h-7 py-1 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] transition-colors ${
              clipboardSummary && onPasteEntity
                ? darkCanvas
                  ? 'hover:bg-white/10 text-slate-100 cursor-pointer'
                  : 'hover:bg-slate-100 text-slate-800 cursor-pointer'
                : 'opacity-40 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {clipboardSummary ? `黏贴到此处 · ${clipboardSummary.label}` : '黏贴到此处'}
              </span>
            </span>
            <kbd className="font-mono text-[10px] opacity-60 shrink-0">Ctrl+V</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={!canCopySelected || !onCloneSelectedEntity}
            onClick={() => {
              setContextMenu(null);
              onCloneSelectedEntity?.();
            }}
            className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] transition-colors ${
              canCopySelected && onCloneSelectedEntity
                ? darkCanvas
                  ? 'hover:bg-white/10 text-slate-100 cursor-pointer'
                  : 'hover:bg-slate-100 text-slate-800 cursor-pointer'
                : 'opacity-40 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2">
              <CopyPlus className="w-3.5 h-3.5 shrink-0" />
              <span>一键克隆</span>
            </span>
            <kbd className="font-mono text-[10px] opacity-60">Ctrl+D</kbd>
          </button>

          {floatingActionContext &&
            (floatingActionContext.canRotate ||
              floatingActionContext.canFlip ||
              floatingActionContext.canDelete) && (
              <>
                <div
                  aria-hidden="true"
                  className={`h-px my-1 ${darkCanvas ? 'bg-white/10' : 'bg-slate-100'}`}
                />
                {floatingActionContext.canRotate && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      onRotateSelectedFurniture();
                    }}
                    className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] cursor-pointer transition-colors ${
                      darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <RotateCw className="w-3.5 h-3.5 shrink-0" />
                      <span>旋转 90°</span>
                    </span>
                    <kbd className="font-mono text-[10px] opacity-60">R</kbd>
                  </button>
                )}
                {floatingActionContext.canFlip && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      onFlipSelectedOpening();
                    }}
                    className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] cursor-pointer transition-colors ${
                      darkCanvas ? 'hover:bg-white/10 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <FlipHorizontal2 className="w-3.5 h-3.5 shrink-0" />
                      <span>翻转开向</span>
                    </span>
                  </button>
                )}
                {floatingActionContext.canDelete && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null);
                      onDeleteSelectedEntity();
                    }}
                    className={`w-full h-7 px-2.5 rounded-lg flex items-center justify-between gap-2 text-[11px] cursor-pointer transition-colors ${
                      darkCanvas
                        ? 'hover:bg-red-500/20 text-red-400'
                        : 'hover:bg-red-50 text-red-600'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Trash2 className="w-3.5 h-3.5 shrink-0" />
                      <span>删除</span>
                    </span>
                    <kbd className="font-mono text-[10px] opacity-60">Del</kbd>
                  </button>
                )}
              </>
            )}
        </div>
      )}

      {/* Center Empty / Parsing / Error Diagnostic Overlay (Stage 1) */}
      {!isQuad && workflowStage === 'base' && onUploadAndParseFile && onRetryParse && onOpenModelSettings && onManualTraceWithUnderlay && (
        <CanvasStageOverlay
          hasWalls={base.walls.length > 0}
          isParsing={isParsing}
          parseProgress={parseProgress}
          parseStages={parseStages}
          parseErrorDetail={parseErrorDetail}
          darkCanvas={darkCanvas}
          onUploadAndParseFile={onUploadAndParseFile}
          onRetryParse={onRetryParse}
          onOpenModelSettings={onOpenModelSettings}
          onManualTraceWithUnderlay={onManualTraceWithUnderlay}
          onStartDrawWall={() => onSelectTool?.('draw_wall')}
        />
      )}

      {/* Stage 1 Bottom-Center Three-Step Verification Dock (same slot as Stage 2 A-01~A-08 dock) */}
      {!isQuad &&
        workflowStage === 'base' &&
        !isBaselineLocked &&
        base.walls.length > 0 &&
        onSelectTool &&
        onConfirmAllLoadBearing &&
        onToggleBaselineLock && (
          <BaseCalibrationDock
            calibration={document.meta.calibration}
            unverifiedLoadCount={
              base.walls.filter((w) => w.is_load_bearing && w.user_verified === false).length
            }
            totalLoadCount={base.walls.filter((w) => w.is_load_bearing).length}
            ghostMepCount={base.mep_nodes.filter((m) => m.is_suggested_ghost).length}
            activeTool={activeTool}
            darkCanvas={darkCanvas}
            onSelectTool={onSelectTool}
            onConfirmAllLoadBearing={onConfirmAllLoadBearing}
            onFocusNextGhostMep={() => {
              const ghost = base.mep_nodes.find((m) => m.is_suggested_ghost);
              if (ghost) {
                onMaterializeGhostMep?.(ghost.id);
              }
            }}
            onLockBaseline={onToggleBaselineLock}
          />
        )}

      {/* Single-Baseline Bottom-Center Drawing Sheet Switcher (A-01 ~ A-08) */}
      {!isQuad && designSheet && onSelectDesignSheet && activeProposal && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 pointer-events-none max-w-[calc(100%-340px)]">
          <div
            className={`pointer-events-auto h-8 flex items-center gap-0.5 px-1 rounded-lg border text-[11px] overflow-x-auto backdrop-blur-md ${
              darkCanvas
                ? 'bg-[#181B20]/92 border-white/10 text-slate-300 shadow-md'
                : 'bg-white/95 border-slate-200/90 text-slate-600 shadow-sm'
            }`}
          >
            {(
              [
                { id: 'original', code: 'A-01', label: '原图', full: 'A-01 原始结构（只读）', downstream: false, readOnly: true },
                { id: 'demolition', code: 'A-02', label: '拆墙', full: 'A-02 墙体拆除', downstream: false, readOnly: false },
                { id: 'construction', code: 'A-03', label: '砌墙', full: 'A-03 砌墙', downstream: false, readOnly: false },
                { id: 'layout', code: 'A-04', label: '平面图', full: 'A-04 平面图', downstream: false, readOnly: false },
                { id: 'mep', code: 'A-05', label: '水电', full: 'A-05 水电点位', downstream: true, readOnly: false },
                { id: 'ceiling', code: 'A-06', label: '吊顶', full: 'A-06 天花吊顶', downstream: true, readOnly: false },
                { id: 'lighting', code: 'A-07', label: '灯控', full: 'A-07 灯位灯控', downstream: true, readOnly: false },
                { id: 'paving', code: 'A-08', label: '铺贴', full: 'A-08 地面铺贴', downstream: true, readOnly: false },
              ] as const
            ).map((tab) => {
              const active = designSheet === tab.id;
              const clashCnt = clashCountBySheet?.[tab.id] || 0;
              const showStaleDot = tab.downstream && isConstructionStale;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSelectDesignSheet(tab.id)}
                  title={
                    clashCnt > 0
                      ? `${tab.full} · ${clashCnt} 处冲突`
                      : showStaleDot
                        ? `${tab.full} · 待同步`
                        : tab.full
                  }
                  className={`h-6 px-2 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1 shrink-0 ${
                    active
                      ? 'bg-blue-600 text-white'
                      : tab.readOnly
                        ? darkCanvas
                          ? 'hover:bg-white/10 text-slate-400'
                          : 'hover:bg-slate-100 text-slate-400'
                        : darkCanvas
                          ? 'hover:bg-white/10 text-slate-300'
                          : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  {tab.readOnly && <Lock className="w-2.5 h-2.5 opacity-75 shrink-0" />}
                  <span className="font-mono text-[10px] opacity-75">{tab.code}</span>
                  <span>{tab.label}</span>
                  {clashCnt > 0 ? (
                    <span
                      className={`text-[10px] font-mono tabular-nums font-semibold ${
                        active ? 'text-red-200' : 'text-red-500'
                      }`}
                    >
                      {clashCnt}
                    </span>
                  ) : showStaleDot ? (
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        active ? 'bg-amber-200' : 'bg-amber-400'
                      }`}
                    />
                  ) : null}
                </button>
              );
            })}
            {isConstructionStale && onSyncConstructionPlans && (
              <>
                <span
                  aria-hidden="true"
                  className={`h-3.5 w-px mx-0.5 shrink-0 ${darkCanvas ? 'bg-white/10' : 'bg-slate-200'}`}
                />
                <button
                  type="button"
                  onClick={() => onSyncConstructionPlans(true)}
                  title="同步 A-05~A-08（保留手动锁定）"
                  className={`h-6 px-2 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1 shrink-0 ${
                    darkCanvas
                      ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
                      : 'bg-amber-50 text-amber-700 hover:bg-amber-100'
                  }`}
                >
                  <RefreshCw className="w-3 h-3" />
                  同步
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Quiet Bottom-Left Precision Readout */}
      <div
        className={`absolute bottom-3 left-3 h-8 px-2.5 rounded-lg border text-[11px] font-mono tabular-nums flex items-center gap-2 pointer-events-none backdrop-blur-md ${
          darkCanvas
            ? 'bg-[#181B20]/90 border-white/10 text-slate-300'
            : 'bg-white/95 border-slate-200/90 text-slate-600'
        }`}
      >
        <span>
          {cursorWorld[0]}, {cursorWorld[1]} mm
        </span>
        <span aria-hidden="true" className="opacity-30">·</span>
        <span>{document.meta.usable_area_m2} m²</span>
      </div>

      {/* Bottom-Right Active Tool Micro-Hint & Shortcut Popover */}
      <div
        ref={shortcutsRef}
        className="absolute bottom-3 right-3 z-20 flex flex-col items-end gap-1.5 pointer-events-none"
      >
        {showShortcuts && (
          <div
            className={`pointer-events-auto w-60 rounded-lg border p-3 text-xs shadow-lg backdrop-blur-md ${
              darkCanvas
                ? 'bg-[#181B20]/95 border-white/10 text-slate-200'
                : 'bg-white/95 border-slate-200/90 text-slate-700'
            }`}
          >
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-current/10">
              <span className="font-semibold">快捷键</span>
              <button
                type="button"
                onClick={() => setShowShortcuts(false)}
                aria-label="关闭"
                className="p-0.5 rounded hover:bg-slate-500/20 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1.5 text-[11px]">
              {(
                [
                  ['平移画布', 'Space + 拖拽 / 中键'],
                  ['光标缩放 / 适配', '滚轮 / 0 / Shift+1'],
                  ['框选 (窗口/交叉)', '空白左拖 (右/左)'],
                  ['重叠循环拾取', 'Tab'],
                  ['拖拽复制', 'Alt + 拖拽'],
                  ['工具切换', 'V 选 · W 墙 · D 门 · F 家具'],
                  ['图幅 A-01~A-08', '数字键 1 ~ 8'],
                  ['底图透视 / 网格', 'O / 长按 O · G'],
                  ['绘墙正交 / 禁吸附', 'Shift / Cmd'],
                  ['复制 / 黏贴 / 克隆', 'Ctrl+C / V / D'],
                  ['旋转 90°', 'R'],
                  ['微调位置', '↑↓←→ (10mm) / Shift (100mm)'],
                  ['删除对象', 'Del / Backspace'],
                  ['撤销 / 重做', 'Ctrl+Z / Shift+Z'],
                  ['左 / 右抽屉', '[  /  ]'],
                ] as const
              ).map(([label, keys]) => (
                <div key={label} className="flex items-center justify-between gap-2">
                  <span className={darkCanvas ? 'text-slate-400' : 'text-slate-500'}>{label}</span>
                  <kbd
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] whitespace-nowrap ${
                      darkCanvas
                        ? 'bg-white/5 border-white/10 text-slate-200'
                        : 'bg-slate-100 border-slate-200 text-slate-700'
                    }`}
                  >
                    {keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          {(() => {
            const activeHint =
              isSpacePressed || isPanning
                ? '平移中'
                : isQuad
                  ? null
                  : activeTool === 'toggle_load'
                    ? '点墙切承重 · Esc'
                    : activeTool === 'draw_wall'
                      ? draftWallStart
                        ? '点终点完成 · Esc'
                        : '点起点绘墙 · Esc'
                      : activeTool === 'add_opening'
                        ? `${DEFAULT_OPENING_SPECS[pendingOpeningType].label} · 点墙放置 · Esc`
                        : activeTool === 'add_room'
                          ? '点击空白处放置矩形房间 · Esc'
                          : activeTool === 'draw_beam'
                        ? draftWallStart
                          ? '点终点完成横梁 · Esc'
                          : '点起点拉横梁 · Esc'
                        : activeTool === 'calibrate_scale'
                          ? '两点拉尺校准比例 · Esc'
                          : activeTool === 'calibrate_wall'
                            ? '点击任意墙体输入真实毫米长度 · Esc'
                            : activeTool === 'add_mep'
                            ? '点击标管井/空调孔/水阀 · Esc'
                        : activeTool === 'toggle_demolish'
                          ? '点墙切拆改 · Esc'
                          : activeTool === 'draw_new_wall'
                            ? draftWallStart
                              ? '点终点完成 · Esc'
                              : '点起点绘墙 · Esc'
                            : activeTool === 'place_furniture'
                              ? '点击放置 · Shift 连放 · R 旋转 · Esc'
                              : activeTool === 'add_door'
                                ? `${newDoorType === 'sliding_door' ? '推拉门' : '平开门'} · 点墙开洞 · Shift 连放`
                                : activeTool === 'place_mep_point'
                                  ? `${MEP_POINT_META[pendingMepKind].label} · 点击落点 · Shift 连放`
                                  : activeTool === 'place_hvac_vent'
                                    ? `${HVAC_VENT_META[pendingHvacKind].label} · 点击落位 · Shift 连放`
                                    : activeTool === 'place_luminaire'
                                      ? `${LUMINAIRE_META[pendingLuminaireKind].label} · 点击布置 · Shift 连放`
                                      : null;

            if (!activeHint) return null;
            return (
              <div
                className={`h-8 px-2.5 rounded-lg border text-[11px] flex items-center pointer-events-none backdrop-blur-md ${
                  isSpacePressed || isPanning
                    ? darkCanvas
                      ? 'bg-blue-950/90 border-blue-500/50 text-blue-200'
                      : 'bg-blue-50 border-blue-200 text-blue-700'
                    : darkCanvas
                      ? 'bg-[#181B20]/90 border-white/10 text-slate-300'
                      : 'bg-white/95 border-slate-200/90 text-slate-600'
                }`}
              >
                {activeHint}
              </div>
            );
          })()}

          <button
            type="button"
            onClick={() => setShowShortcuts((v) => !v)}
            title="快捷键"
            aria-label="快捷键"
            aria-expanded={showShortcuts}
            className={`pointer-events-auto w-8 h-8 rounded-lg border flex items-center justify-center transition-colors cursor-pointer backdrop-blur-md ${
              showShortcuts
                ? 'bg-blue-600 border-blue-600 text-white'
                : darkCanvas
                  ? 'bg-[#181B20]/90 border-white/10 text-slate-400 hover:text-white hover:bg-white/10'
                  : 'bg-white/95 border-slate-200/90 text-slate-500 hover:text-slate-900 hover:bg-slate-100'
            }`}
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
