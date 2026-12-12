import type { DataProvenance, Point2D } from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import { pointInPolygon2D } from '../roomTopology';
import {
  buildDoorSwingGeometry,
  getFurnitureObbPoints,
  getFurnitureZRange,
  pointsToBounds3D,
} from './geometry2d';
import {
  type BimIssue,
  type BimRuleDefinition,
  type RuleContext,
  resolveSeverityByProvenance,
} from './types';

interface ElevationZone {
  id: string;
  label: string;
  polygon: Point2D[];
  elevation_mm: number;
  elevation_source?: DataProvenance;
}

/**
 * Builds structural floor-elevation zones preserving original slab elevation boundaries
 * (e.g., sunken balcony -40mm / wet-zone -20mm / raised platform +120mm) even when a
 * partition wall between rooms is demolished and `post_rooms` merges them into one space.
 */
function buildElevationZones(ctx: RuleContext): ElevationZone[] {
  if (ctx.base.rooms.length > 0) {
    const postByBaseId = new Map<string, (typeof ctx.rooms)[number]>();
    for (const pr of ctx.rooms) {
      for (const bid of pr.base_room_ids || [pr.id]) {
        if (!postByBaseId.has(bid)) postByBaseId.set(bid, pr);
      }
    }
    return ctx.base.rooms.map((br) => {
      const pr = postByBaseId.get(br.id);
      const hasExplicitElev =
        typeof br.elevation_mm === 'number' &&
        Number.isFinite(br.elevation_mm) &&
        (br.elevation_mm !== 0 || br.elevation_source === 'verified' || br.elevation_source === 'extracted');
      return {
        id: br.id,
        label: br.original_label,
        polygon: br.polygon,
        elevation_mm: hasExplicitElev ? br.elevation_mm : (pr?.elevation_mm ?? br.elevation_mm ?? 0),
        elevation_source: br.elevation_source ?? pr?.elevation_source,
      };
    });
  }
  return ctx.rooms.map((r) => ({
    id: r.id,
    label: r.label,
    polygon: r.polygon,
    elevation_mm: r.elevation_mm,
    elevation_source: r.elevation_source,
  }));
}

function findZoneForPoint(pt: Point2D, zones: ElevationZone[]): ElevationZone | null {
  for (const z of zones) {
    if (pointInPolygon2D(pt, z.polygon)) return z;
  }
  return null;
}

function probeZoneAlongNormal(
  mid: Point2D,
  nx: number,
  ny: number,
  halfWallT: number,
  zones: ElevationZone[]
): ElevationZone | null {
  for (const offset of [140, 260, 420]) {
    const dist = halfWallT + offset;
    const hit = findZoneForPoint([mid[0] + nx * dist, mid[1] + ny * dist], zones);
    if (hit) return hit;
  }
  return null;
}

function isFixedCabinetForStep(blockName: string): boolean {
  const def = getBlockDefinition(blockName);
  const u = blockName.toUpperCase();
  return Boolean(
    def.isTallCabinet ||
      u.includes('KITCHEN_COUNTER') ||
      u.includes('ISLAND') ||
      u.includes('TV_CONSOLE') ||
      u.includes('VANITY') ||
      u.includes('WARDROBE') ||
      u.includes('SHOE') ||
      u.includes('SIDEBOARD')
  );
}

/**
 * STEP-01: Floor Elevation Step & Threshold Rules
 * 1. Swing door opening toward HIGHER floor side with delta > 15mm -> RED ("门扇将被台阶卡死")
 * 2. Elevation delta > 20mm across doorway -> YELLOW ("扫地机器人无法越障")
 * 3. Elevation delta > 5mm across doorway without threshold -> BLUE transition strip hint
 * 4. Fixed cabinet spanning across elevation step (>10mm) -> RED ("踢脚线不平/柜体悬空")
 */
export function runStepElevationRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const zones = buildElevationZones(ctx);
  if (zones.length === 0) return issues;

  const existingThresholdOpeningIds = new Set(
    (ctx.proposal.paving_plan?.thresholds || [])
      .filter((t) => t.kind === 'threshold_stone' || t.kind === 'metal_strip')
      .map((t) => t.opening_id)
  );

  // 1-3. Doors crossing floor elevation boundaries
  for (const activeOp of ctx.activeOpenings) {
    const { opening: op, hostWall, isNew, newIndex } = activeOp;
    if (op.type !== 'door' && op.type !== 'entry_door' && op.type !== 'sliding_door') continue;

    const opEntity =
      isNew && newIndex !== undefined
        ? ({ kind: 'new_opening', index: newIndex } as const)
        : ({ kind: 'opening', id: op.id } as const);

    const swing = op.swing_dir ? buildDoorSwingGeometry(op, hostWall) : null;
    const mid = swing
      ? swing.frame.mid
      : ([
          hostWall.start[0] +
            ((hostWall.end[0] - hostWall.start[0]) / (Math.hypot(hostWall.end[0] - hostWall.start[0], hostWall.end[1] - hostWall.start[1]) || 1)) *
              (op.offset_from_start + op.width / 2),
          hostWall.start[1] +
            ((hostWall.end[1] - hostWall.start[1]) / (Math.hypot(hostWall.end[0] - hostWall.start[0], hostWall.end[1] - hostWall.start[1]) || 1)) *
              (op.offset_from_start + op.width / 2),
        ] as Point2D);

    const wallLen = Math.hypot(hostWall.end[0] - hostWall.start[0], hostWall.end[1] - hostWall.start[1]) || 1;
    const nx = -(hostWall.end[1] - hostWall.start[1]) / wallLen;
    const ny = (hostWall.end[0] - hostWall.start[0]) / wallLen;
    const halfT = hostWall.thickness / 2;

    const swingNorm: Point2D = swing ? swing.swingNormal : [nx, ny];
    const swingRoom = probeZoneAlongNormal(mid, swingNorm[0], swingNorm[1], halfT, zones);
    const otherRoom = probeZoneAlongNormal(mid, -swingNorm[0], -swingNorm[1], halfT, zones);
    if (!swingRoom || !otherRoom || swingRoom.id === otherRoom.id) continue;

    const delta = Math.round(swingRoom.elevation_mm - otherRoom.elevation_mm);
    const absDelta = Math.abs(delta);
    if (absDelta <= 5) continue;

    const elevSources: (DataProvenance | undefined)[] = [
      swingRoom.elevation_source,
      otherRoom.elevation_source,
    ];

    // 1. Swing door opening toward HIGHER floor side with delta > 15mm -> blocked by step!
    if (swing && delta > 15) {
      const { severity, provenanceDriver } = resolveSeverityByProvenance('red', elevSources);
      issues.push({
        id: `step01_door_jam_${op.id}`,
        ruleCode: 'STEP-01',
        category: 'step',
        severity,
        provenanceDriver,
        title: `门扇向高台阶开启，将被台阶卡死 (+${delta}mm)`,
        detail: `平开门 ${op.id} 由「${otherRoom.label}」(${otherRoom.elevation_mm}mm) 向更高地面的「${swingRoom.label}」(${swingRoom.elevation_mm}mm) 开启，地坪抬高 ${delta}mm（超门底常规缝隙 15mm），门扇将被地面台阶顶死无法打开。`,
        focusPoint: [Math.round(mid[0]), Math.round(mid[1])],
        bounds3dMm: pointsToBounds3D(swing.sectorPoints, Math.min(otherRoom.elevation_mm, swingRoom.elevation_mm), op.height),
        verifyAction: {
          label: '核实房间实测地面高差',
          targetType: 'room',
          targetId: swingRoom.id,
          field: 'elevation_mm',
          suggestedValue: swingRoom.elevation_mm,
        },
        quickFix: {
          label: '反转开门方向避开高台阶',
          actionType: 'flip_opening_swing',
          payload: { openingId: op.id, isNew, newIndex },
        },
        entity: opEntity,
      });
    }

    // 2. Elevation delta > 20mm -> robot vacuum barrier notice
    if (absDelta > 20) {
      issues.push({
        id: `step01_robot_${op.id}`,
        ruleCode: 'STEP-01',
        category: 'step',
        severity: 'yellow',
        provenanceDriver: elevSources.includes('estimated') ? 'estimated' : 'verified',
        title: `地面高差 ${absDelta}mm > 20mm，扫地机器人无法越障`,
        detail: `「${otherRoom.label}」(${otherRoom.elevation_mm}mm) 与「${swingRoom.label}」(${swingRoom.elevation_mm}mm) 交界高差达 ${absDelta}mm，超出常规扫地机器人 20mm 越障能力，建议加装斜坡过渡条或调平基层。`,
        focusPoint: [Math.round(mid[0]), Math.round(mid[1])],
        verifyAction: {
          label: '核实两室实测标高差',
          targetType: 'room',
          targetId: swingRoom.id,
          field: 'elevation_mm',
        },
        entity: opEntity,
      });
    }

    // 3. Threshold / transition strip hint when missing
    if (!existingThresholdOpeningIds.has(op.id)) {
      issues.push({
        id: `step01_threshold_${op.id}`,
        ruleCode: 'STEP-01',
        category: 'step',
        severity: 'blue',
        provenanceDriver: elevSources.includes('estimated') ? 'estimated' : 'verified',
        title: `高差交界处建议设置过门石/高低扣条 (${absDelta}mm)`,
        detail: `「${otherRoom.label}」与「${swingRoom.label}」存在 ${absDelta}mm 地面高差，门口收口建议配置带倒角过门石或高低差金属扣条，防止绊脚与湿区溢水。`,
        focusPoint: [Math.round(mid[0]), Math.round(mid[1])],
        entity: opEntity,
      });
    }
  }

  // 4. Fixed cabinet spanning across an elevation step
  ctx.proposal.furniture_blocks.forEach((furn, fIdx) => {
    if (!isFixedCabinetForStep(furn.block_name)) return;
    const corners = getFurnitureObbPoints(furn, -20, -20);
    const hitRooms: ElevationZone[] = [];
    for (const c of corners) {
      const r = findZoneForPoint(c, zones);
      if (r && !hitRooms.some((x) => x.id === r.id)) {
        hitRooms.push(r);
      }
    }
    if (hitRooms.length < 2) return;

    const elevations = hitRooms.map((r) => r.elevation_mm);
    const minElev = Math.min(...elevations);
    const maxElev = Math.max(...elevations);
    const diff = Math.round(maxElev - minElev);
    if (diff <= 10) return;

    const def = getBlockDefinition(furn.block_name);
    const zRange = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
    const sources = hitRooms.map((r) => r.elevation_source);
    const { severity, provenanceDriver } = resolveSeverityByProvenance('red', sources);

    issues.push({
      id: `step01_cab_span_${fIdx}`,
      ruleCode: 'STEP-01',
      category: 'step',
      severity,
      provenanceDriver,
      title: `柜体「${def.label}」跨越地面高差台阶 (${diff}mm)`,
      detail: `固定柜体「${def.label}」同时跨越「${hitRooms.map((r) => `${r.label}(${r.elevation_mm}mm)`).join(' / ')}」，地面高差 ${diff}mm 将导致踢脚线高低不平或柜体悬空变形，须分段定制或先找平地面。`,
      focusPoint: furn.insert_point,
      bounds3dMm: pointsToBounds3D(corners, minElev, zRange.zMax),
      verifyAction: {
        label: '核实跨区实测地面高差',
        targetType: 'room',
        targetId: hitRooms[0].id,
        field: 'elevation_mm',
      },
      entity: { kind: 'furniture', index: fIdx },
    });
  });

  return issues;
}

export const stepElevationRuleDefinition: BimRuleDefinition = {
  id: 'floor_step_elevation',
  ruleCode: 'STEP-01',
  name: '房间台阶高差卡门、扫地机越障与跨阶柜体校验',
  run: runStepElevationRules,
};
