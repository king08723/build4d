import {
  wallLengthMm,
  type Opening,
  type OpeningType,
  type Point2D,
  type SwingDir,
  type Wall,
} from '../shared/bimSchema';

export interface OpeningPresetSpec {
  type: OpeningType;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  sill_height_ld: number;
  swing_dir: SwingDir;
}

export const OPENING_TYPE_LIST: OpeningType[] = [
  'window',
  'bay_window',
  'french_window',
  'door',
  'entry_door',
  'sliding_door',
  'archway',
];

export const DEFAULT_OPENING_SPECS: Record<OpeningType, OpeningPresetSpec> = {
  window: {
    type: 'window',
    label: '普通窗',
    shortLabel: '窗 1500',
    width: 1500,
    height: 1500,
    sill_height_ld: 900,
    swing_dir: null,
  },
  bay_window: {
    type: 'bay_window',
    label: '飘窗',
    shortLabel: '飘窗 1800',
    width: 1800,
    height: 1600,
    sill_height_ld: 500,
    swing_dir: null,
  },
  french_window: {
    type: 'french_window',
    label: '落地窗',
    shortLabel: '落地 2200',
    width: 2200,
    height: 2100,
    sill_height_ld: 100,
    swing_dir: null,
  },
  door: {
    type: 'door',
    label: '平开门',
    shortLabel: '平开 850',
    width: 850,
    height: 2100,
    sill_height_ld: 0,
    swing_dir: 'left_in',
  },
  entry_door: {
    type: 'entry_door',
    label: '入户门',
    shortLabel: '入户 1000',
    width: 1000,
    height: 2100,
    sill_height_ld: 0,
    swing_dir: 'left_in',
  },
  sliding_door: {
    type: 'sliding_door',
    label: '推拉门',
    shortLabel: '推拉 1500',
    width: 1500,
    height: 2100,
    sill_height_ld: 0,
    swing_dir: null,
  },
  archway: {
    type: 'archway',
    label: '垭口',
    shortLabel: '垭口 1200',
    width: 1200,
    height: 2100,
    sill_height_ld: 0,
    swing_dir: null,
  },
};

export const MIN_OPENING_WIDTH_MM = 300;
const SNAP_MM = 50;

function snapMm(v: number, step = SNAP_MM): number {
  return Math.round(v / step) * step;
}

/**
 * Project a world point onto a wall centerline and return signed distance from wall.start.
 */
export function projectPointAlongWall(wall: Pick<Wall, 'start' | 'end'>, pt: Point2D): number {
  const len = wallLengthMm(wall.start, wall.end);
  if (len <= 1e-3) return 0;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  return (pt[0] - wall.start[0]) * ux + (pt[1] - wall.start[1]) * uy;
}

/**
 * Compute clamped offset_from_start and effective width when placing an opening on a base wall.
 * Returns null if the wall is shorter than MIN_OPENING_WIDTH_MM.
 */
export function computeOpeningPlacementOnWall(
  wall: Pick<Wall, 'start' | 'end'>,
  clickPt: Point2D,
  desiredWidth: number
): { offset_from_start: number; width: number } | null {
  const len = wallLengthMm(wall.start, wall.end);
  if (len < MIN_OPENING_WIDTH_MM) return null;

  const margin = len >= desiredWidth + 160 ? 80 : 0;
  const maxWidth = Math.max(MIN_OPENING_WIDTH_MM, Math.floor((len - margin * 2) / SNAP_MM) * SNAP_MM);
  const width = Math.max(MIN_OPENING_WIDTH_MM, Math.min(desiredWidth, maxWidth || len));
  const proj = projectPointAlongWall(wall, clickPt);
  const rawOffset = snapMm(proj - width / 2);
  const maxOffset = Math.max(0, Math.round(len - width - margin));
  const minOffset = Math.min(margin, maxOffset);
  const offset_from_start = Math.max(minOffset, Math.min(maxOffset, rawOffset));
  return { offset_from_start, width };
}

/**
 * Slide an existing opening along its host wall while clamping inside [0, wallLen - width].
 */
export function moveOpeningOnWall(
  wall: Pick<Wall, 'start' | 'end'>,
  opening: Pick<Opening, 'offset_from_start' | 'width'>,
  worldPt: Point2D,
  grabOffsetOnWall: number
): number {
  const len = wallLengthMm(wall.start, wall.end);
  const proj = projectPointAlongWall(wall, worldPt);
  const raw = snapMm(proj - grabOffsetOnWall);
  const maxOffset = Math.max(0, Math.round(len - opening.width));
  return Math.max(0, Math.min(maxOffset, raw));
}

/**
 * Resize an opening by dragging either its 'start' or 'end' edge along the host wall.
 */
export function resizeOpeningOnWall(
  wall: Pick<Wall, 'start' | 'end'>,
  opening: Pick<Opening, 'offset_from_start' | 'width'>,
  side: 'start' | 'end',
  worldPt: Point2D
): { offset_from_start: number; width: number } {
  const len = Math.round(wallLengthMm(wall.start, wall.end));
  const proj = snapMm(projectPointAlongWall(wall, worldPt));
  const curStart = opening.offset_from_start;
  const curEnd = opening.offset_from_start + opening.width;

  if (side === 'start') {
    const nextStart = Math.max(0, Math.min(curEnd - MIN_OPENING_WIDTH_MM, proj));
    return {
      offset_from_start: nextStart,
      width: Math.max(MIN_OPENING_WIDTH_MM, curEnd - nextStart),
    };
  }

  const nextEnd = Math.min(len, Math.max(curStart + MIN_OPENING_WIDTH_MM, proj));
  return {
    offset_from_start: curStart,
    width: Math.max(MIN_OPENING_WIDTH_MM, nextEnd - curStart),
  };
}

/**
 * Translate a wall segment by (dx, dy) snapped to 50mm grid.
 */
export function translateWallSegment(
  origStart: Point2D,
  origEnd: Point2D,
  dx: number,
  dy: number
): { start: Point2D; end: Point2D } {
  const sdx = snapMm(dx);
  const sdy = snapMm(dy);
  return {
    start: [Math.round(origStart[0] + sdx), Math.round(origStart[1] + sdy)],
    end: [Math.round(origEnd[0] + sdx), Math.round(origEnd[1] + sdy)],
  };
}

/**
 * Create a default rectangular room polygon centered at `center`.
 */
export function createDefaultRoomPolygon(
  center: Point2D,
  halfW = 1500,
  halfH = 1500
): Point2D[] {
  const cx = snapMm(center[0]);
  const cy = snapMm(center[1]);
  return [
    [cx - halfW, cy - halfH],
    [cx + halfW, cy - halfH],
    [cx + halfW, cy + halfH],
    [cx - halfW, cy + halfH],
  ];
}

/**
 * Insert a new vertex at the midpoint of edge `edgeIndex -> (edgeIndex + 1) % n`.
 */
export function insertRoomVertex(polygon: Point2D[], edgeIndex: number): Point2D[] {
  if (polygon.length < 3 || edgeIndex < 0 || edgeIndex >= polygon.length) return polygon;
  const a = polygon[edgeIndex];
  const b = polygon[(edgeIndex + 1) % polygon.length];
  const mid: Point2D = [snapMm((a[0] + b[0]) / 2), snapMm((a[1] + b[1]) / 2)];
  const next = polygon.slice();
  next.splice(edgeIndex + 1, 0, mid);
  return next;
}

/**
 * Remove a vertex from a room polygon, keeping at least 3 vertices.
 */
export function removeRoomVertex(polygon: Point2D[], vertexIndex: number): Point2D[] {
  if (polygon.length <= 3 || vertexIndex < 0 || vertexIndex >= polygon.length) return polygon;
  return polygon.filter((_, idx) => idx !== vertexIndex);
}
