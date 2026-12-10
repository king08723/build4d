import {
  type Beam,
  type BimDocument,
  type DesignProposal,
  type FurnitureBlock,
  type Opening,
  type Point2D,
  type SpatialClash3D,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import {
  BATH_COUNTER_TOP_MM,
  VANITY_FAUCET_TOP_MM,
  VANITY_MIRROR_DEFAULT_BOTTOM_MM,
  VANITY_MIRROR_HEIGHT_MM,
  getBlock3DSpec,
} from './bim3dCatalog';
import { pointInPolygon2D } from './roomTopology';

export interface SpatialClashDetectOptions {
  mode: 'base' | 'proposal';
  wardrobeHeightMm?: number;
}

interface ActiveWallRecord {
  id: string;
  start: Point2D;
  end: Point2D;
  thickness: number;
}

interface ActiveOpeningRecord {
  opening: Opening;
  wall: ActiveWallRecord;
  entity: SpatialClash3D['entity'];
}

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

function openingMidpoint(wall: ActiveWallRecord, op: Opening): Point2D {
  const len = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const mid = op.offset_from_start + op.width / 2;
  return [wall.start[0] + ux * mid, wall.start[1] + uy * mid];
}

function projectPointOnSegment(pt: Point2D, a: Point2D, b: Point2D): { along: number; perp: number; len: number } {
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

function beamBounds(beam: Beam, bottomZ: number, topZ: number): [number, number, number, number, number, number] {
  const halfLk = beam.width_lk / 2;
  return [
    Math.min(beam.start[0], beam.end[0]) - halfLk,
    Math.min(beam.start[1], beam.end[1]) - halfLk,
    bottomZ,
    Math.max(beam.start[0], beam.end[0]) + halfLk,
    Math.max(beam.start[1], beam.end[1]) + halfLk,
    topZ,
  ];
}

function collectActiveOpenings(
  doc: BimDocument,
  proposal: DesignProposal | null,
  mode: 'base' | 'proposal'
): ActiveOpeningRecord[] {
  const demolishedIds = new Set(
    mode === 'proposal' ? (proposal?.demolished_walls || []).map((d) => d.wall_id) : []
  );
  const wallMap = new Map<string, ActiveWallRecord>();
  for (const w of doc.base_structure.walls) {
    if (!demolishedIds.has(w.id)) {
      wallMap.set(w.id, { id: w.id, start: w.start, end: w.end, thickness: w.thickness });
    }
  }
  if (mode === 'proposal' && proposal) {
    for (let i = 0; i < proposal.new_walls.length; i++) {
      const nw = proposal.new_walls[i];
      const wid = nw.id || `nw_${String(i + 1).padStart(2, '0')}`;
      wallMap.set(wid, { id: wid, start: nw.start, end: nw.end, thickness: nw.thickness });
    }
  }

  const list: ActiveOpeningRecord[] = [];
  for (const op of doc.base_structure.openings) {
    const wall = wallMap.get(op.wall_id);
    if (wall) list.push({ opening: op, wall, entity: { kind: 'opening', id: op.id } });
  }
  if (mode === 'proposal' && proposal) {
    for (let i = 0; i < proposal.new_openings.length; i++) {
      const op = proposal.new_openings[i];
      const wall = wallMap.get(op.wall_id);
      if (wall) list.push({ opening: op, wall, entity: { kind: 'new_opening', index: i } });
    }
  }
  return list;
}

/**
 * Evaluates 3D vertical spatial clashes across beams, openings, tall cabinets,
 * bathroom vanities/mirrors/faucets, MEP elevations, and ceiling zones.
 */
export function detectSpatialClashes3D(
  doc: BimDocument,
  proposal: DesignProposal | null,
  options: SpatialClashDetectOptions
): SpatialClash3D[] {
  const clashes: SpatialClash3D[] = [];
  const slabHeightMm = doc.meta.slab_height_mm ?? 2850;
  const floorBuildupMm = doc.meta.floor_buildup_mm ?? 50;
  const netHeightMm = Math.max(2200, slabHeightMm - floorBuildupMm);
  const wardrobeHeightMm = options.wardrobeHeightMm ?? 2400;

  const activeOpenings = collectActiveOpenings(doc, proposal, options.mode);

  // 1. Beam headroom & beam-vs-opening top clash
  for (const beam of doc.base_structure.beams) {
    const beamBottom = netHeightMm - beam.height_lg;
    const midX = (beam.start[0] + beam.end[0]) / 2;
    const midY = (beam.start[1] + beam.end[1]) / 2;

    if (beamBottom < 2100) {
      clashes.push({
        id: `clash_beam_low_${beam.id}`,
        kind: 'beam_headroom',
        severity: 'fail',
        title: `梁底净高过低 (${Math.round(beamBottom)}mm)`,
        detail: `结构梁 ${beam.id}（LG=${beam.height_lg}mm）底标高仅 +${Math.round(beamBottom)}mm，低于 2100mm 通行舒适线，存在撞头与门洞受阻风险。`,
        suggestion: '建议检查实测梁高 LG 或结构层高；若无法改动结构，可在梁下做门套压低处理或利用平顶过渡消隐。',
        measuredMm: Math.round(beamBottom),
        requiredMm: 2100,
        focusPointMm: [midX, midY, Math.max(1200, beamBottom)],
        boundsMm: beamBounds(beam, Math.max(0, beamBottom), netHeightMm),
        entity: { kind: 'beam', id: beam.id },
      });
    } else if (beamBottom < 2250) {
      clashes.push({
        id: `clash_beam_warn_${beam.id}`,
        kind: 'beam_headroom',
        severity: 'warn',
        title: `梁底偏低预警 (+${Math.round(beamBottom)}mm)`,
        detail: `结构梁 ${beam.id} 梁底净高 ${Math.round(beamBottom)}mm（低于 2250mm 宽松净空），若叠做吊顶极易显压抑。`,
        suggestion: '建议该区域采用局部包梁或无主灯明装，避免全屋大面积跌级吊顶压低至 2.2m 以下。',
        measuredMm: Math.round(beamBottom),
        requiredMm: 2250,
        focusPointMm: [midX, midY, beamBottom],
        boundsMm: beamBounds(beam, beamBottom, netHeightMm),
        entity: { kind: 'beam', id: beam.id },
      });
    }

    // Check openings sitting directly underneath this beam
    for (const rec of activeOpenings) {
      const opMid = openingMidpoint(rec.wall, rec.opening);
      const proj = projectPointOnSegment(opMid, beam.start, beam.end);
      const alongMargin = rec.opening.width / 2;
      if (proj.along >= -alongMargin && proj.along <= proj.len + alongMargin && proj.perp <= beam.width_lk / 2 + rec.wall.thickness / 2 + 60) {
        const opTop = rec.opening.sill_height_ld + rec.opening.height;
        if (opTop > beamBottom + 10) {
          clashes.push({
            id: `clash_beam_op_${beam.id}_${rec.opening.id}`,
            kind: 'beam_headroom',
            severity: 'fail',
            title: `洞口顶标高撞梁 (${rec.opening.id})`,
            detail: `洞口顶标高 ${Math.round(opTop)}mm 超出上方结构梁底 +${Math.round(beamBottom)}mm，重叠 ${Math.round(opTop - beamBottom)}mm。`,
            suggestion: `将洞口高度 CH/MH 调整至 ≤ ${Math.max(1800, Math.round(beamBottom - rec.opening.sill_height_ld))}mm，或降低门窗上沿。`,
            measuredMm: Math.round(beamBottom),
            requiredMm: Math.round(opTop),
            focusPointMm: [opMid[0], opMid[1], beamBottom],
            boundsMm: [
              opMid[0] - rec.opening.width / 2,
              opMid[1] - 180,
              beamBottom,
              opMid[0] + rec.opening.width / 2,
              opMid[1] + 180,
              opTop,
            ],
            entity: rec.entity,
          });
        }
      }
    }
  }

  if (options.mode === 'base' || !proposal) {
    return clashes.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));
  }

  // 2. Tall cabinet vs Window frame clash
  const windowOpenings = activeOpenings.filter(
    (r) => r.opening.type === 'window' || r.opening.type === 'bay_window'
  );
  for (let fIdx = 0; fIdx < proposal.furniture_blocks.length; fIdx++) {
    const furn = proposal.furniture_blocks[fIdx];
    const def = getBlockDefinition(furn.block_name);
    if (!def.isTallCabinet) continue;
    const spec = getBlock3DSpec(furn.block_name, wardrobeHeightMm, netHeightMm);
    const cabTop = spec.totalHeightMm;
    const corners = getFurnitureObbCorners(furn);

    for (const winRec of windowOpenings) {
      const win = winRec.opening;
      const wall = winRec.wall;
      const winStart = win.offset_from_start;
      const winEnd = win.offset_from_start + win.width;
      const projections = corners.map((pt) => projectPointOnSegment(pt, wall.start, wall.end));
      const minAlong = Math.min(...projections.map((p) => p.along));
      const maxAlong = Math.max(...projections.map((p) => p.along));
      const minPerp = Math.min(...projections.map((p) => p.perp));

      const horizOverlap = segmentOverlap1D(minAlong, maxAlong, winStart, winEnd);
      if (horizOverlap < 100 || minPerp > wall.thickness / 2 + 220) continue;

      const winBottom = win.sill_height_ld;
      const winTop = win.sill_height_ld + win.height;
      const vertOverlap = segmentOverlap1D(0, cabTop, winBottom, winTop);
      if (vertOverlap > 40) {
        const opMid = openingMidpoint(wall, win);
        const overlapBottom = Math.max(0, winBottom);
        const overlapTop = Math.min(cabTop, winTop);
        clashes.push({
          id: `clash_cab_win_${fIdx}_${win.id}`,
          kind: 'cabinet_window',
          severity: 'fail',
          title: `${def.label} 遮挡窗框`,
          detail: `高柜总高 ${Math.round(cabTop)}mm 与窗户（LD=${winBottom}mm，CH=${win.height}mm）在竖向重叠 ${Math.round(vertOverlap)}mm、水平遮挡 ${Math.round(horizOverlap)}mm。`,
          suggestion: '建议缩减通顶柜宽度避让窗洞 ≥ 100mm，或改做窗台以下矮柜（≤ 窗台高 LD）。',
          measuredMm: Math.round(cabTop),
          requiredMm: Math.round(winBottom),
          focusPointMm: [
            (furn.insert_point[0] + opMid[0]) / 2,
            (furn.insert_point[1] + opMid[1]) / 2,
            (overlapBottom + overlapTop) / 2,
          ],
          boundsMm: [
            Math.min(...corners.map((c) => c[0])),
            Math.min(...corners.map((c) => c[1])),
            overlapBottom,
            Math.max(...corners.map((c) => c[0])),
            Math.max(...corners.map((c) => c[1])),
            overlapTop,
          ],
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

    // 3a. Overhead ceiling/beam forcing mirror cabinet down onto faucet
    let lowestOverhead = netHeightMm;
    for (const cz of ceilingZones) {
      if (pointInPolygon2D(furn.insert_point, cz.polygon)) {
        lowestOverhead = Math.min(lowestOverhead, cz.finish_elevation_mm);
      }
    }
    for (const beam of doc.base_structure.beams) {
      const proj = projectPointOnSegment(furn.insert_point, beam.start, beam.end);
      if (proj.along >= -300 && proj.along <= proj.len + 300 && proj.perp <= beam.width_lk / 2 + 350) {
        lowestOverhead = Math.min(lowestOverhead, netHeightMm - beam.height_lg);
      }
    }

    const forcedMirrorBottom = Math.min(
      VANITY_MIRROR_DEFAULT_BOTTOM_MM,
      lowestOverhead - VANITY_MIRROR_HEIGHT_MM - 30
    );
    if (forcedMirrorBottom < VANITY_FAUCET_TOP_MM + 40) {
      clashes.push({
        id: `clash_vanity_head_${fIdx}`,
        kind: 'vanity_mirror_clash',
        severity: forcedMirrorBottom < VANITY_FAUCET_TOP_MM ? 'fail' : 'warn',
        title: '浴室镜柜与水龙头净距不足',
        detail: `上方净高仅 ${Math.round(lowestOverhead)}mm，标准 730mm 镜柜下沿将被迫压低至 +${Math.round(forcedMirrorBottom)}mm，与 +${VANITY_FAUCET_TOP_MM}mm 龙头/高抛嘴发生竖向打架。`,
        suggestion: '建议改选矮款镜柜（550~600mm 高）、壁挂式入墙龙头，或局部抬高铝扣板吊顶标高。',
        measuredMm: Math.round(forcedMirrorBottom),
        requiredMm: VANITY_FAUCET_TOP_MM + 60,
        focusPointMm: [furn.insert_point[0], furn.insert_point[1], VANITY_FAUCET_TOP_MM],
        boundsMm: [
          furn.insert_point[0] - furn.width / 2,
          furn.insert_point[1] - furn.depth / 2,
          BATH_COUNTER_TOP_MM,
          furn.insert_point[0] + furn.width / 2,
          furn.insert_point[1] + furn.depth / 2,
          Math.max(VANITY_FAUCET_TOP_MM + 120, lowestOverhead),
        ],
        entity: { kind: 'furniture', index: fIdx },
      });
    }

    // 3b. Nearby MEP points colliding with basin/faucet/mirror bottom band
    for (let mIdx = 0; mIdx < mepPoints.length; mIdx++) {
      const mp = mepPoints[mIdx];
      const dist = Math.hypot(mp.position[0] - furn.insert_point[0], mp.position[1] - furn.insert_point[1]);
      if (dist > Math.max(furn.width / 2 + 120, 620)) continue;

      if (
        (mp.kind === 'socket_splashproof' || mp.kind === 'socket_5hole' || mp.kind === 'switch_panel') &&
        mp.elevation_mm >= BATH_COUNTER_TOP_MM - 50 &&
        mp.elevation_mm <= VANITY_FAUCET_TOP_MM + 40
      ) {
        clashes.push({
          id: `clash_vanity_mep_faucet_${fIdx}_${mIdx}`,
          kind: 'vanity_mirror_clash',
          severity: 'fail',
          title: `卫浴「${mp.label}」与台盆水龙头标高冲突`,
          detail: `点位 ${mp.id} 标高 H+${mp.elevation_mm}mm 落入台盆及水龙头溅水区（850~1130mm），易与台盆背板、水龙头干涉且存在溅水安全隐患。`,
          suggestion: '建议将该防溅插座调整至镜柜侧面（H+1280~1350mm）或镜柜内藏（H+1500mm），避开龙头正中位置。',
          measuredMm: mp.elevation_mm,
          requiredMm: 1280,
          focusPointMm: [mp.position[0], mp.position[1], mp.elevation_mm],
          boundsMm: [
            mp.position[0] - 120,
            mp.position[1] - 120,
            BATH_COUNTER_TOP_MM,
            mp.position[0] + 120,
            mp.position[1] + 120,
            VANITY_FAUCET_TOP_MM + 80,
          ],
          entity: { kind: 'mep_point', index: mIdx },
        });
      } else if (
        (mp.kind === 'socket_splashproof' || mp.kind === 'socket_5hole') &&
        mp.elevation_mm >= VANITY_MIRROR_DEFAULT_BOTTOM_MM - 20 &&
        mp.elevation_mm <= VANITY_MIRROR_DEFAULT_BOTTOM_MM + 80
      ) {
        clashes.push({
          id: `clash_vanity_mep_mirror_${fIdx}_${mIdx}`,
          kind: 'vanity_mirror_clash',
          severity: 'warn',
          title: `卫浴插座紧贴镜柜下沿 (H+${mp.elevation_mm}mm)`,
          detail: `点位 ${mp.id} 位于标准镜柜底沿（+${VANITY_MIRROR_DEFAULT_BOTTOM_MM}mm）附近，插头插拔极易被镜柜底板卡住。`,
          suggestion: '建议将插座微调至镜柜侧方 H+1320mm，或明确纳入镜柜背板开孔内藏（H+1500mm）。',
          measuredMm: mp.elevation_mm,
          requiredMm: 1320,
          focusPointMm: [mp.position[0], mp.position[1], mp.elevation_mm],
          boundsMm: [
            mp.position[0] - 110,
            mp.position[1] - 110,
            mp.elevation_mm - 80,
            mp.position[0] + 110,
            mp.position[1] + 110,
            mp.elevation_mm + 80,
          ],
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
      const opMid = openingMidpoint(rec.wall, op);

      let lowestCeiling = netHeightMm;
      let ceilingName = '吊顶';
      for (const cz of proposal.ceiling_plan.zones) {
        if (pointInPolygon2D(opMid, cz.polygon)) {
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
        clashes.push({
          id: `clash_op_ceil_${op.id}`,
          kind: 'opening_ceiling_clash',
          severity: 'fail',
          title: `洞口顶标高侵入${ceilingName} (${op.id})`,
          detail: `洞口顶标高 +${Math.round(opTop)}mm 高于该区「${ceilingName}」完成面 +${Math.round(lowestCeiling)}mm（超出 ${Math.round(opTop - lowestCeiling)}mm），内开窗扇或门套会被吊顶卡死。`,
          suggestion: `建议调低洞口高度 CH/MH 至 ≤ ${Math.round(lowestCeiling - op.sill_height_ld - 20)}mm，或将该处吊顶做局部避让反槽。`,
          measuredMm: Math.round(opTop),
          requiredMm: Math.round(lowestCeiling),
          focusPointMm: [opMid[0], opMid[1], lowestCeiling],
          boundsMm: [
            opMid[0] - op.width / 2,
            opMid[1] - 200,
            lowestCeiling,
            opMid[0] + op.width / 2,
            opMid[1] + 200,
            opTop,
          ],
          entity: rec.entity,
        });
      }
    }
  }

  return clashes.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));
}
