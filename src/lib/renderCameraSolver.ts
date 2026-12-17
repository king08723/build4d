import {
  DEFAULT_SLAB_HEIGHT_MM,
  LUMINAIRE_META,
  type Beam,
  type BimDocument,
  type CeilingZone,
  type CurtainBox,
  type DesignProposal,
  type FurnitureBlock,
  type LuminairePoint,
  type Opening,
  type PavingZone,
  type Point2D,
  type RoomFunctionKind,
  type Wall,
  polygonAreaM2,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';

export type FixedRenderSlotId =
  | 'living'
  | 'dining'
  | 'master_bedroom'
  | 'bathroom'
  | 'secondary_bedroom';

export const FIXED_RENDER_SLOTS_ORDER: FixedRenderSlotId[] = [
  'living',
  'dining',
  'master_bedroom',
  'bathroom',
  'secondary_bedroom',
];

export const FIXED_SLOT_META: Record<
  FixedRenderSlotId,
  {
    label: string;
    shortCode: string;
    enLabel: string;
    focusSummary: string;
  }
> = {
  living: {
    label: '客厅',
    shortCode: '01 · LIV',
    enLabel: 'Living Room',
    focusSummary: '电视墙 · 沙发茶几 · 窗景采光',
  },
  dining: {
    label: '餐厅',
    shortCode: '02 · DIN',
    enLabel: 'Dining Room',
    focusSummary: '餐桌椅 · 餐边柜 · 空间纵深',
  },
  master_bedroom: {
    label: '主卧',
    shortCode: '03 · MBR',
    enLabel: 'Master Bedroom',
    focusSummary: '床头背景 · 双人床 · 自然窗景',
  },
  bathroom: {
    label: '卫生间',
    shortCode: '04 · BTH',
    enLabel: 'Bathroom',
    focusSummary: '浴室镜柜 · 淋浴区 · 隐墙防畸变',
  },
  secondary_bedroom: {
    label: '次卧',
    shortCode: '05 · SBR',
    enLabel: 'Secondary Bedroom',
    focusSummary: '卧床书桌 · 定制收纳 · 窗边采光',
  },
};

export interface SemanticCameraCandidate {
  /** Three.js world position in meters: [bimX/1000, eyeY, bimY/1000] */
  position: [number, number, number];
  /** Three.js world look-at target in meters: [bimX/1000, lookY, bimY/1000] */
  target: [number, number, number];
  /** Vertical FOV in degrees (strictly clamped 48..54 for architectural two-point perspective) */
  fov: number;
  /** Whether back-facing near walls between camera and room should be hidden during capture */
  hiddenWallMode: boolean;
  /** Pullback distance outside doorway/wall in mm (0 for normal interior camera) */
  retreatDistMm: number;
  /** Human-readable description of the camera logic */
  strategyNote: string;
  /** Ranking score (higher is better) */
  score: number;
}

export interface SemanticCameraPose {
  primary: SemanticCameraCandidate;
  candidates: SemanticCameraCandidate[];
  focusLabel: string;
}

export type AutoLightingMode = 'daylight_natural' | 'afternoon_golden' | 'bathroom_3500k';

export interface AutoLightingSpec {
  mode: AutoLightingMode;
  label: string;
  windowCardinalZh: string | null;
  promptZh: string;
  promptEn: string;
  /** Normalized Three.js DirectionalLight source vector [x, y, z] aligned to primary window */
  sunDirection3D: [number, number, number];
}

export interface RoomOpeningInfo {
  id: string;
  type: Opening['type'];
  center: Point2D;
  widthMm: number;
  heightMm: number;
  sillHeightMm: number;
  wallStart: Point2D;
  wallEnd: Point2D;
  /** Outward unit normal from the room interior through this opening */
  outwardNormal: Point2D;
  cardinalZh: string;
}

export interface SpaceBimContext {
  netHeightMm: number;
  wardrobeHeightMm: number;
  furniture: FurnitureBlock[];
  windows: RoomOpeningInfo[];
  doors: RoomOpeningInfo[];
  adjacentRoomLabels: string[];
  ceilingZones: CeilingZone[];
  curtainBoxes: CurtainBox[];
  luminaires: LuminairePoint[];
  pavingZone: PavingZone | null;
  beams: Beam[];
}

export interface FixedSpaceSlot {
  slotId: FixedRenderSlotId;
  slotLabel: string;
  shortCode: string;
  enLabel: string;
  focusSummary: string;
  roomId: string;
  roomLabel: string;
  areaM2: number;
  polygon: Point2D[];
  centroid: Point2D;
  widthMm: number;
  depthMm: number;
  isLdkSplit: boolean;
  useHiddenWall: boolean;
  cameraPose: SemanticCameraPose;
  lightingAuto: AutoLightingSpec;
  bimContext: SpaceBimContext;
}

interface SourceRoom {
  id: string;
  label: string;
  functionKind: RoomFunctionKind | null;
  polygon: Point2D[];
  areaM2: number;
  adjacentIds: string[];
}

const MM_TO_M = 0.001;
const EYE_HEIGHT_M = 1.38;

export function pointInPolygon2D(pt: Point2D, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function polygonBounds2D(poly: Point2D[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  if (poly.length === 0) return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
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

function pointToSegmentDistMm(pt: Point2D, a: Point2D, b: Point2D): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const wx = pt[0] - a[0];
  const wy = pt[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-6) return Math.hypot(wx, wy);
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * vx), pt[1] - (a[1] + t * vy));
}

function distToPolygonEdgesMm(pt: Point2D, poly: Point2D[]): number {
  let minD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const d = pointToSegmentDistMm(pt, poly[j], poly[i]);
    if (d < minD) minD = d;
  }
  return Number.isFinite(minD) ? minD : 0;
}

function segmentInsidePolygon(a: Point2D, b: Point2D, poly: Point2D[], steps = 10): boolean {
  for (let k = 1; k <= steps; k++) {
    const t = k / (steps + 1);
    const p: Point2D = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (!pointInPolygon2D(p, poly)) return false;
  }
  return true;
}

function segmentsIntersect2D(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const cross = (p: Point2D, q: Point2D, r: Point2D) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cross(a, b, c);
  const d2 = cross(a, b, d);
  const d3 = cross(c, d, a);
  const d4 = cross(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function segmentHitsFurnitureBox(a: Point2D, b: Point2D, fb: FurnitureBlock, padMm = 60): boolean {
  // Approximate rotated bounding box in 2D by transforming segment endpoints into block local space
  const rad = (-fb.rotation_deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const toLocal = (pt: Point2D): Point2D => {
    const dx = pt[0] - fb.insert_point[0];
    const dy = pt[1] - fb.insert_point[1];
    return [dx * cos - dy * sin, dx * sin + dy * cos];
  };
  const la = toLocal(a);
  const lb = toLocal(b);
  const hw = fb.width / 2 + padMm;
  const hd = fb.depth / 2 + padMm;

  // Slab intersection test in local AABB [-hw, hw] x [-hd, hd]
  let tmin = 0;
  let tmax = 1;
  const dx = lb[0] - la[0];
  const dy = lb[1] - la[1];

  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-6) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > tmax) return false;
      if (r > tmin) tmin = r;
    } else {
      if (r < tmin) return false;
      if (r < tmax) tmax = r;
    }
    return true;
  };

  if (
    clip(-dx, la[0] + hw) &&
    clip(dx, hw - la[0]) &&
    clip(-dy, la[1] + hd) &&
    clip(dy, hd - la[1])
  ) {
    return tmin <= tmax && tmax > 0.02 && tmin < 0.92;
  }
  return false;
}

function pointInsideFurnitureBox(pt: Point2D, fb: FurnitureBlock, padMm = 140): boolean {
  const rad = (-fb.rotation_deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = pt[0] - fb.insert_point[0];
  const dy = pt[1] - fb.insert_point[1];
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;
  return Math.abs(lx) <= fb.width / 2 + padMm && Math.abs(ly) <= fb.depth / 2 + padMm;
}

function vectorToCardinalZh(normal: Point2D, northAngleDeg: number): string {
  // In CAD coordinates: +X is East, -Y is North (screen up) when northAngleDeg === 0
  // Rotate normal by -northAngleDeg to align with true compass
  const rad = (-northAngleDeg * Math.PI) / 180;
  const nx = normal[0] * Math.cos(rad) - normal[1] * Math.sin(rad);
  const ny = normal[0] * Math.sin(rad) + normal[1] * Math.cos(rad);
  // Compass angle: 0 = North (0, -1), 90 = East (1, 0), 180 = South (0, 1), 270 = West (-1, 0)
  let deg = (Math.atan2(nx, -ny) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  if (deg >= 337.5 || deg < 22.5) return '北';
  if (deg < 67.5) return '东北';
  if (deg < 112.5) return '东';
  if (deg < 157.5) return '东南';
  if (deg < 202.5) return '南';
  if (deg < 247.5) return '西南';
  if (deg < 292.5) return '西';
  return '西北';
}

function isLivingBlock(name: string): boolean {
  return /^(SOFA_|COFFEE_TABLE_|TV_CONSOLE_)/i.test(name);
}

function isDiningBlock(name: string): boolean {
  return /^(DINING_TABLE_|DINING_BANQUETTE_|SIDEBOARD_|ISLAND_)/i.test(name);
}

function isBedBlock(name: string): boolean {
  return /^(BED_|TATAMI_)/i.test(name);
}

function isDeskBlock(name: string): boolean {
  return /^(DESK_|BOOKSHELF_)/i.test(name);
}

function isBathBlock(name: string): boolean {
  return /^(VANITY_|SHOWER_|TOILET_)/i.test(name);
}

function weightedCenter(items: Array<{ pt: Point2D; weight: number }>): Point2D | null {
  if (items.length === 0) return null;
  let sx = 0;
  let sy = 0;
  let sw = 0;
  for (const it of items) {
    sx += it.pt[0] * it.weight;
    sy += it.pt[1] * it.weight;
    sw += it.weight;
  }
  if (sw <= 0) return null;
  return [sx / sw, sy / sw];
}

function buildSourceRooms(doc: BimDocument, proposal: DesignProposal): SourceRoom[] {
  const baseRooms: SourceRoom[] = doc.base_structure.rooms
    .filter((r) => r.polygon.length >= 3)
    .map((r) => ({
      id: r.id,
      label: r.original_label,
      functionKind: null,
      polygon: r.polygon,
      areaM2: Number(polygonAreaM2(r.polygon).toFixed(1)),
      adjacentIds: r.adjacent_room_ids || [],
    }));

  if (!proposal.post_rooms || proposal.post_rooms.length === 0) {
    return baseRooms;
  }

  const baseAdjMap = new Map<string, string[]>();
  for (const br of doc.base_structure.rooms) {
    baseAdjMap.set(br.id, br.adjacent_room_ids || []);
  }

  const resolved: SourceRoom[] = [];
  const usedBaseIds = new Set<string>();

  for (const pr of proposal.post_rooms) {
    if (pr.polygon.length < 3) continue;
    const prArea = Number((pr.area_m2 > 0 ? pr.area_m2 : polygonAreaM2(pr.polygon)).toFixed(1));

    // Check which base_structure rooms have their centroid inside this post_room polygon
    const enclosedBase = baseRooms.filter((br) => {
      if (usedBaseIds.has(br.id)) return false;
      const c = polygonCentroid(br.polygon);
      return pointInPolygon2D(c, pr.polygon);
    });

    // If a reconstructed post_room flood-filled across open doorways and swallowed private
    // core spaces (bedrooms/bathrooms) together with another core space (e.g. Living + Bedrooms
    // -> 74m2 blob), expand it back into its constituent base_structure rooms.
    // Intentional public-zone LDK merges (living + dining [+ kitchen/balcony]) are PRESERVED!
    const enclosedKinds = enclosedBase.map((br) => classifyRoomKind(br));
    const distinctCoreKinds = new Set(
      enclosedKinds.filter(
        (k) => k === 'living' || k === 'dining' || k === 'ldk' || k === 'bedroom' || k === 'bathroom'
      )
    );
    const enclosedBedroomCount = enclosedKinds.filter((k) => k === 'bedroom').length;
    const enclosedBathroomCount = enclosedKinds.filter((k) => k === 'bathroom').length;
    const hasPrivateCore = enclosedBedroomCount > 0 || enclosedBathroomCount > 0;

    const isOverMergedBlob =
      enclosedBase.length >= 2 &&
      (enclosedBedroomCount >= 2 ||
        enclosedBathroomCount >= 2 ||
        (hasPrivateCore && distinctCoreKinds.size >= 2));

    if (isOverMergedBlob) {
      for (const br of enclosedBase) {
        usedBaseIds.add(br.id);
        resolved.push(br);
      }
    } else {
      for (const br of enclosedBase) usedBaseIds.add(br.id);
      resolved.push({
        id: pr.id,
        label: pr.label,
        functionKind: pr.function_kind,
        polygon: pr.polygon,
        areaM2: prArea,
        adjacentIds: baseAdjMap.get(pr.id) || enclosedBase[0]?.adjacentIds || [],
      });
    }
  }

  return resolved.length > 0 ? resolved : baseRooms;
}

function classifyRoomKind(room: SourceRoom): RoomFunctionKind {
  if (room.functionKind) return room.functionKind;
  const label = room.label;
  if (/客餐|LDK|大厅/i.test(label)) return 'ldk';
  if (/客厅|起居/i.test(label)) return 'living';
  if (/餐厅|饭厅/i.test(label)) return 'dining';
  if (/主卧|次卧|卧室|儿童房|老人房|客房|寝室/i.test(label)) return 'bedroom';
  if (/卫|浴|厕/i.test(label)) return 'bathroom';
  if (/厨/i.test(label)) return 'kitchen';
  if (/书房|办公/i.test(label)) return 'study';
  if (/阳台|露台/i.test(label)) return 'balcony';
  if (/玄关|入户/i.test(label)) return 'entry';
  if (/过道|走廊/i.test(label)) return 'corridor';
  return 'storage';
}

function collectActiveOpenings(doc: BimDocument, proposal: DesignProposal): Array<{
  op: Opening;
  wallStart: Point2D;
  wallEnd: Point2D;
  center: Point2D;
}> {
  const wallMap = new Map<string, { start: Point2D; end: Point2D }>();
  for (const w of doc.base_structure.walls) {
    wallMap.set(w.id, { start: w.start, end: w.end });
  }
  proposal.new_walls.forEach((nw, idx) => {
    const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
    wallMap.set(id, { start: nw.start, end: nw.end });
  });

  // Check demolished intervals on base walls
  const demolishedMap = new Map<string, Array<{ start: number; end: number }>>();
  for (const demo of proposal.demolished_walls) {
    const w = doc.base_structure.walls.find((item) => item.id === demo.wall_id);
    if (!w) continue;
    const len = wallLengthMm(w.start, w.end) || 1;
    const ux = (w.end[0] - w.start[0]) / len;
    const uy = (w.end[1] - w.start[1]) / len;
    const p0 = (demo.segment[0][0] - w.start[0]) * ux + (demo.segment[0][1] - w.start[1]) * uy;
    const p1 = (demo.segment[1][0] - w.start[0]) * ux + (demo.segment[1][1] - w.start[1]) * uy;
    const list = demolishedMap.get(w.id) || [];
    list.push({ start: Math.min(p0, p1), end: Math.max(p0, p1) });
    demolishedMap.set(w.id, list);
  }

  const allOps: Array<{ op: Opening; isBase: boolean }> = [
    ...doc.base_structure.openings.map((op) => ({ op, isBase: true })),
    ...proposal.new_openings.map((op) => ({ op, isBase: false })),
  ];

  const result: Array<{
    op: Opening;
    wallStart: Point2D;
    wallEnd: Point2D;
    center: Point2D;
  }> = [];

  for (const { op, isBase } of allOps) {
    const wall = wallMap.get(op.wall_id);
    if (!wall) continue;
    const len = wallLengthMm(wall.start, wall.end);
    if (len < 10) continue;
    const s0 = Math.max(0, op.offset_from_start);
    const s1 = Math.min(len, op.offset_from_start + op.width);
    if (s1 - s0 < 50) continue;

    if (isBase) {
      const demoCuts = demolishedMap.get(op.wall_id) || [];
      const isDemolished = demoCuts.some((d) => Math.min(s1, d.end) - Math.max(s0, d.start) > 20);
      if (isDemolished) continue;
    }

    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const mid = (s0 + s1) / 2;
    const center: Point2D = [wall.start[0] + ux * mid, wall.start[1] + uy * mid];
    result.push({ op, wallStart: wall.start, wallEnd: wall.end, center });
  }

  return result;
}

function findRoomOpenings(
  roomPoly: Point2D[],
  allOpenings: ReturnType<typeof collectActiveOpenings>,
  northAngleDeg: number
): { windows: RoomOpeningInfo[]; doors: RoomOpeningInfo[] } {
  const windows: RoomOpeningInfo[] = [];
  const doors: RoomOpeningInfo[] = [];

  for (const item of allOpenings) {
    const dist = distToPolygonEdgesMm(item.center, roomPoly);
    if (dist > 320) continue;

    const dx = item.wallEnd[0] - item.wallStart[0];
    const dy = item.wallEnd[1] - item.wallStart[1];
    const len = Math.hypot(dx, dy) || 1;
    // Two unit normals perpendicular to the wall
    const n1: Point2D = [-dy / len, dx / len];
    const n2: Point2D = [dy / len, -dx / len];
    const probe1: Point2D = [item.center[0] + n1[0] * 350, item.center[1] + n1[1] * 350];
    const probe2: Point2D = [item.center[0] + n2[0] * 350, item.center[1] + n2[1] * 350];
    const p1In = pointInPolygon2D(probe1, roomPoly);
    const p2In = pointInPolygon2D(probe2, roomPoly);

    // Outward normal points OUTSIDE the room polygon
    let outward: Point2D = n1;
    if (p1In && !p2In) {
      outward = n2;
    } else if (p2In && !p1In) {
      outward = n1;
    } else {
      // Fallback: away from centroid
      const c = polygonCentroid(roomPoly);
      const vx = item.center[0] - c[0];
      const vy = item.center[1] - c[1];
      outward = vx * n1[0] + vy * n1[1] >= 0 ? n1 : n2;
    }

    const info: RoomOpeningInfo = {
      id: item.op.id,
      type: item.op.type,
      center: item.center,
      widthMm: item.op.width,
      heightMm: item.op.height,
      sillHeightMm: item.op.sill_height_ld,
      wallStart: item.wallStart,
      wallEnd: item.wallEnd,
      outwardNormal: outward,
      cardinalZh: vectorToCardinalZh(outward, northAngleDeg),
    };

    if (item.op.type === 'window' || item.op.type === 'bay_window') {
      windows.push(info);
    } else {
      doors.push(info);
    }
  }

  return { windows, doors };
}

function findAdjacentRoomLabels(
  room: SourceRoom,
  allRooms: SourceRoom[]
): string[] {
  const labels = new Set<string>();
  const roomById = new Map(allRooms.map((r) => [r.id, r]));

  for (const adjId of room.adjacentIds) {
    const adj = roomById.get(adjId);
    if (adj && adj.id !== room.id) labels.add(adj.label);
  }

  // Also check geometric adjacency (shared boundary proximity <= 320mm) for reconstructed post_rooms
  if (labels.size === 0) {
    for (const other of allRooms) {
      if (other.id === room.id) continue;
      let touching = false;
      for (const pt of other.polygon) {
        if (distToPolygonEdgesMm(pt, room.polygon) <= 320) {
          touching = true;
          break;
        }
      }
      if (touching) labels.add(other.label);
    }
  }

  return Array.from(labels).slice(0, 5);
}

function resolveAutoLighting(
  slotId: FixedRenderSlotId,
  windows: RoomOpeningInfo[],
  doors: RoomOpeningInfo[]
): AutoLightingSpec {
  if (slotId === 'bathroom') {
    return {
      mode: 'bathroom_3500k',
      label: '3500K 柔和主灯 · 镜柜隐藏灯带',
      windowCardinalZh: windows[0]?.cardinalZh ?? null,
      promptZh:
        '3500K 柔和防眩室内主灯配合浴室镜柜背光隐藏灯带，光线洁净均匀、显色指数高，湿区超白长虹/防雾玻璃呈现真实通透折射与微弱水雾质感，瓷砖表面呈现细腻柔和漫反射',
      promptEn:
        'Soft 3500K neutral-warm architectural bathroom ceiling illumination paired with concealed backlit mirror-cabinet LED strip, crisp even glare-free lighting, anti-fog tempered shower glass with realistic subtle reflection, refined matte tile bounce light',
      sunDirection3D: [4, 16, 4],
    };
  }

  // Prefer largest window or balcony sliding door for daylight direction
  const primaryWin =
    [...windows].sort((a, b) => b.widthMm - a.widthMm)[0] ||
    doors.find((d) => d.type === 'sliding_door') ||
    null;

  if (primaryWin) {
    const ox = primaryWin.outwardNormal[0];
    const oz = primaryWin.outwardNormal[1];
    // Position key light outside the window shining inward at ~38° elevation
    const sunDirection3D: [number, number, number] = [ox * 18, 14, oz * 18];
    const isAfternoonWarm =
      primaryWin.cardinalZh === '西' ||
      primaryWin.cardinalZh === '西南' ||
      primaryWin.cardinalZh === '南';

    if (isAfternoonWarm) {
      return {
        mode: 'afternoon_golden',
        label: `午后暖阳（${primaryWin.cardinalZh}向采光）`,
        windowCardinalZh: primaryWin.cardinalZh,
        promptZh: `午后温润自然阳光从${primaryWin.cardinalZh}侧主采光窗斜射入室内，在地面与墙面形成柔和高级的建筑光斑与自然漫反射，空间通透明亮、空气感十足`,
        promptEn:
          'Warm late-afternoon natural sunlight streaming through the primary exterior window, casting soft architectural light beams and realistic global illumination across floor and walls, airy high-end editorial photography',
        sunDirection3D,
      };
    }

    return {
      mode: 'daylight_natural',
      label: `日间通透自然光（${primaryWin.cardinalZh}向采光）`,
      windowCardinalZh: primaryWin.cardinalZh,
      promptZh: `充沛清透的日间自然光从${primaryWin.cardinalZh}侧窗户柔和洒入室内，真实物理漫反射与柔和环境光遮蔽（AO），色彩还原精准高级，毫无生硬过曝阴影`,
      promptEn:
        'Abundant crisp natural daylight streaming evenly through the primary window, authentic global illumination and soft ambient occlusion, true-to-life material grain and balanced architectural highlights',
      sunDirection3D,
    };
  }

  return {
    mode: 'daylight_natural',
    label: '日间通透自然光',
    windowCardinalZh: null,
    promptZh:
      '明亮通透的日间漫射自然光结合柔和 3500K 隐藏线性辅助照明，空间层次清晰、光影温和自然',
    promptEn:
      'Bright diffused architectural daylight complemented by subtle 3500K recessed architectural fill lighting, clean global illumination and authentic material depth',
    sunDirection3D: [12, 18, 10],
  };
}

function sampleInteriorGrid(poly: Point2D[], grid = 15): Array<{ pt: Point2D; clearance: number }> {
  const b = polygonBounds2D(poly);
  const spanX = Math.max(100, b.maxX - b.minX);
  const spanY = Math.max(100, b.maxY - b.minY);
  const result: Array<{ pt: Point2D; clearance: number }> = [];

  const c = polygonCentroid(poly);
  if (pointInPolygon2D(c, poly)) {
    result.push({ pt: c, clearance: distToPolygonEdgesMm(c, poly) });
  }

  for (let gx = 1; gx <= grid; gx++) {
    const x = b.minX + (spanX * gx) / (grid + 1);
    for (let gy = 1; gy <= grid; gy++) {
      const y = b.minY + (spanY * gy) / (grid + 1);
      const pt: Point2D = [x, y];
      if (pointInPolygon2D(pt, poly)) {
        result.push({ pt, clearance: distToPolygonEdgesMm(pt, poly) });
      }
    }
  }
  return result;
}

function computeSemanticCameraPose(params: {
  slotId: FixedRenderSlotId;
  roomPoly: Point2D[];
  areaM2: number;
  useHiddenWall: boolean;
  roomFurniture: FurnitureBlock[];
  allProposalFurniture: FurnitureBlock[];
  windows: RoomOpeningInfo[];
  doors: RoomOpeningInfo[];
  allRooms: SourceRoom[];
  isLdkSplit: boolean;
  livingCenterHint: Point2D | null;
  diningCenterHint: Point2D | null;
}): SemanticCameraPose {
  const {
    slotId,
    roomPoly,
    useHiddenWall,
    roomFurniture,
    windows,
    doors,
    isLdkSplit,
    livingCenterHint,
    diningCenterHint,
  } = params;

  const centroid = polygonCentroid(roomPoly);
  const tallCabinets = roomFurniture.filter((fb) => Boolean(getBlockDefinition(fb.block_name)?.isTallCabinet));
  const interiorSamples = sampleInteriorGrid(roomPoly, 15);
  const widestInterior =
    interiorSamples.reduce(
      (best, cur) => (cur.clearance > best.clearance ? cur : best),
      interiorSamples[0] || { pt: centroid, clearance: 300 }
    );

  // -------------------------------------------------------------------------
  // 1. Determine Semantic Focus Target (2D mm) per fixed slot
  // -------------------------------------------------------------------------
  let focusPt: Point2D = widestInterior.pt;
  let focusLabel = FIXED_SLOT_META[slotId].focusSummary;

  if (slotId === 'living') {
    const tv = roomFurniture.filter((fb) => /^TV_CONSOLE_/i.test(fb.block_name));
    const sofas = roomFurniture.filter((fb) => /^SOFA_/i.test(fb.block_name));
    const coffee = roomFurniture.filter((fb) => /^COFFEE_TABLE_/i.test(fb.block_name));
    const weighted: Array<{ pt: Point2D; weight: number }> = [
      ...tv.map((f) => ({ pt: f.insert_point, weight: 2.2 })),
      ...sofas.map((f) => ({ pt: f.insert_point, weight: 1.8 })),
      ...coffee.map((f) => ({ pt: f.insert_point, weight: 1.4 })),
    ];
    if (weighted.length > 0) {
      focusPt = weightedCenter(weighted) || focusPt;
      focusLabel = '电视墙 + 沙发茶几组';
    } else if (livingCenterHint) {
      focusPt = livingCenterHint;
    }
  } else if (slotId === 'dining') {
    const tables = roomFurniture.filter((fb) => /^(DINING_TABLE_|DINING_BANQUETTE_)/i.test(fb.block_name));
    const sideboards = roomFurniture.filter((fb) => /^(SIDEBOARD_|ISLAND_)/i.test(fb.block_name));
    const weighted: Array<{ pt: Point2D; weight: number }> = [
      ...tables.map((f) => ({ pt: f.insert_point, weight: 2.4 })),
      ...sideboards.map((f) => ({ pt: f.insert_point, weight: 1.3 })),
    ];
    if (weighted.length > 0) {
      focusPt = weightedCenter(weighted) || focusPt;
      focusLabel = '餐桌椅 + 餐边柜';
    } else if (diningCenterHint) {
      focusPt = diningCenterHint;
    }
  } else if (slotId === 'master_bedroom') {
    const beds = roomFurniture.filter((fb) => isBedBlock(fb.block_name));
    const primaryWin = windows[0];
    const weighted: Array<{ pt: Point2D; weight: number }> = beds.map((f) => ({
      pt: f.insert_point,
      weight: 2.6,
    }));
    if (primaryWin) {
      weighted.push({ pt: primaryWin.center, weight: 0.55 });
    }
    if (weighted.length > 0) {
      focusPt = weightedCenter(weighted) || focusPt;
      focusLabel = '双人床头背景墙 + 窗景采光';
    }
  } else if (slotId === 'bathroom') {
    const vanities = roomFurniture.filter((fb) => /^VANITY_/i.test(fb.block_name));
    const showers = roomFurniture.filter((fb) => /^SHOWER_/i.test(fb.block_name));
    const toilets = roomFurniture.filter((fb) => /^TOILET_/i.test(fb.block_name));
    const weighted: Array<{ pt: Point2D; weight: number }> = [
      ...vanities.map((f) => ({ pt: f.insert_point, weight: 2.4 })),
      ...showers.map((f) => ({ pt: f.insert_point, weight: 1.5 })),
      ...toilets.map((f) => ({ pt: f.insert_point, weight: 1.0 })),
    ];
    if (weighted.length > 0) {
      focusPt = weightedCenter(weighted) || focusPt;
      focusLabel = '浴室柜/镜柜 + 淋浴区/马桶';
    }
  } else if (slotId === 'secondary_bedroom') {
    const beds = roomFurniture.filter((fb) => isBedBlock(fb.block_name));
    const desks = roomFurniture.filter((fb) => isDeskBlock(fb.block_name));
    const primaryWin = windows[0];
    const weighted: Array<{ pt: Point2D; weight: number }> = [
      ...beds.map((f) => ({ pt: f.insert_point, weight: 2.2 })),
      ...desks.map((f) => ({ pt: f.insert_point, weight: 1.4 })),
    ];
    if (primaryWin) {
      weighted.push({ pt: primaryWin.center, weight: 0.45 });
    }
    if (weighted.length > 0) {
      focusPt = weightedCenter(weighted) || focusPt;
      focusLabel = '次卧床 + 书桌/收纳';
    }
  }

  // -------------------------------------------------------------------------
  // 2. Build Ranked Candidate Viewpoints (All strictly 1.38m equal-height 2-point)
  // -------------------------------------------------------------------------
  const candidates: SemanticCameraCandidate[] = [];
  const primaryWin = [...windows].sort((a, b) => b.widthMm - a.widthMm)[0] || null;
  const primaryDoor = doors.find((d) => d.type === 'door' || d.type === 'sliding_door') || doors[0] || null;

  // Helper to push a scored candidate
  const pushCandidate = (
    camPt: Point2D,
    targetPt: Point2D,
    fov: number,
    hiddenWallMode: boolean,
    retreatDistMm: number,
    strategyNote: string,
    score: number
  ) => {
    const clampedFov = Math.max(48, Math.min(54, fov));
    candidates.push({
      position: [camPt[0] * MM_TO_M, EYE_HEIGHT_M, camPt[1] * MM_TO_M],
      target: [targetPt[0] * MM_TO_M, EYE_HEIGHT_M, targetPt[1] * MM_TO_M],
      fov: clampedFov,
      hiddenWallMode,
      retreatDistMm,
      strategyNote,
      score,
    });
  };

  // A. Hidden-wall cutaway candidates (mandatory for bathroom, also generated for compact <8㎡ secondary bedroom)
  if (useHiddenWall) {
    const retreatDistances = slotId === 'bathroom' ? [1000, 850, 1200] : [900, 1050];
    const baseFov = slotId === 'bathroom' ? 53 : 51;

    if (primaryDoor) {
      // Pull camera outside the doorway along outwardNormal + slight diagonal offsets (±18°)
      const [ox, oy] = primaryDoor.outwardNormal;
      const baseAngles = [0, 18, -18];
      for (const dist of retreatDistances) {
        for (const deg of baseAngles) {
          const rad = (deg * Math.PI) / 180;
          const rx = ox * Math.cos(rad) - oy * Math.sin(rad);
          const ry = ox * Math.sin(rad) + oy * Math.cos(rad);
          const camPt: Point2D = [
            primaryDoor.center[0] + rx * dist,
            primaryDoor.center[1] + ry * dist,
          ];
          const viewDist = Math.hypot(focusPt[0] - camPt[0], focusPt[1] - camPt[1]);
          const blockedByCab = tallCabinets.some((cab) => segmentHitsFurnitureBox(camPt, focusPt, cab, 40));
          const bonus =
            (dist === 1000 || dist === 900 ? 40 : 20) +
            (deg === 0 ? 18 : 10) +
            (viewDist >= 1600 && viewDist <= 4200 ? 35 : 0) -
            (blockedByCab ? 140 : 0);

          pushCandidate(
            camPt,
            focusPt,
            baseFov,
            true,
            dist,
            `隐墙机位：门外退距 ${(dist / 1000).toFixed(2)}m${deg === 0 ? '正对' : '斜角'}取景，消除小空间畸变`,
            500 + bonus
          );
        }
      }
    }

    // Also synthesize opposite-wall cutaway fallback (in case doorway is missing or obstructed)
    const b = polygonBounds2D(roomPoly);
    const corners: Point2D[] = [
      [b.minX - 950, b.minY - 400],
      [b.maxX + 950, b.minY - 400],
      [b.minX - 950, b.maxY + 400],
      [b.maxX + 950, b.maxY + 400],
    ];
    for (const corner of corners) {
      const dist = Math.hypot(focusPt[0] - corner[0], focusPt[1] - corner[1]);
      if (dist < 1400 || dist > 5500) continue;
      const blocked = tallCabinets.some((cab) => segmentHitsFurnitureBox(corner, focusPt, cab, 40));
      pushCandidate(
        corner,
        focusPt,
        baseFov,
        true,
        950,
        '隐墙备选机位：外退 0.95m 对角线剖切取景',
        320 - (blocked ? 120 : 0)
      );
    }
  }

  // B. Interior semantic candidates (primary for living / dining / master_bedroom / >=8㎡ secondary_bedroom)
  if (slotId !== 'bathroom') {
    const sofaPt = roomFurniture.find((f) => /^SOFA_/i.test(f.block_name))?.insert_point || null;
    const tvPt = roomFurniture.find((f) => /^TV_CONSOLE_/i.test(f.block_name))?.insert_point || null;
    const balconyOpening =
      doors.find((d) => d.type === 'sliding_door') || primaryWin || null;

    // For bedrooms: add explicit doorway-interior diagonal candidates (stay close to doorway for wider framing & ceiling visibility)
    if ((slotId === 'master_bedroom' || slotId === 'secondary_bedroom') && primaryDoor) {
      const inward: Point2D = [-primaryDoor.outwardNormal[0], -primaryDoor.outwardNormal[1]];
      const tangent: Point2D = [-inward[1], inward[0]];
      const offsets: Array<[number, number]> = [
        [280, 0],
        [360, 260],
        [360, -260],
        [520, 420],
        [520, -420],
      ];
      for (const [fwd, side] of offsets) {
        const pt: Point2D = [
          primaryDoor.center[0] + inward[0] * fwd + tangent[0] * side,
          primaryDoor.center[1] + inward[1] * fwd + tangent[1] * side,
        ];
        if (!pointInPolygon2D(pt, roomPoly)) continue;
        const clearance = distToPolygonEdgesMm(pt, roomPoly);
        if (clearance < 220) continue;
        if (tallCabinets.some((cab) => pointInsideFurnitureBox(pt, cab, 140))) continue;
        const blockedByCab = tallCabinets.some((cab) => segmentHitsFurnitureBox(pt, focusPt, cab, 40));
        const dist = Math.hypot(focusPt[0] - pt[0], focusPt[1] - pt[1]);
        if (dist < 1100) continue;

        let winScore = 0;
        if (primaryWin) {
          const vLen = dist || 1;
          const vx = (focusPt[0] - pt[0]) / vLen;
          const vy = (focusPt[1] - pt[1]) / vLen;
          const wx = primaryWin.center[0] - pt[0];
          const wy = primaryWin.center[1] - pt[1];
          const wLen = Math.hypot(wx, wy) || 1;
          const cosA = (vx * wx + vy * wy) / wLen;
          if (cosA > 0.3) winScore = cosA * 95;
        }

        // Penalize cramped <2.15m shots so deeper corner viewpoints win when the doorway sits right next to the bed
        const crampedPenalty = dist < 2150 ? (2150 - dist) * 0.22 : 0;

        pushCandidate(
          pt,
          focusPt,
          54,
          false,
          0,
          '门洞内侧对角线机位，避开衣柜遮挡并纳入窗景与吊顶',
          360 + winScore + Math.min(dist, 3400) * 0.05 - crampedPenalty - (blockedByCab ? 220 : 0)
        );
      }
    }

    // Score all interior grid samples
    const minClearance = Math.min(340, widestInterior.clearance * 0.5);
    for (const sample of interiorSamples) {
      if (sample.clearance < minClearance) continue;
      if (tallCabinets.some((cab) => pointInsideFurnitureBox(sample.pt, cab, 140))) continue;

      const dx = focusPt[0] - sample.pt[0];
      const dy = focusPt[1] - sample.pt[1];
      const dist = Math.hypot(dx, dy);
      if (dist < 1200) continue;
      if (!segmentInsidePolygon(sample.pt, focusPt, roomPoly, 8)) continue;

      const blockedByCab = tallCabinets.some((cab) =>
        segmentHitsFurnitureBox(sample.pt, focusPt, cab, 40)
      );
      if (blockedByCab) continue;

      const vx = dx / dist;
      const vy = dy / dist;

      // Ideal viewing distance per room type
      const idealDist = slotId === 'living' ? 3500 : slotId === 'dining' ? 2900 : 2700;
      const distScore = 140 - Math.min(140, Math.abs(dist - idealDist) * 0.045);
      const clearanceScore = Math.min(sample.clearance, 750) * 0.12;
      let semanticScore = distScore + clearanceScore;
      let note = '室内等高对角线两点透视机位';

      if (slotId === 'living') {
        // Prefer diagonal framing of BOTH sofa and TV wall, plus window/balcony visibility
        if (sofaPt && tvPt) {
          const sdx = sofaPt[0] - sample.pt[0];
          const sdy = sofaPt[1] - sample.pt[1];
          const tdx = tvPt[0] - sample.pt[0];
          const tdy = tvPt[1] - sample.pt[1];
          const sLen = Math.hypot(sdx, sdy) || 1;
          const tLen = Math.hypot(tdx, tdy) || 1;
          const cosSofa = (vx * sdx + vy * sdy) / sLen;
          const cosTv = (vx * tdx + vy * tdy) / tLen;
          // Both sofa and TV should be in forward frustum
          if (cosSofa > 0.45 && cosTv > 0.45) {
            semanticScore += 110;
          }
          // Prefer standing near the living-dining transition (along axis perpendicular to sofa->TV)
          const stx = tvPt[0] - sofaPt[0];
          const sty = tvPt[1] - sofaPt[1];
          const stLen = Math.hypot(stx, sty) || 1;
          const crossAxis = Math.abs(vx * (stx / stLen) + vy * (sty / stLen));
          // CrossAxis near 0 means looking diagonally/along the room rather than staring straight into a wall
          semanticScore += (1 - crossAxis) * 85;
          note = '客餐厅过渡口/阳台斜角对角线机位，兼顾沙发、茶几与电视墙';
        }
        if (diningCenterHint && isLdkSplit) {
          // Slight bonus for standing closer to the living-dining transition zone
          const dToDining = Math.hypot(
            sample.pt[0] - diningCenterHint[0],
            sample.pt[1] - diningCenterHint[1]
          );
          if (dToDining < 3600) semanticScore += 45;
        }
        if (balconyOpening) {
          const bx = balconyOpening.center[0] - sample.pt[0];
          const by = balconyOpening.center[1] - sample.pt[1];
          const bLen = Math.hypot(bx, by) || 1;
          const cosBalc = (vx * bx + vy * by) / bLen;
          if (cosBalc > 0.25) semanticScore += cosBalc * 75;
        }
      } else if (slotId === 'dining') {
        // Prefer standing on the living room side (LDK) or entry side looking diagonally across dining table
        if (livingCenterHint && isLdkSplit) {
          const dToLiving = Math.hypot(
            sample.pt[0] - livingCenterHint[0],
            sample.pt[1] - livingCenterHint[1]
          );
          const focusToLiving = Math.hypot(
            focusPt[0] - livingCenterHint[0],
            focusPt[1] - livingCenterHint[1]
          );
          if (dToLiving < focusToLiving) {
            semanticScore += 95;
            note = '客厅侧斜向餐厅机位，兼顾餐桌椅、餐边柜与空间纵深';
          }
        }
        if (primaryDoor) {
          const dToDoor = Math.hypot(
            sample.pt[0] - primaryDoor.center[0],
            sample.pt[1] - primaryDoor.center[1]
          );
          if (dToDoor < 2400) semanticScore += 40;
        }
      } else if (slotId === 'master_bedroom' || slotId === 'secondary_bedroom') {
        if (primaryDoor) {
          const dToDoor = Math.hypot(
            sample.pt[0] - primaryDoor.center[0],
            sample.pt[1] - primaryDoor.center[1]
          );
          semanticScore += Math.max(0, 90 - dToDoor * 0.03);
        }
        if (primaryWin) {
          const wx = primaryWin.center[0] - sample.pt[0];
          const wy = primaryWin.center[1] - sample.pt[1];
          const wLen = Math.hypot(wx, wy) || 1;
          const cosWin = (vx * wx + vy * wy) / wLen;
          if (cosWin > 0.25) semanticScore += cosWin * 80;
        }
        note = '门口斜角对角线机位，锁定床头背景墙与窗景采光';
      }

      const fov = slotId === 'dining' ? 53 : 54;
      pushCandidate(sample.pt, focusPt, fov, false, 0, note, semanticScore);
    }
  }

  // Sort candidates descending by score and deduplicate spatially close viewpoints (< 450mm)
  candidates.sort((a, b) => b.score - a.score);
  const pruned: SemanticCameraCandidate[] = [];
  for (const cand of candidates) {
    const tooClose = pruned.some(
      (p) =>
        p.hiddenWallMode === cand.hiddenWallMode &&
        Math.hypot(p.position[0] - cand.position[0], p.position[2] - cand.position[2]) < 0.45
    );
    if (!tooClose) {
      pruned.push(cand);
      if (pruned.length >= 6) break;
    }
  }

  // Absolute fallback if polygon is tiny/degenerate
  if (pruned.length === 0) {
    const fallbackCam: Point2D = [widestInterior.pt[0] - 900, widestInterior.pt[1] + 900];
    pruned.push({
      position: [fallbackCam[0] * MM_TO_M, EYE_HEIGHT_M, fallbackCam[1] * MM_TO_M],
      target: [focusPt[0] * MM_TO_M, EYE_HEIGHT_M, focusPt[1] * MM_TO_M],
      fov: 52,
      hiddenWallMode: useHiddenWall,
      retreatDistMm: useHiddenWall ? 950 : 0,
      strategyNote: useHiddenWall ? '隐墙保底机位' : '室内等高两点透视保底机位',
      score: 1,
    });
  }

  return {
    primary: pruned[0],
    candidates: pruned,
    focusLabel,
  };
}

/**
 * Maps a finalized BIM proposal to the 5 fixed residential presentation slots:
 * 1. Living (客厅)  2. Dining (餐厅)  3. Master Bedroom (主卧)
 * 4. Bathroom (卫生间)  5. Secondary Bedroom (次卧)
 *
 * Rules:
 * - Supports LDK merged polygons by automatically splitting Living & Dining cameras from sofa/TV vs dining-table coordinates.
 * - Multi-bedroom / multi-bath: selects Master + largest Secondary bedroom, and largest Bathroom.
 * - Missing spaces: strictly SKIPPED (never substituted with kitchen / study / balcony).
 */
export function mapFixedRenderSlots(
  doc: BimDocument,
  proposal: DesignProposal,
  wardrobeHeightMm = 2400
): FixedSpaceSlot[] {
  const sourceRooms = buildSourceRooms(doc, proposal);
  if (sourceRooms.length === 0) return [];

  const slabHeightMm = doc.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
  const floorBuildupMm = doc.meta.floor_buildup_mm ?? 50;
  const netHeightMm = Math.max(2200, slabHeightMm - floorBuildupMm);
  const northAngleDeg = doc.meta.north_angle_deg ?? 0;

  const allOpenings = collectActiveOpenings(doc, proposal);

  // Classify rooms
  const ldkRooms: SourceRoom[] = [];
  const livingRooms: SourceRoom[] = [];
  const diningRooms: SourceRoom[] = [];
  const bedroomRooms: SourceRoom[] = [];
  const bathroomRooms: SourceRoom[] = [];

  for (const rm of sourceRooms) {
    const kind = classifyRoomKind(rm);
    if (kind === 'ldk') {
      ldkRooms.push(rm);
    } else if (kind === 'living') {
      livingRooms.push(rm);
    } else if (kind === 'dining') {
      diningRooms.push(rm);
    } else if (kind === 'bedroom') {
      bedroomRooms.push(rm);
    } else if (kind === 'bathroom') {
      bathroomRooms.push(rm);
    }
  }

  // Sort by area descending for deterministic multi-room selection
  ldkRooms.sort((a, b) => b.areaM2 - a.areaM2);
  livingRooms.sort((a, b) => b.areaM2 - a.areaM2);
  diningRooms.sort((a, b) => b.areaM2 - a.areaM2);
  bathroomRooms.sort((a, b) => {
    const aMain = /主卫/.test(a.label) ? 1 : 0;
    const bMain = /主卫/.test(b.label) ? 1 : 0;
    if (aMain !== bMain) return bMain - aMain;
    return b.areaM2 - a.areaM2;
  });

  // Master bedroom: prefer explicit "主卧" label, then largest area
  const sortedBedrooms = [...bedroomRooms].sort((a, b) => {
    const aMaster = /主卧/.test(a.label) ? 1 : 0;
    const bMaster = /主卧/.test(b.label) ? 1 : 0;
    if (aMaster !== bMaster) return bMaster - aMaster;
    return b.areaM2 - a.areaM2;
  });

  const selectedLiving = livingRooms[0] || ldkRooms[0] || null;
  let selectedDining = diningRooms[0] || null;
  let isLdkSplit = false;

  // LDK auto-split detection:
  // If there is no dedicated dining room, check if the living/LDK room is labeled LDK/客餐
  // OR contains dining furniture blocks (DINING_TABLE / ISLAND / SIDEBOARD)
  if (!selectedDining && selectedLiving) {
    const furnInLiving = proposal.furniture_blocks.filter((fb) =>
      pointInPolygon2D(fb.insert_point, selectedLiving.polygon)
    );
    const hasDiningFurniture = furnInLiving.some((fb) => isDiningBlock(fb.block_name));
    const isExplicitLdk =
      classifyRoomKind(selectedLiving) === 'ldk' || /客餐|LDK/i.test(selectedLiving.label);
    if (isExplicitLdk || hasDiningFurniture) {
      selectedDining = selectedLiving;
      isLdkSplit = true;
    }
  }

  const selectedMaster = sortedBedrooms[0] || null;
  const selectedSecondary = sortedBedrooms[1] || null;
  const selectedBathroom = bathroomRooms[0] || null;

  // Compute LDK sub-zone center hints when living & dining share the same LDK polygon
  let livingCenterHint: Point2D | null = null;
  let diningCenterHint: Point2D | null = null;
  if (isLdkSplit && selectedLiving) {
    const furnInLdk = proposal.furniture_blocks.filter((fb) =>
      pointInPolygon2D(fb.insert_point, selectedLiving.polygon)
    );
    const livBlocks = furnInLdk.filter((fb) => isLivingBlock(fb.block_name));
    const dinBlocks = furnInLdk.filter((fb) => isDiningBlock(fb.block_name));

    if (livBlocks.length > 0) {
      livingCenterHint = weightedCenter(livBlocks.map((f) => ({ pt: f.insert_point, weight: 1 })));
    }
    if (dinBlocks.length > 0) {
      diningCenterHint = weightedCenter(dinBlocks.map((f) => ({ pt: f.insert_point, weight: 1 })));
    }

    // Geometric fallback split along the LDK's longer axis if furniture blocks are missing
    if (!livingCenterHint || !diningCenterHint) {
      const b = polygonBounds2D(selectedLiving.polygon);
      const w = b.maxX - b.minX;
      const h = b.maxY - b.minY;
      const cx = (b.minX + b.maxX) / 2;
      const cy = (b.minY + b.maxY) / 2;
      if (h >= w) {
        livingCenterHint = livingCenterHint || [cx, b.minY + h * 0.3];
        diningCenterHint = diningCenterHint || [cx, b.minY + h * 0.72];
      } else {
        livingCenterHint = livingCenterHint || [b.minX + w * 0.3, cy];
        diningCenterHint = diningCenterHint || [b.minX + w * 0.72, cy];
      }
    }
  }

  const slotAssignments: Array<{ slotId: FixedRenderSlotId; room: SourceRoom }> = [];
  if (selectedLiving) slotAssignments.push({ slotId: 'living', room: selectedLiving });
  if (selectedDining) slotAssignments.push({ slotId: 'dining', room: selectedDining });
  if (selectedMaster) slotAssignments.push({ slotId: 'master_bedroom', room: selectedMaster });
  if (selectedBathroom) slotAssignments.push({ slotId: 'bathroom', room: selectedBathroom });
  if (selectedSecondary) slotAssignments.push({ slotId: 'secondary_bedroom', room: selectedSecondary });

  const resolvedSlots: FixedSpaceSlot[] = [];

  for (const { slotId, room } of slotAssignments) {
    const meta = FIXED_SLOT_META[slotId];
    const b = polygonBounds2D(room.polygon);
    const widthMm = Math.round(b.maxX - b.minX);
    const depthMm = Math.round(b.maxY - b.minY);
    const centroid = polygonCentroid(room.polygon);
    const useHiddenWall =
      slotId === 'bathroom' || (slotId === 'secondary_bedroom' && room.areaM2 < 8);

    const allRoomFurniture = proposal.furniture_blocks.filter((fb) =>
      pointInPolygon2D(fb.insert_point, room.polygon)
    );

    // For LDK split, filter slot-relevant furniture for prompt clarity while keeping full list for occlusion
    const slotFurniture =
      isLdkSplit && (slotId === 'living' || slotId === 'dining')
        ? allRoomFurniture.filter((fb) =>
            slotId === 'living'
              ? isLivingBlock(fb.block_name) || !isDiningBlock(fb.block_name)
              : isDiningBlock(fb.block_name) || !isLivingBlock(fb.block_name)
          )
        : allRoomFurniture;

    const { windows: directWindows, doors } = findRoomOpenings(
      room.polygon,
      allOpenings,
      northAngleDeg
    );
    const adjacentRoomLabels = findAdjacentRoomLabels(room, sourceRooms);

    // When living/dining has no direct exterior window or balcony sliding door (e.g. balcony wall
    // was demolished to merge balcony into living room in Proposal B), inherit exterior windows
    // from adjacent balcony spaces so daylight direction and camera framing stay physically accurate.
    let windows = directWindows;
    if (
      (slotId === 'living' || slotId === 'dining') &&
      directWindows.length === 0 &&
      !doors.some((d) => d.type === 'sliding_door')
    ) {
      const inherited: RoomOpeningInfo[] = [];
      for (const other of sourceRooms) {
        if (other.id === room.id || classifyRoomKind(other) !== 'balcony') continue;
        const isAdjById = room.adjacentIds.includes(other.id) || other.adjacentIds.includes(room.id);
        const isAdjByGeo = other.polygon.some((pt) => distToPolygonEdgesMm(pt, room.polygon) <= 320);
        if (!isAdjById && !isAdjByGeo) continue;
        const balcOpenings = findRoomOpenings(other.polygon, allOpenings, northAngleDeg);
        for (const w of balcOpenings.windows) {
          if (!inherited.some((ex) => ex.id === w.id)) {
            inherited.push(w);
          }
        }
      }
      if (inherited.length > 0) {
        windows = inherited;
      }
    }

    // Construction plan data for this room (match by room_id, room_label, or geometric containment)
    const ceilingZones = (proposal.ceiling_plan?.zones || []).filter(
      (z) =>
        z.room_id === room.id ||
        z.room_label === room.label ||
        (z.polygon.length >= 3 && pointInPolygon2D(centroid, z.polygon))
    );
    const winIds = new Set(windows.map((w) => w.id));
    const doorIds = new Set(doors.map((d) => d.id));
    const curtainBoxes = (proposal.ceiling_plan?.curtain_boxes || []).filter(
      (cb) => winIds.has(cb.opening_id) || doorIds.has(cb.opening_id)
    );
    const luminaires = (proposal.ceiling_plan?.luminaires || []).filter(
      (lum) => lum.room_id === room.id || pointInPolygon2D(lum.position, room.polygon)
    );
    const pavingZone =
      proposal.paving_plan?.zones.find(
        (z) =>
          z.room_id === room.id ||
          z.room_label === room.label ||
          (z.polygon.length >= 3 && pointInPolygon2D(centroid, z.polygon))
      ) || null;

    const beams = doc.base_structure.beams.filter((bm) => {
      const mid: Point2D = [(bm.start[0] + bm.end[0]) / 2, (bm.start[1] + bm.end[1]) / 2];
      return (
        pointInPolygon2D(mid, room.polygon) ||
        distToPolygonEdgesMm(mid, room.polygon) <= 260
      );
    });

    const lightingAuto = resolveAutoLighting(slotId, windows, doors);
    const cameraPose = computeSemanticCameraPose({
      slotId,
      roomPoly: room.polygon,
      areaM2: room.areaM2,
      useHiddenWall,
      roomFurniture: allRoomFurniture,
      allProposalFurniture: proposal.furniture_blocks,
      windows,
      doors,
      allRooms: sourceRooms,
      isLdkSplit: isLdkSplit && (slotId === 'living' || slotId === 'dining'),
      livingCenterHint,
      diningCenterHint,
    });

    resolvedSlots.push({
      slotId,
      slotLabel: meta.label,
      shortCode: meta.shortCode,
      enLabel: meta.enLabel,
      focusSummary: cameraPose.focusLabel,
      roomId: room.id,
      roomLabel: room.label,
      areaM2: room.areaM2,
      polygon: room.polygon,
      centroid,
      widthMm,
      depthMm,
      isLdkSplit: isLdkSplit && (slotId === 'living' || slotId === 'dining'),
      useHiddenWall,
      cameraPose,
      lightingAuto,
      bimContext: {
        netHeightMm,
        wardrobeHeightMm,
        furniture: slotFurniture,
        windows,
        doors,
        adjacentRoomLabels,
        ceilingZones,
        curtainBoxes,
        luminaires,
        pavingZone,
        beams,
      },
    });
  }

  return resolvedSlots;
}

/**
 * Helper used by Three.js hidden-wall cutaway:
 * Determines whether a wall segment [a, b] in 2D mm sits between the exterior camera and the target
 * (blocking the view into the room) and should be temporarily hidden during capture.
 */
export function shouldHideWallForCutaway(
  wallStart: Point2D,
  wallEnd: Point2D,
  camPosMm: Point2D,
  targetPosMm: Point2D,
  roomPoly: Point2D[]
): boolean {
  // 1. Direct intersection between camera->target sightline and wall segment
  if (segmentsIntersect2D(camPosMm, targetPosMm, wallStart, wallEnd)) {
    return true;
  }

  // 2. Also hide any wall segment belonging to the same near boundary face (within 260mm of the camera-to-room entry)
  const mid: Point2D = [(wallStart[0] + wallEnd[0]) / 2, (wallStart[1] + wallEnd[1]) / 2];
  const vx = targetPosMm[0] - camPosMm[0];
  const vy = targetPosMm[1] - camPosMm[1];
  const viewLen = Math.hypot(vx, vy) || 1;
  const ux = vx / viewLen;
  const uy = vy / viewLen;

  // Project wall midpoint onto view ray
  const mx = mid[0] - camPosMm[0];
  const my = mid[1] - camPosMm[1];
  const along = mx * ux + my * uy;
  const perp = Math.abs(-mx * uy + my * ux);

  // If the wall is strictly in front of the camera, closer than 62% of the distance to target,
  // and close to the viewing corridor, and is on/near the room boundary -> hide it
  if (along > 50 && along < viewLen * 0.62 && perp < 1600) {
    const onRoomBoundary =
      distToPolygonEdgesMm(mid, roomPoly) <= 280 ||
      distToPolygonEdgesMm(wallStart, roomPoly) <= 280 ||
      distToPolygonEdgesMm(wallEnd, roomPoly) <= 280;
    if (onRoomBoundary) {
      return true;
    }
  }

  return false;
}

/**
 * Formats luminaire inventory in a room into a concise architectural specification string.
 */
export function summarizeRoomLuminaires(luminaires: LuminairePoint[]): string {
  if (luminaires.length === 0) return '无主灯防眩筒灯与暗藏线性灯带组合照明';
  const counts = new Map<string, number>();
  for (const lum of luminaires) {
    const meta = LUMINAIRE_META[lum.kind];
    const key = meta ? `${meta.label}(${lum.watt_spec || meta.defaultWattSpec})` : lum.label;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([k, count]) => (count > 1 ? `${k} ×${count}` : k))
    .join('、');
}

/**
 * Utility exported for testing wall-length sanity.
 */
export function getWallSpanLengthMm(w: Wall): number {
  return wallLengthMm(w.start, w.end);
}
