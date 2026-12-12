import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  getFurnitureLocalRectPoints,
  getFurnitureLocalRectPolygon,
  getFurnitureObbPoints,
  getFurnitureObbPolygon,
  getFurnitureZRange,
  getOpeningFrame,
  getStripPolygon,
  makePolygon,
  pointInFlattenPolygon,
  pointsToBounds3D,
  polygonDistance,
  polygonsOverlap,
  polygonToBounds3D,
  zRangesOverlap,
} from './geometry2d';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

/**
 * AC-01: Wall-Split & Ducted/Central HVAC Spatial Rules
 * 1. Wall-split AC (`AC_UNIT_900` or `ac_type === 'wall_split'`):
 *    - Top clearance to ceiling/slab/beam >= 150mm
 *    - Side clearance to tall wardrobe/curtain box >= 100mm
 *    - Front airflow blocked by tall cabinet OR blowing directly onto bed headboard
 * 2. Ducted / Central AC (`perimeter_hvac` soffit zones):
 *    - 3D soffit box vs tall wardrobes, inward-opening window top, and structural beams
 */
export function runAcRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const blocks = ctx.proposal.furniture_blocks;
  const ceilingZones = ctx.proposal.ceiling_plan?.zones || [];
  const curtainBoxes = ctx.proposal.ceiling_plan?.curtain_boxes || [];

  // 1. Wall-split AC unit checks
  blocks.forEach((furn, idx) => {
    const upper = furn.block_name.toUpperCase();
    const isWallSplit = upper.includes('AC_') || furn.ac_type === 'wall_split';
    if (!isWallSplit) return;

    const acZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
    const acPoly = getFurnitureObbPolygon(furn);
    const hw = furn.width / 2;
    const hd = furn.depth / 2;

    // 1a. Top clearance >= 150mm to slab / ceiling zone / overhead beam
    let lowestOverhead = ctx.netHeightMm;
    let overheadLabel = '顶板净高';
    const overheadSources = [ctx.slabHeightSource];
    let hitBeamId: string | undefined;

    for (const cz of ceilingZones) {
      const czPoly = makePolygon(cz.polygon);
      if (pointInFlattenPolygon(furn.insert_point, czPoly) && cz.finish_elevation_mm < lowestOverhead) {
        lowestOverhead = cz.finish_elevation_mm;
        overheadLabel = cz.material_label || '吊顶';
      }
    }
    for (const beam of ctx.base.beams) {
      const beamPoly = getStripPolygon(beam.start, beam.end, beam.width_lk);
      if (polygonsOverlap(acPoly, beamPoly, 400)) {
        const beamBottom = ctx.netHeightMm - beam.height_lg;
        if (beamBottom < lowestOverhead) {
          lowestOverhead = beamBottom;
          overheadLabel = `结构梁 ${beam.id}`;
          hitBeamId = beam.id;
          overheadSources.push(beam.source ?? 'extracted');
        }
      }
    }

    const topClearance = Math.round(lowestOverhead - acZ.zMax);
    if (topClearance < 150) {
      const baseSev: 'red' | 'yellow' = topClearance < 80 ? 'red' : 'yellow';
      const { severity, provenanceDriver } = resolveSeverityByProvenance(baseSev, overheadSources);
      issues.push({
        id: `ac01_top_${idx}`,
        ruleCode: 'AC-01',
        category: 'hvac',
        severity,
        provenanceDriver,
        title: `挂机空调顶距不足 (${topClearance}mm < 150mm)`,
        detail: `壁挂空调顶部标高 +${Math.round(acZ.zMax)}mm，距上方「${overheadLabel}」(+${Math.round(lowestOverhead)}mm) 仅剩 ${topClearance}mm（回风散热要求 ≥ 150mm），需下移挂机或避开梁/吊顶。`,
        focusPoint: furn.insert_point,
        bounds3dMm: pointsToBounds3D(
          getFurnitureObbPoints(furn),
          acZ.zMin,
          Math.max(acZ.zMax + 150, lowestOverhead)
        ),
        verifyAction: hitBeamId
          ? {
              label: '核实上方横梁实测梁高 LG',
              targetType: 'beam',
              targetId: hitBeamId,
              field: 'height_lg',
            }
          : {
              label: '核实实测结构层高',
              targetType: 'meta',
              targetId: 'slab_height_mm',
              field: 'slab_height_mm',
            },
        entity: { kind: 'furniture', index: idx },
      });
    }

    // 1b. Side clearance >= 100mm to tall wardrobes / curtain boxes
    const leftSidePoly = getFurnitureLocalRectPolygon(furn, -hw - 100, -hw - 5, -hd, hd);
    const rightSidePoly = getFurnitureLocalRectPolygon(furn, hw + 5, hw + 100, -hd, hd);

    for (let j = 0; j < blocks.length; j++) {
      if (j === idx) continue;
      const other = blocks[j];
      const otherDef = getBlockDefinition(other.block_name);
      const otherZ = getFurnitureZRange(other, ctx.wardrobeHeightMm, ctx.netHeightMm);
      if (!otherDef.isTallCabinet && otherZ.zMax < acZ.zMin - 50) continue;
      // Include 50mm below AC bottom for copper/condensate pipe exit bend
      if (!zRangesOverlap({ zMin: acZ.zMin - 50, zMax: acZ.zMax }, otherZ, 10)) continue;

      const otherPoly = getFurnitureObbPolygon(other);
      const hitLeft = polygonsOverlap(leftSidePoly, otherPoly, 200);
      const hitRight = polygonsOverlap(rightSidePoly, otherPoly, 200);
      if (!hitLeft && !hitRight) continue;

      const distInfo = polygonDistance(acPoly, otherPoly);
      const actualMm = distInfo ? Math.round(distInfo.distance) : 0;
      issues.push({
        id: `ac01_side_furn_${idx}_${j}`,
        ruleCode: 'AC-01',
        category: 'hvac',
        severity: actualMm < 50 ? 'red' : 'yellow',
        provenanceDriver: 'verified',
        title: `挂机空调侧距「${otherDef.label}」不足 (${actualMm}mm < 100mm)`,
        detail: `壁挂空调机身侧方距高柜「${otherDef.label}」仅 ${actualMm}mm（安装及铜管检修需 ≥ 100mm），可能撞柜或无法开盖维修。`,
        focusPoint: furn.insert_point,
        dimensionLine: distInfo
          ? {
              p1: distInfo.p1,
              p2: distInfo.p2,
              actualMm,
              requiredMm: 100,
              label: `空调侧距 ${actualMm}mm`,
            }
          : undefined,
        bounds3dMm: pointsToBounds3D(getFurnitureObbPoints(furn, 100, 0), acZ.zMin, acZ.zMax),
        entity: { kind: 'furniture', index: idx },
      });
    }

    for (const cb of curtainBoxes) {
      const cbPoly = makePolygon(cb.polygon);
      if (!cbPoly) continue;
      const cbZ = { zMin: cb.finish_elevation_mm, zMax: ctx.netHeightMm };
      if (!zRangesOverlap(acZ, cbZ, 10) && cb.finish_elevation_mm > acZ.zMax + 50) continue;
      if (polygonsOverlap(leftSidePoly, cbPoly, 200) || polygonsOverlap(rightSidePoly, cbPoly, 200) || polygonsOverlap(acPoly, cbPoly, 200)) {
        const distInfo = polygonDistance(acPoly, cbPoly);
        const actualMm = distInfo ? Math.round(distInfo.distance) : 0;
        issues.push({
          id: `ac01_side_curtain_${idx}_${cb.id}`,
          ruleCode: 'AC-01',
          category: 'hvac',
          severity: 'yellow',
          provenanceDriver: ctx.slabHeightSource,
          title: `挂机空调紧贴窗帘盒 (${actualMm}mm < 100mm)`,
          detail: `壁挂空调距「${cb.label}」不足 100mm，拉窗帘时易挂擦空调机身或挡住遥控信号。`,
          focusPoint: furn.insert_point,
          dimensionLine: distInfo
            ? {
                p1: distInfo.p1,
                p2: distInfo.p2,
                actualMm,
                requiredMm: 100,
                label: `距窗帘盒 ${actualMm}mm`,
              }
            : undefined,
          bounds3dMm: polygonToBounds3D(cbPoly, acZ.zMin, ctx.netHeightMm),
          entity: { kind: 'furniture', index: idx },
        });
      }
    }

    // 1c. Front airflow blocked by tall cabinet (within 1000mm) OR direct blow onto bed headboard (within 3200mm)
    const blockZonePts = getFurnitureLocalRectPoints(furn, -hw, hw, hd + 20, hd + 1000);
    const blockZonePoly = makePolygon(blockZonePts);
    const blowConePoly = getFurnitureLocalRectPolygon(furn, -hw, hw, hd + 20, hd + 3200);

    for (let j = 0; j < blocks.length; j++) {
      if (j === idx) continue;
      const other = blocks[j];
      const otherUpper = other.block_name.toUpperCase();
      const otherDef = getBlockDefinition(other.block_name);
      const otherZ = getFurnitureZRange(other, ctx.wardrobeHeightMm, ctx.netHeightMm);

      if (otherDef.isTallCabinet && otherZ.zMax > acZ.zMin - 100) {
        const otherPoly = getFurnitureObbPolygon(other);
        if (polygonsOverlap(blockZonePoly, otherPoly, 1500)) {
          issues.push({
            id: `ac01_blocked_${idx}_${j}`,
            ruleCode: 'AC-01',
            category: 'hvac',
            severity: 'red',
            provenanceDriver: 'verified',
            title: `空调出风口被「${otherDef.label}」正对遮挡`,
            detail: `挂机空调前方 1000mm 气流通道内存在通顶高柜「${otherDef.label}」，冷暖风被直接挡回导致温控误判与冷凝结露。`,
            focusPoint: furn.insert_point,
            bounds3dMm: pointsToBounds3D(blockZonePts, acZ.zMin, acZ.zMax),
            entity: { kind: 'furniture', index: idx },
          });
        }
      }

      if (otherUpper.includes('BED')) {
        // Headboard sits along bed local [-0.5, -0.25] of depth
        const bedHw = other.width / 2;
        const bedHd = other.depth / 2;
        const headboardPoly = getFurnitureLocalRectPolygon(other, -bedHw, bedHw, -bedHd, -bedHd * 0.4);
        if (polygonsOverlap(blowConePoly, headboardPoly, 2000)) {
          issues.push({
            id: `ac01_headboard_${idx}_${j}`,
            ruleCode: 'AC-01',
            category: 'hvac',
            severity: 'yellow',
            provenanceDriver: 'verified',
            title: '空调出风口直吹床头预警',
            detail: `壁挂空调出风方向正对床头睡眠区（${otherDef.label}），长期直吹易引起不适，建议将挂机移至床侧墙或加装导风挡板。`,
            focusPoint: other.insert_point,
            entity: { kind: 'furniture', index: idx },
          });
        }
      }
    }
  });

  // 2. Ducted / Central AC (`perimeter_hvac`) 3D soffit box collision checks
  const hvacSoffits = ceilingZones.filter((z) => z.kind === 'perimeter_hvac');
  for (const soffit of hvacSoffits) {
    const soffitPoly = makePolygon(soffit.polygon);
    if (!soffitPoly) continue;
    const soffitBottom = soffit.finish_elevation_mm;

    // 2a. Tall wardrobes / tall cabinets colliding with HVAC soffit Z
    blocks.forEach((furn, fIdx) => {
      const def = getBlockDefinition(furn.block_name);
      if (!def.isTallCabinet) return;
      const furnZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
      if (furnZ.zMax <= soffitBottom + 5) return;

      const furnPoly = getFurnitureObbPolygon(furn);
      if (!polygonsOverlap(soffitPoly, furnPoly, 2000)) return;

      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [ctx.slabHeightSource]);
      issues.push({
        id: `ac01_hvac_cab_${soffit.id}_${fIdx}`,
        ruleCode: 'AC-01',
        category: 'hvac',
        severity,
        provenanceDriver,
        title: `风管机边吊与「${def.label}」3D 碰撞`,
        detail: `「${soffit.material_label}」底标高 +${Math.round(soffitBottom)}mm 低于通顶柜「${def.label}」总高 +${Math.round(furnZ.zMax)}mm（重叠 ${Math.round(furnZ.zMax - soffitBottom)}mm），需降柜高或调整边吊位置。`,
        focusPoint: furn.insert_point,
        bounds3dMm: pointsToBounds3D(getFurnitureObbPoints(furn), soffitBottom, furnZ.zMax),
        verifyAction: {
          label: '核实实测结构层高',
          targetType: 'meta',
          targetId: 'slab_height_mm',
          field: 'slab_height_mm',
        },
        entity: { kind: 'furniture', index: fIdx },
      });
    });

    // 2b. Windows (especially inward-opening) colliding with HVAC soffit top Z
    for (const activeOp of ctx.activeOpenings) {
      const { opening: op, hostWall } = activeOp;
      if (op.type !== 'window' && op.type !== 'bay_window') continue;
      const winTop = op.sill_height_ld + op.height;
      if (winTop <= soffitBottom + 5) continue;

      const frame = getOpeningFrame(op, hostWall);
      const winStrip = makePolygon([
        frame.toWorld(0, -hostWall.thickness / 2 - 200),
        frame.toWorld(op.width, -hostWall.thickness / 2 - 200),
        frame.toWorld(op.width, hostWall.thickness / 2 + 200),
        frame.toWorld(0, hostWall.thickness / 2 + 200),
      ]);
      if (!polygonsOverlap(soffitPoly, winStrip, 1000)) continue;

      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [
        op.source,
        ctx.slabHeightSource,
      ]);
      issues.push({
        id: `ac01_hvac_win_${soffit.id}_${op.id}`,
        ruleCode: 'AC-01',
        category: 'hvac',
        severity,
        provenanceDriver,
        title: `风管机边吊压占窗户顶沿 (${op.id})`,
        detail: `「${soffit.material_label}」完成面 +${Math.round(soffitBottom)}mm 低于窗户 ${op.id} 顶标高 +${Math.round(winTop)}mm，内开窗扇将被边吊卡死。`,
        focusPoint: [Math.round(frame.mid[0]), Math.round(frame.mid[1])],
        bounds3dMm: polygonToBounds3D(soffitPoly, soffitBottom, winTop),
        verifyAction: {
          label: '核实窗户实测窗高 CH 与离地 LD',
          targetType: 'opening',
          targetId: op.id,
          field: 'height',
        },
        entity: { kind: 'opening', id: op.id },
      });
    }

    // 2c. Structural beams conflicting with HVAC soffit box
    // Require substantial interior overlap (> 35,000 mm², e.g. >= 100mm penetration along a 350mm span
    // or a beam crossing the soffit) so wall-top perimeter beams grazing the wall face by 5-15mm do not false-alarm.
    for (const beam of ctx.base.beams) {
      const beamPoly = getStripPolygon(beam.start, beam.end, beam.width_lk);
      if (!polygonsOverlap(soffitPoly, beamPoly, 35000)) continue;
      const beamBottom = ctx.netHeightMm - beam.height_lg;
      // Beam hangs below the HVAC soffit OR occupies major duct clearance inside the soffit (>120mm)
      if (beamBottom < soffitBottom + 120) {
        const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [
          beam.source,
          ctx.slabHeightSource,
        ]);
        issues.push({
          id: `ac01_hvac_beam_${soffit.id}_${beam.id}`,
          ruleCode: 'AC-01',
          category: 'hvac',
          severity,
          provenanceDriver,
          title: `风管机边吊与结构横梁冲突 (${beam.id})`,
          detail: `结构梁 ${beam.id}（LG=${beam.height_lg}mm，梁底 +${Math.round(beamBottom)}mm）侵入风管机边吊（底 +${Math.round(soffitBottom)}mm）风管空间，严禁穿梁开洞，需下沉局部吊顶或改走梁侧。`,
          focusPoint: [
            Math.round((beam.start[0] + beam.end[0]) / 2),
            Math.round((beam.start[1] + beam.end[1]) / 2),
          ],
          bounds3dMm: polygonToBounds3D(soffitPoly, Math.min(beamBottom, soffitBottom), ctx.netHeightMm),
          verifyAction: {
            label: '核实实测梁高 LG',
            targetType: 'beam',
            targetId: beam.id,
            field: 'height_lg',
          },
          entity: { kind: 'beam', id: beam.id },
        });
      }
    }
  }

  return issues;
}

export const acRuleDefinition: BimRuleDefinition = {
  id: 'hvac_ac_spatial',
  ruleCode: 'AC-01',
  name: '挂机空调净距与风管机边吊 3D 冲突校验',
  run: runAcRules,
};
