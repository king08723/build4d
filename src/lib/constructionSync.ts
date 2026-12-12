import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type BimDocument,
  type BimMeta,
  type CeilingPlanData,
  type CrossDisciplineClash,
  type DataProvenance,
  type DesignProposal,
  type Opening,
  type PavingPlanData,
  type Point2D,
  type Wall,
  polygonAreaM2,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { pointInPolygon2D, reconstructPostRenovationRooms } from './roomTopology';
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
import { getActiveOpenings } from './wallGeometry';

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
    z: [meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM, meta.floor_buildup_mm ?? DEFAULT_FLOOR_BUILDUP_MM],
    bw: base.walls.map((w) => [w.id, r(w.start[0]), r(w.start[1]), r(w.end[0]), r(w.end[1]), w.thickness, w.is_load_bearing ? 1 : 0]),
    bo: base.openings.map((o) => [
      o.id,
      o.wall_id,
      o.type,
      r(o.offset_from_start),
      r(o.width),
      r(o.height),
      r(o.sill_height_ld),
      o.trim_width_mm ?? -1,
      o.handle_depth_mm ?? -1,
    ]),
    bb: base.beams.map((b) => [b.id, r(b.start[0]), r(b.start[1]), r(b.end[0]), r(b.end[1]), b.width_lk, b.height_lg]),
    br: base.rooms.map((rm) => [rm.id, r(rm.elevation_mm), rm.elevation_source ?? 'estimated']),
    dw: proposal.demolished_walls
      .map((d) => [
        d.wall_id,
        d.segment?.[0] ? r(d.segment[0][0]) : -1,
        d.segment?.[0] ? r(d.segment[0][1]) : -1,
        d.segment?.[1] ? r(d.segment[1][0]) : -1,
        d.segment?.[1] ? r(d.segment[1][1]) : -1,
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || Number(a[1]) - Number(b[1])),
    nw: proposal.new_walls.map((w) => [w.id ?? '', r(w.start[0]), r(w.start[1]), r(w.end[0]), r(w.end[1]), w.thickness]),
    no: (proposal.new_openings || []).map((o) => [
      o.id,
      o.wall_id,
      o.type,
      r(o.offset_from_start),
      r(o.width),
      r(o.height),
      r(o.sill_height_ld),
      o.trim_width_mm ?? -1,
      o.handle_depth_mm ?? -1,
    ]),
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

  // Partial-wall demolition aware active openings & resolved host walls via wallGeometry SSOT
  const resolvedOpenings = getActiveOpenings(base, proposal, { includeNewOpenings: true });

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
      for (const { opening: op, hostWall: w } of resolvedOpenings) {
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

/**
 * Bidirectionally updates a room's elevation_mm / elevation_source / original_label across
 * base_structure.rooms, every proposal's post_rooms (matched via base_room_ids, exact ID, or
 * centroid containment fallback), and paving_plan.zones so edits in proposal stage persist
 * across subsequent "同步施工图" (enrichProposalWithConstructionPlans) runs.
 */
export function applyRoomElevationUpdate(
  doc: BimDocument,
  roomId: string,
  patch: { elevation_mm?: number; elevation_source?: DataProvenance; original_label?: string }
): BimDocument {
  const baseRooms = doc.base_structure.rooms;
  const matchedBaseIds = new Set<string>();
  const matchedPostIds = new Set<string>();

  if (baseRooms.some((r) => r.id === roomId)) {
    matchedBaseIds.add(roomId);
  }

  // Resolve any post_rooms whose ID matches roomId, and trace back to linked base_structure.rooms
  for (const p of doc.design_proposals) {
    for (const pr of p.post_rooms || []) {
      if (pr.id === roomId) {
        matchedPostIds.add(pr.id);
        if (pr.base_room_ids && pr.base_room_ids.length > 0) {
          for (const bid of pr.base_room_ids) matchedBaseIds.add(bid);
        } else {
          // Legacy project fallback: match base rooms whose centroid falls inside pr.polygon (or pr centroid inside base)
          const prCenter = polygonCentroid(pr.polygon);
          for (const br of baseRooms) {
            if (
              pointInPolygon2D(prCenter, br.polygon) ||
              pointInPolygon2D(polygonCentroid(br.polygon), pr.polygon)
            ) {
              matchedBaseIds.add(br.id);
            }
          }
        }
      }
    }
  }

  // Forward-resolve all post_rooms linked to matchedBaseIds
  for (const p of doc.design_proposals) {
    for (const pr of p.post_rooms || []) {
      if (matchedPostIds.has(pr.id)) continue;
      if (pr.base_room_ids?.some((bid) => matchedBaseIds.has(bid))) {
        matchedPostIds.add(pr.id);
      } else {
        const prCenter = polygonCentroid(pr.polygon);
        if (
          baseRooms.some(
            (br) => matchedBaseIds.has(br.id) && pointInPolygon2D(prCenter, br.polygon)
          )
        ) {
          matchedPostIds.add(pr.id);
        }
      }
    }
  }

  const nextBaseRooms = baseRooms.map((r) =>
    matchedBaseIds.has(r.id)
      ? {
          ...r,
          ...(patch.elevation_mm !== undefined ? { elevation_mm: patch.elevation_mm } : {}),
          ...(patch.elevation_source !== undefined
            ? { elevation_source: patch.elevation_source }
            : {}),
          ...(patch.original_label !== undefined ? { original_label: patch.original_label } : {}),
        }
      : r
  );

  const nextProposals = doc.design_proposals.map((p) => {
    const nextPostRooms = p.post_rooms?.map((pr) =>
      matchedPostIds.has(pr.id) || pr.id === roomId
        ? {
            ...pr,
            ...(patch.elevation_mm !== undefined ? { elevation_mm: patch.elevation_mm } : {}),
            ...(patch.elevation_source !== undefined
              ? { elevation_source: patch.elevation_source }
              : {}),
            ...(patch.original_label !== undefined ? { label: patch.original_label } : {}),
          }
        : pr
    );

    const nextPavingPlan =
      p.paving_plan && patch.elevation_mm !== undefined
        ? {
            ...p.paving_plan,
            zones: p.paving_plan.zones.map((z) =>
              matchedPostIds.has(z.room_id) || matchedBaseIds.has(z.room_id) || z.room_id === roomId
                ? { ...z, elevation_offset_mm: patch.elevation_mm! }
                : z
            ),
          }
        : p.paving_plan;

    return {
      ...p,
      ...(nextPostRooms ? { post_rooms: nextPostRooms } : {}),
      ...(nextPavingPlan ? { paving_plan: nextPavingPlan } : {}),
    };
  });

  return {
    ...doc,
    base_structure: {
      ...doc.base_structure,
      rooms: nextBaseRooms,
    },
    design_proposals: nextProposals,
  };
}

/**
 * Proportionally scales the entire BimDocument (meta.registration, base_structure, and every
 * proposal's walls, openings, furniture, MEP, post_rooms, ceiling_plan, and paving_plan) by `ratio`.
 * Pure function suitable for single-step atomic Undo/Redo via commitDoc.
 */
export function applyScaleCalibrationToDoc(doc: BimDocument, ratio: number): BimDocument {
  if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10 || Math.abs(ratio - 1) < 1e-6) {
    return doc;
  }

  const scalePt = (pt: Point2D): Point2D => [
    Math.round((pt[0] * ratio) / 5) * 5,
    Math.round((pt[1] * ratio) / 5) * 5,
  ];
  const scalePoly = (poly: Point2D[]): Point2D[] => poly.map(scalePt);

  const nextBaseRooms = doc.base_structure.rooms.map((r) => ({
    ...r,
    polygon: scalePoly(r.polygon),
  }));
  const computedArea = nextBaseRooms.reduce((sum, r) => sum + polygonAreaM2(r.polygon), 0);
  const prevScaleMmPerPx = doc.meta.scale_mm_per_px || 12.45;
  const nextScaleMmPerPx = Number((prevScaleMmPerPx * ratio).toFixed(4));
  const nextReg = doc.meta.registration
    ? {
        ...doc.meta.registration,
        scaleMmPerPx: Number((doc.meta.registration.scaleMmPerPx * ratio).toFixed(4)),
        offsetXMm: Math.round(doc.meta.registration.offsetXMm * ratio),
        offsetYMm: Math.round(doc.meta.registration.offsetYMm * ratio),
      }
    : undefined;

  const nextMeta: BimMeta = {
    ...doc.meta,
    scale_mm_per_px: nextScaleMmPerPx,
    ...(nextReg ? { registration: nextReg } : {}),
    usable_area_m2:
      computedArea > 5 ? Number(computedArea.toFixed(1)) : doc.meta.usable_area_m2,
  };

  const nextBase: BaseStructure = {
    walls: doc.base_structure.walls.map((w) => ({
      ...w,
      start: scalePt(w.start),
      end: scalePt(w.end),
    })),
    openings: doc.base_structure.openings.map((o) => ({
      ...o,
      offset_from_start: Math.round((o.offset_from_start * ratio) / 10) * 10,
      width: Math.max(500, Math.round((o.width * ratio) / 10) * 10),
    })),
    beams: doc.base_structure.beams.map((b) => ({
      ...b,
      start: scalePt(b.start),
      end: scalePt(b.end),
    })),
    mep_nodes: doc.base_structure.mep_nodes.map((m) => ({
      ...m,
      center: scalePt(m.center),
    })),
    rooms: nextBaseRooms,
  };

  const nextProposals = doc.design_proposals.map((p) => {
    const scaledPostRooms = p.post_rooms?.map((pr) => {
      const poly = scalePoly(pr.polygon);
      return {
        ...pr,
        polygon: poly,
        area_m2: Number(polygonAreaM2(poly).toFixed(2)),
      };
    });

    const scaledCeiling: CeilingPlanData | undefined = p.ceiling_plan
      ? {
          ...p.ceiling_plan,
          zones: p.ceiling_plan.zones.map((z) => ({
            ...z,
            polygon: scalePoly(z.polygon),
          })),
          curtain_boxes: p.ceiling_plan.curtain_boxes.map((cb) => ({
            ...cb,
            polygon: scalePoly(cb.polygon),
            length_mm: Math.max(300, Math.round((cb.length_mm * ratio) / 10) * 10),
          })),
          hvac_vents: p.ceiling_plan.hvac_vents.map((hv) => ({
            ...hv,
            center: scalePt(hv.center),
          })),
          luminaires: p.ceiling_plan.luminaires.map((lt) => ({
            ...lt,
            position: scalePt(lt.position),
            ...(lt.end_position ? { end_position: scalePt(lt.end_position) } : {}),
          })),
          circuits: p.ceiling_plan.circuits.map((c) => ({
            ...c,
            switch_positions: c.switch_positions.map(scalePt),
            arcs: c.arcs.map((a) => ({
              from: scalePt(a.from),
              control: scalePt(a.control),
              to: scalePt(a.to),
            })),
          })),
        }
      : undefined;

    const scaledPaving: PavingPlanData | undefined = p.paving_plan
      ? summarizePavingPlan({
          ...p.paving_plan,
          zones: p.paving_plan.zones.map((z) =>
            recalculatePavingZoneMetrics({
              ...z,
              polygon: scalePoly(z.polygon),
              grid_origin: scalePt(z.grid_origin),
              start_point: scalePt(z.start_point),
              ...(z.drain_slope_arrow
                ? {
                    drain_slope_arrow: {
                      from: scalePt(z.drain_slope_arrow.from),
                      to: scalePt(z.drain_slope_arrow.to),
                    },
                  }
                : {}),
            })
          ),
          thresholds: p.paving_plan.thresholds.map((t) => ({
            ...t,
            polygon: scalePoly(t.polygon),
            center: scalePt(t.center),
            width_mm: Math.max(400, Math.round((t.width_mm * ratio) / 10) * 10),
          })),
        })
      : undefined;

    const scaledProposal: DesignProposal = {
      ...p,
      demolished_walls: p.demolished_walls.map((d) => ({
        ...d,
        segment: [scalePt(d.segment[0]), scalePt(d.segment[1])],
      })),
      new_walls: p.new_walls.map((nw) => ({
        ...nw,
        start: scalePt(nw.start),
        end: scalePt(nw.end),
      })),
      new_openings: p.new_openings.map((no) => ({
        ...no,
        offset_from_start: Math.round((no.offset_from_start * ratio) / 10) * 10,
        width: Math.max(500, Math.round((no.width * ratio) / 10) * 10),
      })),
      furniture_blocks: p.furniture_blocks.map((fb) => ({
        ...fb,
        insert_point: scalePt(fb.insert_point),
      })),
      mep_points: p.mep_points?.map((mp) => ({
        ...mp,
        position: scalePt(mp.position),
      })),
      ...(scaledPostRooms ? { post_rooms: scaledPostRooms } : {}),
      ...(scaledCeiling ? { ceiling_plan: scaledCeiling } : {}),
      ...(scaledPaving ? { paving_plan: scaledPaving } : {}),
    };

    if (p.synced_upstream_hash) {
      scaledProposal.synced_upstream_hash = computeUpstreamFingerprint(
        nextMeta,
        nextBase,
        scaledProposal
      );
    }
    return scaledProposal;
  });

  return {
    ...doc,
    meta: nextMeta,
    base_structure: nextBase,
    design_proposals: nextProposals,
  };
}
