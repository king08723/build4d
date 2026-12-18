/**
 * Build4D Spatial Planning V2 — End-to-End Neuro-Symbolic Orchestrator
 *
 * Chains:
 *   Stage 0: `compileFloorplanTopology` (wall inner surfaces, solid spans, portals, MEP Manhattan dist)
 *   Stage 1: `runMacroRenovationStage` (zero-mm-coordinate macro IR + 10mm redline compiler)
 *   Stage 1.5: Post-renovation `compileFloorplanTopology` (half-edge oblique-capable `post_rooms`)
 *   Stage 2: `runRoomSemanticPlanningStage` (closed-boundary per-room IR with pLimit(3) & <2m2 fast path)
 *   Stage 3: Autonomous 4-track active layout solver (`solveWholeProposalV2`)
 *            (multi-source CSP + cluster-aware SA + 100mm Uint8Array A* + zero must_have deletion)
 *   Stage 4: `enrichProposalWithConstructionPlans` (A-05~A-08 sync)
 *
 * Also implements `runRegenerateRoomV2` for strict single-room isolated regeneration
 * without modifying any non-target room's existing furniture layout.
 */

import fs from 'fs';
import path from 'path';
import type {
  BimDocument,
  DesignProposal,
  FurnitureBlock,
  Point2D,
  RoomFunctionKind,
} from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import type {
  AlongWallPreference,
  MacroRenovationIR,
  RoomSemanticLayoutIR,
  SemanticFurnitureNode,
} from '../../shared/spatialIrSchema';
import {
  type CompiledFloorplanTopology,
  type CompiledRoomTopology,
  type SemanticWallSegment,
  compileFloorplanTopology,
} from '../../lib/topologyCompiler';
import {
  CLUSTER_TEMPLATES,
  expandClusterToWorldPlacements,
} from '../../lib/domain/clusterTemplates';
import {
  type WholeProposalSolveResultV2,
  solveWholeProposalV2,
} from '../../lib/solver/ergonomicSolverV2';
import { evaluateAutonomousProposalAudit } from '../../lib/autonomousAudit';
import { enrichProposalWithConstructionPlans } from '../../lib/constructionSync';
import type { ResolvedSlotRuntime, VisionAdapter } from '../providers/types';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import { runMacroRenovationStage } from './macroRenovationPlanner';
import { runRoomSemanticPlanningStage } from './roomSemanticPlanner';
import {
  type VlmCritiqueLoopResult,
  runVlmCritiqueLoop,
} from './vlmLayoutCritic';

export type PlannerV2StageStatus = 'running' | 'completed' | 'skipped' | 'failed';

export type PlannerV2StageCallback = (
  stageId: string,
  status: PlannerV2StageStatus,
  detail?: string
) => void;

// ============================================================================
// Temporary Stage 3 Initializer (PR #2 -> replaced by solveWholeProposalV2 in PR #3A)
// ============================================================================

function snap10(v: number): number {
  return Math.round(v / 10) * 10;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function pickAnchorSpanAlongWall(
  seg: SemanticWallSegment,
  blockWidthMm: number,
  pref: AlongWallPreference
): number {
  const spans =
    seg.usable_solid_spans_mm.length > 0
      ? seg.usable_solid_spans_mm
      : [{ s0: 0, s1: seg.clear_length_mm, length_mm: seg.clear_length_mm }];

  // Pick longest usable span that can fit (or longest overall)
  const sorted = [...spans].sort((a, b) => b.length_mm - a.length_mm);
  const chosen = sorted[0];
  const halfW = Math.min(blockWidthMm / 2, chosen.length_mm / 2);
  const minS = chosen.s0 + halfW;
  const maxS = Math.max(minS, chosen.s1 - halfW);

  if (pref === 'near_start') return minS;
  if (pref === 'near_end') return maxS;
  if (pref === 'near_window') {
    const win = seg.openings.find(
      (o) => o.kind === 'window' || o.kind === 'bay_window' || o.kind === 'french_window'
    );
    if (win) {
      const winMid = (win.s_start_mm + win.s_end_mm) / 2;
      return clamp(winMid, minS, maxS);
    }
  }
  if (pref === 'away_from_door') {
    const door = seg.openings.find(
      (o) => o.kind === 'door' || o.kind === 'entry_door' || o.kind === 'sliding_door'
    );
    if (door) {
      const doorMid = (door.s_start_mm + door.s_end_mm) / 2;
      return Math.abs(minS - doorMid) >= Math.abs(maxS - doorMid) ? minS : maxS;
    }
  }
  return (minS + maxS) / 2;
}

function computeWallAnchoredCenter(
  seg: SemanticWallSegment,
  blockWidthMm: number,
  blockDepthMm: number,
  pref: AlongWallPreference,
  wallGapMm = 20
): Point2D {
  const dx = seg.inner_end[0] - seg.inner_start[0];
  const dy = seg.inner_end[1] - seg.inner_start[1];
  const len = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;

  const s = pickAnchorSpanAlongWall(seg, blockWidthMm, pref);
  const baseX = seg.inner_start[0] + ux * s;
  const baseY = seg.inner_start[1] + uy * s;

  const inwardDist = blockDepthMm / 2 + wallGapMm;
  return [
    snap10(baseX + seg.inward_normal[0] * inwardDist),
    snap10(baseY + seg.inward_normal[1] * inwardDist),
  ];
}

function clampPointToClearBox(
  pt: Point2D,
  widthMm: number,
  depthMm: number,
  rotationDeg: number,
  box: { minX: number; minY: number; maxX: number; maxY: number }
): Point2D {
  const rad = ((rotationDeg % 360) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const halfX = (widthMm * cos + depthMm * sin) / 2;
  const halfY = (widthMm * sin + depthMm * cos) / 2;

  const minX = box.minX + halfX;
  const maxX = box.maxX - halfX;
  const minY = box.minY + halfY;
  const maxY = box.maxY - halfY;

  const cx = minX <= maxX ? clamp(pt[0], minX, maxX) : (box.minX + box.maxX) / 2;
  const cy = minY <= maxY ? clamp(pt[1], minY, maxY) : (box.minY + box.maxY) / 2;
  return [snap10(cx), snap10(cy)];
}

/**
 * Temporary PR #2 initial placement converter: materializes a RoomSemanticLayoutIR
 * into world-space FurnitureBlock[] using `expandClusterToWorldPlacements` and
 * wall inner surface frames. Replaced by `solveWholeProposalV2` in PR #3A.
 */
export function materializeRoomSemanticIrToBlocks(
  room: CompiledRoomTopology,
  ir: RoomSemanticLayoutIR
): FurnitureBlock[] {
  const segById = new Map(room.wall_segments.map((s) => [s.segment_id, s]));
  const blocks: FurnitureBlock[] = [];
  const placedClusterIds = new Set<string>();
  const placedNodeCoords = new Map<string, { center: Point2D; rot: number; w: number; d: number }>();

  const pickSegmentForNode = (node: SemanticFurnitureNode): SemanticWallSegment | null => {
    const pref = node.wall_anchor.preferred_segment_id;
    if (pref && segById.has(pref)) return segById.get(pref)!;
    for (const fb of node.wall_anchor.fallback_segment_ids) {
      if (segById.has(fb)) return segById.get(fb)!;
    }
    return room.wall_segments[0] ?? null;
  };

  for (const node of ir.nodes) {
    const def = CAD_BLOCK_LIBRARY[node.block_name];
    if (!def) continue;

    // If this node belongs to a registered cluster template and is the first node of that cluster,
    // expand the whole cluster rigidly around the anchor wall.
    if (node.cluster_id && CLUSTER_TEMPLATES[node.cluster_id]) {
      if (placedClusterIds.has(node.cluster_id)) {
        continue;
      }
      const tpl = CLUSTER_TEMPLATES[node.cluster_id];
      const anchorMember = tpl.members.find((m) => m.is_anchor) || tpl.members[0];
      const anchorDef = CAD_BLOCK_LIBRARY[anchorMember.tiers[node.size_tier]] || def;
      const seg = pickSegmentForNode(node);

      let anchorCenter: Point2D;
      let anchorRot: number;

      if (seg && tpl.anchor_mode === 'flush_wall') {
        anchorRot = seg.back_rotation_deg;
        anchorCenter = computeWallAnchoredCenter(
          seg,
          anchorDef.defaultWidth,
          anchorDef.defaultDepth,
          node.wall_anchor.along_wall_preference
        );
      } else {
        anchorRot = seg ? seg.back_rotation_deg : 0;
        anchorCenter = [
          snap10((room.primary_clear_box.minX + room.primary_clear_box.maxX) / 2),
          snap10((room.primary_clear_box.minY + room.primary_clear_box.maxY) / 2),
        ];
      }

      anchorCenter = clampPointToClearBox(
        anchorCenter,
        anchorDef.defaultWidth,
        anchorDef.defaultDepth,
        anchorRot,
        room.primary_clear_box
      );

      const expanded = expandClusterToWorldPlacements(
        tpl,
        node.size_tier,
        anchorCenter,
        anchorRot,
        { snap10mm: true }
      );
      placedClusterIds.add(node.cluster_id);

      for (const item of expanded) {
        const clampedCenter = clampPointToClearBox(
          item.insert_point,
          item.width,
          item.depth,
          item.rotation_deg,
          room.primary_clear_box
        );
        blocks.push({
          block_name: item.block_name,
          room_id: room.room_id,
          insert_point: clampedCenter,
          rotation_deg: item.rotation_deg,
          width: item.width,
          depth: item.depth,
        });
      }
      placedNodeCoords.set(node.node_id, {
        center: anchorCenter,
        rot: anchorRot,
        w: anchorDef.defaultWidth,
        d: anchorDef.defaultDepth,
      });
      continue;
    }

    // Standalone semantic node (not belonging to a cluster template)
    const seg = pickSegmentForNode(node);
    let rot = seg ? seg.back_rotation_deg : 0;
    let center: Point2D;

    const frontConstraint = node.relative_constraints.find(
      (c) => c.relation === 'in_front_of' && placedNodeCoords.has(c.target_id)
    );
    if (frontConstraint) {
      const target = placedNodeCoords.get(frontConstraint.target_id)!;
      const rad = ((target.rot % 360) * Math.PI) / 180;
      const fx = -Math.sin(rad);
      const fy = Math.cos(rad);
      const gap = frontConstraint.preferred_gap_mm ?? 420;
      const dist = target.d / 2 + gap + def.defaultDepth / 2;
      rot = target.rot;
      center = [snap10(target.center[0] + fx * dist), snap10(target.center[1] + fy * dist)];
    } else if (seg && node.wall_anchor.mode === 'flush_wall') {
      center = computeWallAnchoredCenter(
        seg,
        def.defaultWidth,
        def.defaultDepth,
        node.wall_anchor.along_wall_preference
      );
    } else {
      center = [
        snap10((room.primary_clear_box.minX + room.primary_clear_box.maxX) / 2),
        snap10((room.primary_clear_box.minY + room.primary_clear_box.maxY) / 2),
      ];
    }

    center = clampPointToClearBox(
      center,
      def.defaultWidth,
      def.defaultDepth,
      rot,
      room.primary_clear_box
    );

    blocks.push({
      block_name: def.block_name,
      room_id: room.room_id,
      insert_point: center,
      rotation_deg: rot,
      width: def.defaultWidth,
      depth: def.defaultDepth,
    });
    placedNodeCoords.set(node.node_id, {
      center,
      rot,
      w: def.defaultWidth,
      d: def.defaultDepth,
    });
  }

  return blocks;
}

// ============================================================================
// Whole-Proposal V2 Orchestrator (proposalCount = 1)
// ============================================================================

export interface SpatialPlanningV2Result {
  proposals: DesignProposal[];
  macroIr: MacroRenovationIR;
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  postTopology: CompiledFloorplanTopology;
  solveResult: WholeProposalSolveResultV2;
  vlmCritique?: VlmCritiqueLoopResult;
  warnings: string[];
  llmCallCount: number;
  fastPathRoomIds: string[];
}

// ============================================================================
// Optional planner debug snapshot dump (off by default)
//
// Set `SPATIAL_PLANNER_DEBUG=1` (or `SPATIAL_PLANNER_DEBUG_DIR=/abs/path`) to
// persist every run's intermediate IRs — `macroIr` (Stage 1), `roomIrs`
// (Stage 2), `postTopology`, `solveResult` (Stage 3), `audit_report` — as JSON
// under `<dataDir>/planner-debug/<timestamp>_<proposalId>/`. These are the
// "排期快照" artifacts that are otherwise memory-only and lost after the job
// completes. Writes are best-effort and never affect planning results.
// ============================================================================

interface PlannerDebugSnapshotInput {
  proposalId: string;
  kind: 'generate-proposals' | 'regenerate-room';
  meta: unknown;
  baseStructure: unknown;
  macroIr?: unknown;
  macroCompiled?: unknown;
  roomIrs: unknown;
  postTopology: unknown;
  solveResult: unknown;
  auditReport: unknown;
  proposal: unknown;
  vlmCritique?: unknown;
  warnings: string[];
  llmCallCount: number;
  fastPathRoomIds: string[];
}

function resolvePlannerDebugDir(): string | null {
  if (process.env.SPATIAL_PLANNER_DEBUG !== '1' && !process.env.SPATIAL_PLANNER_DEBUG_DIR) {
    return null;
  }
  if (process.env.SPATIAL_PLANNER_DEBUG_DIR) {
    return path.resolve(process.env.SPATIAL_PLANNER_DEBUG_DIR);
  }
  const base = process.env.DATA_DIR || 'data';
  return path.resolve(base, 'planner-debug');
}

function dumpPlannerDebugSnapshot(input: PlannerDebugSnapshotInput): void {
  const root = resolvePlannerDebugDir();
  if (!root) return;
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = path.join(root, `${stamp}_${input.proposalId}`);
    fs.mkdirSync(dir, { recursive: true });
    const write = (name: string, data: unknown) => {
      try {
        fs.writeFileSync(path.join(dir, name), JSON.stringify(data, null, 2));
      } catch {
        // Best-effort: a single unserializable artifact must never break planning.
      }
    };
    write('meta.json', input.meta);
    write('base_structure.json', input.baseStructure);
    if (input.macroIr !== undefined) write('macro_ir.json', input.macroIr);
    if (input.macroCompiled !== undefined) write('macro_compiled.json', input.macroCompiled);
    write('room_semantic_irs.json', input.roomIrs);
    write('post_topology.json', input.postTopology);
    write('solve_result.json', input.solveResult);
    write('audit_report.json', input.auditReport);
    if (input.vlmCritique !== undefined) write('vlm_critique.json', input.vlmCritique);
    write('proposal.json', input.proposal);
    write('summary.json', {
      kind: input.kind,
      proposalId: input.proposalId,
      capturedAt: new Date().toISOString(),
      llmCallCount: input.llmCallCount,
      fastPathRoomIds: input.fastPathRoomIds,
      warnings: input.warnings,
      files: fs.readdirSync(dir).sort(),
    });
  } catch {
    // Best-effort: never let debug writes break the planning pipeline.
  }
}

export async function runSpatialPlanningV2(params: {
  document: BimDocument;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  visionAdapter?: VisionAdapter;
  enableVlmCritique?: boolean;
  onProgress?: (msg: string) => void;
  onStageChange?: PlannerV2StageCallback;
}): Promise<SpatialPlanningV2Result> {
  const {
    document,
    clientBrief,
    runtime,
    visionAdapter = defaultVisionAdapter,
    enableVlmCritique = true,
    onProgress,
    onStageChange,
  } = params;

  const warnings: string[] = [];

  // Stage 0: Compile Base Topology
  onStageChange?.('topology_compile', 'running', '正在编译原始户型墙段拓扑与管井距离...');
  onProgress?.('Stage 0：正在编译原始户型墙段拓扑与管井距离...');
  const baseTopology = compileFloorplanTopology(document.base_structure, null, document.meta);
  onStageChange?.(
    'topology_compile',
    'completed',
    `已编译 ${baseTopology.rooms.length} 个房间、${baseTopology.portals.length} 个门洞连通边`
  );

  // Stage 1: Macro Renovation & Zoning IR
  onStageChange?.('macro_renovation', 'running', '正在推理宏观结构拆改与功能分区...');
  const macroResult = await runMacroRenovationStage({
    document,
    topology: baseTopology,
    clientBrief,
    runtime,
    visionAdapter,
    onProgress,
  });
  warnings.push(...macroResult.compiled.warnings);

  const proposalId = `prop_v2_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const structuralDraft: DesignProposal = {
    proposal_id: proposalId,
    proposal_name: '神经符号综合最优方案（V2）',
    design_rationale: macroResult.ir.strategy_summary_zh,
    demolished_walls: macroResult.compiled.demolished_walls,
    new_walls: macroResult.compiled.new_walls,
    new_openings: macroResult.compiled.new_openings,
    furniture_blocks: [],
  };

  // Re-compile post-renovation topology using oblique-capable half-edge room reconstruction
  const postTopology = compileFloorplanTopology(
    document.base_structure,
    structuralDraft,
    document.meta
  );

  // Apply Stage 1 room_function_overrides to matching post_rooms. Piece-level
  // overrides are keyed by the deterministic `pr_NN` room id (compiled from
  // subdivided-closet detection); base-room overrides apply to any linked base room.
  for (const room of postTopology.rooms) {
    let override:
      | { function_kind: RoomFunctionKind; label: string }
      | undefined;

    const direct = macroResult.compiled.room_function_overrides[room.room_id];
    if (direct) {
      override = direct;
    } else {
      for (const baseId of room.base_room_ids || []) {
        const candidate = macroResult.compiled.room_function_overrides[baseId];
        if (candidate) {
          override = candidate;
          break;
        }
      }
    }

    if (override) {
      room.function_kind = override.function_kind;
      room.label = override.label;
    }
  }

  onStageChange?.(
    'macro_renovation',
    'completed',
    `拆墙 ${macroResult.compiled.demolished_walls.length} 处、新建隔墙 ${macroResult.compiled.new_walls.length} 处、重构 ${postTopology.rooms.length} 个房间`
  );

  // Stage 2: Concurrent Per-Room Semantic Scene Graph IR
  onStageChange?.(
    'room_semantic',
    'running',
    `正在并发规划 ${postTopology.rooms.length} 个房间的语义家具布局（并发上限 3）...`
  );
  const stage2Result = await runRoomSemanticPlanningStage({
    topology: postTopology,
    clientBrief,
    macroStrategySummary: macroResult.ir.strategy_summary_zh,
    runtime,
    visionAdapter,
    concurrency: 3,
    onRoomProgress: ({ label, completed, total, fastPath }) => {
      const tag = fastPath ? '规则快路径' : '语义规划';
      const detail = `已完成 ${completed}/${total} 个房间（${label}·${tag}）`;
      onProgress?.(`Stage 2：${detail}`);
      onStageChange?.('room_semantic', 'running', detail);
    },
  });
  warnings.push(...stage2Result.warnings);
  onStageChange?.(
    'room_semantic',
    'completed',
    `已完成全部 ${postTopology.rooms.length} 个房间（LLM ${stage2Result.llmCallCount} 次，快路径 ${stage2Result.fastPathRoomIds.length} 间）`
  );

  // Stage 3: Autonomous 4-Track Active Layout Solver (ergonomicSolverV2)
  onStageChange?.('layout_solve', 'running', '正在执行四轨静默锦标赛与簇感知人体工学求解...');
  onProgress?.('Stage 3：正在执行四轨静默锦标赛与簇感知人体工学求解...');

  const solveResult = solveWholeProposalV2({
    topology: postTopology,
    roomIrs: stage2Result.roomIrs,
  });

  const roomRationaleSummary = postTopology.rooms
    .map((r) => {
      const rIr = stage2Result.roomIrs[r.room_id];
      return rIr?.layout_rationale_zh ? `${r.label}：${rIr.layout_rationale_zh}` : '';
    })
    .filter(Boolean)
    .join('；');

  const solvedProposal: DesignProposal = {
    ...structuralDraft,
    design_rationale: [macroResult.ir.strategy_summary_zh, roomRationaleSummary]
      .filter(Boolean)
      .join('\n'),
    furniture_blocks: solveResult.placements,
    room_semantic_irs: stage2Result.roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };

  onStageChange?.(
    'layout_solve',
    'completed',
    `已完成 ${solvedProposal.furniture_blocks.length} 件家具的四轨主动求解（耗时 ${solveResult.solver_elapsed_ms}ms）`
  );

  // Stage 4: Construction Plan Enrichment (A-05~A-08 semantic sync) + Autonomous 3-Tier Audit
  onStageChange?.('construction_sync', 'running', '正在同步水电点位、吊顶灯具、地面铺贴与三级自治审计...');
  onProgress?.('Stage 4：正在同步水电点位、吊顶灯具、地面铺贴与三级自治审计...');
  const enrichedBase = enrichProposalWithConstructionPlans(
    document.meta,
    document.base_structure,
    solvedProposal,
    { preserveManualMep: false, focalAxes: solveResult.focal_axes }
  ).proposal;
  const auditReport = evaluateAutonomousProposalAudit({
    meta: document.meta,
    base: document.base_structure,
    proposal: enrichedBase,
    postTopology,
    roomIrs: stage2Result.roomIrs,
    solveResult,
  });
  let finalProposal: DesignProposal = {
    ...enrichedBase,
    audit_report: auditReport,
    room_semantic_irs: stage2Result.roomIrs,
    focal_axes: solveResult.focal_axes,
    planner_engine: 'v2',
  };
  let finalRoomIrs = stage2Result.roomIrs;
  let finalSolveResult = solveResult;
  let finalAuditReport = auditReport;
  let vlmCritique: VlmCritiqueLoopResult | undefined;

  // Phase 4: Optional single-round autonomous VLM visual critique & monotonic patch loop
  if (enableVlmCritique) {
    vlmCritique = await runVlmCritiqueLoop({
      document,
      proposal: finalProposal,
      postTopology,
      roomIrs: finalRoomIrs,
      solveResult: finalSolveResult,
      auditReport: finalAuditReport,
      clientBrief,
      runtime,
      visionAdapter,
      onProgress: (msg) => {
        onProgress?.(msg);
        onStageChange?.('construction_sync', 'running', msg);
      },
    });
    warnings.push(...vlmCritique.warnings);
    if (vlmCritique.accepted) {
      finalProposal = vlmCritique.proposal;
      finalRoomIrs = vlmCritique.roomIrs;
      finalSolveResult = vlmCritique.solveResult;
      finalAuditReport = vlmCritique.auditReport;
    }
  }

  // PR #5B deliverable hardening:
  // (a) persist the Phase-4 VLM critique decision into the audit report provenance so the
  //     accepted / rolled-back / not-triggered outcome survives into the persisted report;
  // (b) surface residual hard conflicts as a human-readable summary in the warnings deliverable.
  if (vlmCritique) {
    finalAuditReport = {
      ...finalAuditReport,
      vlm_critique: {
        decision: vlmCritique.accepted
          ? 'accepted'
          : vlmCritique.rolledBack
            ? 'rolled_back'
            : 'not_triggered',
        reason: vlmCritique.reason,
        before_score: vlmCritique.beforeScore,
        after_score: vlmCritique.afterScore,
      },
    };
    finalProposal = { ...finalProposal, audit_report: finalAuditReport };
  }
  if (finalAuditReport.hard_conflicts.length > 0) {
    const preview = finalAuditReport.hard_conflicts
      .slice(0, 4)
      .map((c) => `${c.room_label || c.room_id}·${c.summary_zh}`)
      .join('；');
    warnings.push(
      `自治审计检出 ${finalAuditReport.hard_conflicts.length} 项硬冲突：${preview}${
        finalAuditReport.hard_conflicts.length > 4 ? ' 等' : ''
      }`
    );
  }

  const critiqueSuffix = vlmCritique?.accepted
    ? `，VLM 视觉闭环提升至 ${finalAuditReport.scores.overall} 分`
    : vlmCritique?.rolledBack
      ? '，VLM 候选未超越原方案已自动回滚'
      : '';

  onStageChange?.(
    'construction_sync',
    'completed',
    `已完成施工图深化同步与自治审计（综合自评 ${finalAuditReport.scores.overall} 分，残余硬冲突 ${finalAuditReport.hard_conflicts.length} 项${critiqueSuffix}）`
  );

  dumpPlannerDebugSnapshot({
    proposalId,
    kind: 'generate-proposals',
    meta: document.meta,
    baseStructure: document.base_structure,
    macroIr: macroResult.ir,
    macroCompiled: macroResult.compiled,
    roomIrs: finalRoomIrs,
    postTopology,
    solveResult: finalSolveResult,
    auditReport: finalAuditReport,
    proposal: finalProposal,
    vlmCritique,
    warnings,
    llmCallCount: 1 + stage2Result.llmCallCount + (vlmCritique?.llmCalls ?? 0),
    fastPathRoomIds: stage2Result.fastPathRoomIds,
  });

  return {
    proposals: [finalProposal],
    macroIr: macroResult.ir,
    roomIrs: finalRoomIrs,
    postTopology,
    solveResult: finalSolveResult,
    vlmCritique,
    warnings,
    llmCallCount: 1 + stage2Result.llmCallCount + (vlmCritique?.llmCalls ?? 0),
    fastPathRoomIds: stage2Result.fastPathRoomIds,
  };
}

// ============================================================================
// Single-Room Isolated Regeneration (RFC Section 1.1)
// ============================================================================

export interface RegenerateRoomV2Result {
  proposal: DesignProposal;
  regeneratedRoomIds: string[];
  roomIrs: Record<string, RoomSemanticLayoutIR>;
  solveResult: WholeProposalSolveResultV2;
  warnings: string[];
  llmCallCount: number;
}

/**
 * Regenerates ONLY the specified `targetRoomIds` inside an existing DesignProposal,
 * strictly preserving all furniture blocks in non-target rooms byte-for-byte untouched.
 */
export async function runRegenerateRoomV2(params: {
  document: BimDocument;
  proposal: DesignProposal;
  targetRoomIds: string[];
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  visionAdapter?: VisionAdapter;
  onProgress?: (msg: string) => void;
  onStageChange?: PlannerV2StageCallback;
}): Promise<RegenerateRoomV2Result> {
  const {
    document,
    proposal,
    targetRoomIds,
    clientBrief,
    runtime,
    visionAdapter = defaultVisionAdapter,
    onProgress,
    onStageChange,
  } = params;

  onStageChange?.('topology_compile', 'running', '正在编译目标房间拆改后拓扑...');
  const postTopology = compileFloorplanTopology(document.base_structure, proposal, document.meta);

  // Resolve target room IDs (accept either post_room.id or linked base_room_id)
  const requestedSet = new Set(targetRoomIds.map((id) => id.trim()).filter(Boolean));
  const matchedRooms = postTopology.rooms.filter(
    (r) => requestedSet.has(r.room_id) || r.base_room_ids.some((bid) => requestedSet.has(bid))
  );
  if (matchedRooms.length === 0) {
    throw new Error(`未在当前方案中找到目标房间：${targetRoomIds.join(', ')}`);
  }

  const matchedPostRoomIds = matchedRooms.map((r) => r.room_id);
  const matchedAllIds = new Set<string>(matchedPostRoomIds);
  for (const r of matchedRooms) {
    for (const bid of r.base_room_ids) {
      matchedAllIds.add(bid);
    }
  }

  onStageChange?.(
    'topology_compile',
    'completed',
    `已锁定 ${matchedRooms.map((r) => r.label).join('、')} 进行局部重生成`
  );

  // Stage 2: Isolated per-room semantic planning ONLY for target rooms
  onStageChange?.(
    'room_semantic',
    'running',
    `正在重新规划 ${matchedRooms.map((r) => r.label).join('、')} 的语义布局...`
  );
  const stage2Result = await runRoomSemanticPlanningStage({
    topology: postTopology,
    clientBrief,
    macroStrategySummary: proposal.design_rationale,
    runtime,
    visionAdapter,
    targetRoomIds: matchedPostRoomIds,
    concurrency: 3,
    onRoomProgress: ({ label, completed, total }) => {
      const detail = `已完成局部重生成 ${completed}/${total}（${label}）`;
      onProgress?.(detail);
      onStageChange?.('room_semantic', 'running', detail);
    },
  });
  onStageChange?.(
    'room_semantic',
    'completed',
    `已完成 ${matchedPostRoomIds.length} 个目标房间的语义规划`
  );

  // Stage 3: Solve ONLY target room blocks via ergonomicSolverV2; non-target blocks pass through untouched
  onStageChange?.('layout_solve', 'running', '正在执行目标房间四轨求解（非目标房间保持锁定）...');
  const untouchedCount = (proposal.furniture_blocks || []).filter(
    (b) => !matchedAllIds.has(b.room_id)
  ).length;

  const solveResult = solveWholeProposalV2({
    topology: postTopology,
    roomIrs: stage2Result.roomIrs,
    targetRoomIds: matchedPostRoomIds,
    existingBlocks: proposal.furniture_blocks || [],
  });

  const mergedRoomIrs: Record<string, RoomSemanticLayoutIR> = {
    ...(proposal.room_semantic_irs || {}),
    ...stage2Result.roomIrs,
  };
  const preservedNonTargetAxes = (proposal.focal_axes || []).filter(
    (ax) => !matchedAllIds.has(ax.room_id)
  );
  const mergedFocalAxes = [...preservedNonTargetAxes, ...solveResult.focal_axes];

  const mergedProposal: DesignProposal = {
    ...proposal,
    furniture_blocks: solveResult.placements,
    room_semantic_irs: mergedRoomIrs,
    focal_axes: mergedFocalAxes,
    planner_engine: 'v2',
  };
  const updatedTargetCount = solveResult.placements.length - untouchedCount;
  onStageChange?.(
    'layout_solve',
    'completed',
    `已更新目标房间 ${updatedTargetCount} 件家具（耗时 ${solveResult.solver_elapsed_ms}ms），保留其余房间 ${untouchedCount} 件家具不变`
  );

  // Stage 4: Refresh A-05~A-08 while preserving manual MEP edits + refresh Autonomous Audit
  onStageChange?.('construction_sync', 'running', '正在同步刷新施工深化图与三级自治审计...');
  const enrichedBase = enrichProposalWithConstructionPlans(
    document.meta,
    document.base_structure,
    mergedProposal,
    { preserveManualMep: true, focalAxes: mergedFocalAxes }
  ).proposal;
  const auditReport = evaluateAutonomousProposalAudit({
    meta: document.meta,
    base: document.base_structure,
    proposal: enrichedBase,
    postTopology,
    roomIrs: mergedRoomIrs,
    solveResult,
  });
  const enriched: DesignProposal = {
    ...enrichedBase,
    audit_report: auditReport,
    room_semantic_irs: mergedRoomIrs,
    focal_axes: mergedFocalAxes,
    planner_engine: 'v2',
  };
  onStageChange?.('construction_sync', 'completed', '局部重生成、施工深化同步与自治审计完成');

  dumpPlannerDebugSnapshot({
    proposalId: proposal.proposal_id,
    kind: 'regenerate-room',
    meta: document.meta,
    baseStructure: document.base_structure,
    roomIrs: stage2Result.roomIrs,
    postTopology,
    solveResult,
    auditReport,
    proposal: enriched,
    warnings: stage2Result.warnings,
    llmCallCount: stage2Result.llmCallCount,
    fastPathRoomIds: stage2Result.fastPathRoomIds,
  });

  return {
    proposal: enriched,
    regeneratedRoomIds: matchedPostRoomIds,
    roomIrs: stage2Result.roomIrs,
    solveResult,
    warnings: stage2Result.warnings,
    llmCallCount: stage2Result.llmCallCount,
  };
}
