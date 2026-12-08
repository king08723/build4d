import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  FlipHorizontal2,
  Grid3X3,
  Keyboard,
  Lock,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Redo2,
  RefreshCw,
  RotateCw,
  Sun,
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
import { snapPointToNearestWall } from '../lib/mepAutoGenerator';

export type ProofingTool =
  | 'select'
  | 'toggle_load'
  | 'draw_wall'
  | 'add_mep'
  | 'toggle_demolish'
  | 'draw_new_wall'
  | 'place_furniture'
  | 'add_door'
  | 'place_mep_point'
  | 'place_hvac_vent'
  | 'place_luminaire';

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
  newDoorType: 'door' | 'sliding_door';
  onToggleWallLoadBearing: (wallId: string) => void;
  onUpdateWallEndpoint: (wallId: string, which: 'start' | 'end', nextPt: Point2D) => void;
  onAddWall: (start: Point2D, end: Point2D) => void;
  onAddMepNode: (center: Point2D) => void;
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
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  overlayBitmapUrl: string | null;
  focusPoint: Point2D | null;
  leftPanelOpen?: boolean;
  rightPanelOpen?: boolean;
  onToggleLeftPanel?: () => void;
  onToggleRightPanel?: () => void;
  isConstructionStale?: boolean;
  onSyncConstructionPlans?: (preserveManual: boolean) => void;
  clashCountBySheet?: Partial<Record<ExportSheetId, number>>;
  onGoToBaselineStage?: () => void;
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
  newDoorType,
  onToggleWallLoadBearing,
  onUpdateWallEndpoint,
  onAddWall,
  onAddMepNode,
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
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  overlayBitmapUrl,
  focusPoint,
  leftPanelOpen = true,
  rightPanelOpen = true,
  onToggleLeftPanel,
  onToggleRightPanel,
  isConstructionStale = false,
  onSyncConstructionPlans,
  clashCountBySheet,
  onGoToBaselineStage,
}) => {
  const isReadOnlyDesignOriginal = designSheet === 'original';
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [darkCanvas, setDarkCanvas] = useState(true);
  const [showGrid, setShowGrid] = useState(true);
  const [showOverlay, setShowOverlay] = useState(false);
  const [overlayOpacity, setOverlayOpacity] = useState(0.32);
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

  // Drawing a wall (base or proposal new wall) & snapping guides
  const [draftWallStart, setDraftWallStart] = useState<Point2D | null>(null);
  const [cursorWorld, setCursorWorld] = useState<Point2D>([0, 0]);
  const [cursorInCanvas, setCursorInCanvas] = useState(false);
  const [snapGuides, setSnapGuides] = useState<{ axis: 'x' | 'y'; pos: number }[]>([]);

  useEffect(() => {
    setDraftWallStart(null);
    setSnapGuides([]);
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

  const demolishedWallIds = useMemo(
    () => new Set((activeProposal?.demolished_walls || []).map((d) => d.wall_id)),
    [activeProposal]
  );

  const clearanceZones = useMemo(
    () => (activeProposal ? evaluateClearanceZones(base, activeProposal) : []),
    [base, activeProposal]
  );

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

  // Active solid walls for magnetic furniture-to-wall snapping
  const activeSolidWalls = useMemo(() => {
    const retained = base.walls
      .filter((w) => !demolishedWallIds.has(w.id))
      .map((w) => ({ start: w.start, end: w.end, thickness: w.thickness }));
    const newlyBuilt = (activeProposal?.new_walls || []).map((nw) => ({
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness,
    }));
    return [...retained, ...newlyBuilt];
  }, [base.walls, demolishedWallIds, activeProposal?.new_walls]);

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
    // Space + Left Mouse, Middle Mouse, or Alt + Left always grabs and pans the canvas above all entities
    if ((isSpacePressedRef.current && e.button === 0) || e.button === 1 || (e.altKey && e.button === 0)) {
      e.stopPropagation();
      e.preventDefault();
      suppressNextClickRef.current = true;
      startPan(e);
    }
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

    if (
      ((activeTool === 'draw_wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) ||
        (activeTool === 'draw_new_wall' &&
          activeProposal &&
          (sheetMode === 'construction' || sheetMode === 'layout'))) &&
      !isQuad
    ) {
      const snapped: Point2D = [Math.round(worldPt[0] / 100) * 100, Math.round(worldPt[1] / 100) * 100];
      if (!draftWallStart) {
        setDraftWallStart(snapped);
      } else {
        // Force orthogonal draft wall
        const dx = Math.abs(snapped[0] - draftWallStart[0]);
        const dy = Math.abs(snapped[1] - draftWallStart[1]);
        const endPt: Point2D =
          dx >= dy ? [snapped[0], draftWallStart[1]] : [draftWallStart[0], snapped[1]];
        if (wallLengthMm(draftWallStart, endPt) >= 300) {
          if (activeTool === 'draw_new_wall') {
            onAddNewWall(draftWallStart, endPt);
          } else {
            onAddWall(draftWallStart, endPt);
          }
        }
        setDraftWallStart(null);
      }
      return;
    }

    if (activeTool === 'add_mep' && !isBaselineLocked && !isQuad) {
      const snapped: Point2D = [Math.round(worldPt[0] / 50) * 50, Math.round(worldPt[1] / 50) * 50];
      onAddMepNode(snapped);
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

    return (
      <g
        key={isNew ? `new_${op.id}_${newOpeningIndex}` : op.id}
        transform={`translate(${sx}, ${sy}) rotate(${angleDeg})`}
        className={interactive ? 'cursor-pointer' : undefined}
        onClick={(e) => {
          if (!interactive) return;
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
        transform={`translate(${mp.position[0]}, ${mp.position[1]})`}
        className={interactive ? 'cursor-move' : undefined}
        onPointerDown={(e) => {
          if (!interactive) return;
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

        {/* Optional reference bitmap overlay for <= 2% visual alignment verification */}
        {interactive && showOverlay && overlayBitmapUrl && (
          <image
            href={overlayBitmapUrl}
            x={-200}
            y={-200}
            width={bounds.maxX + 400}
            height={bounds.maxY + 400}
            opacity={overlayOpacity}
            preserveAspectRatio="none"
          />
        )}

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
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive) return;
                  e.stopPropagation();
                  onSelectEntity({ kind: 'beam', id: beam.id });
                }}
              >
                <polygon
                  points={getWallPolygonPoints(beam.start, beam.end, beam.width_lk)}
                  fill="none"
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

        {/* Structural & Partition Walls */}
        {base.walls.map((wall) => {
          const isDemo = demolishedWallIds.has(wall.id);
          const isSelected = interactive && selectedEntity?.kind === 'wall' && selectedEntity.id === wall.id;
          const pts = getWallPolygonPoints(wall.start, wall.end, wall.thickness);

          if (wall.is_load_bearing) {
            if (!visibleLayers['01_WALL_LOAD']) return null;
            return (
              <g
                key={wall.id}
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive) return;
                  e.stopPropagation();
                  if (activeTool === 'add_door' && (mode === 'layout' || mode === 'construction')) {
                    onAddDoorOnWall(
                      wall.id,
                      wall.start,
                      wall.end,
                      true,
                      clientToWorld(e.clientX, e.clientY)
                    );
                  } else if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                    onToggleDemolishWall(wall.id);
                  } else if (activeTool === 'toggle_load' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                    onToggleWallLoadBearing(wall.id);
                  } else {
                    onSelectEntity({ kind: 'wall', id: wall.id });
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

          // Non-load-bearing demolished wall: shown on A-02 Demolition sheet, and optionally overlaid on interactive Layout sheet
          const showDemolishedOverlay =
            isDemo &&
            (mode === 'demolition' ||
              (mode === 'layout' && interactive && (showRenovationOverlay || activeTool === 'toggle_demolish')));

          if (showDemolishedOverlay) {
            if (!visibleLayers['03_WALL_DEMO']) return null;
            const mx = (wall.start[0] + wall.end[0]) / 2;
            const my = (wall.start[1] + wall.end[1]) / 2;
            return (
              <g
                key={wall.id}
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive) return;
                  e.stopPropagation();
                  if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                    onToggleDemolishWall(wall.id);
                  } else {
                    onSelectEntity({ kind: 'wall', id: wall.id });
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
                  {`拆 L=${Math.round(wallLengthMm(wall.start, wall.end))}`}
                </text>
              </g>
            );
          }

          if (
            (mode === 'construction' ||
              mode === 'layout' ||
              mode === 'mep' ||
              mode === 'ceiling' ||
              mode === 'lighting' ||
              mode === 'paving') &&
            isDemo
          ) {
            return null;
          }

          if (!visibleLayers['02_WALL_ORIG']) return null;
          return (
            <g
              key={wall.id}
              className={interactive ? 'cursor-pointer' : undefined}
              onClick={(e) => {
                if (!interactive) return;
                e.stopPropagation();
                if (activeTool === 'add_door' && (mode === 'layout' || mode === 'construction')) {
                  onAddDoorOnWall(
                    wall.id,
                    wall.start,
                    wall.end,
                    false,
                    clientToWorld(e.clientX, e.clientY)
                  );
                } else if (activeTool === 'toggle_demolish' && (mode === 'layout' || mode === 'demolition')) {
                  onToggleDemolishWall(wall.id);
                } else if (activeTool === 'toggle_load' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
                  onToggleWallLoadBearing(wall.id);
                } else {
                  onSelectEntity({ kind: 'wall', id: wall.id });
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

        {/* Openings (Base Doors & Windows) */}
        {base.openings.map((op) => {
          if (mode !== 'original' && demolishedWallIds.has(op.wall_id)) return null;
          const wall = wallMap.get(op.wall_id);
          if (!wall) return null;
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
            if (demolishedWallIds.has(op.wall_id)) return null;
            let hostWall = wallMap.get(op.wall_id);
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
            return (
              <g
                key={node.id}
                transform={`translate(${node.center[0]}, ${node.center[1]})`}
                className={interactive ? 'cursor-pointer' : undefined}
                onClick={(e) => {
                  if (!interactive) return;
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
                    {node.type === 'sewage_stack' && (
                      <text y={185} textAnchor="middle" fill={col} fontSize={115}>
                        立管
                      </text>
                    )}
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
                transform={`translate(${furn.insert_point[0]}, ${furn.insert_point[1]}) rotate(${furn.rotation_deg})`}
                pointerEvents={furnPassThrough ? 'none' : undefined}
                opacity={mode === 'lighting' ? 0.24 : mode === 'mep' ? 0.34 : furnPassThrough ? 0.48 : 1}
                className={interactive && !furnPassThrough ? 'cursor-move' : undefined}
                onPointerDown={(e) => {
                  if (!interactive || isRefSheet || activeTool !== 'select') return;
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

        {/* Active Draft Wall Preview */}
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
              stroke={activeTool === 'draw_new_wall' ? '#EF4444' : '#3B82F6'}
              strokeWidth={120}
              opacity={0.45}
            />
          </g>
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
    if (selectedEntity.kind === 'mep' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
      const m = base.mep_nodes.find((n) => n.id === selectedEntity.id);
      if (!m) return null;
      return {
        label: `管井节点 ${m.id}`,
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
  }, [isQuad, selectedEntity, activeProposal, isBaselineLocked, isReadOnlyDesignOriginal, wallMap, base.mep_nodes]);

  return (
    <div
      className={`relative flex-1 flex flex-col overflow-hidden select-none ${
        darkCanvas ? 'bg-[#10151C]' : 'bg-[#F8FAFC]'
      }`}
    >
      {/* Read-only Reference Notice when viewing A-01 inside Stage 2 */}
      {isReadOnlyDesignOriginal && !floatingActionContext && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div
            className={`pointer-events-auto flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs ${
              darkCanvas
                ? 'bg-slate-900/95 border-slate-700/80 text-slate-300 shadow-lg'
                : 'bg-white/95 border-slate-200 text-slate-700 shadow-sm'
            }`}
          >
            <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
            <span className="whitespace-nowrap">A-01 原始结构（只读对照）</span>
            {onGoToBaselineStage && (
              <button
                type="button"
                onClick={onGoToBaselineStage}
                className={`px-2 py-0.5 rounded font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  darkCanvas
                    ? 'bg-slate-800 hover:bg-slate-700 text-blue-300'
                    : 'bg-slate-100 hover:bg-slate-200 text-blue-700'
                }`}
              >
                去「1 户型校对」编辑
              </button>
            )}
          </div>
        </div>
      )}

      {/* Contextual Floating Quick-Action Bar on Entity Selection */}
      {floatingActionContext && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
          <div
            className={`pointer-events-auto flex items-center gap-1 px-2 py-1 rounded-lg border text-xs ${
              darkCanvas
                ? 'bg-slate-900/95 border-slate-700/80 text-slate-200 shadow-lg'
                : 'bg-white/95 border-slate-200 text-slate-700 shadow-sm'
            }`}
          >
            <span className="px-1.5 font-medium whitespace-nowrap">{floatingActionContext.label}</span>
            {(floatingActionContext.canRotate ||
              floatingActionContext.canDuplicate ||
              floatingActionContext.canFlip ||
              floatingActionContext.canDelete) && (
              <span
                aria-hidden="true"
                className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-slate-700' : 'bg-slate-200'}`}
              />
            )}
            {floatingActionContext.canRotate && (
              <button
                type="button"
                onClick={onRotateSelectedFurniture}
                title="顺时针旋转 90° (R)"
                className={`px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <RotateCw className="w-3.5 h-3.5" />
                旋转
              </button>
            )}
            {floatingActionContext.canDuplicate && (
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
                title="复制当前对象"
                className={`px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <Copy className="w-3.5 h-3.5" />
                复制
              </button>
            )}
            {floatingActionContext.canFlip && (
              <button
                type="button"
                onClick={onFlipSelectedOpening}
                title="切换门扇开启方向"
                className={`px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas ? 'hover:bg-slate-800 text-slate-200' : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                翻转开向
              </button>
            )}
            {floatingActionContext.canDelete && (
              <button
                type="button"
                onClick={onDeleteSelectedEntity}
                title="删除 (Delete)"
                className={`px-2 py-1 rounded-md flex items-center gap-1 whitespace-nowrap cursor-pointer transition-colors ${
                  darkCanvas
                    ? 'hover:bg-red-950/70 text-red-400'
                    : 'hover:bg-red-50 text-red-600'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除
              </button>
            )}
          </div>
        </div>
      )}

      {/* Left & Right Sidebar Edge Collapse/Expand Tabs */}
      {onToggleLeftPanel && (
        <button
          type="button"
          onClick={onToggleLeftPanel}
          title={leftPanelOpen ? '收起左侧工作栏 ([)' : '展开左侧工作栏 ([)'}
          aria-label={leftPanelOpen ? '收起左侧工作栏' : '展开左侧工作栏'}
          className={`absolute left-0 top-1/2 -translate-y-1/2 z-20 w-5 h-12 flex items-center justify-center rounded-r-md border border-l-0 transition-colors cursor-pointer ${
            darkCanvas
              ? 'bg-slate-900/90 border-slate-700/80 text-slate-300 hover:bg-slate-800 hover:text-white'
              : 'bg-white/95 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 shadow-xs'
          }`}
        >
          {leftPanelOpen ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
        </button>
      )}
      {onToggleRightPanel && (
        <button
          type="button"
          onClick={onToggleRightPanel}
          title={rightPanelOpen ? '收起右侧属性栏 (])' : '展开右侧属性栏 (])'}
          aria-label={rightPanelOpen ? '收起右侧属性栏' : '展开右侧属性栏'}
          className={`absolute right-0 top-1/2 -translate-y-1/2 z-20 w-5 h-12 flex items-center justify-center rounded-l-md border border-r-0 transition-colors cursor-pointer ${
            darkCanvas
              ? 'bg-slate-900/90 border-slate-700/80 text-slate-300 hover:bg-slate-800 hover:text-white'
              : 'bg-white/95 border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 shadow-xs'
          }`}
        >
          {rightPanelOpen ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
        </button>
      )}

      {/* Floating Top-Right Viewport Controls (No redundant inner menu bar) */}
      <div className="absolute top-3 right-3 z-10 flex items-center justify-end pointer-events-none">
        <div
          className={`pointer-events-auto flex items-center gap-1 p-1 rounded-lg border ${
            darkCanvas
              ? 'bg-slate-900/90 border-slate-700/80 text-slate-300'
              : 'bg-white/95 border-slate-200 text-slate-600 shadow-xs'
          }`}
        >
          {(onToggleLeftPanel || onToggleRightPanel) && (
            <>
              {onToggleLeftPanel && (
                <button
                  type="button"
                  onClick={onToggleLeftPanel}
                  title={leftPanelOpen ? '收起左侧工作栏 ([)' : '展开左侧工作栏 ([)'}
                  className={`p-1.5 rounded-md cursor-pointer transition-colors ${
                    leftPanelOpen
                      ? darkCanvas
                        ? 'bg-slate-800 text-white'
                        : 'bg-slate-200 text-slate-900'
                      : 'hover:bg-slate-800/30'
                  }`}
                >
                  <PanelLeft className="w-3.5 h-3.5" />
                </button>
              )}
              {onToggleRightPanel && (
                <button
                  type="button"
                  onClick={onToggleRightPanel}
                  title={rightPanelOpen ? '收起右侧属性栏 (])' : '展开右侧属性栏 (])'}
                  className={`p-1.5 rounded-md cursor-pointer transition-colors ${
                    rightPanelOpen
                      ? darkCanvas
                        ? 'bg-slate-800 text-white'
                        : 'bg-slate-200 text-slate-900'
                      : 'hover:bg-slate-800/30'
                  }`}
                >
                  <PanelRight className="w-3.5 h-3.5" />
                </button>
              )}
              <span
                aria-hidden="true"
                className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-slate-700' : 'bg-slate-200'}`}
              />
            </>
          )}
          {!isQuad && (
            <>
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                title="撤销 (Ctrl+Z)"
                className="p-1.5 rounded-md hover:bg-slate-800/30 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onRedo}
                disabled={!canRedo}
                title="重做 (Ctrl+Shift+Z)"
                className="p-1.5 rounded-md hover:bg-slate-800/30 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
              <span
                aria-hidden="true"
                className={`h-3.5 w-px mx-0.5 ${darkCanvas ? 'bg-slate-700' : 'bg-slate-200'}`}
              />
            </>
          )}
          {overlayBitmapUrl && (
            <button
              type="button"
              onClick={() => setShowOverlay((v) => !v)}
              title="叠图核对原始位图"
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                showOverlay
                  ? 'bg-blue-600 text-white'
                  : darkCanvas
                    ? 'hover:bg-slate-800 hover:text-white'
                    : 'hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              原图叠核
            </button>
          )}
          {overlayBitmapUrl && showOverlay && (
            <input
              type="range"
              min={0.1}
              max={0.8}
              step={0.05}
              value={overlayOpacity}
              onChange={(e) => setOverlayOpacity(Number(e.target.value))}
              aria-label="原图透明度"
              className="w-16 mx-1 accent-blue-600"
            />
          )}
          <button
            type="button"
            onClick={() => setShowGrid((g) => !g)}
            title="切换 1000mm 模数网格"
            className={`p-1.5 rounded-md cursor-pointer transition-colors ${
              showGrid
                ? darkCanvas
                  ? 'bg-slate-800 text-white'
                  : 'bg-slate-200 text-slate-900'
                : 'hover:opacity-80'
            }`}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(5, Number((z * 1.2).toFixed(2))))}
            title="放大"
            className="p-1.5 rounded-md hover:bg-slate-800/30 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.35, Number((z * 0.83).toFixed(2))))}
            title="缩小"
            className="p-1.5 rounded-md hover:bg-slate-800/30 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={resetViewport}
            title="适配全图"
            className="p-1.5 rounded-md hover:bg-slate-800/30 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setDarkCanvas((d) => !d)}
            title={darkCanvas ? '切换施工白图底色' : '切换 CAD 模型空间深色底'}
            className="p-1.5 rounded-md hover:bg-slate-800/30 cursor-pointer"
          >
            {darkCanvas ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* Main Precision SVG CAD Drafting Viewport */}
      <svg
        ref={svgRef}
        className={`w-full h-full ${
          isPanning
            ? 'cursor-grabbing'
            : isSpacePressed
              ? 'cursor-grab'
              : activeTool === 'draw_wall' ||
                  activeTool === 'draw_new_wall' ||
                  activeTool === 'add_mep' ||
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
              stroke={darkCanvas ? 'rgba(148,163,184,0.09)' : 'rgba(15,23,42,0.07)'}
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

      {/* Clean Empty Canvas State when no floorplan has been parsed or drawn */}
      {base.walls.length === 0 && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div
            className={`px-6 py-4 rounded-xl border text-center max-w-sm ${
              darkCanvas
                ? 'bg-slate-900/90 border-slate-700/80 text-slate-300'
                : 'bg-white/95 border-slate-200 text-slate-700'
            }`}
          >
            <div className="text-sm font-semibold">画布暂无户型结构数据</div>
            <p className="text-xs opacity-75 mt-1.5 leading-relaxed">
              请在左侧上传黑白 CAD 原始户型图执行 AI 识别，或直接使用「正交绘墙」绘制基准户型。
            </p>
          </div>
        </div>
      )}

      {/* Interactive Construction Drawing Sheet Switcher in Stage 2 (A-01 ~ A-08) */}
      {!isQuad && designSheet && onSelectDesignSheet && activeProposal && (
        <div className="absolute bottom-14 left-1/2 -translate-x-1/2 z-10 pointer-events-none max-w-[calc(100%-24px)]">
          <div
            className={`pointer-events-auto flex items-center gap-1 p-1 rounded-lg border text-xs overflow-x-auto ${
              darkCanvas
                ? 'bg-slate-900/95 border-slate-700/80 text-slate-300 shadow-lg'
                : 'bg-white/95 border-slate-200 text-slate-600 shadow-sm'
            }`}
          >
            {(
              [
                { id: 'original', label: 'A-01 原始结构', downstream: false, readOnly: true },
                { id: 'demolition', label: 'A-02 墙体拆除', downstream: false, readOnly: false },
                { id: 'construction', label: 'A-03 新建墙体', downstream: false, readOnly: false },
                { id: 'layout', label: 'A-04 平面布置', downstream: false, readOnly: false },
                { id: 'mep', label: 'A-05 水电点位', downstream: true, readOnly: false },
                { id: 'ceiling', label: 'A-06 天花吊顶', downstream: true, readOnly: false },
                { id: 'lighting', label: 'A-07 灯位灯控', downstream: true, readOnly: false },
                { id: 'paving', label: 'A-08 地面铺贴', downstream: true, readOnly: false },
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
                    tab.readOnly
                      ? '只读对照（如需修改承重墙或原始结构，请返回「1 户型校对」）'
                      : clashCnt > 0
                        ? `${tab.label}：发现 ${clashCnt} 处跨专业碰撞`
                        : showStaleDot
                          ? '上游平面已变更，建议同步深化图（已锁定修改将自动保留）'
                          : tab.label
                  }
                  className={`px-2 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1 shrink-0 ${
                    active
                      ? 'bg-blue-600 text-white'
                      : tab.readOnly
                        ? darkCanvas
                          ? 'hover:bg-slate-800 text-slate-400'
                          : 'hover:bg-slate-100 text-slate-500'
                        : darkCanvas
                          ? 'hover:bg-slate-800 text-slate-300'
                          : 'hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  {tab.readOnly && <Lock className="w-3 h-3 opacity-80 shrink-0" />}
                  <span>{tab.label}</span>
                  {clashCnt > 0 ? (
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        active ? 'bg-red-200' : 'bg-red-500'
                      }`}
                    />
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
                  className={`h-4 w-px mx-0.5 shrink-0 ${darkCanvas ? 'bg-slate-700' : 'bg-slate-200'}`}
                />
                <button
                  type="button"
                  onClick={() => onSyncConstructionPlans(true)}
                  title="上游 A-01~A-04 墙体或家具已变更，点击一键同步 A-05~A-08（自动保留已锁定的手动修改）"
                  className={`px-2 py-1.5 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1 border shrink-0 ${
                    darkCanvas
                      ? 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border-amber-500/40'
                      : 'bg-amber-50 text-amber-800 hover:bg-amber-100 border-amber-300'
                  }`}
                >
                  <RefreshCw className="w-3 h-3" />
                  同步更新
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Quiet Bottom-Left View & Coordinate Readout */}
      <div
        className={`absolute bottom-3 left-3 px-3 py-1.5 rounded-md border text-xs font-mono tabular-nums flex items-center gap-2.5 pointer-events-none ${
          darkCanvas
            ? 'bg-slate-900/90 border-slate-700/80 text-slate-300'
            : 'bg-white/95 border-slate-200 text-slate-600'
        }`}
      >
        <span className="font-sans font-medium">{currentViewLabel}</span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>X: {cursorWorld[0]}</span>
        <span aria-hidden="true" className="opacity-35">/</span>
        <span>Y: {cursorWorld[1]} mm</span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>{Math.round(zoom * 100)}%</span>
        <span aria-hidden="true" className="opacity-35">·</span>
        <span>套内 {document.meta.usable_area_m2} m²</span>
      </div>

      {/* Unobtrusive Bottom-Right Contextual Hint & Collapsible Shortcut Cheat-Sheet */}
      <div
        ref={shortcutsRef}
        className="absolute bottom-3 right-3 z-20 flex flex-col items-end gap-2 pointer-events-none"
      >
        {showShortcuts && (
          <div
            className={`pointer-events-auto w-64 rounded-lg border p-3 text-xs shadow-lg ${
              darkCanvas
                ? 'bg-slate-900/95 border-slate-700/80 text-slate-200'
                : 'bg-white/95 border-slate-200 text-slate-700'
            }`}
          >
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-current/10">
              <span className="font-semibold">画布操作与快捷键</span>
              <button
                type="button"
                onClick={() => setShowShortcuts(false)}
                aria-label="关闭快捷键面板"
                className="p-0.5 rounded hover:bg-slate-500/20 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-1.5">
              {(
                [
                  ['拖动画布平移', '空格 + 左键'],
                  ['缩放视图', '鼠标滚轮'],
                  ['家具贴墙吸附', '左键拖拽'],
                  ['顺时针旋转 90°', 'R'],
                  ['方向键微调', '↑↓←→ / Shift'],
                  ['删除选中对象', 'Del'],
                  ['撤销 / 重做', 'Ctrl+Z / Ctrl+Shift+Z'],
                  ['收起/展开左右栏', '[  /  ]'],
                ] as const
              ).map(([label, keys]) => (
                <div key={label} className="flex items-center justify-between gap-2">
                  <span className={darkCanvas ? 'text-slate-400' : 'text-slate-500'}>{label}</span>
                  <kbd
                    className={`px-1.5 py-0.5 rounded border font-mono text-[11px] whitespace-nowrap ${
                      darkCanvas
                        ? 'bg-slate-800 border-slate-700 text-slate-200'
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
                ? '平移中：空格 + 左键拖动'
                : isQuad
                  ? null
                  : activeTool === 'toggle_load'
                    ? '点击墙体切换承重属性 · Esc 退出'
                    : activeTool === 'draw_wall'
                      ? draftWallStart
                        ? '点击终点完成绘墙 · Esc 取消'
                        : '点击起点绘墙 · Esc 退出'
                      : activeTool === 'add_mep'
                        ? '点击放置排污立管 · Esc 退出'
                        : activeTool === 'toggle_demolish'
                          ? '点击非承重墙切换拆改 · Esc 退出'
                          : activeTool === 'draw_new_wall'
                            ? draftWallStart
                              ? '点击终点完成隔墙 · Esc 取消'
                              : '点击起点绘制隔墙 · Esc 退出'
                            : activeTool === 'place_furniture'
                              ? '左键放置 · R 旋转 · Esc 退出'
                              : activeTool === 'add_door'
                                ? `点击非承重墙开${newDoorType === 'sliding_door' ? '推拉门' : '平开门'} · Esc 退出`
                                : activeTool === 'place_mep_point'
                                  ? `点击墙面放置「${MEP_POINT_META[pendingMepKind].label}」· Esc 退出`
                                  : activeTool === 'place_hvac_vent'
                                    ? `点击画布放置「${HVAC_VENT_META[pendingHvacKind].label}」· Esc 退出`
                                    : activeTool === 'place_luminaire'
                                      ? `点击画布放置「${LUMINAIRE_META[pendingLuminaireKind].label}」· Esc 退出`
                                      : null;

            if (!activeHint) return null;
            return (
              <div
                className={`px-2.5 py-1.5 rounded-md border text-xs pointer-events-none transition-colors ${
                  isSpacePressed || isPanning
                    ? darkCanvas
                      ? 'bg-blue-950/90 border-blue-500/60 text-blue-200'
                      : 'bg-blue-50 border-blue-300 text-blue-700'
                    : darkCanvas
                      ? 'bg-slate-900/90 border-slate-700/80 text-slate-300'
                      : 'bg-white/95 border-slate-200 text-slate-600 shadow-xs'
                }`}
              >
                {activeHint}
              </div>
            );
          })()}

          <button
            type="button"
            onClick={() => setShowShortcuts((v) => !v)}
            title="查看画布操作与快捷键"
            aria-label="查看画布操作与快捷键"
            aria-expanded={showShortcuts}
            className={`pointer-events-auto p-1.5 rounded-md border transition-colors cursor-pointer ${
              showShortcuts
                ? 'bg-blue-600 border-blue-600 text-white'
                : darkCanvas
                  ? 'bg-slate-900/90 border-slate-700/80 text-slate-400 hover:text-white hover:bg-slate-800'
                  : 'bg-white/95 border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-100 shadow-xs'
            }`}
          >
            <Keyboard className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
