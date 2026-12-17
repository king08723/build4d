import {
  MEP_POINT_META,
  type BaseStructure,
  type ClusterFocalAxis,
  type DesignProposal,
  type FurnitureBlock,
  type Opening,
  type Point2D,
  type PostRenovationRoom,
  type ProposalMepPoint,
  type ProposalMepPointKind,
  type Wall,
  wallLengthMm,
} from '../shared/bimSchema';
import {
  type ActiveWallSegment,
  collectActiveSolidWalls,
  findPostRoomAtPoint,
  reconstructPostRenovationRooms,
} from './roomTopology';
import { getActiveOpenings, isOpeningDemolished } from './wallGeometry';

function collectActiveOpenings(base: BaseStructure, proposal: DesignProposal): Opening[] {
  return getActiveOpenings(base, proposal).map((item) => item.opening);
}

/**
 * Given a projection distance `s` along a wall of length `len`, shifts `s` out of any
 * door/window opening interval `[offset - pad, offset + width + pad]` to the nearest solid jamb.
 * Returns null if the wall has no solid segment remaining.
 */
function clampDistanceOutsideOpenings(
  s: number,
  len: number,
  wallOpenings: Opening[],
  padMm = 110
): number | null {
  const margin = 80;
  if (len < margin * 2 + 40) return null;

  // Build blocked intervals sorted by start
  const blocked = wallOpenings
    .map((o) => [Math.max(0, o.offset_from_start - padMm), Math.min(len, o.offset_from_start + o.width + padMm)] as [number, number])
    .sort((a, b) => a[0] - b[0]);

  // Build valid solid intervals
  const valid: [number, number][] = [];
  let cursor = margin;
  for (const [bStart, bEnd] of blocked) {
    if (bStart > cursor + 40) {
      valid.push([cursor, bStart]);
    }
    cursor = Math.max(cursor, bEnd);
  }
  if (len - margin > cursor + 40) {
    valid.push([cursor, len - margin]);
  }

  if (valid.length === 0) return null;

  let bestS = valid[0][0];
  let bestDelta = Infinity;
  for (const [vStart, vEnd] of valid) {
    const clamped = Math.max(vStart, Math.min(vEnd, s));
    const d = Math.abs(clamped - s);
    if (d < bestDelta) {
      bestDelta = d;
      bestS = clamped;
    }
  }
  return bestS;
}

export interface WallSnapResult {
  point: Point2D;
  snapped: boolean;
  wallId?: string;
  isLoadBearing?: boolean;
  shiftedForOpening?: boolean;
}

/**
 * Opening-Aware Wall Snapping Engine.
 * Projects a world point onto the nearest face of an active solid wall within `maxDistMm`,
 * strictly avoiding door/window opening cutouts so sockets/switches never float inside glazing or doorways.
 */
export function snapPointToNearestWall(
  pt: Point2D,
  base: BaseStructure,
  proposal: DesignProposal,
  maxDistMm = 280
): WallSnapResult {
  const walls: ActiveWallSegment[] = collectActiveSolidWalls(base, proposal);
  const openings = collectActiveOpenings(base, proposal);
  const openingsByWall = new Map<string, Opening[]>();
  for (const op of openings) {
    const list = openingsByWall.get(op.wall_id) || [];
    list.push(op);
    openingsByWall.set(op.wall_id, list);
  }

  let bestScore = Infinity;
  let bestPt: Point2D = [Math.round(pt[0] / 50) * 50, Math.round(pt[1] / 50) * 50];
  let snapped = false;
  let bestWallId: string | undefined;
  let bestLoadBearing = false;
  let bestShifted = false;

  for (const w of walls) {
    const dx = w.end[0] - w.start[0];
    const dy = w.end[1] - w.start[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 100) continue;
    const len = Math.sqrt(lenSq);
    const rawS = ((pt[0] - w.start[0]) * dx + (pt[1] - w.start[1]) * dy) / len;
    const clampedRawS = Math.max(80, Math.min(len - 80, rawS));
    const sourceOps = openingsByWall.get(w.sourceWallId) || [];
    const wallOps: Opening[] =
      w.spanStartMm > 0
        ? sourceOps
            .map((op) => ({ ...op, offset_from_start: op.offset_from_start - w.spanStartMm }))
            .filter((op) => op.offset_from_start + op.width > 0 && op.offset_from_start < len)
        : sourceOps;
    const safeS = clampDistanceOutsideOpenings(clampedRawS, len, wallOps, 100);
    if (safeS === null) continue;

    const shiftPenalty = Math.abs(safeS - clampedRawS);
    if (shiftPenalty > 900) continue;

    const ux = dx / len;
    const uy = dy / len;
    const projX = w.start[0] + safeS * ux;
    const projY = w.start[1] + safeS * uy;
    const perpDist = Math.abs((pt[0] - w.start[0]) * (-uy) + (pt[1] - w.start[1]) * ux);
    const halfT = w.thickness / 2;
    const distToFace = Math.abs(perpDist - halfT);
    const totalDist = Math.hypot(pt[0] - projX, pt[1] - projY);

    if (perpDist <= maxDistMm + halfT && totalDist <= maxDistMm + halfT + 650) {
      const score = distToFace + shiftPenalty * 0.45;
      if (score < bestScore) {
        bestScore = score;
        const nx = -uy;
        const ny = ux;
        const side = (pt[0] - projX) * nx + (pt[1] - projY) * ny >= 0 ? 1 : -1;
        const faceOffset = halfT + 38;
        bestPt = [
          Math.round((projX + side * nx * faceOffset) / 10) * 10,
          Math.round((projY + side * ny * faceOffset) / 10) * 10,
        ];
        snapped = true;
        bestWallId = w.id;
        bestLoadBearing = w.is_load_bearing;
        bestShifted = shiftPenalty > 25;
      }
    }
  }

  return {
    point: bestPt,
    snapped,
    wallId: bestWallId,
    isLoadBearing: bestLoadBearing,
    shiftedForOpening: bestShifted,
  };
}

/** Transforms a block-local offset (lx, ly) into world coordinates */
function localToWorld(item: FurnitureBlock, lx: number, ly: number): Point2D {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    Math.round((item.insert_point[0] + lx * c - ly * s) / 10) * 10,
    Math.round((item.insert_point[1] + lx * s + ly * c) / 10) * 10,
  ];
}

function pointInsideFurnitureFootprint(
  pt: Point2D,
  item: FurnitureBlock,
  padX = 60,
  padY = padX
): boolean {
  const rad = ((-item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = pt[0] - item.insert_point[0];
  const dy = pt[1] - item.insert_point[1];
  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;
  return (
    Math.abs(lx) <= item.width / 2 + padX &&
    Math.abs(ly) <= item.depth / 2 + padY
  );
}

function isBackPanelSensitiveAppliance(blockName: string): boolean {
  const u = blockName.toUpperCase();
  return (
    u.includes('FRIDGE') ||
    u.includes('TOWER') ||
    u.includes('OVEN') ||
    u.includes('DISHWASHER') ||
    u.includes('DRYER') ||
    u.includes('WASHER') ||
    u.includes('AC_')
  );
}

function isClosedTallCabinet(blockName: string): boolean {
  const u = blockName.toUpperCase();
  return (
    u.includes('WARDROBE') ||
    u.includes('CLOSET') ||
    u.includes('SHOE') ||
    u.includes('BOOK')
  );
}

function isPointBlockedByTallCabinet(
  pt: Point2D,
  elevationMm: number,
  allFurniture: FurnitureBlock[]
): boolean {
  if (elevationMm <= 0) return false;
  for (const furn of allFurniture) {
    if (!isClosedTallCabinet(furn.block_name)) continue;
    const zMax = furn.z_max_mm ?? 2400;
    if (elevationMm >= zMax - 20) continue;
    if (pointInsideFurnitureFootprint(pt, furn, 30, 75)) {
      return true;
    }
  }
  return false;
}

function distPointToSeg(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

function pickSafeAdjacentSidePoint(
  furn: FurnitureBlock,
  furnIdx: number,
  offsetBeyondSideMm: number,
  backInsetMm: number,
  options: {
    preferKitchenCounter?: boolean;
    postRooms: PostRenovationRoom[];
    activeWalls: ActiveWallSegment[];
    allFurniture: FurnitureBlock[];
  }
): { point: Point2D; sign: 1 | -1 } {
  const halfW = furn.width / 2;
  const halfD = furn.depth / 2;
  const hostRoom = findPostRoomAtPoint(furn.insert_point, options.postRooms);

  const scoreCandidate = (sign: 1 | -1): { point: Point2D; score: number } => {
    const cand = localToWorld(furn, sign * (halfW + offsetBeyondSideMm), -halfD + backInsetMm);
    const probeInterior = localToWorld(furn, sign * (halfW + offsetBeyondSideMm), 0);
    let score = 0;

    const candRoom = findPostRoomAtPoint(probeInterior, options.postRooms) || findPostRoomAtPoint(cand, options.postRooms);
    if (candRoom) {
      score += 100;
      if (hostRoom && candRoom.id === hostRoom.id) score += 40;
    } else {
      score -= 120;
    }

    // Avoid landing inside another back-panel-sensitive appliance or tall wardrobe
    for (let j = 0; j < options.allFurniture.length; j++) {
      if (j === furnIdx) continue;
      const other = options.allFurniture[j];
      const otherUpper = other.block_name.toUpperCase();
      if (pointInsideFurnitureFootprint(cand, other, 20)) {
        if (options.preferKitchenCounter && otherUpper.includes('KITCHEN')) {
          score += 75; // Ideal: adjacent kitchen base/sink cabinet
        } else if (
          isBackPanelSensitiveAppliance(other.block_name) ||
          otherUpper.includes('WARDROBE') ||
          otherUpper.includes('SHOE') ||
          otherUpper.includes('BOOK')
        ) {
          score -= 140;
        }
      }
    }

    // Penalize crossing a perpendicular solid wall between appliance center and candidate
    const sideEdge = localToWorld(furn, sign * halfW, 0);
    for (const w of options.activeWalls) {
      const distSide = distPointToSeg(sideEdge, w.start, w.end);
      const distCand = distPointToSeg(probeInterior, w.start, w.end);
      if (distSide < w.thickness / 2 + 60 && distCand < w.thickness / 2 + 80) {
        score -= 90;
      }
    }

    return { point: cand, score };
  };

  const pos = scoreCandidate(1);
  const neg = scoreCandidate(-1);
  return pos.score >= neg.score ? { point: pos.point, sign: 1 } : { point: neg.point, sign: -1 };
}

export interface AutoMepGenerationResult {
  points: ProposalMepPoint[];
  autoCount: number;
  preservedManualCount: number;
  openingAvoidedCount: number;
  shearWallWarningCount: number;
}

function resolveCircuitCode(
  kind: ProposalMepPointKind,
  label: string,
  room: PostRenovationRoom | null
): string {
  if (kind === 'dist_box_strong') return 'MAIN';
  if (kind === 'dist_box_weak' || kind === 'data_network') return 'W1';
  if (kind === 'switch_panel') return 'N1';
  if (kind === 'water_cold_hot' || kind === 'drain_outlet') return 'PL';
  if (label.includes('冰箱')) return 'N4';
  if (label.includes('空调') || label.includes('蒸烤')) return 'N7';
  if (room?.function_kind === 'kitchen' || label.includes('厨') || label.includes('洗碗') || label.includes('烟机')) {
    return 'N5';
  }
  if (room?.function_kind === 'bathroom' || label.includes('台盆') || label.includes('马桶') || label.includes('浴')) {
    return 'N6';
  }
  if (room?.function_kind === 'bedroom' || label.includes('床头')) return 'N3';
  return 'N2';
}

/**
 * Upgraded Deterministic Residential MEP Point Auto-Layout Engine (GB 50096 / JGJ 242).
 * - Opening-aware wall snapping (avoids windows & door frames)
 * - Shear-wall horizontal slotting warning
 * - Wet-zone Zone 0/1 electrical exclusion (shower cabins)
 * - Automatic Entry PZ30 Strong & Weak Distribution Boxes + Circuit Code assignment
 * - Sewage stack distance feasibility warning for toilets
 */
export function generateMepPointsForProposal(
  base: BaseStructure,
  proposal: DesignProposal,
  options: {
    preserveManual?: boolean;
    postRooms?: PostRenovationRoom[];
    focalAxes?: ClusterFocalAxis[];
  } = { preserveManual: true }
): AutoMepGenerationResult {
  const preserveManual = options.preserveManual !== false;
  const postRooms = options.postRooms || reconstructPostRenovationRooms(base, proposal);
  const focalAxes = options.focalAxes ?? proposal.focal_axes ?? [];
  const existingManual = preserveManual
    ? (proposal.mep_points || []).filter((p) => p.source === 'manual')
    : [];

  const showerBlocks = proposal.furniture_blocks.filter((f) =>
    f.block_name.toUpperCase().includes('SHOWER')
  );
  const sewageStacks = base.mep_nodes.filter((n) => n.type === 'sewage_stack');
  const activeWalls = collectActiveSolidWalls(base, proposal);

  const generated: ProposalMepPoint[] = [];
  let elecSeq = 1;
  let plumbSeq = 1;
  let openingAvoidedCount = 0;
  let shearWallWarningCount = 0;

  let currentHostFurnitureIndex: number | undefined = undefined;

  const pushPoint = (
    kind: ProposalMepPointKind,
    rawPt: Point2D,
    label: string,
    elevationMm?: number,
    circuitNote?: string,
    hostBlockName?: string,
    snapToWall = true,
    extraWarning?: string,
    avoidHostBackPanel?: FurnitureBlock
  ) => {
    const meta = MEP_POINT_META[kind];
    let effectiveKind: ProposalMepPointKind = kind;
    const effectiveElev = elevationMm ?? meta.defaultElevationMm;
    let finalPt = rawPt;
    let isLoadBearing = false;

    if (snapToWall) {
      const snap = snapPointToNearestWall(rawPt, base, proposal, 460);
      // Guard: if wall snapping shifted the point back into the host appliance's own back-panel dead zone
      // (matching MEP-04's padX=25, padY=65 with safety margin), keep rawPt.
      const bouncedIntoHost =
        Boolean(avoidHostBackPanel) &&
        pointInsideFurnitureFootprint(snap.point, avoidHostBackPanel!, 35, 75);
      const bouncedIntoOtherAppliance =
        Boolean(avoidHostBackPanel) &&
        proposal.furniture_blocks.some(
          (other) =>
            other !== avoidHostBackPanel &&
            isBackPanelSensitiveAppliance(other.block_name) &&
            pointInsideFurnitureFootprint(snap.point, other, 30, 70)
        );
      const bouncedIntoTallCabinet =
        meta.system === 'electrical' &&
        effectiveKind !== 'dist_box_strong' &&
        effectiveKind !== 'dist_box_weak' &&
        !label.includes('柜内') &&
        isPointBlockedByTallCabinet(snap.point, effectiveElev, proposal.furniture_blocks);

      if (bouncedIntoHost || bouncedIntoOtherAppliance || bouncedIntoTallCabinet) {
        finalPt = rawPt;
        isLoadBearing = false;
      } else {
        finalPt = snap.point;
        isLoadBearing = Boolean(snap.isLoadBearing);
        if (snap.shiftedForOpening) openingAvoidedCount++;
      }
    }

    // MEP-04 Tall-Cabinet Projection Avoidance: never emit an auto electrical socket/switch
    // trapped behind a closed tall wardrobe / shoe cabinet / bookshelf (0 red cards).
    if (
      meta.system === 'electrical' &&
      effectiveKind !== 'dist_box_strong' &&
      effectiveKind !== 'dist_box_weak' &&
      !label.includes('柜内') &&
      isPointBlockedByTallCabinet(finalPt, effectiveElev, proposal.furniture_blocks)
    ) {
      // Try modest lateral shift candidates to clear the cabinet projection
      const shiftCandidates: Point2D[] = [
        [finalPt[0] + 220, finalPt[1]],
        [finalPt[0] - 220, finalPt[1]],
        [finalPt[0], finalPt[1] + 220],
        [finalPt[0], finalPt[1] - 220],
      ];
      let cleared: Point2D | null = null;
      for (const cand of shiftCandidates) {
        const snappedCand = snapToWall ? snapPointToNearestWall(cand, base, proposal, 360).point : cand;
        if (
          findPostRoomAtPoint(snappedCand, postRooms) &&
          !isPointBlockedByTallCabinet(snappedCand, effectiveElev, proposal.furniture_blocks) &&
          !proposal.furniture_blocks.some(
            (other) =>
              isBackPanelSensitiveAppliance(other.block_name) &&
              pointInsideFurnitureFootprint(snappedCand, other, 30, 70)
          )
        ) {
          cleared = snappedCand;
          break;
        }
      }
      if (cleared) {
        finalPt = cleared;
      } else {
        return;
      }
    }

    // GB 50096 Zone 0/1 wet-safety exclusion: no electrical sockets inside shower enclosure
    if (
      meta.system === 'electrical' &&
      effectiveKind !== 'switch_panel' &&
      showerBlocks.some((sb) => pointInsideFurnitureFootprint(finalPt, sb, 80))
    ) {
      return;
    }

    // MEP-04 Shower splash safety: auto-upgrade standard 5-hole sockets within 620mm of shower to IP44 splashproof
    if (
      effectiveKind === 'socket_5hole' &&
      showerBlocks.some((sb) => pointInsideFurnitureFootprint(finalPt, sb, 640))
    ) {
      effectiveKind = 'socket_splashproof';
    }

    // De-duplicate same-kind points within 220mm
    const allExisting = [...existingManual, ...generated];
    const tooClose = allExisting.some(
      (p) =>
        p.kind === effectiveKind &&
        Math.hypot(p.position[0] - finalPt[0], p.position[1] - finalPt[1]) < 220
    );
    if (tooClose) return;

    const room = findPostRoomAtPoint(finalPt, postRooms);
    const circuitCode = resolveCircuitCode(effectiveKind, label, room);

    const warnings: string[] = [];
    if (extraWarning) warnings.push(extraWarning);
    if (isLoadBearing && meta.system === 'electrical') {
      warnings.push('承重剪力墙：严禁横向长槽(>300mm)，建议浅槽黄腊管');
      shearWallWarningCount++;
    }

    const id =
      meta.system === 'electrical'
        ? `el_${String(elecSeq++).padStart(2, '0')}`
        : `pl_${String(plumbSeq++).padStart(2, '0')}`;

    generated.push({
      id,
      system: meta.system,
      kind: effectiveKind,
      position: [Math.round(finalPt[0] / 10) * 10, Math.round(finalPt[1] / 10) * 10],
      elevation_mm: effectiveElev,
      label,
      circuit_code: circuitCode,
      circuit_note: circuitNote ?? meta.defaultNote,
      host_block_name: hostBlockName,
      host_furniture_index: hostBlockName ? currentHostFurnitureIndex : undefined,
      host_wall_load_bearing: isLoadBearing,
      safety_warning: warnings.length > 0 ? warnings.join('；') : undefined,
      source: 'auto',
    });
  };

  // 1. Furniture & Appliance driven MEP points
  for (let furnIdx = 0; furnIdx < proposal.furniture_blocks.length; furnIdx++) {
    const furn = proposal.furniture_blocks[furnIdx];
    currentHostFurnitureIndex = furnIdx;
    const upper = furn.block_name.toUpperCase();
    const halfW = furn.width / 2;
    const halfD = furn.depth / 2;

    if (upper.includes('BED_18') || upper.includes('BED_15') || upper.includes('TATAMI_BED')) {
      // Semantic V2 linkage: align bedside 2-way switches & sockets strictly to surviving nightstands
      // when a `bed_headboard` ClusterFocalAxis is provided (prevents blind dual-side sockets on single-side-hug beds)
      const bedAxis = focalAxes.find(
        (ax) => ax.kind === 'bed_headboard' && ax.anchor_furniture_indices.includes(furnIdx)
      );
      if (bedAxis && Array.isArray(bedAxis.surviving_nightstand_indices)) {
        if (bedAxis.surviving_nightstand_indices.length > 0) {
          bedAxis.surviving_nightstand_indices.forEach((nsIdx, idx) => {
            const ns = proposal.furniture_blocks[nsIdx];
            if (!ns) return;
            pushPoint(
              'socket_5hole',
              localToWorld(ns, 0, -ns.depth / 2 + 20),
              '床头五孔+双控',
              680,
              idx === 0
                ? 'N3 卧室普插 + 照明双控位（对齐存活床头柜）'
                : 'N3 卧室普插 + USB/双控位（对齐存活床头柜）',
              furn.block_name
            );
          });
        } else {
          // Single-side bed hug without nightstands: emit only on unobstructed side(s) inside room
          const bedRoom = findPostRoomAtPoint(furn.insert_point, postRooms);
          for (const sign of [-1, 1] as const) {
            const cand = localToWorld(furn, sign * (halfW + 220), -halfD + 40);
            const probe = localToWorld(furn, sign * (halfW + 220), -halfD + 160);
            const candRoom = findPostRoomAtPoint(probe, postRooms) || findPostRoomAtPoint(cand, postRooms);
            const inSameRoom = !bedRoom || (candRoom && candRoom.id === bedRoom.id);
            if (inSameRoom && !isPointBlockedByTallCabinet(cand, 680, proposal.furniture_blocks)) {
              pushPoint(
                'socket_5hole',
                cand,
                '床头五孔+双控',
                680,
                'N3 单侧开放床头普插 + 照明双控位',
                furn.block_name
              );
            }
          }
        }
      } else {
        // Legacy / fallback: both bedside positions along headboard (-Y back edge)
        pushPoint(
          'socket_5hole',
          localToWorld(furn, -halfW - 220, -halfD + 40),
          '床头五孔+双控',
          680,
          'N3 卧室普插 + 照明双控位',
          furn.block_name
        );
        pushPoint(
          'socket_5hole',
          localToWorld(furn, halfW + 220, -halfD + 40),
          '床头五孔+双控',
          680,
          'N3 卧室普插 + USB/双控位',
          furn.block_name
        );
      }
    } else if (upper.includes('BED')) {
      const bedAxis = focalAxes.find(
        (ax) => ax.kind === 'bed_headboard' && ax.anchor_furniture_indices.includes(furnIdx)
      );
      if (bedAxis && bedAxis.surviving_nightstand_indices && bedAxis.surviving_nightstand_indices.length > 0) {
        for (const nsIdx of bedAxis.surviving_nightstand_indices) {
          const ns = proposal.furniture_blocks[nsIdx];
          if (!ns) continue;
          pushPoint(
            'socket_5hole',
            localToWorld(ns, 0, -ns.depth / 2 + 20),
            '床头五孔+双控',
            680,
            '单人床头插座 + 双控开关（对齐存活床头柜）',
            furn.block_name
          );
        }
      } else {
        pushPoint(
          'socket_5hole',
          localToWorld(furn, halfW + 180, -halfD + 40),
          '床头五孔+双控',
          680,
          '单人床头插座 + 双控开关',
          furn.block_name
        );
      }
    } else if (upper.includes('TV')) {
      pushPoint(
        'socket_5hole',
        localToWorld(furn, -240, -halfD),
        '电视强电组',
        450,
        '两组五孔 + 预埋DN50穿线管至H+1100',
        furn.block_name
      );
      pushPoint(
        'data_network',
        localToWorld(furn, 240, -halfD),
        '电视弱电网口',
        450,
        '超六类千兆/光纤预埋',
        furn.block_name
      );
    } else if (upper.includes('SOFA')) {
      pushPoint(
        'socket_5hole',
        localToWorld(furn, -halfW - 160, -halfD + 80),
        '沙发侧五孔',
        300,
        '落地灯/扫地机/充电位',
        furn.block_name
      );
      pushPoint(
        'socket_5hole',
        localToWorld(furn, halfW + 160, -halfD + 80),
        '沙发侧五孔',
        300,
        '电动沙发/边几充电位',
        furn.block_name
      );
    } else if (upper.includes('DESK')) {
      pushPoint('socket_5hole', localToWorld(furn, -220, -halfD), '书桌五孔', 300, '电脑主机/升降桌位', furn.block_name);
      pushPoint('data_network', localToWorld(furn, 220, -halfD), '书桌网口', 300, '超六类千兆网口', furn.block_name);
    } else if (upper.includes('SIDEBOARD')) {
      pushPoint(
        'socket_5hole',
        localToWorld(furn, 0, -halfD),
        '餐边轨道插',
        1100,
        '直饮机/咖啡机带独立开关',
        furn.block_name
      );
    } else if (upper.includes('ISLAND')) {
      pushPoint('socket_5hole', localToWorld(furn, 350, 0), '中岛轨道插', 900, '中岛台面小家电', furn.block_name, false);
      pushPoint('water_cold_hot', localToWorld(furn, -halfW * 0.55, 0), '中岛冷热', 500, '水吧台冷热水', furn.block_name, false);
      pushPoint('drain_outlet', localToWorld(furn, -halfW * 0.55, 160), '中岛排水', 0, 'DN50 地面预埋排水', furn.block_name, false);
    } else if (upper.includes('FRIDGE')) {
      const side = pickSafeAdjacentSidePoint(furn, furnIdx, 160, 20, {
        preferKitchenCounter: true,
        postRooms,
        activeWalls,
        allFurniture: proposal.furniture_blocks,
      });
      pushPoint(
        'socket_high_power',
        side.point,
        '冰箱专用',
        500,
        'N4 独立 4mm² 不断电回路（邻柜/侧方预留，避开冰箱背板）',
        furn.block_name,
        true,
        undefined,
        furn
      );
    } else if (upper.includes('TOWER') || upper.includes('OVEN')) {
      const side = pickSafeAdjacentSidePoint(furn, furnIdx, 160, 20, {
        preferKitchenCounter: true,
        postRooms,
        activeWalls,
        allFurniture: proposal.furniture_blocks,
      });
      pushPoint(
        'socket_high_power',
        side.point,
        '蒸烤箱16A',
        500,
        'N7 16A 独立 4mm² 回路（邻柜/侧方预留，避开嵌入式背板）',
        furn.block_name,
        true,
        undefined,
        furn
      );
    } else if (upper.includes('DISHWASHER')) {
      const side = pickSafeAdjacentSidePoint(furn, furnIdx, 160, 20, {
        preferKitchenCounter: true,
        postRooms,
        activeWalls,
        allFurniture: proposal.furniture_blocks,
      });
      const sign = side.sign;
      pushPoint(
        'socket_splashproof',
        side.point,
        '洗碗机插',
        500,
        '水槽邻柜 16A 防溅（严禁装在洗碗机正后方）',
        furn.block_name,
        true,
        undefined,
        furn
      );
      pushPoint(
        'water_cold_hot',
        localToWorld(furn, sign * (halfW + 280), -halfD + 20),
        '洗碗机进水',
        500,
        '冷水角阀（水槽邻柜内预留）',
        furn.block_name,
        true,
        undefined,
        furn
      );
      pushPoint(
        'drain_outlet',
        localToWorld(furn, sign * (halfW + 220), -halfD + 140),
        '洗碗机排水',
        0,
        '接水槽邻柜主下水三通',
        furn.block_name,
        false,
        undefined,
        furn
      );
    } else if (upper.includes('KITCHEN_COUNTER_2400') || upper.includes('KITCHEN')) {
      // Avoid stove & sink center: place counter sockets at safe preparation zone
      pushPoint(
        'socket_splashproof',
        localToWorld(furn, -halfW * 0.12, -halfD),
        '厨台防溅插',
        1150,
        'N5 台面小家电带开关（避开灶具水槽）',
        furn.block_name
      );
      pushPoint('socket_5hole', localToWorld(furn, halfW * 0.55, -halfD), '油烟机插', 2150, '烟机吊柜内高置五孔', furn.block_name);
      if (upper.includes('2400')) {
        pushPoint('water_cold_hot', localToWorld(furn, -halfW * 0.6, -halfD), '水槽冷热', 500, '左热右冷+净水三通', furn.block_name);
        pushPoint('drain_outlet', localToWorld(furn, -halfW * 0.6, -halfD + 160), '水槽排水', 0, 'DN50 橱柜下水', furn.block_name, false);
      }
    } else if (upper.includes('VANITY') || upper.includes('BASIN')) {
      pushPoint(
        'socket_splashproof',
        localToWorld(furn, halfW * 0.55, -halfD),
        '台盆防溅插',
        1250,
        'N6 吹风机/电动牙刷 IP44 防溅盒',
        furn.block_name
      );
      pushPoint('water_cold_hot', localToWorld(furn, 0, -halfD), '台盆冷热', 500, '左热右冷间距 150mm', furn.block_name);
      pushPoint('drain_outlet', localToWorld(furn, 0, -halfD + 140), '台盆排水', 0, '建议墙排下水 H+420', furn.block_name, false);
    } else if (upper.includes('TOILET') || upper.includes('WC')) {
      let drainWarn: string | undefined;
      if (sewageStacks.length > 0) {
        const minDist = Math.min(
          ...sewageStacks.map((s) => Math.hypot(s.center[0] - furn.insert_point[0], s.center[1] - furn.insert_point[1]))
        );
        if (minDist > 1500) {
          drainWarn = `距排污立管 ${Math.round(minDist)}mm(>1500mm)，建议壁挂假墙或同层降板排水`;
        }
      }
      pushPoint(
        'socket_splashproof',
        localToWorld(furn, halfW + 130, -halfD + 60),
        '智能马桶插',
        400,
        'N6 马桶右侧 IP44 防溅盒',
        furn.block_name
      );
      pushPoint(
        'water_cold_hot',
        localToWorld(furn, -halfW - 110, -halfD + 60),
        '马桶冷水角阀',
        250,
        '冷水进水口（左/下侧）',
        furn.block_name,
        true,
        drainWarn
      );
    } else if (upper.includes('SHOWER')) {
      pushPoint('water_cold_hot', localToWorld(furn, 0, -halfD), '花洒冷热', 1100, '左热右冷中心距 150mm', furn.block_name);
      pushPoint('drain_outlet', localToWorld(furn, halfW * 0.55, halfD * 0.55), '淋浴地漏', 0, '深水封长条防臭地漏（最低点）', furn.block_name, false);
    } else if (upper.includes('WASHER') || upper.includes('DRYER')) {
      if (upper.includes('DRYER')) {
        const side = pickSafeAdjacentSidePoint(furn, furnIdx, 160, 20, {
          postRooms,
          activeWalls,
          allFurniture: proposal.furniture_blocks,
        });
        pushPoint(
          'socket_splashproof',
          side.point,
          '洗烘双位插',
          1200,
          'IP44 防溅盒五孔（洗烘套装侧方预留，避开机身背板）',
          furn.block_name,
          true,
          undefined,
          furn
        );
        pushPoint(
          'water_cold_hot',
          localToWorld(furn, side.sign * (halfW + 280), -halfD + 20),
          '洗衣进水',
          1100,
          '洗衣机专用止水龙头（侧方检修区）',
          furn.block_name,
          true,
          undefined,
          furn
        );
      } else {
        pushPoint('socket_splashproof', localToWorld(furn, -140, -halfD), '洗烘双位插', 1200, 'IP44 防溅盒五孔', furn.block_name);
        pushPoint('water_cold_hot', localToWorld(furn, 140, -halfD), '洗衣进水', 1100, '洗衣机专用止水龙头', furn.block_name);
      }
      pushPoint('drain_outlet', localToWorld(furn, 0, -halfD + 140), '洗衣地漏', 0, '洗衣机专用防溢地漏', furn.block_name, false);
    } else if (upper.includes('AC_') || furn.ac_type === 'wall_split') {
      const side = pickSafeAdjacentSidePoint(furn, furnIdx, 160, 20, {
        postRooms,
        activeWalls,
        allFurniture: proposal.furniture_blocks,
      });
      pushPoint(
        'socket_high_power',
        side.point,
        '空调16A',
        2200,
        'N7 16A 独立 4mm² 回路（挂机机身侧方 H+2200mm，避开背板）',
        furn.block_name,
        true,
        undefined,
        furn
      );
    }
  }
  currentHostFurnitureIndex = undefined;

  // 2. Door-adjacent lighting switches + Entry PZ30 Strong & Weak Distribution Boxes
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

  const allDoors = [
    ...base.openings.filter((o) => !isOpeningDemolished(o, wallLookup.get(o.wall_id), proposal)),
    ...(proposal.new_openings || []),
  ].filter((o) => o.type === 'door' || o.type === 'entry_door');

  let placedDistBoxes = false;

  for (const door of allDoors) {
    const host = wallLookup.get(door.wall_id);
    if (!host) continue;
    const len = wallLengthMm(host.start, host.end);
    if (len < 300) continue;
    const ux = (host.end[0] - host.start[0]) / len;
    const uy = (host.end[1] - host.start[1]) / len;
    // Place lighting switch 180mm past the latch side of the door jamb
    const hingeRight = door.swing_dir === 'right_in' || door.swing_dir === 'right_out';
    const switchOffset = hingeRight
      ? Math.max(120, door.offset_from_start - 180)
      : Math.min(len - 120, door.offset_from_start + door.width + 180);
    const nx = -uy;
    const ny = ux;
    const inward = door.swing_dir === 'left_out' || door.swing_dir === 'right_out' ? -1 : 1;
    const rawSwitchPt: Point2D = [
      host.start[0] + ux * switchOffset + inward * nx * (host.thickness / 2 + 45),
      host.start[1] + uy * switchOffset + inward * ny * (host.thickness / 2 + 45),
    ];
    pushPoint(
      'switch_panel',
      rawSwitchPt,
      door.type === 'entry_door' ? '入户总控开关' : '照明开关',
      1300,
      door.type === 'entry_door' ? 'N1 一键总控 + 玄关/客厅双控' : 'N1 门边单/双控照明开关',
      door.id,
      true
    );

    // Place Strong (PZ30) & Weak distribution boxes near entry door, avoiding entryway tall/shoe cabinets
    if (door.type === 'entry_door' && !placedDistBoxes) {
      const isBlockedByCabinet = (pt: Point2D): boolean => {
        const snappedPt = snapPointToNearestWall(pt, base, proposal, 460).point;
        return proposal.furniture_blocks.some((f) => {
          const u = f.block_name.toUpperCase();
          const isBlockingCab =
            u.includes('SHOE') ||
            u.includes('WARDROBE') ||
            u.includes('CLOSET') ||
            u.includes('BOOK') ||
            u.includes('FRIDGE') ||
            u.includes('TOWER');
          return (
            isBlockingCab &&
            (pointInsideFurnitureFootprint(pt, f, 100, 100) ||
              pointInsideFurnitureFootprint(snappedPt, f, 100, 100))
          );
        });
      };

      const makeWallPt = (offsetAlong: number): Point2D => [
        host.start[0] + ux * Math.max(160, Math.min(len - 160, offsetAlong)) + inward * nx * (host.thickness / 2 + 45),
        host.start[1] + uy * Math.max(160, Math.min(len - 160, offsetAlong)) + inward * ny * (host.thickness / 2 + 45),
      ];

      const latchBase = hingeRight ? door.offset_from_start - 480 : door.offset_from_start + door.width + 480;
      const hingeBase = hingeRight ? door.offset_from_start + door.width + 320 : door.offset_from_start - 320;

      const strongCandidates: Point2D[] = [
        makeWallPt(latchBase),
        makeWallPt(hingeRight ? door.offset_from_start - 260 : door.offset_from_start + door.width + 260),
        makeWallPt(hingeBase),
      ];
      const strongPt = strongCandidates.find((pt) => !isBlockedByCabinet(pt)) ?? strongCandidates[0];

      // Prefer opposite jamb if unobstructed; otherwise stack weak box (H+450) directly below strong box (H+1600)
      const weakCandidates: Point2D[] = [
        makeWallPt(hingeBase),
        makeWallPt(hingeRight ? door.offset_from_start + door.width + 180 : door.offset_from_start - 180),
        strongPt,
      ];
      const weakPt = weakCandidates.find((pt) => !isBlockedByCabinet(pt)) ?? strongPt;

      pushPoint('dist_box_strong', strongPt, '强电总箱 PZ30', 1600, '18回路空开+漏保总箱', door.id, true);
      pushPoint('dist_box_weak', weakPt, '弱电信息箱', 450, '光纤入户+千兆路由预埋', door.id, true);
      placedDistBoxes = true;
    }
  }

  // 3. Electric curtain motor outlet near wide exterior windows (>= 1800mm)
  const activeWindows = base.openings.filter(
    (o) =>
      !isOpeningDemolished(o, wallLookup.get(o.wall_id), proposal) &&
      (o.type === 'window' || o.type === 'bay_window' || o.type === 'french_window') &&
      o.width >= 1800
  );
  for (const win of activeWindows) {
    const host = wallLookup.get(win.wall_id);
    if (!host) continue;
    const len = wallLengthMm(host.start, host.end);
    if (len < 400) continue;
    const ux = (host.end[0] - host.start[0]) / len;
    const uy = (host.end[1] - host.start[1]) / len;
    const edgeOffset = Math.min(len - 120, win.offset_from_start + win.width + 140);
    // Project slightly inward toward floorplan centroid
    const planCenterX = base.walls.reduce((s, w) => s + w.start[0] + w.end[0], 0) / Math.max(1, base.walls.length * 2);
    const planCenterY = base.walls.reduce((s, w) => s + w.start[1] + w.end[1], 0) / Math.max(1, base.walls.length * 2);
    const wx = host.start[0] + ux * edgeOffset;
    const wy = host.start[1] + uy * edgeOffset;
    const nx = -uy;
    const ny = ux;
    const inwardSign = (planCenterX - wx) * nx + (planCenterY - wy) * ny >= 0 ? 1 : -1;
    const curtainPt: Point2D = [
      wx + inwardSign * nx * (host.thickness / 2 + 45),
      wy + inwardSign * ny * (host.thickness / 2 + 45),
    ];
    pushPoint(
      'socket_5hole',
      curtainPt,
      '电动窗帘插',
      2400,
      '窗帘盒内侧高置五孔（电动窗帘）',
      win.id,
      true
    );
  }

  return {
    points: [...existingManual, ...generated],
    autoCount: generated.length,
    preservedManualCount: existingManual.length,
    openingAvoidedCount,
    shearWallWarningCount,
  };
}
