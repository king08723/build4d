import {
  type BaseStructure,
  type DesignProposal,
  type Opening,
  type PavingMaterialKind,
  type PavingPatternKind,
  type PavingPlanData,
  type PavingZone,
  type Point2D,
  type PostRenovationRoom,
  type RoomFunctionKind,
  type ThresholdStone,
  type Wall,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import {
  findPostRoomAtPoint,
  pointInPolygon2D,
  reconstructPostRenovationRooms,
} from './roomTopology';
import { isOpeningDemolished } from './wallGeometry';

function bboxOfPolygon(poly: Point2D[]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

interface RoomFinishSpec {
  material: PavingMaterialKind;
  material_label: string;
  pattern: PavingPatternKind;
  tileW: number;
  tileH: number;
  groutMm: number;
  elevationOffsetMm: number;
}

function getFinishSpecForRoom(fn: RoomFunctionKind): RoomFinishSpec {
  if (fn === 'living' || fn === 'dining' || fn === 'ldk' || fn === 'entry' || fn === 'corridor') {
    return {
      material: 'porcelain_tile',
      material_label: '750×1500 柔光通铺瓷砖',
      pattern: 'straight',
      tileW: 750,
      tileH: 1500,
      groutMm: 2,
      elevationOffsetMm: 0,
    };
  }
  if (fn === 'bedroom' || fn === 'study' || fn === 'storage') {
    return {
      material: 'wood_plank',
      material_label: '1200×190 实木复合地板(工字拼)',
      pattern: 'staggered',
      tileW: 1200,
      tileH: 190,
      groutMm: 0,
      elevationOffsetMm: 0,
    };
  }
  if (fn === 'bathroom') {
    return {
      material: 'anti_slip_tile',
      material_label: '600×600 防滑哑光地砖(降板)',
      pattern: 'straight',
      tileW: 600,
      tileH: 600,
      groutMm: 2,
      elevationOffsetMm: -20,
    };
  }
  // Kitchen / Balcony
  return {
    material: 'anti_slip_tile',
    material_label: '600×600 防滑耐磨砖',
    pattern: 'straight',
    tileW: 600,
    tileH: 600,
    groutMm: 2,
    elevationOffsetMm: fn === 'balcony' ? -15 : 0,
  };
}

/**
 * Evaluates a candidate 2D paving grid phase offset `(ox, oy)` for a room polygon:
 * - Strongly penalizes narrow sliver cuts (< 1/3 tile width/height) along room edges
 * - Weights primary sightline edges (doorway side) 3x so entry views always show full tiles
 * - Minimizes total cut tiles & waste percentage
 */
function optimizeGridPhaseForRoom(
  room: PostRenovationRoom,
  tileW: number,
  tileH: number,
  sightlineAnchor: Point2D
): {
  gridOrigin: Point2D;
  startPoint: Point2D;
  fullCount: number;
  cutCount: number;
  totalOrderCount: number;
  wastePercent: number;
  minSliverRatio: number;
} {
  const bb = bboxOfPolygon(room.polygon);
  const spanX = bb.maxX - bb.minX;
  const spanY = bb.maxY - bb.minY;

  // Determine which side is primary sightline (closest to doorway / anchor)
  const sightLeft = Math.abs(sightlineAnchor[0] - bb.minX) <= Math.abs(sightlineAnchor[0] - bb.maxX);
  const sightTop = Math.abs(sightlineAnchor[1] - bb.minY) <= Math.abs(sightlineAnchor[1] - bb.maxY);

  const stepX = Math.max(40, Math.round(tileW / 12));
  const stepY = Math.max(30, Math.round(tileH / 10));

  let bestScore = Infinity;
  let bestOx = 0;
  let bestOy = 0;
  let bestMinSliver = 0.5;

  const remFrac = (val: number, period: number) => {
    const r = ((val % period) + period) % period;
    return r < 15 ? 1 : r / period;
  };

  for (let ox = 0; ox < tileW; ox += stepX) {
    const leftFrac = remFrac(ox - bb.minX, tileW);
    const rightFrac = remFrac(bb.maxX - ox, tileW);
    const leftSliver = leftFrac < 0.34 ? (0.34 - leftFrac) * (sightLeft ? 6.0 : 2.2) : 0;
    const rightSliver = rightFrac < 0.34 ? (0.34 - rightFrac) * (!sightLeft ? 6.0 : 2.2) : 0;
    // Prefer starting with a full tile (frac near 1.0) on primary sightline edge
    const sightXBonus = sightLeft ? (1 - leftFrac) * 1.1 : (1 - rightFrac) * 1.1;

    for (let oy = 0; oy < tileH; oy += stepY) {
      const topFrac = remFrac(oy - bb.minY, tileH);
      const bottomFrac = remFrac(bb.maxY - oy, tileH);
      const topSliver = topFrac < 0.34 ? (0.34 - topFrac) * (sightTop ? 6.0 : 2.2) : 0;
      const bottomSliver = bottomFrac < 0.34 ? (0.34 - bottomFrac) * (!sightTop ? 6.0 : 2.2) : 0;
      const sightYBonus = sightTop ? (1 - topFrac) * 1.1 : (1 - bottomFrac) * 1.1;

      // Estimate tile columns & rows required
      const cols = Math.ceil((spanX + (1 - leftFrac) * tileW) / tileW);
      const rows = Math.ceil((spanY + (1 - topFrac) * tileH) / tileH);
      const score = leftSliver + rightSliver + topSliver + bottomSliver + sightXBonus + sightYBonus + (cols * rows) * 0.015;

      if (score < bestScore) {
        bestScore = score;
        bestOx = ox;
        bestOy = oy;
        bestMinSliver = Math.min(leftFrac, rightFrac, topFrac, bottomFrac);
      }
    }
  }

  // Count full vs cut tiles intersecting the polygon at the optimal phase
  const startCol = Math.floor((bb.minX - bestOx) / tileW);
  const endCol = Math.ceil((bb.maxX - bestOx) / tileW);
  const startRow = Math.floor((bb.minY - bestOy) / tileH);
  const endRow = Math.ceil((bb.maxY - bestOy) / tileH);

  let fullCount = 0;
  let cutCount = 0;
  let bestStartPt: Point2D = polygonCentroid(room.polygon);
  let bestStartDist = Infinity;

  for (let c = startCol; c < endCol; c++) {
    for (let r = startRow; r < endRow; r++) {
      const x0 = bestOx + c * tileW;
      const y0 = bestOy + r * tileH;
      const x1 = x0 + tileW;
      const y1 = y0 + tileH;
      const corners: Point2D[] = [
        [x0 + 15, y0 + 15],
        [x1 - 15, y0 + 15],
        [x1 - 15, y1 - 15],
        [x0 + 15, y1 - 15],
      ];
      const mid: Point2D = [(x0 + x1) / 2, (y0 + y1) / 2];
      const insideCorners = corners.filter((pt) => pointInPolygon2D(pt, room.polygon)).length;
      const midInside = pointInPolygon2D(mid, room.polygon);

      if (insideCorners === 4) {
        fullCount++;
        // Pick the full-tile grid intersection closest to the primary doorway sightline as construction Start Point
        for (const corner of [
          [x0, y0] as Point2D,
          [x1, y0] as Point2D,
          [x0, y1] as Point2D,
          [x1, y1] as Point2D,
        ]) {
          if (!pointInPolygon2D([corner[0] + (corner[0] === x0 ? 20 : -20), corner[1] + (corner[1] === y0 ? 20 : -20)], room.polygon)) {
            continue;
          }
          const d = Math.hypot(corner[0] - sightlineAnchor[0], corner[1] - sightlineAnchor[1]);
          if (d < bestStartDist) {
            bestStartDist = d;
            bestStartPt = [Math.round(corner[0]), Math.round(corner[1])];
          }
        }
      } else if (insideCorners > 0 || midInside) {
        cutCount++;
      }
    }
  }

  // Approximate realistic order count (every 2 cut pieces roughly consume 1.15 whole tiles + 5% construction reserve)
  const theoreticalNetTiles = (room.area_m2 * 1_000_000) / (tileW * tileH);
  const estimatedUsed = Math.max(Math.ceil(theoreticalNetTiles), fullCount + Math.ceil(cutCount * 0.62));
  const totalOrderCount = Math.max(1, Math.ceil(estimatedUsed * 1.05));
  const wastePercent = Number(
    Math.max(3.5, Math.min(22, ((totalOrderCount - theoreticalNetTiles) / Math.max(1, theoreticalNetTiles)) * 100)).toFixed(1)
  );

  return {
    gridOrigin: [Math.round(bestOx), Math.round(bestOy)],
    startPoint: bestStartPt,
    fullCount,
    cutCount,
    totalOrderCount,
    wastePercent,
    minSliverRatio: Number(bestMinSliver.toFixed(2)),
  };
}

/**
 * Deterministic Floor Paving, Threshold Stone & Starting-Point Optimization Solver (A-08).
 * - Assigns residential floor finishes by post-renovation room function (porcelain tile / wood plank / anti-slip wet tile)
 * - Runs 2D phase optimization per room to avoid narrow sliver cuts along entry/doorway sightlines
 * - Computes red-cross Start Point, estimated tile BOM, waste %, and wet-zone drain slope arrows
 * - Automatically classifies doorways as Threshold Stone (+ water dam), Minimal Metal Strip, or Seamless Continuous Paving
 */
export function generatePavingPlan(
  base: BaseStructure,
  proposal: DesignProposal,
  providedPostRooms?: PostRenovationRoom[]
): PavingPlanData {
  const postRooms = providedPostRooms || reconstructPostRenovationRooms(base, proposal);

  const wallLookup = new Map<string, Wall>();
  for (const w of base.walls) wallLookup.set(w.id, w);
  proposal.new_walls.forEach((nw, idx) => {
    const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
    wallLookup.set(id, {
      id,
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness,
      is_load_bearing: false,
      demolishable: true,
    });
  });

  const activeDoors: Opening[] = [
    ...base.openings.filter((o) => !isOpeningDemolished(o, wallLookup.get(o.wall_id), proposal)),
    ...(proposal.new_openings || []),
  ].filter((o) => o.type === 'door' || o.type === 'entry_door' || o.type === 'sliding_door');

  // Pre-compute doorway midpoints for sightline anchors
  const doorCenters: { op: Opening; wall: Wall; center: Point2D; ux: number; uy: number }[] = [];
  for (const op of activeDoors) {
    const wall = wallLookup.get(op.wall_id);
    if (!wall) continue;
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 100) continue;
    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const midOff = op.offset_from_start + op.width / 2;
    doorCenters.push({
      op,
      wall,
      center: [wall.start[0] + ux * midOff, wall.start[1] + uy * midOff],
      ux,
      uy,
    });
  }

  const drains = (proposal.mep_points || []).filter((p) => p.kind === 'drain_outlet');

  // 1. Compute Paving Zones + Optimal Start Points
  const zones: PavingZone[] = [];
  const roomMaterialMap = new Map<string, RoomFinishSpec>();
  let zoneSeq = 1;

  // Keep a shared grid origin across public continuous-paving porcelain tile rooms (LDK/Living/Dining/Entry/Corridor)
  let sharedPublicOrigin: Point2D | null = null;

  for (const room of postRooms) {
    const spec = getFinishSpecForRoom(room.function_kind);
    roomMaterialMap.set(room.id, spec);

    const centroid = polygonCentroid(room.polygon);
    // Find nearest doorway to use as primary sightline anchor
    let anchor: Point2D = centroid;
    let bestDoorDist = Infinity;
    for (const d of doorCenters) {
      const dist = Math.hypot(d.center[0] - centroid[0], d.center[1] - centroid[1]);
      // Prioritize entry_door for public zone
      const weight = d.op.type === 'entry_door' && spec.material === 'porcelain_tile' ? 0.35 : 1;
      if (dist * weight < bestDoorDist) {
        bestDoorDist = dist * weight;
        anchor = d.center;
      }
    }

    const opt = optimizeGridPhaseForRoom(room, spec.tileW, spec.tileH, anchor);

    let finalOrigin = opt.gridOrigin;
    if (spec.material === 'porcelain_tile') {
      if (!sharedPublicOrigin) {
        sharedPublicOrigin = opt.gridOrigin;
      } else {
        finalOrigin = sharedPublicOrigin;
      }
    }

    // Wet-zone floor slope arrow pointing toward floor drain (if inside room)
    let slopeArrow: { from: Point2D; to: Point2D } | undefined;
    let drainMepId: string | undefined;
    if (room.function_kind === 'bathroom' || room.function_kind === 'balcony') {
      const drainInRoom = drains.find((dr) => pointInPolygon2D(dr.position, room.polygon));
      if (drainInRoom) {
        slopeArrow = { from: centroid, to: drainInRoom.position };
        drainMepId = drainInRoom.id;
      }
    }

    zones.push({
      id: `pv_${String(zoneSeq++).padStart(2, '0')}`,
      room_id: room.id,
      room_label: room.label,
      polygon: room.polygon,
      material: spec.material,
      material_label: spec.material_label,
      pattern: spec.pattern,
      tile_width_mm: spec.tileW,
      tile_height_mm: spec.tileH,
      grout_mm: spec.groutMm,
      grid_origin: finalOrigin,
      start_point: opt.startPoint,
      elevation_offset_mm: Number.isFinite(room.elevation_mm)
        ? room.elevation_mm
        : spec.elevationOffsetMm,
      area_m2: room.area_m2,
      full_tile_count: opt.fullCount,
      cut_tile_count: opt.cutCount,
      total_order_count: opt.totalOrderCount,
      waste_percent: opt.wastePercent,
      min_sliver_ratio: opt.minSliverRatio,
      drain_slope_arrow: slopeArrow,
      drain_mep_id: drainMepId,
      source: 'auto',
    });
  }

  // 2. Threshold Stones & Material Transition Strips at active doorways
  const thresholds: ThresholdStone[] = [];
  let thSeq = 1;

  for (const d of doorCenters) {
    if (d.op.type === 'entry_door') continue;
    const nx = -d.uy;
    const ny = d.ux;
    const probeDist = d.wall.thickness / 2 + 240;
    const sideA: Point2D = [d.center[0] + nx * probeDist, d.center[1] + ny * probeDist];
    const sideB: Point2D = [d.center[0] - nx * probeDist, d.center[1] - ny * probeDist];

    const roomA = findPostRoomAtPoint(sideA, postRooms);
    const roomB = findPostRoomAtPoint(sideB, postRooms);
    if (!roomA || !roomB || roomA.id === roomB.id) continue;

    const specA = roomMaterialMap.get(roomA.id);
    const specB = roomMaterialMap.get(roomB.id);
    if (!specA || !specB) continue;

    const eitherWet = roomA.is_wet_zone || roomB.is_wet_zone;
    const diffMaterial = specA.material !== specB.material;

    let kind: ThresholdStone['kind'] = 'continuous';
    let label = '通铺无压条';
    let depthMm = d.wall.thickness;

    if (eitherWet) {
      kind = 'threshold_stone';
      label = roomA.function_kind === 'bathroom' || roomB.function_kind === 'bathroom'
        ? '过门石+止水坎'
        : '过门石收口';
      depthMm = Math.max(180, d.wall.thickness + 20);
    } else if (diffMaterial) {
      kind = 'metal_strip';
      label = '极简金属压条';
      depthMm = 45;
    }

    const halfW = d.op.width / 2;
    const halfD = depthMm / 2;
    const p1: Point2D = [
      Math.round(d.center[0] - d.ux * halfW - nx * halfD),
      Math.round(d.center[1] - d.uy * halfW - ny * halfD),
    ];
    const p2: Point2D = [
      Math.round(d.center[0] + d.ux * halfW - nx * halfD),
      Math.round(d.center[1] + d.uy * halfW - ny * halfD),
    ];
    const p3: Point2D = [
      Math.round(d.center[0] + d.ux * halfW + nx * halfD),
      Math.round(d.center[1] + d.uy * halfW + ny * halfD),
    ];
    const p4: Point2D = [
      Math.round(d.center[0] - d.ux * halfW + nx * halfD),
      Math.round(d.center[1] - d.uy * halfW + ny * halfD),
    ];

    thresholds.push({
      id: `th_${String(thSeq++).padStart(2, '0')}`,
      opening_id: d.op.id,
      kind,
      polygon: [p1, p2, p3, p4],
      center: [Math.round(d.center[0]), Math.round(d.center[1])],
      width_mm: d.op.width,
      depth_mm: depthMm,
      label,
    });
  }

  const totalTileArea = Number(
    zones
      .filter((z) => z.material !== 'wood_plank')
      .reduce((s, z) => s + z.area_m2, 0)
      .toFixed(1)
  );
  const totalWoodArea = Number(
    zones
      .filter((z) => z.material === 'wood_plank')
      .reduce((s, z) => s + z.area_m2, 0)
      .toFixed(1)
  );
  const avgWaste =
    zones.length > 0
      ? Number((zones.reduce((s, z) => s + z.waste_percent, 0) / zones.length).toFixed(1))
      : 0;

  return {
    zones,
    thresholds,
    total_tile_area_m2: totalTileArea,
    total_wood_area_m2: totalWoodArea,
    avg_waste_percent: avgWaste,
  };
}

/**
 * Recomputes tile counts, waste %, and sliver ratio for a single PavingZone
 * after manual material, tile-size, pattern, or start-point edits.
 */
export function recalculatePavingZoneMetrics(zone: PavingZone): PavingZone {
  const tileW = Math.max(100, zone.tile_width_mm);
  const tileH = Math.max(100, zone.tile_height_mm);
  const bb = bboxOfPolygon(zone.polygon);
  const ox = ((zone.grid_origin[0] % tileW) + tileW) % tileW;
  const oy = ((zone.grid_origin[1] % tileH) + tileH) % tileH;

  const startCol = Math.floor((bb.minX - ox) / tileW);
  const endCol = Math.ceil((bb.maxX - ox) / tileW);
  const startRow = Math.floor((bb.minY - oy) / tileH);
  const endRow = Math.ceil((bb.maxY - oy) / tileH);

  let fullCount = 0;
  let cutCount = 0;

  for (let c = startCol; c < endCol; c++) {
    for (let r = startRow; r < endRow; r++) {
      const x0 = ox + c * tileW;
      const y0 = oy + r * tileH;
      const x1 = x0 + tileW;
      const y1 = y0 + tileH;
      const corners: Point2D[] = [
        [x0 + 15, y0 + 15],
        [x1 - 15, y0 + 15],
        [x1 - 15, y1 - 15],
        [x0 + 15, y1 - 15],
      ];
      const mid: Point2D = [(x0 + x1) / 2, (y0 + y1) / 2];
      const insideCorners = corners.filter((pt) => pointInPolygon2D(pt, zone.polygon)).length;
      const midInside = pointInPolygon2D(mid, zone.polygon);
      if (insideCorners === 4) {
        fullCount++;
      } else if (insideCorners > 0 || midInside) {
        cutCount++;
      }
    }
  }

  const remFrac = (val: number, period: number) => {
    const r = ((val % period) + period) % period;
    return r < 15 ? 1 : r / period;
  };
  const minSliver = Math.min(
    remFrac(ox - bb.minX, tileW),
    remFrac(bb.maxX - ox, tileW),
    remFrac(oy - bb.minY, tileH),
    remFrac(bb.maxY - oy, tileH)
  );

  const theoreticalNetTiles = (zone.area_m2 * 1_000_000) / (tileW * tileH);
  const estimatedUsed = Math.max(Math.ceil(theoreticalNetTiles), fullCount + Math.ceil(cutCount * 0.62));
  const totalOrderCount = Math.max(1, Math.ceil(estimatedUsed * 1.05));
  const wastePercent = Number(
    Math.max(3.5, Math.min(25, ((totalOrderCount - theoreticalNetTiles) / Math.max(1, theoreticalNetTiles)) * 100)).toFixed(1)
  );

  return {
    ...zone,
    tile_width_mm: tileW,
    tile_height_mm: tileH,
    full_tile_count: fullCount,
    cut_tile_count: cutCount,
    total_order_count: totalOrderCount,
    waste_percent: wastePercent,
    min_sliver_ratio: Number(minSliver.toFixed(2)),
  };
}

/**
 * Re-optimizes the grid phase and construction Start Point for a single edited PavingZone.
 */
export function optimizeSinglePavingZone(zone: PavingZone): PavingZone {
  const pseudoRoom: PostRenovationRoom = {
    id: zone.room_id,
    label: zone.room_label,
    function_kind: zone.material === 'wood_plank' ? 'bedroom' : zone.material === 'anti_slip_tile' ? 'bathroom' : 'living',
    polygon: zone.polygon,
    area_m2: zone.area_m2,
    elevation_mm: zone.elevation_offset_mm,
    is_wet_zone: zone.material === 'anti_slip_tile',
    source: 'reconstructed',
  };

  const opt = optimizeGridPhaseForRoom(
    pseudoRoom,
    Math.max(100, zone.tile_width_mm),
    Math.max(100, zone.tile_height_mm),
    zone.start_point
  );
  return {
    ...zone,
    grid_origin: opt.gridOrigin,
    start_point: opt.startPoint,
    full_tile_count: opt.fullCount,
    cut_tile_count: opt.cutCount,
    total_order_count: opt.totalOrderCount,
    waste_percent: opt.wastePercent,
    min_sliver_ratio: opt.minSliverRatio,
  };
}

/**
 * Recomputes top-level PavingPlanData totals after modifying any zone or threshold.
 */
export function summarizePavingPlan(plan: PavingPlanData): PavingPlanData {
  const totalTileArea = Number(
    plan.zones
      .filter((z) => z.material !== 'wood_plank')
      .reduce((s, z) => s + z.area_m2, 0)
      .toFixed(1)
  );
  const totalWoodArea = Number(
    plan.zones
      .filter((z) => z.material === 'wood_plank')
      .reduce((s, z) => s + z.area_m2, 0)
      .toFixed(1)
  );
  const avgWaste =
    plan.zones.length > 0
      ? Number((plan.zones.reduce((s, z) => s + z.waste_percent, 0) / plan.zones.length).toFixed(1))
      : 0;

  return {
    ...plan,
    total_tile_area_m2: totalTileArea,
    total_wood_area_m2: totalWoodArea,
    avg_waste_percent: avgWaste,
  };
}
