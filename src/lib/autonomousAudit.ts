/**
 * Build4D Stage 4 — Autonomous 3-Tier Proposal Audit & 5-Axis Self-Scoring Engine
 *
 * Implements RFC Section 3.6:
 *   - Pure TypeScript (zero Node.js dependencies; deterministic; < 15ms whole-plan)
 *   - Outputs `AutonomousProposalAudit`:
 *       - `hard_conflicts`: Tier 0 physical/ergonomic redlines (OBB overlap, room overflow,
 *         door swing clash, clearance < hard_min_mm, A* hard walkway blockage)
 *       - `tight_warnings`: Tier 1 tight clearances [hard_min_mm, compromise_min_mm) or
 *         comfort walkway narrow passages
 *       - `practical_compromises`: Pragmatic Chinese-residential adaptations made by Track B/C/D
 *         (sliding wardrobe morph, wall-backed banquette, single-side bed hug, practical aisle band,
 *          or optional item trimming)
 *       - `scores`: 5-axis `ProposalSelfScores` (overall, feasibility, ergonomics, circulation,
 *         storage_efficiency, daylight_sightline) on 0..100 scale.
 */

import {
  type AutonomousAuditEntry,
  type AutonomousProposalAudit,
  type BaseStructure,
  type BimMeta,
  type DesignProposal,
  type FurnitureBlock,
  type Point2D,
  type ProposalSelfScores,
  polygonCentroid,
} from '../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../shared/cadBlocks';
import type { RoomSemanticLayoutIR } from '../shared/spatialIrSchema';
import {
  type CompiledFloorplanTopology,
  type CompiledRoomTopology,
  compileFloorplanTopology,
} from './topologyCompiler';
import {
  CHINESE_RESIDENTIAL_CLEARANCE_CURVES,
  evaluateElasticClearancePenalty,
} from './domain/ergonomicBenchmarksZh';
import {
  type FastObb2D,
  type ObbBoundaryCheckResult,
  buildPolygonFlatBuffers,
  checkObbInsidePolygon,
  createObbFromPose,
  initFrontClearanceObb,
  obbMinDistance,
  obbSatSignedDistance,
} from './solver/obb2dFast';
import { type SolverNodeState, inferFrontClearanceCurveId } from './solver/energyModel';
import type {
  RoomSolveResultV2,
  SolvedFurniturePlacement,
  WholeProposalSolveResultV2,
} from './solver/ergonomicSolverV2';
import { computeUpstreamFingerprint } from './constructionSync';

export interface EvaluateAutonomousAuditParams {
  meta: BimMeta;
  base: BaseStructure;
  proposal: DesignProposal;
  /** Optional pre-compiled post-renovation topology to avoid redundant compilation */
  postTopology?: CompiledFloorplanTopology;
  /** Optional Stage 2 per-room semantic IRs */
  roomIrs?: Record<string, RoomSemanticLayoutIR>;
  /** Optional Stage 3 solver result containing winning tracks, morphs & energy breakdowns */
  solveResult?: WholeProposalSolveResultV2;
  /** Optional fixed timestamp for deterministic testing */
  generatedAt?: number;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function clamp100(v: number): number {
  return Math.max(0, Math.min(100, round1(v)));
}

function getBlockLabel(blockName: string): string {
  return CAD_BLOCK_LIBRARY[blockName]?.label || blockName;
}

function isStorageBlock(blockName: string): boolean {
  const u = blockName.toUpperCase();
  return (
    u.includes('WARDROBE') ||
    u.includes('CLOSET') ||
    u.includes('SHOE') ||
    u.includes('SIDEBOARD') ||
    u.includes('BOOKSHELF') ||
    u.includes('KITCHEN_COUNTER') ||
    u.includes('TATAMI')
  );
}

// V2-WALL-01: furniture may sit flush (0mm) to a wall's inner finish face, but
// penetrating it beyond this tolerance means it is embedded in the wall build-up.
const MAX_WALL_PENETRATION_TOL_MM = 30;
// V2-FACE-01: lateral offset tolerance mirroring energyModel.ts tier 2.2b —
// lateralTerm = max(0, 1 - lateralMm / 1400) reaches zero at 1400mm.
const FACING_LATERAL_TOLERANCE_MM = 1400;

function buildDoorKeepoutObbsForRoom(room: CompiledRoomTopology): Array<{
  opening_id: string;
  obb: FastObb2D;
  center: Point2D;
}> {
  const out: Array<{ opening_id: string; obb: FastObb2D; center: Point2D }> = [];
  for (const seg of room.wall_segments) {
    const dx = seg.inner_end[0] - seg.inner_start[0];
    const dy = seg.inner_end[1] - seg.inner_start[1];
    const len = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / len;
    const uy = dy / len;
    const nx = seg.inward_normal[0];
    const ny = seg.inward_normal[1];
    for (const op of seg.openings) {
      if (!op.swing_into_this_room || op.door_keepout_depth_mm <= 0) continue;
      const midS = (op.s_start_mm + op.s_end_mm) / 2;
      const depth = op.door_keepout_depth_mm;
      const cx = seg.inner_start[0] + ux * midS + nx * (depth / 2);
      const cy = seg.inner_start[1] + uy * midS + ny * (depth / 2);
      const obb = createObbFromPose(cx, cy, op.width_mm, depth, seg.back_rotation_deg);
      out.push({ opening_id: op.opening_id, obb, center: [Math.round(cx), Math.round(cy)] });
    }
  }
  return out;
}

function getRoomFocusPoint(room: CompiledRoomTopology): Point2D {
  if (room.polygon.length >= 3) {
    const c = polygonCentroid(room.polygon);
    return [Math.round(c[0]), Math.round(c[1])];
  }
  return [
    Math.round((room.primary_clear_box.minX + room.primary_clear_box.maxX) / 2),
    Math.round((room.primary_clear_box.minY + room.primary_clear_box.maxY) / 2),
  ];
}

/**
 * Maximum depth (mm) by which a furniture OBB penetrates past a wall's inner
 * finish face, restricted to one solid wall span [s0, s1] along the wall.
 * A non-positive depth means the OBB stays on the room side (flush or clear).
 * Returns the deepest penetrating corner so findings can point at the clash.
 */
function obbWallPenetration(
  obb: FastObb2D,
  innerStart: Point2D,
  innerEnd: Point2D,
  inwardNormal: Point2D,
  s0: number,
  s1: number
): { depthMm: number; corner: Point2D } {
  const dx = innerEnd[0] - innerStart[0];
  const dy = innerEnd[1] - innerStart[1];
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const nx = inwardNormal[0];
  const ny = inwardNormal[1];

  // OBB corner offsets (same convention as `obbDistanceToSegment`)
  const axW = obb.halfW * obb.cos;
  const ayW = obb.halfW * obb.sin;
  const axD = -obb.halfD * obb.sin;
  const ayD = obb.halfD * obb.cos;

  let depth = 0;
  let corner: Point2D = [Math.round(obb.cx), Math.round(obb.cy)];
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      const cx = obb.cx + sx * axW + sy * axD;
      const cy = obb.cy + sx * ayW + sy * ayD;
      const relX = cx - innerStart[0];
      const relY = cy - innerStart[1];
      const proj = relX * ux + relY * uy;
      if (proj < s0 || proj > s1) continue; // corner outside this solid span
      const signed = relX * nx + relY * ny; // > 0 room side, < 0 inside wall
      const pen = -signed;
      if (pen > depth) {
        depth = pen;
        corner = [Math.round(cx), Math.round(cy)];
      }
    }
  }
  return { depthMm: depth, corner };
}

/**
 * Pure, deterministic Stage 4 autonomous audit evaluator (< 15ms).
 * Produces 3-tier findings (`hard_conflicts`, `tight_warnings`, `practical_compromises`)
 * and 5-axis `ProposalSelfScores` without mutating any input.
 */
export function evaluateAutonomousProposalAudit(
  params: EvaluateAutonomousAuditParams
): AutonomousProposalAudit {
  const t0 = nowMs();
  const { meta, base, proposal, solveResult } = params;
  const topology = params.postTopology ?? compileFloorplanTopology(base, proposal, meta);
  const roomIrs = params.roomIrs ?? proposal.room_semantic_irs;
  const upstreamFingerprint = computeUpstreamFingerprint(meta, base, proposal);

  const hardConflicts: AutonomousAuditEntry[] = [];
  const tightWarnings: AutonomousAuditEntry[] = [];
  const practicalCompromises: AutonomousAuditEntry[] = [];
  const winningTrackByRoom: Record<string, 'A' | 'B' | 'C' | 'D'> = {};

  let totalStorageRetention = 0;
  let totalDaylightSightline = 0;
  let totalRoomsScored = 0;
  let totalHardCirculationBlocks = 0;
  let totalComfortCirculationNarrows = 0;
  let totalTightPenaltyNorm = 0;
  let totalCompromisePenaltyNorm = 0;

  const boundaryScratch: ObbBoundaryCheckResult = {
    outsideCornerCount: 0,
    maxOverflowMm: 0,
  };

  for (const room of topology.rooms) {
    const roomSolve: RoomSolveResultV2 | undefined = solveResult?.room_results[room.room_id];
    const winningTrack: 'A' | 'B' | 'C' | 'D' =
      roomSolve?.winning_track ??
      proposal.audit_report?.winning_track_by_room?.[room.room_id] ??
      'A';
    winningTrackByRoom[room.room_id] = winningTrack;

    const roomBlocks: Array<FurnitureBlock & Partial<SolvedFurniturePlacement>> = roomSolve
      ? roomSolve.placements
      : proposal.furniture_blocks.filter(
          (b) => b.room_id === room.room_id || room.base_room_ids.includes(b.room_id)
        );

    const roomFocus = getRoomFocusPoint(room);
    const poly = buildPolygonFlatBuffers(room.polygon);
    const doorKeepouts = buildDoorKeepoutObbsForRoom(room);

    // Build OBBs for all furniture in this room
    const obbs: FastObb2D[] = roomBlocks.map((b) =>
      createObbFromPose(b.insert_point[0], b.insert_point[1], b.width, b.depth, b.rotation_deg)
    );

    // ------------------------------------------------------------------------
    // 1. Geometric Tier 0 hard conflicts (OBB overlap, room overflow, door clash)
    // ------------------------------------------------------------------------
    for (let i = 0; i < roomBlocks.length; i++) {
      const bi = roomBlocks[i];
      const oi = obbs[i];

      // 1a. Room polygon boundary overflow
      if (poly.count >= 3) {
        checkObbInsidePolygon(oi, poly, 15, boundaryScratch);
        if (boundaryScratch.outsideCornerCount > 0 && boundaryScratch.maxOverflowMm > 35) {
          const overflow = Math.round(boundaryScratch.maxOverflowMm);
          hardConflicts.push({
            id: `v2_hc_bounds_${room.room_id}_${i}`,
            level: 'hard_conflict',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: 'V2-GEO-01',
            winning_track: winningTrack,
            actual_mm: -overflow,
            standard_mm: 0,
            focus_point: [Math.round(bi.insert_point[0]), Math.round(bi.insert_point[1])],
            related_block_names: [bi.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」超出房间内表面净界约 ${overflow}mm（受极限尺寸制约已保留核心家具）`,
            suggested_manual_fix_zh: '可微调该家具位置或更换更紧凑的定制尺寸规格',
          });
        }
      }

      // 1b. Door swing keepout clash
      for (const dk of doorKeepouts) {
        const sd = obbSatSignedDistance(oi, dk.obb);
        if (sd < -25) {
          const overlapMm = Math.round(-sd);
          hardConflicts.push({
            id: `v2_hc_door_${room.room_id}_${i}_${dk.opening_id}`,
            level: 'hard_conflict',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: 'V2-DOOR-01',
            winning_track: winningTrack,
            actual_mm: 0,
            standard_mm: overlapMm,
            focus_point: [
              Math.round((bi.insert_point[0] + dk.center[0]) / 2),
              Math.round((bi.insert_point[1] + dk.center[1]) / 2),
            ],
            related_block_names: [bi.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」侵入内开门扇回转区约 ${overlapMm}mm`,
            suggested_manual_fix_zh: '建议将房门改为推拉门/外开门，或缩小邻近柜体深度',
          });
        }
      }

      // 1c. Furniture-furniture physical overlap
      for (let j = i + 1; j < roomBlocks.length; j++) {
        const bj = roomBlocks[j];
        const oj = obbs[j];
        const sd = obbSatSignedDistance(oi, oj);
        if (sd < -20) {
          const overlapMm = Math.round(-sd);
          const midPt: Point2D = [
            Math.round((bi.insert_point[0] + bj.insert_point[0]) / 2),
            Math.round((bi.insert_point[1] + bj.insert_point[1]) / 2),
          ];
          hardConflicts.push({
            id: `v2_hc_overlap_${room.room_id}_${i}_${j}`,
            level: 'hard_conflict',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: 'V2-OBB-01',
            winning_track: winningTrack,
            actual_mm: -overlapMm,
            standard_mm: 0,
            focus_point: midPt,
            dimension_line: {
              p1: [Math.round(bi.insert_point[0]), Math.round(bi.insert_point[1])],
              p2: [Math.round(bj.insert_point[0]), Math.round(bj.insert_point[1])],
              actualMm: 0,
              requiredMm: overlapMm,
            },
            related_block_names: [bi.block_name, bj.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」与「${getBlockLabel(bj.block_name)}」存在约 ${overlapMm}mm 实体干涉（已遵循零删减策略保留）`,
            suggested_manual_fix_zh: '建议在画布中微调摆位或调整定制尺寸',
          });
        }
      }
    }

    // ------------------------------------------------------------------------
    // 2. Front clearance 3-point elastic evaluation (Tier 0 / Tier 1)
    // ------------------------------------------------------------------------
    const clearanceObb = createObbFromPose(0, 0, 100, 100, 0);
    for (let i = 0; i < roomBlocks.length; i++) {
      const bi = roomBlocks[i];
      const curveId = inferFrontClearanceCurveId(
        {
          node_id: bi.semantic_node_id || `b_${i}`,
          semantic_role: bi.semantic_role || '',
          block_name: bi.block_name,
          size_tier: 'standard',
          requirement_level: bi.requirement_level || 'must_have',
          wall_anchor_mode: 'flush_wall',
          bound_segment_id: null,
          relative_constraints: [],
          cx: bi.insert_point[0],
          cy: bi.insert_point[1],
          rotation_deg: bi.rotation_deg,
          width: bi.width,
          depth: bi.depth,
          obb: obbs[i],
        } as SolverNodeState,
        CAD_BLOCK_LIBRARY[bi.block_name]
      );
      if (!curveId) continue;
      const curve = CHINESE_RESIDENTIAL_CLEARANCE_CURVES[curveId];
      if (!curve) continue;

      const oi = obbs[i];
      // Measure actual front clearance to nearest obstacle OBB along +Y front corridor
      initFrontClearanceObb(clearanceObb, oi, curve.comfort_target_mm, 0.9);
      let minFrontMm = curve.comfort_target_mm + 200;
      let blockerIdx = -1;

      for (let j = 0; j < roomBlocks.length; j++) {
        if (j === i) continue;
        // Skip same-cluster paired coffee table for sofa (handled by sofa_to_coffee_table)
        const bj = roomBlocks[j];
        if (bi.cluster_id && bj.cluster_id && bi.cluster_id === bj.cluster_id) {
          const ui = bi.block_name.toUpperCase();
          const uj = bj.block_name.toUpperCase();
          if (
            (ui.includes('BED') && uj.includes('NIGHTSTAND')) ||
            (ui.includes('SOFA') && uj.includes('COFFEE'))
          ) {
            continue;
          }
        }
        const sdClear = obbSatSignedDistance(clearanceObb, obbs[j]);
        if (sdClear < 0) {
          const d = Math.max(0, Math.round(obbMinDistance(oi, obbs[j])));
          if (d < minFrontMm) {
            minFrontMm = d;
            blockerIdx = j;
          }
        }
      }

      if (blockerIdx >= 0 && minFrontMm < curve.comfort_target_mm) {
        const evalRes = evaluateElasticClearancePenalty(minFrontMm, curve);
        const blocker = roomBlocks[blockerIdx];
        const midPt: Point2D = [
          Math.round((bi.insert_point[0] + blocker.insert_point[0]) / 2),
          Math.round((bi.insert_point[1] + blocker.insert_point[1]) / 2),
        ];
        const dimLine = {
          p1: [Math.round(bi.insert_point[0]), Math.round(bi.insert_point[1])] as Point2D,
          p2: [Math.round(blocker.insert_point[0]), Math.round(blocker.insert_point[1])] as Point2D,
          actualMm: minFrontMm,
          requiredMm: curve.comfort_target_mm,
        };

        if (evalRes.zone === 'hard_conflict') {
          hardConflicts.push({
            id: `v2_hc_clr_${room.room_id}_${i}_${blockerIdx}`,
            level: 'hard_conflict',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: `V2-CLR-${curveId.toUpperCase()}`,
            winning_track: winningTrack,
            actual_mm: minFrontMm,
            standard_mm: curve.hard_min_mm,
            focus_point: midPt,
            dimension_line: { ...dimLine, requiredMm: curve.hard_min_mm },
            related_block_names: [bi.block_name, blocker.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」前向净距仅 ${minFrontMm}mm，低于物理安全死线 ${curve.hard_min_mm}mm（受「${getBlockLabel(blocker.block_name)}」挤压）`,
            suggested_manual_fix_zh: '建议切换推拉门/紧凑规格或调整对侧家具深度',
          });
        } else if (evalRes.zone === 'tight_warning') {
          tightWarnings.push({
            id: `v2_tw_clr_${room.room_id}_${i}_${blockerIdx}`,
            level: 'tight_warning',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: `V2-TIGHT-${curveId.toUpperCase()}`,
            winning_track: winningTrack,
            actual_mm: minFrontMm,
            standard_mm: curve.compromise_min_mm,
            focus_point: midPt,
            dimension_line: { ...dimLine, requiredMm: curve.compromise_min_mm },
            related_block_names: [bi.block_name, blocker.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」${curve.label_zh}偏紧（实测 ${minFrontMm}mm，实用下限 ${curve.compromise_min_mm}mm，可通行但稍局促）`,
            suggested_manual_fix_zh: '若追求更宽松体验，可将对应柜体/家具微调 50~100mm',
          });
        } else if (evalRes.zone === 'practical_compromise') {
          practicalCompromises.push({
            id: `v2_pc_clr_${room.room_id}_${i}_${blockerIdx}`,
            level: 'practical_compromise',
            room_id: room.room_id,
            room_label: room.label,
            rule_code: `V2-COMP-${curveId.toUpperCase()}`,
            winning_track: winningTrack,
            actual_mm: minFrontMm,
            standard_mm: curve.comfort_target_mm,
            focus_point: midPt,
            dimension_line: dimLine,
            related_block_names: [bi.block_name, blocker.block_name],
            summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」启用实用通道带：${curve.label_zh} ${minFrontMm}mm（舒适标准 ${curve.comfort_target_mm}mm），完整保住了核心家具与收纳体量`,
          });
        }
      }
    }

    // ------------------------------------------------------------------------
    // 2b. Tier 0 extension — furniture OBB × wall inner-face penetration
    //     (solid spans only, so interior stub walls beside door reveals are caught)
    // ------------------------------------------------------------------------
    for (let i = 0; i < roomBlocks.length; i++) {
      const bi = roomBlocks[i];
      const oi = obbs[i];
      let maxDepth = 0;
      let deepestCorner: Point2D = [Math.round(oi.cx), Math.round(oi.cy)];
      for (const seg of room.wall_segments) {
        for (const span of seg.usable_solid_spans_mm) {
          const r = obbWallPenetration(
            oi,
            seg.inner_start,
            seg.inner_end,
            seg.inward_normal,
            span.s0,
            span.s1
          );
          if (r.depthMm > maxDepth) {
            maxDepth = r.depthMm;
            deepestCorner = r.corner;
          }
        }
      }
      if (maxDepth > MAX_WALL_PENETRATION_TOL_MM) {
        hardConflicts.push({
          id: `v2_hc_wall_${room.room_id}_${i}`,
          level: 'hard_conflict',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-WALL-01',
          winning_track: winningTrack,
          actual_mm: -Math.round(maxDepth),
          standard_mm: 0,
          focus_point: deepestCorner,
          related_block_names: [bi.block_name],
          summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」深入墙体内表面约 ${Math.round(maxDepth)}mm（含门洞旁内嵌墙段）`,
          suggested_manual_fix_zh: '建议将该家具向室内侧移动，或缩减定制深度/更换紧凑规格',
        });
      }
    }

    // ------------------------------------------------------------------------
    // 2c. Tier 2 aesthetic — semantic facing_target lateral offset (> 1400mm),
    //     mirroring energyModel.ts tier 2.2b tolerance exactly.
    // ------------------------------------------------------------------------
    const roomIr = roomIrs?.[room.room_id];
    if (roomIr) {
      const irNodeById = new Map(roomIr.nodes.map((nd) => [nd.node_id, nd]));
      const blockIdxByNodeId = new Map<string, number>();
      for (let i = 0; i < roomBlocks.length; i++) {
        const nid = roomBlocks[i].semantic_node_id;
        if (nid) blockIdxByNodeId.set(nid, i);
      }
      for (let i = 0; i < roomBlocks.length; i++) {
        const bi = roomBlocks[i];
        const ft = irNodeById.get(bi.semantic_node_id || '')?.facing_target;
        if (!ft || !ft.target_id) continue;
        const targetIdx = blockIdxByNodeId.get(ft.target_id);
        if (targetIdx === undefined || targetIdx === i) continue;
        const bj = roomBlocks[targetIdx];
        if (bi.cluster_id && bj.cluster_id && bi.cluster_id === bj.cluster_id) continue;

        const oi = obbs[i];
        const fx = -oi.sin;
        const fy = oi.cos;
        const dx = bj.insert_point[0] - bi.insert_point[0];
        const dy = bj.insert_point[1] - bi.insert_point[1];
        const dist = Math.hypot(dx, dy);
        if (dist < 1) continue;
        if ((fx * dx + fy * dy) / dist <= 0) continue; // target not in front
        const lateralMm = Math.abs(-fy * dx + fx * dy);
        if (lateralMm <= FACING_LATERAL_TOLERANCE_MM) continue;
        tightWarnings.push({
          id: `v2_tw_face_${room.room_id}_${i}_${targetIdx}`,
          level: 'tight_warning',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-FACE-01',
          winning_track: winningTrack,
          actual_mm: Math.round(lateralMm),
          standard_mm: FACING_LATERAL_TOLERANCE_MM,
          focus_point: [
            Math.round((bi.insert_point[0] + bj.insert_point[0]) / 2),
            Math.round((bi.insert_point[1] + bj.insert_point[1]) / 2),
          ],
          related_block_names: [bi.block_name, bj.block_name],
          summary_zh: `${room.label}「${getBlockLabel(bi.block_name)}」与「${getBlockLabel(bj.block_name)}」对位横向偏移约 ${Math.round(lateralMm)}mm，超过 ${FACING_LATERAL_TOLERANCE_MM}mm 容差`,
          suggested_manual_fix_zh: '建议沿墙横向微调任一主体家具，使正面轴线与对位家具中心对齐',
        });
      }
    }

    // ------------------------------------------------------------------------
    // 3. Solver Track B / C / D pragmatic compromises & A* circulation findings
    // ------------------------------------------------------------------------
    if (roomSolve) {
      const detail = roomSolve.winning_detail;
      const energy = detail.energy;

      totalHardCirculationBlocks += energy.aStarHardDisconnectedCount;
      totalComfortCirculationNarrows += energy.aStarComfortDisconnectedCount;
      totalTightPenaltyNorm += detail.normalizedTightWarningPenalty;
      totalCompromisePenaltyNorm += detail.normalizedPracticalCompromisePenalty;
      totalStorageRetention += detail.storageCapacityRetentionRatio;
      totalDaylightSightline += energy.tier2AestheticAndAxisScore;
      totalRoomsScored++;

      if (energy.aStarHardDisconnectedCount > 0) {
        hardConflicts.push({
          id: `v2_hc_astar_${room.room_id}`,
          level: 'hard_conflict',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-CIRC-01',
          winning_track: winningTrack,
          focus_point: roomFocus,
          related_block_names: roomBlocks.map((b) => b.block_name),
          summary_zh: `${room.label}存在 ${energy.aStarHardDisconnectedCount} 条核心动线未满足最低净宽连通要求`,
          suggested_manual_fix_zh: '建议拉大过道两侧家具间距或调整次要家具位置',
        });
      } else if (energy.aStarComfortDisconnectedCount > 0) {
        tightWarnings.push({
          id: `v2_tw_astar_${room.room_id}`,
          level: 'tight_warning',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-CIRC-02',
          winning_track: winningTrack,
          focus_point: roomFocus,
          related_block_names: roomBlocks.map((b) => b.block_name),
          summary_zh: `${room.label}有 ${energy.aStarComfortDisconnectedCount} 段通道处于紧凑通行带（满足安全通行，略窄于舒适宽度）`,
        });
      }

      // Track B morph compromises (e.g. swing wardrobe -> sliding wardrobe, dining -> banquette)
      for (let mIdx = 0; mIdx < detail.morphedBlocks.length; mIdx++) {
        const m = detail.morphedBlocks[mIdx];
        const morphedBlock = roomBlocks.find((b) => b.block_name === m.to);
        practicalCompromises.push({
          id: `v2_pc_morph_${room.room_id}_${mIdx}`,
          level: 'practical_compromise',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-MORPH-01',
          winning_track: winningTrack,
          focus_point: morphedBlock
            ? [Math.round(morphedBlock.insert_point[0]), Math.round(morphedBlock.insert_point[1])]
            : roomFocus,
          related_block_names: [m.from, m.to],
          summary_zh: `${room.label}由 Track ${winningTrack} 形态智变：将「${getBlockLabel(m.from)}」切换为「${getBlockLabel(m.to)}」，释放开门净距并完整保留收纳与功能`,
        });
      }

      // Track C/D single-side bed hug compromise
      if (detail.singleSideBedHugUsed) {
        const bedBlock = roomBlocks.find((b) => b.block_name.toUpperCase().includes('BED'));
        practicalCompromises.push({
          id: `v2_pc_bedhug_${room.room_id}`,
          level: 'practical_compromise',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-BEDHUG-01',
          winning_track: winningTrack,
          focus_point: bedBlock
            ? [Math.round(bedBlock.insert_point[0]), Math.round(bedBlock.insert_point[1])]
            : roomFocus,
          related_block_names: bedBlock ? [bedBlock.block_name] : [],
          summary_zh: `${room.label}采用单侧贴墙摆床策略（Track ${winningTrack}），优先保住标准床尺寸、主通道净宽与整面衣柜收纳，床头插座与双控已自动对齐存活床头柜侧`,
        });
      }

      // Track C/D optional items trimmed (must_have strictly preserved)
      if (detail.droppedOptionalRoles.length > 0) {
        practicalCompromises.push({
          id: `v2_pc_opt_${room.room_id}`,
          level: 'practical_compromise',
          room_id: room.room_id,
          room_label: room.label,
          rule_code: 'V2-OPT-01',
          winning_track: winningTrack,
          focus_point: roomFocus,
          related_block_names: [],
          summary_zh: `${room.label}为保障核心动线净宽，省略了 ${detail.droppedOptionalRoles.length} 项非必选配饰（${detail.droppedOptionalRoles.join('、')}），全部核心家具 100% 保留`,
        });
      }
    } else {
      // Standalone audit without solver result: estimate storage & daylight scores from blocks
      const ir = roomIrs?.[room.room_id];
      const storageBlocksCount = roomBlocks.filter((b) => isStorageBlock(b.block_name)).length;
      const irStorageCount = ir
        ? ir.nodes.filter((n) => isStorageBlock(n.block_name)).length
        : storageBlocksCount;
      const storageRatio =
        irStorageCount > 0 ? Math.min(1, storageBlocksCount / irStorageCount) : 1;
      totalStorageRetention += storageRatio;
      totalDaylightSightline += 0.84;
      totalRoomsScored++;
    }
  }

  // --------------------------------------------------------------------------
  // 4. Compute 5-Axis ProposalSelfScores (0..100)
  // --------------------------------------------------------------------------
  const roomDenom = Math.max(1, totalRoomsScored);
  const hardCount = hardConflicts.length;
  const tightCount = tightWarnings.length;
  const compCount = practicalCompromises.length;

  const feasibility = clamp100(100 - hardCount * 22 - totalHardCirculationBlocks * 12);
  const ergonomics = clamp100(
    100 -
      hardCount * 14 -
      tightCount * 6 -
      (totalTightPenaltyNorm / roomDenom) * 14 -
      (totalCompromisePenaltyNorm / roomDenom) * 6 -
      compCount * 1.5
  );
  const circulation = clamp100(
    100 -
      totalHardCirculationBlocks * 28 -
      totalComfortCirculationNarrows * 7 -
      hardConflicts.filter((h) => h.rule_code.includes('DOOR') || h.rule_code.includes('CIRC')).length * 14
  );
  const storageEfficiency = clamp100((totalStorageRetention / roomDenom) * 100);
  const daylightSightline = clamp100(60 + (totalDaylightSightline / roomDenom) * 40);

  const overall = clamp100(
    feasibility * 0.3 +
      ergonomics * 0.25 +
      circulation * 0.2 +
      storageEfficiency * 0.15 +
      daylightSightline * 0.1
  );

  const scores: ProposalSelfScores = {
    overall,
    feasibility,
    ergonomics,
    circulation,
    storage_efficiency: storageEfficiency,
    daylight_sightline: daylightSightline,
  };

  const solverElapsedMs = solveResult
    ? solveResult.solver_elapsed_ms
    : Math.max(0.1, round1(nowMs() - t0));

  return {
    engine_version: 'neuro_symbolic_v2',
    generated_at: params.generatedAt ?? Date.now(),
    upstream_fingerprint: upstreamFingerprint,
    solver_elapsed_ms: solverElapsedMs,
    winning_track_by_room: winningTrackByRoom,
    scores,
    hard_conflicts: hardConflicts,
    tight_warnings: tightWarnings,
    practical_compromises: practicalCompromises,
  };
}
