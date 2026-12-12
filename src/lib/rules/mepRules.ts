import type { Point2D } from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  getFurnitureObbPolygon,
  getFurnitureZRange,
  getStripPolygon,
  pointsToBounds3D,
  polygonDistance,
  segmentIntersectsPolygon,
  worldToFurnLocal,
} from './geometry2d';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

function trimSegmentEnds(a: Point2D, b: Point2D, frac = 0.08): [Point2D, Point2D] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return [
    [a[0] + dx * frac, a[1] + dy * frac],
    [b[0] - dx * frac, b[1] - dy * frac],
  ];
}

/**
 * MEP-01: Toilet displacement distance to nearest sewage_stack
 * > 1800mm -> RED; > 1500mm && <= 1800mm -> YELLOW
 */
export function runMepToiletRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const sewageStacks = ctx.base.mep_nodes.filter((n) => n.type === 'sewage_stack');
  if (sewageStacks.length === 0) return issues;

  ctx.proposal.furniture_blocks.forEach((furn, idx) => {
    const def = getBlockDefinition(furn.block_name);
    if (!def.isToilet) return;

    let nearestStack = sewageStacks[0];
    let nearestDist = Infinity;
    for (const s of sewageStacks) {
      const d = Math.hypot(furn.insert_point[0] - s.center[0], furn.insert_point[1] - s.center[1]);
      if (d < nearestDist) {
        nearestDist = d;
        nearestStack = s;
      }
    }

    const distMm = Math.round(nearestDist);
    if (distMm > 1800) {
      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [nearestStack.source]);
      issues.push({
        id: `mep01_toilet_red_${idx}`,
        ruleCode: 'MEP-01',
        category: 'mep',
        severity,
        provenanceDriver,
        title: `坐便器移位超 1800mm 红线 (${distMm}mm)`,
        detail: `坐便器距最近排污立管 ${nearestStack.id} 达 ${distMm}mm，超出重力排水位移红线（1800mm），极易堵塞返味，须移近立管或改用壁挂同层排水/强排泵。`,
        focusPoint: furn.insert_point,
        dimensionLine: {
          p1: furn.insert_point,
          p2: nearestStack.center,
          actualMm: distMm,
          requiredMm: 1800,
          label: `移位 ${distMm}mm`,
        },
        verifyAction:
          severity === 'yellow'
            ? {
                label: '核实排污立管实测坐标',
                targetType: 'mep_node',
                targetId: nearestStack.id,
                field: 'center',
              }
            : undefined,
        entity: { kind: 'furniture', index: idx },
      });
    } else if (distMm > 1500) {
      const { provenanceDriver } = resolveSeverityByProvenance('yellow', [nearestStack.source]);
      issues.push({
        id: `mep01_toilet_warn_${idx}`,
        ruleCode: 'MEP-01',
        category: 'mep',
        severity: 'yellow',
        provenanceDriver,
        title: `坐便器移位超 1500mm 预警 (${distMm}mm)`,
        detail: `坐便器距排污立管 ${nearestStack.id} 为 ${distMm}mm（1500~1800mm 警戒带），需保证 ≥ 2% 排水坡度并建议选用扁管移位器或壁挂水箱假墙。`,
        focusPoint: furn.insert_point,
        dimensionLine: {
          p1: furn.insert_point,
          p2: nearestStack.center,
          actualMm: distMm,
          requiredMm: 1500,
          label: `移位 ${distMm}mm`,
        },
        entity: { kind: 'furniture', index: idx },
      });
    }
  });

  return issues;
}

/**
 * MEP-03: Kitchen stove-to-flue exhaust path wall-crossing count & distance
 * - Crossing a load-bearing wall -> RED
 * - Crossing >= 2 walls -> YELLOW
 * - Exhaust distance > 3000mm -> YELLOW
 */
export function runMepFlueRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const flues = ctx.base.mep_nodes.filter((n) => n.type === 'flue');
  if (flues.length === 0) return issues;

  ctx.proposal.furniture_blocks.forEach((furn, idx) => {
    const def = getBlockDefinition(furn.block_name);
    if (!def.utilityNeeds?.requiresFlue) return;

    let nearestFlue = flues[0];
    let nearestDist = Infinity;
    for (const f of flues) {
      const d = Math.hypot(furn.insert_point[0] - f.center[0], furn.insert_point[1] - f.center[1]);
      if (d < nearestDist) {
        nearestDist = d;
        nearestFlue = f;
      }
    }

    const distMm = Math.round(nearestDist);
    const [segA, segB] = trimSegmentEnds(furn.insert_point, nearestFlue.center, 0.08);
    const crossedWalls: { id: string; isLoadBearing: boolean }[] = [];

    for (const w of ctx.activeWalls) {
      const wPoly = getStripPolygon(w.start, w.end, w.thickness);
      if (segmentIntersectsPolygon(segA, segB, wPoly)) {
        if (!crossedWalls.some((c) => c.id === w.sourceWallId)) {
          crossedWalls.push({ id: w.sourceWallId, isLoadBearing: w.is_load_bearing });
        }
      }
    }

    const crossedLoadBearing = crossedWalls.filter((w) => w.isLoadBearing);
    if (crossedLoadBearing.length > 0) {
      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [nearestFlue.source]);
      issues.push({
        id: `mep03_flue_lb_${idx}`,
        ruleCode: 'MEP-03',
        category: 'mep',
        severity,
        provenanceDriver,
        title: `烟管路径严禁穿越承重墙 (${crossedLoadBearing.map((w) => w.id).join(', ')})`,
        detail: `灶具「${def.label}」至公共烟道 ${nearestFlue.id} 直线排烟路径穿越承重墙 ${crossedLoadBearing.map((w) => w.id).join(', ')}，严禁在承重剪力墙开 Φ180mm 排烟大孔。`,
        focusPoint: [
          Math.round((furn.insert_point[0] + nearestFlue.center[0]) / 2),
          Math.round((furn.insert_point[1] + nearestFlue.center[1]) / 2),
        ],
        dimensionLine: {
          p1: furn.insert_point,
          p2: nearestFlue.center,
          actualMm: distMm,
          requiredMm: 3000,
          label: `烟道穿承重墙`,
        },
        verifyAction:
          severity === 'yellow'
            ? {
                label: '核实公共烟道实测位置',
                targetType: 'mep_node',
                targetId: nearestFlue.id,
                field: 'center',
              }
            : undefined,
        entity: { kind: 'furniture', index: idx },
      });
    } else if (crossedWalls.length >= 2) {
      issues.push({
        id: `mep03_flue_walls_${idx}`,
        ruleCode: 'MEP-03',
        category: 'mep',
        severity: 'yellow',
        provenanceDriver: 'verified',
        title: `烟管穿墙 ≥ 2 次，排烟效率衰减 (${crossedWalls.length} 道墙)`,
        detail: `灶具至公共烟道 ${nearestFlue.id} 需连续穿越 ${crossedWalls.length} 道隔墙（${crossedWalls.map((w) => w.id).join(', ')}），弯头过多将导致油烟倒灌与风量衰减。`,
        focusPoint: furn.insert_point,
        dimensionLine: {
          p1: furn.insert_point,
          p2: nearestFlue.center,
          actualMm: distMm,
          requiredMm: 3000,
          label: `穿墙 ${crossedWalls.length} 次`,
        },
        entity: { kind: 'furniture', index: idx },
      });
    } else if (distMm > (def.utilityNeeds.maxFlueDistMm || 3000)) {
      const limit = def.utilityNeeds.maxFlueDistMm || 3000;
      issues.push({
        id: `mep03_flue_dist_${idx}`,
        ruleCode: 'MEP-03',
        category: 'mep',
        severity: 'yellow',
        provenanceDriver: 'verified',
        title: `灶具距公共烟道过远 (${distMm}mm > ${limit}mm)`,
        detail: `灶具「${def.label}」距烟道 ${nearestFlue.id} 达 ${distMm}mm（建议 ≤ ${limit}mm），排烟管过长会明显降低吸油烟机净风压。`,
        focusPoint: furn.insert_point,
        dimensionLine: {
          p1: furn.insert_point,
          p2: nearestFlue.center,
          actualMm: distMm,
          requiredMm: limit,
          label: `烟距 ${distMm}mm`,
        },
        entity: { kind: 'furniture', index: idx },
      });
    }
  });

  return issues;
}

/**
 * MEP-04: Socket Back-Panel Dead Zone, Cabinet Projection Clash, Splashbox, and Distribution Box Blocking
 */
export function runMepPointSafetyRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const mepPoints = ctx.proposal.mep_points || [];
  const blocks = ctx.proposal.furniture_blocks;
  if (mepPoints.length === 0) return issues;

  const showerPolys = blocks
    .map((f, idx) => ({ f, idx, poly: getFurnitureObbPolygon(f) }))
    .filter((x) => x.f.block_name.toUpperCase().includes('SHOWER') && x.poly);

  const wetBasinBlocks = blocks
    .map((f, idx) => ({ f, idx, poly: getFurnitureObbPolygon(f) }))
    .filter((x) => {
      const u = x.f.block_name.toUpperCase();
      return (u.includes('VANITY') || u.includes('BASIN') || u.includes('KITCHEN_COUNTER') || u.includes('SINK')) && x.poly;
    });

  mepPoints.forEach((mp, mIdx) => {
    const mpEntity = { kind: 'mep_point', index: mIdx } as const;
    const mpBounds = pointsToBounds3D(
      [
        [mp.position[0] - 100, mp.position[1] - 100],
        [mp.position[0] + 100, mp.position[1] - 100],
        [mp.position[0] + 100, mp.position[1] + 100],
        [mp.position[0] - 100, mp.position[1] + 100],
      ],
      Math.max(0, mp.elevation_mm - 80),
      mp.elevation_mm + 80
    );

    // 1. Distribution box (`dist_box_strong` / `dist_box_weak`) blocked by entryway / tall cabinet
    if (mp.kind === 'dist_box_strong' || mp.kind === 'dist_box_weak') {
      for (let fIdx = 0; fIdx < blocks.length; fIdx++) {
        const furn = blocks[fIdx];
        const def = getBlockDefinition(furn.block_name);
        if (!def.isTallCabinet) continue;

        const zRange = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
        if (zRange.zMax < mp.elevation_mm - 100) continue;

        const [lx, ly] = worldToFurnLocal(furn, mp.position);
        if (Math.abs(lx) <= furn.width / 2 + 90 && Math.abs(ly) <= furn.depth / 2 + 90) {
          issues.push({
            id: `mep04_distbox_blocked_${mIdx}_${fIdx}`,
            ruleCode: 'MEP-04',
            category: 'mep',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `${mp.label}被「${def.label}」封死，无法检修`,
            detail: `${mp.kind === 'dist_box_strong' ? '强电总箱' : '弱电信息箱'}（${mp.id}，H+${mp.elevation_mm}mm）落入通顶柜「${def.label}」投影范围内，跳闸检修或路由器维护将被柜体背板封死。`,
            focusPoint: mp.position,
            bounds3dMm: mpBounds,
            entity: mpEntity,
          });
          break;
        }
      }
      return;
    }

    // 2. Appliance back-panel dead zone & cabinet projection clash
    for (let fIdx = 0; fIdx < blocks.length; fIdx++) {
      const furn = blocks[fIdx];
      const upper = furn.block_name.toUpperCase();
      const def = getBlockDefinition(furn.block_name);
      const zRange = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
      const [lx, ly] = worldToFurnLocal(furn, mp.position);

      const inBackZone =
        Math.abs(lx) <= furn.width / 2 + 25 && Math.abs(ly) <= furn.depth / 2 + 65;

      // 2a. Appliance back-panel dead zone
      const isAppliance =
        upper.includes('FRIDGE') ||
        upper.includes('TOWER') ||
        upper.includes('OVEN') ||
        upper.includes('DISHWASHER') ||
        upper.includes('DRYER') ||
        upper.includes('WASHER') ||
        upper.includes('AC_');

      if (isAppliance && inBackZone) {
        const checkThisKind =
          upper.includes('DISHWASHER')
            ? mp.system === 'electrical' || mp.kind === 'water_cold_hot' || mp.kind === 'drain_outlet'
            : upper.includes('WASHER') || upper.includes('DRYER')
              ? mp.system === 'electrical' || mp.kind === 'water_cold_hot'
              : mp.system === 'electrical';

        if (checkThisKind && mp.elevation_mm >= zRange.zMin - 20 && mp.elevation_mm <= zRange.zMax + 20) {
          issues.push({
            id: `mep04_backpanel_${mIdx}_${fIdx}`,
            ruleCode: 'MEP-04',
            category: 'mep',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `「${mp.label}」落入「${def.label}」背板死区`,
            detail: `点位 ${mp.id}（H+${mp.elevation_mm}mm）直接位于「${def.label}」（竖向 ${zRange.zMin}~${zRange.zMax}mm）正后方背板死区，会导致电器凸出无法推进或插头顶死，须移至邻柜/机身侧方安全区。`,
            focusPoint: mp.position,
            bounds3dMm: mpBounds,
            quickFix: {
              label: '移至邻柜/侧方安全区',
              actionType: 'shift_mep_adjacent_side',
              payload: { mepIndex: mIdx, furnitureIndex: fIdx },
            },
            entity: mpEntity,
          });
          break;
        }
      }

      // 2b. Tall wardrobe / shoe cabinet / bookshelf projection clash
      const isClosedTallCabinet =
        upper.includes('WARDROBE') ||
        upper.includes('CLOSET') ||
        upper.includes('SHOE') ||
        upper.includes('BOOK');

      if (
        isClosedTallCabinet &&
        mp.system === 'electrical' &&
        !mp.label.includes('柜内') &&
        Math.abs(lx) <= furn.width / 2 + 20 &&
        Math.abs(ly) <= furn.depth / 2 + 65 &&
        mp.elevation_mm > 0 &&
        mp.elevation_mm < zRange.zMax - 20
      ) {
        issues.push({
          id: `mep04_cabinet_proj_${mIdx}_${fIdx}`,
          ruleCode: 'MEP-04',
          category: 'mep',
          severity: 'red',
          provenanceDriver: 'verified',
          title: `插座「${mp.label}」被「${def.label}」柜体封挡`,
          detail: `点位 ${mp.id}（H+${mp.elevation_mm}mm）位于通顶定制柜「${def.label}」墙面投影区内，安装柜体后将被完全遮挡失效。`,
          focusPoint: mp.position,
          bounds3dMm: mpBounds,
          entity: mpEntity,
        });
        break;
      }

      // 2c. Kitchen counter countertop/drawer clash height zone
      if (
        upper.includes('KITCHEN_COUNTER') &&
        mp.system === 'electrical' &&
        Math.abs(lx) <= furn.width / 2 + 15 &&
        Math.abs(ly) <= furn.depth / 2 + 45
      ) {
        const hitsCountertopSlab = mp.elevation_mm >= 800 && mp.elevation_mm <= 920;
        const hitsLowDrawer = mp.elevation_mm >= 100 && mp.elevation_mm <= 350;
        if (hitsCountertopSlab || hitsLowDrawer) {
          issues.push({
            id: `mep04_kitchen_band_${mIdx}_${fIdx}`,
            ruleCode: 'MEP-04',
            category: 'mep',
            severity: 'yellow',
            provenanceDriver: 'verified',
            title: `厨房插座落入${hitsCountertopSlab ? '台面挡水条' : '地柜抽屉'}碰撞高度区`,
            detail: `点位 ${mp.id}（H+${mp.elevation_mm}mm）落入橱柜${hitsCountertopSlab ? '800~920mm 台面厚度带' : '100~350mm 踢脚/抽屉滑轨带'}，建议调整至台面上方 H+1150mm 或水槽柜内 H+500mm。`,
            focusPoint: mp.position,
            bounds3dMm: mpBounds,
            entity: mpEntity,
          });
        }
      }
    }

    // 3. Standard `socket_5hole` near shower or sink splash zone
    if (mp.kind === 'socket_5hole') {
      const mpBoxPoly = getStripPolygon(
        [mp.position[0] - 20, mp.position[1]],
        [mp.position[0] + 20, mp.position[1]],
        40
      );

      let flaggedSplash = false;
      for (const sh of showerPolys) {
        const distInfo = polygonDistance(mpBoxPoly, sh.poly);
        const dist = distInfo ? Math.round(distInfo.distance) : Infinity;
        if (dist <= 600) {
          flaggedSplash = true;
          issues.push({
            id: `mep04_splash_shower_${mIdx}_${sh.idx}`,
            ruleCode: 'MEP-04',
            category: 'mep',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `普通五孔插座紧邻淋浴溅水区 (${dist}mm)`,
            detail: `普通五孔插座 ${mp.id}（${mp.label}）距淋浴房仅 ${dist}mm（安全要求 > 600mm），存在严重触电隐患，必须外移并更换为 IP44 防溅盒插座。`,
            focusPoint: mp.position,
            bounds3dMm: mpBounds,
            quickFix: {
              label: '升级为 IP44 防溅盒插座',
              actionType: 'upgrade_mep_splashproof',
              payload: { mepIndex: mIdx },
            },
            entity: mpEntity,
          });
          break;
        }
      }

      if (!flaggedSplash && mp.elevation_mm < 1500) {
        for (const wb of wetBasinBlocks) {
          const distInfo = polygonDistance(mpBoxPoly, wb.poly);
          const dist = distInfo ? Math.round(distInfo.distance) : Infinity;
          if (dist <= 450) {
            issues.push({
              id: `mep04_splash_basin_${mIdx}_${wb.idx}`,
              ruleCode: 'MEP-04',
              category: 'mep',
              severity: 'yellow',
              provenanceDriver: 'verified',
              title: `水槽/台盆旁普通插座建议加装防溅盒 (${dist}mm)`,
              detail: `普通五孔插座 ${mp.id}（${mp.label}，H+${mp.elevation_mm}mm）距台盆/水槽仅 ${dist}mm，建议升级为带 IP44 防水防溅盒插座。`,
              focusPoint: mp.position,
              quickFix: {
                label: '切换为 IP44 防溅盒插座',
                actionType: 'upgrade_mep_splashproof',
                payload: { mepIndex: mIdx },
              },
              entity: mpEntity,
            });
            break;
          }
        }
      }
    }
  });

  return issues;
}

export const mepToiletRuleDefinition: BimRuleDefinition = {
  id: 'mep_toilet_displacement',
  ruleCode: 'MEP-01',
  name: '坐便器排污立管位移两级校验',
  run: runMepToiletRules,
};

export const mepFlueRuleDefinition: BimRuleDefinition = {
  id: 'mep_flue_routing',
  ruleCode: 'MEP-03',
  name: '厨房烟道穿墙次数与排烟路径校验',
  run: runMepFlueRules,
};

export const mepPointSafetyRuleDefinition: BimRuleDefinition = {
  id: 'mep_point_safety',
  ruleCode: 'MEP-04',
  name: '电器背板死区、防溅盒与电箱封死校验',
  run: runMepPointSafetyRules,
};
