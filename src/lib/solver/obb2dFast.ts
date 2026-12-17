/**
 * Zero-Allocation Pure Numeric 2D OBB (Oriented Bounding Box) SAT & Geometry Utilities
 *
 * Designed for high-frequency Simulated Annealing (SA) inner loops in both
 * Node.js and browser environments (100% pure TypeScript, zero Node/external deps).
 *
 * Coordinate convention strictly aligns with `furnLocalToWorld`, `topologyCompiler.ts`,
 * and `clusterTemplates.ts`:
 *   - Local X axis (width):  uX = (cos(rad), sin(rad))
 *   - Local Y axis (depth):  uY = (-sin(rad), cos(rad))
 *   - Local -Y is the wall-backed rear face; local +Y is the operating front face.
 */

import type { Point2D } from '../../shared/bimSchema';

export interface FastObb2D {
  cx: number;
  cy: number;
  halfW: number;
  halfD: number;
  cos: number;
  sin: number;
  aabbMinX: number;
  aabbMinY: number;
  aabbMaxX: number;
  aabbMaxY: number;
}

export interface PolygonFlatBuffers {
  xs: Float64Array;
  ys: Float64Array;
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ObbBoundaryCheckResult {
  outsideCornerCount: number;
  maxOverflowMm: number;
}

const DEG_TO_RAD = Math.PI / 180;

/**
 * Updates an existing FastObb2D struct in-place (zero allocation).
 */
export function initObbFromPose(
  out: FastObb2D,
  cx: number,
  cy: number,
  width: number,
  depth: number,
  rotationDeg: number
): FastObb2D {
  const rad = rotationDeg * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const extX = halfW * absCos + halfD * absSin;
  const extY = halfW * absSin + halfD * absCos;

  out.cx = cx;
  out.cy = cy;
  out.halfW = halfW;
  out.halfD = halfD;
  out.cos = cos;
  out.sin = sin;
  out.aabbMinX = cx - extX;
  out.aabbMaxX = cx + extX;
  out.aabbMinY = cy - extY;
  out.aabbMaxY = cy + extY;
  return out;
}

export function createEmptyObb(): FastObb2D {
  return {
    cx: 0,
    cy: 0,
    halfW: 0,
    halfD: 0,
    cos: 1,
    sin: 0,
    aabbMinX: 0,
    aabbMinY: 0,
    aabbMaxX: 0,
    aabbMaxY: 0,
  };
}

export function createObbFromPose(
  cx: number,
  cy: number,
  width: number,
  depth: number,
  rotationDeg: number
): FastObb2D {
  return initObbFromPose(createEmptyObb(), cx, cy, width, depth, rotationDeg);
}

/**
 * Builds an operating clearance OBB projecting `frontMm` forward along local +Y
 * from the parent OBB's front face. Zero allocation (writes into `out`).
 */
export function initFrontClearanceObb(
  out: FastObb2D,
  parent: FastObb2D,
  frontMm: number,
  widthScale = 1.0
): FastObb2D {
  const halfFront = frontMm * 0.5;
  const shift = parent.halfD + halfFront;
  // Local +Y direction in world space is (-sin, cos)
  const cx = parent.cx - parent.sin * shift;
  const cy = parent.cy + parent.cos * shift;
  const halfW = parent.halfW * widthScale;
  const halfD = halfFront;
  const absCos = Math.abs(parent.cos);
  const absSin = Math.abs(parent.sin);
  const extX = halfW * absCos + halfD * absSin;
  const extY = halfW * absSin + halfD * absCos;

  out.cx = cx;
  out.cy = cy;
  out.halfW = halfW;
  out.halfD = halfD;
  out.cos = parent.cos;
  out.sin = parent.sin;
  out.aabbMinX = cx - extX;
  out.aabbMaxX = cx + extX;
  out.aabbMinY = cy - extY;
  out.aabbMaxY = cy + extY;
  return out;
}

/**
 * Builds a side clearance OBB projecting `sideMm` along local -X (left, sign=-1)
 * or local +X (right, sign=+1). Zero allocation.
 */
export function initSideClearanceObb(
  out: FastObb2D,
  parent: FastObb2D,
  sideMm: number,
  sign: -1 | 1,
  depthScale = 1.0
): FastObb2D {
  const halfSide = sideMm * 0.5;
  const shift = (parent.halfW + halfSide) * sign;
  // Local +X direction in world space is (cos, sin)
  const cx = parent.cx + parent.cos * shift;
  const cy = parent.cy + parent.sin * shift;
  const halfW = halfSide;
  const halfD = parent.halfD * depthScale;
  const absCos = Math.abs(parent.cos);
  const absSin = Math.abs(parent.sin);
  const extX = halfW * absCos + halfD * absSin;
  const extY = halfW * absSin + halfD * absCos;

  out.cx = cx;
  out.cy = cy;
  out.halfW = halfW;
  out.halfD = halfD;
  out.cos = parent.cos;
  out.sin = parent.sin;
  out.aabbMinX = cx - extX;
  out.aabbMaxX = cx + extX;
  out.aabbMinY = cy - extY;
  out.aabbMaxY = cy + extY;
  return out;
}

/**
 * Fast AABB broadphase disjoint check.
 */
export function aabbDisjoint(a: FastObb2D, b: FastObb2D, marginMm = 0): boolean {
  return (
    a.aabbMaxX + marginMm < b.aabbMinX ||
    b.aabbMaxX + marginMm < a.aabbMinX ||
    a.aabbMaxY + marginMm < b.aabbMinY ||
    b.aabbMaxY + marginMm < a.aabbMinY
  );
}

/**
 * 4-axis Separating Axis Theorem (SAT) signed distance between two 2D OBBs.
 *
 * Returns:
 *   - `< 0`: OBBs overlap; `-returnValue` is the exact Minimum Translation Vector (MTV) penetration depth (mm).
 *   - `>= 0`: OBBs are separated; value is the maximum separation across the 4 face normals
 *             (exact Euclidean distance when axis-aligned, tight lower bound otherwise).
 *
 * Completely allocation-free.
 */
export function obbSatSignedDistance(a: FastObb2D, b: FastObb2D): number {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;

  // Axes of A: uAx = (a.cos, a.sin), uAy = (-a.sin, a.cos)
  // Axes of B: uBx = (b.cos, b.sin), uBy = (-b.sin, b.cos)
  // Dot products between axes:
  // uAx . uBx = a.cos*b.cos + a.sin*b.sin = cos(thetaB - thetaA)
  // uAx . uBy = -a.cos*b.sin + a.sin*b.cos = -sin(thetaB - thetaA)
  const r00 = Math.abs(a.cos * b.cos + a.sin * b.sin);
  const r01 = Math.abs(-a.cos * b.sin + a.sin * b.cos);
  // By orthogonality:
  // |uAy . uBx| = r01, |uAy . uBy| = r00

  // Axis 1: uAx
  const tAx = Math.abs(dx * a.cos + dy * a.sin);
  const sep1 = tAx - (a.halfW + b.halfW * r00 + b.halfD * r01);

  // Axis 2: uAy
  const tAy = Math.abs(-dx * a.sin + dy * a.cos);
  const sep2 = tAy - (a.halfD + b.halfW * r01 + b.halfD * r00);

  // Axis 3: uBx
  const tBx = Math.abs(dx * b.cos + dy * b.sin);
  const sep3 = tBx - (b.halfW + a.halfW * r00 + a.halfD * r01);

  // Axis 4: uBy
  const tBy = Math.abs(-dx * b.sin + dy * b.cos);
  const sep4 = tBy - (b.halfD + a.halfW * r01 + a.halfD * r00);

  let maxSep = sep1;
  if (sep2 > maxSep) maxSep = sep2;
  if (sep3 > maxSep) maxSep = sep3;
  if (sep4 > maxSep) maxSep = sep4;
  return maxSep;
}

/**
 * Fast overlap area approximation (mm^2) when two OBBs intersect; returns 0 if disjoint.
 * Zero allocation.
 */
export function obbOverlapAreaApprox(a: FastObb2D, b: FastObb2D): number {
  if (aabbDisjoint(a, b, 0)) return 0;

  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const r00 = Math.abs(a.cos * b.cos + a.sin * b.sin);
  const r01 = Math.abs(-a.cos * b.sin + a.sin * b.cos);

  const pen1 = a.halfW + b.halfW * r00 + b.halfD * r01 - Math.abs(dx * a.cos + dy * a.sin);
  if (pen1 <= 0) return 0;
  const pen2 = a.halfD + b.halfW * r01 + b.halfD * r00 - Math.abs(-dx * a.sin + dy * a.cos);
  if (pen2 <= 0) return 0;
  const pen3 = b.halfW + a.halfW * r00 + a.halfD * r01 - Math.abs(dx * b.cos + dy * b.sin);
  if (pen3 <= 0) return 0;
  const pen4 = b.halfD + a.halfW * r01 + a.halfD * r00 - Math.abs(-dx * b.sin + dy * b.cos);
  if (pen4 <= 0) return 0;

  const areaA = Math.min(pen1, a.halfW * 2) * Math.min(pen2, a.halfD * 2);
  const areaB = Math.min(pen3, b.halfW * 2) * Math.min(pen4, b.halfD * 2);
  return Math.min(areaA, areaB);
}

/**
 * Squared distance from point (px, py) to segment (ax, ay)-(bx, by).
 */
export function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * vx;
  const projY = ay + t * vy;
  const dx = px - projX;
  const dy = py - projY;
  return dx * dx + dy * dy;
}

/**
 * Exact distance from a point (px, py) to an OBB (0 if inside).
 */
export function pointToObbDistance(px: number, py: number, obb: FastObb2D): number {
  const dx = px - obb.cx;
  const dy = py - obb.cy;
  const lx = dx * obb.cos + dy * obb.sin;
  const ly = -dx * obb.sin + dy * obb.cos;
  const ex = Math.max(0, Math.abs(lx) - obb.halfW);
  const ey = Math.max(0, Math.abs(ly) - obb.halfD);
  return Math.hypot(ex, ey);
}

/**
 * Tests whether point (px, py) is inside an OBB (inclusive of boundary tolerance).
 */
export function pointInObb(px: number, py: number, obb: FastObb2D, epsMm = 0): boolean {
  const dx = px - obb.cx;
  const dy = py - obb.cy;
  const lx = Math.abs(dx * obb.cos + dy * obb.sin);
  if (lx > obb.halfW + epsMm) return false;
  const ly = Math.abs(-dx * obb.sin + dy * obb.cos);
  return ly <= obb.halfD + epsMm;
}

/**
 * Exact minimum Euclidean distance between two OBBs (0 if intersecting).
 * Zero allocation.
 */
export function obbMinDistance(a: FastObb2D, b: FastObb2D): number {
  const sat = obbSatSignedDistance(a, b);
  if (sat <= 0) return 0;

  // Check distance from all 4 corners of A to B and 4 corners of B to A
  let minD = Number.POSITIVE_INFINITY;
  const axW = a.halfW * a.cos;
  const ayW = a.halfW * a.sin;
  const axD = -a.halfD * a.sin;
  const ayD = a.halfD * a.cos;

  let d: number;
  d = pointToObbDistance(a.cx + axW + axD, a.cy + ayW + ayD, b);
  if (d < minD) minD = d;
  d = pointToObbDistance(a.cx - axW + axD, a.cy - ayW + ayD, b);
  if (d < minD) minD = d;
  d = pointToObbDistance(a.cx - axW - axD, a.cy - ayW - ayD, b);
  if (d < minD) minD = d;
  d = pointToObbDistance(a.cx + axW - axD, a.cy + ayW - ayD, b);
  if (d < minD) minD = d;

  const bxW = b.halfW * b.cos;
  const byW = b.halfW * b.sin;
  const bxD = -b.halfD * b.sin;
  const byD = b.halfD * b.cos;

  d = pointToObbDistance(b.cx + bxW + bxD, b.cy + byW + byD, a);
  if (d < minD) minD = d;
  d = pointToObbDistance(b.cx - bxW + bxD, b.cy - byW + byD, a);
  if (d < minD) minD = d;
  d = pointToObbDistance(b.cx - bxW - bxD, b.cy - byW - byD, a);
  if (d < minD) minD = d;
  d = pointToObbDistance(b.cx + bxW - bxD, b.cy + byW - byD, a);
  if (d < minD) minD = d;

  return Math.max(sat, minD);
}

/**
 * Ray-OBB intersection using local-space slab method.
 * Ray: P(t) = (ox, oy) + t * (dx, dy) for t in [0, maxDist].
 * Returns nearest hit distance `t` in [0, maxDist], or `maxDist` if no hit.
 * Note: `(dx, dy)` must be a unit vector. Zero allocation.
 */
export function raycastToObb(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxDist: number,
  obb: FastObb2D
): number {
  const rx = ox - obb.cx;
  const ry = oy - obb.cy;
  const lox = rx * obb.cos + ry * obb.sin;
  const loy = -rx * obb.sin + ry * obb.cos;
  const ldx = dx * obb.cos + dy * obb.sin;
  const ldy = -dx * obb.sin + dy * obb.cos;

  let tMin = 0;
  let tMax = maxDist;

  if (Math.abs(ldx) < 1e-9) {
    if (lox < -obb.halfW || lox > obb.halfW) return maxDist;
  } else {
    const inv = 1 / ldx;
    let t1 = (-obb.halfW - lox) * inv;
    let t2 = (obb.halfW - lox) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return maxDist;
  }

  if (Math.abs(ldy) < 1e-9) {
    if (loy < -obb.halfD || loy > obb.halfD) return maxDist;
  } else {
    const inv = 1 / ldy;
    let t1 = (-obb.halfD - loy) * inv;
    let t2 = (obb.halfD - loy) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tMin) tMin = t1;
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return maxDist;
  }

  return tMin >= 0 && tMin <= maxDist ? tMin : maxDist;
}

/**
 * Segment-OBB intersection test. Zero allocation.
 */
export function segmentIntersectsObb(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  obb: FastObb2D
): boolean {
  const vx = bx - ax;
  const vy = by - ay;
  const len = Math.hypot(vx, vy);
  if (len < 1e-9) {
    return pointInObb(ax, ay, obb, 0);
  }
  const hit = raycastToObb(ax, ay, vx / len, vy / len, len, obb);
  return hit < len - 1e-6 || pointInObb(bx, by, obb, 0);
}

/**
 * Ray-Segment intersection.
 * Ray: P(t) = (ox, oy) + t * (dx, dy), t >= 0.
 * Returns `t` if hit within `[0, maxDist]`, otherwise `maxDist`.
 */
export function raycastToSegment(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxDist: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const sx = bx - ax;
  const sy = by - ay;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-9) return maxDist;

  const qpx = ax - ox;
  const qpy = ay - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  if (t < 0 || t > maxDist) return maxDist;

  const u = (qpx * dy - qpy * dx) / denom;
  if (u < -1e-6 || u > 1 + 1e-6) return maxDist;
  return t;
}

/**
 * Pre-packs a Point2D[] polygon into flat Float64Arrays for zero-allocation queries.
 */
export function buildPolygonFlatBuffers(polygon: Point2D[]): PolygonFlatBuffers {
  const count = polygon.length;
  const xs = new Float64Array(count);
  const ys = new Float64Array(count);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < count; i++) {
    const x = polygon[i][0];
    const y = polygon[i][1];
    xs[i] = x;
    ys[i] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  return { xs, ys, count, minX, minY, maxX, maxY };
}

/**
 * Fast ray-casting point-in-polygon check (supports concave & oblique polygons).
 * Points within `edgeEpsMm` of a polygon edge are treated as inside.
 */
export function pointInPolygonFast(
  px: number,
  py: number,
  poly: PolygonFlatBuffers,
  edgeEpsMm = 5
): boolean {
  if (
    px < poly.minX - edgeEpsMm ||
    px > poly.maxX + edgeEpsMm ||
    py < poly.minY - edgeEpsMm ||
    py > poly.maxY + edgeEpsMm
  ) {
    return false;
  }

  const n = poly.count;
  const xs = poly.xs;
  const ys = poly.ys;
  const epsSq = edgeEpsMm * edgeEpsMm;
  let inside = false;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = xs[i];
    const yi = ys[i];
    const xj = xs[j];
    const yj = ys[j];

    if (pointToSegmentDistSq(px, py, xj, yj, xi, yi) <= epsSq) {
      return true;
    }

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }

  return inside;
}

/**
 * Shortest distance from point (px, py) to polygon boundary edges.
 */
export function pointToPolygonBoundaryDistance(
  px: number,
  py: number,
  poly: PolygonFlatBuffers
): number {
  const n = poly.count;
  const xs = poly.xs;
  const ys = poly.ys;
  let minSq = Number.POSITIVE_INFINITY;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const dSq = pointToSegmentDistSq(px, py, xs[j], ys[j], xs[i], ys[i]);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

/**
 * Checks whether an OBB (its 4 corners + center) fits inside a room polygon.
 * Writes result into `out` (zero allocation).
 * Allows `toleranceMm` inward margin so wall-flush furniture doesn't trigger false boundary alarms.
 */
export function checkObbInsidePolygon(
  obb: FastObb2D,
  poly: PolygonFlatBuffers,
  toleranceMm: number,
  out: ObbBoundaryCheckResult
): ObbBoundaryCheckResult {
  let outsideCount = 0;
  let maxOverflow = 0;

  const axW = obb.halfW * obb.cos;
  const ayW = obb.halfW * obb.sin;
  const axD = -obb.halfD * obb.sin;
  const ayD = obb.halfD * obb.cos;

  // Check 4 corners
  const c0x = obb.cx + axW + axD;
  const c0y = obb.cy + ayW + ayD;
  if (!pointInPolygonFast(c0x, c0y, poly, toleranceMm)) {
    outsideCount++;
    const d = Math.max(0, pointToPolygonBoundaryDistance(c0x, c0y, poly) - toleranceMm);
    if (d > maxOverflow) maxOverflow = d;
  }

  const c1x = obb.cx - axW + axD;
  const c1y = obb.cy - ayW + ayD;
  if (!pointInPolygonFast(c1x, c1y, poly, toleranceMm)) {
    outsideCount++;
    const d = Math.max(0, pointToPolygonBoundaryDistance(c1x, c1y, poly) - toleranceMm);
    if (d > maxOverflow) maxOverflow = d;
  }

  const c2x = obb.cx - axW - axD;
  const c2y = obb.cy - ayW - ayD;
  if (!pointInPolygonFast(c2x, c2y, poly, toleranceMm)) {
    outsideCount++;
    const d = Math.max(0, pointToPolygonBoundaryDistance(c2x, c2y, poly) - toleranceMm);
    if (d > maxOverflow) maxOverflow = d;
  }

  const c3x = obb.cx + axW - axD;
  const c3y = obb.cy + ayW - ayD;
  if (!pointInPolygonFast(c3x, c3y, poly, toleranceMm)) {
    outsideCount++;
    const d = Math.max(0, pointToPolygonBoundaryDistance(c3x, c3y, poly) - toleranceMm);
    if (d > maxOverflow) maxOverflow = d;
  }

  // Also check center (catches concave notch piercing through middle)
  if (!pointInPolygonFast(obb.cx, obb.cy, poly, toleranceMm)) {
    outsideCount++;
    const d = Math.max(0, pointToPolygonBoundaryDistance(obb.cx, obb.cy, poly) - toleranceMm);
    if (d > maxOverflow) maxOverflow = d;
  }

  out.outsideCornerCount = outsideCount;
  out.maxOverflowMm = maxOverflow;
  return out;
}

/**
 * Minimum distance from an OBB to a line segment (ax, ay)-(bx, by).
 * Returns 0 if the segment intersects the OBB.
 */
export function obbDistanceToSegment(
  obb: FastObb2D,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  if (segmentIntersectsObb(ax, ay, bx, by, obb)) return 0;

  let minD = Math.min(pointToObbDistance(ax, ay, obb), pointToObbDistance(bx, by, obb));

  const axW = obb.halfW * obb.cos;
  const ayW = obb.halfW * obb.sin;
  const axD = -obb.halfD * obb.sin;
  const ayD = obb.halfD * obb.cos;

  let dSq = pointToSegmentDistSq(obb.cx + axW + axD, obb.cy + ayW + ayD, ax, ay, bx, by);
  let d = Math.sqrt(dSq);
  if (d < minD) minD = d;

  dSq = pointToSegmentDistSq(obb.cx - axW + axD, obb.cy - ayW + ayD, ax, ay, bx, by);
  d = Math.sqrt(dSq);
  if (d < minD) minD = d;

  dSq = pointToSegmentDistSq(obb.cx - axW - axD, obb.cy - ayW - ayD, ax, ay, bx, by);
  d = Math.sqrt(dSq);
  if (d < minD) minD = d;

  dSq = pointToSegmentDistSq(obb.cx + axW - axD, obb.cy + ayW - ayD, ax, ay, bx, by);
  d = Math.sqrt(dSq);
  if (d < minD) minD = d;

  return minD;
}
