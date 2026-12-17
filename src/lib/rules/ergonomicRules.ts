import type { Polygon } from '@flatten-js/core';
import type { FurnitureBlock, Point2D } from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import {
  furnLocalToWorld,
  getFurnitureLocalRectPoints,
  getFurnitureLocalRectPolygon,
  getFurnitureObbPoints,
  getFurnitureObbPolygon,
  getFurnitureZRange,
  getStripPolygon,
  pointsToBounds3D,
  polygonDistance,
  polygonIntersectionArea,
  polygonsOverlap,
  worldToFurnLocal,
  zRangesOverlap,
} from './geometry2d';
import type { BimIssue, BimRuleDefinition, RuleContext } from './types';

export interface ClearanceZoneResult {
  furnitureIndex: number;
  blockName: string;
  blockLabel: string;
  zoneLabel: string;
  frontMm: number;
  sideMm: number;
  frontPoly: Point2D[];
  sidePolys: Point2D[][];
  center: Point2D;
  isConflicting: boolean;
  conflictReason?: string;
  actualClearanceMm?: number;
  requiredClearanceMm?: number;
  dimensionLine?: { p1: Point2D; p2: Point2D; actualMm: number; requiredMm: number };
}

interface ObstacleEntry {
  kind: 'wall' | 'furniture';
  label: string;
  poly: Polygon;
  /** Raw wall geometry for finish-offset expansion per queried room */
  wallStart?: Point2D;
  wallEnd?: Point2D;
  wallThickness?: number;
  furnIndex?: number;
  blockName?: string;
  furniture?: FurnitureBlock;
  zRange: { zMin: number; zMax: number };
}

/**
 * Returns true when `other` is an abutting perpendicular L-shaped kitchen counter wing
 * occupying only the corner return (<= 700mm from either end of `host`), so standard
 * L-shaped kitchens do not falsely trigger 0mm walkway/front-clearance collisions.
 */
function isPerpendicularKitchenCornerWing(host: FurnitureBlock, other?: FurnitureBlock): boolean {
  if (!other) return false;
  if (
    !host.block_name.toUpperCase().includes('KITCHEN_COUNTER') ||
    !other.block_name.toUpperCase().includes('KITCHEN_COUNTER')
  ) {
    return false;
  }
  const diffMod180 = (((host.rotation_deg - other.rotation_deg) % 180) + 180) % 180;
  if (Math.abs(diffMod180 - 90) > 20) return false;

  const hw = host.width / 2;
  const localXs = getFurnitureObbPoints(other).map((pt) => worldToFurnLocal(host, pt)[0]);
  const minLx = Math.min(...localXs);
  const maxLx = Math.max(...localXs);
  const cornerWingLimit = Math.min(720, Math.max(620, other.depth + 80));
  return maxLx <= -hw + cornerWingLimit || minLx >= hw - cornerWingLimit;
}

function buildObstacleEntries(ctx: RuleContext): ObstacleEntry[] {
  const entries: ObstacleEntry[] = [];
  for (const w of ctx.activeWalls) {
    const poly = getStripPolygon(w.start, w.end, w.thickness);
    if (poly) {
      entries.push({
        kind: 'wall',
        label: `墙体 ${w.sourceWallId}`,
        poly,
        wallStart: w.start,
        wallEnd: w.end,
        wallThickness: w.thickness,
        zRange: { zMin: 0, zMax: ctx.netHeightMm },
      });
    }
  }
  ctx.proposal.furniture_blocks.forEach((furn, idx) => {
    const poly = getFurnitureObbPolygon(furn);
    if (poly) {
      entries.push({
        kind: 'furniture',
        label: getBlockDefinition(furn.block_name).label,
        poly,
        furnIndex: idx,
        blockName: furn.block_name,
        furniture: furn,
        zRange: getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm),
      });
    }
  });
  return entries;
}

/**
 * Returns the obstacle polygon accounting for single-side room wall finish build-up
 * (e.g., 35mm kitchen/bath wall tile, 15mm plaster/paint) when checking clearances.
 */
function getEffectiveObstaclePoly(obs: ObstacleEntry, wallFinishMm: number): Polygon {
  if (
    obs.kind === 'wall' &&
    wallFinishMm > 0 &&
    obs.wallStart &&
    obs.wallEnd &&
    typeof obs.wallThickness === 'number'
  ) {
    return (
      getStripPolygon(obs.wallStart, obs.wallEnd, obs.wallThickness + wallFinishMm * 2) ?? obs.poly
    );
  }
  return obs.poly;
}

function resolveItemWallFinishMm(ctx: RuleContext, item: FurnitureBlock): number {
  if (!ctx.applyFinishOffset) return 0;
  const byPoint = ctx.getRoomAtPoint(item.insert_point);
  const offset = byPoint
    ? ctx.getRoomFinishOffset(byPoint.id)
    : ctx.getRoomFinishOffset(item.room_id || item.insert_point);
  return offset.wall_mm;
}

/**
 * Evaluates all furniture/appliance front AND side (`sideMm`) clearance zones using
 * exact OBB polygon intersection (`@flatten-js/core`), supporting arbitrary rotations
 * and room-level wall finish offset deductions (`毛坯净距 - 完成面厚度`).
 */
export function evaluateClearanceZonesObb(ctx: RuleContext): ClearanceZoneResult[] {
  const obstacles = buildObstacleEntries(ctx);
  const results: ClearanceZoneResult[] = [];

  ctx.proposal.furniture_blocks.forEach((item, i) => {
    const def = getBlockDefinition(item.block_name);
    if (!def.clearanceZone) return;

    const { frontMm, sideMm = 0, label: zoneLabel } = def.clearanceZone;
    const wallFinishMm = resolveItemWallFinishMm(ctx, item);
    const halfW = item.width / 2;
    const halfD = item.depth / 2;
    const itemZ = getFurnitureZRange(item, ctx.wardrobeHeightMm, ctx.netHeightMm);
    const itemPoly = getFurnitureObbPolygon(item);

    const frontPolyPts = getFurnitureLocalRectPoints(item, -halfW, halfW, halfD, halfD + frontMm);
    const insetSide = Math.min(70, Math.max(30, halfW * 0.12));
    const frontTestPoly = getFurnitureLocalRectPolygon(
      item,
      -halfW + insetSide,
      halfW - insetSide,
      halfD + 40,
      halfD + frontMm - 20
    );

    const sidePolys: Point2D[][] = [];
    const sideTestPolys: { sideName: string; pts: Point2D[]; poly: Polygon | null }[] = [];
    if (sideMm > 0) {
      const yInset = Math.min(60, halfD * 0.2);
      const leftPts = getFurnitureLocalRectPoints(
        item,
        -halfW - sideMm,
        -halfW,
        -halfD + yInset,
        halfD - yInset
      );
      const rightPts = getFurnitureLocalRectPoints(
        item,
        halfW,
        halfW + sideMm,
        -halfD + yInset,
        halfD - yInset
      );
      sidePolys.push(leftPts, rightPts);
      sideTestPolys.push(
        {
          sideName: '左侧散热/检修净区',
          pts: leftPts,
          poly: getFurnitureLocalRectPolygon(
            item,
            -halfW - sideMm,
            -halfW - 5,
            -halfD + yInset,
            halfD - yInset
          ),
        },
        {
          sideName: '右侧散热/检修净区',
          pts: rightPts,
          poly: getFurnitureLocalRectPolygon(
            item,
            halfW + 5,
            halfW + sideMm,
            -halfD + yInset,
            halfD - yInset
          ),
        }
      );
    }

    const zoneCenter = furnLocalToWorld(item, 0, halfD + frontMm / 2);
    let isConflicting = false;
    let conflictReason: string | undefined;
    let actualClearanceMm: number | undefined;
    let requiredClearanceMm: number | undefined;
    let dimensionLine: ClearanceZoneResult['dimensionLine'];

    // 1. Check front clearance zone against walls (with finish offset) & other furniture
    for (const obs of obstacles) {
      if (obs.furnIndex === i) continue;
      if (isPerpendicularKitchenCornerWing(item, obs.furniture)) continue;
      if (!zRangesOverlap(itemZ, obs.zRange, 20)) continue;
      const obsPoly = getEffectiveObstaclePoly(obs, wallFinishMm);
      if (polygonsOverlap(frontTestPoly, obsPoly, 1200)) {
        isConflicting = true;
        const finishNote =
          obs.kind === 'wall' && wallFinishMm > 0 ? `（含墙面完成面扣减 ${wallFinishMm}mm）` : '';
        conflictReason =
          obs.kind === 'wall'
            ? `前方净区撞墙${finishNote}`
            : `前方净区被「${obs.label}」阻挡`;
        requiredClearanceMm = frontMm;
        const distInfo = polygonDistance(itemPoly, obsPoly);
        if (distInfo) {
          actualClearanceMm = Math.round(distInfo.distance);
          dimensionLine = {
            p1: distInfo.p1,
            p2: distInfo.p2,
            actualMm: actualClearanceMm,
            requiredMm: frontMm,
          };
        }
        break;
      }
    }

    // 2. Check side ventilation/installation clearance (`sideMm`) against walls (with finish offset) & other furniture
    if (!isConflicting && sideTestPolys.length > 0) {
      for (const st of sideTestPolys) {
        if (!st.poly) continue;
        for (const obs of obstacles) {
          if (obs.furnIndex === i) continue;
          if (!zRangesOverlap(itemZ, obs.zRange, 20)) continue;
          const obsPoly = getEffectiveObstaclePoly(obs, wallFinishMm);
          if (polygonsOverlap(st.poly, obsPoly, 250)) {
            isConflicting = true;
            const finishNote =
              obs.kind === 'wall' && wallFinishMm > 0 ? `（已扣墙面完成面 ${wallFinishMm}mm）` : '';
            conflictReason =
              obs.kind === 'wall'
                ? `${st.sideName}(${sideMm}mm)紧贴墙体不足${finishNote}`
                : `${st.sideName}(${sideMm}mm)被「${obs.label}」压占`;
            requiredClearanceMm = sideMm;
            const distInfo = polygonDistance(itemPoly, obsPoly);
            if (distInfo) {
              actualClearanceMm = Math.round(distInfo.distance);
              dimensionLine = {
                p1: distInfo.p1,
                p2: distInfo.p2,
                actualMm: actualClearanceMm,
                requiredMm: sideMm,
              };
            }
            break;
          }
        }
        if (isConflicting) break;
      }
    }

    results.push({
      furnitureIndex: i,
      blockName: item.block_name,
      blockLabel: def.label,
      zoneLabel,
      frontMm,
      sideMm,
      frontPoly: frontPolyPts,
      sidePolys,
      center: zoneCenter,
      isConflicting,
      conflictReason,
      actualClearanceMm,
      requiredClearanceMm,
      dimensionLine,
    });
  });

  return results;
}

/**
 * Computes real minimum clearance probe along one face of a furniture block.
 * Projects a search box of depth `requiredMm` outward from the specified face and finds the
 * nearest obstacle intruding into it, returning exact `dimensionLine` endpoints.
 */
function probeFaceClearance(
  item: FurnitureBlock,
  itemIndex: number,
  itemZ: { zMin: number; zMax: number },
  faceRect: { xMin: number; xMax: number; yMin: number; yMax: number },
  probeRect: { xMin: number; xMax: number; yMin: number; yMax: number },
  requiredMm: number,
  obstacles: ObstacleEntry[],
  wallFinishMm: number,
  ignoreObstacle?: (obs: ObstacleEntry) => boolean
): {
  actualMm: number;
  p1: Point2D;
  p2: Point2D;
  blockerLabel: string;
  appliedWallFinishMm: number;
} | null {
  const probePoly = getFurnitureLocalRectPolygon(
    item,
    probeRect.xMin,
    probeRect.xMax,
    probeRect.yMin,
    probeRect.yMax
  );
  const facePoly = getFurnitureLocalRectPolygon(
    item,
    faceRect.xMin,
    faceRect.xMax,
    faceRect.yMin,
    faceRect.yMax
  );
  if (!probePoly || !facePoly) return null;

  let worst: {
    actualMm: number;
    p1: Point2D;
    p2: Point2D;
    blockerLabel: string;
    appliedWallFinishMm: number;
  } | null = null;

  for (const obs of obstacles) {
    if (obs.furnIndex === itemIndex) continue;
    if (ignoreObstacle?.(obs)) continue;
    if (!zRangesOverlap(itemZ, obs.zRange, 20)) continue;
    const obsPoly = getEffectiveObstaclePoly(obs, wallFinishMm);
    if (!polygonsOverlap(probePoly, obsPoly, 600)) continue;

    const distInfo = polygonDistance(facePoly, obsPoly);
    if (!distInfo) continue;
    const actual = Math.round(distInfo.distance);
    if (actual < requiredMm && (!worst || actual < worst.actualMm)) {
      worst = {
        actualMm: actual,
        p1: distInfo.p1,
        p2: distInfo.p2,
        blockerLabel: obs.label,
        appliedWallFinishMm: obs.kind === 'wall' ? wallFinishMm : 0,
      };
    }
  }

  return worst;
}

/**
 * ERG-04: Real Ergonomic Clearance & OBB Overlap Engine (no hardcoded 920mm!)
 * - Exact 3D-aware furniture-to-furniture OBB overlap
 * - Bedside clearance >= 500mm (with exact `dimensionLine`)
 * - Dining chair pullout clearance >= 750mm (measured from dining table edge)
 * - Main walkway / galley aisle clearance >= 900mm
 */
export function runErgonomicRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];
  const blocks = ctx.proposal.furniture_blocks;
  const obstacles = buildObstacleEntries(ctx);

  // 1. Exact OBB + Z-range furniture-to-furniture collision
  const obbPolys = blocks.map((b) => getFurnitureObbPolygon(b));
  const zRanges = blocks.map((b) => getFurnitureZRange(b, ctx.wardrobeHeightMm, ctx.netHeightMm));

  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      if (!zRangesOverlap(zRanges[i], zRanges[j], 20)) continue;
      const area = polygonIntersectionArea(obbPolys[i], obbPolys[j]);
      if (area <= 2500) continue;

      const defA = getBlockDefinition(blocks[i].block_name);
      const defB = getBlockDefinition(blocks[j].block_name);
      const midPt: Point2D = [
        Math.round((blocks[i].insert_point[0] + blocks[j].insert_point[0]) / 2),
        Math.round((blocks[i].insert_point[1] + blocks[j].insert_point[1]) / 2),
      ];
      issues.push({
        id: `erg04_overlap_${i}_${j}`,
        ruleCode: 'ERG-04',
        category: 'ergonomics',
        severity: 'red',
        provenanceDriver: 'verified',
        title: `家具实测重叠：「${defA.label}」与「${defB.label}」`,
        detail: `两件家具的旋转包围盒（OBB）与竖向包络发生冲突，重叠投影面积约 ${Math.round(area / 100)}cm²，需调整位置或尺寸。`,
        focusPoint: midPt,
        bounds3dMm: pointsToBounds3D(
          [...getFurnitureObbPoints(blocks[i]), ...getFurnitureObbPoints(blocks[j])],
          Math.max(zRanges[i].zMin, zRanges[j].zMin),
          Math.min(zRanges[i].zMax, zRanges[j].zMax)
        ),
        quickFix: {
          label: '自动防碰撞求解',
          actionType: 'solve_layout_collisions',
          payload: { furnitureA: i, furnitureB: j },
        },
        entity: { kind: 'furniture', index: i },
      });
    }
  }

  // 2. Bedside clearance >= 500mm (left/right/foot)
  blocks.forEach((furn, idx) => {
    const upper = furn.block_name.toUpperCase();
    if (!upper.includes('BED')) return;

    const hw = furn.width / 2;
    const hd = furn.depth / 2;
    const itemZ = zRanges[idx];
    const isSingleBed = upper.includes('1200') || furn.width <= 1350;
    const wallFinishMm = resolveItemWallFinishMm(ctx, furn);
    const ignoreNightstand = (obs: ObstacleEntry) =>
      Boolean(obs.blockName && obs.blockName.toUpperCase().includes('NIGHT'));

    const leftHit = probeFaceClearance(
      furn,
      idx,
      itemZ,
      { xMin: -hw, xMax: -hw + 20, yMin: -hd + 200, yMax: hd - 100 },
      { xMin: -hw - 500, xMax: -hw - 10, yMin: -hd + 200, yMax: hd - 100 },
      500,
      obstacles,
      wallFinishMm,
      ignoreNightstand
    );
    const rightHit = probeFaceClearance(
      furn,
      idx,
      itemZ,
      { xMin: hw - 20, xMax: hw, yMin: -hd + 200, yMax: hd - 100 },
      { xMin: hw + 10, xMax: hw + 500, yMin: -hd + 200, yMax: hd - 100 },
      500,
      obstacles,
      wallFinishMm,
      ignoreNightstand
    );
    const footHit = probeFaceClearance(
      furn,
      idx,
      itemZ,
      { xMin: -hw + 120, xMax: hw - 120, yMin: hd - 20, yMax: hd },
      { xMin: -hw + 120, xMax: hw - 120, yMin: hd + 10, yMax: hd + 500 },
      500,
      obstacles,
      wallFinishMm
    );

    const sideViolations: { side: string; hit: NonNullable<typeof leftHit> }[] = [];
    if (isSingleBed) {
      // Single bed may sit flush against one wall; flag only if BOTH sides are blocked < 500mm
      if (leftHit && rightHit) {
        sideViolations.push({ side: '双侧床边', hit: leftHit.actualMm <= rightHit.actualMm ? leftHit : rightHit });
      }
    } else {
      if (leftHit) sideViolations.push({ side: '左侧床边', hit: leftHit });
      if (rightHit) sideViolations.push({ side: '右侧床边', hit: rightHit });
    }
    if (footHit) {
      sideViolations.push({ side: '床尾过道', hit: footHit });
    }

    for (const v of sideViolations) {
      const finishNote =
        v.hit.appliedWallFinishMm > 0
          ? `（已扣减墙面完成面 ${v.hit.appliedWallFinishMm}mm）`
          : '';
      issues.push({
        id: `erg04_bed_${idx}_${v.side}`,
        ruleCode: 'ERG-04',
        category: 'ergonomics',
        severity: v.hit.actualMm < 380 ? 'red' : 'yellow',
        provenanceDriver: 'verified',
        title: `${v.side}通行净距不足 (${v.hit.actualMm}mm < 500mm)`,
        detail: `床体${v.side}至「${v.hit.blockerLabel}」完工最小净距仅 ${v.hit.actualMm}mm${finishNote}（舒适下限 ≥ 500mm），上下床及开衣柜门将明显受限。`,
        focusPoint: [
          Math.round((v.hit.p1[0] + v.hit.p2[0]) / 2),
          Math.round((v.hit.p1[1] + v.hit.p2[1]) / 2),
        ],
        dimensionLine: {
          p1: v.hit.p1,
          p2: v.hit.p2,
          actualMm: v.hit.actualMm,
          requiredMm: 500,
          label: `${v.side} ${v.hit.actualMm}mm`,
        },
        entity: { kind: 'furniture', index: idx },
      });
    }
  });

  // 3. Dining chair pullout clearance >= 750mm from dining table edge
  blocks.forEach((furn, idx) => {
    const upper = furn.block_name.toUpperCase();
    if (!upper.includes('DINING')) return;

    const def = getBlockDefinition(furn.block_name);
    const hw = furn.width / 2;
    const tableHalfD = (furn.depth * 0.64) / 2; // Table top occupies local [-0.32, +0.32]
    const itemZ = zRanges[idx];
    const reqMm = 750;
    const wallFinishMm = resolveItemWallFinishMm(ctx, furn);

    const frontPull = probeFaceClearance(
      furn,
      idx,
      itemZ,
      { xMin: -hw + 120, xMax: hw - 120, yMin: tableHalfD - 20, yMax: tableHalfD },
      { xMin: -hw + 120, xMax: hw - 120, yMin: tableHalfD + 10, yMax: tableHalfD + reqMm },
      reqMm,
      obstacles,
      wallFinishMm
    );
    // Wall-backed banquette seats sit flush against a wall on local -Y, so exempt back pullout check
    const backPull = def.wallBackedSeat
      ? null
      : probeFaceClearance(
          furn,
          idx,
          itemZ,
          { xMin: -hw + 120, xMax: hw - 120, yMin: -tableHalfD, yMax: -tableHalfD + 20 },
          { xMin: -hw + 120, xMax: hw - 120, yMin: -tableHalfD - reqMm, yMax: -tableHalfD - 10 },
          reqMm,
          obstacles,
          wallFinishMm
        );

    const hits = [
      frontPull ? { side: '前侧餐椅拉出', hit: frontPull } : null,
      backPull ? { side: '后侧餐椅拉出', hit: backPull } : null,
    ].filter((x): x is { side: string; hit: NonNullable<typeof frontPull> } => x !== null);

    for (const v of hits) {
      const finishNote =
        v.hit.appliedWallFinishMm > 0
          ? `（已扣减墙面完成面 ${v.hit.appliedWallFinishMm}mm）`
          : '';
      issues.push({
        id: `erg04_dining_${idx}_${v.side}`,
        ruleCode: 'ERG-04',
        category: 'ergonomics',
        severity: v.hit.actualMm < 580 ? 'red' : 'yellow',
        provenanceDriver: 'verified',
        title: `${v.side}净距不足 (${v.hit.actualMm}mm < 750mm)`,
        detail: `餐桌边缘至「${v.hit.blockerLabel}」完工净距仅 ${v.hit.actualMm}mm${finishNote}（餐椅拉开入座建议 ≥ 750mm），就餐拉椅易顶背。`,
        focusPoint: [
          Math.round((v.hit.p1[0] + v.hit.p2[0]) / 2),
          Math.round((v.hit.p1[1] + v.hit.p2[1]) / 2),
        ],
        dimensionLine: {
          p1: v.hit.p1,
          p2: v.hit.p2,
          actualMm: v.hit.actualMm,
          requiredMm: reqMm,
          label: `餐椅净距 ${v.hit.actualMm}mm`,
        },
        entity: { kind: 'furniture', index: idx },
      });
    }
  });

  // 4. Main walkway clearance >= 900mm (in front of sofa/shoe cabinet/island/kitchen counter)
  blocks.forEach((furn, idx) => {
    const upper = furn.block_name.toUpperCase();
    const isMainWalkwayAnchor =
      upper.includes('SHOE') ||
      upper.includes('ISLAND') ||
      upper.includes('KITCHEN_COUNTER') ||
      upper.includes('SOFA');
    if (!isMainWalkwayAnchor) return;

    const hw = furn.width / 2;
    const hd = furn.depth / 2;
    const itemZ = zRanges[idx];
    const reqMm = 900;
    const wallFinishMm = resolveItemWallFinishMm(ctx, furn);

    // For sofa, ignore coffee table directly in front (coffee table sits 400-500mm in front of sofa by design).
    // For L-shaped kitchen counters, ignore the perpendicular abutting return wing at the corner.
    const ignoreWalkwayObstacle = (obs: ObstacleEntry) =>
      (upper.includes('SOFA') && Boolean(obs.blockName && obs.blockName.toUpperCase().includes('COFFEE'))) ||
      isPerpendicularKitchenCornerWing(furn, obs.furniture);

    const hit = probeFaceClearance(
      furn,
      idx,
      itemZ,
      { xMin: -hw + 140, xMax: hw - 140, yMin: hd - 20, yMax: hd },
      { xMin: -hw + 140, xMax: hw - 140, yMin: hd + 10, yMax: hd + reqMm },
      reqMm,
      obstacles,
      wallFinishMm,
      ignoreWalkwayObstacle
    );
    if (!hit) return;

    const def = getBlockDefinition(furn.block_name);
    const finishNote =
      hit.appliedWallFinishMm > 0 ? `（已扣减墙面完成面 ${hit.appliedWallFinishMm}mm）` : '';
    issues.push({
      id: `erg04_walkway_${idx}`,
      ruleCode: 'ERG-04',
      category: 'ergonomics',
      severity: hit.actualMm < 700 ? 'red' : 'yellow',
      provenanceDriver: 'verified',
      title: `主过道净宽不足 (${hit.actualMm}mm < 900mm)`,
      detail: `「${def.label}」前方至「${hit.blockerLabel}」完工通道净宽仅 ${hit.actualMm}mm${finishNote}（住宅主过道规范建议 ≥ 900mm），日常通行或双人错身将拥挤。`,
      focusPoint: [
        Math.round((hit.p1[0] + hit.p2[0]) / 2),
        Math.round((hit.p1[1] + hit.p2[1]) / 2),
      ],
      dimensionLine: {
        p1: hit.p1,
        p2: hit.p2,
        actualMm: hit.actualMm,
        requiredMm: reqMm,
        label: `主过道 ${hit.actualMm}mm`,
      },
      entity: { kind: 'furniture', index: idx },
    });
  });

  return issues;
}

/**
 * CLR-05: Appliance & Cabinet Front + Side (`sideMm`) Clearance Zone Rules (OBB-based)
 */
export function runClearanceZoneRules(ctx: RuleContext): BimIssue[] {
  const evals = evaluateClearanceZonesObb(ctx);
  const issues: BimIssue[] = [];

  for (const ev of evals) {
    if (!ev.isConflicting) continue;
    const furn = ctx.proposal.furniture_blocks[ev.furnitureIndex];
    const zRange = getFurnitureZRange(furn, ctx.wardrobeHeightMm, ctx.netHeightMm);
    const isSideIssue = Boolean(ev.conflictReason?.includes('散热'));

    issues.push({
      id: `clr05_${ev.furnitureIndex}_${isSideIssue ? 'side' : 'front'}`,
      ruleCode: 'CLR-05',
      category: 'clearance',
      severity: isSideIssue ? 'yellow' : 'red',
      provenanceDriver: 'verified',
      title: `「${ev.blockLabel}」${isSideIssue ? '侧方散热/检修净区不足' : '前方开门/操作净区受阻'}`,
      detail: `${ev.blockLabel}：${ev.conflictReason}（要求 ≥ ${ev.requiredClearanceMm ?? ev.frontMm}mm${ev.actualClearanceMm !== undefined ? `，实测 ${ev.actualClearanceMm}mm` : ''}）。`,
      focusPoint: [Math.round(ev.center[0]), Math.round(ev.center[1])],
      dimensionLine: ev.dimensionLine,
      bounds3dMm: pointsToBounds3D(ev.frontPoly, zRange.zMin, zRange.zMax),
      entity: { kind: 'furniture', index: ev.furnitureIndex },
    });
  }

  return issues;
}

/**
 * MOD-06: Standard Residential Furniture Module Validation + Snap QuickFix
 * - Wardrobe depth >= 550mm (snap to 600mm)
 * - Kitchen counter depth >= 600mm (snap to 600mm)
 * - Bed / Vanity / Toilet / Fridge standard module bounds
 */
export function runModuleStandardRules(ctx: RuleContext): BimIssue[] {
  const issues: BimIssue[] = [];

  ctx.proposal.furniture_blocks.forEach((furn, idx) => {
    const def = getBlockDefinition(furn.block_name);
    const upper = furn.block_name.toUpperCase();

    if (upper.includes('WARDROBE') || upper.includes('CLOSET')) {
      if (furn.depth < 550) {
        issues.push({
          id: `mod06_wardrobe_depth_${idx}`,
          ruleCode: 'MOD-06',
          category: 'module',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `衣柜进深不足 550mm (${Math.round(furn.depth)}mm)`,
          detail: `「${def.label}」当前进深仅 ${Math.round(furn.depth)}mm，低于平挂衣架最低净深 550mm（推荐 600mm），冬季大衣将夹门扇。`,
          focusPoint: furn.insert_point,
          quickFix: {
            label: '一键吸附至标准 600mm 进深',
            actionType: 'snap_furniture_size',
            payload: { index: idx, width: Math.max(800, furn.width), depth: 600 },
          },
          entity: { kind: 'furniture', index: idx },
        });
      }
    } else if (upper.includes('KITCHEN_COUNTER')) {
      if (furn.depth < 600) {
        issues.push({
          id: `mod06_kitchen_depth_${idx}`,
          ruleCode: 'MOD-06',
          category: 'module',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `橱柜台面进深不足 600mm (${Math.round(furn.depth)}mm)`,
          detail: `「${def.label}」当前进深 ${Math.round(furn.depth)}mm，小于标准燃气灶具/嵌入式水槽开孔所需 600mm 最小模数。`,
          focusPoint: furn.insert_point,
          quickFix: {
            label: '一键吸附至标准 600mm 台面',
            actionType: 'snap_furniture_size',
            payload: { index: idx, width: furn.width, depth: 600 },
          },
          entity: { kind: 'furniture', index: idx },
        });
      }
    } else if (upper.includes('BED')) {
      if (furn.depth < 1900 || furn.width < 900) {
        issues.push({
          id: `mod06_bed_dim_${idx}`,
          ruleCode: 'MOD-06',
          category: 'module',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `床具尺寸偏离成品标准模数 (${Math.round(furn.width)}×${Math.round(furn.depth)}mm)`,
          detail: `「${def.label}」当前尺寸非标准床垫模数（床长建议 ≥ 2000mm，宽建议 1200/1500/1800mm），可能无法匹配成品床垫。`,
          focusPoint: furn.insert_point,
          quickFix: {
            label: `吸附至标准 ${def.defaultWidth}×${def.defaultDepth}mm`,
            actionType: 'snap_furniture_size',
            payload: { index: idx, width: def.defaultWidth, depth: def.defaultDepth },
          },
          entity: { kind: 'furniture', index: idx },
        });
      }
    } else if (upper.includes('VANITY') || upper.includes('BASIN')) {
      if (furn.depth < 450 || furn.width < 600) {
        issues.push({
          id: `mod06_vanity_dim_${idx}`,
          ruleCode: 'MOD-06',
          category: 'module',
          severity: 'yellow',
          provenanceDriver: 'verified',
          title: `浴室柜尺寸偏离标准模数 (${Math.round(furn.width)}×${Math.round(furn.depth)}mm)`,
          detail: `「${def.label}」建议最小宽 ≥ 600mm、进深 ≥ 450mm（推荐 520mm），过浅易导致台盆溅水。`,
          focusPoint: furn.insert_point,
          quickFix: {
            label: `吸附至标准 ${def.defaultWidth}×${def.defaultDepth}mm`,
            actionType: 'snap_furniture_size',
            payload: { index: idx, width: def.defaultWidth, depth: def.defaultDepth },
          },
          entity: { kind: 'furniture', index: idx },
        });
      }
    } else if (upper.includes('FRIDGE') && furn.depth < 600) {
      issues.push({
        id: `mod06_fridge_depth_${idx}`,
        ruleCode: 'MOD-06',
        category: 'module',
        severity: 'yellow',
        provenanceDriver: 'verified',
        title: `冰箱预留进深不足 (${Math.round(furn.depth)}mm < 600mm)`,
        detail: `「${def.label}」进深仅 ${Math.round(furn.depth)}mm，超薄零嵌冰箱亦需 ≥ 600mm 机身进深。`,
        focusPoint: furn.insert_point,
        quickFix: {
          label: '吸附至标准 650mm 冰箱位',
          actionType: 'snap_furniture_size',
          payload: { index: idx, width: furn.width, depth: 650 },
        },
        entity: { kind: 'furniture', index: idx },
      });
    }
  });

  return issues;
}

export const ergonomicRuleDefinition: BimRuleDefinition = {
  id: 'ergonomic_clearances',
  ruleCode: 'ERG-04',
  name: '真实人体工学净距与家具 OBB 碰撞校验',
  run: runErgonomicRules,
};

export const clearanceZoneRuleDefinition: BimRuleDefinition = {
  id: 'appliance_clearance_zones',
  ruleCode: 'CLR-05',
  name: '电器与柜体前方及侧方散热净区校验',
  run: runClearanceZoneRules,
};

export const moduleStandardRuleDefinition: BimRuleDefinition = {
  id: 'furniture_module_standards',
  ruleCode: 'MOD-06',
  name: '成品家具与定制柜标准模数校验',
  run: runModuleStandardRules,
};
