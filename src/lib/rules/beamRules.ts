import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  getFurnitureObbPoints,
  getFurnitureObbPolygon,
  getFurnitureZRange,
  getStripPoints,
  getStripPolygon,
  pointInFlattenPolygon,
  pointsToBounds3D,
  polygonsOverlap,
  segmentIntersectsPolygon,
} from './geometry2d';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

/**
 * BEAM-02: Overhead Structural Beam 3D Rules
 * 1. Tall wardrobes AND `KITCHEN_COUNTER_*` upper cabinets: `z_max > ceiling_height - LG` + XY OBB overlap
 * 2. Flue / AC / HVAC duct path crossing main structural beam -> RED ("严禁主梁开大孔")
 * 3. Beam bottom headroom < 2200mm warning / < 2100mm red
 * 4. Beam pressing directly over bed / sofa ("横梁压顶") warning
 */
export function runBeamRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  if (ctx.base.beams.length === 0) return issues;

  const blocks = ctx.proposal.furniture_blocks;
  const flues = ctx.base.mep_nodes.filter((n) => n.type === 'flue');
  const acHoles = ctx.base.mep_nodes.filter((n) => n.type === 'ac_hole');

  for (const beam of ctx.base.beams) {
    const beamBottom = ctx.netHeightMm - beam.height_lg;
    const beamPoly = getStripPolygon(beam.start, beam.end, beam.width_lk);
    const beamPts = getStripPoints(beam.start, beam.end, beam.width_lk);
    if (!beamPoly) continue;

    const beamMid: [number, number] = [
      Math.round((beam.start[0] + beam.end[0]) / 2),
      Math.round((beam.start[1] + beam.end[1]) / 2),
    ];
    const beamSources = [beam.source, ctx.slabHeightSource];

    // 1. Beam bottom headroom < 2200mm
    if (beamBottom < 2200) {
      const baseSev: 'red' | 'yellow' = beamBottom < 2100 ? 'red' : 'yellow';
      const { severity, provenanceDriver } = resolveSeverityByProvenance(baseSev, beamSources);
      issues.push({
        id: `beam02_headroom_${beam.id}`,
        ruleCode: 'BEAM-02',
        category: 'beam',
        severity,
        provenanceDriver,
        title: `梁底净高偏低 (${Math.round(beamBottom)}mm < 2200mm)`,
        detail: `结构梁 ${beam.id}（LK=${beam.width_lk}mm × LG=${beam.height_lg}mm）梁底净高仅 +${Math.round(beamBottom)}mm，通行或叠做吊顶易显压抑并挤压门洞高度。`,
        focusPoint: beamMid,
        bounds3dMm: pointsToBounds3D(beamPts, Math.max(0, beamBottom), ctx.netHeightMm),
        verifyAction: {
          label: '核实实测梁高 LG',
          targetType: 'beam',
          targetId: beam.id,
          field: 'height_lg',
          suggestedValue: beam.height_lg,
        },
        entity: { kind: 'beam', id: beam.id },
      });
    }

    // 2. Tall wardrobes AND KITCHEN_COUNTER_* upper cabinets 3D clash (`z_max > netHeight - LG`)
    blocks.forEach((furn, fIdx) => {
      const def = getBlockDefinition(furn.block_name);
      const upper = furn.block_name.toUpperCase();
      const isKitchenUpper = upper.includes('KITCHEN_COUNTER');
      if (!def.isTallCabinet && !isKitchenUpper) return;

      const zRange = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
      if (zRange.zMax <= beamBottom + 5) return;

      const furnPoly = getFurnitureObbPolygon(furn);
      if (!polygonsOverlap(beamPoly, furnPoly, 1000)) return;

      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', beamSources);
      const overlapMm = Math.round(zRange.zMax - beamBottom);
      issues.push({
        id: `beam02_cab_${beam.id}_${fIdx}`,
        ruleCode: 'BEAM-02',
        category: 'beam',
        severity,
        provenanceDriver,
        title: `${isKitchenUpper ? '厨房吊柜' : '通顶柜'}「${def.label}」与横梁 3D 冲突（需降高或切角避梁）`,
        detail: `「${def.label}」顶标高 +${Math.round(zRange.zMax)}mm 超出上方结构梁 ${beam.id} 底标高 +${Math.round(beamBottom)}mm（重叠 ${overlapMm}mm），定制深化须降高至 ≤ ${Math.round(beamBottom - 20)}mm 或做顶部切角避梁。`,
        focusPoint: furn.insert_point,
        bounds3dMm: pointsToBounds3D(getFurnitureObbPoints(furn), beamBottom, zRange.zMax),
        verifyAction: {
          label: '核实横梁实测尺寸 LG',
          targetType: 'beam',
          targetId: beam.id,
          field: 'height_lg',
          suggestedValue: beam.height_lg,
        },
        quickFix: {
          label: `降柜高至 ${Math.max(1800, Math.round(beamBottom - 20))}mm 避梁`,
          actionType: 'set_furniture_z_max',
          payload: { index: fIdx, z_max_mm: Math.max(1800, Math.round(beamBottom - 20)) },
        },
        entity: { kind: 'furniture', index: fIdx },
      });
    });

    // 3. Flue / AC / HVAC duct path crossing main structural beam -> RED ("严禁主梁开大孔")
    // 3a. Kitchen stove -> flue path
    if (flues.length > 0) {
      blocks.forEach((furn, fIdx) => {
        const def = getBlockDefinition(furn.block_name);
        if (!def.utilityNeeds?.requiresFlue) return;
        let nearestFlue = flues[0];
        let bestD = Infinity;
        for (const fl of flues) {
          const d = Math.hypot(furn.insert_point[0] - fl.center[0], furn.insert_point[1] - fl.center[1]);
          if (d < bestD) {
            bestD = d;
            nearestFlue = fl;
          }
        }
        if (segmentIntersectsPolygon(furn.insert_point, nearestFlue.center, beamPoly)) {
          const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [beam.source]);
          issues.push({
            id: `beam02_flue_cross_${beam.id}_${fIdx}`,
            ruleCode: 'BEAM-02',
            category: 'beam',
            severity,
            provenanceDriver,
            title: `严禁主梁开大孔：油烟机烟管穿越横梁 (${beam.id})`,
            detail: `灶具至公共烟道 ${nearestFlue.id} 的排烟管路穿越结构梁 ${beam.id}（LG=${beam.height_lg}mm），严禁在主梁上开 Φ180mm 烟道孔，须在梁底绕行（注意净高）或改移灶位。`,
            focusPoint: beamMid,
            bounds3dMm: pointsToBounds3D(beamPts, Math.max(0, beamBottom), ctx.netHeightMm),
            verifyAction: {
              label: '核实主梁位置与梁高',
              targetType: 'beam',
              targetId: beam.id,
              field: 'height_lg',
            },
            entity: { kind: 'beam', id: beam.id },
          });
        }
      });
    }

    // 3b. AC unit -> ac_hole copper/drain pipe path OR ac_hole inside beam
    for (const hole of acHoles) {
      if (pointInFlattenPolygon(hole.center, beamPoly)) {
        const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [beam.source, hole.source]);
        issues.push({
          id: `beam02_achole_inside_${beam.id}_${hole.id}`,
          ruleCode: 'BEAM-02',
          category: 'beam',
          severity,
          provenanceDriver,
          title: `严禁主梁开孔：空调孔位落入横梁投影 (${beam.id})`,
          detail: `外墙空调孔 ${hole.id} 位于结构梁 ${beam.id} 投影范围内，打孔将切断梁底主筋，必须下移至梁底以下 ≥ 80mm 处。`,
          focusPoint: hole.center,
          bounds3dMm: pointsToBounds3D(beamPts, Math.max(0, beamBottom), ctx.netHeightMm),
          entity: { kind: 'mep', id: hole.id },
        });
      }
    }

    if (acHoles.length > 0) {
      blocks.forEach((furn, fIdx) => {
        const upper = furn.block_name.toUpperCase();
        if (!upper.includes('AC_') && furn.ac_type !== 'wall_split') return;
        let nearestHole = acHoles[0];
        let bestD = Infinity;
        for (const h of acHoles) {
          const d = Math.hypot(furn.insert_point[0] - h.center[0], furn.insert_point[1] - h.center[1]);
          if (d < bestD) {
            bestD = d;
            nearestHole = h;
          }
        }
        if (bestD < 4500 && segmentIntersectsPolygon(furn.insert_point, nearestHole.center, beamPoly)) {
          const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [beam.source]);
          issues.push({
            id: `beam02_acpipe_cross_${beam.id}_${fIdx}`,
            ruleCode: 'BEAM-02',
            category: 'beam',
            severity,
            provenanceDriver,
            title: `严禁主梁开孔：空调冷媒管路径穿越横梁 (${beam.id})`,
            detail: `空调内机至外墙孔 ${nearestHole.id} 的管路路径穿越结构梁 ${beam.id}，禁止横向穿梁打孔，需绕梁底走管并做吊顶隐蔽。`,
            focusPoint: beamMid,
            bounds3dMm: pointsToBounds3D(beamPts, Math.max(0, beamBottom), ctx.netHeightMm),
            entity: { kind: 'beam', id: beam.id },
          });
        }
      });
    }

    // 4. Beam pressing directly over bed / sofa ("横梁压顶")
    blocks.forEach((furn, fIdx) => {
      const upper = furn.block_name.toUpperCase();
      if (!upper.includes('BED') && !upper.includes('SOFA')) return;
      const furnPoly = getFurnitureObbPolygon(furn);
      if (!polygonsOverlap(beamPoly, furnPoly, 2000)) return;

      const def = getBlockDefinition(furn.block_name);
      issues.push({
        id: `beam02_press_${beam.id}_${fIdx}`,
        ruleCode: 'BEAM-02',
        category: 'beam',
        severity: 'yellow',
        provenanceDriver: beam.source ?? 'extracted',
        title: `横梁正压「${def.label}」上方预警`,
        detail: `结构梁 ${beam.id}（LG=${beam.height_lg}mm）正位于「${def.label}」上方，视觉存在压迫感，建议做弧形包梁吊顶消隐、床头背板加厚避让或微调家具位。`,
        focusPoint: furn.insert_point,
        bounds3dMm: pointsToBounds3D(beamPts, Math.max(0, beamBottom), ctx.netHeightMm),
        entity: { kind: 'beam', id: beam.id },
      });
    });
  }

  return issues;
}

export const beamRuleDefinition: BimRuleDefinition = {
  id: 'structural_beam_3d',
  ruleCode: 'BEAM-02',
  name: '屋顶横梁 3D 切角、禁穿主梁与压顶校验',
  run: runBeamRules,
};
