/**
 * Chinese Residential Parametric Functional Cluster Templates (38 Clusters)
 *
 * Implements Section 3.2.C of `docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md`.
 * Coordinate convention strictly aligns with `topologyCompiler.ts` and `furnLocalToWorld`:
 *   - Local -Y is the wall-backed rear face.
 *   - Local +Y is the operating front face pointing into the room interior.
 *   - Local +X is to the right when facing the room interior from the rear wall.
 *   - Rotation matrix:
 *       worldX = anchorX + lx * cos(rad) - ly * sin(rad)
 *       worldY = anchorY + lx * sin(rad) + ly * cos(rad)
 *
 * Pure TypeScript (zero Node.js dependencies).
 */

import type { Point2D } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, type CatalogSizeTier } from '../../shared/cadBlocks';
import type { ClearanceCurveId, MepDistanceRuleId } from './ergonomicBenchmarksZh';

export type ClusterCategory =
  | 'living'
  | 'dining'
  | 'sleep'
  | 'storage'
  | 'kitchen'
  | 'bath'
  | 'study_entry';

export type ClusterFocalAxisKind =
  | 'living_seating'
  | 'dining_table'
  | 'bed_headboard'
  | 'study_desk'
  | 'kitchen_work_line';

export type MemberOffsetMode =
  | 'anchor_origin'
  | 'flush_back_left'
  | 'flush_back_right'
  | 'edge_gap_front'
  | 'edge_gap_left'
  | 'edge_gap_right'
  | 'center_offset';

export interface ClusterMemberTemplate {
  member_id: string;
  semantic_role: string;
  is_anchor: boolean;
  requirement_level: 'must_have' | 'optional';
  /** Exact CAD_BLOCK_LIBRARY block_name for each catalog size tier */
  tiers: Record<CatalogSizeTier, string>;
  coupling: 'anchor' | 'rigid' | 'semi_rigid';
  offset_mode: MemberOffsetMode;
  /** Gap in mm between bounding edges (or center X offset when offset_mode === 'center_offset') */
  gap_mm: number;
  /** Optional secondary Y offset in mm (used when offset_mode === 'center_offset') */
  offset_y_mm?: number;
  /** Relative rotation in degrees added to the cluster anchor's rotation_deg */
  relative_rotation_deg: number;
  clearance_curve_id?: ClearanceCurveId;
  mep_rule_id?: MepDistanceRuleId;
  /** If set, Track C may drop this optional member when the anchor hugs the wall on that side */
  droppable_on_wall_side?: 'left' | 'right';
}

export interface ClusterMorphVariant {
  variant_id: string;
  label_zh: string;
  /** Map from member_id to replacement block_name per size tier */
  member_replacements: Record<string, Record<CatalogSizeTier, string>>;
  /** Estimated front clearance saved in mm by applying this Track B morph */
  clearance_saved_mm: number;
  /** True if the morphed block becomes wall-backed on local -Y (e.g. banquette) */
  switches_to_wall_backed?: boolean;
}

export interface ClusterTemplate {
  cluster_id: string;
  label_zh: string;
  category: ClusterCategory;
  anchor_mode: 'flush_wall' | 'freestanding_coupled';
  focal_axis_kind?: ClusterFocalAxisKind;
  primary_clearance_curve_id: ClearanceCurveId;
  /** Minimum clear wall length (mm) recommended for the anchor wall at compact tier */
  min_wall_length_mm: number;
  /** Minimum clear depth (mm) recommended in front of the anchor wall at compact tier */
  min_clear_depth_mm: number;
  members: ClusterMemberTemplate[];
  morph_variants: ClusterMorphVariant[];
}

export interface ExpandedClusterMemberLocal {
  cluster_id: string;
  member_id: string;
  semantic_role: string;
  block_name: string;
  size_tier: CatalogSizeTier;
  requirement_level: 'must_have' | 'optional';
  coupling: 'anchor' | 'rigid' | 'semi_rigid';
  local_x: number;
  local_y: number;
  relative_rotation_deg: number;
  width: number;
  depth: number;
  morphed_from?: string;
  clearance_curve_id?: ClearanceCurveId;
  mep_rule_id?: MepDistanceRuleId;
}

export interface ExpandedClusterMemberWorld extends ExpandedClusterMemberLocal {
  insert_point: Point2D;
  rotation_deg: number;
}

export interface ExpandClusterOptions {
  /** Apply Track B morph variant by variant_id (or 'first' to apply the primary morph if available) */
  applyMorphVariantId?: string | 'first';
  /** Exclude optional members marked droppable on the wall-hugging side (Track C) */
  wallHugSide?: 'left' | 'right';
  /** Exclude all optional members (Track D fallback) */
  dropOptionalMembers?: boolean;
  /**
   * Member IDs explicitly required by the room semantic IR (must_have) that must
   * never be dropped by `dropOptionalMembers` or `wallHugSide`.
   */
  preserveMemberIds?: readonly string[];
  /** Snap world coordinates to 10mm grid (default true) */
  snap10mm?: boolean;
}

export const CLUSTER_TEMPLATES: Record<string, ClusterTemplate> = {
  // =========================================================================
  // 1. Living / 會客簇 (5)
  // =========================================================================
  living_straight_sofa_set: {
    cluster_id: 'living_straight_sofa_set',
    label_zh: '直排沙发茶几会客簇',
    category: 'living',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'living_seating',
    primary_clearance_curve_id: 'sofa_to_coffee_table',
    min_wall_length_mm: 2100,
    min_clear_depth_mm: 2400,
    members: [
      {
        member_id: 'sofa',
        semantic_role: 'primary_sofa',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SOFA_3SEAT_2100',
          standard: 'SOFA_3SEAT_2400',
          generous: 'SOFA_3SEAT_2800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
      {
        member_id: 'coffee_table',
        semantic_role: 'coffee_table',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'COFFEE_TABLE_900',
          standard: 'COFFEE_TABLE_1200',
          generous: 'COFFEE_TABLE_1400',
        },
        coupling: 'semi_rigid',
        offset_mode: 'edge_gap_front',
        gap_mm: 420,
        relative_rotation_deg: 0,
        clearance_curve_id: 'sofa_to_coffee_table',
      },
    ],
    morph_variants: [],
  },

  living_compact_2seat_set: {
    cluster_id: 'living_compact_2seat_set',
    label_zh: '紧凑双人沙发会客簇',
    category: 'living',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'living_seating',
    primary_clearance_curve_id: 'sofa_to_coffee_table',
    min_wall_length_mm: 1800,
    min_clear_depth_mm: 2100,
    members: [
      {
        member_id: 'sofa',
        semantic_role: 'primary_sofa',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SOFA_2SEAT_1800',
          standard: 'SOFA_3SEAT_2100',
          generous: 'SOFA_3SEAT_2400',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
      {
        member_id: 'coffee_table',
        semantic_role: 'coffee_table',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'COFFEE_TABLE_900',
          standard: 'COFFEE_TABLE_900',
          generous: 'COFFEE_TABLE_1200',
        },
        coupling: 'semi_rigid',
        offset_mode: 'edge_gap_front',
        gap_mm: 380,
        relative_rotation_deg: 0,
        clearance_curve_id: 'sofa_to_coffee_table',
      },
    ],
    morph_variants: [],
  },

  living_l_sofa_set: {
    cluster_id: 'living_l_sofa_set',
    label_zh: 'L型贵妃沙发会客簇',
    category: 'living',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'living_seating',
    primary_clearance_curve_id: 'sofa_to_coffee_table',
    min_wall_length_mm: 2600,
    min_clear_depth_mm: 3000,
    members: [
      {
        member_id: 'sofa_l',
        semantic_role: 'primary_sofa_l',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SOFA_L_2600',
          standard: 'SOFA_L_2800',
          generous: 'SOFA_L_3200',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
      {
        member_id: 'coffee_table',
        semantic_role: 'coffee_table',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'COFFEE_TABLE_900',
          standard: 'COFFEE_TABLE_1200',
          generous: 'COFFEE_TABLE_1400',
        },
        coupling: 'semi_rigid',
        offset_mode: 'edge_gap_front',
        gap_mm: 450,
        relative_rotation_deg: 0,
        clearance_curve_id: 'sofa_to_coffee_table',
      },
    ],
    morph_variants: [
      {
        variant_id: 'l_to_straight_sofa',
        label_zh: '贵妃位改直排沙发释放通行面',
        member_replacements: {
          sofa_l: {
            compact: 'SOFA_3SEAT_2100',
            standard: 'SOFA_3SEAT_2400',
            generous: 'SOFA_3SEAT_2800',
          },
        },
        clearance_saved_mm: 650,
      },
    ],
  },

  living_conversation_lounge_set: {
    cluster_id: 'living_conversation_lounge_set',
    label_zh: '主沙发配休闲单椅围合会客簇',
    category: 'living',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'living_seating',
    primary_clearance_curve_id: 'primary_ldk_walkway',
    min_wall_length_mm: 3200,
    min_clear_depth_mm: 3200,
    members: [
      {
        member_id: 'sofa',
        semantic_role: 'primary_sofa',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SOFA_3SEAT_2100',
          standard: 'SOFA_3SEAT_2400',
          generous: 'SOFA_3SEAT_2800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
      {
        member_id: 'coffee_table',
        semantic_role: 'coffee_table',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'COFFEE_TABLE_900',
          standard: 'COFFEE_TABLE_1200',
          generous: 'COFFEE_TABLE_1400',
        },
        coupling: 'semi_rigid',
        offset_mode: 'edge_gap_front',
        gap_mm: 440,
        relative_rotation_deg: 0,
        clearance_curve_id: 'sofa_to_coffee_table',
      },
      {
        member_id: 'accent_chair',
        semantic_role: 'accent_lounge_chair',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'SOFA_SINGLE_850',
          standard: 'SOFA_SINGLE_850',
          generous: 'SOFA_SINGLE_850',
        },
        coupling: 'semi_rigid',
        offset_mode: 'center_offset',
        gap_mm: 1550,
        offset_y_mm: 780,
        relative_rotation_deg: 270,
        clearance_curve_id: 'primary_ldk_walkway',
      },
    ],
    morph_variants: [],
  },

  living_tv_media_wall: {
    cluster_id: 'living_tv_media_wall',
    label_zh: '电视柜视听墙簇',
    category: 'living',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'primary_ldk_walkway',
    min_wall_length_mm: 1600,
    min_clear_depth_mm: 1200,
    members: [
      {
        member_id: 'tv_console',
        semantic_role: 'tv_console',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'TV_CONSOLE_1600',
          standard: 'TV_CONSOLE_2200',
          generous: 'TV_CONSOLE_2800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
    ],
    morph_variants: [],
  },

  living_reading_chair_corner: {
    cluster_id: 'living_reading_chair_corner',
    label_zh: '休闲单椅阅读角簇',
    category: 'living',
    anchor_mode: 'freestanding_coupled',
    primary_clearance_curve_id: 'primary_ldk_walkway',
    min_wall_length_mm: 1000,
    min_clear_depth_mm: 1500,
    members: [
      {
        member_id: 'single_sofa',
        semantic_role: 'reading_chair',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'SOFA_SINGLE_850',
          standard: 'SOFA_SINGLE_850',
          generous: 'SOFA_SINGLE_850',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 2. Dining & Island / 就餐与岛台簇 (6)
  // =========================================================================
  dining_rect_table_4p: {
    cluster_id: 'dining_rect_table_4p',
    label_zh: '四人标准餐桌椅簇',
    category: 'dining',
    anchor_mode: 'freestanding_coupled',
    focal_axis_kind: 'dining_table',
    primary_clearance_curve_id: 'dining_chair_pullout',
    min_wall_length_mm: 1500,
    min_clear_depth_mm: 2400,
    members: [
      {
        member_id: 'dining_table',
        semantic_role: 'dining_table',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DINING_TABLE_2P',
          standard: 'DINING_TABLE_4P',
          generous: 'DINING_TABLE_6P',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'dining_chair_pullout',
      },
    ],
    morph_variants: [
      {
        variant_id: 'dining_to_banquette_4p',
        label_zh: '常规四人餐桌改靠墙卡座省去背侧拉椅净距',
        member_replacements: {
          dining_table: {
            compact: 'DINING_BANQUETTE_4P',
            standard: 'DINING_BANQUETTE_4P',
            generous: 'DINING_BANQUETTE_6P',
          },
        },
        clearance_saved_mm: 750,
        switches_to_wall_backed: true,
      },
    ],
  },

  dining_rect_table_6p: {
    cluster_id: 'dining_rect_table_6p',
    label_zh: '六人宽敞餐桌椅簇',
    category: 'dining',
    anchor_mode: 'freestanding_coupled',
    focal_axis_kind: 'dining_table',
    primary_clearance_curve_id: 'dining_chair_pullout',
    min_wall_length_mm: 1800,
    min_clear_depth_mm: 2600,
    members: [
      {
        member_id: 'dining_table',
        semantic_role: 'dining_table',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DINING_TABLE_4P',
          standard: 'DINING_TABLE_6P',
          generous: 'DINING_TABLE_6P',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'dining_chair_pullout',
      },
    ],
    morph_variants: [
      {
        variant_id: 'dining_to_banquette_6p',
        label_zh: '常规六人餐桌改靠墙卡座释放过道净宽',
        member_replacements: {
          dining_table: {
            compact: 'DINING_BANQUETTE_4P',
            standard: 'DINING_BANQUETTE_6P',
            generous: 'DINING_BANQUETTE_6P',
          },
        },
        clearance_saved_mm: 750,
        switches_to_wall_backed: true,
      },
    ],
  },

  dining_banquette_wall_set: {
    cluster_id: 'dining_banquette_wall_set',
    label_zh: '靠墙卡座餐桌簇',
    category: 'dining',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'dining_table',
    primary_clearance_curve_id: 'dining_chair_pullout',
    min_wall_length_mm: 1300,
    min_clear_depth_mm: 1750,
    members: [
      {
        member_id: 'banquette',
        semantic_role: 'dining_banquette',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DINING_BANQUETTE_4P',
          standard: 'DINING_BANQUETTE_4P',
          generous: 'DINING_BANQUETTE_6P',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'dining_chair_pullout',
      },
    ],
    morph_variants: [],
  },

  dining_round_table_set: {
    cluster_id: 'dining_round_table_set',
    label_zh: '方正餐厅圆桌簇',
    category: 'dining',
    anchor_mode: 'freestanding_coupled',
    focal_axis_kind: 'dining_table',
    primary_clearance_curve_id: 'dining_chair_pullout',
    min_wall_length_mm: 2400,
    min_clear_depth_mm: 2400,
    members: [
      {
        member_id: 'round_table',
        semantic_role: 'dining_table_round',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DINING_TABLE_4P',
          standard: 'DINING_TABLE_ROUND_1350',
          generous: 'DINING_TABLE_ROUND_1350',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'dining_chair_pullout',
      },
    ],
    morph_variants: [
      {
        variant_id: 'round_to_banquette',
        label_zh: '圆桌改靠墙卡座以避让狭窄过道',
        member_replacements: {
          round_table: {
            compact: 'DINING_BANQUETTE_4P',
            standard: 'DINING_BANQUETTE_4P',
            generous: 'DINING_BANQUETTE_6P',
          },
        },
        clearance_saved_mm: 750,
        switches_to_wall_backed: true,
      },
    ],
  },

  dining_island_bar: {
    cluster_id: 'dining_island_bar',
    label_zh: '西厨中岛吧台簇',
    category: 'dining',
    anchor_mode: 'freestanding_coupled',
    focal_axis_kind: 'dining_table',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 1600,
    min_clear_depth_mm: 2200,
    members: [
      {
        member_id: 'island',
        semantic_role: 'kitchen_island',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'ISLAND_1400',
          standard: 'ISLAND_1800',
          generous: 'ISLAND_2200',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'island_sink_drain',
      },
    ],
    morph_variants: [],
  },

  dining_sideboard_wall: {
    cluster_id: 'dining_sideboard_wall',
    label_zh: '餐边高柜水吧簇',
    category: 'dining',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'primary_ldk_walkway',
    min_wall_length_mm: 1200,
    min_clear_depth_mm: 1100,
    members: [
      {
        member_id: 'sideboard',
        semantic_role: 'dining_sideboard',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'SIDEBOARD_1200',
          standard: 'SIDEBOARD_1800',
          generous: 'SIDEBOARD_2400',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'primary_ldk_walkway',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 3. Sleep & Tatami / 睡眠与榻榻米簇 (6)
  // =========================================================================
  sleep_master_double_bed: {
    cluster_id: 'sleep_master_double_bed',
    label_zh: '主卧双人床与双床头柜簇',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'bed_accessible_side',
    min_wall_length_mm: 2400,
    min_clear_depth_mm: 2500,
    members: [
      {
        member_id: 'bed',
        semantic_role: 'master_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'BED_1500x2000',
          standard: 'BED_1800x2000',
          generous: 'BED_2000x2200',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_foot_passage',
      },
      {
        member_id: 'nightstand_left',
        semantic_role: 'nightstand_left',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_500',
          generous: 'NIGHTSTAND_600',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_left',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'left',
      },
      {
        member_id: 'nightstand_right',
        semantic_role: 'nightstand_right',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_500',
          generous: 'NIGHTSTAND_600',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'right',
      },
    ],
    morph_variants: [],
  },

  sleep_secondary_double_bed: {
    cluster_id: 'sleep_secondary_double_bed',
    label_zh: '次卧双人床与床头柜簇',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'bed_accessible_side',
    min_wall_length_mm: 2000,
    min_clear_depth_mm: 2450,
    members: [
      {
        member_id: 'bed',
        semantic_role: 'secondary_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'BED_1500x2000',
          standard: 'BED_1500x2000',
          generous: 'BED_1800x2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_foot_passage',
      },
      {
        member_id: 'nightstand_left',
        semantic_role: 'nightstand_left',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_400',
          generous: 'NIGHTSTAND_500',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_left',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'left',
      },
      {
        member_id: 'nightstand_right',
        semantic_role: 'nightstand_right',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_400',
          generous: 'NIGHTSTAND_500',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'right',
      },
    ],
    morph_variants: [],
  },

  sleep_wall_hug_double_bed: {
    cluster_id: 'sleep_wall_hug_double_bed',
    label_zh: '紧凑单侧贴墙双人床簇',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'bed_accessible_side',
    min_wall_length_mm: 1950,
    min_clear_depth_mm: 2420,
    members: [
      {
        member_id: 'bed',
        semantic_role: 'compact_double_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'BED_1500x2000',
          standard: 'BED_1500x2000',
          generous: 'BED_1800x2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_foot_passage',
      },
      {
        member_id: 'nightstand_single',
        semantic_role: 'nightstand_single',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_500',
          generous: 'NIGHTSTAND_500',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'right',
      },
    ],
    morph_variants: [],
  },

  sleep_single_bed_youth: {
    cluster_id: 'sleep_single_bed_youth',
    label_zh: '单人床与床头柜簇（儿童/长辈房）',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'bed_accessible_side',
    min_wall_length_mm: 1650,
    min_clear_depth_mm: 2420,
    members: [
      {
        member_id: 'bed',
        semantic_role: 'single_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'BED_1200x2000',
          standard: 'BED_1200x2000',
          generous: 'BED_1500x2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_foot_passage',
      },
      {
        member_id: 'nightstand_single',
        semantic_role: 'nightstand_single',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'NIGHTSTAND_400',
          standard: 'NIGHTSTAND_400',
          generous: 'NIGHTSTAND_500',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 40,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
        droppable_on_wall_side: 'right',
      },
    ],
    morph_variants: [],
  },

  sleep_tatami_study_combo: {
    cluster_id: 'sleep_tatami_study_combo',
    label_zh: '定制榻榻米书桌一体化簇',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'desk_chair_pullout',
    min_wall_length_mm: 2600,
    min_clear_depth_mm: 2050,
    members: [
      {
        member_id: 'tatami_bed',
        semantic_role: 'tatami_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'TATAMI_BED_1500x2000',
          standard: 'TATAMI_BED_1500x2000',
          generous: 'TATAMI_BED_1800x2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
      },
      {
        member_id: 'attached_desk',
        semantic_role: 'tatami_desk',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'DESK_1100',
          standard: 'DESK_1100',
          generous: 'DESK_1400',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'desk_chair_pullout',
      },
    ],
    morph_variants: [],
  },

  sleep_tatami_standalone: {
    cluster_id: 'sleep_tatami_standalone',
    label_zh: '极简定制榻榻米地台簇',
    category: 'sleep',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'bed_headboard',
    primary_clearance_curve_id: 'bed_accessible_side',
    min_wall_length_mm: 1550,
    min_clear_depth_mm: 2050,
    members: [
      {
        member_id: 'tatami_bed',
        semantic_role: 'tatami_bed',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'TATAMI_BED_1500x2000',
          standard: 'TATAMI_BED_1500x2000',
          generous: 'TATAMI_BED_1800x2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'bed_accessible_side',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 4. Storage & Wardrobe / 衣柜与储物簇 (5)
  // =========================================================================
  storage_wardrobe_main: {
    cluster_id: 'storage_wardrobe_main',
    label_zh: '主卧通顶衣柜簇',
    category: 'storage',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'wardrobe_swing_front',
    min_wall_length_mm: 1200,
    min_clear_depth_mm: 1120,
    members: [
      {
        member_id: 'wardrobe',
        semantic_role: 'primary_wardrobe',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'WARDROBE_1200',
          standard: 'WARDROBE_1800',
          generous: 'WARDROBE_2400',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_swing_front',
      },
    ],
    morph_variants: [
      {
        variant_id: 'wardrobe_to_sliding',
        label_zh: '平开门衣柜切换推拉门衣柜，前方净距由 550mm 降至 420mm',
        member_replacements: {
          wardrobe: {
            compact: 'WARDROBE_SLIDING_1200',
            standard: 'WARDROBE_SLIDING_1800',
            generous: 'WARDROBE_SLIDING_2400',
          },
        },
        clearance_saved_mm: 130,
      },
    ],
  },

  storage_wardrobe_compact: {
    cluster_id: 'storage_wardrobe_compact',
    label_zh: '次卧紧凑衣柜簇',
    category: 'storage',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'wardrobe_swing_front',
    min_wall_length_mm: 1200,
    min_clear_depth_mm: 1050,
    members: [
      {
        member_id: 'wardrobe',
        semantic_role: 'secondary_wardrobe',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'WARDROBE_1200',
          standard: 'WARDROBE_1200',
          generous: 'WARDROBE_1800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_swing_front',
      },
    ],
    morph_variants: [
      {
        variant_id: 'wardrobe_compact_to_sliding',
        label_zh: '次卧平开门衣柜切换推拉门衣柜释放通道',
        member_replacements: {
          wardrobe: {
            compact: 'WARDROBE_SLIDING_1200',
            standard: 'WARDROBE_SLIDING_1200',
            generous: 'WARDROBE_SLIDING_1800',
          },
        },
        clearance_saved_mm: 130,
      },
    ],
  },

  storage_wardrobe_sliding_native: {
    cluster_id: 'storage_wardrobe_sliding_native',
    label_zh: '原生推拉门通顶衣柜簇',
    category: 'storage',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'wardrobe_sliding_front',
    min_wall_length_mm: 1200,
    min_clear_depth_mm: 1040,
    members: [
      {
        member_id: 'wardrobe_sliding',
        semantic_role: 'sliding_wardrobe',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'WARDROBE_SLIDING_1200',
          standard: 'WARDROBE_SLIDING_1800',
          generous: 'WARDROBE_SLIDING_2400',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_sliding_front',
      },
    ],
    morph_variants: [],
  },

  storage_entry_shoe_cabinet: {
    cluster_id: 'storage_entry_shoe_cabinet',
    label_zh: '入户玄关通顶鞋柜簇',
    category: 'storage',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'entry_foyer_walkway',
    min_wall_length_mm: 1000,
    min_clear_depth_mm: 1150,
    members: [
      {
        member_id: 'shoe_cabinet',
        semantic_role: 'entry_shoe_cabinet',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SHOE_CABINET_1000',
          standard: 'SHOE_CABINET_1600',
          generous: 'SHOE_CABINET_2200',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'entry_foyer_walkway',
      },
    ],
    morph_variants: [],
  },

  storage_balcony_cabinet: {
    cluster_id: 'storage_balcony_cabinet',
    label_zh: '阳台/家政杂物收纳高柜簇',
    category: 'storage',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'wardrobe_swing_front',
    min_wall_length_mm: 1000,
    min_clear_depth_mm: 1000,
    members: [
      {
        member_id: 'utility_cabinet',
        semantic_role: 'utility_storage_cabinet',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'SHOE_CABINET_1000',
          standard: 'SIDEBOARD_1200',
          generous: 'WARDROBE_1200',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_swing_front',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 5. Kitchen / 厨房洗切炒与高柜簇 (6)
  // =========================================================================
  kitchen_single_line_core: {
    cluster_id: 'kitchen_single_line_core',
    label_zh: '一字型洗切炒一体化核心橱柜簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'kitchen_work_line',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 2400,
    min_clear_depth_mm: 1350,
    members: [
      {
        member_id: 'counter_main',
        semantic_role: 'kitchen_sink_stove_line',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_2400',
          standard: 'KITCHEN_COUNTER_2400',
          generous: 'KITCHEN_COUNTER_2400',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'kitchen_stove_flue',
      },
    ],
    morph_variants: [],
  },

  kitchen_modular_wash_prep_cook: {
    cluster_id: 'kitchen_modular_wash_prep_cook',
    label_zh: '模块化洗-切-炒三段橱柜簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'kitchen_work_line',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 2600,
    min_clear_depth_mm: 1350,
    members: [
      {
        member_id: 'prep',
        semantic_role: 'kitchen_prep_counter',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_PREP_800',
          standard: 'KITCHEN_COUNTER_PREP_800',
          generous: 'KITCHEN_COUNTER_PREP_800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
      },
      {
        member_id: 'sink',
        semantic_role: 'kitchen_sink_counter',
        is_anchor: false,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_SINK_900',
          standard: 'KITCHEN_COUNTER_SINK_900',
          generous: 'KITCHEN_COUNTER_SINK_900',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_left',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'kitchen_sink_drain',
      },
      {
        member_id: 'stove',
        semantic_role: 'kitchen_stove_counter',
        is_anchor: false,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_STOVE_900',
          standard: 'KITCHEN_COUNTER_STOVE_900',
          generous: 'KITCHEN_COUNTER_STOVE_900',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'kitchen_stove_flue',
      },
    ],
    morph_variants: [],
  },

  kitchen_sink_prep_segment: {
    cluster_id: 'kitchen_sink_prep_segment',
    label_zh: '厨房独立洗切水槽段簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'kitchen_work_line',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 1700,
    min_clear_depth_mm: 1350,
    members: [
      {
        member_id: 'sink',
        semantic_role: 'kitchen_sink_counter',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_SINK_900',
          standard: 'KITCHEN_COUNTER_SINK_900',
          generous: 'KITCHEN_COUNTER_SINK_900',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'kitchen_sink_drain',
      },
      {
        member_id: 'prep',
        semantic_role: 'kitchen_prep_counter',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'KITCHEN_COUNTER_PREP_800',
          standard: 'KITCHEN_COUNTER_PREP_800',
          generous: 'KITCHEN_COUNTER_PREP_800',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
      },
    ],
    morph_variants: [],
  },

  kitchen_stove_cook_segment: {
    cluster_id: 'kitchen_stove_cook_segment',
    label_zh: '厨房独立燃气灶烹饪段簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'kitchen_work_line',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 900,
    min_clear_depth_mm: 1350,
    members: [
      {
        member_id: 'stove',
        semantic_role: 'kitchen_stove_counter',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'KITCHEN_COUNTER_STOVE_900',
          standard: 'KITCHEN_COUNTER_1600',
          generous: 'KITCHEN_COUNTER_1600',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'kitchen_stove_flue',
      },
    ],
    morph_variants: [],
  },

  kitchen_fridge_station: {
    cluster_id: 'kitchen_fridge_station',
    label_zh: '厨房冰箱冷链位簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'fridge_door_front',
    min_wall_length_mm: 680,
    min_clear_depth_mm: 1300,
    members: [
      {
        member_id: 'fridge',
        semantic_role: 'refrigerator',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'FRIDGE_650',
          standard: 'FRIDGE_900',
          generous: 'FRIDGE_900',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'fridge_door_front',
      },
    ],
    morph_variants: [],
  },

  kitchen_appliance_tower: {
    cluster_id: 'kitchen_appliance_tower',
    label_zh: '嵌入式蒸烤箱高柜簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 600,
    min_clear_depth_mm: 1350,
    members: [
      {
        member_id: 'appliance_tower',
        semantic_role: 'oven_steamer_tower',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'APPLIANCE_TOWER_600',
          standard: 'APPLIANCE_TOWER_600',
          generous: 'APPLIANCE_TOWER_600',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
      },
    ],
    morph_variants: [],
  },

  kitchen_dishwasher_module: {
    cluster_id: 'kitchen_dishwasher_module',
    label_zh: '嵌入式洗碗机位簇',
    category: 'kitchen',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'kitchen_aisle',
    min_wall_length_mm: 600,
    min_clear_depth_mm: 1300,
    members: [
      {
        member_id: 'dishwasher',
        semantic_role: 'dishwasher',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'DISHWASHER_600',
          standard: 'DISHWASHER_600',
          generous: 'DISHWASHER_600',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'kitchen_aisle',
        mep_rule_id: 'dishwasher_drain',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 6. Bath & Laundry / 卫浴与洗烘簇 (6)
  // =========================================================================
  bath_toilet_zone: {
    cluster_id: 'bath_toilet_zone',
    label_zh: '如厕坐便器簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'toilet_front',
    min_wall_length_mm: 750,
    min_clear_depth_mm: 1100,
    members: [
      {
        member_id: 'toilet',
        semantic_role: 'toilet',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'TOILET_WALLHUNG',
          standard: 'TOILET_STD',
          generous: 'TOILET_STD',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'toilet_front',
        mep_rule_id: 'toilet_sewage_gravity',
      },
    ],
    morph_variants: [
      {
        variant_id: 'toilet_to_wallhung',
        label_zh: '落地马桶换壁挂马桶压缩 60mm 进深',
        member_replacements: {
          toilet: {
            compact: 'TOILET_WALLHUNG',
            standard: 'TOILET_WALLHUNG',
            generous: 'TOILET_WALLHUNG',
          },
        },
        clearance_saved_mm: 60,
      },
    ],
  },

  bath_vanity_single: {
    cluster_id: 'bath_vanity_single',
    label_zh: '单台盆浴室柜洗漱簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'vanity_front',
    min_wall_length_mm: 800,
    min_clear_depth_mm: 1000,
    members: [
      {
        member_id: 'vanity',
        semantic_role: 'bath_vanity',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'VANITY_800',
          standard: 'VANITY_1000',
          generous: 'VANITY_1000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'vanity_front',
        mep_rule_id: 'vanity_drain',
      },
    ],
    morph_variants: [],
  },

  bath_vanity_double: {
    cluster_id: 'bath_vanity_double',
    label_zh: '主卫双台盆浴室柜簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'vanity_front',
    min_wall_length_mm: 1500,
    min_clear_depth_mm: 1080,
    members: [
      {
        member_id: 'vanity_double',
        semantic_role: 'bath_vanity_double',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'VANITY_1000',
          standard: 'VANITY_DOUBLE_1500',
          generous: 'VANITY_DOUBLE_1500',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'vanity_front',
        mep_rule_id: 'vanity_drain',
      },
    ],
    morph_variants: [],
  },

  bath_shower_enclosure: {
    cluster_id: 'bath_shower_enclosure',
    label_zh: '独立淋浴房簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'shower_entry_front',
    min_wall_length_mm: 850,
    min_clear_depth_mm: 1300,
    members: [
      {
        member_id: 'shower',
        semantic_role: 'shower_enclosure',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'SHOWER_850x850',
          standard: 'SHOWER_900x900',
          generous: 'SHOWER_1200x900',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'shower_entry_front',
        mep_rule_id: 'shower_drain',
      },
    ],
    morph_variants: [],
  },

  bath_dry_vanity_external: {
    cluster_id: 'bath_dry_vanity_external',
    label_zh: '外置干区独立洗手台簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'vanity_front',
    min_wall_length_mm: 800,
    min_clear_depth_mm: 1000,
    members: [
      {
        member_id: 'external_vanity',
        semantic_role: 'external_dry_vanity',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'VANITY_800',
          standard: 'VANITY_1000',
          generous: 'VANITY_DOUBLE_1500',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'vanity_front',
        mep_rule_id: 'vanity_drain',
      },
    ],
    morph_variants: [],
  },

  laundry_washer_tower: {
    cluster_id: 'laundry_washer_tower',
    label_zh: '洗烘套装/洗衣机家政簇',
    category: 'bath',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'washer_door_front',
    min_wall_length_mm: 650,
    min_clear_depth_mm: 1250,
    members: [
      {
        member_id: 'washer',
        semantic_role: 'washer_dryer',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'WASHER_600',
          standard: 'WASHER_DRYER_600',
          generous: 'WASHER_DRYER_600',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'washer_door_front',
        mep_rule_id: 'washer_drain',
      },
    ],
    morph_variants: [],
  },

  // =========================================================================
  // 7. Study & Entry / 书房与玄关辅助簇 (4)
  // =========================================================================
  study_desk_workstation: {
    cluster_id: 'study_desk_workstation',
    label_zh: '独立书桌椅办公学习簇',
    category: 'study_entry',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'study_desk',
    primary_clearance_curve_id: 'desk_chair_pullout',
    min_wall_length_mm: 1100,
    min_clear_depth_mm: 1550,
    members: [
      {
        member_id: 'desk',
        semantic_role: 'study_desk',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DESK_1100',
          standard: 'DESK_1400',
          generous: 'DESK_1800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'desk_chair_pullout',
      },
    ],
    morph_variants: [],
  },

  study_bookshelf_wall: {
    cluster_id: 'study_bookshelf_wall',
    label_zh: '通顶书柜展示墙簇',
    category: 'study_entry',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'wardrobe_swing_front',
    min_wall_length_mm: 1200,
    min_clear_depth_mm: 950,
    members: [
      {
        member_id: 'bookshelf',
        semantic_role: 'bookshelf',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'BOOKSHELF_1200',
          standard: 'BOOKSHELF_2000',
          generous: 'BOOKSHELF_2000',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_swing_front',
      },
    ],
    morph_variants: [],
  },

  study_desk_bookshelf_inline: {
    cluster_id: 'study_desk_bookshelf_inline',
    label_zh: '书桌并排书柜一体学习簇',
    category: 'study_entry',
    anchor_mode: 'flush_wall',
    focal_axis_kind: 'study_desk',
    primary_clearance_curve_id: 'desk_chair_pullout',
    min_wall_length_mm: 2300,
    min_clear_depth_mm: 1550,
    members: [
      {
        member_id: 'desk',
        semantic_role: 'study_desk',
        is_anchor: true,
        requirement_level: 'must_have',
        tiers: {
          compact: 'DESK_1100',
          standard: 'DESK_1400',
          generous: 'DESK_1800',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
        clearance_curve_id: 'desk_chair_pullout',
      },
      {
        member_id: 'bookshelf',
        semantic_role: 'bookshelf',
        is_anchor: false,
        requirement_level: 'optional',
        tiers: {
          compact: 'BOOKSHELF_1200',
          standard: 'BOOKSHELF_1200',
          generous: 'BOOKSHELF_2000',
        },
        coupling: 'rigid',
        offset_mode: 'flush_back_right',
        gap_mm: 50,
        relative_rotation_deg: 0,
        clearance_curve_id: 'wardrobe_swing_front',
      },
    ],
    morph_variants: [],
  },

  hvac_wall_ac_unit: {
    cluster_id: 'hvac_wall_ac_unit',
    label_zh: '壁挂空调内机簇',
    category: 'study_entry',
    anchor_mode: 'flush_wall',
    primary_clearance_curve_id: 'primary_ldk_walkway',
    min_wall_length_mm: 1000,
    min_clear_depth_mm: 500,
    members: [
      {
        member_id: 'wall_ac',
        semantic_role: 'wall_ac',
        is_anchor: true,
        requirement_level: 'optional',
        tiers: {
          compact: 'AC_UNIT_900',
          standard: 'AC_UNIT_900',
          generous: 'AC_UNIT_900',
        },
        coupling: 'anchor',
        offset_mode: 'anchor_origin',
        gap_mm: 0,
        relative_rotation_deg: 0,
      },
    ],
    morph_variants: [],
  },
};

export const CLUSTER_TEMPLATE_LIST: ClusterTemplate[] = Object.values(CLUSTER_TEMPLATES);

export function getClusterTemplate(clusterId: string): ClusterTemplate | undefined {
  return CLUSTER_TEMPLATES[clusterId];
}

/**
 * Resolves the Track B morphological replacement block for a given block_name
 * (e.g. WARDROBE_1800 -> WARDROBE_SLIDING_1800, DINING_TABLE_4P -> DINING_BANQUETTE_4P).
 * Returns null if no Track B replacement exists.
 */
export function resolveTrackBMorphBlock(blockName: string): {
  target_block_name: string;
  cluster_id: string;
  variant_id: string;
  clearance_saved_mm: number;
} | null {
  for (const tpl of CLUSTER_TEMPLATE_LIST) {
    for (const variant of tpl.morph_variants) {
      for (const member of tpl.members) {
        const replacements = variant.member_replacements[member.member_id];
        if (!replacements) continue;
        for (const tier of ['compact', 'standard', 'generous'] as const) {
          if (member.tiers[tier] === blockName && replacements[tier] !== blockName) {
            return {
              target_block_name: replacements[tier],
              cluster_id: tpl.cluster_id,
              variant_id: variant.variant_id,
              clearance_saved_mm: variant.clearance_saved_mm,
            };
          }
        }
      }
    }
  }
  return null;
}

/**
 * Expands a parametric cluster template into anchor-relative local coordinates.
 * Local -Y is the shared rear wall plane; local +Y faces into the room.
 */
export function expandClusterToLocalPlacements(
  template: ClusterTemplate,
  tier: CatalogSizeTier,
  options: ExpandClusterOptions = {}
): ExpandedClusterMemberLocal[] {
  const anchorTemplate =
    template.members.find((m) => m.is_anchor) ?? template.members[0];
  if (!anchorTemplate) return [];

  let activeVariant: ClusterMorphVariant | undefined;
  if (options.applyMorphVariantId === 'first') {
    activeVariant = template.morph_variants[0];
  } else if (options.applyMorphVariantId) {
    activeVariant = template.morph_variants.find(
      (v) => v.variant_id === options.applyMorphVariantId
    );
  }

  const resolveBlock = (member: ClusterMemberTemplate): { blockName: string; morphedFrom?: string } => {
    const baseName = member.tiers[tier];
    const morphed = activeVariant?.member_replacements[member.member_id]?.[tier];
    if (morphed && morphed !== baseName) {
      return { blockName: morphed, morphedFrom: baseName };
    }
    return { blockName: baseName };
  };

  const anchorResolved = resolveBlock(anchorTemplate);
  const anchorDef = CAD_BLOCK_LIBRARY[anchorResolved.blockName];
  if (!anchorDef) {
    throw new Error(
      `Cluster "${template.cluster_id}" references unknown anchor block "${anchorResolved.blockName}"`
    );
  }
  const anchorW = anchorDef.defaultWidth;
  const anchorD = anchorDef.defaultDepth;

  const placements: ExpandedClusterMemberLocal[] = [];
  const preservedMemberIds = new Set(options.preserveMemberIds ?? []);

  for (const member of template.members) {
    const isPreserved = preservedMemberIds.has(member.member_id);
    if (!member.is_anchor && member.requirement_level === 'optional' && !isPreserved) {
      if (options.dropOptionalMembers) continue;
      if (options.wallHugSide && member.droppable_on_wall_side === options.wallHugSide) {
        continue;
      }
    }

    const resolved = resolveBlock(member);
    const def = CAD_BLOCK_LIBRARY[resolved.blockName];
    if (!def) {
      throw new Error(
        `Cluster "${template.cluster_id}" member "${member.member_id}" references unknown block "${resolved.blockName}"`
      );
    }

    const w = def.defaultWidth;
    const d = def.defaultDepth;

    let lx = 0;
    let ly = 0;

    switch (member.offset_mode) {
      case 'anchor_origin':
        lx = 0;
        ly = 0;
        break;
      case 'flush_back_left':
        // Align member's local -Y rear face flush with anchor's local -Y rear face
        lx = -(anchorW / 2 + member.gap_mm + w / 2);
        ly = -anchorD / 2 + d / 2;
        break;
      case 'flush_back_right':
        lx = anchorW / 2 + member.gap_mm + w / 2;
        ly = -anchorD / 2 + d / 2;
        break;
      case 'edge_gap_front':
        // Place directly in front (+Y) of anchor's front face
        lx = 0;
        ly = anchorD / 2 + member.gap_mm + d / 2;
        break;
      case 'edge_gap_left':
        lx = -(anchorW / 2 + member.gap_mm + w / 2);
        ly = 0;
        break;
      case 'edge_gap_right':
        lx = anchorW / 2 + member.gap_mm + w / 2;
        ly = 0;
        break;
      case 'center_offset':
        lx = member.gap_mm;
        ly = member.offset_y_mm ?? 0;
        break;
    }

    placements.push({
      cluster_id: template.cluster_id,
      member_id: member.member_id,
      semantic_role: member.semantic_role,
      block_name: resolved.blockName,
      size_tier: tier,
      requirement_level: member.requirement_level,
      coupling: member.coupling,
      local_x: lx,
      local_y: ly,
      relative_rotation_deg: member.relative_rotation_deg,
      width: w,
      depth: d,
      morphed_from: resolved.morphedFrom,
      clearance_curve_id: member.clearance_curve_id,
      mep_rule_id: member.mep_rule_id,
    });
  }

  return placements;
}

function snapTo10(v: number): number {
  return Math.round(v / 10) * 10;
}

function normalizeDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

/**
 * Expands a parametric cluster template directly into world-space placements
 * using the exact same rotation convention as `furnLocalToWorld` and `topologyCompiler.ts`.
 */
export function expandClusterToWorldPlacements(
  template: ClusterTemplate,
  tier: CatalogSizeTier,
  anchorWorldCenter: Point2D,
  anchorRotationDeg: number,
  options: ExpandClusterOptions = {}
): ExpandedClusterMemberWorld[] {
  const locals = expandClusterToLocalPlacements(template, tier, options);
  const rad = ((anchorRotationDeg % 360) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const doSnap = options.snap10mm ?? true;

  return locals.map((item) => {
    const rawX = anchorWorldCenter[0] + item.local_x * cos - item.local_y * sin;
    const rawY = anchorWorldCenter[1] + item.local_x * sin + item.local_y * cos;
    return {
      ...item,
      insert_point: [
        doSnap ? snapTo10(rawX) : rawX,
        doSnap ? snapTo10(rawY) : rawY,
      ],
      rotation_deg: normalizeDeg(anchorRotationDeg + item.relative_rotation_deg),
    };
  });
}
