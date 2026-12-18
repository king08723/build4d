/**
 * Build4D Spatial Planning V2 — Stage 1: Macro Renovation & Zoning Planner
 *
 * Implements:
 * 1. Dual-protocol Gemini Schema / OpenAI JSON Hint for `MacroRenovationIR`
 *    (zero millimeter coordinate output by LLM).
 * 2. Deterministic parametric anchor compiler `compileMacroIrToStructure`
 *    snapping all compiled wall & opening geometry to 10mm modules while
 *    enforcing hard redlines (load-bearing walls, exterior windows, fixed MEP shafts).
 * 3. `runMacroRenovationStage` orchestrator with injectable `VisionAdapter` for testing.
 */

import { Type, type Schema } from '@google/genai';
import {
  type BaseStructure,
  type BimDocument,
  type DemolishedWallSegment,
  type DesignProposal,
  type NewWall,
  type Opening,
  type Point2D,
  type RoomFunctionKind,
  type SwingDir,
  type Wall,
  wallLengthMm,
} from '../../shared/bimSchema';
import {
  type MacroRenovationIR,
  type ParametricWallPointAnchor,
  validateAndRepairMacroIr,
} from '../../shared/spatialIrSchema';
import {
  type CompiledFloorplanTopology,
  formatFloorplanTopologyForMacroPrompt,
} from '../../lib/topologyCompiler';
import { classifyRoomFunction, reconstructPostRenovationRooms } from '../../lib/roomTopology';
import { getActiveOpenings } from '../../lib/wallGeometry';
import type { ResolvedSlotRuntime, TaggedImageInput, VisionAdapter } from '../providers/types';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import { renderPlanningGridPng } from './planGridRenderer';

// ============================================================================
// Dual-Protocol Schemas & Prompt Templates (Zero Millimeter Coordinates)
// ============================================================================

const PARAMETRIC_ANCHOR_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    anchor_kind: {
      type: Type.STRING,
      enum: ['on_wall_ratio', 'align_wall_endpoint'],
    },
    wall_id: { type: Type.STRING },
    ratio: { type: Type.NUMBER, nullable: true },
    offset_mm: { type: Type.NUMBER, nullable: true },
    endpoint: {
      type: Type.STRING,
      enum: ['start', 'end'],
      nullable: true,
    },
    project_onto_wall_id: { type: Type.STRING, nullable: true },
  },
  propertyOrdering: [
    'anchor_kind',
    'wall_id',
    'ratio',
    'offset_mm',
    'endpoint',
    'project_onto_wall_id',
  ],
  required: ['anchor_kind', 'wall_id'],
};

export const MACRO_RENOVATION_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    strategy_summary_zh: { type: Type.STRING },
    demolish_actions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          wall_id: { type: Type.STRING },
          mode: { type: Type.STRING, enum: ['full', 'partial_span'] },
          start_ratio: { type: Type.NUMBER, nullable: true },
          end_ratio: { type: Type.NUMBER, nullable: true },
          reason_zh: { type: Type.STRING },
        },
        propertyOrdering: ['wall_id', 'mode', 'start_ratio', 'end_ratio', 'reason_zh'],
        required: ['wall_id', 'mode', 'reason_zh'],
      },
    },
    new_partitions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          temp_wall_id: { type: Type.STRING },
          start_anchor: PARAMETRIC_ANCHOR_GEMINI_SCHEMA,
          end_anchor: PARAMETRIC_ANCHOR_GEMINI_SCHEMA,
          thickness_mm: { type: Type.NUMBER },
          material: {
            type: Type.STRING,
            enum: ['light_brick', 'gypsum_board', 'glass_partition'],
          },
          purpose_zh: { type: Type.STRING },
        },
        propertyOrdering: [
          'temp_wall_id',
          'start_anchor',
          'end_anchor',
          'thickness_mm',
          'material',
          'purpose_zh',
        ],
        required: [
          'temp_wall_id',
          'start_anchor',
          'end_anchor',
          'thickness_mm',
          'material',
          'purpose_zh',
        ],
      },
    },
    opening_modifications: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          action: {
            type: Type.STRING,
            enum: ['add_door', 'convert_to_sliding', 'flip_swing', 'close_opening'],
          },
          target_wall_id: { type: Type.STRING },
          target_opening_id: { type: Type.STRING, nullable: true },
          anchor_mode: {
            type: Type.STRING,
            enum: ['center', 'offset_from_start', 'offset_from_end'],
            nullable: true,
          },
          offset_mm: { type: Type.NUMBER, nullable: true },
          door_type: {
            type: Type.STRING,
            enum: ['door', 'sliding_door', 'archway'],
            nullable: true,
          },
          width_mm: { type: Type.NUMBER, nullable: true },
          swing_dir: {
            type: Type.STRING,
            enum: ['left_in', 'right_in', 'left_out', 'right_out'],
            nullable: true,
          },
        },
        propertyOrdering: [
          'action',
          'target_wall_id',
          'target_opening_id',
          'anchor_mode',
          'offset_mm',
          'door_type',
          'width_mm',
          'swing_dir',
        ],
        required: ['action', 'target_wall_id'],
      },
    },
    room_function_overrides: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          base_room_id: { type: Type.STRING },
          target_function: {
            type: Type.STRING,
            enum: [
              'living',
              'dining',
              'ldk',
              'bedroom',
              'study',
              'kitchen',
              'bathroom',
              'balcony',
              'entry',
              'corridor',
              'storage',
            ],
          },
          target_label_zh: { type: Type.STRING },
        },
        propertyOrdering: ['base_room_id', 'target_function', 'target_label_zh'],
        required: ['base_room_id', 'target_function', 'target_label_zh'],
      },
    },
  },
  propertyOrdering: [
    'strategy_summary_zh',
    'demolish_actions',
    'new_partitions',
    'opening_modifications',
    'room_function_overrides',
  ],
  required: [
    'strategy_summary_zh',
    'demolish_actions',
    'new_partitions',
    'opening_modifications',
    'room_function_overrides',
  ],
};

export const MACRO_RENOVATION_OPENAI_JSON_HINT = `[OUTPUT JSON CONTRACT — Return ONLY a single valid JSON object matching MacroRenovationIR]
{
  "strategy_summary_zh": "面向业主的简体中文宏观结构拆改与功能分区策略说明",
  "demolish_actions": [
    { "wall_id": "W3", "mode": "full", "start_ratio": null, "end_ratio": null, "reason_zh": "打通客餐厅非承重隔墙增强采光" }
  ],
  "new_partitions": [
    {
      "temp_wall_id": "NW1",
      "start_anchor": { "anchor_kind": "on_wall_ratio", "wall_id": "W1", "ratio": 0.5, "offset_mm": 0, "endpoint": null, "project_onto_wall_id": null },
      "end_anchor": { "anchor_kind": "align_wall_endpoint", "wall_id": "W2", "ratio": null, "offset_mm": 0, "endpoint": "start", "project_onto_wall_id": "W4" },
      "thickness_mm": 120,
      "material": "light_brick",
      "purpose_zh": "新建干湿分离隔墙"
    }
  ],
  "opening_modifications": [
    { "action": "add_door", "target_wall_id": "NW1", "target_opening_id": null, "anchor_mode": "center", "offset_mm": null, "door_type": "door", "width_mm": 850, "swing_dir": "left_in" }
  ],
  "room_function_overrides": [
    { "base_room_id": "R3", "target_function": "study", "target_label_zh": "书房" }
  ]
}`;

export const MACRO_RENOVATION_SYSTEM_PROMPT = `You are a Principal Chinese Residential Architect specializing in structural renovation and spatial zoning.

Your job is Stage 1 (Macro Renovation & Zoning) ONLY: decide whether to demolish non-load-bearing walls, build light partitions via parametric wall anchors, adjust interior doors, or reassign room functions.

Strict Engineering Mandates:
1. ZERO Millimeter Coordinates: NEVER invent raw [x, y] coordinates. Reference walls exclusively by \`wall_id\` with parametric ratios (0..1) or endpoint alignment.
2. Structural & MEP Redlines:
   - NEVER demolish or cut doors into load-bearing walls (\`load_bearing_wall_ids\`).
   - NEVER demolish exterior window walls or modify exterior windows (\`window\` / \`bay_window\` / \`french_window\`).
   - NEVER run a new partition across an immovable MEP shaft/riser or existing window.
3. Pragmatic Restraint: If the original layout is already well-proportioned, return empty \`demolish_actions\` / \`new_partitions\` arrays rather than making unnecessary structural changes.
4. Output ONLY a single valid JSON object matching MacroRenovationIR.`;

export function buildMacroRenovationPrompt(params: {
  topology: CompiledFloorplanTopology;
  base: BaseStructure;
  clientBrief?: string;
  hasVisualGrid?: boolean;
}): string {
  const { topology, base, clientBrief, hasVisualGrid = false } = params;
  const macroSummary = formatFloorplanTopologyForMacroPrompt(topology);

  const wallDetails = base.walls
    .map((w) => {
      const len = Math.round(wallLengthMm(w.start, w.end));
      const role = w.is_load_bearing
        ? '承重(禁拆/禁开洞)'
        : w.demolishable
          ? '非承重(可拆)'
          : '不可拆';
      const openings = (base.openings || [])
        .filter((o) => o.wall_id === w.id)
        .map((o) => `${o.id}:${o.type}(宽${Math.round(o.width)}mm)`)
        .join(', ');
      const opText = openings ? ` | 洞口:[${openings}]` : '';
      return `- ${w.id}: 长${len}mm, 厚${Math.round(w.thickness)}mm, ${role}${opText}`;
    })
    .join('\n');

  const visualNote = hasVisualGrid
    ? '\n[视觉参考] 已附带 1000mm 语义标注底图（黑实线=承重墙，蓝虚线=可拆墙，青色=窗户，红弧=门扇，琥珀圆=管井）。\n'
    : '';

  return `### 任务目标（Stage 1：宏观结构拆改与功能分区）
根据以下拓扑摘要与业主需求，决策是否需要拆改非承重墙、新建轻质隔墙、调整室内门洞或调整房间功能。无需摆放家具（家具将在 Stage 2 按房间并发规划）。
${visualNote}
### 业主需求（Client Brief）
${clientBrief || '三口之家改善居住，注重客餐厅采光通透、充足储物空间、独立办公学习区以及合理的卫浴干湿分离。'}

### 户型拓扑摘要
${macroSummary}

### 墙体与既有洞口索引（用于参数化锚点）
${wallDetails}

### 输出要求
- 仅引用上方真实存在的 \`wall_id\`、\`opening_id\`、\`base_room_id\`。
- 新建隔墙必须使用 \`on_wall_ratio\` 或 \`align_wall_endpoint\` 锚定到既有墙体。
- 如果原格局合理无需大拆大改，可保守输出空数组并在 \`strategy_summary_zh\` 说明理由。
- 严格输出单个合法 JSON 对象。`;
}

// ============================================================================
// Deterministic Parametric Compiler (10mm Snapped + Redline Guard)
// ============================================================================

const WINDOW_OPENING_TYPES = new Set(['window', 'bay_window', 'french_window']);
const IMMOVABLE_MEP_TYPES = new Set([
  'sewage_stack',
  'flue',
  'water_riser',
  'gas_meter',
  'main_water_valve',
]);

export interface CompiledMacroStructureResult {
  demolished_walls: DemolishedWallSegment[];
  new_walls: NewWall[];
  new_openings: Opening[];
  room_function_overrides: Record<
    string,
    { function_kind: RoomFunctionKind; label: string }
  >;
  warnings: string[];
  rejected_actions: string[];
  temp_wall_id_map: Record<string, string>;
}

function snap10(v: number): number {
  return Math.round(v / 10) * 10;
}

function snapPoint10(p: Point2D): Point2D {
  return [snap10(p[0]), snap10(p[1])];
}

function pointToSegmentDistMm(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * dx), pt[1] - (a[1] + t * dy));
}

function segmentsDistanceMm(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D): number {
  // Check intersection first
  const cross = (o: Point2D, p: Point2D, q: Point2D) =>
    (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    pointToSegmentDistMm(a1, b1, b2),
    pointToSegmentDistMm(a2, b1, b2),
    pointToSegmentDistMm(b1, a1, a2),
    pointToSegmentDistMm(b2, a1, a2)
  );
}

function resolveAnchorToPoint(
  anchor: ParametricWallPointAnchor,
  wallById: Map<string, Wall>
): Point2D | null {
  const wall = wallById.get(anchor.wall_id);
  if (!wall) return null;

  const dx = wall.end[0] - wall.start[0];
  const dy = wall.end[1] - wall.start[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) return null;
  const ux = dx / len;
  const uy = dy / len;

  if (anchor.anchor_kind === 'align_wall_endpoint') {
    const basePt: Point2D =
      anchor.endpoint === 'end' ? [wall.end[0], wall.end[1]] : [wall.start[0], wall.start[1]];

    if (anchor.project_onto_wall_id) {
      const targetWall = wallById.get(anchor.project_onto_wall_id);
      if (targetWall) {
        const tdx = targetWall.end[0] - targetWall.start[0];
        const tdy = targetWall.end[1] - targetWall.start[1];
        const tLenSq = tdx * tdx + tdy * tdy;
        if (tLenSq > 1e-3) {
          const t = Math.max(
            0,
            Math.min(
              1,
              ((basePt[0] - targetWall.start[0]) * tdx +
                (basePt[1] - targetWall.start[1]) * tdy) /
                tLenSq
            )
          );
          const projPt: Point2D = [
            targetWall.start[0] + t * tdx,
            targetWall.start[1] + t * tdy,
          ];
          return snapPoint10(projPt);
        }
      }
    }

    const offset = anchor.offset_mm ?? 0;
    return snapPoint10([basePt[0] + ux * offset, basePt[1] + uy * offset]);
  }

  // on_wall_ratio
  const ratio = Math.max(0, Math.min(1, anchor.ratio ?? 0.5));
  const distAlong = Math.max(0, Math.min(len, ratio * len + (anchor.offset_mm ?? 0)));
  return snapPoint10([wall.start[0] + ux * distAlong, wall.start[1] + uy * distAlong]);
}

function getOpeningSpanSegment(wall: Wall, opening: Opening): [Point2D, Point2D] {
  const len = Math.max(1, wallLengthMm(wall.start, wall.end));
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const s0 = Math.max(0, opening.offset_from_start);
  const s1 = Math.min(len, opening.offset_from_start + opening.width);
  return [
    [wall.start[0] + ux * s0, wall.start[1] + uy * s0],
    [wall.start[0] + ux * s1, wall.start[1] + uy * s1],
  ];
}

function flipSwingDirection(cur: SwingDir): SwingDir {
  switch (cur) {
    case 'left_in':
      return 'left_out';
    case 'left_out':
      return 'left_in';
    case 'right_in':
      return 'right_out';
    case 'right_out':
      return 'right_in';
    default:
      return 'left_in';
  }
}

// Minimum usable walk-in closet dimensions. Openings narrower than 650mm are
// navigation hazards; pieces smaller than 2㎡ read as cramped niches.
const MIN_CLOSET_DOOR_CLEAR_MM = 650;
const MIN_CLOSET_AREA_M2 = 2.0;

function pointToPolygonBoundaryDistance(pt: Point2D, poly: Point2D[]): number {
  if (poly.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToSegmentDistMm(pt, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Stage 1 compile-time validation for subdivided private-room pieces.
 *
 * Reuses the same half-edge room reconstruction as Stage 1.5 so the `pr_NN`
 * piece ids are deterministic and identical to those produced downstream by
 * `compileFloorplanTopology`. For each child piece carved out of a bedroom/
 * study that the geometric relabel already classified as storage:
 *   1. Emits a piece-level `room_function_override` (target 衣帽间/储物间),
 *      mirroring `applySubdividedPrivateRoomLabels` without clobbering the
 *      dominant (main) piece that keeps the sleeping label.
 *   2. Emits `warnings` for degenerate pieces: too-small area, no independent
 *      door opening, or a door with sub-650mm clear width.
 */
function detectAndValidateSubdividedClosetPieces(
  base: BaseStructure,
  demolished_walls: DemolishedWallSegment[],
  new_walls: NewWall[],
  new_openings: Opening[],
  warnings: string[],
  room_function_overrides: Record<string, { function_kind: RoomFunctionKind; label: string }>
): void {
  const proposal: DesignProposal = {
    proposal_id: '__stage1_validation__',
    proposal_name: '__stage1_validation__',
    design_rationale: '',
    demolished_walls,
    new_walls,
    new_openings,
    furniture_blocks: [],
  };

  const postRooms = reconstructPostRenovationRooms(base, proposal);
  const doorOpenings = getActiveOpenings(base, proposal, { includeNewOpenings: true }).filter(
    (a) => !WINDOW_OPENING_TYPES.has(a.opening.type)
  );

  for (const piece of postRooms) {
    const baseId = (piece.base_room_ids || [])[0];
    if (!baseId) continue;
    const baseRoom = base.rooms.find((r) => r.id === baseId);
    if (!baseRoom) continue;
    const baseFn = classifyRoomFunction(baseRoom.original_label || '', []);
    if (baseFn !== 'bedroom' && baseFn !== 'study') continue;
    if (piece.function_kind !== 'storage') continue;

    // Auto-emit piece-level override keyed by the deterministic `pr_NN` id (not
    // base_room_id, which would over-apply to the dominant main piece).
    room_function_overrides[piece.id] = {
      function_kind: 'storage',
      label: baseFn === 'bedroom' ? '衣帽间' : '储物间',
    };

    if (piece.area_m2 < MIN_CLOSET_AREA_M2) {
      warnings.push(
        `切割片 ${piece.id}（${piece.label}）面积 ${piece.area_m2.toFixed(1)}㎡ 过小，建议并入相邻空间`
      );
    }

    let bestDoorClearMm = 0;
    for (const a of doorOpenings) {
      const { opening: op, hostWall } = a;
      const len = wallLengthMm(hostWall.start, hostWall.end);
      if (len < 1) continue;
      const s = op.offset_from_start + op.width * 0.5;
      const mid: Point2D = [
        hostWall.start[0] + ((hostWall.end[0] - hostWall.start[0]) / len) * s,
        hostWall.start[1] + ((hostWall.end[1] - hostWall.start[1]) / len) * s,
      ];
      const onPieceBoundary =
        pointToPolygonBoundaryDistance(mid, piece.polygon) <= Math.max(120, hostWall.thickness / 2 + 80);
      if (onPieceBoundary && op.width > bestDoorClearMm) bestDoorClearMm = op.width;
    }

    if (bestDoorClearMm === 0) {
      warnings.push(`切割片 ${piece.id}（${piece.label}）无独立门洞，建议改为开放式收纳`);
    } else if (bestDoorClearMm < MIN_CLOSET_DOOR_CLEAR_MM) {
      warnings.push(
        `切割片 ${piece.id}（${piece.label}）门洞净宽 ${Math.round(bestDoorClearMm)}mm < ${MIN_CLOSET_DOOR_CLEAR_MM}mm，通行受限`
      );
    }
  }
}

/**
 * Compiles a validated MacroRenovationIR into 10mm-snapped BIM wall/opening
 * modifications while enforcing load-bearing, exterior window, and MEP shaft redlines.
 */
export function compileMacroIrToStructure(
  base: BaseStructure,
  rawIr: MacroRenovationIR
): CompiledMacroStructureResult {
  const repaired = validateAndRepairMacroIr(rawIr, base);
  const ir = repaired.ir;
  const warnings = [...repaired.warnings];
  const rejected_actions = [...repaired.rejected_actions];

  const wallById = new Map(base.walls.map((w) => [w.id, w]));
  const openingById = new Map((base.openings || []).map((o) => [o.id, o]));
  const windowOpenings = (base.openings || []).filter((o) => WINDOW_OPENING_TYPES.has(o.type));

  const demolished_walls: DemolishedWallSegment[] = [];
  const new_walls: NewWall[] = [];
  const new_openings: Opening[] = [];
  const temp_wall_id_map: Record<string, string> = {};
  const newWallGeomById = new Map<string, { start: Point2D; end: Point2D; thickness: number }>();

  // 1. Compile demolish_actions with exterior window redline check
  for (const act of ir.demolish_actions) {
    const wall = wallById.get(act.wall_id);
    if (!wall) continue;
    if (wall.is_load_bearing || !wall.demolishable) {
      rejected_actions.push(`demolish:${act.wall_id}:load_bearing_forbidden`);
      continue;
    }

    const len = wallLengthMm(wall.start, wall.end);
    if (len < 100) continue;

    const r0 = act.mode === 'partial_span' ? Math.max(0, Math.min(1, act.start_ratio ?? 0)) : 0;
    const r1 = act.mode === 'partial_span' ? Math.max(0, Math.min(1, act.end_ratio ?? 1)) : 1;
    const s0 = r0 * len;
    const s1 = r1 * len;

    // Redline: forbid demolishing any wall span hosting an exterior window
    const hostedWindows = windowOpenings.filter((o) => o.wall_id === wall.id);
    const hitsWindow = hostedWindows.some((win) => {
      const w0 = win.offset_from_start;
      const w1 = win.offset_from_start + win.width;
      return Math.min(s1, w1) - Math.max(s0, w0) > 20;
    });
    if (hitsWindow) {
      rejected_actions.push(`demolish:${act.wall_id}:exterior_window_protected`);
      warnings.push(`红线拦截：墙体 ${act.wall_id} 含外窗洞口，禁止拆除`);
      continue;
    }

    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const p0 = snapPoint10([wall.start[0] + ux * s0, wall.start[1] + uy * s0]);
    const p1 = snapPoint10([wall.start[0] + ux * s1, wall.start[1] + uy * s1]);
    if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 150) {
      warnings.push(`已跳过拆除长度过短的墙段：${act.wall_id}`);
      continue;
    }

    demolished_walls.push({
      wall_id: wall.id,
      segment: [p0, p1],
    });
  }

  // 2. Compile new_partitions with window & MEP shaft redline checks
  let nwCounter = 1;
  for (const part of ir.new_partitions) {
    const startPt = resolveAnchorToPoint(part.start_anchor, wallById);
    const endPt = resolveAnchorToPoint(part.end_anchor, wallById);
    if (!startPt || !endPt) {
      rejected_actions.push(`new_partition:${part.temp_wall_id}:anchor_resolution_failed`);
      continue;
    }

    const segLen = Math.hypot(endPt[0] - startPt[0], endPt[1] - startPt[1]);
    if (segLen < 300) {
      rejected_actions.push(`new_partition:${part.temp_wall_id}:too_short`);
      warnings.push(`已忽略长度不足 300mm 的新建隔墙 ${part.temp_wall_id}`);
      continue;
    }

    // Redline: new partition must not intersect any exterior window span
    let intersectsWindow = false;
    for (const win of windowOpenings) {
      const hostWall = wallById.get(win.wall_id);
      if (!hostWall) continue;
      const [wStart, wEnd] = getOpeningSpanSegment(hostWall, win);
      const dist = segmentsDistanceMm(startPt, endPt, wStart, wEnd);
      if (dist < part.thickness_mm / 2 + 50) {
        intersectsWindow = true;
        break;
      }
    }
    if (intersectsWindow) {
      rejected_actions.push(`new_partition:${part.temp_wall_id}:intersects_window`);
      warnings.push(`红线拦截：新建隔墙 ${part.temp_wall_id} 穿越或紧贴外窗洞口，已拦截`);
      continue;
    }

    // Redline: new partition must not collide with immovable MEP shaft/riser
    let hitsMep: string | null = null;
    for (const mep of base.mep_nodes || []) {
      if (mep.movable || !IMMOVABLE_MEP_TYPES.has(mep.type)) continue;
      const dist = pointToSegmentDistMm(mep.center, startPt, endPt);
      if (dist < Math.max(80, mep.radius) + part.thickness_mm / 2) {
        hitsMep = mep.id;
        break;
      }
    }
    if (hitsMep) {
      rejected_actions.push(`new_partition:${part.temp_wall_id}:hits_mep_${hitsMep}`);
      warnings.push(`红线拦截：新建隔墙 ${part.temp_wall_id} 穿越固定管井 ${hitsMep}，已拦截`);
      continue;
    }

    const compiledId = `NW${nwCounter++}`;
    temp_wall_id_map[part.temp_wall_id] = compiledId;
    new_walls.push({
      id: compiledId,
      start: startPt,
      end: endPt,
      thickness: part.thickness_mm,
      material: part.material,
    });
    newWallGeomById.set(compiledId, {
      start: startPt,
      end: endPt,
      thickness: part.thickness_mm,
    });
  }

  // 3. Compile opening_modifications
  let noCounter = 1;
  for (const mod of ir.opening_modifications) {
    const mappedWallId = temp_wall_id_map[mod.target_wall_id] || mod.target_wall_id;
    const baseWall = wallById.get(mappedWallId);
    const newWallGeom = newWallGeomById.get(mappedWallId);

    if (!baseWall && !newWallGeom) {
      rejected_actions.push(`opening:${mod.action}:${mod.target_wall_id}:wall_missing`);
      continue;
    }

    const hostLen = baseWall
      ? wallLengthMm(baseWall.start, baseWall.end)
      : Math.hypot(
          newWallGeom!.end[0] - newWallGeom!.start[0],
          newWallGeom!.end[1] - newWallGeom!.start[1]
        );

    if (mod.action === 'add_door') {
      if (baseWall?.is_load_bearing) {
        rejected_actions.push(`opening:add_door:${mappedWallId}:load_bearing_forbidden`);
        continue;
      }
      const doorType = mod.door_type || 'door';
      const maxAllowWidth = Math.max(0, Math.floor((hostLen - 200) / 10) * 10);
      if (maxAllowWidth < 650) {
        rejected_actions.push(`opening:add_door:${mappedWallId}:wall_too_short`);
        warnings.push(`已跳过在墙体 ${mappedWallId} 上新开门洞：墙长不足`);
        continue;
      }
      const width = Math.min(maxAllowWidth, Math.max(650, mod.width_mm ?? 850));
      let offset = 100;
      if (mod.anchor_mode === 'offset_from_start') {
        offset = mod.offset_mm ?? 150;
      } else if (mod.anchor_mode === 'offset_from_end') {
        offset = hostLen - width - (mod.offset_mm ?? 150);
      } else {
        offset = (hostLen - width) / 2;
      }
      offset = snap10(Math.max(100, Math.min(hostLen - width - 100, offset)));

      new_openings.push({
        id: `NO${noCounter++}`,
        wall_id: mappedWallId,
        type: doorType,
        offset_from_start: offset,
        width,
        height: 2100,
        sill_height_ld: 0,
        swing_dir:
          doorType === 'sliding_door' || doorType === 'archway'
            ? null
            : mod.swing_dir || 'left_in',
      });
    } else if (mod.action === 'convert_to_sliding' && mod.target_opening_id) {
      const orig = openingById.get(mod.target_opening_id);
      if (!orig || WINDOW_OPENING_TYPES.has(orig.type)) continue;
      new_openings.push({
        id: `NO${noCounter++}`,
        wall_id: orig.wall_id,
        type: 'sliding_door',
        offset_from_start: snap10(orig.offset_from_start),
        width: snap10(mod.width_mm ?? Math.max(orig.width, 900)),
        height: orig.height || 2100,
        sill_height_ld: 0,
        swing_dir: null,
      });
    } else if (mod.action === 'flip_swing' && mod.target_opening_id) {
      const orig = openingById.get(mod.target_opening_id);
      if (!orig || WINDOW_OPENING_TYPES.has(orig.type)) continue;
      new_openings.push({
        id: `NO${noCounter++}`,
        wall_id: orig.wall_id,
        type: orig.type,
        offset_from_start: snap10(orig.offset_from_start),
        width: snap10(orig.width),
        height: orig.height || 2100,
        sill_height_ld: orig.sill_height_ld || 0,
        swing_dir: mod.swing_dir || flipSwingDirection(orig.swing_dir),
      });
    } else if (mod.action === 'close_opening' && mod.target_opening_id && baseWall) {
      const orig = openingById.get(mod.target_opening_id);
      if (!orig || WINDOW_OPENING_TYPES.has(orig.type)) continue;
      const [p0, p1] = getOpeningSpanSegment(baseWall, orig);
      new_walls.push({
        id: `NW${nwCounter++}`,
        start: snapPoint10(p0),
        end: snapPoint10(p1),
        thickness: snap10(baseWall.thickness || 120),
        material: 'light_brick',
      });
    }
  }

  // 4. Room function overrides map
  const room_function_overrides: Record<
    string,
    { function_kind: RoomFunctionKind; label: string }
  > = {};
  for (const ov of ir.room_function_overrides) {
    room_function_overrides[ov.base_room_id] = {
      function_kind: ov.target_function,
      label: ov.target_label_zh,
    };
  }

  // 5. Compile-time validation for subdivided private-room pieces: emit piece-level
  //    function overrides + degenerate-piece warnings (area / door zone / clear width).
  detectAndValidateSubdividedClosetPieces(
    base,
    demolished_walls,
    new_walls,
    new_openings,
    warnings,
    room_function_overrides
  );

  return {
    demolished_walls,
    new_walls,
    new_openings,
    room_function_overrides,
    warnings,
    rejected_actions,
    temp_wall_id_map,
  };
}

// ============================================================================
// Stage 1 Orchestrator
// ============================================================================

export interface RunMacroRenovationResult {
  ir: MacroRenovationIR;
  compiled: CompiledMacroStructureResult;
  latencyMs: number;
}

export async function runMacroRenovationStage(params: {
  document: BimDocument;
  topology: CompiledFloorplanTopology;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  visionAdapter?: VisionAdapter;
  onProgress?: (msg: string) => void;
}): Promise<RunMacroRenovationResult> {
  const {
    document,
    topology,
    clientBrief,
    runtime,
    visionAdapter = defaultVisionAdapter,
    onProgress,
  } = params;

  const caps = visionAdapter.resolveCapabilities(runtime);
  let images: TaggedImageInput[] | undefined;

  if (caps.supportsVision) {
    try {
      const gridImg = await renderPlanningGridPng(document.base_structure, {
        maxEdgePx: Math.min(1024, caps.maxImageEdgePx),
      });
      images = [
        {
          role: 'structure_base',
          base64: gridImg.base64,
          mimeType: gridImg.mimeType,
        },
      ];
    } catch {
      // Fallback to text-only prompt if sharp/canvas rendering fails
    }
  }

  const promptText = buildMacroRenovationPrompt({
    topology,
    base: document.base_structure,
    clientBrief,
    hasVisualGrid: Boolean(images?.length),
  });

  onProgress?.(`Stage 1：正在调用「${runtime.model}」规划宏观结构拆改与功能分区...`);

  const res = await visionAdapter.invokeStructuredJson<MacroRenovationIR>(runtime, {
    systemPrompt: MACRO_RENOVATION_SYSTEM_PROMPT,
    promptText,
    images,
    geminiSchema: MACRO_RENOVATION_GEMINI_SCHEMA,
    openaiJsonHint: MACRO_RENOVATION_OPENAI_JSON_HINT,
    thinkingMode: 'low',
    // 推理模型会将 thinking 计入 max_tokens，4096 会在思考阶段耗尽预算导致正文 JSON 为空
    maxTokens: 16384,
    timeoutMs: 90_000,
    streamIdleTimeoutMs: 30_000,
    progressLabel: 'Stage 1 宏观拆改与分区',
    onProgress,
  });

  const repaired = validateAndRepairMacroIr(res.data, document.base_structure);
  const compiled = compileMacroIrToStructure(document.base_structure, repaired.ir);

  return {
    ir: repaired.ir,
    compiled,
    latencyMs: res.latencyMs,
  };
}
