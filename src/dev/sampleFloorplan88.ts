import type { BaseStructure, BimDocument, DesignProposal, WorkflowStage } from '../shared/bimSchema';
import type { BoqCalculationSettings } from '../lib/boqCalculator';
import { enforceAndSolveProposal } from '../lib/ergonomicSolver';
import { enrichProposalWithConstructionPlans } from '../lib/constructionSync';

/**
 * Toggle to false (or delete src/dev/sampleFloorplan88.ts) when removing dev fixtures before release.
 */
export const DEV_FIXTURES_ENABLED = true;

export const SAMPLE_88_IMAGE_URL = '/assets/aistudio/aaaaaaaaaaaa_bbe4e57e.jpg';

const WORKSPACE_CACHE_KEY = 'tugou_cad_dev_workspace_v1';

export interface WorkspaceCacheSnapshot {
  doc: BimDocument;
  stage: WorkflowStage;
  activeProposalId: string | null;
  finalizedProposalId?: string | null;
  boqSettings?: BoqCalculationSettings;
  boqUnitPriceOverrides?: Record<string, number>;
  savedAt: number;
}

export function loadWorkspaceCache(): WorkspaceCacheSnapshot | null {
  try {
    const raw = window.localStorage.getItem(WORKSPACE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkspaceCacheSnapshot;
    if (!parsed?.doc?.base_structure?.walls || !Array.isArray(parsed.doc.base_structure.walls)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveWorkspaceCache(snapshot: WorkspaceCacheSnapshot): void {
  try {
    window.localStorage.setItem(WORKSPACE_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors in restricted iframe storage
  }
}

export function clearWorkspaceCache(): void {
  try {
    window.localStorage.removeItem(WORKSPACE_CACHE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Exact millimeter-scale 2.5D BIM baseline reconstructed from the attached 88.7m² CAD drawing
 * ("原有间隔图", 3260+3390+3550 mm top bays, 10960 mm total depth).
 *
 * Coordinate grid (mm, origin at top-left outer bound):
 * X: 0 (主卫/左下卧外墙), 620 (主卧西墙), 2800 (主卫东墙), 3900 (中轴承重墙),
 *    5650 (公卫/厨房隔墙), 6050 (储物间东墙), 7250 (右轴承重墙), 8650 (玄关东墙), 10800 (右外墙)
 * Y: 0 (北外墙), 1550 (阳台/客厅分界), 3570 (主卧/中卧南墙), 5210 (主卫/储物间南墙),
 *    6280 (过道南墙/公卫厨房北墙), 8250 (左下卧/公卫/厨房南墙), 8860 (客餐厅南墙),
 *    9590 (生活阳台/南墙), 10480 (玄关入户南墙)
 */
function createSample88BaseStructure(): BaseStructure {
  return {
    walls: [
      // Outer perimeter & load-bearing shear walls (solid black in original CAD)
      { id: 'w_n_master', start: [620, 0], end: [3900, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_n_mid', start: [3900, 0], end: [7250, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_n_balcony', start: [7250, 0], end: [10800, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_e_balcony', start: [10800, 0], end: [10800, 1550], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_e_living', start: [10800, 1550], end: [10800, 8860], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_s_living', start: [8650, 8860], end: [10800, 8860], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_e_foyer', start: [8650, 8860], end: [8650, 10480], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_s_foyer', start: [7250, 10480], end: [8650, 10480], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_w_foyer', start: [7250, 8250], end: [7250, 10480], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_s_util_balc', start: [3900, 9590], end: [7250, 9590], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_w_util_balc', start: [3900, 8250], end: [3900, 9590], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_s_bed3', start: [620, 8250], end: [3900, 8250], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_w_bed3_lower', start: [620, 7100], end: [620, 8250], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_w_bed3_step', start: [0, 7100], end: [620, 7100], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_w_bed3_upper', start: [0, 5210], end: [0, 7100], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_w_mbath', start: [0, 3570], end: [0, 5210], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_n_mbath_step', start: [0, 3570], end: [620, 3570], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'w_w_master', start: [620, 0], end: [620, 3570], thickness: 240, is_load_bearing: true, demolishable: false },

      // Interior shear walls (solid black vertical cores in CAD)
      { id: 'w_shear_mid', start: [3900, 0], end: [3900, 3570], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'w_shear_right', start: [7250, 0], end: [7250, 3570], thickness: 240, is_load_bearing: true, demolishable: false },

      // Interior non-load-bearing hollow partition walls (demolishable: true)
      { id: 'w_balcony_div', start: [7250, 1550], end: [10800, 1550], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_mbath_n', start: [620, 3570], end: [2800, 3570], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_mbath_e', start: [2800, 3570], end: [2800, 5210], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_mbath_s', start: [0, 5210], end: [2800, 5210], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_bed3_e', start: [3900, 6280], end: [3900, 8250], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_storage_w', start: [3900, 3570], end: [3900, 5210], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_storage_n', start: [3900, 3570], end: [6050, 3570], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_storage_e', start: [6050, 3570], end: [6050, 5210], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_storage_s', start: [3900, 5210], end: [6050, 5210], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_pbath_n', start: [3900, 6280], end: [5650, 6280], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_pbath_e', start: [5650, 6280], end: [5650, 8250], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_pbath_s', start: [3900, 8250], end: [5650, 8250], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_kitchen_n', start: [5650, 6280], end: [7250, 6280], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_kitchen_e', start: [7250, 6280], end: [7250, 8250], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'w_kitchen_s', start: [5650, 8250], end: [7250, 8250], thickness: 120, is_load_bearing: false, demolishable: true },
    ],
    openings: [
      // North windows (exact CK / CH / LD from drawing)
      { id: 'o_win_master', wall_id: 'w_n_master', type: 'window', offset_from_start: 400, width: 1660, height: 1760, sill_height_ld: 470, swing_dir: null },
      { id: 'o_win_mid', wall_id: 'w_n_mid', type: 'window', offset_from_start: 500, width: 2060, height: 1760, sill_height_ld: 470, swing_dir: null },
      { id: 'o_win_balc', wall_id: 'w_n_balcony', type: 'window', offset_from_start: 150, width: 3250, height: 2410, sill_height_ld: 150, swing_dir: null },
      // Balcony sliding door (MK:2750, MH:2380)
      { id: 'o_sd_balc', wall_id: 'w_balcony_div', type: 'sliding_door', offset_from_start: 400, width: 2750, height: 2380, sill_height_ld: 0, swing_dir: null },
      // West windows
      { id: 'o_win_mbath', wall_id: 'w_w_mbath', type: 'window', offset_from_start: 420, width: 800, height: 1260, sill_height_ld: 950, swing_dir: null },
      { id: 'o_win_bed3', wall_id: 'w_w_bed3_upper', type: 'window', offset_from_start: 120, width: 1650, height: 1760, sill_height_ld: 480, swing_dir: null },
      { id: 'o_win_util', wall_id: 'w_w_util_balc', type: 'window', offset_from_start: 100, width: 1140, height: 1250, sill_height_ld: 1260, swing_dir: null },
      // Entry door (玄关入口)
      { id: 'o_entry', wall_id: 'w_s_foyer', type: 'entry_door', offset_from_start: 220, width: 960, height: 2150, sill_height_ld: 0, swing_dir: 'left_in' },
      // Interior doors
      { id: 'o_door_mbath', wall_id: 'w_mbath_e', type: 'door', offset_from_start: 420, width: 750, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'o_door_storage', wall_id: 'w_storage_s', type: 'door', offset_from_start: 1150, width: 800, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
      { id: 'o_door_pbath', wall_id: 'w_pbath_n', type: 'door', offset_from_start: 480, width: 750, height: 2100, sill_height_ld: 0, swing_dir: 'right_in' },
      { id: 'o_door_util', wall_id: 'w_pbath_s', type: 'window', offset_from_start: 520, width: 650, height: 1450, sill_height_ld: 1060, swing_dir: null },
      { id: 'o_door_kitchen', wall_id: 'w_kitchen_e', type: 'sliding_door', offset_from_start: 280, width: 1350, height: 2150, sill_height_ld: 0, swing_dir: null },
    ],
    beams: [
      { id: 'b_1', start: [2800, 3570], end: [3900, 3570], width_lk: 230, height_lg: 460 },
      { id: 'b_2', start: [6050, 3570], end: [7250, 3570], width_lk: 230, height_lg: 460 },
      { id: 'b_3', start: [3900, 5210], end: [7250, 5210], width_lk: 230, height_lg: 360 },
      { id: 'b_4', start: [3900, 5210], end: [3900, 6280], width_lk: 260, height_lg: 420 },
      { id: 'b_5', start: [7250, 5210], end: [7250, 6280], width_lk: 230, height_lg: 400 },
      { id: 'b_6', start: [5650, 6280], end: [7250, 6280], width_lk: 200, height_lg: 360 },
      { id: 'b_7', start: [5650, 8250], end: [7250, 8250], width_lk: 230, height_lg: 400 },
      { id: 'b_8', start: [7250, 8860], end: [8650, 8860], width_lk: 240, height_lg: 280 },
    ],
    mep_nodes: [
      { id: 'm_mbath_sewage', type: 'sewage_stack', center: [320, 4920], radius: 95, movable: false },
      { id: 'm_mbath_water', type: 'water_riser', center: [320, 4640], radius: 65, movable: false },
      { id: 'm_pbath_sewage', type: 'sewage_stack', center: [4920, 8040], radius: 95, movable: false },
      { id: 'm_pbath_drain', type: 'floor_drain', center: [4420, 8020], radius: 60, movable: false },
      { id: 'm_kitchen_flue', type: 'flue', center: [6980, 7980], radius: 165, movable: false },
      { id: 'm_balc_drain', type: 'floor_drain', center: [10520, 1320], radius: 65, movable: false },
    ],
    rooms: [
      {
        id: 'r_master',
        original_label: '主卧室',
        polygon: [[620, 0], [3900, 0], [3900, 3570], [620, 3570]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_mbath', 'r_hall'],
      },
      {
        id: 'r_bed2',
        original_label: '卧室',
        polygon: [[3900, 0], [7250, 0], [7250, 3570], [3900, 3570]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_storage', 'r_hall'],
      },
      {
        id: 'r_balcony',
        original_label: '阳台',
        polygon: [[7250, 0], [10800, 0], [10800, 1550], [7250, 1550]],
        elevation_mm: -40,
        adjacent_room_ids: ['r_living'],
      },
      {
        id: 'r_mbath',
        original_label: '主卫',
        polygon: [[0, 3570], [2800, 3570], [2800, 5210], [0, 5210]],
        elevation_mm: -350,
        adjacent_room_ids: ['r_master', 'r_hall'],
      },
      {
        id: 'r_storage',
        original_label: '储物间',
        polygon: [[3900, 3570], [6050, 3570], [6050, 5210], [3900, 5210]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_bed2', 'r_hall'],
      },
      {
        id: 'r_hall',
        original_label: '过道',
        polygon: [
          [2800, 3570],
          [3900, 3570],
          [3900, 5210],
          [6050, 5210],
          [6050, 3570],
          [7250, 3570],
          [7250, 6280],
          [2800, 6280],
        ],
        elevation_mm: 0,
        adjacent_room_ids: ['r_master', 'r_bed2', 'r_mbath', 'r_storage', 'r_bed3', 'r_pbath', 'r_kitchen', 'r_living'],
      },
      {
        id: 'r_bed3',
        original_label: '次卧',
        polygon: [[0, 5210], [3900, 5210], [3900, 8250], [620, 8250], [620, 7100], [0, 7100]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_hall', 'r_pbath'],
      },
      {
        id: 'r_pbath',
        original_label: '公卫',
        polygon: [[3900, 6280], [5650, 6280], [5650, 8250], [3900, 8250]],
        elevation_mm: -30,
        adjacent_room_ids: ['r_hall', 'r_util_balc'],
      },
      {
        id: 'r_kitchen',
        original_label: '厨房',
        polygon: [[5650, 6280], [7250, 6280], [7250, 8250], [5650, 8250]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_living', 'r_hall'],
      },
      {
        id: 'r_util_balc',
        original_label: '生活阳台',
        polygon: [[3900, 8250], [7250, 8250], [7250, 9590], [3900, 9590]],
        elevation_mm: -40,
        adjacent_room_ids: ['r_pbath', 'r_kitchen'],
      },
      {
        id: 'r_living',
        original_label: '客餐厅',
        polygon: [[7250, 1550], [10800, 1550], [10800, 8860], [7250, 8860]],
        elevation_mm: 0,
        adjacent_room_ids: ['r_balcony', 'r_hall', 'r_kitchen', 'r_foyer'],
      },
      {
        id: 'r_foyer',
        original_label: '玄关',
        polygon: [[7250, 8860], [8650, 8860], [8650, 10480], [7250, 10480]],
        elevation_mm: -50,
        adjacent_room_ids: ['r_living'],
      },
    ],
  };
}

function createRawSampleProposals(): DesignProposal[] {
  return [
    {
      proposal_id: 'A',
      proposal_name: '方案A：保守稳健三房优化型（零拆改极致收纳）',
      design_rationale:
        '完全保留原有全部隔墙与三室两卫储物间格局，施工造价最低；客餐厅竖向分区清晰（客厅电视背景靠东墙、餐边高柜靠西墙），玄关配置 1600mm 通顶鞋柜，主次卧与储物间满配系统收纳，卫浴洁具严守原排污立管红线。',
      demolished_walls: [],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        // 客餐厅 + 玄关
        { block_name: 'SOFA_3SEAT_2400', room_id: 'r_living', insert_point: [7920, 3250], rotation_deg: 270, width: 2400, depth: 950 },
        { block_name: 'COFFEE_TABLE_1200', room_id: 'r_living', insert_point: [9080, 3250], rotation_deg: 90, width: 1200, depth: 650 },
        { block_name: 'TV_CONSOLE_2200', room_id: 'r_living', insert_point: [10380, 3250], rotation_deg: 90, width: 2200, depth: 420 },
        { block_name: 'DINING_TABLE_6P', room_id: 'r_living', insert_point: [9250, 6800], rotation_deg: 0, width: 1600, depth: 1300 },
        { block_name: 'SIDEBOARD_1800', room_id: 'r_living', insert_point: [10380, 6800], rotation_deg: 90, width: 1800, depth: 420 },
        { block_name: 'SHOE_CABINET_1600', room_id: 'r_foyer', insert_point: [7590, 9650], rotation_deg: 270, width: 1600, depth: 380 },
        // 厨房 + 生活阳台
        { block_name: 'KITCHEN_COUNTER_1600', room_id: 'r_kitchen', insert_point: [6080, 7260], rotation_deg: 270, width: 1600, depth: 600 },
        { block_name: 'FRIDGE_900', room_id: 'r_util_balc', insert_point: [6480, 8820], rotation_deg: 0, width: 900, depth: 700 },
        { block_name: 'WASHER_DRYER_600', room_id: 'r_util_balc', insert_point: [4420, 8820], rotation_deg: 0, width: 600, depth: 650 },
        // 主卧室 + 主卫
        { block_name: 'BED_1800x2000', room_id: 'r_master', insert_point: [1880, 1480], rotation_deg: 0, width: 1800, depth: 2000 },
        { block_name: 'NIGHTSTAND_500', room_id: 'r_master', insert_point: [3080, 720], rotation_deg: 0, width: 500, depth: 450 },
        { block_name: 'WARDROBE_2400', room_id: 'r_master', insert_point: [3420, 1950], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'TOILET_STD', room_id: 'r_mbath', insert_point: [620, 4760], rotation_deg: 270, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_mbath', insert_point: [1480, 3960], rotation_deg: 0, width: 1000, depth: 520 },
        { block_name: 'SHOWER_900x900', room_id: 'r_mbath', insert_point: [2220, 4620], rotation_deg: 0, width: 900, depth: 900 },
        // 中卧室 + 储物间
        { block_name: 'BED_1500x2000', room_id: 'r_bed2', insert_point: [5280, 1480], rotation_deg: 0, width: 1500, depth: 2000 },
        { block_name: 'WARDROBE_2400', room_id: 'r_bed2', insert_point: [6760, 1920], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'WARDROBE_1800', room_id: 'r_storage', insert_point: [4980, 4020], rotation_deg: 0, width: 1800, depth: 600 },
        // 左下次卧 + 公卫
        { block_name: 'BED_1200x2000', room_id: 'r_bed3', insert_point: [1820, 6820], rotation_deg: 90, width: 1200, depth: 2000 },
        { block_name: 'WARDROBE_1800', room_id: 'r_bed3', insert_point: [3420, 7120], rotation_deg: 90, width: 1800, depth: 600 },
        { block_name: 'TOILET_STD', room_id: 'r_pbath', insert_point: [5120, 7740], rotation_deg: 180, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_pbath', insert_point: [4480, 6680], rotation_deg: 0, width: 1000, depth: 520 },
      ],
    },
    {
      proposal_id: 'B',
      proposal_name: '方案B：LDK 餐厨一体 + 阳台并入客厅大公区',
      design_rationale:
        '拆除厨房东侧非承重隔墙与阳台推拉门隔墙，将阳台采光完整引入客餐厅，同时打通餐厨形成开放式 LDK 社交核并增设 1800mm 中岛吧台；兼顾三间独立卧室，大幅提升公共空间尺度与南北通透采光。',
      demolished_walls: [
        { wall_id: 'w_balcony_div', segment: [[7250, 1550], [10800, 1550]] },
        { wall_id: 'w_kitchen_e', segment: [[7250, 6280], [7250, 8250]] },
      ],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        // 大横厅 + 开放餐厨中岛
        { block_name: 'SOFA_L_2800', room_id: 'r_living', insert_point: [8280, 3150], rotation_deg: 270, width: 2800, depth: 1650 },
        { block_name: 'TV_CONSOLE_2200', room_id: 'r_living', insert_point: [10380, 3150], rotation_deg: 90, width: 2200, depth: 420 },
        { block_name: 'ISLAND_1800', room_id: 'r_living', insert_point: [7920, 7180], rotation_deg: 270, width: 1800, depth: 800 },
        { block_name: 'DINING_TABLE_4P', room_id: 'r_living', insert_point: [9480, 7180], rotation_deg: 0, width: 1300, depth: 1250 },
        { block_name: 'WASHER_DRYER_600', room_id: 'r_balcony', insert_point: [10280, 760], rotation_deg: 90, width: 600, depth: 650 },
        { block_name: 'SHOE_CABINET_1600', room_id: 'r_foyer', insert_point: [7590, 9650], rotation_deg: 270, width: 1600, depth: 380 },
        // 开放厨房
        { block_name: 'KITCHEN_COUNTER_1600', room_id: 'r_kitchen', insert_point: [6080, 7260], rotation_deg: 270, width: 1600, depth: 600 },
        { block_name: 'APPLIANCE_TOWER_600', room_id: 'r_kitchen', insert_point: [6840, 6720], rotation_deg: 0, width: 600, depth: 600 },
        { block_name: 'FRIDGE_900', room_id: 'r_util_balc', insert_point: [6480, 8820], rotation_deg: 0, width: 900, depth: 700 },
        // 主卧 + 主卫
        { block_name: 'BED_1800x2000', room_id: 'r_master', insert_point: [1880, 1480], rotation_deg: 0, width: 1800, depth: 2000 },
        { block_name: 'WARDROBE_2400', room_id: 'r_master', insert_point: [3420, 1950], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'TOILET_STD', room_id: 'r_mbath', insert_point: [620, 4760], rotation_deg: 270, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_mbath', insert_point: [1480, 3960], rotation_deg: 0, width: 1000, depth: 520 },
        { block_name: 'SHOWER_900x900', room_id: 'r_mbath', insert_point: [2220, 4620], rotation_deg: 0, width: 900, depth: 900 },
        // 中卧 + 储物间
        { block_name: 'BED_1500x2000', room_id: 'r_bed2', insert_point: [5280, 1480], rotation_deg: 0, width: 1500, depth: 2000 },
        { block_name: 'WARDROBE_2400', room_id: 'r_bed2', insert_point: [6760, 1920], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'WARDROBE_1800', room_id: 'r_storage', insert_point: [4980, 4020], rotation_deg: 0, width: 1800, depth: 600 },
        // 次卧 + 公卫
        { block_name: 'BED_1200x2000', room_id: 'r_bed3', insert_point: [1820, 6820], rotation_deg: 90, width: 1200, depth: 2000 },
        { block_name: 'DESK_1400', room_id: 'r_bed3', insert_point: [3220, 7450], rotation_deg: 90, width: 1400, depth: 950 },
        { block_name: 'TOILET_STD', room_id: 'r_pbath', insert_point: [5120, 7740], rotation_deg: 180, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_pbath', insert_point: [4480, 6680], rotation_deg: 0, width: 1000, depth: 520 },
      ],
    },
    {
      proposal_id: 'C',
      proposal_name: '方案C：品质改善型（独立书房 + 储物衣帽间扩容）',
      design_rationale:
        '面向三口之家居家办公与高品质收纳需求：拆除储物间南墙改为开放步入式衣帽储藏廊，左下 8.1㎡ 卧室升级为独立书房兼客卧（满墙通顶书柜 + 1400mm 书桌 + 1.2m 客床），阳台打造休闲阅读角，公卫与生活阳台家政动线独立。',
      demolished_walls: [
        { wall_id: 'w_storage_s', segment: [[3900, 5210], [6050, 5210]] },
      ],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        // 客餐厅 + 玄关
        { block_name: 'SOFA_3SEAT_2400', room_id: 'r_living', insert_point: [7920, 3250], rotation_deg: 270, width: 2400, depth: 950 },
        { block_name: 'COFFEE_TABLE_1200', room_id: 'r_living', insert_point: [9080, 3250], rotation_deg: 90, width: 1200, depth: 650 },
        { block_name: 'TV_CONSOLE_2200', room_id: 'r_living', insert_point: [10380, 3250], rotation_deg: 90, width: 2200, depth: 420 },
        { block_name: 'DINING_TABLE_6P', room_id: 'r_living', insert_point: [9250, 6800], rotation_deg: 0, width: 1600, depth: 1300 },
        { block_name: 'SIDEBOARD_1800', room_id: 'r_living', insert_point: [10380, 6800], rotation_deg: 90, width: 1800, depth: 420 },
        { block_name: 'SHOE_CABINET_1600', room_id: 'r_foyer', insert_point: [7590, 9650], rotation_deg: 270, width: 1600, depth: 380 },
        // 厨房 + 生活阳台
        { block_name: 'KITCHEN_COUNTER_1600', room_id: 'r_kitchen', insert_point: [6080, 7260], rotation_deg: 270, width: 1600, depth: 600 },
        { block_name: 'DISHWASHER_600', room_id: 'r_kitchen', insert_point: [6760, 6720], rotation_deg: 0, width: 600, depth: 600 },
        { block_name: 'WASHER_DRYER_600', room_id: 'r_util_balc', insert_point: [4420, 8820], rotation_deg: 0, width: 600, depth: 650 },
        // 主卧室 + 主卫
        { block_name: 'BED_1800x2000', room_id: 'r_master', insert_point: [1880, 1480], rotation_deg: 0, width: 1800, depth: 2000 },
        { block_name: 'NIGHTSTAND_500', room_id: 'r_master', insert_point: [3080, 720], rotation_deg: 0, width: 500, depth: 450 },
        { block_name: 'WARDROBE_2400', room_id: 'r_master', insert_point: [3420, 1950], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'TOILET_STD', room_id: 'r_mbath', insert_point: [620, 4760], rotation_deg: 270, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_mbath', insert_point: [1480, 3960], rotation_deg: 0, width: 1000, depth: 520 },
        { block_name: 'SHOWER_900x900', room_id: 'r_mbath', insert_point: [2220, 4620], rotation_deg: 0, width: 900, depth: 900 },
        // 中卧 + 步入式储藏廊
        { block_name: 'BED_1500x2000', room_id: 'r_bed2', insert_point: [5280, 1480], rotation_deg: 0, width: 1500, depth: 2000 },
        { block_name: 'WARDROBE_2400', room_id: 'r_bed2', insert_point: [6760, 1920], rotation_deg: 90, width: 2400, depth: 600 },
        { block_name: 'WARDROBE_1800', room_id: 'r_storage', insert_point: [4980, 4020], rotation_deg: 0, width: 1800, depth: 600 },
        // 独立书房兼客卧 + 公卫
        { block_name: 'DESK_1400', room_id: 'r_bed3', insert_point: [1080, 6100], rotation_deg: 0, width: 1400, depth: 950 },
        { block_name: 'BOOKSHELF_2000', room_id: 'r_bed3', insert_point: [2280, 5580], rotation_deg: 0, width: 2000, depth: 350 },
        { block_name: 'BED_1200x2000', room_id: 'r_bed3', insert_point: [2620, 7420], rotation_deg: 90, width: 1200, depth: 2000 },
        { block_name: 'TOILET_STD', room_id: 'r_pbath', insert_point: [5120, 7740], rotation_deg: 180, width: 400, depth: 680 },
        { block_name: 'VANITY_1000', room_id: 'r_pbath', insert_point: [4480, 6680], rotation_deg: 0, width: 1000, depth: 520 },
      ],
    },
  ];
}

export function buildSample88BimDocument(includeProposals: boolean): BimDocument {
  const base_structure = createSample88BaseStructure();
  const meta: BimDocument['meta'] = {
    unit: 'mm',
    north_angle_deg: 315,
    usable_area_m2: 88.7,
    scale_mm_per_px: 10.2,
    project_name: '88.7㎡ 三房两卫样板工程',
    baseline_locked: includeProposals,
    slab_height_mm: 2880,
    floor_buildup_mm: 50,
  };

  const design_proposals: DesignProposal[] = includeProposals
    ? createRawSampleProposals().map((raw) => {
        const solved = enforceAndSolveProposal(base_structure, raw);
        return enrichProposalWithConstructionPlans(meta, base_structure, solved, {
          preserveManualMep: false,
        }).proposal;
      })
    : [];

  return {
    meta,
    base_structure,
    design_proposals,
  };
}
