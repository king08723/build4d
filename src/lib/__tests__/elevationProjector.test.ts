import assert from 'node:assert/strict';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import {
  buildWallElevationProjection,
  listElevationWalls,
  resolveWallInfo,
  wallUVToWorld,
  worldToWallUV,
} from '../elevationProjector';

function buildFixtureDoc(): { doc: BimDocument; proposal: DesignProposal } {
  const doc: BimDocument = {
    meta: {
      schema_version: 2,
      unit: 'mm',
      scale_mm_per_px: 10,
      north_angle_deg: 0,
      usable_area_m2: 36,
      project_name: '立面投影测试户型',
      slab_height_mm: 2800,
      floor_buildup_mm: 45,
      measurement_mode: 'measured',
    },
    base_structure: {
      walls: [
        // Shared partition wall between Kitchen (y > 2000, front face normal (0, +1))
        // and Living Room (y < 2000, back face normal (0, -1))
        {
          id: 'w_shared',
          start: [0, 2000],
          end: [4000, 2000],
          thickness: 120,
          is_load_bearing: false,
          demolishable: true,
        },
        // Oblique wall (30 deg) for round-trip UV/world test
        {
          id: 'w_oblique',
          start: [1000, 1000],
          end: [3600, 2500],
          thickness: 200,
          is_load_bearing: true,
          demolishable: false,
        },
      ],
      openings: [
        {
          id: 'door_01',
          wall_id: 'w_shared',
          type: 'door',
          offset_from_start: 500,
          width: 850,
          height: 2100,
          sill_height_ld: 0,
          swing_dir: 'left_in',
        },
      ],
      beams: [
        {
          id: 'beam_01',
          start: [0, 2000],
          end: [4000, 2000],
          width_lk: 240,
          height_lg: 360,
        },
      ],
      mep_nodes: [],
      rooms: [
        {
          id: 'r_kitchen',
          original_label: '厨房',
          polygon: [
            [0, 2000],
            [4000, 2000],
            [4000, 5000],
            [0, 5000],
          ],
          elevation_mm: 0,
          adjacent_room_ids: ['r_living'],
          finish_offset: { wall_mm: 35, floor_mm: 45, ceiling_mm: 260, source: 'verified' },
        },
        {
          id: 'r_living',
          original_label: '客厅',
          polygon: [
            [0, 0],
            [4000, 0],
            [4000, 2000],
            [0, 2000],
          ],
          elevation_mm: 0,
          adjacent_room_ids: ['r_kitchen'],
          finish_offset: { wall_mm: 15, floor_mm: 25, ceiling_mm: 0, source: 'verified' },
        },
      ],
    },
    design_proposals: [],
  };

  const proposal: DesignProposal = {
    proposal_id: 'prop_elev_test',
    proposal_name: '立面测试方案',
    design_rationale: '立面投影测试方案',
    demolished_walls: [],
    new_walls: [
      {
        id: 'nw_01',
        start: [4000, 0],
        end: [4000, 2000],
        thickness: 120,
        material: 'light_brick',
      },
    ],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'NIGHTSTAND_500',
        room_id: 'r_kitchen',
        insert_point: [2200, 2320], // On kitchen (front) side, 260mm from wall face
        rotation_deg: 0,
        width: 500,
        depth: 450,
        z_min_mm: 0,
        z_max_mm: 550,
      },
    ],
    mep_points: [
      {
        id: 'el_01',
        system: 'electrical',
        kind: 'socket_5hole',
        position: [2200, 2080], // Kitchen side (front, depth = +80mm)
        elevation_mm: 300,
        label: '五孔插座',
        source: 'manual',
      },
      {
        id: 'el_02',
        system: 'electrical',
        kind: 'switch_panel',
        position: [1500, 1920], // Living side (back, depth = +80mm on back face)
        elevation_mm: 1300,
        label: '客厅开关',
        source: 'manual',
      },
    ],
    ceiling_plan: {
      slab_height_mm: 2800,
      floor_buildup_mm: 45,
      zones: [
        {
          id: 'cz_kitchen',
          room_id: 'r_kitchen',
          room_label: '厨房',
          kind: 'wet_aluminum',
          polygon: [
            [0, 2000],
            [4000, 2000],
            [4000, 5000],
            [0, 5000],
          ],
          drop_mm: 280,
          finish_elevation_mm: 2475,
          material_label: '铝扣板吊顶',
          source: 'manual',
        },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [],
      circuits: [],
    },
  };

  return { doc, proposal };
}

console.log('\nRunning Wall Elevation Projector Unit Tests...\n');

// Test 1: Round-trip worldToWallUV <-> wallUVToWorld <= 1mm for front & back faces (including oblique wall)
{
  const { doc, proposal } = buildFixtureDoc();
  for (const wallId of ['w_shared', 'w_oblique', 'nw_01']) {
    for (const face of ['front', 'back'] as const) {
      const wall = resolveWallInfo(doc, proposal, wallId, face);
      assert.ok(wall, `wall ${wallId} should resolve`);
      const samples: [number, number][] = [
        [1200, 2100],
        [2450, 1850],
        [3120, 2240],
      ];
      for (const pt of samples) {
        const { u, depth } = worldToWallUV(pt, wall, face);
        const back = wallUVToWorld(u, depth, wall, face);
        const err = Math.hypot(back[0] - pt[0], back[1] - pt[1]);
        assert.ok(err <= 1.0, `Round-trip error ${err}mm exceeded 1mm for ${wallId}/${face}`);
      }
    }
  }
  console.log('  ✓ 1. worldToWallUV <-> wallUVToWorld round-trip accuracy <= 1mm (orthogonal + oblique + new wall)');
}

// Test 2: Back-to-back rooms read their own room finish_offset and ceiling zone
{
  const { doc, proposal } = buildFixtureDoc();
  const frontProj = buildWallElevationProjection(doc, proposal, 'w_shared', 'front');
  const backProj = buildWallElevationProjection(doc, proposal, 'w_shared', 'back');
  assert.ok(frontProj && backProj);

  assert.equal(frontProj.room?.id, 'r_kitchen');
  assert.equal(frontProj.wallFinishThicknessMm, 35);
  assert.equal(frontProj.floorFinishZMm, 45);
  assert.equal(frontProj.ceilingZone?.id, 'cz_kitchen');
  assert.equal(frontProj.ceilingDropMm, 280);
  assert.equal(frontProj.ceilingFinishZRawMm, 2520);

  assert.equal(backProj.room?.id, 'r_living');
  assert.equal(backProj.wallFinishThicknessMm, 15);
  assert.equal(backProj.floorFinishZMm, 25);
  assert.equal(backProj.ceilingZone, null);
  assert.equal(backProj.ceilingDropMm, 0);
  assert.equal(backProj.ceilingFinishZRawMm, null);

  console.log('  ✓ 2. Back-to-back rooms independently read Kitchen (35/45/280) vs Living Room (15/25/0) finish offsets');
}

// Test 3: Openings, beams, furniture, and MEP points project cleanly and mirror on back face
{
  const { doc, proposal } = buildFixtureDoc();
  const frontProj = buildWallElevationProjection(doc, proposal, 'w_shared', 'front')!;
  const backProj = buildWallElevationProjection(doc, proposal, 'w_shared', 'back')!;

  // Opening mirrored: front [500, 1350], back [2650, 3500]
  assert.equal(frontProj.openings.length, 1);
  assert.equal(frontProj.openings[0].uStart, 500);
  assert.equal(frontProj.openings[0].uEnd, 1350);
  assert.equal(backProj.openings[0].uStart, 2650);
  assert.equal(backProj.openings[0].uEnd, 3500);

  // Beam projected
  assert.equal(frontProj.beams.length, 1);
  assert.equal(frontProj.beams[0].zBottom, 2440);

  // Furniture only on front (kitchen) side
  assert.equal(frontProj.furniture.length, 1);
  assert.equal(backProj.furniture.length, 0);

  // MEP points face-filtered (el_01 on front, el_02 on back)
  assert.ok(frontProj.mepPoints.some((m) => m.point.id === 'el_01'));
  assert.ok(!frontProj.mepPoints.some((m) => m.point.id === 'el_02'));
  assert.ok(backProj.mepPoints.some((m) => m.point.id === 'el_02'));
  assert.ok(!backProj.mepPoints.some((m) => m.point.id === 'el_01'));

  // Wall list includes both base walls and new_walls
  const list = listElevationWalls(doc, proposal);
  assert.equal(list.length, 3);
  assert.ok(list.some((w) => w.id === 'nw_01' && w.isNewWall));

  console.log('  ✓ 3. Openings, beams, furniture, and face-scoped MEP points project & mirror accurately');
}

console.log('\nALL ELEVATION PROJECTOR TESTS PASSED (3/3)\n');
