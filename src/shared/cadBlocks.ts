import type { CadLayerId } from './bimSchema';

export interface BlockLinePrimitive {
  kind: 'line';
  x1: number; // Normalized [-0.5, 0.5] relative to block width
  y1: number; // Normalized [-0.5, 0.5] relative to block depth
  x2: number;
  y2: number;
}

export interface BlockRectPrimitive {
  kind: 'rect';
  x: number; // Top-left normalized [-0.5, 0.5]
  y: number;
  w: number;
  h: number;
}

export interface BlockCirclePrimitive {
  kind: 'circle';
  cx: number;
  cy: number;
  r: number; // Fraction of min(width, depth)
}

export interface BlockArcPrimitive {
  kind: 'arc';
  cx: number;
  cy: number;
  r: number; // Fraction of min(width, depth)
  startDeg: number;
  endDeg: number;
}

export type BlockPrimitive =
  | BlockLinePrimitive
  | BlockRectPrimitive
  | BlockCirclePrimitive
  | BlockArcPrimitive;

export interface BlockClearanceSpec {
  frontMm: number; // Operating / door-swing clearance along local +Y front face
  sideMm?: number; // Ventilation / side installation clearance
  label: string;
}

export interface BlockUtilityNeeds {
  requiresDrain?: boolean;
  requiresWater?: boolean;
  requiresFlue?: boolean;
  maxDrainDistMm?: number;
  maxFlueDistMm?: number;
}

export type CatalogSizeTier = 'compact' | 'standard' | 'generous';

export type Block3DFamily =
  | 'sofa'
  | 'sofa_l'
  | 'coffee_table'
  | 'tv_console'
  | 'dining_table'
  | 'dining_banquette'
  | 'island'
  | 'bed'
  | 'tatami_bed'
  | 'nightstand'
  | 'tall_cabinet'
  | 'desk'
  | 'toilet'
  | 'vanity'
  | 'shower'
  | 'kitchen_counter'
  | 'fridge'
  | 'low_appliance'
  | 'washer_tower'
  | 'wall_ac';

export interface CadBlockDefinition {
  block_name: string;
  label: string;
  category: 'living' | 'dining' | 'bedroom' | 'kitchen' | 'bath' | 'storage' | 'study';
  layer: CadLayerId;
  defaultWidth: number;
  defaultDepth: number;
  isTallCabinet?: boolean;
  isToilet?: boolean;
  minFrontClearanceMm?: number;
  clearanceZone?: BlockClearanceSpec;
  utilityNeeds?: BlockUtilityNeeds;
  sizeTier?: CatalogSizeTier;
  /** 形态替换组 ID（如 'wardrobe_1800' 下包含平开门 WARDROBE_1800 与推拉门 WARDROBE_SLIDING_1800） */
  morphGroup?: string;
  doorClearanceMode?: 'swing' | 'sliding' | 'none';
  /** 为 true 时（如靠墙卡座餐桌），本地 -Y 背侧紧贴实墙，免除背侧拉椅净距校核 */
  wallBackedSeat?: boolean;
  /** 元数据驱动的 3D 构件族，供 bim3dCatalog.ts 统一生成精确 3D 高度与子部件 */
  family3d?: Block3DFamily;
  primitives: BlockPrimitive[];
}

const SOFA_STRAIGHT_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.24 }, // backrest
  { kind: 'rect', x: -0.5, y: -0.26, w: 0.1, h: 0.76 }, // left arm
  { kind: 'rect', x: 0.4, y: -0.26, w: 0.1, h: 0.76 }, // right arm
  { kind: 'line', x1: -0.133, y1: -0.26, x2: -0.133, y2: 0.5 },
  { kind: 'line', x1: 0.133, y1: -0.26, x2: 0.133, y2: 0.5 },
];

const SOFA_2SEAT_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.25 },
  { kind: 'rect', x: -0.5, y: -0.25, w: 0.12, h: 0.75 },
  { kind: 'rect', x: 0.38, y: -0.25, w: 0.12, h: 0.75 },
  { kind: 'line', x1: 0, y1: -0.25, x2: 0, y2: 0.5 },
];

const SOFA_L_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.58 },
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.15 },
  { kind: 'rect', x: 0.16, y: 0.08, w: 0.34, h: 0.42 },
  { kind: 'line', x1: -0.17, y1: -0.35, x2: -0.17, y2: 0.08 },
  { kind: 'line', x1: 0.16, y1: -0.35, x2: 0.16, y2: 0.08 },
];

const COFFEE_TABLE_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.42, y: -0.4, w: 0.84, h: 0.8 },
];

const TV_CONSOLE_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.35, y: -0.12, w: 0.7, h: 0.2 }, // TV silhouette
  { kind: 'line', x1: -0.16, y1: -0.5, x2: -0.16, y2: 0.5 },
  { kind: 'line', x1: 0.16, y1: -0.5, x2: 0.16, y2: 0.5 },
];

const WARDROBE_SWING_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
  { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
  { kind: 'line', x1: -0.5, y1: 0.36, x2: 0.5, y2: 0.36 },
];

const WARDROBE_SLIDING_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
  { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
  // Double sliding track lines near +Y front face
  { kind: 'line', x1: -0.5, y1: 0.34, x2: 0.08, y2: 0.34 },
  { kind: 'line', x1: -0.08, y1: 0.42, x2: 0.5, y2: 0.42 },
];

const SHOE_CABINET_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
  { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
];

const SIDEBOARD_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.5, y1: 0, x2: 0.5, y2: 0 },
  { kind: 'line', x1: -0.16, y1: -0.5, x2: -0.16, y2: 0.5 },
  { kind: 'line', x1: 0.16, y1: -0.5, x2: 0.16, y2: 0.5 },
];

const DESK_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.63 },
  { kind: 'rect', x: -0.15, y: 0.18, w: 0.3, h: 0.32 }, // study chair strictly inside [-0.5, 0.5]
  { kind: 'rect', x: -0.25, y: -0.4, w: 0.5, h: 0.2 }, // monitor / laptop
];

const BOOKSHELF_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.25, y1: -0.5, x2: -0.25, y2: 0.5 },
  { kind: 'line', x1: 0, y1: -0.5, x2: 0, y2: 0.5 },
  { kind: 'line', x1: 0.25, y1: -0.5, x2: 0.25, y2: 0.5 },
];

const VANITY_SINGLE_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.28, y: -0.32, w: 0.56, h: 0.64 },
  { kind: 'circle', cx: 0, cy: 0, r: 0.08 },
];

const SHOWER_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
  { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
  { kind: 'circle', cx: 0, cy: 0, r: 0.08 },
];

const NIGHTSTAND_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'circle', cx: 0, cy: 0, r: 0.16 },
];

const BED_DOUBLE_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.08 }, // headboard
  { kind: 'rect', x: -0.44, y: -0.38, w: 0.4, h: 0.2 }, // left pillow
  { kind: 'rect', x: 0.04, y: -0.38, w: 0.4, h: 0.2 }, // right pillow
  { kind: 'line', x1: -0.5, y1: -0.1, x2: 0.5, y2: -0.1 }, // duvet fold
  { kind: 'line', x1: -0.5, y1: 0.1, x2: 0.5, y2: -0.1 },
];

const TATAMI_BED_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.46, y: -0.46, w: 0.92, h: 0.92 },
  { kind: 'rect', x: -0.32, y: -0.4, w: 0.64, h: 0.18 }, // pillow
  { kind: 'line', x1: -0.5, y1: 0, x2: 0.5, y2: 0 }, // tatami mat seam
  { kind: 'line', x1: -0.5, y1: 0.32, x2: 0.5, y2: 0.32 }, // storage drawer edge
];

const ISLAND_PRIMITIVES: BlockPrimitive[] = [
  { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
  { kind: 'rect', x: -0.42, y: -0.35, w: 0.26, h: 0.7 }, // prep basin
  { kind: 'circle', cx: -0.29, cy: 0, r: 0.08 },
  { kind: 'line', x1: -0.08, y1: -0.5, x2: -0.08, y2: 0.5 },
];

export const CAD_BLOCK_LIBRARY: Record<string, CadBlockDefinition> = {
  // ---- Living Room: Sofas, Coffee Tables, TV Consoles ----
  SOFA_SINGLE_850: {
    block_name: 'SOFA_SINGLE_850',
    label: '单人休闲沙发 850',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 850,
    defaultDepth: 850,
    minFrontClearanceMm: 700,
    sizeTier: 'compact',
    family3d: 'sofa',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.24 },
      { kind: 'rect', x: -0.5, y: -0.26, w: 0.14, h: 0.76 },
      { kind: 'rect', x: 0.36, y: -0.26, w: 0.14, h: 0.76 },
    ],
  },
  SOFA_2SEAT_1800: {
    block_name: 'SOFA_2SEAT_1800',
    label: '双人直排沙发 1800',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 1800,
    defaultDepth: 880,
    minFrontClearanceMm: 850,
    sizeTier: 'compact',
    family3d: 'sofa',
    primitives: SOFA_2SEAT_PRIMITIVES,
  },
  SOFA_3SEAT_2100: {
    block_name: 'SOFA_3SEAT_2100',
    label: '紧凑三人沙发 2100',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2100,
    defaultDepth: 900,
    minFrontClearanceMm: 850,
    sizeTier: 'compact',
    family3d: 'sofa',
    primitives: SOFA_STRAIGHT_PRIMITIVES,
  },
  SOFA_3SEAT_2400: {
    block_name: 'SOFA_3SEAT_2400',
    label: '三人直排沙发 2400',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2400,
    defaultDepth: 950,
    minFrontClearanceMm: 900,
    sizeTier: 'standard',
    family3d: 'sofa',
    primitives: SOFA_STRAIGHT_PRIMITIVES,
  },
  SOFA_3SEAT_2800: {
    block_name: 'SOFA_3SEAT_2800',
    label: '宽敞四人直排沙发 2800',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2800,
    defaultDepth: 980,
    minFrontClearanceMm: 900,
    sizeTier: 'generous',
    family3d: 'sofa',
    primitives: SOFA_STRAIGHT_PRIMITIVES,
  },
  SOFA_L_2600: {
    block_name: 'SOFA_L_2600',
    label: '紧凑L型贵妃沙发 2600',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2600,
    defaultDepth: 1550,
    minFrontClearanceMm: 850,
    sizeTier: 'compact',
    family3d: 'sofa_l',
    primitives: SOFA_L_PRIMITIVES,
  },
  SOFA_L_2800: {
    block_name: 'SOFA_L_2800',
    label: 'L型贵妃沙发 2800',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2800,
    defaultDepth: 1650,
    minFrontClearanceMm: 900,
    sizeTier: 'standard',
    family3d: 'sofa_l',
    primitives: SOFA_L_PRIMITIVES,
  },
  SOFA_L_3200: {
    block_name: 'SOFA_L_3200',
    label: '宽敞L型贵妃沙发 3200',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 3200,
    defaultDepth: 1750,
    minFrontClearanceMm: 950,
    sizeTier: 'generous',
    family3d: 'sofa_l',
    primitives: SOFA_L_PRIMITIVES,
  },
  COFFEE_TABLE_900: {
    block_name: 'COFFEE_TABLE_900',
    label: '紧凑茶几 900×550',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 900,
    defaultDepth: 550,
    sizeTier: 'compact',
    family3d: 'coffee_table',
    primitives: COFFEE_TABLE_PRIMITIVES,
  },
  COFFEE_TABLE_1200: {
    block_name: 'COFFEE_TABLE_1200',
    label: '茶几 1200×650',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 1200,
    defaultDepth: 650,
    sizeTier: 'standard',
    family3d: 'coffee_table',
    primitives: COFFEE_TABLE_PRIMITIVES,
  },
  COFFEE_TABLE_1400: {
    block_name: 'COFFEE_TABLE_1400',
    label: '宽敞茶几 1400×750',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 1400,
    defaultDepth: 750,
    sizeTier: 'generous',
    family3d: 'coffee_table',
    primitives: COFFEE_TABLE_PRIMITIVES,
  },
  TV_CONSOLE_1600: {
    block_name: 'TV_CONSOLE_1600',
    label: '紧凑电视柜 1600×400',
    category: 'living',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 400,
    sizeTier: 'compact',
    family3d: 'tv_console',
    primitives: TV_CONSOLE_PRIMITIVES,
  },
  TV_CONSOLE_2200: {
    block_name: 'TV_CONSOLE_2200',
    label: '电视柜 2200×420',
    category: 'living',
    layer: '07_FURN_FIXED',
    defaultWidth: 2200,
    defaultDepth: 420,
    sizeTier: 'standard',
    family3d: 'tv_console',
    primitives: TV_CONSOLE_PRIMITIVES,
  },
  TV_CONSOLE_2800: {
    block_name: 'TV_CONSOLE_2800',
    label: '宽敞电视柜 2800×450',
    category: 'living',
    layer: '07_FURN_FIXED',
    defaultWidth: 2800,
    defaultDepth: 450,
    sizeTier: 'generous',
    family3d: 'tv_console',
    primitives: TV_CONSOLE_PRIMITIVES,
  },

  // ---- Dining Room: Tables, Banquettes, Islands ----
  DINING_TABLE_2P: {
    block_name: 'DINING_TABLE_2P',
    label: '二人餐桌椅 900×1150',
    category: 'dining',
    layer: '08_FURN_MOVE',
    defaultWidth: 900,
    defaultDepth: 1150,
    minFrontClearanceMm: 750,
    sizeTier: 'compact',
    family3d: 'dining_table',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.32, w: 1, h: 0.64 },
      { kind: 'rect', x: -0.18, y: -0.5, w: 0.36, h: 0.14 },
      { kind: 'rect', x: -0.18, y: 0.36, w: 0.36, h: 0.14 },
    ],
  },
  DINING_TABLE_4P: {
    block_name: 'DINING_TABLE_4P',
    label: '四人餐桌椅 1300×1250',
    category: 'dining',
    layer: '08_FURN_MOVE',
    defaultWidth: 1300,
    defaultDepth: 1250,
    minFrontClearanceMm: 800,
    sizeTier: 'standard',
    morphGroup: 'dining_4p',
    family3d: 'dining_table',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.32, w: 1, h: 0.64 },
      { kind: 'rect', x: -0.34, y: -0.5, w: 0.26, h: 0.14 },
      { kind: 'rect', x: 0.08, y: -0.5, w: 0.26, h: 0.14 },
      { kind: 'rect', x: -0.34, y: 0.36, w: 0.26, h: 0.14 },
      { kind: 'rect', x: 0.08, y: 0.36, w: 0.26, h: 0.14 },
    ],
  },
  DINING_TABLE_6P: {
    block_name: 'DINING_TABLE_6P',
    label: '六人餐桌椅 1600×1300',
    category: 'dining',
    layer: '08_FURN_MOVE',
    defaultWidth: 1600,
    defaultDepth: 1300,
    minFrontClearanceMm: 800,
    sizeTier: 'generous',
    morphGroup: 'dining_6p',
    family3d: 'dining_table',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.32, w: 1, h: 0.64 },
      // Chairs tucked strictly inside [-0.5, 0.5] total footprint
      { kind: 'rect', x: -0.4, y: -0.5, w: 0.22, h: 0.14 },
      { kind: 'rect', x: -0.11, y: -0.5, w: 0.22, h: 0.14 },
      { kind: 'rect', x: 0.18, y: -0.5, w: 0.22, h: 0.14 },
      { kind: 'rect', x: -0.4, y: 0.36, w: 0.22, h: 0.14 },
      { kind: 'rect', x: -0.11, y: 0.36, w: 0.22, h: 0.14 },
      { kind: 'rect', x: 0.18, y: 0.36, w: 0.22, h: 0.14 },
    ],
  },
  DINING_TABLE_ROUND_1350: {
    block_name: 'DINING_TABLE_ROUND_1350',
    label: '圆餐桌 1350×1350',
    category: 'dining',
    layer: '08_FURN_MOVE',
    defaultWidth: 1350,
    defaultDepth: 1350,
    minFrontClearanceMm: 800,
    sizeTier: 'generous',
    family3d: 'dining_table',
    primitives: [
      { kind: 'circle', cx: 0, cy: 0, r: 0.36 },
      { kind: 'rect', x: -0.12, y: -0.5, w: 0.24, h: 0.12 },
      { kind: 'rect', x: -0.12, y: 0.38, w: 0.24, h: 0.12 },
      { kind: 'rect', x: -0.5, y: -0.12, w: 0.12, h: 0.24 },
      { kind: 'rect', x: 0.38, y: -0.12, w: 0.12, h: 0.24 },
    ],
  },
  DINING_BANQUETTE_4P: {
    block_name: 'DINING_BANQUETTE_4P',
    label: '四人靠墙卡座餐桌 1300×1050',
    category: 'dining',
    layer: '07_FURN_FIXED',
    defaultWidth: 1300,
    defaultDepth: 1050,
    minFrontClearanceMm: 750,
    sizeTier: 'compact',
    morphGroup: 'dining_4p',
    wallBackedSeat: true,
    family3d: 'dining_banquette',
    primitives: [
      // Wall-backed bench along local -Y [-0.5, -0.22]
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.28 },
      { kind: 'line', x1: -0.5, y1: -0.4, x2: 0.5, y2: -0.4 },
      // Table top [-0.18, 0.32]
      { kind: 'rect', x: -0.5, y: -0.18, w: 1, h: 0.5 },
      // Front chairs along +Y [0.36, 0.5]
      { kind: 'rect', x: -0.34, y: 0.36, w: 0.26, h: 0.14 },
      { kind: 'rect', x: 0.08, y: 0.36, w: 0.26, h: 0.14 },
    ],
  },
  DINING_BANQUETTE_6P: {
    block_name: 'DINING_BANQUETTE_6P',
    label: '六人靠墙卡座餐桌 1600×1050',
    category: 'dining',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 1050,
    minFrontClearanceMm: 750,
    sizeTier: 'standard',
    morphGroup: 'dining_6p',
    wallBackedSeat: true,
    family3d: 'dining_banquette',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.28 },
      { kind: 'line', x1: -0.5, y1: -0.4, x2: 0.5, y2: -0.4 },
      { kind: 'rect', x: -0.5, y: -0.18, w: 1, h: 0.5 },
      { kind: 'rect', x: -0.4, y: 0.36, w: 0.22, h: 0.14 },
      { kind: 'rect', x: -0.11, y: 0.36, w: 0.22, h: 0.14 },
      { kind: 'rect', x: 0.18, y: 0.36, w: 0.22, h: 0.14 },
    ],
  },
  ISLAND_1400: {
    block_name: 'ISLAND_1400',
    label: '紧凑中岛吧台 1400×750',
    category: 'dining',
    layer: '07_FURN_FIXED',
    defaultWidth: 1400,
    defaultDepth: 750,
    minFrontClearanceMm: 850,
    clearanceZone: { frontMm: 700, label: '中岛操作净区 700mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 4200 },
    sizeTier: 'compact',
    family3d: 'island',
    primitives: ISLAND_PRIMITIVES,
  },
  ISLAND_1800: {
    block_name: 'ISLAND_1800',
    label: '中岛吧台 1800×800',
    category: 'dining',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 800,
    minFrontClearanceMm: 900,
    clearanceZone: { frontMm: 750, label: '中岛操作净区 750mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 4200 },
    sizeTier: 'standard',
    family3d: 'island',
    primitives: ISLAND_PRIMITIVES,
  },
  ISLAND_2200: {
    block_name: 'ISLAND_2200',
    label: '宽敞中岛吧台 2200×900',
    category: 'dining',
    layer: '07_FURN_FIXED',
    defaultWidth: 2200,
    defaultDepth: 900,
    minFrontClearanceMm: 900,
    clearanceZone: { frontMm: 800, label: '宽敞中岛操作净区 800mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 4200 },
    sizeTier: 'generous',
    family3d: 'island',
    primitives: ISLAND_PRIMITIVES,
  },

  // ---- Bedroom: Beds, Tatami, Nightstands ----
  BED_1800x2000: {
    block_name: 'BED_1800x2000',
    label: '双人床 1800×2000',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 1800,
    defaultDepth: 2000,
    minFrontClearanceMm: 500,
    sizeTier: 'generous',
    family3d: 'bed',
    primitives: BED_DOUBLE_PRIMITIVES,
  },
  BED_2000x2200: {
    block_name: 'BED_2000x2200',
    label: '特大双人床 2000×2200',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 2000,
    defaultDepth: 2200,
    minFrontClearanceMm: 550,
    sizeTier: 'generous',
    family3d: 'bed',
    primitives: BED_DOUBLE_PRIMITIVES,
  },
  BED_1500x2000: {
    block_name: 'BED_1500x2000',
    label: '次卧双人床 1500×2000',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 1500,
    defaultDepth: 2000,
    minFrontClearanceMm: 500,
    sizeTier: 'standard',
    family3d: 'bed',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.08 },
      { kind: 'rect', x: -0.44, y: -0.38, w: 0.4, h: 0.2 },
      { kind: 'rect', x: 0.04, y: -0.38, w: 0.4, h: 0.2 },
      { kind: 'line', x1: -0.5, y1: -0.08, x2: 0.5, y2: -0.08 },
    ],
  },
  BED_1200x2000: {
    block_name: 'BED_1200x2000',
    label: '单人床 1200×2000',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 1200,
    defaultDepth: 2000,
    minFrontClearanceMm: 500,
    sizeTier: 'compact',
    family3d: 'bed',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.08 },
      { kind: 'rect', x: -0.3, y: -0.38, w: 0.6, h: 0.2 },
      { kind: 'line', x1: -0.5, y1: -0.08, x2: 0.5, y2: -0.08 },
    ],
  },
  TATAMI_BED_1500x2000: {
    block_name: 'TATAMI_BED_1500x2000',
    label: '定制榻榻米床 1500×2000',
    category: 'bedroom',
    layer: '07_FURN_FIXED',
    defaultWidth: 1500,
    defaultDepth: 2000,
    minFrontClearanceMm: 450,
    sizeTier: 'compact',
    family3d: 'tatami_bed',
    primitives: TATAMI_BED_PRIMITIVES,
  },
  TATAMI_BED_1800x2000: {
    block_name: 'TATAMI_BED_1800x2000',
    label: '定制榻榻米床 1800×2000',
    category: 'bedroom',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 2000,
    minFrontClearanceMm: 450,
    sizeTier: 'standard',
    family3d: 'tatami_bed',
    primitives: TATAMI_BED_PRIMITIVES,
  },
  NIGHTSTAND_400: {
    block_name: 'NIGHTSTAND_400',
    label: '窄床头柜 400×400',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 400,
    defaultDepth: 400,
    sizeTier: 'compact',
    family3d: 'nightstand',
    primitives: NIGHTSTAND_PRIMITIVES,
  },
  NIGHTSTAND_500: {
    block_name: 'NIGHTSTAND_500',
    label: '床头柜 500×450',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 500,
    defaultDepth: 450,
    sizeTier: 'standard',
    family3d: 'nightstand',
    primitives: NIGHTSTAND_PRIMITIVES,
  },
  NIGHTSTAND_600: {
    block_name: 'NIGHTSTAND_600',
    label: '宽床头柜 600×450',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 600,
    defaultDepth: 450,
    sizeTier: 'generous',
    family3d: 'nightstand',
    primitives: NIGHTSTAND_PRIMITIVES,
  },

  // ---- Storage: Wardrobes (Swing + Sliding), Shoe Cabinets, Sideboards ----
  WARDROBE_1200: {
    block_name: 'WARDROBE_1200',
    label: '紧凑平开门衣柜 1200×600',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1200,
    defaultDepth: 600,
    isTallCabinet: true,
    clearanceZone: { frontMm: 550, label: '衣柜开柜门区 550mm' },
    sizeTier: 'compact',
    morphGroup: 'wardrobe_1200',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SWING_PRIMITIVES,
  },
  WARDROBE_SLIDING_1200: {
    block_name: 'WARDROBE_SLIDING_1200',
    label: '紧凑推拉门衣柜 1200×620',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1200,
    defaultDepth: 620,
    isTallCabinet: true,
    clearanceZone: { frontMm: 420, label: '推拉门衣柜取物净区 420mm' },
    sizeTier: 'compact',
    morphGroup: 'wardrobe_1200',
    doorClearanceMode: 'sliding',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SLIDING_PRIMITIVES,
  },
  WARDROBE_1800: {
    block_name: 'WARDROBE_1800',
    label: '标准衣柜 1800×600',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 600,
    isTallCabinet: true,
    clearanceZone: { frontMm: 550, label: '衣柜开柜门区 550mm' },
    sizeTier: 'standard',
    morphGroup: 'wardrobe_1800',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SWING_PRIMITIVES,
  },
  WARDROBE_SLIDING_1800: {
    block_name: 'WARDROBE_SLIDING_1800',
    label: '推拉门衣柜 1800×620',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 620,
    isTallCabinet: true,
    clearanceZone: { frontMm: 420, label: '推拉门衣柜取物净区 420mm' },
    sizeTier: 'standard',
    morphGroup: 'wardrobe_1800',
    doorClearanceMode: 'sliding',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SLIDING_PRIMITIVES,
  },
  WARDROBE_2400: {
    block_name: 'WARDROBE_2400',
    label: '通顶衣柜 2400×600',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 2400,
    defaultDepth: 600,
    isTallCabinet: true,
    clearanceZone: { frontMm: 550, label: '衣柜开柜门区 550mm' },
    sizeTier: 'generous',
    morphGroup: 'wardrobe_2400',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SWING_PRIMITIVES,
  },
  WARDROBE_SLIDING_2400: {
    block_name: 'WARDROBE_SLIDING_2400',
    label: '推拉门通顶衣柜 2400×620',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 2400,
    defaultDepth: 620,
    isTallCabinet: true,
    clearanceZone: { frontMm: 420, label: '推拉门衣柜取物净区 420mm' },
    sizeTier: 'generous',
    morphGroup: 'wardrobe_2400',
    doorClearanceMode: 'sliding',
    family3d: 'tall_cabinet',
    primitives: WARDROBE_SLIDING_PRIMITIVES,
  },
  SHOE_CABINET_1000: {
    block_name: 'SHOE_CABINET_1000',
    label: '紧凑玄关鞋柜 1000×350',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1000,
    defaultDepth: 350,
    isTallCabinet: true,
    sizeTier: 'compact',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SHOE_CABINET_PRIMITIVES,
  },
  SHOE_CABINET_1600: {
    block_name: 'SHOE_CABINET_1600',
    label: '玄关鞋柜 1600×380',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 380,
    isTallCabinet: true,
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SHOE_CABINET_PRIMITIVES,
  },
  SHOE_CABINET_2200: {
    block_name: 'SHOE_CABINET_2200',
    label: '通顶玄关柜 2200×380',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 2200,
    defaultDepth: 380,
    isTallCabinet: true,
    sizeTier: 'generous',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SHOE_CABINET_PRIMITIVES,
  },
  SIDEBOARD_1200: {
    block_name: 'SIDEBOARD_1200',
    label: '紧凑餐边高柜 1200×380',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1200,
    defaultDepth: 380,
    isTallCabinet: true,
    sizeTier: 'compact',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SIDEBOARD_PRIMITIVES,
  },
  SIDEBOARD_1800: {
    block_name: 'SIDEBOARD_1800',
    label: '餐边高柜 1800×420',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 420,
    isTallCabinet: true,
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SIDEBOARD_PRIMITIVES,
  },
  SIDEBOARD_2400: {
    block_name: 'SIDEBOARD_2400',
    label: '宽幅餐边高柜 2400×420',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 2400,
    defaultDepth: 420,
    isTallCabinet: true,
    sizeTier: 'generous',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: SIDEBOARD_PRIMITIVES,
  },

  // ---- Study: Desks & Bookshelves ----
  DESK_1100: {
    block_name: 'DESK_1100',
    label: '紧凑书桌椅 1100×850',
    category: 'study',
    layer: '08_FURN_MOVE',
    defaultWidth: 1100,
    defaultDepth: 850,
    minFrontClearanceMm: 750,
    sizeTier: 'compact',
    family3d: 'desk',
    primitives: DESK_PRIMITIVES,
  },
  DESK_1400: {
    block_name: 'DESK_1400',
    label: '书桌椅 1400×950',
    category: 'study',
    layer: '08_FURN_MOVE',
    defaultWidth: 1400,
    defaultDepth: 950,
    minFrontClearanceMm: 800,
    sizeTier: 'standard',
    family3d: 'desk',
    primitives: DESK_PRIMITIVES,
  },
  DESK_1800: {
    block_name: 'DESK_1800',
    label: '双人长书桌椅 1800×950',
    category: 'study',
    layer: '08_FURN_MOVE',
    defaultWidth: 1800,
    defaultDepth: 950,
    minFrontClearanceMm: 800,
    sizeTier: 'generous',
    family3d: 'desk',
    primitives: DESK_PRIMITIVES,
  },
  BOOKSHELF_1200: {
    block_name: 'BOOKSHELF_1200',
    label: '紧凑通顶书柜 1200×350',
    category: 'study',
    layer: '07_FURN_FIXED',
    defaultWidth: 1200,
    defaultDepth: 350,
    isTallCabinet: true,
    sizeTier: 'compact',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: BOOKSHELF_PRIMITIVES,
  },
  BOOKSHELF_2000: {
    block_name: 'BOOKSHELF_2000',
    label: '通顶书柜 2000×350',
    category: 'study',
    layer: '07_FURN_FIXED',
    defaultWidth: 2000,
    defaultDepth: 350,
    isTallCabinet: true,
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: BOOKSHELF_PRIMITIVES,
  },

  // ---- Bathroom & Laundry ----
  TOILET_WALLHUNG: {
    block_name: 'TOILET_WALLHUNG',
    label: '壁挂坐便器 380×620',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 380,
    defaultDepth: 620,
    isToilet: true,
    minFrontClearanceMm: 550,
    clearanceZone: { frontMm: 550, label: '壁挂坐便器前方净区 550mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 1800 },
    sizeTier: 'compact',
    family3d: 'toilet',
    primitives: [
      { kind: 'rect', x: -0.45, y: -0.5, w: 0.9, h: 0.22 },
      { kind: 'circle', cx: 0, cy: 0.16, r: 0.42 },
    ],
  },
  TOILET_STD: {
    block_name: 'TOILET_STD',
    label: '坐便器 400×680',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 400,
    defaultDepth: 680,
    isToilet: true,
    minFrontClearanceMm: 600,
    clearanceZone: { frontMm: 600, label: '坐便器前方净区 600mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 1800 },
    sizeTier: 'standard',
    family3d: 'toilet',
    primitives: [
      { kind: 'rect', x: -0.45, y: -0.5, w: 0.9, h: 0.28 }, // tank
      { kind: 'circle', cx: 0, cy: 0.14, r: 0.42 }, // bowl
    ],
  },
  VANITY_800: {
    block_name: 'VANITY_800',
    label: '紧凑浴室柜 800×480',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 800,
    defaultDepth: 480,
    minFrontClearanceMm: 550,
    clearanceZone: { frontMm: 550, label: '紧凑洗手台操作区 550mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'compact',
    family3d: 'vanity',
    primitives: VANITY_SINGLE_PRIMITIVES,
  },
  VANITY_1000: {
    block_name: 'VANITY_1000',
    label: '浴室柜 1000×520',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 1000,
    defaultDepth: 520,
    minFrontClearanceMm: 600,
    clearanceZone: { frontMm: 600, label: '洗手台操作区 600mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'standard',
    family3d: 'vanity',
    primitives: VANITY_SINGLE_PRIMITIVES,
  },
  VANITY_DOUBLE_1500: {
    block_name: 'VANITY_DOUBLE_1500',
    label: '双台盆浴室柜 1500×520',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 1500,
    defaultDepth: 520,
    minFrontClearanceMm: 600,
    clearanceZone: { frontMm: 600, label: '双台盆操作区 600mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'generous',
    family3d: 'vanity',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.44, y: -0.32, w: 0.36, h: 0.64 },
      { kind: 'circle', cx: -0.26, cy: 0, r: 0.07 },
      { kind: 'rect', x: 0.08, y: -0.32, w: 0.36, h: 0.64 },
      { kind: 'circle', cx: 0.26, cy: 0, r: 0.07 },
    ],
  },
  SHOWER_850x850: {
    block_name: 'SHOWER_850x850',
    label: '紧凑淋浴房 850×850',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 850,
    defaultDepth: 850,
    clearanceZone: { frontMm: 500, label: '淋浴房出入区 500mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'compact',
    family3d: 'shower',
    primitives: SHOWER_PRIMITIVES,
  },
  SHOWER_900x900: {
    block_name: 'SHOWER_900x900',
    label: '淋浴房 900×900',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 900,
    defaultDepth: 900,
    clearanceZone: { frontMm: 550, label: '淋浴房出入区 550mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'standard',
    family3d: 'shower',
    primitives: SHOWER_PRIMITIVES,
  },
  SHOWER_1200x900: {
    block_name: 'SHOWER_1200x900',
    label: '宽敞淋浴房 1200×900',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 1200,
    defaultDepth: 900,
    clearanceZone: { frontMm: 550, label: '宽敞淋浴房出入区 550mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'generous',
    family3d: 'shower',
    primitives: SHOWER_PRIMITIVES,
  },
  WASHER_600: {
    block_name: 'WASHER_600',
    label: '滚筒洗衣机 600×600',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 600,
    defaultDepth: 600,
    clearanceZone: { frontMm: 700, sideMm: 20, label: '洗衣机开门操作区 700mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'compact',
    doorClearanceMode: 'swing',
    family3d: 'low_appliance',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'circle', cx: 0, cy: 0, r: 0.34 },
      { kind: 'line', x1: -0.5, y1: -0.3, x2: 0.5, y2: -0.3 },
    ],
  },
  WASHER_DRYER_600: {
    block_name: 'WASHER_DRYER_600',
    label: '洗烘套装 600×650',
    category: 'bath',
    layer: '07_FURN_FIXED',
    defaultWidth: 600,
    defaultDepth: 650,
    isTallCabinet: true,
    clearanceZone: { frontMm: 700, sideMm: 20, label: '洗烘套装开门操作区 700mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'washer_tower',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'circle', cx: 0, cy: 0.04, r: 0.34 },
      { kind: 'circle', cx: 0, cy: 0.04, r: 0.2 },
      { kind: 'line', x1: -0.5, y1: -0.32, x2: 0.5, y2: -0.32 },
    ],
  },

  // ---- Kitchen: Modular Segments & Appliances ----
  KITCHEN_COUNTER_SINK_900: {
    block_name: 'KITCHEN_COUNTER_SINK_900',
    label: '水槽橱柜段 900×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 900,
    defaultDepth: 600,
    clearanceZone: { frontMm: 750, label: '水槽操作净区 750mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 4000 },
    sizeTier: 'compact',
    family3d: 'kitchen_counter',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.36, y: -0.34, w: 0.72, h: 0.68 },
      { kind: 'circle', cx: 0, cy: 0, r: 0.1 },
    ],
  },
  KITCHEN_COUNTER_PREP_800: {
    block_name: 'KITCHEN_COUNTER_PREP_800',
    label: '备餐橱柜段 800×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 800,
    defaultDepth: 600,
    clearanceZone: { frontMm: 750, label: '备餐台面操作净区 750mm' },
    sizeTier: 'compact',
    family3d: 'kitchen_counter',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.45, y1: 0.35, x2: 0.45, y2: 0.35 },
    ],
  },
  KITCHEN_COUNTER_STOVE_900: {
    block_name: 'KITCHEN_COUNTER_STOVE_900',
    label: '灶台橱柜段 900×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 900,
    defaultDepth: 600,
    clearanceZone: { frontMm: 800, label: '灶台烹饪操作净区 800mm' },
    utilityNeeds: { requiresFlue: true, maxFlueDistMm: 3000 },
    sizeTier: 'compact',
    family3d: 'kitchen_counter',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.38, y: -0.34, w: 0.76, h: 0.68 },
      { kind: 'circle', cx: -0.18, cy: 0, r: 0.16 },
      { kind: 'circle', cx: 0.18, cy: 0, r: 0.16 },
    ],
  },
  KITCHEN_COUNTER_1600: {
    block_name: 'KITCHEN_COUNTER_1600',
    label: '橱柜台面 1600×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 600,
    clearanceZone: { frontMm: 800, label: '灶台操作净区 800mm' },
    utilityNeeds: { requiresFlue: true, maxFlueDistMm: 3000 },
    sizeTier: 'standard',
    family3d: 'kitchen_counter',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.35, y: -0.35, w: 0.7, h: 0.7 },
      { kind: 'circle', cx: -0.15, cy: 0, r: 0.16 },
      { kind: 'circle', cx: 0.15, cy: 0, r: 0.16 },
    ],
  },
  KITCHEN_COUNTER_2400: {
    block_name: 'KITCHEN_COUNTER_2400',
    label: '橱柜台面 2400×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 2400,
    defaultDepth: 600,
    clearanceZone: { frontMm: 800, label: '橱柜操作与开柜门区 800mm' },
    utilityNeeds: {
      requiresDrain: true,
      requiresWater: true,
      requiresFlue: true,
      maxDrainDistMm: 4000,
      maxFlueDistMm: 3000,
    },
    sizeTier: 'generous',
    family3d: 'kitchen_counter',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      // Double sink
      { kind: 'rect', x: -0.44, y: -0.35, w: 0.28, h: 0.7 },
      { kind: 'circle', cx: -0.3, cy: 0, r: 0.08 },
      // Double burner stove
      { kind: 'rect', x: 0.12, y: -0.35, w: 0.32, h: 0.7 },
      { kind: 'circle', cx: 0.21, cy: 0, r: 0.16 },
      { kind: 'circle', cx: 0.35, cy: 0, r: 0.16 },
    ],
  },
  FRIDGE_650: {
    block_name: 'FRIDGE_650',
    label: '零嵌法式冰箱 650×650',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 650,
    defaultDepth: 650,
    isTallCabinet: true,
    clearanceZone: { frontMm: 700, sideMm: 20, label: '零嵌冰箱开门净区 700mm' },
    sizeTier: 'compact',
    doorClearanceMode: 'swing',
    family3d: 'fridge',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: 0, y1: 0.38, x2: 0, y2: 0.5 },
    ],
  },
  FRIDGE_900: {
    block_name: 'FRIDGE_900',
    label: '对开门冰箱 900×700',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 900,
    defaultDepth: 700,
    isTallCabinet: true,
    clearanceZone: { frontMm: 750, sideMm: 50, label: '冰箱开门与散热净区 750mm' },
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'fridge',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: 0, y1: 0.38, x2: 0, y2: 0.5 },
    ],
  },
  APPLIANCE_TOWER_600: {
    block_name: 'APPLIANCE_TOWER_600',
    label: '嵌入式蒸烤箱高柜 600×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 600,
    defaultDepth: 600,
    isTallCabinet: true,
    clearanceZone: { frontMm: 750, label: '蒸烤箱下拉门净区 750mm' },
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'tall_cabinet',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.36, y: -0.36, w: 0.72, h: 0.72 },
      { kind: 'line', x1: -0.36, y1: 0.18, x2: 0.36, y2: 0.18 },
    ],
  },
  DISHWASHER_600: {
    block_name: 'DISHWASHER_600',
    label: '嵌入式洗碗机 600×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 600,
    defaultDepth: 600,
    clearanceZone: { frontMm: 700, label: '洗碗机开门净区 700mm' },
    utilityNeeds: { requiresDrain: true, requiresWater: true, maxDrainDistMm: 3500 },
    sizeTier: 'standard',
    doorClearanceMode: 'swing',
    family3d: 'low_appliance',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.34, y: -0.22, w: 0.68, h: 0.56 },
      { kind: 'line', x1: -0.5, y1: -0.32, x2: 0.5, y2: -0.32 },
    ],
  },
  AC_UNIT_900: {
    block_name: 'AC_UNIT_900',
    label: '壁挂空调内机 900×240',
    category: 'living',
    layer: '07_FURN_FIXED',
    defaultWidth: 900,
    defaultDepth: 240,
    sizeTier: 'standard',
    family3d: 'wall_ac',
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.42, y1: 0.15, x2: 0.42, y2: 0.15 },
      { kind: 'line', x1: -0.42, y1: 0.35, x2: 0.42, y2: 0.35 },
    ],
  },
};

export function getBlockDefinition(blockName: string): CadBlockDefinition {
  if (CAD_BLOCK_LIBRARY[blockName]) {
    return CAD_BLOCK_LIBRARY[blockName];
  }
  const upper = blockName.toUpperCase();
  if (upper.includes('SOFA_L')) return CAD_BLOCK_LIBRARY.SOFA_L_2800;
  if (upper.includes('SOFA')) return CAD_BLOCK_LIBRARY.SOFA_3SEAT_2400;
  if (upper.includes('TATAMI')) return CAD_BLOCK_LIBRARY.TATAMI_BED_1500x2000;
  if (upper.includes('BED_18')) return CAD_BLOCK_LIBRARY.BED_1800x2000;
  if (upper.includes('BED_15')) return CAD_BLOCK_LIBRARY.BED_1500x2000;
  if (upper.includes('BED')) return CAD_BLOCK_LIBRARY.BED_1200x2000;
  if (upper.includes('TOILET') || upper.includes('WC')) return CAD_BLOCK_LIBRARY.TOILET_STD;
  if (upper.includes('DOUBLE') && (upper.includes('VANITY') || upper.includes('BASIN')))
    return CAD_BLOCK_LIBRARY.VANITY_DOUBLE_1500;
  if (upper.includes('VANITY') || upper.includes('BASIN')) return CAD_BLOCK_LIBRARY.VANITY_1000;
  if (upper.includes('SHOWER')) return CAD_BLOCK_LIBRARY.SHOWER_900x900;
  if (upper.includes('BANQUETTE')) return CAD_BLOCK_LIBRARY.DINING_BANQUETTE_4P;
  if (upper.includes('DINING') || upper.includes('TABLE')) return CAD_BLOCK_LIBRARY.DINING_TABLE_6P;
  if (upper.includes('ISLAND')) return CAD_BLOCK_LIBRARY.ISLAND_1800;
  if (upper.includes('WARDROBE_SLIDING')) return CAD_BLOCK_LIBRARY.WARDROBE_SLIDING_1800;
  if (upper.includes('WARDROBE') || upper.includes('CLOSET')) return CAD_BLOCK_LIBRARY.WARDROBE_2400;
  if (upper.includes('DESK')) return CAD_BLOCK_LIBRARY.DESK_1400;
  if (upper.includes('DISHWASHER')) return CAD_BLOCK_LIBRARY.DISHWASHER_600;
  if (upper.includes('TOWER') || upper.includes('OVEN')) return CAD_BLOCK_LIBRARY.APPLIANCE_TOWER_600;
  if (upper.includes('KITCHEN') || upper.includes('COUNTER')) return CAD_BLOCK_LIBRARY.KITCHEN_COUNTER_2400;
  if (upper.includes('FRIDGE')) return CAD_BLOCK_LIBRARY.FRIDGE_900;
  if (upper.includes('TV')) return CAD_BLOCK_LIBRARY.TV_CONSOLE_2200;
  if (upper.includes('COFFEE')) return CAD_BLOCK_LIBRARY.COFFEE_TABLE_1200;
  if (upper.includes('SHOE')) return CAD_BLOCK_LIBRARY.SHOE_CABINET_1600;
  if (upper.includes('SIDEBOARD')) return CAD_BLOCK_LIBRARY.SIDEBOARD_1800;
  if (upper.includes('NIGHT')) return CAD_BLOCK_LIBRARY.NIGHTSTAND_500;
  if (upper.includes('BOOK')) return CAD_BLOCK_LIBRARY.BOOKSHELF_2000;
  if (upper.includes('DRYER')) return CAD_BLOCK_LIBRARY.WASHER_DRYER_600;
  if (upper.includes('WASHER')) return CAD_BLOCK_LIBRARY.WASHER_600;
  if (upper.includes('AC_')) return CAD_BLOCK_LIBRARY.AC_UNIT_900;
  return {
    block_name: blockName,
    label: blockName,
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 1000,
    defaultDepth: 600,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
    ],
  };
}
