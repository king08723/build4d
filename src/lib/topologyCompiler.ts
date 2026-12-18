import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type BimMeta,
  type DesignProposal,
  type MepNode,
  type MepNodeType,
  type Point2D,
  type PostRenovationRoom,
  type RoomFinishOffset,
  type RoomFunctionKind,
  polygonAreaM2,
  wallLengthMm,
} from '../shared/bimSchema';
import {
  classifyRoomFunction,
  isWetRoomFunction,
  pointInPolygon2D,
  reconstructPostRenovationRooms,
} from './roomTopology';
import { buildDoorSwingGeometry } from './rules/geometry2d';
import {
  type ActiveWallSegment,
  type Interval1D,
  type ResolvedActiveOpening,
  getActiveOpenings,
  getActiveWallSegments,
  subtractIntervals1D,
} from './wallGeometry';

export interface WallOpeningInterval {
  opening_id: string;
  kind:
    | 'door'
    | 'entry_door'
    | 'sliding_door'
    | 'archway'
    | 'window'
    | 'bay_window'
    | 'french_window';
  s_start_mm: number;
  s_end_mm: number;
  width_mm: number;
  sill_height_mm: number;
  swing_into_this_room: boolean;
  door_keepout_depth_mm: number;
}

export interface WallMepDistanceSummary {
  nearest_sewage_stack?: { node_id: string; dist_mm: number };
  nearest_flue?: { node_id: string; dist_mm: number; crosses_load_bearing: boolean };
  nearest_water_or_drain?: { node_id: string; dist_mm: number };
}

export interface SemanticWallSegment {
  segment_id: string; // 格式: "<room_id>_<cardinal>_<source_wall_id>_<idx>"
  source_wall_id: string;
  room_id: string;
  cardinal_hint: 'N' | 'S' | 'E' | 'W' | 'NE' | 'NW' | 'SE' | 'SW';
  inner_start: Point2D; // 已扣半墙厚与 RoomFinishOffset.wall_mm 的室内完成面起点
  inner_end: Point2D; // 室内完成面终点
  inward_normal: Point2D; // 指向房间内部的单位法向量
  back_rotation_deg: number; // 家具背贴该墙（本地 -Y 贴墙，+Y 朝室内）时的 rotation_deg
  clear_length_mm: number;
  usable_solid_spans_mm: Array<{ s0: number; s1: number; length_mm: number }>;
  is_load_bearing: boolean;
  is_exterior_or_shear: boolean;
  demolishable: boolean;
  has_window: boolean;
  has_door: boolean;
  usable_for_tall_cabinet: boolean;
  usable_for_bed_head: boolean;
  openings: WallOpeningInterval[];
  manhattan_mep_dist_mm: WallMepDistanceSummary;
}

export interface RoomPortalEdge {
  portal_id: string;
  opening_id?: string;
  kind: 'hinged_door' | 'sliding_door' | 'entry_door' | 'open_span';
  room_a_id: string; // 入户门外侧记为 'EXTERIOR'
  room_b_id: string;
  threshold_center: Point2D;
  threshold_segment: [Point2D, Point2D];
  clear_passage_mm: number;
}

export interface CompiledRoomTopology {
  room_id: string;
  label: string;
  function_kind: RoomFunctionKind;
  base_room_ids: string[];
  area_m2: number;
  elevation_mm: number;
  is_wet_zone: boolean;
  polygon: Point2D[];
  primary_clear_box: { minX: number; minY: number; maxX: number; maxY: number };
  primary_clear_width_mm: number;
  primary_clear_depth_mm: number;
  is_concave: boolean;
  has_oblique_wall: boolean;
  finish_offset: RoomFinishOffset;
  net_ceiling_height_mm: number;
  wall_segments: SemanticWallSegment[];
  portals: RoomPortalEdge[];
  adjacent_room_ids: string[];
  mep_nodes_in_or_near: Array<{
    id: string;
    type: MepNodeType;
    center: Point2D;
    dist_mm: number;
    in_room: boolean;
  }>;
}

export interface CompiledFloorplanTopology {
  usable_area_m2: number;
  slab_height_mm: number;
  demolishable_wall_ids: string[];
  load_bearing_wall_ids: string[];
  rooms: CompiledRoomTopology[];
  portals: RoomPortalEdge[];
}

// ============================================================================
// Pure Geometry Helpers
// ============================================================================

function defaultFinishOffsetForRoom(kind: RoomFunctionKind): RoomFinishOffset {
  if (kind === 'bathroom') {
    return { wall_mm: 35, floor_mm: 45, ceiling_mm: 260, source: 'estimated' };
  }
  if (kind === 'kitchen') {
    return { wall_mm: 35, floor_mm: 45, ceiling_mm: 240, source: 'estimated' };
  }
  if (kind === 'balcony') {
    return { wall_mm: 25, floor_mm: 40, ceiling_mm: 100, source: 'estimated' };
  }
  return { wall_mm: 15, floor_mm: 35, ceiling_mm: 0, source: 'estimated' };
}

function closestPointOnSegment(pt: Point2D, a: Point2D, b: Point2D): Point2D {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return [a[0], a[1]];
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return [a[0] + t * dx, a[1] + t * dy];
}

function pointToSegmentDistMm(pt: Point2D, a: Point2D, b: Point2D): number {
  const c = closestPointOnSegment(pt, a, b);
  return Math.hypot(pt[0] - c[0], pt[1] - c[1]);
}

function pointToPolygonEdgeDistMm(pt: Point2D, poly: Point2D[]): number {
  if (poly.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToSegmentDistMm(pt, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

function segmentsProperlyIntersect(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D
): boolean {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-5) return false;
  const dx = b1[0] - a1[0];
  const dy = b1[1] - a1[1];
  const ta = (dx * dby - dy * dbx) / denom;
  const tb = (dx * day - dy * dax) / denom;
  // Exclude endpoints (e.g. a wall meeting the shaft/host wall right at its end)
  return ta > 0.04 && ta < 0.96 && tb > 0.02 && tb < 0.98;
}

function cardinalFromInwardNormal(inwardNormal: Point2D): SemanticWallSegment['cardinal_hint'] {
  // Wall cardinal position is along the outward normal (-inwardNormal) in Y-down CAD coordinates
  const outX = -inwardNormal[0];
  const outY = -inwardNormal[1];
  const deg = (Math.atan2(outY, outX) * 180) / Math.PI; // -180..180, 0=E, 90=S, -90=N, ±180=W
  if (deg >= -22.5 && deg < 22.5) return 'E';
  if (deg >= 22.5 && deg < 67.5) return 'SE';
  if (deg >= 67.5 && deg < 112.5) return 'S';
  if (deg >= 112.5 && deg < 157.5) return 'SW';
  if (deg >= 157.5 || deg < -157.5) return 'W';
  if (deg >= -157.5 && deg < -112.5) return 'NW';
  if (deg >= -112.5 && deg < -67.5) return 'N';
  return 'NE';
}

/**
 * Computes furniture `rotation_deg` so that local -Y rests flush against the wall
 * and local +Y faces along `inwardNormal` into the room interior.
 * Matches `furnLocalToWorld`: local (0, +1) -> world (-sin(rad), cos(rad)).
 */
function backRotationFromInwardNormal(inwardNormal: Point2D): number {
  const rad = Math.atan2(-inwardNormal[0], inwardNormal[1]);
  const deg = Math.round((((rad * 180) / Math.PI) % 360 + 360) % 360);
  return deg === 360 ? 0 : deg;
}

function detectPolygonConcavityAndOblique(poly: Point2D[]): {
  isConcave: boolean;
  hasObliqueWall: boolean;
} {
  const n = poly.length;
  if (n < 3) return { isConcave: false, hasObliqueWall: false };

  let hasPos = false;
  let hasNeg = false;
  let hasObliqueWall = false;

  for (let i = 0; i < n; i++) {
    const prev = poly[(i - 1 + n) % n];
    const curr = poly[i];
    const next = poly[(i + 1) % n];

    const dx1 = curr[0] - prev[0];
    const dy1 = curr[1] - prev[1];
    const dx2 = next[0] - curr[0];
    const dy2 = next[1] - curr[1];
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);

    if (len2 >= 200) {
      // > 8 degrees away from both X and Y axes
      const sin8 = 0.14;
      if (Math.abs(dx2) > len2 * sin8 && Math.abs(dy2) > len2 * sin8) {
        hasObliqueWall = true;
      }
    }

    if (len1 > 5 && len2 > 5) {
      const cross = (dx1 * dy2 - dy1 * dx2) / (len1 * len2);
      if (cross > 0.04) hasPos = true;
      else if (cross < -0.04) hasNeg = true;
    }
  }

  return { isConcave: hasPos && hasNeg, hasObliqueWall };
}

function clusterAxisValues(values: number[], tolMm = 35): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > tolMm) {
      out.push(v);
    }
  }
  return out;
}

function computePrimaryClearBox(
  poly: Point2D[],
  isConcave: boolean,
  insetMm: number
): { minX: number; minY: number; maxX: number; maxY: number } {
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

  let best = { minX, minY, maxX, maxY };

  if (isConcave && poly.length >= 5) {
    const xs = clusterAxisValues(poly.map((p) => p[0]), 40);
    const ys = clusterAxisValues(poly.map((p) => p[1]), 40);
    const nx = xs.length - 1;
    const ny = ys.length - 1;

    if (nx >= 1 && ny >= 1 && nx <= 32 && ny <= 32) {
      const inside: boolean[][] = Array.from({ length: nx }, (_, ix) =>
        Array.from({ length: ny }, (_, iy) =>
          pointInPolygon2D([(xs[ix] + xs[ix + 1]) / 2, (ys[iy] + ys[iy + 1]) / 2], poly)
        )
      );

      let bestArea = -1;
      for (let x0 = 0; x0 < nx; x0++) {
        for (let x1 = x0; x1 < nx; x1++) {
          for (let y0 = 0; y0 < ny; y0++) {
            for (let y1 = y0; y1 < ny; y1++) {
              let allIn = true;
              for (let ix = x0; ix <= x1 && allIn; ix++) {
                for (let iy = y0; iy <= y1; iy++) {
                  if (!inside[ix][iy]) {
                    allIn = false;
                    break;
                  }
                }
              }
              if (!allIn) continue;
              const area = (xs[x1 + 1] - xs[x0]) * (ys[y1 + 1] - ys[y0]);
              if (area > bestArea) {
                bestArea = area;
                best = {
                  minX: xs[x0],
                  minY: ys[y0],
                  maxX: xs[x1 + 1],
                  maxY: ys[y1 + 1],
                };
              }
            }
          }
        }
      }
    }
  }

  const w = best.maxX - best.minX;
  const h = best.maxY - best.minY;
  const safeInsetX = Math.min(insetMm, Math.max(0, w * 0.25));
  const safeInsetY = Math.min(insetMm, Math.max(0, h * 0.25));

  return {
    minX: Math.round(best.minX + safeInsetX),
    minY: Math.round(best.minY + safeInsetY),
    maxX: Math.round(best.maxX - safeInsetX),
    maxY: Math.round(best.maxY - safeInsetY),
  };
}

// ============================================================================
// Exported Stage 0 Core Functions
// ============================================================================

/**
 * Computes Manhattan distances from a room wall inner surface to nearest MEP shafts/risers
 * (sewage stack, flue with load-bearing crossing check, and water/floor-drain nodes).
 */
export function computeWallMepManhattanDistances(
  wallInnerStart: Point2D,
  wallInnerEnd: Point2D,
  mepNodes: MepNode[],
  activeWalls: ActiveWallSegment[]
): WallMepDistanceSummary {
  const summary: WallMepDistanceSummary = {};
  const loadBearingWalls = activeWalls.filter((w) => w.is_load_bearing);

  for (const node of mepNodes) {
    const nearestPt = closestPointOnSegment(node.center, wallInnerStart, wallInnerEnd);
    const manhattanDist = Math.round(
      Math.abs(node.center[0] - nearestPt[0]) + Math.abs(node.center[1] - nearestPt[1])
    );

    if (node.type === 'sewage_stack') {
      if (!summary.nearest_sewage_stack || manhattanDist < summary.nearest_sewage_stack.dist_mm) {
        summary.nearest_sewage_stack = { node_id: node.id, dist_mm: manhattanDist };
      }
    } else if (node.type === 'flue') {
      if (!summary.nearest_flue || manhattanDist < summary.nearest_flue.dist_mm) {
        const crossesLoadBearing = loadBearingWalls.some((lw) =>
          segmentsProperlyIntersect(nearestPt, node.center, lw.start, lw.end)
        );
        summary.nearest_flue = {
          node_id: node.id,
          dist_mm: manhattanDist,
          crosses_load_bearing: crossesLoadBearing,
        };
      }
    } else if (node.type === 'water_riser' || node.type === 'floor_drain') {
      if (
        !summary.nearest_water_or_drain ||
        manhattanDist < summary.nearest_water_or_drain.dist_mm
      ) {
        summary.nearest_water_or_drain = { node_id: node.id, dist_mm: manhattanDist };
      }
    }
  }

  return summary;
}

/**
 * Extracts cross-room connectivity portal edges from active doors/archways and open shared edges.
 */
export function extractCrossRoomPortals(
  rooms: PostRenovationRoom[],
  base: BaseStructure,
  proposal: DesignProposal | null = null
): RoomPortalEdge[] {
  const activeOpenings = getActiveOpenings(base, proposal, { includeNewOpenings: true });
  const portals: RoomPortalEdge[] = [];
  const seenPairs = new Set<string>();
  let portalSeq = 1;

  const findRoomIdAt = (pt: Point2D): string => {
    for (const r of rooms) {
      if (pointInPolygon2D(pt, r.polygon)) return r.id;
    }
    return 'EXTERIOR';
  };

  for (const item of activeOpenings) {
    const op = item.opening;
    if (
      op.type !== 'door' &&
      op.type !== 'entry_door' &&
      op.type !== 'sliding_door' &&
      op.type !== 'archway'
    ) {
      continue;
    }

    const hw = item.hostWall;
    const len = wallLengthMm(hw.start, hw.end);
    if (len < 10) continue;
    const ux = (hw.end[0] - hw.start[0]) / len;
    const uy = (hw.end[1] - hw.start[1]) / len;
    const nx = -uy;
    const ny = ux;

    const s0 = Math.max(0, op.offset_from_start);
    const s1 = Math.min(len, op.offset_from_start + op.width);
    const p0: Point2D = [Math.round(hw.start[0] + ux * s0), Math.round(hw.start[1] + uy * s0)];
    const p1: Point2D = [Math.round(hw.start[0] + ux * s1), Math.round(hw.start[1] + uy * s1)];
    const mid: Point2D = [Math.round((p0[0] + p1[0]) / 2), Math.round((p0[1] + p1[1]) / 2)];

    const probeOffset = hw.thickness / 2 + 240;
    const roomA = findRoomIdAt([mid[0] + nx * probeOffset, mid[1] + ny * probeOffset]);
    const roomB = findRoomIdAt([mid[0] - nx * probeOffset, mid[1] - ny * probeOffset]);

    if (roomA === roomB) continue;
    if (roomA === 'EXTERIOR' && roomB === 'EXTERIOR') continue;

    const kind: RoomPortalEdge['kind'] =
      op.type === 'entry_door'
        ? 'entry_door'
        : op.type === 'sliding_door'
        ? 'sliding_door'
        : op.type === 'archway'
        ? 'open_span'
        : 'hinged_door';

    const clearPassage = Math.max(
      400,
      Math.round(op.width - (op.type === 'archway' ? 0 : 80))
    );

    portals.push({
      portal_id: `portal_${String(portalSeq++).padStart(2, '0')}`,
      opening_id: op.id,
      kind,
      room_a_id: roomA,
      room_b_id: roomB,
      threshold_center: mid,
      threshold_segment: [p0, p1],
      clear_passage_mm: clearPassage,
    });

    const pairKey = roomA < roomB ? `${roomA}|${roomB}` : `${roomB}|${roomA}`;
    seenPairs.add(pairKey);
  }

  // Also detect open un-walled shared spans (>= 700mm) between adjacent rooms
  const activeWalls = getActiveWallSegments(base, proposal, { includeNewWalls: true });
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const ra = rooms[i];
      const rb = rooms[j];
      const pairKey = ra.id < rb.id ? `${ra.id}|${rb.id}` : `${rb.id}|${ra.id}`;
      if (seenPairs.has(pairKey)) continue;

      const shared = findUnwalledSharedSpan(ra.polygon, rb.polygon, activeWalls);
      if (shared && shared.lengthMm >= 700) {
        portals.push({
          portal_id: `portal_${String(portalSeq++).padStart(2, '0')}`,
          kind: 'open_span',
          room_a_id: ra.id,
          room_b_id: rb.id,
          threshold_center: [
            Math.round((shared.p0[0] + shared.p1[0]) / 2),
            Math.round((shared.p0[1] + shared.p1[1]) / 2),
          ],
          threshold_segment: [shared.p0, shared.p1],
          clear_passage_mm: Math.round(shared.lengthMm),
        });
        seenPairs.add(pairKey);
      }
    }
  }

  return portals;
}

function findUnwalledSharedSpan(
  polyA: Point2D[],
  polyB: Point2D[],
  activeWalls: ActiveWallSegment[]
): { p0: Point2D; p1: Point2D; lengthMm: number } | null {
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    const lenA = wallLengthMm(a1, a2);
    if (lenA < 700) continue;
    const ux = (a2[0] - a1[0]) / lenA;
    const uy = (a2[1] - a1[1]) / lenA;

    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      const lenB = wallLengthMm(b1, b2);
      if (lenB < 700) continue;
      const vx = (b2[0] - b1[0]) / lenB;
      const vy = (b2[1] - b1[1]) / lenB;
      if (Math.abs(ux * vx + uy * vy) < 0.96) continue;

      const perpDist = Math.abs((b1[0] - a1[0]) * -uy + (b1[1] - a1[1]) * ux);
      if (perpDist > 120) continue;

      const t1 = (b1[0] - a1[0]) * ux + (b1[1] - a1[1]) * uy;
      const t2 = (b2[0] - a1[0]) * ux + (b2[1] - a1[1]) * uy;
      const s0 = Math.max(0, Math.min(t1, t2));
      const s1 = Math.min(lenA, Math.max(t1, t2));
      if (s1 - s0 < 700) continue;

      const midS = (s0 + s1) / 2;
      const midPt: Point2D = [a1[0] + ux * midS, a1[1] + uy * midS];
      const blockedByWall = activeWalls.some((w) => {
        const wLen = wallLengthMm(w.start, w.end);
        if (wLen < 10) return false;
        const wx = (w.end[0] - w.start[0]) / wLen;
        const wy = (w.end[1] - w.start[1]) / wLen;
        if (Math.abs(ux * wx + uy * wy) < 0.92) return false;
        return pointToSegmentDistMm(midPt, w.start, w.end) <= Math.max(120, w.thickness);
      });
      if (!blockedByWall) {
        return {
          p0: [Math.round(a1[0] + ux * s0), Math.round(a1[1] + uy * s0)],
          p1: [Math.round(a1[0] + ux * s1), Math.round(a1[1] + uy * s1)],
          lengthMm: s1 - s0,
        };
      }
    }
  }
  return null;
}

function resolveRoomsForCompilation(
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  if (proposal) {
    if (proposal.post_rooms && proposal.post_rooms.length > 0) {
      return proposal.post_rooms;
    }
    return reconstructPostRenovationRooms(base, proposal);
  }

  // Stage 0 pre-renovation compilation: preserve exact base.rooms IDs for Stage 1 MacroRenovationIR
  return base.rooms
    .filter((r) => r.polygon.length >= 3)
    .map((r) => {
      const fn = classifyRoomFunction(r.original_label, []);
      return {
        id: r.id,
        label: r.original_label,
        function_kind: fn,
        polygon: r.polygon,
        area_m2: Number(polygonAreaM2(r.polygon).toFixed(2)),
        elevation_mm: r.elevation_mm ?? (fn === 'bathroom' ? -20 : 0),
        elevation_source: r.elevation_source,
        base_room_ids: [r.id],
        is_wet_zone: isWetRoomFunction(fn),
        source: 'fallback_base' as const,
        ...(r.finish_offset ? { finish_offset: { ...r.finish_offset } } : {}),
      };
    });
}

interface HostWallEdgeMatch {
  wall: ActiveWallSegment;
  overlapMm: number;
  score: number;
}

function matchHostWallsForRoomEdge(
  pA: Point2D,
  pB: Point2D,
  activeWalls: ActiveWallSegment[]
): HostWallEdgeMatch[] {
  const edgeLen = wallLengthMm(pA, pB);
  if (edgeLen < 100) return [];
  const ex = (pB[0] - pA[0]) / edgeLen;
  const ey = (pB[1] - pA[1]) / edgeLen;
  const midEdge: Point2D = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2];

  const matches: HostWallEdgeMatch[] = [];

  for (const w of activeWalls) {
    const wLen = wallLengthMm(w.start, w.end);
    if (wLen < 50) continue;
    const wx = (w.end[0] - w.start[0]) / wLen;
    const wy = (w.end[1] - w.start[1]) / wLen;
    const align = Math.abs(ex * wx + ey * wy);
    if (align < 0.94) continue;

    // Perpendicular distance between wall centerline and room edge
    const perpDist = Math.abs((midEdge[0] - w.start[0]) * -wy + (midEdge[1] - w.start[1]) * wx);
    const maxPerp = Math.max(180, w.thickness + 40);
    if (perpDist > maxPerp) continue;

    // 1D overlap along edge direction
    const t0 = (w.start[0] - pA[0]) * ex + (w.start[1] - pA[1]) * ey;
    const t1 = (w.end[0] - pA[0]) * ex + (w.end[1] - pA[1]) * ey;
    const ov = Math.min(edgeLen, Math.max(t0, t1)) - Math.max(0, Math.min(t0, t1));
    if (ov < Math.min(edgeLen * 0.35, 220)) continue;

    const score = ov - perpDist * 1.5;
    matches.push({ wall: w, overlapMm: ov, score });
  }

  return matches.sort((a, b) => b.score - a.score);
}

function matchHostWallForRoomEdge(
  pA: Point2D,
  pB: Point2D,
  activeWalls: ActiveWallSegment[]
): { wall: ActiveWallSegment; overlapMm: number } | null {
  const best = matchHostWallsForRoomEdge(pA, pB, activeWalls)[0];
  return best ? { wall: best.wall, overlapMm: best.overlapMm } : null;
}

function projectOpeningsOntoInnerEdge(
  innerStart: Point2D,
  innerEnd: Point2D,
  clearLen: number,
  inwardNormal: Point2D,
  matchedWalls: ActiveWallSegment[],
  activeOpenings: ResolvedActiveOpening[]
): WallOpeningInterval[] {
  const ex = (innerEnd[0] - innerStart[0]) / (clearLen || 1);
  const ey = (innerEnd[1] - innerStart[1]) / (clearLen || 1);
  const out: WallOpeningInterval[] = [];
  const hostWallIds = new Set(matchedWalls.map((w) => w.sourceWallId));

  for (const item of activeOpenings) {
    if (!hostWallIds.has(item.hostWall.id)) continue;
    const op = item.opening;
    const hw = item.hostWall;
    const wLen = wallLengthMm(hw.start, hw.end);
    if (wLen < 10) continue;
    const ux = (hw.end[0] - hw.start[0]) / wLen;
    const uy = (hw.end[1] - hw.start[1]) / wLen;

    const opP0: Point2D = [
      hw.start[0] + ux * op.offset_from_start,
      hw.start[1] + uy * op.offset_from_start,
    ];
    const opP1: Point2D = [
      hw.start[0] + ux * (op.offset_from_start + op.width),
      hw.start[1] + uy * (op.offset_from_start + op.width),
    ];

    const proj0 = (opP0[0] - innerStart[0]) * ex + (opP0[1] - innerStart[1]) * ey;
    const proj1 = (opP1[0] - innerStart[0]) * ex + (opP1[1] - innerStart[1]) * ey;
    const sStart = Math.max(0, Math.min(clearLen, Math.min(proj0, proj1)));
    const sEnd = Math.max(0, Math.min(clearLen, Math.max(proj0, proj1)));
    if (sEnd - sStart < 120) continue;

    let swingIntoThisRoom = false;
    let doorKeepoutDepthMm = 0;

    if (op.type === 'door' || op.type === 'entry_door') {
      const swing = buildDoorSwingGeometry(op, hw, 4);
      if (swing) {
        const dot =
          swing.swingNormal[0] * inwardNormal[0] + swing.swingNormal[1] * inwardNormal[1];
        swingIntoThisRoom = dot > 0.3;
      }
      doorKeepoutDepthMm = swingIntoThisRoom ? Math.round(op.width + 80) : 300;
    } else if (op.type === 'sliding_door' || op.type === 'archway') {
      doorKeepoutDepthMm = 300;
    }

    out.push({
      opening_id: op.id,
      kind: op.type,
      s_start_mm: Math.round(sStart),
      s_end_mm: Math.round(sEnd),
      width_mm: Math.round(sEnd - sStart),
      sill_height_mm: op.sill_height_ld ?? 0,
      swing_into_this_room: swingIntoThisRoom,
      door_keepout_depth_mm: doorKeepoutDepthMm,
    });
  }

  return out.sort((a, b) => a.s_start_mm - b.s_start_mm);
}

/**
 * Stage 0 Geometric & Semantic Wall-Segment Topology Compiler.
 * Compiles walls, rooms, openings, finish offsets, and MEP shafts into high-SNR
 * room-scoped semantic topology ready for Stage 1 Macro Renovation & Stage 2 Room Semantic Planning.
 */
export function compileFloorplanTopology(
  base: BaseStructure,
  proposal: DesignProposal | null = null,
  meta?: Partial<BimMeta>
): CompiledFloorplanTopology {
  const slabHeightMm = meta?.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
  const activeWalls = getActiveWallSegments(base, proposal, { includeNewWalls: true });
  const activeOpenings = getActiveOpenings(base, proposal, { includeNewOpenings: true });
  const rooms = resolveRoomsForCompilation(base, proposal);
  const allPortals = extractCrossRoomPortals(rooms, base, proposal);

  const loadBearingWallIds: string[] = [];
  const demolishableWallIds: string[] = [];
  const seenWallIds = new Set<string>();

  for (const w of activeWalls) {
    if (seenWallIds.has(w.sourceWallId)) continue;
    seenWallIds.add(w.sourceWallId);
    if (w.is_load_bearing) {
      loadBearingWallIds.push(w.sourceWallId);
    } else if (w.demolishable) {
      demolishableWallIds.push(w.sourceWallId);
    }
  }

  const compiledRooms: CompiledRoomTopology[] = rooms.map((room) => {
    const finishOffset: RoomFinishOffset =
      room.finish_offset ? { ...room.finish_offset } : defaultFinishOffsetForRoom(room.function_kind);
    const floorBuildupMm =
      meta?.floor_buildup_mm ?? finishOffset.floor_mm ?? DEFAULT_FLOOR_BUILDUP_MM;
    const netCeilingHeightMm = Math.max(
      2000,
      Math.round(slabHeightMm - floorBuildupMm - (finishOffset.ceiling_mm ?? 0))
    );

    const { isConcave, hasObliqueWall } = detectPolygonConcavityAndOblique(room.polygon);
    const primaryClearBox = computePrimaryClearBox(
      room.polygon,
      isConcave,
      90 + finishOffset.wall_mm
    );
    const primaryClearWidthMm = Math.max(0, primaryClearBox.maxX - primaryClearBox.minX);
    const primaryClearDepthMm = Math.max(0, primaryClearBox.maxY - primaryClearBox.minY);

    const wallSegments: SemanticWallSegment[] = [];
    const segCountByKey = new Map<string, number>();

    const poly = room.polygon;
    for (let i = 0; i < poly.length; i++) {
      const pA = poly[i];
      const pB = poly[(i + 1) % poly.length];
      const edgeLen = wallLengthMm(pA, pB);
      if (edgeLen < 150) continue;

      const tx = (pB[0] - pA[0]) / edgeLen;
      const ty = (pB[1] - pA[1]) / edgeLen;
      const n1: Point2D = [-ty, tx];
      const n2: Point2D = [ty, -tx];
      const mid: Point2D = [(pA[0] + pB[0]) / 2, (pA[1] + pB[1]) / 2];

      const probe1: Point2D = [mid[0] + n1[0] * 80, mid[1] + n1[1] * 80];
      const probe2: Point2D = [mid[0] + n2[0] * 80, mid[1] + n2[1] * 80];
      let inwardNormal: Point2D = n1;
      if (pointInPolygon2D(probe1, poly)) {
        inwardNormal = n1;
      } else if (pointInPolygon2D(probe2, poly)) {
        inwardNormal = n2;
      } else {
        // Deeper probe for narrow corners
        const deep1: Point2D = [mid[0] + n1[0] * 250, mid[1] + n1[1] * 250];
        inwardNormal = pointInPolygon2D(deep1, poly) ? n1 : n2;
      }

      const matchedWalls = matchHostWallsForRoomEdge(pA, pB, activeWalls);
      if (matchedWalls.length === 0) continue; // Open span without solid wall

      const w = matchedWalls[0].wall;
      const cardinal = cardinalFromInwardNormal(inwardNormal);
      const backRotationDeg = backRotationFromInwardNormal(inwardNormal);

      // Offset inward by half wall thickness + room wall finish build-up
      const inwardShift = w.thickness / 2 + finishOffset.wall_mm;
      const endTrim = Math.min(edgeLen * 0.15, 90 + finishOffset.wall_mm);
      const innerStart: Point2D = [
        Math.round(pA[0] + inwardNormal[0] * inwardShift + tx * endTrim),
        Math.round(pA[1] + inwardNormal[1] * inwardShift + ty * endTrim),
      ];
      const innerEnd: Point2D = [
        Math.round(pB[0] + inwardNormal[0] * inwardShift - tx * endTrim),
        Math.round(pB[1] + inwardNormal[1] * inwardShift - ty * endTrim),
      ];
      const clearLen = Math.max(0, Math.round(wallLengthMm(innerStart, innerEnd)));
      if (clearLen < 120) continue;

      const openings = projectOpeningsOntoInnerEdge(
        innerStart,
        innerEnd,
        clearLen,
        inwardNormal,
        matchedWalls.map((m) => m.wall),
        activeOpenings
      );

      // Compute usable continuous solid wall spans after subtracting openings + trim margin
      const openingCuts: Interval1D[] = openings.map((op) => {
        const trim = op.kind === 'archway' ? 20 : 70;
        return {
          start: Math.max(0, op.s_start_mm - trim),
          end: Math.min(clearLen, op.s_end_mm + trim),
        };
      });
      const usableSpans = subtractIntervals1D(clearLen, openingCuts, 250).map((iv) => ({
        s0: Math.round(iv.start),
        s1: Math.round(iv.end),
        length_mm: Math.round(iv.end - iv.start),
      }));
      const maxSolidSpan = usableSpans.reduce((m, s) => Math.max(m, s.length_mm), 0);

      // Check whether exterior side of this wall is outside all rooms
      const exteriorProbe: Point2D = [
        mid[0] - inwardNormal[0] * (w.thickness / 2 + 220),
        mid[1] - inwardNormal[1] * (w.thickness / 2 + 220),
      ];
      const touchesAnotherRoom = rooms.some(
        (other) => other.id !== room.id && pointInPolygon2D(exteriorProbe, other.polygon)
      );
      const isExteriorOrShear = w.is_load_bearing || !touchesAnotherRoom;
      const demolishable = !w.is_load_bearing && !isExteriorOrShear && w.demolishable;

      const hasWindow = openings.some(
        (op) => op.kind === 'window' || op.kind === 'bay_window' || op.kind === 'french_window'
      );
      const hasDoor = openings.some(
        (op) =>
          op.kind === 'door' ||
          op.kind === 'entry_door' ||
          op.kind === 'sliding_door' ||
          op.kind === 'archway'
      );

      const usableForTallCabinet = !hasWindow && maxSolidSpan >= 800;
      const usableForBedHead =
        (!hasWindow && !hasDoor && maxSolidSpan >= 1400) ||
        (!hasWindow && maxSolidSpan >= 1800);

      const keyPrefix = `${room.id}_${cardinal}_${w.sourceWallId}`;
      const segIdx = segCountByKey.get(keyPrefix) ?? 0;
      segCountByKey.set(keyPrefix, segIdx + 1);
      const segmentId = `${keyPrefix}_${segIdx}`;

      const mepSummary = computeWallMepManhattanDistances(
        innerStart,
        innerEnd,
        base.mep_nodes || [],
        activeWalls
      );

      wallSegments.push({
        segment_id: segmentId,
        source_wall_id: w.sourceWallId,
        room_id: room.id,
        cardinal_hint: cardinal,
        inner_start: innerStart,
        inner_end: innerEnd,
        inward_normal: [
          Math.round(inwardNormal[0] * 1000) / 1000,
          Math.round(inwardNormal[1] * 1000) / 1000,
        ],
        back_rotation_deg: backRotationDeg,
        clear_length_mm: clearLen,
        usable_solid_spans_mm: usableSpans,
        is_load_bearing: w.is_load_bearing,
        is_exterior_or_shear: isExteriorOrShear,
        demolishable,
        has_window: hasWindow,
        has_door: hasDoor,
        usable_for_tall_cabinet: usableForTallCabinet,
        usable_for_bed_head: usableForBedHead,
        openings,
        manhattan_mep_dist_mm: mepSummary,
      });
    }

    const roomPortals = allPortals.filter(
      (p) => p.room_a_id === room.id || p.room_b_id === room.id
    );
    const adjacentRoomIds = Array.from(
      new Set(
        roomPortals
          .map((p) => (p.room_a_id === room.id ? p.room_b_id : p.room_a_id))
          .filter((id) => id !== 'EXTERIOR' && id !== room.id)
      )
    );

    // Collect MEP nodes inside this room or within 1200mm of its boundary
    const mepNodesInOrNear: CompiledRoomTopology['mep_nodes_in_or_near'] = [];
    for (const node of base.mep_nodes || []) {
      const inRoom = pointInPolygon2D(node.center, room.polygon);
      const distMm = inRoom ? 0 : Math.round(pointToPolygonEdgeDistMm(node.center, room.polygon));
      if (inRoom || distMm <= 1200) {
        mepNodesInOrNear.push({
          id: node.id,
          type: node.type,
          center: node.center,
          dist_mm: distMm,
          in_room: inRoom,
        });
      }
    }
    mepNodesInOrNear.sort((a, b) => a.dist_mm - b.dist_mm);

    return {
      room_id: room.id,
      label: room.label,
      function_kind: room.function_kind,
      base_room_ids: room.base_room_ids ? [...room.base_room_ids] : [room.id],
      area_m2: room.area_m2,
      elevation_mm: room.elevation_mm,
      is_wet_zone: room.is_wet_zone,
      polygon: room.polygon,
      primary_clear_box: primaryClearBox,
      primary_clear_width_mm: primaryClearWidthMm,
      primary_clear_depth_mm: primaryClearDepthMm,
      is_concave: isConcave,
      has_oblique_wall: hasObliqueWall,
      finish_offset: finishOffset,
      net_ceiling_height_mm: netCeilingHeightMm,
      wall_segments: wallSegments,
      portals: roomPortals,
      adjacent_room_ids: adjacentRoomIds,
      mep_nodes_in_or_near: mepNodesInOrNear,
    };
  });

  const computedArea = Number(
    compiledRooms.reduce((sum, r) => sum + r.area_m2, 0).toFixed(2)
  );
  const usableAreaM2 =
    meta?.usable_area_m2 && meta.usable_area_m2 > 1 ? meta.usable_area_m2 : computedArea;

  return {
    usable_area_m2: usableAreaM2,
    slab_height_mm: slabHeightMm,
    demolishable_wall_ids: demolishableWallIds,
    load_bearing_wall_ids: loadBearingWallIds,
    rooms: compiledRooms,
    portals: allPortals,
  };
}

/**
 * High-SNR room-scoped textual topology serializer for Stage 2 LLM prompts.
 * Eliminates raw coordinate arrays and exposes only actionable inner lengths,
 * solid wall spans, door swing keepout zones, portals, and MEP Manhattan distances.
 */
export function formatRoomTopologyForPrompt(room: CompiledRoomTopology): string {
  const flags: string[] = [];
  if (room.is_wet_zone) flags.push('湿区');
  if (room.is_concave) flags.push('L/T凹形');
  if (room.has_oblique_wall) flags.push('含斜墙');
  const flagStr = flags.length > 0 ? ` [${flags.join('/')}]` : '';

  const lines: string[] = [
    `房间 ${room.room_id}「${room.label}」(${room.function_kind})${flagStr}: 面积 ${room.area_m2}m2, 主净空 ${room.primary_clear_width_mm}x${room.primary_clear_depth_mm}mm, 净高 ${room.net_ceiling_height_mm}mm, 墙完成面 ${room.finish_offset.wall_mm}mm`,
  ];

  lines.push('墙段清单:');
  for (const w of room.wall_segments) {
    const tags: string[] = [];
    if (w.is_load_bearing) tags.push('承重');
    else if (w.is_exterior_or_shear) tags.push('外墙');
    else if (w.demolishable) tags.push('可拆');
    if (w.usable_for_tall_cabinet) tags.push('可高柜');
    if (w.usable_for_bed_head) tags.push('可床头');

    const spanStr =
      w.usable_solid_spans_mm.length > 0
        ? w.usable_solid_spans_mm.map((s) => `[${s.s0}-${s.s1}:${s.length_mm}mm]`).join(',')
        : '无连续实墙';

    const opStr =
      w.openings.length > 0
        ? ' 洞口:' +
          w.openings
            .map((op) => {
              const swing = op.swing_into_this_room ? `(内开避让${op.door_keepout_depth_mm}mm)` : '';
              return `${op.kind}[${op.s_start_mm}-${op.s_end_mm}]${swing}`;
            })
            .join(',')
        : '';

    const mepParts: string[] = [];
    if (w.manhattan_mep_dist_mm.nearest_sewage_stack) {
      mepParts.push(`排污${w.manhattan_mep_dist_mm.nearest_sewage_stack.dist_mm}mm`);
    }
    if (w.manhattan_mep_dist_mm.nearest_flue) {
      const cross = w.manhattan_mep_dist_mm.nearest_flue.crosses_load_bearing ? '(穿承重!)' : '';
      mepParts.push(`烟道${w.manhattan_mep_dist_mm.nearest_flue.dist_mm}mm${cross}`);
    }
    if (w.manhattan_mep_dist_mm.nearest_water_or_drain) {
      mepParts.push(`给排水${w.manhattan_mep_dist_mm.nearest_water_or_drain.dist_mm}mm`);
    }
    const mepStr = mepParts.length > 0 ? ` 管距:${mepParts.join('/')}` : '';

    lines.push(
      `- ${w.segment_id} (${w.cardinal_hint}, 净长${w.clear_length_mm}mm, 背贴角${w.back_rotation_deg}°): 实墙${spanStr}${opStr}${mepStr} {${tags.join(',')}}`
    );
  }

  if (room.portals.length > 0) {
    const portalStr = room.portals
      .map((p) => {
        const peer = p.room_a_id === room.room_id ? p.room_b_id : p.room_a_id;
        return `${p.portal_id}->${peer}(${p.kind},净宽${p.clear_passage_mm}mm)`;
      })
      .join('; ');
    lines.push(`通道: ${portalStr}`);
  }

  if (room.mep_nodes_in_or_near.length > 0) {
    const mepList = room.mep_nodes_in_or_near
      .map((n) => `${n.id}:${n.type}(${n.in_room ? '室内' : `距${n.dist_mm}mm`})`)
      .join(', ');
    lines.push(`管井点位: ${mepList}`);
  }

  return lines.join('\n');
}

/**
 * High-SNR whole-floorplan summary serializer for Stage 1 Macro Renovation prompts.
 */
export function formatFloorplanTopologyForMacroPrompt(
  topology: CompiledFloorplanTopology
): string {
  const lines: string[] = [
    `户型概况: 实用面积 ${topology.usable_area_m2}m2, 层高 ${topology.slab_height_mm}mm, 房间数 ${topology.rooms.length}`,
    `承重墙(严禁拆除): ${topology.load_bearing_wall_ids.join(', ') || '无'}`,
    `可拆非承重隔墙: ${topology.demolishable_wall_ids.join(', ') || '无'}`,
    '房间列表:',
  ];
  for (const r of topology.rooms) {
    const adj = r.adjacent_room_ids.join(',') || '无';
    lines.push(
      `- ${r.room_id}「${r.label}」(${r.function_kind}): ${r.area_m2}m2, 净空 ${r.primary_clear_width_mm}x${r.primary_clear_depth_mm}mm, 邻接[${adj}]${r.has_oblique_wall ? ' [斜墙]' : ''}`
    );
  }
  if (topology.portals.length > 0) {
    lines.push(
      '连通门洞: ' +
        topology.portals
          .map((p) => `${p.room_a_id}<->${p.room_b_id}(${p.kind},${p.clear_passage_mm}mm)`)
          .join('; ')
    );
  }
  return lines.join('\n');
}
