import {
  type Beam,
  type FurnitureBlock,
  type Opening,
  type Point2D,
  wallLengthMm,
} from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  BATH_COUNTER_TOP_MM,
  VANITY_FAUCET_TOP_MM,
  VANITY_MIRROR_DEFAULT_BOTTOM_MM,
  VANITY_MIRROR_HEIGHT_MM,
  getBlock3DSpec,
} from '../bim3dCatalog';
import { pointInPolygon2D } from '../roomTopology';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

function getFurnitureObbCorners(item: FurnitureBlock): Point2D[] {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const hw = item.width / 2;
  const hd = item.depth / 2;
  const locals: Point2D[] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return locals.map(([lx, ly]) => [
    item.insert_point[0] + lx * c - ly * s,
    item.insert_point[1] + lx * s + ly * c,
  ]);
}

function segmentOverlap1D(a0: number, a1: number, b0: number, b1: number): number {
  const lo = Math.max(Math.min(a0, a1), Math.min(b0, b1));
  const hi = Math.min(Math.max(a0, a1), Math.max(b0, b1));
  return Math.max(0, hi - lo);
}

function openingMidpoint(wall: { start: Point2D; end: Point2D }, op: Opening): Point2D {
  const len = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const mid = op.offset_from_start + op.width / 2;
  return [wall.start[0] + ux * mid, wall.start[1] + uy * mid];
}

function projectPointOnSegment(
  pt: Point2D,
  a: Point2D,
  b: Point2D
): { along: number; perp: number; len: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1) return { along: 0, perp: Math.hypot(pt[0] - a[0], pt[1] - a[1]), len: 0 };
  const ux = dx / len;
  const uy = dy / len;
  const vx = pt[0] - a[0];
  const vy = pt[1] - a[1];
  return {
    along: vx * ux + vy * uy,
    perp: Math.abs(vx * -uy + vy * ux),
    len,
  };
}

function stableFurnitureKey(furn: FurnitureBlock, index: number): string {
  return furn.id && furn.id.trim().length > 0 ? furn.id : `f${index}_${furn.block_name}`;
}

/**
 * SPATIAL-3D: Unified 3D vertical spatial collision checks (absorbed from legacy bim3dClashDetector)
 * 1. Opening top vs overhead structural beam bottom
 * 2. Tall cabinet vs window frame vertical + horizontal overlap
 * 3. Bathroom vanity mirror cabinet vs faucet & nearby MEP outlet elevation band
 * 4. Opening top vs ceiling zone / curtain box finish elevation
 */
export function runSpatial3dRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const { activeOpenings, proposal, base, wardrobeHeightMm } = ctx;

  // 1. Beam vs opening top clash
  for (const beam of base.beams) {
    const midX = (beam.start[0] + beam.end[0]) / 2;
    const midY = (beam.start[1] + beam.end[1]) / 2;
    const roomNetHeight = ctx.getRoomNetHeightMm([midX, midY]);
    const beamBottom = roomNetHeight - beam.height_lg;

    for (const rec of activeOpenings) {
      const op = rec.opening;
      const opMid = openingMidpoint(rec.hostWall, op);
      const proj = projectPointOnSegment(opMid, beam.start, beam.end);
      const alongMargin = op.width / 2;
      if (
        proj.along >= -alongMargin &&
        proj.along <= proj.len + alongMargin &&
        proj.perp <= beam.width_lk / 2 + rec.hostWall.thickness / 2 + 60
      ) {
        const opTop = op.sill_height_ld + op.height;
        if (opTop > beamBottom + 10) {
          const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [
            beam.source,
            ctx.slabHeightSource,
            op.source,
          ]);
          const overlapMm = Math.round(opTop - beamBottom);
          issues.push({
            id: `SPATIAL3D:beam_op:${beam.id}:${op.id}`,
            legacyId: `clash_beam_op_${beam.id}_${op.id}`,
            ruleCode: 'SPATIAL-3D',
            category: 'beam',
            severity,
            provenanceDriver,
            title: `洞口顶标高撞梁 (${op.id})`,
            detail: `洞口顶标高 ${Math.round(opTop)}mm 超出上方结构梁底 +${Math.round(beamBottom)}mm，重叠 ${overlapMm}mm。`,
            suggestion: `将洞口高度 CH/MH 调整至 ≤ ${Math.max(1800, Math.round(beamBottom - op.sill_height_ld))}mm，或降低门窗上沿。`,
            focusPoint: [Math.round(opMid[0]), Math.round(opMid[1])],
            bounds3dMm: {
              min: [opMid[0] - op.width / 2, opMid[1] - 180, beamBottom],
              max: [opMid[0] + op.width / 2, opMid[1] + 180, opTop],
            },
            metricSnapshot: {
              actual_mm: Math.round(opTop),
              required_mm: Math.round(beamBottom),
              deficit_mm: overlapMm,
              worsen_direction: 'higher_is_worse',
            },
            affectedSheets: ['original', 'construction'],
            phase: 'masonry',
            entity:
              rec.isNew && rec.newIndex !== undefined
                ? { kind: 'new_opening', index: rec.newIndex }
                : { kind: 'opening', id: op.id },
          });
        }
      }
    }
  }

  // 2. Tall cabinet vs Window frame clash
  const windowOpenings = activeOpenings.filter(
    (r) => r.opening.type === 'window' || r.opening.type === 'bay_window'
  );
  for (let fIdx = 0; fIdx < proposal.furniture_blocks.length; fIdx++) {
    const furn = proposal.furniture_blocks[fIdx];
    const def = getBlockDefinition(furn.block_name);
    if (!def.isTallCabinet) continue;
    const roomNetHeight = ctx.getRoomNetHeightMm(furn.room_id || furn.insert_point);
    const spec = getBlock3DSpec(furn.block_name, wardrobeHeightMm, roomNetHeight);
    const cabTop = furn.z_max_mm ?? spec.totalHeightMm;
    const corners = getFurnitureObbCorners(furn);
    const furnKey = stableFurnitureKey(furn, fIdx);

    for (const winRec of windowOpenings) {
      const win = winRec.opening;
      const wall = winRec.hostWall;
      const winStart = win.offset_from_start;
      const winEnd = win.offset_from_start + win.width;
      const projections = corners.map((pt) => projectPointOnSegment(pt, wall.start, wall.end));
      const minAlong = Math.min(...projections.map((p) => p.along));
      const maxAlong = Math.max(...projections.map((p) => p.along));
      const minPerp = Math.min(...projections.map((p) => p.perp));

      const wallFinishMm = ctx.applyFinishOffset
        ? ctx.getRoomFinishOffset(furn.room_id || furn.insert_point).wall_mm
        : 0;
      const horizOverlap = segmentOverlap1D(minAlong, maxAlong, winStart, winEnd);
      if (horizOverlap < 100 || minPerp > wall.thickness / 2 + wallFinishMm + 220) continue;

      const winBottom = win.sill_height_ld;
      const winTop = win.sill_height_ld + win.height;
      const vertOverlap = segmentOverlap1D(0, cabTop, winBottom, winTop);
      if (vertOverlap > 40) {
        const opMid = openingMidpoint(wall, win);
        const overlapBottom = Math.max(0, winBottom);
        const overlapTop = Math.min(cabTop, winTop);
        issues.push({
          id: `SPATIAL3D:cab_win:${furnKey}:${win.id}`,
          legacyId: `clash_cab_win_${fIdx}_${win.id}`,
          ruleCode: 'SPATIAL-3D',
          category: 'spatial3d',
          severity: 'red',
          provenanceDriver: win.source === 'verified' ? 'verified' : 'extracted',
          title: `${def.label} 遮挡窗框`,
          detail: `高柜总高 ${Math.round(cabTop)}mm 与窗户（LD=${winBottom}mm，CH=${win.height}mm）在竖向重叠 ${Math.round(vertOverlap)}mm、水平遮挡 ${Math.round(horizOverlap)}mm。`,
          suggestion: '建议缩减通顶柜宽度避让窗洞 ≥ 100mm，或改做窗台以下矮柜（≤ 窗台高 LD）。',
          focusPoint: [
            Math.round((furn.insert_point[0] + opMid[0]) / 2),
            Math.round((furn.insert_point[1] + opMid[1]) / 2),
          ],
          bounds3dMm: {
            min: [
              Math.min(...corners.map((c) => c[0])),
              Math.min(...corners.map((c) => c[1])),
              overlapBottom,
            ],
            max: [
              Math.max(...corners.map((c) => c[0])),
              Math.max(...corners.map((c) => c[1])),
              overlapTop,
            ],
          },
          metricSnapshot: {
            actual_mm: Math.round(cabTop),
            required_mm: Math.round(winBottom),
            deficit_mm: Math.round(vertOverlap),
            worsen_direction: 'higher_is_worse',
          },
          affectedSheets: ['layout'],
          phase: 'installation',
          entity: { kind: 'furniture', index: fIdx },
        });
      }
    }
  }

  // 3. Bathroom vanity mirror cabinet vs faucet & MEP outlet height clash
  const ceilingZones = proposal.ceiling_plan?.zones || [];
  const mepPoints = proposal.mep_points || [];

  for (let fIdx = 0; fIdx < proposal.furniture_blocks.length; fIdx++) {
    const furn = proposal.furniture_blocks[fIdx];
    const def = getBlockDefinition(furn.block_name);
    if (!def.block_name.includes('VANITY')) continue;
    const furnKey = stableFurnitureKey(furn, fIdx);
    const roomNetHeight = ctx.getRoomNetHeightMm(furn.room_id || furn.insert_point);

    let lowestOverhead = roomNetHeight;
    for (const cz of ceilingZones) {
      if (pointInPolygon2D(furn.insert_point, cz.polygon)) {
        lowestOverhead = Math.min(lowestOverhead, cz.finish_elevation_mm);
      }
    }
    for (const beam of base.beams) {
      const proj = projectPointOnSegment(furn.insert_point, beam.start, beam.end);
      if (proj.along >= -300 && proj.along <= proj.len + 300 && proj.perp <= beam.width_lk / 2 + 350) {
        lowestOverhead = Math.min(lowestOverhead, roomNetHeight - beam.height_lg);
      }
    }

    const forcedMirrorBottom = Math.min(
      VANITY_MIRROR_DEFAULT_BOTTOM_MM,
      lowestOverhead - VANITY_MIRROR_HEIGHT_MM - 30
    );
    if (forcedMirrorBottom < VANITY_FAUCET_TOP_MM + 40) {
      const requiredBottom = VANITY_FAUCET_TOP_MM + 60;
      issues.push({
        id: `SPATIAL3D:vanity_head:${furnKey}`,
        legacyId: `clash_vanity_head_${fIdx}`,
        ruleCode: 'SPATIAL-3D',
        category: 'spatial3d',
        severity: forcedMirrorBottom < VANITY_FAUCET_TOP_MM ? 'red' : 'yellow',
        provenanceDriver: ctx.slabHeightSource,
        title: '浴室镜柜与水龙头净距不足',
        detail: `上方净高仅 ${Math.round(lowestOverhead)}mm，标准 730mm 镜柜下沿将被迫压低至 +${Math.round(forcedMirrorBottom)}mm，与 +${VANITY_FAUCET_TOP_MM}mm 龙头/高抛嘴发生竖向打架。`,
        suggestion: '建议改选矮款镜柜（550~600mm 高）、壁挂式入墙龙头，或局部抬高铝扣板吊顶标高。',
        focusPoint: [Math.round(furn.insert_point[0]), Math.round(furn.insert_point[1])],
        bounds3dMm: {
          min: [
            furn.insert_point[0] - furn.width / 2,
            furn.insert_point[1] - furn.depth / 2,
            BATH_COUNTER_TOP_MM,
          ],
          max: [
            furn.insert_point[0] + furn.width / 2,
            furn.insert_point[1] + furn.depth / 2,
            Math.max(VANITY_FAUCET_TOP_MM + 120, lowestOverhead),
          ],
        },
        metricSnapshot: {
          actual_mm: Math.round(forcedMirrorBottom),
          required_mm: requiredBottom,
          deficit_mm: Math.max(0, Math.round(requiredBottom - forcedMirrorBottom)),
          worsen_direction: 'lower_is_worse',
        },
        affectedSheets: ['layout', 'ceiling'],
        phase: 'installation',
        entity: { kind: 'furniture', index: fIdx },
      });
    }

    for (let mIdx = 0; mIdx < mepPoints.length; mIdx++) {
      const mp = mepPoints[mIdx];
      const dist = Math.hypot(
        mp.position[0] - furn.insert_point[0],
        mp.position[1] - furn.insert_point[1]
      );
      if (dist > Math.max(furn.width / 2 + 120, 620)) continue;

      if (
        (mp.kind === 'socket_splashproof' ||
          mp.kind === 'socket_5hole' ||
          mp.kind === 'switch_panel') &&
        mp.elevation_mm >= BATH_COUNTER_TOP_MM - 50 &&
        mp.elevation_mm <= VANITY_FAUCET_TOP_MM + 40
      ) {
        issues.push({
          id: `SPATIAL3D:vanity_mep_faucet:${furnKey}:${mp.id}`,
          legacyId: `clash_vanity_mep_faucet_${fIdx}_${mIdx}`,
          ruleCode: 'SPATIAL-3D',
          category: 'mep',
          severity: 'red',
          provenanceDriver: 'verified',
          title: `卫浴「${mp.label}」与台盆水龙头标高冲突`,
          detail: `点位 ${mp.id} 标高 H+${mp.elevation_mm}mm 落入台盆及水龙头溅水区（850~1130mm），易与台盆背板、水龙头干涉且存在溅水安全隐患。`,
          suggestion: '建议将该防溅插座调整至镜柜侧面（H+1280~1350mm）或镜柜内藏（H+1500mm），避开龙头正中位置。',
          focusPoint: [Math.round(mp.position[0]), Math.round(mp.position[1])],
          bounds3dMm: {
            min: [mp.position[0] - 120, mp.position[1] - 120, BATH_COUNTER_TOP_MM],
            max: [mp.position[0] + 120, mp.position[1] + 120, VANITY_FAUCET_TOP_MM + 80],
          },
          metricSnapshot: {
            actual_mm: mp.elevation_mm,
            required_mm: 1280,
            deficit_mm: Math.max(0, 1280 - mp.elevation_mm),
            worsen_direction: 'lower_is_worse',
          },
          affectedSheets: ['mep'],
          phase: 'mep_rough',
          entity: { kind: 'mep_point', index: mIdx },
        });
      } else if (
        (mp.kind === 'socket_splashproof' || mp.kind === 'socket_5hole') &&
        mp.elevation_mm >= VANITY_MIRROR_DEFAULT_BOTTOM_MM - 20 &&
        mp.elevation_mm <= VANITY_MIRROR_DEFAULT_BOTTOM_MM + 80
      ) {
        const deficit = Math.max(0, 1320 - mp.elevation_mm);
        issues.push({
          id: `SPATIAL3D:vanity_mep_mirror:${furnKey}:${mp.id}`,
          legacyId: `clash_vanity_mep_mirror_${fIdx}_${mIdx}`,
          ruleCode: 'SPATIAL-3D',
          category: 'mep',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `卫浴插座紧贴镜柜下沿 (H+${mp.elevation_mm}mm)`,
          detail: `点位 ${mp.id} 位于标准镜柜底沿（+${VANITY_MIRROR_DEFAULT_BOTTOM_MM}mm）附近，插头插拔极易被镜柜底板卡住。`,
          suggestion: '建议将插座微调至镜柜侧方 H+1320mm，或明确纳入镜柜背板开孔内藏（H+1500mm）。',
          focusPoint: [Math.round(mp.position[0]), Math.round(mp.position[1])],
          bounds3dMm: {
            min: [mp.position[0] - 110, mp.position[1] - 110, mp.elevation_mm - 80],
            max: [mp.position[0] + 110, mp.position[1] + 110, mp.elevation_mm + 80],
          },
          metricSnapshot: {
            actual_mm: mp.elevation_mm,
            required_mm: 1320,
            deficit_mm: deficit,
            worsen_direction: 'lower_is_worse',
          },
          affectedSheets: ['mep'],
          phase: 'mep_rough',
          entity: { kind: 'mep_point', index: mIdx },
        });
      }
    }
  }

  // 4. Opening top vs CeilingZone / CurtainBox clash
  if (proposal.ceiling_plan) {
    for (const rec of activeOpenings) {
      const op = rec.opening;
      const opTop = op.sill_height_ld + op.height;
      const opMid = openingMidpoint(rec.hostWall, op);
      const wLen = wallLengthMm(rec.hostWall.start, rec.hostWall.end) || 1;
      const nx = -(rec.hostWall.end[1] - rec.hostWall.start[1]) / wLen;
      const ny = (rec.hostWall.end[0] - rec.hostWall.start[0]) / wLen;
      const sideOffset = rec.hostWall.thickness / 2 + 120;
      const opProbes: Point2D[] = [
        opMid,
        [opMid[0] + nx * sideOffset, opMid[1] + ny * sideOffset],
        [opMid[0] - nx * sideOffset, opMid[1] - ny * sideOffset],
      ];

      let lowestCeiling = ctx.getRoomNetHeightMm(opMid);
      let ceilingName = '吊顶';
      for (const cz of proposal.ceiling_plan.zones) {
        if (opProbes.some((pt) => pointInPolygon2D(pt, cz.polygon))) {
          if (cz.finish_elevation_mm < lowestCeiling) {
            lowestCeiling = cz.finish_elevation_mm;
            ceilingName = cz.material_label || '吊顶';
          }
        }
      }
      for (const cb of proposal.ceiling_plan.curtain_boxes) {
        if (cb.opening_id === op.id && cb.finish_elevation_mm < lowestCeiling) {
          lowestCeiling = cb.finish_elevation_mm;
          ceilingName = cb.label || '窗帘盒';
        }
      }

      if (opTop > lowestCeiling + 5) {
        const exceedMm = Math.round(opTop - lowestCeiling);
        issues.push({
          id: `SPATIAL3D:op_ceil:${op.id}`,
          legacyId: `clash_op_ceil_${op.id}`,
          ruleCode: 'SPATIAL-3D',
          category: 'spatial3d',
          severity: 'red',
          provenanceDriver: op.source === 'verified' ? 'verified' : 'extracted',
          title: `洞口顶标高侵入${ceilingName} (${op.id})`,
          detail: `洞口顶标高 +${Math.round(opTop)}mm 高于该区「${ceilingName}」完成面 +${Math.round(lowestCeiling)}mm（超出 ${exceedMm}mm），内开窗扇或门套会被吊顶卡死。`,
          suggestion: `建议调低洞口高度 CH/MH 至 ≤ ${Math.round(lowestCeiling - op.sill_height_ld - 20)}mm，或将该处吊顶做局部避让反槽。`,
          focusPoint: [Math.round(opMid[0]), Math.round(opMid[1])],
          bounds3dMm: {
            min: [opMid[0] - op.width / 2, opMid[1] - 200, lowestCeiling],
            max: [opMid[0] + op.width / 2, opMid[1] + 200, opTop],
          },
          metricSnapshot: {
            actual_mm: Math.round(opTop),
            required_mm: Math.round(lowestCeiling),
            deficit_mm: exceedMm,
            worsen_direction: 'higher_is_worse',
          },
          affectedSheets: ['ceiling', 'construction'],
          phase: 'carpentry',
          entity:
            rec.isNew && rec.newIndex !== undefined
              ? { kind: 'new_opening', index: rec.newIndex }
              : { kind: 'opening', id: op.id },
        });
      }
    }
  }

  return issues;
}

export const spatial3dRuleDefinition: BimRuleDefinition = {
  id: 'spatial_3d_clashes',
  ruleCode: 'SPATIAL-3D',
  name: '三维竖向碰撞校验（梁洞/高柜窗框/卫浴镜柜/吊顶门窗）',
  run: runSpatial3dRules,
};
