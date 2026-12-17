import assert from 'node:assert/strict';
import type { BaseStructure, BimDocument, DesignProposal } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import { getBlock3DSpec, getDefaultClearanceEnvelope } from '../bim3dCatalog';
import { reconstructPostRenovationRooms } from '../roomTopology';
import { buildRuleContext } from '../rules';
import { runClearanceZoneRules, runErgonomicRules } from '../rules/ergonomicRules';
import {
  compileFloorplanTopology,
  computeWallMepManhattanDistances,
  extractCrossRoomPortals,
  formatFloorplanTopologyForMacroPrompt,
  formatRoomTopologyForPrompt,
} from '../topologyCompiler';
import { getActiveWallSegments } from '../wallGeometry';

let passed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function makeStandardAptBase(): BaseStructure {
  // 2-room + kitchen + bath apartment (10000 x 8000 mm)
  return {
    walls: [
      // Outer shell (load-bearing)
      { id: 'w_n', start: [0, 0], end: [10000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_s', start: [0, 8000], end: [10000, 8000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_w', start: [0, 0], end: [0, 8000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_e', start: [10000, 0], end: [10000, 8000], thickness: 240, is_load_bearing: true, demolishable: false },
      // Vertical divider x=6000 (upper non-load-bearing between living & kitchen, lower load-bearing between living & bedroom)
      { id: 'w_mid_top', start: [6000, 0], end: [6000, 3500], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_mid_bot', start: [6000, 3500], end: [6000, 8000], thickness: 200, is_load_bearing: true, demolishable: false },
      // Horizontal divider y=3500 between kitchen (top-right) and bedroom (bottom-right)
      { id: 'w_right_mid', start: [6000, 3500], end: [10000, 3500], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      // Entry door on West wall
      {
        id: 'op_entry',
        wall_id: 'w_w',
        type: 'entry_door',
        offset_from_start: 1000,
        width: 950,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out', // wall goes (0,0)->(0,8000), nx=-1, so dirY=-1 => +X (into living room)
      },
      // South window in living room
      {
        id: 'op_win_liv',
        wall_id: 'w_s',
        type: 'window',
        offset_from_start: 1200,
        width: 2400,
        height: 1500,
        sill_height_ld: 900,
        swing_dir: null,
      },
      // Kitchen sliding door on w_mid_top
      {
        id: 'op_kit_door',
        wall_id: 'w_mid_top',
        type: 'sliding_door',
        offset_from_start: 1200,
        width: 1200,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: null,
      },
      // Bedroom hinged door on w_mid_bot (swings into bedroom: wall goes (6000,3500)->(6000,8000), nx=-1, out => +X into bedroom)
      {
        id: 'op_bed_door',
        wall_id: 'w_mid_bot',
        type: 'door',
        offset_from_start: 500,
        width: 860,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out',
      },
    ],
    beams: [],
    mep_nodes: [
      { id: 'mep_flue', type: 'flue', center: [9600, 400], radius: 200, movable: false },
      { id: 'mep_drain', type: 'water_riser', center: [9500, 1200], radius: 80, movable: false },
      { id: 'mep_sewage', type: 'sewage_stack', center: [9600, 3200], radius: 110, movable: false },
    ],
    rooms: [
      {
        id: 'r_living',
        original_label: '客餐厅',
        polygon: [
          [0, 0],
          [6000, 0],
          [6000, 8000],
          [0, 8000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_kitchen', 'r_bedroom'],
      },
      {
        id: 'r_kitchen',
        original_label: '厨房',
        polygon: [
          [6000, 0],
          [10000, 0],
          [10000, 3500],
          [6000, 3500],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_living'],
        finish_offset: { wall_mm: 35, floor_mm: 45, ceiling_mm: 240, source: 'verified' },
      },
      {
        id: 'r_bedroom',
        original_label: '主卧',
        polygon: [
          [6000, 3500],
          [10000, 3500],
          [10000, 8000],
          [6000, 8000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_living'],
      },
    ],
  };
}

function makeObliqueAptBase(): BaseStructure {
  // Chamfered 45-degree NE corner living + kitchen + bedroom
  return {
    walls: [
      { id: 'ow_n', start: [0, 0], end: [6000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'ow_ne', start: [6000, 0], end: [9000, 3000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'ow_e', start: [9000, 3000], end: [9000, 7000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'ow_s', start: [0, 7000], end: [9000, 7000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'ow_w', start: [0, 0], end: [0, 7000], thickness: 240, is_load_bearing: true, demolishable: false },
      // Demolishable partition between living & kitchen
      { id: 'ow_part', start: [4500, 0], end: [4500, 3000], thickness: 120, is_load_bearing: false, demolishable: true },
      // Horizontal partition between upper (living+kitchen) and lower bedroom
      { id: 'ow_mid_h', start: [4500, 3000], end: [9000, 3000], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'ow_mid_v', start: [4500, 3000], end: [4500, 7000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      {
        id: 'oop_bed',
        wall_id: 'ow_mid_v',
        type: 'door',
        offset_from_start: 600,
        width: 860,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_out',
      },
    ],
    beams: [],
    mep_nodes: [],
    rooms: [
      {
        id: 'or_living',
        original_label: '客厅',
        polygon: [
          [0, 0],
          [4500, 0],
          [4500, 7000],
          [0, 7000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['or_kitchen', 'or_bed'],
      },
      {
        id: 'or_kitchen',
        original_label: '厨房',
        polygon: [
          [4500, 0],
          [6000, 0],
          [9000, 3000],
          [4500, 3000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['or_living'],
      },
      {
        id: 'or_bed',
        original_label: '主卧',
        polygon: [
          [4500, 3000],
          [9000, 3000],
          [9000, 7000],
          [4500, 7000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['or_living'],
      },
    ],
  };
}

console.log('\nRunning Stage 0 Topology Compiler, Oblique Reconstruction & Catalog Tests...\n');

test('1. CAD_BLOCK_LIBRARY has >= 50 blocks and every block resolves exact non-fallback 3D height', () => {
  const keys = Object.keys(CAD_BLOCK_LIBRARY);
  assert.ok(keys.length >= 50, `Expected >= 50 blocks, got ${keys.length}`);

  for (const name of keys) {
    const def = CAD_BLOCK_LIBRARY[name];
    assert.ok(def.family3d, `Block ${name} missing family3d metadata`);
    assert.ok(def.sizeTier, `Block ${name} missing sizeTier metadata`);
    assert.ok(def.primitives.length > 0, `Block ${name} missing primitives`);

    const spec = getBlock3DSpec(name, 2400, 2800);
    assert.equal(spec.blockName, name);
    assert.ok(spec.parts.length > 0, `3D spec for ${name} has no parts`);
    // Ensure no catalog block silently falls back to the 750mm unknown singleBoxSpec
    assert.notEqual(
      spec.totalHeightMm,
      750,
      `Block ${name} degraded to 750mm fallback 3D height`
    );
  }

  // Verify morph pairs & special metadata
  assert.equal(CAD_BLOCK_LIBRARY.WARDROBE_SLIDING_1800.doorClearanceMode, 'sliding');
  assert.equal(CAD_BLOCK_LIBRARY.WARDROBE_SLIDING_1800.clearanceZone?.frontMm, 420);
  assert.equal(
    CAD_BLOCK_LIBRARY.WARDROBE_SLIDING_1800.morphGroup,
    CAD_BLOCK_LIBRARY.WARDROBE_1800.morphGroup
  );
  assert.equal(CAD_BLOCK_LIBRARY.DINING_BANQUETTE_4P.wallBackedSeat, true);
  assert.equal(
    getDefaultClearanceEnvelope('WARDROBE_SLIDING_1800')?.front_depth_mm,
    420
  );
});

test('2. ergonomicRules exempts wallBackedSeat banquette back-pullout and enforces sliding wardrobe 420mm clearance', () => {
  const base: BaseStructure = {
    walls: [
      { id: 'w1', start: [0, 0], end: [4000, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w2', start: [4000, 0], end: [4000, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w3', start: [0, 4000], end: [4000, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w4', start: [0, 0], end: [0, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
    ],
    openings: [],
    beams: [],
    mep_nodes: [],
    rooms: [
      {
        id: 'r1',
        original_label: '餐厅',
        polygon: [
          [0, 0],
          [4000, 0],
          [4000, 4000],
          [0, 4000],
        ],
        elevation_mm: 0,
        adjacent_room_ids: [],
      },
    ],
  };

  // Banquette flush against north wall (y inner = 100 + 15 = 115, center at 115 + 525 = 640)
  const banquetteProposal: DesignProposal = {
    proposal_id: 'p_banq',
    proposal_name: 'banquette',
    design_rationale: '',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'DINING_BANQUETTE_4P',
        room_id: 'r1',
        insert_point: [2000, 640],
        rotation_deg: 0,
        width: 1300,
        depth: 1050,
      },
    ],
  };

  const doc: BimDocument = {
    meta: { unit: 'mm', north_angle_deg: 0, usable_area_m2: 16, scale_mm_per_px: 10 },
    base_structure: base,
    design_proposals: [banquetteProposal],
  };

  const ctxBanq = buildRuleContext(doc, banquetteProposal);
  const banqIssues = runErgonomicRules(ctxBanq);
  const backDiningIssue = banqIssues.find((i) => i.id.includes('后侧餐椅拉出'));
  assert.equal(backDiningIssue, undefined, 'Wall-backed banquette must exempt back pullout check');

  // Compare with regular DINING_TABLE_4P at same north wall -> must flag back pullout
  const regularProposal: DesignProposal = {
    ...banquetteProposal,
    proposal_id: 'p_reg',
    furniture_blocks: [
      {
        block_name: 'DINING_TABLE_4P',
        room_id: 'r1',
        insert_point: [2000, 740],
        rotation_deg: 0,
        width: 1300,
        depth: 1250,
      },
    ],
  };
  const ctxReg = buildRuleContext(doc, regularProposal);
  const regIssues = runErgonomicRules(ctxReg);
  assert.ok(
    regIssues.some((i) => i.id.includes('后侧餐椅拉出')),
    'Regular dining table flush to wall should still flag back pullout'
  );

  // Sliding wardrobe vs swing wardrobe with 480mm clearance to opposite bed/obstacle
  // Wardrobe on north wall: back y = 115, depth 620 => front edge at y = 735.
  // Place obstacle starting at y = 735 + 480 = 1215 (depth 600 => center y = 1515).
  const slidingProp: DesignProposal = {
    ...banquetteProposal,
    proposal_id: 'p_slide',
    furniture_blocks: [
      {
        block_name: 'WARDROBE_SLIDING_1800',
        room_id: 'r1',
        insert_point: [2000, 425],
        rotation_deg: 0,
        width: 1800,
        depth: 620,
      },
      {
        block_name: 'COFFEE_TABLE_1200',
        room_id: 'r1',
        insert_point: [2000, 1540],
        rotation_deg: 0,
        width: 1200,
        depth: 650,
      },
    ],
  };
  const ctxSlide = buildRuleContext(doc, slidingProp);
  const slideClr = runClearanceZoneRules(ctxSlide);
  assert.equal(slideClr.length, 0, 'Sliding wardrobe with 480mm front clearance should pass CLR-05 (req 420mm)');

  const swingProp: DesignProposal = {
    ...slidingProp,
    proposal_id: 'p_swing',
    furniture_blocks: [
      {
        block_name: 'WARDROBE_1800',
        room_id: 'r1',
        insert_point: [2000, 415],
        rotation_deg: 0,
        width: 1800,
        depth: 600,
      },
      slidingProp.furniture_blocks[1],
    ],
  };
  const ctxSwing = buildRuleContext(doc, swingProp);
  const swingClr = runClearanceZoneRules(ctxSwing);
  assert.ok(swingClr.length > 0, 'Swing wardrobe with 480mm front clearance should flag CLR-05 (req 550mm)');
});

test('3. reconstructPostRenovationRooms natively reconstructs 45-degree oblique rooms & merges LDK after demolition', () => {
  const obliqueBase = makeObliqueAptBase();
  const demoProposal: DesignProposal = {
    proposal_id: 'p_oblique',
    proposal_name: 'Open oblique LDK',
    design_rationale: '',
    demolished_walls: [{ wall_id: 'ow_part', segment: [[4500, 0], [4500, 3000]] }],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [],
  };

  const postRooms = reconstructPostRenovationRooms(obliqueBase, demoProposal);
  assert.equal(postRooms.length, 2, `Expected 2 post rooms (merged LDK + bedroom), got ${postRooms.length}`);

  const ldk = postRooms.find((r) => r.function_kind === 'ldk');
  assert.ok(ldk, 'Expected merged LDK room');
  assert.equal(ldk.source, 'reconstructed');
  assert.ok(
    ldk.base_room_ids?.includes('or_living') && ldk.base_room_ids?.includes('or_kitchen'),
    `Expected base_room_ids to include living & kitchen, got ${JSON.stringify(ldk.base_room_ids)}`
  );

  // Verify the 45-degree chamfer edge (6000,0) -> (9000,3000) is preserved in the LDK polygon
  const hasObliqueEdge = ldk.polygon.some((pt, i) => {
    const next = ldk.polygon[(i + 1) % ldk.polygon.length];
    const dx = Math.abs(next[0] - pt[0]);
    const dy = Math.abs(next[1] - pt[1]);
    return dx > 1000 && dy > 1000 && Math.abs(dx - dy) < 200;
  });
  assert.ok(hasObliqueEdge, 'Reconstructed LDK polygon must preserve 45-degree oblique wall');

  // Compile topology on the oblique post-renovation proposal and verify 45-degree wall segment
  const compiled = compileFloorplanTopology(obliqueBase, { ...demoProposal, post_rooms: postRooms });
  const compiledLdk = compiled.rooms.find((r) => r.function_kind === 'ldk')!;
  assert.equal(compiledLdk.has_oblique_wall, true);
  const obliqueSeg = compiledLdk.wall_segments.find((s) => s.source_wall_id === 'ow_ne');
  assert.ok(obliqueSeg, 'Expected SemanticWallSegment for 45-degree wall ow_ne');
  assert.equal(obliqueSeg.cardinal_hint, 'NE');
  assert.equal(obliqueSeg.back_rotation_deg, 45);
});

test('4. compileFloorplanTopology computes inner surfaces, usable spans, door swings, portals & MEP Manhattan distances', () => {
  const base = makeStandardAptBase();
  const topo = compileFloorplanTopology(base, null, {
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  });

  assert.equal(topo.rooms.length, 3);
  assert.ok(topo.load_bearing_wall_ids.includes('w_mid_bot'));
  assert.ok(topo.demolishable_wall_ids.includes('w_mid_top'));

  // Check portals
  const portals = extractCrossRoomPortals(
    base.rooms.map((r) => ({
      id: r.id,
      label: r.original_label,
      function_kind: r.id === 'r_kitchen' ? 'kitchen' : r.id === 'r_bedroom' ? 'bedroom' : 'living',
      polygon: r.polygon,
      area_m2: 20,
      elevation_mm: 0,
      is_wet_zone: r.id === 'r_kitchen',
      source: 'fallback_base',
    })),
    base,
    null
  );
  assert.ok(
    portals.some((p) => p.kind === 'entry_door' && (p.room_a_id === 'EXTERIOR' || p.room_b_id === 'EXTERIOR')),
    'Entry door must connect EXTERIOR to interior room'
  );
  assert.ok(
    portals.some((p) => p.opening_id === 'op_kit_door' && p.kind === 'sliding_door'),
    'Kitchen sliding door portal expected'
  );

  // Check bedroom door swing_into_this_room
  const bedroom = topo.rooms.find((r) => r.room_id === 'r_bedroom')!;
  const bedWestWall = bedroom.wall_segments.find((w) => w.source_wall_id === 'w_mid_bot')!;
  assert.ok(bedWestWall, 'Expected bedroom west wall segment');
  assert.equal(bedWestWall.cardinal_hint, 'W');
  assert.equal(bedWestWall.back_rotation_deg, 270);
  const bedDoorOp = bedWestWall.openings.find((o) => o.opening_id === 'op_bed_door')!;
  assert.ok(bedDoorOp, 'Expected bedroom door interval on west wall');
  assert.equal(bedDoorOp.swing_into_this_room, true);
  assert.ok(bedDoorOp.door_keepout_depth_mm >= 900);

  // Check kitchen finish_offset deduction & MEP Manhattan distance + crosses_load_bearing
  const kitchen = topo.rooms.find((r) => r.room_id === 'r_kitchen')!;
  assert.equal(kitchen.finish_offset.wall_mm, 35);
  assert.equal(kitchen.net_ceiling_height_mm, 2800 - 50 - 240);
  const activeWalls = getActiveWallSegments(base, null);
  const livingWestMep = computeWallMepManhattanDistances(
    [135, 200],
    [135, 7800],
    base.mep_nodes,
    activeWalls
  );
  assert.ok(livingWestMep.nearest_flue, 'Expected nearest flue summary');
  // From living west wall (x=135) to flue (9600, 400) does not cross w_mid_bot (y=3500..8000),
  // whereas from lower living west wall (y=6000) to a flue at (9600, 6000) crosses load-bearing w_mid_bot!
  const crossCheck = computeWallMepManhattanDistances(
    [135, 5500],
    [135, 7000],
    [{ id: 'f_test', type: 'flue', center: [9600, 6000], radius: 150, movable: false }],
    activeWalls
  );
  assert.equal(crossCheck.nearest_flue?.crosses_load_bearing, true);
});

test('5. High-SNR prompt serializers achieve >= 60% payload compression vs raw BaseStructure JSON', () => {
  const base = makeStandardAptBase();
  const topo = compileFloorplanTopology(base, null, { slab_height_mm: 2800 });

  const rawJsonChars = JSON.stringify(base).length;
  const macroPrompt = formatFloorplanTopologyForMacroPrompt(topo);
  const roomPrompt = formatRoomTopologyForPrompt(topo.rooms[0]);

  const macroCompression = 1 - macroPrompt.length / rawJsonChars;
  const roomCompression = 1 - roomPrompt.length / rawJsonChars;

  console.log(
    `    [Compression] raw=${rawJsonChars} chars | macro=${macroPrompt.length} chars (${(
      macroCompression * 100
    ).toFixed(1)}% saved) | single-room=${roomPrompt.length} chars (${(
      roomCompression * 100
    ).toFixed(1)}% saved)`
  );

  assert.ok(
    macroCompression >= 0.6,
    `Expected macro prompt compression >= 60%, got ${(macroCompression * 100).toFixed(1)}%`
  );
  assert.ok(
    roomCompression >= 0.6,
    `Expected single-room prompt compression >= 60%, got ${(roomCompression * 100).toFixed(1)}%`
  );
});

console.log(`\nALL TOPOLOGY COMPILER & CATALOG TESTS PASSED (${passed}/5)\n`);
