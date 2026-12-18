/**
 * Build4D Stage 3 Autonomous Active Layout Solver (`ergonomicSolverV2`)
 *
 * Implements RFC Section 3.5 & PR #3A specification:
 *   - Multi-source CSP wall-anchor initialization (supports orthogonal & 45-deg oblique walls)
 *   - 4-Track Silent Tournament Cluster-Aware Simulated Annealing (Track A / B / C / D)
 *   - 10mm modular snap & local coordinate-descent refinement + 100mm Uint8Array A* verification
 *   - Frozen RFC `TrackUtilityScore` Chinese-residential pragmatic utility selection
 *   - Hard mathematical invariant: ZERO silent deletion of `must_have` furniture nodes
 *   - `ClusterFocalAxis[]` extraction for Stage 4 MEP/ceiling semantic sync (PR #3B)
 *   - 100% pure TypeScript (zero Node.js dependencies; deterministic under fixed `seed`)
 */

import type { FurnitureBlock, Point2D } from '../../shared/bimSchema';
import {
  CAD_BLOCK_LIBRARY,
  type CatalogSizeTier,
} from '../../shared/cadBlocks';
import type {
  AlongWallPreference,
  RoomSemanticLayoutIR,
  SemanticFurnitureNode,
} from '../../shared/spatialIrSchema';
import type {
  CompiledFloorplanTopology,
  CompiledRoomTopology,
  SemanticWallSegment,
} from '../topologyCompiler';
import {
  CLUSTER_TEMPLATES,
  type ClusterFocalAxisKind,
  type ClusterTemplate,
  expandClusterToLocalPlacements,
  resolveTrackBMorphBlock,
} from '../domain/clusterTemplates';
import {
  type EnergyBreakdown,
  type RoomEnergyContext,
  type SolverNodeState,
  type SolverTrackId,
  buildRoomEnergyContext,
  evaluateRoomLayoutEnergy,
} from './energyModel';
import { createEmptyObb, initObbFromPose } from './obb2dFast';

// ============================================================================
// Public Types (Strictly aligned with RFC Sections 3.5 & 3.6)
// ============================================================================

export interface ClusterFocalAxis {
  room_id: string;
  cluster_id: string;
  kind: ClusterFocalAxisKind;
  center: Point2D;
  primary_dir: Point2D;
  anchor_furniture_indices: number[];
  surviving_nightstand_indices?: number[];
}

export interface SolvedFurniturePlacement extends FurnitureBlock {
  semantic_node_id?: string;
  cluster_id?: string;
  semantic_role?: string;
  requirement_level?: 'must_have' | 'optional';
  morphed_from?: string;
}

export interface TrackScoreDetail {
  track: SolverTrackId;
  utilityScore: number;
  energy: EnergyBreakdown;
  preservedMustHaveRatio: number;
  storageCapacityRetentionRatio: number;
  optionalItemsRetentionRatio: number;
  normalizedTightWarningPenalty: number;
  normalizedPracticalCompromisePenalty: number;
  morphedBlocks: Array<{ from: string; to: string }>;
  droppedOptionalRoles: string[];
  singleSideBedHugUsed: boolean;
}

export interface RoomSolveResultV2 {
  room_id: string;
  winning_track: SolverTrackId;
  placements: SolvedFurniturePlacement[];
  furniture_blocks: FurnitureBlock[];
  focal_axes: ClusterFocalAxis[];
  track_scores: TrackScoreDetail[];
  winning_detail: TrackScoreDetail;
  input_must_have_count: number;
  output_must_have_count: number;
  elapsed_ms: number;
}

export interface SolveWholeProposalV2Params {
  topology: CompiledFloorplanTopology;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  /** Deterministic PRNG seed (default 20260401) */
  seed?: number;
  /** Optional subset of room IDs to solve (used by single-room regeneration) */
  targetRoomIds?: string[];
  /** Existing furniture blocks in non-target rooms (passed through untouched when targetRoomIds is set) */
  existingBlocks?: FurnitureBlock[];
}

export interface WholeProposalSolveResultV2 {
  furniture_blocks: FurnitureBlock[];
  placements: SolvedFurniturePlacement[];
  winning_track_by_room: Record<string, SolverTrackId>;
  room_results: Record<string, RoomSolveResultV2>;
  focal_axes: ClusterFocalAxis[];
  solver_elapsed_ms: number;
}

// ============================================================================
// Deterministic PRNG (Mulberry32) & Math Helpers
// ============================================================================

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStringToUint32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function snap10(v: number): number {
  return Math.round(v / 10) * 10;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function dowgradeTier(tier: CatalogSizeTier): CatalogSizeTier {
  if (tier === 'generous') return 'standard';
  return 'compact';
}

function isStorageBlock(blockName: string): boolean {
  const up = blockName.toUpperCase();
  return (
    up.startsWith('WARDROBE_') ||
    up.startsWith('SHOE_CABINET_') ||
    up.startsWith('SIDEBOARD_') ||
    up.startsWith('BOOKSHELF_') ||
    up.startsWith('KITCHEN_COUNTER_') ||
    up.startsWith('TATAMI_')
  );
}

function computeStorageAreaMm2(nodes: readonly SolverNodeState[]): number {
  let total = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (isStorageBlock(nodes[i].block_name)) {
      total += nodes[i].width * nodes[i].depth;
    }
  }
  return total;
}

/**
 * Finds a compact-tier equivalent block in CAD_BLOCK_LIBRARY for standalone nodes
 * when Track D performs modular tier downgrading.
 */
function findDowngradedBlockName(blockName: string): string {
  const current = CAD_BLOCK_LIBRARY[blockName];
  if (!current || current.sizeTier === 'compact') return blockName;
  const targetTier: CatalogSizeTier = current.sizeTier === 'generous' ? 'standard' : 'compact';

  // Match same family3d & doorClearanceMode & wallBackedSeat
  const candidates = Object.values(CAD_BLOCK_LIBRARY).filter(
    (def) =>
      def.family3d &&
      def.family3d === current.family3d &&
      (def.doorClearanceMode ?? 'none') === (current.doorClearanceMode ?? 'none') &&
      Boolean(def.wallBackedSeat) === Boolean(current.wallBackedSeat) &&
      def.defaultWidth <= current.defaultWidth &&
      def.defaultDepth <= current.defaultDepth
  );

  const exactTier = candidates.find((c) => c.sizeTier === targetTier);
  if (exactTier) return exactTier.block_name;

  // Fallback to smallest candidate in the same family
  if (candidates.length > 0) {
    candidates.sort(
      (a, b) => a.defaultWidth * a.defaultDepth - b.defaultWidth * b.defaultDepth
    );
    return candidates[0].block_name;
  }
  return blockName;
}

// ============================================================================
// Internal Cluster Grouping & Rigid Transform Helpers
// ============================================================================

interface LocalMemberSpec {
  nodeIndex: number;
  localX: number;
  localY: number;
  relativeRotDeg: number;
  coupling: 'anchor' | 'rigid' | 'semi_rigid';
}

interface SolverClusterGroup {
  groupId: string;
  clusterId: string | null;
  template: ClusterTemplate | null;
  anchorNodeIndex: number;
  members: LocalMemberSpec[];
  anchorMode: 'flush_wall' | 'freestanding_coupled';
  preferredSegmentId: string | null;
  fallbackSegmentIds: string[];
  alongWallPref: AlongWallPreference;
  /** Mutable anchor pose */
  boundSegmentId: string | null;
  wallS: number;
  wallGapMm: number;
  cx: number;
  cy: number;
  rotationDeg: number;
  /** Group horizontal footprint extents relative to anchor center (for wall span clamping) */
  extentLeftMm: number;
  extentRightMm: number;
  /** Optional wall-hug preference for Track C bed clusters */
  wallHugSide?: 'left' | 'right';
}

interface TrackCandidateState {
  nodes: SolverNodeState[];
  groups: SolverClusterGroup[];
  morphedBlocks: Array<{ from: string; to: string }>;
  droppedOptionalRoles: string[];
}

function updateGroupWorldPoses(
  group: SolverClusterGroup,
  nodes: SolverNodeState[],
  segById: Map<string, SemanticWallSegment>,
  snapCoords = false
): void {
  const anchorNode = nodes[group.anchorNodeIndex];

  if (group.anchorMode === 'flush_wall' && group.boundSegmentId) {
    const seg = segById.get(group.boundSegmentId);
    if (seg) {
      const dx = seg.inner_end[0] - seg.inner_start[0];
      const dy = seg.inner_end[1] - seg.inner_start[1];
      const len = Math.max(1, Math.hypot(dx, dy));
      const ux = dx / len;
      const uy = dy / len;

      const minS = Math.min(len * 0.5, group.extentLeftMm + 10);
      const maxS = Math.max(minS, len - group.extentRightMm - 10);
      group.wallS = clamp(group.wallS, minS, maxS);
      group.rotationDeg = seg.back_rotation_deg;

      const baseX = seg.inner_start[0] + ux * group.wallS;
      const baseY = seg.inner_start[1] + uy * group.wallS;
      const inward = anchorNode.depth * 0.5 + group.wallGapMm;
      group.cx = baseX + seg.inward_normal[0] * inward;
      group.cy = baseY + seg.inward_normal[1] * inward;
    }
  }

  if (snapCoords) {
    group.cx = snap10(group.cx);
    group.cy = snap10(group.cy);
  }

  const rad = (group.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  for (let m = 0; m < group.members.length; m++) {
    const spec = group.members[m];
    const nd = nodes[spec.nodeIndex];
    const wx = group.cx + spec.localX * cos - spec.localY * sin;
    const wy = group.cy + spec.localX * sin + spec.localY * cos;
    nd.cx = snapCoords ? snap10(wx) : wx;
    nd.cy = snapCoords ? snap10(wy) : wy;
    nd.rotation_deg = normalizeDeg(group.rotationDeg + spec.relativeRotDeg);
    nd.bound_segment_id = group.boundSegmentId;
    initObbFromPose(nd.obb, nd.cx, nd.cy, nd.width, nd.depth, nd.rotation_deg);
  }
}

function syncSingleNodeObb(node: SolverNodeState): void {
  initObbFromPose(node.obb, node.cx, node.cy, node.width, node.depth, node.rotation_deg);
}

// ============================================================================
// Track State Builder (A / B / C / D) + Must-Have Preservation Guarantee
// ============================================================================

interface TrackBuildConfig {
  track: SolverTrackId;
  applyTrackBMorph: boolean;
  wallHugSide?: 'left' | 'right';
  downgradeTier: boolean;
  dropOptionalNodes: boolean;
}

function roleTokens(role: string): string[] {
  return role
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function scoreClusterMemberMatch(
  member: ClusterTemplate['members'][number],
  irNode: SemanticFurnitureNode,
  isFirstInCluster: boolean
): number {
  let score = 0;
  if (
    member.member_id === irNode.semantic_role ||
    member.semantic_role === irNode.semantic_role
  ) {
    score += 100;
  }
  const tierBlock = member.tiers[irNode.size_tier];
  if (tierBlock === irNode.block_name) score += 90;

  const memberDef = CAD_BLOCK_LIBRARY[tierBlock];
  const irDef = CAD_BLOCK_LIBRARY[irNode.block_name];
  if (memberDef && irDef) {
    if (
      memberDef.family3d &&
      irDef.family3d &&
      memberDef.family3d === irDef.family3d
    ) {
      score += 70;
    } else if (
      memberDef.block_name.split('_')[0] === irDef.block_name.split('_')[0]
    ) {
      score += 45;
    }
  }

  const memberTokens = new Set(roleTokens(member.semantic_role));
  for (const tok of roleTokens(irNode.semantic_role)) {
    if (memberTokens.has(tok)) score += 15;
  }

  const memberIdLower = member.member_id.toLowerCase();
  const memberRoleLower = member.semantic_role.toLowerCase();
  const irRoleLower = irNode.semantic_role.toLowerCase();
  const mLeft =
    memberIdLower.includes('left') || /(^|_)left($|_)/.test(memberRoleLower);
  const mRight =
    memberIdLower.includes('right') || /(^|_)right($|_)/.test(memberRoleLower);
  const iLeft = /(^|_)left($|_)/.test(irRoleLower);
  const iRight = /(^|_)right($|_)/.test(irRoleLower);
  if ((mLeft && iRight) || (mRight && iLeft)) score -= 120;
  if ((mLeft && iLeft) || (mRight && iRight)) score += 40;

  if (member.is_anchor && isFirstInCluster) score += 5;
  return score;
}

function buildTrackCandidateState(
  ir: RoomSemanticLayoutIR,
  config: TrackBuildConfig
): TrackCandidateState {
  const nodes: SolverNodeState[] = [];
  const groups: SolverClusterGroup[] = [];
  const morphedBlocks: Array<{ from: string; to: string }> = [];
  const droppedOptionalRoles: string[] = [];
  const handledClusterIds = new Set<string>();

  const addStandaloneNode = (irNode: SemanticFurnitureNode): void => {
    // Track D may drop optional standalone nodes, NEVER must_have!
    if (config.dropOptionalNodes && irNode.requirement_level === 'optional') {
      droppedOptionalRoles.push(irNode.semantic_role);
      return;
    }

    let blockName = irNode.block_name;
    let morphedFrom: string | undefined;

    if (config.applyTrackBMorph) {
      const morphed = resolveTrackBMorphBlock(blockName);
      if (
        morphed &&
        morphed.target_block_name !== blockName &&
        CAD_BLOCK_LIBRARY[morphed.target_block_name]
      ) {
        morphedFrom = blockName;
        blockName = morphed.target_block_name;
        morphedBlocks.push({ from: morphedFrom, to: blockName });
      }
    }

    if (config.downgradeTier) {
      const downgraded = findDowngradedBlockName(blockName);
      if (downgraded !== blockName && CAD_BLOCK_LIBRARY[downgraded]) {
        blockName = downgraded;
      }
    }

    const def = CAD_BLOCK_LIBRARY[blockName] ?? CAD_BLOCK_LIBRARY[irNode.block_name];
    if (!def) return;

    const effectiveAnchorMode: 'flush_wall' | 'freestanding_coupled' = def.wallBackedSeat
      ? 'flush_wall'
      : irNode.wall_anchor.mode;

    const nodeIdx = nodes.length;
    nodes.push({
      node_id: irNode.node_id,
      cluster_id: irNode.cluster_id ?? null,
      semantic_role: irNode.semantic_role,
      block_name: def.block_name,
      size_tier: config.downgradeTier ? dowgradeTier(irNode.size_tier) : irNode.size_tier,
      requirement_level: irNode.requirement_level,
      wall_anchor_mode: effectiveAnchorMode,
      bound_segment_id: irNode.wall_anchor.preferred_segment_id ?? null,
      morphed_from: morphedFrom,
      facing_target: irNode.facing_target ?? null,
      relative_constraints: irNode.relative_constraints,
      cx: 0,
      cy: 0,
      rotation_deg: 0,
      width: def.defaultWidth,
      depth: def.defaultDepth,
      obb: createEmptyObb(),
    });

    groups.push({
      groupId: `grp_${irNode.node_id}`,
      clusterId: irNode.cluster_id ?? null,
      template: null,
      anchorNodeIndex: nodeIdx,
      members: [
        {
          nodeIndex: nodeIdx,
          localX: 0,
          localY: 0,
          relativeRotDeg: 0,
          coupling: 'anchor',
        },
      ],
      anchorMode: effectiveAnchorMode,
      preferredSegmentId: irNode.wall_anchor.preferred_segment_id ?? null,
      fallbackSegmentIds: [...irNode.wall_anchor.fallback_segment_ids],
      alongWallPref: irNode.wall_anchor.along_wall_preference,
      boundSegmentId: null,
      wallS: 0,
      wallGapMm: 20,
      cx: 0,
      cy: 0,
      rotationDeg: 0,
      extentLeftMm: def.defaultWidth * 0.5,
      extentRightMm: def.defaultWidth * 0.5,
    });
  };

  for (const irNode of ir.nodes) {
    // 1. Registered parametric cluster template
    if (irNode.cluster_id && CLUSTER_TEMPLATES[irNode.cluster_id]) {
      if (handledClusterIds.has(irNode.cluster_id)) continue;
      handledClusterIds.add(irNode.cluster_id);

      const tpl = CLUSTER_TEMPLATES[irNode.cluster_id];
      const clusterIrNodes = ir.nodes.filter((n) => n.cluster_id === irNode.cluster_id);

      // Reconcile ALL IR nodes sharing this cluster_id against template members
      // one-to-one (e.g. sofa_l + coffee_table, tatami_bed + attached_desk).
      const memberToIr = new Map<string, SemanticFurnitureNode>();
      const matchedIrNodeIds = new Set<string>();
      for (const member of tpl.members) {
        let bestNode: SemanticFurnitureNode | null = null;
        let bestScore = -Infinity;
        for (let ci = 0; ci < clusterIrNodes.length; ci++) {
          const cand = clusterIrNodes[ci];
          if (matchedIrNodeIds.has(cand.node_id)) continue;
          const sc = scoreClusterMemberMatch(member, cand, ci === 0);
          if (sc > bestScore) {
            bestScore = sc;
            bestNode = cand;
          }
        }
        if (bestNode && (bestScore > 0 || tpl.members.length === 1)) {
          memberToIr.set(member.member_id, bestNode);
          matchedIrNodeIds.add(bestNode.node_id);
        }
      }

      const anchorTplMember = tpl.members.find((m) => m.is_anchor) ?? tpl.members[0];
      const anchorIrNode =
        (anchorTplMember && memberToIr.get(anchorTplMember.member_id)) || clusterIrNodes[0];

      // Track D trims optional nodes. If every IR node represented by this cluster is
      // optional (e.g. accent reading chair), drop the whole optional cluster cleanly.
      if (
        config.dropOptionalNodes &&
        anchorIrNode.requirement_level === 'optional' &&
        !clusterIrNodes.some((n) => n.requirement_level === 'must_have')
      ) {
        for (const tm of tpl.members) droppedOptionalRoles.push(tm.semantic_role);
        continue;
      }

      const effectiveTier: CatalogSizeTier = config.downgradeTier
        ? dowgradeTier(anchorIrNode.size_tier)
        : anchorIrNode.size_tier;

      const preserveMemberIds: string[] = [];
      for (const [memberId, matchedNode] of memberToIr.entries()) {
        if (matchedNode.requirement_level === 'must_have') preserveMemberIds.push(memberId);
      }

      const isBedCluster = tpl.category === 'sleep';
      const applyMorph = config.applyTrackBMorph && tpl.morph_variants.length > 0;
      const expanded = expandClusterToLocalPlacements(tpl, effectiveTier, {
        applyMorphVariantId: applyMorph ? 'first' : undefined,
        wallHugSide: isBedCluster ? config.wallHugSide : undefined,
        dropOptionalMembers: config.dropOptionalNodes,
        preserveMemberIds,
        snap10mm: false,
      });

      // Track dropped optional members for transparency
      if (expanded.length < tpl.members.length) {
        const presentIds = new Set(expanded.map((e) => e.member_id));
        for (const tm of tpl.members) {
          if (!presentIds.has(tm.member_id)) {
            droppedOptionalRoles.push(tm.semantic_role);
          }
        }
      }

      const morphWallBacked =
        applyMorph && Boolean(tpl.morph_variants[0]?.switches_to_wall_backed);
      let effectiveAnchorMode: 'flush_wall' | 'freestanding_coupled' = morphWallBacked
        ? 'flush_wall'
        : tpl.anchor_mode;
      // Honor explicit semantic flush_wall anchor from IR for non-dining clusters
      // (e.g. reading chair corner template defaults freestanding, but IR requests wall).
      if (
        effectiveAnchorMode === 'freestanding_coupled' &&
        anchorIrNode.wall_anchor.mode === 'flush_wall' &&
        tpl.category !== 'dining'
      ) {
        effectiveAnchorMode = 'flush_wall';
      }

      const members: LocalMemberSpec[] = [];
      let anchorNodeIndex = nodes.length;
      let extentLeft = 0;
      let extentRight = 0;

      for (const exp of expanded) {
        const matched = memberToIr.get(exp.member_id) ?? null;
        const nodeIdx = nodes.length;
        if (exp.coupling === 'anchor') {
          anchorNodeIndex = nodeIdx;
        }
        if (exp.morphed_from) {
          morphedBlocks.push({ from: exp.morphed_from, to: exp.block_name });
        }

        const isAnchor = exp.coupling === 'anchor';
        const fallbackNodeId = isAnchor
          ? anchorIrNode.node_id
          : `${anchorIrNode.node_id}__${exp.member_id}`;
        const facingTarget = matched
          ? matched.facing_target ?? null
          : isAnchor
            ? anchorIrNode.facing_target ?? null
            : null;
        const relConstraints = matched
          ? matched.relative_constraints
          : isAnchor
            ? anchorIrNode.relative_constraints
            : [];

        nodes.push({
          node_id: matched ? matched.node_id : fallbackNodeId,
          cluster_id: tpl.cluster_id,
          semantic_role: exp.semantic_role,
          block_name: exp.block_name,
          size_tier: exp.size_tier,
          requirement_level: matched ? matched.requirement_level : exp.requirement_level,
          wall_anchor_mode: isAnchor ? effectiveAnchorMode : 'freestanding_coupled',
          bound_segment_id: anchorIrNode.wall_anchor.preferred_segment_id ?? null,
          morphed_from: exp.morphed_from,
          clearance_curve_id: exp.clearance_curve_id,
          mep_rule_id: exp.mep_rule_id,
          facing_target: facingTarget,
          relative_constraints: relConstraints,
          cx: 0,
          cy: 0,
          rotation_deg: 0,
          width: exp.width,
          depth: exp.depth,
          obb: createEmptyObb(),
        });

        members.push({
          nodeIndex: nodeIdx,
          localX: exp.local_x,
          localY: exp.local_y,
          relativeRotDeg: exp.relative_rotation_deg,
          coupling: exp.coupling,
        });

        extentLeft = Math.max(extentLeft, -exp.local_x + exp.width * 0.5);
        extentRight = Math.max(extentRight, exp.local_x + exp.width * 0.5);
      }

      if (members.length > 0) {
        groups.push({
          groupId: `grp_${tpl.cluster_id}_${groups.length}`,
          clusterId: tpl.cluster_id,
          template: tpl,
          anchorNodeIndex,
          members,
          anchorMode: effectiveAnchorMode,
          preferredSegmentId: anchorIrNode.wall_anchor.preferred_segment_id ?? null,
          fallbackSegmentIds: [...anchorIrNode.wall_anchor.fallback_segment_ids],
          alongWallPref: anchorIrNode.wall_anchor.along_wall_preference,
          boundSegmentId: null,
          wallS: 0,
          wallGapMm: 20,
          cx: 0,
          cy: 0,
          rotationDeg: 0,
          extentLeftMm: extentLeft,
          extentRightMm: extentRight,
          wallHugSide: isBedCluster ? config.wallHugSide : undefined,
        });
      }

      // Any explicit IR nodes left unmatched inside this cluster_id must not be
      // silently ignored — place them as standalone semantic nodes.
      for (const n of clusterIrNodes) {
        if (!matchedIrNodeIds.has(n.node_id)) addStandaloneNode(n);
      }
      continue;
    }

    // 2. Standalone semantic node
    addStandaloneNode(irNode);
  }

  return { nodes, groups, morphedBlocks, droppedOptionalRoles };
}

// ============================================================================
// Multi-Source CSP Wall-Anchor Initializer
// ============================================================================

function rankCandidateSegmentsForGroup(
  group: SolverClusterGroup,
  anchorNode: SolverNodeState,
  room: CompiledRoomTopology
): SemanticWallSegment[] {
  const segById = new Map(room.wall_segments.map((s) => [s.segment_id, s]));
  const ordered: SemanticWallSegment[] = [];
  const seen = new Set<string>();

  const pushIfNew = (seg: SemanticWallSegment | undefined) => {
    if (!seg || seen.has(seg.segment_id)) return;
    seen.add(seg.segment_id);
    ordered.push(seg);
  };

  if (group.preferredSegmentId) pushIfNew(segById.get(group.preferredSegmentId));
  for (const fb of group.fallbackSegmentIds) pushIfNew(segById.get(fb));

  const name = anchorNode.block_name.toUpperCase();
  const def = CAD_BLOCK_LIBRARY[anchorNode.block_name];
  const isTall =
    Boolean(def?.isTallCabinet) ||
    name.startsWith('WARDROBE_') ||
    name.startsWith('FRIDGE_') ||
    name.startsWith('BOOKSHELF_');
  const isBed = name.startsWith('BED_');

  const remaining = room.wall_segments
    .filter((s) => !seen.has(s.segment_id))
    .sort((a, b) => {
      const scoreWall = (s: SemanticWallSegment): number => {
        let sc = s.clear_length_mm;
        if (isTall && !s.usable_for_tall_cabinet) sc -= 4000;
        if (isBed && !s.usable_for_bed_head) sc -= 3500;
        if (s.has_door) sc -= 1200;
        if (s.has_window && !name.startsWith('DESK_')) sc -= 800;
        const maxSpan = s.usable_solid_spans_mm.reduce(
          (m, sp) => Math.max(m, sp.length_mm),
          0
        );
        sc += maxSpan * 0.5;
        return sc;
      };
      return scoreWall(b) - scoreWall(a);
    });

  for (const seg of remaining) pushIfNew(seg);
  return ordered;
}

function pickInitialWallS(
  seg: SemanticWallSegment,
  group: SolverClusterGroup
): number {
  const groupSpan = group.extentLeftMm + group.extentRightMm;
  const spans =
    seg.usable_solid_spans_mm.length > 0
      ? seg.usable_solid_spans_mm
      : [{ s0: 0, s1: seg.clear_length_mm, length_mm: seg.clear_length_mm }];

  const sorted = [...spans].sort((a, b) => b.length_mm - a.length_mm);
  const chosen = sorted[0];

  const minS = Math.min(seg.clear_length_mm * 0.5, chosen.s0 + group.extentLeftMm + 10);
  const maxS = Math.max(minS, chosen.s1 - group.extentRightMm - 10);

  // Track C bed wall-hug placement: push bed flush to the left or right end of the wall
  if (group.wallHugSide === 'left') return minS;
  if (group.wallHugSide === 'right') return maxS;

  if (group.alongWallPref === 'near_start') return minS;
  if (group.alongWallPref === 'near_end') return maxS;
  if (group.alongWallPref === 'near_window') {
    const win = seg.openings.find(
      (o) => o.kind === 'window' || o.kind === 'bay_window' || o.kind === 'french_window'
    );
    if (win) return clamp((win.s_start_mm + win.s_end_mm) * 0.5, minS, maxS);
  }
  if (group.alongWallPref === 'away_from_door') {
    const door = seg.openings.find(
      (o) => o.kind === 'door' || o.kind === 'entry_door' || o.kind === 'sliding_door'
    );
    if (door) {
      const doorMid = (door.s_start_mm + door.s_end_mm) * 0.5;
      return Math.abs(minS - doorMid) >= Math.abs(maxS - doorMid) ? minS : maxS;
    }
  }
  if (groupSpan >= seg.clear_length_mm) {
    return seg.clear_length_mm * 0.5;
  }
  return (minS + maxS) * 0.5;
}

function applyCspInitializationVariant(
  ctx: RoomEnergyContext,
  state: TrackCandidateState,
  candidateWallsByGroup: SemanticWallSegment[][],
  variantIdx: number
): void {
  const box = ctx.room.primary_clear_box;
  const centerX = (box.minX + box.maxX) * 0.5;
  const centerY = (box.minY + box.maxY) * 0.5;
  const usedWallIds = new Set<string>();

  for (let gIdx = 0; gIdx < state.groups.length; gIdx++) {
    const group = state.groups[gIdx];
    const walls = candidateWallsByGroup[gIdx];

    if (group.anchorMode === 'flush_wall' && walls.length > 0) {
      // Variant 0 uses preferred order; variants 1..2 rotate wall assignments deterministically
      let chosenSeg = walls[0];
      if (variantIdx > 0 && walls.length > 1) {
        const rotatedIdx = (gIdx + variantIdx) % Math.min(walls.length, 3);
        chosenSeg = walls[rotatedIdx];
      } else if (usedWallIds.has(chosenSeg.segment_id) && walls.length > 1) {
        const free = walls.find((w) => !usedWallIds.has(w.segment_id));
        if (free) chosenSeg = free;
      }

      usedWallIds.add(chosenSeg.segment_id);
      group.boundSegmentId = chosenSeg.segment_id;
      group.wallS = pickInitialWallS(chosenSeg, group);
      if (variantIdx === 2 && !group.wallHugSide) {
        // Explore opposite end of wall in variant 2
        group.wallS = clamp(
          chosenSeg.clear_length_mm - group.wallS,
          group.extentLeftMm + 10,
          Math.max(group.extentLeftMm + 10, chosenSeg.clear_length_mm - group.extentRightMm - 10)
        );
      }
      group.wallGapMm = 20;
      updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
    } else {
      // Freestanding group (e.g. dining table / island)
      group.boundSegmentId = null;
      group.cx = centerX;
      group.cy = centerY;
      group.rotationDeg = variantIdx % 2 === 0 ? 0 : 90;
      updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
    }
  }
}

function projectPointOntoFlushGroupWall(
  ctx: RoomEnergyContext,
  group: SolverClusterGroup,
  point: Point2D
): { rawS: number; clampedS: number; feasible: boolean } | null {
  if (group.anchorMode !== 'flush_wall' || !group.boundSegmentId) return null;
  const seg = ctx.segById.get(group.boundSegmentId);
  if (!seg) return null;
  const dx = seg.inner_end[0] - seg.inner_start[0];
  const dy = seg.inner_end[1] - seg.inner_start[1];
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const rawS =
    (point[0] - seg.inner_start[0]) * ux + (point[1] - seg.inner_start[1]) * uy;
  const minS = Math.min(len * 0.5, group.extentLeftMm + 10);
  const maxS = Math.max(minS, len - group.extentRightMm - 10);
  const clampedS = clamp(rawS, minS, maxS);
  return {
    rawS,
    clampedS,
    feasible: Math.abs(clampedS - rawS) <= 1,
  };
}

function setFlushGroupWallS(
  ctx: RoomEnergyContext,
  state: TrackCandidateState,
  group: SolverClusterGroup,
  newS: number
): boolean {
  if (Math.abs(newS - group.wallS) < 0.5) return false;
  group.wallS = newS;
  updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
  return true;
}

/**
 * Deterministically slides flush-wall groups along their bound wall so nodes with
 * an explicit semantic `facing_target` line up with the target center laterally
 * (e.g. west-wall sofa facing east-wall TV console -> shared Y axis).
 * Also nudges a flush-wall target group toward a freestanding facing partner.
 */
function applyFacingAlignmentSweep(
  ctx: RoomEnergyContext,
  state: TrackCandidateState
): void {
  if (state.groups.length < 2) return;
  const groupIndexByNode = new Map<number, number>();
  for (let gi = 0; gi < state.groups.length; gi++) {
    for (const m of state.groups[gi].members) {
      groupIndexByNode.set(m.nodeIndex, gi);
    }
  }
  const nodeIndexById = new Map<string, number>();
  for (let ni = 0; ni < state.nodes.length; ni++) {
    nodeIndexById.set(state.nodes[ni].node_id, ni);
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let gi = 0; gi < state.groups.length; gi++) {
      const g = state.groups[gi];
      const anchorNode = state.nodes[g.anchorNodeIndex];
      const ft = anchorNode.facing_target;
      if (!ft || !ft.target_id) continue;
      const targetIdx = nodeIndexById.get(ft.target_id);
      if (targetIdx === undefined || targetIdx === g.anchorNodeIndex) continue;
      const targetGi = groupIndexByNode.get(targetIdx);
      if (targetGi === gi) continue;
      const targetGroup = targetGi !== undefined ? state.groups[targetGi] : null;
      // Never collapse two groups bound to the same wall into each other.
      if (
        targetGroup &&
        targetGroup.boundSegmentId &&
        g.boundSegmentId &&
        targetGroup.boundSegmentId === g.boundSegmentId
      ) {
        continue;
      }

      const targetNode = state.nodes[targetIdx];
      if (g.anchorMode === 'flush_wall' && g.boundSegmentId) {
        const projG = projectPointOntoFlushGroupWall(ctx, g, [targetNode.cx, targetNode.cy]);
        if (projG && projG.feasible) {
          setFlushGroupWallS(ctx, state, g, projG.clampedS);
        } else if (targetGroup && targetGroup.anchorMode === 'flush_wall') {
          const projT = projectPointOntoFlushGroupWall(ctx, targetGroup, [
            anchorNode.cx,
            anchorNode.cy,
          ]);
          if (projT && projT.feasible) {
            setFlushGroupWallS(ctx, state, targetGroup, projT.clampedS);
          } else if (projG) {
            setFlushGroupWallS(ctx, state, g, projG.clampedS);
          }
        } else if (projG) {
          setFlushGroupWallS(ctx, state, g, projG.clampedS);
        }
      } else if (targetGroup && targetGroup.anchorMode === 'flush_wall') {
        const projT = projectPointOntoFlushGroupWall(ctx, targetGroup, [
          anchorNode.cx,
          anchorNode.cy,
        ]);
        if (projT && projT.feasible) {
          setFlushGroupWallS(ctx, state, targetGroup, projT.clampedS);
        }
      }
    }
  }
}

// ============================================================================
// Pose Snapshot Helpers for SA Rollback & Best-State Tracking
// ============================================================================

interface PoseSnapshot {
  groupSegIds: Array<string | null>;
  groupWallS: Float64Array;
  groupCx: Float64Array;
  groupCy: Float64Array;
  groupRot: Float64Array;
  nodeCx: Float64Array;
  nodeCy: Float64Array;
  nodeRot: Float64Array;
}

function createPoseSnapshot(state: TrackCandidateState): PoseSnapshot {
  const gLen = state.groups.length;
  const nLen = state.nodes.length;
  return {
    groupSegIds: new Array<string | null>(gLen).fill(null),
    groupWallS: new Float64Array(gLen),
    groupCx: new Float64Array(gLen),
    groupCy: new Float64Array(gLen),
    groupRot: new Float64Array(gLen),
    nodeCx: new Float64Array(nLen),
    nodeCy: new Float64Array(nLen),
    nodeRot: new Float64Array(nLen),
  };
}

function capturePoseSnapshot(state: TrackCandidateState, out: PoseSnapshot): void {
  for (let i = 0; i < state.groups.length; i++) {
    const g = state.groups[i];
    out.groupSegIds[i] = g.boundSegmentId;
    out.groupWallS[i] = g.wallS;
    out.groupCx[i] = g.cx;
    out.groupCy[i] = g.cy;
    out.groupRot[i] = g.rotationDeg;
  }
  for (let i = 0; i < state.nodes.length; i++) {
    const nd = state.nodes[i];
    out.nodeCx[i] = nd.cx;
    out.nodeCy[i] = nd.cy;
    out.nodeRot[i] = nd.rotation_deg;
  }
}

function restorePoseSnapshot(state: TrackCandidateState, snap: PoseSnapshot): void {
  for (let i = 0; i < state.groups.length; i++) {
    const g = state.groups[i];
    g.boundSegmentId = snap.groupSegIds[i];
    g.wallS = snap.groupWallS[i];
    g.cx = snap.groupCx[i];
    g.cy = snap.groupCy[i];
    g.rotationDeg = snap.groupRot[i];
  }
  for (let i = 0; i < state.nodes.length; i++) {
    const nd = state.nodes[i];
    nd.cx = snap.nodeCx[i];
    nd.cy = snap.nodeCy[i];
    nd.rotation_deg = snap.nodeRot[i];
    syncSingleNodeObb(nd);
  }
}

// ============================================================================
// Cluster-Aware Simulated Annealing + 10mm Modular Refinement
// ============================================================================

function optimizeSingleTrack(
  ctx: RoomEnergyContext,
  state: TrackCandidateState,
  track: SolverTrackId,
  allowSingleSideBedHug: boolean,
  rng: () => number
): EnergyBreakdown {
  if (state.nodes.length === 0) {
    return evaluateRoomLayoutEnergy(ctx, state.nodes, {
      track,
      allowSingleSideBedHug,
      includeAStar: false,
    });
  }

  const candidateWallsByGroup = state.groups.map((g) =>
    rankCandidateSegmentsForGroup(g, state.nodes[g.anchorNodeIndex], ctx.room)
  );

  const bestSnap = createPoseSnapshot(state);
  const currSnap = createPoseSnapshot(state);
  const prevSnap = createPoseSnapshot(state);

  // 1. Multi-source CSP Initialization (3 deterministic variants -> pick lowest energy)
  let bestEnergy = evaluateRoomLayoutEnergy(ctx, state.nodes, {
    track,
    allowSingleSideBedHug,
    includeAStar: false,
  });
  let bestInitialized = false;

  const numVariants = Math.min(3, Math.max(1, ctx.room.wall_segments.length));
  for (let v = 0; v < numVariants; v++) {
    applyCspInitializationVariant(ctx, state, candidateWallsByGroup, v);
    applyFacingAlignmentSweep(ctx, state);
    const ev = evaluateRoomLayoutEnergy(ctx, state.nodes, {
      track,
      allowSingleSideBedHug,
      includeAStar: false,
    });
    if (!bestInitialized || ev.totalEnergy < bestEnergy.totalEnergy) {
      bestEnergy = ev;
      bestInitialized = true;
      capturePoseSnapshot(state, bestSnap);
    }
  }

  restorePoseSnapshot(state, bestSnap);
  capturePoseSnapshot(state, currSnap);
  let currEnergy = bestEnergy;

  // 2. Cluster-Aware Simulated Annealing
  const gCount = state.groups.length;
  const maxIter = Math.min(220, Math.max(90, gCount * 42));
  const tStart = 800;
  const tEnd = 8;
  const box = ctx.room.primary_clear_box;

  for (let iter = 0; iter < maxIter; iter++) {
    // Early stop if already zero hard conflicts & near-zero elastic/aesthetic cost
    if (
      bestEnergy.tier0HardConflictCount === 0 &&
      bestEnergy.tightWarningPenalty === 0 &&
      bestEnergy.practicalCompromisePenalty === 0 &&
      bestEnergy.tier2Penalty < 4
    ) {
      break;
    }

    const progress = iter / maxIter;
    const temp = tStart * Math.pow(tEnd / tStart, progress);
    const stepScale = 1 - 0.75 * progress;

    capturePoseSnapshot(state, prevSnap);

    // Pick a cluster group and apply a cluster-aware move
    const gIdx = Math.floor(rng() * gCount);
    const group = state.groups[gIdx];
    const walls = candidateWallsByGroup[gIdx];
    const opRoll = rng();

    if (group.anchorMode === 'flush_wall' && walls.length > 0) {
      if (opRoll < 0.55) {
        // Move 1: Slide entire cluster rigidly along its bound wall
        const delta = (rng() * 2 - 1) * 550 * stepScale;
        group.wallS += delta;
        updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
      } else if (opRoll < 0.80 && walls.length > 1) {
        // Move 2: Jump cluster to another candidate wall segment
        const newSeg = walls[Math.floor(rng() * walls.length)];
        group.boundSegmentId = newSeg.segment_id;
        group.wallS = rng() * newSeg.clear_length_mm;
        updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
      } else if (opRoll < 0.92 && gCount >= 2) {
        // Move 3: Swap wall segments between two flush_wall clusters
        const otherIdx = (gIdx + 1 + Math.floor(rng() * (gCount - 1))) % gCount;
        const other = state.groups[otherIdx];
        if (other.anchorMode === 'flush_wall' && other.boundSegmentId && group.boundSegmentId) {
          const tmpSeg = group.boundSegmentId;
          group.boundSegmentId = other.boundSegmentId;
          other.boundSegmentId = tmpSeg;
          const segA = ctx.segById.get(group.boundSegmentId);
          const segB = ctx.segById.get(other.boundSegmentId);
          if (segA) group.wallS = pickInitialWallS(segA, group);
          if (segB) other.wallS = pickInitialWallS(segB, other);
          updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
          updateGroupWorldPoses(other, state.nodes, ctx.segById, false);
        }
      } else {
        // Move 4: Fine-tune semi-rigid member (e.g. coffee table gap) or wall gap
        const semi = group.members.find((m) => m.coupling === 'semi_rigid');
        if (semi) {
          const nd = state.nodes[semi.nodeIndex];
          const deltaGap = (rng() * 2 - 1) * 140 * stepScale;
          const rad = (group.rotationDeg * Math.PI) / 180;
          nd.cx += -Math.sin(rad) * deltaGap;
          nd.cy += Math.cos(rad) * deltaGap;
          syncSingleNodeObb(nd);
        } else {
          group.wallS += (rng() * 2 - 1) * 120 * stepScale;
          updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
        }
      }
    } else {
      // Freestanding cluster (dining table, island, etc.)
      if (opRoll < 0.75) {
        const dx = (rng() * 2 - 1) * 600 * stepScale;
        const dy = (rng() * 2 - 1) * 600 * stepScale;
        group.cx = clamp(group.cx + dx, box.minX + 100, box.maxX - 100);
        group.cy = clamp(group.cy + dy, box.minY + 100, box.maxY - 100);
        updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
      } else {
        group.rotationDeg = normalizeDeg(group.rotationDeg + 90);
        updateGroupWorldPoses(group, state.nodes, ctx.segById, false);
      }
    }

    const candEnergy = evaluateRoomLayoutEnergy(ctx, state.nodes, {
      track,
      allowSingleSideBedHug,
      includeAStar: false,
    });

    const dE = candEnergy.totalEnergy - currEnergy.totalEnergy;
    const accept =
      dE <= 0 || (dE < 50000 && rng() < Math.exp(-dE / Math.max(1, temp)));

    if (accept) {
      currEnergy = candEnergy;
      if (candEnergy.totalEnergy < bestEnergy.totalEnergy) {
        bestEnergy = candEnergy;
        capturePoseSnapshot(state, bestSnap);
      }
    } else {
      restorePoseSnapshot(state, prevSnap);
    }
  }

  // 3. Restore best pose & perform deterministic facing alignment, 10mm modular snap
  // and fast coordinate-descent polish
  restorePoseSnapshot(state, bestSnap);
  capturePoseSnapshot(state, prevSnap);
  applyFacingAlignmentSweep(ctx, state);
  {
    const sweptEnergy = evaluateRoomLayoutEnergy(ctx, state.nodes, {
      track,
      allowSingleSideBedHug,
      includeAStar: false,
    });
    if (sweptEnergy.totalEnergy + 1e-6 < bestEnergy.totalEnergy) {
      bestEnergy = sweptEnergy;
      capturePoseSnapshot(state, bestSnap);
    } else {
      restorePoseSnapshot(state, prevSnap);
    }
  }
  for (const group of state.groups) {
    updateGroupWorldPoses(group, state.nodes, ctx.segById, true);
  }
  bestEnergy = evaluateRoomLayoutEnergy(ctx, state.nodes, {
    track,
    allowSingleSideBedHug,
    includeAStar: false,
  });
  capturePoseSnapshot(state, bestSnap);

  const polishSteps = [60, -60, 20, -20];
  for (let gIdx = 0; gIdx < state.groups.length; gIdx++) {
    const group = state.groups[gIdx];
    for (const delta of polishSteps) {
      capturePoseSnapshot(state, prevSnap);
      if (group.anchorMode === 'flush_wall' && group.boundSegmentId) {
        group.wallS += delta;
      } else {
        group.cx += delta;
      }
      updateGroupWorldPoses(group, state.nodes, ctx.segById, true);
      const ev = evaluateRoomLayoutEnergy(ctx, state.nodes, {
        track,
        allowSingleSideBedHug,
        includeAStar: false,
      });
      if (ev.totalEnergy + 1e-6 < bestEnergy.totalEnergy) {
        bestEnergy = ev;
        capturePoseSnapshot(state, bestSnap);
      } else {
        restorePoseSnapshot(state, prevSnap);
      }
    }
  }

  // One final facing sweep + snap; accept only if energy improves
  restorePoseSnapshot(state, bestSnap);
  capturePoseSnapshot(state, prevSnap);
  applyFacingAlignmentSweep(ctx, state);
  for (const group of state.groups) {
    updateGroupWorldPoses(group, state.nodes, ctx.segById, true);
  }
  {
    const sweptEnergy = evaluateRoomLayoutEnergy(ctx, state.nodes, {
      track,
      allowSingleSideBedHug,
      includeAStar: false,
    });
    if (sweptEnergy.totalEnergy + 1e-6 < bestEnergy.totalEnergy) {
      bestEnergy = sweptEnergy;
      capturePoseSnapshot(state, bestSnap);
    } else {
      restorePoseSnapshot(state, prevSnap);
    }
  }

  restorePoseSnapshot(state, bestSnap);

  // 4. Final full evaluation with 100mm Uint8Array A* connectivity check enabled
  return evaluateRoomLayoutEnergy(ctx, state.nodes, {
    track,
    allowSingleSideBedHug,
    includeAStar: true,
  });
}

// ============================================================================
// Frozen RFC Section 3.5 TrackUtilityScore
// ============================================================================

function computeTrackUtilityScore(params: {
  energy: EnergyBreakdown;
  preservedMustHaveRatio: number;
  storageCapacityRetentionRatio: number;
  optionalItemsRetentionRatio: number;
}): {
  utilityScore: number;
  normalizedTightWarningPenalty: number;
  normalizedPracticalCompromisePenalty: number;
} {
  const {
    energy,
    preservedMustHaveRatio,
    storageCapacityRetentionRatio,
    optionalItemsRetentionRatio,
  } = params;

  const normalizedTightWarningPenalty = Math.min(3, energy.tightWarningPenalty / 50);
  const normalizedPracticalCompromisePenalty = Math.min(
    3,
    energy.practicalCompromisePenalty / 25
  );

  const utilityScore =
    1000 -
    450 * energy.tier0HardConflictCount +
    180 * preservedMustHaveRatio +
    75 * storageCapacityRetentionRatio +
    45 * optionalItemsRetentionRatio -
    35 * normalizedTightWarningPenalty -
    12 * normalizedPracticalCompromisePenalty +
    25 * energy.tier2AestheticAndAxisScore;

  return {
    utilityScore,
    normalizedTightWarningPenalty,
    normalizedPracticalCompromisePenalty,
  };
}

// ============================================================================
// ClusterFocalAxis Extraction (RFC Section 3.6)
// ============================================================================

function inferFocalAxisKind(
  clusterId: string | null | undefined,
  blockName: string
): ClusterFocalAxisKind | null {
  if (clusterId && CLUSTER_TEMPLATES[clusterId]?.focal_axis_kind) {
    return CLUSTER_TEMPLATES[clusterId].focal_axis_kind!;
  }
  const up = blockName.toUpperCase();
  if (up.startsWith('SOFA_')) return 'living_seating';
  if (up.startsWith('DINING_')) return 'dining_table';
  if (up.startsWith('BED_') || up.startsWith('TATAMI_')) return 'bed_headboard';
  if (up.startsWith('DESK_')) return 'study_desk';
  if (up.startsWith('KITCHEN_COUNTER_')) return 'kitchen_work_line';
  return null;
}

function extractClusterFocalAxes(
  roomId: string,
  placements: readonly SolvedFurniturePlacement[],
  globalIndexOffset: number
): ClusterFocalAxis[] {
  const axes: ClusterFocalAxis[] = [];
  const emittedKeys = new Set<string>();

  // Pre-collect surviving nightstands in this room for bed_headboard linkage
  const nightstandGlobalIndices: number[] = [];
  for (let i = 0; i < placements.length; i++) {
    if (placements[i].block_name.toUpperCase().startsWith('NIGHTSTAND')) {
      nightstandGlobalIndices.push(globalIndexOffset + i);
    }
  }

  for (let i = 0; i < placements.length; i++) {
    const p = placements[i];
    const kind = inferFocalAxisKind(p.cluster_id, p.block_name);
    if (!kind) continue;

    // Only emit focal axis on primary anchor blocks for each cluster/kind
    const up = p.block_name.toUpperCase();
    if (
      up.startsWith('NIGHTSTAND') ||
      up.startsWith('COFFEE_TABLE') ||
      up.startsWith('TV_CONSOLE')
    ) {
      continue;
    }

    const key = `${p.cluster_id ?? 'standalone'}:${kind}`;
    if (emittedKeys.has(key)) continue;
    emittedKeys.add(key);

    const rad = ((p.rotation_deg % 360) * Math.PI) / 180;
    // Primary facing direction (+Y in local coordinates)
    const dirX = Number((-Math.sin(rad)).toFixed(4));
    const dirY = Number(Math.cos(rad).toFixed(4));

    const anchorIndices = [globalIndexOffset + i];
    // Include sibling blocks in the same cluster
    if (p.cluster_id) {
      for (let j = 0; j < placements.length; j++) {
        if (j !== i && placements[j].cluster_id === p.cluster_id) {
          anchorIndices.push(globalIndexOffset + j);
        }
      }
    }

    const axis: ClusterFocalAxis = {
      room_id: roomId,
      cluster_id: p.cluster_id ?? `${kind}_${i}`,
      kind,
      center: [p.insert_point[0], p.insert_point[1]],
      primary_dir: [dirX, dirY],
      anchor_furniture_indices: anchorIndices,
    };

    if (kind === 'bed_headboard') {
      axis.surviving_nightstand_indices = [...nightstandGlobalIndices];
    }

    axes.push(axis);
  }

  return axes;
}

// ============================================================================
// Single-Room 4-Track Silent Tournament Solver
// ============================================================================

export function solveRoomLayoutV2(
  room: CompiledRoomTopology,
  ir: RoomSemanticLayoutIR,
  options: { seed?: number; globalIndexOffset?: number } = {}
): RoomSolveResultV2 {
  const t0 = nowMs();
  const baseSeed = options.seed ?? 20260401;
  const globalIndexOffset = options.globalIndexOffset ?? 0;

  const ctx = buildRoomEnergyContext(room, ir);

  // Build baseline Track A state to establish must_have, storage, and optional baselines
  const trackAState = buildTrackCandidateState(ir, {
    track: 'A',
    applyTrackBMorph: false,
    downgradeTier: false,
    dropOptionalNodes: false,
  });

  const baselineMustHaveCount = trackAState.nodes.filter(
    (n) => n.requirement_level === 'must_have'
  ).length;
  const baselineOptionalCount = trackAState.nodes.filter(
    (n) => n.requirement_level === 'optional'
  ).length;
  const baselineStorageArea = computeStorageAreaMm2(trackAState.nodes);

  // Helper to run & score one candidate configuration
  const evaluateTrackConfig = (
    track: SolverTrackId,
    state: TrackCandidateState,
    allowSingleSideBedHug: boolean,
    salt: string
  ): { state: TrackCandidateState; detail: TrackScoreDetail } => {
    // Hard mathematical invariant check before & after SA: ZERO silent must_have deletion
    const mustHaveCount = state.nodes.filter(
      (n) => n.requirement_level === 'must_have'
    ).length;
    if (mustHaveCount !== baselineMustHaveCount) {
      throw new Error(
        `[ergonomicSolverV2] Invariant violation in room "${room.room_id}" track ${track}: ` +
          `must_have count changed from ${baselineMustHaveCount} to ${mustHaveCount}`
      );
    }

    const rng = createMulberry32(
      (baseSeed ^ hashStringToUint32(`${room.room_id}:${track}:${salt}`)) >>> 0
    );
    const energy = optimizeSingleTrack(ctx, state, track, allowSingleSideBedHug, rng);

    const preservedMustHaveRatio = 1.0;
    const storageArea = computeStorageAreaMm2(state.nodes);
    const storageCapacityRetentionRatio =
      baselineStorageArea > 0 ? Math.min(1, storageArea / baselineStorageArea) : 1.0;
    const optionalCount = state.nodes.filter(
      (n) => n.requirement_level === 'optional'
    ).length;
    const optionalItemsRetentionRatio =
      baselineOptionalCount > 0 ? Math.min(1, optionalCount / baselineOptionalCount) : 1.0;

    const scored = computeTrackUtilityScore({
      energy,
      preservedMustHaveRatio,
      storageCapacityRetentionRatio,
      optionalItemsRetentionRatio,
    });

    return {
      state,
      detail: {
        track,
        utilityScore: Number(scored.utilityScore.toFixed(3)),
        energy,
        preservedMustHaveRatio,
        storageCapacityRetentionRatio: Number(storageCapacityRetentionRatio.toFixed(4)),
        optionalItemsRetentionRatio: Number(optionalItemsRetentionRatio.toFixed(4)),
        normalizedTightWarningPenalty: Number(scored.normalizedTightWarningPenalty.toFixed(4)),
        normalizedPracticalCompromisePenalty: Number(
          scored.normalizedPracticalCompromisePenalty.toFixed(4)
        ),
        morphedBlocks: state.morphedBlocks,
        droppedOptionalRoles: state.droppedOptionalRoles,
        singleSideBedHugUsed: energy.singleSideBedHugUsed,
      },
    };
  };

  // --- Track A: Standard Comfort ---
  const resA = evaluateTrackConfig('A', trackAState, false, 'std');

  // --- Track B: Intelligent Morph (sliding wardrobe, wall-backed banquette, etc.) ---
  const trackBState = buildTrackCandidateState(ir, {
    track: 'B',
    applyTrackBMorph: true,
    downgradeTier: false,
    dropOptionalNodes: false,
  });
  const resB = evaluateTrackConfig('B', trackBState, false, 'morph');

  // --- Track C: Pragmatic Compromise (practical clearance band + single-side bed wall hug) ---
  // Try both left and right wall-hug variants for bedrooms (and pick better Track C candidate)
  const hasBed = trackAState.nodes.some((n) => n.block_name.toUpperCase().startsWith('BED_'));
  let resC: { state: TrackCandidateState; detail: TrackScoreDetail };
  if (hasBed) {
    const cLeft = evaluateTrackConfig(
      'C',
      buildTrackCandidateState(ir, {
        track: 'C',
        applyTrackBMorph: false,
        wallHugSide: 'left',
        downgradeTier: false,
        dropOptionalNodes: false,
      }),
      true,
      'hug_left'
    );
    const cRight = evaluateTrackConfig(
      'C',
      buildTrackCandidateState(ir, {
        track: 'C',
        applyTrackBMorph: false,
        wallHugSide: 'right',
        downgradeTier: false,
        dropOptionalNodes: false,
      }),
      true,
      'hug_right'
    );
    resC =
      cLeft.detail.utilityScore >= cRight.detail.utilityScore ? cLeft : cRight;
  } else {
    const trackCState = buildTrackCandidateState(ir, {
      track: 'C',
      applyTrackBMorph: false,
      downgradeTier: false,
      dropOptionalNodes: false,
    });
    resC = evaluateTrackConfig('C', trackCState, true, 'compromise');
  }

  // --- Track D: Modular Tier Downgrade + Optional Trimming (NEVER drops must_have) ---
  const trackDState = buildTrackCandidateState(ir, {
    track: 'D',
    applyTrackBMorph: true,
    wallHugSide: hasBed ? 'left' : undefined,
    downgradeTier: true,
    dropOptionalNodes: true,
  });
  const resD = evaluateTrackConfig('D', trackDState, true, 'downgrade');

  const allTracks = [resA, resB, resC, resD];
  const trackPriority: Record<SolverTrackId, number> = { A: 0, B: 1, C: 2, D: 3 };

  let winner = allTracks[0];
  for (let i = 1; i < allTracks.length; i++) {
    const cand = allTracks[i];
    if (
      cand.detail.utilityScore > winner.detail.utilityScore + 1e-6 ||
      (Math.abs(cand.detail.utilityScore - winner.detail.utilityScore) <= 1e-6 &&
        trackPriority[cand.detail.track] < trackPriority[winner.detail.track])
    ) {
      winner = cand;
    }
  }

  // Final No-Silent-Deletion hard assertion on winning output
  const outputMustHaveCount = winner.state.nodes.filter(
    (n) => n.requirement_level === 'must_have'
  ).length;
  if (outputMustHaveCount !== baselineMustHaveCount) {
    throw new Error(
      `[ergonomicSolverV2] Final must_have invariant failed in room "${room.room_id}": ` +
        `expected ${baselineMustHaveCount}, got ${outputMustHaveCount}`
    );
  }

  const placements: SolvedFurniturePlacement[] = winner.state.nodes.map((nd) => ({
    block_name: nd.block_name,
    room_id: room.room_id,
    insert_point: [snap10(nd.cx), snap10(nd.cy)],
    rotation_deg: normalizeDeg(Math.round(nd.rotation_deg)),
    width: nd.width,
    depth: nd.depth,
    semantic_node_id: nd.node_id,
    cluster_id: nd.cluster_id ?? undefined,
    semantic_role: nd.semantic_role,
    requirement_level: nd.requirement_level,
    morphed_from: nd.morphed_from,
  }));

  const furniture_blocks: FurnitureBlock[] = placements.map((p) => ({
    block_name: p.block_name,
    room_id: p.room_id,
    insert_point: [p.insert_point[0], p.insert_point[1]],
    rotation_deg: p.rotation_deg,
    width: p.width,
    depth: p.depth,
  }));

  const focal_axes = extractClusterFocalAxes(room.room_id, placements, globalIndexOffset);
  const elapsed_ms = Number((nowMs() - t0).toFixed(2));

  return {
    room_id: room.room_id,
    winning_track: winner.detail.track,
    placements,
    furniture_blocks,
    focal_axes,
    track_scores: allTracks.map((t) => t.detail),
    winning_detail: winner.detail,
    input_must_have_count: baselineMustHaveCount,
    output_must_have_count: outputMustHaveCount,
    elapsed_ms,
  };
}

// ============================================================================
// Whole-Proposal Entrypoint (Supports Full Solve & Single-Room Isolation)
// ============================================================================

export function solveWholeProposalV2(
  params: SolveWholeProposalV2Params
): WholeProposalSolveResultV2 {
  const t0 = nowMs();
  const { topology, roomIrs, seed = 20260401, targetRoomIds, existingBlocks } = params;

  const targetSet =
    targetRoomIds && targetRoomIds.length > 0 ? new Set(targetRoomIds) : null;

  const allFurnitureBlocks: FurnitureBlock[] = [];
  const allPlacements: SolvedFurniturePlacement[] = [];
  const allFocalAxes: ClusterFocalAxis[] = [];
  const winningTrackByRoom: Record<string, SolverTrackId> = {};
  const roomResults: Record<string, RoomSolveResultV2> = {};

  // When doing isolated single-room regeneration, preserve non-target room blocks untouched
  if (targetSet && existingBlocks && existingBlocks.length > 0) {
    const matchedAllIds = new Set<string>(targetSet);
    for (const room of topology.rooms) {
      if (targetSet.has(room.room_id)) {
        for (const bid of room.base_room_ids) matchedAllIds.add(bid);
      }
    }
    for (const block of existingBlocks) {
      if (!matchedAllIds.has(block.room_id)) {
        allFurnitureBlocks.push(block);
        allPlacements.push({ ...block });
      }
    }
  }

  for (const room of topology.rooms) {
    if (targetSet && !targetSet.has(room.room_id)) continue;
    const ir = roomIrs[room.room_id];
    if (!ir) continue;

    const roomRes = solveRoomLayoutV2(room, ir, {
      seed,
      globalIndexOffset: allFurnitureBlocks.length,
    });

    roomResults[room.room_id] = roomRes;
    winningTrackByRoom[room.room_id] = roomRes.winning_track;
    allFurnitureBlocks.push(...roomRes.furniture_blocks);
    allPlacements.push(...roomRes.placements);
    allFocalAxes.push(...roomRes.focal_axes);
  }

  const solver_elapsed_ms = Number((nowMs() - t0).toFixed(2));

  return {
    furniture_blocks: allFurnitureBlocks,
    placements: allPlacements,
    winning_track_by_room: winningTrackByRoom,
    room_results: roomResults,
    focal_axes: allFocalAxes,
    solver_elapsed_ms,
  };
}
