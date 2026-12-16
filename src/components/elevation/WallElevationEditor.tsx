import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  FlipHorizontal2,
  Layers,
  MoveVertical,
  Ruler,
  Zap,
} from 'lucide-react';
import {
  MEP_POINT_META,
  type BimDocument,
  type CeilingZone,
  type DesignProposal,
  type ProposalMepPoint,
  type SelectedEntity,
} from '../../shared/bimSchema';
import {
  type ElevationWallFace,
  buildWallElevationProjection,
  listElevationWalls,
  wallUVToWorld,
} from '../../lib/elevationProjector';
import type { BimIssue } from '../../lib/rules/types';

export interface WallElevationEditorProps {
  document: BimDocument;
  activeProposal: DesignProposal | null;
  wallId: string | null;
  face: ElevationWallFace;
  wardrobeHeightMm: number;
  issues: BimIssue[];
  selectedEntity: SelectedEntity;
  darkCanvas?: boolean;
  onSelectWall: (wallId: string, face?: ElevationWallFace) => void;
  onSelectEntity: (entity: SelectedEntity) => void;
  onUpdateMepPoint: (index: number, updated: ProposalMepPoint) => void;
  onUpdateCeilingZone: (index: number, updated: CeilingZone) => void;
  onBackTo2d: () => void;
}

const STANDARD_REF_ELEVATIONS: { zMm: number; label: string }[] = [
  { zMm: 300, label: '300 常规插座' },
  { zMm: 500, label: '500 厨卫水电' },
  { zMm: 1200, label: '1200 台面插座' },
  { zMm: 1300, label: '1300 照明开关' },
  { zMm: 2100, label: '2100 门洞顶' },
];

type ElevationDragState =
  | {
      kind: 'mep';
      mepIndex: number;
      point: ProposalMepPoint;
      depthFromWallMm: number;
      u: number;
      z: number;
    }
  | {
      kind: 'ceiling';
      ceilingZoneIndex: number;
      zone: CeilingZone;
      dropMm: number;
      finishZRawMm: number;
    };

export const WallElevationEditor: React.FC<WallElevationEditorProps> = ({
  document,
  activeProposal,
  wallId,
  face,
  wardrobeHeightMm,
  issues,
  selectedEntity,
  darkCanvas = false,
  onSelectWall,
  onSelectEntity,
  onUpdateMepPoint,
  onUpdateCeilingZone,
  onBackTo2d,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragState, setDragState] = useState<ElevationDragState | null>(null);
  const [showRefLines, setShowRefLines] = useState(true);
  const [showFurniture, setShowFurniture] = useState(true);
  // P1-6: Elevation zoom/pan & magnetic snap guide state
  const [elevZoom, setElevZoom] = useState(1);
  const [elevPan, setElevPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const spaceRef = useRef(false);
  const panOriginRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number }>({
    clientX: 0,
    clientY: 0,
    panX: 0,
    panY: 0,
  });
  const [snapGuide, setSnapGuide] = useState<{ zFinished?: number; u?: number } | null>(null);

  const wallOptions = useMemo(
    () => listElevationWalls(document, activeProposal),
    [document, activeProposal]
  );

  // Auto-select first available wall if none is selected
  const effectiveWallId = useMemo(() => {
    if (wallId && wallOptions.some((w) => w.id === wallId)) return wallId;
    return wallOptions[0]?.id ?? null;
  }, [wallId, wallOptions]);

  const projection = useMemo(() => {
    if (!effectiveWallId) return null;
    return buildWallElevationProjection(document, activeProposal, effectiveWallId, face, {
      issues,
      wardrobeHeightMm,
    });
  }, [document, activeProposal, effectiveWallId, face, issues, wardrobeHeightMm]);

  // SVG world-space viewBox margins (mm)
  const padLeft = 680;
  const padRight = 520;
  const padTop = 360;
  const padBottom = 380;

  const wallLen = projection?.wall.lengthMm ?? 4000;
  const slabH = projection?.slabHeightMm ?? 2800;
  const vbWidth = wallLen + padLeft + padRight;
  const vbHeight = slabH + padTop + padBottom;
  const curVbW = vbWidth / elevZoom;
  const curVbH = vbHeight / elevZoom;
  const curVbX = (vbWidth - curVbW) / 2 - elevPan.x;
  const curVbY = (vbHeight - curVbH) / 2 - elevPan.y;

  const elevCamRef = useRef({ zoom: elevZoom, pan: elevPan, vbWidth, vbHeight });
  elevCamRef.current = { zoom: elevZoom, pan: elevPan, vbWidth, vbHeight };

  // Reset zoom/pan when switching wall or face
  useEffect(() => {
    setElevZoom(1);
    setElevPan({ x: 0, y: 0 });
  }, [effectiveWallId, face]);

  // P1-6: Cursor-centered wheel zoom (0.8x ~ 8x) on elevation SVG
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cam = elevCamRef.current;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const w1 = cam.vbWidth / cam.zoom;
      const h1 = cam.vbHeight / cam.zoom;
      const scale1 = Math.min(rect.width / w1, rect.height / h1) || 1;
      const x1 = (cam.vbWidth - w1) / 2 - cam.pan.x;
      const y1 = (cam.vbHeight - h1) / 2 - cam.pan.y;
      const offL1 = rect.left + (rect.width - w1 * scale1) / 2;
      const offT1 = rect.top + (rect.height - h1 * scale1) / 2;
      const sx = x1 + (e.clientX - offL1) / scale1;
      const sy = y1 + (e.clientY - offT1) / scale1;

      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.max(0.8, Math.min(8, Number((cam.zoom * factor).toFixed(4))));
      if (nextZoom === cam.zoom) return;

      const w2 = cam.vbWidth / nextZoom;
      const h2 = cam.vbHeight / nextZoom;
      const scale2 = Math.min(rect.width / w2, rect.height / h2) || 1;
      const offL2 = rect.left + (rect.width - w2 * scale2) / 2;
      const offT2 = rect.top + (rect.height - h2 * scale2) / 2;
      const x2 = sx - (e.clientX - offL2) / scale2;
      const y2 = sy - (e.clientY - offT2) / scale2;

      const nextPan = {
        x: (cam.vbWidth - w2) / 2 - x2,
        y: (cam.vbHeight - h2) / 2 - y2,
      };
      elevCamRef.current.zoom = nextZoom;
      elevCamRef.current.pan = nextPan;
      setElevZoom(nextZoom);
      setElevPan(nextPan);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [projection !== null]);

  // P1-6: Spacebar pan tracking + Elevation arrow-key nudging (↑↓ adjusts elevation_mm, ←→ adjusts u)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
        return;
      }
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        if (!spaceRef.current) {
          spaceRef.current = true;
          setIsSpacePressed(true);
        }
        return;
      }
      if (
        projection &&
        selectedEntity?.kind === 'mep_point' &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        const projItem = projection.mepPoints.find((m) => m.index === selectedEntity.index);
        if (!projItem) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.shiftKey ? 100 : 10;
        const du = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dz = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
        const nextU = Math.max(50, Math.min(projection.wall.lengthMm - 50, Math.round(projItem.u + du)));
        const maxZ = Math.max(300, projection.slabHeightMm - projection.floorFinishZMm - 100);
        const nextZ = Math.max(0, Math.min(maxZ, Math.round(projItem.z + dz)));
        const nextPos = wallUVToWorld(nextU, projItem.depthFromWallMm, projection.wall, projection.face);
        onUpdateMepPoint(projItem.index, {
          ...projItem.point,
          position: nextPos,
          elevation_mm: nextZ,
          source: 'manual',
        });
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        spaceRef.current = false;
        setIsSpacePressed(false);
      }
    };
    const onBlur = () => {
      spaceRef.current = false;
      setIsSpacePressed(false);
      setIsPanning(false);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [projection, selectedEntity, onUpdateMepPoint]);

  // Map raw Z (mm from structural floor, upwards) -> SVG Y (downwards)
  const zToY = useCallback((zRawMm: number) => padTop + (slabH - zRawMm), [slabH]);
  const uToX = useCallback((uMm: number) => padLeft + uMm, []);

  const clientToWallUZ = useCallback(
    (clientX: number, clientY: number): { u: number; zRaw: number } | null => {
      const svg = svgRef.current;
      if (!svg) return null;
      const ctm = svg.getScreenCTM();
      if (!ctm) return null;
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const svgPt = pt.matrixTransform(ctm.inverse());
      return {
        u: svgPt.x - padLeft,
        zRaw: slabH - (svgPt.y - padTop),
      };
    },
    [slabH]
  );

  // Commit drag on pointerup / cancel / blur
  useEffect(() => {
    if (!dragState || !projection) return;

    const onMove = (e: PointerEvent) => {
      const uz = clientToWallUZ(e.clientX, e.clientY);
      if (!uz) return;

      if (dragState.kind === 'mep') {
        const disableSnap = e.metaKey || e.ctrlKey;
        const SNAP_TOL_MM = 35;
        let nextU = Math.max(
          50,
          Math.min(projection.wall.lengthMm - 50, Math.round(uz.u / 10) * 10)
        );
        const rawZ = uz.zRaw - projection.floorFinishZMm;
        const maxZ = Math.max(300, projection.slabHeightMm - projection.floorFinishZMm - 100);
        let nextZ = Math.max(0, Math.min(maxZ, Math.round(rawZ / 10) * 10));
        let guideZ: number | undefined;
        let guideU: number | undefined;

        if (!disableSnap) {
          // 1. Magnetic snap to standard elevation reference lines (300/500/1200/1300/2100mm)
          let bestDz = SNAP_TOL_MM + 1;
          for (const ref of STANDARD_REF_ELEVATIONS) {
            const d = Math.abs(rawZ - ref.zMm);
            if (d < bestDz) {
              bestDz = d;
              nextZ = ref.zMm;
              guideZ = ref.zMm;
            }
          }
          // 2. Magnetic snap to sibling MEP points on the same wall (U or Z alignment)
          let bestDu = SNAP_TOL_MM + 1;
          for (const sib of projection.mepPoints) {
            if (sib.index === dragState.mepIndex) continue;
            const dZ = Math.abs(rawZ - sib.z);
            if (dZ < bestDz) {
              bestDz = dZ;
              nextZ = sib.z;
              guideZ = sib.z;
            }
            const dU = Math.abs(uz.u - sib.u);
            if (dU < bestDu) {
              bestDu = dU;
              nextU = Math.round(sib.u);
              guideU = nextU;
            }
          }
        }
        setSnapGuide(guideZ !== undefined || guideU !== undefined ? { zFinished: guideZ, u: guideU } : null);
        setDragState((prev) =>
          prev && prev.kind === 'mep' ? { ...prev, u: nextU, z: nextZ } : prev
        );
      } else if (dragState.kind === 'ceiling') {
        const minRawZ = projection.floorFinishZMm + 2000;
        const maxRawZ = projection.slabHeightMm;
        const clampedRawZ = Math.max(minRawZ, Math.min(maxRawZ, Math.round(uz.zRaw / 20) * 20));
        const dropMm = Math.max(0, Math.round(projection.slabHeightMm - clampedRawZ));
        setDragState((prev) =>
          prev && prev.kind === 'ceiling'
            ? { ...prev, dropMm, finishZRawMm: projection.slabHeightMm - dropMm }
            : prev
        );
      }
    };

    const commitAndClear = () => {
      if (dragState.kind === 'mep') {
        const nextPos = wallUVToWorld(
          dragState.u,
          dragState.depthFromWallMm,
          projection.wall,
          projection.face
        );
        onUpdateMepPoint(dragState.mepIndex, {
          ...dragState.point,
          position: nextPos,
          elevation_mm: dragState.z,
          source: 'manual',
        });
      } else if (dragState.kind === 'ceiling') {
        const netFinishMm = Math.max(
          1800,
          Math.round(projection.slabHeightMm - projection.floorFinishZMm - dragState.dropMm)
        );
        onUpdateCeilingZone(dragState.ceilingZoneIndex, {
          ...dragState.zone,
          drop_mm: dragState.dropMm,
          finish_elevation_mm: netFinishMm,
          source: 'manual',
        });
      }
      setSnapGuide(null);
      setDragState(null);
    };

    const cancelDrag = () => {
      setSnapGuide(null);
      setDragState(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelDrag();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', commitAndClear);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('blur', cancelDrag);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', commitAndClear);
      window.removeEventListener('pointercancel', cancelDrag);
      window.removeEventListener('blur', cancelDrag);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [dragState, projection, clientToWallUZ, onUpdateMepPoint, onUpdateCeilingZone]);

  if (!projection) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center"
        style={{
          backgroundColor: 'var(--surface-paper)',
          color: 'var(--ink-secondary)',
        }}
      >
        <Ruler className="w-8 h-8 opacity-40" />
        <div className="space-y-1">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
            暂无可展开的墙面立面
          </p>
          <p className="text-xs opacity-80">
            请先在 2D 平面导入户型图或绘制墙体，再展开墙面立面调整插座标高与吊顶下挂线
          </p>
        </div>
        <button
          type="button"
          onClick={onBackTo2d}
          className="h-8 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          返回 2D 平面
        </button>
      </div>
    );
  }

  const activeCeilingRawZ =
    dragState?.kind === 'ceiling'
      ? dragState.finishZRawMm
      : projection.ceilingFinishZRawMm;
  const activeCeilingDropMm =
    dragState?.kind === 'ceiling' ? dragState.dropMm : projection.ceilingDropMm;
  const activeCeilingNetMm =
    activeCeilingRawZ !== null
      ? Math.round(activeCeilingRawZ - projection.floorFinishZMm)
      : Math.round(projection.slabHeightMm - projection.floorFinishZMm);

  const inkPrimary = darkCanvas ? '#E2E8F0' : '#0F172A';
  const inkSecondary = darkCanvas ? '#94A3B8' : '#475569';
  const wallFill = darkCanvas ? '#1B1E23' : '#FFFFFF';
  const wallStroke = darkCanvas ? '#64748B' : '#334155';
  const gridLine = darkCanvas ? '#272B33' : '#E2E8F0';
  const paperBg = darkCanvas ? '#121210' : '#F7F5F0';

  return (
    <div
      className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden"
      style={{ backgroundColor: paperBg, color: 'var(--ink-primary)' }}
    >
      {/* Operate-mode Elevation Control Bar */}
      <div
        className="h-10 shrink-0 px-3 border-b flex items-center justify-between gap-3 text-xs"
        style={{
          backgroundColor: 'var(--surface-card)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBackTo2d}
            className="h-7 px-2 rounded border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            返回 2D
          </button>

          <select
            aria-label="选择立面墙体"
            value={effectiveWallId || ''}
            onChange={(e) => onSelectWall(e.target.value, face)}
            className="h-7 px-2 rounded border text-[11px] font-mono max-w-[240px] cursor-pointer"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-paper)',
              color: 'var(--ink-primary)',
            }}
          >
            {wallOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          <div
            className="inline-flex items-center p-0.5 rounded border"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--surface-paper)',
            }}
          >
            <button
              type="button"
              onClick={() => onSelectWall(projection.wall.id, 'front')}
              className="h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: face === 'front' ? 'var(--surface-card)' : 'transparent',
                color: face === 'front' ? 'var(--card-blue)' : 'var(--ink-secondary)',
              }}
            >
              正面{face === 'front' && projection.room ? ` · ${projection.room.label}` : ''}
            </button>
            <button
              type="button"
              onClick={() => onSelectWall(projection.wall.id, 'back')}
              className="h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: face === 'back' ? 'var(--surface-card)' : 'transparent',
                color: face === 'back' ? 'var(--card-blue)' : 'var(--ink-secondary)',
              }}
            >
              <FlipHorizontal2 className="w-3 h-3" />
              背面{face === 'back' && projection.room ? ` · ${projection.room.label}` : ''}
            </button>
          </div>
        </div>

        {/* Right: Finish Offset Readout & Layer Toggles */}
        <div className="flex items-center gap-2 shrink-0 text-[11px]">
          <span
            className="hidden lg:inline-flex items-center gap-2 font-mono tabular-nums"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <span>长 {Math.round(projection.wall.lengthMm)}mm</span>
            <span>·</span>
            <span>地坪 +{projection.floorFinishZMm}mm</span>
            <span>·</span>
            <span>墙完成面 {projection.wallFinishThicknessMm}mm</span>
            <span>·</span>
            <span>水电 {projection.mepPoints.length} 点</span>
          </span>

          <button
            type="button"
            onClick={() => {
              setElevZoom(1);
              setElevPan({ x: 0, y: 0 });
            }}
            title="重置立面缩放 (100%)"
            className="h-6 px-1.5 rounded border text-[10px] font-mono tabular-nums cursor-pointer transition-colors"
            style={{
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)',
            }}
          >
            {Math.round(elevZoom * 100)}%
          </button>

          <button
            type="button"
            onClick={() => setShowRefLines((v) => !v)}
            className={`h-6 px-2 rounded border text-[11px] cursor-pointer transition-colors ${
              showRefLines ? 'border-blue-500 text-blue-600 bg-blue-50/60' : ''
            }`}
            style={
              showRefLines
                ? undefined
                : {
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)',
                  }
            }
          >
            标高参考线
          </button>

          <button
            type="button"
            onClick={() => setShowFurniture((v) => !v)}
            className={`h-6 px-2 rounded border text-[11px] cursor-pointer transition-colors ${
              showFurniture ? 'border-blue-500 text-blue-600 bg-blue-50/60' : ''
            }`}
            style={
              showFurniture
                ? undefined
                : {
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)',
                  }
            }
          >
            贴墙家具
          </button>
        </div>
      </div>

      {/* Main SVG Elevation Drafting Canvas */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden select-none">
        <svg
          ref={svgRef}
          viewBox={`${curVbX} ${curVbY} ${curVbW} ${curVbH}`}
          className={`w-full h-full max-w-full max-h-full ${
            isPanning ? 'cursor-grabbing' : isSpacePressed ? 'cursor-grab' : 'cursor-default'
          }`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDownCapture={(e) => {
            if ((spaceRef.current && e.button === 0) || e.button === 1) {
              e.stopPropagation();
              e.preventDefault();
              setIsPanning(true);
              panOriginRef.current = {
                clientX: e.clientX,
                clientY: e.clientY,
                panX: elevPan.x,
                panY: elevPan.y,
              };
            }
          }}
          onPointerMove={(e) => {
            if (!isPanning || !svgRef.current) return;
            const rect = svgRef.current.getBoundingClientRect();
            const scale = Math.min(rect.width / curVbW, rect.height / curVbH) || 1;
            setElevPan({
              x: panOriginRef.current.panX + (e.clientX - panOriginRef.current.clientX) / scale,
              y: panOriginRef.current.panY + (e.clientY - panOriginRef.current.clientY) / scale,
            });
          }}
          onPointerUp={() => setIsPanning(false)}
          onPointerLeave={() => setIsPanning(false)}
        >
          <defs>
            <pattern
              id="elev-finish-hatch"
              width="60"
              height="60"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="60" stroke="#0D9488" strokeWidth="6" opacity="0.28" />
            </pattern>
            <pattern
              id="elev-beam-hatch"
              width="70"
              height="70"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(-45)"
            >
              <line x1="0" y1="0" x2="0" y2="70" stroke="#9333EA" strokeWidth="8" opacity="0.25" />
            </pattern>
          </defs>

          {/* P1-6: Active Magnetic Snap Guide Lines during MEP drag */}
          {snapGuide && (
            <g pointerEvents="none">
              {snapGuide.zFinished !== undefined && (
                <line
                  x1={uToX(-120)}
                  y1={zToY(projection.floorFinishZMm + snapGuide.zFinished)}
                  x2={uToX(wallLen + 120)}
                  y2={zToY(projection.floorFinishZMm + snapGuide.zFinished)}
                  stroke="#0EA5E9"
                  strokeWidth={10}
                  strokeDasharray="60 35"
                />
              )}
              {snapGuide.u !== undefined && (
                <line
                  x1={uToX(snapGuide.u)}
                  y1={zToY(0)}
                  x2={uToX(snapGuide.u)}
                  y2={zToY(slabH)}
                  stroke="#0EA5E9"
                  strokeWidth={10}
                  strokeDasharray="60 35"
                />
              )}
            </g>
          )}

          {/* 1. Wall Base Elevation Rectangle (0 .. wallLen, 0 .. slabH) */}
          <rect
            x={uToX(0)}
            y={zToY(slabH)}
            width={wallLen}
            height={slabH}
            fill={wallFill}
            stroke={wallStroke}
            strokeWidth={14}
          />

          {/* 2. Side Wall Finish-Offset Reference Bands */}
          {projection.wallFinishThicknessMm > 0 && (
            <g pointerEvents="none">
              <rect
                x={uToX(0)}
                y={zToY(slabH)}
                width={projection.wallFinishThicknessMm}
                height={slabH}
                fill="url(#elev-finish-hatch)"
              />
              <rect
                x={uToX(wallLen - projection.wallFinishThicknessMm)}
                y={zToY(slabH)}
                width={projection.wallFinishThicknessMm}
                height={slabH}
                fill="url(#elev-finish-hatch)"
              />
            </g>
          )}

          {/* 3. Floor Finish Build-Up Band (0 .. +floorFinishZMm) */}
          <rect
            x={uToX(0)}
            y={zToY(projection.floorFinishZMm)}
            width={wallLen}
            height={projection.floorFinishZMm}
            fill="rgba(13, 148, 136, 0.16)"
            stroke="#0D9488"
            strokeWidth={6}
            pointerEvents="none"
          />

          {/* 4. Standard Ergonomic Reference Lines */}
          {showRefLines && (
            <g pointerEvents="none">
              {STANDARD_REF_ELEVATIONS.map((ref) => {
                const rawZ = projection.floorFinishZMm + ref.zMm;
                if (rawZ >= slabH - 80) return null;
                const y = zToY(rawZ);
                return (
                  <g key={ref.zMm}>
                    <line
                      x1={uToX(0) - 60}
                      y1={y}
                      x2={uToX(wallLen) + 40}
                      y2={y}
                      stroke={gridLine}
                      strokeWidth={6}
                      strokeDasharray="36 28"
                    />
                    <text
                      x={uToX(0) - 85}
                      y={y + 22}
                      textAnchor="end"
                      fill={inkSecondary}
                      fontSize={64}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {ref.label}
                    </text>
                  </g>
                );
              })}
            </g>
          )}

          {/* 5. Left Elevation Ruler Axis (Raw 0, Finished Floor, Slab Top) */}
          <g pointerEvents="none">
            <line
              x1={uToX(0) - 540}
              y1={zToY(0)}
              x2={uToX(0) - 540}
              y2={zToY(slabH)}
              stroke={inkSecondary}
              strokeWidth={8}
            />
            <text
              x={uToX(0) - 85}
              y={zToY(slabH) + 24}
              textAnchor="end"
              fill={inkPrimary}
              fontSize={72}
              fontWeight={600}
              fontFamily="JetBrains Mono, monospace"
            >
              {`板底 ${slabH}`}
            </text>
            <text
              x={uToX(0) - 85}
              y={zToY(projection.floorFinishZMm) - 14}
              textAnchor="end"
              fill="#0D9488"
              fontSize={66}
              fontWeight={600}
              fontFamily="JetBrains Mono, monospace"
            >
              {`完工地坪 +${projection.floorFinishZMm}`}
            </text>
            <text
              x={uToX(0) - 85}
              y={zToY(0) + 54}
              textAnchor="end"
              fill={inkSecondary}
              fontSize={62}
              fontFamily="JetBrains Mono, monospace"
            >
              毛坯 ±0.00
            </text>
          </g>

          {/* 6. Structural Beams (Reference Background) */}
          {projection.beams.map((b) => {
            const bx = uToX(b.uStart);
            const bw = Math.max(40, b.uEnd - b.uStart);
            const by = zToY(b.zTop);
            const bh = Math.max(40, b.zTop - b.zBottom);
            return (
              <g key={b.id} pointerEvents="none">
                <rect
                  x={bx}
                  y={by}
                  width={bw}
                  height={bh}
                  fill="url(#elev-beam-hatch)"
                  stroke="#9333EA"
                  strokeWidth={10}
                />
                <text
                  x={bx + bw / 2}
                  y={by + bh / 2 + 24}
                  textAnchor="middle"
                  fill="#9333EA"
                  fontSize={68}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {`梁 ${b.id} (LG${b.heightLg})`}
                </text>
              </g>
            );
          })}

          {/* 7. Wall Openings (Doors & Windows Reference Background) */}
          {projection.openings.map((op) => {
            const ox = uToX(op.uStart);
            const ow = Math.max(60, op.uEnd - op.uStart);
            const oy = zToY(op.zTop);
            const oh = Math.max(60, op.zTop - op.zBottom);
            const isWindow = op.type === 'window' || op.type === 'bay_window';
            return (
              <g key={op.id} pointerEvents="none">
                <rect
                  x={ox}
                  y={oy}
                  width={ow}
                  height={oh}
                  fill={isWindow ? 'rgba(56, 189, 248, 0.14)' : 'rgba(148, 163, 184, 0.16)'}
                  stroke={isWindow ? '#0284C7' : '#64748B'}
                  strokeWidth={10}
                />
                {isWindow && (
                  <line
                    x1={ox + ow / 2}
                    y1={oy}
                    x2={ox + ow / 2}
                    y2={oy + oh}
                    stroke="#0284C7"
                    strokeWidth={6}
                    opacity={0.7}
                  />
                )}
                <text
                  x={ox + ow / 2}
                  y={oy + oh / 2}
                  textAnchor="middle"
                  fill={isWindow ? '#0284C7' : inkSecondary}
                  fontSize={72}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {`${op.id} ${op.width}×${op.height}`}
                </text>
                {op.sillHeight > 0 && (
                  <text
                    x={ox + ow / 2}
                    y={oy + oh + 68}
                    textAnchor="middle"
                    fill={inkSecondary}
                    fontSize={56}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {`窗台 +${op.sillHeight}`}
                  </text>
                )}
              </g>
            );
          })}

          {/* 8. Wall-Adjacent Furniture Silhouettes (Reference Background) */}
          {showFurniture &&
            projection.furniture.map((fb) => {
              const fx = uToX(fb.uStart);
              const fw = Math.max(80, fb.uEnd - fb.uStart);
              const fRawTop = projection.floorFinishZMm + fb.zTop;
              const fRawBot = projection.floorFinishZMm + fb.zBottom;
              const fy = zToY(fRawTop);
              const fh = Math.max(60, fRawTop - fRawBot);
              return (
                <g key={`furn_${fb.index}`} pointerEvents="none">
                  <rect
                    x={fx}
                    y={fy}
                    width={fw}
                    height={fh}
                    fill={darkCanvas ? 'rgba(148, 163, 184, 0.10)' : 'rgba(100, 116, 139, 0.10)'}
                    stroke={darkCanvas ? '#64748B' : '#94A3B8'}
                    strokeWidth={8}
                    strokeDasharray="28 18"
                  />
                  <text
                    x={fx + fw / 2}
                    y={fy + 78}
                    textAnchor="middle"
                    fill={inkSecondary}
                    fontSize={62}
                    fontFamily="Plus Jakarta Sans, Noto Sans SC, sans-serif"
                  >
                    {`${fb.label} (H${Math.round(fb.zTop)})`}
                  </text>
                </g>
              );
            })}

          {/* 9. Interactive Ceiling Drop Line (Editable Z-Axis in v1) */}
          {activeCeilingRawZ !== null && (
            <g>
              {/* Shaded drop ceiling cavity above the drop line */}
              <rect
                x={uToX(0)}
                y={zToY(slabH)}
                width={wallLen}
                height={Math.max(0, slabH - activeCeilingRawZ)}
                fill="rgba(59, 130, 246, 0.08)"
                pointerEvents="none"
              />
              <line
                x1={uToX(0) - 40}
                y1={zToY(activeCeilingRawZ)}
                x2={uToX(wallLen) + 60}
                y2={zToY(activeCeilingRawZ)}
                stroke="#2563EB"
                strokeWidth={dragState?.kind === 'ceiling' ? 16 : 12}
                strokeDasharray="60 30"
              />
              {/* Draggable Handle Pill for Ceiling Zone */}
              {projection.ceilingZone && projection.ceilingZoneIndex !== null ? (
                <g
                  transform={`translate(${uToX(wallLen / 2)}, ${zToY(activeCeilingRawZ)})`}
                  className="cursor-ns-resize"
                  onPointerDown={(e) => {
                    if (e.button !== 0 || !projection.ceilingZone || projection.ceilingZoneIndex === null) {
                      return;
                    }
                    e.stopPropagation();
                    onSelectEntity({ kind: 'ceiling_zone', index: projection.ceilingZoneIndex });
                    setDragState({
                      kind: 'ceiling',
                      ceilingZoneIndex: projection.ceilingZoneIndex,
                      zone: projection.ceilingZone,
                      dropMm: activeCeilingDropMm,
                      finishZRawMm: activeCeilingRawZ,
                    });
                  }}
                >
                  <rect
                    x={-540}
                    y={-56}
                    width={1080}
                    height={112}
                    rx={56}
                    fill="#2563EB"
                    stroke="#FFFFFF"
                    strokeWidth={10}
                  />
                  <text
                    x={0}
                    y={24}
                    textAnchor="middle"
                    fill="#FFFFFF"
                    fontSize={64}
                    fontWeight={600}
                    fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                  >
                    {`↕ 吊顶下挂 ${activeCeilingDropMm}mm · 净高 ${activeCeilingNetMm}mm`}
                  </text>
                </g>
              ) : (
                <text
                  x={uToX(wallLen) + 80}
                  y={zToY(activeCeilingRawZ) + 22}
                  fill="#2563EB"
                  fontSize={62}
                  fontWeight={600}
                  fontFamily="JetBrains Mono, monospace"
                >
                  {`参考吊顶 -${activeCeilingDropMm}`}
                </text>
              )}
            </g>
          )}

          {/* 10. Audit Issue Highlights on this Wall */}
          {projection.issues.map((item) => {
            const ix = uToX(item.u);
            const iy = zToY(projection.floorFinishZMm + item.z);
            const isRed = item.issue.severity === 'red';
            const col = isRed ? '#E11D48' : '#D97706';
            return (
              <g key={item.issue.id} pointerEvents="none">
                <circle
                  cx={ix}
                  cy={iy}
                  r={135}
                  fill={isRed ? 'rgba(225, 29, 72, 0.14)' : 'rgba(217, 119, 6, 0.14)'}
                  stroke={col}
                  strokeWidth={14}
                  strokeDasharray="36 22"
                />
                <text
                  x={ix}
                  y={iy - 155}
                  textAnchor="middle"
                  fill={col}
                  fontSize={62}
                  fontWeight={700}
                  fontFamily="Plus Jakarta Sans, Noto Sans SC, sans-serif"
                >
                  {`${isRed ? '红灯' : '黄灯'} · ${item.issue.title}`}
                </text>
              </g>
            );
          })}

          {/* 11. Interactive MEP Points (Editable U & Z in v1) */}
          {projection.mepPoints.map((mp) => {
            const isDraggingThis =
              dragState?.kind === 'mep' && dragState.mepIndex === mp.index;
            const curU = isDraggingThis ? dragState.u : mp.u;
            const curZ = isDraggingThis ? dragState.z : mp.z;
            const cx = uToX(curU);
            const cy = zToY(projection.floorFinishZMm + curZ);
            const isSelected =
              selectedEntity?.kind === 'mep_point' && selectedEntity.index === mp.index;
            const meta = MEP_POINT_META[mp.point.kind];
            const isPlumbing = mp.point.system === 'plumbing';
            const color = isPlumbing
              ? '#0284C7'
              : mp.point.kind === 'switch_panel'
                ? '#059669'
                : '#D97706';

            return (
              <g key={`${mp.point.id}_${mp.index}`}>
                {/* Live dimension guides while dragging */}
                {isDraggingThis && (
                  <g pointerEvents="none">
                    {/* Horizontal distance from left wall edge */}
                    <line
                      x1={uToX(0)}
                      y1={cy}
                      x2={cx}
                      y2={cy}
                      stroke="#2563EB"
                      strokeWidth={8}
                      strokeDasharray="24 18"
                    />
                    <text
                      x={(uToX(0) + cx) / 2}
                      y={cy - 28}
                      textAnchor="middle"
                      fill="#2563EB"
                      fontSize={64}
                      fontWeight={700}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {`距左墙 ${Math.round(curU)}mm`}
                    </text>
                    {/* Vertical distance from finished floor */}
                    <line
                      x1={cx}
                      y1={cy}
                      x2={cx}
                      y2={zToY(projection.floorFinishZMm)}
                      stroke="#2563EB"
                      strokeWidth={8}
                      strokeDasharray="24 18"
                    />
                    <text
                      x={cx + 32}
                      y={(cy + zToY(projection.floorFinishZMm)) / 2}
                      fill="#2563EB"
                      fontSize={64}
                      fontWeight={700}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {`H+${Math.round(curZ)}mm`}
                    </text>
                  </g>
                )}

                <g
                  transform={`translate(${cx}, ${cy})`}
                  className="cursor-move"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    onSelectEntity({ kind: 'mep_point', index: mp.index });
                    setDragState({
                      kind: 'mep',
                      mepIndex: mp.index,
                      point: mp.point,
                      depthFromWallMm: mp.depthFromWallMm,
                      u: mp.u,
                      z: mp.z,
                    });
                  }}
                >
                  {/* Generous hit target */}
                  <circle r={120} fill="transparent" />
                  {(isSelected || isDraggingThis) && (
                    <circle
                      r={98}
                      fill="rgba(37, 99, 235, 0.14)"
                      stroke="#2563EB"
                      strokeWidth={12}
                    />
                  )}
                  <rect
                    x={-64}
                    y={-64}
                    width={128}
                    height={128}
                    rx={20}
                    fill={wallFill}
                    stroke={color}
                    strokeWidth={14}
                  />
                  <text
                    x={0}
                    y={20}
                    textAnchor="middle"
                    fill={color}
                    fontSize={52}
                    fontWeight={700}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {meta?.shortCode || 'MEP'}
                  </text>
                  <text
                    x={0}
                    y={112}
                    textAnchor="middle"
                    fill={inkPrimary}
                    fontSize={54}
                    fontWeight={600}
                    fontFamily="JetBrains Mono, Noto Sans SC, monospace"
                  >
                    {`${mp.point.label} H+${Math.round(curZ)}`}
                  </text>
                </g>
              </g>
            );
          })}

          {/* 12. Bottom Wall Length Dimension Chain */}
          <g pointerEvents="none">
            <line
              x1={uToX(0)}
              y1={zToY(0) + 180}
              x2={uToX(wallLen)}
              y2={zToY(0) + 180}
              stroke={inkSecondary}
              strokeWidth={8}
            />
            <line
              x1={uToX(0)}
              y1={zToY(0) + 120}
              x2={uToX(0)}
              y2={zToY(0) + 240}
              stroke={inkSecondary}
              strokeWidth={8}
            />
            <line
              x1={uToX(wallLen)}
              y1={zToY(0) + 120}
              x2={uToX(wallLen)}
              y2={zToY(0) + 240}
              stroke={inkSecondary}
              strokeWidth={8}
            />
            <text
              x={uToX(wallLen / 2)}
              y={zToY(0) + 280}
              textAnchor="middle"
              fill={inkPrimary}
              fontSize={80}
              fontWeight={700}
              fontFamily="JetBrains Mono, monospace"
            >
              {`墙面总长 ${Math.round(wallLen)} mm`}
            </text>
          </g>
        </svg>

        {/* Bottom-left minimal Operate guidance bar */}
        <div
          className="absolute bottom-3 left-3 px-2.5 py-1.5 rounded-md border text-[11px] flex items-center gap-3 shadow-xs"
          style={{
            backgroundColor: 'var(--surface-card)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span className="inline-flex items-center gap-1">
            <Zap className="w-3 h-3 text-amber-600" />
            拖拽插座/开关调整水平与离地高度（50mm 吸附）
          </span>
          <span aria-hidden="true" className="opacity-40">|</span>
          <span className="inline-flex items-center gap-1">
            <MoveVertical className="w-3 h-3 text-blue-600" />
            拖拽吊顶线调整下挂高度（20mm 吸附）
          </span>
          {projection.issues.length > 0 && (
            <>
              <span aria-hidden="true" className="opacity-40">|</span>
              <span className="inline-flex items-center gap-1 text-rose-600 font-medium">
                <AlertTriangle className="w-3 h-3" />
                本墙关联 {projection.issues.length} 处冲突
              </span>
            </>
          )}
          {!projection.ceilingZone && (
            <>
              <span aria-hidden="true" className="opacity-40">|</span>
              <span className="inline-flex items-center gap-1 opacity-75">
                <Layers className="w-3 h-3" />
                生成吊顶方案后可拖拽吊顶线
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default WallElevationEditor;
