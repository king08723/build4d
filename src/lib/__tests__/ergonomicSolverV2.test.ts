import assert from 'node:assert/strict';
import type { BaseStructure, BimMeta, Point2D } from '../../shared/bimSchema';
import type { RoomSemanticLayoutIR } from '../../shared/spatialIrSchema';
import {
  type CompiledRoomTopology,
  compileFloorplanTopology,
} from '../topologyCompiler';
import {
  buildPolygonFlatBuffers,
  checkObbInsidePolygon,
  createObbFromPose,
  obbMinDistance,
  obbOverlapAreaApprox,
  obbSatSignedDistance,
  raycastToObb,
} from '../solver/obb2dFast';
import {
  createRoomGridWorkspace,
  evaluateRoomCirculationGrid,
} from '../solver/occupancyGridAStar';
import {
  solveRoomLayoutV2,
  solveWholeProposalV2,
} from '../solver/ergonomicSolverV2';

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const DEFAULT_META: BimMeta = {
  project_name: 'PR3A Solver V2 Test',
  unit: 'mm',
  north_angle_deg: 0,
  usable_area_m2: 110,
  slab_height_mm: 2800,
  baseline_locked: true,
  scale_mm_per_px: 10,
};

/**
 * Helper to build a clean rectangular single-room BaseStructure & compile its topology.
 * Note: walls are placed so interior clear box is roughly [0, clearW] x [0, clearD].
 */
function buildSingleRoomTopology(params: {
  roomId: string;
  label: string;
  roomType: 'bedroom' | 'living' | 'dining' | 'kitchen' | 'bathroom' | 'study';
  clearWidthMm: number;
  clearDepthMm: number;
  doorOnNorth?: boolean;
  windowOnSouth?: boolean;
}): CompiledRoomTopology {
  const {
    roomId,
    label,
    roomType,
    clearWidthMm,
    clearDepthMm,
    doorOnNorth = true,
    windowOnSouth = true,
  } = params;

  const t = 200; // wall thickness; half wall = 100, default wall finish = 20 -> inner offset = 120
  const pad = 120;
  const x0 = -pad;
  const y0 = -pad;
  const x1 = clearWidthMm + pad;
  const y1 = clearDepthMm + pad;

  const base: BaseStructure = {
    walls: [
      { id: 'W_N', start: [x0, y0], end: [x1, y0], thickness: t, is_load_bearing: false, demolishable: true },
      { id: 'W_E', start: [x1, y0], end: [x1, y1], thickness: t, is_load_bearing: true, demolishable: false },
      { id: 'W_S', start: [x0, y1], end: [x1, y1], thickness: t, is_load_bearing: true, demolishable: false },
      { id: 'W_W', start: [x0, y0], end: [x0, y1], thickness: t, is_load_bearing: true, demolishable: false },
    ],
    rooms: [
      {
        id: roomId,
        original_label: label,
        room_type: roomType,
        elevation_mm: 0,
        polygon: [
          [x0, y0],
          [x1, y0],
          [x1, y1],
          [x0, y1],
        ],
        adjacent_room_ids: [],
      },
    ],
    openings: [
      ...(doorOnNorth
        ? [
            {
              id: 'D_N',
              wall_id: 'W_N',
              type: 'door' as const,
              offset_from_start: 220,
              width: 860,
              height: 2100,
              sill_height_ld: 0,
              swing_dir: 'left_in' as const,
            },
          ]
        : []),
      ...(windowOnSouth
        ? [
            {
              id: 'WIN_S',
              wall_id: 'W_S',
              type: 'window' as const,
              offset_from_start: Math.max(300, Math.round((x1 - x0 - 1400) / 2)),
              width: Math.min(1400, Math.max(800, clearWidthMm - 800)),
              height: 1500,
              sill_height_ld: 900,
              swing_dir: null,
            },
          ]
        : []),
    ],
    beams: [],
    mep_nodes: [],
  };

  const topo = compileFloorplanTopology(base, null, DEFAULT_META);
  const room = topo.rooms.find((r) => r.room_id === roomId) ?? topo.rooms[0];
  assert.ok(room, `Expected compiled room ${roomId}`);
  return room;
}

/**
 * Builds an 8-room Chinese 3-bedroom 2-bath apartment (total ~108m2) for
 * performance (<300ms) and determinism benchmarking.
 */
function buildEightRoomApartmentFixture(): {
  base: BaseStructure;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
} {
  // 2x4 grid of rooms sharing clean interior walls:
  // Row 0 (Y: 0..4200):
  //   R1 客厅 [0..4200, 0..4200]
  //   R2 餐厅 [4200..7600, 0..4200]
  //   R3 厨房 [7600..10200, 0..4200]
  //   R4 玄关 [10200..12200, 0..4200]
  // Row 1 (Y: 4200..8200):
  //   R5 主卧 [0..4000, 4200..8200]
  //   R6 主卫 [4000..6400, 4200..8200]
  //   R7 次卧 [6400..9600, 4200..8200]
  //   R8 书房 [9600..12200, 4200..8200]
  const base: BaseStructure = {
    walls: [
      // Horizontal walls
      { id: 'WH_TOP', start: [0, 0], end: [12200, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'WH_MID', start: [0, 4200], end: [12200, 4200], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'WH_BOT', start: [0, 8200], end: [12200, 8200], thickness: 200, is_load_bearing: true, demolishable: false },
      // Outer vertical walls
      { id: 'WV_L', start: [0, 0], end: [0, 8200], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'WV_R', start: [12200, 0], end: [12200, 8200], thickness: 200, is_load_bearing: true, demolishable: false },
      // Row 0 vertical partitions
      { id: 'WV_R0_1', start: [4200, 0], end: [4200, 4200], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'WV_R0_2', start: [7600, 0], end: [7600, 4200], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'WV_R0_3', start: [10200, 0], end: [10200, 4200], thickness: 120, is_load_bearing: false, demolishable: true },
      // Row 1 vertical partitions
      { id: 'WV_R1_1', start: [4000, 4200], end: [4000, 8200], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'WV_R1_2', start: [6400, 4200], end: [6400, 8200], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'WV_R1_3', start: [9600, 4200], end: [9600, 8200], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    rooms: [
      { id: 'R1', original_label: '客厅', room_type: 'living', elevation_mm: 0, polygon: [[0, 0], [4200, 0], [4200, 4200], [0, 4200]], adjacent_room_ids: ['R2', 'R5'] },
      { id: 'R2', original_label: '餐厅', room_type: 'dining', elevation_mm: 0, polygon: [[4200, 0], [7600, 0], [7600, 4200], [4200, 4200]], adjacent_room_ids: ['R1', 'R3', 'R6'] },
      { id: 'R3', original_label: '厨房', room_type: 'kitchen', elevation_mm: 0, polygon: [[7600, 0], [10200, 0], [10200, 4200], [7600, 4200]], adjacent_room_ids: ['R2', 'R4', 'R7'] },
      { id: 'R4', original_label: '玄关', room_type: 'entry', elevation_mm: 0, polygon: [[10200, 0], [12200, 0], [12200, 4200], [10200, 4200]], adjacent_room_ids: ['R3', 'R8'] },
      { id: 'R5', original_label: '主卧', room_type: 'bedroom', elevation_mm: 0, polygon: [[0, 4200], [4000, 4200], [4000, 8200], [0, 8200]], adjacent_room_ids: ['R1', 'R6'] },
      { id: 'R6', original_label: '主卫', room_type: 'bathroom', elevation_mm: -20, polygon: [[4000, 4200], [6400, 4200], [6400, 8200], [4000, 8200]], adjacent_room_ids: ['R2', 'R5', 'R7'] },
      { id: 'R7', original_label: '次卧', room_type: 'bedroom', elevation_mm: 0, polygon: [[6400, 4200], [9600, 4200], [9600, 8200], [6400, 8200]], adjacent_room_ids: ['R3', 'R6', 'R8'] },
      { id: 'R8', original_label: '书房', room_type: 'study', elevation_mm: 0, polygon: [[9600, 4200], [12200, 4200], [12200, 8200], [9600, 8200]], adjacent_room_ids: ['R4', 'R7'] },
    ],
    openings: [
      { id: 'D_ENTRY', wall_id: 'WH_TOP', type: 'entry_door', offset_from_start: 10700, width: 960, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'D_LR', wall_id: 'WV_R0_1', type: 'archway', offset_from_start: 1400, width: 1600, height: 2200, sill_height_ld: 0, swing_dir: null },
      { id: 'D_DK', wall_id: 'WV_R0_2', type: 'sliding_door', offset_from_start: 1600, width: 1200, height: 2100, sill_height_ld: 0, swing_dir: null },
      { id: 'D_R5', wall_id: 'WH_MID', type: 'door', offset_from_start: 300, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'D_R6', wall_id: 'WH_MID', type: 'door', offset_from_start: 4400, width: 760, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'D_R7', wall_id: 'WH_MID', type: 'door', offset_from_start: 6700, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'D_R8', wall_id: 'WH_MID', type: 'door', offset_from_start: 9900, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'WIN_R1', wall_id: 'WH_TOP', type: 'window', offset_from_start: 1000, width: 2200, height: 1600, sill_height_ld: 600, swing_dir: null },
      { id: 'WIN_R5', wall_id: 'WH_BOT', type: 'window', offset_from_start: 1000, width: 2000, height: 1500, sill_height_ld: 900, swing_dir: null },
      { id: 'WIN_R7', wall_id: 'WH_BOT', type: 'window', offset_from_start: 7200, width: 1600, height: 1500, sill_height_ld: 900, swing_dir: null },
    ],
    beams: [],
    mep_nodes: [
      { id: 'MEP_FLUE', type: 'flue', center: [9800, 400], radius: 180, movable: false },
      { id: 'MEP_SEW', type: 'sewage_stack', center: [4400, 7800], radius: 80, movable: false },
      { id: 'MEP_WATER', type: 'water_riser', center: [8000, 400], radius: 60, movable: false },
    ],
  };

  const topo = compileFloorplanTopology(base, null, DEFAULT_META);
  const segOf = (roomId: string, cardinal: string): string | null => {
    const r = topo.rooms.find((x) => x.room_id === roomId);
    return r?.wall_segments.find((s) => s.cardinal_hint === cardinal)?.segment_id ?? null;
  };

  const roomIrs: Record<string, RoomSemanticLayoutIR> = {
    R1: {
      room_id: 'R1',
      selected_archetype_id: 'living_standard_straight',
      layout_rationale_zh: '客厅南北通透布局',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r1_sofa_cluster',
          cluster_id: 'living_straight_sofa_set',
          semantic_role: 'primary_sofa',
          block_name: 'SOFA_3SEAT_2400',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R1', 'W'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r1_tv',
          cluster_id: null,
          semantic_role: 'tv_console',
          block_name: 'TV_CONSOLE_2200',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R1', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [{ relation: 'opposite_aligned', target_id: 'r1_sofa_cluster', preferred_gap_mm: 2400 }],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
    R2: {
      room_id: 'R2',
      selected_archetype_id: 'dining_standard_4p',
      layout_rationale_zh: '餐厅四座餐桌配餐边柜',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r2_dining',
          cluster_id: 'dining_rect_table_4p',
          semantic_role: 'dining_table',
          block_name: 'DINING_TABLE_4P',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'freestanding_coupled', preferred_segment_id: null, fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r2_sideboard',
          cluster_id: null,
          semantic_role: 'sideboard',
          block_name: 'SIDEBOARD_1200',
          size_tier: 'standard',
          requirement_level: 'optional',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R2', 'N'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: false },
    },
    R3: {
      room_id: 'R3',
      selected_archetype_id: 'kitchen_single_line',
      layout_rationale_zh: '厨房洗切炒动线',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r3_kitchen',
          cluster_id: 'kitchen_modular_wash_prep_cook',
          semantic_role: 'kitchen_sink',
          block_name: 'KITCHEN_COUNTER_SINK_900',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R3', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r3_fridge',
          cluster_id: null,
          semantic_role: 'fridge',
          block_name: 'FRIDGE_650',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R3', 'N'), fallback_segment_ids: [], along_wall_preference: 'near_start' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: false },
    },
    R4: {
      room_id: 'R4',
      selected_archetype_id: 'entry_standard_shoe',
      layout_rationale_zh: '玄关鞋柜',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r4_shoe',
          cluster_id: null,
          semantic_role: 'shoe_cabinet',
          block_name: 'SHOE_CABINET_1000',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R4', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: false },
    },
    R5: {
      room_id: 'R5',
      selected_archetype_id: 'master_bedroom_standard',
      layout_rationale_zh: '主卧双人床配双床头柜与大衣柜',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r5_bed',
          cluster_id: 'sleep_master_double_bed',
          semantic_role: 'master_bed',
          block_name: 'BED_1800x2000',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R5', 'W'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r5_wardrobe',
          cluster_id: 'storage_wardrobe_main',
          semantic_role: 'primary_wardrobe',
          block_name: 'WARDROBE_1800',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R5', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
    R6: {
      room_id: 'R6',
      selected_archetype_id: 'bath_three_piece',
      layout_rationale_zh: '主卫三件套干湿分离',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r6_vanity',
          cluster_id: null,
          semantic_role: 'vanity',
          block_name: 'VANITY_800',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R6', 'W'), fallback_segment_ids: [], along_wall_preference: 'near_start' },
          relative_constraints: [],
        },
        {
          node_id: 'r6_toilet',
          cluster_id: null,
          semantic_role: 'toilet',
          block_name: 'TOILET_STD',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R6', 'S'), fallback_segment_ids: [], along_wall_preference: 'near_start' },
          relative_constraints: [],
        },
        {
          node_id: 'r6_shower',
          cluster_id: null,
          semantic_role: 'shower',
          block_name: 'SHOWER_900x900',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R6', 'E'), fallback_segment_ids: [], along_wall_preference: 'near_end' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: false },
    },
    R7: {
      room_id: 'R7',
      selected_archetype_id: 'secondary_bedroom_compact',
      layout_rationale_zh: '次卧双人床与衣柜',
      preferred_tier: 'compact',
      nodes: [
        {
          node_id: 'r7_bed',
          cluster_id: 'sleep_secondary_double_bed',
          semantic_role: 'secondary_bed',
          block_name: 'BED_1500x2000',
          size_tier: 'compact',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R7', 'W'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r7_wardrobe',
          cluster_id: 'storage_wardrobe_compact',
          semantic_role: 'wardrobe',
          block_name: 'WARDROBE_1800',
          size_tier: 'compact',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R7', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
    R8: {
      room_id: 'R8',
      selected_archetype_id: 'study_desk_bookshelf',
      layout_rationale_zh: '独立书房书桌配书柜',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'r8_desk',
          cluster_id: null,
          semantic_role: 'study_desk',
          block_name: 'DESK_1400',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R8', 'S'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'r8_bookshelf',
          cluster_id: null,
          semantic_role: 'bookshelf',
          block_name: 'BOOKSHELF_1200',
          size_tier: 'standard',
          requirement_level: 'optional',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: segOf('R8', 'E'), fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
  };

  return { base, roomIrs };
}

async function runAll() {
  console.log('Running PR #3A ergonomicSolverV2 tests...');

  await test('1. obb2dFast: SAT overlap, exact distance, raycast, and concave polygon containment', () => {
    const a = createObbFromPose(1000, 1000, 1000, 600, 0);
    const bOverlap = createObbFromPose(1400, 1000, 1000, 600, 0);
    const bDisjoint = createObbFromPose(2200, 1000, 1000, 600, 0);

    const satOverlap = obbSatSignedDistance(a, bOverlap);
    assert.ok(satOverlap < -599 && satOverlap > -601, `Expected -600 penetration, got ${satOverlap}`);
    assert.ok(obbOverlapAreaApprox(a, bOverlap) > 300000);

    const satSep = obbSatSignedDistance(a, bDisjoint);
    assert.ok(Math.abs(satSep - 200) < 1e-6, `Expected 200mm separation, got ${satSep}`);
    assert.ok(Math.abs(obbMinDistance(a, bDisjoint) - 200) < 1e-6);

    // 45-degree rotated OBB raycast
    const rot45 = createObbFromPose(2000, 1000, 400, 400, 45);
    const hit = raycastToObb(1000, 1000, 1, 0, 5000, rot45);
    const expected = 1000 - 200 * Math.SQRT2;
    assert.ok(Math.abs(hit - expected) < 1e-3, `Expected hit ~${expected}, got ${hit}`);

    // Concave L-shape polygon containment check
    const lPoly = buildPolygonFlatBuffers([
      [0, 0],
      [4000, 0],
      [4000, 2000],
      [2000, 2000],
      [2000, 4000],
      [0, 4000],
    ]);
    const outRes = { outsideCornerCount: 0, maxOverflowMm: 0 };
    const insideObb = createObbFromPose(1000, 1000, 800, 600, 0);
    checkObbInsidePolygon(insideObb, lPoly, 10, outRes);
    assert.equal(outRes.outsideCornerCount, 0);

    const notchObb = createObbFromPose(3000, 3000, 600, 600, 0);
    checkObbInsidePolygon(notchObb, lPoly, 10, outRes);
    assert.ok(outRes.outsideCornerCount > 0 && outRes.maxOverflowMm > 500);
  });

  await test('2. occupancyGridAStar: 100mm Uint8Array clear-width connectivity check', () => {
    const roomPoly: Point2D[] = [
      [0, 0],
      [3000, 0],
      [3000, 3000],
      [0, 3000],
    ];
    const ws = createRoomGridWorkspace(roomPoly, 100);

    // Place a barrier across the middle leaving a 700mm gap on the right (X=2300..3000)
    const barrier = createObbFromPose(1150, 1500, 2300, 400, 0);
    const pair = [{ from: [500, 400] as Point2D, to: [500, 2600] as Point2D }];

    const narrowOk = evaluateRoomCirculationGrid(ws, [barrier], pair, 500, 900);
    assert.equal(narrowOk.allHardConnected, true, '500mm walkway should pass through 700mm gap');
    assert.equal(narrowOk.allComfortConnected, false, '900mm walkway should be blocked by 700mm gap');

    // Full-width wall completely blocks path
    const blocker = createObbFromPose(1500, 1500, 3000, 400, 0);
    const blocked = evaluateRoomCirculationGrid(ws, [blocker], pair, 400, 600);
    assert.equal(blocked.allHardConnected, false);
    assert.equal(blocked.disconnectedHardCount, 1);
  });

  await test('3. Hard Invariant #1: ZERO silent must_have deletion even in extreme 1800x1800 room', () => {
    const tinyRoom = buildSingleRoomTopology({
      roomId: 'R_TINY',
      label: '极限超小房',
      roomType: 'bedroom',
      clearWidthMm: 1800,
      clearDepthMm: 1800,
      doorOnNorth: true,
      windowOnSouth: true,
    });

    const ir: RoomSemanticLayoutIR = {
      room_id: tinyRoom.room_id,
      selected_archetype_id: 'secondary_bedroom_compact',
      layout_rationale_zh: '极限测试：所有必选件绝不能静默删除',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'tiny_bed',
          cluster_id: 'sleep_master_double_bed',
          semantic_role: 'master_bed',
          block_name: 'BED_1800x2000',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: tinyRoom.wall_segments[0]?.segment_id ?? null, fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'tiny_wardrobe',
          cluster_id: null,
          semantic_role: 'primary_wardrobe',
          block_name: 'WARDROBE_1800',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: tinyRoom.wall_segments[1]?.segment_id ?? null, fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'tiny_desk',
          cluster_id: null,
          semantic_role: 'study_desk',
          block_name: 'DESK_1100',
          size_tier: 'compact',
          requirement_level: 'must_have',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: tinyRoom.wall_segments[2]?.segment_id ?? null, fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
        {
          node_id: 'tiny_opt_shelf',
          cluster_id: null,
          semantic_role: 'bookshelf',
          block_name: 'BOOKSHELF_1200',
          size_tier: 'compact',
          requirement_level: 'optional',
          wall_anchor: { mode: 'flush_wall', preferred_segment_id: tinyRoom.wall_segments[3]?.segment_id ?? null, fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    };

    const res = solveRoomLayoutV2(tinyRoom, ir, { seed: 20260401 });
    assert.equal(res.input_must_have_count, 3);
    assert.equal(
      res.output_must_have_count,
      res.input_must_have_count,
      'must_have count MUST strictly equal input must_have count'
    );
    const outMustHaves = res.placements.filter((p) => p.requirement_level === 'must_have');
    assert.equal(outMustHaves.length, 3);
  });

  await test('4. Hard Invariant #3: 2950mm compact bedroom automatically won by Track B/C with ZERO hard conflicts', () => {
    // 2950mm clear width x 3400mm clear depth bedroom:
    // Bed (1800mm wide) + Wardrobe (600mm deep) along opposite/adjacent walls leaves 550mm clearance:
    //   - Track A requires BOTH sides of bed >= 420mm (1800 + 420 + 420 + 600 = 3240 > 2950) -> hard conflict!
    //   - Track C (single-side bed wall hug) or Track B (sliding wardrobe) achieves 0 hard conflicts!
    const room = buildSingleRoomTopology({
      roomId: 'R_BED_2950',
      label: '2950紧凑卧室',
      roomType: 'bedroom',
      clearWidthMm: 2950,
      clearDepthMm: 3400,
      doorOnNorth: true,
      windowOnSouth: true,
    });

    const westSeg = room.wall_segments.find((s) => s.cardinal_hint === 'W');
    const eastSeg = room.wall_segments.find((s) => s.cardinal_hint === 'E');

    const ir: RoomSemanticLayoutIR = {
      room_id: room.room_id,
      selected_archetype_id: 'secondary_bedroom_compact',
      layout_rationale_zh: '2950mm紧凑卧室：1.8m床+1.8m衣柜',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: 'bed_2950',
          cluster_id: 'sleep_master_double_bed_pair',
          semantic_role: 'primary_bed',
          block_name: 'BED_1800x2000',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: westSeg?.segment_id ?? null,
            fallback_segment_ids: eastSeg ? [eastSeg.segment_id] : [],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
        {
          node_id: 'wardrobe_2950',
          cluster_id: 'storage_wardrobe_main',
          semantic_role: 'primary_wardrobe',
          block_name: 'WARDROBE_1800',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: eastSeg?.segment_id ?? null,
            fallback_segment_ids: westSeg ? [westSeg.segment_id] : [],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    };

    const res = solveRoomLayoutV2(room, ir, { seed: 20260401 });
    assert.equal(res.output_must_have_count, res.input_must_have_count);
    assert.ok(
      res.winning_track === 'B' || res.winning_track === 'C',
      `Expected Track B or C to win in 2950mm compact bedroom, got Track ${res.winning_track} ` +
        `(scores: ${res.track_scores.map((t) => `${t.track}=${t.utilityScore}(t0=${t.energy.tier0HardConflictCount})`).join(', ')})`
    );
    assert.equal(
      res.winning_detail.energy.tier0HardConflictCount,
      0,
      `Expected 0 hard conflicts on winning Track ${res.winning_track}`
    );
  });

  await test('5. Hard Invariant #2: 8-room whole-house 4-track solve < 300ms & 100% deterministic under fixed seed', () => {
    const { base, roomIrs } = buildEightRoomApartmentFixture();
    const topo = compileFloorplanTopology(base, null, DEFAULT_META);
    assert.equal(topo.rooms.length, 8);

    const run1 = solveWholeProposalV2({ topology: topo, roomIrs, seed: 20260401 });
    const run2 = solveWholeProposalV2({ topology: topo, roomIrs, seed: 20260401 });

    console.log(
      `    [perf] 8-room 4-track solve elapsed: run1=${run1.solver_elapsed_ms}ms, run2=${run2.solver_elapsed_ms}ms`
    );

    assert.ok(
      run1.solver_elapsed_ms < 300,
      `Expected 8-room solve < 300ms, got ${run1.solver_elapsed_ms}ms`
    );
    assert.ok(
      run2.solver_elapsed_ms < 300,
      `Expected 8-room solve run2 < 300ms, got ${run2.solver_elapsed_ms}ms`
    );

    // 100% deterministic reproducibility
    assert.deepEqual(run1.furniture_blocks, run2.furniture_blocks);
    assert.deepEqual(run1.winning_track_by_room, run2.winning_track_by_room);
    assert.deepEqual(run1.focal_axes, run2.focal_axes);

    // Zero silent deletion across all 8 rooms
    for (const room of topo.rooms) {
      const rr = run1.room_results[room.room_id];
      assert.ok(rr, `Missing solve result for room ${room.room_id}`);
      assert.equal(rr.output_must_have_count, rr.input_must_have_count);
    }

    // Focal axes extracted for downstream PR #3B MEP/ceiling sync
    const kinds = new Set(run1.focal_axes.map((a) => a.kind));
    assert.ok(kinds.has('living_seating'), 'Expected living_seating focal axis');
    assert.ok(kinds.has('dining_table'), 'Expected dining_table focal axis');
    assert.ok(kinds.has('bed_headboard'), 'Expected bed_headboard focal axis');
    assert.ok(kinds.has('kitchen_work_line'), 'Expected kitchen_work_line focal axis');

    const masterBedAxis = run1.focal_axes.find(
      (a) => a.room_id === 'R5' && a.kind === 'bed_headboard'
    );
    assert.ok(masterBedAxis, 'Expected master bedroom focal axis');
    assert.ok(
      Array.isArray(masterBedAxis.surviving_nightstand_indices),
      'Expected surviving_nightstand_indices array on bed_headboard axis'
    );
  });

  await test('6. Oblique 45-degree chamfered room: solver aligns furniture along oblique wall without overflow', () => {
    const base: BaseStructure = {
      walls: [
        { id: 'W1', start: [0, 0], end: [2800, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W2', start: [2800, 0], end: [4400, 1600], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W3', start: [4400, 1600], end: [4400, 4200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W4', start: [0, 4200], end: [4400, 4200], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W5', start: [0, 0], end: [0, 4200], thickness: 200, is_load_bearing: true, demolishable: false },
      ],
      rooms: [
        {
          id: 'R_OBL',
          original_label: '异形书房',
          room_type: 'study',
          elevation_mm: 0,
          polygon: [
            [0, 0],
            [2800, 0],
            [4400, 1600],
            [4400, 4200],
            [0, 4200],
          ],
          adjacent_room_ids: [],
        },
      ],
      openings: [
        { id: 'D_OBL', wall_id: 'W4', type: 'door', offset_from_start: 400, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
      beams: [],
      mep_nodes: [],
    };

    const topo = compileFloorplanTopology(base, null, DEFAULT_META);
    const room = topo.rooms[0];
    assert.equal(room.has_oblique_wall, true);
    const obliqueSeg = room.wall_segments.find((s) => s.cardinal_hint === 'NE');
    assert.ok(obliqueSeg, 'Expected NE 45-degree oblique wall segment');

    const ir: RoomSemanticLayoutIR = {
      room_id: room.room_id,
      selected_archetype_id: 'study_desk_bookshelf',
      layout_rationale_zh: '异形斜墙书桌对齐',
      preferred_tier: 'compact',
      nodes: [
        {
          node_id: 'obl_desk',
          cluster_id: null,
          semantic_role: 'study_desk',
          block_name: 'DESK_1100',
          size_tier: 'compact',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: obliqueSeg.segment_id,
            fallback_segment_ids: [],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: false },
    };

    const res = solveRoomLayoutV2(room, ir, { seed: 20260401 });
    assert.equal(res.winning_detail.energy.tier0HardConflictCount, 0);
    assert.equal(res.output_must_have_count, 1);
  });

  console.log('All PR #3A ergonomicSolverV2 tests passed!');
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
