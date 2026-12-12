export type Point2D = [number, number];

export type CadLayerId =
  | '01_WALL_LOAD'
  | '02_WALL_ORIG'
  | '03_WALL_DEMO'
  | '04_WALL_NEW'
  | '05_BEAM_MEP'
  | '06_DOOR_WIN'
  | '07_FURN_FIXED'
  | '08_FURN_MOVE'
  | '09_DIM_ANNO'
  | '10_MEP_ELEC'
  | '11_MEP_PLUMB'
  | '12_CEILING_GEO'
  | '13_LIGHT_CTRL'
  | '14_FLOOR_PAVE';

export interface CadLayerSpec {
  id: CadLayerId;
  label: string;
  description: string;
  aciColor: number; // AutoCAD Color Index
  darkColor: string;
  lightColor: string;
  linetype: 'CONTINUOUS' | 'DASHED';
  hatchPattern: 'SOLID' | 'ANSI31' | 'NONE';
  lineweightMm: number;
  lockedByDefault?: boolean;
}

export const CAD_LAYERS: CadLayerSpec[] = [
  {
    id: '01_WALL_LOAD',
    label: '承重墙 / 剪力墙',
    description: '不可动承重墙体，实心填充（默认锁定）',
    aciColor: 7,
    darkColor: '#F8FAFC',
    lightColor: '#0F172A',
    linetype: 'CONTINUOUS',
    hatchPattern: 'SOLID',
    lineweightMm: 0.35,
    lockedByDefault: true,
  },
  {
    id: '02_WALL_ORIG',
    label: '原有非承重墙',
    description: '保留的原非承重轻质墙，双线无填充',
    aciColor: 4,
    darkColor: '#22D3EE',
    lightColor: '#0E7490',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.25,
  },
  {
    id: '03_WALL_DEMO',
    label: '建议拆除墙体',
    description: 'AI 方案拆除的非承重墙段，黄色虚线边框',
    aciColor: 2,
    darkColor: '#FACC15',
    lightColor: '#B45309',
    linetype: 'DASHED',
    hatchPattern: 'NONE',
    lineweightMm: 0.25,
  },
  {
    id: '04_WALL_NEW',
    label: '新建轻质隔墙',
    description: 'AI 方案新建隔墙，加粗实线配 ANSI31 斜线填充',
    aciColor: 1,
    darkColor: '#F87171',
    lightColor: '#DC2626',
    linetype: 'CONTINUOUS',
    hatchPattern: 'ANSI31',
    lineweightMm: 0.35,
  },
  {
    id: '05_BEAM_MEP',
    label: '梁位与管井立管',
    description: '结构梁投影（LK/LG）、排污立管、厨房烟道',
    aciColor: 6,
    darkColor: '#E879F9',
    lightColor: '#A21CAF',
    linetype: 'DASHED',
    hatchPattern: 'NONE',
    lineweightMm: 0.18,
  },
  {
    id: '06_DOOR_WIN',
    label: '门窗洞口图块',
    description: '独立 BLOCK 引用，含开启弧线与 CK/CH/LD 参数',
    aciColor: 3,
    darkColor: '#4ADE80',
    lightColor: '#15803D',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.2,
  },
  {
    id: '07_FURN_FIXED',
    label: '固定定制与洁具',
    description: '橱柜、衣柜、卫浴洁具等固定图块',
    aciColor: 5,
    darkColor: '#60A5FA',
    lightColor: '#1D4ED8',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.18,
  },
  {
    id: '08_FURN_MOVE',
    label: '活动软装家具',
    description: '沙发、床具、餐桌椅、书桌等活动家具图块',
    aciColor: 8,
    darkColor: '#CBD5E1',
    lightColor: '#475569',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.15,
  },
  {
    id: '09_DIM_ANNO',
    label: '尺寸链与文字标注',
    description: '外围多级尺寸链、净空校验线与房间面积标注',
    aciColor: 9,
    darkColor: '#94A3B8',
    lightColor: '#64748B',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.13,
  },
  {
    id: '10_MEP_ELEC',
    label: '强弱电插座与开关',
    description: '五孔/专用/防溅插座、弱电网口、强弱电箱与回路标注',
    aciColor: 30,
    darkColor: '#FB923C',
    lightColor: '#EA580C',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.2,
  },
  {
    id: '11_MEP_PLUMB',
    label: '给排水点位与地漏',
    description: '冷热水进水口、台盆/洗衣机/水槽排水口与地漏定位',
    aciColor: 140,
    darkColor: '#38BDF8',
    lightColor: '#0284C7',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.2,
  },
  {
    id: '12_CEILING_GEO',
    label: '天花吊顶与空调窗帘盒',
    description: '吊顶标高分区、空调/新风边吊风口、检修口与暗藏窗帘盒',
    aciColor: 41,
    darkColor: '#FBBF24',
    lightColor: '#B45309',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.2,
  },
  {
    id: '13_LIGHT_CTRL',
    label: '灯具点位与开关回路',
    description: '筒灯、防眩射灯、主吊灯、灯带及单/双控回路弧线',
    aciColor: 50,
    darkColor: '#FDE047',
    lightColor: '#A16207',
    linetype: 'DASHED',
    hatchPattern: 'NONE',
    lineweightMm: 0.18,
  },
  {
    id: '14_FLOOR_PAVE',
    label: '地面铺贴与过门石',
    description: '地砖/木地板分格、最佳起铺基准点、过门石与湿区坡向',
    aciColor: 132,
    darkColor: '#2DD4BF',
    lightColor: '#0F766E',
    linetype: 'CONTINUOUS',
    hatchPattern: 'NONE',
    lineweightMm: 0.15,
  },
];

export const DEFAULT_SLAB_HEIGHT_MM = 2800;
export const DEFAULT_FLOOR_BUILDUP_MM = 50;
export const DEFAULT_DOOR_TRIM_WIDTH_MM = 70;
export const DEFAULT_DOOR_HANDLE_DEPTH_MM = 60;

export type DataProvenance = 'extracted' | 'estimated' | 'verified';

export interface FloorplanRegistration {
  imageWidthPx: number;
  imageHeightPx: number;
  scaleMmPerPx: number;
  offsetXMm: number;
  offsetYMm: number;
  sourceType: 'cad' | 'photo' | 'sketch';
  autoRectified: boolean;
}

export interface SiteChecklistItem {
  id: string;
  ruleCode: string;
  category:
    | 'electrical_box'
    | 'gas_pipe'
    | 'ac_hole'
    | 'floor_drain'
    | 'beam_check'
    | 'elevation_check'
    | 'water_valve';
  title: string;
  instruction: string;
  roomName?: string;
  checked: boolean;
  verifiedNote?: string;
  relatedEntityId?: string;
}

export interface BimMeta {
  unit: 'mm';
  north_angle_deg: number;
  usable_area_m2: number;
  scale_mm_per_px: number;
  project_name?: string;
  baseline_locked?: boolean;
  /** Structural slab soffit clear height (mm), default DEFAULT_SLAB_HEIGHT_MM = 2800mm */
  slab_height_mm?: number;
  slab_height_source?: DataProvenance;
  /** Finished floor build-up thickness (mm), typically 50mm (tile) ~ 80mm (underfloor heating) */
  floor_buildup_mm?: number;
  floor_buildup_source?: DataProvenance;
  /** Proportional bitmap registration metadata from auto-rectified source floorplan */
  registration?: FloorplanRegistration;
}

export interface Wall {
  id: string;
  start: Point2D;
  end: Point2D;
  thickness: number; // Snapped to 100 / 120 / 180 / 200 / 240 mm
  is_load_bearing: boolean;
  demolishable: boolean;
}

export type OpeningType = 'window' | 'door' | 'entry_door' | 'sliding_door' | 'bay_window';
export type SwingDir = 'left_in' | 'right_in' | 'left_out' | 'right_out' | null;

export interface Opening {
  id: string;
  wall_id: string;
  type: OpeningType;
  offset_from_start: number;
  width: number; // CK / MK
  height: number; // CH / MH
  sill_height_ld: number; // LD
  swing_dir: SwingDir;
  /** Door casing / trim width in mm (default 70, frameless invisible door = 0) */
  trim_width_mm?: number;
  /** Door handle projection depth in mm (default 60) */
  handle_depth_mm?: number;
  source?: DataProvenance;
}

export interface Beam {
  id: string;
  start: Point2D;
  end: Point2D;
  width_lk: number;
  height_lg: number;
  source?: DataProvenance;
  is_custom?: boolean;
}

export type MepNodeType =
  | 'sewage_stack'
  | 'flue'
  | 'water_riser'
  | 'floor_drain'
  | 'ac_hole'
  | 'gas_meter'
  | 'main_water_valve';

export interface MepNode {
  id: string;
  type: MepNodeType;
  center: Point2D;
  radius: number;
  movable: boolean;
  source?: DataProvenance;
}

export interface Room {
  id: string;
  original_label: string;
  polygon: Point2D[];
  elevation_mm: number;
  elevation_source?: DataProvenance;
  adjacent_room_ids: string[];
}

export type RoomFunctionKind =
  | 'living'
  | 'dining'
  | 'ldk'
  | 'bedroom'
  | 'study'
  | 'kitchen'
  | 'bathroom'
  | 'balcony'
  | 'entry'
  | 'corridor'
  | 'storage';

export interface PostRenovationRoom {
  id: string;
  label: string;
  function_kind: RoomFunctionKind;
  polygon: Point2D[];
  area_m2: number;
  elevation_mm: number;
  elevation_source?: DataProvenance;
  /** Linked base_structure.rooms IDs ordered by overlapped area (dominant first) */
  base_room_ids?: string[];
  is_wet_zone: boolean;
  source: 'reconstructed' | 'fallback_base';
}

export interface BaseStructure {
  walls: Wall[];
  openings: Opening[];
  beams: Beam[];
  mep_nodes: MepNode[];
  rooms: Room[];
}

export interface DemolishedWallSegment {
  wall_id: string;
  segment: [Point2D, Point2D];
}

export interface NewWall {
  id?: string;
  start: Point2D;
  end: Point2D;
  thickness: number;
  material: 'light_brick' | 'gypsum_board' | 'glass_partition';
}

export interface FurnitureBlock {
  id?: string;
  block_name: string;
  room_id: string;
  insert_point: Point2D; // Center in mm
  rotation_deg: number; // Degrees clockwise in CAD top-down
  width: number; // Local X dimension in mm
  depth: number; // Local Y dimension in mm
  ac_type?: 'wall_split' | 'ducted' | 'central';
  z_min_mm?: number;
  z_max_mm?: number;
}

export type ProposalMepSystem = 'electrical' | 'plumbing';

export type ProposalMepPointKind =
  | 'socket_5hole'
  | 'socket_high_power'
  | 'socket_splashproof'
  | 'data_network'
  | 'switch_panel'
  | 'dist_box_strong'
  | 'dist_box_weak'
  | 'water_cold_hot'
  | 'drain_outlet';

export interface ProposalMepPoint {
  id: string;
  system: ProposalMepSystem;
  kind: ProposalMepPointKind;
  position: Point2D;
  elevation_mm: number;
  label: string;
  circuit_code?: string;
  circuit_note?: string;
  host_block_name?: string;
  host_furniture_index?: number;
  host_wall_load_bearing?: boolean;
  safety_warning?: string;
  source: 'auto' | 'manual';
}

export const MEP_POINT_META: Record<
  ProposalMepPointKind,
  {
    system: ProposalMepSystem;
    label: string;
    shortCode: string;
    defaultElevationMm: number;
    defaultNote: string;
  }
> = {
  socket_5hole: {
    system: 'electrical',
    label: '五孔插座',
    shortCode: '5K',
    defaultElevationMm: 300,
    defaultNote: '10A 普通插座',
  },
  socket_high_power: {
    system: 'electrical',
    label: '大功率专用',
    shortCode: '16A',
    defaultElevationMm: 500,
    defaultNote: '16A 独立 4mm² 回路',
  },
  socket_splashproof: {
    system: 'electrical',
    label: '防溅盒插座',
    shortCode: 'IP44',
    defaultElevationMm: 1200,
    defaultNote: '带防水防溅盒',
  },
  data_network: {
    system: 'electrical',
    label: '弱电 / 网口',
    shortCode: 'LAN',
    defaultElevationMm: 300,
    defaultNote: '超六类千兆网口',
  },
  switch_panel: {
    system: 'electrical',
    label: '照明开关',
    shortCode: 'SW',
    defaultElevationMm: 1300,
    defaultNote: '距门框边 150-200mm',
  },
  dist_box_strong: {
    system: 'electrical',
    label: '强电箱 PZ30',
    shortCode: 'PZ30',
    defaultElevationMm: 1600,
    defaultNote: '16~20 回路空开漏保总箱',
  },
  dist_box_weak: {
    system: 'electrical',
    label: '弱电信息箱',
    shortCode: 'WEAK',
    defaultElevationMm: 450,
    defaultNote: '光纤入户/路由器弱电箱',
  },
  water_cold_hot: {
    system: 'plumbing',
    label: '冷热水口',
    shortCode: 'C/H',
    defaultElevationMm: 500,
    defaultNote: '左热右冷间距 150mm',
  },
  drain_outlet: {
    system: 'plumbing',
    label: '排水 / 地漏',
    shortCode: 'DR',
    defaultElevationMm: 0,
    defaultNote: 'DN50 存水弯排水',
  },
};

// ============================================================================
// Ceiling & Lighting Data Contracts (A-06 & A-07)
// ============================================================================

export type CeilingZoneKind =
  | 'flat_main'
  | 'perimeter_hvac'
  | 'beam_wrap'
  | 'wet_aluminum';

export interface CeilingZone {
  id: string;
  room_id: string;
  room_label: string;
  kind: CeilingZoneKind;
  polygon: Point2D[];
  drop_mm: number; // Drop below structural slab soffit
  finish_elevation_mm: number; // Net height from finished floor (+2550 etc.)
  material_label: string;
  note?: string;
  source?: 'auto' | 'manual';
}

export interface CurtainBox {
  id: string;
  opening_id: string;
  polygon: Point2D[];
  width_mm: number; // Depth into room (200mm manual / 250mm motorized)
  length_mm: number;
  motorized: boolean;
  finish_elevation_mm: number;
  label: string;
  source?: 'auto' | 'manual';
}

export type HvacVentKind = 'supply_return' | 'erv_outlet' | 'inspection_hatch';

export interface HvacVent {
  id: string;
  room_id: string;
  kind: HvacVentKind;
  center: Point2D;
  width_mm: number;
  depth_mm: number;
  rotation_deg: number;
  label: string;
  source?: 'auto' | 'manual';
}

export const HVAC_VENT_META: Record<
  HvacVentKind,
  { label: string; defaultWidthMm: number; defaultDepthMm: number }
> = {
  supply_return: { label: '空调出回风口', defaultWidthMm: 1000, defaultDepthMm: 180 },
  erv_outlet: { label: '新风风口', defaultWidthMm: 300, defaultDepthMm: 150 },
  inspection_hatch: { label: '检修口 450×450', defaultWidthMm: 450, defaultDepthMm: 450 },
};

export type LuminaireKind =
  | 'downlight'
  | 'spotlight'
  | 'pendant'
  | 'linear_strip'
  | 'panel_light'
  | 'bath_heater'
  | 'mirror_light';

export const LUMINAIRE_META: Record<
  LuminaireKind,
  { label: string; defaultWattSpec: string; shortTag: string }
> = {
  downlight: { label: '防眩筒灯', defaultWattSpec: '7W 3500K', shortTag: '筒灯' },
  spotlight: { label: '深杯射灯', defaultWattSpec: '7W 3000K 24°', shortTag: '射灯' },
  pendant: { label: '主吊灯 / 餐吊灯', defaultWattSpec: '36W 3500K', shortTag: '吊灯' },
  linear_strip: { label: '暗藏线性灯带', defaultWattSpec: '12W/m 3000K', shortTag: '灯带' },
  panel_light: { label: '厨卫平板灯', defaultWattSpec: '18W 4000K', shortTag: '平板灯' },
  bath_heater: { label: '风暖浴霸', defaultWattSpec: '2400W 暖风+照明', shortTag: '浴霸' },
  mirror_light: { label: '浴室镜前灯', defaultWattSpec: '10W 4000K', shortTag: '镜前灯' },
};

export interface LuminairePoint {
  id: string;
  room_id: string;
  kind: LuminaireKind;
  position: Point2D;
  end_position?: Point2D; // For linear_strip light troughs
  circuit_id: string;
  watt_spec: string;
  label: string;
  shifted_for_obstacle?: boolean;
  host_furniture_index?: number;
  source?: 'auto' | 'manual';
}

export interface LightingCircuit {
  id: string; // e.g., C1, C2
  room_label: string;
  control_type: '1-way' | '2-way' | '3-way';
  luminaire_ids: string[];
  switch_positions: Point2D[];
  /** Parallel array binding each switch position to its A-05 ProposalMepPoint.id (single source of truth) */
  switch_mep_ids?: (string | null)[];
  arcs: { from: Point2D; control: Point2D; to: Point2D }[];
}

export interface CeilingPlanData {
  slab_height_mm: number;
  floor_buildup_mm: number;
  zones: CeilingZone[];
  curtain_boxes: CurtainBox[];
  hvac_vents: HvacVent[];
  luminaires: LuminairePoint[];
  circuits: LightingCircuit[];
}

// ============================================================================
// Floor Paving Data Contracts (A-08)
// ============================================================================

export type PavingMaterialKind = 'porcelain_tile' | 'wood_plank' | 'anti_slip_tile';
export type PavingPatternKind = 'straight' | 'staggered';

export interface PavingPresetSpec {
  id: string;
  label: string;
  material: PavingMaterialKind;
  material_label: string;
  pattern: PavingPatternKind;
  tile_width_mm: number;
  tile_height_mm: number;
  grout_mm: number;
}

export const PAVING_PRESETS: PavingPresetSpec[] = [
  {
    id: 'tile_750_1500',
    label: '750×1500 柔光通铺砖',
    material: 'porcelain_tile',
    material_label: '750×1500 柔光通铺瓷砖',
    pattern: 'straight',
    tile_width_mm: 750,
    tile_height_mm: 1500,
    grout_mm: 2,
  },
  {
    id: 'tile_800_800',
    label: '800×800 通体大地砖',
    material: 'porcelain_tile',
    material_label: '800×800 通体大地砖',
    pattern: 'straight',
    tile_width_mm: 800,
    tile_height_mm: 800,
    grout_mm: 2,
  },
  {
    id: 'tile_600_1200',
    label: '600×1200 哑光砖',
    material: 'porcelain_tile',
    material_label: '600×1200 哑光瓷砖',
    pattern: 'straight',
    tile_width_mm: 600,
    tile_height_mm: 1200,
    grout_mm: 2,
  },
  {
    id: 'wood_1200_190',
    label: '1200×190 实木复合(工字拼)',
    material: 'wood_plank',
    material_label: '1200×190 实木复合地板(工字拼)',
    pattern: 'staggered',
    tile_width_mm: 1200,
    tile_height_mm: 190,
    grout_mm: 0,
  },
  {
    id: 'wood_900_120',
    label: '900×120 实木地板(工字拼)',
    material: 'wood_plank',
    material_label: '900×120 实木地板(工字拼)',
    pattern: 'staggered',
    tile_width_mm: 900,
    tile_height_mm: 120,
    grout_mm: 0,
  },
  {
    id: 'wet_600_600',
    label: '600×600 防滑地砖',
    material: 'anti_slip_tile',
    material_label: '600×600 防滑哑光地砖',
    pattern: 'straight',
    tile_width_mm: 600,
    tile_height_mm: 600,
    grout_mm: 2,
  },
  {
    id: 'wet_300_300',
    label: '300×300 厨卫防滑小砖',
    material: 'anti_slip_tile',
    material_label: '300×300 厨卫防滑砖',
    pattern: 'straight',
    tile_width_mm: 300,
    tile_height_mm: 300,
    grout_mm: 2,
  },
];

export interface PavingZone {
  id: string;
  room_id: string;
  room_label: string;
  polygon: Point2D[];
  material: PavingMaterialKind;
  material_label: string;
  pattern: PavingPatternKind;
  tile_width_mm: number;
  tile_height_mm: number;
  grout_mm: number;
  /** Optimized world-space grid phase origin */
  grid_origin: Point2D;
  /** Red-cross construction starting point inside the room */
  start_point: Point2D;
  elevation_offset_mm: number; // 0 for dry rooms, -20 for sunken wet rooms
  area_m2: number;
  full_tile_count: number;
  cut_tile_count: number;
  total_order_count: number;
  waste_percent: number;
  min_sliver_ratio: number; // Smallest cut strip ratio along primary sightlines
  drain_slope_arrow?: { from: Point2D; to: Point2D };
  /** Bound A-05 drain_outlet MEP point ID so moving the drain updates the floor slope arrow */
  drain_mep_id?: string;
  source?: 'auto' | 'manual';
}

export interface ThresholdStone {
  id: string;
  opening_id: string;
  kind: 'threshold_stone' | 'metal_strip' | 'continuous';
  polygon: Point2D[];
  center: Point2D;
  width_mm: number;
  depth_mm: number;
  label: string;
  source?: 'auto' | 'manual';
}

export interface PavingPlanData {
  zones: PavingZone[];
  thresholds: ThresholdStone[];
  total_tile_area_m2: number;
  total_wood_area_m2: number;
  avg_waste_percent: number;
}

export interface DesignProposal {
  proposal_id: string;
  proposal_name: string;
  design_rationale: string;
  demolished_walls: DemolishedWallSegment[];
  new_walls: NewWall[];
  new_openings: Opening[];
  furniture_blocks: FurnitureBlock[];
  mep_points?: ProposalMepPoint[];
  post_rooms?: PostRenovationRoom[];
  ceiling_plan?: CeilingPlanData;
  paving_plan?: PavingPlanData;
  /** Deterministic fingerprint of upstream A-01~A-04 state when A-05~A-08 was last synced */
  synced_upstream_hash?: string;
  /** Step B generated 2D colored floorplan design image URL or data URL */
  design_plan_image_url?: string;
  /** Alignment confidence (0..1) from Step C dual-image joint parsing */
  alignment_confidence?: number;
  /** Site verification checklist items derived from hidden/unlabeled engineering items */
  site_checklist?: SiteChecklistItem[];
}

export interface DesignPlanAsset {
  id: string;
  planId: string;
  planName: string;
  directionFocus: string;
  mimeType: string;
  imageDataUrl: string;
  /** Optional raw base64 present right after AI generation */
  imageBase64?: string;
  /** Linked BIM proposal ID after Step C joint-parse (null/undefined = unlinked draft) */
  proposalId?: string | null;
  /** Generation batch identifier */
  batchId?: string | null;
  createdAt: number;
  persisted?: boolean;
}

export interface CrossDisciplineClash {
  id: string;
  severity: 'fail' | 'warn';
  sheet: 'mep' | 'ceiling' | 'lighting' | 'paving';
  title: string;
  detail: string;
  focusPoint: Point2D;
  entity?: SelectedEntity;
}

export interface BimDocument {
  meta: BimMeta;
  base_structure: BaseStructure;
  design_proposals: DesignProposal[];
}

export type ExportSheetId =
  | 'original'
  | 'demolition'
  | 'construction'
  | 'layout'
  | 'mep'
  | 'ceiling'
  | 'lighting'
  | 'paving';

export type DrawingSheetMode = ExportSheetId | 'quad';

export type WorkflowStage = 'base' | 'design' | 'boq' | 'model3d' | 'render';

export type SelectedEntity =
  | { kind: 'wall'; id: string }
  | { kind: 'new_wall'; index: number }
  | { kind: 'opening'; id: string }
  | { kind: 'new_opening'; index: number }
  | { kind: 'beam'; id: string }
  | { kind: 'mep'; id: string }
  | { kind: 'room'; id: string }
  | { kind: 'furniture'; index: number }
  | { kind: 'mep_point'; index: number }
  | { kind: 'ceiling_zone'; index: number }
  | { kind: 'curtain_box'; index: number }
  | { kind: 'hvac_vent'; index: number }
  | { kind: 'luminaire'; index: number }
  | { kind: 'paving_zone'; index: number }
  | { kind: 'threshold'; index: number }
  | null;

export interface ComplianceCheckItem {
  id: string;
  ruleCode: string;
  category: 'structural' | 'mep' | 'door_swing' | 'daylight_beam' | 'ergonomics' | 'clearance';
  title: string;
  detail: string;
  status: 'pass' | 'warn' | 'fail';
  measuredMm?: number;
  requiredMm?: number;
  focusPoint?: Point2D;
  dimensionLine?: { p1: Point2D; p2: Point2D; actualMm: number; requiredMm: number; label?: string };
}

export interface ComplianceReport {
  passedCount: number;
  warnCount: number;
  failCount: number;
  checks: ComplianceCheckItem[];
  /** Unified tri-color BIM rule engine issues (Phase 2) */
  issues?: import('../lib/rules/types').BimIssue[];
  redCount?: number;
  yellowCount?: number;
  blueCount?: number;
  siteChecklist?: SiteChecklistItem[];
}

export type SpatialClash3DKind =
  | 'beam_headroom'
  | 'cabinet_window'
  | 'vanity_mirror_clash'
  | 'opening_ceiling_clash'
  | 'hvac_clash'
  | 'door_clearance'
  | 'mep_clash'
  | 'step_elevation';

export interface SpatialClash3D {
  id: string;
  kind: SpatialClash3DKind;
  severity: 'fail' | 'warn';
  title: string;
  detail: string;
  suggestion: string;
  measuredMm: number;
  requiredMm: number;
  /** 3D conflict center point [bimX, bimY, elevationMm] */
  focusPointMm: [number, number, number];
  /** 3D highlight bounds [minX, minY, minZ, maxX, maxY, maxZ] in mm (BIM XY + elevation Z) */
  boundsMm: [number, number, number, number, number, number];
  entity?: SelectedEntity;
  ruleCode?: string;
  triColorSeverity?: 'red' | 'yellow' | 'blue';
  provenanceDriver?: DataProvenance;
}

export function polygonAreaM2(polygon: Point2D[]): number {
  if (polygon.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x1, y1] = polygon[i];
    const [x2, y2] = polygon[(i + 1) % polygon.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2 / 1_000_000;
}

export function polygonCentroid(polygon: Point2D[]): Point2D {
  if (polygon.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of polygon) {
    sx += x;
    sy += y;
  }
  return [sx / polygon.length, sy / polygon.length];
}

export function wallLengthMm(start: Point2D, end: Point2D): number {
  return Math.hypot(end[0] - start[0], end[1] - start[1]);
}
