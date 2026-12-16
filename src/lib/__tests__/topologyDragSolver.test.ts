import assert from 'node:assert/strict';
import type { BaseStructure } from '../../shared/bimSchema';
import { applyAutoWeldedWallDrag, captureWallDragTopology } from '../topologyDragSolver';

const base: BaseStructure = {
  walls: [
    { id: 'w_top', start: [0, 0], end: [4000, 0], thickness: 200, is_load_bearing: false, demolishable: true },
    { id: 'w_right', start: [4000, 0], end: [4000, 3000], thickness: 200, is_load_bearing: false, demolishable: true },
    { id: 'w_bottom', start: [4000, 3000], end: [0, 3000], thickness: 200, is_load_bearing: false, demolishable: true },
    { id: 'w_left', start: [0, 3000], end: [0, 0], thickness: 200, is_load_bearing: false, demolishable: true },
  ],
  openings: [
    {
      id: 'win_1',
      wall_id: 'w_top',
      type: 'window',
      offset_from_start: 1000,
      width: 1500,
      height: 1500,
      sill_height_ld: 900,
      swing_dir: null,
    },
  ],
  beams: [],
  mep_nodes: [],
  rooms: [
    {
      id: 'r_1',
      original_label: '客厅',
      polygon: [
        [0, 0],
        [4000, 0],
        [4000, 3000],
        [0, 3000],
      ],
      elevation_mm: 0,
      adjacent_room_ids: [],
    },
  ],
};

// 1. Translating w_right outward by +500mm stretches w_top & w_bottom, updates room polygon, and keeps win_1 world-anchored
const bodySnap = captureWallDragTopology(base, 'w_right', 'wall_body');
assert.ok(bodySnap);
const resBody = applyAutoWeldedWallDrag(base, bodySnap, [4500, 0], [4500, 3000], false);
assert.equal(resBody.blockedByOpening, false);
assert.deepEqual(resBody.base.walls.find((w) => w.id === 'w_top')?.end, [4500, 0]);
assert.deepEqual(resBody.base.walls.find((w) => w.id === 'w_bottom')?.start, [4500, 3000]);
assert.deepEqual(resBody.base.rooms[0].polygon[1], [4500, 0]);
assert.equal(resBody.base.openings[0].offset_from_start, 1000, 'Window stays anchored at x=1000');

// 2. Dragging w_top.start left by -500mm keeps win_1 anchored at world x=1000 (offset becomes 1500)
const endSnap = captureWallDragTopology(base, 'w_top', 'wall_end', 'start');
assert.ok(endSnap);
const resEnd = applyAutoWeldedWallDrag(base, endSnap, [-500, 0], [4000, 0], false);
assert.equal(resEnd.blockedByOpening, false);
assert.deepEqual(resEnd.base.walls.find((w) => w.id === 'w_left')?.end, [-500, 0]);
assert.equal(resEnd.base.openings[0].offset_from_start, 1500, 'Window offset compensates for start shift');

// 3. Over-shortening wall below opening.width + 60mm is blocked
const resBlocked = applyAutoWeldedWallDrag(base, endSnap, [3000, 0], [4000, 0], false);
assert.equal(resBlocked.blockedByOpening, true);

// 4. Holding Alt (detachCorners=true) moves ONLY target wall
const resDetach = applyAutoWeldedWallDrag(base, bodySnap, [4500, 0], [4500, 3000], true);
assert.deepEqual(resDetach.base.walls.find((w) => w.id === 'w_top')?.end, [4000, 0]);

console.log('topologyDragSolver.test.ts: ALL PASSED');
