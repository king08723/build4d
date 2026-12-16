import { type Point2D, wallLengthMm } from '../../shared/bimSchema';
import { isPointBlockedByObstacles } from '../ceilingSolver';
import type { BimIssue, BimRuleDefinition, RuleContext } from './types';

/**
 * CROSS-01: Cross-discipline clash rules across A-01 ~ A-08 (absorbed from constructionSync)
 * 1. A-07 Luminaires colliding with A-01 structural beams or A-06 HVAC vents
 * 2. A-05 MEP points falling inside active door/window openings
 * 3. A-05 electrical sockets falling inside shower wet Zone 0/1
 * 4. A-05 switch panels drifted out of alignment with bound A-07 lighting switches
 */
export function runCrossDisciplineRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const { base, proposal, activeOpenings } = ctx;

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
        issues.push({
          id: `CROSS:lt_beam:${lt.id}`,
          legacyId: `clash_lt_beam_${lt.id}`,
          ruleCode: 'CROSS-01',
          category: 'cross_discipline',
          severity: 'red',
          provenanceDriver: 'verified',
          title: `${lt.label} 碰撞结构梁底`,
          detail: `灯具 ${lt.id} 落入原始结构梁投影范围内，现场无法开孔嵌入式安装，请移位或改明装`,
          focusPoint: checkPt,
          affectedSheets: ['lighting'],
          phase: 'carpentry',
          entity: { kind: 'luminaire', index: idx },
        });
        return;
      }

      const hitVent = isPointBlockedByObstacles(checkPt, [], hvac_vents, 45);
      if (hitVent) {
        issues.push({
          id: `CROSS:lt_vent:${lt.id}`,
          legacyId: `clash_lt_vent_${lt.id}`,
          ruleCode: 'CROSS-01',
          category: 'cross_discipline',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `${lt.label} 与空调风口/检修口冲突`,
          detail: `灯具 ${lt.id} 与 A-06 空调风口或检修口位置重叠，建议拉开 150mm 以上净距`,
          focusPoint: checkPt,
          affectedSheets: ['lighting', 'ceiling'],
          phase: 'carpentry',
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
          const driftMm = Math.round(drift);
          issues.push({
            id: `CROSS:sw_drift:${cir.id}:${mepId}`,
            legacyId: `clash_sw_drift_${cir.id}_${sIdx}`,
            ruleCode: 'CROSS-01',
            category: 'cross_discipline',
            severity: 'yellow',
            provenanceDriver: 'verified',
            title: `回路 ${cir.id} 开关与 A-05 面板偏位`,
            detail: `灯控开关与 A-05 水电开关点位 ${mepId} 相距 ${driftMm}mm，建议对齐`,
            focusPoint: swPos,
            metricSnapshot: {
              actual_mm: driftMm,
              required_mm: 280,
              deficit_mm: driftMm - 280,
              worsen_direction: 'higher_is_worse',
            },
            affectedSheets: ['lighting', 'mep'],
            phase: 'mep_rough',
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
    if (mp.kind !== 'drain_outlet') {
      for (const { opening: op, hostWall: w } of activeOpenings) {
        const len = wallLengthMm(w.start, w.end);
        if (len < 100) continue;
        const ux = (w.end[0] - w.start[0]) / len;
        const uy = (w.end[1] - w.start[1]) / len;
        const proj = (mp.position[0] - w.start[0]) * ux + (mp.position[1] - w.start[1]) * uy;
        const perp = Math.abs(
          (mp.position[0] - w.start[0]) * -uy + (mp.position[1] - w.start[1]) * ux
        );
        if (
          proj > op.offset_from_start + 30 &&
          proj < op.offset_from_start + op.width - 30 &&
          perp < w.thickness / 2 + 85
        ) {
          issues.push({
            id: `CROSS:mep_op:${mp.id}:${op.id}`,
            legacyId: `clash_mep_op_${mp.id}`,
            ruleCode: 'CROSS-01',
            category: 'cross_discipline',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `${mp.label} 落入门窗洞口内`,
            detail: `水电点位 ${mp.id} 位于门窗洞口净宽区间内，无法在墙体埋设底盒，请拖移至实墙垛`,
            focusPoint: mp.position,
            affectedSheets: ['mep'],
            phase: 'mep_rough',
            entity: { kind: 'mep_point', index: idx },
          });
          break;
        }
      }
    }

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
          issues.push({
            id: `CROSS:mep_shower:${mp.id}`,
            legacyId: `clash_mep_shower_${mp.id}`,
            ruleCode: 'CROSS-01',
            category: 'cross_discipline',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `${mp.label} 误入淋浴湿区`,
            detail: `强电点位 ${mp.id} 位于淋浴房 0/1 涉水禁区，违反 GB 50096 用电安全规范`,
            focusPoint: mp.position,
            affectedSheets: ['mep'],
            phase: 'mep_rough',
            entity: { kind: 'mep_point', index: idx },
          });
          break;
        }
      }
    }
  });

  return issues;
}

export const crossDisciplineRuleDefinition: BimRuleDefinition = {
  id: 'cross_discipline_clashes',
  ruleCode: 'CROSS-01',
  name: '跨专业图集冲突校验（水电洞口/淋浴湿区/灯具梁风口/开关对齐）',
  run: runCrossDisciplineRules,
};
