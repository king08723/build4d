import assert from 'node:assert/strict';
import type { FurnitureBlock, RoomFunctionKind } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, type CatalogSizeTier } from '../../shared/cadBlocks';
import { getBlock3DSpec } from '../bim3dCatalog';
import {
  ROOM_ARCHETYPE_BY_ID,
  ROOM_ARCHETYPE_REGISTRY,
  formatArchetypesForRoomPrompt,
  matchCandidateArchetypesForRoom,
} from '../domain/archetypeRegistry';
import {
  CLUSTER_TEMPLATES,
  CLUSTER_TEMPLATE_LIST,
  expandClusterToLocalPlacements,
  expandClusterToWorldPlacements,
  resolveTrackBMorphBlock,
} from '../domain/clusterTemplates';
import {
  CHINESE_RESIDENTIAL_CLEARANCE_CURVES,
  CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM,
  type ClearanceCurveId,
  evaluateElasticClearancePenalty,
} from '../domain/ergonomicBenchmarksZh';
import { furnLocalToWorld } from '../rules/geometry2d';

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

console.log('Running PR #1B domain registries unit tests...');

test('1. Three-point elastic clearance curves match RFC frozen baselines & piecewise penalty formula', () => {
  const expectedFrozenBaselines: Array<[ClearanceCurveId, number, number, number]> = [
    ['kitchen_aisle', 700, 800, 950],
    ['bed_accessible_side', 420, 480, 550],
    ['wardrobe_swing_front', 520, 580, 680],
    ['wardrobe_sliding_front', 420, 460, 550],
    ['dining_chair_pullout', 580, 680, 800],
    ['toilet_front', 420, 500, 600],
    ['toilet_side_center', 350, 380, 450],
    ['vanity_front', 480, 550, 650],
    ['shower_entry_front', 450, 520, 600],
    ['primary_ldk_walkway', 700, 820, 1000],
    ['sofa_to_coffee_table', 320, 380, 450],
  ];

  for (const [id, hardMin, compMin, comfort] of expectedFrozenBaselines) {
    const curve = CHINESE_RESIDENTIAL_CLEARANCE_CURVES[id];
    assert.ok(curve, `Missing frozen curve "${id}"`);
    assert.equal(curve.hard_min_mm, hardMin, `${id}.hard_min_mm mismatch`);
    assert.equal(curve.compromise_min_mm, compMin, `${id}.compromise_min_mm mismatch`);
    assert.equal(curve.comfort_target_mm, comfort, `${id}.comfort_target_mm mismatch`);
  }

  for (const curve of Object.values(CHINESE_RESIDENTIAL_CLEARANCE_CURVES)) {
    assert.ok(
      curve.hard_min_mm > 0 &&
        curve.hard_min_mm < curve.compromise_min_mm &&
        curve.compromise_min_mm < curve.comfort_target_mm,
      `Invalid monotonic thresholds on curve ${curve.id}`
    );
    assert.ok(curve.weight_compromise > 0 && curve.weight_tight > 0);

    // Evaluate all 4 zones & monotonicity
    const evalComfort = evaluateElasticClearancePenalty(curve.comfort_target_mm + 50, curve);
    assert.equal(evalComfort.zone, 'comfort');
    assert.equal(evalComfort.penalty, 0);
    assert.equal(evalComfort.tier0_violations, 0);

    const evalBoundaryComfort = evaluateElasticClearancePenalty(curve.comfort_target_mm, curve);
    assert.equal(evalBoundaryComfort.zone, 'comfort');
    assert.equal(evalBoundaryComfort.penalty, 0);

    const midComp = (curve.compromise_min_mm + curve.comfort_target_mm) / 2;
    const evalComp = evaluateElasticClearancePenalty(midComp, curve);
    assert.equal(evalComp.zone, 'practical_compromise');
    assert.equal(evalComp.tier0_violations, 0);
    assert.ok(Math.abs(evalComp.penalty - curve.weight_compromise * 0.5) < 1e-6);

    const evalAtCompMin = evaluateElasticClearancePenalty(curve.compromise_min_mm, curve);
    assert.equal(evalAtCompMin.zone, 'practical_compromise');
    assert.ok(Math.abs(evalAtCompMin.penalty - curve.weight_compromise) < 1e-6);

    const evalAtHardMin = evaluateElasticClearancePenalty(curve.hard_min_mm, curve);
    assert.equal(evalAtHardMin.zone, 'tight_warning');
    assert.equal(evalAtHardMin.tier0_violations, 0);
    assert.ok(
      Math.abs(evalAtHardMin.penalty - (curve.weight_compromise + curve.weight_tight)) < 1e-6
    );

    const evalHardViolation = evaluateElasticClearancePenalty(curve.hard_min_mm - 20, curve);
    assert.equal(evalHardViolation.zone, 'hard_conflict');
    assert.equal(evalHardViolation.tier0_violations, 1);
    assert.equal(evalHardViolation.penalty, 100000 + 50 * 20 * 20);
  }

  for (const mep of Object.values(CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM)) {
    assert.ok(
      mep.comfort_max_mm > 0 && mep.comfort_max_mm <= mep.hard_max_mm,
      `Invalid MEP distance bounds for ${mep.id}`
    );
  }
});

test('2. >= 30 parametric clusters: 100% CAD_BLOCK_LIBRARY & 3D spec referential integrity', () => {
  assert.ok(
    CLUSTER_TEMPLATE_LIST.length >= 30,
    `Expected >= 30 clusters, got ${CLUSTER_TEMPLATE_LIST.length}`
  );

  const tiers: CatalogSizeTier[] = ['compact', 'standard', 'generous'];

  for (const tpl of CLUSTER_TEMPLATE_LIST) {
    assert.ok(tpl.members.length >= 1, `Cluster ${tpl.cluster_id} has no members`);
    const anchors = tpl.members.filter((m) => m.is_anchor);
    assert.equal(
      anchors.length,
      1,
      `Cluster ${tpl.cluster_id} must declare exactly 1 anchor member, got ${anchors.length}`
    );
    assert.ok(
      CHINESE_RESIDENTIAL_CLEARANCE_CURVES[tpl.primary_clearance_curve_id],
      `Cluster ${tpl.cluster_id} references unknown primary clearance curve`
    );

    for (const member of tpl.members) {
      if (member.clearance_curve_id) {
        assert.ok(
          CHINESE_RESIDENTIAL_CLEARANCE_CURVES[member.clearance_curve_id],
          `Cluster ${tpl.cluster_id}.${member.member_id} references unknown clearance curve`
        );
      }
      if (member.mep_rule_id) {
        assert.ok(
          CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM[member.mep_rule_id],
          `Cluster ${tpl.cluster_id}.${member.member_id} references unknown MEP rule`
        );
      }
      for (const tier of tiers) {
        const blockName = member.tiers[tier];
        const def = CAD_BLOCK_LIBRARY[blockName];
        assert.ok(
          def,
          `Cluster ${tpl.cluster_id}.${member.member_id}[${tier}] references missing CAD block "${blockName}"`
        );
        const spec3d = getBlock3DSpec(blockName);
        assert.equal(spec3d.blockName, blockName);
        assert.ok(
          spec3d.totalHeightMm > 200 && spec3d.totalHeightMm <= 2800,
          `Invalid 3D height ${spec3d.totalHeightMm} for block "${blockName}"`
        );
        assert.ok(spec3d.parts.length > 0, `Block "${blockName}" has empty 3D parts`);
      }
    }

    for (const variant of tpl.morph_variants) {
      for (const [memberId, tierMap] of Object.entries(variant.member_replacements)) {
        assert.ok(
          tpl.members.some((m) => m.member_id === memberId),
          `Morph variant ${variant.variant_id} targets unknown member "${memberId}" in ${tpl.cluster_id}`
        );
        for (const tier of tiers) {
          const blockName = tierMap[tier];
          const def = CAD_BLOCK_LIBRARY[blockName];
          assert.ok(
            def,
            `Morph variant ${variant.variant_id}.${memberId}[${tier}] references missing CAD block "${blockName}"`
          );
          const spec3d = getBlock3DSpec(blockName);
          assert.ok(
            spec3d.totalHeightMm > 200 && spec3d.totalHeightMm <= 2800,
            `Invalid 3D height ${spec3d.totalHeightMm} for morphed block "${blockName}"`
          );
        }
      }
    }
  }
});

test('3. Cluster local rigid alignment, oblique world transform, Track B morphs & Track C/D filtering', () => {
  // 3a. Master bed + flanking nightstands alignment (flush_back_left / flush_back_right)
  const masterBedTpl = CLUSTER_TEMPLATES.sleep_master_double_bed;
  const localStd = expandClusterToLocalPlacements(masterBedTpl, 'standard');
  assert.equal(localStd.length, 3);
  const bed = localStd.find((m) => m.member_id === 'bed')!;
  const nsLeft = localStd.find((m) => m.member_id === 'nightstand_left')!;
  const nsRight = localStd.find((m) => m.member_id === 'nightstand_right')!;

  // Back faces (-Y) must align flush: bed back = -1000, nightstand back = local_y - 225 = -1000
  assert.equal(nsLeft.local_y - nsLeft.depth / 2, -bed.depth / 2);
  assert.equal(nsRight.local_y - nsRight.depth / 2, -bed.depth / 2);
  // Exact 40mm gap on each side without overlap
  assert.equal(-bed.width / 2 - (nsLeft.local_x + nsLeft.width / 2), 40);
  assert.equal(nsRight.local_x - nsRight.width / 2 - bed.width / 2, 40);

  // 3b. World transform must match furnLocalToWorld on orthogonal & 45-deg oblique walls
  for (const rotDeg of [0, 45, 90, 180, 270]) {
    const anchorCenter: [number, number] = [3000, 2500];
    const worldItems = expandClusterToWorldPlacements(
      masterBedTpl,
      'standard',
      anchorCenter,
      rotDeg,
      { snap10mm: false }
    );
    const dummyAnchor: FurnitureBlock = {
      block_name: bed.block_name,
      room_id: 'r_test',
      insert_point: anchorCenter,
      rotation_deg: rotDeg,
      width: bed.width,
      depth: bed.depth,
    };
    for (const wItem of worldItems) {
      const expected = furnLocalToWorld(dummyAnchor, wItem.local_x, wItem.local_y);
      assert.ok(Math.hypot(wItem.insert_point[0] - expected[0], wItem.insert_point[1] - expected[1]) < 1e-6);
    }
  }

  // 3c. Track C wallHugSide drops only wall-side optional nightstand, keeps must_have bed
  const wallHugLeft = expandClusterToLocalPlacements(masterBedTpl, 'standard', {
    wallHugSide: 'left',
  });
  assert.equal(wallHugLeft.length, 2);
  assert.ok(wallHugLeft.some((m) => m.member_id === 'bed'));
  assert.ok(!wallHugLeft.some((m) => m.member_id === 'nightstand_left'));
  assert.ok(wallHugLeft.some((m) => m.member_id === 'nightstand_right'));

  // 3d. Track D dropOptionalMembers never deletes must_have items
  const dropOpt = expandClusterToLocalPlacements(masterBedTpl, 'compact', {
    dropOptionalMembers: true,
  });
  assert.equal(dropOpt.length, 1);
  assert.equal(dropOpt[0].member_id, 'bed');
  assert.equal(dropOpt[0].requirement_level, 'must_have');

  // 3e. Track B morphs: wardrobe swing -> sliding, dining table -> wall-backed banquette
  const morphWardrobe = expandClusterToLocalPlacements(
    CLUSTER_TEMPLATES.storage_wardrobe_main,
    'standard',
    { applyMorphVariantId: 'first' }
  );
  assert.equal(morphWardrobe[0].block_name, 'WARDROBE_SLIDING_1800');
  assert.equal(morphWardrobe[0].morphed_from, 'WARDROBE_1800');

  const morphDining = expandClusterToLocalPlacements(
    CLUSTER_TEMPLATES.dining_rect_table_4p,
    'standard',
    { applyMorphVariantId: 'first' }
  );
  assert.equal(morphDining[0].block_name, 'DINING_BANQUETTE_4P');
  assert.equal(CAD_BLOCK_LIBRARY[morphDining[0].block_name].wallBackedSeat, true);

  const resolvedMorph = resolveTrackBMorphBlock('WARDROBE_1800');
  assert.ok(resolvedMorph);
  assert.equal(resolvedMorph.target_block_name, 'WARDROBE_SLIDING_1800');
  assert.equal(resolvedMorph.clearance_saved_mm, 130);
});

test('4. >= 45 room archetypes: 100% unique IDs & cluster_id referential integrity', () => {
  assert.ok(
    ROOM_ARCHETYPE_REGISTRY.length >= 45,
    `Expected >= 45 room archetypes, got ${ROOM_ARCHETYPE_REGISTRY.length}`
  );
  assert.equal(
    Object.keys(ROOM_ARCHETYPE_BY_ID).length,
    ROOM_ARCHETYPE_REGISTRY.length,
    'Duplicate archetype_id detected'
  );

  for (const arch of ROOM_ARCHETYPE_REGISTRY) {
    assert.ok(arch.compatible_functions.length >= 1, `${arch.archetype_id} missing compatible_functions`);
    assert.ok(arch.required_clusters.length >= 1, `${arch.archetype_id} missing required_clusters`);
    assert.ok(arch.min_short_span_mm <= arch.max_short_span_mm, `${arch.archetype_id} invalid short span`);
    assert.ok(arch.min_long_span_mm <= arch.max_long_span_mm, `${arch.archetype_id} invalid long span`);
    assert.ok(arch.min_area_m2 <= arch.max_area_m2, `${arch.archetype_id} invalid area bounds`);

    for (const cid of [...arch.required_clusters, ...arch.optional_clusters]) {
      assert.ok(
        CLUSTER_TEMPLATES[cid],
        `Archetype "${arch.archetype_id}" references missing cluster_id "${cid}"`
      );
    }
  }
});

test('5. Candidate archetype matcher returns non-empty valid matches across all room types & extreme sizes', () => {
  const testRooms: Array<{
    function_kind: RoomFunctionKind;
    label: string;
    primary_clear_width_mm: number;
    primary_clear_depth_mm: number;
    area_m2: number;
  }> = [
    { function_kind: 'ldk', label: '客餐厅', primary_clear_width_mm: 3600, primary_clear_depth_mm: 6800, area_m2: 24.5 },
    { function_kind: 'ldk', label: '紧凑客餐厅', primary_clear_width_mm: 2800, primary_clear_depth_mm: 5200, area_m2: 14.5 },
    { function_kind: 'living', label: '客厅', primary_clear_width_mm: 3800, primary_clear_depth_mm: 4600, area_m2: 17.5 },
    { function_kind: 'dining', label: '餐厅', primary_clear_width_mm: 2200, primary_clear_depth_mm: 2800, area_m2: 6.2 },
    { function_kind: 'bedroom', label: '主卧', primary_clear_width_mm: 3500, primary_clear_depth_mm: 4200, area_m2: 14.7 },
    { function_kind: 'bedroom', label: '紧凑次卧', primary_clear_width_mm: 2950, primary_clear_depth_mm: 3300, area_m2: 9.7 },
    { function_kind: 'bedroom', label: '儿童榻榻米房', primary_clear_width_mm: 2300, primary_clear_depth_mm: 2800, area_m2: 6.4 },
    { function_kind: 'study', label: '书房', primary_clear_width_mm: 2600, primary_clear_depth_mm: 3200, area_m2: 8.3 },
    { function_kind: 'kitchen', label: '厨房', primary_clear_width_mm: 1800, primary_clear_depth_mm: 3200, area_m2: 5.8 },
    { function_kind: 'kitchen', label: '极小厨房', primary_clear_width_mm: 1350, primary_clear_depth_mm: 2100, area_m2: 2.8 },
    { function_kind: 'bathroom', label: '暗卫', primary_clear_width_mm: 1500, primary_clear_depth_mm: 2300, area_m2: 3.4 },
    { function_kind: 'bathroom', label: '主卫', primary_clear_width_mm: 2200, primary_clear_depth_mm: 3400, area_m2: 7.5 },
    { function_kind: 'balcony', label: '生活阳台', primary_clear_width_mm: 1300, primary_clear_depth_mm: 3600, area_m2: 4.7 },
    { function_kind: 'entry', label: '玄关', primary_clear_width_mm: 1500, primary_clear_depth_mm: 2200, area_m2: 3.3 },
    { function_kind: 'corridor', label: '走廊', primary_clear_width_mm: 1150, primary_clear_depth_mm: 3500, area_m2: 4.0 },
    { function_kind: 'storage', label: '储藏间', primary_clear_width_mm: 1500, primary_clear_depth_mm: 2000, area_m2: 3.0 },
    // Extreme tiny & extreme oversized rooms must still gracefully match non-empty candidates
    { function_kind: 'bathroom', label: '极限迷你卫', primary_clear_width_mm: 950, primary_clear_depth_mm: 1300, area_m2: 1.2 },
    { function_kind: 'ldk', label: '超大平层客餐厅', primary_clear_width_mm: 7200, primary_clear_depth_mm: 13500, area_m2: 97.0 },
  ];

  for (const r of testRooms) {
    const candidates = matchCandidateArchetypesForRoom(r);
    assert.ok(
      candidates.length >= 1,
      `No candidate archetypes matched for ${r.label} (${r.function_kind} ${r.primary_clear_width_mm}x${r.primary_clear_depth_mm})`
    );
    for (const c of candidates) {
      assert.ok(c.fit_score >= 1 && c.fit_score <= 100);
      assert.ok(['compact', 'standard', 'generous'].includes(c.recommended_tier));
    }
    const promptSnippet = formatArchetypesForRoomPrompt(candidates);
    assert.ok(promptSnippet.includes(candidates[0].archetype.archetype_id));
  }

  // Specific check: 2950x3300 compact secondary bedroom should prioritize compact/sliding specialist
  const compactBedroomCandidates = matchCandidateArchetypesForRoom({
    function_kind: 'bedroom',
    label: '次卧',
    primary_clear_width_mm: 2950,
    primary_clear_depth_mm: 3300,
    area_m2: 9.7,
  });
  assert.ok(
    compactBedroomCandidates[0].archetype.is_compact_specialist,
    `Expected compact specialist archetype for 2950mm bedroom, got ${compactBedroomCandidates[0].archetype.archetype_id}`
  );
  assert.equal(compactBedroomCandidates[0].recommended_tier, 'compact');
});

console.log(
  `\nAll ${passed} PR #1B domain registry tests passed! (Curves: ${Object.keys(CHINESE_RESIDENTIAL_CLEARANCE_CURVES).length}, Clusters: ${CLUSTER_TEMPLATE_LIST.length}, Archetypes: ${ROOM_ARCHETYPE_REGISTRY.length})`
);
