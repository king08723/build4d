/**
 * 3-Tier Neuro-Symbolic Layout Energy Model (Tier 0 / Tier 1 / Tier 2)
 *
 * Implements RFC Section 3.5:
 *   - Tier 0: Physical redlines (room polygon bounds, OBB overlap, inward door swing keepout,
 *             tall cabinet window occlusion, MEP hard distance limit, clearance < hard_min_mm,
 *             A* hard walkway blockage)
 *   - Tier 1: 3-point elastic clearance penalties (`evaluateElasticClearancePenalty`) split into
 *             `tight_warning` ([hard_min, compromise_min)) and `practical_compromise` ([compromise_min, comfort_target))
 *   - Tier 2: Cluster axis alignment, relative semantic constraints, wall-flush alignment,
 *             portal sightline privacy, and curtain-box daylight tolerance
 *
 * 100% pure TypeScript (zero Node.js dependencies).
 */

import type { MepNodeType, Point2D } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, type CadBlockDefinition } from '../../shared/cadBlocks';
import type {
  RoomSemanticLayoutIR,
  SemanticFacingTarget,
  SemanticRelativeConstraint,
} from '../../shared/spatialIrSchema';
import type { CompiledRoomTopology, SemanticWallSegment } from '../topologyCompiler';
import {
  CHINESE_RESIDENTIAL_CLEARANCE_CURVES,
  CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM,
  type ClearanceCurveId,
  type MepDistanceRuleId,
  evaluateElasticClearancePenalty,
} from '../domain/ergonomicBenchmarksZh';
import {
  type FastObb2D,
  type ObbBoundaryCheckResult,
  type PolygonFlatBuffers,
  aabbDisjoint,
  buildPolygonFlatBuffers,
  checkObbInsidePolygon,
  createEmptyObb,
  initObbFromPose,
  obbDistanceToSegment,
  obbOverlapAreaApprox,
  obbSatSignedDistance,
  raycastToObb,
  raycastToSegment,
} from './obb2dFast';
import {
  type CirculationPairCheck,
  type RoomGridWorkspace,
  createRoomGridWorkspace,
  evaluateRoomCirculationGrid,
} from './occupancyGridAStar';

export type SolverTrackId = 'A' | 'B' | 'C' | 'D';

export interface SolverNodeState {
  node_id: string;
  cluster_id?: string | null;
  semantic_role: string;
  block_name: string;
  size_tier: 'compact' | 'standard' | 'generous';
  requirement_level: 'must_have' | 'optional';
  wall_anchor_mode: 'flush_wall' | 'freestanding_coupled';
  bound_segment_id: string | null;
  morphed_from?: string;
  clearance_curve_id?: ClearanceCurveId;
  mep_rule_id?: MepDistanceRuleId;
  facing_target?: SemanticFacingTarget | null;
  relative_constraints: SemanticRelativeConstraint[];
  /** Mutable pose optimized by SA */
  cx: number;
  cy: number;
  rotation_deg: number;
  width: number;
  depth: number;
  /** Pre-cached OBB updated whenever pose changes */
  obb: FastObb2D;
}

export interface DoorKeepoutObstacle {
  opening_id: string;
  segment_id: string;
  is_swing_keepout: boolean;
  obb: FastObb2D;
}

export interface WindowSpanObstacle {
  opening_id: string;
  segment_id: string;
  p0: Point2D;
  p1: Point2D;
  sill_height_mm: number;
}

export interface RoomEnergyContext {
  room: CompiledRoomTopology;
  ir: RoomSemanticLayoutIR;
  poly: PolygonFlatBuffers;
  segById: Map<string, SemanticWallSegment>;
  doorKeepouts: DoorKeepoutObstacle[];
  windowSpans: WindowSpanObstacle[];
  gridWorkspace: RoomGridWorkspace;
  hardWalkwayMm: number;
  comfortWalkwayMm: number;
  /** Scratch buffer to avoid per-call allocations */
  boundaryScratch: ObbBoundaryCheckResult;
}

export interface EnergyEvaluationOptions {
  track: SolverTrackId;
  /** Track C / D allows a double bed to hug one side wall (requiring accessible clearance on the opposite side) */
  allowSingleSideBedHug: boolean;
  /** When true, runs full 100mm Uint8Array A* connectivity check (used at CSP init, checkpoints & final selection) */
  includeAStar: boolean;
}

export interface EnergyBreakdown {
  totalEnergy: number;
  tier0HardConflictCount: number;
  tier0Penalty: number;
  tightWarningPenalty: number;
  practicalCompromisePenalty: number;
  /** Normalized 0..1 score for Tier 2 alignment, wall-flushness, sightline, daylight */
  tier2AestheticAndAxisScore: number;
  tier2Penalty: number;
  aStarHardDisconnectedCount: number;
  aStarComfortDisconnectedCount: number;
  singleSideBedHugUsed: boolean;
}

const WALL_OVERFLOW_TOLERANCE_MM = 15;
const PAIR_OVERLAP_TOLERANCE_MM = 8;
const DOOR_OVERLAP_TOLERANCE_MM = 18;
const MAX_RAY_DIST_MM = 6000;

function pickRoomWalkwayThresholds(room: CompiledRoomTopology): {
  hardMinMm: number;
  comfortMm: number;
} {
  switch (room.function_kind) {
    case 'living':
    case 'dining':
    case 'ldk':
      return {
        hardMinMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.primary_ldk_walkway.hard_min_mm,
        comfortMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.primary_ldk_walkway.comfort_target_mm,
      };
    case 'entry':
    case 'corridor':
      return {
        hardMinMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.entry_foyer_walkway.hard_min_mm,
        comfortMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.entry_foyer_walkway.comfort_target_mm,
      };
    case 'kitchen':
      return {
        hardMinMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.kitchen_aisle.hard_min_mm,
        comfortMm: CHINESE_RESIDENTIAL_CLEARANCE_CURVES.kitchen_aisle.comfort_target_mm,
      };
    case 'bathroom':
      return { hardMinMm: 450, comfortMm: 600 };
    default:
      return { hardMinMm: 500, comfortMm: 650 };
  }
}

/**
 * Precomputes static geometry & reusable grid buffers for a room once before running the 4 tracks.
 */
export function buildRoomEnergyContext(
  room: CompiledRoomTopology,
  ir: RoomSemanticLayoutIR
): RoomEnergyContext {
  const poly = buildPolygonFlatBuffers(room.polygon);
  const segById = new Map<string, SemanticWallSegment>();
  const doorKeepouts: DoorKeepoutObstacle[] = [];
  const windowSpans: WindowSpanObstacle[] = [];

  for (const seg of room.wall_segments) {
    segById.set(seg.segment_id, seg);
    const dx = seg.inner_end[0] - seg.inner_start[0];
    const dy = seg.inner_end[1] - seg.inner_start[1];
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;

    for (const op of seg.openings) {
      const midS = (op.s_start_mm + op.s_end_mm) * 0.5;
      const midX = seg.inner_start[0] + ux * midS;
      const midY = seg.inner_start[1] + uy * midS;

      if (op.kind === 'window' || op.kind === 'bay_window' || op.kind === 'french_window') {
        const p0: Point2D = [
          seg.inner_start[0] + ux * op.s_start_mm,
          seg.inner_start[1] + uy * op.s_start_mm,
        ];
        const p1: Point2D = [
          seg.inner_start[0] + ux * op.s_end_mm,
          seg.inner_start[1] + uy * op.s_end_mm,
        ];
        windowSpans.push({
          opening_id: op.opening_id,
          segment_id: seg.segment_id,
          p0,
          p1,
          sill_height_mm: op.sill_height_mm,
        });
      } else {
        // Door / entry_door / sliding_door / archway keepout zone
        const isSwing = op.swing_into_this_room && op.door_keepout_depth_mm > 0;
        const depthMm = isSwing
          ? Math.max(450, Math.min(op.door_keepout_depth_mm, op.width_mm))
          : 420;
        const widthMm = Math.max(400, op.width_mm - 40);
        const cx = midX + seg.inward_normal[0] * (depthMm * 0.5);
        const cy = midY + seg.inward_normal[1] * (depthMm * 0.5);
        const obb = initObbFromPose(
          createEmptyObb(),
          cx,
          cy,
          widthMm,
          depthMm,
          seg.back_rotation_deg
        );
        doorKeepouts.push({
          opening_id: op.opening_id,
          segment_id: seg.segment_id,
          is_swing_keepout: isSwing,
          obb,
        });
      }
    }
  }

  const walkway = pickRoomWalkwayThresholds(room);
  const gridWorkspace = createRoomGridWorkspace(room.polygon, 100, poly);

  return {
    room,
    ir,
    poly,
    segById,
    doorKeepouts,
    windowSpans,
    gridWorkspace,
    hardWalkwayMm: walkway.hardMinMm,
    comfortWalkwayMm: walkway.comfortMm,
    boundaryScratch: { outsideCornerCount: 0, maxOverflowMm: 0 },
  };
}

/**
 * Infers the primary elastic clearance curve for a furniture node.
 */
export function inferFrontClearanceCurveId(
  node: SolverNodeState,
  def: CadBlockDefinition | undefined
): ClearanceCurveId | null {
  const name = node.block_name.toUpperCase();

  // Sliding vs swing wardrobe takes highest precedence so Track B morph immediately changes the curve
  if (name.startsWith('WARDROBE_SLIDING') || def?.doorClearanceMode === 'sliding') {
    return 'wardrobe_sliding_front';
  }
  if (name.startsWith('WARDROBE_')) {
    return 'wardrobe_swing_front';
  }
  if (node.clearance_curve_id) {
    return node.clearance_curve_id;
  }
  if (name.startsWith('TOILET')) return 'toilet_front';
  if (name.startsWith('VANITY')) return 'vanity_front';
  if (name.startsWith('SHOWER')) return 'shower_entry_front';
  if (name.startsWith('FRIDGE')) return 'fridge_door_front';
  if (name.startsWith('WASHER')) return 'washer_door_front';
  if (name.startsWith('DESK')) return 'desk_chair_pullout';
  if (name.startsWith('KITCHEN_COUNTER')) return 'kitchen_aisle';
  if (name.startsWith('DINING_')) return 'dining_chair_pullout';
  if (name.startsWith('BED_')) return 'bed_foot_passage';
  if (name.startsWith('SOFA_')) return 'sofa_to_coffee_table';
  return null;
}

function inferMepRuleId(
  node: SolverNodeState,
  def: CadBlockDefinition | undefined
): MepDistanceRuleId | null {
  if (node.mep_rule_id) return node.mep_rule_id;
  const name = node.block_name.toUpperCase();
  if (name.startsWith('TOILET') || def?.isToilet) return 'toilet_sewage_gravity';
  if (name.includes('STOVE') || def?.utilityNeeds?.requiresFlue) return 'kitchen_stove_flue';
  if (name.includes('SINK')) return 'kitchen_sink_drain';
  if (name.startsWith('VANITY')) return 'vanity_drain';
  if (name.startsWith('SHOWER')) return 'shower_drain';
  if (name.startsWith('WASHER')) return 'washer_drain';
  return null;
}

function matchesMepNodeKind(
  nodeType: MepNodeType,
  kind: 'sewage_stack' | 'flue' | 'water_or_drain'
): boolean {
  if (kind === 'sewage_stack') return nodeType === 'sewage_stack';
  if (kind === 'flue') return nodeType === 'flue';
  return (
    nodeType === 'water_riser' ||
    nodeType === 'main_water_valve' ||
    nodeType === 'floor_drain' ||
    nodeType === 'sewage_stack'
  );
}

/**
 * Casts 3 parallel rays from a face of `node.obb` along `(dirX, dirY)` against
 * room polygon edges and all other furniture OBBs (skipping ignored indices).
 * Returns the minimum clear distance in mm (0 if immediately blocked).
 */
function measureDirectionalClearanceMm(
  nodeIdx: number,
  nodes: readonly SolverNodeState[],
  poly: PolygonFlatBuffers,
  face: 'front' | 'back' | 'left' | 'right',
  sampleFracs: readonly [number, number, number],
  ignoreOtherIndices: Set<number> | null
): number {
  const obb = nodes[nodeIdx].obb;
  // Local axes: uX = (cos, sin), uY = (-sin, cos)
  const uxX = obb.cos;
  const uxY = obb.sin;
  const uyX = -obb.sin;
  const uyY = obb.cos;

  let dirX = 0;
  let dirY = 0;
  let tanX = 0;
  let tanY = 0;
  let faceDist = 0;
  let halfSpan = 0;

  if (face === 'front') {
    dirX = uyX;
    dirY = uyY;
    tanX = uxX;
    tanY = uxY;
    faceDist = obb.halfD;
    halfSpan = obb.halfW;
  } else if (face === 'back') {
    dirX = -uyX;
    dirY = -uyY;
    tanX = uxX;
    tanY = uxY;
    faceDist = obb.halfD;
    halfSpan = obb.halfW;
  } else if (face === 'right') {
    dirX = uxX;
    dirY = uxY;
    tanX = uyX;
    tanY = uyY;
    faceDist = obb.halfW;
    halfSpan = obb.halfD;
  } else {
    dirX = -uxX;
    dirY = -uxY;
    tanX = uyX;
    tanY = uyY;
    faceDist = obb.halfW;
    halfSpan = obb.halfD;
  }

  let minClear = MAX_RAY_DIST_MM;
  const nVerts = poly.count;
  const xs = poly.xs;
  const ys = poly.ys;

  for (let s = 0; s < 3; s++) {
    const frac = sampleFracs[s];
    const ox = obb.cx + dirX * (faceDist + 1) + tanX * (halfSpan * frac);
    const oy = obb.cy + dirY * (faceDist + 1) + tanY * (halfSpan * frac);

    // Intersect room polygon walls
    for (let i = 0, j = nVerts - 1; i < nVerts; j = i++) {
      const hit = raycastToSegment(ox, oy, dirX, dirY, minClear, xs[j], ys[j], xs[i], ys[i]);
      if (hit < minClear) minClear = hit;
    }

    // Intersect other furniture OBBs
    for (let k = 0; k < nodes.length; k++) {
      if (k === nodeIdx) continue;
      if (ignoreOtherIndices && ignoreOtherIndices.has(k)) continue;
      const other = nodes[k].obb;
      const hit = raycastToObb(ox, oy, dirX, dirY, minClear, other);
      if (hit < minClear) minClear = hit;
    }
  }

  return Math.max(0, minClear);
}

/**
 * Evaluates full 3-tier energy for a room's candidate node placements.
 */
export function evaluateRoomLayoutEnergy(
  ctx: RoomEnergyContext,
  nodes: readonly SolverNodeState[],
  options: EnergyEvaluationOptions
): EnergyBreakdown {
  let tier0HardConflictCount = 0;
  let tier0Penalty = 0;
  let tightWarningPenalty = 0;
  let practicalCompromisePenalty = 0;
  let tier2Penalty = 0;
  let singleSideBedHugUsed = false;

  const n = nodes.length;
  const nodeIndexById = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    nodeIndexById.set(nodes[i].node_id, i);
  }

  // -------------------------------------------------------------------------
  // Tier 0.1: Room Polygon Containment (supports concave & oblique rooms)
  // -------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    const res = checkObbInsidePolygon(
      nodes[i].obb,
      ctx.poly,
      WALL_OVERFLOW_TOLERANCE_MM,
      ctx.boundaryScratch
    );
    if (res.outsideCornerCount > 0 && res.maxOverflowMm > 1) {
      tier0HardConflictCount += 1;
      tier0Penalty += 100000 + 60 * res.maxOverflowMm * res.maxOverflowMm;
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.2: Pairwise Furniture OBB Overlap (SAT)
  // -------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    const obbA = nodes[i].obb;
    for (let j = i + 1; j < n; j++) {
      const obbB = nodes[j].obb;
      if (aabbDisjoint(obbA, obbB, 0)) continue;
      const sat = obbSatSignedDistance(obbA, obbB);
      if (sat < -PAIR_OVERLAP_TOLERANCE_MM) {
        const pen = -sat - PAIR_OVERLAP_TOLERANCE_MM;
        const area = obbOverlapAreaApprox(obbA, obbB);
        tier0HardConflictCount += 1;
        tier0Penalty += 100000 + 45 * pen * pen + area * 0.05;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.3: Door Swing & Passage Keepout Intrusion
  // -------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    const obb = nodes[i].obb;
    for (let d = 0; d < ctx.doorKeepouts.length; d++) {
      const dk = ctx.doorKeepouts[d];
      if (aabbDisjoint(obb, dk.obb, 0)) continue;
      const sat = obbSatSignedDistance(obb, dk.obb);
      if (sat < -DOOR_OVERLAP_TOLERANCE_MM) {
        const pen = -sat - DOOR_OVERLAP_TOLERANCE_MM;
        tier0HardConflictCount += 1;
        tier0Penalty += 100000 + 55 * pen * pen;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.4: Tall Cabinet Window Occlusion & Curtain-Box Tolerance
  // -------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    const def = CAD_BLOCK_LIBRARY[node.block_name];
    const isTall =
      Boolean(def?.isTallCabinet) ||
      node.block_name.startsWith('WARDROBE_') ||
      node.block_name.startsWith('FRIDGE_') ||
      node.block_name.startsWith('BOOKSHELF_');

    for (let w = 0; w < ctx.windowSpans.length; w++) {
      const win = ctx.windowSpans[w];
      const dist = obbDistanceToSegment(node.obb, win.p0[0], win.p0[1], win.p1[0], win.p1[1]);
      if (isTall && dist < 140) {
        const deficit = 140 - dist;
        tier0HardConflictCount += 1;
        tier0Penalty += 100000 + 40 * deficit * deficit;
      } else if (dist < 160 && !node.block_name.startsWith('DESK_')) {
        // Tier 2 soft curtain-box tolerance (150-200mm)
        tier2Penalty += ((160 - dist) / 160) * 14;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.5: MEP Hard Pipe Distance Limits (Toilet / Stove / Wet Fixtures)
  // -------------------------------------------------------------------------
  if (ctx.room.mep_nodes_in_or_near.length > 0) {
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      const def = CAD_BLOCK_LIBRARY[node.block_name];
      const ruleId = inferMepRuleId(node, def);
      if (!ruleId) continue;
      const spec = CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM[ruleId];
      let minManhattan = Number.POSITIVE_INFINITY;
      for (const mep of ctx.room.mep_nodes_in_or_near) {
        if (!matchesMepNodeKind(mep.type, spec.mep_node_kind)) continue;
        const d = Math.abs(node.cx - mep.center[0]) + Math.abs(node.cy - mep.center[1]);
        if (d < minManhattan) minManhattan = d;
      }
      if (!Number.isFinite(minManhattan)) continue;
      if (minManhattan > spec.hard_max_mm) {
        const excess = minManhattan - spec.hard_max_mm;
        tier0HardConflictCount += 1;
        tier0Penalty += 100000 + 10 * excess * excess;
      } else if (minManhattan > spec.comfort_max_mm) {
        const ratio =
          (minManhattan - spec.comfort_max_mm) /
          Math.max(1, spec.hard_max_mm - spec.comfort_max_mm);
        practicalCompromisePenalty += 10 * ratio;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.6 & Tier 1: 3-Point Elastic Clearance Curves
  // -------------------------------------------------------------------------
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    const def = CAD_BLOCK_LIBRARY[node.block_name];
    const name = node.block_name.toUpperCase();

    // Helper to record one elastic evaluation
    const recordElastic = (actualMm: number, curveId: ClearanceCurveId) => {
      const curve = CHINESE_RESIDENTIAL_CLEARANCE_CURVES[curveId];
      const res = evaluateElasticClearancePenalty(actualMm, curve);
      if (res.zone === 'hard_conflict') {
        tier0HardConflictCount += 1;
        tier0Penalty += res.penalty;
      } else if (res.zone === 'tight_warning') {
        tightWarningPenalty += res.penalty;
      } else if (res.zone === 'practical_compromise') {
        practicalCompromisePenalty += res.penalty;
      }
    };

    // 1. Bed side accessibility + foot passage
    if (name.startsWith('BED_')) {
      // Ignore bedside nightstands in the same cluster when measuring lower-half side access
      const sameClusterNightstands = new Set<number>();
      for (let j = 0; j < n; j++) {
        if (
          j !== i &&
          nodes[j].block_name.toUpperCase().startsWith('NIGHTSTAND')
        ) {
          sameClusterNightstands.add(j);
        }
      }

      // Measure side access in the lower/middle body of the bed (away from headboard nightstands)
      const leftClear = measureDirectionalClearanceMm(
        i,
        nodes,
        ctx.poly,
        'left',
        [0.05, 0.25, 0.42],
        sameClusterNightstands
      );
      const rightClear = measureDirectionalClearanceMm(
        i,
        nodes,
        ctx.poly,
        'right',
        [0.05, 0.25, 0.42],
        sameClusterNightstands
      );
      const footClear = measureDirectionalClearanceMm(
        i,
        nodes,
        ctx.poly,
        'front',
        [-0.35, 0, 0.35],
        null
      );

      recordElastic(footClear, 'bed_foot_passage');

      if (options.allowSingleSideBedHug) {
        const bestSide = Math.max(leftClear, rightClear);
        const minSide = Math.min(leftClear, rightClear);
        recordElastic(bestSide, 'bed_accessible_side');
        // If one side hugs the wall (< hard_min_mm), record as mild practical compromise rather than hard conflict
        if (minSide < CHINESE_RESIDENTIAL_CLEARANCE_CURVES.bed_accessible_side.hard_min_mm) {
          singleSideBedHugUsed = true;
          practicalCompromisePenalty += 12;
        } else {
          recordElastic(minSide, 'bed_accessible_side');
        }
      } else {
        recordElastic(leftClear, 'bed_accessible_side');
        recordElastic(rightClear, 'bed_accessible_side');
      }
      continue;
    }

    // 2. Dining table / banquette chair pullout clearance
    if (name.startsWith('DINING_')) {
      const frontClear = measureDirectionalClearanceMm(
        i,
        nodes,
        ctx.poly,
        'front',
        [-0.35, 0, 0.35],
        null
      );
      recordElastic(frontClear, 'dining_chair_pullout');
      if (!def?.wallBackedSeat) {
        const backClear = measureDirectionalClearanceMm(
          i,
          nodes,
          ctx.poly,
          'back',
          [-0.35, 0, 0.35],
          null
        );
        recordElastic(backClear, 'dining_chair_pullout');
      }
      continue;
    }

    // 3. Standard front operating clearance (wardrobes, toilet, vanity, shower, fridge, kitchen, desk, sofa)
    let frontCurveId = inferFrontClearanceCurveId(node, def);
    if (frontCurveId === 'primary_ldk_walkway' && name.startsWith('SOFA_') && node.cluster_id) {
      // When a coffee table is present in the same living cluster, the sofa's front
      // ray hits the coffee table first; evaluate the sofa-to-coffee-table curve
      // rather than the wider primary walkway curve.
      const hasCoffeeTable = nodes.some(
        (other) =>
          other.cluster_id === node.cluster_id &&
          other.block_name.toUpperCase().startsWith('COFFEE_TABLE')
      );
      if (hasCoffeeTable) frontCurveId = 'sofa_to_coffee_table';
    }
    if (frontCurveId) {
      const frontClear = measureDirectionalClearanceMm(
        i,
        nodes,
        ctx.poly,
        'front',
        [-0.35, 0, 0.35],
        null
      );
      recordElastic(frontClear, frontCurveId);
    }
  }

  // -------------------------------------------------------------------------
  // Tier 0.7: Optional 100mm Uint8Array A* Circulation Connectivity Check
  // -------------------------------------------------------------------------
  let aStarHardDisconnectedCount = 0;
  let aStarComfortDisconnectedCount = 0;
  if (options.includeAStar && ctx.room.portals.length > 0) {
    const pairs: CirculationPairCheck[] = [];
    const portals = ctx.room.portals;

    // Portal-to-portal circulation
    for (let p = 1; p < portals.length; p++) {
      pairs.push({
        from: portals[0].threshold_center,
        to: portals[p].threshold_center,
      });
    }

    // Primary portal to key furniture operating points (front face + 250mm)
    const primaryPortal = portals[0].threshold_center;
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      if (node.requirement_level !== 'must_have') continue;
      let obb = node.obb;
      // A sofa with a same-cluster coffee table has a narrow sofa-to-coffee gap
      // (e.g. 450mm) that is an ergonomic seated zone, not a 700mm+ main walkway.
      // Route the accessibility target to the front of the coffee table instead.
      if (node.block_name.toUpperCase().startsWith('SOFA_') && node.cluster_id) {
        const coffee = nodes.find(
          (other) =>
            other !== node &&
            other.cluster_id === node.cluster_id &&
            other.block_name.toUpperCase().startsWith('COFFEE_TABLE')
        );
        if (coffee) obb = coffee.obb;
      }
      const opPt: Point2D = [
        obb.cx - obb.sin * (obb.halfD + 220),
        obb.cy + obb.cos * (obb.halfD + 220),
      ];
      pairs.push({ from: primaryPortal, to: opPt });
      if (pairs.length >= 6) break; // cap pair count for deterministic <300ms budget
    }

    const obbs = nodes.map((nd) => nd.obb);
    const circ = evaluateRoomCirculationGrid(
      ctx.gridWorkspace,
      obbs,
      pairs,
      ctx.hardWalkwayMm,
      ctx.comfortWalkwayMm
    );
    aStarHardDisconnectedCount = circ.disconnectedHardCount;
    aStarComfortDisconnectedCount = circ.disconnectedComfortCount;

    if (circ.disconnectedHardCount > 0) {
      tier0HardConflictCount += circ.disconnectedHardCount;
      tier0Penalty += circ.disconnectedHardCount * 100000;
    } else if (circ.disconnectedComfortCount > 0) {
      practicalCompromisePenalty += circ.disconnectedComfortCount * 15;
    }
  }

  // -------------------------------------------------------------------------
  // Tier 2: Wall Flushness, Relative Constraints, Axis Alignment & Sightline
  // -------------------------------------------------------------------------
  let tier2MaxPoints = 0;
  let tier2EarnedPoints = 0;

  // 2.1 Wall-flush alignment for flush_wall nodes
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    if (node.wall_anchor_mode !== 'flush_wall' || !node.bound_segment_id) continue;
    const seg = ctx.segById.get(node.bound_segment_id);
    if (!seg) continue;

    tier2MaxPoints += 1;
    // Distance from back face (-Y) to the bound wall segment
    const backX = node.cx + node.obb.sin * node.obb.halfD;
    const backY = node.cy - node.obb.cos * node.obb.halfD;
    const dx = seg.inner_end[0] - seg.inner_start[0];
    const dy = seg.inner_end[1] - seg.inner_start[1];
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const relX = backX - seg.inner_start[0];
    const relY = backY - seg.inner_start[1];
    const perpDist = Math.abs(relX * seg.inward_normal[0] + relY * seg.inward_normal[1]);
    const projS = relX * ux + relY * uy;

    const distErr = Math.max(0, Math.abs(perpDist - 20) - 25);
    const spanErr = projS < 0 ? -projS : projS > len ? projS - len : 0;
    const wallScore = Math.max(0, 1 - (distErr + spanErr) / 400);
    tier2EarnedPoints += wallScore;
    tier2Penalty += (1 - wallScore) * 18;
  }

  // 2.2 Semantic relative constraints (opposite_aligned, in_front_of, flanking, adjacent, etc.)
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    for (const rel of node.relative_constraints) {
      const targetIdx = nodeIndexById.get(rel.target_id);
      if (targetIdx === undefined) continue;
      const target = nodes[targetIdx];
      tier2MaxPoints += 1;

      const tUxX = target.obb.cos;
      const tUxY = target.obb.sin;
      const tUyX = -target.obb.sin;
      const tUyY = target.obb.cos;
      const dx = node.cx - target.cx;
      const dy = node.cy - target.cy;
      const localX = dx * tUxX + dy * tUxY;
      const localY = dx * tUyX + dy * tUyY;

      let score = 0.5;
      if (rel.relation === 'opposite_aligned') {
        const lateralErr = Math.abs(localX);
        const dotFront =
          -node.obb.sin * (-target.obb.sin) + node.obb.cos * target.obb.cos;
        const facingScore = dotFront < -0.5 ? 1 : 0.2;
        score = facingScore * Math.max(0, 1 - lateralErr / 1000);
      } else if (rel.relation === 'in_front_of') {
        const expectedGap = rel.preferred_gap_mm ?? 420;
        const actualGap = localY - target.obb.halfD - node.obb.halfD;
        const gapErr = Math.abs(actualGap - expectedGap);
        const latErr = Math.abs(localX);
        score = Math.max(0, 1 - (gapErr + latErr) / 900);
      } else if (rel.relation === 'flanking_left' || rel.relation === 'flanking_right') {
        const sign = rel.relation === 'flanking_left' ? -1 : 1;
        const desiredX = sign * (target.obb.halfW + node.obb.halfW + (rel.preferred_gap_mm ?? 20));
        const err = Math.abs(localX - desiredX) + Math.abs(localY - (-target.obb.halfD + node.obb.halfD));
        score = Math.max(0, 1 - err / 800);
      } else if (rel.relation === 'adjacent_along_wall') {
        const dist = Math.hypot(dx, dy);
        const ideal = target.obb.halfW + node.obb.halfW + (rel.preferred_gap_mm ?? 40);
        score = Math.max(0, 1 - Math.abs(dist - ideal) / 1000);
      } else {
        score = 0.7;
      }

      tier2EarnedPoints += score;
      tier2Penalty += (1 - score) * 20;
    }
  }

  // 2.2b Semantic facing_target alignment (e.g. sofa <-> TV console, dining table <-> sideboard)
  for (let i = 0; i < n; i++) {
    const node = nodes[i];
    const ft = node.facing_target;
    if (!ft || !ft.target_id) continue;
    const targetIdx = nodeIndexById.get(ft.target_id);
    if (targetIdx === undefined || targetIdx === i) continue;
    const target = nodes[targetIdx];
    // Intra-cluster rigid template offsets already encode local relationships
    // (e.g. coffee table centered in front of sofa shares the sofa's front axis).
    if (node.cluster_id && target.cluster_id && node.cluster_id === target.cluster_id) continue;

    tier2MaxPoints += 1;
    // Front direction is local +Y: (-sin, cos)
    const fx = -node.obb.sin;
    const fy = node.obb.cos;
    const dx = target.cx - node.cx;
    const dy = target.cy - node.cy;
    const dist = Math.hypot(dx, dy);
    let score = 0;
    if (dist < 1) {
      score = 1;
    } else {
      const frontAlign = (fx * dx + fy * dy) / dist;
      if (frontAlign > 0) {
        // Perpendicular distance from target center to the node's front ray
        const lateralMm = Math.abs(-fy * dx + fx * dy);
        const alignTerm = Math.min(1, frontAlign);
        const lateralTerm = Math.max(0, 1 - lateralMm / 1400);
        score = alignTerm * lateralTerm;
      }
    }
    tier2EarnedPoints += score;
    tier2Penalty += (1 - score) * 20;
  }

  // 2.3 Portal sightline privacy check (bed / toilet directly facing entry portal)
  if (ctx.room.portals.length > 0) {
    const portalPt = ctx.room.portals[0].threshold_center;
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      const name = node.block_name.toUpperCase();
      if (!name.startsWith('BED_') && !name.startsWith('TOILET')) continue;
      tier2MaxPoints += 0.5;
      const vx = portalPt[0] - node.cx;
      const vy = portalPt[1] - node.cy;
      const dist = Math.max(1, Math.hypot(vx, vy));
      // Dot with front direction (+Y = (-sin, cos))
      const align = (-node.obb.sin * vx + node.obb.cos * vy) / dist;
      const directSightPenalty = align > 0.85 ? (align - 0.85) / 0.15 : 0;
      tier2EarnedPoints += 0.5 * (1 - directSightPenalty);
      tier2Penalty += directSightPenalty * 12;
    }
  }

  const tier2AestheticAndAxisScore =
    tier2MaxPoints > 0 ? Math.max(0, Math.min(1, tier2EarnedPoints / tier2MaxPoints)) : 0.8;

  const totalEnergy =
    tier0Penalty + tightWarningPenalty + practicalCompromisePenalty + tier2Penalty;

  return {
    totalEnergy,
    tier0HardConflictCount,
    tier0Penalty,
    tightWarningPenalty,
    practicalCompromisePenalty,
    tier2AestheticAndAxisScore,
    tier2Penalty,
    aStarHardDisconnectedCount,
    aStarComfortDisconnectedCount,
    singleSideBedHugUsed,
  };
}
