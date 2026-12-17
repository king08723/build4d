/**
 * Build4D Spatial Planning V2 — Stage 2: Concurrent Per-Room Semantic Scene Graph Planner
 *
 * Implements:
 * 1. Closed-boundary per-room prompt builder (zero cross-room bleed, zero mm coordinates).
 * 2. Dual-protocol Gemini Schema / OpenAI JSON Hint for `RoomSemanticLayoutIR`.
 * 3. Zero-LLM deterministic fast path for `< 2.0m2` corridors & utility alcoves.
 * 4. `pLimit(3)` bounded concurrency semaphore to prevent BYOK HTTP 429 bursts.
 * 5. `targetRoomIds` isolated single-room regeneration support.
 */

import { Type, type Schema } from '@google/genai';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import {
  type RoomSemanticLayoutIR,
  synthesizeFallbackNodesFromArchetype,
  validateAndRepairRoomSemanticIr,
} from '../../shared/spatialIrSchema';
import {
  type CompiledFloorplanTopology,
  type CompiledRoomTopology,
  formatRoomTopologyForPrompt,
} from '../../lib/topologyCompiler';
import { CLUSTER_TEMPLATES } from '../../lib/domain/clusterTemplates';
import {
  type ArchetypeMatchCandidate,
  formatArchetypesForRoomPrompt,
  matchCandidateArchetypesForRoom,
} from '../../lib/domain/archetypeRegistry';
import type { ResolvedSlotRuntime, VisionAdapter } from '../providers/types';
import { defaultVisionAdapter } from '../providers/visionAdapter';

// ============================================================================
// Bounded Concurrency Limiter (pLimit)
// ============================================================================

export function createConcurrencyLimiter(concurrency: number) {
  const maxActive = Math.max(1, Math.floor(concurrency));
  let activeCount = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    activeCount = Math.max(0, activeCount - 1);
    const run = queue.shift();
    if (run) run();
  };

  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    if (activeCount >= maxActive) {
      await new Promise<void>((resolve) => {
        queue.push(resolve);
      });
    }
    activeCount += 1;
    try {
      return await task();
    } finally {
      next();
    }
  };
}

// ============================================================================
// Dual-Protocol Schemas & Prompts (Zero Millimeter Coordinates)
// ============================================================================

export const ROOM_SEMANTIC_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    room_id: { type: Type.STRING },
    selected_archetype_id: { type: Type.STRING },
    layout_rationale_zh: { type: Type.STRING },
    preferred_tier: {
      type: Type.STRING,
      enum: ['compact', 'standard', 'generous'],
    },
    nodes: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          node_id: { type: Type.STRING },
          cluster_id: { type: Type.STRING, nullable: true },
          semantic_role: { type: Type.STRING },
          block_name: { type: Type.STRING },
          size_tier: {
            type: Type.STRING,
            enum: ['compact', 'standard', 'generous'],
          },
          requirement_level: {
            type: Type.STRING,
            enum: ['must_have', 'optional'],
          },
          wall_anchor: {
            type: Type.OBJECT,
            properties: {
              mode: {
                type: Type.STRING,
                enum: ['flush_wall', 'freestanding_coupled'],
              },
              preferred_segment_id: { type: Type.STRING, nullable: true },
              fallback_segment_ids: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              along_wall_preference: {
                type: Type.STRING,
                enum: [
                  'center',
                  'near_start',
                  'near_end',
                  'near_window',
                  'away_from_door',
                ],
              },
            },
            propertyOrdering: [
              'mode',
              'preferred_segment_id',
              'fallback_segment_ids',
              'along_wall_preference',
            ],
            required: ['mode', 'fallback_segment_ids', 'along_wall_preference'],
          },
          facing_target: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              kind: {
                type: Type.STRING,
                enum: ['node', 'wall_segment', 'room_interior'],
              },
              target_id: { type: Type.STRING, nullable: true },
            },
            propertyOrdering: ['kind', 'target_id'],
            required: ['kind'],
          },
          relative_constraints: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                relation: {
                  type: Type.STRING,
                  enum: [
                    'opposite_aligned',
                    'in_front_of',
                    'flanking_left',
                    'flanking_right',
                    'adjacent_along_wall',
                    'perpendicular_corner',
                    'avoid_facing_portal',
                  ],
                },
                target_id: { type: Type.STRING },
                preferred_gap_mm: { type: Type.NUMBER, nullable: true },
              },
              propertyOrdering: ['relation', 'target_id', 'preferred_gap_mm'],
              required: ['relation', 'target_id'],
            },
          },
        },
        propertyOrdering: [
          'node_id',
          'cluster_id',
          'semantic_role',
          'block_name',
          'size_tier',
          'requirement_level',
          'wall_anchor',
          'facing_target',
          'relative_constraints',
        ],
        required: [
          'node_id',
          'semantic_role',
          'block_name',
          'size_tier',
          'requirement_level',
          'wall_anchor',
          'relative_constraints',
        ],
      },
    },
    circulation_intent: {
      type: Type.OBJECT,
      properties: {
        primary_path_pairs: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              from_id: { type: Type.STRING },
              to_id: { type: Type.STRING },
            },
            propertyOrdering: ['from_id', 'to_id'],
            required: ['from_id', 'to_id'],
          },
        },
        keep_window_access_clear: { type: Type.BOOLEAN },
        privacy_shield_from_portal_id: { type: Type.STRING, nullable: true },
      },
      propertyOrdering: [
        'primary_path_pairs',
        'keep_window_access_clear',
        'privacy_shield_from_portal_id',
      ],
      required: ['primary_path_pairs', 'keep_window_access_clear'],
    },
  },
  propertyOrdering: [
    'room_id',
    'selected_archetype_id',
    'layout_rationale_zh',
    'preferred_tier',
    'nodes',
    'circulation_intent',
  ],
  required: [
    'room_id',
    'selected_archetype_id',
    'layout_rationale_zh',
    'preferred_tier',
    'nodes',
    'circulation_intent',
  ],
};

export const ROOM_SEMANTIC_OPENAI_JSON_HINT = `[OUTPUT JSON CONTRACT — Return ONLY a single valid JSON object matching RoomSemanticLayoutIR]
{
  "room_id": "R1",
  "selected_archetype_id": "bedroom_master_classic",
  "layout_rationale_zh": "床头靠无窗实墙居中，主衣柜紧贴侧向长实墙，避开门扇开启范围",
  "preferred_tier": "standard",
  "nodes": [
    {
      "node_id": "R1_bed",
      "cluster_id": "sleep_master_double_bed",
      "semantic_role": "main_bed",
      "block_name": "BED_1800x2000",
      "size_tier": "standard",
      "requirement_level": "must_have",
      "wall_anchor": {
        "mode": "flush_wall",
        "preferred_segment_id": "R1_N_W1_0",
        "fallback_segment_ids": ["R1_W_W4_0"],
        "along_wall_preference": "center"
      },
      "facing_target": { "kind": "room_interior", "target_id": null },
      "relative_constraints": []
    }
  ],
  "circulation_intent": {
    "primary_path_pairs": [{ "from_id": "P_D1", "to_id": "R1_bed" }],
    "keep_window_access_clear": true,
    "privacy_shield_from_portal_id": null
  }
}`;

export const ROOM_SEMANTIC_SYSTEM_PROMPT = `You are a Principal Chinese Residential Interior Architect executing Stage 2 (Per-Room Semantic Layout Graph).

Core Mandates:
1. Closed-Boundary Room Scope: Plan ONLY the single target room provided. Never reference walls or portals outside this room.
2. ZERO Millimeter Coordinates: Output semantic wall anchors (\`segment_id\`), functional clusters (\`cluster_id\`), catalog \`block_name\`s, and relative spatial relations. The downstream deterministic geometric solver will compute exact coordinates.
3. Strict Engineering Hygiene:
   - Tall cabinets (wardrobes, fridges, tall kitchen units) MUST anchor to walls marked \`可高柜\` (solid windowless walls).
   - Bed headboards MUST anchor to walls marked \`可床头\`, avoiding windows and direct door drafts.
   - Toilets MUST anchor near walls with shortest \`排污\` distance (<= 1500mm); cooktops near \`烟道\` (<= 3500mm without crossing load-bearing walls).
   - Mark core functional items (bed, main wardrobe, sofa, dining table, sink, stove, fridge, toilet, vanity, shower) as \`must_have\`, and secondary items (nightstands, sideboard, accent chair) as \`optional\`.
4. Output ONLY a single valid JSON object matching RoomSemanticLayoutIR.`;

function collectCandidateBlocksForRoom(candidates: ArchetypeMatchCandidate[]): string {
  const blockNames = new Set<string>();
  for (const c of candidates) {
    for (const cid of [...c.archetype.required_clusters, ...c.archetype.optional_clusters]) {
      const tpl = CLUSTER_TEMPLATES[cid];
      if (!tpl) continue;
      for (const m of tpl.members) {
        blockNames.add(m.tiers.compact);
        blockNames.add(m.tiers.standard);
        blockNames.add(m.tiers.generous);
      }
      for (const mv of tpl.morph_variants) {
        for (const tierMap of Object.values(mv.member_replacements)) {
          blockNames.add(tierMap.compact);
          blockNames.add(tierMap.standard);
          blockNames.add(tierMap.generous);
        }
      }
    }
  }

  return Array.from(blockNames)
    .sort()
    .map((name) => {
      const def = CAD_BLOCK_LIBRARY[name];
      if (!def) return '';
      const flags: string[] = [];
      if (def.isTallCabinet) flags.push('高柜');
      if (def.isToilet) flags.push('排污<=1500');
      if (def.utilityNeeds?.requiresFlue) flags.push('烟道<=3500');
      if (def.wallBackedSeat) flags.push('靠墙卡座');
      const flagStr = flags.length > 0 ? ` [${flags.join(',')}]` : '';
      return `- ${def.block_name} (${def.label}, ${def.defaultWidth}x${def.defaultDepth}mm${flagStr})`;
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * Builds a strictly closed-boundary prompt for a single post-renovation room.
 */
export function buildRoomSemanticPrompt(params: {
  room: CompiledRoomTopology;
  candidates: ArchetypeMatchCandidate[];
  clientBrief?: string;
  macroStrategySummary?: string;
}): string {
  const { room, candidates, clientBrief, macroStrategySummary } = params;
  const roomTopologyText = formatRoomTopologyForPrompt(room);
  const archetypeText = formatArchetypesForRoomPrompt(candidates);
  const blockList = collectCandidateBlocksForRoom(candidates);

  const macroLine = macroStrategySummary
    ? `\n### 宏观拆改策略背景\n${macroStrategySummary}\n`
    : '';

  return `### 任务目标（Stage 2：单房间语义场景图规划）
仅针对房间 \`${room.room_id}\`（「${room.label}」）选择最契合的布局原型并输出家具语义锚点图 \`RoomSemanticLayoutIR\`。禁止输出任何毫米坐标。
${macroLine}
### 业主需求
${clientBrief || '注重实用储物、流畅动线与舒适采光。'}

### 本房间封闭几何拓扑（唯一合法的 segment_id / portal_id 来源）
${roomTopologyText}

### 匹配候选房间原型（优先择一并展开其功能簇）
${archetypeText}

### 本房间可选标准图块清单（必须严格使用以下 block_name）
${blockList || '（无特定图块限制，按原型默认图块选择）'}

### 输出要求
- \`room_id\` 必须严格为 "${room.room_id}"。
- \`selected_archetype_id\` 必须从上方候选原型中选择。
- \`wall_anchor.preferred_segment_id\` 与 \`fallback_segment_ids\` 必须严格来自上方墙段清单。
- 严格输出单个合法 JSON 对象。`;
}

// ============================================================================
// Zero-LLM Fast Path (< 2.0m2 Corridors & Utility Alcoves)
// ============================================================================

const FAST_PATH_FUNCTIONS = new Set(['corridor', 'storage', 'entry', 'balcony']);

/**
 * Returns true if the room qualifies for the zero-LLM deterministic fast path
 * (e.g., `< 2.0m2` corridors, small storage alcoves, or zero-wall pass-through zones).
 */
export function shouldUseZeroLlmFastPath(room: CompiledRoomTopology): boolean {
  if (room.wall_segments.length === 0) return true;
  if (room.area_m2 < 2.0 && FAST_PATH_FUNCTIONS.has(room.function_kind)) {
    return true;
  }
  return false;
}

/**
 * Generates a deterministic RoomSemanticLayoutIR without calling any LLM.
 * Used for `< 2.0m2` fast-path rooms and as a graceful fallback if a single room LLM call fails.
 */
export function buildDeterministicRoomSemanticIr(
  room: CompiledRoomTopology
): RoomSemanticLayoutIR {
  const topCandidate = matchCandidateArchetypesForRoom(room, { limit: 1 })[0];
  const archetypeId = topCandidate?.archetype.archetype_id ?? 'corridor_pure_passage';
  const tier = topCandidate?.recommended_tier ?? 'compact';

  const primary_path_pairs: Array<{ from_id: string; to_id: string }> = [];
  if (room.portals.length >= 2) {
    primary_path_pairs.push({
      from_id: room.portals[0].portal_id,
      to_id: room.portals[1].portal_id,
    });
  }

  // Tiny corridors (< 2.0m2) remain completely unobstructed
  if (room.area_m2 < 2.0 && room.function_kind === 'corridor') {
    return {
      room_id: room.room_id,
      selected_archetype_id: archetypeId,
      layout_rationale_zh: '紧凑交通过道（<2.0m2），保持纯通行净宽无家具阻挡。',
      preferred_tier: 'compact',
      nodes: [],
      circulation_intent: {
        primary_path_pairs,
        keep_window_access_clear: true,
        privacy_shield_from_portal_id: null,
      },
    };
  }

  const nodes = synthesizeFallbackNodesFromArchetype(room, archetypeId, tier);
  // For tiny (< 2.0m2) utility/entry/storage alcoves, keep at most 1 compact anchor node
  const finalNodes = room.area_m2 < 2.0 ? nodes.slice(0, 1) : nodes;

  return {
    room_id: room.room_id,
    selected_archetype_id: archetypeId,
    layout_rationale_zh:
      room.area_m2 < 2.0
        ? `紧凑功能区（${room.area_m2}m2），规则快路径自动配置核心紧凑构件。`
        : topCandidate?.archetype.design_note_zh || `按 ${archetypeId} 原型确定性布置。`,
    preferred_tier: tier,
    nodes: finalNodes,
    circulation_intent: {
      primary_path_pairs,
      keep_window_access_clear: true,
      privacy_shield_from_portal_id: null,
    },
  };
}

// ============================================================================
// Stage 2 Concurrent Orchestrator
// ============================================================================

export interface RunRoomSemanticStageResult {
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  llmCallCount: number;
  fastPathRoomIds: string[];
  warnings: string[];
}

export async function runRoomSemanticPlanningStage(params: {
  topology: CompiledFloorplanTopology;
  clientBrief?: string;
  macroStrategySummary?: string;
  runtime: ResolvedSlotRuntime;
  visionAdapter?: VisionAdapter;
  /** When provided, only plan these room IDs and preserve existingRoomIrs untouched */
  targetRoomIds?: string[];
  existingRoomIrs?: Record<string, RoomSemanticLayoutIR>;
  /** Bounded LLM concurrency (default: 3) */
  concurrency?: number;
  onRoomProgress?: (info: {
    roomId: string;
    label: string;
    completed: number;
    total: number;
    fastPath: boolean;
  }) => void;
}): Promise<RunRoomSemanticStageResult> {
  const {
    topology,
    clientBrief,
    macroStrategySummary,
    runtime,
    visionAdapter = defaultVisionAdapter,
    targetRoomIds,
    existingRoomIrs,
    concurrency = 3,
    onRoomProgress,
  } = params;

  const roomIrs: Record<string, RoomSemanticLayoutIR> = {
    ...(existingRoomIrs || {}),
  };
  const targetSet =
    targetRoomIds && targetRoomIds.length > 0 ? new Set(targetRoomIds) : null;

  const roomsToPlan = targetSet
    ? topology.rooms.filter((r) => targetSet.has(r.room_id))
    : topology.rooms;

  const total = roomsToPlan.length;
  let completed = 0;
  let llmCallCount = 0;
  const fastPathRoomIds: string[] = [];
  const warnings: string[] = [];

  const limit = createConcurrencyLimiter(concurrency);

  await Promise.all(
    roomsToPlan.map((room) =>
      limit(async () => {
        if (shouldUseZeroLlmFastPath(room)) {
          roomIrs[room.room_id] = buildDeterministicRoomSemanticIr(room);
          fastPathRoomIds.push(room.room_id);
          completed += 1;
          onRoomProgress?.({
            roomId: room.room_id,
            label: room.label,
            completed,
            total,
            fastPath: true,
          });
          return;
        }

        const candidates = matchCandidateArchetypesForRoom(room, { limit: 4 });
        const promptText = buildRoomSemanticPrompt({
          room,
          candidates,
          clientBrief,
          macroStrategySummary,
        });

        try {
          llmCallCount += 1;
          const res = await visionAdapter.invokeStructuredJson<RoomSemanticLayoutIR>(runtime, {
            systemPrompt: ROOM_SEMANTIC_SYSTEM_PROMPT,
            promptText,
            geminiSchema: ROOM_SEMANTIC_GEMINI_SCHEMA,
            openaiJsonHint: ROOM_SEMANTIC_OPENAI_JSON_HINT,
            thinkingMode: 'off',
            // 兼容部分推理模型在 minimal 思考下仍消耗较多 token，避免正文 JSON 被截空
            maxTokens: 8192,
            timeoutMs: 60_000,
            streamIdleTimeoutMs: 25_000,
            progressLabel: `Stage 2 单房语义规划(${room.label})`,
          });

          const repaired = validateAndRepairRoomSemanticIr(res.data, room);
          roomIrs[room.room_id] = repaired.ir;
          warnings.push(...repaired.warnings);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          warnings.push(`房间 ${room.room_id}（「${room.label}」）LLM 规划失败，已降级为原型规则布局：${msg}`);
          roomIrs[room.room_id] = buildDeterministicRoomSemanticIr(room);
        }

        completed += 1;
        onRoomProgress?.({
          roomId: room.room_id,
          label: room.label,
          completed,
          total,
          fastPath: false,
        });
      })
    )
  );

  return {
    roomIrs,
    llmCallCount,
    fastPathRoomIds,
    warnings,
  };
}
