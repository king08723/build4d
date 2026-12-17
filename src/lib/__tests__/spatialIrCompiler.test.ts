import assert from 'node:assert/strict';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import {
  type MacroRenovationIR,
  type RoomSemanticLayoutIR,
  validateAndRepairMacroIr,
  validateAndRepairRoomSemanticIr,
} from '../../shared/spatialIrSchema';
import { compileFloorplanTopology } from '../topologyCompiler';
import {
  MACRO_RENOVATION_GEMINI_SCHEMA,
  compileMacroIrToStructure,
} from '../../server/services/macroRenovationPlanner';
import {
  ROOM_SEMANTIC_GEMINI_SCHEMA,
  runRoomSemanticPlanningStage,
  shouldUseZeroLlmFastPath,
} from '../../server/services/roomSemanticPlanner';
import {
  runRegenerateRoomV2,
  runSpatialPlanningV2,
} from '../../server/services/spatialPlannerV2';
import { resolvePlannerEngineVersion } from '../../server/services/spatialPlanner';
import type { ResolvedSlotRuntime, VisionAdapter, VisionJsonRequest } from '../../server/providers/types';

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const mockRuntime: ResolvedSlotRuntime = {
  slot: 'planning',
  protocol: 'gemini',
  baseUrl: 'https://mock.local',
  model: 'mock-planner-v2',
  apiKey: 'mock-key',
  imageEndpointMode: 'auto',
};

/**
 * 3-room apartment fixture:
 * - R1 (客厅 4000x4000 = 16m2): X=[0,4000], Y=[0,4000]
 * - R2 (主卧 3600x4000 = 14.4m2): X=[4000,7600], Y=[0,4000]
 * - R3 (走廊 1200x1200 = 1.44m2 < 2.0m2 fast path): X=[0,1200], Y=[4000,5200]
 */
function buildTestDoc(): BimDocument {
  return {
    meta: {
      project_name: 'PR2 测试户型',
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 31.84,
      slab_height_mm: 2800,
      baseline_locked: true,
      scale_mm_per_px: 10,
    },
    base_structure: {
      walls: [
        // Exterior perimeter (load-bearing)
        { id: 'W1', start: [0, 0], end: [7600, 0], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W2', start: [7600, 0], end: [7600, 4000], thickness: 200, is_load_bearing: true, demolishable: false },
        { id: 'W3', start: [0, 4000], end: [7600, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'W4', start: [0, 0], end: [0, 5200], thickness: 200, is_load_bearing: true, demolishable: false },
        // Interior demolishable partition between R1 and R2
        { id: 'W5', start: [4000, 0], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
        // Corridor walls
        { id: 'W6', start: [1200, 4000], end: [1200, 5200], thickness: 120, is_load_bearing: false, demolishable: true },
        { id: 'W7', start: [0, 5200], end: [1200, 5200], thickness: 200, is_load_bearing: true, demolishable: false },
        // Exterior non-load-bearing wall with window (to test window redline)
        { id: 'W8', start: [1200, 4000], end: [4000, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
      ],
      rooms: [
        {
          id: 'R1',
          original_label: '客厅',
          room_type: 'living',
          elevation_mm: 0,
          polygon: [
            [0, 0],
            [4000, 0],
            [4000, 4000],
            [0, 4000],
          ],
          adjacent_room_ids: ['R2', 'R3'],
        },
        {
          id: 'R2',
          original_label: '主卧',
          room_type: 'bedroom',
          elevation_mm: 0,
          polygon: [
            [4000, 0],
            [7600, 0],
            [7600, 4000],
            [4000, 4000],
          ],
          adjacent_room_ids: ['R1'],
        },
        {
          id: 'R3',
          original_label: '走廊',
          room_type: 'corridor',
          elevation_mm: 0,
          polygon: [
            [0, 4000],
            [1200, 4000],
            [1200, 5200],
            [0, 5200],
          ],
          adjacent_room_ids: ['R1'],
        },
      ],
      openings: [
        {
          id: 'WIN1',
          wall_id: 'W1',
          type: 'window',
          offset_from_start: 1000,
          width: 1800,
          height: 1500,
          sill_height_ld: 900,
          swing_dir: null,
        },
        {
          id: 'WIN2',
          wall_id: 'W8',
          type: 'window',
          offset_from_start: 500,
          width: 1200,
          height: 1500,
          sill_height_ld: 900,
          swing_dir: null,
        },
        {
          id: 'D1',
          wall_id: 'W5',
          type: 'door',
          offset_from_start: 2800,
          width: 900,
          height: 2100,
          sill_height_ld: 0,
          swing_dir: 'left_in',
        },
        {
          id: 'D2',
          wall_id: 'W3',
          type: 'door',
          offset_from_start: 150,
          width: 900,
          height: 2100,
          sill_height_ld: 0,
          swing_dir: 'right_in',
        },
      ],
      mep_nodes: [
        { id: 'MEP_SEW1', type: 'sewage_stack', center: [3500, 2000], radius: 150, movable: false },
      ],
      beams: [],
    },
    design_proposals: [],
  };
}

/**
 * 6-room floorplan fixture for testing pLimit(3) concurrency semaphore.
 */
function buildSixRoomDoc(): BimDocument {
  const rooms = [];
  const walls = [];
  for (let i = 0; i < 6; i++) {
    const x0 = i * 3500;
    const x1 = x0 + 3500;
    const y0 = 0;
    const y1 = 3500;
    rooms.push({
      id: `RM${i + 1}`,
      original_label: `卧室${i + 1}`,
      room_type: 'bedroom' as const,
      elevation_mm: 0,
      polygon: [
        [x0, y0] as [number, number],
        [x1, y0] as [number, number],
        [x1, y1] as [number, number],
        [x0, y1] as [number, number],
      ],
      adjacent_room_ids: [],
    });
    walls.push(
      { id: `WN_${i}`, start: [x0, y0] as [number, number], end: [x1, y0] as [number, number], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: `WS_${i}`, start: [x0, y1] as [number, number], end: [x1, y1] as [number, number], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: `WW_${i}`, start: [x0, y0] as [number, number], end: [x0, y1] as [number, number], thickness: 120, is_load_bearing: false, demolishable: true }
    );
  }
  walls.push({
    id: 'WE_LAST',
    start: [6 * 3500, 0] as [number, number],
    end: [6 * 3500, 3500] as [number, number],
    thickness: 200,
    is_load_bearing: true,
    demolishable: false,
  });

  return {
    meta: {
      project_name: '6房并发测试',
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 73.5,
      slab_height_mm: 2800,
      baseline_locked: true,
      scale_mm_per_px: 10,
    },
    base_structure: {
      walls,
      rooms,
      openings: [],
      mep_nodes: [],
      beams: [],
    },
    design_proposals: [],
  };
}

async function main() {
  console.log('\nRunning Spatial IR Compiler & Planner V2 Tests (PR #2)...\n');

  await test('Gemini schemas define strict propertyOrdering without dynamic keys', () => {
    assert.ok(Array.isArray(MACRO_RENOVATION_GEMINI_SCHEMA.propertyOrdering));
    assert.ok(Array.isArray(ROOM_SEMANTIC_GEMINI_SCHEMA.propertyOrdering));
    assert.equal(MACRO_RENOVATION_GEMINI_SCHEMA.propertyOrdering?.[0], 'strategy_summary_zh');
    assert.equal(ROOM_SEMANTIC_GEMINI_SCHEMA.propertyOrdering?.[0], 'room_id');
  });

  await test('resolvePlannerEngineVersion defaults to v2 and respects explicit / env v1 fallback', () => {
    assert.equal(resolvePlannerEngineVersion(undefined, undefined), 'v2');
    assert.equal(resolvePlannerEngineVersion(undefined, 'v2'), 'v2');
    assert.equal(resolvePlannerEngineVersion(undefined, 'v1'), 'v1');
    assert.equal(resolvePlannerEngineVersion('v2', 'v1'), 'v2');
    assert.equal(resolvePlannerEngineVersion('v1', 'v2'), 'v1');
  });

  await test('validateAndRepairMacroIr & compileMacroIrToStructure enforce load-bearing, window, and MEP redlines', () => {
    const doc = buildTestDoc();
    const maliciousIr: MacroRenovationIR = {
      strategy_summary_zh: '测试各类红线拦截与参数化 10mm 锚点编译',
      demolish_actions: [
        // Redline 1: load-bearing wall -> MUST be rejected
        { wall_id: 'W1', mode: 'full', start_ratio: null, end_ratio: null, reason_zh: '尝试拆承重墙' },
        // Redline 2: exterior window wall -> MUST be rejected
        { wall_id: 'W8', mode: 'full', start_ratio: null, end_ratio: null, reason_zh: '尝试拆外窗墙' },
        // Valid partial demolish on W5
        { wall_id: 'W5', mode: 'partial_span', start_ratio: 0.1, end_ratio: 0.6, reason_zh: '局部开敞' },
      ],
      new_partitions: [
        // Redline 3a: intersects WIN1 on W1 [1000..2800] -> MUST be rejected
        {
          temp_wall_id: 'NW_HIT_WIN',
          start_anchor: { anchor_kind: 'on_wall_ratio', wall_id: 'W1', ratio: 1800 / 7600 },
          end_anchor: { anchor_kind: 'on_wall_ratio', wall_id: 'W3', ratio: 1800 / 7600 },
          thickness_mm: 120,
          material: 'light_brick',
          purpose_zh: '穿越外窗测试',
        },
        // Redline 3b: passes straight through MEP_SEW1 at [3500, 2000] -> MUST be rejected
        {
          temp_wall_id: 'NW_HIT_MEP',
          start_anchor: { anchor_kind: 'on_wall_ratio', wall_id: 'W1', ratio: 3500 / 7600 },
          end_anchor: { anchor_kind: 'on_wall_ratio', wall_id: 'W3', ratio: 3500 / 7600 },
          thickness_mm: 120,
          material: 'light_brick',
          purpose_zh: '穿越排污立管测试',
        },
        // Valid partition anchored at X=5800 on W1 & projected onto W3
        {
          temp_wall_id: 'NW_VALID',
          start_anchor: { anchor_kind: 'on_wall_ratio', wall_id: 'W1', ratio: 5800 / 7600 },
          end_anchor: {
            anchor_kind: 'align_wall_endpoint',
            wall_id: 'W5',
            endpoint: 'end',
            project_onto_wall_id: 'W3',
          },
          thickness_mm: 118, // should snap to 120
          material: 'gypsum_board',
          purpose_zh: '合法轻质隔墙',
        },
      ],
      opening_modifications: [
        // Redline: add door in load-bearing wall -> MUST be rejected
        { action: 'add_door', target_wall_id: 'W1', anchor_mode: 'center', door_type: 'door', width_mm: 850 },
        // Redline: modify exterior window -> MUST be rejected
        { action: 'convert_to_sliding', target_wall_id: 'W1', target_opening_id: 'WIN1', width_mm: 1800 },
        // Valid: add door on NW_VALID
        { action: 'add_door', target_wall_id: 'NW_VALID', anchor_mode: 'center', door_type: 'door', width_mm: 850, swing_dir: 'left_in' },
        // Valid: convert interior door D1 to sliding
        { action: 'convert_to_sliding', target_wall_id: 'W5', target_opening_id: 'D1', width_mm: 1000 },
      ],
      room_function_overrides: [
        { base_room_id: 'R2', target_function: 'study', target_label_zh: '主卧兼书房' },
      ],
    };

    const repaired = validateAndRepairMacroIr(maliciousIr, doc.base_structure);
    assert.ok(repaired.rejected_actions.some((r) => r.includes('W1:load_bearing_forbidden')));
    assert.ok(repaired.rejected_actions.some((r) => r.includes('WIN1:window_protected')));

    const compiled = compileMacroIrToStructure(doc.base_structure, maliciousIr);
    assert.equal(compiled.demolished_walls.length, 1, 'Only W5 partial demolish should survive');
    assert.equal(compiled.demolished_walls[0].wall_id, 'W5');
    assert.equal(compiled.demolished_walls[0].segment[0][0] % 10, 0);
    assert.equal(compiled.demolished_walls[0].segment[0][1] % 10, 0);

    assert.equal(compiled.new_walls.length, 1, 'MEP-colliding NW_HIT_MEP must be rejected');
    assert.equal(compiled.new_walls[0].thickness, 120);
    assert.equal(compiled.new_walls[0].start[0] % 10, 0);
    assert.equal(compiled.new_walls[0].end[0] % 10, 0);
    assert.ok(compiled.rejected_actions.some((r) => r.includes('NW_HIT_WIN:intersects_window')));
    assert.ok(compiled.rejected_actions.some((r) => r.includes('hits_mep_MEP_SEW1')));
    assert.ok(compiled.rejected_actions.some((r) => r.includes('W8:exterior_window_protected')));

    assert.equal(compiled.new_openings.length, 2, 'New door on NW1 + D1 sliding conversion');
    assert.equal(compiled.new_openings[0].wall_id, compiled.new_walls[0].id);
    assert.equal(compiled.new_openings[1].type, 'sliding_door');
    assert.equal(compiled.room_function_overrides['R2']?.function_kind, 'study');
  });

  await test('validateAndRepairRoomSemanticIr repairs invalid archetype/blocks/segments and auto-synthesizes empty room', () => {
    const doc = buildTestDoc();
    const topo = compileFloorplanTopology(doc.base_structure, null, doc.meta);
    const bedroom = topo.rooms.find((r) => r.room_id === 'R2')!;

    const brokenRaw = {
      room_id: 'WRONG_ID',
      selected_archetype_id: 'non_existent_archetype',
      layout_rationale_zh: '',
      preferred_tier: 'ultra_mega',
      nodes: [
        {
          node_id: 'n1',
          cluster_id: 'unknown_cluster',
          semantic_role: 'bed',
          block_name: 'bed_1800x2000', // lowercase -> should normalize
          size_tier: 'standard',
          requirement_level: 'must_have',
          wall_anchor: {
            mode: 'flush_wall',
            preferred_segment_id: 'NON_EXISTENT_SEG',
            fallback_segment_ids: ['BAD_SEG'],
            along_wall_preference: 'center',
          },
          relative_constraints: [
            { relation: 'in_front_of', target_id: 'DANGLING_NODE', preferred_gap_mm: 500 },
          ],
        },
        {
          node_id: 'n2',
          block_name: 'TOTALLY_FAKE_BLOCK',
          wall_anchor: { mode: 'flush_wall', fallback_segment_ids: [], along_wall_preference: 'center' },
          relative_constraints: [],
        },
      ],
      circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
    };

    const repaired = validateAndRepairRoomSemanticIr(brokenRaw, bedroom);
    assert.equal(repaired.ir.room_id, 'R2');
    assert.equal(repaired.ir.nodes.length, 1);
    assert.equal(repaired.ir.nodes[0].block_name, 'BED_1800x2000');
    assert.ok(
      bedroom.wall_segments.some((s) => s.segment_id === repaired.ir.nodes[0].wall_anchor.preferred_segment_id),
      'preferred_segment_id must be repaired to a valid room wall segment'
    );
    assert.equal(repaired.ir.nodes[0].relative_constraints.length, 0, 'Dangling constraint must be pruned');

    // Empty LLM output for a normal bedroom -> auto-synthesizes fallback nodes
    const emptyRepaired = validateAndRepairRoomSemanticIr({ nodes: [] }, bedroom);
    assert.ok(emptyRepaired.ir.nodes.length > 0, 'Normal room must not remain empty after repair');
  });

  await test('roomSemanticPlanner applies <2.0m2 zero-LLM fast path and enforces pLimit(3) concurrency', async () => {
    const doc = buildTestDoc();
    const topo = compileFloorplanTopology(doc.base_structure, null, doc.meta);
    const corridor = topo.rooms.find((r) => r.room_id === 'R3')!;
    assert.equal(shouldUseZeroLlmFastPath(corridor), true, '1.44m2 corridor must use fast path');

    const calledRooms: string[] = [];
    const mockAdapter: VisionAdapter = {
      id: 'mock',
      resolveCapabilities: () => ({
        supportsVision: false,
        supportsStrictJsonSchema: true,
        supportsMultiImage: false,
        supportsThinking: false,
        maxImageEdgePx: 1024,
      }),
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        const match = /房间 `([^`]+)`/.exec(req.promptText);
        const rid = match?.[1] || 'unknown';
        calledRooms.push(rid);
        return {
          data: {
            room_id: rid,
            selected_archetype_id: 'bedroom_master_classic',
            layout_rationale_zh: `Mock 布局 ${rid}`,
            preferred_tier: 'standard',
            nodes: [],
            circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
          } as unknown as T,
          rawText: '{}',
          latencyMs: 5,
        };
      },
    };

    const stage2 = await runRoomSemanticPlanningStage({
      topology: topo,
      runtime: mockRuntime,
      visionAdapter: mockAdapter,
    });
    assert.ok(stage2.fastPathRoomIds.includes('R3'), 'R3 corridor must be in fastPathRoomIds');
    assert.ok(!calledRooms.includes('R3'), 'R3 corridor must NOT invoke LLM');
    assert.equal(stage2.roomIrs['R3'].nodes.length, 0, 'Tiny corridor stays unobstructed');

    // Verify pLimit(3) on 6-room floorplan
    const sixDoc = buildSixRoomDoc();
    const sixTopo = compileFloorplanTopology(sixDoc.base_structure, null, sixDoc.meta);
    let inFlight = 0;
    let maxInFlight = 0;
    const delayedAdapter: VisionAdapter = {
      id: 'mock-delayed',
      resolveCapabilities: mockAdapter.resolveCapabilities,
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        const match = /房间 `([^`]+)`/.exec(req.promptText);
        const rid = match?.[1] || 'unknown';
        return {
          data: {
            room_id: rid,
            selected_archetype_id: 'bedroom_master_classic',
            layout_rationale_zh: 'ok',
            preferred_tier: 'standard',
            nodes: [],
            circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
          } as unknown as T,
          rawText: '{}',
          latencyMs: 25,
        };
      },
    };

    const sixRes = await runRoomSemanticPlanningStage({
      topology: sixTopo,
      runtime: mockRuntime,
      visionAdapter: delayedAdapter,
      concurrency: 3,
    });
    assert.equal(sixRes.llmCallCount, 6);
    assert.ok(maxInFlight <= 3, `Expected max concurrency <= 3, got ${maxInFlight}`);
    assert.ok(maxInFlight >= 2, `Expected concurrent execution (>=2), got ${maxInFlight}`);
  });

  await test('runSpatialPlanningV2 end-to-end mock + runRegenerateRoomV2 strict non-target isolation', async () => {
    const doc = buildTestDoc();
    const stagesSeen: string[] = [];

    const mockAdapter: VisionAdapter = {
      id: 'mock-e2e',
      resolveCapabilities: () => ({
        supportsVision: false,
        supportsStrictJsonSchema: true,
        supportsMultiImage: false,
        supportsThinking: false,
        maxImageEdgePx: 1024,
      }),
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        if (req.progressLabel.includes('Stage 1')) {
          const macroIr: MacroRenovationIR = {
            strategy_summary_zh: '保留既有格局，优化客厅与主卧家具动线',
            demolish_actions: [],
            new_partitions: [],
            opening_modifications: [],
            room_function_overrides: [],
          };
          return { data: macroIr as unknown as T, rawText: '{}', latencyMs: 10 };
        }
        const match = /房间 `([^`]+)`/.exec(req.promptText);
        const rid = match?.[1] || 'R1';
        const isBedroom = req.promptText.includes('主卧');
        const roomIr: RoomSemanticLayoutIR = isBedroom
          ? {
              room_id: rid,
              selected_archetype_id: 'bedroom_master_classic',
              layout_rationale_zh: '主卧双人床与标准衣柜',
              preferred_tier: 'standard',
              nodes: [
                {
                  node_id: `${rid}_bed`,
                  cluster_id: 'sleep_master_double_bed',
                  semantic_role: 'main_bed',
                  block_name: 'BED_1800x2000',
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
            }
          : {
              room_id: rid,
              selected_archetype_id: 'living_standard_sofa_tv',
              layout_rationale_zh: '客厅沙发与茶几会客区',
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
        return { data: roomIr as unknown as T, rawText: '{}', latencyMs: 10 };
      },
    };

    const v2Res = await runSpatialPlanningV2({
      document: doc,
      runtime: mockRuntime,
      visionAdapter: mockAdapter,
      onStageChange: (stageId, status) => {
        if (status === 'completed') stagesSeen.push(stageId);
      },
    });

    assert.equal(v2Res.proposals.length, 1, 'V2 must strictly output proposalCount = 1');
    const proposal: DesignProposal = v2Res.proposals[0];
    assert.ok(proposal.furniture_blocks.length >= 4, 'Should materialize clusters across living + bedroom');
    assert.ok((proposal.post_rooms?.length ?? 0) >= 2, 'Should enrich post_rooms');
    assert.ok((proposal.mep_points?.length ?? 0) > 0, 'Should enrich A-05 mep_points');
    assert.ok(proposal.ceiling_plan, 'Should enrich A-06/07 ceiling_plan');
    assert.ok(proposal.paving_plan, 'Should enrich A-08 paving_plan');
    assert.deepEqual(stagesSeen, [
      'topology_compile',
      'macro_renovation',
      'room_semantic',
      'layout_solve',
      'construction_sync',
    ]);

    // Now test single-room regeneration on R2 (bedroom): R1 (living) blocks MUST remain 100% identical
    const r2Room = v2Res.postTopology.rooms.find((r) => r.base_room_ids.includes('R2'))!;
    const r1Room = v2Res.postTopology.rooms.find((r) => r.base_room_ids.includes('R1'))!;
    const r1BlocksBefore = JSON.stringify(
      proposal.furniture_blocks.filter((b) => b.room_id === r1Room.room_id || b.room_id === 'R1')
    );

    const regenAdapter: VisionAdapter = {
      id: 'mock-regen',
      resolveCapabilities: mockAdapter.resolveCapabilities,
      async invokeStructuredJson<T>(_rt: ResolvedSlotRuntime, req: VisionJsonRequest) {
        assert.ok(
          req.promptText.includes(r2Room.room_id),
          'Regeneration LLM call must only target the requested room'
        );
        const newBedroomIr: RoomSemanticLayoutIR = {
          room_id: r2Room.room_id,
          selected_archetype_id: 'bedroom_compact_tatami',
          layout_rationale_zh: '局部重生成为紧凑榻榻米布局',
          preferred_tier: 'compact',
          nodes: [
            {
              node_id: `${r2Room.room_id}_tatami`,
              cluster_id: 'sleep_tatami_study_combo',
              semantic_role: 'tatami_bed',
              block_name: 'TATAMI_BED_1500x2000',
              size_tier: 'compact',
              requirement_level: 'must_have',
              wall_anchor: {
                mode: 'flush_wall',
                preferred_segment_id: null,
                fallback_segment_ids: [],
                along_wall_preference: 'near_start',
              },
              relative_constraints: [],
            },
          ],
          circulation_intent: { primary_path_pairs: [], keep_window_access_clear: true },
        };
        return { data: newBedroomIr as unknown as T, rawText: '{}', latencyMs: 8 };
      },
    };

    const regenRes = await runRegenerateRoomV2({
      document: doc,
      proposal,
      targetRoomIds: ['R2'],
      runtime: mockRuntime,
      visionAdapter: regenAdapter,
    });

    assert.equal(regenRes.llmCallCount, 1, 'Single-room regen must invoke LLM only once');
    assert.deepEqual(regenRes.regeneratedRoomIds, [r2Room.room_id]);

    const r1BlocksAfter = JSON.stringify(
      regenRes.proposal.furniture_blocks.filter(
        (b) => b.room_id === r1Room.room_id || b.room_id === 'R1'
      )
    );
    assert.equal(
      r1BlocksAfter,
      r1BlocksBefore,
      'Non-target room furniture blocks MUST remain byte-for-byte untouched after single-room regeneration'
    );
    assert.ok(
      regenRes.proposal.furniture_blocks.some((b) => b.block_name === 'TATAMI_BED_1500x2000'),
      'Target room must contain newly regenerated furniture'
    );
  });

  console.log('\nAll Spatial IR Compiler & Planner V2 tests passed!\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
