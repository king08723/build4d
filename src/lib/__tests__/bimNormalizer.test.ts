import assert from 'node:assert/strict';
import {
  CURRENT_BIM_SCHEMA_VERSION,
  type BimDocument,
} from '../../shared/bimSchema';
import {
  DEFAULT_ROOM_FINISH_OFFSETS,
  normalizeBimDocument,
} from '../../shared/bimNormalizer';

let passedTests = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function makeLegacyV1Document(): BimDocument {
  return {
    meta: {
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 88,
      scale_mm_per_px: 10,
      project_name: 'Legacy v1 Project',
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
    },
    base_structure: {
      walls: [
        { id: 'W1', start: [0, 0], end: [6000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      ],
      openings: [
        { id: 'D1', wall_id: 'W1', type: 'door', offset_from_start: 1000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
      beams: [],
      mep_nodes: [],
      rooms: [
        { id: 'R_KIT', original_label: '厨房', polygon: [[0, 0], [3000, 0], [3000, 3000], [0, 3000]], elevation_mm: 0, adjacent_room_ids: [] },
        { id: 'R_BATH', original_label: '主卫', polygon: [[3000, 0], [5000, 0], [5000, 3000], [3000, 3000]], elevation_mm: -20, adjacent_room_ids: [] },
        { id: 'R_LIV', original_label: '客厅', polygon: [[0, 3000], [6000, 3000], [6000, 7000], [0, 7000]], elevation_mm: 0, adjacent_room_ids: [] },
        { id: 'R_BED', original_label: '主卧', polygon: [[6000, 0], [9500, 0], [9500, 4000], [6000, 4000]], elevation_mm: 0, adjacent_room_ids: [] },
      ],
    },
    design_proposals: [
      {
        proposal_id: 'P1',
        proposal_name: '默认方案',
        design_rationale: '旧版 JSON 无 v2 字段',
        demolished_walls: [],
        new_walls: [
          { id: 'NW1', start: [3000, 3000], end: [3000, 5000], thickness: 120, material: 'light_brick' },
        ],
        new_openings: [
          { id: 'NO1', wall_id: 'NW1', type: 'door', offset_from_start: 500, width: 850, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        ],
        furniture_blocks: [
          { block_name: 'FRIDGE_900', room_id: 'R_KIT', insert_point: [1500, 500], rotation_deg: 0, width: 900, depth: 700 },
        ],
        mep_points: [
          { id: 'EL1', system: 'electrical', kind: 'socket_5hole', position: [1200, 120], elevation_mm: 300, label: '厨房五孔', source: 'auto' },
        ],
        post_rooms: [
          { id: 'pr_kit', label: '厨房', function_kind: 'kitchen', polygon: [[0, 0], [3000, 0], [3000, 3000], [0, 3000]], area_m2: 9, elevation_mm: 0, base_room_ids: ['R_KIT'], is_wet_zone: true, source: 'reconstructed' },
        ],
        ceiling_plan: {
          slab_height_mm: 2800,
          floor_buildup_mm: 50,
          zones: [
            { id: 'cz1', room_id: 'pr_kit', room_label: '厨房', kind: 'wet_aluminum', polygon: [[0, 0], [3000, 0], [3000, 3000], [0, 3000]], drop_mm: 260, finish_elevation_mm: 2490, material_label: '铝扣板' },
          ],
          curtain_boxes: [],
          hvac_vents: [],
          luminaires: [
            { id: 'lt1', room_id: 'pr_kit', kind: 'panel_light', position: [1500, 1500], circuit_id: 'C1', watt_spec: '18W', label: '平板灯' },
          ],
          circuits: [],
        },
        paving_plan: {
          zones: [
            {
              id: 'pz1',
              room_id: 'pr_kit',
              room_label: '厨房',
              polygon: [[0, 0], [3000, 0], [3000, 3000], [0, 3000]],
              material: 'anti_slip_tile',
              material_label: '防滑砖',
              pattern: 'straight',
              tile_width_mm: 600,
              tile_height_mm: 600,
              grout_mm: 2,
              grid_origin: [0, 0],
              start_point: [300, 300],
              elevation_offset_mm: 0,
              area_m2: 9,
              full_tile_count: 25,
              cut_tile_count: 0,
              total_order_count: 27,
              waste_percent: 8,
              min_sliver_ratio: 1,
            },
          ],
          thresholds: [],
          total_tile_area_m2: 9,
          total_wood_area_m2: 0,
          avg_waste_percent: 8,
        },
      },
    ],
  };
}

console.log('\nRunning Schema v2 BimNormalizer Unit Tests...\n');

test('1. Legacy v1 JSON upgrades cleanly to Schema v2 with room-level finish_offset and 4D phases', () => {
  const legacy = makeLegacyV1Document();
  const snapshotBefore = JSON.stringify(legacy);
  const normalized = normalizeBimDocument(legacy);

  // Immutability check
  assert.equal(JSON.stringify(legacy), snapshotBefore, 'normalizeBimDocument must not mutate input');

  // Meta v2 fields
  assert.equal(normalized.meta.schema_version, CURRENT_BIM_SCHEMA_VERSION);
  assert.equal(normalized.meta.measurement_mode, 'estimated');

  // Room-level finish_offset defaults
  const kit = normalized.base_structure.rooms.find((r) => r.id === 'R_KIT')!;
  const bath = normalized.base_structure.rooms.find((r) => r.id === 'R_BATH')!;
  const liv = normalized.base_structure.rooms.find((r) => r.id === 'R_LIV')!;
  const bed = normalized.base_structure.rooms.find((r) => r.id === 'R_BED')!;

  assert.equal(kit.finish_offset?.wall_mm, 35, 'Kitchen default wall finish must be 35mm');
  assert.equal(kit.finish_offset?.floor_mm, DEFAULT_ROOM_FINISH_OFFSETS.kitchen.floor_mm);
  assert.equal(kit.finish_offset?.ceiling_mm, 260);
  assert.equal(bath.finish_offset?.wall_mm, 35, 'Bathroom default wall finish must be 35mm');
  assert.equal(liv.finish_offset?.wall_mm, 15, 'Living room default wall finish must be 15mm');
  assert.equal(bed.finish_offset?.wall_mm, 15, 'Bedroom default wall finish must be 15mm');
  assert.equal(bed.finish_offset?.floor_mm, 25, 'Bedroom wood floor finish default must be 25mm');

  // 4D construction phases
  assert.equal(normalized.base_structure.walls[0].phase, 'demolition');
  assert.equal(normalized.base_structure.openings[0].phase, 'installation');
  const prop = normalized.design_proposals[0];
  assert.equal(prop.new_walls[0].phase, 'masonry');
  assert.equal(prop.new_openings[0].phase, 'installation');
  assert.equal(prop.furniture_blocks[0].phase, 'installation');
  assert.equal(prop.mep_points?.[0].phase, 'mep_rough');
  assert.equal(prop.ceiling_plan?.zones[0].phase, 'carpentry');
  assert.equal(prop.ceiling_plan?.luminaires[0].phase, 'installation');
  assert.equal(prop.paving_plan?.zones[0].phase, 'tiling');
  assert.equal(prop.post_rooms?.[0].finish_offset?.wall_mm, 35);
});

test('2. normalizeBimDocument is strictly idempotent', () => {
  const once = normalizeBimDocument(makeLegacyV1Document());
  const twice = normalizeBimDocument(once);
  assert.deepEqual(twice, once, 'Running normalizeBimDocument twice must produce deep-equal result');
});

test('3. Preserves user-verified finish_offset, custom phases, measured mode, and calibrated_wall_ids', () => {
  const custom = makeLegacyV1Document();
  custom.meta.calibrated_wall_ids = ['W1', 'W1'];
  custom.base_structure.rooms[0].finish_offset = {
    wall_mm: 42,
    floor_mm: 65,
    ceiling_mm: 280,
    source: 'verified',
  };
  custom.design_proposals[0].new_walls[0].phase = 'carpentry';

  const res = normalizeBimDocument(custom);
  assert.equal(res.meta.measurement_mode, 'measured', 'Non-empty calibrated_wall_ids must infer measured mode');
  assert.deepEqual(res.meta.calibrated_wall_ids, ['W1'], 'calibrated_wall_ids must be deduplicated');
  assert.deepEqual(res.base_structure.rooms[0].finish_offset, {
    wall_mm: 42,
    floor_mm: 65,
    ceiling_mm: 280,
    source: 'verified',
  });
  assert.equal(res.design_proposals[0].post_rooms?.[0].finish_offset?.wall_mm, 42, 'post_rooms must inherit verified base room finish_offset');
  assert.equal(res.design_proposals[0].new_walls[0].phase, 'carpentry', 'Custom entity phase must be preserved');
});

test('4. Sanitizes negative / NaN finish_offset values safely without throwing', () => {
  const dirty = makeLegacyV1Document();
  dirty.base_structure.rooms[0].finish_offset = {
    wall_mm: -10,
    floor_mm: Number.NaN,
    ceiling_mm: 9999,
  };
  const res = normalizeBimDocument(dirty);
  assert.equal(res.base_structure.rooms[0].finish_offset?.wall_mm, 0);
  assert.equal(res.base_structure.rooms[0].finish_offset?.floor_mm, DEFAULT_ROOM_FINISH_OFFSETS.kitchen.floor_mm);
  assert.equal(res.base_structure.rooms[0].finish_offset?.ceiling_mm, 800);
});

console.log(`\nALL BIM NORMALIZER TESTS PASSED (${passedTests}/${passedTests})\n`);
