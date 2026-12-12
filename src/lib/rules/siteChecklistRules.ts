import type { SiteChecklistItem } from '../../shared/bimSchema';
import type { BimIssue, BimRuleDefinition, RuleContext } from './types';

/**
 * SITE-BLUE: Auto-derives structured blue pre-construction site verification checklist items
 * for hidden engineering parameters that cannot be reliably determined from a floorplan alone:
 * - Strong/Weak electrical distribution boxes
 * - Kitchen gas meter & gas pipe routing
 * - Exterior AC wall hole & condensate drain
 * - Bathroom/balcony/kitchen floor drains
 * - Entry main water valve & meter
 * - Unannotated or estimated ceiling beams
 * - Unverified wet-zone & balcony floor elevation deltas
 */
export function runSiteChecklistRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const existingMap = new Map<string, SiteChecklistItem>();
  for (const item of ctx.proposal.site_checklist || []) {
    existingMap.set(item.id, item);
  }

  const pushBlue = (
    id: string,
    category: SiteChecklistItem['category'],
    title: string,
    instruction: string,
    roomName?: string,
    relatedEntityId?: string
  ) => {
    const prev = existingMap.get(id);
    const checklistItem: SiteChecklistItem = {
      id,
      ruleCode: 'SITE-BLUE',
      category,
      title,
      instruction,
      roomName,
      checked: prev?.checked ?? false,
      verifiedNote: prev?.verifiedNote,
      relatedEntityId,
    };

    issues.push({
      id: `blue_${id}`,
      ruleCode: 'SITE-BLUE',
      category: 'site_checklist',
      severity: 'blue',
      provenanceDriver: 'estimated',
      title,
      detail: instruction,
      checklistItem,
    });
  };

  const mepNodes = ctx.base.mep_nodes || [];
  const mepPoints = ctx.proposal.mep_points || [];

  // 1. Electrical distribution boxes (strong & weak)
  const hasVerifiedDistBox = mepPoints.some(
    (p) => (p.kind === 'dist_box_strong' || p.kind === 'dist_box_weak') && p.source === 'manual'
  );
  if (!hasVerifiedDistBox) {
    pushBlue(
      'site_electrical_box',
      'electrical_box',
      '现场核实强弱电箱精确位置与箱体尺寸',
      '原图未确认强电箱（PZ30）与弱电箱实测定位：量房时核实距地高度、距门框净距，确认玄关柜是否需开背板检修门或移箱。',
      '玄关'
    );
  }

  // 2. Gas meter & gas pipe
  const hasVerifiedGas = mepNodes.some(
    (n) => n.type === 'gas_meter' && n.source !== 'estimated'
  );
  const kitchenRoom = ctx.rooms.find((r) => r.function_kind === 'kitchen' || r.function_kind === 'ldk');
  if (!hasVerifiedGas) {
    pushBlue(
      'site_gas_pipe',
      'gas_pipe',
      '现场核实厨房燃气表、燃气管走向与总阀',
      '原图未标注燃气表与立管位置：开工前确认表位是否落入吊柜/高柜内（规范要求透气检修门且严禁暗埋软管），避开灶具正上方。',
      kitchenRoom?.label || '厨房'
    );
  }

  // 3. Exterior AC wall hole & condensate drain
  const hasVerifiedAcHole = mepNodes.some(
    (n) => n.type === 'ac_hole' && n.source !== 'estimated'
  );
  if (!hasVerifiedAcHole) {
    pushBlue(
      'site_ac_hole',
      'ac_hole',
      '现场核实外墙空调孔位、孔径与冷凝水排水点',
      '原图未标注预留空调孔：现场核对挂机/风管机外墙穿管孔距顶高度（需避开结构梁）、孔径及冷凝水外排坡度。'
    );
  }

  // 4. Floor drains in wet zones / balcony
  const hasVerifiedFloorDrain = mepNodes.some(
    (n) => n.type === 'floor_drain' && n.source !== 'estimated'
  );
  const wetRooms = ctx.rooms.filter(
    (r) => r.function_kind === 'bathroom' || r.function_kind === 'balcony' || r.is_wet_zone
  );
  if (!hasVerifiedFloorDrain && (wetRooms.length > 0 || ctx.rooms.length === 0)) {
    pushBlue(
      'site_floor_drain',
      'floor_drain',
      '现场核实卫浴/阳台原始地漏与排水支管位置',
      '原图缺少实测地漏定位：核对淋浴区、干区及阳台洗衣机地漏管径（DN50）与存水弯深度，避免干湿分离挡水条压占排水口。',
      wetRooms[0]?.label || '卫生间/阳台'
    );
  }

  // 5. Main water valve
  const hasVerifiedWaterValve = mepNodes.some(
    (n) => n.type === 'main_water_valve' && n.source !== 'estimated'
  );
  if (!hasVerifiedWaterValve) {
    pushBlue(
      'site_water_valve',
      'water_valve',
      '现场核实入户总水阀、水表及前置过滤器安装空间',
      '原图未标注入户总水阀位置：水电交底前确认主管径与检修空间，预留前置过滤器/净水机安装与排污口。',
      kitchenRoom?.label || '厨房/管道井'
    );
  }

  // 6. Unannotated or estimated overhead structural beams
  const hasEstimatedBeam = ctx.base.beams.some((b) => b.source === 'estimated');
  if (ctx.base.beams.length === 0 || hasEstimatedBeam) {
    pushBlue(
      'site_beam_check',
      'beam_check',
      ctx.base.beams.length === 0
        ? '现场实测全屋顶面横梁位置与梁高 (LK/LG)'
        : '复核已标注横梁的实测梁宽与梁高 (LK/LG)',
      ctx.base.beams.length === 0
        ? '原图未标出任何顶面结构梁：量房时务必用激光测距仪补测客餐厅、卧室衣柜上方及过道横梁宽度 LK 与下挂高度 LG，防止通顶柜撞梁。'
        : '当前方案包含估算尺寸的结构梁（estimated）：量房后请点击梁位填入实测 LK/LG，系统将自动升级为精确红牌复核。'
    );
  }

  // 7. Wet-zone & balcony elevation verification
  const unverifiedWetElevRooms = ctx.rooms.filter(
    (r) =>
      (r.function_kind === 'bathroom' ||
        r.function_kind === 'balcony' ||
        r.function_kind === 'kitchen' ||
        r.is_wet_zone) &&
      r.elevation_source !== 'verified' &&
      r.elevation_source !== 'extracted'
  );
  if (unverifiedWetElevRooms.length > 0) {
    const names = unverifiedWetElevRooms.map((r) => r.label).join('、');
    pushBlue(
      'site_elevation_check',
      'elevation_check',
      `现场实测「${names}」与客餐厅地面高差`,
      `原图未实测标注 ${names} 地面相对标高（当前按国标默认值估算）：开工前请用水平仪测出降板/门槛真实高差（如阳台 -40mm、卫浴 -20mm），避免平开门被台阶卡死或扫地机卡壳。`,
      unverifiedWetElevRooms[0].label,
      unverifiedWetElevRooms[0].id
    );
  }

  return issues;
}

export const siteChecklistRuleDefinition: BimRuleDefinition = {
  id: 'site_blue_checklist',
  ruleCode: 'SITE-BLUE',
  name: '隐蔽工程与现场量房蓝牌核对清单派生',
  run: runSiteChecklistRules,
};
