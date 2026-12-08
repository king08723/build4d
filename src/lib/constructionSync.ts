import {
  type BaseStructure,
  type BimMeta,
  type CeilingPlanData,
  type CrossDisciplineClash,
  type DesignProposal,
  type Opening,
  type PavingPlanData,
  type Point2D,
  type Wall,
  wallLengthMm,
} from '../shared/bimSchema';
import { reconstructPostRenovationRooms } from './roomTopology';
import { generateMepPointsForProposal } from './mepAutoGenerator';
import {
  generateCeilingAndLightingPlan,
  isPointBlockedByObstacles,
  rebuildLightingCircuits,
} from './ceilingSolver';
import {
  generatePavingPlan,
  recalculatePavingZoneMetrics,
  summarizePavingPlan,
} from './pavingSolver';

export type SyncTargetSheet = 'all' | 'mep' | 'ceiling' | 'lighting' | 'paving';

export interface ConstructionEnrichSummary {
  proposal: DesignProposal;
  postRoomCount: number;
  mepAutoCount: number;
  preservedManualMep: number;
  preservedManualCeilingCount: number;
  preservedManualLightingCount: number;
  preservedManualPavingCount: number;
  openingAvoidedCount: number;
  shearWallWarningCount: number;
  luminaireCount: number;
  circuitCount: number;
  curtainBoxCount: number;
  pavingZoneCount: number;
  thresholdCount: number;
}

/**
 * Deterministic lightweight fingerprint of upstream A-01 ~ A-04 geometry, Z-heights & furniture.
 * Used to detect when A-05 ~ A-08 construction plans are out of date ("dirty") after upstream edits.
 */
export function computeUpstreamFingerprint(
  meta: BimMeta,
  base: BaseStructure,
  proposal: DesignProposal
): string {
  const r = (n: number) => Math.round(n);
  const payload = {
    z: [meta.slab_height_mm ?? 2850, meta.floor_buildup_mm ?? 50],
    bw: base.walls.map((w) => [w.id, r(w.start[0]), r(w.start[1]), r(w.end[0]), r(w.end[1]), w.thickness, w.is_load_bearing ? 1 : 0]),
    bo: base.openings.map((o) => [o.id, o.wall_id, o.type, r(o.offset_from_start), r(o.width)]),
    bb: base.beams.map((b) => [b.id, r(b.start[0]), r(b.start[1]), r(b.end[0]), r(b.end[1]), b.width_lk, b.height_lg]),
    dw: proposal.demolished_walls.map((d) => d.wall_id).sort(),
    nw: proposal.new_walls.map((w) => [w.id ?? '', r(w.start[0]), r(w.start[1]), r(w.end[0]), r(w.end[1]), w.thickness]),
    no: (proposal.new_openings || []).map((o) => [o.id, o.wall_id, o.type, r(o.offset_from_start), r(o.width)]),
    fb: proposal.furniture_blocks.map((f) => [
      f.block_name,
      r(f.insert_point[0]),
      r(f.insert_point[1]),
      r(f.rotation_deg),
      r(f.width),
      r(f.depth),
    ]),
  };
  const str = JSON.stringify(payload);
  // Fast FNV-1a 32-bit hash
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `u_${(h >>> 0).toString(16)}`;
}

/**
 * Returns true if the proposal already has generated construction plans whose upstream hash
 * no longer matches the current A-01 ~ A-04 walls/openings/furniture.
 */
export function isConstructionPlanStale(
  meta: BimMeta,
  base: BaseStructure,
  proposal: DesignProposal | null
): boolean {
  if (!proposal) return false;
  if (!proposal.ceiling_plan && !proposal.paving_plan && (!proposal.mep_points || proposal.mep_points.length === 0)) {
    return false;
  }
  if (!proposal.synced_upstream_hash) return false;
  return proposal.synced_upstream_hash !== computeUpstreamFingerprint(meta, base, proposal);
}

/**
 * Merges a freshly generated CeilingPlanData with existing manually locked items
 * (`source === 'manual'`) across A-06 (zones, curtain boxes, HVAC vents) and A-07 (luminaires).
 */
function mergeManualCeilingAndLighting(
  fresh: CeilingPlanData,
  prev: CeilingPlanData | undefined,
  preserveCeiling: boolean,
  preserveLighting: boolean
): {
  plan: CeilingPlanData;
  preservedCeilingCount: number;
  preservedLightingCount: number;
} {
  if (!prev) {
    return { plan: fresh, preservedCeilingCount: 0, preservedLightingCount: 0 };
  }

  let preservedCeilingCount = 0;
  let preservedLightingCount = 0;

  // 1. Ceiling Zones: keep manually edited specs matched by room_id + kind (with updated polygon)
  const mergedZones = fresh.zones.map((fz) => {
    if (!preserveCeiling) return fz;
    const manualMatch = prev.zones.find(
      (pz) => pz.source === 'manual' && (pz.id === fz.id || (pz.room_id === fz.room_id && pz.kind === fz.kind))
    );
    if (!manualMatch) return fz;
    preservedCeilingCount++;
    return {
      ...fz,
      kind: manualMatch.kind,
      drop_mm: manualMatch.drop_mm,
      finish_elevation_mm: manualMatch.finish_elevation_mm,
      material_label: manualMatch.material_label,
      note: manualMatch.note,
      source: 'manual' as const,
    };
  });

  // 2. Curtain Boxes: keep manually edited width/motorized/elevation matched by opening_id
  const mergedCurtains = fresh.curtain_boxes.map((fc) => {
    if (!preserveCeiling) return fc;
    const manualMatch = prev.curtain_boxes.find(
      (pc) => pc.source === 'manual' && (pc.opening_id === fc.opening_id || pc.id === fc.id)
    );
    if (!manualMatch) return fc;
    preservedCeilingCount++;
    return {
      ...fc,
      width_mm: manualMatch.width_mm,
      motorized: manualMatch.motorized,
      finish_elevation_mm: manualMatch.finish_elevation_mm,
      label: manualMatch.label,
      source: 'manual' as const,
    };
  });

  // 3. HVAC Vents: keep manually placed/edited vents and drop colliding auto vents within 350mm
  const manualVents = preserveCeiling ? prev.hvac_vents.filter((v) => v.source === 'manual') : [];
  preservedCeilingCount += manualVents.length;
  const filteredAutoVents = fresh.hvac_vents.filter(
    (fv) =>
      !manualVents.some(
        (mv) => mv.id === fv.id || Math.hypot(mv.center[0] - fv.center[0], mv.center[1] - fv.center[1]) < 350
      )
  );
  const mergedVents = [...filteredAutoVents, ...manualVents];

  // 4. Luminaires: keep manually placed/edited luminaires and avoid duplicating auto lights within 320mm
  const manualLights = preserveLighting ? prev.luminaires.filter((l) => l.source === 'manual') : [];
  preservedLightingCount += manualLights.length;
  const filteredAutoLights = fresh.luminaires.filter(
    (fl) =>
      !manualLights.some(
        (ml) => ml.id === fl.id || Math.hypot(ml.position[0] - fl.position[0], ml.position[1] - fl.position[1]) < 320
      )
  );
  const mergedLights = [...filteredAutoLights, ...manualLights];

  // 5. Rebuild circuits cleanly around merged luminaires
  const mergedCircuits = rebuildLightingCircuits(fresh.circuits, mergedLights);

  return {
    plan: {
      ...fresh,
      zones: mergedZones,
      curtain_boxes: mergedCurtains,
      hvac_vents: mergedVents,
      luminaires: mergedLights,
      circuits: mergedCircuits,
    },
    preservedCeilingCount,
    preservedLightingCount,
  };
}

/**
 * Merges a freshly generated PavingPlanData with manually locked paving zones & thresholds
 * (`source === 'manual'`), re-evaluating tile counts & waste % against the updated room polygons.
 */
function mergeManualPavingPlan(
  fresh: PavingPlanData,
  prev: PavingPlanData | undefined,
  preserveManual: boolean
): {
  plan: PavingPlanData;
  preservedPavingCount: number;
} {
  if (!prev || !preserveManual) {
    return { plan: fresh, preservedPavingCount: 0 };
  }

  let preservedPavingCount = 0;

  const mergedZones = fresh.zones.map((fz) => {
    const manualMatch = prev.zones.find(
      (pz) => pz.source === 'manual' && (pz.room_id === fz.room_id || pz.room_label === fz.room_label)
    );
    if (!manualMatch) return fz;
    preservedPavingCount++;
    return recalculatePavingZoneMetrics({
      ...fz,
      material: manualMatch.material,
      material_label: manualMatch.material_label,
      pattern: manualMatch.pattern,
      tile_width_mm: manualMatch.tile_width_mm,
      tile_height_mm: manualMatch.tile_height_mm,
      grout_mm: manualMatch.grout_mm,
      grid_origin: manualMatch.grid_origin,
      start_point: manualMatch.start_point,
      elevation_offset_mm: manualMatch.elevation_offset_mm,
      source: 'manual',
    });
  });

  const mergedThresholds = fresh.thresholds.map((ft) => {
    const manualMatch = prev.thresholds.find(
      (pt) => pt.source === 'manual' && (pt.opening_id === ft.opening_id || pt.id === ft.id)
    );
    if (!manualMatch) return ft;
    preservedPavingCount++;
    return {
      ...ft,
      kind: manualMatch.kind,
      depth_mm: manualMatch.depth_mm,
      label: manualMatch.label,
      source: 'manual' as const,
    };
  });

  return {
    plan: summarizePavingPlan({
      ...fresh,
      zones: mergedZones,
      thresholds: mergedThresholds,
    }),
    preservedPavingCount,
  };
}

/**
 * Unified Deterministic Construction Drawing Pipeline (A-05 ~ A-08).
 * Runs in strict topological dependency order with full Manual Pin preservation across all sheets:
 * 1. Reconstruct Post-Renovation Room Polygons (active walls = retained + new - demolished)
 * 2. Opening-Aware Residential MEP Auto-Layout (Electrical + Plumbing + Distribution Boxes)
 * 3. Ceiling Elevation, HVAC Perimeter Soffits, Curtain Pelmets & Anti-Glare Lighting Circuits
 * 4. Floor Paving Finish Zoning, 2D Starting-Point Optimization & Doorway Threshold Stones
 */
export function enrichProposalWithConstructionPlans(
  meta: BimMeta,
  base: BaseStructure,
  proposal: DesignProposal,
  options: { preserveManualMep?: boolean; targetSheet?: SyncTargetSheet } = {
    preserveManualMep: true,
    targetSheet: 'all',
  }
): ConstructionEnrichSummary {
  const preserveManual = options.preserveManualMep !== false;
  const target = options.targetSheet || 'all';
  const postRooms = reconstructPostRenovationRooms(base, proposal);

  // Step 1: MEP (A-05)
  let nextMepPoints = proposal.mep_points || [];
  let mepAutoCount = 0;
  let preservedManualMep = 0;
  let openingAvoidedCount = 0;
  let shearWallWarningCount = 0;

  if (target === 'all' || target === 'mep' || !proposal.mep_points) {
    const mepResult = generateMepPointsForProposal(base, proposal, {
      preserveManual,
      postRooms,
    });
    nextMepPoints = mepResult.points;
    mepAutoCount = mepResult.autoCount;
    preservedManualMep = mepResult.preservedManualCount;
    openingAvoidedCount = mepResult.openingAvoidedCount;
    shearWallWarningCount = mepResult.shearWallWarningCount;
  }

  const withMep: DesignProposal = {
    ...proposal,
    post_rooms: postRooms,
    mep_points: nextMepPoints,
  };

  // Step 2: Ceiling & Lighting (A-06 & A-07)
  let nextCeilingPlan: CeilingPlanData;
  let preservedManualCeilingCount = 0;
  let preservedManualLightingCount = 0;

  if (target === 'all' || target === 'ceiling' || target === 'lighting' || !proposal.ceiling_plan) {
    const freshCeiling = generateCeilingAndLightingPlan(meta, base, withMep, postRooms);
    if (target === 'ceiling' && proposal.ceiling_plan) {
      // Only refresh A-06 ceiling parts; keep A-07 luminaires & circuits untouched
      const merged = mergeManualCeilingAndLighting(freshCeiling, proposal.ceiling_plan, preserveManual, false);
      nextCeilingPlan = {
        ...merged.plan,
        luminaires: proposal.ceiling_plan.luminaires,
        circuits: proposal.ceiling_plan.circuits,
      };
      preservedManualCeilingCount = merged.preservedCeilingCount;
    } else if (target === 'lighting' && proposal.ceiling_plan) {
      // Only refresh A-07 lighting parts; keep A-06 ceiling zones/curtains/vents untouched
      const merged = mergeManualCeilingAndLighting(freshCeiling, proposal.ceiling_plan, false, preserveManual);
      nextCeilingPlan = {
        ...proposal.ceiling_plan,
        luminaires: merged.plan.luminaires,
        circuits: merged.plan.circuits,
      };
      preservedManualLightingCount = merged.preservedLightingCount;
    } else {
      const merged = mergeManualCeilingAndLighting(
        freshCeiling,
        proposal.ceiling_plan,
        preserveManual,
        preserveManual
      );
      nextCeilingPlan = merged.plan;
      preservedManualCeilingCount = merged.preservedCeilingCount;
      preservedManualLightingCount = merged.preservedLightingCount;
    }
  } else {
    nextCeilingPlan = proposal.ceiling_plan;
  }

  // Step 3: Paving (A-08)
  let nextPavingPlan: PavingPlanData;
  let preservedManualPavingCount = 0;

  if (target === 'all' || target === 'paving' || !proposal.paving_plan) {
    const freshPaving = generatePavingPlan(base, withMep, postRooms);
    const mergedPaving = mergeManualPavingPlan(freshPaving, proposal.paving_plan, preserveManual);
    nextPavingPlan = mergedPaving.plan;
    preservedManualPavingCount = mergedPaving.preservedPavingCount;
  } else {
    nextPavingPlan = proposal.paving_plan;
  }

  const upstreamHash = computeUpstreamFingerprint(meta, base, proposal);

  const enriched: DesignProposal = {
    ...withMep,
    ceiling_plan: nextCeilingPlan,
    paving_plan: nextPavingPlan,
    synced_upstream_hash: target === 'all' ? upstreamHash : proposal.synced_upstream_hash ?? upstreamHash,
  };

  return {
    proposal: enriched,
    postRoomCount: postRooms.length,
    mepAutoCount,
    preservedManualMep,
    preservedManualCeilingCount,
    preservedManualLightingCount,
    preservedManualPavingCount,
    openingAvoidedCount,
    shearWallWarningCount,
    luminaireCount: nextCeilingPlan.luminaires.length,
    circuitCount: nextCeilingPlan.circuits.length,
    curtainBoxCount: nextCeilingPlan.curtain_boxes.length,
    pavingZoneCount: nextPavingPlan.zones.length,
    thresholdCount: nextPavingPlan.thresholds.length,
  };
}

/**
 * Live Cross-Discipline Clash Detection across A-01 ~ A-08:
 * 1. A-07 Luminaires colliding with A-01 structural beams or A-06 HVAC vents
 * 2. A-05 MEP points falling inside active door/window openings
 * 3. A-05 electrical sockets falling inside shower wet Zone 0/1
 * 4. A-05 switch panels drifted out of alignment with bound A-07 lighting switches
 */
export function evaluateCrossDisciplineClashes(
  base: BaseStructure,
  proposal: DesignProposal | null
): CrossDisciplineClash[] {
  if (!proposal) return [];
  const clashes: CrossDisciplineClash[] = [];
  const demolished = new Set(proposal.demolished_walls.map((d) => d.wall_id));

  // Build active wall & opening lookup
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) {
    if (!demolished.has(w.id)) wallMap.set(w.id, w);
  }
  proposal.new_walls.forEach((nw, idx) => {
    const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
    wallMap.set(id, {
      id,
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness,
      is_load_bearing: false,
      demolishable: true,
    });
  });

  const activeOpenings: Opening[] = [
    ...base.openings.filter((o) => !demolished.has(o.wall_id)),
    ...(proposal.new_openings || []),
  ];

  // 1. A-07 Luminaires vs A-01 Beams & A-06 HVAC Vents
  if (proposal.ceiling_plan) {
    const { luminaires, hvac_vents, circuits } = proposal.ceiling_plan;
    luminaires.forEach((lt, idx) => {
      const checkPt: Point2D =
        lt.kind === 'linear_strip' && lt.end_position
          ? [(lt.position[0] + lt.end_position[0]) / 2, (lt.position[1] + lt.end_position[1]) / 2]
          : lt.position;

      const hitBeam = isPointBlockedByObstacles(checkPt, base.beams, [], 60);
      if (hitBeam) {
        clashes.push({
          id: `clash_lt_beam_${lt.id}`,
          severity: 'fail',
          sheet: 'lighting',
          title: `${lt.label} 碰撞结构梁底`,
          detail: `灯具 ${lt.id} 落入原始结构梁投影范围内，现场无法开孔嵌入式安装，请移位或改明装`,
          focusPoint: checkPt,
          entity: { kind: 'luminaire', index: idx },
        });
        return;
      }

      const hitVent = isPointBlockedByObstacles(checkPt, [], hvac_vents, 45);
      if (hitVent) {
        clashes.push({
          id: `clash_lt_vent_${lt.id}`,
          severity: 'warn',
          sheet: 'lighting',
          title: `${lt.label} 与空调风口/检修口冲突`,
          detail: `灯具 ${lt.id} 与 A-06 空调风口或检修口位置重叠，建议拉开 150mm 以上净距`,
          focusPoint: checkPt,
          entity: { kind: 'luminaire', index: idx },
        });
      }
    });

    // 4. Switch alignment check between A-05 and A-07
    const mepById = new Map((proposal.mep_points || []).map((m) => [m.id, m]));
    for (const cir of circuits) {
      if (!cir.switch_mep_ids) continue;
      cir.switch_mep_ids.forEach((mepId, sIdx) => {
        if (!mepId) return;
        const swMep = mepById.get(mepId);
        const swPos = cir.switch_positions[sIdx];
        if (!swMep || !swPos) return;
        const drift = Math.hypot(swMep.position[0] - swPos[0], swMep.position[1] - swPos[1]);
        if (drift > 280) {
          clashes.push({
            id: `clash_sw_drift_${cir.id}_${sIdx}`,
            severity: 'warn',
            sheet: 'lighting',
            title: `回路 ${cir.id} 开关与 A-05 面板偏位`,
            detail: `灯控开关与 A-05 水电开关点位 ${mepId} 相距 ${Math.round(drift)}mm，建议对齐`,
            focusPoint: swPos,
          });
        }
      });
    }
  }

  // 2 & 3. A-05 MEP Points vs Active Openings & Shower Wet Zone
  const mepPoints = proposal.mep_points || [];
  const showerBlocks = proposal.furniture_blocks.filter((f) =>
    f.block_name.toUpperCase().includes('SHOWER')
  );

  mepPoints.forEach((mp, idx) => {
    // Check opening overlap (skip floor drains)
    if (mp.kind !== 'drain_outlet') {
      for (const op of activeOpenings) {
        const w = wallMap.get(op.wall_id);
        if (!w) continue;
        const len = wallLengthMm(w.start, w.end);
        if (len < 100) continue;
        const ux = (w.end[0] - w.start[0]) / len;
        const uy = (w.end[1] - w.start[1]) / len;
        const proj = (mp.position[0] - w.start[0]) * ux + (mp.position[1] - w.start[1]) * uy;
        const perp = Math.abs((mp.position[0] - w.start[0]) * (-uy) + (mp.position[1] - w.start[1]) * ux);
        if (
          proj > op.offset_from_start + 30 &&
          proj < op.offset_from_start + op.width - 30 &&
          perp < w.thickness / 2 + 85
        ) {
          clashes.push({
            id: `clash_mep_op_${mp.id}`,
            severity: 'fail',
            sheet: 'mep',
            title: `${mp.label} 落入门窗洞口内`,
            detail: `水电点位 ${mp.id} 位于门窗洞口净宽区间内，无法在墙体埋设底盒，请拖移至实墙垛`,
            focusPoint: mp.position,
            entity: { kind: 'mep_point', index: idx },
          });
          break;
        }
      }
    }

    // Check shower wet Zone 0/1 electrical exclusion
    if (mp.system === 'electrical' && mp.kind !== 'switch_panel') {
      for (const sb of showerBlocks) {
        const rad = ((-sb.rotation_deg % 360) * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const dx = mp.position[0] - sb.insert_point[0];
        const dy = mp.position[1] - sb.insert_point[1];
        const lx = Math.abs(dx * c - dy * s);
        const ly = Math.abs(dx * s + dy * c);
        if (lx < sb.width / 2 + 40 && ly < sb.depth / 2 + 40) {
          clashes.push({
            id: `clash_mep_shower_${mp.id}`,
            severity: 'fail',
            sheet: 'mep',
            title: `${mp.label} 误入淋浴湿区`,
            detail: `强电点位 ${mp.id} 位于淋浴房 0/1 涉水禁区，违反 GB 50096 用电安全规范`,
            focusPoint: mp.position,
            entity: { kind: 'mep_point', index: idx },
          });
          break;
        }
      }
    }
  });

  return clashes;
}
