import assert from 'node:assert/strict';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import { solveWallLengthChange } from '../orthogonalWallSolver';
import { analyzeEditImpact } from '../dependencyGraph';

function buildRectRoomDoc(): BimDocument {
  return {
    meta: {
      schema_version: 2,
      unit: 'mm',
      scale_mm_per_px: 10,
      north_angle_deg: 0,
      usable_area_m2: 10.8,
      project_name: '正交墙解算测试',
      measurement_mode: 'estimated',
    },
    base_structure: {
      walls: [
        { id: 'w_top', start: [0, 0], end: [3600, 0], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'w_right', start: [3600, 0], end: [3600, 3000], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'w_bot', start: [3600, 3000], end: [0, 3000], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'w_left', start: [0, 3000], end: [0, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      ],
      openings: [
        {
          id: 'win_01',
          wall_id: 'w_top',
          type: 'window',
          offset_from_start: 1000,
          width: 1200,
          height: 1500,
          sill_height_ld: 900,
          swing_dir: null,
        },
      ],
      beams: [],
      mep_nodes: [],
      rooms: [
        {
          id: 'r_bed',
          original_label: '卧室',
          polygon: [
            [0, 0],
            [3600, 0],
            [3600, 3000],
            [0, 3000],
          ],
          elevation_mm: 0,
          adjacent_room_ids: [],
        },
      ],
    },
    design_proposals: [],
  };
}

console.log('\nRunning Orthogonal Wall Solver & Dependency Graph Unit Tests...\n');

// Test 1: Rectangular room 3600 -> 3900 translates w_right, stretches w_bot, keeps corners closed & updates area
{
  const doc = buildRectRoomDoc();
  const res = solveWallLengthChange(doc, 'w_top', 3900);
  assert.equal(res.ok, true);
  assert.equal(res.deltaMm, 300);
  assert.deepEqual(res.movedWallIds, ['w_right']);
  assert.ok(res.stretchedWallIds.includes('w_top'));
  assert.ok(res.stretchedWallIds.includes('w_bot'));
  assert.deepEqual(res.updatedRoomIds, ['r_bed']);

  const wTop = res.document.base_structure.walls.find((w) => w.id === 'w_top')!;
  const wRight = res.document.base_structure.walls.find((w) => w.id === 'w_right')!;
  const wBot = res.document.base_structure.walls.find((w) => w.id === 'w_bot')!;
  assert.deepEqual(wTop.end, [3900, 0]);
  assert.deepEqual(wRight.start, [3900, 0]);
  assert.deepEqual(wRight.end, [3900, 3000]);
  assert.deepEqual(wBot.start, [3900, 3000]);
  assert.equal(res.document.meta.usable_area_m2, 11.7);
  assert.ok(res.document.meta.calibrated_wall_ids?.includes('w_top'));

  console.log('  ✓ 1. Rectangular room 3600 -> 3900mm keeps corners closed (<1mm error) & updates room area');
}

// Test 2 (Adjustment 4): Fixed riser / flue collision pre-check blocks wall translation through sewage_stack / flue
{
  const doc = buildRectRoomDoc();
  doc.base_structure.mep_nodes.push({
    id: 'pipe_01',
    type: 'sewage_stack',
    center: [3780, 1500], // Directly in the path of w_right translating from x=3600 to x=3900!
    radius: 55,
    movable: false,
  });
  const res = solveWallLengthChange(doc, 'w_top', 3900);
  assert.equal(res.ok, false);
  assert.equal(res.blockedBy, 'fixed_mep_collision');
  assert.equal(res.blockedMepNodeId, 'pipe_01');
  console.log('  ✓ 2. Fixed sewage_stack / flue collision pre-check blocks wall translation cleanly');
}

// Test 3: Load-bearing perpendicular wall blocks translation
{
  const doc = buildRectRoomDoc();
  doc.base_structure.walls[1].is_load_bearing = true;
  const res = solveWallLengthChange(doc, 'w_top', 3900);
  assert.equal(res.ok, false);
  assert.equal(res.blockedBy, 'load_bearing');
  console.log('  ✓ 3. Load-bearing perpendicular wall blocks unintended structural shift');
}

// Test 4: Dependency graph accurately counts affected openings, MEP points, and wall-adjacent furniture
{
  const doc = buildRectRoomDoc();
  const proposal: DesignProposal = {
    proposal_id: 'p1',
    proposal_name: '影响面测试',
    design_rationale: 'test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'WARDROBE_2000',
        room_id: 'r_bed',
        insert_point: [1800, 360], // Against w_top
        rotation_deg: 0,
        width: 2000,
        depth: 600,
      },
    ],
    mep_points: [
      {
        id: 'el_01',
        system: 'electrical',
        kind: 'socket_5hole',
        position: [800, 80], // Attached to w_top
        elevation_mm: 300,
        label: '插座1',
        source: 'manual',
      },
      {
        id: 'el_02',
        system: 'electrical',
        kind: 'socket_5hole',
        position: [2800, 80], // Attached to w_top
        elevation_mm: 300,
        label: '插座2',
        source: 'manual',
      },
    ],
  };

  const impact = analyzeEditImpact(doc, proposal, { kind: 'delete_wall', wallId: 'w_top' });
  assert.equal(impact.openingIds.length, 1);
  assert.equal(impact.mepPointIds.length, 2);
  assert.equal(impact.furnitureIndices.length, 1);
  assert.equal(impact.totalAffected, 4);
  assert.ok(impact.summaryText.includes('2 个水电点位'));
  assert.ok(impact.summaryText.includes('1 组贴墙家具'));
  console.log('  ✓ 4. Dependency graph reports exact downstream openings, MEP points & furniture impact');
}

console.log('\nALL ORTHOGONAL WALL SOLVER & DEPENDENCY GRAPH TESTS PASSED (4/4)\n');
