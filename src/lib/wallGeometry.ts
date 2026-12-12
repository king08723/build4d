import {
  type BaseStructure,
  type DemolishedWallSegment,
  type DesignProposal,
  type NewWall,
  type Opening,
  type Point2D,
  type Wall,
  wallLengthMm,
} from '../shared/bimSchema';

export interface Interval1D {
  start: number;
  end: number;
}

export interface ActiveWallSegment {
  /** Unique segment ID (base wall id if intact, `${wall.id}__seg_${idx}` if split, or new wall id) */
  id: string;
  /** Original wall ID (base wall id or new wall id) */
  sourceWallId: string;
  kind: 'base' | 'new';
  start: Point2D;
  end: Point2D;
  thickness: number;
  is_load_bearing: boolean;
  demolishable: boolean;
  /** Offset along source wall centerline [startMm, endMm] */
  spanStartMm: number;
  spanEndMm: number;
  /** True when the base wall has been partially demolished and this is a surviving remainder */
  isPartialRemainder: boolean;
  material?: NewWall['material'];
  newWallIndex?: number;
}

export interface DemolishedWallSpan {
  id: string;
  sourceWallId: string;
  start: Point2D;
  end: Point2D;
  thickness: number;
  is_load_bearing: boolean;
  spanStartMm: number;
  spanEndMm: number;
  lengthMm: number;
}

export interface ResolvedActiveOpening {
  opening: Opening;
  hostWall: {
    id: string;
    start: Point2D;
    end: Point2D;
    thickness: number;
    is_load_bearing: boolean;
  };
  isNew: boolean;
  newIndex?: number;
}

export interface ActiveWallOptions {
  includeNewWalls?: boolean;
  ignoreDemolition?: boolean;
}

const MIN_SPAN_MM = 20;
const MERGE_EPS_MM = 5;

/**
 * Merges overlapping or nearly-touching 1D intervals into sorted disjoint intervals.
 */
export function mergeIntervals1D(intervals: Interval1D[], mergeEps = MERGE_EPS_MM): Interval1D[] {
  const cleaned = intervals
    .filter((iv) => Number.isFinite(iv.start) && Number.isFinite(iv.end) && iv.end > iv.start + 1)
    .map((iv) => ({ start: iv.start, end: iv.end }))
    .sort((a, b) => a.start - b.start);

  if (cleaned.length <= 1) return cleaned;

  const merged: Interval1D[] = [cleaned[0]];
  for (let i = 1; i < cleaned.length; i++) {
    const prev = merged[merged.length - 1];
    const cur = cleaned[i];
    if (cur.start <= prev.end + mergeEps) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

/**
 * Subtracts a list of 1D cut intervals from `[0, totalLength]`.
 * Returns sorted surviving spans longer than `minSpanMm`.
 */
export function subtractIntervals1D(
  totalLength: number,
  cuts: Interval1D[],
  minSpanMm = MIN_SPAN_MM
): Interval1D[] {
  if (!Number.isFinite(totalLength) || totalLength < minSpanMm) return [];
  if (cuts.length === 0) return [{ start: 0, end: totalLength }];

  const clampedCuts = mergeIntervals1D(
    cuts.map((c) => ({
      start: Math.max(0, Math.min(totalLength, Math.min(c.start, c.end))),
      end: Math.max(0, Math.min(totalLength, Math.max(c.start, c.end))),
    })),
    1
  );

  const surviving: Interval1D[] = [];
  let cursor = 0;

  for (const cut of clampedCuts) {
    if (cut.end - cut.start < 5) continue;
    if (cut.start - cursor >= minSpanMm) {
      surviving.push({ start: cursor, end: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }

  if (totalLength - cursor >= minSpanMm) {
    surviving.push({ start: cursor, end: totalLength });
  }

  return surviving;
}

function pointAlongWall(start: Point2D, end: Point2D, len: number, offsetMm: number): Point2D {
  const t = len > 0 ? offsetMm / len : 0;
  return [
    Math.round((start[0] + (end[0] - start[0]) * t) * 10) / 10,
    Math.round((start[1] + (end[1] - start[1]) * t) * 10) / 10,
  ];
}

/**
 * Projects all demolition records matching `wall.id` onto the wall's 1D centerline `[0, len]`,
 * clamping and merging overlapping intervals cleanly.
 */
export function getDemolishedIntervalsForWall(
  wall: Wall,
  demolishedWalls: DemolishedWallSegment[] | undefined | null
): Interval1D[] {
  if (!demolishedWalls || demolishedWalls.length === 0) return [];
  const len = wallLengthMm(wall.start, wall.end);
  if (len < 10) return [];

  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const rawCuts: Interval1D[] = [];

  for (const demo of demolishedWalls) {
    if (!demo || demo.wall_id !== wall.id) continue;
    const seg = demo.segment;
    if (
      !Array.isArray(seg) ||
      seg.length < 2 ||
      !Array.isArray(seg[0]) ||
      !Array.isArray(seg[1]) ||
      !Number.isFinite(Number(seg[0][0])) ||
      !Number.isFinite(Number(seg[0][1])) ||
      !Number.isFinite(Number(seg[1][0])) ||
      !Number.isFinite(Number(seg[1][1]))
    ) {
      // Legacy fallback: full wall demolition when segment is omitted/malformed
      rawCuts.push({ start: 0, end: len });
      continue;
    }

    const p0 = (Number(seg[0][0]) - wall.start[0]) * ux + (Number(seg[0][1]) - wall.start[1]) * uy;
    const p1 = (Number(seg[1][0]) - wall.start[0]) * ux + (Number(seg[1][1]) - wall.start[1]) * uy;
    const s0 = Math.max(0, Math.min(len, Math.min(p0, p1)));
    const s1 = Math.max(0, Math.min(len, Math.max(p0, p1)));
    if (s1 - s0 >= 10) {
      rawCuts.push({ start: s0, end: s1 });
    }
  }

  return mergeIntervals1D(rawCuts);
}

/**
 * Single Source of Truth (SSOT) for active solid wall segments after partial or full demolition.
 * Used identically across 2D Canvas, 3D Builder, DXF Export, Room Topology, BOQ, Ergonomics, and Rules.
 */
export function getActiveWallSegments(
  base: BaseStructure,
  proposal: DesignProposal | null,
  options: ActiveWallOptions = {}
): ActiveWallSegment[] {
  const includeNewWalls = options.includeNewWalls !== false;
  const ignoreDemolition = options.ignoreDemolition === true;
  const demolishedWalls = !ignoreDemolition && proposal ? proposal.demolished_walls : [];

  const result: ActiveWallSegment[] = [];

  for (const wall of base.walls) {
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 10) continue;

    const demoCuts = getDemolishedIntervalsForWall(wall, demolishedWalls);
    const hasCuts = demoCuts.length > 0;
    const spans = hasCuts ? subtractIntervals1D(len, demoCuts) : [{ start: 0, end: len }];

    for (let idx = 0; idx < spans.length; idx++) {
      const span = spans[idx];
      const isIntact = !hasCuts && spans.length === 1;
      const startPt: Point2D = isIntact ? wall.start : pointAlongWall(wall.start, wall.end, len, span.start);
      const endPt: Point2D = isIntact ? wall.end : pointAlongWall(wall.start, wall.end, len, span.end);

      result.push({
        id: isIntact ? wall.id : `${wall.id}__seg_${idx}`,
        sourceWallId: wall.id,
        kind: 'base',
        start: startPt,
        end: endPt,
        thickness: wall.thickness || 180,
        is_load_bearing: wall.is_load_bearing,
        demolishable: wall.demolishable,
        spanStartMm: span.start,
        spanEndMm: span.end,
        isPartialRemainder: hasCuts,
      });
    }
  }

  if (includeNewWalls && proposal?.new_walls?.length) {
    for (let idx = 0; idx < proposal.new_walls.length; idx++) {
      const nw = proposal.new_walls[idx];
      const len = wallLengthMm(nw.start, nw.end);
      if (len < 10) continue;
      const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
      result.push({
        id,
        sourceWallId: id,
        kind: 'new',
        start: nw.start,
        end: nw.end,
        thickness: nw.thickness || 120,
        is_load_bearing: false,
        demolishable: true,
        spanStartMm: 0,
        spanEndMm: len,
        isPartialRemainder: false,
        material: nw.material,
        newWallIndex: idx,
      });
    }
  }

  return result;
}

/**
 * Single Source of Truth (SSOT) for demolished wall spans (merged, clamped 1D cuts per wall).
 */
export function getDemolishedWallSegments(
  base: BaseStructure,
  proposal: DesignProposal | null
): DemolishedWallSpan[] {
  if (!proposal || !proposal.demolished_walls || proposal.demolished_walls.length === 0) {
    return [];
  }

  const spans: DemolishedWallSpan[] = [];
  for (const wall of base.walls) {
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 10) continue;
    const cuts = getDemolishedIntervalsForWall(wall, proposal.demolished_walls);
    for (let idx = 0; idx < cuts.length; idx++) {
      const cut = cuts[idx];
      const cutLen = cut.end - cut.start;
      if (cutLen < 10) continue;
      spans.push({
        id: cuts.length === 1 ? `${wall.id}__demo` : `${wall.id}__demo_${idx}`,
        sourceWallId: wall.id,
        start: pointAlongWall(wall.start, wall.end, len, cut.start),
        end: pointAlongWall(wall.start, wall.end, len, cut.end),
        thickness: wall.thickness || 120,
        is_load_bearing: wall.is_load_bearing,
        spanStartMm: cut.start,
        spanEndMm: cut.end,
        lengthMm: cutLen,
      });
    }
  }

  return spans;
}

/**
 * Checks whether a wall opening's 1D span along its host base wall is cut by demolition.
 * Preserves openings sitting on the surviving portion of a partially demolished wall.
 */
export function isOpeningDemolished(
  opening: Opening,
  baseWall: Wall | undefined,
  proposal: DesignProposal | null
): boolean {
  if (!baseWall || !proposal || !proposal.demolished_walls?.length) return false;
  const len = wallLengthMm(baseWall.start, baseWall.end);
  if (len < 10) return false;
  const cuts = getDemolishedIntervalsForWall(baseWall, proposal.demolished_walls);
  if (cuts.length === 0) return false;

  const s0 = Math.max(0, opening.offset_from_start);
  const s1 = Math.min(len, opening.offset_from_start + opening.width);
  if (s1 - s0 < 10) return false;

  return cuts.some((c) => Math.min(s1, c.end) - Math.max(s0, c.start) > 20);
}

/**
 * Collects all surviving base openings and active proposal new openings with their resolved host walls.
 */
export function getActiveOpenings(
  base: BaseStructure,
  proposal: DesignProposal | null,
  options: { includeNewOpenings?: boolean; ignoreDemolition?: boolean } = {}
): ResolvedActiveOpening[] {
  const includeNewOpenings = options.includeNewOpenings !== false;
  const ignoreDemolition = options.ignoreDemolition === true;

  const baseWallMap = new Map<string, Wall>();
  for (const w of base.walls) baseWallMap.set(w.id, w);

  const newWallMap = new Map<string, { id: string; start: Point2D; end: Point2D; thickness: number; is_load_bearing: boolean }>();
  if (proposal?.new_walls?.length) {
    proposal.new_walls.forEach((nw, idx) => {
      const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
      newWallMap.set(id, {
        id,
        start: nw.start,
        end: nw.end,
        thickness: nw.thickness || 120,
        is_load_bearing: false,
      });
    });
  }

  const active: ResolvedActiveOpening[] = [];

  for (const op of base.openings) {
    const wall = baseWallMap.get(op.wall_id);
    if (!wall) continue;
    if (!ignoreDemolition && isOpeningDemolished(op, wall, proposal)) continue;
    active.push({
      opening: op,
      hostWall: {
        id: wall.id,
        start: wall.start,
        end: wall.end,
        thickness: wall.thickness || 180,
        is_load_bearing: wall.is_load_bearing,
      },
      isNew: false,
    });
  }

  if (includeNewOpenings && proposal?.new_openings?.length) {
    proposal.new_openings.forEach((op, idx) => {
      const baseWall = baseWallMap.get(op.wall_id);
      if (baseWall) {
        if (!ignoreDemolition && isOpeningDemolished(op, baseWall, proposal)) return;
        active.push({
          opening: op,
          hostWall: {
            id: baseWall.id,
            start: baseWall.start,
            end: baseWall.end,
            thickness: baseWall.thickness || 180,
            is_load_bearing: baseWall.is_load_bearing,
          },
          isNew: true,
          newIndex: idx,
        });
        return;
      }
      const nw = newWallMap.get(op.wall_id);
      if (nw) {
        active.push({
          opening: op,
          hostWall: nw,
          isNew: true,
          newIndex: idx,
        });
      }
    });
  }

  return active;
}
