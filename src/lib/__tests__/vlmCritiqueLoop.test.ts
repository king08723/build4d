import assert from 'node:assert/strict';
import type {
  AutonomousProposalAudit,
  BimDocument,
  DesignProposal,
} from '../../shared/bimSchema';
import type { RoomSemanticLayoutIR } from '../../shared/spatialIrSchema';
import { compileFloorplanTopology } from '../topologyCompiler';
import { solveWholeProposalV2 } from '../solver/ergonomicSolverV2';
import { evaluateAutonomousProposalAudit } from '../autonomousAudit';
import { enrichProposalWithConstructionPlans } from '../constructionSync';
import {
  buildDiagnosticPlanSvg,
  renderDiagnosticPlanPng,
} from '../../server/services/planGridRenderer';
import {
  VLM_CRITIQUE_PATCH_GEMINI_SCHEMA,
  type VlmCritiquePatchIR,
  applyVlmCritiquePatches,
  isCritiqueCandidateStrictlyBetter,
  runVlmCritiqueLoop,
  shouldTriggerVlmCritique,
} from '../../server/services/vlmLayoutCritic';
import { resolvePlannerEngineVersion } from '../../server/services/spatialPlanner';
import { runSpatialPlanningV2 } from '../../server/services/spatialPlannerV2';
import type {
  ResolvedSlotRuntime,
  VisionAdapter,
  VisionJsonRequest,
} from '../../server/providers/types';

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const mockVisionRuntime: ResolvedSlotRuntime = {
  slot: 'planning',
  protocol: 'gemini',
  baseUrl: 'https://mock.local',
  model: 'gemini-2.5-pro',
  apiKey: 'mock-key',
  imageEndpointMode: 'auto',
};

/**
 * Two-room fixture:
 * - R1: Compact master bedroom (2700 x 3000 mm = 8.1 m2) — tight enough that oversized generous
 *   furniture + optional desk triggers low score / conflict, while compact + sliding wardrobe lifts score.
 * - R2: Living room (4200 x 4000 mm = 16.8 m2) — spacious, used to verify non-target isolation.
 */
function buildCritiqueFixtureDoc(): BimDocument {
  return {
    meta: {
      project_name: 'PR4 VLM 闭环测试户型',
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 24.9,
      slab_height_mm: 2800,
      baseline_locked: true,
      scale_mm_per_px: 10,
    },
    base_structure: {
      walls: [
        { id: 'W1', start: [0, 0], end: [6900, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W2', start: [6900, 0], end: [6900, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W3', start: [2700, 4000], end: [6900, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W4', start: [0, 3000], end: [2700, 3000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W5', start: [0, 0], end: [0, 3000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W6', start: [2700, 0], end: [2700, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
      ],
      rooms: [
        {
          id: 'R1',
          original_label: '主卧',
          room_type: 'bedroom',
          elevation_mm: 0,
          polygon: [
            [0, 0],
            [2700, 0],
            [2700, 3000],
            [0, 3000],
          ],
          adjacent_room_ids: ['R2'],
        },
        {
          id: 'R2',
          original_label: '客厅',
          room_type: 'living',
          elevation_mm: 0,
          polygon: [
            [2700, 0],
            [6900, 0],
            [6900, 4000],
            [2700, 4000],
          ],
          adjacent_room_ids: ['R1'],
        },
      ],
      openings: [
        {
          id: 'WIN1',
          wall_id: 'W1',
          type: 'window',
          offset_from_start: 600,
          width: 1500,
          height: 1500,
          sill_height_ld: 900,
          swing_dir: null,
        },
        {
          id: 'D1',
          wall_id: 'W6',
          type: 'door',
          offset_from_start: 1900,
          width: 850,
          height: 2100,
          sill_height_ld: 0,
          swing_dir: 'left_in',
        },
      ],
      mep_nodes: [],
      beams: [],
    },
    design_proposals: [],
  };
}

function buildBaselineProposalState(doc: BimDocument) {
  const draft: DesignProposal = {
    proposal_id: 'prop_v2_pr4_test',
    proposal_name: '测试方案',
    design_rationale: '测试基线',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [],
  };
  const postTopology = compileFloorplanTopology(doc.base_structure, draft, doc.meta);
  const r1 = postTopology.rooms.find((r) => r.base_room_ids.includes('R1'))!;
  const r2 = postTopology.rooms.find((r) => r.base_room_ids.includes('R2'))!;

  const r1NorthSeg = r1.wall_segments.find((s) => s.cardinal_hint === 'N') || r1.wall_segments[0];
  const r1WestSeg = r1.wall_segments.find((s) => s.cardinal_hint === 'W') || r1.wall_segments[0];
  const r1SouthSeg = r1.wall_segments.find((s) => s.cardinal_hint === 'S') || r1.wall_segments[0];

  // Deliberately crowded R1 (generous 2000x2100 bed + 2400 swing wardrobe + optional desk on suboptimal wall)
  const roomIrs: Record<string, RoomSemanticLayoutIR> = {
    [r1.room_id]: {
      room_id: r1.room_id,
      selected_archetype_id: 'bedroom_master_classic',
      layout_rationale_zh: '主卧初始较拥挤布局',
      preferred_tier: 'generous',
      nodes: [
        {
          node_id: `${r1.room_id}_bed`,
          cluster_id: null,
          semantic_role: 'main_bed',
          block_name: 'BED_2000x2200',
          size_tier: 'generous',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: r1NorthSeg.segment_id,
            fallback_segment_ids: [r1WestSeg.segment_id],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
        {
          node_id: `${r1.room_id}_wardrobe`,
          cluster_id: null,
          semantic_role: 'main_wardrobe',
          block_name: 'WARDROBE_2400',
          size_tier: 'generous',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: r1SouthSeg.segment_id,
            fallback_segment_ids: [r1WestSeg.segment_id],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
        {
          node_id: `${r1.room_id}_opt_desk`,
          cluster_id: null,
          semantic_role: 'study_desk',
          block_name: 'DESK_1800',
          size_tier: 'generous',
          requirement_level: 'optional',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: r1WestSeg.segment_id,
            fallback_segment_ids: [],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
    [r2.room_id]: {
      room_id: r2.room_id,
      selected_archetype_id: 'living_standard_sofa_tv',
      layout_rationale_zh: '客厅标准会客布局',
      preferred_tier: 'standard',
      nodes: [
        {
          node_id: `${r2.room_id}_sofa`,
          cluster_id: 'living_straight_sofa_set',
          semantic_role: 'main_sofa',
          block_name: 'SOFA_3SEAT_2400',
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: null,
            fallback_segment_ids: [],
            along_wall_preference: 'center',
          },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    },
  };

  const solveResult = solveWholeProposalV2({ topology: postTopology, roomIrs });
  const solvedProposal: DesignProposal = {
    ...draft,
    furniture_blocks: solveResult.placements,
    room_semantic_irs: roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };
  const enrichedBase = enrichProposalWithConstructionPlans(
    doc.meta,
    doc.base_structure,
    solvedProposal,
    { preserveManualMep: false, focalAxes: solveResult.focal_axes }
  ).proposal;
  const auditReport = evaluateAutonomousProposalAudit({
    meta: doc.meta,
    base: doc.base_structure,
    proposal: enrichedBase,
    postTopology,
    roomIrs,
    solveResult,
  });
  const proposal: DesignProposal = {
    ...enrichedBase,
    audit_report: auditReport,
    room_semantic_irs: roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };

  return { postTopology, r1, r2, roomIrs, solveResult, auditReport, proposal };
}

async function main() {
  console.log('\nRunning Phase 4 VLM Visual Critique Loop & V2 Cutover Tests (PR #4)...\n');

  await test('VLM_CRITIQUE_PATCH_GEMINI_SCHEMA defines strict propertyOrdering & valid patch enum', () => {
    assert.ok(Array.isArray(VLM_CRITIQUE_PATCH_GEMINI_SCHEMA.propertyOrdering));
    assert.deepEqual(VLM_CRITIQUE_PATCH_GEMINI_SCHEMA.propertyOrdering, [
      'diagnosis_summary_zh',
      'should_apply_patch',
      'patches',
    ]);
    const patchItems = VLM_CRITIQUE_PATCH_GEMINI_SCHEMA.properties?.patches?.items;
    const actionEnum = patchItems?.properties?.action?.enum;
    assert.ok(Array.isArray(actionEnum));
    assert.ok(actionEnum.includes('reassign_wall_segment'));
    assert.ok(actionEnum.includes('swap_block_variant'));
    assert.ok(actionEnum.includes('drop_optional_node'));
  });

  await test('resolvePlannerEngineVersion defaults to v2 and preserves one-click v1 fallback', () => {
    assert.equal(resolvePlannerEngineVersion(undefined, undefined), 'v2');
    assert.equal(resolvePlannerEngineVersion(undefined, ''), 'v2');
    assert.equal(resolvePlannerEngineVersion(undefined, 'v2'), 'v2');
    assert.equal(resolvePlannerEngineVersion(undefined, 'v1'), 'v1');
    assert.equal(resolvePlannerEngineVersion('v1', 'v2'), 'v1');
    assert.equal(resolvePlannerEngineVersion('v2', 'v1'), 'v2');
  });

  await test('renderDiagnosticPlanPng overlays furniture, A* paths, sightlines, and red/orange conflicts', async () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);

    const syntheticAudit: AutonomousProposalAudit = {
      ...state.auditReport,
      hard_conflicts: [
        {
          id: 'hc_test_1',
          level: 'hard_conflict',
          room_id: state.r1.room_id,
          room_label: state.r1.label,
          rule_code: 'OBB_OVERLAP',
          winning_track: 'D',
          actual_mm: 0,
          standard_mm: 420,
          focus_point: [1200, 1500],
          dimension_line: { p1: [1000, 1500], p2: [1400, 1500], actualMm: 0, requiredMm: 420 },
          related_block_names: ['BED_2000x2200', 'WARDROBE_2400'],
          summary_zh: '床体与衣柜碰撞',
        },
      ],
      tight_warnings: [
        {
          id: 'tw_test_1',
          level: 'tight_warning',
          room_id: state.r1.room_id,
          room_label: state.r1.label,
          rule_code: 'CLR_FRONT',
          winning_track: 'C',
          actual_mm: 450,
          standard_mm: 550,
          focus_point: [1600, 2100],
          related_block_names: ['WARDROBE_2400'],
          summary_zh: '衣柜前通道偏紧',
        },
      ],
    };

    const { svg } = buildDiagnosticPlanSvg({
      base: doc.base_structure,
      proposal: state.proposal,
      postTopology: state.postTopology,
      auditReport: syntheticAudit,
      focusRoomIds: [state.r1.room_id],
      maxEdgePx: 1024,
    });
    assert.ok(svg.includes('data-layer="furniture"'));
    assert.ok(svg.includes('data-layer="astar_paths"'));
    assert.ok(svg.includes('data-layer="sightlines"'));
    assert.ok(svg.includes('data-layer="conflicts"'));
    assert.ok(svg.includes('HARD OBB_OVERLAP'));
    assert.ok(svg.includes('TIGHT CLR_FRONT'));
    assert.ok(svg.includes('[FOCUS]'));

    const png = await renderDiagnosticPlanPng({
      base: doc.base_structure,
      proposal: state.proposal,
      postTopology: state.postTopology,
      auditReport: syntheticAudit,
      focusRoomIds: [state.r1.room_id],
      maxEdgePx: 1024,
    });
    assert.equal(png.mimeType, 'image/png');
    assert.ok(png.width > 0 && png.width <= 1024);
    assert.ok(png.height > 0 && png.height <= 1024);
    const buf = Buffer.from(png.base64, 'base64');
    assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(buf.length > 1000);
  });

  await test('shouldTriggerVlmCritique gates strictly on supportsVision + (<78 or hard_conflicts)', () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);

    const healthyAudit: AutonomousProposalAudit = {
      ...state.auditReport,
      hard_conflicts: [],
      tight_warnings: [],
      practical_compromises: [],
      scores: {
        overall: 92,
        feasibility: 95,
        ergonomics: 90,
        circulation: 92,
        storage_efficiency: 90,
        daylight_sightline: 92,
      },
    };

    const noVision = shouldTriggerVlmCritique({
      supportsVision: false,
      postTopology: state.postTopology,
      auditReport: { ...healthyAudit, scores: { ...healthyAudit.scores, overall: 55 } },
    });
    assert.equal(noVision.shouldTrigger, false);

    const highScoreNoConflict = shouldTriggerVlmCritique({
      supportsVision: true,
      postTopology: state.postTopology,
      auditReport: healthyAudit,
    });
    assert.equal(highScoreNoConflict.shouldTrigger, false);

    const lowScoreWithVision = shouldTriggerVlmCritique({
      supportsVision: true,
      postTopology: state.postTopology,
      auditReport: { ...healthyAudit, scores: { ...healthyAudit.scores, overall: 72 } },
    });
    assert.equal(lowScoreWithVision.shouldTrigger, true);
    assert.ok(lowScoreWithVision.targetRoomIds.length > 0);
  });

  await test('applyVlmCritiquePatches blocks must_have deletion & non-target edits while applying valid patches', () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);
    const r1Id = state.r1.room_id;
    const r2Id = state.r2.room_id;

    const patchIr: VlmCritiquePatchIR = {
      diagnosis_summary_zh: '尝试删除核心床（应拦截）、删除可选书桌（应允许）、跨房间修改（应拦截）',
      should_apply_patch: true,
      patches: [
        {
          room_id: r1Id,
          action: 'drop_optional_node',
          node_id: `${r1Id}_bed`,
          reason_zh: '恶意尝试删除 must_have 床',
        },
        {
          room_id: r1Id,
          action: 'drop_optional_node',
          node_id: `${r1Id}_opt_desk`,
          reason_zh: '移除紧凑卧室可选书桌',
        },
        {
          room_id: r1Id,
          action: 'swap_block_variant',
          node_id: `${r1Id}_wardrobe`,
          replacement_block_name: 'WARDROBE_SLIDING_1200',
          reason_zh: '换为紧凑推拉门衣柜',
        },
        {
          room_id: r2Id,
          action: 'downgrade_size_tier',
          node_id: `${r2Id}_sofa`,
          size_tier: 'compact',
          reason_zh: '越界修改非目标房间',
        },
      ],
    };

    const res = applyVlmCritiquePatches({
      roomIrs: state.roomIrs,
      postTopology: state.postTopology,
      patchIr,
      allowedRoomIds: [r1Id],
    });

    assert.deepEqual(res.modifiedRoomIds, [r1Id]);
    assert.ok(
      res.rejectedActions.some((m) => m.includes('must_have')),
      'Must reject deletion of must_have node'
    );
    assert.ok(
      res.rejectedActions.some((m) => m.includes(r2Id)),
      'Must reject patch targeting non-allowed room'
    );
    const patchedR1 = res.patchedRoomIrs[r1Id];
    assert.ok(
      patchedR1.nodes.some((n) => n.node_id === `${r1Id}_bed`),
      'must_have bed MUST still exist'
    );
    assert.ok(
      !patchedR1.nodes.some((n) => n.node_id === `${r1Id}_opt_desk`),
      'optional desk should be dropped'
    );
    assert.equal(
      patchedR1.nodes.find((n) => n.node_id === `${r1Id}_wardrobe`)?.block_name,
      'WARDROBE_SLIDING_1200'
    );
  });

  await test('isCritiqueCandidateStrictlyBetter enforces strict monotonic non-regression', () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);
    const baseAudit = state.auditReport;

    const same: AutonomousProposalAudit = { ...baseAudit };
    assert.equal(isCritiqueCandidateStrictlyBetter(baseAudit, same), false);

    const lowerScore: AutonomousProposalAudit = {
      ...baseAudit,
      scores: { ...baseAudit.scores, overall: Math.max(0, baseAudit.scores.overall - 2) },
    };
    assert.equal(isCritiqueCandidateStrictlyBetter(baseAudit, lowerScore), false);

    const higherScoreSameHard: AutonomousProposalAudit = {
      ...baseAudit,
      scores: { ...baseAudit.scores, overall: Math.min(100, baseAudit.scores.overall + 5) },
    };
    assert.equal(isCritiqueCandidateStrictlyBetter(baseAudit, higherScoreSameHard), true);

    const higherScoreMoreHard: AutonomousProposalAudit = {
      ...baseAudit,
      hard_conflicts: [
        ...baseAudit.hard_conflicts,
        {
          id: 'extra_hc',
          level: 'hard_conflict',
          room_id: state.r1.room_id,
          room_label: state.r1.label,
          rule_code: 'OBB_OVERLAP',
          winning_track: 'D',
          focus_point: [500, 500],
          related_block_names: ['BED_2000x2200'],
          summary_zh: '新增硬冲突',
        },
      ],
      scores: { ...baseAudit.scores, overall: 99 },
    };
    assert.equal(isCritiqueCandidateStrictlyBetter(baseAudit, higherScoreMoreHard), false);
  });

  await test('runVlmCritiqueLoop automatically rolls back when VLM patch fails to beat baseline', async () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);
    const r1Id = state.r1.room_id;
    const forcedLowAudit: AutonomousProposalAudit = {
      ...state.auditReport,
      scores: { ...state.auditReport.scores, overall: 70 },
    };

    let vlmCalls = 0;
    const worsePatchAdapter: VisionAdapter = {
      id: 'mock-vlm-worse',
      resolveCapabilities: () => ({
        supportsVision: true,
        supportsStrictJsonSchema: true,
        supportsMultiImage: true,
        supportsThinking: false,
        maxImageEdgePx: 1024,
      }),
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        vlmCalls += 1;
        assert.ok(req.images && req.images.length === 1, 'Must attach diagnostic PNG');
        // No-op / worsening patch: keep oversized bed & swap wardrobe to an even bigger swing block
        const patch: VlmCritiquePatchIR = {
          diagnosis_summary_zh: '测试退化修补触发自动回滚',
          should_apply_patch: true,
          patches: [
            {
              room_id: r1Id,
              action: 'change_along_wall_preference',
              node_id: `${r1Id}_bed`,
              along_wall_preference: 'near_end',
              reason_zh: '移动到角落',
            },
          ],
        };
        return { data: patch as unknown as T, rawText: '{}', latencyMs: 5 };
      },
    };

    // Give baseline an artificially high score of 95 on a synthetic hard conflict? No:
    // use forcedLowAudit with overall=70, OR test with a baseline that has higher score than candidate:
    const highBaselineWithOneConflict: AutonomousProposalAudit = {
      ...forcedLowAudit,
      hard_conflicts: [
        {
          id: 'hc_synth',
          level: 'hard_conflict',
          room_id: r1Id,
          room_label: state.r1.label,
          rule_code: 'SYNTH_TEST',
          winning_track: 'C',
          focus_point: [1000, 1000],
          related_block_names: ['BED_2000x2200'],
          summary_zh: '测试用触发条件',
        },
      ],
      scores: { ...forcedLowAudit.scores, overall: 98 },
    };

    const res = await runVlmCritiqueLoop({
      document: doc,
      proposal: { ...state.proposal, audit_report: highBaselineWithOneConflict },
      postTopology: state.postTopology,
      roomIrs: state.roomIrs,
      solveResult: state.solveResult,
      auditReport: highBaselineWithOneConflict,
      runtime: mockVisionRuntime,
      visionAdapter: worsePatchAdapter,
    });

    assert.equal(vlmCalls, 1, 'Must run at most 1 VLM critique round');
    assert.equal(res.triggered, true);
    assert.equal(res.accepted, false);
    assert.equal(res.rolledBack, true);
    assert.deepEqual(
      res.proposal.furniture_blocks,
      state.proposal.furniture_blocks,
      'Rolled-back proposal must preserve original furniture_blocks untouched'
    );
  });

  await test('runVlmCritiqueLoop accepts strictly better patch and keeps non-target rooms untouched', async () => {
    const doc = buildCritiqueFixtureDoc();
    const state = buildBaselineProposalState(doc);
    const r1Id = state.r1.room_id;
    const r2Id = state.r2.room_id;
    const r2BlocksBefore = JSON.stringify(
      state.proposal.furniture_blocks.filter((b) => b.room_id === r2Id)
    );

    let vlmCalls = 0;
    const improvingAdapter: VisionAdapter = {
      id: 'mock-vlm-improve',
      resolveCapabilities: () => ({
        supportsVision: true,
        supportsStrictJsonSchema: true,
        supportsMultiImage: true,
        supportsThinking: false,
        maxImageEdgePx: 1024,
      }),
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        vlmCalls += 1;
        assert.ok(req.images && req.images.length === 1, 'Must send diagnostic PNG to VLM');
        const patch: VlmCritiquePatchIR = {
          diagnosis_summary_zh: '主卧净宽 2.7m，将 2.0m 大床与 2.4m 平开衣柜降档为 1.5m 床 + 1.2m 推拉门衣柜并移除可选大书桌以消除碰撞',
          should_apply_patch: true,
          patches: [
            {
              room_id: r1Id,
              action: 'swap_block_variant',
              node_id: `${r1Id}_bed`,
              replacement_block_name: 'BED_1500x2000',
              reason_zh: '将 2000mm 宽床调整为 1500mm 紧凑双人床',
            },
            {
              room_id: r1Id,
              action: 'swap_block_variant',
              node_id: `${r1Id}_wardrobe`,
              replacement_block_name: 'WARDROBE_SLIDING_1200',
              reason_zh: '替换为推拉门衣柜减少开门净距占用',
            },
            {
              room_id: r1Id,
              action: 'drop_optional_node',
              node_id: `${r1Id}_opt_desk`,
              reason_zh: '移除非必选大书桌释放主通道',
            },
          ],
        };
        return { data: patch as unknown as T, rawText: '{}', latencyMs: 6 };
      },
    };

    const res = await runVlmCritiqueLoop({
      document: doc,
      proposal: state.proposal,
      postTopology: state.postTopology,
      roomIrs: state.roomIrs,
      solveResult: state.solveResult,
      auditReport: state.auditReport,
      runtime: mockVisionRuntime,
      visionAdapter: improvingAdapter,
      scoreThreshold: 99, // ensure trigger on fixture
    });

    assert.equal(vlmCalls, 1, 'Must invoke VLM at most once');
    assert.equal(res.triggered, true);
    assert.equal(
      res.accepted,
      true,
      `Expected improved patch to be accepted (before=${res.beforeScore}/hard=${res.beforeHardConflicts}, after=${res.afterScore}/hard=${res.afterHardConflicts})`
    );
    assert.equal(res.rolledBack, false);
    assert.ok(res.afterScore > res.beforeScore, 'Accepted candidate must strictly increase overall score');
    assert.ok(res.afterHardConflicts <= res.beforeHardConflicts, 'Must not increase hard conflicts');

    const r2BlocksAfter = JSON.stringify(
      res.proposal.furniture_blocks.filter((b) => b.room_id === r2Id)
    );
    assert.equal(
      r2BlocksAfter,
      r2BlocksBefore,
      'Non-target room R2 furniture blocks must remain byte-for-byte untouched'
    );
  });

  await test('runSpatialPlanningV2 integrates Phase 4 VLM critique loop end-to-end with at most 1 extra VLM call', async () => {
    const doc = buildCritiqueFixtureDoc();
    let vlmCritiqueCalls = 0;

    const e2eVisionAdapter: VisionAdapter = {
      id: 'mock-e2e-vision',
      resolveCapabilities: () => ({
        supportsVision: true,
        supportsStrictJsonSchema: true,
        supportsMultiImage: true,
        supportsThinking: false,
        maxImageEdgePx: 1024,
      }),
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        if (req.progressLabel.includes('Stage 1')) {
          return {
            data: {
              strategy_summary_zh: '保留既有结构，优化主卧与客厅布置',
              demolish_actions: [],
              new_partitions: [],
              opening_modifications: [],
              room_function_overrides: [],
            } as unknown as T,
            rawText: '{}',
            latencyMs: 5,
          };
        }
        if (req.progressLabel.includes('VLM 视觉诊断')) {
          vlmCritiqueCalls += 1;
          return {
            data: {
              diagnosis_summary_zh: '当前布局在物理空间内已合理，无需进一步改动',
              should_apply_patch: false,
              patches: [],
            } as unknown as T,
            rawText: '{}',
            latencyMs: 5,
          };
        }
        const match = /房间 `([^`]+)`/.exec(req.promptText);
        const rid = match?.[1] || 'R1';
        const isBedroom = req.promptText.includes('主卧');
        const ir: RoomSemanticLayoutIR = isBedroom
          ? {
              room_id: rid,
              selected_archetype_id: 'bedroom_master_classic',
              layout_rationale_zh: '主卧布局',
              preferred_tier: 'generous',
              nodes: [
                {
                  node_id: `${rid}_bed`,
                  cluster_id: null,
                  semantic_role: 'main_bed',
                  block_name: 'BED_2000x2200',
                  size_tier: 'generous',
                  requirement_level: 'must_have',
                  wall_anchor: {
                    mode: 'flush_wall',
                    preferred_segment_id: null,
                    fallback_segment_ids: [],
                    along_wall_preference: 'center',
                  },
                  relative_constraints: [],
                },
                {
                  node_id: `${rid}_wardrobe`,
                  cluster_id: null,
                  semantic_role: 'main_wardrobe',
                  block_name: 'WARDROBE_2400',
                  size_tier: 'generous',
                  requirement_level: 'must_have',
                  wall_anchor: {
                    mode: 'flush_wall',
                    preferred_segment_id: null,
                    fallback_segment_ids: [],
                    along_wall_preference: 'center',
                  },
                  relative_constraints: [],
                },
              ],
              circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
            }
          : {
              room_id: rid,
              selected_archetype_id: 'living_standard_sofa_tv',
              layout_rationale_zh: '客厅布局',
              preferred_tier: 'standard',
              nodes: [
                {
                  node_id: `${rid}_sofa`,
                  cluster_id: 'living_straight_sofa_set',
                  semantic_role: 'main_sofa',
                  block_name: 'SOFA_3SEAT_2400',
                  size_tier: 'standard',
                  requirement_level: 'must_have',
                  wall_anchor: {
                    mode: 'flush_wall',
                    preferred_segment_id: null,
                    fallback_segment_ids: [],
                    along_wall_preference: 'center',
                  },
                  relative_constraints: [],
                },
              ],
              circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
            };
        return { data: ir as unknown as T, rawText: '{}', latencyMs: 5 };
      },
    };

    const res = await runSpatialPlanningV2({
      document: doc,
      runtime: mockVisionRuntime,
      visionAdapter: e2eVisionAdapter,
    });

    assert.equal(res.proposals.length, 1);
    assert.ok(res.vlmCritique !== undefined, 'vlmCritique result should be populated');
    assert.ok(vlmCritiqueCalls <= 1, `Expected at most 1 VLM critique call, got ${vlmCritiqueCalls}`);
    assert.equal(res.proposals[0].planner_engine, 'v2');
    assert.ok(res.proposals[0].audit_report, 'Proposal must carry audit_report');
  });

  console.log('\nAll Phase 4 VLM Visual Critique Loop & V2 Cutover tests passed!\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
