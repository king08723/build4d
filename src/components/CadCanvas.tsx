import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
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
  polygonAreaM2,
  polygonCentroid,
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
import { type BimIssue, evaluateProposalRules } from '../lib/rules';
import {
  getActiveWallSegments,
  getDemolishedWallSegments,
  isOpeningDemolished,
} from '../lib/wallGeometry';
import type { ProofingTool } from '../store/useViewportStore';
import { ScaleCalibrationHud, ScaleCalibrationOverlay } from './canvas/ScaleCalibrationTool';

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
  designPlanUnderlayUrl?: string | null;
  designPlanUnderlayLabel?: string | null;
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
  designPlanUnderlayUrl = null,
  designPlanUnderlayLabel = null,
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
  const [overlaySource, setOverlaySource] = useState<'original' | 'designPlan'>('original');
  const [overlayOpacity, setOverlayOpacity] = useState(0.32);

  useEffect(() => {
    if (designPlanUnderlayUrl) {
      setOverlaySource('designPlan');
      setShowOverlay(true);
    } else if (overlaySource === 'designPlan') {
      setOverlaySource('original');
    }
  }, [designPlanUnderlayUrl]);

  const effectiveOverlayUrl =
    overlaySource === 'designPlan' && designPlanUnderlayUrl
      ? designPlanUnderlayUrl
      : overlayBitmapUrl || designPlanUnderlayUrl;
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
  const [dragState, setDragState] = useState<
    | { kind: 'wall_end'; wallId: string; which: 'start' | 'end' }
    | { kind: 'wall_body'; wallId: string; originWorld: Point2D; origStart: Point2D; origEnd: Point2D }
    | { kind: 'opening_move'; openingId: string; wallId: string; grabOffsetOnWall: number }
    | { kind: 'opening_resize'; openingId: string; wallId: string; side: 'start' | 'end' }
    | { kind: 'beam_end'; beamId: string; which: 'start' | 'end' }
    | { kind: 'mep_node'; mepId: string; offsetX: number; offsetY: number }
    | { kind: 'room_vertex'; roomId: string; vertexIndex: number }
    | { kind: 'new_wall_end'; index: number; which: 'start' | 'end' }
    | { kind: 'furniture'; index: number; offsetX: number; offsetY: number }
    | { kind: 'mep_point'; index: number }
    | { kind: 'hvac_vent'; index: number; offsetX: number; offsetY: number }
    | { kind: 'luminaire'; index: number; offsetX: number; offsetY: number; endDx?: number; endDy?: number }
    | { kind: 'luminaire_end'; index: number; which: 'start' | 'end' }
    | { kind: 'lighting_switch'; circuitIndex: number; switchIndex: number }
    | { kind: 'paving_start'; zoneIndex: number }
    | null
  >(null);

  // Drawing a wall/beam & snapping guides & 2-point scale calibration
  const [draftWallStart, setDraftWallStart] = useState<Point2D | null>(null);
  const [scaleCalibA, setScaleCalibA] = useState<Point2D | null>(null);
  const [scaleCalibB, setScaleCalibB] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D>([0, 0]);
  const [cursorInCanvas, setCursorInCanvas] = useState(false);
  const [snapGuides, setSnapGuides] = useState<{ axis: 'x' | 'y'; pos: number }[]>([]);

  useEffect(() => {
    setDraftWallStart(null);
    setSnapGuides([]);
    if (activeTool !== 'calibrate_scale') {
      setScaleCalibA(null);
      setScaleCalibB(null);
    }
  }, [activeTool, sheetMode]);

  const base = document.base_structure;
  const bounds = useMemo(() => {
    let maxX = 10800;
    let maxY = 8200;
    for (const w of base.walls) {
      maxX = Math.max(maxX, w.start[0], w.end[0]);
      maxY = Math.max(maxY, w.start[1], w.end[1]);
    }
    return { maxX, maxY };
  }, [base.walls]);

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
      evaluateProposalRules(document, activeProposal, { includeBlueChecklist: false }).issues;
    return list.filter((i) => i.dimensionLine && i.severity !== 'blue');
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
  const viewW = baseViewW / zoom;
  const viewH = baseViewH / zoom;
  const viewX = (isQuad ? -1600 : -marginX) + (baseViewW - viewW) / 2 - pan.x;
  const viewY = (isQuad ? -1600 : -marginY) + (baseViewH - viewH) / 2 - pan.y;

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setContextMenu(null);
  }, [sheetMode, exportSheetKey]);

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

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      setContextMenu(null);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom((z) => Math.max(0.35, Math.min(5, Number((z * factor).toFixed(3)))));
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  // Track Spacebar for Space + Left Mouse Button canvas panning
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
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      if (!isSpacePressedRef.current) {
        isSpacePressedRef.current = true;
        setIsSpacePressed(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      if (isSpacePressedRef.current) {
        isSpacePressedRef.current = false;
        setIsSpacePressed(false);
      }
    };

    const onWindowBlur = () => {
      if (isSpacePressedRef.current) {
        isSpacePressedRef.current = false;
        setIsSpacePressed(false);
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
  }, []);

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
    // Space + Left Mouse, Middle Mouse, or Alt + Left always grabs and pans the canvas above all entities
    if ((isSpacePressedRef.current && e.button === 0) || e.button === 1 || (e.altKey && e.button === 0)) {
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
      return;
    }

    if (activeTool === 'place_mep_point' && activeProposal && !isQuad && e.button === 0) {
      const snapRadius = pendingMepKind === 'drain_outlet' ? 120 : 280;
      const { point } = snapPointToNearestWall(worldPt, base, activeProposal, snapRadius);
      onAddMepPointAt(pendingMepKind, point);
      return;
    }

    if (activeTool === 'place_hvac_vent' && activeProposal && !isQuad && e.button === 0 && onAddHvacVentAt) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddHvacVentAt(pendingHvacKind, snapped);
      return;
    }

    if (activeTool === 'place_luminaire' && activeProposal && !isQuad && e.button === 0 && onAddLuminaireAt) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddLuminaireAt(pendingLuminaireKind, snapped);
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
      const snapped: Point2D = [Math.round(worldPt[0] / 100) * 100, Math.round(worldPt[1] / 100) * 100];
      if (!draftWallStart) {
        setDraftWallStart(snapped);
      } else {
        // Force orthogonal draft wall / beam
        const dx = Math.abs(snapped[0] - draftWallStart[0]);
        const dy = Math.abs(snapped[1] - draftWallStart[1]);
        const endPt: Point2D =
          dx >= dy ? [snapped[0], draftWallStart[1]] : [draftWallStart[0], snapped[1]];
        if (wallLengthMm(draftWallStart, endPt) >= 300) {
          if (activeTool === 'draw_new_wall') {
            onAddNewWall(draftWallStart, endPt);
          } else if (activeTool === 'draw_beam') {
            onAddBeam?.(draftWallStart, endPt);
          } else {
            onAddWall(draftWallStart, endPt);
          }
        }
        setDraftWallStart(null);
      }
      return;
    }

    if (activeTool === 'add_mep' && !isQuad && e.button === 0) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddMepNode(snapped);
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

    // Background click starts panning or clears selection
    if (e.target === svgRef.current || (e.target as HTMLElement).dataset.bg === 'true') {
      onSelectEntity(null);
      startPan(e);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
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
      if (dragState.kind === 'wall_end' && !isBaselineLocked) {
        const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
        onUpdateWallEndpoint(dragState.wallId, dragState.which, snapped);
      } else if (dragState.kind === 'wall_body' && !isBaselineLocked && onTranslateWall) {
        const { start, end } = translateWallSegment(
          dragState.origStart,
          dragState.origEnd,
          worldPt[0] - dragState.originWorld[0],
          worldPt[1] - dragState.originWorld[1]
        );
        onTranslateWall(dragState.wallId, start, end);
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
        const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
        onUpdateBeamEndpoint(dragState.beamId, dragState.which, snapped);
      } else if (dragState.kind === 'mep_node' && onMoveMepNode) {
        const snapped: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        onMoveMepNode(dragState.mepId, snapped);
      } else if (dragState.kind === 'room_vertex' && !isBaselineLocked && onUpdateRoomPolygon) {
        const room = base.rooms.find((r) => r.id === dragState.roomId);
        if (room && dragState.vertexIndex >= 0 && dragState.vertexIndex < room.polygon.length) {
          const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
          const nextPoly = room.polygon.map((pt, idx) => (idx === dragState.vertexIndex ? snapped : pt));
          onUpdateRoomPolygon(room.id, nextPoly, true);
        }
      } else if (dragState.kind === 'new_wall_end') {
        const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
        onUpdateNewWallEndpoint(dragState.index, dragState.which, snapped);
      } else if (dragState.kind === 'furniture' && activeProposal) {
        const furn = activeProposal.furniture_blocks[dragState.index];
        const rawCenter: Point2D = [worldPt[0] - dragState.offsetX, worldPt[1] - dragState.offsetY];
        if (furn) {
          const { center, guides } = snapFurnitureCenter(
            rawCenter,
            furn.width,
            furn.depth,
            furn.rotation_deg,
            dragState.index
          );
          setSnapGuides(guides);
          onMoveFurniture(dragState.index, center);
        }
      } else if (dragState.kind === 'mep_point' && activeProposal) {
        const mp = (activeProposal.mep_points || [])[dragState.index];
        const snapRadius = mp?.kind === 'drain_outlet' ? 120 : 280;
        const { point } = snapPointToNearestWall(worldPt, base, activeProposal, snapRadius);
        onMoveMepPoint(dragState.index, point);
      } else if (dragState.kind === 'hvac_vent' && onMoveHvacVent) {
        const snapped: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        onMoveHvacVent(dragState.index, snapped);
      } else if (dragState.kind === 'luminaire' && onMoveLuminaire) {
        const nextPos: Point2D = [
          Math.round((worldPt[0] - dragState.offsetX) / 50) * 50,
          Math.round((worldPt[1] - dragState.offsetY) / 50) * 50,
        ];
        const nextEnd: Point2D | undefined =
          dragState.endDx !== undefined && dragState.endDy !== undefined
            ? [nextPos[0] + dragState.endDx, nextPos[1] + dragState.endDy]
            : undefined;
        onMoveLuminaire(dragState.index, nextPos, nextEnd);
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
    setDragState(null);
    if (activeTool !== 'place_furniture') {
      setSnapGuides([]);
    }
  };

  const handlePointerLeave = () => {
    setCursorInCanvas(false);
    if (panPointerIdRef.current === null) {
      setIsPanning(false);
      setDragState(null);
      setSnapGuides([]);
    }
  };

  const resetViewport = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Compute unique X & Y wall axes for exterior 2-tier dimension chains
  const xAxes = useMemo(
    () =>
      Array.from(new Set(base.walls.flatMap((w) => [Math.round(w.start[0]), Math.round(w.end[0])]))).sort(
        (a, b) => a - b
      ),
    [base.walls]
  );
  const yAxes = useMemo(
    () =>
      Array.from(new Set(base.walls.flatMap((w) => [Math.round(w.start[1]), Math.round(w.end[1])]))).sort(
        (a, b) => a - b
      ),
    [base.walls]
  );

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
          onBeginDragHistory();
          setDragState({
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

        {op.type === 'window' || op.type === 'bay_window' ? (
          <>
            <rect
              x={0}
              y={-wall.thickness / 2}
              width={op.width}
              height={wall.thickness}
              fill={op.type === 'bay_window' ? (darkCanvas ? '#1E293B' : '#F1F5F9') : 'none'}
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
                    onBeginDragHistory();
                    setDragState({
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
    const isSelected = interactive && selectedEntity?.kind === 'mep_point' && selectedEntity.index === index;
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
            onBeginDragHistory();
            setDragState({ kind: 'mep_point', index });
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

        {/* Proportional reference bitmap overlay driven by meta.registration (never stretched) */}
        {interactive && showOverlay && effectiveOverlayUrl && (() => {
          const reg = document.meta.registration;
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
              const centroid = polygonCentroid(room.polygon);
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
                        x={centroid[0]}
                        y={centroid[1] - 40}
                        textAnchor="middle"
                        fill={darkCanvas ? '#CBD5E1' : '#334155'}
                        fontSize={210}
                        fontWeight={600}
                      >
                        {room.label}
                      </text>
                      <text
                        x={centroid[0]}
                        y={centroid[1] + 190}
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
                          onBeginDragHistory();
                          setDragState({ kind: 'paving_start', zoneIndex: zIdx });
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
                    canEditCeiling && selectedEntity?.kind === 'hvac_vent' && selectedEntity.index === hvIdx;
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
                        onBeginDragHistory();
                        const wpt = clientToWorld(e.clientX, e.clientY);
                        setDragState({
                          kind: 'hvac_vent',
                          index: hvIdx,
                          offsetX: wpt[0] - hv.center[0],
                          offsetY: wpt[1] - hv.center[1],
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
        {(mode === 'original'
          ? base.walls.map((wall) => ({
              id: wall.id,
              sourceWallId: wall.id,
              start: wall.start,
              end: wall.end,
              thickness: wall.thickness,
              is_load_bearing: wall.is_load_bearing,
            }))
          : activeBaseWallSegments
        ).map((seg) => {
          const isSelected = interactive && selectedEntity?.kind === 'wall' && selectedEntity.id === seg.sourceWallId;
          const pts = getWallPolygonPoints(seg.start, seg.end, seg.thickness);

          const canTranslateWall =
            interactive &&
            isSelected &&
            activeTool === 'select' &&
            !isBaselineLocked &&
            !isReadOnlyDesignOriginal &&
            Boolean(onTranslateWall);

          if (seg.is_load_bearing) {
            if (!visibleLayers['01_WALL_LOAD']) return null;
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
                  onBeginDragHistory();
                  setDragState({
                    kind: 'wall_body',
                    wallId: origWall.id,
                    originWorld: clientToWorld(e.clientX, e.clientY),
                    origStart: origWall.start,
                    origEnd: origWall.end,
                  });
                }}
                onClick={(e) => {
                  if (!interactive) return;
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
                      true,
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
                  fill={isSelected ? '#2563EB' : layerColorMap['01_WALL_LOAD']}
                  stroke={isSelected ? '#60A5FA' : layerColorMap['01_WALL_LOAD']}
                  strokeWidth={18}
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
                onBeginDragHistory();
                setDragState({
                  kind: 'wall_body',
                  wallId: origWall.id,
                  originWorld: clientToWorld(e.clientX, e.clientY),
                  origStart: origWall.start,
                  origEnd: origWall.end,
                });
              }}
              onClick={(e) => {
                if (!interactive) return;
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
        })}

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

        {/* MEP Nodes (Sewage Stacks, Flues, Water Risers) */}
        {visibleLayers['05_BEAM_MEP'] &&
          base.mep_nodes.map((node) => {
            const isSelected = interactive && selectedEntity?.kind === 'mep' && selectedEntity.id === node.id;
            const col = isSelected ? '#3B82F6' : beamColor;
            const canDragMep =
              interactive &&
              activeTool === 'select' &&
              !isReadOnlyDesignOriginal &&
              Boolean(onMoveMepNode);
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
                  onBeginDragHistory();
                  setDragState({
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
              !isRefSheet && interactive && selectedEntity?.kind === 'furniture' && selectedEntity.index === index;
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
                  onBeginDragHistory();
                  const wpt = clientToWorld(e.clientX, e.clientY);
                  setDragState({
                    kind: 'furniture',
                    index,
                    offsetX: wpt[0] - furn.insert_point[0],
                    offsetY: wpt[1] - furn.insert_point[1],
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
                          onBeginDragHistory();
                          setDragState({ kind: 'lighting_switch', circuitIndex: cIdx, switchIndex: sIdx });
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
                    canEditLighting && selectedEntity?.kind === 'luminaire' && selectedEntity.index === lIdx;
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
                            onBeginDragHistory();
                            const wpt = clientToWorld(e.clientX, e.clientY);
                            setDragState({
                              kind: 'luminaire',
                              index: lIdx,
                              offsetX: wpt[0] - lt.position[0],
                              offsetY: wpt[1] - lt.position[1],
                              endDx: lt.end_position![0] - lt.position[0],
                              endDy: lt.end_position![1] - lt.position[1],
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
                                  onBeginDragHistory();
                                  setDragState({ kind: 'luminaire_end', index: lIdx, which: 'start' });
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
                                  onBeginDragHistory();
                                  setDragState({ kind: 'luminaire_end', index: lIdx, which: 'end' });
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
                            onBeginDragHistory();
                            const wpt = clientToWorld(e.clientX, e.clientY);
                            setDragState({
                              kind: 'luminaire',
                              index: lIdx,
                              offsetX: wpt[0] - lt.position[0],
                              offsetY: wpt[1] - lt.position[1],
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
        {visibleLayers['09_DIM_ANNO'] && base.walls.length > 0 && (
          <g pointerEvents="none">
            {/* Top Segment & Overall Dimension Chain */}
            <line x1={0} y1={-560} x2={bounds.maxX} y2={-560} stroke={dimColor} strokeWidth={12} />
            <line x1={0} y1={-960} x2={bounds.maxX} y2={-960} stroke={dimColor} strokeWidth={12} />
            {xAxes.map((ax, i) => (
              <g key={`xd_${ax}`}>
                <line x1={ax} y1={-200} x2={ax} y2={-1060} stroke={dimColor} strokeWidth={10} opacity={0.6} />
                <line x1={ax - 55} y1={-505} x2={ax + 55} y2={-615} stroke={dimColor} strokeWidth={18} />
                {i < xAxes.length - 1 && xAxes[i + 1] - ax >= 400 && (
                  <text
                    x={(ax + xAxes[i + 1]) / 2}
                    y={-640}
                    textAnchor="middle"
                    fill={dimColor}
                    fontSize={145}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {xAxes[i + 1] - ax}
                  </text>
                )}
              </g>
            ))}
            <text
              x={bounds.maxX / 2}
              y={-1040}
              textAnchor="middle"
              fill={dimColor}
              fontSize={165}
              fontWeight={600}
              fontFamily="JetBrains Mono, monospace"
            >
              {Math.round(bounds.maxX)}
            </text>

            {/* Left Segment & Overall Dimension Chain */}
            <line x1={-560} y1={0} x2={-560} y2={bounds.maxY} stroke={dimColor} strokeWidth={12} />
            <line x1={-960} y1={0} x2={-960} y2={bounds.maxY} stroke={dimColor} strokeWidth={12} />
            {yAxes.map((ay, i) => (
              <g key={`yd_${ay}`}>
                <line x1={-200} y1={ay} x2={-1060} y2={ay} stroke={dimColor} strokeWidth={10} opacity={0.6} />
                <line x1={-505} y1={ay - 55} x2={-615} y2={ay + 55} stroke={dimColor} strokeWidth={18} />
                {i < yAxes.length - 1 && yAxes[i + 1] - ay >= 400 && (
                  <text
                    x={-660}
                    y={(ay + yAxes[i + 1]) / 2}
                    textAnchor="middle"
                    fill={dimColor}
                    fontSize={145}
                    fontFamily="JetBrains Mono, monospace"
                    transform={`rotate(-90, -660, ${(ay + yAxes[i + 1]) / 2})`}
                  >
                    {yAxes[i + 1] - ay}
                  </text>
                )}
              </g>
            ))}
            <text
              x={-1050}
              y={bounds.maxY / 2}
              textAnchor="middle"
              fill={dimColor}
              fontSize={165}
              fontWeight={600}
              fontFamily="JetBrains Mono, monospace"
              transform={`rotate(-90, -1050, ${bounds.maxY / 2})`}
            >
              {Math.round(bounds.maxY)}
            </text>

            {/* North Arrow */}
            <g
              transform={`translate(${bounds.maxX + 680}, -620) rotate(${document.meta.north_angle_deg})`}
            >
              <circle r={240} fill="none" stroke={dimColor} strokeWidth={16} />
              <line x1={0} y1={240} x2={0} y2={-280} stroke={dimColor} strokeWidth={18} />
              <polygon points="0,-290 -90,-70 0,-130 90,-70" fill={dimColor} />
              <text
                y={-340}
                textAnchor="middle"
                fill={dimColor}
                fontSize={180}
                fontWeight={700}
                fontFamily="Plus Jakarta Sans, sans-serif"
              >
                N
              </text>
            </g>
          </g>
        )}

        {/* Interactive Wall Endpoint Grip Handles when wall is selected & unlocked */}
        {interactive &&
          !isBaselineLocked &&
          !isReadOnlyDesignOriginal &&
          selectedEntity?.kind === 'wall' &&
          (() => {
            const w = wallMap.get(selectedEntity.id);
            if (!w) return null;
            return (
              <g>
                {(['start', 'end'] as const).map((which) => (
                  <circle
                    key={which}
                    cx={w[which][0]}
                    cy={w[which][1]}
                    r={115}
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth={32}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onBeginDragHistory();
                      setDragState({ kind: 'wall_end', wallId: w.id, which });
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
            return (
              <g>
                {(['start', 'end'] as const).map((which) => (
                  <circle
                    key={which}
                    cx={b[which][0]}
                    cy={b[which][1]}
                    r={115}
                    fill="#C026D3"
                    stroke="#FFFFFF"
                    strokeWidth={32}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      onBeginDragHistory();
                      setDragState({ kind: 'beam_end', beamId: b.id, which });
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
                      onBeginDragHistory();
                      setDragState({ kind: 'room_vertex', roomId: room.id, vertexIndex: idx });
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
                      onBeginDragHistory();
                      setDragState({ kind: 'new_wall_end', index: selectedEntity.index, which });
                    }}
                  />
                ))}
              </g>
            );
          })()}

        {/* Magnetic Alignment Guide Lines */}
        {interactive && mode === 'layout' && snapGuides.length > 0 && (
          <g pointerEvents="none">
            {snapGuides.map((g, idx) =>
              g.axis === 'x' ? (
                <line
                  key={`sg_x_${idx}`}
                  x1={g.pos}
                  y1={-marginY}
                  x2={g.pos}
                  y2={bounds.maxY + marginY}
                  stroke="#38BDF8"
                  strokeWidth={14}
                  strokeDasharray="90 60"
                  opacity={0.85}
                />
              ) : (
                <line
                  key={`sg_y_${idx}`}
                  x1={-marginX}
                  y1={g.pos}
                  x2={bounds.maxX + marginX}
                  y2={g.pos}
                  stroke="#38BDF8"
                  strokeWidth={14}
                  strokeDasharray="90 60"
                  opacity={0.85}
                />
              )
            )}
          </g>
        )}

        {/* Ghost Furniture Placement Preview */}
        {interactive &&
          mode === 'layout' &&
          activeTool === 'place_furniture' &&
          activeProposal &&
          cursorInCanvas &&
          (() => {
            const def = getBlockDefinition(pendingFurnitureBlock);
            const { center } = snapFurnitureCenter(
              cursorWorld,
              def.defaultWidth,
              def.defaultDepth,
              pendingFurnitureRotation
            );
            const minDim = Math.min(def.defaultWidth, def.defaultDepth);
            return (
              <g
                transform={`translate(${center[0]}, ${center[1]}) rotate(${pendingFurnitureRotation})`}
                pointerEvents="none"
                opacity={0.72}
              >
                <rect
                  x={-def.defaultWidth / 2}
                  y={-def.defaultDepth / 2}
                  width={def.defaultWidth}
                  height={def.defaultDepth}
                  fill="rgba(59, 130, 246, 0.16)"
                  stroke="#38BDF8"
                  strokeWidth={22}
                  strokeDasharray="70 45"
                />
                {def.primitives.map((prim, pIdx) => {
                  if (prim.kind === 'rect') {
                    return (
                      <rect
                        key={pIdx}
                        x={prim.x * def.defaultWidth}
                        y={prim.y * def.defaultDepth}
                        width={prim.w * def.defaultWidth}
                        height={prim.h * def.defaultDepth}
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth={16}
                      />
                    );
                  }
                  if (prim.kind === 'line') {
                    return (
                      <line
                        key={pIdx}
                        x1={prim.x1 * def.defaultWidth}
                        y1={prim.y1 * def.defaultDepth}
                        x2={prim.x2 * def.defaultWidth}
                        y2={prim.y2 * def.defaultDepth}
                        stroke="#38BDF8"
                        strokeWidth={14}
                      />
                    );
                  }
                  if (prim.kind === 'circle') {
                    return (
                      <circle
                        key={pIdx}
                        cx={prim.cx * def.defaultWidth}
                        cy={prim.cy * def.defaultDepth}
                        r={prim.r * minDim}
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth={14}
                      />
                    );
                  }
                  return null;
                })}
                <text
                  x={0}
                  y={-def.defaultDepth / 2 - 80}
                  textAnchor="middle"
                  fill="#38BDF8"
                  fontSize={130}
                  fontWeight={600}
                >
                  {`${def.label} ${def.defaultWidth}×${def.defaultDepth}`}
                </text>
              </g>
            );
          })()}

        {/* Ghost MEP Point Placement Preview */}
        {interactive &&
          mode === 'layout' &&
          activeTool === 'place_mep_point' &&
          activeProposal &&
          cursorInCanvas &&
          (() => {
            const meta = MEP_POINT_META[pendingMepKind];
            const snapRadius = pendingMepKind === 'drain_outlet' ? 120 : 280;
            const { point, snapped } = snapPointToNearestWall(cursorWorld, base, activeProposal, snapRadius);
            const col =
              meta.system === 'electrical'
                ? layerColorMap['10_MEP_ELEC']
                : layerColorMap['11_MEP_PLUMB'];
            return (
              <g transform={`translate(${point[0]}, ${point[1]})`} pointerEvents="none" opacity={0.85}>
                <circle
                  r={105}
                  fill="none"
                  stroke={col}
                  strokeWidth={20}
                  strokeDasharray={snapped ? undefined : '45 30'}
                />
                <circle r={32} fill={col} />
                <text
                  x={125}
                  y={38}
                  fill={col}
                  fontSize={118}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                >
                  {`${meta.label} H+${meta.defaultElevationMm}${snapped ? ' · 贴墙' : ''}`}
                </text>
              </g>
            );
          })()}

        {/* Ghost HVAC Vent Preview when placing in A-06 */}
        {interactive &&
          mode === 'ceiling' &&
          activeTool === 'place_hvac_vent' &&
          cursorInCanvas &&
          (() => {
            const meta = HVAC_VENT_META[pendingHvacKind];
            const gx = Math.round(cursorWorld[0] / 50) * 50;
            const gy = Math.round(cursorWorld[1] / 50) * 50;
            return (
              <g transform={`translate(${gx}, ${gy})`} pointerEvents="none" opacity={0.8}>
                <rect
                  x={-meta.defaultWidthMm / 2}
                  y={-meta.defaultDepthMm / 2}
                  width={meta.defaultWidthMm}
                  height={meta.defaultDepthMm}
                  fill="rgba(251, 191, 36, 0.18)"
                  stroke="#FBBF24"
                  strokeWidth={24}
                  strokeDasharray="60 30"
                />
                <text
                  x={0}
                  y={-meta.defaultDepthMm / 2 - 55}
                  textAnchor="middle"
                  fill="#FBBF24"
                  fontSize={105}
                  fontWeight={600}
                >
                  {meta.label}
                </text>
              </g>
            );
          })()}

        {/* Ghost Luminaire Preview when placing in A-07 */}
        {interactive &&
          mode === 'lighting' &&
          activeTool === 'place_luminaire' &&
          cursorInCanvas &&
          (() => {
            const meta = LUMINAIRE_META[pendingLuminaireKind];
            const gx = Math.round(cursorWorld[0] / 50) * 50;
            const gy = Math.round(cursorWorld[1] / 50) * 50;
            return (
              <g transform={`translate(${gx}, ${gy})`} pointerEvents="none" opacity={0.85}>
                {pendingLuminaireKind === 'linear_strip' ? (
                  <line x1={-600} y1={0} x2={600} y2={0} stroke="#FDE047" strokeWidth={34} strokeLinecap="round" />
                ) : (
                  <circle r={110} fill="rgba(253, 224, 71, 0.22)" stroke="#FDE047" strokeWidth={24} strokeDasharray="55 30" />
                )}
                <text x={135} y={40} fill="#FDE047" fontSize={108} fontWeight={600}>
                  {`${meta.label} (${meta.defaultWattSpec})`}
                </text>
              </g>
            );
          })()}

        {/* Active Draft Wall / Beam Preview */}
        {interactive && draftWallStart && (
          <g pointerEvents="none">
            <line
              x1={draftWallStart[0]}
              y1={draftWallStart[1]}
              x2={
                Math.abs(cursorWorld[0] - draftWallStart[0]) >=
                Math.abs(cursorWorld[1] - draftWallStart[1])
                  ? Math.round(cursorWorld[0] / 100) * 100
                  : draftWallStart[0]
              }
              y2={
                Math.abs(cursorWorld[0] - draftWallStart[0]) >=
                Math.abs(cursorWorld[1] - draftWallStart[1])
                  ? draftWallStart[1]
                  : Math.round(cursorWorld[1] / 100) * 100
              }
              stroke={
                activeTool === 'draw_beam'
                  ? '#A21CAF'
                  : activeTool === 'draw_new_wall'
                    ? '#EF4444'
                    : '#3B82F6'
              }
              strokeWidth={activeTool === 'draw_beam' ? 240 : 120}
              strokeDasharray={activeTool === 'draw_beam' ? '120 70' : undefined}
              opacity={0.48}
            />
          </g>
        )}

        {/* 2-Point Scale Calibration Ruler Overlay */}
        {interactive && activeTool === 'calibrate_scale' && (
          <ScaleCalibrationOverlay
            pointA={scaleCalibA}
            pointB={scaleCalibB}
            cursorWorld={cursorWorld}
          />
        )}

        {/* Compliance Focus Locator Ring */}
        {interactive && focusPoint && (
          <g transform={`translate(${focusPoint[0]}, ${focusPoint[1]})`} pointerEvents="none">
            <circle r={420} fill="rgba(245, 158, 11, 0.14)" stroke="#F59E0B" strokeWidth={28} strokeDasharray="80 50" />
            <circle r={85} fill="#F59E0B" />
          </g>
        )}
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
      return {
        label: `${w.is_load_bearing ? '承重墙' : '非承重墙'} ${w.id}`,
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

      {/* Contextual Floating Quick-Action Bar on Entity Selection */}
      {floatingActionContext && (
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
      <div className="absolute top-3 right-3 z-20 flex items-center justify-end pointer-events-none">
        <div
          className={`pointer-events-auto h-9 flex items-center gap-0.5 px-1 rounded-lg border backdrop-blur-md ${
            darkCanvas
              ? 'bg-[#181B20]/90 border-white/10 text-slate-300 shadow-sm'
              : 'bg-white/95 border-slate-200/90 text-slate-600 shadow-xs'
          }`}
        >
          {!isQuad && (
            <>
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                title="撤销 (Ctrl+Z)"
                className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
                  darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onRedo}
                disabled={!canRedo}
                title="重做 (Ctrl+Shift+Z)"
                className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
                  darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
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
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            title="1000mm 网格"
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
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.35, Number((z * 0.83).toFixed(2))))}
            title="缩小"
            className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
              darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetViewport}
            title="重置缩放适配全图"
            className={`h-7 px-1.5 rounded-md text-[11px] font-mono tabular-nums cursor-pointer transition-colors ${
              darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(5, Number((z * 1.2).toFixed(2))))}
            title="放大"
            className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
              darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetViewport}
            title="适配全图"
            className={`w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors ${
              darkCanvas ? 'hover:bg-white/10 hover:text-white' : 'hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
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
          isPanning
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

      {/* Minimal Empty Canvas Prompt */}
      {base.walls.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div
            className={`px-5 py-3 rounded-lg border text-center ${
              darkCanvas
                ? 'bg-[#181B20]/90 border-white/10 text-slate-300'
                : 'bg-white/95 border-slate-200/90 text-slate-700'
            }`}
          >
            <div className="text-xs font-semibold">暂无户型底图</div>
            <div className="text-[11px] opacity-65 mt-1">从左侧导入底图、载入样板或正交绘墙</div>
          </div>
        </div>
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
                  ['平移画布', 'Space + 拖拽'],
                  ['缩放视图', '滚轮'],
                  ['复制 / 黏贴', 'Ctrl+C / V'],
                  ['一键克隆', 'Ctrl+D'],
                  ['旋转 90°', 'R'],
                  ['微调位置', '↑↓←→ / Shift'],
                  ['删除对象', 'Del'],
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
                          : activeTool === 'add_mep'
                            ? '点击标管井/空调孔/水阀 · Esc'
                        : activeTool === 'toggle_demolish'
                          ? '点墙切拆改 · Esc'
                          : activeTool === 'draw_new_wall'
                            ? draftWallStart
                              ? '点终点完成 · Esc'
                              : '点起点绘墙 · Esc'
                            : activeTool === 'place_furniture'
                              ? '点击放置 · R 旋转 · Esc'
                              : activeTool === 'add_door'
                                ? `${newDoorType === 'sliding_door' ? '推拉门' : '平开门'} · 点墙开洞`
                                : activeTool === 'place_mep_point'
                                  ? `${MEP_POINT_META[pendingMepKind].label} · 点击落点`
                                  : activeTool === 'place_hvac_vent'
                                    ? `${HVAC_VENT_META[pendingHvacKind].label} · 点击落位`
                                    : activeTool === 'place_luminaire'
                                      ? `${LUMINAIRE_META[pendingLuminaireKind].label} · 点击布置`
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
