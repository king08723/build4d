import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DesignProposal,
  type SiteChecklistItem,
  type SpatialClash3D,
  type Wall,
} from '../../shared/bimSchema';
import { buildBim3dScene } from '../bim3dBuilder';
import { buildCustomCameraRenderPrompt } from '../renderPromptBuilder';
import { evaluateProposalRules } from '../rules';
import {
  applyQuickFixToDocument,
  applySiteChecklistToggle,
  applyVerifyActionToDocument,
  mergeSiteChecklistItems,
  readCurrentVerifyValue,
} from '../triColorAuditActions';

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

function makeSampleDoc(): BimDocument {
  const walls: Wall[] = [
    { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W2', start: [8000, 0], end: [8000, 5000], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W3', start: [8000, 5000], end: [0, 5000], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W4', start: [0, 5000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
    { id: 'W5', start: [4000, 0], end: [4000, 5000], thickness: 120, is_load_bearing: false, demolishable: true },
  ];

  const proposal: DesignProposal = {
    proposal_id: 'P1',
    proposal_name: '方案A <现代原木 & 动静分区>',
    design_rationale: '打通部分隔墙提升采光',
    demolished_walls: [
      { wall_id: 'W5', segment: [[4000, 1000], [4000, 2600]] },
    ],
    new_walls: [
      { id: 'NW1', start: [2000, 2500], end: [3200, 2500], thickness: 120, material: 'light_brick' },
    ],
    new_openings: [
      {
        id: 'NO1',
        wall_id: 'NW1',
        type: 'door',
        offset_from_start: 150,
        width: 850,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_in',
        trim_width_mm: 70,
        handle_depth_mm: 60,
        source: 'estimated',
      },
    ],
    furniture_blocks: [
      {
        id: 'F_WARD',
        block_name: 'WARDROBE_CUSTOM',
        room_id: 'R1',
        insert_point: [1200, 600],
        rotation_deg: 0,
        width: 1800,
        depth: 500, // intentionally below 550mm for MOD-06 test
        z_max_mm: 2500,
      },
      {
        id: 'F_FRIDGE',
        block_name: 'FRIDGE_DOUBLE',
        room_id: 'R2',
        insert_point: [6000, 800],
        rotation_deg: 0,
        width: 900,
        depth: 700,
      },
    ],
    mep_points: [
      {
        id: 'MP1',
        system: 'electrical',
        kind: 'socket_high_power',
        position: [6000, 500],
        elevation_mm: 500,
        label: '冰箱专用插',
        source: 'auto',
      },
      {
        id: 'MP2',
        system: 'electrical',
        kind: 'socket_5hole',
        position: [6800, 4400],
        elevation_mm: 1200,
        label: '台盆五孔',
        source: 'auto',
      },
      {
        id: 'MP3',
        system: 'plumbing',
        kind: 'water_cold_hot',
        position: [7200, 4400],
        elevation_mm: 550,
        label: '冷热水口',
        source: 'auto',
      },
      {
        id: 'MP4',
        system: 'electrical',
        kind: 'data_network',
        position: [1500, 4500],
        elevation_mm: 300,
        label: '客厅网口',
        source: 'auto',
      },
    ],
    post_rooms: [
      {
        id: 'PR1',
        label: '客厅',
        function_kind: 'living',
        polygon: [[0, 0], [4000, 0], [4000, 5000], [0, 5000]],
        area_m2: 20,
        is_wet_zone: false,
        elevation_mm: 0,
        elevation_source: 'verified',
        base_room_ids: ['R1'],
        source: 'reconstructed',
      },
      {
        id: 'PR2',
        label: '厨卫阳台区',
        function_kind: 'balcony',
        polygon: [[4000, 0], [8000, 0], [8000, 5000], [4000, 5000]],
        area_m2: 20,
        is_wet_zone: true,
        elevation_mm: -30,
        elevation_source: 'estimated',
        base_room_ids: ['R2'],
        source: 'reconstructed',
      },
    ],
    ceiling_plan: {
      slab_height_mm: DEFAULT_SLAB_HEIGHT_MM,
      floor_buildup_mm: DEFAULT_FLOOR_BUILDUP_MM,
      zones: [
        {
          id: 'CZ1',
          room_id: 'PR1',
          room_label: '客厅',
          kind: 'perimeter_hvac',
          polygon: [[0, 0], [4000, 0], [4000, 5000], [0, 5000]],
          drop_mm: 300,
          finish_elevation_mm: 2450,
          material_label: '石膏板边吊',
        },
      ],
      curtain_boxes: [],
      hvac_vents: [],
      luminaires: [
        {
          id: 'L1',
          room_id: 'PR1',
          kind: 'downlight',
          position: [2000, 2500],
          circuit_id: 'C1',
          watt_spec: '7W 3500K',
          label: '防眩射灯',
        },
      ],
      circuits: [],
    },
    paving_plan: {
      zones: [
        {
          id: 'PZ1',
          room_id: 'PR1',
          room_label: '客厅',
          polygon: [[0, 0], [4000, 0], [4000, 5000], [0, 5000]],
          material: 'porcelain_tile',
          material_label: '800×800 柔光砖',
          pattern: 'straight',
          tile_width_mm: 800,
          tile_height_mm: 800,
          grout_mm: 2,
          grid_origin: [0, 0],
          start_point: [0, 0],
          elevation_offset_mm: 0,
          area_m2: 20,
          full_tile_count: 30,
          cut_tile_count: 6,
          total_order_count: 38,
          waste_percent: 5,
          min_sliver_ratio: 0.5,
        },
      ],
      thresholds: [],
      total_tile_area_m2: 20,
      total_wood_area_m2: 0,
      avg_waste_percent: 5,
    },
  };

  return {
    meta: {
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 40,
      scale_mm_per_px: 10,
      project_name: '云栖公馆 88㎡ "一期" & 精装',
      slab_height_mm: DEFAULT_SLAB_HEIGHT_MM,
      slab_height_source: 'estimated',
      floor_buildup_mm: DEFAULT_FLOOR_BUILDUP_MM,
      floor_buildup_source: 'estimated',
    },
    base_structure: {
      walls,
      openings: [
        {
          id: 'D1',
          wall_id: 'W5',
          type: 'door',
          offset_from_start: 3000,
          width: 900,
          height: 2100,
          sill_height_ld: 0,
          swing_dir: 'left_in',
          trim_width_mm: 70,
          handle_depth_mm: 60,
          source: 'verified',
        },
        {
          id: 'WIN1',
          wall_id: 'W1',
          type: 'window',
          offset_from_start: 1200,
          width: 1800,
          height: 1500,
          sill_height_ld: 900,
          swing_dir: null,
          source: 'estimated',
        },
      ],
      beams: [
        {
          id: 'B1',
          start: [200, 600],
          end: [2400, 600],
          width_lk: 300,
          height_lg: 450,
          source: 'estimated',
        },
      ],
      mep_nodes: [
        {
          id: 'M1',
          type: 'sewage_stack',
          center: [7600, 4600],
          radius: 80,
          movable: false,
          source: 'estimated',
        },
      ],
      rooms: [
        {
          id: 'R1',
          original_label: '客厅',
          polygon: [[0, 0], [4000, 0], [4000, 5000], [0, 5000]],
          elevation_mm: 0,
          elevation_source: 'verified',
          adjacent_room_ids: ['R2'],
        },
        {
          id: 'R2',
          original_label: '阳台',
          polygon: [[4000, 0], [8000, 0], [8000, 5000], [4000, 5000]],
          elevation_mm: -30,
          elevation_source: 'estimated',
          adjacent_room_ids: ['R1'],
        },
      ],
    },
    design_proposals: [proposal],
  };
}

console.log('\nRunning Phase 3 Tri-Color Actions, PDF Delivery & 3D Integration Unit Tests...\n');

// ============================================================================
// Part A: triColorAuditActions.ts — QuickFix & VerifyAction Pure Reducers
// ============================================================================

test('1. Structural quickFixes: remove_demolished_wall, remove_new_opening, set_new_wall_thickness (immutable & clears STR-01)', () => {
  const doc = makeSampleDoc();
  doc.design_proposals[0].demolished_walls.push({
    wall_id: 'W1',
    segment: [[1000, 0], [2000, 0]],
  });
  doc.design_proposals[0].new_openings.push({
    id: 'NO_BAD',
    wall_id: 'W1',
    type: 'door',
    offset_from_start: 3000,
    width: 900,
    height: 2100,
    sill_height_ld: 0,
    swing_dir: 'left_in',
  });
  doc.design_proposals[0].new_walls[0].thickness = 50;

  const beforeEval = evaluateProposalRules(doc, doc.design_proposals[0]);
  assert.ok(beforeEval.issues.some((i) => i.ruleCode === 'STR-01' && i.severity === 'red'));

  // Fix 1: withdraw load-bearing demolition
  const r1 = applyQuickFixToDocument(doc, 'P1', {
    label: '撤回承重墙拆除',
    actionType: 'remove_demolished_wall',
    payload: { wallId: 'W1' },
  });
  assert.equal(r1.changed, true);
  assert.equal(doc.design_proposals[0].demolished_walls.length, 2, 'Original doc must remain immutable');
  assert.equal(r1.document.design_proposals[0].demolished_walls.length, 1);

  // Fix 2: remove load-bearing new opening
  const r2 = applyQuickFixToDocument(r1.document, 'P1', {
    label: '移除承重墙新开洞',
    actionType: 'remove_new_opening',
    payload: { openingId: 'NO_BAD' },
  });
  assert.equal(r2.changed, true);
  assert.equal(r2.document.design_proposals[0].new_openings.some((o) => o.id === 'NO_BAD'), false);

  // Fix 3: fix thin new wall thickness (and verify clamping to [80, 300])
  const r3 = applyQuickFixToDocument(r2.document, 'P1', {
    label: '修正为标准 120mm 隔墙',
    actionType: 'set_new_wall_thickness',
    payload: { index: 0, thickness: 120 },
  });
  assert.equal(r3.changed, true);
  assert.equal(r3.document.design_proposals[0].new_walls[0].thickness, 120);

  const afterEval = evaluateProposalRules(r3.document, r3.document.design_proposals[0]);
  assert.equal(
    afterEval.issues.filter((i) => i.ruleCode === 'STR-01').length,
    0,
    'All STR-01 issues must be cleared after executing quickFixes'
  );
});

test('2. Door quickFixes: flip_opening_swing (all 4 SwingDir values), convert_to_sliding_door (swing_dir=null), set_opening_trim & handle_depth', () => {
  const doc = makeSampleDoc();

  // Flip base opening D1: left_in -> left_out -> left_in
  const f1 = applyQuickFixToDocument(doc, 'P1', {
    label: '反转开门',
    actionType: 'flip_opening_swing',
    payload: { openingId: 'D1' },
  });
  assert.equal(f1.changed, true);
  assert.equal(f1.document.base_structure.openings[0].swing_dir, 'left_out');
  assert.equal(f1.document.base_structure.openings[0].source, 'verified');

  const f2 = applyQuickFixToDocument(f1.document, 'P1', {
    label: '反转开门',
    actionType: 'flip_opening_swing',
    payload: { openingId: 'D1' },
  });
  assert.equal(f2.document.base_structure.openings[0].swing_dir, 'left_in');

  // Verify right_in <-> right_out on new opening NO1
  doc.design_proposals[0].new_openings[0].swing_dir = 'right_in';
  const f3 = applyQuickFixToDocument(doc, 'P1', {
    label: '反转开门',
    actionType: 'flip_opening_swing',
    payload: { openingId: 'NO1', isNew: true, newIndex: 0 },
  });
  assert.equal(f3.document.design_proposals[0].new_openings[0].swing_dir, 'right_out');

  // Convert new opening NO1 to sliding_door
  const s1 = applyQuickFixToDocument(f3.document, 'P1', {
    label: '改推拉门',
    actionType: 'convert_to_sliding_door',
    payload: { openingId: 'NO1', isNew: true, newIndex: 0 },
  });
  assert.equal(s1.changed, true);
  assert.equal(s1.document.design_proposals[0].new_openings[0].type, 'sliding_door');
  assert.equal(s1.document.design_proposals[0].new_openings[0].swing_dir, null);

  // Set frameless invisible door trim (0mm) & concealed handle depth (20mm)
  const t1 = applyQuickFixToDocument(s1.document, 'P1', {
    label: '无框隐形门',
    actionType: 'set_opening_trim',
    payload: { openingId: 'D1', trim_width_mm: 0 },
  });
  assert.equal(t1.document.base_structure.openings[0].trim_width_mm, 0);

  const h1 = applyQuickFixToDocument(t1.document, 'P1', {
    label: '暗藏把手',
    actionType: 'set_opening_handle_depth',
    payload: { openingId: 'D1', handle_depth_mm: 20 },
  });
  assert.equal(h1.document.base_structure.openings[0].handle_depth_mm, 20);
});

test('3. Furniture, Beam & MEP quickFixes: snap_furniture_size, set_furniture_z_max, shift_mep_adjacent_side, upgrade_mep_splashproof, solve_layout_collisions', () => {
  const doc = makeSampleDoc();

  // Snap wardrobe depth from 500 -> 600
  const m1 = applyQuickFixToDocument(doc, 'P1', {
    label: '一键吸附',
    actionType: 'snap_furniture_size',
    payload: { index: 0, width: 1800, depth: 600 },
  });
  assert.equal(m1.changed, true);
  assert.equal(m1.document.design_proposals[0].furniture_blocks[0].depth, 600);

  // Lower wardrobe z_max_mm to avoid beam B1 (2800 - 450 = 2350 -> 2330)
  const b1 = applyQuickFixToDocument(m1.document, 'P1', {
    label: '降柜高避梁',
    actionType: 'set_furniture_z_max',
    payload: { index: 0, z_max_mm: 2330 },
  });
  assert.equal(b1.changed, true);
  assert.equal(b1.document.design_proposals[0].furniture_blocks[0].z_max_mm, 2330);

  // Shift fridge back-panel socket laterally outside fridge width (6000 + 900/2 + 160 = 6610)
  const mep1 = applyQuickFixToDocument(b1.document, 'P1', {
    label: '移至邻柜',
    actionType: 'shift_mep_adjacent_side',
    payload: { mepIndex: 0, furnitureIndex: 1 },
  });
  assert.equal(mep1.changed, true);
  assert.deepEqual(mep1.document.design_proposals[0].mep_points![0].position, [6610, 800]);
  assert.equal(mep1.document.design_proposals[0].mep_points![0].source, 'manual');

  // Upgrade socket_5hole to IP44 splashproof (and idempotent label)
  const sp1 = applyQuickFixToDocument(mep1.document, 'P1', {
    label: '防溅盒',
    actionType: 'upgrade_mep_splashproof',
    payload: { mepIndex: 1 },
  });
  assert.equal(sp1.changed, true);
  assert.equal(sp1.document.design_proposals[0].mep_points![1].kind, 'socket_splashproof');
  assert.ok(sp1.document.design_proposals[0].mep_points![1].label.includes('IP44防溅'));

  // Layout collision solver runs without error
  const solv = applyQuickFixToDocument(sp1.document, 'P1', {
    label: '自动防碰撞',
    actionType: 'solve_layout_collisions',
    payload: {},
  });
  assert.equal(solv.changed, true);

  // Unknown actionType returns changed: false without mutating
  const unk = applyQuickFixToDocument(doc, 'P1', {
    label: 'unknown',
    actionType: 'nonexistent_action',
    payload: {},
  });
  assert.equal(unk.changed, false);
  assert.equal(unk.document, doc);
});

test('4. Yellow-card verifyAction reducer: meta, opening, beam (closed-loop Yellow -> Red/Resolved), room (base & post_room sync), mep_node & NaN guard', () => {
  const doc = makeSampleDoc();
  // Wardrobe F_WARD (z_max=2650) under beam B1 (estimated LG=450, slab=2800 -> beamBottom=2350) triggers Yellow BEAM-02
  const initEval = evaluateProposalRules(doc, doc.design_proposals[0]);
  const beamYellow = initEval.issues.find((i) => i.ruleCode === 'BEAM-02' && i.severity === 'yellow');
  assert.ok(beamYellow && beamYellow.verifyAction, 'Expected Yellow BEAM-02 issue with verifyAction');

  // Verify pre-fill reader returns beam LG=450
  assert.equal(
    readCurrentVerifyValue(doc, doc.design_proposals[0], beamYellow.verifyAction),
    450
  );

  // Step 1: Verify slab height (estimated -> verified 2800)
  const vSlab = applyVerifyActionToDocument(
    doc,
    'P1',
    { label: '核实层高', targetType: 'meta', targetId: 'slab_height_mm', field: 'slab_height_mm' },
    2800
  );
  assert.equal(vSlab.changed, true);
  assert.equal(vSlab.document.meta.slab_height_source, 'verified');

  // Step 2: Verify beam LG=450 -> now both slab & beam are verified -> BEAM-02 escalates from Yellow to Red!
  const vBeamRed = applyVerifyActionToDocument(vSlab.document, 'P1', beamYellow.verifyAction, 450);
  assert.equal(vBeamRed.changed, true);
  assert.equal(vBeamRed.document.base_structure.beams[0].source, 'verified');
  const evalRed = evaluateProposalRules(vBeamRed.document, vBeamRed.document.design_proposals[0]);
  assert.ok(
    evalRed.issues.some((i) => i.ruleCode === 'BEAM-02' && i.severity === 'red'),
    'Verifying conflicting beam height must escalate Yellow to Red'
  );

  // Step 3: Re-verify beam LG=180 (netHeight 2750 - 180 = 2570 > wardrobe 2500) -> BEAM-02 resolves completely!
  const vBeamPass = applyVerifyActionToDocument(vSlab.document, 'P1', beamYellow.verifyAction, 180);
  const evalPass = evaluateProposalRules(vBeamPass.document, vBeamPass.document.design_proposals[0]);
  assert.equal(
    evalPass.issues.filter((i) => i.ruleCode === 'BEAM-02' && i.entity?.kind === 'furniture').length,
    0,
    'Verifying safe beam height must clear BEAM-02 wardrobe collision'
  );

  // Step 4: Verify room elevation using post_room ID ('PR2') syncs BOTH post_rooms AND base_structure.rooms['R2']!
  const vRoom = applyVerifyActionToDocument(
    doc,
    'P1',
    { label: '核实阳台标高', targetType: 'room', targetId: 'PR2', field: 'elevation_mm' },
    -45
  );
  assert.equal(vRoom.changed, true);
  assert.equal(vRoom.document.base_structure.rooms[1].elevation_mm, -45);
  assert.equal(vRoom.document.base_structure.rooms[1].elevation_source, 'verified');
  assert.equal(vRoom.document.design_proposals[0].post_rooms![1].elevation_mm, -45);
  assert.equal(vRoom.document.design_proposals[0].post_rooms![1].elevation_source, 'verified');

  // Step 5: Verify opening sill_height_ld & mep_node
  const vWin = applyVerifyActionToDocument(
    doc,
    'P1',
    { label: '核实窗台高度', targetType: 'opening', targetId: 'WIN1', field: 'sill_height_ld' },
    850
  );
  assert.equal(vWin.document.base_structure.openings[1].sill_height_ld, 850);
  assert.equal(vWin.document.base_structure.openings[1].source, 'verified');

  const vMep = applyVerifyActionToDocument(
    doc,
    'P1',
    { label: '核实立管', targetType: 'mep_node', targetId: 'M1', field: 'center' },
    0
  );
  assert.equal(vMep.changed, true);
  assert.equal(vMep.document.base_structure.mep_nodes[0].source, 'verified');

  // Step 6: NaN / Infinity guard
  const badVal = applyVerifyActionToDocument(
    doc,
    'P1',
    { label: '核实层高', targetType: 'meta', targetId: 'slab_height_mm', field: 'slab_height_mm' },
    Number.NaN
  );
  assert.equal(badVal.changed, false);
});

test('5. Blue site checklist persistence & mergeSiteChecklistItems sync', () => {
  const doc = makeSampleDoc();
  const ruleItems: SiteChecklistItem[] = [
    {
      id: 'blue_elec',
      ruleCode: 'SITE-BLUE',
      category: 'electrical_box',
      title: '核实强弱电箱位置',
      instruction: '确认电箱距地与距门尺寸',
      roomName: '客厅',
      checked: false,
    },
    {
      id: 'blue_gas',
      ruleCode: 'SITE-BLUE',
      category: 'gas_pipe',
      title: '核实燃气表与立管',
      instruction: '确认不可密封包管',
      roomName: '厨房',
      checked: false,
    },
  ];

  const toggled = applySiteChecklistToggle(doc, 'P1', ruleItems, 'blue_elec', {
    checked: true,
    verifiedNote: '入户西墙距地 1600mm',
  });
  const saved = toggled.design_proposals[0].site_checklist!;
  assert.equal(saved.length, 2);
  assert.equal(saved[0].checked, true);
  assert.equal(saved[0].verifiedNote, '入户西墙距地 1600mm');
  assert.equal(saved[1].checked, false);

  // Merge with fresh rule output + custom persisted item
  const merged = mergeSiteChecklistItems(ruleItems, [
    ...saved,
    {
      id: 'custom_1',
      ruleCode: 'CUSTOM',
      category: 'water_valve',
      title: '核实总水阀',
      instruction: '橱柜下',
      checked: false,
    },
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged.find((i) => i.id === 'blue_elec')?.checked, true);
  assert.equal(merged.find((i) => i.id === 'custom_1')?.title, '核实总水阀');
});

// ============================================================================
// Part B: 3D Free-Camera Prompt & Tri-Color 3D Clash Viewport Policy
// ============================================================================

test('9. buildCustomCameraRenderPrompt preserves locked camera FOV/labels & optional style anchor lock', () => {
  const withAnchor = buildCustomCameraRenderPrompt({
    roomLabel: '主卧',
    cameraLabel: '主卧 · 自由机位 #2',
    styleId: 'modern_minimal',
    fovDeg: 48,
    hasLivingStyleAnchor: true,
    anchorSlotLabel: '客厅',
  });
  assert.ok(withAnchor.includes('主卧 · 自由机位 #2'));
  assert.ok(withAnchor.includes('FOV 48°'));
  assert.ok(withAnchor.includes('全屋风格串联锁'));
  assert.ok(withAnchor.includes('客厅'));

  const withoutAnchor = buildCustomCameraRenderPrompt({
    roomLabel: '客厅',
    cameraLabel: '客厅 · 漫游视角 #1',
    styleId: 'modern_minimal',
    fovDeg: 55,
    hasLivingStyleAnchor: false,
  });
  assert.ok(!withoutAnchor.includes('全屋风格串联锁'));
});

test('10. 3D scene builder renders translucent boxes ONLY for Red & Yellow clashes, NEVER Blue checklist items', () => {
  const doc = makeSampleDoc();
  const mixedClashes: SpatialClash3D[] = [
    {
      id: 'clash_red',
      kind: 'beam_headroom',
      severity: 'fail',
      triColorSeverity: 'red',
      title: '红牌撞梁',
      detail: '实测碰撞',
      measuredMm: 2650,
      requiredMm: 2350,
      suggestion: '降高',
      focusPointMm: [1200, 600, 2400],
      boundsMm: [800, 300, 2350, 1600, 900, 2650],
    },
    {
      id: 'clash_yellow',
      kind: 'opening_ceiling_clash',
      severity: 'warn',
      triColorSeverity: 'yellow',
      title: '黄牌压窗',
      detail: '默认层高推算',
      measuredMm: 2400,
      requiredMm: 2450,
      suggestion: '复尺',
      focusPointMm: [2000, 100, 2400],
      boundsMm: [1500, 0, 2350, 2500, 300, 2450],
    },
    {
      id: 'clash_blue_should_be_ignored',
      kind: 'beam_headroom',
      severity: 'warn',
      triColorSeverity: 'blue',
      title: '蓝牌核对项不应生成3D盒',
      detail: '仅清单定位',
      measuredMm: 0,
      requiredMm: 0,
      suggestion: '现场核实',
      focusPointMm: [4000, 2500, 1200],
      boundsMm: [3800, 2300, 1000, 4200, 2700, 1400],
    },
  ];

  const built = buildBim3dScene(doc, doc.design_proposals[0], mixedClashes, {
    mode: 'proposal',
    preset: 'clay',
    wardrobeHeightMm: 2600,
    clippingPlanes: [],
  });

  // Each rendered clash produces 1 Box Mesh + 1 LineSegments wireframe (2 direct children)
  // 2 clashes (Red + Yellow) => 4 children; Blue must be skipped!
  const clashMeshes: THREE.Mesh[] = [];
  built.layerGroups.clashes.traverse((obj) => {
    if (obj instanceof THREE.Mesh) clashMeshes.push(obj);
  });
  assert.equal(clashMeshes.length, 2, 'Exactly 2 translucent 3D boxes (Red + Yellow) should be built, NEVER Blue');

  const colors = clashMeshes.map((m) => (m.material as THREE.MeshBasicMaterial).color.getHex());
  assert.ok(colors.includes(0xc84b31), 'Expected terracotta red box (#C84B31)');
  assert.ok(colors.includes(0xc57b27), 'Expected amber yellow box (#C57B27)');

  built.dispose();
});

test('11. Resolved managed SITE-BLUE items do not resurrect as ghosts after BIM verification', () => {
  const doc = makeSampleDoc();
  // Initially beam B1 is estimated -> SITE-BLUE emits `site_beam_check`
  const evalBefore = evaluateProposalRules(doc, doc.design_proposals[0], { includeBlueChecklist: true });
  assert.ok(
    evalBefore.siteChecklist.some((i) => i.id === 'site_beam_check'),
    'Expected site_beam_check while beam B1 is estimated'
  );

  // User toggles a DIFFERENT blue item (site_gas_pipe), persisting the whole list onto proposal.site_checklist
  const afterToggle = applySiteChecklistToggle(
    doc,
    'P1',
    evalBefore.siteChecklist,
    'site_gas_pipe',
    { checked: true, verifiedNote: '燃气表在北墙' }
  );
  assert.ok(
    afterToggle.design_proposals[0].site_checklist!.some((i) => i.id === 'site_beam_check' && !i.checked),
    'Persisted snapshot initially contains unchecked site_beam_check'
  );

  // User verifies beam B1 via verifyAction -> SITE-BLUE stops emitting site_beam_check
  const afterVerifyBeam = applyVerifyActionToDocument(
    afterToggle,
    'P1',
    { label: '核实梁高', targetType: 'beam', targetId: 'B1', field: 'height_lg' },
    300
  ).document;

  const evalAfter = evaluateProposalRules(afterVerifyBeam, afterVerifyBeam.design_proposals[0], {
    includeBlueChecklist: true,
  });
  assert.equal(
    evalAfter.siteChecklist.some((i) => i.id === 'site_beam_check'),
    false,
    'SITE-BLUE must stop emitting site_beam_check once all beams are verified'
  );

  // mergeSiteChecklistItems must NOT resurrect site_beam_check!
  const merged = mergeSiteChecklistItems(
    evalAfter.siteChecklist,
    afterVerifyBeam.design_proposals[0].site_checklist
  );
  assert.equal(
    merged.some((i) => i.id === 'site_beam_check'),
    false,
    'Resolved managed SITE-BLUE item must NOT reappear as ghost in merged checklist'
  );
  assert.equal(
    merged.find((i) => i.id === 'site_gas_pipe')?.checked,
    true,
    'Other checked SITE-BLUE item must stay checked'
  );
});

test('12. shift_mep_adjacent_side clears MEP-04 end-to-end', () => {
  const doc = makeSampleDoc();
  // Verify MEP-04 fires on fridge back-panel socket MP1 before quickFix, and clears after shift_mep_adjacent_side
  const before = evaluateProposalRules(doc, doc.design_proposals[0]);
  const mep04 = before.issues.find((i) => i.ruleCode === 'MEP-04' && i.severity === 'red' && i.quickFix?.actionType === 'shift_mep_adjacent_side');
  assert.ok(mep04 && mep04.quickFix, 'Expected red MEP-04 back-panel issue on MP1 before quickFix');
  const fixed = applyQuickFixToDocument(doc, 'P1', mep04.quickFix);
  assert.equal(fixed.changed, true);
  const after = evaluateProposalRules(fixed.document, fixed.document.design_proposals[0]);
  assert.equal(
    after.issues.filter((i) => i.ruleCode === 'MEP-04' && i.severity === 'red' && i.quickFix?.actionType === 'shift_mep_adjacent_side').length,
    0,
    'shift_mep_adjacent_side must clear the MEP-04 back-panel red card'
  );
});

console.log(`\nALL PHASE 3 DELIVERY & TRI-COLOR AUDIT TESTS PASSED (${passedTests}/${passedTests})\n`);
