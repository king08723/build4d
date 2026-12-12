import {
  DEFAULT_DOOR_HANDLE_DEPTH_MM,
  DEFAULT_DOOR_TRIM_WIDTH_MM,
} from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  buildDoorSwingGeometry,
  getFurnitureObbPolygon,
  getFurnitureZRange,
  getOpeningFrame,
  makePolygon,
  pointInFlattenPolygon,
  pointsToBounds3D,
  polygonIntersectionArea,
  polygonsOverlap,
  zRangesOverlap,
} from './geometry2d';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

function isCabinetBlock(blockName: string): boolean {
  const def = getBlockDefinition(blockName);
  const u = blockName.toUpperCase();
  return Boolean(
    def.isTallCabinet ||
      u.includes('WARDROBE') ||
      u.includes('SHOE') ||
      u.includes('SIDEBOARD') ||
      u.includes('BOOKSHELF') ||
      u.includes('KITCHEN') ||
      u.includes('VANITY') ||
      u.includes('FRIDGE') ||
      u.includes('TOWER')
  );
}

/**
 * ARC-02: Real 90-degree door swing sector polygon vs furniture OBB intersection
 * Covers both active `base.openings` and `proposal.new_openings`.
 */
export function runDoorSwingRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];

  for (const activeOp of ctx.activeOpenings) {
    const { opening: op, hostWall, isNew, newIndex } = activeOp;
    if ((op.type !== 'door' && op.type !== 'entry_door') || !op.swing_dir) continue;

    const swing = buildDoorSwingGeometry(op, hostWall);
    if (!swing || !swing.sectorPolygon) continue;

    const doorZRange = { zMin: op.sill_height_ld, zMax: op.sill_height_ld + op.height };

    for (let fIdx = 0; fIdx < ctx.proposal.furniture_blocks.length; fIdx++) {
      const furn = ctx.proposal.furniture_blocks[fIdx];
      const furnZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
      // Wall-mounted AC units above door top do not collide with the door leaf
      if (!zRangesOverlap(doorZRange, furnZ, 20)) continue;

      const furnPoly = getFurnitureObbPolygon(furn);
      const area = polygonIntersectionArea(swing.sectorPolygon, furnPoly);
      if (area <= 1500) continue;

      const def = getBlockDefinition(furn.block_name);
      const overlapZMax = Math.min(doorZRange.zMax, furnZ.zMax);
      issues.push({
        id: `arc02_swing_${op.id}_${fIdx}`,
        ruleCode: 'ARC-02',
        category: 'door',
        severity: 'red',
        provenanceDriver: op.source === 'verified' ? 'verified' : 'extracted',
        title: `门扇 90° 开启撞击「${def.label}」`,
        detail: `平开门 ${op.id}（${op.swing_dir}，宽 ${Math.round(op.width)}mm）的真实 90° 开启扇形区与「${def.label}」存在面积约 ${Math.round(area / 100)}cm² 的实测干涉，门扇将无法完全开启。`,
        focusPoint: [Math.round(swing.frame.mid[0]), Math.round(swing.frame.mid[1])],
        bounds3dMm: pointsToBounds3D(swing.sectorPoints, doorZRange.zMin, overlapZMax),
        quickFix: {
          label: op.type === 'entry_door' ? '反转开门方向' : '改推拉门或反转开门',
          actionType: op.type === 'entry_door' ? 'flip_opening_swing' : 'convert_to_sliding_door',
          payload: {
            openingId: op.id,
            isNew,
            newIndex,
            alternativeAction: 'flip_opening_swing',
          },
        },
        entity: isNew && newIndex !== undefined
          ? { kind: 'new_opening', index: newIndex }
          : { kind: 'opening', id: op.id },
      });
    }
  }

  return issues;
}

/**
 * DOOR-02: Invisible door trim buffer (`trim_width_mm`, default 70mm),
 * 90-deg open handle depth (`handle_depth_mm`, default 60mm) vs cabinets,
 * and door top Z-clearance vs over-door cabinets / ceiling.
 */
export function runDoorTrimAndHardwareRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];

  for (const activeOp of ctx.activeOpenings) {
    const { opening: op, hostWall, isNew, newIndex } = activeOp;
    if (op.type !== 'door' && op.type !== 'entry_door' && op.type !== 'sliding_door') continue;

    const frame = getOpeningFrame(op, hostWall);
    const trimWidth = op.trim_width_mm ?? DEFAULT_DOOR_TRIM_WIDTH_MM;
    const handleDepth = op.handle_depth_mm ?? DEFAULT_DOOR_HANDLE_DEPTH_MM;
    const halfT = hostWall.thickness / 2;
    const opEntity =
      isNew && newIndex !== undefined
        ? ({ kind: 'new_opening', index: newIndex } as const)
        : ({ kind: 'opening', id: op.id } as const);

    const doorTopWithTrim = op.sill_height_ld + op.height + trimWidth;

    // 1. Left & Right door casing / trim buffer (skipped when frameless trim_width_mm === 0)
    if (trimWidth > 0) {
      const trimProtrude = halfT + 90; // Detects cabinets pushed flush against wall within trim zone
      const leftTrimPts = [
        frame.toWorld(-trimWidth, -trimProtrude),
        frame.toWorld(0, -trimProtrude),
        frame.toWorld(0, trimProtrude),
        frame.toWorld(-trimWidth, trimProtrude),
      ];
      const rightTrimPts = [
        frame.toWorld(op.width, -trimProtrude),
        frame.toWorld(op.width + trimWidth, -trimProtrude),
        frame.toWorld(op.width + trimWidth, trimProtrude),
        frame.toWorld(op.width, trimProtrude),
      ];
      const leftTrimPoly = makePolygon(leftTrimPts);
      const rightTrimPoly = makePolygon(rightTrimPts);

      const trimZRange = { zMin: op.sill_height_ld, zMax: doorTopWithTrim };

      for (let fIdx = 0; fIdx < ctx.proposal.furniture_blocks.length; fIdx++) {
        const furn = ctx.proposal.furniture_blocks[fIdx];
        if (!isCabinetBlock(furn.block_name)) continue;

        const furnZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
        if (!zRangesOverlap(trimZRange, furnZ, 20)) continue;

        const furnPoly = getFurnitureObbPolygon(furn);
        const hitLeft = polygonsOverlap(leftTrimPoly, furnPoly, 600);
        const hitRight = polygonsOverlap(rightTrimPoly, furnPoly, 600);
        if (!hitLeft && !hitRight) continue;

        const def = getBlockDefinition(furn.block_name);
        const sideLabel = hitLeft && hitRight ? '左右两侧' : hitLeft ? '左侧' : '右侧';
        const trimPts = hitLeft ? leftTrimPts : rightTrimPts;
        const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [
          op.trim_width_mm !== undefined ? 'verified' : op.source,
        ]);

        issues.push({
          id: `door02_trim_${op.id}_${fIdx}`,
          ruleCode: 'DOOR-02',
          category: 'door',
          severity,
          provenanceDriver,
          title: `柜体压占门洞${sideLabel} ${trimWidth}mm 门套线`,
          detail: `门洞 ${op.id}（默认套线宽 ${trimWidth}mm）${sideLabel}门套安装区被「${def.label}」侵占，木门套线无法正常扣合或需现场切边收口。`,
          focusPoint: [Math.round(frame.mid[0]), Math.round(frame.mid[1])],
          bounds3dMm: pointsToBounds3D(trimPts, trimZRange.zMin, Math.min(trimZRange.zMax, furnZ.zMax)),
          verifyAction:
            severity === 'yellow'
              ? {
                  label: '确认实测门套线宽度',
                  targetType: 'opening',
                  targetId: op.id,
                  field: 'trim_width_mm',
                  suggestedValue: 70,
                }
              : undefined,
          quickFix: {
            label: '切换无框隐形门 (套线=0mm)',
            actionType: 'set_opening_trim',
            payload: { openingId: op.id, isNew, newIndex, trim_width_mm: 0 },
          },
          entity: opEntity,
        });
      }
    }

    // 2. 90-deg open door handle depth collision against adjacent cabinets
    if ((op.type === 'door' || op.type === 'entry_door') && op.swing_dir && handleDepth > 0) {
      const swing = buildDoorSwingGeometry(op, hostWall);
      if (swing) {
        const hx = swing.hingeRight ? op.width : 0;
        // Hinge-side outward normal along wall axis: +1 if hingeRight, -1 if hingeLeft
        const outAlongSign = swing.hingeRight ? 1 : -1;
        const y0 = swing.dirY * Math.max(120, op.width * 0.35);
        const y1 = swing.dirY * op.width;
        const yMin = Math.min(y0, y1);
        const yMax = Math.max(y0, y1);
        const xMin = Math.min(hx, hx + outAlongSign * (handleDepth + 20));
        const xMax = Math.max(hx, hx + outAlongSign * (handleDepth + 20));

        const handlePts = [
          frame.toWorld(xMin, yMin),
          frame.toWorld(xMax, yMin),
          frame.toWorld(xMax, yMax),
          frame.toWorld(xMin, yMax),
        ];
        const handlePoly = makePolygon(handlePts);
        const handleZRange = { zMin: 850, zMax: 1200 }; // Standard door handle height band

        for (let fIdx = 0; fIdx < ctx.proposal.furniture_blocks.length; fIdx++) {
          const furn = ctx.proposal.furniture_blocks[fIdx];
          if (!isCabinetBlock(furn.block_name)) continue;

          const furnZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
          if (!zRangesOverlap(handleZRange, furnZ, 20)) continue;

          const furnPoly = getFurnitureObbPolygon(furn);
          // Only report handle-specific clash if not already a massive body clash inside the door sweep
          const swingOverlap = polygonIntersectionArea(swing.sectorPolygon, furnPoly);
          if (swingOverlap > 1500) continue;

          if (polygonsOverlap(handlePoly, furnPoly, 400)) {
            const def = getBlockDefinition(furn.block_name);
            issues.push({
              id: `door02_handle_${op.id}_${fIdx}`,
              ruleCode: 'DOOR-02',
              category: 'door',
              severity: 'yellow',
              provenanceDriver: op.handle_depth_mm !== undefined ? 'verified' : op.source || 'estimated',
              title: `门全开时门把手撞击「${def.label}」`,
              detail: `平开门 ${op.id} 全开 90° 时，门把手凸出厚度 ${handleDepth}mm 将直接磕碰侧旁「${def.label}」柜门或拉手，建议预留 ≥ ${handleDepth + 20}mm 门吸缓冲或改用暗藏平拉手。`,
              focusPoint: [Math.round(swing.openTip[0]), Math.round(swing.openTip[1])],
              bounds3dMm: pointsToBounds3D(handlePts, handleZRange.zMin, handleZRange.zMax),
              quickFix: {
                label: '改用暗藏把手 (20mm)',
                actionType: 'set_opening_handle_depth',
                payload: { openingId: op.id, isNew, newIndex, handle_depth_mm: 20 },
              },
              entity: opEntity,
            });
          }
        }
      }
    }

    // 3. Door top Z-clearance (including top trim) vs ceiling zones & over-door cabinets
    const doorwaySpanPoly = makePolygon([
      frame.toWorld(0, -halfT - 140),
      frame.toWorld(op.width, -halfT - 140),
      frame.toWorld(op.width, halfT + 140),
      frame.toWorld(0, halfT + 140),
    ]);
    const ceilingZones = ctx.proposal.ceiling_plan?.zones || [];
    for (const cz of ceilingZones) {
      const czPoly = makePolygon(cz.polygon);
      const touchesDoor =
        pointInFlattenPolygon(frame.mid, czPoly) ||
        polygonsOverlap(doorwaySpanPoly, czPoly, 800);
      if (!touchesDoor) continue;
      if (doorTopWithTrim > cz.finish_elevation_mm + 5) {
        const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [
          op.source,
          ctx.slabHeightSource,
        ]);
        issues.push({
          id: `door02_top_ceil_${op.id}_${cz.id}`,
          ruleCode: 'DOOR-02',
          category: 'door',
          severity,
          provenanceDriver,
          title: `门顶及上门套侵入吊顶 (${op.id})`,
          detail: `门洞 ${op.id} 含上门套总高 ${Math.round(doorTopWithTrim)}mm（门高 ${op.height}mm + 套线 ${trimWidth}mm），超出上方「${cz.material_label}」完成面 +${Math.round(cz.finish_elevation_mm)}mm。`,
          focusPoint: [Math.round(frame.mid[0]), Math.round(frame.mid[1])],
          bounds3dMm: pointsToBounds3D(
            [
              frame.toWorld(0, -halfT - 60),
              frame.toWorld(op.width, -halfT - 60),
              frame.toWorld(op.width, halfT + 60),
              frame.toWorld(0, halfT + 60),
            ],
            cz.finish_elevation_mm,
            doorTopWithTrim
          ),
          verifyAction: {
            label: '核实实测门洞高度',
            targetType: 'opening',
            targetId: op.id,
            field: 'height',
            suggestedValue: Math.max(1950, Math.round(cz.finish_elevation_mm - op.sill_height_ld - trimWidth)),
          },
          quickFix:
            trimWidth > 0 && op.sill_height_ld + op.height <= cz.finish_elevation_mm
              ? {
                  label: '切换无框隐形门消除上门套冲突',
                  actionType: 'set_opening_trim',
                  payload: { openingId: op.id, isNew, newIndex, trim_width_mm: 0 },
                }
              : undefined,
          entity: opEntity,
        });
        break;
      }
    }

    // Over-door cabinet Z-clearance check
    for (let fIdx = 0; fIdx < ctx.proposal.furniture_blocks.length; fIdx++) {
      const furn = ctx.proposal.furniture_blocks[fIdx];
      if (!isCabinetBlock(furn.block_name)) continue;
      const furnZ = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
      if (furnZ.zMin <= 0) continue; // Only check elevated over-door cabinets
      const furnPoly = getFurnitureObbPolygon(furn);
      if (!polygonsOverlap(doorwaySpanPoly, furnPoly, 1000)) continue;
      if (furnZ.zMin < doorTopWithTrim - 5) {
        const def = getBlockDefinition(furn.block_name);
        const { severity, provenanceDriver } = resolveSeverityByProvenance('red', [op.source]);
        issues.push({
          id: `door02_overcab_${op.id}_${fIdx}`,
          ruleCode: 'DOOR-02',
          category: 'door',
          severity,
          provenanceDriver,
          title: `过门吊柜底标高撞击门顶 (${op.id})`,
          detail: `门洞上方「${def.label}」底标高 +${Math.round(furnZ.zMin)}mm 低于门洞含套线顶标高 +${Math.round(doorTopWithTrim)}mm，安装吊柜将卡住门扇或门套。`,
          focusPoint: [Math.round(frame.mid[0]), Math.round(frame.mid[1])],
          bounds3dMm: pointsToBounds3D(
            [frame.p1, frame.p2, frame.toWorld(op.width, halfT + 80), frame.toWorld(0, halfT + 80)],
            furnZ.zMin,
            doorTopWithTrim
          ),
          entity: { kind: 'furniture', index: fIdx },
        });
      }
    }
  }

  return issues;
}

export const doorSwingRuleDefinition: BimRuleDefinition = {
  id: 'door_swing_arc',
  ruleCode: 'ARC-02',
  name: '真实 90° 门扇开启碰撞校验',
  run: runDoorSwingRules,
};

export const doorTrimRuleDefinition: BimRuleDefinition = {
  id: 'door_trim_hardware',
  ruleCode: 'DOOR-02',
  name: '隐形门套线与门把手/门顶净高校验',
  run: runDoorTrimAndHardwareRules,
};
