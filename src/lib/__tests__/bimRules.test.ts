import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type BimDocument,
  type DesignProposal,
  type Wall,
} from '../../shared/bimSchema';
import { normalizeBimDocument } from '../../shared/bimNormalizer';
import { buildBim3dScene } from '../bim3dBuilder';
import { detectSpatialClashes3D, detectSpatialIssues3D } from '../bim3dClashDetector';
import { calculateBimBoq, DEFAULT_BOQ_SETTINGS } from '../boqCalculator';
import {
  computeUpstreamFingerprint,
  evaluateCrossDisciplineClashes,
} from '../constructionSync';
import { exportBimToDxf } from '../dxfExporter';
import {
  enforceAndSolveProposal,
  evaluateClearanceZones,
  evaluateProposalCompliance,
} from '../ergonomicSolver';
import { generateMepPointsForProposal } from '../mepAutoGenerator';
import { generatePavingPlan } from '../pavingSolver';
import { collectActiveSolidWalls, reconstructPostRenovationRooms } from '../roomTopology';
import {
  BimRuleRegistry,
  createDefaultRuleRegistry,
  evaluateProposalRules,
  getCachedUnifiedAudit,
  runUnifiedAudit,
} from '../rules';
import { applyYellowIssueWaiver, removeYellowIssueWaiver } from '../triColorAuditActions';
import {
  getActiveOpenings,
  getActiveWallSegments,
  getDemolishedWallSegments,
  isOpeningDemolished,
} from '../wallGeometry';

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

function makeBaseBoxDoc(overrides?: {
  walls?: Wall[];
  openings?: BaseStructure['openings'];
  beams?: BaseStructure['beams'];
  mep_nodes?: BaseStructure['mep_nodes'];
  rooms?: BaseStructure['rooms'];
  meta?: Partial<BimDocument['meta']>;
}): BimDocument {
  const defaultWalls: Wall[] = [
    { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
  ];
  return {
    meta: {
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 32,
      scale_mm_per_px: 10,
      project_name: 'Unit Test Plan',
      slab_height_mm: DEFAULT_SLAB_HEIGHT_MM,
      slab_height_source: 'verified',
      floor_buildup_mm: DEFAULT_FLOOR_BUILDUP_MM,
      floor_buildup_source: 'verified',
      ...overrides?.meta,
    },
    base_structure: {
      walls: overrides?.walls ?? defaultWalls,
      openings: overrides?.openings ?? [],
      beams: overrides?.beams ?? [],
      mep_nodes: overrides?.mep_nodes ?? [],
      rooms: overrides?.rooms ?? [
        {
          id: 'R1',
          original_label: '客厅',
          polygon: [[0, 0], [8000, 0], [8000, 4000], [0, 4000]],
          elevation_mm: 0,
          elevation_source: 'verified',
          adjacent_room_ids: [],
        },
      ],
    },
    design_proposals: [],
  };
}

function makeEmptyProposal(overrides?: Partial<DesignProposal>): DesignProposal {
  return {
    proposal_id: 'P1',
    proposal_name: '测试方案',
    design_rationale: '单元测试',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [],
    ...overrides,
  };
}

console.log('\nRunning Phase 2 BIM Rules & SSOT Geometry Unit Tests...\n');

// ============================================================================
// 1. Partial-Wall Demolition SSOT Consistency across ALL 6 Consumers + 3D Builder
// ============================================================================
test('1. Partial-wall demolition SSOT consistent across 2D, DXF, Topology, Ergonomics, 3D Clash/Builder, and BOQ', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      // Interior non-load-bearing partition wall W5 from y=0..4000
      { id: 'W5', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      // Surviving door on upper remaining span [0..1200]
      { id: 'D_KEEP', wall_id: 'W5', type: 'door', offset_from_start: 200, width: 800, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
      // Demolished door inside middle demolished span [1200..2800]
      { id: 'D_CUT', wall_id: 'W5', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
    rooms: [
      { id: 'R_L', original_label: '客厅', polygon: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]], elevation_mm: 0, elevation_source: 'verified', adjacent_room_ids: ['R_R'] },
      { id: 'R_R', original_label: '书房', polygon: [[4000, 0], [8000, 0], [8000, 4000], [4000, 4000]], elevation_mm: 0, elevation_source: 'verified', adjacent_room_ids: ['R_L'] },
    ],
  });

  // Partial demolition: cut [1200..2800] + overlapping redundant cut [1800..2800] to test merging
  const proposal = makeEmptyProposal({
    demolished_walls: [
      { wall_id: 'W5', segment: [[4000, 1200], [4000, 2800]] },
      { wall_id: 'W5', segment: [[4000, 2800], [4000, 1800]] }, // Reversed & overlapping!
    ],
    ceiling_plan: {
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
      zones: [
        {
          id: 'cz_low',
          room_id: 'R_L',
          room_label: '低吊顶区',
          kind: 'flat_main',
          polygon: [[0, 0], [8000, 0], [8000, 4000], [0, 4000]],
          drop_mm: 750,
          finish_elevation_mm: 2000, // Lower than 2100mm door top so active doors clash!
          material_label: '测试低吊顶',
        },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [],
      circuits: [],
    },
  });

  // Consumer 1: wallGeometry SSOT (used by CadCanvas 2D)
  const activeSegs = getActiveWallSegments(doc.base_structure, proposal);
  const w5Active = activeSegs.filter((s) => s.sourceWallId === 'W5');
  assert.equal(w5Active.length, 2, 'W5 must split into exactly 2 surviving segments');
  assert.equal(w5Active[0].spanStartMm, 0);
  assert.equal(w5Active[0].spanEndMm, 1200);
  assert.equal(w5Active[1].spanStartMm, 2800);
  assert.equal(w5Active[1].spanEndMm, 4000);

  const demoSpans = getDemolishedWallSegments(doc.base_structure, proposal);
  assert.equal(demoSpans.length, 1, 'Overlapping demolition segments must merge into 1 span');
  assert.equal(demoSpans[0].lengthMm, 1600, 'Merged demolished length must be exact 1600mm');

  const w5Base = doc.base_structure.walls.find((w) => w.id === 'W5')!;
  assert.equal(isOpeningDemolished(doc.base_structure.openings[0], w5Base, proposal), false, 'D_KEEP must survive');
  assert.equal(isOpeningDemolished(doc.base_structure.openings[1], w5Base, proposal), true, 'D_CUT must be demolished');
  assert.deepEqual(
    getActiveOpenings(doc.base_structure, proposal).map((o) => o.opening.id),
    ['D_KEEP']
  );

  // Consumer 2: DXF Exporter
  const dxf = exportBimToDxf(doc, proposal, {
    sheets: ['demolition', 'layout'],
    includeDimensions: false,
    includeRoomTags: false,
    includeTitleBlocks: false,
  });
  assert.ok(dxf.includes('DEMO L=1600'), 'DXF demolition sheet must label exact partial demolished span 1600mm');
  assert.ok(!dxf.includes('DEMO L=4000'), 'DXF must NOT degrade partial demolition to full 4000mm wall');

  // Consumer 3: Room Topology
  const topoWalls = collectActiveSolidWalls(doc.base_structure, proposal);
  assert.equal(topoWalls.filter((w) => w.sourceWallId === 'W5').length, 2, 'Topology must see 2 surviving W5 spans');

  // Consumer 4: Ergonomic Solver (furniture in demolished gap passes; furniture in surviving stub fails)
  const propInGap = makeEmptyProposal({
    ...proposal,
    furniture_blocks: [
      { block_name: 'COFFEE_TABLE_1200', room_id: 'R_L', insert_point: [4000, 2000], rotation_deg: 0, width: 600, depth: 600 },
    ],
  });
  const compGap = evaluateProposalCompliance(doc.base_structure, propInGap, doc.meta);
  const wallChkGap = compGap.checks.find((c) => c.ruleCode === 'WALL-01')!;
  assert.equal(wallChkGap.status, 'pass', 'Furniture placed inside demolished gap must NOT collide with W5');

  const propInStub = makeEmptyProposal({
    ...proposal,
    furniture_blocks: [
      { block_name: 'COFFEE_TABLE_1200', room_id: 'R_L', insert_point: [4000, 3400], rotation_deg: 0, width: 600, depth: 600 },
    ],
  });
  const compStub = evaluateProposalCompliance(doc.base_structure, propInStub, doc.meta);
  const wallChkStub = compStub.checks.find((c) => c.ruleCode === 'WALL-01')!;
  assert.equal(wallChkStub.status, 'fail', 'Furniture placed inside surviving stub [2800..4000] MUST collide with W5');

  // Consumer 5: 3D Clash Detector & 3D Builder
  const clashes3d = detectSpatialClashes3D(doc, proposal, { mode: 'proposal' });
  assert.ok(clashes3d.some((c) => c.id.includes('D_KEEP')), 'Surviving opening D_KEEP must remain active in 3D clash detector');
  assert.ok(!clashes3d.some((c) => c.id.includes('D_CUT')), 'Demolished opening D_CUT must NOT appear in 3D clash detector');

  const scene3d = buildBim3dScene(doc, proposal, clashes3d, {
    mode: 'proposal',
    wardrobeHeightMm: 2400,
    clippingPlanes: [],
    preset: 'semantic',
  });
  let w5MeshCount = 0;
  scene3d.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.userData.label?.includes('W5')) {
      w5MeshCount++;
    }
  });
  assert.ok(w5MeshCount >= 2, '3D builder must emit surviving wall meshes for partial W5 remainders');
  scene3d.dispose();

  // Consumer 6: BOQ Calculator
  const boq = calculateBimBoq(doc, proposal, { ...DEFAULT_BOQ_SETTINGS, slabHeightMm: 2800 });
  const demoRows = boq.wallChanges.filter((r) => r.kind === 'demolish');
  assert.equal(demoRows.length, 1, 'BOQ must emit 1 merged demolished span row');
  assert.equal(demoRows[0].lengthM, 1.6, 'BOQ demolished length must be exact 1.60m');
  assert.equal(demoRows[0].deductedOpeningCount, 1, 'BOQ must deduct ONLY D_CUT (1 opening), not surviving D_KEEP');
});

// ============================================================================
// 2. 4-Site `elevation_mm` Passthrough (balcony -40mm & raised platform +120mm)
// ============================================================================
test('2. 4-site elevation_mm passthrough preserves balcony -40mm and raised platform +120mm', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [9000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [9000, 0], end: [9000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [9000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W_BAL', start: [3000, 0], end: [3000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'W_TAT', start: [6000, 0], end: [6000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    rooms: [
      { id: 'R_BAL', original_label: '阳台', polygon: [[0, 0], [3000, 0], [3000, 4000], [0, 4000]], elevation_mm: -40, elevation_source: 'verified', adjacent_room_ids: ['R_LIV'] },
      { id: 'R_LIV', original_label: '客厅', polygon: [[3000, 0], [6000, 0], [6000, 4000], [3000, 4000]], elevation_mm: 0, elevation_source: 'verified', adjacent_room_ids: ['R_BAL', 'R_TAT'] },
      { id: 'R_TAT', original_label: '榻榻米地台', polygon: [[6000, 0], [9000, 0], [9000, 4000], [6000, 4000]], elevation_mm: 120, elevation_source: 'verified', adjacent_room_ids: ['R_LIV'] },
    ],
  });
  const proposal = makeEmptyProposal();

  // Site 1 & 2: roomTopology (reconstructed rooms)
  const postRooms = reconstructPostRenovationRooms(doc.base_structure, proposal);
  const balRoom = postRooms.find((r) => r.label.includes('阳台'));
  const tatRoom = postRooms.find((r) => r.label.includes('榻榻米'));
  assert.ok(balRoom && tatRoom, 'Post rooms must include balcony and raised platform');
  assert.equal(balRoom.elevation_mm, -40, 'Balcony elevation_mm must remain -40 (not overwritten to -20)');
  assert.equal(tatRoom.elevation_mm, 120, 'Raised platform elevation_mm must remain +120 (not overwritten to 0)');

  // Site 3: pavingSolver
  const paving = generatePavingPlan(doc.base_structure, proposal, postRooms);
  const balZone = paving.zones.find((z) => z.room_label.includes('阳台'));
  const tatZone = paving.zones.find((z) => z.room_label.includes('榻榻米'));
  assert.equal(balZone?.elevation_offset_mm, -40, 'PavingZone must preserve balcony -40mm');
  assert.equal(tatZone?.elevation_offset_mm, 120, 'PavingZone must preserve platform +120mm');

  // Site 4: bim3dBuilder floor mesh elevations
  const propWithPaving = { ...proposal, post_rooms: postRooms, paving_plan: paving };
  const built = buildBim3dScene(doc, propWithPaving, [], {
    mode: 'proposal',
    wardrobeHeightMm: 2400,
    clippingPlanes: [],
    preset: 'semantic',
  });
  let balTopY: number | null = null;
  let tatTopY: number | null = null;
  built.root.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.name.startsWith('14_FLOOR_PAVE_')) {
      const box = new THREE.Box3().setFromObject(obj);
      if (obj.userData.label?.includes('阳台')) balTopY = box.max.y;
      if (obj.userData.label?.includes('榻榻米')) tatTopY = box.max.y;
    }
  });
  assert.ok(balTopY !== null && Math.abs(balTopY - -0.04) < 0.005, `Expected 3D balcony top near -0.04m, got ${balTopY}`);
  assert.ok(tatTopY !== null && Math.abs(tatTopY - 0.12) < 0.005, `Expected 3D platform top near +0.12m, got ${tatTopY}`);
  built.dispose();
});

// ============================================================================
// 3. `mepAutoGenerator` Zero-Red-Card Regression against `MEP-04` (including AC_UNIT_900)
// ============================================================================
test('3. mepAutoGenerator produces zero MEP-04 red cards for fridge/oven/dishwasher/washer-dryer/AC_UNIT_900', () => {
  const doc = makeBaseBoxDoc({
    rooms: [
      {
        id: 'R_KIT',
        original_label: '厨房',
        polygon: [[0, 0], [8000, 0], [8000, 4000], [0, 4000]],
        elevation_mm: 0,
        elevation_source: 'verified',
        adjacent_room_ids: [],
      },
    ],
  });

  const proposal = makeEmptyProposal({
    furniture_blocks: [
      // Kitchen counter + adjacent dishwasher + fridge + appliance tower + washer-dryer + AC_UNIT_900 at varied rotations
      { block_name: 'KITCHEN_COUNTER_2400', room_id: 'R_KIT', insert_point: [2200, 440], rotation_deg: 0, width: 2400, depth: 600 },
      { block_name: 'DISHWASHER_600', room_id: 'R_KIT', insert_point: [3700, 440], rotation_deg: 0, width: 600, depth: 600 },
      { block_name: 'FRIDGE_900', room_id: 'R_KIT', insert_point: [5200, 490], rotation_deg: 0, width: 900, depth: 700 },
      { block_name: 'APPLIANCE_TOWER_600', room_id: 'R_KIT', insert_point: [7400, 1800], rotation_deg: 90, width: 600, depth: 600 },
      { block_name: 'WASHER_DRYER_600', room_id: 'R_KIT', insert_point: [5600, 3550], rotation_deg: 180, width: 600, depth: 650 },
      { block_name: 'AC_UNIT_900', room_id: 'R_KIT', insert_point: [2000, 3760], rotation_deg: 180, width: 900, depth: 240 },
    ],
  });

  const mepRes = generateMepPointsForProposal(doc.base_structure, proposal);
  const acSocket = mepRes.points.find((p) => p.label.includes('空调16A'));
  assert.ok(acSocket, 'AC_UNIT_900 must auto-generate a 16A AC socket');
  assert.equal(acSocket.kind, 'socket_high_power');
  assert.equal(acSocket.elevation_mm, 2200, 'AC 16A socket must default to z = 2200mm');

  const evaluated = evaluateProposalRules(doc, { ...proposal, mep_points: mepRes.points });
  const mep04Reds = evaluated.issues.filter((i) => i.ruleCode === 'MEP-04' && i.severity === 'red');
  assert.equal(
    mep04Reds.length,
    0,
    `Expected 0 MEP-04 red cards from mepAutoGenerator, got: ${mep04Reds.map((i) => `${i.title}: ${i.detail}`).join(' | ')}`
  );

  // Negative check: injecting a socket directly behind FRIDGE_900 & AC_UNIT_900 MUST trigger MEP-04 red
  const badProp: DesignProposal = {
    ...proposal,
    mep_points: [
      {
        id: 'el_bad_fridge',
        system: 'electrical',
        kind: 'socket_high_power',
        position: [5200, 140],
        elevation_mm: 500,
        label: '背板错误冰箱插',
        source: 'manual',
      },
      {
        id: 'el_bad_ac',
        system: 'electrical',
        kind: 'socket_high_power',
        position: [2000, 3860],
        elevation_mm: 2200,
        label: '背板错误空调插',
        source: 'manual',
      },
    ],
  };
  const badEval = evaluateProposalRules(doc, badProp);
  const badReds = badEval.issues.filter((i) => i.ruleCode === 'MEP-04' && i.severity === 'red');
  assert.equal(badReds.length, 2, 'Manual back-panel dead-zone sockets must trigger 2 MEP-04 red cards');
});

// ============================================================================
// 4. Tri-Color Provenance Downgrade / Upgrade Loop (estimated -> yellow -> verified -> red / resolved)
// ============================================================================
test('4. Tri-color provenance loop: estimated -> yellow -> verified -> red or resolved', () => {
  const beamEstimatedDoc = makeBaseBoxDoc({
    meta: { slab_height_mm: 2800, slab_height_source: 'estimated', floor_buildup_mm: 50, floor_buildup_source: 'verified' },
    beams: [
      { id: 'B1', start: [2000, 400], end: [5000, 400], width_lk: 300, height_lg: 600, source: 'estimated' },
    ],
  });
  const proposal = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_2400', room_id: 'R1', insert_point: [3500, 500], rotation_deg: 0, width: 2400, depth: 600 },
    ],
  });

  // Step A: estimated -> YELLOW with verifyAction
  const resEst = evaluateProposalRules(beamEstimatedDoc, proposal);
  const cabClashEst = resEst.issues.find((i) => i.id.startsWith('beam02_cab_B1_'));
  assert.ok(cabClashEst, 'Must detect wardrobe-beam clash');
  assert.equal(cabClashEst.severity, 'yellow', 'Estimated beam/slab must downgrade red clash to yellow');
  assert.equal(cabClashEst.provenanceDriver, 'estimated');
  assert.ok(cabClashEst.verifyAction, 'Yellow card must provide inline verifyAction');

  // Step B: switch both beam & slab to verified (same 600mm beam) -> RED
  const beamVerifiedDoc: BimDocument = {
    ...beamEstimatedDoc,
    meta: { ...beamEstimatedDoc.meta, slab_height_source: 'verified' },
    base_structure: {
      ...beamEstimatedDoc.base_structure,
      beams: [{ ...beamEstimatedDoc.base_structure.beams[0], source: 'verified' }],
    },
  };
  const resVer = evaluateProposalRules(beamVerifiedDoc, proposal);
  const cabClashVer = resVer.issues.find((i) => i.id.startsWith('beam02_cab_B1_'));
  assert.ok(cabClashVer);
  assert.equal(cabClashVer.severity, 'red', 'Verified beam/slab clash must upgrade cleanly to red');
  assert.equal(cabClashVer.provenanceDriver, 'verified');

  // Step C: user measures actual beam LG = 200mm (beamBottom 2550mm > wardrobe 2400mm) -> RESOLVED
  const beamResolvedDoc: BimDocument = {
    ...beamVerifiedDoc,
    base_structure: {
      ...beamVerifiedDoc.base_structure,
      beams: [{ ...beamVerifiedDoc.base_structure.beams[0], height_lg: 200, source: 'verified' }],
    },
  };
  const resClear = evaluateProposalRules(beamResolvedDoc, proposal);
  assert.equal(resClear.issues.filter((i) => i.id.startsWith('beam02_cab_B1_')).length, 0, 'Verified shallow beam must resolve clash');
});

// ============================================================================
// 5. All 11 Rule Groups: Positive Collision & Clean Pass Cases
// ============================================================================
test('5.1 STR-01: load-bearing demolition, load-bearing new_openings, and abnormal new wall', () => {
  const doc = makeBaseBoxDoc();
  const badProp = makeEmptyProposal({
    demolished_walls: [{ wall_id: 'W1', segment: [[1000, 0], [3000, 0]] }],
    new_openings: [
      { id: 'NO1', wall_id: 'W2', type: 'door', offset_from_start: 1000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
    ],
    new_walls: [
      { id: 'NW1', start: [2000, 200], end: [2000, 3800], thickness: 50, material: 'gypsum_board' },
      { id: 'NW2', start: [500, 2000], end: [6500, 2000], thickness: 120, material: 'light_brick' },
    ],
  });
  const res = evaluateProposalRules(doc, badProp, { ruleIds: ['STR-01'] });
  assert.ok(res.issues.some((i) => i.id.includes('str_demo_lb_') && i.severity === 'red'), 'Must block load-bearing demolition');
  assert.ok(res.issues.some((i) => i.id.includes('str_new_op_lb_') && i.severity === 'red'), 'Must block load-bearing new_openings');
  assert.ok(res.issues.some((i) => i.id.includes('str_newwall_thick_') && i.severity === 'red'), 'Must flag <80mm new wall');
  assert.ok(res.issues.some((i) => i.id.includes('str_newwall_span_') && i.severity === 'yellow'), 'Must flag >5000mm new wall span');

  // Clean pass
  const cleanProp = makeEmptyProposal({
    new_walls: [{ id: 'NW_OK', start: [3000, 200], end: [3000, 3800], thickness: 120, material: 'light_brick' }],
    new_openings: [{ id: 'NO_OK', wall_id: 'NW_OK', type: 'door', offset_from_start: 1000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' }],
  });
  const cleanRes = evaluateProposalRules(doc, cleanProp, { ruleIds: ['STR-01'] });
  assert.equal(cleanRes.issues.length, 0, 'Valid non-load-bearing new wall + opening must pass STR-01');
});

test('5.2 ARC-02: real 90° swing sector polygon (base & new openings) vs furniture OBB', () => {
  const doc = makeBaseBoxDoc({
    openings: [
      // Door on top wall W1 [0,0]->[8000,0], offset 2000, width 900, left_in swings into +Y interior [2000..2900, 0..900]
      { id: 'D1', wall_id: 'W1', type: 'door', offset_from_start: 2000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
  });
  // Furniture squarely inside 90° swing sector
  const hitProp = makeEmptyProposal({
    new_walls: [{ id: 'NW1', start: [5000, 0], end: [5000, 4000], thickness: 120, material: 'light_brick' }],
    new_openings: [
      { id: 'ND1', wall_id: 'NW1', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
    furniture_blocks: [
      { block_name: 'SHOE_CABINET_1600', room_id: 'R1', insert_point: [2400, 500], rotation_deg: 0, width: 800, depth: 400 },
      { block_name: 'NIGHTSTAND_500', room_id: 'R1', insert_point: [4600, 1950], rotation_deg: 0, width: 500, depth: 450 },
    ],
  });
  const res = evaluateProposalRules(doc, hitProp, { ruleIds: ['ARC-02'] });
  assert.ok(res.issues.some((i) => i.id.includes('D1') && i.severity === 'red'), 'Base opening swing clash must be detected');
  assert.ok(res.issues.some((i) => i.id.includes('ND1') && i.severity === 'red'), 'New opening swing clash must be detected');
  assert.ok(res.issues[0].quickFix, 'ARC-02 must offer quickFix');

  // Clean pass: furniture moved outside swing sector
  const clearProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'SHOE_CABINET_1600', room_id: 'R1', insert_point: [1000, 500], rotation_deg: 0, width: 800, depth: 400 },
    ],
  });
  const clearRes = evaluateProposalRules(doc, clearProp, { ruleIds: ['ARC-02'] });
  assert.equal(clearRes.issues.length, 0, 'Furniture clear of swing arc must pass ARC-02');
});

test('5.3 DOOR-02: 70mm invisible door trim buffer, frameless exemption, handle clash & top Z-clearance', () => {
  const doc = makeBaseBoxDoc({
    openings: [
      // Door on top wall W1 at x=2000..2900, default trim 70mm -> right trim spans x=2900..2970
      { id: 'D_TRIM', wall_id: 'W1', type: 'door', offset_from_start: 2000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'right_in', source: 'verified' },
    ],
  });
  // Wardrobe sits at x=2920..4720 (encroaching 50mm into the 70mm right trim buffer!)
  const trimHitProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [3820, 440], rotation_deg: 0, width: 1800, depth: 600 },
    ],
  });
  const trimRes = evaluateProposalRules(doc, trimHitProp, { ruleIds: ['DOOR-02'] });
  const trimIssue = trimRes.issues.find((i) => i.id.startsWith('door02_trim_'));
  assert.ok(trimIssue && trimIssue.severity === 'red', 'Wardrobe encroaching 70mm door trim must trigger DOOR-02 red');
  assert.equal(trimIssue.quickFix?.payload.trim_width_mm, 0, 'QuickFix must switch to frameless trim_width_mm=0');
  assert.ok(trimRes.issues.some((i) => i.id.startsWith('door02_handle_')), 'Door handle at 90° open beside wardrobe must trigger handle clash');

  // Switch to frameless invisible door (`trim_width_mm: 0`) -> trim issue vanishes!
  const framelessDoc = makeBaseBoxDoc({
    openings: [
      { ...doc.base_structure.openings[0], trim_width_mm: 0 },
    ],
  });
  const framelessRes = evaluateProposalRules(framelessDoc, trimHitProp, { ruleIds: ['DOOR-02'] });
  assert.equal(framelessRes.issues.filter((i) => i.id.startsWith('door02_trim_')).length, 0, 'Frameless trim_width_mm=0 must exempt trim clash');

  // Top Z-clearance vs ceiling
  const lowCeilProp = makeEmptyProposal({
    ceiling_plan: {
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
      zones: [
        { id: 'cz1', room_id: 'R1', room_label: '过道', kind: 'flat_main', polygon: [[0, 0], [8000, 0], [8000, 4000], [0, 4000]], drop_mm: 620, finish_elevation_mm: 2130, material_label: '吊顶' },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [],
      circuits: [],
    },
  });
  // Door height 2100 + trim 70 = 2170 > ceiling 2130
  const topRes = evaluateProposalRules(doc, lowCeilProp, { ruleIds: ['DOOR-02'] });
  assert.ok(topRes.issues.some((i) => i.id.startsWith('door02_top_ceil_')), 'Door top + trim exceeding ceiling must trigger DOOR-02');
});

test('5.4 ERG-04: real bedside (<500), dining pullout (<750), main walkway (<900), OBB overlap & no hardcoded 920mm', () => {
  const doc = makeBaseBoxDoc();
  const tightProp = makeEmptyProposal({
    furniture_blocks: [
      // Bed pushed 300mm from left wall W4 (inner face at x=120, bed left edge at x=420 -> 300mm < 500mm!)
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [1320, 1200], rotation_deg: 0, width: 1800, depth: 2000 },
      // Wall-mounted AC above bed (z=2100..2400) must NOT trigger 2D floor overlap!
      { block_name: 'AC_UNIT_900', room_id: 'R1', insert_point: [1320, 240], rotation_deg: 0, width: 900, depth: 240 },
      // Dining table close to bottom wall W3 (inner face at y=3880; table top bottom edge = 3000 + 1300*0.32 = 3416 -> 464mm < 750mm!)
      { block_name: 'DINING_TABLE_6P', room_id: 'R1', insert_point: [5500, 3000], rotation_deg: 0, width: 1600, depth: 1300 },
      // Shoe cabinet facing opposite wall with only 600mm corridor
      { block_name: 'SHOE_CABINET_1600', room_id: 'R1', insert_point: [5500, 900], rotation_deg: 0, width: 1600, depth: 380 },
      { block_name: 'SIDEBOARD_1800', room_id: 'R1', insert_point: [5500, 1900], rotation_deg: 180, width: 1800, depth: 420 },
    ],
  });
  const res = evaluateProposalRules(doc, tightProp, { ruleIds: ['ERG-04'] });
  const bedIssue = res.issues.find((i) => i.id.includes('erg04_bed_'));
  const diningIssue = res.issues.find((i) => i.id.includes('erg04_dining_'));
  const walkwayIssue = res.issues.find((i) => i.id.includes('erg04_walkway_'));
  assert.ok(bedIssue?.dimensionLine && bedIssue.dimensionLine.actualMm < 500, 'Must detect bedside <500mm with exact dimensionLine');
  assert.ok(diningIssue?.dimensionLine && diningIssue.dimensionLine.actualMm < 750, 'Must detect dining pullout <750mm with exact dimensionLine');
  assert.ok(walkwayIssue?.dimensionLine && walkwayIssue.dimensionLine.actualMm < 900, 'Must detect main walkway <900mm with exact dimensionLine');
  assert.equal(res.issues.filter((i) => i.id.startsWith('erg04_overlap_')).length, 0, 'Elevated AC_UNIT_900 must NOT falsely overlap BED on floor');

  // Verify evaluateProposalCompliance no longer returns hardcoded 920mm
  const spaciousProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [4000, 1200], rotation_deg: 0, width: 1800, depth: 2000 },
    ],
  });
  const comp = evaluateProposalCompliance(doc.base_structure, spaciousProp, doc.meta);
  const ergChk = comp.checks.find((c) => c.ruleCode === 'ERG-04')!;
  assert.equal(ergChk.status, 'pass');
  assert.notEqual(ergChk.measuredMm, 920, 'ERG-04 must NOT emit legacy hardcoded 920mm');
});

test('5.5 CLR-05: activated sideMm ventilation zone & rotated OBB front clearance', () => {
  const doc = makeBaseBoxDoc();
  // Fridge pushed flush against left wall (side gap 10mm < required sideMm 50mm)
  const sideSqueezed = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'FRIDGE_900', room_id: 'R1', insert_point: [580, 1500], rotation_deg: 0, width: 900, depth: 700 },
    ],
  });
  const sideRes = evaluateProposalRules(doc, sideSqueezed, { ruleIds: ['CLR-05'] });
  assert.ok(sideRes.issues.some((i) => i.id.endsWith('_side')), 'CLR-05 must flag fridge sideMm ventilation squeeze');

  // Rotated 45° wardrobe with front door-swing blocked by sofa
  const rotBlocked = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [3000, 1500], rotation_deg: 45, width: 1800, depth: 600 },
      { block_name: 'COFFEE_TABLE_1200', room_id: 'R1', insert_point: [2600, 1950], rotation_deg: 45, width: 1200, depth: 650 },
    ],
  });
  const evalZones = evaluateClearanceZones(doc.base_structure, rotBlocked, doc.meta);
  assert.equal(evalZones[0]?.isConflicting, true, 'OBB clearance detector must catch 45° rotated front obstruction');

  // Clean pass: fridge with >100mm side clearance and >1000mm front clearance
  const cleanFridge = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'FRIDGE_900', room_id: 'R1', insert_point: [3000, 600], rotation_deg: 0, width: 900, depth: 700 },
    ],
  });
  assert.equal(evaluateProposalRules(doc, cleanFridge, { ruleIds: ['CLR-05'] }).issues.length, 0);
});

test('5.6 MOD-06: standard furniture module checks + snap quickFix', () => {
  const doc = makeBaseBoxDoc();
  const nonStd = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [2000, 600], rotation_deg: 0, width: 1800, depth: 480 },
      { block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [5000, 600], rotation_deg: 0, width: 2400, depth: 520 },
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [4000, 2500], rotation_deg: 0, width: 1800, depth: 1750 },
    ],
  });
  const res = evaluateProposalRules(doc, nonStd, { ruleIds: ['MOD-06'] });
  assert.equal(res.issues.length, 3, 'Must flag shallow wardrobe, shallow kitchen counter, and short bed');
  assert.ok(res.issues.every((i) => i.quickFix?.actionType === 'snap_furniture_size'));

  // Clean standard modules
  const stdProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [2000, 600], rotation_deg: 0, width: 1800, depth: 600 },
      { block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [5000, 600], rotation_deg: 0, width: 2400, depth: 600 },
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [4000, 2500], rotation_deg: 0, width: 1800, depth: 2000 },
    ],
  });
  assert.equal(evaluateProposalRules(doc, stdProp, { ruleIds: ['MOD-06'] }).issues.length, 0);
});

test('5.7 AC-01: wall-split top/side/airflow/headboard + perimeter_hvac soffit 3D collisions', () => {
  const doc = makeBaseBoxDoc({
    openings: [
      { id: 'WIN1', wall_id: 'W1', type: 'window', offset_from_start: 4500, width: 2000, height: 1700, sill_height_ld: 900, swing_dir: null, source: 'verified' },
    ],
    beams: [
      { id: 'B_AC', start: [5500, 0], end: [5500, 1200], width_lk: 300, height_lg: 450, source: 'verified' },
    ],
  });

  const acBadProp = makeEmptyProposal({
    furniture_blocks: [
      // Wall-split AC mounted too high (z_max 2680 vs netHeight 2750 -> top clearance 70mm < 150mm), right next to wardrobe (40mm < 100mm), blowing straight at bed headboard
      { block_name: 'AC_UNIT_900', room_id: 'R1', insert_point: [2000, 240], rotation_deg: 0, width: 900, depth: 240, z_min_mm: 2380, z_max_mm: 2680 },
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [3390, 440], rotation_deg: 0, width: 1800, depth: 600 },
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [2000, 2400], rotation_deg: 0, width: 1800, depth: 2000 },
      // Tall wardrobe under perimeter_hvac soffit (soffit finish 2400 < wardrobe 2500)
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [6200, 450], rotation_deg: 0, width: 1800, depth: 600, z_max_mm: 2500 },
    ],
    ceiling_plan: {
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
      zones: [
        {
          id: 'cz_hvac',
          room_id: 'R1',
          room_label: '客厅',
          kind: 'perimeter_hvac',
          polygon: [[4200, 100], [7600, 100], [7600, 800], [4200, 800]],
          drop_mm: 350,
          finish_elevation_mm: 2400,
          material_label: '中央空调边吊',
        },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [],
      circuits: [],
    },
  });

  const res = evaluateProposalRules(doc, acBadProp, { ruleIds: ['AC-01'] });
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_top_')), 'Must detect wall-split top clearance <150mm');
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_side_furn_')), 'Must detect wall-split side clearance <100mm');
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_headboard_')), 'Must detect AC blowing directly onto bed headboard');
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_hvac_cab_')), 'Must detect perimeter_hvac clash with tall wardrobe');
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_hvac_win_')), 'Must detect perimeter_hvac clash with window top');
  assert.ok(res.issues.some((i) => i.id.startsWith('ac01_hvac_beam_')), 'Must detect perimeter_hvac clash with structural beam');

  // Clean wall-split pass
  const cleanAc = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'AC_UNIT_900', room_id: 'R1', insert_point: [2000, 240], rotation_deg: 0, width: 900, depth: 240, z_min_mm: 2100, z_max_mm: 2400 },
    ],
  });
  assert.equal(evaluateProposalRules(doc, cleanAc, { ruleIds: ['AC-01'] }).issues.length, 0);
});

test('5.8 MEP-01/03/04: toilet two-tier, flue wall-crossing, splashproof & dist-box blocked', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W_LB', start: [4000, 0], end: [4000, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
    ],
    mep_nodes: [
      { id: 'SEW1', type: 'sewage_stack', center: [500, 500], radius: 110, movable: false, source: 'verified' },
      { id: 'FLUE1', type: 'flue', center: [5000, 500], radius: 220, movable: false, source: 'verified' },
    ],
  });

  // MEP-01 yellow (1650mm) vs red (2100mm)
  const toiletYellow = evaluateProposalRules(
    doc,
    makeEmptyProposal({
      furniture_blocks: [{ block_name: 'TOILET_STD', room_id: 'R1', insert_point: [2150, 500], rotation_deg: 0, width: 400, depth: 680 }],
    }),
    { ruleIds: ['MEP-01'] }
  );
  assert.equal(toiletYellow.issues[0]?.severity, 'yellow', '1650mm toilet displacement must be yellow');

  const toiletRed = evaluateProposalRules(
    doc,
    makeEmptyProposal({
      furniture_blocks: [{ block_name: 'TOILET_STD', room_id: 'R1', insert_point: [2600, 500], rotation_deg: 0, width: 400, depth: 680 }],
    }),
    { ruleIds: ['MEP-01'] }
  );
  assert.equal(toiletRed.issues[0]?.severity, 'red', '2100mm toilet displacement must be red');

  // MEP-03 crossing load-bearing wall -> red
  const flueLb = evaluateProposalRules(
    doc,
    makeEmptyProposal({
      furniture_blocks: [{ block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [2500, 500], rotation_deg: 0, width: 2400, depth: 600 }],
    }),
    { ruleIds: ['MEP-03'] }
  );
  assert.equal(flueLb.issues[0]?.severity, 'red', 'Flue path crossing load-bearing wall must be red');

  // MEP-03 crossing 2 non-load-bearing walls -> yellow
  const doc2Walls = makeBaseBoxDoc({
    mep_nodes: [{ id: 'FLUE1', type: 'flue', center: [6500, 500], radius: 220, movable: false, source: 'verified' }],
  });
  const flue2Walls = evaluateProposalRules(
    doc2Walls,
    makeEmptyProposal({
      new_walls: [
        { id: 'NW_A', start: [4200, 0], end: [4200, 3000], thickness: 120, material: 'light_brick' },
        { id: 'NW_B', start: [5400, 0], end: [5400, 3000], thickness: 120, material: 'light_brick' },
      ],
      furniture_blocks: [{ block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [2800, 500], rotation_deg: 0, width: 2400, depth: 600 }],
    }),
    { ruleIds: ['MEP-03'] }
  );
  assert.equal(flue2Walls.issues[0]?.severity, 'yellow', 'Flue crossing >=2 partition walls must be yellow');

  // MEP-04: socket_5hole near shower (red) + dist_box_strong blocked by SHOE_CABINET (red)
  const mep04Res = evaluateProposalRules(
    doc2Walls,
    makeEmptyProposal({
      furniture_blocks: [
        { block_name: 'SHOWER_900x900', room_id: 'R1', insert_point: [1000, 1000], rotation_deg: 0, width: 900, depth: 900 },
        { block_name: 'SHOE_CABINET_1600', room_id: 'R1', insert_point: [5000, 400], rotation_deg: 0, width: 1600, depth: 380 },
      ],
      mep_points: [
        { id: 'el_s1', system: 'electrical', kind: 'socket_5hole', position: [1650, 1000], elevation_mm: 1200, label: '淋浴旁普插', source: 'manual' },
        { id: 'el_box', system: 'electrical', kind: 'dist_box_strong', position: [5000, 260], elevation_mm: 1600, label: '强电箱', source: 'manual' },
      ],
    }),
    { ruleIds: ['MEP-04'] }
  );
  assert.ok(mep04Res.issues.some((i) => i.id.startsWith('mep04_splash_shower_') && i.severity === 'red'));
  assert.ok(mep04Res.issues.some((i) => i.id.startsWith('mep04_distbox_blocked_') && i.severity === 'red'));
});

test('5.9 BEAM-02: wardrobe & kitchen upper cabinet 3D clash, flue crossing beam, low headroom & bed/sofa press', () => {
  const doc = makeBaseBoxDoc({
    beams: [
      { id: 'B_MAIN', start: [1000, 600], end: [7000, 600], width_lk: 300, height_lg: 680, source: 'verified' }, // bottom = 2750 - 680 = 2070 (<2100 red & <2280 kitchen upper!)
      { id: 'B_BED', start: [2000, 2600], end: [5000, 2600], width_lk: 260, height_lg: 350, source: 'verified' },
    ],
    mep_nodes: [
      { id: 'FL1', type: 'flue', center: [5200, 200], radius: 200, movable: false, source: 'verified' },
    ],
  });

  const prop = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [2000, 600], rotation_deg: 0, width: 1800, depth: 600 },
      { block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [5200, 1000], rotation_deg: 0, width: 2400, depth: 600 },
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [3500, 2600], rotation_deg: 0, width: 1800, depth: 2000 },
    ],
  });

  const res = evaluateProposalRules(doc, prop, { ruleIds: ['BEAM-02'] });
  assert.ok(res.issues.some((i) => i.id === 'beam02_headroom_B_MAIN' && i.severity === 'red'), 'Beam bottom 2070mm must trigger red headroom');
  assert.ok(res.issues.some((i) => i.id === 'beam02_cab_B_MAIN_0' && i.severity === 'red'), 'Wardrobe under beam must trigger BEAM-02 red');
  assert.ok(res.issues.some((i) => i.id === 'beam02_cab_B_MAIN_1' && i.severity === 'red'), 'Kitchen upper cabinet under beam must trigger BEAM-02 red');
  assert.ok(res.issues.some((i) => i.id === 'beam02_flue_cross_B_MAIN_1' && i.severity === 'red'), 'Flue path crossing main beam must trigger red');
  assert.ok(res.issues.some((i) => i.id === 'beam02_press_B_BED_2' && i.severity === 'yellow'), 'Beam pressing over bed must trigger yellow');
});

test('5.10 STEP-01: door opening toward higher step jams (red), robot vacuum >20mm (yellow), threshold hint (blue), cabinet spanning step (red)', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      // Partition wall at x=4000 from y=0 -> 4000: normal nx = -1 (into left room x<4000) for left_in; +1 (into right room x>4000) for left_out
      { id: 'W_MID', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      // left_in swings toward nx = -1 -> left room (elevation 0mm, HIGHER than right balcony -40mm by +40mm!)
      { id: 'D_STEP', wall_id: 'W_MID', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
    rooms: [
      { id: 'R_LIV', original_label: '客厅', polygon: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]], elevation_mm: 0, elevation_source: 'verified', adjacent_room_ids: ['R_BAL'] },
      { id: 'R_BAL', original_label: '阳台', polygon: [[4000, 0], [8000, 0], [8000, 4000], [4000, 4000]], elevation_mm: -40, elevation_source: 'verified', adjacent_room_ids: ['R_LIV'] },
    ],
  });

  const prop = makeEmptyProposal({
    furniture_blocks: [
      // Cabinet straddling x=4000 elevation step
      { block_name: 'SIDEBOARD_1800', room_id: 'R_LIV', insert_point: [4000, 600], rotation_deg: 0, width: 1200, depth: 420 },
    ],
  });

  const res = evaluateProposalRules(doc, prop, { ruleIds: ['STEP-01'] });
  assert.ok(res.issues.some((i) => i.id === 'step01_door_jam_D_STEP' && i.severity === 'red'), 'Swing door opening toward +40mm higher side must be RED');
  assert.ok(res.issues.some((i) => i.id === 'step01_robot_D_STEP' && i.severity === 'yellow'), '40mm delta > 20mm must warn about robot vacuum');
  assert.ok(res.issues.some((i) => i.id === 'step01_threshold_D_STEP' && i.severity === 'blue'), 'Missing threshold at 40mm delta must emit blue hint');
  assert.ok(res.issues.some((i) => i.id === 'step01_cab_span_0' && i.severity === 'red'), 'Cabinet spanning elevation step must be RED');

  // Flipping door to swing toward lower balcony (`left_out`) resolves the door jam red card!
  const flippedDoc = makeBaseBoxDoc({
    walls: doc.base_structure.walls,
    rooms: doc.base_structure.rooms,
    openings: [{ ...doc.base_structure.openings[0], swing_dir: 'left_out' }],
  });
  const flippedRes = evaluateProposalRules(flippedDoc, makeEmptyProposal(), { ruleIds: ['STEP-01'] });
  assert.equal(flippedRes.issues.filter((i) => i.id === 'step01_door_jam_D_STEP').length, 0, 'Door opening toward lower balcony must not jam');
});

test('5.11 SITE-BLUE: auto-derives hidden checklist items, preserves checked state, and never pollutes 3D clashes', () => {
  const doc = makeBaseBoxDoc({
    rooms: [
      { id: 'R_BATH', original_label: '卫生间', polygon: [[0, 0], [8000, 0], [8000, 4000], [0, 4000]], elevation_mm: -20, elevation_source: 'estimated', adjacent_room_ids: [] },
    ],
  });
  const prop = makeEmptyProposal({
    site_checklist: [
      {
        id: 'site_gas_pipe',
        ruleCode: 'SITE-BLUE',
        category: 'gas_pipe',
        title: '已核对燃气表',
        instruction: '现场已拍照',
        checked: true,
        verifiedNote: '位于北墙角落',
      },
    ],
  });

  const res = evaluateProposalRules(doc, prop, { ruleIds: ['SITE-BLUE'] });
  const cats = new Set(res.siteChecklist.map((c) => c.category));
  assert.ok(cats.has('electrical_box'));
  assert.ok(cats.has('gas_pipe'));
  assert.ok(cats.has('ac_hole'));
  assert.ok(cats.has('floor_drain'));
  assert.ok(cats.has('water_valve'));
  assert.ok(cats.has('beam_check'));
  assert.ok(cats.has('elevation_check'));
  assert.equal(res.siteChecklist.find((c) => c.id === 'site_gas_pipe')?.checked, true, 'Existing checked status must be preserved');
  assert.ok(res.issues.every((i) => i.severity === 'blue'), 'All SITE-BLUE issues must be blue');

  // Verify blue checklist items never pollute 3D clash bounding boxes
  const audit3d = detectSpatialIssues3D(doc, prop, { mode: 'proposal' });
  assert.ok(audit3d.blueCount >= 7, '3D unified audit must expose blue checklist count');
  assert.equal(audit3d.clashes.filter((c) => c.triColorSeverity === 'blue').length, 0, 'Blue checklist items must never become 3D clash boxes');

  // Verify pluggable registry supports custom rule registration & unregistration
  const customReg = createDefaultRuleRegistry();
  assert.equal(customReg.list().length, 13, 'Default registry must register all 13 rule handlers across 11 rule groups');
  const tinyReg = new BimRuleRegistry().register({
    id: 'custom_smoke',
    ruleCode: 'CUSTOM-01',
    name: '自定义插件测试规则',
    run: () => [],
  });
  assert.equal(tinyReg.evaluate(doc, prop).issues.length, 0);
  assert.equal(tinyReg.unregister('custom_smoke'), true);
});

// ============================================================================
// 6. Adversarial & Regression Edge Cases (Review Pass Hardening)
// ============================================================================
test('6.1 Stale post_rooms syncs live base.rooms elevation/provenance & STEP-01 catches demolished-wall slab step', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'WM', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      { id: 'D_SYNC', wall_id: 'WM', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
    rooms: [
      { id: 'R_L', original_label: '客厅', polygon: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]], elevation_mm: 0, elevation_source: 'verified', adjacent_room_ids: ['R_B'] },
      { id: 'R_B', original_label: '阳台', polygon: [[4000, 0], [8000, 0], [8000, 4000], [4000, 4000]], elevation_mm: -40, elevation_source: 'verified', adjacent_room_ids: ['R_L'] },
    ],
  });

  // Stale cached post_rooms still carries old estimated -30mm
  const staleProp = makeEmptyProposal({
    post_rooms: [
      { id: 'pr_1', label: '客厅', function_kind: 'living', polygon: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]], area_m2: 16, elevation_mm: 0, elevation_source: 'verified', base_room_ids: ['R_L'], is_wet_zone: false, source: 'reconstructed' },
      { id: 'pr_2', label: '阳台', function_kind: 'balcony', polygon: [[4000, 0], [8000, 0], [8000, 4000], [4000, 4000]], area_m2: 16, elevation_mm: -30, elevation_source: 'estimated', base_room_ids: ['R_B'], is_wet_zone: true, source: 'reconstructed' },
    ],
  });
  const syncRes = evaluateProposalRules(doc, staleProp, { ruleIds: ['STEP-01'] });
  const jam = syncRes.issues.find((i) => i.id === 'step01_door_jam_D_SYNC');
  assert.ok(jam, 'Must detect door jam even with stale cached post_rooms');
  assert.equal(jam.severity, 'red', 'Live verified base.rooms elevation must override stale estimated post_rooms');
  assert.ok(jam.title.includes('+40mm'), `Expected live +40mm delta, got: ${jam.title}`);

  // Partition wall WM demolished -> post_rooms merges into 1 room, but wardrobe spanning x=4000 still crosses slab drop!
  const demolishedStepProp = makeEmptyProposal({
    demolished_walls: [{ wall_id: 'WM', segment: [[4000, 0], [4000, 4000]] }],
    furniture_blocks: [
      { block_name: 'WARDROBE_1800', room_id: 'R_L', insert_point: [4000, 600], rotation_deg: 0, width: 1200, depth: 600 },
    ],
  });
  const stepSpanRes = evaluateProposalRules(doc, demolishedStepProp, { ruleIds: ['STEP-01'] });
  assert.ok(
    stepSpanRes.issues.some((i) => i.id === 'step01_cab_span_0' && i.severity === 'red'),
    'Cabinet spanning demolished partition between 0mm and -40mm rooms must still trigger STEP-01 RED'
  );
});

test('6.2 DOOR-02 & 3D Clash detect room-interior dropped ceiling; MEP-01 downgrades estimated sewage_stack', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'WM', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      { id: 'D_INSET', wall_id: 'WM', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
    mep_nodes: [
      { id: 'SEW_EST', type: 'sewage_stack', center: [500, 500], radius: 110, movable: false, source: 'estimated' },
    ],
  });

  // Ceiling zone sits strictly inside left room [120..3940], stopping at wall inner face (not covering centerline x=4000)
  const insetCeilProp = makeEmptyProposal({
    ceiling_plan: {
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
      zones: [
        { id: 'cz_left', room_id: 'R_L', room_label: '过道低吊顶', kind: 'flat_main', polygon: [[120, 120], [3940, 120], [3940, 3880], [120, 3880]], drop_mm: 700, finish_elevation_mm: 2050, material_label: '石膏板低顶' },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [],
      circuits: [],
    },
    furniture_blocks: [
      { block_name: 'TOILET_STD', room_id: 'R1', insert_point: [2600, 500], rotation_deg: 0, width: 400, depth: 680 },
    ],
  });

  const doorRes = evaluateProposalRules(doc, insetCeilProp, { ruleIds: ['DOOR-02'] });
  assert.ok(doorRes.issues.some((i) => i.id.startsWith('door02_top_ceil_D_INSET_')), 'DOOR-02 must detect room-side dropped ceiling colliding with door top');

  const clashes3d = detectSpatialClashes3D(doc, insetCeilProp, { mode: 'proposal' });
  const opCeilClashes = clashes3d.filter((c) => c.id.includes('D_INSET'));
  assert.equal(opCeilClashes.length, 1, '3D clash detector must detect room-side dropped ceiling once without duplicate boxes');

  const mep01Res = evaluateProposalRules(doc, insetCeilProp, { ruleIds: ['MEP-01'] });
  assert.equal(mep01Res.issues[0]?.severity, 'yellow', 'Estimated sewage_stack >1800mm must downgrade from red to yellow');
  assert.equal(mep01Res.issues[0]?.provenanceDriver, 'estimated');
  assert.ok(mep01Res.issues[0]?.verifyAction, 'Downgraded MEP-01 yellow card must include verifyAction');
});

test('6.3 constructionSync partial-wall fingerprint & surviving opening clash + L-kitchen + oblique 30° wall + entry dist-box avoidance', () => {
  const doc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [8000, 0], end: [8000, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [8000, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'WM', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      { id: 'D_ENTRY', wall_id: 'W1', type: 'entry_door', offset_from_start: 1500, width: 1000, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
      { id: 'D_SURV', wall_id: 'WM', type: 'door', offset_from_start: 1600, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
    ],
  });

  // Partial demolition fingerprint sensitivity
  const pA = makeEmptyProposal({ demolished_walls: [{ wall_id: 'WM', segment: [[4000, 0], [4000, 1200]] }] });
  const pB = makeEmptyProposal({ demolished_walls: [{ wall_id: 'WM', segment: [[4000, 0], [4000, 2600]] }] });
  assert.notEqual(
    computeUpstreamFingerprint(doc.meta, doc.base_structure, pA),
    computeUpstreamFingerprint(doc.meta, doc.base_structure, pB),
    'Partial demolition segment edit must invalidate upstream architecture fingerprint'
  );

  // Cross-discipline clash catches MEP point inside surviving opening on partially demolished wall
  const cross = evaluateCrossDisciplineClashes(doc.base_structure, {
    ...pA,
    mep_points: [{ id: 'el_bad', system: 'electrical', kind: 'socket_5hole', position: [4000, 2000], elevation_mm: 500, label: '门内错位插', source: 'manual' }],
  });
  assert.ok(cross.some((c) => c.id === 'clash_mep_op_el_bad'), 'Cross-discipline audit must catch socket inside surviving opening on partially demolished wall');

  // L-shaped kitchen produces zero false-positive ERG-04 / CLR-05 collisions
  const lKitchen = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'KITCHEN_COUNTER_2400', room_id: 'R1', insert_point: [1320, 420], rotation_deg: 0, width: 2400, depth: 600 },
      { block_name: 'KITCHEN_COUNTER_1600', room_id: 'R1', insert_point: [420, 1520], rotation_deg: 270, width: 1600, depth: 600 },
    ],
  });
  const lRes = evaluateProposalRules(doc, lKitchen, { ruleIds: ['ERG-04', 'CLR-05'] });
  assert.equal(lRes.issues.length, 0, `Standard L-shaped kitchen should not false-alarm, got: ${lRes.issues.map((i) => i.title).join(', ')}`);

  // Entry shoe cabinet on hinge side must NOT cause mepAutoGenerator to place dist_box_weak inside it
  const entryProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'SHOE_CABINET_1600', room_id: 'R1', insert_point: [850, 310], rotation_deg: 0, width: 1200, depth: 380 },
    ],
  });
  const entryMep = generateMepPointsForProposal(doc.base_structure, entryProp);
  const entryEval = evaluateProposalRules(doc, { ...entryProp, mep_points: entryMep.points }, { ruleIds: ['MEP-04'] });
  assert.equal(
    entryEval.issues.filter((i) => i.id.startsWith('mep04_distbox_blocked_')).length,
    0,
    'mepAutoGenerator must route entry distribution boxes clear of entryway shoe cabinet'
  );

  // enforceAndSolveProposal strips load-bearing new_openings
  const solved = enforceAndSolveProposal(
    doc.base_structure,
    makeEmptyProposal({
      new_openings: [
        { id: 'NO_LB', wall_id: 'W2', type: 'door', offset_from_start: 1000, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      ],
    })
  );
  assert.equal(solved.new_openings.length, 0, 'Auto-solver must strip load-bearing new_openings');

  // Oblique 30° wall partial demolition SSOT
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = Math.sin(Math.PI / 6);
  const wStart: [number, number] = [1000, 1000];
  const wEnd: [number, number] = [1000 + 4000 * cos30, 1000 + 4000 * sin30];
  const oblDoc = makeBaseBoxDoc({
    walls: [{ id: 'W_OBL', start: wStart, end: wEnd, thickness: 120, is_load_bearing: false, demolishable: true }],
    openings: [{ id: 'D_OBL', wall_id: 'W_OBL', type: 'door', offset_from_start: 2800, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' }],
  });
  const oblProp = makeEmptyProposal({
    demolished_walls: [
      { wall_id: 'W_OBL', segment: [[1000 + 1000 * cos30, 1000 + 1000 * sin30], [1000 + 2500 * cos30, 1000 + 2500 * sin30]] },
    ],
  });
  const oblActive = getActiveWallSegments(oblDoc.base_structure, oblProp);
  const oblDemo = getDemolishedWallSegments(oblDoc.base_structure, oblProp);
  assert.equal(oblActive.length, 2, 'Oblique 30° wall partial demolition must yield 2 surviving spans');
  assert.equal(Math.round(oblDemo[0].lengthMm), 1500, 'Oblique 30° wall demolished length must be 1500mm');
  assert.equal(getActiveOpenings(oblDoc.base_structure, oblProp).length, 1, 'Opening on surviving oblique span must remain active');
});

// ============================================================================
// 7. Milestone 1 (P0-1 + P0-2): Finish Offset Deduction, UnifiedAuditEngine & Hardened Yellow Waivers
// ============================================================================
test('7.1 Room-level finish_offset deduction catches kitchen tile (35mm) squeezing fridge side gap & galley walkway', () => {
  const rawDoc = makeBaseBoxDoc({
    walls: [
      { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [4000, 0], end: [4000, 2000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [4000, 2000], end: [0, 2000], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 2000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
    ],
    rooms: [
      {
        id: 'R_KIT',
        original_label: '厨房',
        polygon: [[0, 0], [4000, 0], [4000, 2000], [0, 2000]],
        elevation_mm: 0,
        elevation_source: 'verified',
        adjacent_room_ids: [],
      },
    ],
  });

  // Normalize to Schema v2 -> kitchen automatically gets wall_mm = 35mm
  const v2Doc = normalizeBimDocument(rawDoc);
  assert.equal(v2Doc.base_structure.rooms[0].finish_offset?.wall_mm, 35);

  // W4 inner face is x=120. Place FRIDGE_900 (width 900) centered at x=635 -> left edge x=185 -> raw gap 65mm (>50mm),
  // but subtracting 35mm kitchen wall tile leaves ONLY 30mm (<50mm required sideMm)!
  // Also place KITCHEN_COUNTER_1600 (depth 600) facing W3 (inner face y=1880) centered at y=660 -> front edge y=960 ->
  // raw walkway 920mm (>900mm), but subtracting 35mm opposite wall tile leaves ONLY 885mm (<900mm)!
  const kitchenProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'FRIDGE_900', room_id: 'R_KIT', insert_point: [635, 500], rotation_deg: 0, width: 900, depth: 700 },
      { block_name: 'KITCHEN_COUNTER_1600', room_id: 'R_KIT', insert_point: [2400, 660], rotation_deg: 0, width: 1600, depth: 600 },
    ],
  });

  // With finish_offset active -> BOTH fridge side gap and kitchen walkway MUST be flagged
  const finishedAudit = runUnifiedAudit(v2Doc, kitchenProp);
  const fridgeSideIssue = finishedAudit.issues.find((i) => i.id === 'clr05_0_side');
  assert.ok(fridgeSideIssue, 'Kitchen 35mm tile finish must trigger fridge side ventilation warning');
  assert.ok(fridgeSideIssue.detail.includes('35mm'), 'Detail must disclose 35mm finish offset deduction');
  assert.equal(fridgeSideIssue.dimensionLine?.actualMm, 30, 'Finished side clearance must be 65 - 35 = 30mm');

  const walkwayIssue = finishedAudit.issues.find((i) => i.id === 'erg04_walkway_1');
  assert.ok(walkwayIssue, 'Kitchen 35mm tile finish must drop 920mm raw walkway to 885mm (<900mm)');
  assert.equal(walkwayIssue.dimensionLine?.actualMm, 885, 'Finished walkway must be 920 - 35 = 885mm');

  // Turning off finish_offset or setting room wall_mm = 0 clears both marginal issues
  const rawOnlyAudit = runUnifiedAudit(v2Doc, kitchenProp, { applyFinishOffset: false });
  assert.equal(rawOnlyAudit.issues.filter((i) => i.id === 'clr05_0_side').length, 0, 'Raw 65mm gap passes without finish deduction');
  assert.equal(rawOnlyAudit.issues.filter((i) => i.id === 'erg04_walkway_1').length, 0, 'Raw 920mm walkway passes without finish deduction');
});

test('7.2 UnifiedAuditEngine converges 2D, 3D & Cross-Discipline into one cached SSOT result', () => {
  const doc = normalizeBimDocument(
    makeBaseBoxDoc({
      openings: [
        { id: 'WIN_U', wall_id: 'W1', type: 'window', offset_from_start: 1500, width: 1500, height: 1500, sill_height_ld: 900, swing_dir: null, source: 'verified' },
        { id: 'DOOR_U', wall_id: 'W2', type: 'door', offset_from_start: 1500, width: 900, height: 2100, sill_height_ld: 0, swing_dir: 'left_in', source: 'verified' },
      ],
    })
  );
  const prop = makeEmptyProposal({
    furniture_blocks: [
      // Tall wardrobe blocking WIN_U -> SPATIAL3D:cab_win:*
      { id: 'ward_main', block_name: 'WARDROBE_1800', room_id: 'R1', insert_point: [2200, 440], rotation_deg: 0, width: 1800, depth: 600 },
    ],
    mep_points: [
      // Socket dropped inside DOOR_U on W2 -> CROSS:mep_op:*
      { id: 'el_door_bad', system: 'electrical', kind: 'socket_5hole', position: [8000, 1900], elevation_mm: 500, label: '门内错位插', source: 'manual' },
    ],
  });

  const cachedA = getCachedUnifiedAudit(doc, prop);
  const cachedB = getCachedUnifiedAudit(doc, prop);
  assert.strictEqual(cachedA, cachedB, 'WeakMap cache must return identical reference for same (doc, proposal)');

  // Both SPATIAL-3D and CROSS-01 are unified inside issues
  assert.ok(cachedA.issues.some((i) => i.id === 'SPATIAL3D:cab_win:ward_main:WIN_U'), 'Unified engine must emit deterministic SPATIAL3D ID');
  assert.ok(cachedA.issues.some((i) => i.id === 'CROSS:mep_op:el_door_bad:DOOR_U'), 'Unified engine must emit deterministic CROSS ID');
  assert.equal(cachedA.clashCountBySheet.mep, 1, 'Sheet badge count must reflect CROSS-01 MEP clash');

  // 2D compliance facade and 3D spatial facade share exact counts & issue IDs
  const audit3d = detectSpatialIssues3D(doc, prop, { mode: 'proposal' });
  const comp2d = evaluateProposalCompliance(doc.base_structure, prop, doc.meta, cachedA);
  assert.equal(audit3d.redCount, cachedA.redCount);
  assert.equal(audit3d.yellowCount, cachedA.yellowCount);
  assert.equal(audit3d.blueCount, cachedA.blueCount);
  assert.equal(comp2d.redCount, cachedA.redCount);
  assert.equal(comp2d.yellowCount, cachedA.yellowCount);
  assert.deepEqual(
    audit3d.issues.map((i) => i.id),
    cachedA.issues.map((i) => i.id),
    '2D and 3D must share the exact same BimIssue IDs'
  );
});

test('7.3 Hardened yellow waiver auto-invalidates on numeric worsening AND on red escalation', () => {
  // Part A: Metric worsening auto-invalidation (bedside clearance 440mm -> waived -> moved to 410mm -> auto-invalidated!)
  const baseDoc = makeBaseBoxDoc();
  // W4 inner face x=120. Bed width 1800 centered at x=1460 -> left edge 560 -> gap = 440mm (yellow: 380 <= 440 < 500)
  const prop440 = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'BED_1800x2000', room_id: 'R1', insert_point: [1460, 1400], rotation_deg: 0, width: 1800, depth: 2000 },
    ],
  });
  const docA: BimDocument = { ...baseDoc, design_proposals: [prop440] };
  const auditBefore = runUnifiedAudit(docA, prop440);
  const bedYellow = auditBefore.issues.find((i) => i.id === 'erg04_bed_0_左侧床边');
  assert.ok(bedYellow && bedYellow.severity === 'yellow', '440mm bedside gap must produce yellow warning');
  assert.equal(bedYellow.metricSnapshot?.actual_mm, 440);

  // Waive this yellow warning
  const docWaived = applyYellowIssueWaiver(docA, 'P1', bedYellow, '业主接受单侧紧凑过道');
  const waivedProp = docWaived.design_proposals[0];
  assert.equal(waivedProp.waived_issue_ids?.[bedYellow.id]?.severity, 'yellow');
  assert.equal(waivedProp.waived_issue_ids?.[bedYellow.id]?.metric_snapshot?.actual_mm, 440);

  const auditWaived = runUnifiedAudit(docWaived, waivedProp);
  const bedAfterWaive = auditWaived.issues.find((i) => i.id === bedYellow.id)!;
  assert.equal(bedAfterWaive.waived, true, 'Matching yellow issue must be validly waived');
  assert.equal(auditWaived.yellowWaivedCount, 1);
  assert.equal(auditWaived.yellowCount, auditBefore.yellowCount - 1);

  // Edit worsens the clearance from 440mm -> 410mm (still yellow, but worse by 30mm)
  const worsenedProp: DesignProposal = {
    ...waivedProp,
    furniture_blocks: [
      { ...waivedProp.furniture_blocks[0], insert_point: [1430, 1400] },
    ],
  };
  const auditWorsened = runUnifiedAudit({ ...docWaived, design_proposals: [worsenedProp] }, worsenedProp);
  const bedWorsened = auditWorsened.issues.find((i) => i.id === bedYellow.id)!;
  assert.equal(bedWorsened.severity, 'yellow');
  assert.equal(bedWorsened.waived, false, 'Waiver MUST auto-invalidate when clearance worsens from 440mm to 410mm');
  assert.equal(bedWorsened.waiverInvalidatedReason, 'metric_worsened');
  assert.ok(auditWorsened.invalidatedWaiverIds.includes(bedYellow.id));

  // Unwaive reducer cleans record cleanly
  const docUnwaived = removeYellowIssueWaiver(docWaived, 'P1', bedYellow.id);
  assert.equal(docUnwaived.design_proposals[0].waived_issue_ids, undefined);

  // Part B: Red escalation auto-invalidation (estimated beam clash -> yellow -> waived -> verified beam -> red -> auto-invalidated!)
  const beamEstDoc = makeBaseBoxDoc({
    meta: { slab_height_mm: 2800, slab_height_source: 'estimated', floor_buildup_mm: 50, floor_buildup_source: 'verified' },
    beams: [{ id: 'B_W', start: [2000, 400], end: [5000, 400], width_lk: 300, height_lg: 600, source: 'estimated' }],
  });
  const wardProp = makeEmptyProposal({
    furniture_blocks: [
      { block_name: 'WARDROBE_2400', room_id: 'R1', insert_point: [3500, 500], rotation_deg: 0, width: 2400, depth: 600 },
    ],
  });
  const beamDocWithProp: BimDocument = { ...beamEstDoc, design_proposals: [wardProp] };
  const beamYellow = runUnifiedAudit(beamDocWithProp, wardProp).issues.find((i) => i.id === 'beam02_cab_B_W_0')!;
  assert.equal(beamYellow.severity, 'yellow');

  const docBeamWaived = applyYellowIssueWaiver(beamDocWithProp, 'P1', beamYellow, '暂按估算梁高继续排布');
  const auditBeamWaived = runUnifiedAudit(docBeamWaived, docBeamWaived.design_proposals[0]);
  assert.equal(auditBeamWaived.issues.find((i) => i.id === 'beam02_cab_B_W_0')?.waived, true);

  // Now user verifies actual beam is indeed 600mm -> escalates to RED -> waiver MUST auto-invalidate!
  const docBeamVerified: BimDocument = {
    ...docBeamWaived,
    meta: { ...docBeamWaived.meta, slab_height_source: 'verified' },
    base_structure: {
      ...docBeamWaived.base_structure,
      beams: [{ ...docBeamWaived.base_structure.beams[0], source: 'verified' }],
    },
  };
  const auditEscalated = runUnifiedAudit(docBeamVerified, docBeamVerified.design_proposals[0]);
  const escalatedIssue = auditEscalated.issues.find((i) => i.id === 'beam02_cab_B_W_0')!;
  assert.equal(escalatedIssue.severity, 'red');
  assert.equal(escalatedIssue.waived, false, 'Waiver MUST auto-invalidate when yellow issue escalates to red');
  assert.equal(escalatedIssue.waiverInvalidatedReason, 'escalated_to_red');
  assert.ok(auditEscalated.invalidatedWaiverIds.includes('beam02_cab_B_W_0'));

  // Direct waiving of a red issue must be rejected as no-op
  const rejected = applyYellowIssueWaiver(docBeamVerified, 'P1', escalatedIssue, '强行豁免红灯');
  assert.strictEqual(rejected, docBeamVerified, 'applyYellowIssueWaiver must refuse red issues');
});

console.log(`\nALL BIM RULE & SSOT TESTS PASSED (${passedTests}/${passedTests})\n`);
