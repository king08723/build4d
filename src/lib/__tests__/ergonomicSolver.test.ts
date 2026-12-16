import assert from 'node:assert/strict';
import type { BaseStructure, DesignProposal } from '../../shared/bimSchema';
import {
  analyzeRoomUsableWalls,
  computeRoomClearBoxes,
  enforceAndSolveProposal,
  getFurnitureAabb,
} from '../ergonomicSolver';

function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

console.log('\nRunning Ergonomic Solver Concave-Room, Door-Zone & Wall-Snapping Tests...\n');

// Shared synthetic floorplan with:
// - R_LDK: T-shaped concave living/dining room (main hall X=[6000,10400] Y=[0,9000], narrow 1200mm corridor arm X=[1000,6000] Y=[4000,5200])
// - R_BED: L-shaped master bedroom (main zone X=[0,4200] Y=[0,3800], entry alcove X=[3000,4200] Y=[3800,5200], north window, south door at [3600,5200])
const syntheticBase: BaseStructure = {
  walls: [
    // Master bedroom perimeter
    { id: 'W_BN', start: [0, 0], end: [4200, 0], thickness: 200, is_load_bearing: true, demolishable: false },
    { id: 'W_BW', start: [0, 0], end: [0, 3800], thickness: 200, is_load_bearing: true, demolishable: false },
    { id: 'W_BS1', start: [0, 3800], end: [3000, 3800], thickness: 120, is_load_bearing: false, demolishable: true },
    { id: 'W_BE', start: [4200, 0], end: [4200, 5200], thickness: 120, is_load_bearing: false, demolishable: true },
    { id: 'W_BA', start: [3000, 3800], end: [3000, 5200], thickness: 120, is_load_bearing: false, demolishable: true },
    { id: 'W_BS2', start: [3000, 5200], end: [4200, 5200], thickness: 120, is_load_bearing: false, demolishable: true },
    // LDK perimeter
    { id: 'W_LN', start: [6000, 0], end: [10400, 0], thickness: 200, is_load_bearing: true, demolishable: false },
    { id: 'W_LE', start: [10400, 0], end: [10400, 9000], thickness: 200, is_load_bearing: true, demolishable: false },
    { id: 'W_LS', start: [6000, 9000], end: [10400, 9000], thickness: 200, is_load_bearing: true, demolishable: false },
    { id: 'W_LW1', start: [6000, 0], end: [6000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    { id: 'W_LW2', start: [6000, 5200], end: [6000, 9000], thickness: 120, is_load_bearing: false, demolishable: true },
  ],
  rooms: [
    {
      id: 'R_BED',
      original_label: '主卧室',
      room_type: 'bedroom',
      elevation_mm: 0,
      adjacent_room_ids: ['R_LDK'],
      polygon: [
        [100, 100],
        [4140, 100],
        [4140, 5140],
        [3060, 5140],
        [3060, 3740],
        [100, 3740],
      ],
    },
    {
      id: 'R_LDK',
      original_label: '客餐厅',
      room_type: 'ldk',
      elevation_mm: 0,
      adjacent_room_ids: ['R_BED'],
      polygon: [
        [6060, 100],
        [10300, 100],
        [10300, 8900],
        [6060, 8900],
        [6060, 5140],
        [1000, 5140],
        [1000, 4060],
        [6060, 4060],
      ],
    },
  ],
  openings: [
    {
      id: 'WIN_BED_N',
      wall_id: 'W_BN',
      type: 'bay_window',
      offset_from_start: 1000,
      width: 2200,
      height: 1500,
      sill_height_ld: 500,
      swing_dir: null,
    },
    {
      id: 'DOOR_BED_S',
      wall_id: 'W_BS2',
      type: 'door',
      offset_from_start: 150,
      width: 900,
      height: 2100,
      sill_height_ld: 0,
      swing_dir: 'left_in',
    },
  ],
  mep_nodes: [],
  beams: [],
};

test('1. computeRoomClearBoxes extracts inscribed primary zone for concave L/T rooms', () => {
  const boxes = computeRoomClearBoxes(syntheticBase);
  const ldk = boxes.find((b) => b.room_id === 'R_LDK');
  const bed = boxes.find((b) => b.room_id === 'R_BED');
  assert.ok(ldk && bed, 'Both room clear boxes should exist');

  assert.equal(ldk.isConcave, true);
  assert.ok(ldk.clearMinX >= 6000, `LDK primary zone must exclude corridor arm, got clearMinX=${ldk.clearMinX}`);
  assert.ok(ldk.clearMaxX <= 10400, `LDK clearMaxX should stay within east wall, got ${ldk.clearMaxX}`);

  assert.equal(bed.isConcave, true);
  assert.ok(bed.clearMaxY <= 3800, `Bedroom primary zone must exclude entry alcove, got clearMaxY=${bed.clearMaxY}`);
});

test('2. analyzeRoomUsableWalls flags window walls as unsuitable for tall cabinets', () => {
  const wallsMap = analyzeRoomUsableWalls(syntheticBase, null);
  const bedWalls = wallsMap.get('R_BED') || [];
  const north = bedWalls.find((w) => w.side === 'north');
  const west = bedWalls.find((w) => w.side === 'west');
  const east = bedWalls.find((w) => w.side === 'east');

  assert.ok(north && west && east, 'North/West/East walls should be detected for R_BED');
  assert.equal(north.hasWindow, true);
  assert.equal(north.usableForTallCabinet, false);
  assert.equal(west.usableForTallCabinet, true);
  assert.equal(east.usableForTallCabinet, true);
});

test('3. enforceAndSolveProposal pulls corridor/out-of-room LDK furniture back into main hall', () => {
  const badProposal: DesignProposal = {
    proposal_id: 'test_ldk',
    proposal_name: 'Test LDK Containment',
    design_rationale: 'Test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'DINING_TABLE_6P',
        room_id: 'R_LDK',
        insert_point: [3200, 4600], // Placed inside 1.2m corridor arm!
        rotation_deg: 0,
        width: 1600,
        depth: 1300,
      },
      {
        block_name: 'SOFA_3SEAT_2400',
        room_id: 'R_LDK',
        insert_point: [2500, 2000], // Spilled into concave exterior (bedroom space)!
        rotation_deg: 0,
        width: 2400,
        depth: 950,
      },
    ],
  };

  const solved = enforceAndSolveProposal(syntheticBase, badProposal);
  for (const f of solved.furniture_blocks) {
    const aabb = getFurnitureAabb(f);
    assert.ok(
      aabb.minX >= 6000,
      `${f.block_name} must be pulled back into R_LDK main hall (>=6000), got minX=${aabb.minX}`
    );
  }
});

test('4. enforceAndSolveProposal snaps window-blocking/floating wardrobe to solid wall & couples detached nightstands', () => {
  const badBedroom: DesignProposal = {
    proposal_id: 'test_bed',
    proposal_name: 'Test Bedroom Snap & Coupling',
    design_rationale: 'Test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'WARDROBE_2400',
        room_id: 'R_BED',
        insert_point: [2100, 500], // Blocking north bay window!
        rotation_deg: 0,
        width: 2400,
        depth: 600,
      },
      {
        block_name: 'BED_1800x2000',
        room_id: 'R_BED',
        insert_point: [2600, 2000], // Floating away from east wall
        rotation_deg: 90,
        width: 1800,
        depth: 2000,
      },
      {
        block_name: 'NIGHTSTAND_500',
        room_id: 'R_BED',
        insert_point: [1200, 3200], // Detached far from bed
        rotation_deg: 0,
        width: 500,
        depth: 450,
      },
    ],
  };

  const solved = enforceAndSolveProposal(syntheticBase, badBedroom);
  const wardrobe = solved.furniture_blocks.find((f) => f.block_name === 'WARDROBE_2400')!;
  const bed = solved.furniture_blocks.find((f) => f.block_name === 'BED_1800x2000')!;
  const ns = solved.furniture_blocks.find((f) => f.block_name === 'NIGHTSTAND_500')!;

  // Wardrobe must re-orient off the north window wall onto west/east/south solid wall
  assert.notEqual(wardrobe.rotation_deg, 0, 'Wardrobe must not stay backed against north bay window');
  const wAabb = getFurnitureAabb(wardrobe);
  assert.ok(wAabb.minX <= 300 || wAabb.maxX >= 3900 || wAabb.maxY >= 3500, 'Wardrobe should snap close to a solid wall');

  // Bed headboard should snap close to east wall (inner ~4060)
  const bAabb = getFurnitureAabb(bed);
  assert.ok(bAabb.maxX >= 3900, `Bed headboard should snap near east wall, got maxX=${bAabb.maxX}`);

  // Nightstand should couple back near the bed headboard side
  assert.equal(ns.rotation_deg, bed.rotation_deg, 'Nightstand rotation should match bed');
  const distToBedX = Math.abs(ns.insert_point[0] - (bed.insert_point[0] + bed.depth / 2 - ns.depth / 2));
  assert.ok(distToBedX <= 100, `Nightstand should align with bed headboard, got X diff=${distToBedX}`);
});

test('5. enforceAndSolveProposal pushes furniture out of doorway swing keep-out zones', () => {
  const rectRoomBase: BaseStructure = {
    walls: [
      { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [4000, 0], end: [4000, 3600], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [0, 3600], end: [4000, 3600], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'W4', start: [0, 0], end: [0, 3600], thickness: 200, is_load_bearing: true, demolishable: false },
    ],
    rooms: [
      {
        id: 'R1',
        original_label: '次卧',
        room_type: 'bedroom',
        elevation_mm: 0,
        adjacent_room_ids: [],
        polygon: [
          [100, 100],
          [3900, 100],
          [3900, 3540],
          [100, 3540],
        ],
      },
    ],
    openings: [
      {
        id: 'D1',
        wall_id: 'W3',
        type: 'door',
        offset_from_start: 2800,
        width: 900,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out',
      },
    ],
    mep_nodes: [],
    beams: [],
  };

  const doorBlocked: DesignProposal = {
    proposal_id: 'test_door',
    proposal_name: 'Test Door Keep-Out',
    design_rationale: 'Test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'BED_1500x2000',
        room_id: 'R1',
        insert_point: [3100, 2900], // Directly blocking D1 doorway at X=[2800,3700], Y=3600
        rotation_deg: 0,
        width: 1500,
        depth: 2000,
      },
    ],
  };

  const solved = enforceAndSolveProposal(rectRoomBase, doorBlocked);
  const bed = solved.furniture_blocks[0];
  const aabb = getFurnitureAabb(bed);
  // Doorway threshold at Y=3600 extends inward to ~3120; bed must be pushed north clear of doorway
  assert.ok(aabb.maxY <= 3150, `Bed should be pushed clear of doorway D1, got maxY=${aabb.maxY}`);
});

console.log('\nALL ERGONOMIC SOLVER TESTS PASSED (5/5)\n');
