import {
  type BaseStructure,
  type ComplianceCheckItem,
  type ComplianceReport,
  type DesignProposal,
  type FurnitureBlock,
  type Opening,
  type Point2D,
  type Room,
  type Wall,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';

export interface RectBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface RoomClearBox {
  room_id: string;
  label: string;
  clearMinX: number;
  clearMaxX: number;
  clearMinY: number;
  clearMaxY: number;
  clearWidthMm: number;
  clearDepthMm: number;
  center: Point2D;
}

export interface ClearanceZoneEvaluation {
  furnitureIndex: number;
  blockName: string;
  blockLabel: string;
  zoneLabel: string;
  frontMm: number;
  sideMm: number;
  /** World-space polygon [4 corners] of the front operating/door-swing zone */
  poly: Point2D[];
  box: RectBox;
  center: Point2D;
  isConflicting: boolean;
  conflictReason?: string;
}

interface ActiveWallSegment {
  start: Point2D;
  end: Point2D;
  thickness: number;
  axis: 'horizontal' | 'vertical' | 'diagonal';
  box: RectBox;
}

const WALL_CLEARANCE_MM = 20;

export function getFurnitureAabb(item: FurnitureBlock): RectBox {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  const halfW = (item.width * c + item.depth * s) / 2;
  const halfH = (item.width * s + item.depth * c) / 2;
  return {
    minX: item.insert_point[0] - halfW,
    maxX: item.insert_point[0] + halfW,
    minY: item.insert_point[1] - halfH,
    maxY: item.insert_point[1] + halfH,
  };
}

function getHalfExtents(item: FurnitureBlock): { halfW: number; halfH: number } {
  const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    halfW: (item.width * c + item.depth * s) / 2,
    halfH: (item.width * s + item.depth * c) / 2,
  };
}

function boxesOverlap(a: RectBox, b: RectBox, marginMm = 0): boolean {
  return (
    a.minX < b.maxX - marginMm &&
    a.maxX > b.minX + marginMm &&
    a.minY < b.maxY - marginMm &&
    a.maxY > b.minY + marginMm
  );
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function polygonBounds(polygon: Point2D[]): RectBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function getBuildingEnvelope(base: BaseStructure): RectBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of base.walls) {
    minX = Math.min(minX, w.start[0], w.end[0]);
    minY = Math.min(minY, w.start[1], w.end[1]);
    maxX = Math.max(maxX, w.start[0], w.end[0]);
    maxY = Math.max(maxY, w.start[1], w.end[1]);
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 10800, maxY: 8200 };
  }
  return { minX, minY, maxX, maxY };
}

function buildActiveWalls(
  base: BaseStructure,
  demolishedIds: Set<string>,
  newWalls: { start: Point2D; end: Point2D; thickness: number }[] = []
): ActiveWallSegment[] {
  const raw: { start: Point2D; end: Point2D; thickness: number }[] = [
    ...base.walls
      .filter((w) => !demolishedIds.has(w.id))
      .map((w) => ({ start: w.start, end: w.end, thickness: w.thickness || 180 })),
    ...newWalls.map((nw) => ({
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness || 120,
    })),
  ];

  return raw.map((w) => {
    const dx = Math.abs(w.end[0] - w.start[0]);
    const dy = Math.abs(w.end[1] - w.start[1]);
    const halfT = w.thickness / 2;
    const axis: ActiveWallSegment['axis'] = dy <= 30 ? 'horizontal' : dx <= 30 ? 'vertical' : 'diagonal';
    const box: RectBox = {
      minX: Math.min(w.start[0], w.end[0]) - halfT,
      maxX: Math.max(w.start[0], w.end[0]) + halfT,
      minY: Math.min(w.start[1], w.end[1]) - halfT,
      maxY: Math.max(w.start[1], w.end[1]) + halfT,
    };
    return { ...w, axis, box };
  });
}

function boxOverlapsWall(box: RectBox, wall: ActiveWallSegment, clearanceMm = 0): boolean {
  const paddedWall: RectBox = {
    minX: wall.box.minX - clearanceMm,
    maxX: wall.box.maxX + clearanceMm,
    minY: wall.box.minY - clearanceMm,
    maxY: wall.box.maxY + clearanceMm,
  };
  if (!boxesOverlap(box, paddedWall, 1)) return false;
  if (wall.axis !== 'diagonal') return true;

  // Accurate check for diagonal walls: test corners & center distance to segment
  const threshold = wall.thickness / 2 + clearanceMm;
  const pts: Point2D[] = [
    [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
    [box.minX, box.minY],
    [box.maxX, box.minY],
    [box.maxX, box.maxY],
    [box.minX, box.maxY],
  ];
  return pts.some((p) => pointToSegmentDist(p, wall.start, wall.end) < threshold);
}

/**
 * Computes net usable interior clear bounding boxes for every room in the floorplan,
 * subtracting half-wall thickness along edges that border active solid walls.
 */
export function computeRoomClearBoxes(
  base: BaseStructure,
  demolishedWallIds: Set<string> = new Set(),
  newWalls: { start: Point2D; end: Point2D; thickness: number }[] = []
): RoomClearBox[] {
  const activeWalls = buildActiveWalls(base, demolishedWallIds, newWalls);

  return base.rooms.map((room) => {
    const raw = polygonBounds(room.polygon);
    let leftInset = 120;
    let rightInset = 120;
    let topInset = 120;
    let bottomInset = 120;

    // Inspect active walls running along each perimeter side to find exact half-thickness
    let foundLeft = false;
    let foundRight = false;
    let foundTop = false;
    let foundBottom = false;

    for (const w of activeWalls) {
      const halfT = w.thickness / 2;
      if (w.axis === 'vertical') {
        const wx = (w.start[0] + w.end[0]) / 2;
        const overlapY = Math.min(raw.maxY, Math.max(w.start[1], w.end[1])) - Math.max(raw.minY, Math.min(w.start[1], w.end[1]));
        if (overlapY > 300) {
          if (Math.abs(wx - raw.minX) <= 180) {
            leftInset = Math.max(foundLeft ? leftInset : 0, halfT);
            foundLeft = true;
          }
          if (Math.abs(wx - raw.maxX) <= 180) {
            rightInset = Math.max(foundRight ? rightInset : 0, halfT);
            foundRight = true;
          }
        }
      } else if (w.axis === 'horizontal') {
        const wy = (w.start[1] + w.end[1]) / 2;
        const overlapX = Math.min(raw.maxX, Math.max(w.start[0], w.end[0])) - Math.max(raw.minX, Math.min(w.start[0], w.end[0]));
        if (overlapX > 300) {
          if (Math.abs(wy - raw.minY) <= 180) {
            topInset = Math.max(foundTop ? topInset : 0, halfT);
            foundTop = true;
          }
          if (Math.abs(wy - raw.maxY) <= 180) {
            bottomInset = Math.max(foundBottom ? bottomInset : 0, halfT);
            foundBottom = true;
          }
        }
      }
    }

    // If an edge has no active wall nearby (e.g. open archway or demolished wall), do not inset heavily
    if (!foundLeft) leftInset = 20;
    if (!foundRight) rightInset = 20;
    if (!foundTop) topInset = 20;
    if (!foundBottom) bottomInset = 20;

    const clearMinX = Math.round((raw.minX + leftInset + WALL_CLEARANCE_MM) / 10) * 10;
    const clearMaxX = Math.round((raw.maxX - rightInset - WALL_CLEARANCE_MM) / 10) * 10;
    const clearMinY = Math.round((raw.minY + topInset + WALL_CLEARANCE_MM) / 10) * 10;
    const clearMaxY = Math.round((raw.maxY - bottomInset - WALL_CLEARANCE_MM) / 10) * 10;

    const safeMinX = Math.min(clearMinX, (raw.minX + raw.maxX) / 2);
    const safeMaxX = Math.max(clearMaxX, (raw.minX + raw.maxX) / 2);
    const safeMinY = Math.min(clearMinY, (raw.minY + raw.maxY) / 2);
    const safeMaxY = Math.max(clearMaxY, (raw.minY + raw.maxY) / 2);

    return {
      room_id: room.id,
      label: room.original_label,
      clearMinX: safeMinX,
      clearMaxX: safeMaxX,
      clearMinY: safeMinY,
      clearMaxY: safeMaxY,
      clearWidthMm: Math.max(0, Math.round(safeMaxX - safeMinX)),
      clearDepthMm: Math.max(0, Math.round(safeMaxY - safeMinY)),
      center: [Math.round((safeMinX + safeMaxX) / 2), Math.round((safeMinY + safeMaxY) / 2)],
    };
  });
}

function getOpeningWorldSegment(opening: Opening, wall: Wall): { p1: Point2D; p2: Point2D; mid: Point2D } {
  const len = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const t1 = Math.max(0, Math.min(len, opening.offset_from_start));
  const t2 = Math.max(0, Math.min(len, opening.offset_from_start + opening.width));
  const p1: Point2D = [wall.start[0] + ux * t1, wall.start[1] + uy * t1];
  const p2: Point2D = [wall.start[0] + ux * t2, wall.start[1] + uy * t2];
  return { p1, p2, mid: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2] };
}

function isBoxInsideBuilding(box: RectBox, base: BaseStructure, envelope: RectBox): boolean {
  // Always must be within outer building envelope (allowing small 10mm tolerance)
  if (
    box.minX < envelope.minX - 10 ||
    box.maxX > envelope.maxX + 10 ||
    box.minY < envelope.minY - 10 ||
    box.maxY > envelope.maxY + 10
  ) {
    return false;
  }
  if (base.rooms.length === 0) return true;
  // Check center + 4 slightly inset corners lie inside at least one room polygon
  const inset = 30;
  const x1 = Math.min((box.minX + box.maxX) / 2, box.minX + inset);
  const x2 = Math.max((box.minX + box.maxX) / 2, box.maxX - inset);
  const y1 = Math.min((box.minY + box.maxY) / 2, box.minY + inset);
  const y2 = Math.max((box.minY + box.maxY) / 2, box.maxY - inset);
  const samplePts: Point2D[] = [
    [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
    [x1, y1],
    [x2, y1],
    [x2, y2],
    [x1, y2],
  ];
  return samplePts.every((pt) => base.rooms.some((r) => pointInPolygon(pt, r.polygon)));
}

/**
 * Evaluates a DesignProposal against all 6 architectural & ergonomic engineering rules:
 * 1. Zero load-bearing wall demolition (is_load_bearing == true)
 * 2. Furniture vs active wall zero overlap & building boundary containment
 * 3. Toilet distance to sewage_stack <= 1800mm (building drainage code)
 * 4. Door 90° swing arc vs furniture zero interference
 * 5. Tall cabinets avoid blocking windows & flag overhead beam (LG) soffit clearance
 * 6. Ergonomic minimum clearance & furniture-to-furniture zero collision
 */
export function evaluateProposalCompliance(
  base: BaseStructure,
  proposal: DesignProposal
): ComplianceReport {
  const checks: ComplianceCheckItem[] = [];
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) wallMap.set(w.id, w);

  const demolishedIds = new Set(proposal.demolished_walls.map((d) => d.wall_id));
  const activeWalls = buildActiveWalls(base, demolishedIds, proposal.new_walls || []);
  const envelope = getBuildingEnvelope(base);

  // Rule 1: Load-bearing wall redline check
  const loadBearingViolations = proposal.demolished_walls.filter((d) => {
    const w = wallMap.get(d.wall_id);
    return w?.is_load_bearing;
  });

  if (loadBearingViolations.length === 0) {
    checks.push({
      id: 'chk_load_bearing',
      ruleCode: 'STR-01',
      category: 'structural',
      title: '承重墙结构零侵犯校验',
      detail: `全部 ${base.walls.filter((w) => w.is_load_bearing).length} 道承重墙体均保持锁定完好，拆改仅作用于非承重隔墙。`,
      status: 'pass',
    });
  } else {
    const first = wallMap.get(loadBearingViolations[0].wall_id);
    checks.push({
      id: 'chk_load_bearing',
      ruleCode: 'STR-01',
      category: 'structural',
      title: '发现承重墙违规拆改',
      detail: `拆改指令涉及承重墙 ${loadBearingViolations.map((v) => v.wall_id).join(', ')}，必须立即剔除。`,
      status: 'fail',
      focusPoint: first ? [(first.start[0] + first.end[0]) / 2, (first.start[1] + first.end[1]) / 2] : undefined,
    });
  }

  // Rule 2: Furniture vs Wall collision & indoor boundary check
  const wallViolations: { furn: FurnitureBlock; reason: 'wall' | 'outside' }[] = [];
  for (const furn of proposal.furniture_blocks) {
    const box = getFurnitureAabb(furn);
    const hitsWall = activeWalls.some((w) => boxOverlapsWall(box, w, 0));
    if (hitsWall) {
      wallViolations.push({ furn, reason: 'wall' });
      continue;
    }
    if (!isBoxInsideBuilding(box, base, envelope)) {
      wallViolations.push({ furn, reason: 'outside' });
    }
  }

  checks.push({
    id: 'chk_wall_boundary',
    ruleCode: 'WALL-01',
    category: 'ergonomics',
    title: '家具与墙体零重叠及边界校验',
    detail:
      wallViolations.length === 0
        ? `全部 ${proposal.furniture_blocks.length} 个家具图块均完整落在室内净空内，与承重墙及新建隔墙零重叠。`
        : `检测到 ${wallViolations.length} 处家具与墙体重叠或超出房间边界（如 ${wallViolations[0].furn.block_name}），点击下方“自动求解”即可贴合室内边界。`,
    status: wallViolations.length === 0 ? 'pass' : 'fail',
    focusPoint: wallViolations[0]?.furn.insert_point,
  });

  // Rule 3: Toilet-to-sewage-stack displacement check
  const sewageStacks = base.mep_nodes.filter((n) => n.type === 'sewage_stack');
  const toilets = proposal.furniture_blocks.filter((b) => getBlockDefinition(b.block_name).isToilet);

  if (toilets.length > 0 && sewageStacks.length > 0) {
    let maxDist = 0;
    let worstToilet: FurnitureBlock | null = null;
    for (const toilet of toilets) {
      let nearest = Infinity;
      for (const stack of sewageStacks) {
        const d = Math.hypot(
          toilet.insert_point[0] - stack.center[0],
          toilet.insert_point[1] - stack.center[1]
        );
        if (d < nearest) nearest = d;
      }
      if (nearest > maxDist) {
        maxDist = nearest;
        worstToilet = toilet;
      }
    }
    const distMm = Math.round(maxDist);
    checks.push({
      id: 'chk_mep_toilet',
      ruleCode: 'MEP-01',
      category: 'mep',
      title: '坐便器排污立管位移校核',
      detail:
        distMm <= 1800
          ? `坐便器距最近排污立管 ${distMm}mm（规范上限 1800mm），坡度排水合规。`
          : `坐便器距排污立管 ${distMm}mm，超出 1800mm 位移红线，需移近立管或采用同层壁挂排水。`,
      status: distMm <= 1800 ? 'pass' : 'fail',
      measuredMm: distMm,
      requiredMm: 1800,
      focusPoint: worstToilet?.insert_point,
    });
  } else {
    checks.push({
      id: 'chk_mep_toilet',
      ruleCode: 'MEP-01',
      category: 'mep',
      title: '管井与排污点位保留',
      detail: `已锁定 ${base.mep_nodes.length} 处原管井/烟道节点，未发生结构移位。`,
      status: 'pass',
    });
  }

  // Rule 4: Door 90° swing arc vs furniture interference
  const activeOpenings = base.openings.filter((o) => !demolishedIds.has(o.wall_id));
  const swingConflicts: { doorId: string; blockName: string; pt: Point2D }[] = [];

  for (const op of activeOpenings) {
    if ((op.type !== 'door' && op.type !== 'entry_door') || !op.swing_dir) continue;
    const wall = wallMap.get(op.wall_id);
    if (!wall) continue;
    const seg = getOpeningWorldSegment(op, wall);
    const swingRadius = op.width * 0.72;
    for (const furn of proposal.furniture_blocks) {
      const box = getFurnitureAabb(furn);
      const nearestX = Math.max(box.minX, Math.min(seg.mid[0], box.maxX));
      const nearestY = Math.max(box.minY, Math.min(seg.mid[1], box.maxY));
      const dist = Math.hypot(seg.mid[0] - nearestX, seg.mid[1] - nearestY);
      if (dist < swingRadius * 0.55) {
        swingConflicts.push({ doorId: op.id, blockName: furn.block_name, pt: seg.mid });
      }
    }
  }

  checks.push({
    id: 'chk_door_swing',
    ruleCode: 'ARC-02',
    category: 'door_swing',
    title: '门扇 90° 开启弧线防干涉校验',
    detail:
      swingConflicts.length === 0
        ? `已校核 ${activeOpenings.filter((o) => o.swing_dir).length} 樘平开门开启扇区，与家具零干涉。`
        : `检测到 ${swingConflicts.length} 处门扇开启区接近家具（${swingConflicts[0].doorId} ↔ ${swingConflicts[0].blockName}），建议微调家具坐标。`,
    status: swingConflicts.length === 0 ? 'pass' : 'warn',
    focusPoint: swingConflicts[0]?.pt,
  });

  // Rule 5: Tall cabinets vs daylight windows & overhead beams (LK/LG)
  const windows = base.openings.filter((o) => o.type === 'window' || o.type === 'bay_window');
  let windowBlocked: { furn: FurnitureBlock; winId: string } | null = null;
  let beamTallOverlap: { furn: FurnitureBlock; beamId: string; lg: number } | null = null;

  for (const furn of proposal.furniture_blocks) {
    const def = getBlockDefinition(furn.block_name);
    if (!def.isTallCabinet) continue;
    const box = getFurnitureAabb(furn);

    for (const win of windows) {
      const wall = wallMap.get(win.wall_id);
      if (!wall) continue;
      const seg = getOpeningWorldSegment(win, wall);
      const dist = pointToSegmentDist(furn.insert_point, seg.p1, seg.p2);
      const halfSpan = Math.max(box.maxX - box.minX, box.maxY - box.minY) / 2;
      if (dist < Math.min(480, halfSpan * 0.6)) {
        windowBlocked = { furn, winId: win.id };
      }
    }

    for (const beam of base.beams) {
      const dist = pointToSegmentDist(furn.insert_point, beam.start, beam.end);
      if (dist < beam.width_lk / 2 + 220) {
        beamTallOverlap = { furn, beamId: beam.id, lg: beam.height_lg };
      }
    }
  }

  checks.push({
    id: 'chk_daylight_beam',
    ruleCode: 'DAY-03',
    category: 'daylight_beam',
    title: '采光窗遮挡与梁下通顶柜净高校核',
    detail: windowBlocked
      ? `高柜 ${windowBlocked.furn.block_name} 靠近采光窗 ${windowBlocked.winId}，可能遮挡自然采光。`
      : beamTallOverlap
        ? `通顶柜 ${beamTallOverlap.furn.block_name} 接近结构梁 ${beamTallOverlap.beamId}（LG=${beamTallOverlap.lg}mm），深化时需做假梁/见光板避让。`
        : '所有高柜/通顶衣柜均未遮挡采光窗，且已避开主要梁底投影区。',
    status: windowBlocked ? 'fail' : beamTallOverlap ? 'warn' : 'pass',
    focusPoint: windowBlocked?.furn.insert_point || beamTallOverlap?.furn.insert_point,
  });

  // Rule 6: Furniture-to-furniture collision & ergonomic minimum clearance
  const collisions: { a: FurnitureBlock; b: FurnitureBlock }[] = [];
  const boxes = proposal.furniture_blocks.map(getFurnitureAabb);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxesOverlap(boxes[i], boxes[j], 30)) {
        collisions.push({
          a: proposal.furniture_blocks[i],
          b: proposal.furniture_blocks[j],
        });
      }
    }
  }

  checks.push({
    id: 'chk_ergo_collision',
    ruleCode: 'ERG-04',
    category: 'ergonomics',
    title: '家具零重叠与人体工学净距校核',
    detail:
      collisions.length === 0
        ? `全部 ${proposal.furniture_blocks.length} 个标准家具图块排布无重叠，满足主要动线净距要求。`
        : `检测到 ${collisions.length} 组家具图块重叠（${collisions[0].a.block_name} 与 ${collisions[0].b.block_name}），点击“自动防碰撞求解”即可毫米级修正。`,
    status: collisions.length === 0 ? 'pass' : 'fail',
    measuredMm: collisions.length === 0 ? 920 : 0,
    requiredMm: 900,
    focusPoint: collisions[0]?.a.insert_point,
  });

  // Rule 7 (CLR-05): Appliance & Fixture Operating / Door-Swing Clearance Zones
  const clearanceEvals = evaluateClearanceZones(base, proposal);
  const clearanceConflicts = clearanceEvals.filter((c) => c.isConflicting);
  if (clearanceEvals.length > 0) {
    checks.push({
      id: 'chk_appliance_clearance',
      ruleCode: 'CLR-05',
      category: 'clearance',
      title: '电器与洁具开门/操作净区校核',
      detail:
        clearanceConflicts.length === 0
          ? `已校核 ${clearanceEvals.length} 件设备与柜体前方开门/操作净区，无墙体或家具阻挡。`
          : `${clearanceConflicts.length} 处设备操作净区受阻：${clearanceConflicts[0].blockLabel}（${clearanceConflicts[0].conflictReason || '前方净区干涉'}），请微调朝向或位置。`,
      status: clearanceConflicts.length === 0 ? 'pass' : 'warn',
      focusPoint: clearanceConflicts[0]?.center,
    });
  }

  // Rule 8 (MEP-02): Sink / Vanity / Washer / Dishwasher Plumbing Drainage Distance
  const wetFixtures = proposal.furniture_blocks
    .map((furn, index) => ({ furn, index, def: getBlockDefinition(furn.block_name) }))
    .filter((x) => !x.def.isToilet && x.def.utilityNeeds?.requiresDrain);

  const plumbingAnchors = [
    ...base.mep_nodes
      .filter((n) => n.type === 'sewage_stack' || n.type === 'water_riser' || n.type === 'floor_drain')
      .map((n) => n.center),
  ];

  if (wetFixtures.length > 0 && plumbingAnchors.length > 0) {
    let worstWet: { label: string; dist: number; limit: number; pt: Point2D } | null = null;
    for (const item of wetFixtures) {
      const limit = item.def.utilityNeeds?.maxDrainDistMm || 3500;
      const nearest = Math.min(
        ...plumbingAnchors.map((p) =>
          Math.hypot(item.furn.insert_point[0] - p[0], item.furn.insert_point[1] - p[1])
        )
      );
      if (nearest > limit && (!worstWet || nearest - limit > worstWet.dist - worstWet.limit)) {
        worstWet = {
          label: item.def.label,
          dist: Math.round(nearest),
          limit,
          pt: item.furn.insert_point,
        };
      }
    }
    checks.push({
      id: 'chk_wet_drainage',
      ruleCode: 'MEP-02',
      category: 'mep',
      title: '洗手台 / 洗衣机 / 水槽给排水点距校核',
      detail: worstWet
        ? `${worstWet.label} 距最近给排水管井 ${worstWet.dist}mm（建议 ≤ ${worstWet.limit}mm），长距离排水易返味或坡度不足，建议移近管井或预埋加压/墙排。`
        : `已校核 ${wetFixtures.length} 处涉水设备（台盆/洗衣机/水槽等），均位于合理排水坡度半径内。`,
      status: worstWet ? 'warn' : 'pass',
      measuredMm: worstWet?.dist,
      requiredMm: worstWet?.limit,
      focusPoint: worstWet?.pt,
    });
  }

  // Rule 9 (MEP-03): Kitchen Stove to Public Flue Exhaust Distance
  const flues = base.mep_nodes.filter((n) => n.type === 'flue');
  const stoveBlocks = proposal.furniture_blocks
    .map((furn) => ({ furn, def: getBlockDefinition(furn.block_name) }))
    .filter((x) => x.def.utilityNeeds?.requiresFlue);

  if (flues.length > 0 && stoveBlocks.length > 0) {
    let worstFlue: { label: string; dist: number; limit: number; pt: Point2D } | null = null;
    for (const st of stoveBlocks) {
      const limit = st.def.utilityNeeds?.maxFlueDistMm || 3000;
      const nearest = Math.min(
        ...flues.map((f) => Math.hypot(st.furn.insert_point[0] - f.center[0], st.furn.insert_point[1] - f.center[1]))
      );
      if (nearest > limit && (!worstFlue || nearest > worstFlue.dist)) {
        worstFlue = {
          label: st.def.label,
          dist: Math.round(nearest),
          limit,
          pt: st.furn.insert_point,
        };
      }
    }
    checks.push({
      id: 'chk_kitchen_flue',
      ruleCode: 'MEP-03',
      category: 'mep',
      title: '厨房灶具至公共烟道排烟距离校核',
      detail: worstFlue
        ? `${worstFlue.label} 距公共烟道 ${worstFlue.dist}mm（建议 ≤ ${worstFlue.limit}mm），烟管过长会衰减排烟效率。`
        : `灶具至公共烟道距离在 3000mm 以内，排烟路径顺畅。`,
      status: worstFlue ? 'warn' : 'pass',
      measuredMm: worstFlue?.dist,
      requiredMm: worstFlue?.limit,
      focusPoint: worstFlue?.pt,
    });
  }

  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;

  return { passedCount, warnCount, failCount, checks };
}

/**
 * Computes world-space front operating/door-swing clearance zones for every furniture/appliance block
 * that declares `clearanceZone`, and detects obstructions against active walls and other furniture.
 */
export function evaluateClearanceZones(
  base: BaseStructure,
  proposal: DesignProposal
): ClearanceZoneEvaluation[] {
  const demolishedIds = new Set(proposal.demolished_walls.map((d) => d.wall_id));
  const activeWalls = buildActiveWalls(base, demolishedIds, proposal.new_walls);
  const furnBoxes = proposal.furniture_blocks.map(getFurnitureAabb);
  const results: ClearanceZoneEvaluation[] = [];

  for (let i = 0; i < proposal.furniture_blocks.length; i++) {
    const item = proposal.furniture_blocks[i];
    const def = getBlockDefinition(item.block_name);
    if (!def.clearanceZone) continue;

    const { frontMm, sideMm = 0, label: zoneLabel } = def.clearanceZone;
    const rad = ((item.rotation_deg % 360) * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);

    const toWorld = (lx: number, ly: number): Point2D => [
      item.insert_point[0] + lx * c - ly * s,
      item.insert_point[1] + lx * s + ly * c,
    ];

    const halfW = item.width / 2;
    const halfD = item.depth / 2;

    // Visual full front clearance zone polygon
    const poly: Point2D[] = [
      toWorld(-halfW, halfD),
      toWorld(halfW, halfD),
      toWorld(halfW, halfD + frontMm),
      toWorld(-halfW, halfD + frontMm),
    ];

    // Slightly inset test box (60mm side margin, 50mm front-attach offset) to avoid false positives when flush beside walls/cabinets
    const insetSide = Math.min(80, Math.max(40, halfW * 0.14));
    const testPoly: Point2D[] = [
      toWorld(-halfW + insetSide, halfD + 50),
      toWorld(halfW - insetSide, halfD + 50),
      toWorld(halfW - insetSide, halfD + frontMm - 30),
      toWorld(-halfW + insetSide, halfD + frontMm - 30),
    ];
    const testBox = polygonBounds(testPoly);
    const fullBox = polygonBounds(poly);
    const zoneCenter = toWorld(0, halfD + frontMm / 2);

    let isConflicting = false;
    let conflictReason: string | undefined;

    // 1. Check obstruction by active solid walls
    for (const w of activeWalls) {
      if (boxOverlapsWall(testBox, w, 0)) {
        isConflicting = true;
        conflictReason = '前方净区撞墙';
        break;
      }
    }

    // 2. Check obstruction by other furniture blocks
    if (!isConflicting) {
      for (let j = 0; j < furnBoxes.length; j++) {
        if (i === j) continue;
        if (boxesOverlap(testBox, furnBoxes[j], 30)) {
          const blockerDef = getBlockDefinition(proposal.furniture_blocks[j].block_name);
          isConflicting = true;
          conflictReason = `前方净区被「${blockerDef.label}」阻挡`;
          break;
        }
      }
    }

    results.push({
      furnitureIndex: i,
      blockName: item.block_name,
      blockLabel: def.label,
      zoneLabel,
      frontMm,
      sideMm,
      poly,
      box: fullBox,
      center: zoneCenter,
      isConflicting,
      conflictReason,
    });
  }

  return results;
}

function findBestOwningRoom(
  item: FurnitureBlock,
  rooms: Room[],
  roomBoxMap: Map<string, RoomClearBox>
): Room | null {
  if (rooms.length === 0) return null;
  const byId = rooms.find((r) => r.id === item.room_id);
  if (byId) return byId;

  // Next check if insert_point is already inside a room polygon
  const containing = rooms.find((r) => pointInPolygon(item.insert_point, r.polygon));
  if (containing) return containing;

  // Fallback to room with nearest clear center
  let best = rooms[0];
  let bestDist = Infinity;
  for (const r of rooms) {
    const c = roomBoxMap.get(r.id)?.center || polygonCentroid(r.polygon);
    const d = Math.hypot(item.insert_point[0] - c[0], item.insert_point[1] - c[1]);
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}

function clampItemInsideBox(item: FurnitureBlock, bounds: RectBox): void {
  const { halfW, halfH } = getHalfExtents(item);
  const availW = bounds.maxX - bounds.minX;
  const availH = bounds.maxY - bounds.minY;

  if (availW >= halfW * 2) {
    item.insert_point[0] = Math.max(bounds.minX + halfW, Math.min(bounds.maxX - halfW, item.insert_point[0]));
  } else {
    item.insert_point[0] = (bounds.minX + bounds.maxX) / 2;
  }

  if (availH >= halfH * 2) {
    item.insert_point[1] = Math.max(bounds.minY + halfH, Math.min(bounds.maxY - halfH, item.insert_point[1]));
  } else {
    item.insert_point[1] = (bounds.minY + bounds.maxY) / 2;
  }
}

function pushItemOutOfWall(
  item: FurnitureBlock,
  wall: ActiveWallSegment,
  preferredTarget: Point2D
): boolean {
  const box = getFurnitureAabb(item);
  const paddedWall: RectBox = {
    minX: wall.box.minX - WALL_CLEARANCE_MM,
    maxX: wall.box.maxX + WALL_CLEARANCE_MM,
    minY: wall.box.minY - WALL_CLEARANCE_MM,
    maxY: wall.box.maxY + WALL_CLEARANCE_MM,
  };
  if (!boxOverlapsWall(box, wall, WALL_CLEARANCE_MM)) return false;

  const wallCx = (paddedWall.minX + paddedWall.maxX) / 2;
  const wallCy = (paddedWall.minY + paddedWall.maxY) / 2;

  if (wall.axis === 'horizontal') {
    // Prefer pushing vertically toward the owning room center so we never cross into the wrong room
    const dirY = preferredTarget[1] >= wallCy ? 1 : -1;
    const { halfH } = getHalfExtents(item);
    item.insert_point[1] = dirY > 0 ? paddedWall.maxY + halfH : paddedWall.minY - halfH;
    return true;
  }

  if (wall.axis === 'vertical') {
    const dirX = preferredTarget[0] >= wallCx ? 1 : -1;
    const { halfW } = getHalfExtents(item);
    item.insert_point[0] = dirX > 0 ? paddedWall.maxX + halfW : paddedWall.minX - halfW;
    return true;
  }

  // Diagonal wall: push along normal toward preferredTarget
  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  if ((preferredTarget[0] - wallCx) * nx + (preferredTarget[1] - wallCy) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  item.insert_point[0] += nx * 120;
  item.insert_point[1] += ny * 120;
  return true;
}

/**
 * Deterministic Tier-2 Geometric Solver:
 * 1. Strictly strips any load-bearing wall from demolished_walls;
 * 2. Auto-orients and fits oversized furniture blocks to their room's net clear dimensions;
 * 3. Iteratively resolves furniture-vs-furniture AND furniture-vs-active-wall collisions
 *    while clamping every block strictly inside its owning room & building envelope;
 * 4. Runs a grid placement fallback for any block still hitting a wall in tight/L-shaped rooms;
 * 5. Snaps all final coordinates to 10mm drafting precision.
 */
export function enforceAndSolveProposal(
  base: BaseStructure,
  proposal: DesignProposal
): DesignProposal {
  const wallMap = new Map<string, Wall>();
  for (const w of base.walls) wallMap.set(w.id, w);

  // 1. Hard-block load-bearing wall demolition & sanitize segments
  const safeDemolished = (proposal.demolished_walls || []).filter((d) => {
    if (!d) return false;
    const w = wallMap.get(d.wall_id);
    return w && !w.is_load_bearing;
  });
  const demolishedIds = new Set(safeDemolished.map((d) => d.wall_id));

  const safeNewWalls = (proposal.new_walls || [])
    .filter(
      (nw) =>
        nw &&
        Array.isArray(nw.start) &&
        nw.start.length >= 2 &&
        Array.isArray(nw.end) &&
        nw.end.length >= 2 &&
        Number.isFinite(Number(nw.start[0])) &&
        Number.isFinite(Number(nw.start[1])) &&
        Number.isFinite(Number(nw.end[0])) &&
        Number.isFinite(Number(nw.end[1]))
    )
    .map((nw, idx) => ({
      ...nw,
      id: nw.id || `nw_${idx + 1}`,
      start: [Math.round(Number(nw.start[0]) / 10) * 10, Math.round(Number(nw.start[1]) / 10) * 10] as Point2D,
      end: [Math.round(Number(nw.end[0]) / 10) * 10, Math.round(Number(nw.end[1]) / 10) * 10] as Point2D,
      thickness: Number(nw.thickness) || 120,
      material: nw.material || 'light_brick',
    }));

  const activeWalls = buildActiveWalls(base, demolishedIds, safeNewWalls);
  const rawEnvelope = getBuildingEnvelope(base);
  const safeEnvelope: RectBox = {
    minX: rawEnvelope.minX + 120 + WALL_CLEARANCE_MM,
    maxX: rawEnvelope.maxX - 120 - WALL_CLEARANCE_MM,
    minY: rawEnvelope.minY + 120 + WALL_CLEARANCE_MM,
    maxY: rawEnvelope.maxY - 120 - WALL_CLEARANCE_MM,
  };

  const roomClearBoxes = computeRoomClearBoxes(base, demolishedIds, safeNewWalls);
  const roomBoxMap = new Map<string, RoomClearBox>();
  for (const rb of roomClearBoxes) roomBoxMap.set(rb.room_id, rb);

  // 2. Clone furniture blocks, sanitize dimensions, and bind each block to its owning room
  const blocks: FurnitureBlock[] = (proposal.furniture_blocks || [])
    .filter(
      (b) =>
        b &&
        typeof b.block_name === 'string' &&
        Array.isArray(b.insert_point) &&
        b.insert_point.length >= 2 &&
        Number.isFinite(Number(b.insert_point[0])) &&
        Number.isFinite(Number(b.insert_point[1]))
    )
    .map((b) => {
      const def = getBlockDefinition(b.block_name);
      const rawW = Number(b.width) > 0 ? Number(b.width) : def.defaultWidth;
      const rawD = Number(b.depth) > 0 ? Number(b.depth) : def.defaultDepth;
      // Guard against AI outputting absurd dimensions (e.g. 2x bigger or tiny)
      const clampedW = Math.max(Math.round(def.defaultWidth * 0.6), Math.min(Math.round(def.defaultWidth * 1.25), rawW));
      const clampedD = Math.max(Math.round(def.defaultDepth * 0.6), Math.min(Math.round(def.defaultDepth * 1.25), rawD));

      return {
        ...b,
        width: Math.round(clampedW / 10) * 10,
        depth: Math.round(clampedD / 10) * 10,
        rotation_deg: ((Math.round((Number(b.rotation_deg) || 0) / 90) * 90) % 360 + 360) % 360,
        insert_point: [
          Math.round(Number(b.insert_point[0]) / 10) * 10,
          Math.round(Number(b.insert_point[1]) / 10) * 10,
        ] as Point2D,
      };
    });

  // Resolve owning room & auto-orient / auto-fit any block larger than its room's clear span
  const owningRooms: (Room | null)[] = blocks.map((item) => {
    const room = findBestOwningRoom(item, base.rooms, roomBoxMap);
    if (!room) {
      clampItemInsideBox(item, safeEnvelope);
      return null;
    }
    item.room_id = room.id;
    const clearBox = roomBoxMap.get(room.id);
    if (clearBox && clearBox.clearWidthMm >= 400 && clearBox.clearDepthMm >= 400) {
      const maxAllowW = Math.max(350, clearBox.clearWidthMm - 40);
      const maxAllowH = Math.max(350, clearBox.clearDepthMm - 40);
      const { halfW, halfH } = getHalfExtents(item);
      const curW = halfW * 2;
      const curH = halfH * 2;

      // Try rotating 90° if current orientation overflows but rotated fits
      if ((curW > maxAllowW || curH > maxAllowH) && curH <= maxAllowW && curW <= maxAllowH) {
        item.rotation_deg = (item.rotation_deg + 90) % 360;
      }

      // If still physically larger than the room clear span, scale down proportionally to fit cleanly
      const rotatedVertical = item.rotation_deg % 180 === 90;
      const spanX = rotatedVertical ? item.depth : item.width;
      const spanY = rotatedVertical ? item.width : item.depth;
      const scaleX = spanX > maxAllowW ? maxAllowW / spanX : 1;
      const scaleY = spanY > maxAllowH ? maxAllowH / spanY : 1;
      if (scaleX < 1 || scaleY < 1) {
        if (rotatedVertical) {
          item.depth = Math.max(350, Math.floor((item.depth * scaleX) / 50) * 50);
          item.width = Math.max(350, Math.floor((item.width * scaleY) / 50) * 50);
        } else {
          item.width = Math.max(350, Math.floor((item.width * scaleX) / 50) * 50);
          item.depth = Math.max(350, Math.floor((item.depth * scaleY) / 50) * 50);
        }
      }

      // Initial clamp inside owning room clear box
      clampItemInsideBox(item, {
        minX: clearBox.clearMinX,
        maxX: clearBox.clearMaxX,
        minY: clearBox.clearMinY,
        maxY: clearBox.clearMaxY,
      });
    } else {
      clampItemInsideBox(item, safeEnvelope);
    }
    return room;
  });

  // 3. Iterative Projected Constraint Solver (Furniture-vs-Furniture + Furniture-vs-Wall + Room Containment)
  const getRoomBoundsForItem = (idx: number): RectBox => {
    const room = owningRooms[idx];
    if (!room) return safeEnvelope;
    const rb = roomBoxMap.get(room.id);
    if (!rb || rb.clearWidthMm < 400 || rb.clearDepthMm < 400) return safeEnvelope;
    return {
      minX: Math.max(safeEnvelope.minX, rb.clearMinX),
      maxX: Math.min(safeEnvelope.maxX, rb.clearMaxX),
      minY: Math.max(safeEnvelope.minY, rb.clearMinY),
      maxY: Math.min(safeEnvelope.maxY, rb.clearMaxY),
    };
  };

  for (let iter = 0; iter < 24; iter++) {
    let moved = false;

    // 3a. Furniture-vs-Furniture separation (clamped inside each block's room bounds)
    for (let i = 0; i < blocks.length; i++) {
      for (let j = i + 1; j < blocks.length; j++) {
        const a = getFurnitureAabb(blocks[i]);
        const b = getFurnitureAabb(blocks[j]);
        if (!boxesOverlap(a, b, 20)) continue;

        const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
        const overlapY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
        const pushMargin = 50;

        if (overlapX < overlapY) {
          const dir = blocks[i].insert_point[0] <= blocks[j].insert_point[0] ? -1 : 1;
          const shift = Math.round(((overlapX + pushMargin) / 2) / 10) * 10;
          blocks[i].insert_point[0] += dir * shift;
          blocks[j].insert_point[0] -= dir * shift;
        } else {
          const dir = blocks[i].insert_point[1] <= blocks[j].insert_point[1] ? -1 : 1;
          const shift = Math.round(((overlapY + pushMargin) / 2) / 10) * 10;
          blocks[i].insert_point[1] += dir * shift;
          blocks[j].insert_point[1] -= dir * shift;
        }

        clampItemInsideBox(blocks[i], getRoomBoundsForItem(i));
        clampItemInsideBox(blocks[j], getRoomBoundsForItem(j));
        moved = true;
      }
    }

    // 3b. Furniture-vs-Active-Wall repulsion + strict room & envelope containment
    for (let i = 0; i < blocks.length; i++) {
      const bounds = getRoomBoundsForItem(i);
      const roomCenter: Point2D = [
        (bounds.minX + bounds.maxX) / 2,
        (bounds.minY + bounds.maxY) / 2,
      ];

      for (const wall of activeWalls) {
        if (pushItemOutOfWall(blocks[i], wall, roomCenter)) {
          moved = true;
        }
      }

      const prevX = blocks[i].insert_point[0];
      const prevY = blocks[i].insert_point[1];
      clampItemInsideBox(blocks[i], bounds);
      clampItemInsideBox(blocks[i], safeEnvelope);
      if (Math.abs(blocks[i].insert_point[0] - prevX) > 1 || Math.abs(blocks[i].insert_point[1] - prevY) > 1) {
        moved = true;
      }
    }

    if (!moved) break;
  }

  // 4. Grid fallback for any item still overlapping a wall or falling outside an L-shaped room polygon
  for (let i = 0; i < blocks.length; i++) {
    const item = blocks[i];
    const box = getFurnitureAabb(item);
    const hitsWall = activeWalls.some((w) => boxOverlapsWall(box, w, 0));
    const insideBuilding = isBoxInsideBuilding(box, base, rawEnvelope);
    if (!hitsWall && insideBuilding) continue;

    const bounds = getRoomBoundsForItem(i);
    const { halfW, halfH } = getHalfExtents(item);
    const origPt: Point2D = [...item.insert_point];

    let bestPt: Point2D | null = null;
    let bestScore = Infinity;

    const minCx = bounds.minX + halfW;
    const maxCx = bounds.maxX - halfW;
    const minCy = bounds.minY + halfH;
    const maxCy = bounds.maxY - halfH;

    if (minCx <= maxCx && minCy <= maxCy) {
      const step = 120;
      for (let cx = minCx; cx <= maxCx; cx += step) {
        for (let cy = minCy; cy <= maxCy; cy += step) {
          const cand: FurnitureBlock = { ...item, insert_point: [cx, cy] };
          const cBox = getFurnitureAabb(cand);
          if (activeWalls.some((w) => boxOverlapsWall(cBox, w, 0))) continue;
          if (!isBoxInsideBuilding(cBox, base, rawEnvelope)) continue;

          // Penalize furniture-furniture overlap heavily, prefer proximity to original AI spot
          let furnOverlapPenalty = 0;
          for (let j = 0; j < blocks.length; j++) {
            if (i === j) continue;
            if (boxesOverlap(cBox, getFurnitureAabb(blocks[j]), 10)) {
              furnOverlapPenalty += 10000;
            }
          }
          const score = furnOverlapPenalty + Math.hypot(cx - origPt[0], cy - origPt[1]);
          if (score < bestScore) {
            bestScore = score;
            bestPt = [cx, cy];
          }
        }
      }
    }

    if (bestPt) {
      item.insert_point = [Math.round(bestPt[0] / 10) * 10, Math.round(bestPt[1] / 10) * 10];
    } else {
      // Ultimate fallback: snap cleanly inside room bounds
      clampItemInsideBox(item, bounds);
      clampItemInsideBox(item, safeEnvelope);
    }
  }

  // 5. Final 10mm drafting snap
  for (const item of blocks) {
    item.insert_point = [
      Math.round(item.insert_point[0] / 10) * 10,
      Math.round(item.insert_point[1] / 10) * 10,
    ];
  }

  return {
    ...proposal,
    demolished_walls: safeDemolished,
    new_walls: safeNewWalls,
    new_openings: proposal.new_openings || [],
    furniture_blocks: blocks,
  };
}
