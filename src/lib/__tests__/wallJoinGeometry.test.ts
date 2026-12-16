import assert from 'node:assert/strict';
import { computeJoinedWallPolygon, type WallSegmentLike } from '../wallJoinGeometry';
import { polygonLabelAnchor, type Point2D } from '../../shared/bimSchema';

function assertClose(actual: number, expected: number, eps = 0.5, msg = '') {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${msg} expected ${expected}, got ${actual} (diff=${Math.abs(actual - expected)})`
  );
}

// 1. Orthogonal L-corner (equal 240mm load-bearing walls) -> exact 45-deg miter, shared seam, zero overlap
{
  const hWall: WallSegmentLike = { id: 'W1', start: [0, 0], end: [1000, 0], thickness: 240 };
  const vWall: WallSegmentLike = { id: 'W2', start: [0, 0], end: [0, 1000], thickness: 240 };
  const all = [hWall, vWall];

  const hPoly = computeJoinedWallPolygon(hWall, all);
  const vPoly = computeJoinedWallPolygon(vWall, all);

  // H startLeft (inner corner) = (120, 120), H startRight (outer corner) = (-120, -120)
  assertClose(hPoly[0][0], 120, 0.5, 'H inner corner X');
  assertClose(hPoly[0][1], 120, 0.5, 'H inner corner Y');
  assertClose(hPoly[3][0], -120, 0.5, 'H outer corner X');
  assertClose(hPoly[3][1], -120, 0.5, 'H outer corner Y');

  // V startLeft (outer corner) = (-120, -120), V startRight (inner corner) = (120, 120)
  assertClose(vPoly[0][0], -120, 0.5, 'V outer corner X');
  assertClose(vPoly[0][1], -120, 0.5, 'V outer corner Y');
  assertClose(vPoly[3][0], 120, 0.5, 'V inner corner X');
  assertClose(vPoly[3][1], 120, 0.5, 'V inner corner Y');
}

// 2. Orthogonal T-junction (vertical load-bearing stem meeting top outer horizontal wall) -> trimmed to inner face
{
  const topWall: WallSegmentLike = { id: 'W_TOP', start: [0, 0], end: [3000, 0], thickness: 240 };
  const stemWall: WallSegmentLike = { id: 'W_STEM', start: [1500, 0], end: [1500, 2000], thickness: 240 };
  const all = [topWall, stemWall];

  const stemPoly = computeJoinedWallPolygon(stemWall, all);
  // Top of stem must be trimmed down from y=0 to y=+120 (inner face of topWall), zero cross-overlap
  assertClose(stemPoly[0][1], 120, 0.5, 'T-stem startLeft Y');
  assertClose(stemPoly[3][1], 120, 0.5, 'T-stem startRight Y');
  // Bottom of stem stays at y=2000
  assertClose(stemPoly[1][1], 2000, 0.5, 'T-stem endLeft Y');
  assertClose(stemPoly[2][1], 2000, 0.5, 'T-stem endRight Y');
}

// 3. Split collinear T-junction (two collinear horizontal walls meeting a vertical stem) -> trimmed cleanly
{
  const leftTop: WallSegmentLike = { id: 'W_L', start: [0, 0], end: [1500, 0], thickness: 240 };
  const rightTop: WallSegmentLike = { id: 'W_R', start: [1500, 0], end: [3000, 0], thickness: 120 };
  const stem: WallSegmentLike = { id: 'W_S', start: [1500, 0], end: [1500, 1800], thickness: 200 };
  const all = [leftTop, rightTop, stem];

  const stemPoly = computeJoinedWallPolygon(stem, all);
  // Trimmed by max(240, 120)/2 = 120mm
  assertClose(stemPoly[0][1], 120, 0.5, 'Split T-stem startLeft Y');
  assertClose(stemPoly[3][1], 120, 0.5, 'Split T-stem startRight Y');

  // Collinear continuation segments (leftTop & rightTop) must meet with a flat butt joint at x=1500,
  // NEVER mitering across each other in an X-overlap.
  const leftPoly = computeJoinedWallPolygon(leftTop, all);
  const rightPoly = computeJoinedWallPolygon(rightTop, all);
  assertClose(leftPoly[1][0], 1500, 0.5, 'Split T-junction leftTop endLeft X');
  assertClose(leftPoly[2][0], 1500, 0.5, 'Split T-junction leftTop endRight X');
  assertClose(rightPoly[0][0], 1500, 0.5, 'Split T-junction rightTop startLeft X');
  assertClose(rightPoly[3][0], 1500, 0.5, 'Split T-junction rightTop startRight X');
}

// 4. Free-standing wall with no neighbors -> unchanged plain rectangle
{
  const solo: WallSegmentLike = { id: 'W_SOLO', start: [100, 200], end: [1100, 200], thickness: 200 };
  const poly = computeJoinedWallPolygon(solo, [solo]);
  assertClose(poly[0][0], 100, 0.5);
  assertClose(poly[0][1], 300, 0.5);
  assertClose(poly[1][0], 1100, 0.5);
  assertClose(poly[1][1], 300, 0.5);
  assertClose(poly[2][0], 1100, 0.5);
  assertClose(poly[2][1], 100, 0.5);
  assertClose(poly[3][0], 100, 0.5);
  assertClose(poly[3][1], 100, 0.5);
}

// 5. Polylabel anchor on L-shaped 客餐厅 + 过道 polygon lands in the wide living/dining room, NOT the narrow hallway
{
  // Wide living/dining room on right: x=4500..8000 (3500mm wide), y=0..6500 (6500mm tall)
  // Narrow corridor sticking out to the left: x=0..4500, y=3200..4400 (1200mm tall)
  const ldkCorridorPoly: Point2D[] = [
    [4500, 0],
    [8000, 0],
    [8000, 6500],
    [4500, 6500],
    [4500, 4400],
    [0, 4400],
    [0, 3200],
    [4500, 3200],
  ];
  const [ax, ay] = polygonLabelAnchor(ldkCorridorPoly);
  assert.ok(
    ax >= 5500 && ax <= 7000,
    `Expected Polylabel X in wide living/dining room [5500..7000], got ${ax}`
  );
  assert.ok(
    ay >= 1500 && ay <= 5000,
    `Expected Polylabel Y in wide living/dining room [1500..5000], got ${ay}`
  );
}

console.log('wallJoinGeometry.test.ts: ALL ASSERTIONS PASSED');
