import { wallLengthMm } from '../../shared/bimSchema';
import { getOpeningFrame, getStripPoints, pointsToBounds3D } from './geometry2d';
import type { BimIssue, BimRuleDefinition, RuleContext } from './types';

/**
 * STR-01: Structural Redline Rules
 * 1. Load-bearing wall demolition interception (hard RED)
 * 2. Load-bearing wall `new_openings` interception (hard RED)
 * 3. Abnormal new partition wall thickness (<80mm or >300mm) or excessive unsupported span (>5000mm)
 */
export function runStructuralRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];

  // 1. Load-bearing wall demolition
  for (const span of ctx.demolishedSpans) {
    if (!span.is_load_bearing) continue;
    const mid: [number, number] = [
      Math.round((span.start[0] + span.end[0]) / 2),
      Math.round((span.start[1] + span.end[1]) / 2),
    ];
    issues.push({
      id: `str_demo_lb_${span.id}`,
      ruleCode: 'STR-01',
      category: 'structural',
      severity: 'red',
      provenanceDriver: 'verified',
      title: `严禁拆除承重墙 (${span.sourceWallId})`,
      detail: `拆除指令涉及承重/剪力墙 ${span.sourceWallId}（拆改长度 ${Math.round(span.lengthMm)}mm），违反建筑结构安全红线，必须立即剔除。`,
      focusPoint: mid,
      bounds3dMm: pointsToBounds3D(
        getStripPoints(span.start, span.end, span.thickness),
        0,
        ctx.netHeightMm
      ),
      quickFix: {
        label: '撤回承重墙拆除',
        actionType: 'remove_demolished_wall',
        payload: { wallId: span.sourceWallId },
      },
      entity: { kind: 'wall', id: span.sourceWallId },
    });
  }

  // 2. Load-bearing wall `new_openings` interception
  const newOpenings = ctx.proposal.new_openings || [];
  newOpenings.forEach((op, idx) => {
    const baseWall = ctx.baseWallMap.get(op.wall_id);
    if (!baseWall || !baseWall.is_load_bearing) return;
    const frame = getOpeningFrame(op, baseWall);
    issues.push({
      id: `str_new_op_lb_${op.id || idx}`,
      ruleCode: 'STR-01',
      category: 'structural',
      severity: 'red',
      provenanceDriver: 'verified',
      title: `严禁在承重墙上新开门洞 (${op.wall_id})`,
      detail: `新增洞口 ${op.id || `NO-${idx + 1}`}（宽 ${Math.round(op.width)}mm × 高 ${Math.round(op.height)}mm）位于承重/剪力墙 ${op.wall_id} 上，私自开洞将破坏主体结构承载力，必须移除或改至非承重墙。`,
      focusPoint: [Math.round(frame.mid[0]), Math.round(frame.mid[1])],
      bounds3dMm: pointsToBounds3D(
        getStripPoints(frame.p1, frame.p2, baseWall.thickness + 40),
        op.sill_height_ld,
        op.sill_height_ld + op.height
      ),
      quickFix: {
        label: '移除承重墙新开洞',
        actionType: 'remove_new_opening',
        payload: { index: idx, openingId: op.id },
      },
      entity: { kind: 'new_opening', index: idx },
    });
  });

  // 3. New partition wall thickness & unsupported length sanity checks
  const newWalls = ctx.proposal.new_walls || [];
  newWalls.forEach((nw, idx) => {
    const nwId = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
    const len = wallLengthMm(nw.start, nw.end);
    const thickness = Number(nw.thickness) || 0;
    const mid: [number, number] = [
      Math.round((nw.start[0] + nw.end[0]) / 2),
      Math.round((nw.start[1] + nw.end[1]) / 2),
    ];

    if (thickness < 80 || thickness > 300) {
      issues.push({
        id: `str_newwall_thick_${nwId}`,
        ruleCode: 'STR-01',
        category: 'structural',
        severity: 'red',
        provenanceDriver: 'verified',
        title: `新建隔墙厚度异常 (${thickness}mm)`,
        detail: `新建墙体 ${nwId} 厚度为 ${thickness}mm，超出住宅轻质隔墙常规范围（80~300mm）。过薄易开裂不隔音，过厚增加楼板荷载。`,
        focusPoint: mid,
        bounds3dMm: pointsToBounds3D(
          getStripPoints(nw.start, nw.end, Math.max(80, thickness)),
          0,
          ctx.netHeightMm
        ),
        quickFix: {
          label: '修正为标准 120mm 隔墙',
          actionType: 'set_new_wall_thickness',
          payload: { index: idx, thickness: 120 },
        },
        entity: { kind: 'new_wall', index: idx },
      });
    }

    const maxUnsupportedLen = thickness <= 100 ? 4000 : 5000;
    if (len > maxUnsupportedLen) {
      issues.push({
        id: `str_newwall_span_${nwId}`,
        ruleCode: 'STR-01',
        category: 'structural',
        severity: 'yellow',
        provenanceDriver: 'verified',
        title: `新建隔墙单段超长 (${Math.round(len)}mm)`,
        detail: `新建 ${thickness}mm 隔墙 ${nwId} 无拉结长度达 ${Math.round(len)}mm（建议 ≤ ${maxUnsupportedLen}mm），施工时须增设构造柱或钢龙骨加强以防倾倒开裂。`,
        focusPoint: mid,
        bounds3dMm: pointsToBounds3D(
          getStripPoints(nw.start, nw.end, Math.max(80, thickness)),
          0,
          ctx.netHeightMm
        ),
        entity: { kind: 'new_wall', index: idx },
      });
    }
  });

  return issues;
}

export const structuralRuleDefinition: BimRuleDefinition = {
  id: 'structural_redline',
  ruleCode: 'STR-01',
  name: '承重结构与新建隔墙安全校验',
  run: runStructuralRules,
};
