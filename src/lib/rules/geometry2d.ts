import { BooleanOperations, Point, Polygon, Segment } from '@flatten-js/core';
import {
  type FurnitureBlock,
  type Opening,
  type Point2D,
  wallLengthMm,
} from '../../shared/bimSchema';
import { getBlock3DSpec } from '../bim3dCatalog';
import type { BimBounds3D } from './types';

export interface FurnitureZRange {
  zMin: number;
  zMax: number;
}

/** Resolves 3D vertical range [zMin, zMax] in mm for a furniture/appliance block */
export function getFurnitureZRange(
  furn: FurnitureBlock,
  wardrobeHeightMm: number,
  netHeightMm: number
): FurnitureZRange {
  const spec = getBlock3DSpec(furn.block_name, wardrobeHeightMm, netHeightMm);
  const specMin =
    spec.parts.length > 0 ? Math.min(...spec.parts.map((p) => p.baseZMm)) : 0;
  const specMax = spec.totalHeightMm;
  const zMin = furn.z_min_mm ?? specMin;
  const zMax = furn.z_max_mm ?? Math.max(zMin + 100, specMax);
  return { zMin, zMax };
}

export function zRangesOverlap(a: FurnitureZRange, b: FurnitureZRange, toleranceMm = 10): boolean {
  return Math.min(a.zMax, b.zMax) - Math.max(a.zMin, b.zMin) > toleranceMm;
}

/** Converts furniture local (lx, ly) to world [x, y] */
export function furnLocalToWorld(item: FurnitureBlock, lx: number, ly: number): Point2D {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    item.insert_point[0] + lx * c - ly * s,
    item.insert_point[1] + lx * s + ly * c,
  ];
}

/** Converts world [x, y] into furniture local coordinates (lx, ly) */
export function worldToFurnLocal(item: FurnitureBlock, pt: Point2D): Point2D {
  const rad = ((-item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt[0] - item.insert_point[0];
  const dy = pt[1] - item.insert_point[1];
  return [dx * c - dy * s, dx * s + dy * c];
}

/** Builds a safe @flatten-js/core Polygon from Point2D[], returning null if degenerate */
export function makePolygon(pts: Point2D[]): Polygon | null {
  if (!pts || pts.length < 3) return null;
  // Deduplicate consecutive near-identical vertices
  const cleaned: Point2D[] = [];
  for (const pt of pts) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
    const prev = cleaned[cleaned.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > 0.5) {
      cleaned.push(pt);
    }
  }
  if (cleaned.length >= 2) {
    const first = cleaned[0];
    const last = cleaned[cleaned.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 0.5) {
      cleaned.pop();
    }
  }
  if (cleaned.length < 3) return null;

  // Normalize winding to canonical mathematical CCW (positive signed area) so
  // @flatten-js/core BooleanOperations.intersect never treats a CW ring as a hole.
  let signedArea2 = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const [x1, y1] = cleaned[i];
    const [x2, y2] = cleaned[(i + 1) % cleaned.length];
    signedArea2 += x1 * y2 - x2 * y1;
  }
  if (Math.abs(signedArea2) < 2) return null;
  const ccwPts = signedArea2 < 0 ? [...cleaned].reverse() : cleaned;

  try {
    const poly = new Polygon(ccwPts);
    if (!Number.isFinite(poly.area()) || poly.area() < 1) return null;
    return poly;
  } catch {
    return null;
  }
}

/** World-space 4 corners of a furniture block OBB (optionally padded along local X/Y) */
export function getFurnitureObbPoints(item: FurnitureBlock, padX = 0, padY = 0): Point2D[] {
  const hw = Math.max(10, item.width / 2 + padX);
  const hd = Math.max(10, item.depth / 2 + padY);
  return [
    furnLocalToWorld(item, -hw, -hd),
    furnLocalToWorld(item, hw, -hd),
    furnLocalToWorld(item, hw, hd),
    furnLocalToWorld(item, -hw, hd),
  ];
}

export function getFurnitureObbPolygon(item: FurnitureBlock, padX = 0, padY = 0): Polygon | null {
  return makePolygon(getFurnitureObbPoints(item, padX, padY));
}

/** World-space rectangle polygon for a local sub-box [xMin, xMax] x [yMin, yMax] on a furniture block */
export function getFurnitureLocalRectPoints(
  item: FurnitureBlock,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number
): Point2D[] {
  return [
    furnLocalToWorld(item, xMin, yMin),
    furnLocalToWorld(item, xMax, yMin),
    furnLocalToWorld(item, xMax, yMax),
    furnLocalToWorld(item, xMin, yMax),
  ];
}

export function getFurnitureLocalRectPolygon(
  item: FurnitureBlock,
  xMin: number,
  xMax: number,
  yMin: number,
  yMax: number
): Polygon | null {
  return makePolygon(getFurnitureLocalRectPoints(item, xMin, xMax, yMin, yMax));
}

/** Builds a rectangular strip polygon around segment [start, end] with width `thickness` */
export function getStripPoints(start: Point2D, end: Point2D, thickness: number): Point2D[] {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < 1 || thickness < 1) return [];
  const nx = (-dy / len) * (thickness / 2);
  const ny = (dx / len) * (thickness / 2);
  return [
    [start[0] + nx, start[1] + ny],
    [end[0] + nx, end[1] + ny],
    [end[0] - nx, end[1] - ny],
    [start[0] - nx, start[1] - ny],
  ];
}

export function getStripPolygon(start: Point2D, end: Point2D, thickness: number): Polygon | null {
  return makePolygon(getStripPoints(start, end, thickness));
}

/** Exact intersection area in mm² between two polygons using @flatten-js/core BooleanOperations */
export function polygonIntersectionArea(a: Polygon | null, b: Polygon | null): number {
  if (!a || !b) return 0;
  try {
    // Fast AABB reject first
    if (!a.box.intersect(b.box)) return 0;
    const inter = BooleanOperations.intersect(a, b);
    const area = inter.area();
    return Number.isFinite(area) ? area : 0;
  } catch {
    // Fallback if boolean operation hits a numerical corner case
    try {
      const pts = a.intersect(b);
      if (pts.length >= 2) return 5000;
      if (a.contains(b) || b.contains(a)) return Math.min(a.area(), b.area());
    } catch {
      return 0;
    }
    return 0;
  }
}

export function polygonsOverlap(a: Polygon | null, b: Polygon | null, minAreaMm2 = 1000): boolean {
  return polygonIntersectionArea(a, b) > minAreaMm2;
}

/** Minimum Euclidean distance + shortest segment endpoints between two polygons */
export function polygonDistance(
  a: Polygon | null,
  b: Polygon | null
): { distance: number; p1: Point2D; p2: Point2D } | null {
  if (!a || !b) return null;
  try {
    const [dist, seg] = a.distanceTo(b);
    if (!Number.isFinite(dist) || !seg) return null;
    return {
      distance: dist,
      p1: [Math.round(seg.ps.x), Math.round(seg.ps.y)],
      p2: [Math.round(seg.pe.x), Math.round(seg.pe.y)],
    };
  } catch {
    return null;
  }
}

/** Checks if a line segment strictly crosses a polygon or wall segment */
export function segmentIntersectsPolygon(p1: Point2D, p2: Point2D, poly: Polygon | null): boolean {
  if (!poly) return false;
  try {
    const seg = new Segment(new Point(p1[0], p1[1]), new Point(p2[0], p2[1]));
    if (poly.intersect(seg).length > 0) return true;
    const mid = new Point((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2);
    return poly.contains(mid);
  } catch {
    return false;
  }
}

/** Tests if a 2D point lies inside a polygon */
export function pointInFlattenPolygon(pt: Point2D, poly: Polygon | null): boolean {
  if (!poly) return false;
  try {
    return poly.contains(new Point(pt[0], pt[1]));
  } catch {
    return false;
  }
}

/** Computes a 3D bounding box from a 2D point list and [zMin, zMax] */
export function pointsToBounds3D(pts: Point2D[], zMin: number, zMax: number): BimBounds3D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) {
    return { min: [0, 0, zMin], max: [0, 0, zMax] };
  }
  return {
    min: [Math.round(minX), Math.round(minY), Math.round(zMin)],
    max: [Math.round(maxX), Math.round(maxY), Math.round(zMax)],
  };
}

export function polygonToBounds3D(poly: Polygon, zMin: number, zMax: number): BimBounds3D {
  const b = poly.box;
  return {
    min: [Math.round(b.xmin), Math.round(b.ymin), Math.round(zMin)],
    max: [Math.round(b.xmax), Math.round(b.ymax), Math.round(zMax)],
  };
}

export interface OpeningFrame2D {
  p1: Point2D;
  p2: Point2D;
  mid: Point2D;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  wallLen: number;
  toWorld: (localAlong: number, localPerp: number) => Point2D;
}

/**
 * Local opening frame matching CadCanvas.tsx SVG convention:
 * - local +X along wall from start -> end: (ux, uy)
 * - local +Y perpendicular normal: (nx, ny) = (-uy, ux)
 * - origin at opening start (offset_from_start) on wall centerline
 */
export function getOpeningFrame(
  op: Opening,
  wall: { start: Point2D; end: Point2D; thickness: number }
): OpeningFrame2D {
  const wallLen = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / wallLen;
  const uy = (wall.end[1] - wall.start[1]) / wallLen;
  const nx = -uy;
  const ny = ux;
  const t1 = Math.max(0, Math.min(wallLen, op.offset_from_start));
  const t2 = Math.max(0, Math.min(wallLen, op.offset_from_start + op.width));
  const p1: Point2D = [wall.start[0] + ux * t1, wall.start[1] + uy * t1];
  const p2: Point2D = [wall.start[0] + ux * t2, wall.start[1] + uy * t2];
  const mid: Point2D = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];

  return {
    p1,
    p2,
    mid,
    ux,
    uy,
    nx,
    ny,
    wallLen,
    toWorld: (localAlong: number, localPerp: number): Point2D => [
      p1[0] + ux * localAlong + nx * localPerp,
      p1[1] + uy * localAlong + ny * localPerp,
    ],
  };
}

export interface DoorSwingGeometry {
  sectorPoints: Point2D[];
  sectorPolygon: Polygon | null;
  hinge: Point2D;
  closedTip: Point2D;
  openTip: Point2D;
  swingNormal: Point2D;
  dirY: 1 | -1;
  hingeRight: boolean;
  frame: OpeningFrame2D;
}

/**
 * Constructs the exact 90-degree door swing sector polygon matching `swing_dir` and CadCanvas rendering.
 */
export function buildDoorSwingGeometry(
  op: Opening,
  wall: { start: Point2D; end: Point2D; thickness: number },
  arcSteps = 12
): DoorSwingGeometry | null {
  if (!op.swing_dir || op.width < 100) return null;
  const frame = getOpeningFrame(op, wall);
  const dirY: 1 | -1 = op.swing_dir === 'left_out' || op.swing_dir === 'right_out' ? -1 : 1;
  const hingeRight = op.swing_dir === 'right_in' || op.swing_dir === 'right_out';
  const r = op.width;
  const hx = hingeRight ? r : 0;
  const ex = hingeRight ? 0 : r;

  // Sweep angle in local opening coordinates around hinge (hx, 0):
  // Closed tip is at (ex - hx, 0) -> angle 0 (if !hingeRight) or PI (if hingeRight)
  // Open tip is at (0, dirY * r) -> angle dirY * PI/2
  const startAngle = hingeRight ? Math.PI : 0;
  let endAngle = dirY > 0 ? Math.PI / 2 : -Math.PI / 2;
  if (hingeRight && dirY < 0) {
    // Sweep smoothly from +PI to +1.5*PI (same as -PI/2)
    endAngle = (3 * Math.PI) / 2;
  }

  const sectorPoints: Point2D[] = [frame.toWorld(hx, 0)];
  for (let step = 0; step <= arcSteps; step++) {
    const t = step / arcSteps;
    const angle = startAngle + (endAngle - startAngle) * t;
    const lx = hx + Math.cos(angle) * r;
    const ly = Math.sin(angle) * r;
    sectorPoints.push(frame.toWorld(lx, ly));
  }

  const sectorPolygon = makePolygon(sectorPoints);
  return {
    sectorPoints,
    sectorPolygon,
    hinge: frame.toWorld(hx, 0),
    closedTip: frame.toWorld(ex, 0),
    openTip: frame.toWorld(hx, dirY * r),
    swingNormal: [frame.nx * dirY, frame.ny * dirY],
    dirY,
    hingeRight,
    frame,
  };
}
