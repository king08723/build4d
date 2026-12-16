import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type BimDocument,
  type BimMeta,
  type ComplianceCheckItem,
  type ComplianceReport,
  type DesignProposal,
  type FurnitureBlock,
  type Opening,
  type Point2D,
  type Room,
  type Wall,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import {
  type UnifiedAuditResult,
  buildRuleContext,
  evaluateClearanceZonesObb,
  getCachedUnifiedAudit,
} from './rules';
import { buildDoorSwingGeometry } from './rules/geometry2d';
import { getActiveOpenings, getActiveWallSegments } from './wallGeometry';

export interface RectBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface RoomClearBox {
  room_id: string;
  label: string;
  clearMinX: number;
  clearMaxX: number;
  clearMinY: number;
  clearMaxY: number;
  clearWidthMm: number;
  clearDepthMm: number;
  center: Point2D;
  /** True when the room polygon is concave (e.g. L/T-shaped with corridor arm) and clearMin/Max reflects the largest inscribed primary zone */
  isConcave?: boolean;
  /** Raw outer bounding box of the room polygon before concave primary-zone extraction */
  rawBounds?: RectBox;
}

export interface RoomUsableWall {
  room_id: string;
  side: 'north' | 'south' | 'east' | 'west';
  /** Suggested furniture rotation_deg so that local -Y (back face) rests against this wall */
  backRotationDeg: 0 | 90 | 180 | 270;
  /** Inner wall surface coordinate along the perpendicular axis (Y for north/south, X for east/west) */
  innerCoord: number;
  /** Usable span along the parallel axis (X for north/south, Y for east/west) */
  spanStart: number;
  spanEnd: number;
  lengthMm: number;
  hasWindow: boolean;
  hasDoor: boolean;
  usableForTallCabinet: boolean;
  usableForBedHead: boolean;
}

export interface ClearanceZoneEvaluation {
  furnitureIndex: number;
  blockName: string;
  blockLabel: string;
  zoneLabel: string;
  frontMm: number;
  sideMm: number;
  /** World-space polygon [4 corners] of the front operating/door-swing zone */
  poly: Point2D[];
  /** Optional world-space side ventilation clearance polygons (`sideMm`) */
  sidePolys?: Point2D[][];
  box: RectBox;
  center: Point2D;
  isConflicting: boolean;
  conflictReason?: string;
  dimensionLine?: { p1: Point2D; p2: Point2D; actualMm: number; requiredMm: number };
}

interface ActiveWallSegment {
  start: Point2D;
  end: Point2D;
  thickness: number;
  axis: 'horizontal' | 'vertical' | 'diagonal';
  box: RectBox;
}

const WALL_CLEARANCE_MM = 20;

export function getFurnitureAabb(item: FurnitureBlock): RectBox {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const halfW = (item.width * c + item.depth * s) / 2;
  const halfH = (item.width * s + item.depth * c) / 2;
  return {
    minX: item.insert_point[0] - halfW,
    maxX: item.insert_point[0] + halfW,
    minY: item.insert_point[1] - halfH,
    maxY: item.insert_point[1] + halfH,
  };
}

function getHalfExtents(item: FurnitureBlock): { halfW: number; halfH: number } {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    halfW: (item.width * c + item.depth * s) / 2,
    halfH: (item.width * s + item.depth * c) / 2,
  };
}

function boxesOverlap(a: RectBox, b: RectBox, marginMm = 0): boolean {
  return (
    a.minX < b.maxX - marginMm &&
    a.maxX > b.minX + marginMm &&
    a.minY < b.maxY - marginMm &&
    a.maxY > b.minY + marginMm
  );
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonBounds(polygon: Point2D[]): RectBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function polygonAreaAbs(polygon: Point2D[]): number {
  if (polygon.length < 3) return 0;
  let area = 0;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    area += (polygon[j][0] + polygon[i][0]) * (polygon[j][1] - polygon[i][1]);
  }
  return Math.abs(area) / 2;
}

function clusterAxisCoords(coords: number[], tol = 35): number[] {
  const sorted = [...coords].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > tol) {
      out.push(v);
    }
  }
  return out;
}

/**
 * Computes the largest axis-aligned rectangle inscribed inside a concave room polygon
 * (e.g., separating the main living/dining hall from a narrow 1.2m hallway arm in an L/T-shaped room).
 * Penalizes corridor-like strips narrower than 1400mm so primary furniture zones are always selected.
 */
export function computeLargestInscribedRect(polygon: Point2D[]): RectBox {
  const raw = polygonBounds(polygon);
  if (polygon.length < 3) return raw;

  let xs = clusterAxisCoords(polygon.map((p) => p[0]), 35);
  let ys = clusterAxisCoords(polygon.map((p) => p[1]), 35);

  // Fallback to uniform grid if vertex-induced grid is too coarse or too large
  if (xs.length < 2 || ys.length < 2 || xs.length > 42 || ys.length > 42) {
    const stepX = Math.max(120, Math.ceil((raw.maxX - raw.minX) / 28));
    const stepY = Math.max(120, Math.ceil((raw.maxY - raw.minY) / 28));
    xs = [];
    for (let x = raw.minX; x < raw.maxX - 1; x += stepX) xs.push(x);
    xs.push(raw.maxX);
    ys = [];
    for (let y = raw.minY; y < raw.maxY - 1; y += stepY) ys.push(y);
    ys.push(raw.maxY);
  }

  const nx = xs.length - 1;
  const ny = ys.length - 1;
  if (nx < 1 || ny < 1) return raw;

  const inside: boolean[][] = Array.from({ length: nx }, (_, ix) => {
    const cx = (xs[ix] + xs[ix + 1]) / 2;
    return Array.from({ length: ny }, (_, iy) => {
      const cy = (ys[iy] + ys[iy + 1]) / 2;
      return pointInPolygon([cx, cy], polygon);
    });
  });

  // Prefix sum over X for fast row-interval inside test: rowAllInside(iy, ix1, ix2)
  const prefix: number[][] = Array.from({ length: ny }, (_, iy) => {
    const row = new Array<number>(nx + 1).fill(0);
    for (let ix = 0; ix < nx; ix++) {
      row[ix + 1] = row[ix] + (inside[ix][iy] ? 1 : 0);
    }
    return row;
  });

  let bestScore = -1;
  let bestRect: RectBox = raw;

  for (let ix1 = 0; ix1 < nx; ix1++) {
    for (let ix2 = ix1 + 1; ix2 <= nx; ix2++) {
      const spanCells = ix2 - ix1;
      const w = xs[ix2] - xs[ix1];
      if (w < 400) continue;

      let runStart = -1;
      for (let iy = 0; iy <= ny; iy++) {
        const ok = iy < ny && prefix[iy][ix2] - prefix[iy][ix1] === spanCells;
        if (ok) {
          if (runStart < 0) runStart = iy;
        } else if (runStart >= 0) {
          const h = ys[iy] - ys[runStart];
          if (h >= 400) {
            const minSide = Math.min(w, h);
            const corridorPenalty = minSide < 1400 ? 0.35 : 1;
            const score = w * h * corridorPenalty;
            if (score > bestScore) {
              bestScore = score;
              bestRect = {
                minX: xs[ix1],
                maxX: xs[ix2],
                minY: ys[runStart],
                maxY: ys[iy],
              };
            }
          }
          runStart = -1;
        }
      }
    }
  }

  return bestScore > 0 ? bestRect : raw;
}

function getBuildingEnvelope(base: BaseStructure): RectBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of base.walls) {
    minX = Math.min(minX, w.start[0], w.end[0]);
    minY = Math.min(minY, w.start[1], w.end[1]);
    maxX = Math.max(maxX, w.start[0], w.end[0]);
    maxY = Math.max(maxY, w.start[1], w.end[1]);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 10800, maxY: 8200 };
  }
  return { minX, minY, maxX, maxY };
}

function buildActiveWallsFromSegments(
  segments: { start: Point2D; end: Point2D; thickness: number }[]
): ActiveWallSegment[] {
  return segments.map((w) => {
    const dx = Math.abs(w.end[0] - w.start[0]);
    const dy = Math.abs(w.end[1] - w.start[1]);
    const halfT = w.thickness / 2;
    const axis: ActiveWallSegment['axis'] = dy <= 30 ? 'horizontal' : dx <= 30 ? 'vertical' : 'diagonal';
    const box: RectBox = {
      minX: Math.min(w.start[0], w.end[0]) - halfT,
      maxX: Math.max(w.start[0], w.end[0]) + halfT,
      minY: Math.min(w.start[1], w.end[1]) - halfT,
      maxY: Math.max(w.start[1], w.end[1]) + halfT,
    };
    return { ...w, axis, box };
  });
}

function buildActiveWalls(
  base: BaseStructure,
  proposalOrDemolishedIds: DesignProposal | Set<string> | null,
  newWalls: { start: Point2D; end: Point2D; thickness: number }[] = []
): ActiveWallSegment[] {
  if (proposalOrDemolishedIds && !(proposalOrDemolishedIds instanceof Set)) {
    const ssotSegs = getActiveWallSegments(base, proposalOrDemolishedIds, {
      includeNewWalls: true,
    });
    return buildActiveWallsFromSegments(ssotSegs);
  }

  const demolishedIds = proposalOrDemolishedIds instanceof Set ? proposalOrDemolishedIds : new Set<string>();
  const raw: { start: Point2D; end: Point2D; thickness: number }[] = [
    ...base.walls
      .filter((w) => !demolishedIds.has(w.id))
      .map((w) => ({ start: w.start, end: w.end, thickness: w.thickness || 180 })),
    ...newWalls.map((nw) => ({
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness || 120,
    })),
  ];

  return buildActiveWallsFromSegments(raw);
}

function boxOverlapsWall(box: RectBox, wall: ActiveWallSegment, clearanceMm = 0): boolean {
  const paddedWall: RectBox = {
    minX: wall.box.minX - clearanceMm,
    maxX: wall.box.maxX + clearanceMm,
    minY: wall.box.minY - clearanceMm,
    maxY: wall.box.maxY + clearanceMm,
  };
  if (!boxesOverlap(box, paddedWall, 1)) return false;
  if (wall.axis !== 'diagonal') return true;

  // Accurate check for diagonal walls: test corners & center distance to segment
  const threshold = wall.thickness / 2 + clearanceMm;
  const pts: Point2D[] = [
    [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  return pts.some((p) => pointToSegmentDist(p, wall.start, wall.end) < threshold);
}

/**
 * Computes net usable interior clear bounding boxes for every room in the floorplan,
 * subtracting half-wall thickness along edges that border active solid walls.
 */
export function computeRoomClearBoxes(
  base: BaseStructure,
  demolishedOrProposal: DesignProposal | Set<string> = new Set(),
  newWalls: { start: Point2D; end: Point2D; thickness: number }[] = []
): RoomClearBox[] {
  const activeWalls = buildActiveWalls(base, demolishedOrProposal, newWalls);

  return base.rooms.map((room) => {
    const rawOuter = polygonBounds(room.polygon);
    const rawArea = Math.max(1, (rawOuter.maxX - rawOuter.minX) * (rawOuter.maxY - rawOuter.minY));
    const polyArea = polygonAreaAbs(room.polygon);
    const isConcave = room.polygon.length > 4 && polyArea / rawArea < 0.85;
    const raw = isConcave ? computeLargestInscribedRect(room.polygon) : rawOuter;

    let leftInset = 120;
    let rightInset = 120;
    let topInset = 120;
    let bottomInset = 120;

    // Inspect active walls running along each perimeter side to find exact half-thickness
    let foundLeft = false;
    let foundRight = false;
    let foundTop = false;
    let foundBottom = false;

    for (const w of activeWalls) {
      const halfT = w.thickness / 2;
      if (w.axis === 'vertical') {
        const wx = (w.start[0] + w.end[0]) / 2;
        const overlapY = Math.min(raw.maxY, Math.max(w.start[1], w.end[1])) - Math.max(raw.minY, Math.min(w.start[1], w.end[1]));
        if (overlapY > 300) {
          if (Math.abs(wx - raw.minX) <= 180) {
            leftInset = Math.max(foundLeft ? leftInset : 0, halfT);
            foundLeft = true;
          }
          if (Math.abs(wx - raw.maxX) <= 180) {
            rightInset = Math.max(foundRight ? rightInset : 0, halfT);
            foundRight = true;
          }
        }
      } else if (w.axis === 'horizontal') {
        const wy = (w.start[1] + w.end[1]) / 2;
        const overlapX = Math.min(raw.maxX, Math.max(w.start[0], w.end[0])) - Math.max(raw.minX, Math.min(w.start[0], w.end[0]));
        if (overlapX > 300) {
          if (Math.abs(wy - raw.minY) <= 180) {
            topInset = Math.max(foundTop ? topInset : 0, halfT);
            foundTop = true;
          }
          if (Math.abs(wy - raw.maxY) <= 180) {
            bottomInset = Math.max(foundBottom ? bottomInset : 0, halfT);
            foundBottom = true;
          }
        }
      }
    }

    // If an edge has no active wall nearby (e.g. open archway or demolished wall), do not inset heavily
    if (!foundLeft) leftInset = 20;
    if (!foundRight) rightInset = 20;
    if (!foundTop) topInset = 20;
    if (!foundBottom) bottomInset = 20;

    const clearMinX = Math.round((raw.minX + leftInset + WALL_CLEARANCE_MM) / 10) * 10;
    const clearMaxX = Math.round((raw.maxX - rightInset - WALL_CLEARANCE_MM) / 10) * 10;
    const clearMinY = Math.round((raw.minY + topInset + WALL_CLEARANCE_MM) / 10) * 10;
    const clearMaxY = Math.round((raw.maxY - bottomInset - WALL_CLEARANCE_MM) / 10) * 10;

    const safeMinX = Math.min(clearMinX, (raw.minX + raw.maxX) / 2);
    const safeMaxX = Math.max(clearMaxX, (raw.minX + raw.maxX) / 2);
    const safeMinY = Math.min(clearMinY, (raw.minY + raw.maxY) / 2);
    const safeMaxY = Math.max(clearMaxY, (raw.minY + raw.maxY) / 2);

    return {
      room_id: room.id,
      label: room.original_label,
      clearMinX: safeMinX,
      clearMaxX: safeMaxX,
      clearMinY: safeMinY,
      clearMaxY: safeMaxY,
      clearWidthMm: Math.max(0, Math.round(safeMaxX - safeMinX)),
      clearDepthMm: Math.max(0, Math.round(safeMaxY - safeMinY)),
      center: [Math.round((safeMinX + safeMaxX) / 2), Math.round((safeMinY + safeMaxY) / 2)],
      isConcave,
      rawBounds: rawOuter,
    };
  });
}

/**
 * Analyzes perimeter walls surrounding each room's primary usable zone, identifying
 * inner wall coordinates and whether each wall carries windows or doors.
 * Used both for deterministic wall-snapping and high-signal LLM prompt summaries.
 */
export function analyzeRoomUsableWalls(
  base: BaseStructure,
  proposal: DesignProposal | null = null
): Map<string, RoomUsableWall[]> {
  const activeWalls = buildActiveWalls(base, proposal);
  const activeOpenings = getActiveOpenings(base, proposal);
  const clearBoxes = computeRoomClearBoxes(base, proposal ?? new Set());
  const result = new Map<string, RoomUsableWall[]>();

  const isWindowOpening = (type: string) =>
    type === 'window' || type === 'bay_window' || type === 'french_window';
  const isDoorOpening = (type: string) =>
    type === 'door' || type === 'entry_door' || type === 'sliding_door' || type === 'opening';

  for (const rb of clearBoxes) {
    const wallsForRoom: RoomUsableWall[] = [];
    const sides: Array<{
      side: RoomUsableWall['side'];
      backRotationDeg: RoomUsableWall['backRotationDeg'];
      axis: 'horizontal' | 'vertical';
      targetCoord: number;
      spanStart: number;
      spanEnd: number;
    }> = [
      {
        side: 'north',
        backRotationDeg: 0,
        axis: 'horizontal',
        targetCoord: rb.clearMinY,
        spanStart: rb.clearMinX,
        spanEnd: rb.clearMaxX,
      },
      {
        side: 'south',
        backRotationDeg: 180,
        axis: 'horizontal',
        targetCoord: rb.clearMaxY,
        spanStart: rb.clearMinX,
        spanEnd: rb.clearMaxX,
      },
      {
        side: 'east',
        backRotationDeg: 90,
        axis: 'vertical',
        targetCoord: rb.clearMaxX,
        spanStart: rb.clearMinY,
        spanEnd: rb.clearMaxY,
      },
      {
        side: 'west',
        backRotationDeg: 270,
        axis: 'vertical',
        targetCoord: rb.clearMinX,
        spanStart: rb.clearMinY,
        spanEnd: rb.clearMaxY,
      },
    ];

    for (const s of sides) {
      let bestWall: ActiveWallSegment | null = null;
      let bestOverlap = 0;
      let bestInnerCoord = s.targetCoord;

      for (const w of activeWalls) {
        if (w.axis !== s.axis) continue;
        if (s.axis === 'horizontal') {
          const innerY = s.side === 'north' ? w.box.maxY : w.box.minY;
          if (Math.abs(innerY - s.targetCoord) > 420) continue;
          const wMin = Math.min(w.start[0], w.end[0]);
          const wMax = Math.max(w.start[0], w.end[0]);
          const ov = Math.min(s.spanEnd, wMax) - Math.max(s.spanStart, wMin);
          if (ov > bestOverlap && ov >= 600) {
            bestOverlap = ov;
            bestWall = w;
            bestInnerCoord = innerY;
          }
        } else {
          const innerX = s.side === 'west' ? w.box.maxX : w.box.minX;
          if (Math.abs(innerX - s.targetCoord) > 420) continue;
          const wMin = Math.min(w.start[1], w.end[1]);
          const wMax = Math.max(w.start[1], w.end[1]);
          const ov = Math.min(s.spanEnd, wMax) - Math.max(s.spanStart, wMin);
          if (ov > bestOverlap && ov >= 600) {
            bestOverlap = ov;
            bestWall = w;
            bestInnerCoord = innerX;
          }
        }
      }

      if (!bestWall) continue;

      let hasWindow = false;
      let hasDoor = false;
      for (const ao of activeOpenings) {
        const seg = getOpeningWorldSegment(ao.opening, ao.hostWall);
        const mid = seg.mid;
        const perpDist =
          s.axis === 'horizontal'
            ? Math.abs(mid[1] - bestInnerCoord)
            : Math.abs(mid[0] - bestInnerCoord);
        const along = s.axis === 'horizontal' ? mid[0] : mid[1];
        // Bay windows can be set back up to 650mm from the inner room polygon edge
        const perpLimit = isWindowOpening(ao.opening.type) ? 700 : 420;
        if (perpDist <= perpLimit && along >= s.spanStart - 250 && along <= s.spanEnd + 250) {
          if (isWindowOpening(ao.opening.type)) hasWindow = true;
          if (isDoorOpening(ao.opening.type)) hasDoor = true;
        }
      }

      const spanStart = Math.round(
        Math.max(
          s.spanStart,
          s.axis === 'horizontal'
            ? Math.min(bestWall.start[0], bestWall.end[0])
            : Math.min(bestWall.start[1], bestWall.end[1])
        )
      );
      const spanEnd = Math.round(
        Math.min(
          s.spanEnd,
          s.axis === 'horizontal'
            ? Math.max(bestWall.start[0], bestWall.end[0])
            : Math.max(bestWall.start[1], bestWall.end[1])
        )
      );
      const lengthMm = Math.max(0, spanEnd - spanStart);

      wallsForRoom.push({
        room_id: rb.room_id,
        side: s.side,
        backRotationDeg: s.backRotationDeg,
        innerCoord: Math.round(bestInnerCoord),
        spanStart,
        spanEnd,
        lengthMm,
        hasWindow,
        hasDoor,
        usableForTallCabinet: !hasWindow && !hasDoor && lengthMm >= 800,
        usableForBedHead: !hasDoor && lengthMm >= 1400,
      });
    }

    result.set(rb.room_id, wallsForRoom);
  }

  return result;
}

function getOpeningWorldSegment(
  opening: Opening,
  wall: { start: Point2D; end: Point2D }
): { p1: Point2D; p2: Point2D; mid: Point2D } {
  const len = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const t1 = Math.max(0, Math.min(len, opening.offset_from_start));
  const t2 = Math.max(0, Math.min(len, opening.offset_from_start + opening.width));
  const p1: Point2D = [wall.start[0] + ux * t1, wall.start[1] + uy * t1];
  const p2: Point2D = [wall.start[0] + ux * t2, wall.start[1] + uy * t2];
  return { p1, p2, mid: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2] };
}

function isBoxInsideBuilding(box: RectBox, base: BaseStructure, envelope: RectBox): boolean {
  // Always must be within outer building envelope (allowing small 10mm tolerance)
  if (
    box.minX < envelope.minX - 10 ||
    box.maxX > envelope.maxX + 10 ||
    box.minY < envelope.minY - 10 ||
    box.maxY > envelope.maxY + 10
  ) {
    return false;
  }
  if (base.rooms.length === 0) return true;
  // Check center + 4 slightly inset corners lie inside at least one room polygon
  const inset = 30;
  const x1 = Math.min((box.minX + box.maxX) / 2, box.minX + inset);
  const x2 = Math.max((box.minX + box.maxX) / 2, box.maxX - inset);
  const y1 = Math.min((box.minY + box.maxY) / 2, box.minY + inset);
  const y2 = Math.max((box.minY + box.maxY) / 2, box.maxY - inset);
  const samplePts: Point2D[] = [
    [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
  return samplePts.every((pt) => base.rooms.some((r) => pointInPolygon(pt, r.polygon)));
}

/**
 * Strict owning-room containment check: verifies the furniture center and inset corners
 * lie inside its owning room's true polygon (preventing concave-room spillover into adjacent rooms).
 */
function isBoxInsideRoom(box: RectBox, room: Room | null, base: BaseStructure, envelope: RectBox): boolean {
  if (!isBoxInsideBuilding(box, base, envelope)) return false;
  if (!room || room.polygon.length < 3) return true;
  const inset = 35;
  const x1 = Math.min((box.minX + box.maxX) / 2, box.minX + inset);
  const x2 = Math.max((box.minX + box.maxX) / 2, box.maxX - inset);
  const y1 = Math.min((box.minY + box.maxY) / 2, box.minY + inset);
  const y2 = Math.max((box.minY + box.maxY) / 2, box.maxY - inset);
  const samplePts: Point2D[] = [
    [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
  return samplePts.every((pt) => pointInPolygon(pt, room.polygon));
}

export interface DoorKeepOutZone {
  openingId: string;
  box: RectBox;
  center: Point2D;
}

export function buildDoorKeepOutZones(
  base: BaseStructure,
  proposal: DesignProposal | null = null
): DoorKeepOutZone[] {
  const activeOpenings = getActiveOpenings(base, proposal);
  const zones: DoorKeepOutZone[] = [];

  for (const { opening, hostWall } of activeOpenings) {
    const isDoor =
      opening.type === 'door' ||
      opening.type === 'entry_door' ||
      opening.type === 'sliding_door' ||
      opening.type === 'archway';
    if (!isDoor || opening.width < 200) continue;

    // 1. Exact door swing sector bounding box (if hinged door has swing_dir)
    if (opening.swing_dir) {
      const swing = buildDoorSwingGeometry(opening, hostWall, 8);
      if (swing && swing.sectorPoints.length >= 3) {
        const sb = polygonBounds(swing.sectorPoints);
        const pad = 30;
        const shrunk: RectBox = {
          minX: Math.min(sb.minX + pad, (sb.minX + sb.maxX) / 2),
          maxX: Math.max(sb.maxX - pad, (sb.minX + sb.maxX) / 2),
          minY: Math.min(sb.minY + pad, (sb.minY + sb.maxY) / 2),
          maxY: Math.max(sb.maxY - pad, (sb.minY + sb.maxY) / 2),
        };
        zones.push({
          openingId: opening.id,
          box: shrunk,
          center: [(shrunk.minX + shrunk.maxX) / 2, (shrunk.minY + shrunk.maxY) / 2],
        });
      }
    }

    // 2. Doorway threshold / walk-through keep-out box on both sides of the opening
    const seg = getOpeningWorldSegment(opening, hostWall);
    const dx = Math.abs(hostWall.end[0] - hostWall.start[0]);
    const dy = Math.abs(hostWall.end[1] - hostWall.start[1]);
    const depthHalf = opening.type === 'sliding_door' ? 520 : 480;
    const widthHalf = Math.max(250, opening.width * 0.42);
    if (dy <= 40) {
      // Horizontal wall: passage extends vertically along Y
      zones.push({
        openingId: opening.id,
        box: {
          minX: seg.mid[0] - widthHalf,
          maxX: seg.mid[0] + widthHalf,
          minY: seg.mid[1] - depthHalf,
          maxY: seg.mid[1] + depthHalf,
        },
        center: seg.mid,
      });
    } else if (dx <= 40) {
      // Vertical wall: passage extends horizontally along X
      zones.push({
        openingId: opening.id,
        box: {
          minX: seg.mid[0] - depthHalf,
          maxX: seg.mid[0] + depthHalf,
          minY: seg.mid[1] - widthHalf,
          maxY: seg.mid[1] + widthHalf,
        },
        center: seg.mid,
      });
    }
  }

  return zones;
}

function pushItemOutOfDoorZone(
  item: FurnitureBlock,
  zone: DoorKeepOutZone,
  roomCenter: Point2D
): boolean {
  const box = getFurnitureAabb(item);
  if (!boxesOverlap(box, zone.box, 10)) return false;

  const overlapX = Math.min(box.maxX, zone.box.maxX) - Math.max(box.minX, zone.box.minX);
  const overlapY = Math.min(box.maxY, zone.box.maxY) - Math.max(box.minY, zone.box.minY);
  const { halfW, halfH } = getHalfExtents(item);
  const margin = 40;

  if (overlapX < overlapY) {
    const dirX = roomCenter[0] >= zone.center[0] ? 1 : -1;
    item.insert_point[0] = dirX > 0 ? zone.box.maxX + halfW + margin : zone.box.minX - halfW - margin;
  } else {
    const dirY = roomCenter[1] >= zone.center[1] ? 1 : -1;
    item.insert_point[1] = dirY > 0 ? zone.box.maxY + halfH + margin : zone.box.minY - halfH - margin;
  }
  return true;
}

function shouldSnapToWall(blockName: string): 'tall_cabinet' | 'wall_backed' | 'bed' | null {
  const upper = blockName.toUpperCase();
  if (upper.includes('AC_')) return null;
  const def = getBlockDefinition(blockName);
  if (def.isTallCabinet) return 'tall_cabinet';
  if (upper.startsWith('BED_')) return 'bed';
  if (
    upper.startsWith('TV_CONSOLE') ||
    upper.startsWith('KITCHEN_COUNTER') ||
    upper.startsWith('FRIDGE') ||
    upper.startsWith('APPLIANCE_TOWER') ||
    upper.startsWith('DISHWASHER') ||
    upper.startsWith('VANITY') ||
    upper.startsWith('WASHER') ||
    upper.startsWith('TOILET')
  ) {
    return 'wall_backed';
  }
  return null;
}

function snapWallBackedFurniture(
  blocks: FurnitureBlock[],
  owningRooms: (Room | null)[],
  roomBoxMap: Map<string, RoomClearBox>,
  usableWallsByRoom: Map<string, RoomUsableWall[]>,
  activeWalls: ActiveWallSegment[],
  doorZones: DoorKeepOutZone[],
  base: BaseStructure,
  rawEnvelope: RectBox
): void {
  const MAX_SNAP_DIST_MM = 1600;

  const isPlacementValid = (
    idx: number,
    cand: FurnitureBlock,
    room: Room | null
  ): boolean => {
    const cBox = getFurnitureAabb(cand);
    if (activeWalls.some((w) => boxOverlapsWall(cBox, w, 0))) return false;
    if (!isBoxInsideRoom(cBox, room, base, rawEnvelope)) return false;
    if (doorZones.some((z) => boxesOverlap(cBox, z.box, 10))) return false;
    for (let j = 0; j < blocks.length; j++) {
      if (j === idx) continue;
      if (boxesOverlap(cBox, getFurnitureAabb(blocks[j]), 15)) return false;
    }
    return true;
  };

  for (let i = 0; i < blocks.length; i++) {
    const item = blocks[i];
    const mode = shouldSnapToWall(item.block_name);
    if (!mode) continue;
    const room = owningRooms[i];
    if (!room) continue;
    const roomWalls = usableWallsByRoom.get(room.id) || [];
    if (roomWalls.length === 0) continue;

    // Filter walls eligible for this furniture category (tall cabinets must not block windows or doors)
    const eligibleWalls = roomWalls.filter((w) => {
      if (w.hasDoor) return false;
      if (mode === 'tall_cabinet' && w.hasWindow) return false;
      if (mode === 'bed' && !w.usableForBedHead) return false;
      return true;
    });
    if (eligibleWalls.length === 0) continue;

    // Check if current placement already rests neatly against an eligible wall in its back direction
    const currentRot = ((item.rotation_deg % 360) + 360) % 360;
    const curWallMatch = eligibleWalls.find((w) => w.backRotationDeg === currentRot);

    // Order candidate walls: prefer current orientation first, then nearest eligible wall
    const rankedWalls = [...eligibleWalls].sort((a, b) => {
      const aMatch = a.backRotationDeg === currentRot ? 0 : 1;
      const bMatch = b.backRotationDeg === currentRot ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      const distA =
        a.side === 'north' || a.side === 'south'
          ? Math.abs(item.insert_point[1] - a.innerCoord)
          : Math.abs(item.insert_point[0] - a.innerCoord);
      const distB =
        b.side === 'north' || b.side === 'south'
          ? Math.abs(item.insert_point[1] - b.innerCoord)
          : Math.abs(item.insert_point[0] - b.innerCoord);
      return distA - distB;
    });

    // If tall cabinet is currently backed up against a window wall, force re-orienting to a solid wall
    const backedByWindow =
      mode === 'tall_cabinet' &&
      !curWallMatch &&
      roomWalls.some((w) => w.backRotationDeg === currentRot && w.hasWindow);

    const roomClear = roomBoxMap.get(room.id);
    for (const wall of rankedWalls) {
      const cand: FurnitureBlock = {
        ...item,
        rotation_deg: wall.backRotationDeg,
        insert_point: [...item.insert_point] as Point2D,
      };
      const { halfW, halfH } = getHalfExtents(cand);

      let distToWall = Infinity;
      if (wall.side === 'north') {
        const innerY = roomClear ? Math.max(wall.innerCoord + WALL_CLEARANCE_MM, roomClear.clearMinY) : wall.innerCoord + WALL_CLEARANCE_MM;
        const targetY = innerY + halfH;
        distToWall = Math.abs(item.insert_point[1] - targetY);
        cand.insert_point[1] = targetY;
        cand.insert_point[0] = Math.max(
          wall.spanStart + halfW + 10,
          Math.min(wall.spanEnd - halfW - 10, cand.insert_point[0])
        );
      } else if (wall.side === 'south') {
        const innerY = roomClear ? Math.min(wall.innerCoord - WALL_CLEARANCE_MM, roomClear.clearMaxY) : wall.innerCoord - WALL_CLEARANCE_MM;
        const targetY = innerY - halfH;
        distToWall = Math.abs(item.insert_point[1] - targetY);
        cand.insert_point[1] = targetY;
        cand.insert_point[0] = Math.max(
          wall.spanStart + halfW + 10,
          Math.min(wall.spanEnd - halfW - 10, cand.insert_point[0])
        );
      } else if (wall.side === 'east') {
        const innerX = roomClear ? Math.min(wall.innerCoord - WALL_CLEARANCE_MM, roomClear.clearMaxX) : wall.innerCoord - WALL_CLEARANCE_MM;
        const targetX = innerX - halfW;
        distToWall = Math.abs(item.insert_point[0] - targetX);
        cand.insert_point[0] = targetX;
        cand.insert_point[1] = Math.max(
          wall.spanStart + halfH + 10,
          Math.min(wall.spanEnd - halfH - 10, cand.insert_point[1])
        );
      } else {
        const innerX = roomClear ? Math.max(wall.innerCoord + WALL_CLEARANCE_MM, roomClear.clearMinX) : wall.innerCoord + WALL_CLEARANCE_MM;
        const targetX = innerX + halfW;
        distToWall = Math.abs(item.insert_point[0] - targetX);
        cand.insert_point[0] = targetX;
        cand.insert_point[1] = Math.max(
          wall.spanStart + halfH + 10,
          Math.min(wall.spanEnd - halfH - 10, cand.insert_point[1])
        );
      }

      if (!backedByWindow && distToWall > MAX_SNAP_DIST_MM) continue;
      if (isPlacementValid(i, cand, room)) {
        item.rotation_deg = cand.rotation_deg;
        item.insert_point = cand.insert_point;
        break;
      }
    }
  }
}

/**
 * Couples detached NIGHTSTAND_* blocks back to the headboard sides of the BED_* in the same room.
 */
function coupleNightstandsToBeds(
  blocks: FurnitureBlock[],
  owningRooms: (Room | null)[],
  activeWalls: ActiveWallSegment[],
  doorZones: DoorKeepOutZone[],
  base: BaseStructure,
  rawEnvelope: RectBox
): void {
  const isSlotValid = (
    idx: number,
    cand: FurnitureBlock,
    room: Room | null
  ): boolean => {
    const cBox = getFurnitureAabb(cand);
    if (activeWalls.some((w) => boxOverlapsWall(cBox, w, 0))) return false;
    if (!isBoxInsideRoom(cBox, room, base, rawEnvelope)) return false;
    if (doorZones.some((z) => boxesOverlap(cBox, z.box, 10))) return false;
    for (let j = 0; j < blocks.length; j++) {
      if (j === idx) continue;
      if (boxesOverlap(cBox, getFurnitureAabb(blocks[j]), 10)) return false;
    }
    return true;
  };

  // Group beds and nightstands by room
  const bedsByRoom = new Map<string, FurnitureBlock>();
  const nightstandsByRoom = new Map<string, number[]>();
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const upper = b.block_name.toUpperCase();
    if (upper.startsWith('BED_') && !bedsByRoom.has(b.room_id)) {
      bedsByRoom.set(b.room_id, b);
    } else if (upper.startsWith('NIGHTSTAND_')) {
      const list = nightstandsByRoom.get(b.room_id) || [];
      list.push(i);
      nightstandsByRoom.set(b.room_id, list);
    }
  }

  for (const [roomId, nsIndices] of nightstandsByRoom.entries()) {
    const bed = bedsByRoom.get(roomId);
    if (!bed) continue;
    const rot = ((bed.rotation_deg % 360) + 360) % 360;
    const gap = 40;
    const [bx, by] = bed.insert_point;

    for (let k = 0; k < nsIndices.length; k++) {
      const idx = nsIndices[k];
      const ns = blocks[idx];
      const room = owningRooms[idx];

      // Compute left & right headboard anchor positions relative to bed orientation
      const sideOffset = bed.width / 2 + ns.width / 2 + gap;
      const headOffset = bed.depth / 2 - ns.depth / 2;

      const slots: Point2D[] =
        rot === 0
          ? [
              [bx - sideOffset, by - headOffset],
              [bx + sideOffset, by - headOffset],
            ]
          : rot === 180
            ? [
                [bx + sideOffset, by + headOffset],
                [bx - sideOffset, by + headOffset],
              ]
            : rot === 90
              ? [
                  [bx + headOffset, by - sideOffset],
                  [bx + headOffset, by + sideOffset],
                ]
              : [
                  [bx - headOffset, by + sideOffset],
                  [bx - headOffset, by - sideOffset],
                ];

      // Check if nightstand is already close to either valid headboard slot
      const minDist = Math.min(
        Math.hypot(ns.insert_point[0] - slots[0][0], ns.insert_point[1] - slots[0][1]),
        Math.hypot(ns.insert_point[0] - slots[1][0], ns.insert_point[1] - slots[1][1])
      );
      if (minDist <= 220) continue;

      // Pick the first valid unoccupied slot (preferring closer slot first)
      const orderedSlots = [...slots].sort(
        (a, b) =>
          Math.hypot(ns.insert_point[0] - a[0], ns.insert_point[1] - a[1]) -
          Math.hypot(ns.insert_point[0] - b[0], ns.insert_point[1] - b[1])
      );
      for (const pt of orderedSlots) {
        const cand: FurnitureBlock = {
          ...ns,
          rotation_deg: rot,
          insert_point: [Math.round(pt[0] / 10) * 10, Math.round(pt[1] / 10) * 10],
        };
        if (isSlotValid(idx, cand, room)) {
          ns.rotation_deg = cand.rotation_deg;
          ns.insert_point = cand.insert_point;
          break;
        }
      }
    }
  }
}

function buildFallbackMeta(meta?: BimMeta): BimMeta {
  if (meta) return meta;
  return {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 0,
    scale_mm_per_px: 10,
    slab_height_mm: DEFAULT_SLAB_HEIGHT_MM,
    slab_height_source: 'estimated',
    floor_buildup_mm: DEFAULT_FLOOR_BUILDUP_MM,
    floor_buildup_source: 'estimated',
  };
}

/**
 * Evaluates a DesignProposal against the unified pluggable BIM rule registry (`src/lib/rules/`)
 * + wall containment & wet drainage rules, returning both backward-compatible `ComplianceCheckItem[]`
 * and tri-color `BimIssue[]` (red / yellow / blue) with `siteChecklist`.
 */
export function evaluateProposalCompliance(
  base: BaseStructure,
  proposal: DesignProposal,
  meta?: BimMeta,
  precomputedAudit?: UnifiedAuditResult
): ComplianceReport {
  const checks: ComplianceCheckItem[] = [];
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) wallMap.set(w.id, w);

  const syntheticDoc: BimDocument = {
    meta: buildFallbackMeta(meta),
    base_structure: base,
    design_proposals: [proposal],
  };
  const ruleResult = precomputedAudit ?? getCachedUnifiedAudit(syntheticDoc, proposal);
  const issuesByCode = (code: string) =>
    ruleResult.issues.filter((i) => i.ruleCode === code && !i.waived);

  const activeWalls = buildActiveWalls(base, proposal);
  const envelope = getBuildingEnvelope(base);

  // Rule 1 (STR-01): Load-bearing wall demolition, load-bearing new_openings, and new wall sanity
  const strIssues = issuesByCode('STR-01');
  const strRed = strIssues.filter((i) => i.severity === 'red');
  if (strIssues.length === 0) {
    checks.push({
      id: 'chk_load_bearing',
      ruleCode: 'STR-01',
      category: 'structural',
      title: '承重墙结构零侵犯校验',
      detail: `全部 ${base.walls.filter((w) => w.is_load_bearing).length} 道承重墙体均保持锁定完好，拆改及新开洞仅作用于非承重隔墙。`,
      status: 'pass',
    });
  } else {
    const first = strRed[0] || strIssues[0];
    checks.push({
      id: 'chk_load_bearing',
      ruleCode: 'STR-01',
      category: 'structural',
      title: first.title,
      detail: first.detail,
      status: strRed.length > 0 ? 'fail' : 'warn',
      focusPoint: first.focusPoint,
    });
  }

  // Rule 2 (WALL-01): Furniture vs active wall segment zero overlap & building boundary containment
  const wallViolations: { furn: FurnitureBlock; reason: 'wall' | 'outside' }[] = [];
  for (const furn of proposal.furniture_blocks) {
    if (furn.block_name.toUpperCase().includes('AC_')) continue; // Wall-mounted AC hangs on wall face
    const box = getFurnitureAabb(furn);
    const hitsWall = activeWalls.some((w) => boxOverlapsWall(box, w, 0));
    if (hitsWall) {
      wallViolations.push({ furn, reason: 'wall' });
      continue;
    }
    if (!isBoxInsideBuilding(box, base, envelope)) {
      wallViolations.push({ furn, reason: 'outside' });
    }
  }

  checks.push({
    id: 'chk_wall_boundary',
    ruleCode: 'WALL-01',
    category: 'ergonomics',
    title: '家具与墙体零重叠及边界校验',
    detail:
      wallViolations.length === 0
        ? `全部 ${proposal.furniture_blocks.length} 个家具图块均完整落在室内净空内，与保留墙段及新建隔墙零重叠。`
        : `检测到 ${wallViolations.length} 处家具与墙体重叠或超出房间边界（如 ${wallViolations[0].furn.block_name}），点击下方“自动求解”即可贴合室内边界。`,
    status: wallViolations.length === 0 ? 'pass' : 'fail',
    focusPoint: wallViolations[0]?.furn.insert_point,
  });

  // Rule 3 (MEP-01): Toilet-to-sewage-stack two-tier displacement check (>1500 warn, >1800 fail)
  const mep01Issues = issuesByCode('MEP-01');
  if (mep01Issues.length > 0) {
    const first = mep01Issues[0];
    checks.push({
      id: 'chk_mep_toilet',
      ruleCode: 'MEP-01',
      category: 'mep',
      title: first.title,
      detail: first.detail,
      status: first.severity === 'red' ? 'fail' : 'warn',
      measuredMm: first.dimensionLine?.actualMm,
      requiredMm: first.dimensionLine?.requiredMm,
      focusPoint: first.focusPoint,
      dimensionLine: first.dimensionLine,
    });
  } else {
    checks.push({
      id: 'chk_mep_toilet',
      ruleCode: 'MEP-01',
      category: 'mep',
      title: '坐便器排污立管位移校核',
      detail: `已锁定 ${base.mep_nodes.length} 处原管井/烟道节点，坐便器排水位移合规（≤ 1500mm）。`,
      status: 'pass',
    });
  }

  // Rule 4 (ARC-02 & DOOR-02): Real 90° door swing sector + trim/handle/top clearance
  const arc02Issues = issuesByCode('ARC-02');
  checks.push({
    id: 'chk_door_swing',
    ruleCode: 'ARC-02',
    category: 'door_swing',
    title: arc02Issues.length === 0 ? '门扇 90° 开启弧线防干涉校验' : arc02Issues[0].title,
    detail:
      arc02Issues.length === 0
        ? '已按真实 90° 扇形多边形校核全部保留与新增平开门，与家具 OBB 零干涉。'
        : `${arc02Issues.length} 处门扇开启干涉：${arc02Issues[0].detail}`,
    status: arc02Issues.length === 0 ? 'pass' : 'fail',
    focusPoint: arc02Issues[0]?.focusPoint,
  });

  const door02Issues = issuesByCode('DOOR-02');
  if (door02Issues.length > 0) {
    const first = door02Issues[0];
    checks.push({
      id: 'chk_door_trim',
      ruleCode: 'DOOR-02',
      category: 'door_swing',
      title: first.title,
      detail: first.detail,
      status: first.severity === 'red' ? 'fail' : 'warn',
      focusPoint: first.focusPoint,
    });
  }

  // Rule 5 (DAY-03 & BEAM-02): Daylight windows (demolition-aware) & 3D beam clash
  const activeWindows = getActiveOpenings(base, proposal, { includeNewOpenings: true }).filter(
    (item) =>
      item.opening.type === 'window' ||
      item.opening.type === 'bay_window' ||
      item.opening.type === 'french_window'
  );
  let windowBlocked: { furn: FurnitureBlock; winId: string } | null = null;
  for (const furn of proposal.furniture_blocks) {
    const def = getBlockDefinition(furn.block_name);
    if (!def.isTallCabinet) continue;
    const box = getFurnitureAabb(furn);
    for (const { opening: win, hostWall } of activeWindows) {
      const seg = getOpeningWorldSegment(win, hostWall);
      const dist = pointToSegmentDist(furn.insert_point, seg.p1, seg.p2);
      const halfSpan = Math.max(box.maxX - box.minX, box.maxY - box.minY) / 2;
      if (dist < Math.min(480, halfSpan * 0.6)) {
        windowBlocked = { furn, winId: win.id };
      }
    }
  }
  const beam02Issues = issuesByCode('BEAM-02');
  const beam02Red = beam02Issues.filter((i) => i.severity === 'red');

  checks.push({
    id: 'chk_daylight_beam',
    ruleCode: beam02Issues.length > 0 ? 'BEAM-02' : 'DAY-03',
    category: 'daylight_beam',
    title: windowBlocked
      ? '采光窗遮挡预警'
      : beam02Issues.length > 0
        ? beam02Issues[0].title
        : '采光窗遮挡与梁下通顶柜净高校核',
    detail: windowBlocked
      ? `高柜 ${windowBlocked.furn.block_name} 靠近采光窗 ${windowBlocked.winId}，可能遮挡自然采光。`
      : beam02Issues.length > 0
        ? beam02Issues[0].detail
        : '所有高柜/厨吊柜均未遮挡采光窗，且已避开结构横梁 3D 包络区。',
    status: windowBlocked || beam02Red.length > 0 ? 'fail' : beam02Issues.length > 0 ? 'warn' : 'pass',
    focusPoint: windowBlocked?.furn.insert_point || beam02Issues[0]?.focusPoint,
  });

  // Rule 6 (ERG-04): Real ergonomic clearance & OBB collision (NO hardcoded 920mm!)
  const erg04Issues = issuesByCode('ERG-04');
  const erg04Red = erg04Issues.filter((i) => i.severity === 'red');
  const worstErgoDim = erg04Issues.find((i) => i.dimensionLine)?.dimensionLine;
  checks.push({
    id: 'chk_ergo_collision',
    ruleCode: 'ERG-04',
    category: 'ergonomics',
    title: erg04Issues.length === 0 ? '家具零重叠与人体工学净距校核' : erg04Issues[0].title,
    detail:
      erg04Issues.length === 0
        ? `全部 ${proposal.furniture_blocks.length} 个家具图块 OBB 无重叠，床边(≥500mm)/餐椅(≥750mm)/主过道(≥900mm)净距均达标。`
        : `${erg04Issues.length} 处人体工学净距或重叠问题：${erg04Issues[0].detail}`,
    status: erg04Red.length > 0 ? 'fail' : erg04Issues.length > 0 ? 'warn' : 'pass',
    measuredMm: worstErgoDim?.actualMm,
    requiredMm: worstErgoDim?.requiredMm,
    focusPoint: erg04Issues[0]?.focusPoint,
    dimensionLine: worstErgoDim,
  });

  // Rule 7 (CLR-05): Appliance & Fixture Operating + Side Ventilation Clearance Zones (OBB)
  const clr05Issues = issuesByCode('CLR-05');
  const clr05Red = clr05Issues.filter((i) => i.severity === 'red');
  checks.push({
    id: 'chk_appliance_clearance',
    ruleCode: 'CLR-05',
    category: 'clearance',
    title: clr05Issues.length === 0 ? '电器与洁具开门/侧方散热净区校核' : clr05Issues[0].title,
    detail:
      clr05Issues.length === 0
        ? '已按精确 OBB 校核全部设备前方开门区与侧方散热净区，无墙体或家具阻挡。'
        : `${clr05Issues.length} 处设备净区受阻：${clr05Issues[0].detail}`,
    status: clr05Red.length > 0 ? 'fail' : clr05Issues.length > 0 ? 'warn' : 'pass',
    measuredMm: clr05Issues[0]?.dimensionLine?.actualMm,
    requiredMm: clr05Issues[0]?.dimensionLine?.requiredMm,
    focusPoint: clr05Issues[0]?.focusPoint,
    dimensionLine: clr05Issues[0]?.dimensionLine,
  });

  // Rule 8 (MEP-02): Sink / Vanity / Washer / Dishwasher Plumbing Drainage Distance
  const wetFixtures = proposal.furniture_blocks
    .map((furn, index) => ({ furn, index, def: getBlockDefinition(furn.block_name) }))
    .filter((x) => !x.def.isToilet && x.def.utilityNeeds?.requiresDrain);

  const plumbingAnchors = [
    ...base.mep_nodes
      .filter((n) => n.type === 'sewage_stack' || n.type === 'water_riser' || n.type === 'floor_drain')
      .map((n) => n.center),
  ];

  if (wetFixtures.length > 0 && plumbingAnchors.length > 0) {
    let worstWet: { label: string; dist: number; limit: number; pt: Point2D } | null = null;
    for (const item of wetFixtures) {
      const limit = item.def.utilityNeeds?.maxDrainDistMm || 3500;
      const nearest = Math.min(
        ...plumbingAnchors.map((p) =>
          Math.hypot(item.furn.insert_point[0] - p[0], item.furn.insert_point[1] - p[1])
        )
      );
      if (nearest > limit && (!worstWet || nearest - limit > worstWet.dist - worstWet.limit)) {
        worstWet = {
          label: item.def.label,
          dist: Math.round(nearest),
          limit,
          pt: item.furn.insert_point,
        };
      }
    }
    checks.push({
      id: 'chk_wet_drainage',
      ruleCode: 'MEP-02',
      category: 'mep',
      title: '洗手台 / 洗衣机 / 水槽给排水点距校核',
      detail: worstWet
        ? `${worstWet.label} 距最近给排水管井 ${worstWet.dist}mm（建议 ≤ ${worstWet.limit}mm），长距离排水易返味或坡度不足，建议移近管井或预埋加压/墙排。`
        : `已校核 ${wetFixtures.length} 处涉水设备（台盆/洗衣机/水槽等），均位于合理排水坡度半径内。`,
      status: worstWet ? 'warn' : 'pass',
      measuredMm: worstWet?.dist,
      requiredMm: worstWet?.limit,
      focusPoint: worstWet?.pt,
    });
  }

  // Rule 9 (MEP-03): Kitchen Stove to Public Flue Exhaust Path & Wall Crossings
  const mep03Issues = issuesByCode('MEP-03');
  if (mep03Issues.length > 0) {
    const first = mep03Issues[0];
    checks.push({
      id: 'chk_kitchen_flue',
      ruleCode: 'MEP-03',
      category: 'mep',
      title: first.title,
      detail: first.detail,
      status: first.severity === 'red' ? 'fail' : 'warn',
      measuredMm: first.dimensionLine?.actualMm,
      requiredMm: first.dimensionLine?.requiredMm,
      focusPoint: first.focusPoint,
      dimensionLine: first.dimensionLine,
    });
  } else if (base.mep_nodes.some((n) => n.type === 'flue')) {
    checks.push({
      id: 'chk_kitchen_flue',
      ruleCode: 'MEP-03',
      category: 'mep',
      title: '厨房灶具至公共烟道排烟路径校核',
      detail: '灶具至公共烟道路径未穿越承重墙且距离在 3000mm 以内，排烟顺畅。',
      status: 'pass',
    });
  }

  // Rule 10 (MEP-04): Back-panel dead zone, splashbox & distribution box blocking
  const mep04Issues = issuesByCode('MEP-04');
  if (mep04Issues.length > 0) {
    const first = mep04Issues[0];
    checks.push({
      id: 'chk_mep_safety',
      ruleCode: 'MEP-04',
      category: 'mep',
      title: first.title,
      detail: `${mep04Issues.length} 处水电点位风险：${first.detail}`,
      status: mep04Issues.some((i) => i.severity === 'red') ? 'fail' : 'warn',
      focusPoint: first.focusPoint,
    });
  }

  // Rule 11 (AC-01, STEP-01, MOD-06): HVAC, Elevation Steps, and Standard Modules
  const ac01Issues = issuesByCode('AC-01');
  if (ac01Issues.length > 0) {
    const first = ac01Issues[0];
    checks.push({
      id: 'chk_hvac_ac',
      ruleCode: 'AC-01',
      category: 'clearance',
      title: first.title,
      detail: first.detail,
      status: ac01Issues.some((i) => i.severity === 'red') ? 'fail' : 'warn',
      focusPoint: first.focusPoint,
      dimensionLine: first.dimensionLine,
    });
  }

  const step01Issues = issuesByCode('STEP-01').filter((i) => i.severity !== 'blue');
  if (step01Issues.length > 0) {
    const first = step01Issues[0];
    checks.push({
      id: 'chk_step_elevation',
      ruleCode: 'STEP-01',
      category: 'door_swing',
      title: first.title,
      detail: first.detail,
      status: step01Issues.some((i) => i.severity === 'red') ? 'fail' : 'warn',
      focusPoint: first.focusPoint,
    });
  }

  const mod06Issues = issuesByCode('MOD-06');
  if (mod06Issues.length > 0) {
    const first = mod06Issues[0];
    checks.push({
      id: 'chk_module_std',
      ruleCode: 'MOD-06',
      category: 'ergonomics',
      title: first.title,
      detail: first.detail,
      status: 'warn',
      focusPoint: first.focusPoint,
    });
  }

  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;

  return {
    passedCount,
    warnCount,
    failCount,
    checks,
    issues: ruleResult.issues,
    redCount: ruleResult.redCount,
    yellowCount: ruleResult.yellowCount,
    yellowWaivedCount: ruleResult.yellowWaivedCount,
    blueCount: ruleResult.blueCount,
    siteChecklist: ruleResult.siteChecklist,
  };
}

/**
 * Computes world-space front & side operating/ventilation clearance zones for every furniture/appliance block
 * using exact OBB polygon intersection (`@flatten-js/core`) and partial-wall-aware active walls.
 */
export function evaluateClearanceZones(
  base: BaseStructure,
  proposal: DesignProposal,
  meta?: BimMeta
): ClearanceZoneEvaluation[] {
  const ctx = buildRuleContext(
    {
      meta: buildFallbackMeta(meta),
      base_structure: base,
      design_proposals: [proposal],
    },
    proposal
  );
  const evals = evaluateClearanceZonesObb(ctx);

  return evals.map((ev) => ({
    furnitureIndex: ev.furnitureIndex,
    blockName: ev.blockName,
    blockLabel: ev.blockLabel,
    zoneLabel: ev.zoneLabel,
    frontMm: ev.frontMm,
    sideMm: ev.sideMm,
    poly: ev.frontPoly,
    sidePolys: ev.sidePolys,
    box: polygonBounds(ev.frontPoly),
    center: ev.center,
    isConflicting: ev.isConflicting,
    conflictReason: ev.conflictReason,
    dimensionLine: ev.dimensionLine,
  }));
}

function findBestOwningRoom(
  item: FurnitureBlock,
  rooms: Room[],
  roomBoxMap: Map<string, RoomClearBox>
): Room | null {
  if (rooms.length === 0) return null;
  const byId = rooms.find((r) => r.id === item.room_id);
  if (byId) return byId;

  // Next check if insert_point is already inside a room polygon
  const containing = rooms.find((r) => pointInPolygon(item.insert_point, r.polygon));
  if (containing) return containing;

  // Fallback to room with nearest clear center
  let best = rooms[0];
  let bestDist = Infinity;
  for (const r of rooms) {
    const c = roomBoxMap.get(r.id)?.center || polygonCentroid(r.polygon);
    const d = Math.hypot(item.insert_point[0] - c[0], item.insert_point[1] - c[1]);
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}

function clampItemInsideBox(item: FurnitureBlock, bounds: RectBox): void {
  const { halfW, halfH } = getHalfExtents(item);
  const availW = bounds.maxX - bounds.minX;
  const availH = bounds.maxY - bounds.minY;

  if (availW >= halfW * 2) {
    item.insert_point[0] = Math.max(bounds.minX + halfW, Math.min(bounds.maxX - halfW, item.insert_point[0]));
  } else {
    item.insert_point[0] = (bounds.minX + bounds.maxX) / 2;
  }

  if (availH >= halfH * 2) {
    item.insert_point[1] = Math.max(bounds.minY + halfH, Math.min(bounds.maxY - halfH, item.insert_point[1]));
  } else {
    item.insert_point[1] = (bounds.minY + bounds.maxY) / 2;
  }
}

function pushItemOutOfWall(
  item: FurnitureBlock,
  wall: ActiveWallSegment,
  preferredTarget: Point2D
): boolean {
  const box = getFurnitureAabb(item);
  const paddedWall: RectBox = {
    minX: wall.box.minX - WALL_CLEARANCE_MM,
    maxX: wall.box.maxX + WALL_CLEARANCE_MM,
    minY: wall.box.minY - WALL_CLEARANCE_MM,
    maxY: wall.box.maxY + WALL_CLEARANCE_MM,
  };
  if (!boxOverlapsWall(box, wall, WALL_CLEARANCE_MM)) return false;

  const wallCx = (paddedWall.minX + paddedWall.maxX) / 2;
  const wallCy = (paddedWall.minY + paddedWall.maxY) / 2;

  if (wall.axis === 'horizontal') {
    // Prefer pushing vertically toward the owning room center so we never cross into the wrong room
    const dirY = preferredTarget[1] >= wallCy ? 1 : -1;
    const { halfH } = getHalfExtents(item);
    item.insert_point[1] = dirY > 0 ? paddedWall.maxY + halfH : paddedWall.minY - halfH;
    return true;
  }

  if (wall.axis === 'vertical') {
    const dirX = preferredTarget[0] >= wallCx ? 1 : -1;
    const { halfW } = getHalfExtents(item);
    item.insert_point[0] = dirX > 0 ? paddedWall.maxX + halfW : paddedWall.minX - halfW;
    return true;
  }

  // Diagonal wall: push along normal toward preferredTarget
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if ((preferredTarget[0] - wallCx) * nx + (preferredTarget[1] - wallCy) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  item.insert_point[0] += nx * 120;
  item.insert_point[1] += ny * 120;
  return true;
}

/**
 * Deterministic Tier-2 Geometric Solver:
 * 1. Strictly strips any load-bearing wall from demolished_walls;
 * 2. Auto-orients and fits oversized furniture blocks to their room's net clear dimensions;
 * 3. Iteratively resolves furniture-vs-furniture AND furniture-vs-active-wall collisions
 *    while clamping every block strictly inside its owning room & building envelope;
 * 4. Runs a grid placement fallback for any block still hitting a wall in tight/L-shaped rooms;
 * 5. Snaps all final coordinates to 10mm drafting precision.
 */
export function enforceAndSolveProposal(
  base: BaseStructure,
  proposal: DesignProposal
): DesignProposal {
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) wallMap.set(w.id, w);

  // 1. Hard-block load-bearing wall demolition & sanitize segments
  const safeDemolished = (proposal.demolished_walls || []).filter((d) => {
    if (!d) return false;
    const w = wallMap.get(d.wall_id);
    return w && !w.is_load_bearing;
  });

  const safeNewWalls = (proposal.new_walls || [])
    .filter(
      (nw) =>
        nw &&
        Array.isArray(nw.start) &&
        nw.start.length >= 2 &&
        Array.isArray(nw.end) &&
        nw.end.length >= 2 &&
        Number.isFinite(Number(nw.start[0])) &&
        Number.isFinite(Number(nw.start[1])) &&
        Number.isFinite(Number(nw.end[0])) &&
        Number.isFinite(Number(nw.end[1]))
    )
    .map((nw, idx) => ({
      ...nw,
      id: nw.id || `nw_${idx + 1}`,
      start: [Math.round(Number(nw.start[0]) / 10) * 10, Math.round(Number(nw.start[1]) / 10) * 10] as Point2D,
      end: [Math.round(Number(nw.end[0]) / 10) * 10, Math.round(Number(nw.end[1]) / 10) * 10] as Point2D,
      thickness: Number(nw.thickness) || 120,
      material: nw.material || 'light_brick',
    }));

  const workingProposal: DesignProposal = {
    ...proposal,
    demolished_walls: safeDemolished,
    new_walls: safeNewWalls,
  };
  const activeWalls = buildActiveWalls(base, workingProposal);
  const doorZones = buildDoorKeepOutZones(base, workingProposal);
  const usableWallsByRoom = analyzeRoomUsableWalls(base, workingProposal);
  const rawEnvelope = getBuildingEnvelope(base);
  const safeEnvelope: RectBox = {
    minX: rawEnvelope.minX + 120 + WALL_CLEARANCE_MM,
    maxX: rawEnvelope.maxX - 120 - WALL_CLEARANCE_MM,
    minY: rawEnvelope.minY + 120 + WALL_CLEARANCE_MM,
    maxY: rawEnvelope.maxY - 120 - WALL_CLEARANCE_MM,
  };

  const roomClearBoxes = computeRoomClearBoxes(base, workingProposal);
  const roomBoxMap = new Map<string, RoomClearBox>();
  for (const rb of roomClearBoxes) roomBoxMap.set(rb.room_id, rb);

  // 2. Clone furniture blocks, sanitize dimensions, and bind each block to its owning room
  const blocks: FurnitureBlock[] = (proposal.furniture_blocks || [])
    .filter(
      (b) =>
        b &&
        typeof b.block_name === 'string' &&
        Array.isArray(b.insert_point) &&
        b.insert_point.length >= 2 &&
        Number.isFinite(Number(b.insert_point[0])) &&
        Number.isFinite(Number(b.insert_point[1]))
    )
    .map((b) => {
      const def = getBlockDefinition(b.block_name);
      const rawW = Number(b.width) > 0 ? Number(b.width) : def.defaultWidth;
      const rawD = Number(b.depth) > 0 ? Number(b.depth) : def.defaultDepth;
      // Guard against AI outputting absurd dimensions (e.g. 2x bigger or tiny)
      const clampedW = Math.max(Math.round(def.defaultWidth * 0.6), Math.min(Math.round(def.defaultWidth * 1.25), rawW));
      const clampedD = Math.max(Math.round(def.defaultDepth * 0.6), Math.min(Math.round(def.defaultDepth * 1.25), rawD));

      return {
        ...b,
        width: Math.round(clampedW / 10) * 10,
        depth: Math.round(clampedD / 10) * 10,
        rotation_deg: ((Math.round((Number(b.rotation_deg) || 0) / 90) * 90) % 360 + 360) % 360,
        insert_point: [
          Math.round(Number(b.insert_point[0]) / 10) * 10,
          Math.round(Number(b.insert_point[1]) / 10) * 10,
        ] as Point2D,
      };
    });

  // Resolve owning room & auto-orient / auto-fit any block larger than its room's clear span
  const owningRooms: (Room | null)[] = blocks.map((item) => {
    const room = findBestOwningRoom(item, base.rooms, roomBoxMap);
    if (!room) {
      clampItemInsideBox(item, safeEnvelope);
      return null;
    }
    item.room_id = room.id;
    const clearBox = roomBoxMap.get(room.id);
    if (clearBox && clearBox.clearWidthMm >= 400 && clearBox.clearDepthMm >= 400) {
      const maxAllowW = Math.max(350, clearBox.clearWidthMm - 40);
      const maxAllowH = Math.max(350, clearBox.clearDepthMm - 40);
      const { halfW, halfH } = getHalfExtents(item);
      const curW = halfW * 2;
      const curH = halfH * 2;

      // Try rotating 90° if current orientation overflows but rotated fits
      if ((curW > maxAllowW || curH > maxAllowH) && curH <= maxAllowW && curW <= maxAllowH) {
        item.rotation_deg = (item.rotation_deg + 90) % 360;
      }

      // If still physically larger than the room clear span, scale down proportionally to fit cleanly
      const rotatedVertical = item.rotation_deg % 180 === 90;
      const spanX = rotatedVertical ? item.depth : item.width;
      const spanY = rotatedVertical ? item.width : item.depth;
      const scaleX = spanX > maxAllowW ? maxAllowW / spanX : 1;
      const scaleY = spanY > maxAllowH ? maxAllowH / spanY : 1;
      if (scaleX < 1 || scaleY < 1) {
        if (rotatedVertical) {
          item.depth = Math.max(350, Math.floor((item.depth * scaleX) / 50) * 50);
          item.width = Math.max(350, Math.floor((item.width * scaleY) / 50) * 50);
        } else {
          item.width = Math.max(350, Math.floor((item.width * scaleX) / 50) * 50);
          item.depth = Math.max(350, Math.floor((item.depth * scaleY) / 50) * 50);
        }
      }

      // Initial clamp inside owning room clear box
      clampItemInsideBox(item, {
        minX: clearBox.clearMinX,
        maxX: clearBox.clearMaxX,
        minY: clearBox.clearMinY,
        maxY: clearBox.clearMaxY,
      });
    } else {
      clampItemInsideBox(item, safeEnvelope);
    }
    return room;
  });

  // 3. Iterative Projected Constraint Solver (Furniture-vs-Furniture + Furniture-vs-Wall + Room Containment)
  const getRoomBoundsForItem = (idx: number): RectBox => {
    const room = owningRooms[idx];
    if (!room) return safeEnvelope;
    const rb = roomBoxMap.get(room.id);
    if (!rb || rb.clearWidthMm < 400 || rb.clearDepthMm < 400) return safeEnvelope;
    return {
      minX: Math.max(safeEnvelope.minX, rb.clearMinX),
      maxX: Math.min(safeEnvelope.maxX, rb.clearMaxX),
      minY: Math.max(safeEnvelope.minY, rb.clearMinY),
      maxY: Math.min(safeEnvelope.maxY, rb.clearMaxY),
    };
  };

  for (let iter = 0; iter < 24; iter++) {
    let moved = false;

    // 3a. Furniture-vs-Furniture separation (clamped inside each block's room bounds)
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = getFurnitureAabb(blocks[i]);
        const b = getFurnitureAabb(blocks[j]);
        if (!boxesOverlap(a, b, 20)) continue;

        const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
        const overlapY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
        const pushMargin = 50;

        if (overlapX < overlapY) {
          const dir = blocks[i].insert_point[0] <= blocks[j].insert_point[0] ? -1 : 1;
          const shift = Math.round(((overlapX + pushMargin) / 2) / 10) * 10;
          blocks[i].insert_point[0] += dir * shift;
          blocks[j].insert_point[0] -= dir * shift;
        } else {
          const dir = blocks[i].insert_point[1] <= blocks[j].insert_point[1] ? -1 : 1;
          const shift = Math.round(((overlapY + pushMargin) / 2) / 10) * 10;
          blocks[i].insert_point[1] += dir * shift;
          blocks[j].insert_point[1] -= dir * shift;
        }

        clampItemInsideBox(blocks[i], getRoomBoundsForItem(i));
        clampItemInsideBox(blocks[j], getRoomBoundsForItem(j));
        moved = true;
      }
    }

    // 3b. Furniture-vs-Active-Wall repulsion + strict room & envelope containment
    for (let i = 0; i < blocks.length; i++) {
      const bounds = getRoomBoundsForItem(i);
      const roomCenter: Point2D = [
        (bounds.minX + bounds.maxX) / 2,
        (bounds.minY + bounds.maxY) / 2,
      ];

      for (const wall of activeWalls) {
        if (pushItemOutOfWall(blocks[i], wall, roomCenter)) {
          moved = true;
        }
      }

      // 3c. Door swing & doorway threshold keep-out repulsion (skip wall-mounted AC units)
      if (!blocks[i].block_name.toUpperCase().includes('AC_')) {
        for (const dz of doorZones) {
          if (pushItemOutOfDoorZone(blocks[i], dz, roomCenter)) {
            moved = true;
          }
        }
      }

      const prevX = blocks[i].insert_point[0];
      const prevY = blocks[i].insert_point[1];
      clampItemInsideBox(blocks[i], bounds);
      clampItemInsideBox(blocks[i], safeEnvelope);
      if (Math.abs(blocks[i].insert_point[0] - prevX) > 1 || Math.abs(blocks[i].insert_point[1] - prevY) > 1) {
        moved = true;
      }
    }

    if (!moved) break;
  }

  // 4. Grid fallback for any item still overlapping a wall, outside its owning room polygon, or blocking a door
  for (let i = 0; i < blocks.length; i++) {
    const item = blocks[i];
    const isAc = item.block_name.toUpperCase().includes('AC_');
    const room = owningRooms[i];
    const box = getFurnitureAabb(item);
    const hitsWall = activeWalls.some((w) => boxOverlapsWall(box, w, 0));
    const insideOwnRoom = isBoxInsideRoom(box, room, base, rawEnvelope);
    const hitsDoor = !isAc && doorZones.some((z) => boxesOverlap(box, z.box, 10));
    if (!hitsWall && insideOwnRoom && !hitsDoor) continue;

    const bounds = getRoomBoundsForItem(i);
    const { halfW, halfH } = getHalfExtents(item);
    const origPt: Point2D = [...item.insert_point];

    let bestPt: Point2D | null = null;
    let bestScore = Infinity;

    const minCx = bounds.minX + halfW;
    const maxCx = bounds.maxX - halfW;
    const minCy = bounds.minY + halfH;
    const maxCy = bounds.maxY - halfH;

    if (minCx <= maxCx && minCy <= maxCy) {
      const step = 120;
      for (let cx = minCx; cx <= maxCx; cx += step) {
        for (let cy = minCy; cy <= maxCy; cy += step) {
          const cand: FurnitureBlock = { ...item, insert_point: [cx, cy] };
          const cBox = getFurnitureAabb(cand);
          if (activeWalls.some((w) => boxOverlapsWall(cBox, w, 0))) continue;
          if (!isBoxInsideRoom(cBox, room, base, rawEnvelope)) continue;

          // Penalize door-zone blockage and furniture-furniture overlap heavily
          let penalty = 0;
          if (!isAc && doorZones.some((z) => boxesOverlap(cBox, z.box, 10))) {
            penalty += 50000;
          }
          for (let j = 0; j < blocks.length; j++) {
            if (i === j) continue;
            if (boxesOverlap(cBox, getFurnitureAabb(blocks[j]), 10)) {
              penalty += 10000;
            }
          }
          const score = penalty + Math.hypot(cx - origPt[0], cy - origPt[1]);
          if (score < bestScore) {
            bestScore = score;
            bestPt = [cx, cy];
          }
        }
      }
    }

    if (bestPt) {
      item.insert_point = [Math.round(bestPt[0] / 10) * 10, Math.round(bestPt[1] / 10) * 10];
    } else {
      // Ultimate fallback: snap cleanly inside room bounds
      clampItemInsideBox(item, bounds);
      clampItemInsideBox(item, safeEnvelope);
    }
  }

  // 4.5 Wall-snapping for tall cabinets, wall-backed appliances/consoles, and bed headboards
  snapWallBackedFurniture(
    blocks,
    owningRooms,
    roomBoxMap,
    usableWallsByRoom,
    activeWalls,
    doorZones,
    base,
    rawEnvelope
  );

  // 4.6 Couple detached nightstands back to their room's bed headboard sides
  coupleNightstandsToBeds(blocks, owningRooms, activeWalls, doorZones, base, rawEnvelope);

  // 5. Final 10mm drafting snap
  for (const item of blocks) {
    item.insert_point = [
      Math.round(item.insert_point[0] / 10) * 10,
      Math.round(item.insert_point[1] / 10) * 10,
    ];
  }

  // Hard-block new_openings cut into load-bearing walls
  const safeNewOpenings = (proposal.new_openings || []).filter((op) => {
    if (!op) return false;
    const w = wallMap.get(op.wall_id);
    return !w || !w.is_load_bearing;
  });

  return {
    ...proposal,
    demolished_walls: safeDemolished,
    new_walls: safeNewWalls,
    new_openings: safeNewOpenings,
    furniture_blocks: blocks,
  };
}
