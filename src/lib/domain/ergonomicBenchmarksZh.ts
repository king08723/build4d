/**
 * Chinese Residential Domain Ergonomic Benchmarks & Elastic Clearance Curves
 *
 * Implements the frozen 3-point elastic clearance contract defined in
 * `docs/neuro-symbolic-v2/RFC-V2-ARCHITECTURE.md` (Section 3.2.B & 3.5).
 *
 * Pure TypeScript (zero Node.js dependencies) so both browser and server solvers
 * evaluate identical physical thresholds.
 */

export interface ElasticClearanceCurve {
  id: string;
  label_zh: string;
  /** Tier 0 physical safety hard floor (mm). Values below this count as hard conflicts. */
  hard_min_mm: number;
  /** Tier 1 practical compromise floor (mm). [compromise_min, comfort_target) uses mild linear penalty. */
  compromise_min_mm: number;
  /** Comfort baseline (mm). >= comfort_target yields zero penalty. */
  comfort_target_mm: number;
  /** Penalty weight at the boundary between compromise band and tight warning band. */
  weight_compromise: number;
  /** Quadratic penalty weight inside the tight warning band [hard_min, compromise_min). */
  weight_tight: number;
}

export type ClearanceCurveId =
  | 'kitchen_aisle'
  | 'bed_accessible_side'
  | 'bed_foot_passage'
  | 'wardrobe_swing_front'
  | 'wardrobe_sliding_front'
  | 'dining_chair_pullout'
  | 'toilet_front'
  | 'toilet_side_center'
  | 'vanity_front'
  | 'shower_entry_front'
  | 'primary_ldk_walkway'
  | 'sofa_to_coffee_table'
  | 'desk_chair_pullout'
  | 'fridge_door_front'
  | 'washer_door_front'
  | 'entry_foyer_walkway';

export const CHINESE_RESIDENTIAL_CLEARANCE_CURVES: Record<ClearanceCurveId, ElasticClearanceCurve> = {
  kitchen_aisle: {
    id: 'kitchen_aisle',
    label_zh: '厨房操作过道净宽',
    hard_min_mm: 700,
    compromise_min_mm: 800,
    comfort_target_mm: 950,
    weight_compromise: 12,
    weight_tight: 48,
  },
  bed_accessible_side: {
    id: 'bed_accessible_side',
    label_zh: '床侧上下床通道净宽',
    hard_min_mm: 420,
    compromise_min_mm: 480,
    comfort_target_mm: 550,
    weight_compromise: 10,
    weight_tight: 40,
  },
  bed_foot_passage: {
    id: 'bed_foot_passage',
    label_zh: '床尾通行净宽',
    hard_min_mm: 450,
    compromise_min_mm: 520,
    comfort_target_mm: 650,
    weight_compromise: 10,
    weight_tight: 42,
  },
  wardrobe_swing_front: {
    id: 'wardrobe_swing_front',
    label_zh: '平开门衣柜前方开门净距',
    hard_min_mm: 520,
    compromise_min_mm: 580,
    comfort_target_mm: 680,
    weight_compromise: 12,
    weight_tight: 46,
  },
  wardrobe_sliding_front: {
    id: 'wardrobe_sliding_front',
    label_zh: '推拉门衣柜前方取物净距',
    hard_min_mm: 420,
    compromise_min_mm: 460,
    comfort_target_mm: 550,
    weight_compromise: 10,
    weight_tight: 38,
  },
  dining_chair_pullout: {
    id: 'dining_chair_pullout',
    label_zh: '餐椅拉出与通行净距',
    hard_min_mm: 580,
    compromise_min_mm: 680,
    comfort_target_mm: 800,
    weight_compromise: 12,
    weight_tight: 45,
  },
  toilet_front: {
    id: 'toilet_front',
    label_zh: '坐便器前方腿部净距',
    hard_min_mm: 420,
    compromise_min_mm: 500,
    comfort_target_mm: 600,
    weight_compromise: 14,
    weight_tight: 52,
  },
  toilet_side_center: {
    id: 'toilet_side_center',
    label_zh: '坐便器中心至侧壁净距',
    hard_min_mm: 350,
    compromise_min_mm: 380,
    comfort_target_mm: 450,
    weight_compromise: 12,
    weight_tight: 48,
  },
  vanity_front: {
    id: 'vanity_front',
    label_zh: '浴室柜前方洗漱操作净距',
    hard_min_mm: 480,
    compromise_min_mm: 550,
    comfort_target_mm: 650,
    weight_compromise: 11,
    weight_tight: 44,
  },
  shower_entry_front: {
    id: 'shower_entry_front',
    label_zh: '淋浴房出入口净距',
    hard_min_mm: 450,
    compromise_min_mm: 520,
    comfort_target_mm: 600,
    weight_compromise: 11,
    weight_tight: 44,
  },
  primary_ldk_walkway: {
    id: 'primary_ldk_walkway',
    label_zh: '客餐厅主动线通道净宽',
    hard_min_mm: 700,
    compromise_min_mm: 820,
    comfort_target_mm: 1000,
    weight_compromise: 14,
    weight_tight: 55,
  },
  sofa_to_coffee_table: {
    id: 'sofa_to_coffee_table',
    label_zh: '沙发前沿至茶几净距',
    hard_min_mm: 320,
    compromise_min_mm: 380,
    comfort_target_mm: 450,
    weight_compromise: 8,
    weight_tight: 32,
  },
  desk_chair_pullout: {
    id: 'desk_chair_pullout',
    label_zh: '书桌椅后撤净距',
    hard_min_mm: 600,
    compromise_min_mm: 720,
    comfort_target_mm: 850,
    weight_compromise: 10,
    weight_tight: 38,
  },
  fridge_door_front: {
    id: 'fridge_door_front',
    label_zh: '冰箱前方开门取物净距',
    hard_min_mm: 620,
    compromise_min_mm: 700,
    comfort_target_mm: 800,
    weight_compromise: 12,
    weight_tight: 45,
  },
  washer_door_front: {
    id: 'washer_door_front',
    label_zh: '洗衣机/洗烘塔开门净距',
    hard_min_mm: 600,
    compromise_min_mm: 680,
    comfort_target_mm: 780,
    weight_compromise: 11,
    weight_tight: 42,
  },
  entry_foyer_walkway: {
    id: 'entry_foyer_walkway',
    label_zh: '入户玄关通行净宽',
    hard_min_mm: 800,
    compromise_min_mm: 950,
    comfort_target_mm: 1100,
    weight_compromise: 13,
    weight_tight: 50,
  },
};

export type ClearanceEvalZone =
  | 'hard_conflict'
  | 'tight_warning'
  | 'practical_compromise'
  | 'comfort';

export interface ElasticClearanceEvalResult {
  curve_id: string;
  actual_mm: number;
  zone: ClearanceEvalZone;
  tier0_violations: number;
  penalty: number;
  deficit_to_hard_mm: number;
  deficit_to_comfort_mm: number;
}

/**
 * Evaluates a measured finished-surface clearance distance (mm) against a
 * 3-point elastic clearance curve using the frozen RFC Section 3.5 formula.
 */
export function evaluateElasticClearancePenalty(
  actualMm: number,
  curve: ElasticClearanceCurve
): ElasticClearanceEvalResult {
  const d = Number.isFinite(actualMm) ? actualMm : 0;
  const hardMin = curve.hard_min_mm;
  const compMin = curve.compromise_min_mm;
  const comfort = curve.comfort_target_mm;

  if (d < hardMin) {
    const gap = hardMin - d;
    return {
      curve_id: curve.id,
      actual_mm: d,
      zone: 'hard_conflict',
      tier0_violations: 1,
      penalty: 100000 + 50 * gap * gap,
      deficit_to_hard_mm: gap,
      deficit_to_comfort_mm: Math.max(0, comfort - d),
    };
  }

  if (d < compMin) {
    const v = (compMin - d) / Math.max(1, compMin - hardMin);
    return {
      curve_id: curve.id,
      actual_mm: d,
      zone: 'tight_warning',
      tier0_violations: 0,
      penalty: curve.weight_compromise + curve.weight_tight * (v * v),
      deficit_to_hard_mm: 0,
      deficit_to_comfort_mm: Math.max(0, comfort - d),
    };
  }

  if (d < comfort) {
    const u = (comfort - d) / Math.max(1, comfort - compMin);
    return {
      curve_id: curve.id,
      actual_mm: d,
      zone: 'practical_compromise',
      tier0_violations: 0,
      penalty: curve.weight_compromise * u,
      deficit_to_hard_mm: 0,
      deficit_to_comfort_mm: comfort - d,
    };
  }

  return {
    curve_id: curve.id,
    actual_mm: d,
    zone: 'comfort',
    tier0_violations: 0,
    penalty: 0,
    deficit_to_hard_mm: 0,
    deficit_to_comfort_mm: 0,
  };
}

export function getClearanceCurve(id: ClearanceCurveId): ElasticClearanceCurve {
  return CHINESE_RESIDENTIAL_CLEARANCE_CURVES[id];
}

export interface MepMaxDistanceSpec {
  id: string;
  label_zh: string;
  mep_node_kind: 'sewage_stack' | 'flue' | 'water_or_drain';
  /** Recommended comfortable pipe run limit (mm) */
  comfort_max_mm: number;
  /** Hard engineering limit beyond which gravity slope / exhaust fails (mm) */
  hard_max_mm: number;
  /** Whether pipe routing is strictly forbidden from piercing load-bearing walls */
  forbid_cross_load_bearing: boolean;
}

export type MepDistanceRuleId =
  | 'toilet_sewage_gravity'
  | 'kitchen_stove_flue'
  | 'kitchen_sink_drain'
  | 'island_sink_drain'
  | 'dishwasher_drain'
  | 'vanity_drain'
  | 'shower_drain'
  | 'washer_drain';

/**
 * Maximum allowable Manhattan MEP routing distances for Chinese residential renovations.
 * Aligned with `CadBlockDefinition.utilityNeeds` and `topologyCompiler.ts` MEP summaries.
 */
export const CHINESE_RESIDENTIAL_MEP_MAX_DISTANCES_MM: Record<MepDistanceRuleId, MepMaxDistanceSpec> = {
  toilet_sewage_gravity: {
    id: 'toilet_sewage_gravity',
    label_zh: '坐便器至排污立管最大重力排水管距',
    mep_node_kind: 'sewage_stack',
    comfort_max_mm: 1200,
    hard_max_mm: 1800,
    forbid_cross_load_bearing: true,
  },
  kitchen_stove_flue: {
    id: 'kitchen_stove_flue',
    label_zh: '燃气灶具至厨房公共烟道最大烟管距离',
    mep_node_kind: 'flue',
    comfort_max_mm: 2200,
    hard_max_mm: 3000,
    forbid_cross_load_bearing: true,
  },
  kitchen_sink_drain: {
    id: 'kitchen_sink_drain',
    label_zh: '厨房水槽至给排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 3000,
    hard_max_mm: 4000,
    forbid_cross_load_bearing: false,
  },
  island_sink_drain: {
    id: 'island_sink_drain',
    label_zh: '中岛台水槽至给排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 3200,
    hard_max_mm: 4200,
    forbid_cross_load_bearing: false,
  },
  dishwasher_drain: {
    id: 'dishwasher_drain',
    label_zh: '嵌入式洗碗机至排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 2500,
    hard_max_mm: 3500,
    forbid_cross_load_bearing: false,
  },
  vanity_drain: {
    id: 'vanity_drain',
    label_zh: '浴室柜台盆至给排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 2600,
    hard_max_mm: 3500,
    forbid_cross_load_bearing: false,
  },
  shower_drain: {
    id: 'shower_drain',
    label_zh: '淋浴房地漏至排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 2600,
    hard_max_mm: 3500,
    forbid_cross_load_bearing: false,
  },
  washer_drain: {
    id: 'washer_drain',
    label_zh: '洗衣机/洗烘套装至地漏排水立管最大管距',
    mep_node_kind: 'water_or_drain',
    comfort_max_mm: 2600,
    hard_max_mm: 3500,
    forbid_cross_load_bearing: false,
  },
};
