/**
 * Chinese Residential Room Layout Archetype Registry (52 Archetypes)
 *
 * Implements Section 3.2.C of `docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md`.
 * Every `cluster_id` referenced in `required_clusters` / `optional_clusters`
 * strictly resolves to `CLUSTER_TEMPLATES` in `clusterTemplates.ts`.
 *
 * Pure TypeScript (zero Node.js dependencies).
 */

import type { RoomFunctionKind } from '../../shared/bimSchema';
import type { CatalogSizeTier } from '../../shared/cadBlocks';
import type { CompiledRoomTopology } from '../topologyCompiler';
import { CLUSTER_TEMPLATES } from './clusterTemplates';

export type MainAxisPreference =
  | 'along_long_wall'
  | 'along_short_wall'
  | 'perpendicular_to_window'
  | 'facing_window'
  | 'near_mep_stack'
  | 'l_corner'
  | 'u_wrap'
  | 'centered_island';

export interface RoomArchetypeDefinition {
  archetype_id: string;
  label_zh: string;
  /** Primary and secondary compatible RoomFunctionKind values */
  compatible_functions: RoomFunctionKind[];
  /** Recommended minimum short clear span in mm */
  min_short_span_mm: number;
  /** Recommended maximum short clear span in mm (soft ceiling for scoring) */
  max_short_span_mm: number;
  /** Recommended minimum long clear span in mm */
  min_long_span_mm: number;
  /** Recommended maximum long clear span in mm (soft ceiling for scoring) */
  max_long_span_mm: number;
  /** Recommended floor area range in m2 */
  min_area_m2: number;
  max_area_m2: number;
  /** Default catalog size tier when room fits near midpoint */
  default_tier: CatalogSizeTier;
  /** Preferred spatial axis / anchor orientation */
  axis_preference: MainAxisPreference;
  /** Must-have cluster IDs (every ID must exist in CLUSTER_TEMPLATES) */
  required_clusters: string[];
  /** Optional bonus cluster IDs (every ID must exist in CLUSTER_TEMPLATES) */
  optional_clusters: string[];
  /** Short Chinese design rationale used in Stage 2 prompts */
  design_note_zh: string;
  /** Optional label keyword hints (e.g., '主卧', '儿童', '暗卫') to boost ranking */
  label_hints?: string[];
  /** Whether this archetype specifically targets compact / tight rooms */
  is_compact_specialist?: boolean;
}

export const ROOM_ARCHETYPE_REGISTRY: RoomArchetypeDefinition[] = [
  // =========================================================================
  // 1. LDK / Living / Dining (12)
  // =========================================================================
  {
    archetype_id: 'ldk_classic_vertical_hall',
    label_zh: '经典竖厅客餐一体',
    compatible_functions: ['ldk', 'living'],
    min_short_span_mm: 3200,
    max_short_span_mm: 4600,
    min_long_span_mm: 5800,
    max_long_span_mm: 9200,
    min_area_m2: 20,
    max_area_m2: 42,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['living_straight_sofa_set', 'living_tv_media_wall', 'dining_rect_table_4p'],
    optional_clusters: ['dining_sideboard_wall', 'storage_entry_shoe_cabinet'],
    design_note_zh: '南侧会客区沙发电视对置，北侧就餐区配四人餐桌与餐边柜，保持贯通主过道。',
  },
  {
    archetype_id: 'ldk_horizontal_wide_hall',
    label_zh: '宽面大横厅客餐并排',
    compatible_functions: ['ldk', 'living'],
    min_short_span_mm: 3600,
    max_short_span_mm: 5800,
    min_long_span_mm: 6200,
    max_long_span_mm: 11000,
    min_area_m2: 26,
    max_area_m2: 60,
    default_tier: 'generous',
    axis_preference: 'facing_window',
    required_clusters: ['living_l_sofa_set', 'living_tv_media_wall', 'dining_rect_table_6p'],
    optional_clusters: ['dining_sideboard_wall', 'living_reading_chair_corner'],
    design_note_zh: '大面宽双采光面横向展开，L型沙发区与六人餐桌并排共享南向采光。',
  },
  {
    archetype_id: 'ldk_island_social_hall',
    label_zh: '餐岛一体社交大横厅',
    compatible_functions: ['ldk'],
    min_short_span_mm: 4000,
    max_short_span_mm: 6500,
    min_long_span_mm: 7000,
    max_long_span_mm: 12000,
    min_area_m2: 32,
    max_area_m2: 70,
    default_tier: 'generous',
    axis_preference: 'centered_island',
    required_clusters: [
      'living_l_sofa_set',
      'living_tv_media_wall',
      'dining_rect_table_6p',
      'dining_island_bar',
    ],
    optional_clusters: ['dining_sideboard_wall'],
    design_note_zh: '西厨中岛与六人餐桌形成洄游动线，强化家庭社交与备餐交互。',
  },
  {
    archetype_id: 'ldk_compact_banquette_hall',
    label_zh: '紧凑刚需竖厅（卡座省空间）',
    compatible_functions: ['ldk', 'living'],
    min_short_span_mm: 2700,
    max_short_span_mm: 3500,
    min_long_span_mm: 4800,
    max_long_span_mm: 6800,
    min_area_m2: 14,
    max_area_m2: 24,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['living_compact_2seat_set', 'living_tv_media_wall', 'dining_banquette_wall_set'],
    optional_clusters: ['storage_entry_shoe_cabinet'],
    design_note_zh: '餐厅采用靠墙卡座省去背侧 750mm 拉椅净距，确保紧凑竖厅主过道畅通。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'ldk_open_kitchen_studio',
    label_zh: '开放式客餐厨一体化开间',
    compatible_functions: ['ldk'],
    min_short_span_mm: 3200,
    max_short_span_mm: 5200,
    min_long_span_mm: 6000,
    max_long_span_mm: 10000,
    min_area_m2: 22,
    max_area_m2: 48,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: [
      'living_straight_sofa_set',
      'living_tv_media_wall',
      'dining_rect_table_4p',
      'kitchen_single_line_core',
      'kitchen_fridge_station',
    ],
    optional_clusters: ['dining_island_bar'],
    design_note_zh: '客餐厨完全打通，橱柜贴烟道/排水墙一字排开，与餐桌会客区无隔断衔接。',
  },
  {
    archetype_id: 'ldk_lounge_round_dining',
    label_zh: '围合会客与圆桌客餐厅',
    compatible_functions: ['ldk', 'living'],
    min_short_span_mm: 3800,
    max_short_span_mm: 6000,
    min_long_span_mm: 6800,
    max_long_span_mm: 11000,
    min_area_m2: 28,
    max_area_m2: 60,
    default_tier: 'generous',
    axis_preference: 'along_long_wall',
    required_clusters: [
      'living_conversation_lounge_set',
      'living_tv_media_wall',
      'dining_round_table_set',
    ],
    optional_clusters: ['dining_sideboard_wall'],
    design_note_zh: '主沙发配休闲单椅形成围合对话区，方正餐区配圆餐桌兼顾中式聚餐氛围。',
  },
  {
    archetype_id: 'living_standard_opposing',
    label_zh: '标准独立客厅（直排沙发对置）',
    compatible_functions: ['living'],
    min_short_span_mm: 3100,
    max_short_span_mm: 4500,
    min_long_span_mm: 3600,
    max_long_span_mm: 5800,
    min_area_m2: 12,
    max_area_m2: 26,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['living_straight_sofa_set', 'living_tv_media_wall'],
    optional_clusters: ['living_reading_chair_corner', 'hvac_wall_ac_unit'],
    design_note_zh: '沙发与电视柜沿两侧长墙正对布置，保持 2.8m~3.8m 舒适视距。',
  },
  {
    archetype_id: 'living_l_sofa_cinema',
    label_zh: '宽敞独立客厅（L型贵妃影院）',
    compatible_functions: ['living'],
    min_short_span_mm: 3600,
    max_short_span_mm: 5500,
    min_long_span_mm: 4200,
    max_long_span_mm: 7200,
    min_area_m2: 16,
    max_area_m2: 36,
    default_tier: 'generous',
    axis_preference: 'along_long_wall',
    required_clusters: ['living_l_sofa_set', 'living_tv_media_wall'],
    optional_clusters: ['living_reading_chair_corner'],
    design_note_zh: '面宽充裕时配置 L 型贵妃沙发与大尺寸电视柜，贵妃位靠窗避让主过道。',
  },
  {
    archetype_id: 'living_compact_narrow',
    label_zh: '紧凑窄面宽客厅',
    compatible_functions: ['living'],
    min_short_span_mm: 2400,
    max_short_span_mm: 3200,
    min_long_span_mm: 3000,
    max_long_span_mm: 4500,
    min_area_m2: 8,
    max_area_m2: 15,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['living_compact_2seat_set', 'living_tv_media_wall'],
    optional_clusters: [],
    design_note_zh: '窄开间选用双人/紧凑三人直排沙发配浅进深电视柜，保住中央通行净宽。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'dining_standard_4p_sideboard',
    label_zh: '独立标准四人餐厅配餐边柜',
    compatible_functions: ['dining'],
    min_short_span_mm: 2400,
    max_short_span_mm: 3800,
    min_long_span_mm: 2800,
    max_long_span_mm: 4800,
    min_area_m2: 7,
    max_area_m2: 18,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['dining_rect_table_4p'],
    optional_clusters: ['dining_sideboard_wall'],
    design_note_zh: '四人餐桌居中布置，沿完整实墙增设餐边高柜承载小家电与水吧收纳。',
  },
  {
    archetype_id: 'dining_banquette_narrow',
    label_zh: '紧凑窄餐厅靠墙卡座布局',
    compatible_functions: ['dining'],
    min_short_span_mm: 1850,
    max_short_span_mm: 2600,
    min_long_span_mm: 2200,
    max_long_span_mm: 3800,
    min_area_m2: 4.5,
    max_area_m2: 10,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['dining_banquette_wall_set'],
    optional_clusters: ['dining_sideboard_wall'],
    design_note_zh: '单侧靠墙卡座大幅压缩餐区进深，给过道留出至少 800mm 畅行净宽。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'dining_round_banquet',
    label_zh: '方正独立圆桌餐厅',
    compatible_functions: ['dining'],
    min_short_span_mm: 3000,
    max_short_span_mm: 4800,
    min_long_span_mm: 3200,
    max_long_span_mm: 5200,
    min_area_m2: 10,
    max_area_m2: 24,
    default_tier: 'generous',
    axis_preference: 'centered_island',
    required_clusters: ['dining_round_table_set'],
    optional_clusters: ['dining_sideboard_wall'],
    design_note_zh: '方正独立餐厅居中布置圆桌，四面均衡拉椅净距并配通顶餐边柜。',
  },

  // =========================================================================
  // 2. Master Bedroom Suites / 主卧套房 (8)
  // =========================================================================
  {
    archetype_id: 'bedroom_master_classic_side_wardrobe',
    label_zh: '经典主卧（双床头柜 + 侧墙衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3200,
    max_short_span_mm: 4400,
    min_long_span_mm: 3600,
    max_long_span_mm: 5200,
    min_area_m2: 12,
    max_area_m2: 22,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_main'],
    optional_clusters: ['hvac_wall_ac_unit'],
    design_note_zh: '1.8m 主床居中靠实墙、双侧留床头柜与通道，侧墙通顶衣柜避开门扇开启弧。',
    label_hints: ['主卧', 'master'],
  },
  {
    archetype_id: 'bedroom_master_foot_wardrobe',
    label_zh: '进深充裕主卧（床尾整墙衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3300,
    max_short_span_mm: 4600,
    min_long_span_mm: 3900,
    max_long_span_mm: 5800,
    min_area_m2: 13.5,
    max_area_m2: 26,
    default_tier: 'standard',
    axis_preference: 'along_short_wall',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_main'],
    optional_clusters: ['study_desk_workstation'],
    design_note_zh: '床尾净深 >= 1200mm 时将通顶衣柜设于床尾整墙，释放双侧大尺度床头柜与飘窗视野。',
    label_hints: ['主卧', 'master'],
  },
  {
    archetype_id: 'bedroom_master_sliding_compact',
    label_zh: '紧凑刚需主卧（推拉门衣柜保通道）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2850,
    max_short_span_mm: 3350,
    min_long_span_mm: 3200,
    max_long_span_mm: 4200,
    min_area_m2: 9.5,
    max_area_m2: 14,
    default_tier: 'compact',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '开间 2.9~3.3m 紧凑主卧优先采用推拉门通顶衣柜，前留 460mm+ 取物通道不碰床。',
    label_hints: ['主卧', 'master'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bedroom_master_with_desk',
    label_zh: '主卧配梳妆/办公书桌布局',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3400,
    max_short_span_mm: 4800,
    min_long_span_mm: 4000,
    max_long_span_mm: 6000,
    min_area_m2: 14,
    max_area_m2: 28,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_main'],
    optional_clusters: ['study_desk_workstation', 'hvac_wall_ac_unit'],
    design_note_zh: '靠窗自然采光区增设梳妆/居家办公桌，与主床衣柜动线互不干扰。',
    label_hints: ['主卧', 'master'],
  },
  {
    archetype_id: 'bedroom_master_luxury_suite',
    label_zh: '奢阔主卧套房（配休闲阅读角）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3800,
    max_short_span_mm: 5600,
    min_long_span_mm: 4600,
    max_long_span_mm: 7200,
    min_area_m2: 18,
    max_area_m2: 38,
    default_tier: 'generous',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_main'],
    optional_clusters: ['living_reading_chair_corner', 'study_desk_workstation', 'living_tv_media_wall'],
    design_note_zh: '2.0m 特大双人床配宽幅衣柜，窗边布置休闲单椅阅读角与梳妆办公位。',
    label_hints: ['主卧', '套房', 'master'],
  },
  {
    archetype_id: 'bedroom_master_walkin_closet',
    label_zh: '主卧双排衣柜衣帽区布局',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3600,
    max_short_span_mm: 5400,
    min_long_span_mm: 4800,
    max_long_span_mm: 7500,
    min_area_m2: 17,
    max_area_m2: 36,
    default_tier: 'generous',
    axis_preference: 'along_long_wall',
    required_clusters: [
      'sleep_master_double_bed',
      'storage_wardrobe_main',
      'storage_wardrobe_compact',
    ],
    optional_clusters: ['study_desk_workstation'],
    design_note_zh: '进深充裕主卧采用双组通顶衣柜最大化储物容积，保留 >= 900mm 更衣通道。',
    label_hints: ['主卧', '衣帽'],
  },
  {
    archetype_id: 'bedroom_master_tv_wall',
    label_zh: '主卧视听影音布局（床尾电视柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3300,
    max_short_span_mm: 4800,
    min_long_span_mm: 3800,
    max_long_span_mm: 5600,
    min_area_m2: 13,
    max_area_m2: 26,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_master_double_bed', 'storage_wardrobe_main'],
    optional_clusters: ['living_tv_media_wall'],
    design_note_zh: '床尾保留视听墙面配置薄款电视柜，衣柜沿侧墙整排展开。',
    label_hints: ['主卧'],
  },
  {
    archetype_id: 'bedroom_master_wall_hug_narrow',
    label_zh: '极限窄开间主卧（单侧贴墙床）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2450,
    max_short_span_mm: 2950,
    min_long_span_mm: 2900,
    max_long_span_mm: 3900,
    min_area_m2: 7.5,
    max_area_m2: 11.5,
    default_tier: 'compact',
    axis_preference: 'along_short_wall',
    required_clusters: ['sleep_wall_hug_double_bed', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '开间不足 2.95m 时允许双人床一侧贴靠实墙并省去贴墙侧床头柜，确保衣柜与主通道零碰撞。',
    is_compact_specialist: true,
  },

  // =========================================================================
  // 3. Secondary / Kids / Tatami / Elderly Bedrooms (9)
  // =========================================================================
  {
    archetype_id: 'bedroom_secondary_standard',
    label_zh: '标准次卧（1.5m 双人床 + 衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2950,
    max_short_span_mm: 3800,
    min_long_span_mm: 3200,
    max_long_span_mm: 4600,
    min_area_m2: 9.5,
    max_area_m2: 16.5,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_secondary_double_bed', 'storage_wardrobe_compact'],
    optional_clusters: ['hvac_wall_ac_unit'],
    design_note_zh: '常规 10~14m² 次卧配置 1.5m 双人床、双窄床头柜与 1.2~1.8m 衣柜。',
    label_hints: ['次卧', '客卧'],
  },
  {
    archetype_id: 'bedroom_secondary_compact_wall_hug',
    label_zh: '紧凑次卧（单侧贴墙床 + 推拉门衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2400,
    max_short_span_mm: 3050,
    min_long_span_mm: 2800,
    max_long_span_mm: 3800,
    min_area_m2: 7,
    max_area_m2: 11.5,
    default_tier: 'compact',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_wall_hug_double_bed', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '2.7~3.0m 紧凑次卧黄金实用解：1.5m 床靠窗侧贴墙、内侧留单床头柜并配推拉门衣柜。',
    label_hints: ['次卧'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bedroom_compact_sliding_double',
    label_zh: '2.95m 刚需次卧（双床头柜 + 推拉门衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2800,
    max_short_span_mm: 3250,
    min_long_span_mm: 3100,
    max_long_span_mm: 4200,
    min_area_m2: 8.8,
    max_area_m2: 13.5,
    default_tier: 'compact',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_secondary_double_bed', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '采用推拉门衣柜将衣柜前净距降至 420~460mm，在 2.95m 开间完整保留双人床与大衣柜。',
    label_hints: ['次卧'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bedroom_secondary_with_study',
    label_zh: '次卧兼居家学习房（1.5m 床 + 书桌）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 3000,
    max_short_span_mm: 4000,
    min_long_span_mm: 3500,
    max_long_span_mm: 5000,
    min_area_m2: 10.5,
    max_area_m2: 18,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_wall_hug_double_bed', 'storage_wardrobe_compact'],
    optional_clusters: ['study_desk_workstation'],
    design_note_zh: '床侧贴墙腾出窗边书桌位，满足次卧睡眠与日常学习双需求。',
    label_hints: ['次卧', '儿童'],
  },
  {
    archetype_id: 'bedroom_child_single_study',
    label_zh: '儿童成长房（1.2m 单人床 + 书桌 + 衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2450,
    max_short_span_mm: 3500,
    min_long_span_mm: 3000,
    max_long_span_mm: 4500,
    min_area_m2: 7.5,
    max_area_m2: 15,
    default_tier: 'compact',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_single_bed_youth', 'storage_wardrobe_compact', 'study_desk_workstation'],
    optional_clusters: ['study_bookshelf_wall'],
    design_note_zh: '1.2m 单人床释放充足活动区，窗边布置学习书桌并配紧凑衣柜。',
    label_hints: ['儿童', '小孩', 'kid'],
  },
  {
    archetype_id: 'bedroom_child_tatami_combo',
    label_zh: '紧凑儿童榻榻米书桌一体房',
    compatible_functions: ['bedroom', 'study'],
    min_short_span_mm: 2150,
    max_short_span_mm: 3000,
    min_long_span_mm: 2650,
    max_long_span_mm: 3800,
    min_area_m2: 5.8,
    max_area_m2: 10.8,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['sleep_tatami_study_combo', 'storage_wardrobe_compact'],
    optional_clusters: [],
    design_note_zh: '6~10m² 小次卧标准解法：榻榻米靠窗借光，衔接一体书桌与床尾/侧墙衣柜。',
    label_hints: ['榻榻米', '儿童', '小次卧'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bedroom_tatami_minimal_storage',
    label_zh: '极小榻榻米客房（5~7.5m²）',
    compatible_functions: ['bedroom', 'study'],
    min_short_span_mm: 1900,
    max_short_span_mm: 2600,
    min_long_span_mm: 2200,
    max_long_span_mm: 3200,
    min_area_m2: 4.2,
    max_area_m2: 8,
    default_tier: 'compact',
    axis_preference: 'along_short_wall',
    required_clusters: ['sleep_tatami_standalone', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '极限小房间采用定制榻榻米地台贴三面墙，门口侧配紧凑推拉门衣柜。',
    label_hints: ['榻榻米', '客房'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bedroom_elderly_accessible',
    label_zh: '适老化长辈房（宽通道推拉门衣柜）',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2800,
    max_short_span_mm: 3800,
    min_long_span_mm: 3200,
    max_long_span_mm: 4600,
    min_area_m2: 9,
    max_area_m2: 16,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['sleep_single_bed_youth', 'storage_wardrobe_sliding_native'],
    optional_clusters: ['living_reading_chair_corner'],
    design_note_zh: '留出宽松无障碍起夜动线，采用推拉门衣柜避免平开门碰撞风险。',
    label_hints: ['长辈', '老人', '父母'],
  },
  {
    archetype_id: 'bedroom_guest_minimal',
    label_zh: '极简单人客卧/保姆间',
    compatible_functions: ['bedroom'],
    min_short_span_mm: 2050,
    max_short_span_mm: 2700,
    min_long_span_mm: 2500,
    max_long_span_mm: 3400,
    min_area_m2: 5.2,
    max_area_m2: 9,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['sleep_single_bed_youth', 'storage_wardrobe_sliding_native'],
    optional_clusters: [],
    design_note_zh: '1.2m 单人床贴实墙布置，配紧凑推拉门衣柜满足基础起居。',
    is_compact_specialist: true,
  },

  // =========================================================================
  // 4. Independent Study / Multipurpose Room / 独立书房与多功能房 (5)
  // =========================================================================
  {
    archetype_id: 'study_solo_executive',
    label_zh: '独立标准书房（书桌 + 通顶书柜）',
    compatible_functions: ['study'],
    min_short_span_mm: 2400,
    max_short_span_mm: 3800,
    min_long_span_mm: 2800,
    max_long_span_mm: 4800,
    min_area_m2: 7,
    max_area_m2: 18,
    default_tier: 'standard',
    axis_preference: 'perpendicular_to_window',
    required_clusters: ['study_desk_workstation', 'study_bookshelf_wall'],
    optional_clusters: ['living_reading_chair_corner'],
    design_note_zh: '书桌侧向采光避免屏幕反光，身后布置整面通顶书柜作为背景墙。',
  },
  {
    archetype_id: 'study_dual_workstation',
    label_zh: '双人居家办公大书房',
    compatible_functions: ['study'],
    min_short_span_mm: 2800,
    max_short_span_mm: 4500,
    min_long_span_mm: 3400,
    max_long_span_mm: 5500,
    min_area_m2: 10,
    max_area_m2: 24,
    default_tier: 'generous',
    axis_preference: 'along_long_wall',
    required_clusters: ['study_desk_workstation', 'study_bookshelf_wall'],
    optional_clusters: ['living_reading_chair_corner', 'hvac_wall_ac_unit'],
    design_note_zh: '配置 1.8m 双人长书桌与 2.0m 通顶书柜，满足两人同时居家办公。',
  },
  {
    archetype_id: 'study_compact_inline',
    label_zh: '紧凑一字型小书房',
    compatible_functions: ['study'],
    min_short_span_mm: 1800,
    max_short_span_mm: 2600,
    min_long_span_mm: 2300,
    max_long_span_mm: 3400,
    min_area_m2: 4.5,
    max_area_m2: 8.5,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['study_desk_bookshelf_inline'],
    optional_clusters: [],
    design_note_zh: '窄小书房将书桌与窄书柜沿同一长墙一字排开，留出完整椅后通道。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'study_tatami_multipurpose',
    label_zh: '多功能书房兼客房（榻榻米一体）',
    compatible_functions: ['study', 'bedroom'],
    min_short_span_mm: 2200,
    max_short_span_mm: 3300,
    min_long_span_mm: 2700,
    max_long_span_mm: 4200,
    min_area_m2: 6,
    max_area_m2: 13,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['sleep_tatami_study_combo'],
    optional_clusters: ['storage_wardrobe_compact', 'study_bookshelf_wall'],
    design_note_zh: '日常作办公书房，留客时化身榻榻米客房并具备海量地台收纳。',
    label_hints: ['多功能', '书房', '榻榻米'],
  },
  {
    archetype_id: 'study_guest_sofa_hybrid',
    label_zh: '书房兼私密会客阅读室',
    compatible_functions: ['study'],
    min_short_span_mm: 2900,
    max_short_span_mm: 4200,
    min_long_span_mm: 3600,
    max_long_span_mm: 5200,
    min_area_m2: 10.5,
    max_area_m2: 20,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['study_desk_workstation', 'living_compact_2seat_set'],
    optional_clusters: ['study_bookshelf_wall'],
    design_note_zh: '兼顾安静办公与休闲待客，书桌与双人沙发分区布置。',
  },

  // =========================================================================
  // 5. Kitchen / 厨房 (7)
  // =========================================================================
  {
    archetype_id: 'kitchen_single_line_compact',
    label_zh: '紧凑一字型厨房（含零嵌冰箱）',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 1450,
    max_short_span_mm: 2100,
    min_long_span_mm: 2800,
    max_long_span_mm: 4200,
    min_area_m2: 4.2,
    max_area_m2: 8.5,
    default_tier: 'compact',
    axis_preference: 'near_mep_stack',
    required_clusters: ['kitchen_single_line_core', 'kitchen_fridge_station'],
    optional_clusters: [],
    design_note_zh: '狭长小厨房单侧贴管井墙一字排开：冰箱-洗-切-炒，保住 >= 800mm 操作过道。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'kitchen_single_line_modular',
    label_zh: '标准一字型模块化洗切炒厨房',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 1550,
    max_short_span_mm: 2300,
    min_long_span_mm: 3200,
    max_long_span_mm: 4800,
    min_area_m2: 5.2,
    max_area_m2: 10.5,
    default_tier: 'standard',
    axis_preference: 'near_mep_stack',
    required_clusters: ['kitchen_modular_wash_prep_cook', 'kitchen_fridge_station'],
    optional_clusters: ['kitchen_dishwasher_module'],
    design_note_zh: '标准一字型模块化橱柜，严格遵循拿取-清洗-备餐-烹饪动线并紧邻烟道与排水管。',
  },
  {
    archetype_id: 'kitchen_l_shape_standard',
    label_zh: '经典 L 型黄金三角厨房',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 1900,
    max_short_span_mm: 3000,
    min_long_span_mm: 2400,
    max_long_span_mm: 4200,
    min_area_m2: 5,
    max_area_m2: 12,
    default_tier: 'standard',
    axis_preference: 'l_corner',
    required_clusters: [
      'kitchen_sink_prep_segment',
      'kitchen_stove_cook_segment',
      'kitchen_fridge_station',
    ],
    optional_clusters: [],
    design_note_zh: '中国住宅最主流 L 型布局：水槽靠窗/排水立管，灶台贴烟道墙，转角高效衔接。',
  },
  {
    archetype_id: 'kitchen_l_shape_with_dishwasher',
    label_zh: 'L 型升级厨房（配嵌入式洗碗机）',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 2100,
    max_short_span_mm: 3400,
    min_long_span_mm: 2800,
    max_long_span_mm: 4600,
    min_area_m2: 6.2,
    max_area_m2: 14,
    default_tier: 'standard',
    axis_preference: 'l_corner',
    required_clusters: [
      'kitchen_sink_prep_segment',
      'kitchen_stove_cook_segment',
      'kitchen_fridge_station',
    ],
    optional_clusters: ['kitchen_dishwasher_module', 'kitchen_appliance_tower'],
    design_note_zh: '在水槽邻近位嵌入洗碗机，兼顾大台面备餐与中式爆炒。',
  },
  {
    archetype_id: 'kitchen_galley_parallel',
    label_zh: '双一字（二字型）高效厨房',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 2000,
    max_short_span_mm: 2800,
    min_long_span_mm: 2500,
    max_long_span_mm: 4400,
    min_area_m2: 5.5,
    max_area_m2: 12,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: [
      'kitchen_sink_prep_segment',
      'kitchen_stove_cook_segment',
      'kitchen_fridge_station',
    ],
    optional_clusters: ['kitchen_appliance_tower'],
    design_note_zh: '两面平行实墙分设洗切区与烹饪/冰箱高柜区，中央保留 800~1100mm 转身操作过道。',
  },
  {
    archetype_id: 'kitchen_u_shape_generous',
    label_zh: '宽敞 U 型全配厨房（含蒸烤高柜）',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 2300,
    max_short_span_mm: 3800,
    min_long_span_mm: 2900,
    max_long_span_mm: 5200,
    min_area_m2: 7,
    max_area_m2: 18,
    default_tier: 'generous',
    axis_preference: 'u_wrap',
    required_clusters: [
      'kitchen_sink_prep_segment',
      'kitchen_stove_cook_segment',
      'kitchen_fridge_station',
    ],
    optional_clusters: ['kitchen_appliance_tower', 'kitchen_dishwasher_module'],
    design_note_zh: '三面围合超大台面，配齐双开门冰箱、嵌入式蒸烤箱高柜与洗碗机。',
  },
  {
    archetype_id: 'kitchen_narrow_no_fridge',
    label_zh: '极窄厨房（冰箱外置餐边模式）',
    compatible_functions: ['kitchen'],
    min_short_span_mm: 1300,
    max_short_span_mm: 1850,
    min_long_span_mm: 2000,
    max_long_span_mm: 3000,
    min_area_m2: 2.8,
    max_area_m2: 5.5,
    default_tier: 'compact',
    axis_preference: 'near_mep_stack',
    required_clusters: ['kitchen_single_line_core'],
    optional_clusters: [],
    design_note_zh: '极小紧凑厨房将冰箱外置至餐厅，厨内全力保障洗切炒台面与 750mm+ 操作过道。',
    is_compact_specialist: true,
  },

  // =========================================================================
  // 6. Bathroom / 卫生间 (6)
  // =========================================================================
  {
    archetype_id: 'bath_standard_3piece_inline',
    label_zh: '标准一字型三件套卫生间',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1550,
    max_short_span_mm: 2400,
    min_long_span_mm: 2500,
    max_long_span_mm: 3800,
    min_area_m2: 4,
    max_area_m2: 8.5,
    default_tier: 'standard',
    axis_preference: 'near_mep_stack',
    required_clusters: ['bath_vanity_single', 'bath_toilet_zone', 'bath_shower_enclosure'],
    optional_clusters: [],
    design_note_zh: '由门向内按浴室柜-马桶-淋浴房依次排布，马桶严格贴近排污立管 <= 1800mm。',
  },
  {
    archetype_id: 'bath_compact_dark_3piece',
    label_zh: '紧凑暗卫三件套（壁挂马桶省空间）',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1350,
    max_short_span_mm: 1850,
    min_long_span_mm: 2100,
    max_long_span_mm: 2800,
    min_area_m2: 2.8,
    max_area_m2: 4.8,
    default_tier: 'compact',
    axis_preference: 'near_mep_stack',
    required_clusters: ['bath_vanity_single', 'bath_toilet_zone', 'bath_shower_enclosure'],
    optional_clusters: [],
    design_note_zh: '3~4.5m² 紧凑暗卫采用壁挂马桶、800mm 浴室柜与 850mm 淋浴房，确保洁具前净距合规。',
    label_hints: ['暗卫', '客卫', '公卫'],
    is_compact_specialist: true,
  },
  {
    archetype_id: 'bath_master_double_vanity',
    label_zh: '主卫宽敞双台盆套间',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1850,
    max_short_span_mm: 3200,
    min_long_span_mm: 2800,
    max_long_span_mm: 4800,
    min_area_m2: 5.5,
    max_area_m2: 14,
    default_tier: 'generous',
    axis_preference: 'near_mep_stack',
    required_clusters: ['bath_vanity_double', 'bath_toilet_zone', 'bath_shower_enclosure'],
    optional_clusters: [],
    design_note_zh: '主卫配置 1500mm 双台盆浴室柜与 1200×900 宽敞淋浴房，满足夫妻早晚高峰同时洗漱。',
    label_hints: ['主卫'],
  },
  {
    archetype_id: 'bath_dry_wet_separated',
    label_zh: '干湿二分离卫生间',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1650,
    max_short_span_mm: 2800,
    min_long_span_mm: 2600,
    max_long_span_mm: 4200,
    min_area_m2: 4.5,
    max_area_m2: 10.5,
    default_tier: 'standard',
    axis_preference: 'near_mep_stack',
    required_clusters: ['bath_dry_vanity_external', 'bath_toilet_zone', 'bath_shower_enclosure'],
    optional_clusters: [],
    design_note_zh: '洗手台独立外置形成干区，内部湿区容纳马桶与淋浴房，提升家庭高峰使用效率。',
    label_hints: ['干湿', '公卫', '客卫'],
  },
  {
    archetype_id: 'bath_with_laundry_compact',
    label_zh: '卫浴兼家政洗衣一体化',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1750,
    max_short_span_mm: 2800,
    min_long_span_mm: 2700,
    max_long_span_mm: 4200,
    min_area_m2: 4.8,
    max_area_m2: 10.5,
    default_tier: 'standard',
    axis_preference: 'near_mep_stack',
    required_clusters: [
      'bath_vanity_single',
      'bath_toilet_zone',
      'bath_shower_enclosure',
      'laundry_washer_tower',
    ],
    optional_clusters: [],
    design_note_zh: '无独立生活阳台户型，将洗衣机/洗烘套装融入卫生间干区就近共用上下水。',
  },
  {
    archetype_id: 'bath_powder_half',
    label_zh: '迷你半卫（仅马桶 + 洗手台）',
    compatible_functions: ['bathroom'],
    min_short_span_mm: 1050,
    max_short_span_mm: 1650,
    min_long_span_mm: 1400,
    max_long_span_mm: 2300,
    min_area_m2: 1.6,
    max_area_m2: 3.5,
    default_tier: 'compact',
    axis_preference: 'near_mep_stack',
    required_clusters: ['bath_vanity_single', 'bath_toilet_zone'],
    optional_clusters: [],
    design_note_zh: '3m² 以下客用半卫取消淋浴房，保障马桶与紧凑浴室柜舒适操作净距。',
    is_compact_specialist: true,
  },

  // =========================================================================
  // 7. Entry / Balcony / Corridor / Storage (5)
  // =========================================================================
  {
    archetype_id: 'entry_standard_foyer',
    label_zh: '标准独立玄关入户区',
    compatible_functions: ['entry'],
    min_short_span_mm: 1300,
    max_short_span_mm: 2800,
    min_long_span_mm: 1600,
    max_long_span_mm: 4000,
    min_area_m2: 2.2,
    max_area_m2: 10,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['storage_entry_shoe_cabinet'],
    optional_clusters: [],
    design_note_zh: '沿入户侧墙通顶鞋柜收纳鞋靴外套，留足 >= 950mm 进门换鞋与推门净宽。',
  },
  {
    archetype_id: 'entry_compact_corridor',
    label_zh: '窄走廊/门厅薄鞋柜布局',
    compatible_functions: ['entry', 'corridor'],
    min_short_span_mm: 1100,
    max_short_span_mm: 1800,
    min_long_span_mm: 1200,
    max_long_span_mm: 5500,
    min_area_m2: 1.5,
    max_area_m2: 8,
    default_tier: 'compact',
    axis_preference: 'along_long_wall',
    required_clusters: ['storage_entry_shoe_cabinet'],
    optional_clusters: [],
    design_note_zh: '窄过道采用 350mm 薄款鞋柜，确保通道净宽不低于 800mm。',
    is_compact_specialist: true,
  },
  {
    archetype_id: 'balcony_laundry_utility',
    label_zh: '生活家政阳台（洗烘套装 + 收纳柜）',
    compatible_functions: ['balcony'],
    min_short_span_mm: 1100,
    max_short_span_mm: 2200,
    min_long_span_mm: 2200,
    max_long_span_mm: 6500,
    min_area_m2: 2.5,
    max_area_m2: 12,
    default_tier: 'standard',
    axis_preference: 'along_short_wall',
    required_clusters: ['laundry_washer_tower'],
    optional_clusters: ['storage_balcony_cabinet'],
    design_note_zh: '洗烘套装靠排水立管短墙布置，对侧设家政收纳柜，不遮挡阳台主采光面。',
  },
  {
    archetype_id: 'balcony_leisure_reading',
    label_zh: '南向观景休闲阳台',
    compatible_functions: ['balcony'],
    min_short_span_mm: 1300,
    max_short_span_mm: 2600,
    min_long_span_mm: 2600,
    max_long_span_mm: 7500,
    min_area_m2: 3.5,
    max_area_m2: 16,
    default_tier: 'standard',
    axis_preference: 'facing_window',
    required_clusters: ['living_reading_chair_corner'],
    optional_clusters: ['storage_balcony_cabinet'],
    design_note_zh: '以休闲单椅与一侧家政高柜打造观景放松角，保持通透采光。',
  },
  {
    archetype_id: 'storage_walkin_closet',
    label_zh: '独立储藏间/步入式衣帽间',
    compatible_functions: ['storage'],
    min_short_span_mm: 1300,
    max_short_span_mm: 3200,
    min_long_span_mm: 1600,
    max_long_span_mm: 4500,
    min_area_m2: 2,
    max_area_m2: 12,
    default_tier: 'standard',
    axis_preference: 'along_long_wall',
    required_clusters: ['storage_wardrobe_main'],
    optional_clusters: ['storage_balcony_cabinet'],
    design_note_zh: '沿长墙布置通顶衣柜/储物柜，中央保留 >= 800mm 取物转身净宽。',
  },
];

export const ROOM_ARCHETYPE_BY_ID: Record<string, RoomArchetypeDefinition> = Object.fromEntries(
  ROOM_ARCHETYPE_REGISTRY.map((a) => [a.archetype_id, a])
);

export function getRoomArchetype(archetypeId: string): RoomArchetypeDefinition | undefined {
  return ROOM_ARCHETYPE_BY_ID[archetypeId];
}

export interface ArchetypeMatchCandidate {
  archetype: RoomArchetypeDefinition;
  /** 0..100 fit score (higher = better match for the room geometry & function) */
  fit_score: number;
  /** Recommended catalog size tier tailored to the room's clear dimensions */
  recommended_tier: CatalogSizeTier;
  /** Human-readable Chinese reason for ranking */
  match_reason_zh: string;
}

export interface MatchArchetypeOptions {
  /** Maximum number of candidates to return (default 4) */
  limit?: number;
}

/**
 * Computes a normalized [0, 1] range-fit score for a scalar value against [minVal, maxVal].
 */
function scoreIntervalFit(value: number, minVal: number, maxVal: number): number {
  if (value >= minVal && value <= maxVal) {
    const mid = (minVal + maxVal) / 2;
    const half = Math.max(1, (maxVal - minVal) / 2);
    const distNorm = Math.abs(value - mid) / half;
    return 1 - 0.15 * distNorm;
  }
  if (value < minVal) {
    const deficitRatio = (minVal - value) / Math.max(1, minVal);
    return Math.max(0, 0.72 - deficitRatio * 1.45);
  }
  const excessRatio = (value - maxVal) / Math.max(1, maxVal);
  return Math.max(0.2, 0.82 - excessRatio * 0.65);
}

/**
 * Recommends the most suitable CatalogSizeTier for a given room + archetype pair.
 */
function inferRecommendedTier(
  shortSpanMm: number,
  longSpanMm: number,
  areaM2: number,
  archetype: RoomArchetypeDefinition
): CatalogSizeTier {
  const shortNorm =
    (shortSpanMm - archetype.min_short_span_mm) /
    Math.max(1, archetype.max_short_span_mm - archetype.min_short_span_mm);
  const longNorm =
    (longSpanMm - archetype.min_long_span_mm) /
    Math.max(1, archetype.max_long_span_mm - archetype.min_long_span_mm);
  const areaNorm =
    (areaM2 - archetype.min_area_m2) / Math.max(0.5, archetype.max_area_m2 - archetype.min_area_m2);

  const composite = shortNorm * 0.45 + longNorm * 0.3 + areaNorm * 0.25;
  if (shortSpanMm < archetype.min_short_span_mm + 120 || composite < 0.25) {
    return 'compact';
  }
  if (composite > 0.72) {
    return 'generous';
  }
  return archetype.default_tier === 'compact' && composite < 0.45 ? 'compact' : 'standard';
}

/**
 * Matches and ranks candidate room layout archetypes for a compiled room topology.
 * Always returns a non-empty list (falling back gracefully on extreme/unusual dimensions).
 */
export function matchCandidateArchetypesForRoom(
  room: Pick<
    CompiledRoomTopology,
    'function_kind' | 'label' | 'area_m2' | 'primary_clear_width_mm' | 'primary_clear_depth_mm'
  >,
  options: MatchArchetypeOptions = {}
): ArchetypeMatchCandidate[] {
  const limit = Math.max(1, options.limit ?? 4);
  const shortSpan = Math.max(
    1,
    Math.min(room.primary_clear_width_mm, room.primary_clear_depth_mm)
  );
  const longSpan = Math.max(
    1,
    Math.max(room.primary_clear_width_mm, room.primary_clear_depth_mm)
  );
  const area = Math.max(0.5, room.area_m2);
  const lowerLabel = (room.label || '').toLowerCase();

  // Filter by exact function match first; if corridor/unusual has few matches, allow close fallbacks
  let pool = ROOM_ARCHETYPE_REGISTRY.filter((a) =>
    a.compatible_functions.includes(room.function_kind)
  );
  if (pool.length === 0) {
    pool = ROOM_ARCHETYPE_REGISTRY.filter((a) => a.compatible_functions.includes('storage'));
  }

  const scored: ArchetypeMatchCandidate[] = pool.map((archetype) => {
    const isPrimaryFn = archetype.compatible_functions[0] === room.function_kind;
    const fnScore = isPrimaryFn ? 1.0 : 0.86;
    const shortScore = scoreIntervalFit(
      shortSpan,
      archetype.min_short_span_mm,
      archetype.max_short_span_mm
    );
    const longScore = scoreIntervalFit(
      longSpan,
      archetype.min_long_span_mm,
      archetype.max_long_span_mm
    );
    const areaScore = scoreIntervalFit(area, archetype.min_area_m2, archetype.max_area_m2);

    let bonus = 0;
    const reasons: string[] = [];

    if (archetype.label_hints && archetype.label_hints.length > 0) {
      const hit = archetype.label_hints.some((hint) => lowerLabel.includes(hint.toLowerCase()));
      if (hit) {
        bonus += 8;
        reasons.push('匹配房间命名语义');
      }
    }

    if (shortSpan < 3050 && archetype.is_compact_specialist) {
      bonus += 5;
      reasons.push('紧凑开间专项优化');
    }

    const rawScore =
      fnScore * 20 + shortScore * 34 + longScore * 24 + areaScore * 22 + bonus;
    const fitScore = Math.max(1, Math.min(100, Math.round(rawScore)));
    const recommendedTier = inferRecommendedTier(shortSpan, longSpan, area, archetype);

    if (reasons.length === 0) {
      reasons.push(
        `净跨 ${Math.round(shortSpan)}×${Math.round(longSpan)}mm，推荐 ${recommendedTier} 档`
      );
    }

    return {
      archetype,
      fit_score: fitScore,
      recommended_tier: recommendedTier,
      match_reason_zh: reasons.join('；'),
    };
  });

  scored.sort((a, b) => {
    if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
    return a.archetype.archetype_id.localeCompare(b.archetype.archetype_id);
  });

  return scored.slice(0, limit);
}

/**
 * Formats matched candidate archetypes into a compact, high-SNR prompt snippet
 * for Stage 2 per-room semantic layout planning (PR #2).
 */
export function formatArchetypesForRoomPrompt(candidates: ArchetypeMatchCandidate[]): string {
  return candidates
    .map((c, idx) => {
      const reqList = c.archetype.required_clusters
        .map((cid) => `${cid}(${CLUSTER_TEMPLATES[cid]?.label_zh ?? cid})`)
        .join(', ');
      const optList =
        c.archetype.optional_clusters.length > 0
          ? c.archetype.optional_clusters
              .map((cid) => `${cid}(${CLUSTER_TEMPLATES[cid]?.label_zh ?? cid})`)
              .join(', ')
          : '无';
      return `${idx + 1}. [${c.archetype.archetype_id}] ${c.archetype.label_zh} | 契合度:${c.fit_score} | 推荐档位:${c.recommended_tier} | 必选簇:[${reqList}] | 可选簇:[${optList}] | 说明:${c.archetype.design_note_zh}`;
    })
    .join('\n');
}
