/**
 * Build4D Phase 4 — Optional Single-Round Autonomous VLM Visual Critique & Monotonic Patch Loop
 *
 * Implements PR #4 specification:
 *   - Triggers ONLY when `supportsVision === true` AND either:
 *       1) `auditReport.hard_conflicts.length > 0`, OR
 *       2) Overall score or a key public / master-bedroom score is `< 78`.
 *   - Runs at most ONE round (`maxRounds = 1`) of structured `VlmCritiquePatchIR` repair:
 *       1) Renders an annotated diagnostic PNG (`renderDiagnosticPlanPng`) showing post-renovation
 *          furniture, A* circulation paths, focal/portal sightlines, and red/orange conflict overlays.
 *       2) Requests structured semantic patches (`VlmCritiquePatchIR`, zero millimeter coordinates).
 *       3) Applies deterministic patches to ONLY target rooms (strictly forbidding `must_have` deletion)
 *          and re-solves ONLY modified rooms via `solveWholeProposalV2`.
 *       4) Re-runs Stage 4 construction sync & `evaluateAutonomousProposalAudit`.
 *       5) Monotonic non-regression guard: if the candidate does NOT strictly improve over the
 *          baseline (or introduces any new hard conflict), automatically rolls back to the original
 *          proposal byte-for-byte.
 */

import { Type, type Schema } from '@google/genai';
import type {
  AutonomousProposalAudit,
  BimDocument,
  DesignProposal,
} from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import {
  type AlongWallPreference,
  type RoomSemanticLayoutIR,
  type SemanticFurnitureNode,
  synthesizeFallbackNodesFromArchetype,
  validateAndRepairRoomSemanticIr,
} from '../../shared/spatialIrSchema';
import type {
  CompiledFloorplanTopology,
  CompiledRoomTopology,
} from '../../lib/topologyCompiler';
import { CLUSTER_TEMPLATES } from '../../lib/domain/clusterTemplates';
import { ROOM_ARCHETYPE_BY_ID } from '../../lib/domain/archetypeRegistry';
import {
  type WholeProposalSolveResultV2,
  solveWholeProposalV2,
} from '../../lib/solver/ergonomicSolverV2';
import { evaluateAutonomousProposalAudit } from '../../lib/autonomousAudit';
import { enrichProposalWithConstructionPlans } from '../../lib/constructionSync';
import type { ResolvedSlotRuntime, VisionAdapter } from '../providers/types';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import { renderDiagnosticPlanPng } from './planGridRenderer';

// ============================================================================
// Structured VlmCritiquePatchIR Contract (Dual-Protocol Gemini & OpenAI)
// ============================================================================

export const VLM_CRITIQUE_SCORE_THRESHOLD = 78;

export type VlmPatchActionKind =
  | 'reassign_wall_segment'
  | 'change_along_wall_preference'
  | 'downgrade_size_tier'
  | 'swap_block_variant'
  | 'switch_archetype'
  | 'drop_optional_node';

export interface VlmNodePatchAction {
  room_id: string;
  action: VlmPatchActionKind;
  node_id?: string | null;
  target_segment_id?: string | null;
  along_wall_preference?: AlongWallPreference | null;
  size_tier?: 'compact' | 'standard' | 'generous' | null;
  replacement_block_name?: string | null;
  target_archetype_id?: string | null;
  reason_zh: string;
}

export interface VlmCritiquePatchIR {
  diagnosis_summary_zh: string;
  should_apply_patch: boolean;
  patches: VlmNodePatchAction[];
}

export const VLM_CRITIQUE_PATCH_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    diagnosis_summary_zh: { type: Type.STRING },
    should_apply_patch: { type: Type.BOOLEAN },
    patches: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          room_id: { type: Type.STRING },
          action: {
            type: Type.STRING,
            enum: [
              'reassign_wall_segment',
              'change_along_wall_preference',
              'downgrade_size_tier',
              'swap_block_variant',
              'switch_archetype',
              'drop_optional_node',
            ],
          },
          node_id: { type: Type.STRING, nullable: true },
          target_segment_id: { type: Type.STRING, nullable: true },
          along_wall_preference: {
            type: Type.STRING,
            enum: ['center', 'near_start', 'near_end', 'near_window', 'away_from_door'],
            nullable: true,
          },
          size_tier: {
            type: Type.STRING,
            enum: ['compact', 'standard', 'generous'],
            nullable: true,
          },
          replacement_block_name: { type: Type.STRING, nullable: true },
          target_archetype_id: { type: Type.STRING, nullable: true },
          reason_zh: { type: Type.STRING },
        },
        propertyOrdering: [
          'room_id',
          'action',
          'node_id',
          'target_segment_id',
          'along_wall_preference',
          'size_tier',
          'replacement_block_name',
          'target_archetype_id',
          'reason_zh',
        ],
        required: ['room_id', 'action', 'reason_zh'],
      },
    },
  },
  propertyOrdering: ['diagnosis_summary_zh', 'should_apply_patch', 'patches'],
  required: ['diagnosis_summary_zh', 'should_apply_patch', 'patches'],
};

export const VLM_CRITIQUE_PATCH_OPENAI_JSON_HINT = `[OUTPUT JSON CONTRACT — Return ONLY a single valid JSON object with exact field names]
{
  "diagnosis_summary_zh": "基于诊断平面图的简明简体中文诊断结论",
  "should_apply_patch": true,
  "patches": [
    {
      "room_id": "R1",
      "action": "reassign_wall_segment",
      "node_id": "R1_wardrobe",
      "target_segment_id": "R1_W_W4_0",
      "along_wall_preference": null,
      "size_tier": null,
      "replacement_block_name": null,
      "target_archetype_id": null,
      "reason_zh": "将衣柜改贴西侧整面实墙以避开门扇扫掠区并打开通道净宽"
    }
  ]
}`;

export const VLM_CRITIQUE_SYSTEM_PROMPT = `You are a Principal Residential Spatial Layout Critic & Ergonomic Diagnostic Engineer.

You are inspecting an annotated 2D diagnostic floorplan PNG generated by a neuro-symbolic layout solver:
- Blue rectangles = placed furniture (thick cyan bar marks the front/+Y user-access side)
- Green dashed polylines = clear A* circulation walkways; Red dashed polylines = blocked walkways
- Blue dashed arrows = focal axes (sofa-TV, dining, headboard); Purple dashed arrows = portal sightlines
- Red rings / X marks = Tier-0 HARD CONFLICTS; Orange dashed rings = Tier-1 TIGHT WARNINGS

Your Mandate:
1. Output ZERO millimeter coordinates. Propose ONLY semantic IR patches using the exact \`room_id\`, \`node_id\`, \`segment_id\`, \`block_name\`, and \`archetype_id\` values listed in the prompt.
2. NEVER ask to delete a \`must_have\` core furniture node. Prefer wall reassignment, morphing to compact/sliding/banquette variants, or dropping truly \`optional\` items.
3. Only touch rooms listed in TARGET ROOMS. If the current layout is already near-optimal given physical room bounds, set \`should_apply_patch: false\` and \`patches: []\`.
4. Return strictly ONE valid JSON object matching the schema.`;

// ============================================================================
// Trigger Evaluation & Monotonic Comparison Helpers
// ============================================================================

export interface VlmCritiqueTriggerDecision {
  shouldTrigger: boolean;
  reason: string;
  targetRoomIds: string[];
  keyRoomScores: Record<string, number>;
}

function isKeyPublicOrMasterRoom(
  room: CompiledRoomTopology,
  allRooms: CompiledRoomTopology[]
): boolean {
  if (
    room.function_kind === 'living' ||
    room.function_kind === 'ldk' ||
    room.function_kind === 'dining'
  ) {
    return true;
  }
  const lbl = room.label || '';
  if (lbl.includes('主卧') || lbl.includes('客厅') || lbl.includes('客餐厅')) {
    return true;
  }
  if (room.function_kind === 'bedroom') {
    const bedrooms = allRooms.filter((r) => r.function_kind === 'bedroom');
    if (bedrooms.length > 0) {
      const largest = [...bedrooms].sort((a, b) => b.area_m2 - a.area_m2)[0];
      if (largest.room_id === room.room_id) return true;
    }
  }
  return false;
}

function estimateRoomDiagnosticScore(
  roomId: string,
  auditReport: AutonomousProposalAudit,
  solveResult?: WholeProposalSolveResultV2
): number {
  const hardCount = auditReport.hard_conflicts.filter((c) => c.room_id === roomId).length;
  const tightCount = auditReport.tight_warnings.filter((c) => c.room_id === roomId).length;
  const compCount = auditReport.practical_compromises.filter((c) => c.room_id === roomId).length;

  let score = 100 - hardCount * 28 - tightCount * 9 - compCount * 3;
  const roomSolve = solveResult?.room_results?.[roomId];
  if (roomSolve) {
    const energy = roomSolve.winning_detail.energy;
    if (energy.aStarHardDisconnectedCount > 0) score -= 18 * energy.aStarHardDisconnectedCount;
    if (energy.aStarComfortDisconnectedCount > 0) score -= 6 * energy.aStarComfortDisconnectedCount;
    if (energy.tier2AestheticAndAxisScore < 0.6) {
      score -= Math.round((0.6 - energy.tier2AestheticAndAxisScore) * 15);
    }
  }
  return Math.max(0, Math.min(100, Math.round(score * 10) / 10));
}

export function shouldTriggerVlmCritique(params: {
  supportsVision: boolean;
  postTopology: CompiledFloorplanTopology;
  auditReport: AutonomousProposalAudit;
  solveResult?: WholeProposalSolveResultV2;
  scoreThreshold?: number;
}): VlmCritiqueTriggerDecision {
  const {
    supportsVision,
    postTopology,
    auditReport,
    solveResult,
    scoreThreshold = VLM_CRITIQUE_SCORE_THRESHOLD,
  } = params;

  const keyRoomScores: Record<string, number> = {};
  for (const room of postTopology.rooms) {
    if (isKeyPublicOrMasterRoom(room, postTopology.rooms)) {
      keyRoomScores[room.room_id] = estimateRoomDiagnosticScore(
        room.room_id,
        auditReport,
        solveResult
      );
    }
  }

  if (!supportsVision) {
    return {
      shouldTrigger: false,
      reason: '当前模型槽位不支持视觉多模态输入（supportsVision=false），跳过 VLM 视觉诊断闭环',
      targetRoomIds: [],
      keyRoomScores,
    };
  }

  const hardConflictRoomIds = Array.from(
    new Set(auditReport.hard_conflicts.map((c) => c.room_id).filter(Boolean))
  );
  const lowKeyRoomIds = Object.entries(keyRoomScores)
    .filter(([, score]) => score < scoreThreshold)
    .sort((a, b) => a[1] - b[1])
    .map(([rid]) => rid);

  const overallLow = auditReport.scores.overall < scoreThreshold;
  const hasHardConflicts = hardConflictRoomIds.length > 0;
  const hasLowKeyRoom = lowKeyRoomIds.length > 0;

  if (!hasHardConflicts && !hasLowKeyRoom && !overallLow) {
    return {
      shouldTrigger: false,
      reason: `方案零硬冲突且综合/关键房间评分均 >= ${scoreThreshold}（综合 ${auditReport.scores.overall} 分），无需触发 VLM 修补`,
      targetRoomIds: [],
      keyRoomScores,
    };
  }

  // Prioritize: hard-conflict rooms -> low-scoring key rooms -> rooms with tight warnings
  const prioritized: string[] = [];
  const pushUnique = (rid: string) => {
    if (
      rid &&
      !prioritized.includes(rid) &&
      postTopology.rooms.some((r) => r.room_id === rid)
    ) {
      prioritized.push(rid);
    }
  };

  for (const rid of hardConflictRoomIds) pushUnique(rid);
  for (const rid of lowKeyRoomIds) pushUnique(rid);
  for (const w of auditReport.tight_warnings) pushUnique(w.room_id);
  if (prioritized.length === 0) {
    for (const rid of Object.keys(keyRoomScores)) pushUnique(rid);
  }
  if (prioritized.length === 0 && postTopology.rooms.length > 0) {
    pushUnique(postTopology.rooms[0].room_id);
  }

  const targetRoomIds = prioritized.slice(0, 3);
  const reasons: string[] = [];
  if (hasHardConflicts) reasons.push(`存在 ${auditReport.hard_conflicts.length} 项硬冲突`);
  if (hasLowKeyRoom) reasons.push(`关键公区/主卧评分低于 ${scoreThreshold}`);
  if (overallLow) reasons.push(`综合自评分 ${auditReport.scores.overall} < ${scoreThreshold}`);

  return {
    shouldTrigger: targetRoomIds.length > 0,
    reason: reasons.join('，'),
    targetRoomIds,
    keyRoomScores,
  };
}

/**
 * Monotonic non-regression comparator:
 * Candidate is accepted ONLY if:
 *   1) It does NOT introduce more hard conflicts than the baseline, AND
 *   2) Either hard conflicts strictly decreased (without hurting overall score),
 *      OR overall score strictly increased.
 */
export function isCritiqueCandidateStrictlyBetter(
  beforeAudit: AutonomousProposalAudit,
  afterAudit: AutonomousProposalAudit
): boolean {
  const beforeHard = beforeAudit.hard_conflicts.length;
  const afterHard = afterAudit.hard_conflicts.length;

  if (afterHard > beforeHard) return false;
  if (afterHard < beforeHard && afterAudit.scores.overall >= beforeAudit.scores.overall) {
    return true;
  }
  if (afterAudit.scores.overall > beforeAudit.scores.overall) {
    return true;
  }
  return false;
}

// ============================================================================
// Deterministic Patch Validation & Application
// ============================================================================

const VALID_ALONG_WALL_PREFS = new Set<AlongWallPreference>([
  'center',
  'near_start',
  'near_end',
  'near_window',
  'away_from_door',
]);

const VALID_TIERS = new Set<'compact' | 'standard' | 'generous'>([
  'compact',
  'standard',
  'generous',
]);

export interface ApplyVlmPatchesResult {
  patchedRoomIrs: Record<string, RoomSemanticLayoutIR>;
  modifiedRoomIds: string[];
  appliedActions: string[];
  rejectedActions: string[];
}

function cloneRoomIr(ir: RoomSemanticLayoutIR): RoomSemanticLayoutIR {
  return {
    ...ir,
    nodes: ir.nodes.map((n) => ({
      ...n,
      wall_anchor: {
        ...n.wall_anchor,
        fallback_segment_ids: [...n.wall_anchor.fallback_segment_ids],
      },
      facing_target: n.facing_target ? { ...n.facing_target } : n.facing_target,
      relative_constraints: n.relative_constraints.map((c) => ({ ...c })),
    })),
    circulation_intent: {
      ...ir.circulation_intent,
      primary_path_pairs: ir.circulation_intent.primary_path_pairs.map((p) => ({ ...p })),
    },
  };
}

function resolveTierBlockForNode(
  node: SemanticFurnitureNode,
  tier: 'compact' | 'standard' | 'generous'
): string {
  if (node.cluster_id && CLUSTER_TEMPLATES[node.cluster_id]) {
    const tpl = CLUSTER_TEMPLATES[node.cluster_id];
    const member = tpl.members.find((m) => m.semantic_role === node.semantic_role);
    if (member && CAD_BLOCK_LIBRARY[member.tiers[tier]]) {
      return member.tiers[tier];
    }
  }
  return node.block_name;
}

export function applyVlmCritiquePatches(params: {
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  postTopology: CompiledFloorplanTopology;
  patchIr: VlmCritiquePatchIR;
  allowedRoomIds?: string[];
}): ApplyVlmPatchesResult {
  const { roomIrs, postTopology, patchIr, allowedRoomIds } = params;
  const allowedSet = allowedRoomIds ? new Set(allowedRoomIds) : null;
  const roomById = new Map(postTopology.rooms.map((r) => [r.room_id, r]));

  const patchedRoomIrs: Record<string, RoomSemanticLayoutIR> = { ...roomIrs };
  const touchedRoomIds = new Set<string>();
  const appliedActions: string[] = [];
  const rejectedActions: string[] = [];

  if (!patchIr || !patchIr.should_apply_patch || !Array.isArray(patchIr.patches)) {
    return {
      patchedRoomIrs,
      modifiedRoomIds: [],
      appliedActions,
      rejectedActions,
    };
  }

  for (const rawPatch of patchIr.patches) {
    if (!rawPatch || typeof rawPatch.room_id !== 'string') continue;
    const roomId = rawPatch.room_id.trim();
    if (allowedSet && !allowedSet.has(roomId)) {
      rejectedActions.push(`忽略非目标房间 ${roomId} 的修补动作 ${rawPatch.action}`);
      continue;
    }
    const room = roomById.get(roomId);
    const existingIr = patchedRoomIrs[roomId];
    if (!room || !existingIr) {
      rejectedActions.push(`房间 ${roomId} 不存在或缺少语义 IR，忽略 ${rawPatch.action}`);
      continue;
    }

    const workingIr = touchedRoomIds.has(roomId) ? existingIr : cloneRoomIr(existingIr);
    const validSegmentIds = new Set(room.wall_segments.map((s) => s.segment_id));

    if (rawPatch.action === 'switch_archetype') {
      const archId = rawPatch.target_archetype_id?.trim() || '';
      const arch = ROOM_ARCHETYPE_BY_ID[archId];
      if (!arch) {
        rejectedActions.push(`未知房间原型 ${archId}，忽略 switch_archetype`);
        continue;
      }
      const targetTier =
        rawPatch.size_tier && VALID_TIERS.has(rawPatch.size_tier)
          ? rawPatch.size_tier
          : workingIr.preferred_tier;
      workingIr.selected_archetype_id = arch.archetype_id;
      workingIr.preferred_tier = targetTier;
      workingIr.nodes = synthesizeFallbackNodesFromArchetype(room, arch.archetype_id, targetTier);
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}: 切换原型至 ${arch.archetype_id} (${targetTier})`);
      continue;
    }

    const nodeId = rawPatch.node_id?.trim() || '';
    const nodeIdx = workingIr.nodes.findIndex((n) => n.node_id === nodeId);
    if (nodeIdx < 0) {
      rejectedActions.push(`房间 ${roomId} 未找到节点 ${nodeId}，忽略 ${rawPatch.action}`);
      continue;
    }
    const node = workingIr.nodes[nodeIdx];

    if (rawPatch.action === 'reassign_wall_segment') {
      const targetSegId = rawPatch.target_segment_id?.trim() || '';
      if (!validSegmentIds.has(targetSegId)) {
        rejectedActions.push(`房间 ${roomId} 无效墙段 ${targetSegId}，忽略 reassign_wall_segment`);
        continue;
      }
      const prevSeg = node.wall_anchor.preferred_segment_id;
      if (prevSeg && prevSeg !== targetSegId && !node.wall_anchor.fallback_segment_ids.includes(prevSeg)) {
        node.wall_anchor.fallback_segment_ids.unshift(prevSeg);
      }
      node.wall_anchor.mode = 'flush_wall';
      node.wall_anchor.preferred_segment_id = targetSegId;
      if (
        rawPatch.along_wall_preference &&
        VALID_ALONG_WALL_PREFS.has(rawPatch.along_wall_preference)
      ) {
        node.wall_anchor.along_wall_preference = rawPatch.along_wall_preference;
      }
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}.${nodeId}: 改贴墙段 ${targetSegId}`);
    } else if (rawPatch.action === 'change_along_wall_preference') {
      const pref = rawPatch.along_wall_preference;
      if (!pref || !VALID_ALONG_WALL_PREFS.has(pref)) {
        rejectedActions.push(`无效沿墙偏好 ${String(pref)}，忽略 change_along_wall_preference`);
        continue;
      }
      node.wall_anchor.along_wall_preference = pref;
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}.${nodeId}: 沿墙位置调整为 ${pref}`);
    } else if (rawPatch.action === 'downgrade_size_tier') {
      const nextTier =
        rawPatch.size_tier && VALID_TIERS.has(rawPatch.size_tier)
          ? rawPatch.size_tier
          : node.size_tier === 'generous'
            ? 'standard'
            : 'compact';
      node.size_tier = nextTier;
      node.block_name = resolveTierBlockForNode(node, nextTier);
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}.${nodeId}: 降档至 ${nextTier} (${node.block_name})`);
    } else if (rawPatch.action === 'swap_block_variant') {
      const nextBlock = rawPatch.replacement_block_name?.trim() || '';
      if (!CAD_BLOCK_LIBRARY[nextBlock]) {
        rejectedActions.push(`图块 ${nextBlock} 不在 CAD_BLOCK_LIBRARY 中，忽略 swap_block_variant`);
        continue;
      }
      node.block_name = nextBlock;
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}.${nodeId}: 替换图块为 ${nextBlock}`);
    } else if (rawPatch.action === 'drop_optional_node') {
      // RFC Section 1.2 Hard Invariant: NEVER delete a `must_have` core furniture node
      if (node.requirement_level === 'must_have') {
        rejectedActions.push(
          `红线拦截：严禁删除核心 must_have 节点 ${roomId}.${nodeId} (${node.block_name})`
        );
        continue;
      }
      workingIr.nodes.splice(nodeIdx, 1);
      patchedRoomIrs[roomId] = workingIr;
      touchedRoomIds.add(roomId);
      appliedActions.push(`${roomId}.${nodeId}: 裁剪可选节点 ${node.block_name}`);
    }
  }

  // Run deterministic schema validator on every modified room IR
  const modifiedRoomIds: string[] = [];
  for (const roomId of touchedRoomIds) {
    const room = roomById.get(roomId);
    if (!room) continue;
    const repaired = validateAndRepairRoomSemanticIr(patchedRoomIrs[roomId], room);
    patchedRoomIrs[roomId] = repaired.ir;
    modifiedRoomIds.push(roomId);
  }

  return {
    patchedRoomIrs,
    modifiedRoomIds,
    appliedActions,
    rejectedActions,
  };
}

// ============================================================================
// Prompt Builder & Single-Round Orchestrator
// ============================================================================

export function buildVlmCritiquePrompt(params: {
  postTopology: CompiledFloorplanTopology;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  auditReport: AutonomousProposalAudit;
  targetRoomIds: string[];
  clientBrief?: string;
}): string {
  const { postTopology, roomIrs, auditReport, targetRoomIds, clientBrief } = params;
  const targetSet = new Set(targetRoomIds);

  const roomSections = postTopology.rooms
    .filter((r) => targetSet.has(r.room_id))
    .map((room) => {
      const ir = roomIrs[room.room_id];
      const segLines = room.wall_segments
        .map(
          (s) =>
            `  - ${s.segment_id} (${s.cardinal_hint}, len=${Math.round(s.clear_length_mm)}mm, solid=${s.usable_for_tall_cabinet ? 'Y' : 'N'}, win=${s.has_window ? 'Y' : 'N'}, door=${s.has_door ? 'Y' : 'N'})`
        )
        .join('\n');
      const nodeLines = (ir?.nodes || [])
        .map(
          (n) =>
            `  - ${n.node_id}: ${n.block_name} [${n.requirement_level}, tier=${n.size_tier}, seg=${n.wall_anchor.preferred_segment_id || 'auto'}, along=${n.wall_anchor.along_wall_preference}]`
        )
        .join('\n');
      return `### TARGET ROOM ${room.room_id} (${room.label}, ${room.function_kind}, ${room.area_m2.toFixed(1)}m2)
Wall Segments:
${segLines || '  (none)'}
Current Semantic Nodes:
${nodeLines || '  (none)'}`;
    })
    .join('\n\n');

  const hardLines = auditReport.hard_conflicts
    .filter((c) => targetSet.has(c.room_id))
    .map((c) => `- [HARD] ${c.room_id} ${c.rule_code}: ${c.summary_zh}`)
    .join('\n');

  const tightLines = auditReport.tight_warnings
    .filter((c) => targetSet.has(c.room_id))
    .map((c) => `- [TIGHT] ${c.room_id} ${c.rule_code}: ${c.summary_zh}`)
    .join('\n');

  return `### DIAGNOSTIC AUDIT SUMMARY
- Overall Self-Score: ${auditReport.scores.overall}/100 (feasibility=${auditReport.scores.feasibility}, ergonomics=${auditReport.scores.ergonomics}, circulation=${auditReport.scores.circulation}, storage=${auditReport.scores.storage_efficiency}, daylight=${auditReport.scores.daylight_sightline})
- Target Rooms to Repair: ${targetRoomIds.join(', ')}
${clientBrief ? `- Client Brief: ${clientBrief}\n` : ''}
### DETECTED ISSUES IN TARGET ROOMS
${hardLines || '(No hard conflicts in target rooms)'}
${tightLines ? `\n${tightLines}` : ''}

### TARGET ROOM SEMANTIC TOPOLOGY & CURRENT NODES
${roomSections}

Inspect the attached diagnostic floorplan PNG and return a concise, high-impact \`VlmCritiquePatchIR\` JSON object (at most 1–4 targeted patches) to resolve conflicts or lift circulation/ergonomics without deleting any \`must_have\` node.`;
}

export interface VlmCritiqueLoopResult {
  triggered: boolean;
  accepted: boolean;
  rolledBack: boolean;
  reason: string;
  targetRoomIds: string[];
  beforeScore: number;
  afterScore: number;
  beforeHardConflicts: number;
  afterHardConflicts: number;
  llmCalls: number;
  appliedActions: string[];
  rejectedActions: string[];
  diagnosisSummaryZh?: string;
  proposal: DesignProposal;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  solveResult: WholeProposalSolveResultV2;
  auditReport: AutonomousProposalAudit;
  warnings: string[];
}

export async function runVlmCritiqueLoop(params: {
  document: BimDocument;
  proposal: DesignProposal;
  postTopology: CompiledFloorplanTopology;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  solveResult: WholeProposalSolveResultV2;
  auditReport: AutonomousProposalAudit;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  visionAdapter?: VisionAdapter;
  scoreThreshold?: number;
  onProgress?: (msg: string) => void;
}): Promise<VlmCritiqueLoopResult> {
  const {
    document,
    proposal,
    postTopology,
    roomIrs,
    solveResult,
    auditReport,
    clientBrief,
    runtime,
    visionAdapter = defaultVisionAdapter,
    scoreThreshold = VLM_CRITIQUE_SCORE_THRESHOLD,
    onProgress,
  } = params;

  const caps = visionAdapter.resolveCapabilities(runtime);
  const trigger = shouldTriggerVlmCritique({
    supportsVision: caps.supportsVision,
    postTopology,
    auditReport,
    solveResult,
    scoreThreshold,
  });

  const baseResult: VlmCritiqueLoopResult = {
    triggered: false,
    accepted: false,
    rolledBack: false,
    reason: trigger.reason,
    targetRoomIds: trigger.targetRoomIds,
    beforeScore: auditReport.scores.overall,
    afterScore: auditReport.scores.overall,
    beforeHardConflicts: auditReport.hard_conflicts.length,
    afterHardConflicts: auditReport.hard_conflicts.length,
    llmCalls: 0,
    appliedActions: [],
    rejectedActions: [],
    proposal,
    roomIrs,
    solveResult,
    auditReport,
    warnings: [],
  };

  if (!trigger.shouldTrigger) {
    return baseResult;
  }

  onProgress?.(
    `Phase 4：触发 1 轮 VLM 视觉诊断闭环（${trigger.reason}，目标房间：${trigger.targetRoomIds.join('、')}）...`
  );

  // 1. Render annotated diagnostic plan PNG
  let diagImage;
  try {
    diagImage = await renderDiagnosticPlanPng({
      base: document.base_structure,
      proposal,
      postTopology,
      auditReport,
      focusRoomIds: trigger.targetRoomIds,
      maxEdgePx: Math.min(1200, caps.maxImageEdgePx || 1200),
    });
  } catch (err) {
    const msg = `VLM 诊断图渲染失败，自动保留原方案：${err instanceof Error ? err.message : String(err)}`;
    return {
      ...baseResult,
      triggered: true,
      reason: msg,
      warnings: [msg],
    };
  }

  // 2. Single-round structured VLM critique call
  const promptText = buildVlmCritiquePrompt({
    postTopology,
    roomIrs,
    auditReport,
    targetRoomIds: trigger.targetRoomIds,
    clientBrief,
  });

  let patchIr: VlmCritiquePatchIR;
  try {
    const llmRes = await visionAdapter.invokeStructuredJson<VlmCritiquePatchIR>(runtime, {
      systemPrompt: VLM_CRITIQUE_SYSTEM_PROMPT,
      promptText,
      images: [
        {
          role: 'zoning_guide',
          base64: diagImage.base64,
          mimeType: diagImage.mimeType,
        },
      ],
      geminiSchema: VLM_CRITIQUE_PATCH_GEMINI_SCHEMA,
      openaiJsonHint: VLM_CRITIQUE_PATCH_OPENAI_JSON_HINT,
      thinkingMode: 'low',
      // 预留思考 + 诊断 JSON 的完整输出预算
      maxTokens: 8192,
      timeoutMs: 60_000,
      streamIdleTimeoutMs: 25_000,
      progressLabel: 'Phase 4 VLM 视觉诊断修补',
      onProgress,
    });
    patchIr = llmRes.data;
  } catch (err) {
    const msg = `VLM 视觉诊断调用异常，自动保留原方案：${err instanceof Error ? err.message : String(err)}`;
    return {
      ...baseResult,
      triggered: true,
      llmCalls: 1,
      reason: msg,
      warnings: [msg],
    };
  }

  // 3. Apply validated patches deterministically to target rooms only
  const patchResult = applyVlmCritiquePatches({
    roomIrs,
    postTopology,
    patchIr,
    allowedRoomIds: trigger.targetRoomIds,
  });

  if (patchResult.modifiedRoomIds.length === 0) {
    return {
      ...baseResult,
      triggered: true,
      llmCalls: 1,
      diagnosisSummaryZh: patchIr?.diagnosis_summary_zh,
      appliedActions: patchResult.appliedActions,
      rejectedActions: patchResult.rejectedActions,
      reason:
        patchIr?.should_apply_patch === false
          ? 'VLM 诊断确认当前方案已为物理极限最优，无需修补'
          : 'VLM 修补指令经红线校验后无有效变更，保留原方案',
      warnings: patchResult.rejectedActions,
    };
  }

  // 4. Isolated local re-solve ONLY for modified rooms
  const partialSolve = solveWholeProposalV2({
    topology: postTopology,
    roomIrs: patchResult.patchedRoomIrs,
    targetRoomIds: patchResult.modifiedRoomIds,
    existingBlocks: proposal.furniture_blocks || [],
  });

  const modifiedSet = new Set(patchResult.modifiedRoomIds);
  const mergedFocalAxes = [
    ...(proposal.focal_axes || []).filter((ax) => !modifiedSet.has(ax.room_id)),
    ...partialSolve.focal_axes,
  ];
  const mergedSolveResult: WholeProposalSolveResultV2 = {
    furniture_blocks: partialSolve.furniture_blocks,
    placements: partialSolve.placements,
    winning_track_by_room: {
      ...solveResult.winning_track_by_room,
      ...partialSolve.winning_track_by_room,
    },
    room_results: {
      ...solveResult.room_results,
      ...partialSolve.room_results,
    },
    focal_axes: mergedFocalAxes,
    solver_elapsed_ms: solveResult.solver_elapsed_ms + partialSolve.solver_elapsed_ms,
  };

  const candidateDraft: DesignProposal = {
    ...proposal,
    furniture_blocks: partialSolve.placements,
    room_semantic_irs: patchResult.patchedRoomIrs,
    focal_axes: mergedFocalAxes,
    planner_engine: 'v2',
  };

  // 5. Re-sync construction plans & re-evaluate autonomous 3-tier audit
  const candidateEnrichedBase = enrichProposalWithConstructionPlans(
    document.meta,
    document.base_structure,
    candidateDraft,
    { preserveManualMep: false, focalAxes: mergedFocalAxes }
  ).proposal;

  const candidateAudit = evaluateAutonomousProposalAudit({
    meta: document.meta,
    base: document.base_structure,
    proposal: candidateEnrichedBase,
    postTopology,
    roomIrs: patchResult.patchedRoomIrs,
    solveResult: mergedSolveResult,
  });

  const candidateProposal: DesignProposal = {
    ...candidateEnrichedBase,
    audit_report: candidateAudit,
    room_semantic_irs: patchResult.patchedRoomIrs,
    focal_axes: mergedFocalAxes,
    planner_engine: 'v2',
  };

  // 6. Strict monotonic non-regression acceptance gate
  const accepted = isCritiqueCandidateStrictlyBetter(auditReport, candidateAudit);
  if (!accepted) {
    const rollbackMsg = `VLM 修补后得分未超越原方案（${auditReport.scores.overall} -> ${candidateAudit.scores.overall}，硬冲突 ${auditReport.hard_conflicts.length} -> ${candidateAudit.hard_conflicts.length}），已自动回滚至原方案`;
    onProgress?.(`Phase 4：${rollbackMsg}`);
    return {
      ...baseResult,
      triggered: true,
      accepted: false,
      rolledBack: true,
      reason: rollbackMsg,
      afterScore: candidateAudit.scores.overall,
      afterHardConflicts: candidateAudit.hard_conflicts.length,
      llmCalls: 1,
      appliedActions: patchResult.appliedActions,
      rejectedActions: patchResult.rejectedActions,
      diagnosisSummaryZh: patchIr.diagnosis_summary_zh,
      warnings: [...patchResult.rejectedActions, rollbackMsg],
    };
  }

  const acceptMsg = `VLM 视觉修补已采纳：综合分 ${auditReport.scores.overall} -> ${candidateAudit.scores.overall}，硬冲突 ${auditReport.hard_conflicts.length} -> ${candidateAudit.hard_conflicts.length}`;
  onProgress?.(`Phase 4：${acceptMsg}`);

  return {
    triggered: true,
    accepted: true,
    rolledBack: false,
    reason: acceptMsg,
    targetRoomIds: trigger.targetRoomIds,
    beforeScore: auditReport.scores.overall,
    afterScore: candidateAudit.scores.overall,
    beforeHardConflicts: auditReport.hard_conflicts.length,
    afterHardConflicts: candidateAudit.hard_conflicts.length,
    llmCalls: 1,
    appliedActions: patchResult.appliedActions,
    rejectedActions: patchResult.rejectedActions,
    diagnosisSummaryZh: patchIr.diagnosis_summary_zh,
    proposal: candidateProposal,
    roomIrs: patchResult.patchedRoomIrs,
    solveResult: mergedSolveResult,
    auditReport: candidateAudit,
    warnings: patchResult.rejectedActions,
  };
}
