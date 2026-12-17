import assert from 'node:assert/strict';
import type {
  BaseStructure,
  BimDocument,
  BimMeta,
  ClusterFocalAxis,
  DesignProposal,
} from '../../shared/bimSchema';
import { normalizeBimDocument } from '../../shared/bimNormalizer';
import { compileFloorplanTopology } from '../topologyCompiler';
import { buildDeterministicRoomSemanticIr } from '../../server/services/roomSemanticPlanner';
import { solveWholeProposalV2 } from '../solver/ergonomicSolverV2';
import { evaluateAutonomousProposalAudit } from '../autonomousAudit';
import { generateMepPointsForProposal } from '../mepAutoGenerator';
import { generateCeilingAndLightingPlan } from '../ceilingSolver';
import { enrichProposalWithConstructionPlans } from '../constructionSync';
import { runUnifiedAudit } from '../rules/unifiedAuditEngine';
import { runRegenerateRoomV2, runSpatialPlanningV2 } from '../../server/services/spatialPlannerV2';
import type { ResolvedSlotRuntime, VisionAdapter } from '../../server/providers/types';

function makeMeta(areaM2 = 75): BimMeta {
  return {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: areaM2,
    scale_mm_per_px: 10,
    slab_height_mm: 2800,
    floor_buildup_mm: 50,
  };
}

function makeTwoRoomHome(): { meta: BimMeta; base: BaseStructure } {
  const base: BaseStructure = {
    walls: [
      { id: 'w_top', start: [0, 0], end: [8800, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_right', start: [8800, 0], end: [8800, 4800], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_bottom', start: [8800, 4800], end: [0, 4800], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_left', start: [0, 4800], end: [0, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_mid', start: [5200, 0], end: [5200, 4800], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      { id: 'op_entry', wall_id: 'w_bottom', type: 'entry_door', offset_from_start: 6800, width: 950, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'op_win_ldk', wall_id: 'w_top', type: 'window', offset_from_start: 1000, width: 2400, height: 1500, sill_height_ld: 900, swing_dir: null },
      { id: 'op_win_br', wall_id: 'w_top', type: 'window', offset_from_start: 6000, width: 1800, height: 1500, sill_height_ld: 900, swing_dir: null },
      { id: 'op_door_br', wall_id: 'w_mid', type: 'door', offset_from_start: 3400, width: 860, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
    ],
    beams: [],
    mep_nodes: [],
    rooms: [
      {
        id: 'r_ldk',
        original_label: '客餐厅',
        room_type: 'ldk',
        polygon: [[0, 0], [5200, 0], [5200, 4800], [0, 4800]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_br'],
      },
      {
        id: 'r_br',
        original_label: '主卧',
        room_type: 'bedroom',
        polygon: [[5200, 0], [8800, 0], [8800, 4800], [5200, 4800]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_ldk'],
      },
    ],
  };
  return { meta: makeMeta(42), base };
}

function test1_BimNormalizerBackwardCompatAndV2Fields() {
  const { meta, base } = makeTwoRoomHome();

  // 1a. Legacy v1 proposal without V2 fields must remain clean
  const legacyDoc: BimDocument = {
    meta,
    base_structure: base,
    design_proposals: [
      {
        proposal_id: 'legacy_1',
        proposal_name: 'Legacy V1',
        design_rationale: 'legacy',
        demolished_walls: [],
        new_walls: [],
        new_openings: [],
        furniture_blocks: [
          {
            block_name: 'SOFA_3SEAT',
            room_id: 'r_ldk',
            insert_point: [2200, 1200],
            rotation_deg: 0,
            width: 2200,
            depth: 900,
          },
        ],
      },
    ],
  };

  const normLegacy = normalizeBimDocument(legacyDoc);
  assert.equal(normLegacy.design_proposals[0].audit_report, undefined);
  assert.equal(normLegacy.design_proposals[0].focal_axes, undefined);
  assert.equal(normLegacy.design_proposals[0].room_semantic_irs, undefined);
  assert.equal(normLegacy.design_proposals[0].planner_engine, undefined);

  // 1b. V2 proposal with audit_report, focal_axes, semantic tags normalizes idempotently & clamps malformed scores
  const v2Doc: BimDocument = {
    meta,
    base_structure: base,
    design_proposals: [
      {
        ...legacyDoc.design_proposals[0],
        proposal_id: 'v2_1',
        planner_engine: 'v2',
        furniture_blocks: [
          {
            ...legacyDoc.design_proposals[0].furniture_blocks[0],
            semantic_node_id: 'node_sofa',
            cluster_id: 'living_standard_sofa_tv',
            semantic_role: 'primary_sofa',
            requirement_level: 'must_have',
            morphed_from: 'SOFA_3SEAT',
          },
        ],
        focal_axes: [
          {
            room_id: 'r_ldk',
            cluster_id: 'living_standard_sofa_tv',
            kind: 'living_seating',
            center: [2200, 1200],
            primary_dir: [0, 1],
            anchor_furniture_indices: [0],
          },
        ],
        audit_report: {
          engine_version: 'neuro_symbolic_v2',
          generated_at: 1700000000000,
          upstream_fingerprint: 'u_abc',
          solver_elapsed_ms: 9.5,
          winning_track_by_room: { r_ldk: 'B' },
          scores: {
            overall: 120, // out-of-range -> clamped to 100
            feasibility: -10, // out-of-range -> clamped to 0
            ergonomics: 88.4,
            circulation: 92,
            storage_efficiency: 100,
            daylight_sightline: 84,
          },
          hard_conflicts: [],
          tight_warnings: [],
          practical_compromises: [
            {
              id: 'pc_1',
              level: 'practical_compromise',
              room_id: 'r_ldk',
              room_label: '客餐厅',
              rule_code: 'V2-MORPH-01',
              winning_track: 'B',
              focus_point: [2200, 1200],
              related_block_names: ['WARDROBE_1800', 'WARDROBE_SLIDING_1800'],
              summary_zh: '切换推拉门衣柜',
            },
          ],
        },
      },
    ],
  };

  const norm1 = normalizeBimDocument(v2Doc);
  const norm2 = normalizeBimDocument(norm1);
  assert.deepEqual(norm1, norm2, 'normalizeBimDocument must be idempotent');
  assert.equal(norm1.design_proposals[0].planner_engine, 'v2');
  assert.equal(norm1.design_proposals[0].audit_report?.scores.overall, 100);
  assert.equal(norm1.design_proposals[0].audit_report?.scores.feasibility, 0);
  assert.equal(norm1.design_proposals[0].furniture_blocks[0].semantic_node_id, 'node_sofa');
  assert.equal(norm1.design_proposals[0].focal_axes?.length, 1);
  console.log('  [PASS] 1. bimNormalizer backward compatibility & V2 field sanitization');
}

function test2_AutonomousAuditSpeedAndClassification() {
  const { meta, base } = makeTwoRoomHome();
  const topology = compileFloorplanTopology(base, null, meta);
  const roomIrs = Object.fromEntries(
    topology.rooms.map((r) => [r.room_id, buildDeterministicRoomSemanticIr(r)])
  );
  const solveResult = solveWholeProposalV2({ topology, roomIrs, seed: 20260401 });

  const proposal: DesignProposal = {
    proposal_id: 'p_audit_1',
    proposal_name: 'Audit Test',
    design_rationale: 'test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: solveResult.placements,
    room_semantic_irs: roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };

  const t0 = performance.now();
  const audit = evaluateAutonomousProposalAudit({
    meta,
    base,
    proposal,
    postTopology: topology,
    roomIrs,
    solveResult,
    generatedAt: 1700000000000,
  });
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 15, `evaluateAutonomousProposalAudit must run < 15ms, got ${elapsedMs.toFixed(2)}ms`);
  assert.equal(audit.engine_version, 'neuro_symbolic_v2');
  assert.ok(audit.scores.overall >= 0 && audit.scores.overall <= 100);
  assert.ok(audit.scores.feasibility >= 0 && audit.scores.feasibility <= 100);
  assert.ok(audit.scores.ergonomics >= 0 && audit.scores.ergonomics <= 100);
  assert.ok(audit.scores.circulation >= 0 && audit.scores.circulation <= 100);
  assert.ok(audit.scores.storage_efficiency >= 0 && audit.scores.storage_efficiency <= 100);
  assert.ok(audit.scores.daylight_sightline >= 0 && audit.scores.daylight_sightline <= 100);

  // Verify deterministic output under fixed timestamp
  const audit2 = evaluateAutonomousProposalAudit({
    meta,
    base,
    proposal,
    postTopology: topology,
    roomIrs,
    solveResult,
    generatedAt: 1700000000000,
  });
  assert.deepEqual(audit, audit2, 'evaluateAutonomousProposalAudit must be deterministic');

  // Verify overlapping furniture produces a hard_conflict entry
  const overlapProposal: DesignProposal = {
    ...proposal,
    furniture_blocks: [
      {
        block_name: 'BED_1800x2000',
        room_id: 'r_br',
        insert_point: [7000, 1500],
        rotation_deg: 0,
        width: 1800,
        depth: 2000,
      },
      {
        block_name: 'WARDROBE_1800',
        room_id: 'r_br',
        insert_point: [7000, 1500],
        rotation_deg: 0,
        width: 1800,
        depth: 600,
      },
    ],
  };
  const overlapAudit = evaluateAutonomousProposalAudit({
    meta,
    base,
    proposal: overlapProposal,
    postTopology: topology,
  });
  assert.ok(
    overlapAudit.hard_conflicts.some((c) => c.rule_code === 'V2-OBB-01'),
    'Overlapping furniture must produce V2-OBB-01 hard_conflict'
  );
  assert.ok(
    overlapAudit.scores.feasibility < 100,
    'Hard conflict must reduce feasibility score'
  );
  console.log(`  [PASS] 2. evaluateAutonomousProposalAudit (<15ms: ${elapsedMs.toFixed(2)}ms, deterministic, 3-tier classification)`);
}

function test3_SemanticMepLinkageAndZeroMep04RedCards() {
  const { meta, base } = makeTwoRoomHome();
  // Remove bedroom north window so the headboard wall is a solid wall for exact nightstand-alignment assertion
  const solidHeadboardBase: BaseStructure = {
    ...base,
    openings: base.openings.filter((o) => o.id !== 'op_win_br'),
  };

  // Bedroom with single-side bed hug (bed near west wall at x=5200, 1 surviving nightstand on east side, tall wardrobe directly adjacent on west)
  const proposal: DesignProposal = {
    proposal_id: 'p_mep_semantic',
    proposal_name: 'Semantic MEP Test',
    design_rationale: 'test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      // idx 0: Bed facing south (+Y), headboard on north wall (y=100), hugged to west side near x=6250
      {
        block_name: 'BED_1500x2000',
        room_id: 'r_br',
        insert_point: [6250, 1120],
        rotation_deg: 0,
        width: 1500,
        depth: 2000,
      },
      // idx 1: Single surviving nightstand on east side (+X) of bed
      {
        block_name: 'NIGHTSTAND_500',
        room_id: 'r_br',
        insert_point: [7300, 340],
        rotation_deg: 0,
        width: 500,
        depth: 450,
      },
      // idx 2: Tall wardrobe right against west side of bed (where a blind left bedside socket would collide!)
      {
        block_name: 'WARDROBE_1800',
        room_id: 'r_br',
        insert_point: [5560, 1500],
        rotation_deg: 270,
        width: 1800,
        depth: 600,
      },
      // idx 3: Entry shoe cabinet near entry door
      {
        block_name: 'SHOE_CABINET_1200',
        room_id: 'r_ldk',
        insert_point: [3600, 4450],
        rotation_deg: 180,
        width: 1200,
        depth: 350,
      },
    ],
  };

  const focalAxes: ClusterFocalAxis[] = [
    {
      room_id: 'r_br',
      cluster_id: 'bedroom_double_bed',
      kind: 'bed_headboard',
      center: [6250, 1120],
      primary_dir: [0, 1],
      anchor_furniture_indices: [0],
      surviving_nightstand_indices: [1],
    },
  ];

  const mepRes = generateMepPointsForProposal(solidHeadboardBase, proposal, {
    preserveManual: false,
    focalAxes,
  });

  const bedsideSockets = mepRes.points.filter((p) => p.label.includes('床头'));
  assert.equal(
    bedsideSockets.length,
    1,
    `Expected exactly 1 bedside socket aligned to the single surviving nightstand, got ${bedsideSockets.length}`
  );
  // Must be aligned with nightstand at x=7300 (not blind left side at x=5280)
  assert.ok(
    Math.abs(bedsideSockets[0].position[0] - 7300) <= 120,
    `Bedside socket X (${bedsideSockets[0].position[0]}) must align with surviving nightstand X=7300`
  );

  // Run official MEP-04 rule engine: must produce ZERO red cards!
  const proposalWithMep: DesignProposal = {
    ...proposal,
    mep_points: mepRes.points,
    focal_axes: focalAxes,
  };
  const doc: BimDocument = {
    meta,
    base_structure: solidHeadboardBase,
    design_proposals: [proposalWithMep],
  };
  const audit = runUnifiedAudit(doc, proposalWithMep, {
    ruleIds: ['MEP-04'],
    includeBlueChecklist: false,
  });
  const mep04Reds = audit.issues.filter((i) => i.ruleCode === 'MEP-04' && i.severity === 'red');
  assert.equal(
    mep04Reds.length,
    0,
    `Expected 0 MEP-04 red cards, got ${mep04Reds.length}: ${mep04Reds.map((r) => r.title).join('; ')}`
  );
  console.log('  [PASS] 3. A-05 semantic bedside alignment & tall-cabinet projection avoidance (0 MEP-04 red cards)');
}

function test4_SemanticCeilingAndLightingFocalAxisLock() {
  const { meta, base } = makeTwoRoomHome();

  const proposal: DesignProposal = {
    proposal_id: 'p_ceil_semantic',
    proposal_name: 'Semantic Ceiling Test',
    design_rationale: 'test',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      {
        block_name: 'SOFA_3SEAT',
        room_id: 'r_ldk',
        insert_point: [1600, 1400],
        rotation_deg: 0,
        width: 2200,
        depth: 900,
      },
      {
        block_name: 'DINING_TABLE_4P',
        room_id: 'r_ldk',
        insert_point: [3900, 3100],
        rotation_deg: 0,
        width: 1400,
        depth: 800,
      },
    ],
  };

  // Explicit semantic focal axes with distinctive centers to verify lock-on
  const diningFocalCenter: [number, number] = [3920, 3140];
  const livingFocalCenter: [number, number] = [1640, 1460];
  const focalAxes: ClusterFocalAxis[] = [
    {
      room_id: 'r_ldk',
      cluster_id: 'dining_standard_4p',
      kind: 'dining_table',
      center: diningFocalCenter,
      primary_dir: [0, 1],
      anchor_furniture_indices: [1],
    },
    {
      room_id: 'r_ldk',
      cluster_id: 'living_standard_sofa_tv',
      kind: 'living_seating',
      center: livingFocalCenter,
      primary_dir: [0, 1],
      anchor_furniture_indices: [0],
    },
  ];

  const ceilingPlan = generateCeilingAndLightingPlan(meta, base, proposal, undefined, focalAxes);
  const pendant = ceilingPlan.luminaires.find((l) => l.kind === 'pendant');
  assert.ok(pendant, 'Dining pendant luminaire must be generated');
  assert.equal(pendant.position[0], diningFocalCenter[0], 'Dining pendant X must lock onto dining_table focal axis');
  assert.equal(pendant.position[1], diningFocalCenter[1], 'Dining pendant Y must lock onto dining_table focal axis');

  const linearTrack = ceilingPlan.luminaires.find((l) => l.kind === 'linear_strip');
  assert.ok(linearTrack && linearTrack.end_position, 'Living linear_strip track must be generated');
  const trackMidX = Math.round((linearTrack.position[0] + linearTrack.end_position[0]) / 2);
  assert.ok(
    Math.abs(trackMidX - livingFocalCenter[0]) <= 20,
    `Living linear track midpoint X (${trackMidX}) must lock onto living_seating focal axis X (${livingFocalCenter[0]})`
  );

  // Also verify enrichProposalWithConstructionPlans passes focal_axes cleanly
  const enriched = enrichProposalWithConstructionPlans(meta, base, {
    ...proposal,
    focal_axes: focalAxes,
  }).proposal;
  assert.ok(enriched.ceiling_plan?.luminaires.some((l) => l.kind === 'pendant'));
  console.log('  [PASS] 4. A-06/A-07 ceiling & lighting lock onto dining_table & living_seating focal axes');
}

async function test5_SpatialPlannerV2EndToEndAndRegenerateRoomAudit() {
  const { meta, base } = makeTwoRoomHome();
  const doc: BimDocument = { meta, base_structure: base, design_proposals: [] };

  const mockRuntime: ResolvedSlotRuntime = {
    slot: 'planning',
    protocol: 'gemini',
    baseUrl: 'https://mock.local',
    model: 'mock-planner-v2',
    apiKey: 'mock-key',
    imageEndpointMode: 'auto',
  };

  let callIdx = 0;
  const mockAdapter: VisionAdapter = {
    id: 'mock-pr3b',
    resolveCapabilities: () => ({
      supportsVision: true,
      supportsStrictJsonSchema: true,
      supportsThinking: false,
      supportsMultiImage: true,
      maxImageEdgePx: 2048,
    }),
    async invokeStructuredJson<T>() {
      callIdx++;
      if (callIdx === 1) {
        const data = {
          strategy_summary_zh: '保留承重结构，优化客餐厨与主卧动线',
          demolish_actions: [],
          new_partitions: [],
          opening_modifications: [],
          room_function_overrides: [],
        };
        return { data: data as T, rawText: JSON.stringify(data), latencyMs: 5 };
      }
      const data = {
        room_id: 'auto',
        selected_archetype_id: 'auto',
        layout_rationale_zh: '紧凑高效布局',
        preferred_tier: 'standard',
        nodes: [],
        circulation_intent: {
          primary_path_pairs: [],
          keep_window_access_clear: true,
          privacy_shield_from_portal_id: null,
        },
      };
      return { data: data as T, rawText: JSON.stringify(data), latencyMs: 5 };
    },
  };

  const v2Res = await runSpatialPlanningV2({
    document: doc,
    clientBrief: '现代简约两口之家',
    runtime: mockRuntime,
    visionAdapter: mockAdapter,
  });

  assert.equal(v2Res.proposals.length, 1, 'V2 must output exactly 1 proposal');
  const prop = v2Res.proposals[0];
  assert.equal(prop.planner_engine, 'v2');
  assert.ok(prop.audit_report, 'V2 proposal must include audit_report');
  assert.equal(prop.audit_report.engine_version, 'neuro_symbolic_v2');
  assert.ok(prop.room_semantic_irs && Object.keys(prop.room_semantic_irs).length >= 2);
  assert.ok(Array.isArray(prop.focal_axes));
  assert.ok(prop.furniture_blocks.length > 0);
  assert.ok(
    prop.furniture_blocks.some((b) => Boolean(b.semantic_node_id)),
    'V2 furniture_blocks must carry semantic_node_id tags'
  );

  // Verify runRegenerateRoomV2 keeps non-target room untouched & refreshes audit_report
  const ldkBlocksBefore = prop.furniture_blocks.filter((b) => b.room_id === 'r_ldk');
  const regenRes = await runRegenerateRoomV2({
    document: { ...doc, design_proposals: [prop] },
    proposal: prop,
    targetRoomIds: ['r_br'],
    clientBrief: '主卧增加收纳',
    runtime: mockRuntime,
    visionAdapter: mockAdapter,
  });

  const ldkBlocksAfter = regenRes.proposal.furniture_blocks.filter((b) => b.room_id === 'r_ldk');
  assert.deepEqual(ldkBlocksAfter, ldkBlocksBefore, 'Non-target room blocks must remain byte-for-byte untouched');
  assert.ok(regenRes.proposal.audit_report, 'Regenerated proposal must refresh audit_report');
  assert.equal(regenRes.proposal.planner_engine, 'v2');
  console.log('  [PASS] 5. spatialPlannerV2 & runRegenerateRoomV2 attach audit_report, focal_axes & semantic tags');
}

async function main() {
  console.log('Running PR #3B autonomousAudit & semantic sync tests...');
  test1_BimNormalizerBackwardCompatAndV2Fields();
  test2_AutonomousAuditSpeedAndClassification();
  test3_SemanticMepLinkageAndZeroMep04RedCards();
  test4_SemanticCeilingAndLightingFocalAxisLock();
  await test5_SpatialPlannerV2EndToEndAndRegenerateRoomAudit();
  console.log('\nAll 5 PR #3B tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
