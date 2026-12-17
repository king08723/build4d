import { Type, type Schema } from '@google/genai';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, type CadBlockDefinition } from '../../shared/cadBlocks';
import {
  analyzeRoomUsableWalls,
  buildDoorKeepOutZones,
  computeRoomClearBoxes,
  enforceAndSolveProposal,
  type DoorKeepOutZone,
} from '../../lib/ergonomicSolver';
import { enrichProposalWithConstructionPlans } from '../../lib/constructionSync';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import type { ResolvedSlotRuntime, TaggedImageInput, VisionAdapter } from '../providers/types';
import { renderPlanningGridPng } from './planGridRenderer';
import { runSpatialPlanningV2, type PlannerV2StageCallback } from './spatialPlannerV2';

export type PlannerEngineVersion = 'v1' | 'v2';

/**
 * Resolves the spatial planner engine version (`v1` or `v2`).
 * Explicit request parameter takes precedence over `SPATIAL_PLANNER_ENGINE` env var.
 * Defaults to `'v2'` (neuro-symbolic V2 engine); set `SPATIAL_PLANNER_ENGINE=v1` for one-click fallback.
 */
export function resolvePlannerEngineVersion(
  explicitEngine?: string | null,
  envEngine: string | undefined = process.env.SPATIAL_PLANNER_ENGINE
): PlannerEngineVersion {
  const raw = (explicitEngine ?? envEngine ?? 'v2').trim().toLowerCase();
  return raw === 'v1' ? 'v1' : 'v2';
}

const PROPOSAL_ITEM_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    proposal_id: { type: Type.STRING },
    proposal_name: { type: Type.STRING },
    planning_notes: { type: Type.STRING, nullable: true },
    design_rationale: { type: Type.STRING },
    alignment_confidence: { type: Type.NUMBER, nullable: true },
    demolished_walls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          wall_id: { type: Type.STRING },
          segment: {
            type: Type.ARRAY,
            items: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          },
        },
        required: ['wall_id', 'segment'],
      },
    },
    new_walls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          start: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          end: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          thickness: { type: Type.NUMBER },
          material: { type: Type.STRING },
        },
        required: ['start', 'end', 'thickness', 'material'],
      },
    },
    new_openings: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          wall_id: { type: Type.STRING },
          type: { type: Type.STRING },
          offset_from_start: { type: Type.NUMBER },
          width: { type: Type.NUMBER },
          height: { type: Type.NUMBER },
          sill_height_ld: { type: Type.NUMBER },
          swing_dir: { type: Type.STRING, nullable: true },
        },
        required: ['id', 'wall_id', 'type', 'offset_from_start', 'width', 'height', 'sill_height_ld'],
      },
    },
    furniture_blocks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          block_name: { type: Type.STRING },
          room_id: { type: Type.STRING },
          insert_point: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          rotation_deg: { type: Type.NUMBER },
          width: { type: Type.NUMBER },
          depth: { type: Type.NUMBER },
        },
        required: ['block_name', 'room_id', 'insert_point', 'rotation_deg', 'width', 'depth'],
      },
    },
  },
  propertyOrdering: [
    'proposal_id',
    'proposal_name',
    'planning_notes',
    'design_rationale',
    'alignment_confidence',
    'demolished_walls',
    'new_walls',
    'new_openings',
    'furniture_blocks',
  ],
  required: [
    'proposal_id',
    'proposal_name',
    'design_rationale',
    'demolished_walls',
    'new_walls',
    'new_openings',
    'furniture_blocks',
  ],
};

export const PROPOSALS_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    design_proposals: {
      type: Type.ARRAY,
      items: PROPOSAL_ITEM_GEMINI_SCHEMA,
    },
  },
  required: ['design_proposals'],
};

export const SINGLE_PROPOSAL_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    proposal: PROPOSAL_ITEM_GEMINI_SCHEMA,
  },
  required: ['proposal'],
};

export const SPATIAL_PLANNER_SYSTEM_PROMPT = `You are a Principal Residential Architect, BIM Spatial Planning Engineer, and Computational Ergonomics Specialist.

Your task is to synthesize structurally legal, ergonomically verified, and aesthetically refined 2.5D residential renovation plans (wall modifications + furniture layouts) strictly grounded in millimeter-accurate BIM geometry.

Core Execution Mandate:
1. Strict Coordinate Rigor: Treat all coordinates in millimeters (mm) under a screen-space 2D coordinate system where +X points East (right), +Y points South (down), and positive rotation is clockwise. Never guess coordinates—derive every placement arithmetically from wall inner surfaces and block dimensions.
2. Zero Hallucination: Use ONLY wall IDs, room IDs, and furniture \`block_name\` entries explicitly provided in the input context. Match catalog \`width\` and \`depth\` exactly.
3. Strict JSON Output: Output ONLY a single valid JSON object matching the target schema. Do not wrap in markdown prose or emit text outside the JSON object.`;

export const PROPOSALS_OPENAI_JSON_HINT = `[OUTPUT JSON CONTRACT — Return ONLY a single valid JSON object with exact field names]
{
  "design_proposals": [
    {
      "proposal_id": "<exact direction.id>",
      "proposal_name": "<exact direction.name>",
      "planning_notes": "Concise English room-by-room arithmetic, clearance, and collision verification log",
      "design_rationale": "面向业主的自然流畅简体中文设计说明",
      "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
      "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
      "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
      "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
    }
  ]
}`;

export function buildSingleProposalOpenAiJsonHint(direction: {
  id: string;
  name: string;
}): string {
  return `[OUTPUT JSON CONTRACT — Return ONLY a single valid JSON object with exact field names]
{
  "proposal": {
    "proposal_id": ${JSON.stringify(direction.id)},
    "proposal_name": ${JSON.stringify(direction.name)},
    "planning_notes": "Concise English room-by-room arithmetic, clearance, and collision verification log",
    "design_rationale": "面向业主的自然流畅简体中文设计说明",
    "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
    "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
    "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
    "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
  }
}`;
}

export const SINGLE_PROPOSAL_OPENAI_JSON_HINT = buildSingleProposalOpenAiJsonHint({
  id: 'prop_a',
  name: '综合最优布局方案',
});

export { PROPOSAL_ITEM_GEMINI_SCHEMA };

export interface ProposalDirectionSpec {
  id: string;
  name: string;
  brief: string;
}

const THREE_PROPOSAL_DIRECTIONS: ProposalDirectionSpec[] = [
  {
    id: 'prop_a',
    name: '方案A：保守稳健优化型',
    brief: '最小拆改，优先保留原有格局，极致优化收纳与室内动线',
  },
  {
    id: 'prop_b',
    name: '方案B：LDK 餐厨一体开放型',
    brief: '合理拆除允许拆改的非承重隔墙，放大客餐厨公共采光社交区',
  },
  {
    id: 'prop_c',
    name: '方案C：居住品质升级型',
    brief: '强化卫浴干湿分离、主卧套房收纳或独立办公书房等品质功能升级',
  },
];

const SINGLE_PROPOSAL_DIRECTION: ProposalDirectionSpec = {
  id: 'prop_a',
  name: '综合最优布局方案',
  brief: '综合最优、动线流畅且零碰撞的平面拆改与家具排布方案',
};

const BLOCK_CATEGORY_ORDER: Array<{
  key: CadBlockDefinition['category'];
  title: string;
}> = [
  { key: 'living', title: 'Living Room' },
  { key: 'dining', title: 'Dining & Island' },
  { key: 'bedroom', title: 'Bedroom' },
  { key: 'kitchen', title: 'Kitchen' },
  { key: 'bath', title: 'Bathroom & Laundry' },
  { key: 'storage', title: 'Storage & Entry' },
  { key: 'study', title: 'Study / Office' },
];

function formatGroupedBlockCatalog(): string {
  const byCategory = new Map<CadBlockDefinition['category'], CadBlockDefinition[]>();
  for (const b of Object.values(CAD_BLOCK_LIBRARY)) {
    const list = byCategory.get(b.category) || [];
    list.push(b);
    byCategory.set(b.category, list);
  }

  const sections: string[] = [];
  for (const { key, title } of BLOCK_CATEGORY_ORDER) {
    const items = byCategory.get(key);
    if (!items || items.length === 0) continue;
    const lines = items.map((b) => {
      const flags: string[] = [];
      if (b.isTallCabinet) flags.push('tall-wall-only');
      if (b.isToilet) flags.push('sewage<=1500mm');
      if (b.utilityNeeds?.requiresFlue) flags.push('flue<=3500mm');
      if (b.utilityNeeds?.requiresDrain && !b.isToilet) flags.push('drain<=3500mm');
      const flagSuffix = flags.length > 0 ? ` [${flags.join(', ')}]` : '';
      return `  - ${b.block_name} (${b.label}, ${b.defaultWidth}x${b.defaultDepth}mm)${flagSuffix}`;
    });
    sections.push(`[${title}]\n${lines.join('\n')}`);
  }
  return sections.join('\n');
}

function buildCompactBaseStructureJson(document: BimDocument): string {
  return JSON.stringify({
    meta: {
      usable_area_m2: document.meta.usable_area_m2,
      ...(document.meta.slab_height_mm ? { slab_height_mm: document.meta.slab_height_mm } : {}),
    },
    walls: document.base_structure.walls.map((w) => ({
      id: w.id,
      start: w.start.map((n) => Math.round(n)),
      end: w.end.map((n) => Math.round(n)),
      thickness: Math.round(w.thickness),
      is_load_bearing: Boolean(w.is_load_bearing),
    })),
    rooms: document.base_structure.rooms.map((r) => ({
      id: r.id,
      original_label: r.original_label,
      ...(r.room_type ? { room_type: r.room_type } : {}),
      polygon: r.polygon.map((p) => p.map((n) => Math.round(n))),
      ...(r.adjacent_room_ids?.length ? { adjacent_room_ids: r.adjacent_room_ids } : {}),
    })),
    openings: (document.base_structure.openings || []).map((o) => ({
      id: o.id,
      wall_id: o.wall_id,
      type: o.type,
      offset_from_start: Math.round(o.offset_from_start),
      width: Math.round(o.width),
      ...(o.swing_dir ? { swing_dir: o.swing_dir } : {}),
    })),
    mep_nodes: (document.base_structure.mep_nodes || []).map((m) => ({
      id: m.id,
      type: m.type,
      center: m.center.map((n) => Math.round(n)),
      radius: Math.round(m.radius),
    })),
  });
}

export interface BaseContextSummary {
  availableBlocks: string;
  demolishableWallIds: string;
  loadBearingWallIds: string;
  roomClearSummary: string;
  openingSummary: string;
  mepSummary: string;
  compactBaseJson: string;
}

export function buildBaseContextSummary(document: BimDocument): BaseContextSummary {
  const availableBlocks = formatGroupedBlockCatalog();

  const demolishableWallIds = document.base_structure.walls
    .filter((w) => !w.is_load_bearing)
    .map((w) => `- ${w.id}: [${w.start.map(Math.round).join(',')}]->[${w.end.map(Math.round).join(',')}]`)
    .join('\n');

  const loadBearingWallIds = document.base_structure.walls
    .filter((w) => w.is_load_bearing)
    .map((w) => w.id)
    .join(', ');

  const roomClearBoxes = computeRoomClearBoxes(document.base_structure);
  const usableWallsMap = analyzeRoomUsableWalls(document.base_structure, null);
  const sideNameMap: Record<'north' | 'south' | 'east' | 'west', string> = {
    north: 'North',
    south: 'South',
    east: 'East',
    west: 'West',
  };

  const roomClearSummary = roomClearBoxes
    .map((r) => {
      const baseRoom = document.base_structure.rooms.find((br) => br.id === r.room_id);
      const adj = baseRoom?.adjacent_room_ids?.length
        ? `, adjacent: [${baseRoom.adjacent_room_ids.join(', ')}]`
        : '';
      const concaveNote = r.isConcave
        ? ' [L/T-shaped primary functional zone — narrow corridor arm excluded; DO NOT place main furniture outside this zone]'
        : '';
      const walls = usableWallsMap.get(r.room_id) || [];
      const wallHints = walls
        .map((w) => {
          const axisLabel =
            w.side === 'north' || w.side === 'south'
              ? `innerY=${w.innerCoord}`
              : `innerX=${w.innerCoord}`;
          const spanAxis = w.side === 'north' || w.side === 'south' ? 'X' : 'Y';
          const tags: string[] = [];
          if (w.usableForTallCabinet) tags.push(`solid-windowless(rot=${w.backRotationDeg})`);
          else if (w.hasWindow) tags.push('has-window(NO-tall-units)');
          if (w.hasDoor) tags.push('has-door(NO-blocking)');
          if (tags.length === 0) tags.push(`rot=${w.backRotationDeg}`);
          return `${sideNameMap[w.side]}(${axisLabel}, ${spanAxis}=${w.spanStart}..${w.spanEnd}, ${tags.join('/')})`;
        })
        .join('; ');
      const wallLine = wallHints ? `\n    Walls: ${wallHints}` : '';
      return `- ${r.room_id} (${r.label})${concaveNote}: Clear X=[${r.clearMinX}, ${r.clearMaxX}] (W=${r.clearWidthMm}mm), Y=[${r.clearMinY}, ${r.clearMaxY}] (D=${r.clearDepthMm}mm)${adj}${wallLine}`;
    })
    .join('\n');

  const wallMap = new Map(document.base_structure.walls.map((w) => [w.id, w]));
  const doorKeepOutZones = buildDoorKeepOutZones(document.base_structure, null);
  const zonesByOpening = new Map<string, DoorKeepOutZone[]>();
  for (const z of doorKeepOutZones) {
    const list = zonesByOpening.get(z.openingId) || [];
    list.push(z);
    zonesByOpening.set(z.openingId, list);
  }

  const openingSummary = (document.base_structure.openings || [])
    .map((o) => {
      const hw = wallMap.get(o.wall_id);
      if (!hw) return '';
      const len = Math.max(1, Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]));
      const ux = (hw.end[0] - hw.start[0]) / len;
      const uy = (hw.end[1] - hw.start[1]) / len;
      const cx = Math.round(hw.start[0] + ux * (o.offset_from_start + o.width / 2));
      const cy = Math.round(hw.start[1] + uy * (o.offset_from_start + o.width / 2));
      const zones = zonesByOpening.get(o.id) || [];
      const noGoText =
        zones.length > 0
          ? ` | NO-GO AABB (FORBIDDEN for furniture): ${zones
              .map(
                (z) =>
                  `X=[${Math.round(z.box.minX)},${Math.round(z.box.maxX)}], Y=[${Math.round(z.box.minY)},${Math.round(z.box.maxY)}]`
              )
              .join('; ')}`
          : '';
      return `- ${o.id} (${o.type}) on ${o.wall_id}, center=[${cx},${cy}], width=${Math.round(o.width)}mm, swing=${o.swing_dir || 'none'}${noGoText}`;
    })
    .filter(Boolean)
    .join('\n');

  const mepSummary = (document.base_structure.mep_nodes || [])
    .map(
      (m) =>
        `- ${m.id} (${m.type}): center=[${m.center.map(Math.round).join(',')}], radius=${Math.round(m.radius)}mm`
    )
    .join('\n');

  return {
    availableBlocks,
    demolishableWallIds,
    loadBearingWallIds,
    roomClearSummary,
    openingSummary,
    mepSummary,
    compactBaseJson: buildCompactBaseStructureJson(document),
  };
}

export function buildMainProposalPrompt(params: {
  ctx: BaseContextSummary;
  direction: ProposalDirectionSpec;
  clientBrief?: string;
  hasVisualGrid?: boolean;
}): string {
  const { ctx, direction, clientBrief, hasVisualGrid = false } = params;
  const visualAnchorNote = hasVisualGrid
    ? `\n### VISUAL REFERENCE GRID (ATTACHED PNG)\nAn annotated 1000mm-grid floorplan PNG is attached to help you verify proportions, L/T-shaped concavities, daylight axes, and door swings:\n- Thick black solid lines = Load-bearing walls (FORBIDDEN to demolish)\n- Blue dashed lines = Demolishable non-load-bearing walls\n- Cyan bars = Windows / Bay windows (NO tall units)\n- Red sectors & dashed red boxes = Door swing NO-GO zones\n- Amber circles = Fixed MEP risers (SEW / FLUE / H2O / DRN)\nUse exact millimeter coordinates from the numeric tables below as ground truth.\n`
    : '';

  return `### ROLE & OBJECTIVE
Generate exactly ONE cohesive, build-ready residential renovation and furniture layout proposal based on the locked 2.5D BIM base structure and client brief below.

### PROPOSAL SPECIFICATION
- \`proposal_id\`: "${direction.id}" (exact string)
- \`proposal_name\`: "${direction.name}" (exact string)
- Design Direction: ${direction.brief}

### CLIENT BRIEF
${clientBrief || '三口之家改善居住，注重客餐厅采光通透、充足储物空间、独立办公学习区以及合理的卫浴干湿分离。'}

### DECISION PRIORITY HIERARCHY (Resolve conflicts strictly in this order)
1. **P1 Structural & MEP Safety**: Zero load-bearing wall violations; strict plumbing/flue proximity limits.
2. **P2 Geometric & Ergonomic Validity**: Zero wall penetration, zero door-swing NO-GO AABB overlap, zero window blockage by tall units, and strict clearance minimums.
3. **P3 Client Brief Fulfillment**: Satisfy all explicit lifestyle, storage, and room-function needs.
4. **P4 Architectural Design Quality**: Optimize circulation flow, daylight axis, functional zoning, and visual alignment.
${visualAnchorNote}
---

### INPUT GEOMETRY & CONSTRAINTS

#### 1. Room Clear Interior Bounds & Wall Inner Surfaces (mm — DO NOT EXCEED)
${ctx.roomClearSummary || 'Derive interior clear bounds by insetting base_structure.rooms polygons by 150mm.'}

#### 2. Existing Doors, Windows & Precomputed Door NO-GO AABBs
${ctx.openingSummary || 'None'}

#### 3. Fixed MEP Shafts & Risers (Immovable)
${ctx.mepSummary || 'None'}

#### 4. Structural Wall Modification Rules
- **Load-Bearing Walls (FORBIDDEN to demolish or cut new openings)**: ${ctx.loadBearingWallIds || 'None'}
- **Demolishable Non-Load-Bearing Walls (ONLY valid candidates for \`demolished_walls\`)**:
${ctx.demolishableWallIds || 'None'}
- **Wall-Change Consistency**: If you demolish or add a wall, recompute affected room bounds before placing furniture; never run a \`new_wall\` across an existing window, door swing, or MEP riser.

#### 5. Standard CAD Furniture Block Catalog (\`block_name\`, description, \`width x depth\` in mm)
${ctx.availableBlocks}

#### 6. Compact Base Structure BIM JSON (Read-only topology reference for wall segments & IDs)
${ctx.compactBaseJson}

---

### HARD GEOMETRIC, COORDINATE & MEP RULES (NON-NEGOTIABLE)

1. **Coordinate System & Footprint Math**:
   - Global axes: \`+X\` = East (right), \`+Y\` = South (down). \`insert_point\` = \`[cx, cy]\` (exact geometric center of the block).
   - Allowed \`rotation_deg\`: \`0\`, \`90\`, \`180\`, \`270\` only.
   - Bounding box occupancy:
     - \`rot = 0\` or \`180\`: \`X in [cx - width/2, cx + width/2]\`, \`Y in [cy - depth/2, cy + depth/2]\`.
     - \`rot = 90\` or \`270\`: \`X in [cx - depth/2, cx + depth/2]\`, \`Y in [cy - width/2, cy + width/2]\` (width and depth swap).

2. **Local Orientation & Flush-Wall Placement Formulas**:
   - Local \`-Y\` is the **back/wall-facing side**; local \`+Y\` is the **front/user-access side**.
   - Using each wall's \`innerY\` / \`innerX\` from Section 1 (wall inner surface) and wall gap \`g = 20..50 mm\`:
     - Back against **North wall** (\`innerY\`, facing South \`+Y\`): \`rot = 0\`, \`cy = innerY + g + depth/2\`
     - Back against **East wall** (\`innerX\`, facing West \`-X\`): \`rot = 90\`, \`cx = innerX - g - depth/2\`
     - Back against **South wall** (\`innerY\`, facing North \`-Y\`): \`rot = 180\`, \`cy = innerY - g - depth/2\`
     - Back against **West wall** (\`innerX\`, facing East \`+X\`): \`rot = 270\`, \`cx = innerX + g + depth/2\`
   - Note: Each room's \`Clear X/Y\` already deducts 20mm wall clearance; flush-wall blocks computed from \`innerY\`/\`innerX\` with \`g >= 20mm\` stay strictly inside \`Clear X/Y\`.

3. **Wall-Anchored Furniture Mandate**:
   - Wardrobes (\`WARDROBE*\`), bookcases, sideboards, shoe cabinets, TV consoles, refrigerators, kitchen base/tall cabinets, and bed headboards (\`BED*\`) MUST sit flush against a **solid-windowless interior wall** using the formulas above. Never float them mid-room, never block windows/bay windows with tall units, and never intersect any Door \`NO-GO AABB\`.
   - Nightstands (\`NIGHTSTAND*\`) MUST flank the left/right sides of the same-room bed headboard (40–80 mm side gap, aligned to the same wall).

4. **MEP Proximity Limits (Euclidean distance between centers)**:
   - \`TOILET_STD\` to \`sewage_stack\` <= 1500 mm.
   - Cooktop/stove to \`flue\` <= 3500 mm.
   - Vanity sink / washing machine to nearest drainage point <= 3500 mm.

5. **Ergonomic Clearances**:
   - Primary circulation corridors >= 800 mm clear width.
   - Bed perimeter walk-around clearance >= 550 mm (on accessible sides).
   - Dining chair pull-out clearance >= 750 mm from table edge.
   - Front operational clearance (local \`+Y\` side) for wardrobes, refrigerators, washing machines, and bathroom vanities >= 650 mm.

6. **LDK Zoning & Architectural Quality Heuristics**:
   - Keep all Living/Dining furniture strictly inside the main primary functional zone of the LDK (never jam sofas or dining tables into narrow corridors or adjacent alcoves).
   - **Living Zone**: Sofa faces TV console directly with coffee table centered between them (400–500 mm sofa-to-coffee-table gap; viewing distance ideally 2400–3500 mm).
   - **Dining Zone**: Dining table + sideboard clearly separated from Living Zone with >= 1000 mm clear edge-to-edge separation.
   - **Kitchen Flow**: Follow logical Fridge -> Sink -> Prep -> Cooktop workflow where space permits.
   - **Entrance & Storage**: Place a shoe/entry cabinet near the main entrance without intersecting the entry door \`NO-GO AABB\`.
   - **Downsizing Rule**: If a room's clear width/depth cannot satisfy clearances with large blocks, proactively select smaller catalog variants rather than violating clearances.
- **Whole-Home Completeness Mandate**: Populate EVERY functional room in the floorplan with complete, livable furniture (Living: sofa + coffee table + TV console; Dining: table + sideboard; each Bedroom: bed + wardrobe + nightstand/desk; Kitchen: cabinets/cooktop/sink + fridge; each Bathroom: toilet + vanity + shower; Entry: shoe cabinet). Never return an empty or sparse skeleton (a typical 2–3 bedroom apartment should contain 14–28 blocks).

---

### MANDATORY REASONING PROTOCOL (\`proposal.planning_notes\`)
Keep internal reasoning **concise and decisive** (under ~600 words — do NOT over-iterate or re-verify the same coordinates multiple times; compute each block once via the flush-wall formula and emit the JSON promptly). Write brief structured engineering notes inside \`proposal.planning_notes\` (in English):
1. **Wall & Structural Strategy**: State which non-load-bearing walls (if any) are modified and why.
2. **Room-by-Room Budget**: For each room, pick appropriately sized blocks against \`solid-windowless\` walls while clearing \`NO-GO AABB\` zones and ergonomic minimums.
3. **Final Check**: Confirm zero overlap and MEP distances, then output JSON immediately.

### LANGUAGE & OUTPUT CONTRACT
- \`proposal.planning_notes\`: Concise English technical verification log.
- \`proposal.design_rationale\`: Natural, persuasive **Simplified Chinese** explanation for the homeowner covering layout highlights, circulation, storage, and how their brief is met.
- \`furniture_blocks\`: Every \`block_name\`, \`width\`, and \`depth\` MUST exactly match the provided catalog.
- Output strictly ONE valid JSON object adhering to the enforced schema.`;
}

async function generateAndSolveSingleProposal(params: {
  document: BimDocument;
  ctx: BaseContextSummary;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  direction: ProposalDirectionSpec;
  onProgress?: (msg: string) => void;
}): Promise<DesignProposal> {
  const { document, ctx, clientBrief, runtime, direction, onProgress } = params;
  const caps = defaultVisionAdapter.resolveCapabilities(runtime);
  const openAiHint = buildSingleProposalOpenAiJsonHint(direction);

  const stageStartedAt = Date.now();
  let mainImages: TaggedImageInput[] | undefined;
  if (caps.supportsVision) {
    onProgress?.(`正在渲染 1000mm 语义标注网格底图...`);
    const renderStart = Date.now();
    try {
      const gridImg = await renderPlanningGridPng(document.base_structure, {
        maxEdgePx: Math.min(1024, caps.maxImageEdgePx),
      });
      mainImages = [
        {
          role: 'structure_base',
          base64: gridImg.base64,
          mimeType: gridImg.mimeType,
        },
      ];
      console.info(
        `[spatialPlanner] ${direction.id} rendered planning grid PNG (${gridImg.width}x${gridImg.height}, ${Math.round(gridImg.base64.length / 1024)}KB b64) in ${Date.now() - renderStart}ms`
      );
    } catch (err) {
      console.warn(
        '[spatialPlanner] Failed to render planning grid PNG, continuing with text-only prompt:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  const promptText = buildMainProposalPrompt({
    ctx,
    direction,
    clientBrief,
    hasVisualGrid: Boolean(mainImages?.length),
  });

  onProgress?.(`正在调用「${runtime.model}」生成${direction.name}...`);
  const res = await defaultVisionAdapter.invokeStructuredJson<{
    proposal?: DesignProposal;
    design_proposals?: DesignProposal[];
  }>(runtime, {
    systemPrompt: SPATIAL_PLANNER_SYSTEM_PROMPT,
    promptText,
    images: mainImages,
    geminiSchema: SINGLE_PROPOSAL_GEMINI_SCHEMA,
    openaiJsonHint: openAiHint,
    thinkingMode: 'low',
    maxTokens: 32768,
    timeoutMs: 150_000,
    streamIdleTimeoutMs: 45_000,
    progressLabel: `正在生成${direction.name}`,
    onProgress,
  });
  console.info(
    `[spatialPlanner] ${direction.id} main LLM completed in ${res.latencyMs}ms (total ${Date.now() - stageStartedAt}ms)`
  );

  const rawProp = res.data.proposal || res.data.design_proposals?.[0];
  if (!rawProp) {
    throw new Error(`模型未返回有效的「${direction.name}」数据`);
  }

  const normalizedRaw: DesignProposal = {
    ...rawProp,
    proposal_id: direction.id,
    proposal_name: rawProp.proposal_name || direction.name,
  };

  const solved = enforceAndSolveProposal(document.base_structure, normalizedRaw);
  console.info(
    `[spatialPlanner] ${direction.id} main blocks: raw=${(normalizedRaw.furniture_blocks || []).length}, solved=${solved.furniture_blocks.length}, demolished=${(solved.demolished_walls || []).length}, newWalls=${(solved.new_walls || []).length}`
  );
  const movedSummary = (normalizedRaw.furniture_blocks || [])
    .map((rawB, idx) => {
      const sB = solved.furniture_blocks[idx];
      if (!sB || !rawB?.insert_point) return null;
      const dist = Math.round(
        Math.hypot(sB.insert_point[0] - rawB.insert_point[0], sB.insert_point[1] - rawB.insert_point[1])
      );
      return dist >= 100 ? `${sB.room_id}:${sB.block_name}(Δ${dist}mm)` : null;
    })
    .filter(Boolean);
  if (movedSummary.length > 0) {
    console.info(
      `[spatialPlanner] ${direction.id} solver adjusted ${movedSummary.length} blocks: ${movedSummary.slice(0, 8).join(', ')}`
    );
  }
  const enriched = enrichProposalWithConstructionPlans(document.meta, document.base_structure, solved, {
    preserveManualMep: false,
  }).proposal;

  return enriched;
}

/**
 * Generates 1 or 3 constructible BIM proposals using single-pass CoT spatial planning,
 * followed by deterministic ergonomic solving and construction-plan enrichment.
 * Any remaining audit alerts are surfaced in the UI for interactive manual adjustment.
 */
export async function runCotSpatialPlanning(params: {
  document: BimDocument;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  proposalCount?: 1 | 3;
  plannerEngine?: PlannerEngineVersion;
  visionAdapter?: VisionAdapter;
  onProgress?: (msg: string) => void;
  onStageChange?: PlannerV2StageCallback;
}): Promise<DesignProposal[]> {
  const {
    document,
    clientBrief,
    runtime,
    proposalCount = 1,
    plannerEngine,
    visionAdapter,
    onProgress,
    onStageChange,
  } = params;

  if (resolvePlannerEngineVersion(plannerEngine) === 'v2') {
    const v2Result = await runSpatialPlanningV2({
      document,
      clientBrief,
      runtime,
      visionAdapter,
      onProgress,
      onStageChange,
    });
    return v2Result.proposals;
  }

  onStageChange?.('cot_planning', 'running', '正在执行 CoT 空间规划与人体工学推理...');
  const ctx = buildBaseContextSummary(document);
  const uniqueSingleId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const directions =
    proposalCount === 1
      ? [{ ...SINGLE_PROPOSAL_DIRECTION, id: uniqueSingleId }]
      : THREE_PROPOSAL_DIRECTIONS;

  onProgress?.(
    proposalCount === 1
      ? `正在调用「${runtime.model}」执行 CoT 空间规划与人体工学推理...`
      : `正在并发调用「${runtime.model}」生成 3 套互斥 CoT 空间规划方案...`
  );

  let completedCount = 0;
  const settled = await Promise.allSettled(
    directions.map(async (direction) => {
      const proposal = await generateAndSolveSingleProposal({
        document,
        ctx,
        clientBrief,
        runtime,
        direction,
        onProgress: (msg) => {
          if (proposalCount === 1) {
            onProgress?.(msg);
          } else {
            onProgress?.(`[已完成 ${completedCount}/${directions.length}] ${msg}`);
          }
        },
      });
      completedCount += 1;
      onProgress?.(
        `已完成 ${completedCount}/${directions.length} 套方案（${proposal.proposal_name}）`
      );
      return proposal;
    })
  );

  const finalProposals: DesignProposal[] = [];
  let firstError: unknown = null;
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      finalProposals.push(outcome.value);
    } else if (!firstError) {
      firstError = outcome.reason;
    }
  }

  if (finalProposals.length === 0) {
    onStageChange?.('cot_planning', 'failed', '模型未返回有效的设计方案数据');
    throw firstError instanceof Error
      ? firstError
      : new Error('模型未返回有效的设计方案数据');
  }

  onStageChange?.('cot_planning', 'completed', `已生成 ${finalProposals.length} 套空间布局方案`);
  onStageChange?.('construction_sync', 'completed', '已完成施工图深化与合规校核');
  return finalProposals;
}
