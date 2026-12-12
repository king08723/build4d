import assert from 'node:assert/strict';
import {
  DEFAULT_OPENING_SPECS,
  MIN_OPENING_WIDTH_MM,
  computeOpeningPlacementOnWall,
  createDefaultRoomPolygon,
  insertRoomVertex,
  moveOpeningOnWall,
  projectPointAlongWall,
  removeRoomVertex,
  resizeOpeningOnWall,
  translateWallSegment,
} from '../baseEditorHelpers';

function runBaseEditorHelperTests(): void {
  const horizWall = { start: [0, 0] as [number, number], end: [4000, 0] as [number, number] };
  const vertWall = { start: [1000, 1000] as [number, number], end: [1000, 3500] as [number, number] };

  // 1. Project point along wall
  assert.equal(projectPointAlongWall(horizWall, [1234, 500]), 1234);
  assert.equal(projectPointAlongWall(vertWall, [1200, 1800]), 800);

  // 2. Placement clamping & short wall guard
  const placedMid = computeOpeningPlacementOnWall(horizWall, [2000, 20], 1500);
  assert.ok(placedMid);
  assert.equal(placedMid.width, 1500);
  assert.equal(placedMid.offset_from_start, 1250);

  const placedNearStart = computeOpeningPlacementOnWall(horizWall, [100, 0], 1500);
  assert.ok(placedNearStart);
  assert.equal(placedNearStart.offset_from_start, 80);

  const placedNearEnd = computeOpeningPlacementOnWall(horizWall, [3950, 0], 1500);
  assert.ok(placedNearEnd);
  assert.equal(placedNearEnd.offset_from_start, 4000 - 1500 - 80);

  const shortWall = { start: [0, 0] as [number, number], end: [250, 0] as [number, number] };
  assert.equal(computeOpeningPlacementOnWall(shortWall, [100, 0], 1500), null);

  // Short wall between 300mm and desired width shrinks opening cleanly
  const compactWall = { start: [0, 0] as [number, number], end: [1000, 0] as [number, number] };
  const placedCompact = computeOpeningPlacementOnWall(compactWall, [500, 0], 1500);
  assert.ok(placedCompact);
  assert.equal(placedCompact.width, 1000);
  assert.equal(placedCompact.offset_from_start, 0);

  // 3. Move opening along wall with clamping
  const op = { offset_from_start: 1000, width: 1500 };
  assert.equal(moveOpeningOnWall(horizWall, op, [2500, 0], 750), 1750);
  assert.equal(moveOpeningOnWall(horizWall, op, [-500, 0], 750), 0);
  assert.equal(moveOpeningOnWall(horizWall, op, [6000, 0], 750), 2500);

  // 4. Resize opening from start and end handles
  const resizedStart = resizeOpeningOnWall(horizWall, op, 'start', [500, 0]);
  assert.deepEqual(resizedStart, { offset_from_start: 500, width: 2000 });

  const resizedStartMin = resizeOpeningOnWall(horizWall, op, 'start', [2400, 0]);
  assert.deepEqual(resizedStartMin, {
    offset_from_start: 2500 - MIN_OPENING_WIDTH_MM,
    width: MIN_OPENING_WIDTH_MM,
  });

  const resizedEnd = resizeOpeningOnWall(horizWall, op, 'end', [3200, 0]);
  assert.deepEqual(resizedEnd, { offset_from_start: 1000, width: 2200 });

  const resizedEndClamp = resizeOpeningOnWall(horizWall, op, 'end', [5000, 0]);
  assert.deepEqual(resizedEndClamp, { offset_from_start: 1000, width: 3000 });

  // 5. Translate wall segment with 50mm snap
  const movedWall = translateWallSegment([100, 200], [1100, 200], 123, -78);
  assert.deepEqual(movedWall, { start: [200, 100], end: [1200, 100] });

  // 6. Room polygon creation, vertex insert, and vertex remove with >=3 guard
  const rect = createDefaultRoomPolygon([2020, 1980], 1500, 1000);
  assert.deepEqual(rect, [
    [500, 1000],
    [3500, 1000],
    [3500, 3000],
    [500, 3000],
  ]);

  const pentagon = insertRoomVertex(rect, 0);
  assert.equal(pentagon.length, 5);
  assert.deepEqual(pentagon[1], [2000, 1000]);

  const backToQuad = removeRoomVertex(pentagon, 1);
  assert.equal(backToQuad.length, 4);

  const tri = removeRoomVertex(backToQuad, 0);
  assert.equal(tri.length, 3);
  const stillTri = removeRoomVertex(tri, 0);
  assert.equal(stillTri.length, 3, 'Room polygon must keep at least 3 vertices');

  // 7. Default opening specs sanity
  assert.equal(DEFAULT_OPENING_SPECS.window.sill_height_ld, 900);
  assert.equal(DEFAULT_OPENING_SPECS.entry_door.swing_dir, 'left_in');

  console.log('baseEditorHelpers.test.ts: ALL PASSED');
}

runBaseEditorHelperTests();
