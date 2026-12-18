/**
 * Build4D Neuro-Symbolic Spatial Planning V2 — Intermediate Representation (IR) Contracts
 *
 * Strictly implements frozen interfaces from Sections 3.3 & 3.4 of
 * `docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md`.
 *
 * Pure TypeScript (zero Node.js dependencies; shared by server & browser).
 */

import type { BaseStructure, RoomFunctionKind } from './bimSchema';
import { CAD_BLOCK_LIBRARY, type CatalogSizeTier } from './cadBlocks';
import type { CompiledRoomTopology, SemanticWallSegment } from '../lib/topologyCompiler';
import { CLUSTER_TEMPLATES } from '../lib/domain/clusterTemplates';
import {
  ROOM_ARCHETYPE_BY_ID,
  matchCandidateArchetypesForRoom,
} from '../lib/domain/archetypeRegistry';

// ============================================================================
// Stage 1: Macro Renovation & Zoning IR (RFC Section 3.3)
// ============================================================================

export interface ParametricWallPointAnchor {
  anchor_kind: 'on_wall_ratio' | 'align_wall_endpoint';
  wall_id: string;
  /** on_wall_ratio 时取值 0..1 */
  ratio?: number | null;
  offset_mm?: number | null;
  /** align_wall_endpoint 时取值 'start' | 'end' */
  endpoint?: 'start' | 'end' | null;
  /** align_wall_endpoint 时正交投射到的目标墙 ID */
  project_onto_wall_id?: string | null;
}

export interface MacroDemolishAction {
  wall_id: string;
  mode: 'full' | 'partial_span';
  start_ratio?: number | null;
  end_ratio?: number | null;
  reason_zh: string;
}

export interface MacroNewPartition {
  temp_wall_id: string;
  start_anchor: ParametricWallPointAnchor;
  end_anchor: ParametricWallPointAnchor;
  thickness_mm: number;
  material: 'light_brick' | 'gypsum_board' | 'glass_partition';
  purpose_zh: string;
}

export interface MacroOpeningModification {
  action: 'add_door' | 'convert_to_sliding' | 'flip_swing' | 'close_opening';
  target_wall_id: string;
  target_opening_id?: string | null;
  anchor_mode?: 'center' | 'offset_from_start' | 'offset_from_end' | null;
  offset_mm?: number | null;
  door_type?: 'door' | 'sliding_door' | 'archway' | null;
  width_mm?: number | null;
  swing_dir?: 'left_in' | 'right_in' | 'left_out' | 'right_out' | null;
}

export interface MacroRoomFunctionOverride {
  base_room_id: string;
  target_function: RoomFunctionKind;
  target_label_zh: string;
}

export interface MacroRenovationIR {
  strategy_summary_zh: string;
  demolish_actions: MacroDemolishAction[];
  new_partitions: MacroNewPartition[];
  opening_modifications: MacroOpeningModification[];
  room_function_overrides: MacroRoomFunctionOverride[];
}

// ============================================================================
// Stage 2: Per-Room Semantic Scene Graph IR (RFC Section 3.4)
// ============================================================================

export type RelativeRelationKind =
  | 'opposite_aligned'
  | 'in_front_of'
  | 'flanking_left'
  | 'flanking_right'
  | 'adjacent_along_wall'
  | 'perpendicular_corner'
  | 'avoid_facing_portal';

export type AlongWallPreference =
  | 'center'
  | 'near_start'
  | 'near_end'
  | 'near_window'
  | 'away_from_door';

export interface SemanticWallAnchor {
  mode: 'flush_wall' | 'freestanding_coupled';
  preferred_segment_id?: string | null;
  fallback_segment_ids: string[];
  along_wall_preference: AlongWallPreference;
}

export interface SemanticFacingTarget {
  kind: 'node' | 'wall_segment' | 'room_interior';
  target_id?: string | null;
}

export interface SemanticRelativeConstraint {
  relation: RelativeRelationKind;
  target_id: string;
  preferred_gap_mm?: number | null;
}

export interface SemanticFurnitureNode {
  node_id: string;
  cluster_id?: string | null;
  semantic_role: string;
  block_name: string;
  size_tier: 'compact' | 'standard' | 'generous';
  requirement_level: 'must_have' | 'optional';
  wall_anchor: SemanticWallAnchor;
  facing_target?: SemanticFacingTarget | null;
  relative_constraints: SemanticRelativeConstraint[];
}

export interface CirculationIntent {
  primary_path_pairs: Array<{ from_id: string; to_id: string }>;
  keep_window_access_clear: boolean;
  privacy_shield_from_portal_id?: string | null;
}

export interface RoomSemanticLayoutIR {
  room_id: string;
  selected_archetype_id: string;
  layout_rationale_zh: string;
  preferred_tier: 'compact' | 'standard' | 'generous';
  nodes: SemanticFurnitureNode[];
  circulation_intent: CirculationIntent;
}

// ============================================================================
// Validation & Deterministic Repair Helpers
// ============================================================================

const VALID_ROOM_FUNCTIONS = new Set<RoomFunctionKind>([
  'living',
  'dining',
  'ldk',
  'bedroom',
  'study',
  'kitchen',
  'bathroom',
  'balcony',
  'entry',
  'corridor',
  'storage',
]);

const VALID_PARTITION_MATERIALS = new Set<MacroNewPartition['material']>([
  'light_brick',
  'gypsum_board',
  'glass_partition',
]);

const VALID_OPENING_ACTIONS = new Set<MacroOpeningModification['action']>([
  'add_door',
  'convert_to_sliding',
  'flip_swing',
  'close_opening',
]);

const VALID_ANCHOR_MODES = new Set<NonNullable<MacroOpeningModification['anchor_mode']>>([
  'center',
  'offset_from_start',
  'offset_from_end',
]);

const VALID_DOOR_TYPES = new Set<NonNullable<MacroOpeningModification['door_type']>>([
  'door',
  'sliding_door',
  'archway',
]);

const VALID_SWING_DIRS = new Set<NonNullable<MacroOpeningModification['swing_dir']>>([
  'left_in',
  'right_in',
  'left_out',
  'right_out',
]);

const VALID_SIZE_TIERS = new Set<CatalogSizeTier>(['compact', 'standard', 'generous']);

const VALID_ALONG_WALL_PREFS = new Set<AlongWallPreference>([
  'center',
  'near_start',
  'near_end',
  'near_window',
  'away_from_door',
]);

const VALID_RELATIVE_RELATIONS = new Set<RelativeRelationKind>([
  'opposite_aligned',
  'in_front_of',
  'flanking_left',
  'flanking_right',
  'adjacent_along_wall',
  'perpendicular_corner',
  'avoid_facing_portal',
]);

const WINDOW_OPENING_TYPES = new Set(['window', 'bay_window', 'french_window']);

const SNAP_PARTITION_THICKNESSES = [100, 120, 150, 180, 200];

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function asFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function snapPartitionThickness(raw: unknown, material: MacroNewPartition['material']): number {
  const n = asFiniteNumber(raw);
  if (n === null) {
    return material === 'glass_partition' ? 100 : 120;
  }
  let best = SNAP_PARTITION_THICKNESSES[0];
  let bestDiff = Math.abs(n - best);
  for (const candidate of SNAP_PARTITION_THICKNESSES) {
    const diff = Math.abs(n - candidate);
    if (diff < bestDiff) {
      best = candidate;
      bestDiff = diff;
    }
  }
  return best;
}

function resolveBlockNameCaseInsensitive(rawName: string): string | null {
  if (CAD_BLOCK_LIBRARY[rawName]) return rawName;
  const upper = rawName.trim().toUpperCase();
  if (CAD_BLOCK_LIBRARY[upper]) return upper;
  for (const key of Object.keys(CAD_BLOCK_LIBRARY)) {
    if (key.toUpperCase() === upper) return key;
  }
  return null;
}

// ============================================================================
// validateAndRepairMacroIr
// ============================================================================

export interface MacroIrRepairResult {
  ir: MacroRenovationIR;
  warnings: string[];
  rejected_actions: string[];
}

function repairWallPointAnchor(
  raw: unknown,
  validWallIds: Set<string>
): ParametricWallPointAnchor | null {
  if (!isRecord(raw)) return null;
  const wallId = typeof raw.wall_id === 'string' ? raw.wall_id.trim() : '';
  if (!wallId || !validWallIds.has(wallId)) return null;

  const kind =
    raw.anchor_kind === 'align_wall_endpoint' ? 'align_wall_endpoint' : 'on_wall_ratio';

  if (kind === 'align_wall_endpoint') {
    const endpoint: 'start' | 'end' = raw.endpoint === 'end' ? 'end' : 'start';
    const projRaw =
      typeof raw.project_onto_wall_id === 'string' ? raw.project_onto_wall_id.trim() : '';
    const projectOnto = projRaw && validWallIds.has(projRaw) ? projRaw : null;
    const offset = asFiniteNumber(raw.offset_mm);
    return {
      anchor_kind: 'align_wall_endpoint',
      wall_id: wallId,
      ratio: null,
      offset_mm: offset !== null ? Math.round(clamp(offset, -5000, 5000)) : null,
      endpoint,
      project_onto_wall_id: projectOnto,
    };
  }

  const ratioRaw = asFiniteNumber(raw.ratio);
  const ratio = clamp(ratioRaw ?? 0.5, 0, 1);
  const offset = asFiniteNumber(raw.offset_mm);
  return {
    anchor_kind: 'on_wall_ratio',
    wall_id: wallId,
    ratio: Number(ratio.toFixed(4)),
    offset_mm: offset !== null ? Math.round(clamp(offset, -5000, 5000)) : null,
    endpoint: null,
    project_onto_wall_id: null,
  };
}

/**
 * Deterministically validates and repairs a raw Stage 1 MacroRenovationIR payload
 * against the locked BaseStructure, enforcing structural & window redlines.
 */
export function validateAndRepairMacroIr(
  raw: unknown,
  base: BaseStructure
): MacroIrRepairResult {
  const warnings: string[] = [];
  const rejected_actions: string[] = [];
  const obj = isRecord(raw) ? raw : {};

  const wallById = new Map(base.walls.map((w) => [w.id, w]));
  const validBaseWallIds = new Set(base.walls.map((w) => w.id));
  const openingById = new Map((base.openings || []).map((o) => [o.id, o]));
  const validBaseRoomIds = new Set(base.rooms.map((r) => r.id));

  const strategy_summary_zh =
    typeof obj.strategy_summary_zh === 'string' && obj.strategy_summary_zh.trim()
      ? obj.strategy_summary_zh.trim()
      : '保留原有承重结构，优先优化动线与空间利用率。';

  // 1. demolish_actions
  const demolish_actions: MacroDemolishAction[] = [];
  const rawDemolish = Array.isArray(obj.demolish_actions) ? obj.demolish_actions : [];
  for (const entry of rawDemolish) {
    if (!isRecord(entry)) continue;
    const wallId = typeof entry.wall_id === 'string' ? entry.wall_id.trim() : '';
    const wall = wallById.get(wallId);
    if (!wall) {
      rejected_actions.push(`demolish:${wallId || 'unknown'}:wall_not_found`);
      warnings.push(`已忽略无效拆墙指令：墙体 ${wallId || '(空)'} 不存在`);
      continue;
    }
    if (wall.is_load_bearing || !wall.demolishable) {
      rejected_actions.push(`demolish:${wallId}:load_bearing_forbidden`);
      warnings.push(`红线拦截：严禁拆除承重/不可拆墙体 ${wallId}`);
      continue;
    }

    const mode: 'full' | 'partial_span' =
      entry.mode === 'partial_span' ? 'partial_span' : 'full';
    let start_ratio: number | null = null;
    let end_ratio: number | null = null;

    if (mode === 'partial_span') {
      const s = clamp(asFiniteNumber(entry.start_ratio) ?? 0, 0, 1);
      const e = clamp(asFiniteNumber(entry.end_ratio) ?? 1, 0, 1);
      start_ratio = Number(Math.min(s, e).toFixed(4));
      end_ratio = Number(Math.max(s, e).toFixed(4));
      if (end_ratio - start_ratio < 0.05) {
        rejected_actions.push(`demolish:${wallId}:span_too_short`);
        warnings.push(`已忽略拆墙比例过短的局部拆除指令：${wallId}`);
        continue;
      }
    }

    demolish_actions.push({
      wall_id: wallId,
      mode,
      start_ratio,
      end_ratio,
      reason_zh:
        typeof entry.reason_zh === 'string' && entry.reason_zh.trim()
          ? entry.reason_zh.trim()
          : '优化空间通透度与动线',
    });
  }

  // 2. new_partitions
  const new_partitions: MacroNewPartition[] = [];
  const usedTempWallIds = new Set<string>();
  const rawPartitions = Array.isArray(obj.new_partitions) ? obj.new_partitions : [];
  for (let i = 0; i < rawPartitions.length; i++) {
    const entry = rawPartitions[i];
    if (!isRecord(entry)) continue;

    const startAnchor = repairWallPointAnchor(entry.start_anchor, validBaseWallIds);
    const endAnchor = repairWallPointAnchor(entry.end_anchor, validBaseWallIds);
    if (!startAnchor || !endAnchor) {
      const tid = typeof entry.temp_wall_id === 'string' ? entry.temp_wall_id : `NW_${i + 1}`;
      rejected_actions.push(`new_partition:${tid}:invalid_anchor`);
      warnings.push(`已忽略锚点无效的新建隔墙 ${tid}`);
      continue;
    }

    let tempWallId =
      typeof entry.temp_wall_id === 'string' && entry.temp_wall_id.trim()
        ? entry.temp_wall_id.trim()
        : `NW${i + 1}`;
    while (usedTempWallIds.has(tempWallId) || validBaseWallIds.has(tempWallId)) {
      tempWallId = `${tempWallId}_n`;
    }
    usedTempWallIds.add(tempWallId);

    const material: MacroNewPartition['material'] = VALID_PARTITION_MATERIALS.has(
      entry.material as MacroNewPartition['material']
    )
      ? (entry.material as MacroNewPartition['material'])
      : 'light_brick';

    new_partitions.push({
      temp_wall_id: tempWallId,
      start_anchor: startAnchor,
      end_anchor: endAnchor,
      thickness_mm: snapPartitionThickness(entry.thickness_mm, material),
      material,
      purpose_zh:
        typeof entry.purpose_zh === 'string' && entry.purpose_zh.trim()
          ? entry.purpose_zh.trim()
          : '优化功能分区',
    });
  }

  // 3. opening_modifications
  const opening_modifications: MacroOpeningModification[] = [];
  const rawMods = Array.isArray(obj.opening_modifications) ? obj.opening_modifications : [];
  for (const entry of rawMods) {
    if (!isRecord(entry)) continue;
    const action = entry.action as MacroOpeningModification['action'];
    if (!VALID_OPENING_ACTIONS.has(action)) {
      warnings.push(`已忽略未知门洞操作类型：${String(entry.action)}`);
      continue;
    }

    const targetWallId =
      typeof entry.target_wall_id === 'string' ? entry.target_wall_id.trim() : '';
    const isBaseWall = validBaseWallIds.has(targetWallId);
    const isNewPartition = usedTempWallIds.has(targetWallId);
    if (!isBaseWall && !isNewPartition) {
      rejected_actions.push(`opening:${action}:${targetWallId || 'unknown'}:wall_not_found`);
      warnings.push(`已忽略门洞操作：目标墙体 ${targetWallId || '(空)'} 不存在`);
      continue;
    }

    if (action === 'add_door' && isBaseWall) {
      const hostWall = wallById.get(targetWallId)!;
      if (hostWall.is_load_bearing) {
        rejected_actions.push(`opening:add_door:${targetWallId}:load_bearing_forbidden`);
        warnings.push(`红线拦截：严禁在承重墙 ${targetWallId} 上新开门洞`);
        continue;
      }
    }

    const targetOpeningId =
      typeof entry.target_opening_id === 'string' && entry.target_opening_id.trim()
        ? entry.target_opening_id.trim()
        : null;

    if (action !== 'add_door') {
      if (!targetOpeningId || !openingById.has(targetOpeningId)) {
        rejected_actions.push(`opening:${action}:${targetOpeningId || 'unknown'}:opening_not_found`);
        warnings.push(`已忽略门洞改造：原洞口 ${targetOpeningId || '(空)'} 不存在`);
        continue;
      }
      const existingOpening = openingById.get(targetOpeningId)!;
      if (WINDOW_OPENING_TYPES.has(existingOpening.type)) {
        rejected_actions.push(`opening:${action}:${targetOpeningId}:window_protected`);
        warnings.push(`红线拦截：严禁改造外窗洞口 ${targetOpeningId}`);
        continue;
      }
    }

    const anchorMode = VALID_ANCHOR_MODES.has(
      entry.anchor_mode as NonNullable<MacroOpeningModification['anchor_mode']>
    )
      ? (entry.anchor_mode as NonNullable<MacroOpeningModification['anchor_mode']>)
      : 'center';

    const doorType = VALID_DOOR_TYPES.has(
      entry.door_type as NonNullable<MacroOpeningModification['door_type']>
    )
      ? (entry.door_type as NonNullable<MacroOpeningModification['door_type']>)
      : action === 'convert_to_sliding'
        ? 'sliding_door'
        : 'door';

    const defaultWidth = doorType === 'door' ? 850 : 1200;
    const widthRaw = asFiniteNumber(entry.width_mm);
    const widthMm =
      widthRaw !== null ? Math.round(clamp(widthRaw, 650, 2400) / 10) * 10 : defaultWidth;

    const offsetRaw = asFiniteNumber(entry.offset_mm);
    const offsetMm =
      offsetRaw !== null ? Math.round(clamp(offsetRaw, 0, 10000) / 10) * 10 : null;

    const swingDir = VALID_SWING_DIRS.has(
      entry.swing_dir as NonNullable<MacroOpeningModification['swing_dir']>
    )
      ? (entry.swing_dir as NonNullable<MacroOpeningModification['swing_dir']>)
      : null;

    opening_modifications.push({
      action,
      target_wall_id: targetWallId,
      target_opening_id: targetOpeningId,
      anchor_mode: action === 'add_door' ? anchorMode : null,
      offset_mm: action === 'add_door' ? offsetMm : null,
      door_type: action === 'add_door' || action === 'convert_to_sliding' ? doorType : null,
      width_mm: action === 'add_door' || action === 'convert_to_sliding' ? widthMm : null,
      swing_dir: doorType === 'sliding_door' || doorType === 'archway' ? null : swingDir,
    });
  }

  // 4. room_function_overrides
  const room_function_overrides: MacroRoomFunctionOverride[] = [];
  const seenOverrideRooms = new Set<string>();
  const rawOverrides = Array.isArray(obj.room_function_overrides)
    ? obj.room_function_overrides
    : [];
  for (const entry of rawOverrides) {
    if (!isRecord(entry)) continue;
    const baseRoomId = typeof entry.base_room_id === 'string' ? entry.base_room_id.trim() : '';
    if (!baseRoomId || !validBaseRoomIds.has(baseRoomId) || seenOverrideRooms.has(baseRoomId)) {
      continue;
    }
    const targetFn = entry.target_function as RoomFunctionKind;
    if (!VALID_ROOM_FUNCTIONS.has(targetFn)) {
      warnings.push(`已忽略无效房间功能覆写：${baseRoomId} -> ${String(entry.target_function)}`);
      continue;
    }
    const labelZh =
      typeof entry.target_label_zh === 'string' && entry.target_label_zh.trim()
        ? entry.target_label_zh.trim()
        : baseRoomId;
    seenOverrideRooms.add(baseRoomId);
    room_function_overrides.push({
      base_room_id: baseRoomId,
      target_function: targetFn,
      target_label_zh: labelZh,
    });
  }

  return {
    ir: {
      strategy_summary_zh,
      demolish_actions,
      new_partitions,
      opening_modifications,
      room_function_overrides,
    },
    warnings,
    rejected_actions,
  };
}

// ============================================================================
// validateAndRepairRoomSemanticIr
// ============================================================================

export interface RoomSemanticIrRepairResult {
  ir: RoomSemanticLayoutIR;
  warnings: string[];
}

function pickBestFallbackSegment(
  segments: SemanticWallSegment[],
  opts: { isTallCabinet?: boolean; isBed?: boolean }
): SemanticWallSegment | null {
  if (segments.length === 0) return null;
  const scored = segments.map((seg) => {
    let score = seg.clear_length_mm;
    const longestSolid = seg.usable_solid_spans_mm.reduce(
      (max, s) => Math.max(max, s.length_mm),
      0
    );
    score += longestSolid * 1.5;
    if (opts.isTallCabinet && seg.usable_for_tall_cabinet) score += 2000;
    if (opts.isTallCabinet && seg.has_window) score -= 2500;
    if (opts.isBed && seg.usable_for_bed_head) score += 2000;
    if (seg.has_door) score -= 800;
    return { seg, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].seg;
}

/**
 * Synthesizes deterministic fallback SemanticFurnitureNode[] from an archetype's
 * required_clusters when LLM output is empty or fails validation.
 */
export function synthesizeFallbackNodesFromArchetype(
  room: CompiledRoomTopology,
  archetypeId: string,
  tier: CatalogSizeTier
): SemanticFurnitureNode[] {
  const archetype = ROOM_ARCHETYPE_BY_ID[archetypeId];
  if (!archetype) return [];

  const nodes: SemanticFurnitureNode[] = [];
  let seq = 1;

  for (const clusterId of archetype.required_clusters) {
    const cluster = CLUSTER_TEMPLATES[clusterId];
    if (!cluster) continue;

    const anchorMember = cluster.members.find((m) => m.is_anchor) || cluster.members[0];
    const anchorDef = anchorMember ? CAD_BLOCK_LIBRARY[anchorMember.tiers[tier]] : undefined;
    const bestSeg = pickBestFallbackSegment(room.wall_segments, {
      isTallCabinet: Boolean(anchorDef?.isTallCabinet),
      isBed: Boolean(anchorDef?.block_name.startsWith('BED_') || anchorDef?.block_name.startsWith('TATAMI_')),
    });
    const fallbackSegIds = room.wall_segments
      .filter((s) => s.segment_id !== bestSeg?.segment_id)
      .slice(0, 2)
      .map((s) => s.segment_id);

    let anchorNodeId = '';
    for (const member of cluster.members) {
      const blockName = member.tiers[tier];
      if (!CAD_BLOCK_LIBRARY[blockName]) continue;
      const nodeId = `${room.room_id}_n${seq++}`;
      if (member.is_anchor) anchorNodeId = nodeId;

      const relConstraints: SemanticRelativeConstraint[] = [];
      if (!member.is_anchor && anchorNodeId) {
        if (member.offset_mode === 'edge_gap_front') {
          relConstraints.push({
            relation: 'in_front_of',
            target_id: anchorNodeId,
            preferred_gap_mm: member.gap_mm,
          });
        } else if (
          member.offset_mode === 'flush_back_left' ||
          member.offset_mode === 'edge_gap_left'
        ) {
          relConstraints.push({
            relation: 'flanking_left',
            target_id: anchorNodeId,
            preferred_gap_mm: member.gap_mm,
          });
        } else if (
          member.offset_mode === 'flush_back_right' ||
          member.offset_mode === 'edge_gap_right'
        ) {
          relConstraints.push({
            relation: 'flanking_right',
            target_id: anchorNodeId,
            preferred_gap_mm: member.gap_mm,
          });
        }
      }

      nodes.push({
        node_id: nodeId,
        cluster_id: cluster.cluster_id,
        semantic_role: member.semantic_role,
        block_name: blockName,
        size_tier: tier,
        requirement_level: member.requirement_level,
        wall_anchor: {
          mode:
            cluster.anchor_mode === 'freestanding_coupled' || !member.is_anchor
              ? member.offset_mode === 'edge_gap_front'
                ? 'freestanding_coupled'
                : cluster.anchor_mode
              : 'flush_wall',
          preferred_segment_id: bestSeg?.segment_id ?? null,
          fallback_segment_ids: fallbackSegIds,
          along_wall_preference: 'center',
        },
        facing_target: {
          kind: 'room_interior',
          target_id: null,
        },
        relative_constraints: relConstraints,
      });
    }
  }

  return nodes;
}

/**
 * Deterministically validates and repairs a raw Stage 2 RoomSemanticLayoutIR payload
 * against the target CompiledRoomTopology, CAD_BLOCK_LIBRARY, CLUSTER_TEMPLATES,
 * and ROOM_ARCHETYPE_BY_ID.
 */
export function validateAndRepairRoomSemanticIr(
  raw: unknown,
  room: CompiledRoomTopology
): RoomSemanticIrRepairResult {
  const warnings: string[] = [];
  const obj = isRecord(raw) ? raw : {};

  const topCandidate = matchCandidateArchetypesForRoom(room, { limit: 1 })[0];
  const defaultArchetypeId = topCandidate?.archetype.archetype_id ?? 'corridor_pure_passage';
  const defaultTier: CatalogSizeTier = topCandidate?.recommended_tier ?? 'standard';

  const rawArchetypeId =
    typeof obj.selected_archetype_id === 'string' ? obj.selected_archetype_id.trim() : '';
  let selected_archetype_id = defaultArchetypeId;
  if (rawArchetypeId && ROOM_ARCHETYPE_BY_ID[rawArchetypeId]) {
    selected_archetype_id = rawArchetypeId;
  } else if (rawArchetypeId) {
    warnings.push(
      `房间 ${room.room_id} 原型 "${rawArchetypeId}" 未注册，已回退至 "${defaultArchetypeId}"`
    );
  }

  const preferred_tier: CatalogSizeTier = VALID_SIZE_TIERS.has(
    obj.preferred_tier as CatalogSizeTier
  )
    ? (obj.preferred_tier as CatalogSizeTier)
    : defaultTier;

  const layout_rationale_zh =
    typeof obj.layout_rationale_zh === 'string' && obj.layout_rationale_zh.trim()
      ? obj.layout_rationale_zh.trim()
      : topCandidate?.archetype.design_note_zh || `按 ${selected_archetype_id} 原型布置 ${room.label}`;

  const segById = new Map(room.wall_segments.map((s) => [s.segment_id, s]));
  const validSegIds = new Set(room.wall_segments.map((s) => s.segment_id));
  const validPortalIds = new Set(room.portals.map((p) => p.portal_id));

  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const repairedNodes: SemanticFurnitureNode[] = [];
  const usedNodeIds = new Set<string>();

  for (let i = 0; i < rawNodes.length; i++) {
    const entry = rawNodes[i];
    if (!isRecord(entry)) continue;

    let clusterId: string | null =
      typeof entry.cluster_id === 'string' && entry.cluster_id.trim()
        ? entry.cluster_id.trim()
        : null;
    if (clusterId && !CLUSTER_TEMPLATES[clusterId]) {
      warnings.push(`房间 ${room.room_id} 节点引用未知功能簇 "${clusterId}"，已清空 cluster_id`);
      clusterId = null;
    }

    const sizeTier: CatalogSizeTier = VALID_SIZE_TIERS.has(entry.size_tier as CatalogSizeTier)
      ? (entry.size_tier as CatalogSizeTier)
      : preferred_tier;

    const rawBlockName = typeof entry.block_name === 'string' ? entry.block_name.trim() : '';
    let resolvedBlock = rawBlockName ? resolveBlockNameCaseInsensitive(rawBlockName) : null;
    if (!resolvedBlock && clusterId) {
      const tpl = CLUSTER_TEMPLATES[clusterId];
      const roleStr = typeof entry.semantic_role === 'string' ? entry.semantic_role.trim() : '';
      const matchedMember =
        tpl.members.find((m) => m.semantic_role === roleStr || m.member_id === roleStr) ||
        tpl.members.find((m) => m.is_anchor);
      if (matchedMember) {
        resolvedBlock = matchedMember.tiers[sizeTier];
        warnings.push(
          `房间 ${room.room_id} 节点图块 "${rawBlockName}" 无效，已按簇 "${clusterId}" 修复为 "${resolvedBlock}"`
        );
      }
    }
    if (!resolvedBlock) {
      warnings.push(`房间 ${room.room_id} 已丢弃无法识别的图块 "${rawBlockName || '(空)'}"`);
      continue;
    }

    const blockDef = CAD_BLOCK_LIBRARY[resolvedBlock];
    let nodeId =
      typeof entry.node_id === 'string' && entry.node_id.trim()
        ? entry.node_id.trim()
        : `${room.room_id}_n${i + 1}`;
    while (usedNodeIds.has(nodeId)) {
      nodeId = `${nodeId}_${i + 1}`;
    }
    usedNodeIds.add(nodeId);

    const semanticRole =
      typeof entry.semantic_role === 'string' && entry.semantic_role.trim()
        ? entry.semantic_role.trim()
        : blockDef.label;

    const requirementLevel: 'must_have' | 'optional' =
      entry.requirement_level === 'optional' ? 'optional' : 'must_have';

    // wall_anchor repair
    const rawAnchor = isRecord(entry.wall_anchor) ? entry.wall_anchor : {};
    const anchorMode: 'flush_wall' | 'freestanding_coupled' =
      rawAnchor.mode === 'freestanding_coupled' ? 'freestanding_coupled' : 'flush_wall';

    let prefSegId: string | null =
      typeof rawAnchor.preferred_segment_id === 'string' &&
      validSegIds.has(rawAnchor.preferred_segment_id.trim())
        ? rawAnchor.preferred_segment_id.trim()
        : null;

    if (!prefSegId && anchorMode === 'flush_wall' && room.wall_segments.length > 0) {
      const fallbackSeg = pickBestFallbackSegment(room.wall_segments, {
        isTallCabinet: Boolean(blockDef.isTallCabinet),
        isBed:
          resolvedBlock.startsWith('BED_') || resolvedBlock.startsWith('TATAMI_'),
      });
      prefSegId = fallbackSeg?.segment_id ?? null;
      if (typeof rawAnchor.preferred_segment_id === 'string' && rawAnchor.preferred_segment_id) {
        warnings.push(
          `房间 ${room.room_id} 节点 ${nodeId} 墙段 "${rawAnchor.preferred_segment_id}" 不存在，已修复为 "${prefSegId}"`
        );
      }
    }

    const rawFallbacks = Array.isArray(rawAnchor.fallback_segment_ids)
      ? rawAnchor.fallback_segment_ids
      : [];
    const fallbackSegIds = Array.from(
      new Set(
        rawFallbacks
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim())
          .filter((s) => validSegIds.has(s) && s !== prefSegId)
      )
    );

    const alongPref: AlongWallPreference = VALID_ALONG_WALL_PREFS.has(
      rawAnchor.along_wall_preference as AlongWallPreference
    )
      ? (rawAnchor.along_wall_preference as AlongWallPreference)
      : 'center';

    // facing_target repair (target_id existence checked in second pass for node refs)
    let facingTarget: SemanticFacingTarget | null = null;
    if (isRecord(entry.facing_target)) {
      const fk = entry.facing_target.kind;
      if (fk === 'node' || fk === 'wall_segment' || fk === 'room_interior') {
        const ftid =
          typeof entry.facing_target.target_id === 'string' &&
          entry.facing_target.target_id.trim()
            ? entry.facing_target.target_id.trim()
            : null;
        facingTarget = { kind: fk, target_id: ftid };
      }
    }

    // relative_constraints raw capture (target_id validated in second pass)
    const rawRel = Array.isArray(entry.relative_constraints) ? entry.relative_constraints : [];
    const relConstraints: SemanticRelativeConstraint[] = [];
    for (const rc of rawRel) {
      if (!isRecord(rc)) continue;
      const relation = rc.relation as RelativeRelationKind;
      if (!VALID_RELATIVE_RELATIONS.has(relation)) continue;
      const targetId = typeof rc.target_id === 'string' ? rc.target_id.trim() : '';
      if (!targetId) continue;
      const gap = asFiniteNumber(rc.preferred_gap_mm);
      relConstraints.push({
        relation,
        target_id: targetId,
        preferred_gap_mm: gap !== null ? Math.round(clamp(gap, 0, 5000)) : null,
      });
    }

    repairedNodes.push({
      node_id: nodeId,
      cluster_id: clusterId,
      semantic_role: semanticRole,
      block_name: resolvedBlock,
      size_tier: sizeTier,
      requirement_level: requirementLevel,
      wall_anchor: {
        mode: anchorMode,
        preferred_segment_id: prefSegId,
        fallback_segment_ids: fallbackSegIds,
        along_wall_preference: alongPref,
      },
      facing_target: facingTarget,
      relative_constraints: relConstraints,
    });
  }

  // Second pass: prune/normalize dangling node_id / segment_id / portal_id references
  for (const node of repairedNodes) {
    if (node.facing_target) {
      const ft = node.facing_target;
      const tid = ft.target_id;
      // LLMs frequently emit kind='room_interior' (or 'wall_segment') while still
      // putting a valid sibling node_id in target_id. Normalize by resolved target type
      // so downstream consumers (solver Tier 2, VLM critic) can trust `kind`.
      if (tid && tid !== node.node_id && usedNodeIds.has(tid)) {
        node.facing_target = { kind: 'node', target_id: tid };
      } else if (tid && segById.has(tid)) {
        node.facing_target = { kind: 'wall_segment', target_id: tid };
      } else {
        node.facing_target = { kind: 'room_interior', target_id: null };
      }
    }

    node.relative_constraints = node.relative_constraints.filter((rc) => {
      if (rc.relation === 'avoid_facing_portal') {
        return validPortalIds.has(rc.target_id);
      }
      return rc.target_id !== node.node_id && usedNodeIds.has(rc.target_id);
    });
  }

  // Fallback synthesis if LLM returned zero valid nodes for a normal functional room
  let finalNodes = repairedNodes;
  if (
    finalNodes.length === 0 &&
    room.area_m2 >= 2.0 &&
    room.function_kind !== 'corridor'
  ) {
    finalNodes = synthesizeFallbackNodesFromArchetype(
      room,
      selected_archetype_id,
      preferred_tier
    );
    if (finalNodes.length > 0) {
      warnings.push(
        `房间 ${room.room_id} 语义输出为空，已按原型 "${selected_archetype_id}" 自动补齐 ${finalNodes.length} 个基础构件`
      );
    }
  }

  // circulation_intent repair
  const rawCirc = isRecord(obj.circulation_intent) ? obj.circulation_intent : {};
  const validEntityIds = new Set<string>([
    ...validPortalIds,
    ...finalNodes.map((n) => n.node_id),
    ...validSegIds,
  ]);

  const rawPairs = Array.isArray(rawCirc.primary_path_pairs) ? rawCirc.primary_path_pairs : [];
  const primary_path_pairs: Array<{ from_id: string; to_id: string }> = [];
  for (const p of rawPairs) {
    if (!isRecord(p)) continue;
    const fromId = typeof p.from_id === 'string' ? p.from_id.trim() : '';
    const toId = typeof p.to_id === 'string' ? p.to_id.trim() : '';
    if (fromId && toId && fromId !== toId && validEntityIds.has(fromId) && validEntityIds.has(toId)) {
      primary_path_pairs.push({ from_id: fromId, to_id: toId });
    }
  }

  if (primary_path_pairs.length === 0 && room.portals.length >= 2) {
    primary_path_pairs.push({
      from_id: room.portals[0].portal_id,
      to_id: room.portals[1].portal_id,
    });
  }

  const rawShield =
    typeof rawCirc.privacy_shield_from_portal_id === 'string'
      ? rawCirc.privacy_shield_from_portal_id.trim()
      : null;
  const privacy_shield_from_portal_id =
    rawShield && validPortalIds.has(rawShield) ? rawShield : null;

  return {
    ir: {
      room_id: room.room_id,
      selected_archetype_id,
      layout_rationale_zh,
      preferred_tier,
      nodes: finalNodes,
      circulation_intent: {
        primary_path_pairs,
        keep_window_access_clear:
          typeof rawCirc.keep_window_access_clear === 'boolean'
            ? rawCirc.keep_window_access_clear
            : true,
        privacy_shield_from_portal_id,
      },
    },
    warnings,
  };
}
