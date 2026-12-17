/**
 * 100mm Uint8Array Occupancy Grid & Binary-Heap A* Circulation Connectivity Checker
 *
 * Implements the RFC Section 2 & PR #3A specification:
 *   - 100% pure TypeScript (zero Node.js dependencies; works in browser & server)
 *   - 100mm grid resolution backed by reusable `Uint8Array` / `Int32Array` buffers
 *   - Stamp-based O(1) A* workspace reset & flat binary min-heap (zero GC churn)
 *   - Verifies clear-width walkway connectivity between room portals, windows, and
 *     furniture operating points via morphological obstacle inflation
 */

import type { Point2D } from '../../shared/bimSchema';
import {
  type FastObb2D,
  type PolygonFlatBuffers,
  buildPolygonFlatBuffers,
  pointInObb,
  pointInPolygonFast,
  pointToPolygonBoundaryDistance,
} from './obb2dFast';

export const OCCUPANCY_CELL_SIZE_MM = 100;

export interface RoomGridWorkspace {
  minX: number;
  minY: number;
  cols: number;
  rows: number;
  cellSizeMm: number;
  /** 1 = inside room polygon, 0 = outside / wall */
  staticMask: Uint8Array;
  /** Precomputed shortest distance (mm) from each cell center to the room polygon boundary */
  wallDistMm: Uint16Array;
  /** Scratch occupancy map for current furniture layout (1 = walkable, 0 = blocked) */
  occupancy: Uint8Array;
  /** Reusable A* buffers */
  gScore: Int32Array;
  parentIdx: Int32Array;
  closedStamp: Uint32Array;
  openedStamp: Uint32Array;
  currentStamp: number;
  /** Reusable flat binary min-heap */
  heapNode: Int32Array;
  heapF: Int32Array;
  heapSize: number;
}

export interface AStarPathResult {
  connected: boolean;
  pathLengthMm: number;
  /** Sampled world-space path points (populated only when `collectPath` is true) */
  pathPoints?: Point2D[];
}

export interface CirculationPairCheck {
  from: Point2D;
  to: Point2D;
  label?: string;
}

export interface RoomCirculationEvalResult {
  allHardConnected: boolean;
  allComfortConnected: boolean;
  disconnectedHardCount: number;
  disconnectedComfortCount: number;
  totalPathLengthMm: number;
}

/**
 * Builds a reusable 100mm occupancy grid workspace for a room polygon.
 * Constructed once per room and reused across all 4 solver tracks and iterations.
 */
export function createRoomGridWorkspace(
  polygon: Point2D[],
  cellSizeMm = OCCUPANCY_CELL_SIZE_MM,
  precomputedPoly?: PolygonFlatBuffers
): RoomGridWorkspace {
  const poly = precomputedPoly ?? buildPolygonFlatBuffers(polygon);
  const pad = cellSizeMm;
  const minX = Math.floor((poly.minX - pad) / cellSizeMm) * cellSizeMm;
  const minY = Math.floor((poly.minY - pad) / cellSizeMm) * cellSizeMm;
  const maxX = Math.ceil((poly.maxX + pad) / cellSizeMm) * cellSizeMm;
  const maxY = Math.ceil((poly.maxY + pad) / cellSizeMm) * cellSizeMm;

  const cols = Math.max(4, Math.min(220, Math.ceil((maxX - minX) / cellSizeMm)));
  const rows = Math.max(4, Math.min(220, Math.ceil((maxY - minY) / cellSizeMm)));
  const total = cols * rows;

  const staticMask = new Uint8Array(total);
  const wallDistMm = new Uint16Array(total);
  for (let r = 0; r < rows; r++) {
    const cy = minY + (r + 0.5) * cellSizeMm;
    const rowOffset = r * cols;
    for (let c = 0; c < cols; c++) {
      const cx = minX + (c + 0.5) * cellSizeMm;
      if (pointInPolygonFast(cx, cy, poly, 5)) {
        staticMask[rowOffset + c] = 1;
        const dWall = pointToPolygonBoundaryDistance(cx, cy, poly);
        wallDistMm[rowOffset + c] = Math.min(65535, Math.round(dWall));
      }
    }
  }

  return {
    minX,
    minY,
    cols,
    rows,
    cellSizeMm,
    staticMask,
    wallDistMm,
    occupancy: new Uint8Array(total),
    gScore: new Int32Array(total),
    parentIdx: new Int32Array(total),
    closedStamp: new Uint32Array(total),
    openedStamp: new Uint32Array(total),
    currentStamp: 1,
    heapNode: new Int32Array(total + 4),
    heapF: new Int32Array(total + 4),
    heapSize: 0,
  };
}

/**
 * Rasterizes a set of furniture OBBs onto `ws.occupancy` (starting from `ws.staticMask`).
 * Inflates each OBB by `inflateRadiusMm` to enforce a required minimum passage clear width.
 */
export function rasterizeObstaclesOntoGrid(
  ws: RoomGridWorkspace,
  obbs: readonly FastObb2D[],
  inflateRadiusMm: number
): void {
  const cell = ws.cellSizeMm;
  const cols = ws.cols;
  const rows = ws.rows;
  const minX = ws.minX;
  const minY = ws.minY;
  const occ = ws.occupancy;
  const staticMask = ws.staticMask;
  const wallDist = ws.wallDistMm;
  const inflate = Math.max(0, inflateRadiusMm);
  const total = cols * rows;

  // Apply C-space erosion against room walls simultaneously with obstacle inflation
  for (let idx = 0; idx < total; idx++) {
    occ[idx] = staticMask[idx] === 1 && wallDist[idx] >= inflate ? 1 : 0;
  }

  for (let i = 0; i < obbs.length; i++) {
    const obb = obbs[i];
    const c0 = Math.max(0, Math.floor((obb.aabbMinX - inflate - minX) / cell));
    const c1 = Math.min(cols - 1, Math.floor((obb.aabbMaxX + inflate - minX) / cell));
    const r0 = Math.max(0, Math.floor((obb.aabbMinY - inflate - minY) / cell));
    const r1 = Math.min(rows - 1, Math.floor((obb.aabbMaxY + inflate - minY) / cell));

    if (c0 > c1 || r0 > r1) continue;

    for (let r = r0; r <= r1; r++) {
      const py = minY + (r + 0.5) * cell;
      const rowOffset = r * cols;
      for (let c = c0; c <= c1; c++) {
        if (occ[rowOffset + c] === 0) continue;
        const px = minX + (c + 0.5) * cell;
        if (pointInObb(px, py, obb, inflate)) {
          occ[rowOffset + c] = 0;
        }
      }
    }
  }
}

function worldToCell(ws: RoomGridWorkspace, pt: Point2D): { c: number; r: number } {
  const c = Math.max(0, Math.min(ws.cols - 1, Math.floor((pt[0] - ws.minX) / ws.cellSizeMm)));
  const r = Math.max(0, Math.min(ws.rows - 1, Math.floor((pt[1] - ws.minY) / ws.cellSizeMm)));
  return { c, r };
}

/**
 * Finds the nearest walkable cell within a bounded search radius around (c, r),
 * useful when a portal threshold lies right on a wall boundary.
 */
function findNearestWalkableCell(
  ws: RoomGridWorkspace,
  c0: number,
  r0: number,
  maxRadiusCells = 4
): number {
  const cols = ws.cols;
  const rows = ws.rows;
  const occ = ws.occupancy;

  const startIdx = r0 * cols + c0;
  if (occ[startIdx] === 1) return startIdx;

  let bestIdx = -1;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (let rad = 1; rad <= maxRadiusCells; rad++) {
    const rMin = Math.max(0, r0 - rad);
    const rMax = Math.min(rows - 1, r0 + rad);
    const cMin = Math.max(0, c0 - rad);
    const cMax = Math.min(cols - 1, c0 + rad);

    for (let r = rMin; r <= rMax; r++) {
      const dr = r - r0;
      const rowOffset = r * cols;
      for (let c = cMin; c <= cMax; c++) {
        if (r !== rMin && r !== rMax && c !== cMin && c !== cMax) continue;
        if (occ[rowOffset + c] !== 1) continue;
        const dc = c - c0;
        const dSq = dr * dr + dc * dc;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = rowOffset + c;
        }
      }
    }
    if (bestIdx >= 0) return bestIdx;
  }

  return -1;
}

function heapPush(ws: RoomGridWorkspace, nodeIdx: number, fVal: number): void {
  let i = ws.heapSize++;
  const nodes = ws.heapNode;
  const fs = ws.heapF;
  nodes[i] = nodeIdx;
  fs[i] = fVal;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (fs[p] <= fs[i]) break;
    const tmpN = nodes[p];
    const tmpF = fs[p];
    nodes[p] = nodes[i];
    fs[p] = fs[i];
    nodes[i] = tmpN;
    fs[i] = tmpF;
    i = p;
  }
}

function heapPop(ws: RoomGridWorkspace): number {
  const nodes = ws.heapNode;
  const fs = ws.heapF;
  const top = nodes[0];
  const last = --ws.heapSize;
  if (last > 0) {
    nodes[0] = nodes[last];
    fs[0] = fs[last];
    let i = 0;
    while (true) {
      const l = (i << 1) + 1;
      if (l >= last) break;
      const r = l + 1;
      let smallest = l;
      if (r < last && fs[r] < fs[l]) smallest = r;
      if (fs[i] <= fs[smallest]) break;
      const tmpN = nodes[i];
      const tmpF = fs[i];
      nodes[i] = nodes[smallest];
      fs[i] = fs[smallest];
      nodes[smallest] = tmpN;
      fs[smallest] = tmpF;
      i = smallest;
    }
  }
  return top;
}

const NEIGHBOR_DC = [1, -1, 0, 0, 1, 1, -1, -1];
const NEIGHBOR_DR = [0, 0, 1, -1, 1, -1, 1, -1];
const NEIGHBOR_COST = [10, 10, 10, 10, 14, 14, 14, 14];

/**
 * Runs 8-connected binary-heap A* on the currently rasterized `ws.occupancy`.
 * Uses stamp-based O(1) reset so repeated calls allocate zero memory.
 */
export function runAStarOnCurrentGrid(
  ws: RoomGridWorkspace,
  startPt: Point2D,
  goalPt: Point2D,
  collectPath = false
): AStarPathResult {
  const sCell = worldToCell(ws, startPt);
  const gCell = worldToCell(ws, goalPt);

  const startIdx = findNearestWalkableCell(ws, sCell.c, sCell.r, 4);
  const goalIdx = findNearestWalkableCell(ws, gCell.c, gCell.r, 4);
  if (startIdx < 0 || goalIdx < 0) {
    return { connected: false, pathLengthMm: 0 };
  }
  if (startIdx === goalIdx) {
    return {
      connected: true,
      pathLengthMm: 0,
      pathPoints: collectPath ? [startPt, goalPt] : undefined,
    };
  }

  // Advance stamp (wrap safely if needed)
  ws.currentStamp++;
  if (ws.currentStamp >= 0xfffffffe) {
    ws.closedStamp.fill(0);
    ws.openedStamp.fill(0);
    ws.currentStamp = 1;
  }
  const stamp = ws.currentStamp;

  const cols = ws.cols;
  const rows = ws.rows;
  const occ = ws.occupancy;
  const gScore = ws.gScore;
  const parentIdx = ws.parentIdx;
  const closedStamp = ws.closedStamp;
  const openedStamp = ws.openedStamp;

  const goalC = goalIdx % cols;
  const goalR = (goalIdx / cols) | 0;
  const startC = startIdx % cols;
  const startR = (startIdx / cols) | 0;

  const octileHeuristic = (c: number, r: number): number => {
    const dc = Math.abs(c - goalC);
    const dr = Math.abs(r - goalR);
    return dc < dr ? 14 * dc + 10 * (dr - dc) : 14 * dr + 10 * (dc - dr);
  };

  ws.heapSize = 0;
  gScore[startIdx] = 0;
  parentIdx[startIdx] = -1;
  openedStamp[startIdx] = stamp;
  heapPush(ws, startIdx, octileHeuristic(startC, startR));

  while (ws.heapSize > 0) {
    const curr = heapPop(ws);
    if (closedStamp[curr] === stamp) continue;
    closedStamp[curr] = stamp;

    if (curr === goalIdx) {
      const lengthMm = (gScore[curr] / 10) * ws.cellSizeMm;
      if (!collectPath) {
        return { connected: true, pathLengthMm: lengthMm };
      }
      const rev: Point2D[] = [];
      let p = curr;
      while (p >= 0) {
        const pc = p % cols;
        const pr = (p / cols) | 0;
        rev.push([
          ws.minX + (pc + 0.5) * ws.cellSizeMm,
          ws.minY + (pr + 0.5) * ws.cellSizeMm,
        ]);
        p = parentIdx[p];
      }
      rev.reverse();
      return { connected: true, pathLengthMm: lengthMm, pathPoints: rev };
    }

    const cc = curr % cols;
    const cr = (curr / cols) | 0;
    const baseG = gScore[curr];

    for (let k = 0; k < 8; k++) {
      const nc = cc + NEIGHBOR_DC[k];
      const nr = cr + NEIGHBOR_DR[k];
      if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
      const next = nr * cols + nc;
      if (occ[next] !== 1 || closedStamp[next] === stamp) continue;

      // Prevent diagonal corner cutting across blocked cells
      if (k >= 4) {
        if (occ[cr * cols + nc] !== 1 || occ[nr * cols + cc] !== 1) continue;
      }

      const tentativeG = baseG + NEIGHBOR_COST[k];
      if (openedStamp[next] !== stamp || tentativeG < gScore[next]) {
        openedStamp[next] = stamp;
        gScore[next] = tentativeG;
        parentIdx[next] = curr;
        heapPush(ws, next, tentativeG + octileHeuristic(nc, nr));
      }
    }
  }

  return { connected: false, pathLengthMm: 0 };
}

/**
 * Evaluates circulation connectivity for a set of (from, to) pairs under both
 * hard minimum clear width and comfort clear width.
 */
export function evaluateRoomCirculationGrid(
  ws: RoomGridWorkspace,
  obbs: readonly FastObb2D[],
  pairs: readonly CirculationPairCheck[],
  hardMinWidthMm: number,
  comfortWidthMm: number
): RoomCirculationEvalResult {
  if (pairs.length === 0) {
    return {
      allHardConnected: true,
      allComfortConnected: true,
      disconnectedHardCount: 0,
      disconnectedComfortCount: 0,
      totalPathLengthMm: 0,
    };
  }

  // Inflation radius = half of (requiredClearWidth - single walkable cell width)
  const hardInflate = Math.max(0, (hardMinWidthMm - ws.cellSizeMm) * 0.5);
  rasterizeObstaclesOntoGrid(ws, obbs, hardInflate);

  let disconnectedHardCount = 0;
  let totalPathLengthMm = 0;

  for (let i = 0; i < pairs.length; i++) {
    const res = runAStarOnCurrentGrid(ws, pairs[i].from, pairs[i].to, false);
    if (!res.connected) {
      disconnectedHardCount++;
    } else {
      totalPathLengthMm += res.pathLengthMm;
    }
  }

  let disconnectedComfortCount = disconnectedHardCount;
  if (comfortWidthMm > hardMinWidthMm + 20) {
    const comfortInflate = Math.max(0, (comfortWidthMm - ws.cellSizeMm) * 0.5);
    rasterizeObstaclesOntoGrid(ws, obbs, comfortInflate);
    disconnectedComfortCount = 0;
    for (let i = 0; i < pairs.length; i++) {
      const res = runAStarOnCurrentGrid(ws, pairs[i].from, pairs[i].to, false);
      if (!res.connected) {
        disconnectedComfortCount++;
      }
    }
  }

  return {
    allHardConnected: disconnectedHardCount === 0,
    allComfortConnected: disconnectedComfortCount === 0,
    disconnectedHardCount,
    disconnectedComfortCount,
    totalPathLengthMm,
  };
}
