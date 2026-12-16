import assert from 'node:assert/strict';
import { computeGeometricSnap, projectPointAtExactLength } from '../snapEngine';

const walls = [
  { start: [0, 0] as [number, number], end: [4000, 0] as [number, number] },
  { start: [4000, 0] as [number, number], end: [4000, 3000] as [number, number] },
];

// 1. Endpoint snap beats midpoint & grid
const ep = computeGeometricSnap([4060, 40], walls, { mmPerPx: 10 });
assert.equal(ep.kind, 'endpoint');
assert.deepEqual(ep.point, [4000, 0]);
assert.equal(ep.snapped, true);

// 2. Midpoint snap
const mid = computeGeometricSnap([2030, 30], walls, { mmPerPx: 10 });
assert.equal(mid.kind, 'midpoint');
assert.deepEqual(mid.point, [2000, 0]);

// 3. Extension alignment snap (X aligns with x=4000, away from midpoint y=1500)
const ext = computeGeometricSnap([4040, 2200], walls, { mmPerPx: 10 });
assert.equal(ext.kind, 'extension');
assert.equal(ext.point[0], 4000);
assert.ok(ext.guides.length >= 1);

// 4. 45-degree angle snap from anchor
const ang45 = computeGeometricSnap([1020, 990], [], {
  mmPerPx: 10,
  anchorPoint: [0, 0],
});
assert.equal(ang45.kind, 'angle');
assert.equal(ang45.angleDeg, 45);

// 5. Shift ortho lock overrides diagonal
const ortho = computeGeometricSnap([1500, 800], [], {
  mmPerPx: 10,
  anchorPoint: [0, 0],
  orthoLock: true,
});
assert.equal(ortho.point[1], 0);
assert.equal(ortho.angleDeg, 0);

// 6. Cmd/Ctrl disableSnap bypasses snapping
const raw = computeGeometricSnap([4023, 17], walls, {
  mmPerPx: 10,
  disableSnap: true,
});
assert.equal(raw.snapped, false);
assert.deepEqual(raw.point, [4023, 17]);

// 7. Direct numeric length projection
const proj = projectPointAtExactLength([0, 0], [1000, 0], 3450);
assert.deepEqual(proj, [3450, 0]);

console.log('snapEngine.test.ts: ALL PASSED');
