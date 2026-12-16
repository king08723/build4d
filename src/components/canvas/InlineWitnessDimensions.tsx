import React, { useEffect, useMemo, useState } from 'react';
import {
  type BaseStructure,
  type DesignProposal,
  type Opening,
  type Point2D,
  type SelectedEntity,
  wallLengthMm,
} from '../../shared/bimSchema';

export type DimensionAnchorMode = 'start' | 'center' | 'end';

export interface WitnessDimensionItem {
  id: string;
  kind: 'wall_len' | 'opening_left' | 'opening_width' | 'opening_right' | 'furn_clear_x' | 'furn_clear_y';
  label: string;
  valueMm: number;
  minMm: number;
  maxMm: number;
  lineStart: Point2D;
  lineEnd: Point2D;
  pillPos: Point2D;
  supportsAnchor: boolean;
  /** Extra metadata for committing */
  wallId?: string;
  opening?: Opening;
  wallLenMm?: number;
  furnIndex?: number;
  furnAxisSign?: 1 | -1;
  furnWallFace?: number;
  furnHalfExtent?: number;
}

export interface InlineWitnessDimensionsSvgProps {
  items: WitnessDimensionItem[];
  mmPerPx: number;
  darkCanvas: boolean;
  activeItemId: string | null;
  anchorMode: DimensionAnchorMode;
  onSelectItem: (item: WitnessDimensionItem, e: React.MouseEvent) => void;
}

/**
 * SVG witness dimension lines + clickable pill labels rendered directly on the 2D CAD canvas (Spec 2).
 */
export const InlineWitnessDimensionsSvg: React.FC<InlineWitnessDimensionsSvgProps> = ({
  items,
  mmPerPx,
  darkCanvas,
  activeItemId,
  anchorMode,
  onSelectItem,
}) => {
  if (items.length === 0) return null;
  const uiScale = Math.max(4, Math.min(28, mmPerPx));

  return (
    <g>
      {items.map((item) => {
        const isActive = activeItemId === item.id;
        const text = `${Math.round(item.valueMm)}`;
        const pillW = Math.max(44, text.length * 7.8 + 16) * uiScale;
        const pillH = 20 * uiScale;
        const lineCol = isActive ? '#2563EB' : darkCanvas ? '#38BDF8' : '#0284C7';

        return (
          <g key={item.id}>
            <line
              x1={item.lineStart[0]}
              y1={item.lineStart[1]}
              x2={item.lineEnd[0]}
              y2={item.lineEnd[1]}
              stroke={lineCol}
              strokeWidth={1.3 * uiScale}
              strokeDasharray={`${5 * uiScale} ${3.5 * uiScale}`}
              pointerEvents="none"
            />
            <circle
              cx={item.lineStart[0]}
              cy={item.lineStart[1]}
              r={isActive && item.supportsAnchor && anchorMode === 'start' ? 5.5 * uiScale : 3 * uiScale}
              fill={isActive && item.supportsAnchor && anchorMode === 'start' ? '#10B981' : lineCol}
              pointerEvents="none"
            />
            <circle
              cx={item.lineEnd[0]}
              cy={item.lineEnd[1]}
              r={isActive && item.supportsAnchor && anchorMode === 'end' ? 5.5 * uiScale : 3 * uiScale}
              fill={isActive && item.supportsAnchor && anchorMode === 'end' ? '#10B981' : lineCol}
              pointerEvents="none"
            />
            <g
              transform={`translate(${item.pillPos[0]}, ${item.pillPos[1]})`}
              className="cursor-pointer"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectItem(item, e);
              }}
            >
              <rect
                x={-pillW / 2}
                y={-pillH / 2}
                width={pillW}
                height={pillH}
                rx={5 * uiScale}
                fill={isActive ? '#2563EB' : darkCanvas ? '#0F172A' : '#FFFFFF'}
                stroke={lineCol}
                strokeWidth={1.6 * uiScale}
              />
              <text
                x={0}
                y={3.8 * uiScale}
                textAnchor="middle"
                fill={isActive ? '#FFFFFF' : darkCanvas ? '#E0F2FE' : '#0369A1'}
                fontSize={10.5 * uiScale}
                fontWeight={600}
                fontFamily="JetBrains Mono, monospace"
              >
                {text}
              </text>
            </g>
          </g>
        );
      })}
    </g>
  );
};

export interface InlineWitnessPopoverProps {
  item: WitnessDimensionItem;
  screenPos: { x: number; y: number };
  anchorMode: DimensionAnchorMode;
  onChangeAnchor: (mode: DimensionAnchorMode) => void;
  darkCanvas: boolean;
  onCommit: (
    item: WitnessDimensionItem,
    targetMm: number,
    anchor: DimensionAnchorMode,
    forceSingleWall?: boolean
  ) => { ok: boolean; reason?: string };
  onClose: () => void;
}

/**
 * Floating inline dimension editor popover right next to the clicked dimension pill (Spec 2).
 */
export const InlineWitnessPopover: React.FC<InlineWitnessPopoverProps> = ({
  item,
  screenPos,
  anchorMode,
  onChangeAnchor,
  darkCanvas,
  onCommit,
  onClose,
}) => {
  const [text, setText] = useState(() => String(Math.round(item.valueMm)));
  const [errorReason, setErrorReason] = useState<string | null>(null);

  useEffect(() => {
    setText(String(Math.round(item.valueMm)));
    setErrorReason(null);
  }, [item.id, item.valueMm]);

  const submit = (forceSingleWall = false) => {
    const val = Number(text.trim());
    if (!Number.isFinite(val) || val < item.minMm || val > item.maxMm) {
      setErrorReason(`范围 ${item.minMm} ~ ${item.maxMm} mm`);
      return;
    }
    const res = onCommit(item, Math.round(val), anchorMode, forceSingleWall);
    if (res.ok) {
      onClose();
    } else {
      setErrorReason(res.reason || '联动解算受阻');
    }
  };

  return (
    <div
      style={{ left: screenPos.x, top: screenPos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      className={`absolute z-30 -translate-x-1/2 -translate-y-full -mt-2 rounded-lg border p-2 shadow-xl backdrop-blur-md text-xs ${
        darkCanvas
          ? 'bg-[#181B20]/96 border-white/15 text-slate-100'
          : 'bg-white/98 border-slate-200 text-slate-800'
      }`}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-[10px] font-medium opacity-70 whitespace-nowrap">{item.label}</span>
        <input
          type="number"
          min={item.minMm}
          max={item.maxMm}
          step={10}
          autoFocus
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setText(e.target.value);
            setErrorReason(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit(false);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          className={`w-20 h-6 px-1.5 rounded border text-xs font-mono tabular-nums focus:outline-none focus:border-blue-500 ${
            darkCanvas
              ? 'bg-white/10 border-white/20 text-white'
              : 'bg-slate-50 border-slate-300 text-slate-900'
          }`}
        />
        <span className="text-[10px] font-mono opacity-65">mm</span>
        <button
          type="button"
          onClick={() => submit(false)}
          className="h-6 px-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-medium cursor-pointer"
        >
          确定
        </button>
      </div>

      {item.supportsAnchor && (
        <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px]">
          <span className="opacity-65">锚定方向</span>
          <div className="inline-flex rounded border border-current/15 p-0.5 gap-0.5">
            {(
              [
                { id: 'start', label: '|→ 锁起点' },
                { id: 'center', label: '←|→ 居中' },
                { id: 'end', label: '←| 锁终点' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeAnchor(opt.id)}
                className={`px-1.5 py-0.5 rounded font-medium cursor-pointer transition-colors ${
                  anchorMode === opt.id
                    ? 'bg-emerald-600 text-white'
                    : darkCanvas
                      ? 'text-slate-300 hover:bg-white/10'
                      : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {errorReason && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-amber-600">
          <span className="truncate max-w-[180px]">{errorReason}</span>
          {item.kind === 'wall_len' && (
            <button
              type="button"
              onClick={() => submit(true)}
              className="px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-700 font-medium whitespace-nowrap cursor-pointer"
            >
              仅改单墙
            </button>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * Compute clickable on-canvas witness dimensions for the currently selected Wall, Opening, or Furniture.
 */
export function useWitnessDimensions(params: {
  selectedEntity: SelectedEntity;
  base: BaseStructure;
  activeProposal: DesignProposal | null;
  activeSolidWalls: { start: Point2D; end: Point2D; thickness: number }[];
  isBaselineLocked: boolean;
  isReadOnlyDesignOriginal: boolean;
  isQuad: boolean;
  mmPerPx: number;
}): WitnessDimensionItem[] {
  const {
    selectedEntity,
    base,
    activeProposal,
    activeSolidWalls,
    isBaselineLocked,
    isReadOnlyDesignOriginal,
    isQuad,
    mmPerPx,
  } = params;

  return useMemo(() => {
    if (isQuad || !selectedEntity) return [];
    const offsetDist = Math.max(180, Math.min(480, mmPerPx * 24));

    if (selectedEntity.kind === 'wall' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
      const w = base.walls.find((x) => x.id === selectedEntity.id);
      if (!w) return [];
      const len = wallLengthMm(w.start, w.end);
      if (len < 100) return [];
      const nx = -(w.end[1] - w.start[1]) / len;
      const ny = (w.end[0] - w.start[0]) / len;
      const off = w.thickness / 2 + offsetDist;
      const p1: Point2D = [w.start[0] + nx * off, w.start[1] + ny * off];
      const p2: Point2D = [w.end[0] + nx * off, w.end[1] + ny * off];
      return [
        {
          id: `wall_len_${w.id}`,
          kind: 'wall_len',
          label: '墙体净长',
          valueMm: Math.round(len),
          minMm: 300,
          maxMm: 50000,
          lineStart: p1,
          lineEnd: p2,
          pillPos: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2],
          supportsAnchor: true,
          wallId: w.id,
        },
      ];
    }

    if (selectedEntity.kind === 'opening' && !isBaselineLocked && !isReadOnlyDesignOriginal) {
      const op = base.openings.find((o) => o.id === selectedEntity.id);
      const wall = op ? base.walls.find((w) => w.id === op.wall_id) : null;
      if (!op || !wall) return [];
      const len = wallLengthMm(wall.start, wall.end);
      if (len < 300) return [];
      const ux = (wall.end[0] - wall.start[0]) / len;
      const uy = (wall.end[1] - wall.start[1]) / len;
      const nx = -uy;
      const ny = ux;
      const off = wall.thickness / 2 + offsetDist;
      const ptAt = (s: number): Point2D => [
        wall.start[0] + ux * s + nx * off,
        wall.start[1] + uy * s + ny * off,
      ];
      const items: WitnessDimensionItem[] = [];
      const opEnd = op.offset_from_start + op.width;
      const rightGap = Math.max(0, Math.round(len - opEnd));

      if (op.offset_from_start >= 100) {
        const a = ptAt(0);
        const b = ptAt(op.offset_from_start);
        items.push({
          id: `op_left_${op.id}`,
          kind: 'opening_left',
          label: '距起点墙角',
          valueMm: Math.round(op.offset_from_start),
          minMm: 0,
          maxMm: Math.max(0, Math.round(len - op.width)),
          lineStart: a,
          lineEnd: b,
          pillPos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
          supportsAnchor: false,
          opening: op,
          wallLenMm: len,
        });
      }
      {
        const a = ptAt(op.offset_from_start);
        const b = ptAt(opEnd);
        items.push({
          id: `op_width_${op.id}`,
          kind: 'opening_width',
          label: '洞口宽度',
          valueMm: Math.round(op.width),
          minMm: 300,
          maxMm: Math.round(len),
          lineStart: a,
          lineEnd: b,
          pillPos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
          supportsAnchor: true,
          opening: op,
          wallLenMm: len,
        });
      }
      if (rightGap >= 100) {
        const a = ptAt(opEnd);
        const b = ptAt(len);
        items.push({
          id: `op_right_${op.id}`,
          kind: 'opening_right',
          label: '距终点墙角',
          valueMm: rightGap,
          minMm: 0,
          maxMm: Math.max(0, Math.round(len - op.width)),
          lineStart: a,
          lineEnd: b,
          pillPos: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
          supportsAnchor: false,
          opening: op,
          wallLenMm: len,
        });
      }
      return items;
    }

    if (selectedEntity.kind === 'furniture' && activeProposal && !isReadOnlyDesignOriginal) {
      const furn = activeProposal.furniture_blocks[selectedEntity.index];
      if (!furn) return [];
      const rad = ((furn.rotation_deg % 360) * Math.PI) / 180;
      const halfW = (furn.width * Math.abs(Math.cos(rad)) + furn.depth * Math.abs(Math.sin(rad))) / 2;
      const halfH = (furn.width * Math.abs(Math.sin(rad)) + furn.depth * Math.abs(Math.cos(rad))) / 2;
      const cx = furn.insert_point[0];
      const cy = furn.insert_point[1];
      const items: WitnessDimensionItem[] = [];

      // Find nearest vertical wall (X clearance) and nearest horizontal wall (Y clearance)
      let bestX: { dist: number; face: number; sign: 1 | -1 } | null = null;
      let bestY: { dist: number; face: number; sign: 1 | -1 } | null = null;
      for (const w of activeSolidWalls) {
        const isVert = Math.abs(w.start[0] - w.end[0]) <= 30;
        const isHoriz = Math.abs(w.start[1] - w.end[1]) <= 30;
        if (isVert) {
          const wx = (w.start[0] + w.end[0]) / 2;
          const minY = Math.min(w.start[1], w.end[1]);
          const maxY = Math.max(w.start[1], w.end[1]);
          if (cy + halfH >= minY && cy - halfH <= maxY) {
            if (cx - halfW >= wx + w.thickness / 2) {
              const face = wx + w.thickness / 2;
              const d = cx - halfW - face;
              if (d <= 2500 && (!bestX || d < bestX.dist)) bestX = { dist: d, face, sign: 1 };
            } else if (cx + halfW <= wx - w.thickness / 2) {
              const face = wx - w.thickness / 2;
              const d = face - (cx + halfW);
              if (d <= 2500 && (!bestX || d < bestX.dist)) bestX = { dist: d, face, sign: -1 };
            }
          }
        }
        if (isHoriz) {
          const wy = (w.start[1] + w.end[1]) / 2;
          const minX = Math.min(w.start[0], w.end[0]);
          const maxX = Math.max(w.start[0], w.end[0]);
          if (cx + halfW >= minX && cx - halfW <= maxX) {
            if (cy - halfH >= wy + w.thickness / 2) {
              const face = wy + w.thickness / 2;
              const d = cy - halfH - face;
              if (d <= 2500 && (!bestY || d < bestY.dist)) bestY = { dist: d, face, sign: 1 };
            } else if (cy + halfH <= wy - w.thickness / 2) {
              const face = wy - w.thickness / 2;
              const d = face - (cy + halfH);
              if (d <= 2500 && (!bestY || d < bestY.dist)) bestY = { dist: d, face, sign: -1 };
            }
          }
        }
      }

      if (bestX && bestX.dist >= 10) {
        const edgeX = bestX.sign === 1 ? cx - halfW : cx + halfW;
        items.push({
          id: `furn_x_${selectedEntity.index}`,
          kind: 'furn_clear_x',
          label: bestX.sign === 1 ? '距左墙净距' : '距右墙净距',
          valueMm: Math.round(bestX.dist),
          minMm: 0,
          maxMm: 8000,
          lineStart: [bestX.face, cy],
          lineEnd: [edgeX, cy],
          pillPos: [(bestX.face + edgeX) / 2, cy],
          supportsAnchor: false,
          furnIndex: selectedEntity.index,
          furnAxisSign: bestX.sign,
          furnWallFace: bestX.face,
          furnHalfExtent: halfW,
        });
      }
      if (bestY && bestY.dist >= 10) {
        const edgeY = bestY.sign === 1 ? cy - halfH : cy + halfH;
        items.push({
          id: `furn_y_${selectedEntity.index}`,
          kind: 'furn_clear_y',
          label: bestY.sign === 1 ? '距上墙净距' : '距下墙净距',
          valueMm: Math.round(bestY.dist),
          minMm: 0,
          maxMm: 8000,
          lineStart: [cx, bestY.face],
          lineEnd: [cx, edgeY],
          pillPos: [cx, (bestY.face + edgeY) / 2],
          supportsAnchor: false,
          furnIndex: selectedEntity.index,
          furnAxisSign: bestY.sign,
          furnWallFace: bestY.face,
          furnHalfExtent: halfH,
        });
      }
      return items;
    }

    return [];
  }, [
    selectedEntity,
    base.walls,
    base.openings,
    activeProposal,
    activeSolidWalls,
    isBaselineLocked,
    isReadOnlyDesignOriginal,
    isQuad,
    mmPerPx,
  ]);
}
