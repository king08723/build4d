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
  primitives: BlockPrimitive[];
}

export const CAD_BLOCK_LIBRARY: Record<string, CadBlockDefinition> = {
  SOFA_3SEAT_2400: {
    block_name: 'SOFA_3SEAT_2400',
    label: '三人直排沙发 2400',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2400,
    defaultDepth: 950,
    minFrontClearanceMm: 900,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.24 }, // backrest
      { kind: 'rect', x: -0.5, y: -0.26, w: 0.1, h: 0.76 }, // left arm
      { kind: 'rect', x: 0.4, y: -0.26, w: 0.1, h: 0.76 }, // right arm
      { kind: 'line', x1: -0.133, y1: -0.26, x2: -0.133, y2: 0.5 },
      { kind: 'line', x1: 0.133, y1: -0.26, x2: 0.133, y2: 0.5 },
    ],
  },
  SOFA_L_2800: {
    block_name: 'SOFA_L_2800',
    label: 'L型贵妃沙发 2800',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 2800,
    defaultDepth: 1650,
    minFrontClearanceMm: 900,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.58 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.15 },
      { kind: 'rect', x: 0.16, y: 0.08, w: 0.34, h: 0.42 },
      { kind: 'line', x1: -0.17, y1: -0.35, x2: -0.17, y2: 0.08 },
      { kind: 'line', x1: 0.16, y1: -0.35, x2: 0.16, y2: 0.08 },
    ],
  },
  COFFEE_TABLE_1200: {
    block_name: 'COFFEE_TABLE_1200',
    label: '茶几 1200×650',
    category: 'living',
    layer: '08_FURN_MOVE',
    defaultWidth: 1200,
    defaultDepth: 650,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.42, y: -0.4, w: 0.84, h: 0.8 },
    ],
  },
  TV_CONSOLE_2200: {
    block_name: 'TV_CONSOLE_2200',
    label: '电视柜 2200×420',
    category: 'living',
    layer: '07_FURN_FIXED',
    defaultWidth: 2200,
    defaultDepth: 420,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.35, y: -0.12, w: 0.7, h: 0.2 }, // TV silhouette
      { kind: 'line', x1: -0.16, y1: -0.5, x2: -0.16, y2: 0.5 },
      { kind: 'line', x1: 0.16, y1: -0.5, x2: 0.16, y2: 0.5 },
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
  DINING_TABLE_4P: {
    block_name: 'DINING_TABLE_4P',
    label: '四人餐桌椅 1300×1250',
    category: 'dining',
    layer: '08_FURN_MOVE',
    defaultWidth: 1300,
    defaultDepth: 1250,
    minFrontClearanceMm: 800,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.32, w: 1, h: 0.64 },
      { kind: 'rect', x: -0.34, y: -0.5, w: 0.26, h: 0.14 },
      { kind: 'rect', x: 0.08, y: -0.5, w: 0.26, h: 0.14 },
      { kind: 'rect', x: -0.34, y: 0.36, w: 0.26, h: 0.14 },
      { kind: 'rect', x: 0.08, y: 0.36, w: 0.26, h: 0.14 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.42, y: -0.35, w: 0.26, h: 0.7 }, // prep basin
      { kind: 'circle', cx: -0.29, cy: 0, r: 0.08 },
      { kind: 'line', x1: -0.08, y1: -0.5, x2: -0.08, y2: 0.5 },
    ],
  },
  BED_1800x2000: {
    block_name: 'BED_1800x2000',
    label: '双人床 1800×2000',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 1800,
    defaultDepth: 2000,
    minFrontClearanceMm: 500,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.08 }, // headboard
      { kind: 'rect', x: -0.44, y: -0.38, w: 0.4, h: 0.2 }, // left pillow
      { kind: 'rect', x: 0.04, y: -0.38, w: 0.4, h: 0.2 }, // right pillow
      { kind: 'line', x1: -0.5, y1: -0.1, x2: 0.5, y2: -0.1 }, // duvet fold
      { kind: 'line', x1: -0.5, y1: 0.1, x2: 0.5, y2: -0.1 },
    ],
  },
  BED_1500x2000: {
    block_name: 'BED_1500x2000',
    label: '次卧双人床 1500×2000',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 1500,
    defaultDepth: 2000,
    minFrontClearanceMm: 500,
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.08 },
      { kind: 'rect', x: -0.3, y: -0.38, w: 0.6, h: 0.2 },
      { kind: 'line', x1: -0.5, y1: -0.08, x2: 0.5, y2: -0.08 },
    ],
  },
  NIGHTSTAND_500: {
    block_name: 'NIGHTSTAND_500',
    label: '床头柜 500×450',
    category: 'bedroom',
    layer: '08_FURN_MOVE',
    defaultWidth: 500,
    defaultDepth: 450,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'circle', cx: 0, cy: 0, r: 0.16 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
      { kind: 'line', x1: -0.5, y1: 0.36, x2: 0.5, y2: 0.36 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
      { kind: 'line', x1: -0.5, y1: 0.36, x2: 0.5, y2: 0.36 },
    ],
  },
  SHOE_CABINET_1600: {
    block_name: 'SHOE_CABINET_1600',
    label: '玄关鞋柜 1600×380',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 380,
    isTallCabinet: true,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
    ],
  },
  SIDEBOARD_1800: {
    block_name: 'SIDEBOARD_1800',
    label: '餐边高柜 1800×420',
    category: 'storage',
    layer: '07_FURN_FIXED',
    defaultWidth: 1800,
    defaultDepth: 420,
    isTallCabinet: true,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: 0, x2: 0.5, y2: 0 },
      { kind: 'line', x1: -0.16, y1: -0.5, x2: -0.16, y2: 0.5 },
      { kind: 'line', x1: 0.16, y1: -0.5, x2: 0.16, y2: 0.5 },
    ],
  },
  DESK_1400: {
    block_name: 'DESK_1400',
    label: '书桌椅 1400×950',
    category: 'study',
    layer: '08_FURN_MOVE',
    defaultWidth: 1400,
    defaultDepth: 950,
    minFrontClearanceMm: 800,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 0.63 },
      { kind: 'rect', x: -0.15, y: 0.18, w: 0.3, h: 0.32 }, // study chair strictly inside [-0.5, 0.5]
      { kind: 'rect', x: -0.25, y: -0.4, w: 0.5, h: 0.2 }, // monitor / laptop
    ],
  },
  BOOKSHELF_2000: {
    block_name: 'BOOKSHELF_2000',
    label: '通顶书柜 2000×350',
    category: 'study',
    layer: '07_FURN_FIXED',
    defaultWidth: 2000,
    defaultDepth: 350,
    isTallCabinet: true,
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.25, y1: -0.5, x2: -0.25, y2: 0.5 },
      { kind: 'line', x1: 0, y1: -0.5, x2: 0, y2: 0.5 },
      { kind: 'line', x1: 0.25, y1: -0.5, x2: 0.25, y2: 0.5 },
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
    primitives: [
      { kind: 'rect', x: -0.45, y: -0.5, w: 0.9, h: 0.28 }, // tank
      { kind: 'circle', cx: 0, cy: 0.14, r: 0.42 }, // bowl
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.28, y: -0.32, w: 0.56, h: 0.64 },
      { kind: 'circle', cx: 0, cy: 0, r: 0.08 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.44, y: -0.32, w: 0.36, h: 0.64 },
      { kind: 'circle', cx: -0.26, cy: 0, r: 0.07 },
      { kind: 'rect', x: 0.08, y: -0.32, w: 0.36, h: 0.64 },
      { kind: 'circle', cx: 0.26, cy: 0, r: 0.07 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'line', x1: -0.5, y1: -0.5, x2: 0.5, y2: 0.5 },
      { kind: 'line', x1: -0.5, y1: 0.5, x2: 0.5, y2: -0.5 },
      { kind: 'circle', cx: 0, cy: 0, r: 0.08 },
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
  KITCHEN_COUNTER_1600: {
    block_name: 'KITCHEN_COUNTER_1600',
    label: '橱柜台面 1600×600',
    category: 'kitchen',
    layer: '07_FURN_FIXED',
    defaultWidth: 1600,
    defaultDepth: 600,
    clearanceZone: { frontMm: 800, label: '灶台操作净区 800mm' },
    utilityNeeds: { requiresFlue: true, maxFlueDistMm: 3000 },
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.35, y: -0.35, w: 0.7, h: 0.7 },
      { kind: 'circle', cx: -0.15, cy: 0, r: 0.16 },
      { kind: 'circle', cx: 0.15, cy: 0, r: 0.16 },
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'rect', x: -0.34, y: -0.22, w: 0.68, h: 0.56 },
      { kind: 'line', x1: -0.5, y1: -0.32, x2: 0.5, y2: -0.32 },
    ],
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
    primitives: [
      { kind: 'rect', x: -0.5, y: -0.5, w: 1, h: 1 },
      { kind: 'circle', cx: 0, cy: 0.04, r: 0.34 },
      { kind: 'circle', cx: 0, cy: 0.04, r: 0.2 },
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
  if (upper.includes('SOFA')) return CAD_BLOCK_LIBRARY.SOFA_3SEAT_2400;
  if (upper.includes('BED_18')) return CAD_BLOCK_LIBRARY.BED_1800x2000;
  if (upper.includes('BED_15')) return CAD_BLOCK_LIBRARY.BED_1500x2000;
  if (upper.includes('BED')) return CAD_BLOCK_LIBRARY.BED_1200x2000;
  if (upper.includes('TOILET') || upper.includes('WC')) return CAD_BLOCK_LIBRARY.TOILET_STD;
  if (upper.includes('DOUBLE') && (upper.includes('VANITY') || upper.includes('BASIN')))
    return CAD_BLOCK_LIBRARY.VANITY_DOUBLE_1500;
  if (upper.includes('VANITY') || upper.includes('BASIN')) return CAD_BLOCK_LIBRARY.VANITY_1000;
  if (upper.includes('SHOWER')) return CAD_BLOCK_LIBRARY.SHOWER_900x900;
  if (upper.includes('DINING') || upper.includes('TABLE')) return CAD_BLOCK_LIBRARY.DINING_TABLE_6P;
  if (upper.includes('ISLAND')) return CAD_BLOCK_LIBRARY.ISLAND_1800;
  if (upper.includes('WARDROBE') || upper.includes('CLOSET')) return CAD_BLOCK_LIBRARY.WARDROBE_2400;
  if (upper.includes('DESK')) return CAD_BLOCK_LIBRARY.DESK_1400;
  if (upper.includes('DISHWASHER')) return CAD_BLOCK_LIBRARY.DISHWASHER_600;
  if (upper.includes('TOWER') || upper.includes('OVEN')) return CAD_BLOCK_LIBRARY.APPLIANCE_TOWER_600;
  if (upper.includes('KITCHEN') || upper.includes('COUNTER')) return CAD_BLOCK_LIBRARY.KITCHEN_COUNTER_2400;
  if (upper.includes('FRIDGE')) return CAD_BLOCK_LIBRARY.FRIDGE_900;
  if (upper.includes('TV')) return CAD_BLOCK_LIBRARY.TV_CONSOLE_2200;
  if (upper.includes('COFFEE')) return CAD_BLOCK_LIBRARY.COFFEE_TABLE_1200;
  if (upper.includes('SHOE')) return CAD_BLOCK_LIBRARY.SHOE_CABINET_1600;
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
