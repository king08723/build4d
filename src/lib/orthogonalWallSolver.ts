import {
  type BimDocument,
  type MepNode,
  type MepNodeType,
  type Point2D,
  type Wall,
  polygonAreaM2,
  wallLengthMm,
} from '../shared/bimSchema';

export const ORTHOGONAL_ANGLE_TOL_DEG = 2;
export const CORNER_SNAP_TOL_MM = 30;
const FIXED_MEP_TYPES: ReadonlySet<MepNodeType> = new Set([
  'sewage_stack',
  'flue',
  'water_riser',
]);

export type WallSolveBlockReason =
  | 'not_found'
  | 'invalid_length'
  | 'non_orthogonal'
  | 'load_bearing'
  | 'fixed_mep_collision';

export interface WallLengthSolveOptions {
  anchorEnd?: 'start' | 'center' | 'end';
  allowLoadBearingShift?: boolean;
  /** If true, immediately marks doc.meta.measurement_mode = 'measured' */
  markMeasured?: boolean;
}

export interface WallLengthSolveResult {
  ok: boolean;
  document: BimDocument;
  blockedBy?: WallSolveBlockReason;
  blockedMepNodeId?: string;
  reason?: string;
  movedWallIds: string[];
  stretchedWallIds: string[];
  updatedRoomIds: string[];
  deltaMm: number;
}

function pointToSegmentDistMm(pt: Point2D, a: Point2D, b: Point2D): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * vx), pt[1] - (a[1] + t * vy));
}

function isPointInSweptOrthogonalBand(
  pt: Point2D,
  oldStart: Point2D,
  oldEnd: Point2D,
  newStart: Point2D,
  newEnd: Point2D,
  paddingMm: number
): boolean {
  const minX = Math.min(oldStart[0], oldEnd[0], newStart[0], newEnd[0]) - paddingMm;
  const maxX = Math.max(oldStart[0], oldEnd[0], newStart[0], newEnd[0]) + paddingMm;
  const minY = Math.min(oldStart[1], oldEnd[1], newStart[1], newEnd[1]) - paddingMm;
  const maxY = Math.max(oldStart[1], oldEnd[1], newStart[1], newEnd[1]) + paddingMm;
  return pt[0] >= minX && pt[0] <= maxX && pt[1] >= minY && pt[1] <= maxY;
}

function classifyWallAxis(w: Wall): 'horizontal' | 'vertical' | 'oblique' {
  const dx = w.end[0] - w.start[0];
  const dy = w.end[1] - w.start[1];
  const len = Math.hypot(dx, dy);
  if (len < 1) return 'oblique';
  const angleDeg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;
  if (angleDeg <= ORTHOGONAL_ANGLE_TOL_DEG) return 'horizontal';
  if (Math.abs(90 - angleDeg) <= ORTHOGONAL_ANGLE_TOL_DEG) return 'vertical';
  return 'oblique';
}

function checkFixedMepCollision(
  mepNodes: MepNode[],
  oldWall: Wall,
  nextWall: Wall
): MepNode | null {
  for (const node of mepNodes) {
    if (!FIXED_MEP_TYPES.has(node.type)) continue;
    const clearance = nextWall.thickness / 2 + node.radius + 10;
    const distAfter = pointToSegmentDistMm(node.center, nextWall.start, nextWall.end);
    if (distAfter < clearance) {
      return node;
    }
    const distBefore = pointToSegmentDistMm(node.center, oldWall.start, oldWall.end);
    // Catch walls sweeping across a fixed riser/flue during translation
    if (
      distBefore >= clearance &&
      isPointInSweptOrthogonalBand(
        node.center,
        oldWall.start,
        oldWall.end,
        nextWall.start,
        nextWall.end,
        node.radius
      )
    ) {
      return node;
    }
  }
  return null;
}

/**
 * Lightweight orthogonal wall-closure solver:
 * Adjusts a single orthogonal wall's length to `targetLengthMm` while automatically
 * translating connected perpendicular walls, stretching adjacent parallel walls,
 * keeping room polygons closed, and blocking load-bearing or fixed riser/flue collisions.
 */
export function solveWallLengthChange(
  doc: BimDocument,
  wallId: string,
  targetLengthMm: number,
  options?: WallLengthSolveOptions
): WallLengthSolveResult {
  const anchorEnd = options?.anchorEnd ?? 'start';
  const walls = doc.base_structure.walls;
  const target = walls.find((w) => w.id === wallId);

  if (!target) {
    return {
      ok: false,
      document: doc,
      blockedBy: 'not_found',
      reason: `未找到墙体 ${wallId}`,
      movedWallIds: [],
      stretchedWallIds: [],
      updatedRoomIds: [],
      deltaMm: 0,
    };
  }

  if (!Number.isFinite(targetLengthMm) || targetLengthMm < 300 || targetLengthMm > 50000) {
    return {
      ok: false,
      document: doc,
      blockedBy: 'invalid_length',
      reason: '目标墙长需在 300 ~ 50000 mm 之间',
      movedWallIds: [],
      stretchedWallIds: [],
      updatedRoomIds: [],
      deltaMm: 0,
    };
  }

  const axis = classifyWallAxis(target);
  if (axis === 'oblique') {
    return {
      ok: false,
      document: doc,
      blockedBy: 'non_orthogonal',
      reason: `墙体 ${wallId} 角度偏离正交超过 ${ORTHOGONAL_ANGLE_TOL_DEG}°，已降级为单墙编辑`,
      movedWallIds: [],
      stretchedWallIds: [],
      updatedRoomIds: [],
      deltaMm: 0,
    };
  }

  const currentLen = wallLengthMm(target.start, target.end);
  const deltaMm = Math.round(targetLengthMm - currentLen);
  if (Math.abs(deltaMm) < 1) {
    return {
      ok: true,
      document: doc,
      movedWallIds: [],
      stretchedWallIds: [],
      updatedRoomIds: [],
      deltaMm: 0,
    };
  }

  if (anchorEnd === 'center') {
    const halfDelta = Math.round(deltaMm / 2);
    const step1Len = currentLen + halfDelta;
    const r1 = solveWallLengthChange(doc, wallId, step1Len, {
      ...options,
      anchorEnd: 'start',
    });
    if (!r1.ok) return r1;
    const r2 = solveWallLengthChange(r1.document, wallId, targetLengthMm, {
      ...options,
      anchorEnd: 'end',
    });
    if (!r2.ok) return r2;
    return {
      ...r2,
      movedWallIds: Array.from(new Set([...r1.movedWallIds, ...r2.movedWallIds])),
      stretchedWallIds: Array.from(new Set([...r1.stretchedWallIds, ...r2.stretchedWallIds])),
      updatedRoomIds: Array.from(new Set([...r1.updatedRoomIds, ...r2.updatedRoomIds])),
      deltaMm,
    };
  }

  // Compute unit direction from anchor -> moving end
  const anchorPt = anchorEnd === 'start' ? target.start : target.end;
  const movingPt = anchorEnd === 'start' ? target.end : target.start;
  const dirSign =
    axis === 'horizontal'
      ? movingPt[0] >= anchorPt[0]
        ? 1
        : -1
      : movingPt[1] >= anchorPt[1]
        ? 1
        : -1;

  const dx = axis === 'horizontal' ? deltaMm * dirSign : 0;
  const dy = axis === 'vertical' ? deltaMm * dirSign : 0;
  const moveCoord = axis === 'horizontal' ? movingPt[0] : movingPt[1];

  // BFS over corner-connected perpendicular walls lying on the moving coordinate line
  const movedWallIdSet = new Set<string>();
  const stretchedWallIdSet = new Set<string>([wallId]);

  const coordMatches = (pt: Point2D) =>
    axis === 'horizontal'
      ? Math.abs(pt[0] - moveCoord) <= CORNER_SNAP_TOL_MM
      : Math.abs(pt[1] - moveCoord) <= CORNER_SNAP_TOL_MM;

  const perpAxis = axis === 'horizontal' ? 'vertical' : 'horizontal';
  const frontierPts: Point2D[] = [movingPt];
  let grew = true;

  while (grew) {
    grew = false;
    for (const w of walls) {
      if (w.id === wallId || movedWallIdSet.has(w.id)) continue;
      if (classifyWallAxis(w) !== perpAxis) continue;
      if (!coordMatches(w.start) || !coordMatches(w.end)) continue;

      const touchesFrontier = frontierPts.some(
        (fp) =>
          Math.hypot(w.start[0] - fp[0], w.start[1] - fp[1]) <= CORNER_SNAP_TOL_MM ||
          Math.hypot(w.end[0] - fp[0], w.end[1] - fp[1]) <= CORNER_SNAP_TOL_MM
      );
      if (touchesFrontier) {
        movedWallIdSet.add(w.id);
        frontierPts.push(w.start, w.end);
        grew = true;
      }
    }
  }

  // Find parallel walls that share a corner with the moving perpendicular chain
  const wallEndpointShiftMap = new Map<string, { shiftStart: boolean; shiftEnd: boolean }>();
  wallEndpointShiftMap.set(wallId, {
    shiftStart: anchorEnd === 'end',
    shiftEnd: anchorEnd === 'start',
  });

  for (const w of walls) {
    if (w.id === wallId || movedWallIdSet.has(w.id)) continue;
    if (classifyWallAxis(w) !== axis) continue;
    const startTouches =
      coordMatches(w.start) &&
      frontierPts.some((fp) => Math.hypot(w.start[0] - fp[0], w.start[1] - fp[1]) <= CORNER_SNAP_TOL_MM);
    const endTouches =
      coordMatches(w.end) &&
      frontierPts.some((fp) => Math.hypot(w.end[0] - fp[0], w.end[1] - fp[1]) <= CORNER_SNAP_TOL_MM);
    if (startTouches || endTouches) {
      stretchedWallIdSet.add(w.id);
      wallEndpointShiftMap.set(w.id, { shiftStart: startTouches, shiftEnd: endTouches });
    }
  }

  // Pre-check 1: Load-bearing lock on translated perpendicular chain
  if (!options?.allowLoadBearingShift) {
    for (const mwId of movedWallIdSet) {
      const mw = walls.find((w) => w.id === mwId);
      if (mw?.is_load_bearing) {
        return {
          ok: false,
          document: doc,
          blockedBy: 'load_bearing',
          reason: `联动平移将移动承重墙 ${mw.id}，已自动拦截以保护结构安全`,
          movedWallIds: [],
          stretchedWallIds: [],
          updatedRoomIds: [],
          deltaMm: 0,
        };
      }
    }
  }

  // Compute candidate next walls
  const nextWalls: Wall[] = walls.map((w) => {
    if (movedWallIdSet.has(w.id)) {
      return {
        ...w,
        start: [Math.round(w.start[0] + dx), Math.round(w.start[1] + dy)] as Point2D,
        end: [Math.round(w.end[0] + dx), Math.round(w.end[1] + dy)] as Point2D,
      };
    }
    const ep = wallEndpointShiftMap.get(w.id);
    if (ep) {
      return {
        ...w,
        start: ep.shiftStart
          ? ([Math.round(w.start[0] + dx), Math.round(w.start[1] + dy)] as Point2D)
          : w.start,
        end: ep.shiftEnd
          ? ([Math.round(w.end[0] + dx), Math.round(w.end[1] + dy)] as Point2D)
          : w.end,
      };
    }
    return w;
  });

  // Pre-check 2 (Adjustment 4): Fixed riser / flue collision check on all modified walls
  const mepNodes = doc.base_structure.mep_nodes || [];
  for (let i = 0; i < walls.length; i++) {
    const oldW = walls[i];
    const nextW = nextWalls[i];
    if (oldW === nextW) continue;
    const hitMep = checkFixedMepCollision(mepNodes, oldW, nextW);
    if (hitMep) {
      const typeLabel =
        hitMep.type === 'flue'
          ? '烟道'
          : hitMep.type === 'sewage_stack'
            ? '污水立管'
            : '给水立管';
      return {
        ok: false,
        document: doc,
        blockedBy: 'fixed_mep_collision',
        blockedMepNodeId: hitMep.id,
        reason: `联动平移墙体 ${nextW.id} 会穿透固定${typeLabel}（${hitMep.id}），已拦截`,
        movedWallIds: [],
        stretchedWallIds: [],
        updatedRoomIds: [],
        deltaMm: 0,
      };
    }
  }

  // Update openings on stretched walls so offsets remain valid inside the wall segment
  const nextWallMap = new Map(nextWalls.map((w) => [w.id, w]));
  const nextOpenings = doc.base_structure.openings.map((op) => {
    if (!stretchedWallIdSet.has(op.wall_id)) return op;
    const oldW = walls.find((w) => w.id === op.wall_id);
    const newW = nextWallMap.get(op.wall_id);
    if (!oldW || !newW) return op;
    const oldLen = wallLengthMm(oldW.start, oldW.end);
    const newLen = wallLengthMm(newW.start, newW.end);
    const ep = wallEndpointShiftMap.get(op.wall_id);
    let nextOffset = op.offset_from_start;
    if (ep?.shiftStart && !ep.shiftEnd) {
      nextOffset = Math.max(50, Math.round(op.offset_from_start + (newLen - oldLen)));
    }
    const maxOffset = Math.max(50, Math.round(newLen - op.width - 50));
    nextOffset = Math.min(maxOffset, Math.max(50, nextOffset));
    return { ...op, offset_from_start: nextOffset };
  });

  // Update room polygon vertices touching any shifted frontier corner
  const updatedRoomIds: string[] = [];
  const shiftPolygon = (poly: Point2D[]): { next: Point2D[]; changed: boolean } => {
    let changed = false;
    const next = poly.map((pt) => {
      const touches =
        coordMatches(pt) &&
        frontierPts.some((fp) => Math.hypot(pt[0] - fp[0], pt[1] - fp[1]) <= CORNER_SNAP_TOL_MM + 40);
      if (!touches) return pt;
      changed = true;
      return [Math.round(pt[0] + dx), Math.round(pt[1] + dy)] as Point2D;
    });
    return { next, changed };
  };

  const nextRooms = doc.base_structure.rooms.map((r) => {
    const res = shiftPolygon(r.polygon);
    if (!res.changed) return r;
    updatedRoomIds.push(r.id);
    return { ...r, polygon: res.next };
  });

  const nextUsableArea = nextRooms.reduce((sum, r) => sum + polygonAreaM2(r.polygon), 0);

  const prevCalibrated = doc.meta.calibrated_wall_ids || [];
  const nextCalibrated = Array.from(new Set([...prevCalibrated, wallId]));
  const nextMeasurementMode =
    options?.markMeasured || nextCalibrated.length >= 2
      ? 'measured'
      : doc.meta.measurement_mode || 'estimated';

  const nextDoc: BimDocument = {
    ...doc,
    meta: {
      ...doc.meta,
      usable_area_m2: nextUsableArea > 0 ? Number(nextUsableArea.toFixed(1)) : doc.meta.usable_area_m2,
      calibrated_wall_ids: nextCalibrated,
      measurement_mode: nextMeasurementMode,
    },
    base_structure: {
      ...doc.base_structure,
      walls: nextWalls,
      openings: nextOpenings,
      rooms: nextRooms,
    },
  };

  return {
    ok: true,
    document: nextDoc,
    movedWallIds: Array.from(movedWallIdSet),
    stretchedWallIds: Array.from(stretchedWallIdSet),
    updatedRoomIds,
    deltaMm,
  };
}
