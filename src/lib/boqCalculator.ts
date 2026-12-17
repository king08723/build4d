import {
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BaseStructure,
  type BimDocument,
  type DesignProposal,
  type FurnitureBlock,
  type NewWall,
  type Opening,
  type PavingZone,
  type Point2D,
  type PostRenovationRoom,
  type RoomFunctionKind,
  polygonAreaM2,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import {
  classifyRoomFunction,
  isWetRoomFunction,
  pointInPolygon2D,
  reconstructPostRenovationRooms,
} from './roomTopology';
import {
  getDemolishedWallSegments,
  isOpeningDemolished,
} from './wallGeometry';

// ============================================================================
// BIM BOQ (Bill of Quantities) Type Definitions
// ============================================================================

export type BoqCategoryId =
  | 'demolition_masonry'
  | 'wall_ceiling_finish'
  | 'floor_waterproof'
  | 'custom_millwork'
  | 'mep_lighting';

export type BoqPricingTier = 'economy' | 'standard' | 'premium';

export interface BoqCategoryMeta {
  id: BoqCategoryId;
  code: string;
  label: string;
  shortLabel: string;
  description: string;
}

export const BOQ_CATEGORIES: BoqCategoryMeta[] = [
  {
    id: 'demolition_masonry',
    code: '01',
    label: '拆改与砌筑工程',
    shortLabel: '拆改砌筑',
    description: '非承重墙拆除、建渣清运、新建隔墙（已扣门洞）与新开门套',
  },
  {
    id: 'wall_ceiling_finish',
    code: '02',
    label: '墙顶面涂装与吊顶',
    shortLabel: '墙顶涂装',
    description: '墙面腻子乳胶漆（周长×净高−门窗洞口）、厨卫墙砖及石膏板/铝扣板吊顶',
  },
  {
    id: 'floor_waterproof',
    code: '03',
    label: '地面铺贴、防水与踢脚线',
    shortLabel: '地面防水',
    description: '客餐厅瓷砖、卧室木地板、厨卫防滑砖与防水、过门石及踢脚线总米数',
  },
  {
    id: 'custom_millwork',
    code: '04',
    label: '全屋定制工程',
    shortLabel: '全屋定制',
    description: '定制橱柜延米、通顶衣柜与玄关/餐边/书柜投影面积及浴室柜',
  },
  {
    id: 'mep_lighting',
    code: '05',
    label: '水电点位与灯具安装',
    shortLabel: '水电灯具',
    description: '联动 A-05 水电点位与 A-07 灯具清册统计安装工程量',
  },
];

export interface BoqCalculationSettings {
  /** Structural slab soffit height (mm), synced with doc.meta.slab_height_mm */
  slabHeightMm: number;
  /** Finished floor buildup thickness (mm), synced with doc.meta.floor_buildup_mm */
  floorBuildupMm: number;
  /** Custom tall wardrobe / cabinet height (mm), e.g. 2400~2800 */
  wardrobeHeightMm: number;
  /** Bathroom wall waterproofing height (mm), typically 1800 or 2400 */
  bathWaterproofHeightMm: number;
  /** Kitchen / balcony wall waterproofing upturn height (mm), typically 300 */
  wetUpturnHeightMm: number;
  /** Automatically deduct floor-to-ceiling wardrobe/cabinet widths from skirting length */
  deductSkirtingBehindTallCabinets: boolean;
  /** Include MEP & Lighting category in BOQ & total budget */
  includeMepAndLighting: boolean;
  /** Management & site supervision fee percentage (e.g. 8) */
  managementFeePercent: number;
  /** Reference unit price tier */
  pricingTier: BoqPricingTier;
}

export const DEFAULT_BOQ_SETTINGS: BoqCalculationSettings = {
  slabHeightMm: DEFAULT_SLAB_HEIGHT_MM,
  floorBuildupMm: DEFAULT_FLOOR_BUILDUP_MM,
  wardrobeHeightMm: 2600,
  bathWaterproofHeightMm: 1800,
  wetUpturnHeightMm: 300,
  deductSkirtingBehindTallCabinets: true,
  includeMepAndLighting: true,
  managementFeePercent: 8,
  pricingTier: 'standard',
};

export interface BoqLineItem {
  id: string;
  code: string;
  category: BoqCategoryId;
  name: string;
  spec: string;
  unit: string;
  /** Exact geometric net quantity from BIM JSON */
  netQuantity: number;
  /** Waste / loss percentage (e.g. 5 means 5%) */
  wastePercent: number;
  /** Billed quantity = netQuantity * (1 + wastePercent / 100) */
  billedQuantity: number;
  /** Default unit price (CNY) for the active pricing tier */
  defaultUnitPrice: number;
  /** Effective unit price (CNY) after user overrides */
  unitPrice: number;
  /** Total cost = billedQuantity * unitPrice */
  subtotal: number;
  /** Transparent formula string showing exact BIM inputs */
  formula: string;
  /** Source sheet or BIM entity tag */
  sourceTag: string;
  /** Optional remark / craft specification */
  note?: string;
}

export interface BoqRoomBreakdown {
  roomId: string;
  roomLabel: string;
  functionKind: RoomFunctionKind;
  isWetZone: boolean;
  areaM2: number;
  perimeterM: number;
  wallHeightM: number;
  grossWallAreaM2: number;
  deductedOpeningAreaM2: number;
  deductedOpeningCount: number;
  netWallPaintAreaM2: number;
  netWallTileAreaM2: number;
  ceilingAreaM2: number;
  floorCategory: 'public_tile' | 'wood_floor' | 'wet_tile';
  floorMaterialLabel: string;
  floorOrderTiles?: number;
  floorWastePercent: number;
  waterproofAreaM2: number;
  waterproofFormula: string;
  deductedDoorWidthM: number;
  deductedCabinetSkirtingM: number;
  skirtingLengthM: number;
}

export interface BoqWallChangeRow {
  kind: 'demolish' | 'new';
  id: string;
  materialLabel: string;
  lengthM: number;
  thicknessMm: number;
  heightM: number;
  grossAreaM2: number;
  deductedOpeningAreaM2: number;
  deductedOpeningCount: number;
  netAreaM2: number;
  volumeM3: number;
}

export interface BoqCustomCabinetRow {
  id: string;
  category: 'kitchen_counter' | 'island' | 'wardrobe' | 'other_tall' | 'tv_console' | 'vanity';
  categoryLabel: string;
  blockName: string;
  label: string;
  roomLabel: string;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  linearMeters: number;
  projectionAreaM2: number;
}

export interface BoqSummaryMetrics {
  usableAreaM2: number;
  netWallHeightM: number;
  demolishWallLengthM: number;
  demolishWallAreaM2: number;
  newWallLengthM: number;
  newWallNetAreaM2: number;
  newWallDeductedOpeningAreaM2: number;
  wallPaintNetAreaM2: number;
  ceilingPaintAreaM2: number;
  wetWallTileAreaM2: number;
  publicTileAreaM2: number;
  bedroomWoodAreaM2: number;
  wetTileAreaM2: number;
  waterproofTotalAreaM2: number;
  skirtingTotalLengthM: number;
  kitchenCabinetLinearM: number;
  islandLinearM: number;
  wardrobeProjectionAreaM2: number;
  otherCustomCabinetAreaM2: number;
  mepPointCount: number;
  luminaireCount: number;
}

export interface BoqCategoryTotal {
  category: BoqCategoryId;
  label: string;
  itemCount: number;
  subtotal: number;
  sharePercent: number;
}

export interface BoqReport {
  projectName: string;
  proposalId: string | null;
  proposalName: string;
  generatedAt: string;
  settings: BoqCalculationSettings;
  metrics: BoqSummaryMetrics;
  items: BoqLineItem[];
  categoryTotals: BoqCategoryTotal[];
  roomBreakdowns: BoqRoomBreakdown[];
  wallChanges: BoqWallChangeRow[];
  customCabinets: BoqCustomCabinetRow[];
  directCost: number;
  managementFee: number;
  grandTotal: number;
  costPerM2: number;
}

// ============================================================================
// Reference Unit Price Matrix (CNY) by Tier
// ============================================================================

const UNIT_PRICE_TABLE: Record<string, Record<BoqPricingTier, number>> = {
  demo_wall: { economy: 75, standard: 95, premium: 120 },
  demo_debris: { economy: 180, standard: 240, premium: 320 },
  demo_opening: { economy: 90, standard: 120, premium: 160 },
  new_wall_brick: { economy: 210, standard: 265, premium: 330 },
  new_wall_gypsum: { economy: 165, standard: 215, premium: 275 },
  new_wall_glass: { economy: 680, standard: 980, premium: 1450 },
  new_door_swing: { economy: 1280, standard: 1880, premium: 2950 },
  new_door_sliding: { economy: 750, standard: 1180, premium: 1750 },
  wall_putty_paint: { economy: 62, standard: 88, premium: 128 },
  ceiling_putty_paint: { economy: 58, standard: 82, premium: 118 },
  wet_wall_tile: { economy: 155, standard: 225, premium: 330 },
  ceiling_gypsum: { economy: 145, standard: 195, premium: 265 },
  ceiling_wet_alum: { economy: 130, standard: 185, premium: 260 },
  curtain_box: { economy: 120, standard: 165, premium: 230 },
  floor_public_tile: { economy: 175, standard: 268, premium: 410 },
  floor_wood_plank: { economy: 185, standard: 285, premium: 440 },
  floor_wet_tile: { economy: 165, standard: 235, premium: 345 },
  waterproof_bath: { economy: 68, standard: 92, premium: 128 },
  waterproof_kitchen_balc: { economy: 62, standard: 85, premium: 118 },
  skirting_line: { economy: 32, standard: 48, premium: 75 },
  threshold_stone: { economy: 220, standard: 320, premium: 480 },
  threshold_metal: { economy: 55, standard: 85, premium: 135 },
  custom_kitchen: { economy: 2200, standard: 3400, premium: 5200 },
  custom_island: { economy: 2600, standard: 3900, premium: 5800 },
  custom_wardrobe: { economy: 780, standard: 1180, premium: 1780 },
  custom_other_tall: { economy: 720, standard: 1080, premium: 1650 },
  custom_tv_console: { economy: 950, standard: 1450, premium: 2200 },
  custom_vanity: { economy: 1650, standard: 2650, premium: 4200 },
  mep_electrical: { economy: 145, standard: 195, premium: 270 },
  mep_plumbing: { economy: 240, standard: 320, premium: 430 },
  mep_luminaire: { economy: 95, standard: 155, premium: 260 },
  mep_linear_strip: { economy: 65, standard: 98, premium: 155 },
};

export function getDefaultUnitPrice(itemId: string, tier: BoqPricingTier): number {
  return UNIT_PRICE_TABLE[itemId]?.[tier] ?? 100;
}

// ============================================================================
// Geometric Helpers (mm-accurate)
// ============================================================================

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function polygonPerimeterMm(poly: Point2D[]): number {
  if (poly.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    sum += wallLengthMm(poly[i], poly[(i + 1) % poly.length]);
  }
  return sum;
}

interface ResolvedOpeningGeom {
  id: string;
  wallId: string;
  type: Opening['type'];
  widthMm: number;
  heightMm: number;
  sillHeightMm: number;
  areaM2: number;
  start: Point2D;
  end: Point2D;
  mid: Point2D;
  ux: number;
  uy: number;
  hostThicknessMm: number;
  isNew: boolean;
}

function resolveOpeningGeometry(
  opening: Opening,
  wallStart: Point2D,
  wallEnd: Point2D,
  wallThicknessMm: number,
  isNew: boolean
): ResolvedOpeningGeom | null {
  const len = wallLengthMm(wallStart, wallEnd);
  if (len < 10) return null;
  const ux = (wallEnd[0] - wallStart[0]) / len;
  const uy = (wallEnd[1] - wallStart[1]) / len;
  const off = Math.max(0, opening.offset_from_start);
  const w = Math.max(0, opening.width);
  const start: Point2D = [wallStart[0] + ux * off, wallStart[1] + uy * off];
  const end: Point2D = [wallStart[0] + ux * (off + w), wallStart[1] + uy * (off + w)];
  const mid: Point2D = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
  return {
    id: opening.id,
    wallId: opening.wall_id,
    type: opening.type,
    widthMm: w,
    heightMm: Math.max(0, opening.height),
    sillHeightMm: Math.max(0, opening.sill_height_ld || 0),
    areaM2: (w / 1000) * (Math.max(0, opening.height) / 1000),
    start,
    end,
    mid,
    ux,
    uy,
    hostThicknessMm: wallThicknessMm,
    isNew,
  };
}

function openingLiesOnPolygonBoundary(op: ResolvedOpeningGeom, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
  const tolDist = Math.max(190, op.hostThicknessMm / 2 + 130);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const edgeLen = wallLengthMm(a, b);
    if (edgeLen < 120) continue;
    const ex = (b[0] - a[0]) / edgeLen;
    const ey = (b[1] - a[1]) / edgeLen;

    // Parallel alignment check
    const align = Math.abs(ex * op.ux + ey * op.uy);
    if (align < 0.85) continue;

    // Perpendicular distance from opening midpoint to edge line
    const vx = op.mid[0] - a[0];
    const vy = op.mid[1] - a[1];
    const proj = vx * ex + vy * ey;
    const perp = Math.abs(vx * ey - vy * ex);
    if (perp <= tolDist && proj >= -120 && proj <= edgeLen + 120) {
      return true;
    }
  }
  return false;
}

function resolvePostRooms(base: BaseStructure, proposal: DesignProposal | null): PostRenovationRoom[] {
  if (proposal?.post_rooms && proposal.post_rooms.length > 0) {
    return proposal.post_rooms;
  }
  if (base.walls.length >= 4) {
    const reconstructed = reconstructPostRenovationRooms(base, proposal);
    if (reconstructed.length > 0) return reconstructed;
  }
  return base.rooms.map((r) => {
    const furns = (proposal?.furniture_blocks || []).filter((f) =>
      pointInPolygon2D(f.insert_point, r.polygon)
    );
    const fn = classifyRoomFunction(r.original_label, furns);
    return {
      id: r.id,
      label: r.original_label,
      function_kind: fn,
      polygon: r.polygon,
      area_m2: round2(polygonAreaM2(r.polygon)),
      elevation_mm: fn === 'bathroom' ? -20 : r.elevation_mm || 0,
      is_wet_zone: isWetRoomFunction(fn),
      source: 'fallback_base',
    };
  });
}

function findRoomForFurniture(
  furn: FurnitureBlock,
  rooms: PostRenovationRoom[]
): PostRenovationRoom | null {
  for (const r of rooms) {
    if (pointInPolygon2D(furn.insert_point, r.polygon)) {
      return r;
    }
  }
  const byId = rooms.find((r) => r.id === furn.room_id);
  return byId || rooms[0] || null;
}

function classifyCustomCabinet(
  furn: FurnitureBlock
): BoqCustomCabinetRow['category'] | null {
  const upper = furn.block_name.toUpperCase();
  if (upper.includes('KITCHEN_COUNTER') || upper.includes('COUNTER')) return 'kitchen_counter';
  if (upper.includes('ISLAND')) return 'island';
  if (upper.includes('WARDROBE') || upper.includes('CLOSET')) return 'wardrobe';
  if (
    upper.includes('SHOE') ||
    upper.includes('SIDEBOARD') ||
    upper.includes('BOOKSHELF') ||
    upper.includes('APPLIANCE_TOWER') ||
    upper.includes('CABINET') ||
    upper.includes('TATAMI') ||
    upper.includes('DINING_BANQUETTE')
  ) {
    return 'other_tall';
  }
  if (upper.includes('TV_CONSOLE') || upper.includes('TV_')) return 'tv_console';
  if (upper.includes('VANITY') || upper.includes('BASIN')) return 'vanity';
  return null;
}

const CUSTOM_CATEGORY_LABELS: Record<BoqCustomCabinetRow['category'], string> = {
  kitchen_counter: '定制橱柜（地柜+台面+吊柜）',
  island: '定制中岛吧台',
  wardrobe: '通顶定制衣柜',
  other_tall: '玄关/餐边/书柜/高柜',
  tv_console: '定制电视柜',
  vanity: '定制浴室柜',
};

const NEW_WALL_MATERIAL_LABELS: Record<NewWall['material'], string> = {
  light_brick: '轻质砖砌筑隔墙（双面抹灰挂网）',
  gypsum_board: '轻钢龙骨双面石膏板隔墙',
  glass_partition: '极窄金属玻璃隔断',
};

// ============================================================================
// Main BIM BOQ Calculation Engine
// ============================================================================

export function calculateBimBoq(
  doc: BimDocument,
  proposal: DesignProposal | null,
  settings: BoqCalculationSettings,
  unitPriceOverrides: Record<string, number> = {}
): BoqReport {
  const base = doc.base_structure;
  const slabHeightMm = Math.max(
    2200,
    settings.slabHeightMm || doc.meta.slab_height_mm || DEFAULT_SLAB_HEIGHT_MM
  );
  const floorBuildupMm = Math.max(0, settings.floorBuildupMm ?? doc.meta.floor_buildup_mm ?? 50);
  const netWallHeightMm = Math.max(2000, slabHeightMm - floorBuildupMm);
  const netWallHeightM = netWallHeightMm / 1000;
  const slabHeightM = slabHeightMm / 1000;
  const wardrobeHeightMm = Math.min(netWallHeightMm, Math.max(1800, settings.wardrobeHeightMm || 2600));
  const wardrobeHeightM = wardrobeHeightMm / 1000;
  const bathWaterproofH = Math.min(netWallHeightMm, Math.max(300, settings.bathWaterproofHeightMm || 1800)) / 1000;
  const wetUpturnH = Math.min(1800, Math.max(150, settings.wetUpturnHeightMm || 300)) / 1000;

  const postRooms = resolvePostRooms(base, proposal);
  const totalRoomAreaM2 = postRooms.reduce((s, r) => s + r.area_m2, 0);
  const usableAreaM2 =
    totalRoomAreaM2 > 1 ? round2(totalRoomAreaM2) : round2(doc.meta.usable_area_m2 || 0);

  // --------------------------------------------------------------------------
  // 1. Demolition & New Walls + Openings (partial-wall demolition aware via wallGeometry SSOT)
  // --------------------------------------------------------------------------
  const baseWallMap = new Map(base.walls.map((w) => [w.id, w]));
  const demolishedSpans = getDemolishedWallSegments(base, proposal);

  const wallChanges: BoqWallChangeRow[] = [];
  let demolishWallLengthM = 0;
  let demolishWallAreaM2 = 0;
  let demolishWallVolumeM3 = 0;
  let demolishedBaseOpeningsCount = 0;

  for (const span of demolishedSpans) {
    const lenM = span.lengthMm / 1000;
    const thicknessMm = span.thickness || 120;
    const grossArea = lenM * slabHeightM;
    // Only deduct base openings that overlap this specific demolished 1D span
    const opsOverlappingSpan = base.openings.filter((o) => {
      if (o.wall_id !== span.sourceWallId) return false;
      const oStart = Math.max(0, o.offset_from_start);
      const oEnd = o.offset_from_start + o.width;
      return Math.min(oEnd, span.spanEndMm) - Math.max(oStart, span.spanStartMm) > 20;
    });
    const opsArea = opsOverlappingSpan.reduce((s, o) => {
      const oStart = Math.max(0, o.offset_from_start);
      const oEnd = o.offset_from_start + o.width;
      const overlapW = Math.max(0, Math.min(oEnd, span.spanEndMm) - Math.max(oStart, span.spanStartMm));
      return s + (overlapW / 1000) * (o.height / 1000);
    }, 0);
    demolishedBaseOpeningsCount += opsOverlappingSpan.length;
    const netDemoArea = Math.max(0, grossArea - opsArea);
    const volume = netDemoArea * (thicknessMm / 1000);

    demolishWallLengthM += lenM;
    demolishWallAreaM2 += grossArea; // Industry convention: demolition wall length * floor height
    demolishWallVolumeM3 += volume;

    wallChanges.push({
      kind: 'demolish',
      id: span.sourceWallId,
      materialLabel: `拆除原非承重墙 (${thicknessMm}mm)`,
      lengthM: round2(lenM),
      thicknessMm,
      heightM: round2(slabHeightM),
      grossAreaM2: round2(grossArea),
      deductedOpeningAreaM2: round2(opsArea),
      deductedOpeningCount: opsOverlappingSpan.length,
      netAreaM2: round2(netDemoArea),
      volumeM3: round2(volume),
    });
  }

  // New walls grouped by material, deducting new openings on those walls
  const newWallByMaterial: Record<
    NewWall['material'],
    { lengthM: number; grossAreaM2: number; openingAreaM2: number; openingCount: number; netAreaM2: number }
  > = {
    light_brick: { lengthM: 0, grossAreaM2: 0, openingAreaM2: 0, openingCount: 0, netAreaM2: 0 },
    gypsum_board: { lengthM: 0, grossAreaM2: 0, openingAreaM2: 0, openingCount: 0, netAreaM2: 0 },
    glass_partition: { lengthM: 0, grossAreaM2: 0, openingAreaM2: 0, openingCount: 0, netAreaM2: 0 },
  };

  const newWalls = proposal?.new_walls || [];
  const newOpenings = proposal?.new_openings || [];
  const newWallMap = new Map<string, { start: Point2D; end: Point2D; thickness: number }>();

  newWalls.forEach((nw, idx) => {
    const nwId = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
    newWallMap.set(nwId, { start: nw.start, end: nw.end, thickness: nw.thickness || 120 });

    const lenM = wallLengthMm(nw.start, nw.end) / 1000;
    const grossArea = lenM * netWallHeightM;
    const opsOnNewWall = newOpenings.filter((o) => o.wall_id === nwId);
    const opsArea = opsOnNewWall.reduce((s, o) => s + (o.width / 1000) * (o.height / 1000), 0);
    const netArea = Math.max(0, grossArea - opsArea);
    const mat: NewWall['material'] = nw.material || 'light_brick';

    newWallByMaterial[mat].lengthM += lenM;
    newWallByMaterial[mat].grossAreaM2 += grossArea;
    newWallByMaterial[mat].openingAreaM2 += opsArea;
    newWallByMaterial[mat].openingCount += opsOnNewWall.length;
    newWallByMaterial[mat].netAreaM2 += netArea;

    wallChanges.push({
      kind: 'new',
      id: nwId,
      materialLabel: NEW_WALL_MATERIAL_LABELS[mat],
      lengthM: round2(lenM),
      thicknessMm: nw.thickness || 120,
      heightM: round2(netWallHeightM),
      grossAreaM2: round2(grossArea),
      deductedOpeningAreaM2: round2(opsArea),
      deductedOpeningCount: opsOnNewWall.length,
      netAreaM2: round2(netArea),
      volumeM3: round2(netArea * ((nw.thickness || 120) / 1000)),
    });
  });

  const newWallLengthM =
    newWallByMaterial.light_brick.lengthM +
    newWallByMaterial.gypsum_board.lengthM +
    newWallByMaterial.glass_partition.lengthM;
  const newWallNetAreaM2 =
    newWallByMaterial.light_brick.netAreaM2 +
    newWallByMaterial.gypsum_board.netAreaM2 +
    newWallByMaterial.glass_partition.netAreaM2;
  const newWallDeductedOpeningAreaM2 =
    newWallByMaterial.light_brick.openingAreaM2 +
    newWallByMaterial.gypsum_board.openingAreaM2 +
    newWallByMaterial.glass_partition.openingAreaM2;

  const newSwingDoors = newOpenings.filter((o) => o.type === 'door' || o.type === 'entry_door');
  const newSlidingDoors = newOpenings.filter((o) => o.type === 'sliding_door');
  const newSlidingAreaM2 = newSlidingDoors.reduce(
    (s, o) => s + (o.width / 1000) * (o.height / 1000),
    0
  );

  // --------------------------------------------------------------------------
  // 2. Resolve All Active Openings (Retained Base + New) in World Coordinates
  // --------------------------------------------------------------------------
  const activeOpenings: ResolvedOpeningGeom[] = [];

  for (const op of base.openings) {
    const hostWall = baseWallMap.get(op.wall_id);
    if (!hostWall || isOpeningDemolished(op, hostWall, proposal)) continue;
    const geom = resolveOpeningGeometry(op, hostWall.start, hostWall.end, hostWall.thickness, false);
    if (geom) activeOpenings.push(geom);
  }

  for (const op of newOpenings) {
    const nw = newWallMap.get(op.wall_id);
    const bw = baseWallMap.get(op.wall_id);
    const host = nw || (bw && !isOpeningDemolished(op, bw, proposal) ? bw : null);
    if (!host) continue;
    const geom = resolveOpeningGeometry(op, host.start, host.end, host.thickness, true);
    if (geom) activeOpenings.push(geom);
  }

  // --------------------------------------------------------------------------
  // 3. Custom Millwork & Furniture Analysis
  // --------------------------------------------------------------------------
  const customCabinets: BoqCustomCabinetRow[] = [];
  const tallCabinetSkirtingByRoom = new Map<string, number>();

  for (let i = 0; i < (proposal?.furniture_blocks || []).length; i++) {
    const furn = proposal!.furniture_blocks[i];
    const cat = classifyCustomCabinet(furn);
    if (!cat) continue;
    const def = getBlockDefinition(furn.block_name);
    const room = findRoomForFurniture(furn, postRooms);
    const widthM = furn.width / 1000;
    const heightMm =
      cat === 'wardrobe' || cat === 'other_tall'
        ? wardrobeHeightMm
        : cat === 'kitchen_counter' || cat === 'island'
          ? 850
          : cat === 'vanity'
            ? 820
            : 500;
    const projArea = widthM * (heightMm / 1000);

    customCabinets.push({
      id: furn.id || `cab_${String(i + 1).padStart(2, '0')}`,
      category: cat,
      categoryLabel: CUSTOM_CATEGORY_LABELS[cat],
      blockName: furn.block_name,
      label: def.label,
      roomLabel: room?.label || '未分区',
      widthMm: Math.round(furn.width),
      depthMm: Math.round(furn.depth),
      heightMm: Math.round(heightMm),
      linearMeters: round2(widthM),
      projectionAreaM2: round2(projArea),
    });

    if (room && (cat === 'wardrobe' || cat === 'other_tall')) {
      tallCabinetSkirtingByRoom.set(
        room.id,
        (tallCabinetSkirtingByRoom.get(room.id) || 0) + widthM
      );
    }
  }

  const kitchenCabinetLinearM = customCabinets
    .filter((c) => c.category === 'kitchen_counter')
    .reduce((s, c) => s + c.linearMeters, 0);
  const islandLinearM = customCabinets
    .filter((c) => c.category === 'island')
    .reduce((s, c) => s + c.linearMeters, 0);
  const wardrobeProjectionAreaM2 = customCabinets
    .filter((c) => c.category === 'wardrobe')
    .reduce((s, c) => s + c.projectionAreaM2, 0);
  const otherCustomCabinetAreaM2 = customCabinets
    .filter((c) => c.category === 'other_tall')
    .reduce((s, c) => s + c.projectionAreaM2, 0);
  const tvConsoleLinearM = customCabinets
    .filter((c) => c.category === 'tv_console')
    .reduce((s, c) => s + c.linearMeters, 0);
  const vanityCount = customCabinets.filter((c) => c.category === 'vanity').length;

  // --------------------------------------------------------------------------
  // 4. Room-by-Room Wall Paint, Wall Tile, Flooring, Waterproofing & Skirting
  // --------------------------------------------------------------------------
  const pavingZoneByRoomId = new Map<string, PavingZone>();
  for (const z of proposal?.paving_plan?.zones || []) {
    pavingZoneByRoomId.set(z.room_id, z);
  }

  const ceilingElevByRoomId = new Map<string, number>();
  for (const cz of proposal?.ceiling_plan?.zones || []) {
    const prev = ceilingElevByRoomId.get(cz.room_id);
    if (prev === undefined || cz.finish_elevation_mm > prev) {
      ceilingElevByRoomId.set(cz.room_id, cz.finish_elevation_mm);
    }
  }

  const roomBreakdowns: BoqRoomBreakdown[] = [];

  let totalDryPerimeterM = 0;
  let totalDryOpeningDeductM2 = 0;
  let wallPaintNetAreaM2 = 0;
  let ceilingPaintAreaM2 = 0;
  let wetWallTileAreaM2 = 0;
  let totalWetPerimeterM = 0;
  let totalWetOpeningDeductM2 = 0;

  let publicTileAreaM2 = 0;
  let publicTileOrderCount = 0;
  let publicTileWasteWeighted = 0;
  let bedroomWoodAreaM2 = 0;
  let bedroomWoodWasteWeighted = 0;
  let wetTileAreaM2 = 0;
  let wetTileOrderCount = 0;
  let wetTileWasteWeighted = 0;

  let bathWaterproofAreaM2 = 0;
  let bathFloorAreaM2 = 0;
  let bathWallWaterproofAreaM2 = 0;
  let otherWetWaterproofAreaM2 = 0;
  let otherWetFloorAreaM2 = 0;
  let otherWetUpturnAreaM2 = 0;

  let skirtingTotalLengthM = 0;
  let skirtingGrossPerimeterM = 0;
  let skirtingDeductedDoorsM = 0;
  let skirtingDeductedCabinetsM = 0;

  for (const room of postRooms) {
    const perimeterM = polygonPerimeterMm(room.polygon) / 1000;
    const roomCeilingMm = ceilingElevByRoomId.get(room.id);
    const roomWallHeightM =
      roomCeilingMm && roomCeilingMm >= 2100 && roomCeilingMm <= slabHeightMm
        ? roomCeilingMm / 1000
        : netWallHeightM;

    const matchedOpenings = activeOpenings.filter((op) =>
      openingLiesOnPolygonBoundary(op, room.polygon)
    );
    const openingAreaM2 = matchedOpenings.reduce((s, o) => s + o.areaM2, 0);
    const doorWidthAtFloorM = matchedOpenings
      .filter((o) => o.sillHeightMm <= 100)
      .reduce((s, o) => s + o.widthMm / 1000, 0);

    const grossWallAreaM2 = perimeterM * roomWallHeightM;
    const netWallAreaM2 = Math.max(0, grossWallAreaM2 - openingAreaM2);

    const isTileWallRoom =
      room.function_kind === 'bathroom' || room.function_kind === 'kitchen';
    const isBalcony = room.function_kind === 'balcony';

    let roomWallPaintM2 = 0;
    let roomWallTileM2 = 0;
    let roomCeilingPaintM2 = 0;

    if (isTileWallRoom) {
      roomWallTileM2 = netWallAreaM2;
      wetWallTileAreaM2 += roomWallTileM2;
      totalWetPerimeterM += perimeterM;
      totalWetOpeningDeductM2 += openingAreaM2;
    } else {
      roomWallPaintM2 = netWallAreaM2;
      roomCeilingPaintM2 = room.area_m2;
      wallPaintNetAreaM2 += roomWallPaintM2;
      ceilingPaintAreaM2 += roomCeilingPaintM2;
      totalDryPerimeterM += perimeterM;
      totalDryOpeningDeductM2 += openingAreaM2;
    }

    // Floor material categorization (sync with A-08 Paving Plan if available)
    const pZone = pavingZoneByRoomId.get(room.id);
    let floorCategory: BoqRoomBreakdown['floorCategory'];
    let floorMaterialLabel: string;
    let floorWastePercent: number;

    if (pZone) {
      floorCategory =
        pZone.material === 'wood_plank'
          ? 'wood_floor'
          : pZone.material === 'anti_slip_tile'
            ? 'wet_tile'
            : 'public_tile';
      floorMaterialLabel = pZone.material_label;
      floorWastePercent = pZone.waste_percent;
    } else if (
      room.function_kind === 'bedroom' ||
      room.function_kind === 'study' ||
      room.function_kind === 'storage'
    ) {
      floorCategory = 'wood_floor';
      floorMaterialLabel = '1200×190 实木复合地板';
      floorWastePercent = 5;
    } else if (room.is_wet_zone || isTileWallRoom || isBalcony) {
      floorCategory = 'wet_tile';
      floorMaterialLabel = '600×600 防滑地砖';
      floorWastePercent = 8;
    } else {
      floorCategory = 'public_tile';
      floorMaterialLabel = '750×1500 柔光通铺瓷砖';
      floorWastePercent = 8;
    }

    if (floorCategory === 'public_tile') {
      publicTileAreaM2 += room.area_m2;
      publicTileOrderCount += pZone?.total_order_count || 0;
      publicTileWasteWeighted += room.area_m2 * floorWastePercent;
    } else if (floorCategory === 'wood_floor') {
      bedroomWoodAreaM2 += room.area_m2;
      bedroomWoodWasteWeighted += room.area_m2 * floorWastePercent;
    } else {
      wetTileAreaM2 += room.area_m2;
      wetTileOrderCount += pZone?.total_order_count || 0;
      wetTileWasteWeighted += room.area_m2 * floorWastePercent;
    }

    // Waterproofing calculation (Kitchen / Bathroom / Balcony)
    let waterproofAreaM2 = 0;
    let waterproofFormula = '—';
    if (room.function_kind === 'bathroom') {
      const effectivePerim = Math.max(0, perimeterM - doorWidthAtFloorM);
      const wallWp = effectivePerim * bathWaterproofH;
      waterproofAreaM2 = room.area_m2 + wallWp;
      bathFloorAreaM2 += room.area_m2;
      bathWallWaterproofAreaM2 += wallWp;
      bathWaterproofAreaM2 += waterproofAreaM2;
      waterproofFormula = `地面 ${round2(room.area_m2)}㎡ + 墙面(${round2(effectivePerim)}m×${round2(bathWaterproofH)}m)`;
    } else if (room.function_kind === 'kitchen' || room.function_kind === 'balcony') {
      const effectivePerim = Math.max(0, perimeterM - doorWidthAtFloorM);
      const upturnWp = effectivePerim * wetUpturnH;
      waterproofAreaM2 = room.area_m2 + upturnWp;
      otherWetFloorAreaM2 += room.area_m2;
      otherWetUpturnAreaM2 += upturnWp;
      otherWetWaterproofAreaM2 += waterproofAreaM2;
      waterproofFormula = `地面 ${round2(room.area_m2)}㎡ + 返高(${round2(effectivePerim)}m×${round2(wetUpturnH)}m)`;
    }

    // Skirting calculation (dry rooms only; wet rooms use wall tiles down to floor)
    let skirtingLengthM = 0;
    let deductedCabinetM = 0;
    if (!isTileWallRoom && !isBalcony) {
      deductedCabinetM = settings.deductSkirtingBehindTallCabinets
        ? tallCabinetSkirtingByRoom.get(room.id) || 0
        : 0;
      skirtingLengthM = Math.max(0, perimeterM - doorWidthAtFloorM - deductedCabinetM);
      skirtingGrossPerimeterM += perimeterM;
      skirtingDeductedDoorsM += doorWidthAtFloorM;
      skirtingDeductedCabinetsM += deductedCabinetM;
      skirtingTotalLengthM += skirtingLengthM;
    }

    roomBreakdowns.push({
      roomId: room.id,
      roomLabel: room.label,
      functionKind: room.function_kind,
      isWetZone: room.is_wet_zone,
      areaM2: round2(room.area_m2),
      perimeterM: round2(perimeterM),
      wallHeightM: round2(roomWallHeightM),
      grossWallAreaM2: round2(grossWallAreaM2),
      deductedOpeningAreaM2: round2(openingAreaM2),
      deductedOpeningCount: matchedOpenings.length,
      netWallPaintAreaM2: round2(roomWallPaintM2),
      netWallTileAreaM2: round2(roomWallTileM2),
      ceilingAreaM2: round2(roomCeilingPaintM2),
      floorCategory,
      floorMaterialLabel,
      floorOrderTiles: pZone?.total_order_count,
      floorWastePercent: round2(floorWastePercent),
      waterproofAreaM2: round2(waterproofAreaM2),
      waterproofFormula,
      deductedDoorWidthM: round2(doorWidthAtFloorM),
      deductedCabinetSkirtingM: round2(deductedCabinetM),
      skirtingLengthM: round2(skirtingLengthM),
    });
  }

  // --------------------------------------------------------------------------
  // 5. Ceiling Zones, Curtain Boxes, Thresholds, MEP & Luminaires
  // --------------------------------------------------------------------------
  const ceilingZones = proposal?.ceiling_plan?.zones || [];
  let gypsumCeilingAreaM2 = 0;
  let wetAlumCeilingAreaM2 = 0;
  for (const cz of ceilingZones) {
    const a = polygonAreaM2(cz.polygon);
    if (cz.kind === 'wet_aluminum') {
      wetAlumCeilingAreaM2 += a;
    } else if (cz.drop_mm > 0) {
      gypsumCeilingAreaM2 += a;
    }
  }
  const curtainBoxes = proposal?.ceiling_plan?.curtain_boxes || [];
  const curtainBoxLengthM = curtainBoxes.reduce((s, cb) => s + cb.length_mm / 1000, 0);

  const thresholds = proposal?.paving_plan?.thresholds || [];
  const stoneThresholds = thresholds.filter((t) => t.kind === 'threshold_stone');
  const metalThresholds = thresholds.filter((t) => t.kind === 'metal_strip');
  const metalThresholdLengthM = metalThresholds.reduce((s, t) => s + t.width_mm / 1000, 0);

  const mepPoints = proposal?.mep_points || [];
  const elecPointCount = mepPoints.filter((m) => m.system === 'electrical').length;
  const plumbPointCount = mepPoints.filter((m) => m.system === 'plumbing').length;
  const luminaires = proposal?.ceiling_plan?.luminaires || [];
  const pointLuminaires = luminaires.filter((l) => l.kind !== 'linear_strip');
  const linearStrips = luminaires.filter((l) => l.kind === 'linear_strip');
  const linearStripLengthM = linearStrips.reduce((s, l) => {
    if (l.end_position) return s + wallLengthMm(l.position, l.end_position) / 1000;
    return s + 2.0;
  }, 0);

  // --------------------------------------------------------------------------
  // 6. Assemble Structured BOQ Line Items
  // --------------------------------------------------------------------------
  const items: BoqLineItem[] = [];
  const seqByCat: Record<BoqCategoryId, number> = {
    demolition_masonry: 0,
    wall_ceiling_finish: 0,
    floor_waterproof: 0,
    custom_millwork: 0,
    mep_lighting: 0,
  };
  const catCodeMap: Record<BoqCategoryId, string> = {
    demolition_masonry: '1',
    wall_ceiling_finish: '2',
    floor_waterproof: '3',
    custom_millwork: '4',
    mep_lighting: '5',
  };

  const addItem = (params: {
    id: string;
    category: BoqCategoryId;
    name: string;
    spec: string;
    unit: string;
    netQuantity: number;
    wastePercent: number;
    formula: string;
    sourceTag: string;
    note?: string;
    keepIfZero?: boolean;
  }) => {
    if (!params.keepIfZero && params.netQuantity <= 0.001) return;
    seqByCat[params.category] += 1;
    const code = `${catCodeMap[params.category]}.${seqByCat[params.category]}`;
    const netQty = round2(params.netQuantity);
    const billedQty =
      params.unit === '樘' || params.unit === '套' || params.unit === '位' || params.unit === '盏' || params.unit === '块'
        ? Math.round(netQty)
        : round2(netQty * (1 + params.wastePercent / 100));
    const defaultPrice = getDefaultUnitPrice(params.id, settings.pricingTier);
    const unitPrice =
      unitPriceOverrides[params.id] !== undefined && Number.isFinite(unitPriceOverrides[params.id])
        ? Math.max(0, unitPriceOverrides[params.id])
        : defaultPrice;
    const subtotal = round2(billedQty * unitPrice);

    items.push({
      id: params.id,
      code,
      category: params.category,
      name: params.name,
      spec: params.spec,
      unit: params.unit,
      netQuantity: netQty,
      wastePercent: round2(params.wastePercent),
      billedQuantity: billedQty,
      defaultUnitPrice: defaultPrice,
      unitPrice,
      subtotal,
      formula: params.formula,
      sourceTag: params.sourceTag,
      note: params.note,
    });
  };

  // --- Category 1: Demolition & Masonry ---
  addItem({
    id: 'demo_wall',
    category: 'demolition_masonry',
    name: '非承重墙体拆除',
    spec: '切割拆除原有空心砖/轻质隔墙，保留结构红线',
    unit: '㎡',
    netQuantity: demolishWallAreaM2,
    wastePercent: 0,
    formula:
      demolishWallLengthM > 0
        ? `拆除墙体总长 ${round2(demolishWallLengthM)}m × 层高 ${round2(slabHeightM)}m（共 ${demolishedSpans.length} 段）`
        : '当前方案无墙体拆除',
    sourceTag: 'A-02 墙体拆除图',
    keepIfZero: true,
  });

  if (demolishWallVolumeM3 > 0) {
    addItem({
      id: 'demo_debris',
      category: 'demolition_masonry',
      name: '建渣装袋与外运清运',
      spec: '按实拆墙体净体积（扣除原门洞）核算建渣方量',
      unit: 'm³',
      netQuantity: demolishWallVolumeM3,
      wastePercent: 15,
      formula: `实拆净体 ${round2(demolishWallVolumeM3)}m³（含松散系数 15%）`,
      sourceTag: 'A-02 墙体拆除图',
    });
  }

  if (demolishedBaseOpeningsCount > 0) {
    addItem({
      id: 'demo_opening',
      category: 'demolition_masonry',
      name: '拆除墙体附带原门窗拆旧',
      spec: '拆除原门扇、门套及五金并清运',
      unit: '樘',
      netQuantity: demolishedBaseOpeningsCount,
      wastePercent: 0,
      formula: `随拆墙体涉及原门窗洞口共 ${demolishedBaseOpeningsCount} 樘`,
      sourceTag: 'A-02 墙体拆除图',
    });
  }

  addItem({
    id: 'new_wall_brick',
    category: 'demolition_masonry',
    name: '新建轻质砖隔墙（已扣门洞）',
    spec: '加气混凝土砌块砌筑 + 植筋 + 双面挂网水泥砂浆抹灰',
    unit: '㎡',
    netQuantity: newWallByMaterial.light_brick.netAreaM2,
    wastePercent: 3,
    formula:
      newWallByMaterial.light_brick.lengthM > 0
        ? `墙长 ${round2(newWallByMaterial.light_brick.lengthM)}m × 净高 ${round2(netWallHeightM)}m − 新建门洞 ${round2(newWallByMaterial.light_brick.openingAreaM2)}㎡(${newWallByMaterial.light_brick.openingCount}樘)`
        : '当前方案无新建砖砌隔墙',
    sourceTag: 'A-03 新建墙体图',
    keepIfZero: true,
  });

  if (newWallByMaterial.gypsum_board.netAreaM2 > 0) {
    addItem({
      id: 'new_wall_gypsum',
      category: 'demolition_masonry',
      name: '轻钢龙骨石膏板隔墙（已扣门洞）',
      spec: '75 轻钢龙骨 + 双层石膏板 + 内填隔音岩棉',
      unit: '㎡',
      netQuantity: newWallByMaterial.gypsum_board.netAreaM2,
      wastePercent: 5,
      formula: `墙长 ${round2(newWallByMaterial.gypsum_board.lengthM)}m × 净高 ${round2(netWallHeightM)}m − 门洞 ${round2(newWallByMaterial.gypsum_board.openingAreaM2)}㎡`,
      sourceTag: 'A-03 新建墙体图',
    });
  }

  if (newWallByMaterial.glass_partition.netAreaM2 > 0) {
    addItem({
      id: 'new_wall_glass',
      category: 'demolition_masonry',
      name: '极窄金属玻璃隔断',
      spec: '极窄铝合金边框 + 双层钢化超白玻璃/长虹玻璃',
      unit: '㎡',
      netQuantity: newWallByMaterial.glass_partition.netAreaM2,
      wastePercent: 0,
      formula: `隔断长 ${round2(newWallByMaterial.glass_partition.lengthM)}m × 净高 ${round2(netWallHeightM)}m − 门洞 ${round2(newWallByMaterial.glass_partition.openingAreaM2)}㎡`,
      sourceTag: 'A-03 新建墙体图',
    });
  }

  if (newSwingDoors.length > 0) {
    addItem({
      id: 'new_door_swing',
      category: 'demolition_masonry',
      name: '新建室内平开门及门套',
      spec: '实木复合静音门（含门扇、门套、静音磁吸锁合页）',
      unit: '樘',
      netQuantity: newSwingDoors.length,
      wastePercent: 0,
      formula: `新建墙体及改造墙体共新增平开门洞 ${newSwingDoors.length} 樘`,
      sourceTag: 'A-03 新建墙体图',
    });
  }

  if (newSlidingAreaM2 > 0) {
    addItem({
      id: 'new_door_sliding',
      category: 'demolition_masonry',
      name: '新建极窄推拉门',
      spec: '极窄钛镁合金边框 + 双层钢化玻璃推拉门（含轨道）',
      unit: '㎡',
      netQuantity: newSlidingAreaM2,
      wastePercent: 0,
      formula: `新增推拉门共 ${newSlidingDoors.length} 樘，合计洞口面积 ${round2(newSlidingAreaM2)}㎡`,
      sourceTag: 'A-03 新建墙体图',
    });
  }

  // --- Category 2: Wall Paint, Putty, Wall Tile & Ceilings ---
  addItem({
    id: 'wall_putty_paint',
    category: 'wall_ceiling_finish',
    name: '墙面基层腻子与乳胶漆',
    spec: '墙固 + 耐水腻子二遍找平打磨 + 环保底漆一遍面漆二遍',
    unit: '㎡',
    netQuantity: wallPaintNetAreaM2,
    wastePercent: 5,
    formula: `干区房间总周长 ${round2(totalDryPerimeterM)}m × 净墙高(按各室标高) − 门窗洞口 ${round2(totalDryOpeningDeductM2)}㎡`,
    sourceTag: '房间多边形 × 门窗扣减',
    keepIfZero: true,
  });

  addItem({
    id: 'ceiling_putty_paint',
    category: 'wall_ceiling_finish',
    name: '顶面基层腻子与乳胶漆',
    spec: '干区天棚防裂处理 + 满批腻子 + 环保乳胶漆一底两面',
    unit: '㎡',
    netQuantity: ceilingPaintAreaM2,
    wastePercent: 5,
    formula: `干区各房间顶面投影面积之和 = ${round2(ceilingPaintAreaM2)}㎡`,
    sourceTag: '房间多边形净面积',
    keepIfZero: true,
  });

  if (wetWallTileAreaM2 > 0) {
    addItem({
      id: 'wet_wall_tile',
      category: 'wall_ceiling_finish',
      name: '厨卫墙面瓷砖薄贴（含辅料）',
      spec: '瓷砖胶薄贴铺贴 + 墙面找平（已扣门窗洞口）',
      unit: '㎡',
      netQuantity: wetWallTileAreaM2,
      wastePercent: 8,
      formula: `厨卫总周长 ${round2(totalWetPerimeterM)}m × 墙高 − 厨卫门窗洞口 ${round2(totalWetOpeningDeductM2)}㎡`,
      sourceTag: '厨卫房间多边形',
    });
  }

  if (gypsumCeilingAreaM2 > 0) {
    addItem({
      id: 'ceiling_gypsum',
      category: 'wall_ceiling_finish',
      name: '轻钢龙骨石膏板吊顶 / 边吊',
      spec: '国标轻钢龙骨 + 防潮/普通石膏板（含灯槽/空调风口加固）',
      unit: '㎡',
      netQuantity: gypsumCeilingAreaM2,
      wastePercent: 6,
      formula: `A-06 天花吊顶分区共 ${ceilingZones.filter((z) => z.kind !== 'wet_aluminum' && z.drop_mm > 0).length} 处合计投影面积`,
      sourceTag: 'A-06 天花吊顶图',
    });
  }

  if (wetAlumCeilingAreaM2 > 0) {
    addItem({
      id: 'ceiling_wet_alum',
      category: 'wall_ceiling_finish',
      name: '厨卫集成铝扣板 / 蜂窝大板吊顶',
      spec: '防油污抗变形铝扣板/蜂窝板（含主副龙骨与收边条）',
      unit: '㎡',
      netQuantity: wetAlumCeilingAreaM2,
      wastePercent: 5,
      formula: `A-06 厨卫湿区集成吊顶分区合计 ${round2(wetAlumCeilingAreaM2)}㎡`,
      sourceTag: 'A-06 天花吊顶图',
    });
  }

  if (curtainBoxLengthM > 0) {
    addItem({
      id: 'curtain_box',
      category: 'wall_ceiling_finish',
      name: '暗藏窗帘盒制作（含欧松板加固）',
      spec: '双轨/电动窗帘盒基层加固（含预留电源位）',
      unit: 'm',
      netQuantity: curtainBoxLengthM,
      wastePercent: 0,
      formula: `共 ${curtainBoxes.length} 处窗帘盒累计长度 ${round2(curtainBoxLengthM)}m`,
      sourceTag: 'A-06 天花吊顶图',
    });
  }

  // --- Category 3: Floor Paving, Waterproofing & Skirting ---
  const avgPublicTileWaste =
    publicTileAreaM2 > 0 ? publicTileWasteWeighted / publicTileAreaM2 : 8;
  const avgWoodWaste =
    bedroomWoodAreaM2 > 0 ? bedroomWoodWasteWeighted / bedroomWoodAreaM2 : 5;
  const avgWetTileWaste =
    wetTileAreaM2 > 0 ? wetTileWasteWeighted / wetTileAreaM2 : 8;

  addItem({
    id: 'floor_public_tile',
    category: 'floor_waterproof',
    name: '客餐厅 / 公区瓷砖通铺',
    spec: '750×1500 / 800×800 大规格瓷砖湿铺或薄贴（含水泥黄沙辅料）',
    unit: '㎡',
    netQuantity: publicTileAreaM2,
    wastePercent: avgPublicTileWaste,
    formula: `客餐厅/玄关/过道铺贴净面积 ${round2(publicTileAreaM2)}㎡${
      publicTileOrderCount > 0 ? `（A-08 排砖实算约 ${publicTileOrderCount} 片，损耗 ${round2(avgPublicTileWaste)}%）` : ''
    }`,
    sourceTag: 'A-08 地面铺贴图',
    keepIfZero: true,
  });

  addItem({
    id: 'floor_wood_plank',
    category: 'floor_waterproof',
    name: '卧室 / 书房木地板铺装',
    spec: '实木复合地板工字拼铺装（含地面水泥自流平找平与防潮垫）',
    unit: '㎡',
    netQuantity: bedroomWoodAreaM2,
    wastePercent: avgWoodWaste,
    formula: `卧室/书房/储物间地面净面积 ${round2(bedroomWoodAreaM2)}㎡（损耗 ${round2(avgWoodWaste)}%）`,
    sourceTag: 'A-08 地面铺贴图',
    keepIfZero: true,
  });

  addItem({
    id: 'floor_wet_tile',
    category: 'floor_waterproof',
    name: '厨卫 / 阳台防滑地砖铺贴',
    spec: '防滑哑光地砖干铺找坡（含地漏回字形倒坡工艺）',
    unit: '㎡',
    netQuantity: wetTileAreaM2,
    wastePercent: avgWetTileWaste,
    formula: `厨卫/阳台地砖净面积 ${round2(wetTileAreaM2)}㎡${
      wetTileOrderCount > 0 ? `（A-08 实算约 ${wetTileOrderCount} 片，损耗 ${round2(avgWetTileWaste)}%）` : ''
    }`,
    sourceTag: 'A-08 地面铺贴图',
    keepIfZero: true,
  });

  addItem({
    id: 'waterproof_bath',
    category: 'floor_waterproof',
    name: '卫生间防水工程（地柔墙刚）',
    spec: `地面柔性防水两遍 + 墙面刚性防水刷至 ${round2(bathWaterproofH)}m + 48h闭水试验`,
    unit: '㎡',
    netQuantity: bathWaterproofAreaM2,
    wastePercent: 5,
    formula: `卫生间地面 ${round2(bathFloorAreaM2)}㎡ + 墙面防水 ${round2(bathWallWaterproofAreaM2)}㎡（已扣门洞）`,
    sourceTag: '湿区房间几何算量',
    keepIfZero: true,
  });

  if (otherWetWaterproofAreaM2 > 0) {
    addItem({
      id: 'waterproof_kitchen_balc',
      category: 'floor_waterproof',
      name: '厨房 / 阳台地面及返高防水',
      spec: `地面满刷柔性防水 + 墙面返高 ${Math.round(wetUpturnH * 1000)}mm 止水带处理`,
      unit: '㎡',
      netQuantity: otherWetWaterproofAreaM2,
      wastePercent: 5,
      formula: `厨阳地面 ${round2(otherWetFloorAreaM2)}㎡ + 墙脚返高 ${round2(otherWetUpturnAreaM2)}㎡`,
      sourceTag: '湿区房间几何算量',
    });
  }

  addItem({
    id: 'skirting_line',
    category: 'floor_waterproof',
    name: '全屋踢脚线安装（干区）',
    spec: '极简金属/实木复合踢脚线（高 40~60mm，明装或暗嵌）',
    unit: 'm',
    netQuantity: skirtingTotalLengthM,
    wastePercent: 5,
    formula: `干区总周长 ${round2(skirtingGrossPerimeterM)}m − 门洞宽 ${round2(skirtingDeductedDoorsM)}m${
      skirtingDeductedCabinetsM > 0
        ? ` − 通顶柜体背墙 ${round2(skirtingDeductedCabinetsM)}m`
        : ''
    }`,
    sourceTag: '房间周长扣门洞',
    keepIfZero: true,
  });

  if (stoneThresholds.length > 0) {
    addItem({
      id: 'threshold_stone',
      category: 'floor_waterproof',
      name: '湿区天然大理石过门石',
      spec: '厨卫/阳台湿区阻水过门石（含磨边倒角与湿贴安装）',
      unit: '块',
      netQuantity: stoneThresholds.length,
      wastePercent: 0,
      formula: `A-08 地面铺贴图识别湿区交界过门石共 ${stoneThresholds.length} 块`,
      sourceTag: 'A-08 地面铺贴图',
    });
  }

  if (metalThresholdLengthM > 0) {
    addItem({
      id: 'threshold_metal',
      category: 'floor_waterproof',
      name: '干区极窄金属压边收口条',
      spec: '瓷砖与木地板交界极窄 T 型/平扣金属压条',
      unit: 'm',
      netQuantity: metalThresholdLengthM,
      wastePercent: 5,
      formula: `A-08 瓷砖/地板交界收口共 ${metalThresholds.length} 处，总长 ${round2(metalThresholdLengthM)}m`,
      sourceTag: 'A-08 地面铺贴图',
    });
  }

  // --- Category 4: Custom Millwork ---
  addItem({
    id: 'custom_kitchen',
    category: 'custom_millwork',
    name: '定制整体橱柜（地柜+台面+吊柜）',
    spec: 'ENF 级防潮柜体 + 石英石台面 + 阻尼铰链五金（按延米计价）',
    unit: '延米',
    netQuantity: kitchenCabinetLinearM,
    wastePercent: 0,
    formula:
      kitchenCabinetLinearM > 0
        ? `BIM 橱柜图块共 ${customCabinets.filter((c) => c.category === 'kitchen_counter').length} 组，累计延米 ${round2(kitchenCabinetLinearM)}m`
        : '当前方案未放置橱柜图块',
    sourceTag: 'A-04 固定定制图块',
    keepIfZero: true,
  });

  if (islandLinearM > 0) {
    addItem({
      id: 'custom_island',
      category: 'custom_millwork',
      name: '定制中岛吧台（含台面）',
      spec: '独立中岛柜体 + 岩板/石英石一体台面（含水盆开孔）',
      unit: '延米',
      netQuantity: islandLinearM,
      wastePercent: 0,
      formula: `BIM 中岛图块累计宽度 ${round2(islandLinearM)}m`,
      sourceTag: 'A-04 固定定制图块',
    });
  }

  addItem({
    id: 'custom_wardrobe',
    category: 'custom_millwork',
    name: '全屋定制通顶衣柜（按投影面积）',
    spec: `ENF 级实木颗粒/多层板（默认按柜高 ${round2(wardrobeHeightM)}m 核算投影面积）`,
    unit: '㎡',
    netQuantity: wardrobeProjectionAreaM2,
    wastePercent: 0,
    formula:
      wardrobeProjectionAreaM2 > 0
        ? `衣柜总宽 ${round2(
            customCabinets
              .filter((c) => c.category === 'wardrobe')
              .reduce((s, c) => s + c.linearMeters, 0)
          )}m × 柜高 ${round2(wardrobeHeightM)}m（共 ${customCabinets.filter((c) => c.category === 'wardrobe').length} 组）`
        : '当前方案未放置衣柜图块',
    sourceTag: 'A-04 固定定制图块',
    keepIfZero: true,
  });

  if (otherCustomCabinetAreaM2 > 0) {
    addItem({
      id: 'custom_other_tall',
      category: 'custom_millwork',
      name: '玄关鞋柜 / 餐边柜 / 书柜高柜',
      spec: `定制收纳柜体投影面积（按柜高 ${round2(wardrobeHeightM)}m 核算）`,
      unit: '㎡',
      netQuantity: otherCustomCabinetAreaM2,
      wastePercent: 0,
      formula: `玄关/餐边/书柜/高柜共 ${customCabinets.filter((c) => c.category === 'other_tall').length} 组，总宽 ${round2(
        customCabinets
          .filter((c) => c.category === 'other_tall')
          .reduce((s, c) => s + c.linearMeters, 0)
      )}m × ${round2(wardrobeHeightM)}m`,
      sourceTag: 'A-04 固定定制图块',
    });
  }

  if (tvConsoleLinearM > 0) {
    addItem({
      id: 'custom_tv_console',
      category: 'custom_millwork',
      name: '定制悬空/落地电视柜',
      spec: '定制板式地柜（含背板走线孔与抽屉阻尼滑轨）',
      unit: '延米',
      netQuantity: tvConsoleLinearM,
      wastePercent: 0,
      formula: `电视柜图块累计宽度 ${round2(tvConsoleLinearM)}m`,
      sourceTag: 'A-04 固定定制图块',
    });
  }

  if (vanityCount > 0) {
    addItem({
      id: 'custom_vanity',
      category: 'custom_millwork',
      name: '定制防水浴室柜（含陶瓷盆镜柜）',
      spec: '多层实木防潮柜体 + 台下盆/一体陶瓷盆 + 镜柜',
      unit: '套',
      netQuantity: vanityCount,
      wastePercent: 0,
      formula: `卫生间浴室柜图块共 ${vanityCount} 套`,
      sourceTag: 'A-04 固定定制图块',
    });
  }

  // --- Category 5: MEP & Lighting (Optional toggle) ---
  if (settings.includeMepAndLighting) {
    if (elecPointCount > 0) {
      addItem({
        id: 'mep_electrical',
        category: 'mep_lighting',
        name: '强弱电点位改造（按点位估算）',
        spec: '国标阻燃线管 + 2.5/4mm² 铜线 + 开槽底盒布线及开关插座安装',
        unit: '位',
        netQuantity: elecPointCount,
        wastePercent: 0,
        formula: `A-05 水电点位图统计强弱电插座/开关/配电箱共 ${elecPointCount} 位`,
        sourceTag: 'A-05 水电点位图',
      });
    }
    if (plumbPointCount > 0) {
      addItem({
        id: 'mep_plumbing',
        category: 'mep_lighting',
        name: '给排水点位改造（PPR冷热水+排水）',
        spec: '抗菌 PPR 冷热水管铺设打压 + PVC50 排水及地漏移位安装',
        unit: '位',
        netQuantity: plumbPointCount,
        wastePercent: 0,
        formula: `A-05 水电点位图统计冷热水口与排水地漏共 ${plumbPointCount} 位`,
        sourceTag: 'A-05 水电点位图',
      });
    }
    if (pointLuminaires.length > 0) {
      addItem({
        id: 'mep_luminaire',
        category: 'mep_lighting',
        name: '筒灯 / 射灯 / 主灯 / 浴霸安装',
        spec: '灯具开孔接线安装（含防眩筒射灯、吊灯、平板灯与浴霸）',
        unit: '盏',
        netQuantity: pointLuminaires.length,
        wastePercent: 0,
        formula: `A-07 灯位灯控图统计点状灯具与浴霸共 ${pointLuminaires.length} 盏`,
        sourceTag: 'A-07 灯位灯控图',
      });
    }
    if (linearStripLengthM > 0) {
      addItem({
        id: 'mep_linear_strip',
        category: 'mep_lighting',
        name: '暗藏线性灯带（含变压器）',
        spec: 'COB 无频闪 3000K 线性灯带 + 铝型材卡槽与驱动电源',
        unit: 'm',
        netQuantity: linearStripLengthM,
        wastePercent: 5,
        formula: `A-07 线性灯槽共 ${linearStrips.length} 段，累计长度 ${round2(linearStripLengthM)}m`,
        sourceTag: 'A-07 灯位灯控图',
      });
    }
  }

  // --------------------------------------------------------------------------
  // 7. Totals & Category Rollups
  // --------------------------------------------------------------------------
  const directCost = round2(items.reduce((s, item) => s + item.subtotal, 0));
  const managementFee = round2(directCost * (Math.max(0, settings.managementFeePercent) / 100));
  const grandTotal = round2(directCost + managementFee);
  const costPerM2 = usableAreaM2 > 0 ? Math.round(grandTotal / usableAreaM2) : 0;

  const categoryTotals: BoqCategoryTotal[] = BOQ_CATEGORIES.map((cat) => {
    const catItems = items.filter((it) => it.category === cat.id);
    const subtotal = round2(catItems.reduce((s, it) => s + it.subtotal, 0));
    return {
      category: cat.id,
      label: cat.label,
      itemCount: catItems.length,
      subtotal,
      sharePercent: directCost > 0 ? round2((subtotal / directCost) * 100) : 0,
    };
  }).filter((ct) => ct.itemCount > 0);

  const metrics: BoqSummaryMetrics = {
    usableAreaM2,
    netWallHeightM: round2(netWallHeightM),
    demolishWallLengthM: round2(demolishWallLengthM),
    demolishWallAreaM2: round2(demolishWallAreaM2),
    newWallLengthM: round2(newWallLengthM),
    newWallNetAreaM2: round2(newWallNetAreaM2),
    newWallDeductedOpeningAreaM2: round2(newWallDeductedOpeningAreaM2),
    wallPaintNetAreaM2: round2(wallPaintNetAreaM2),
    ceilingPaintAreaM2: round2(ceilingPaintAreaM2),
    wetWallTileAreaM2: round2(wetWallTileAreaM2),
    publicTileAreaM2: round2(publicTileAreaM2),
    bedroomWoodAreaM2: round2(bedroomWoodAreaM2),
    wetTileAreaM2: round2(wetTileAreaM2),
    waterproofTotalAreaM2: round2(bathWaterproofAreaM2 + otherWetWaterproofAreaM2),
    skirtingTotalLengthM: round2(skirtingTotalLengthM),
    kitchenCabinetLinearM: round2(kitchenCabinetLinearM),
    islandLinearM: round2(islandLinearM),
    wardrobeProjectionAreaM2: round2(wardrobeProjectionAreaM2),
    otherCustomCabinetAreaM2: round2(otherCustomCabinetAreaM2),
    mepPointCount: elecPointCount + plumbPointCount,
    luminaireCount: luminaires.length,
  };

  return {
    projectName: doc.meta.project_name || '未命名户型工程',
    proposalId: proposal?.proposal_id || null,
    proposalName: proposal?.proposal_name || '原始底图基准（尚未选定方案）',
    generatedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    settings: {
      ...settings,
      slabHeightMm,
      floorBuildupMm,
      wardrobeHeightMm,
    },
    metrics,
    items,
    categoryTotals,
    roomBreakdowns,
    wallChanges,
    customCabinets,
    directCost,
    managementFee,
    grandTotal,
    costPerM2,
  };
}
