import {
  type BaseStructure,
  type DesignProposal,
  type FurnitureBlock,
  type Point2D,
  type PostRenovationRoom,
  type Room,
  type RoomFunctionKind,
  type Wall,
  polygonAreaM2,
  polygonCentroid,
} from '../shared/bimSchema';
import {
  type ActiveWallSegment,
  getActiveOpenings,
  getActiveWallSegments,
} from './wallGeometry';

export type { ActiveWallSegment };

export function collectActiveSolidWalls(
  base: BaseStructure,
  proposal: DesignProposal | null
): ActiveWallSegment[] {
  return getActiveWallSegments(base, proposal, { includeNewWalls: true });
}

export function pointInPolygon2D(pt: Point2D, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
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

export function classifyRoomFunction(label: string, furnitureInRoom: FurnitureBlock[] = []): RoomFunctionKind {
  const txt = label.trim();
  const hasKitchenWord = txt.includes('厨') || txt.includes('灶');
  const hasLivingWord = txt.includes('客') || txt.includes('厅');
  const hasDiningWord = txt.includes('餐');
  if (txt.includes('LDK') || (hasLivingWord && hasKitchenWord)) return 'ldk';
  if (txt.includes('卫') || txt.includes('浴') || txt.includes('厕') || txt.includes('洗')) return 'bathroom';
  if (hasKitchenWord) return 'kitchen';
  if (txt.includes('阳') || txt.includes('露台') || txt.includes('家政')) return 'balcony';
  if (txt.includes('玄') || txt.includes('门厅') || txt.includes('入户')) return 'entry';
  if (txt.includes('过道') || txt.includes('走道') || txt.includes('走廊')) return 'corridor';
  if (txt.includes('书') || txt.includes('办公')) return 'study';
  if (txt.includes('衣帽') || txt.includes('储')) return 'storage';
  if (txt.includes('卧') || txt.includes('儿童') || txt.includes('长辈') || txt.includes('次卧') || txt.includes('主卧')) {
    return 'bedroom';
  }
  if (hasDiningWord && !hasLivingWord) return 'dining';
  if (hasLivingWord) return 'living';

  // Fallback inference from placed furniture blocks
  const names = furnitureInRoom.map((f) => f.block_name.toUpperCase());
  if (names.some((n) => n.includes('TOILET') || n.includes('SHOWER') || n.includes('VANITY'))) return 'bathroom';
  if (names.some((n) => n.includes('KITCHEN') || n.includes('FRIDGE'))) return 'kitchen';
  if (names.some((n) => n.includes('BED'))) return 'bedroom';
  if (names.some((n) => n.includes('SOFA') || n.includes('TV'))) return 'living';
  if (names.some((n) => n.includes('DINING'))) return 'dining';
  if (names.some((n) => n.includes('DESK'))) return 'study';
  return 'living';
}

export function isWetRoomFunction(kind: RoomFunctionKind): boolean {
  return kind === 'bathroom' || kind === 'kitchen' || kind === 'balcony';
}

function clusterSortedCoords(raw: number[], tolMm = 90): number[] {
  if (raw.length === 0) return [];
  const sorted = [...raw].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = clusters[clusters.length - 1];
    if (sorted[i] - cur[cur.length - 1] <= tolMm) {
      cur.push(sorted[i]);
    } else {
      clusters.push([sorted[i]]);
    }
  }
  return clusters.map((c) => Math.round(c.reduce((s, v) => s + v, 0) / c.length));
}

function segmentBlocksVerticalEdge(
  x: number,
  y1: number,
  y2: number,
  walls: ActiveWallSegment[],
  tolMm = 110
): boolean {
  const midY = (y1 + y2) / 2;
  const edgeLen = Math.abs(y2 - y1);
  if (edgeLen < 10) return false;
  for (const w of walls) {
    const isVert = Math.abs(w.start[0] - w.end[0]) <= 120;
    if (!isVert) continue;
    const wx = (w.start[0] + w.end[0]) / 2;
    if (Math.abs(wx - x) > Math.max(tolMm, w.thickness / 2 + 40)) continue;
    const wMinY = Math.min(w.start[1], w.end[1]) - 60;
    const wMaxY = Math.max(w.start[1], w.end[1]) + 60;
    if (midY >= wMinY && midY <= wMaxY) {
      const overlap = Math.min(Math.max(y1, y2), wMaxY) - Math.max(Math.min(y1, y2), wMinY);
      if (overlap >= edgeLen * 0.55) return true;
    }
  }
  return false;
}

function segmentBlocksHorizontalEdge(
  y: number,
  x1: number,
  x2: number,
  walls: ActiveWallSegment[],
  tolMm = 110
): boolean {
  const midX = (x1 + x2) / 2;
  const edgeLen = Math.abs(x2 - x1);
  if (edgeLen < 10) return false;
  for (const w of walls) {
    const isHoriz = Math.abs(w.start[1] - w.end[1]) <= 120;
    if (!isHoriz) continue;
    const wy = (w.start[1] + w.end[1]) / 2;
    if (Math.abs(wy - y) > Math.max(tolMm, w.thickness / 2 + 40)) continue;
    const wMinX = Math.min(w.start[0], w.end[0]) - 60;
    const wMaxX = Math.max(w.start[0], w.end[0]) + 60;
    if (midX >= wMinX && midX <= wMaxX) {
      const overlap = Math.min(Math.max(x1, x2), wMaxX) - Math.max(Math.min(x1, x2), wMinX);
      if (overlap >= edgeLen * 0.55) return true;
    }
  }
  return false;
}

/**
 * Traces the outer boundary orthogonal polygon of a 4-connected cluster of grid cells
 * and simplifies collinear consecutive vertices.
 */
function traceCellClusterPolygon(
  cells: Array<[number, number]>,
  xs: number[],
  ys: number[]
): Point2D[] {
  const cellSet = new Set(cells.map(([ix, iy]) => `${ix},${iy}`));
  // Collect directed boundary half-edges (CW around interior in screen Y-down coordinates)
  interface DirEdge {
    from: [number, number];
    to: [number, number];
  }
  const edges: DirEdge[] = [];

  for (const [ix, iy] of cells) {
    // Top edge: (ix, iy) -> (ix+1, iy)
    if (!cellSet.has(`${ix},${iy - 1}`)) {
      edges.push({ from: [ix, iy], to: [ix + 1, iy] });
    }
    // Right edge: (ix+1, iy) -> (ix+1, iy+1)
    if (!cellSet.has(`${ix + 1},${iy}`)) {
      edges.push({ from: [ix + 1, iy], to: [ix + 1, iy + 1] });
    }
    // Bottom edge: (ix+1, iy+1) -> (ix, iy+1)
    if (!cellSet.has(`${ix},${iy + 1}`)) {
      edges.push({ from: [ix + 1, iy + 1], to: [ix, iy + 1] });
    }
    // Left edge: (ix, iy+1) -> (ix, iy)
    if (!cellSet.has(`${ix - 1},${iy}`)) {
      edges.push({ from: [ix, iy + 1], to: [ix, iy] });
    }
  }

  if (edges.length === 0) return [];

  const outgoing = new Map<string, DirEdge[]>();
  for (const e of edges) {
    const k = `${e.from[0]},${e.from[1]}`;
    const list = outgoing.get(k) || [];
    list.push(e);
    outgoing.set(k, list);
  }

  // Extract all closed loops and keep the largest-area outer loop
  const used = new Set<DirEdge>();
  let bestPoly: Point2D[] = [];
  let bestArea = -1;

  for (const startEdge of edges) {
    if (used.has(startEdge)) continue;
    const loopIndices: [number, number][] = [];
    let cur: DirEdge | undefined = startEdge;
    let guard = 0;

    while (cur && !used.has(cur) && guard < 2000) {
      const active: DirEdge = cur;
      guard++;
      used.add(active);
      loopIndices.push(active.from);
      const nextKey: string = `${active.to[0]},${active.to[1]}`;
      const cands: DirEdge[] = (outgoing.get(nextKey) || []).filter((e) => !used.has(e));
      if (cands.length === 0) break;
      if (cands.length === 1) {
        cur = cands[0];
      } else {
        // Prefer turning right (outermost boundary)
        const dx: number = active.to[0] - active.from[0];
        const dy: number = active.to[1] - active.from[1];
        const nextEdge: DirEdge =
          cands.find((c: DirEdge): boolean => {
            const ndx = c.to[0] - c.from[0];
            const ndy = c.to[1] - c.from[1];
            return dx * ndy - dy * ndx > 0;
          }) || cands[0];
        cur = nextEdge;
      }
    }

    if (loopIndices.length >= 4) {
      const worldPts: Point2D[] = loopIndices.map(([gx, gy]) => [xs[gx], ys[gy]]);
      const simplified = simplifyOrthogonalPolygon(worldPts);
      const area = polygonAreaM2(simplified);
      if (area > bestArea) {
        bestArea = area;
        bestPoly = simplified;
      }
    }
  }

  return bestPoly;
}

function simplifyOrthogonalPolygon(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const collinearX = Math.abs(prev[0] - curr[0]) < 1 && Math.abs(curr[0] - next[0]) < 1;
    const collinearY = Math.abs(prev[1] - curr[1]) < 1 && Math.abs(curr[1] - next[1]) < 1;
    if (!collinearX && !collinearY) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

function resolveRoomElevationMm(
  rawElev: number | undefined,
  elevSource: 'extracted' | 'estimated' | 'verified' | undefined,
  fnKind: RoomFunctionKind
): { elevation_mm: number; elevation_source: 'extracted' | 'estimated' | 'verified' } {
  const isFiniteVal = typeof rawElev === 'number' && Number.isFinite(rawElev);
  if (isFiniteVal && (rawElev !== 0 || elevSource === 'verified' || elevSource === 'extracted')) {
    return {
      elevation_mm: rawElev,
      elevation_source: elevSource || 'extracted',
    };
  }
  if (isFiniteVal && rawElev === 0 && elevSource === 'estimated') {
    return { elevation_mm: 0, elevation_source: 'estimated' };
  }
  if (fnKind === 'bathroom') {
    return { elevation_mm: -20, elevation_source: 'estimated' };
  }
  return {
    elevation_mm: isFiniteVal ? rawElev : 0,
    elevation_source: elevSource || 'estimated',
  };
}

function fallbackFromBaseRooms(
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  return base.rooms.map((r) => {
    const furns = (proposal?.furniture_blocks || []).filter((f) =>
      pointInPolygon2D(f.insert_point, r.polygon)
    );
    const fn = classifyRoomFunction(r.original_label, furns);
    const wet = isWetRoomFunction(fn);
    const elev = resolveRoomElevationMm(r.elevation_mm, r.elevation_source, fn);
    return {
      id: r.id,
      label: r.original_label,
      function_kind: fn,
      polygon: r.polygon,
      area_m2: Number(polygonAreaM2(r.polygon).toFixed(2)),
      elevation_mm: elev.elevation_mm,
      elevation_source: elev.elevation_source,
      base_room_ids: [r.id],
      is_wet_zone: wet,
      source: 'fallback_base',
      ...(r.finish_offset ? { finish_offset: { ...r.finish_offset } } : {}),
    };
  });
}

function pointToSegmentDistance(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

function pointToPolygonBoundaryDistance(pt: Point2D, poly: Point2D[]): number {
  if (poly.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToSegmentDistance(pt, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Balconies are wet/exterior-envelope zones and must remain enclosed even when the
 * source CAD omits a wall segment between two collinear facade wall stubs.
 * Adds a virtual closure only for gaps that:
 *   - sit on a balcony base-room boundary,
 *   - are not covered by any base wall (including intentionally demolished walls),
 *   - do not overlap any active opening span.
 */
function appendBalconyBoundaryGapClosures(
  walls: Wall[],
  activeWalls: ActiveWallSegment[],
  base: BaseStructure,
  activeOpenings: ReturnType<typeof getActiveOpenings>
): void {
  const balconyRooms = base.rooms.filter((r) => {
    const kind = classifyRoomFunction(r.original_label || '');
    return kind === 'balcony' || r.room_type === 'balcony';
  });
  if (balconyRooms.length === 0 || activeWalls.length < 2) return;

  const baseWallCovered = (pt: Point2D): boolean =>
    base.walls.some((w) => pointToSegmentDistance(pt, w.start, w.end) <= Math.max(150, w.thickness / 2 + 80));

  const openingOverlapsGap = (g0: Point2D, g1: Point2D, gapLen: number): boolean => {
    const gx = (g1[0] - g0[0]) / Math.max(1, gapLen);
    const gy = (g1[1] - g0[1]) / Math.max(1, gapLen);
    const gMid: Point2D = [(g0[0] + g1[0]) * 0.5, (g0[1] + g1[1]) * 0.5];
    for (const item of activeOpenings) {
      const hw = item.hostWall;
      const wLen = Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]);
      if (wLen < 10) continue;
      const wx = (hw.end[0] - hw.start[0]) / wLen;
      const wy = (hw.end[1] - hw.start[1]) / wLen;
      if (Math.abs(wx * gx + wy * gy) < 0.97) continue;
      const perp = Math.abs((gMid[0] - hw.start[0]) * -wy + (gMid[1] - hw.start[1]) * wx);
      if (perp > Math.max(180, hw.thickness + 60)) continue;
      const op = item.opening;
      const o0 = op.offset_from_start;
      const o1 = op.offset_from_start + op.width;
      const t0 = (hw.start[0] - g0[0]) * gx + (hw.start[1] - g0[1]) * gy;
      const t1 = t0 + wx * gx * wLen + wy * gy * wLen;
      // Host wall projected span on gap axis; only consider opening portion
      const s0 = t0 + Math.min(wx * gx, wy * gy) * 0;
      const dirSign = wx * gx + wy * gy >= 0 ? 1 : -1;
      const hostStartT = t0;
      const opStartT = hostStartT + dirSign * o0;
      const opEndT = hostStartT + dirSign * o1;
      const ov = Math.min(gapLen, Math.max(opStartT, opEndT)) - Math.max(0, Math.min(opStartT, opEndT));
      void s0;
      if (ov > 80) return true;
    }
    return false;
  };

  let closeCount = 1;
  const addedKeys = new Set<string>();

  for (let i = 0; i < activeWalls.length; i++) {
    const a = activeWalls[i];
    const lenA = Math.hypot(a.end[0] - a.start[0], a.end[1] - a.start[1]);
    if (lenA < 80) continue;
    const ux = (a.end[0] - a.start[0]) / lenA;
    const uy = (a.end[1] - a.start[1]) / lenA;

    for (let j = i + 1; j < activeWalls.length; j++) {
      const b = activeWalls[j];
      if (a.id === b.id) continue;
      const lenB = Math.hypot(b.end[0] - b.start[0], b.end[1] - b.start[1]);
      if (lenB < 80) continue;
      const vx = (b.end[0] - b.start[0]) / lenB;
      const vy = (b.end[1] - b.start[1]) / lenB;
      if (Math.abs(ux * vx + uy * vy) < 0.985) continue;

      const perpB = Math.abs((b.start[0] - a.start[0]) * -uy + (b.start[1] - a.start[1]) * ux);
      if (perpB > 110) continue;

      const tB0 = (b.start[0] - a.start[0]) * ux + (b.start[1] - a.start[1]) * uy;
      const tB1 = (b.end[0] - a.start[0]) * ux + (b.end[1] - a.start[1]) * uy;
      const bMin = Math.min(tB0, tB1);
      const bMax = Math.max(tB0, tB1);

      let g0: Point2D;
      let g1: Point2D;
      if (bMin >= lenA) {
        const gap = bMin - lenA;
        if (gap < 80 || gap > 3500) continue;
        g0 = a.end;
        g1 = tB0 <= tB1 ? b.start : b.end;
      } else if (bMax <= 0) {
        const gap = -bMax;
        if (gap < 80 || gap > 3500) continue;
        const bNearest = tB0 >= tB1 ? b.start : b.end;
        g0 = bNearest;
        g1 = a.start;
      } else {
        continue;
      }

      const gapLen = Math.hypot(g1[0] - g0[0], g1[1] - g0[1]);
      if (gapLen < 80 || gapLen > 3500) continue;

      const mid: Point2D = [(g0[0] + g1[0]) * 0.5, (g0[1] + g1[1]) * 0.5];
      const nearBalcony = balconyRooms.some(
        (r) => pointToPolygonBoundaryDistance(mid, r.polygon) <= 240
      );
      if (!nearBalcony) continue;

      // Sample gap: do not close if covered by any base wall (active or demolished) or opening.
      const coveredByBaseWall = [0.2, 0.5, 0.8].some((f) =>
        baseWallCovered([g0[0] + (g1[0] - g0[0]) * f, g0[1] + (g1[1] - g0[1]) * f])
      );
      if (coveredByBaseWall) continue;
      if (openingOverlapsGap(g0, g1, gapLen)) continue;

      const key = `${Math.round(mid[0] / 50)}:${Math.round(mid[1] / 50)}`;
      if (addedKeys.has(key)) continue;
      const alreadyCovered = walls.some((w) => {
        const wLen = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);
        if (wLen < 40) return false;
        const wx = (w.end[0] - w.start[0]) / wLen;
        const wy = (w.end[1] - w.start[1]) / wLen;
        if (Math.abs(wx * ux + wy * uy) < 0.97) return false;
        const wMid: Point2D = [(w.start[0] + w.end[0]) * 0.5, (w.start[1] + w.end[1]) * 0.5];
        return pointToSegmentDistance(wMid, g0, g1) < 40 && wLen > gapLen * 0.5;
      });
      if (alreadyCovered) continue;

      addedKeys.add(key);
      walls.push({
        id: `__balcony_boundary_close_${closeCount++}`,
        start: [Math.round(g0[0]), Math.round(g0[1])],
        end: [Math.round(g1[0]), Math.round(g1[1])],
        thickness: Math.max(a.thickness, b.thickness),
        is_load_bearing: false,
        demolishable: false,
      });
    }
  }
}

function buildPlanarWallSegmentsForReconstruction(
  base: BaseStructure,
  proposal: DesignProposal | null,
  activeWalls: ActiveWallSegment[]
): Wall[] {
  const walls: Wall[] = activeWalls.map((w) => ({
    id: w.id,
    start: w.start,
    end: w.end,
    thickness: w.thickness,
    is_load_bearing: w.is_load_bearing,
    demolishable: w.demolishable,
  }));

  // Add virtual closure segments across surviving/new door openings (excluding archways)
  // so split wall stubs on either side of a doorway still form a closed room cycle.
  const activeOpenings = getActiveOpenings(base, proposal, { includeNewOpenings: true });
  for (const item of activeOpenings) {
    const op = item.opening;
    if (op.type !== 'door' && op.type !== 'entry_door' && op.type !== 'sliding_door') {
      continue;
    }
    const hw = item.hostWall;
    const len = Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]);
    if (len < 10) continue;
    const ux = (hw.end[0] - hw.start[0]) / len;
    const uy = (hw.end[1] - hw.start[1]) / len;
    const s0 = Math.max(0, op.offset_from_start - 40);
    const s1 = Math.min(len, op.offset_from_start + op.width + 40);
    if (s1 - s0 < 80) continue;
    walls.push({
      id: `__portal_close_${op.id}`,
      start: [hw.start[0] + ux * s0, hw.start[1] + uy * s0],
      end: [hw.start[0] + ux * s1, hw.start[1] + uy * s1],
      thickness: hw.thickness,
      is_load_bearing: false,
      demolishable: false,
    });
  }

  appendBalconyBoundaryGapClosures(walls, activeWalls, base, activeOpenings);

  return walls;
}

const EXTERIOR_WINDOW_TYPES = new Set(['window', 'bay_window', 'french_window']);

function faceTouchesExteriorWindow(poly: Point2D[], base: BaseStructure): boolean {
  for (const op of base.openings || []) {
    if (!EXTERIOR_WINDOW_TYPES.has(op.type)) continue;
    const wall = base.walls.find((w) => w.id === op.wall_id);
    if (!wall) continue;
    const len = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    if (len < 1) continue;
    const s = op.offset_from_start + op.width * 0.5;
    const mid: Point2D = [
      wall.start[0] + ((wall.end[0] - wall.start[0]) / len) * s,
      wall.start[1] + ((wall.end[1] - wall.start[1]) / len) * s,
    ];
    if (pointToPolygonBoundaryDistance(mid, poly) <= Math.max(120, wall.thickness / 2 + 80)) {
      return true;
    }
  }
  return false;
}

/**
 * When a private room (bedroom/study) is partitioned into multiple post-renovation
 * faces sharing the same dominant base room, only the largest face keeps the
 * original sleeping label. Any smaller, windowless child piece carved by new
 * partitions is semantically a walk-in closet / storage room — not a second bedroom
 * (which would otherwise receive a duplicate bed/tatami layout in Stage 2).
 */
export function applySubdividedPrivateRoomLabels(
  rooms: PostRenovationRoom[],
  base: BaseStructure
): void {
  const piecesByBase = new Map<string, PostRenovationRoom[]>();
  for (const room of rooms) {
    const ids = room.base_room_ids ?? [];
    if (ids.length === 0) continue;
    const dominantBaseId = ids[0];
    const baseRoom = base.rooms.find((r) => r.id === dominantBaseId);
    if (!baseRoom) continue;
    const baseFn = classifyRoomFunction(baseRoom.original_label || '', []);
    if (baseFn !== 'bedroom' && baseFn !== 'study') continue;
    const list = piecesByBase.get(dominantBaseId) ?? [];
    list.push(room);
    piecesByBase.set(dominantBaseId, list);
  }

  for (const [baseId, pieces] of piecesByBase) {
    if (pieces.length < 2) continue;
    const baseRoom = base.rooms.find((r) => r.id === baseId);
    if (!baseRoom) continue;
    const baseFn = classifyRoomFunction(baseRoom.original_label || '', []);
    const totalArea = pieces.reduce((sum, p) => sum + p.area_m2, 0);
    if (totalArea < 1) continue;
    const main = pieces.reduce((best, p) => (p.area_m2 > best.area_m2 ? p : best), pieces[0]);

    for (const piece of pieces) {
      if (piece === main) continue;
      if (piece.area_m2 / totalArea > 0.45) continue;
      if (piece.area_m2 > 12) continue;
      if (faceTouchesExteriorWindow(piece.polygon, base)) continue;
      const label = baseFn === 'bedroom' ? '衣帽间' : '储物间';
      piece.label = label;
      piece.function_kind = classifyRoomFunction(label, []);
      piece.is_wet_zone = isWetRoomFunction(piece.function_kind);
    }
  }
}

function mapFacePolygonsToPostRooms(
  faces: Point2D[][],
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  // Deterministic ordering by centroid (top-to-bottom, left-to-right)
  const ordered = faces
    .map((poly) => ({ poly, areaM2: polygonAreaM2(poly), centroid: polygonCentroid(poly) }))
    .filter((f) => f.poly.length >= 3 && f.areaM2 >= 1.1)
    .sort((a, b) => {
      const dy = Math.round(a.centroid[1] / 500) - Math.round(b.centroid[1] / 500);
      if (dy !== 0) return dy;
      return a.centroid[0] - b.centroid[0];
    });

  const reconstructed: PostRenovationRoom[] = [];
  let seq = 1;

  for (const { poly, areaM2, centroid } of ordered) {
    // Estimate overlapped area with each base room via adaptive interior grid sampling
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }

    const spanX = Math.max(100, maxX - minX);
    const spanY = Math.max(100, maxY - minY);
    const step = Math.max(80, Math.min(250, Math.round(Math.max(spanX, spanY) / 14)));
    const cellAreaM2 = (step * step) / 1_000_000;

    const baseHits = new Map<
      string,
      {
        id: string;
        label: string;
        weight: number;
        elevation_mm: number;
        elevation_source?: 'extracted' | 'estimated' | 'verified';
        finish_offset?: BaseStructure['rooms'][number]['finish_offset'];
      }
    >();

    for (let x = minX + step * 0.5; x < maxX; x += step) {
      for (let y = minY + step * 0.5; y < maxY; y += step) {
        const pt: Point2D = [x, y];
        if (!pointInPolygon2D(pt, poly)) continue;
        for (const br of base.rooms) {
          if (pointInPolygon2D(pt, br.polygon)) {
            const prev = baseHits.get(br.id);
            baseHits.set(br.id, {
              id: br.id,
              label: br.original_label,
              weight: (prev?.weight || 0) + cellAreaM2,
              elevation_mm: br.elevation_mm,
              elevation_source: br.elevation_source,
              finish_offset: br.finish_offset,
            });
            break;
          }
        }
      }
    }

    // Fallback to centroid hit if grid missed narrow sliver
    if (baseHits.size === 0) {
      for (const br of base.rooms) {
        if (pointInPolygon2D(centroid, br.polygon)) {
          baseHits.set(br.id, {
            id: br.id,
            label: br.original_label,
            weight: areaM2,
            elevation_mm: br.elevation_mm,
            elevation_source: br.elevation_source,
            finish_offset: br.finish_offset,
          });
          break;
        }
      }
    }

    const furnInRoom = (proposal?.furniture_blocks || []).filter((f) =>
      pointInPolygon2D(f.insert_point, poly)
    );

    const allHitsSorted = Array.from(baseHits.values()).sort((a, b) => b.weight - a.weight);
    const significantHits = allHitsSorted.filter((h) => h.weight >= Math.min(1.5, areaM2 * 0.18));

    let label = '';
    if (significantHits.length >= 2) {
      const uniqueLabels = Array.from(new Set(significantHits.map((h) => h.label)));
      if (
        uniqueLabels.some((l) => l.includes('客') || l.includes('餐')) &&
        uniqueLabels.some((l) => l.includes('厨'))
      ) {
        label = 'LDK 客餐厨公区';
      } else {
        label = uniqueLabels.slice(0, 2).join('/');
      }
    } else if (significantHits.length === 1) {
      label = significantHits[0].label;
    } else {
      const fn = classifyRoomFunction('', furnInRoom);
      const defaultName: Record<RoomFunctionKind, string> = {
        living: '客厅',
        dining: '餐厅',
        ldk: 'LDK 公区',
        bedroom: '卧室',
        study: '书房',
        kitchen: '厨房',
        bathroom: '卫生间',
        balcony: '阳台',
        entry: '玄关',
        corridor: '过道',
        storage: '衣帽储物间',
      };
      label = defaultName[fn];
    }

    const fnKind = classifyRoomFunction(label, furnInRoom);
    const wet = isWetRoomFunction(fnKind);
    const dominantHit = significantHits[0] || allHitsSorted[0];
    const linkedBaseIds = (significantHits.length > 0 ? significantHits : allHitsSorted).map(
      (h) => h.id
    );
    const resolvedElev = dominantHit
      ? resolveRoomElevationMm(dominantHit.elevation_mm, dominantHit.elevation_source, fnKind)
      : {
          elevation_mm: fnKind === 'bathroom' ? -20 : 0,
          elevation_source: 'estimated' as const,
        };

    reconstructed.push({
      id: `pr_${String(seq++).padStart(2, '0')}`,
      label,
      function_kind: fnKind,
      polygon: poly,
      area_m2: Number(areaM2.toFixed(2)),
      elevation_mm: resolvedElev.elevation_mm,
      elevation_source: resolvedElev.elevation_source,
      base_room_ids: linkedBaseIds,
      is_wet_zone: wet,
      source: 'reconstructed',
      ...(dominantHit?.finish_offset ? { finish_offset: { ...dominantHit.finish_offset } } : {}),
    });
  }

  applySubdividedPrivateRoomLabels(reconstructed, base);
  return reconstructed;
}

function applyOverMergeGuard(
  reconstructed: PostRenovationRoom[],
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  const baseAsPost = fallbackFromBaseRooms(base, proposal);
  const usedBaseIds = new Set<string>();
  const resolved: PostRenovationRoom[] = [];
  const isCoreKind = (k: RoomFunctionKind) =>
    k === 'living' || k === 'dining' || k === 'ldk' || k === 'bedroom' || k === 'bathroom';

  for (const pr of reconstructed) {
    const enclosedBase = baseAsPost.filter((br) => {
      if (usedBaseIds.has(br.id)) return false;
      return pointInPolygon2D(polygonCentroid(br.polygon), pr.polygon);
    });
    const bedroomCount = enclosedBase.filter((br) => br.function_kind === 'bedroom').length;
    const bathroomCount = enclosedBase.filter((br) => br.function_kind === 'bathroom').length;
    const distinctCoreKinds = new Set(
      enclosedBase.map((br) => br.function_kind).filter(isCoreKind)
    );
    const hasPrivateCore = bedroomCount > 0 || bathroomCount > 0;
    const isOverMergedBlob =
      enclosedBase.length >= 2 &&
      (bedroomCount >= 2 || bathroomCount >= 2 || (hasPrivateCore && distinctCoreKinds.size >= 2));

    if (isOverMergedBlob) {
      for (const br of enclosedBase) {
        usedBaseIds.add(br.id);
        resolved.push(br);
      }
    } else {
      for (const br of enclosedBase) usedBaseIds.add(br.id);
      resolved.push(pr);
    }
  }

  return resolved.length > 0 ? resolved : baseAsPost;
}

/**
 * Post-Renovation Topological Room Polygonization Engine.
 * Primary path: Planar half-edge minimal cycle extraction with virtual doorway closure
 * (natively supports both 90-degree orthogonal walls and 45-degree oblique/irregular layouts).
 * Fallback path: Legacy orthogonal grid flood-fill when wall skeletons have unclosed gaps.
 */
export function reconstructPostRenovationRooms(
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  const walls = collectActiveSolidWalls(base, proposal);
  if (walls.length < 3) {
    return fallbackFromBaseRooms(base, proposal);
  }

  const totalBaseArea = base.rooms.reduce((s, r) => s + polygonAreaM2(r.polygon), 0);

  // 1. Primary path: Planar half-edge face extraction (supports orthogonal + oblique walls)
  const planarWalls = buildPlanarWallSegmentsForReconstruction(base, proposal, walls);
  const halfEdgeFaces = extractMinimalRoomPolygonsFromWalls(planarWalls, 55);
  if (halfEdgeFaces.length > 0) {
    const halfEdgeRooms = mapFacePolygonsToPostRooms(halfEdgeFaces, base, proposal);
    const totalHalfEdgeArea = halfEdgeRooms.reduce((s, r) => s + r.area_m2, 0);
    if (
      halfEdgeRooms.length > 0 &&
      (totalBaseArea <= 15 || totalHalfEdgeArea >= totalBaseArea * 0.45)
    ) {
      return applyOverMergeGuard(halfEdgeRooms, base, proposal);
    }
  }

  if (walls.length < 4) {
    return fallbackFromBaseRooms(base, proposal);
  }

  // 2. Fallback path: Orthogonal grid flood-fill for gapped orthogonal plans
  const rawXs: number[] = [];
  const rawYs: number[] = [];
  for (const w of walls) {
    rawXs.push(w.start[0], w.end[0]);
    rawYs.push(w.start[1], w.end[1]);
  }
  const xs = clusterSortedCoords(rawXs, 95);
  const ys = clusterSortedCoords(rawYs, 95);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  if (nx < 1 || ny < 1 || nx > 60 || ny > 60) {
    return fallbackFromBaseRooms(base, proposal);
  }

  // Build blocked edge grids:
  // vBlocked[ix][iy] = vertical grid edge at x = xs[ix] between ys[iy] and ys[iy+1]
  // hBlocked[ix][iy] = horizontal grid edge at y = ys[iy] between xs[ix] and xs[ix+1]
  const vBlocked: boolean[][] = Array.from({ length: xs.length }, (_, ix) =>
    Array.from({ length: ny }, (_, iy) => segmentBlocksVerticalEdge(xs[ix], ys[iy], ys[iy + 1], walls))
  );
  const hBlocked: boolean[][] = Array.from({ length: nx }, (_, ix) =>
    Array.from({ length: ys.length }, (_, iy) => segmentBlocksHorizontalEdge(ys[iy], xs[ix], xs[ix + 1], walls))
  );

  // Mark exterior cells via BFS starting from outside border edges that are not blocked by walls
  const isExterior: boolean[][] = Array.from({ length: nx }, () => Array(ny).fill(false));
  const queue: [number, number][] = [];

  for (let ix = 0; ix < nx; ix++) {
    if (!hBlocked[ix][0] && !isExterior[ix][0]) {
      isExterior[ix][0] = true;
      queue.push([ix, 0]);
    }
    if (!hBlocked[ix][ny] && !isExterior[ix][ny - 1]) {
      isExterior[ix][ny - 1] = true;
      queue.push([ix, ny - 1]);
    }
  }
  for (let iy = 0; iy < ny; iy++) {
    if (!vBlocked[0][iy] && !isExterior[0][iy]) {
      isExterior[0][iy] = true;
      queue.push([0, iy]);
    }
    if (!vBlocked[nx][iy] && !isExterior[nx - 1][iy]) {
      isExterior[nx - 1][iy] = true;
      queue.push([nx - 1, iy]);
    }
  }

  while (queue.length > 0) {
    const [cx, cy] = queue.shift()!;
    // Left
    if (cx > 0 && !vBlocked[cx][cy] && !isExterior[cx - 1][cy]) {
      isExterior[cx - 1][cy] = true;
      queue.push([cx - 1, cy]);
    }
    // Right
    if (cx < nx - 1 && !vBlocked[cx + 1][cy] && !isExterior[cx + 1][cy]) {
      isExterior[cx + 1][cy] = true;
      queue.push([cx + 1, cy]);
    }
    // Up
    if (cy > 0 && !hBlocked[cx][cy] && !isExterior[cx][cy - 1]) {
      isExterior[cx][cy - 1] = true;
      queue.push([cx, cy - 1]);
    }
    // Down
    if (cy < ny - 1 && !hBlocked[cx][cy + 1] && !isExterior[cx][cy + 1]) {
      isExterior[cx][cy + 1] = true;
      queue.push([cx, cy + 1]);
    }
  }

  // Group remaining interior cells into 4-connected rooms
  const visited: boolean[][] = Array.from({ length: nx }, () => Array(ny).fill(false));
  const reconstructed: PostRenovationRoom[] = [];
  let seq = 1;

  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      if (isExterior[ix][iy] || visited[ix][iy]) continue;
      const cluster: [number, number][] = [];
      const q: [number, number][] = [[ix, iy]];
      visited[ix][iy] = true;

      while (q.length > 0) {
        const [cx, cy] = q.shift()!;
        cluster.push([cx, cy]);
        if (cx > 0 && !vBlocked[cx][cy] && !isExterior[cx - 1][cy] && !visited[cx - 1][cy]) {
          visited[cx - 1][cy] = true;
          q.push([cx - 1, cy]);
        }
        if (cx < nx - 1 && !vBlocked[cx + 1][cy] && !isExterior[cx + 1][cy] && !visited[cx + 1][cy]) {
          visited[cx + 1][cy] = true;
          q.push([cx + 1, cy]);
        }
        if (cy > 0 && !hBlocked[cx][cy] && !isExterior[cx][cy - 1] && !visited[cx][cy - 1]) {
          visited[cx][cy - 1] = true;
          q.push([cx, cy - 1]);
        }
        if (cy < ny - 1 && !hBlocked[cx][cy + 1] && !isExterior[cx][cy + 1] && !visited[cx][cy + 1]) {
          visited[cx][cy + 1] = true;
          q.push([cx, cy + 1]);
        }
      }

      const poly = traceCellClusterPolygon(cluster, xs, ys);
      const areaM2 = polygonAreaM2(poly);
      if (poly.length < 3 || areaM2 < 1.1) continue;

      // Determine semantic room identity & elevation from overlapped base rooms + contained furniture
      const baseHits = new Map<
        string,
        {
          id: string;
          label: string;
          weight: number;
          elevation_mm: number;
          elevation_source?: 'extracted' | 'estimated' | 'verified';
          finish_offset?: BaseStructure['rooms'][number]['finish_offset'];
        }
      >();
      for (const [cx, cy] of cluster) {
        const cellMid: Point2D = [(xs[cx] + xs[cx + 1]) / 2, (ys[cy] + ys[cy + 1]) / 2];
        const cellArea = ((xs[cx + 1] - xs[cx]) * (ys[cy + 1] - ys[cy])) / 1_000_000;
        for (const br of base.rooms) {
          if (pointInPolygon2D(cellMid, br.polygon)) {
            const prev = baseHits.get(br.id);
            baseHits.set(br.id, {
              id: br.id,
              label: br.original_label,
              weight: (prev?.weight || 0) + cellArea,
              elevation_mm: br.elevation_mm,
              elevation_source: br.elevation_source,
              finish_offset: br.finish_offset,
            });
            break;
          }
        }
      }

      const furnInRoom = (proposal?.furniture_blocks || []).filter((f) =>
        pointInPolygon2D(f.insert_point, poly)
      );

      const allHitsSorted = Array.from(baseHits.values()).sort((a, b) => b.weight - a.weight);
      const significantHits = allHitsSorted.filter((h) => h.weight >= Math.min(1.5, areaM2 * 0.18));

      let label = '';
      if (significantHits.length >= 2) {
        const uniqueLabels = Array.from(new Set(significantHits.map((h) => h.label)));
        if (
          uniqueLabels.some((l) => l.includes('客') || l.includes('餐')) &&
          uniqueLabels.some((l) => l.includes('厨'))
        ) {
          label = 'LDK 客餐厨公区';
        } else {
          label = uniqueLabels.slice(0, 2).join('/');
        }
      } else if (significantHits.length === 1) {
        label = significantHits[0].label;
      } else {
        // Infer from furniture or fallback nearest base room
        const fn = classifyRoomFunction('', furnInRoom);
        const defaultName: Record<RoomFunctionKind, string> = {
          living: '客厅',
          dining: '餐厅',
          ldk: 'LDK 公区',
          bedroom: '卧室',
          study: '书房',
          kitchen: '厨房',
          bathroom: '卫生间',
          balcony: '阳台',
          entry: '玄关',
          corridor: '过道',
          storage: '衣帽储物间',
        };
        label = defaultName[fn];
      }

      const fnKind = classifyRoomFunction(label, furnInRoom);
      const wet = isWetRoomFunction(fnKind);
      const dominantHit = significantHits[0] || allHitsSorted[0];
      const linkedBaseIds = (significantHits.length > 0 ? significantHits : allHitsSorted).map(
        (h) => h.id
      );
      const resolvedElev = dominantHit
        ? resolveRoomElevationMm(dominantHit.elevation_mm, dominantHit.elevation_source, fnKind)
        : {
            elevation_mm: fnKind === 'bathroom' ? -20 : 0,
            elevation_source: 'estimated' as const,
          };
      reconstructed.push({
        id: `pr_${String(seq++).padStart(2, '0')}`,
        label,
        function_kind: fnKind,
        polygon: poly,
        area_m2: Number(areaM2.toFixed(2)),
        elevation_mm: resolvedElev.elevation_mm,
        elevation_source: resolvedElev.elevation_source,
        base_room_ids: linkedBaseIds,
        is_wet_zone: wet,
        source: 'reconstructed',
        ...(dominantHit?.finish_offset ? { finish_offset: { ...dominantHit.finish_offset } } : {}),
      });
    }
  }

  // Sanity guard: if exterior leakage caused too few rooms compared to base structure, fall back gracefully
  const totalReconstructed = reconstructed.reduce((s, r) => s + r.area_m2, 0);
  if (reconstructed.length === 0 || (totalBaseArea > 15 && totalReconstructed < totalBaseArea * 0.45)) {
    return fallbackFromBaseRooms(base, proposal);
  }

  return applyOverMergeGuard(reconstructed, base, proposal);
}

export function findPostRoomAtPoint(
  pt: Point2D,
  rooms: PostRenovationRoom[]
): PostRenovationRoom | null {
  for (const r of rooms) {
    if (pointInPolygon2D(pt, r.polygon)) return r;
  }
  let best: PostRenovationRoom | null = null;
  let bestDist = Infinity;
  for (const r of rooms) {
    const c = polygonCentroid(r.polygon);
    const d = Math.hypot(c[0] - pt[0], c[1] - pt[1]);
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}

// ---- Stage 1 Wall-Driven Planar Face Reconstruction (Orthogonal + Oblique Walls) ----

export interface BaseRoomSeed {
  id: string;
  original_label: string;
  anchor?: Point2D;
  polygon?: Point2D[];
  elevation_mm?: number;
  elevation_source?: 'extracted' | 'estimated' | 'verified';
  adjacent_room_ids?: string[];
  finish_offset?: Room['finish_offset'];
}

function signedPolygonAreaMm2(pts: Point2D[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % n];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function simplifyGeneralPolygon(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const v1x = curr[0] - prev[0];
    const v1y = curr[1] - prev[1];
    const v2x = next[0] - curr[0];
    const v2y = next[1] - curr[1];
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-3 || len2 < 1e-3) continue;
    const crossSin = Math.abs(v1x * v2y - v1y * v2x) / (len1 * len2);
    const dotCos = (v1x * v2x + v1y * v2y) / (len1 * len2);
    // Drop collinear intermediate vertex (same direction)
    if (crossSin < 0.015 && dotCos > 0) continue;
    out.push(curr);
  }
  return out.length >= 3 ? out : pts;
}

function segmentIntersectionParams(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  tolMm = 45
): { ta: number; tb: number } | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const lenA = Math.hypot(dax, day);
  const lenB = Math.hypot(dbx, dby);
  if (lenA < 10 || lenB < 10) return null;

  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-4 * lenA * lenB) {
    // Parallel / collinear: check endpoint projections handled separately
    return null;
  }

  const dx = b1[0] - a1[0];
  const dy = b1[1] - a1[1];
  const ta = (dx * dby - dy * dbx) / denom;
  const tb = (dx * day - dy * dax) / denom;
  const epsA = tolMm / lenA;
  const epsB = tolMm / lenB;
  if (ta >= -epsA && ta <= 1 + epsA && tb >= -epsB && tb <= 1 + epsB) {
    return {
      ta: Math.max(0, Math.min(1, ta)),
      tb: Math.max(0, Math.min(1, tb)),
    };
  }
  return null;
}

function projectPointOnSegmentT(pt: Point2D, a: Point2D, b: Point2D, tolMm = 50): number | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 100) return null;
  const t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq;
  if (t <= 0.005 || t >= 0.995) return null;
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  if (Math.hypot(pt[0] - px, pt[1] - py) <= tolMm) {
    return t;
  }
  return null;
}

/**
 * Extracts all minimal enclosed interior polygons from a planar wall skeleton
 * (supports both 90-degree orthogonal walls and oblique/45-degree walls).
 */
export function extractMinimalRoomPolygonsFromWalls(
  walls: Wall[],
  vertexMergeTolMm = 45
): Point2D[][] {
  if (walls.length < 3) return [];

  const segs: Array<[Point2D, Point2D]> = walls
    .map((w) => [w.start, w.end] as [Point2D, Point2D])
    .filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) >= 80);
  if (segs.length < 3) return [];

  // 1. Collect split parameters on each segment from intersections & T-junction endpoints
  const splitTs: number[][] = segs.map(() => [0, 1]);
  for (let i = 0; i < segs.length; i++) {
    const [a1, a2] = segs[i];
    for (let j = i + 1; j < segs.length; j++) {
      const [b1, b2] = segs[j];
      const hit = segmentIntersectionParams(a1, a2, b1, b2, vertexMergeTolMm);
      if (hit) {
        if (hit.ta > 0.005 && hit.ta < 0.995) splitTs[i].push(hit.ta);
        if (hit.tb > 0.005 && hit.tb < 0.995) splitTs[j].push(hit.tb);
      } else {
        // Also check T-junction / collinear endpoint projections
        for (const pt of [b1, b2]) {
          const t = projectPointOnSegmentT(pt, a1, a2, vertexMergeTolMm);
          if (t !== null) splitTs[i].push(t);
        }
        for (const pt of [a1, a2]) {
          const t = projectPointOnSegmentT(pt, b1, b2, vertexMergeTolMm);
          if (t !== null) splitTs[j].push(t);
        }
      }
    }
  }

  // 2. Build merged vertex table & deduplicated undirected edges
  const vertices: Point2D[] = [];
  const getVertexId = (pt: Point2D): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i][0] - pt[0], vertices[i][1] - pt[1]) <= vertexMergeTolMm) {
        return i;
      }
    }
    vertices.push([Math.round(pt[0]), Math.round(pt[1])]);
    return vertices.length - 1;
  };

  const edgeKeySet = new Set<string>();
  const undirectedEdges: Array<[number, number]> = [];
  const addEdge = (u: number, v: number) => {
    if (u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeKeySet.has(key)) return;
    edgeKeySet.add(key);
    undirectedEdges.push([u, v]);
  };

  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i];
    const ts = [...splitTs[i]].sort((x, y) => x - y);
    const dedupTs: number[] = [ts[0]];
    for (let k = 1; k < ts.length; k++) {
      if (ts[k] - dedupTs[dedupTs.length - 1] > 1e-4) {
        dedupTs.push(ts[k]);
      }
    }
    for (let k = 0; k < dedupTs.length - 1; k++) {
      const t0 = dedupTs[k];
      const t1 = dedupTs[k + 1];
      const p0: Point2D = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
      const p1: Point2D = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 20) continue;
      addEdge(getVertexId(p0), getVertexId(p1));
    }
  }

  // 3. Iteratively prune degree-1 dangling walls (e.g., partial divider stubs)
  const adj = new Map<number, Set<number>>();
  for (const [u, v] of undirectedEdges) {
    if (!adj.has(u)) adj.set(u, new Set());
    if (!adj.has(v)) adj.set(v, new Set());
    adj.get(u)!.add(v);
    adj.get(v)!.add(u);
  }
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const [v, nbrs] of Array.from(adj.entries())) {
      if (nbrs.size <= 1) {
        for (const nb of nbrs) {
          adj.get(nb)?.delete(v);
        }
        adj.delete(v);
        pruned = true;
      }
    }
  }

  // 4. Build directed half-edges sorted by outgoing polar angle (Y-down screen coords)
  interface HalfEdge {
    id: number;
    u: number;
    v: number;
    angle: number;
  }
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, HalfEdge[]>();
  const halfEdgeLookup = new Map<string, HalfEdge>();

  for (const [u, nbrs] of adj.entries()) {
    const [ux, uy] = vertices[u];
    const list: HalfEdge[] = [];
    for (const v of nbrs) {
      const [vx, vy] = vertices[v];
      const he: HalfEdge = {
        id: halfEdges.length,
        u,
        v,
        angle: Math.atan2(vy - uy, vx - ux),
      };
      halfEdges.push(he);
      list.push(he);
      halfEdgeLookup.set(`${u}->${v}`, he);
    }
    list.sort((a, b) => a.angle - b.angle);
    outgoing.set(u, list);
  }

  // 5. Trace minimal cycles; in Y-down coordinates, CW interior faces have positive signed area
  const visitedHe = new Uint8Array(halfEdges.length);
  const faces: Point2D[][] = [];

  for (const startHe of halfEdges) {
    if (visitedHe[startHe.id]) continue;
    const loopVerts: number[] = [];
    let cur: HalfEdge | undefined = startHe;
    let guard = 0;
    let closed = false;

    while (cur && guard < 1000) {
      guard++;
      if (visitedHe[cur.id]) {
        closed = cur.id === startHe.id;
        break;
      }
      visitedHe[cur.id] = 1;
      loopVerts.push(cur.u);

      const nbrList = outgoing.get(cur.v);
      const rev = halfEdgeLookup.get(`${cur.v}->${cur.u}`);
      if (!nbrList || !rev || nbrList.length < 2) break;
      const revIdx = nbrList.findIndex((e) => e.id === rev.id);
      if (revIdx < 0) break;
      const nextIdx = (revIdx - 1 + nbrList.length) % nbrList.length;
      cur = nbrList[nextIdx];
    }

    if (!closed || loopVerts.length < 3) continue;
    const rawPoly: Point2D[] = loopVerts.map((vid) => [vertices[vid][0], vertices[vid][1]]);
    const signedAreaMm2 = signedPolygonAreaMm2(rawPoly);
    // Only keep minimal interior faces (positive signed area >= 0.6 m2); outer unbounded loop has negative area
    if (signedAreaMm2 <= 600_000) continue;

    const simplified = simplifyGeneralPolygon(rawPoly);
    if (simplified.length >= 3 && polygonAreaM2(simplified) >= 0.6) {
      faces.push(simplified);
    }
  }

  return faces;
}

function clipPolygonAxisHalfPlane(
  poly: Point2D[],
  axis: 'x' | 'y',
  cutCoord: number,
  side: 'le' | 'ge'
): Point2D[] {
  if (poly.length < 3) return [];
  const idx = axis === 'x' ? 0 : 1;
  const isInside = (p: Point2D) =>
    side === 'le' ? p[idx] <= cutCoord + 1e-4 : p[idx] >= cutCoord - 1e-4;

  const intersect = (a: Point2D, b: Point2D): Point2D => {
    const da = a[idx] - cutCoord;
    const db = b[idx] - cutCoord;
    const denom = da - db;
    if (Math.abs(denom) < 1e-6) return [a[0], a[1]];
    const t = Math.max(0, Math.min(1, da / denom));
    return [
      axis === 'x' ? cutCoord : Math.round(a[0] + (b[0] - a[0]) * t),
      axis === 'y' ? cutCoord : Math.round(a[1] + (b[1] - a[1]) * t),
    ];
  };

  const out: Point2D[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const curr = poly[i];
    const prev = poly[(i - 1 + n) % n];
    const currIn = isInside(curr);
    const prevIn = isInside(prev);

    if (currIn) {
      if (!prevIn) {
        out.push(intersect(prev, curr));
      }
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
  }

  // Deduplicate adjacent identical vertices & simplify collinear points
  const dedup: Point2D[] = [];
  for (const pt of out) {
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(prev[0] - pt[0], prev[1] - pt[1]) >= 2) {
      dedup.push(pt);
    }
  }
  if (dedup.length >= 2) {
    const first = dedup[0];
    const last = dedup[dedup.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 2) {
      dedup.pop();
    }
  }
  return dedup.length >= 3 ? simplifyGeneralPolygon(dedup) : [];
}

function splitOpenFaceByAnchors(
  poly: Point2D[],
  hits: Array<{ seed: BaseRoomSeed; pt: Point2D }>,
  wallSnapXs: number[],
  wallSnapYs: number[],
  depth = 0
): Array<{ poly: Point2D[]; hits: Array<{ seed: BaseRoomSeed; pt: Point2D }> }> {
  if (hits.length <= 1 || depth > 8) {
    return [{ poly, hits }];
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const h of hits) {
    if (h.pt[0] < minX) minX = h.pt[0];
    if (h.pt[0] > maxX) maxX = h.pt[0];
    if (h.pt[1] < minY) minY = h.pt[1];
    if (h.pt[1] > maxY) maxY = h.pt[1];
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (Math.max(spanX, spanY) < 150) {
    return [{ poly, hits }];
  }

  const axesToTry: Array<'x' | 'y'> = spanX >= spanY ? ['x', 'y'] : ['y', 'x'];
  const origAreaM2 = polygonAreaM2(poly);

  for (const axis of axesToTry) {
    const idx = axis === 'x' ? 0 : 1;
    const sorted = [...hits].sort((a, b) => a.pt[idx] - b.pt[idx]);

    // Find widest gap between consecutive anchors along this axis
    let bestGap = -1;
    let splitAfter = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const gap = sorted[i + 1].pt[idx] - sorted[i].pt[idx];
      if (gap > bestGap) {
        bestGap = gap;
        splitAfter = i;
      }
    }
    if (bestGap < 150) continue;

    const loVal = sorted[splitAfter].pt[idx];
    const hiVal = sorted[splitAfter + 1].pt[idx];
    const mid = (loVal + hiVal) / 2;

    // Prefer snapping the virtual partition line to an existing wall extension axis inside the gap
    const snapAxes = axis === 'x' ? wallSnapXs : wallSnapYs;
    const margin = Math.min(180, bestGap * 0.2);
    let cutCoord = Math.round(mid / 10) * 10;
    let bestDistToMid = Infinity;
    for (const ax of snapAxes) {
      if (ax > loVal + margin && ax < hiVal - margin) {
        const d = Math.abs(ax - mid);
        if (d < bestDistToMid) {
          bestDistToMid = d;
          cutCoord = Math.round(ax / 10) * 10;
        }
      }
    }

    const polyA = clipPolygonAxisHalfPlane(poly, axis, cutCoord, 'le');
    const polyB = clipPolygonAxisHalfPlane(poly, axis, cutCoord, 'ge');
    const areaA = polygonAreaM2(polyA);
    const areaB = polygonAreaM2(polyB);
    // Guard against degenerate cuts or area loss
    if (
      polyA.length < 3 ||
      polyB.length < 3 ||
      areaA < 0.5 ||
      areaB < 0.5 ||
      Math.abs(areaA + areaB - origAreaM2) > Math.max(0.5, origAreaM2 * 0.08)
    ) {
      continue;
    }

    const leftHits = sorted.slice(0, splitAfter + 1);
    const rightHits = sorted.slice(splitAfter + 1);
    return [
      ...splitOpenFaceByAnchors(polyA, leftHits, wallSnapXs, wallSnapYs, depth + 1),
      ...splitOpenFaceByAnchors(polyB, rightHits, wallSnapXs, wallSnapYs, depth + 1),
    ];
  }

  return [{ poly, hits }];
}

/**
 * Stage 1 Wall-Driven Room Polygon Reconstruction:
 * Reconstructs exact enclosed room polygons directly from the rectified wall skeleton,
 * binds semantic room labels via Stage-1 room anchors, and performs seamless axis-aligned
 * virtual splitting (snapping to existing wall extension axes when available) whenever an
 * open-plan zone contains multiple room anchors without solid partition walls.
 */
export function reconstructBaseRoomsFromWalls(
  walls: Wall[],
  roomSeeds: BaseRoomSeed[]
): { rooms: Room[]; reconstructed: boolean } {
  const faces = extractMinimalRoomPolygonsFromWalls(walls, 45);
  if (faces.length === 0) {
    return { rooms: [], reconstructed: false };
  }

  // Collect wall coordinate axes so virtual split lines snap cleanly to structural wall extensions
  const rawXs: number[] = [];
  const rawYs: number[] = [];
  for (const w of walls) {
    rawXs.push(w.start[0], w.end[0]);
    rawYs.push(w.start[1], w.end[1]);
  }
  const wallSnapXs = clusterSortedCoords(rawXs, 80);
  const wallSnapYs = clusterSortedCoords(rawYs, 80);

  // Resolve anchor points for each seed (explicit anchor or fallback polygon centroid)
  const seedsWithAnchor = roomSeeds
    .map((s) => {
      const pt =
        s.anchor && Number.isFinite(s.anchor[0]) && Number.isFinite(s.anchor[1])
          ? s.anchor
          : s.polygon && s.polygon.length >= 3
            ? polygonCentroid(s.polygon)
            : null;
      return pt ? { seed: s, pt } : null;
    })
    .filter((x): x is { seed: BaseRoomSeed; pt: Point2D } => Boolean(x));

  const matchedSeedIds = new Set<string>();
  const faceHits: Array<{
    poly: Point2D[];
    areaM2: number;
    hits: Array<{ seed: BaseRoomSeed; pt: Point2D }>;
  }> = faces.map((poly) => {
    const hits: Array<{ seed: BaseRoomSeed; pt: Point2D }> = [];
    for (const item of seedsWithAnchor) {
      if (pointInPolygon2D(item.pt, poly)) {
        hits.push(item);
        matchedSeedIds.add(item.seed.id);
      }
    }
    return {
      poly,
      areaM2: polygonAreaM2(poly),
      hits,
    };
  });

  // Rescue any unmatched seed whose anchor slightly missed due to 1~2% VLM jitter by assigning to nearest empty face
  const unmatchedSeeds = seedsWithAnchor.filter((item) => !matchedSeedIds.has(item.seed.id));
  for (const item of unmatchedSeeds) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < faceHits.length; i++) {
      if (faceHits[i].hits.length > 0) continue;
      const c = polygonCentroid(faceHits[i].poly);
      const d = Math.hypot(c[0] - item.pt[0], c[1] - item.pt[1]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestDist <= 2800) {
      faceHits[bestIdx].hits.push(item);
      matchedSeedIds.add(item.seed.id);
    }
  }

  // Apply seamless virtual splitting to open-plan faces with multiple room anchors
  const finalPartitions: Array<{
    poly: Point2D[];
    areaM2: number;
    hits: BaseRoomSeed[];
  }> = [];

  for (const fh of faceHits) {
    if (fh.hits.length >= 2) {
      const subParts = splitOpenFaceByAnchors(fh.poly, fh.hits, wallSnapXs, wallSnapYs);
      for (const sp of subParts) {
        finalPartitions.push({
          poly: sp.poly,
          areaM2: polygonAreaM2(sp.poly),
          hits: sp.hits.map((h) => h.seed),
        });
      }
    } else {
      finalPartitions.push({
        poly: fh.poly,
        areaM2: fh.areaM2,
        hits: fh.hits.map((h) => h.seed),
      });
    }
  }

  // Sort partitions deterministically (top-to-bottom, left-to-right by centroid)
  finalPartitions.sort((a, b) => {
    const ca = polygonCentroid(a.poly);
    const cb = polygonCentroid(b.poly);
    if (Math.abs(ca[1] - cb[1]) > 400) return ca[1] - cb[1];
    return ca[0] - cb[0];
  });

  const usedRoomIds = new Set<string>();
  const rooms: Room[] = [];
  let unnamedSeq = 1;

  for (let i = 0; i < finalPartitions.length; i++) {
    const fh = finalPartitions[i];
    if (fh.hits.length === 0 && fh.areaM2 < 1.2) {
      // Skip tiny unlabeled structural chases / pipe shafts (< 1.2 m2)
      continue;
    }

    const uniqueLabels = Array.from(
      new Set(fh.hits.map((h) => h.original_label.trim()).filter(Boolean))
    );
    const label =
      uniqueLabels.length > 0 ? uniqueLabels.join('/') : `独立空间${unnamedSeq++}`;

    let id = fh.hits[0]?.id || `R${rooms.length + 1}`;
    if (usedRoomIds.has(id)) {
      id = `R${rooms.length + 1}`;
    }
    usedRoomIds.add(id);

    // Elevation resolution: prefer explicit extracted/verified elevation, else semantic default
    const explicitHit = fh.hits.find(
      (h) =>
        typeof h.elevation_mm === 'number' &&
        Number.isFinite(h.elevation_mm) &&
        (h.elevation_mm !== 0 || h.elevation_source === 'verified' || h.elevation_source === 'extracted')
    );
    const isBalcony = /阳|露台/.test(label);
    const isBathroom = /卫|浴|厕/.test(label);
    const elevationMm = explicitHit
      ? Math.round(explicitHit.elevation_mm!)
      : isBalcony
        ? -30
        : isBathroom
          ? -20
          : 0;
    const elevationSource: 'extracted' | 'estimated' | 'verified' = explicitHit
      ? explicitHit.elevation_source || 'extracted'
      : 'estimated';

    rooms.push({
      id,
      original_label: label,
      polygon: fh.poly,
      elevation_mm: elevationMm,
      elevation_source: elevationSource,
      adjacent_room_ids: [],
      ...(fh.hits[0]?.finish_offset ? { finish_offset: { ...fh.hits[0].finish_offset } } : {}),
    });
  }

  return {
    rooms,
    reconstructed: rooms.length > 0,
  };
}
