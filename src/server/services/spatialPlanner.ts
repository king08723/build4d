import { Type, type Schema } from '@google/genai';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import {
  analyzeRoomUsableWalls,
  computeRoomClearBoxes,
  enforceAndSolveProposal,
} from '../../lib/ergonomicSolver';
import { enrichProposalWithConstructionPlans } from '../../lib/constructionSync';
import { runUnifiedAudit } from '../../lib/rules/unifiedAuditEngine';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import type { ResolvedSlotRuntime } from '../providers/types';

const PROPOSAL_ITEM_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    proposal_id: { type: Type.STRING },
    proposal_name: { type: Type.STRING },
    design_rationale: { type: Type.STRING },
    planning_notes: { type: Type.STRING, nullable: true },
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

export const PROPOSALS_OPENAI_JSON_HINT = `【输出 JSON 契约（必须严格只输出单个合法 JSON 对象，字段名不可变更）】
{
  "design_proposals": [
    {
      "proposal_id": "prop_a",
      "proposal_name": "方案A：保守稳健优化型",
      "planning_notes": "逐房间校验净空、动线>=800mm与门窗避让推理结论",
      "design_rationale": "设计说明",
      "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
      "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
      "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
      "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
    }
  ]
}`;

export const SINGLE_PROPOSAL_OPENAI_JSON_HINT = `【输出 JSON 契约（必须严格只输出单个合法 JSON 对象，字段名不可变更）】
{
  "proposal": {
    "proposal_id": "prop_a",
    "proposal_name": "方案A：保守稳健优化型",
    "planning_notes": "逐房间校验净空、动线>=800mm与门窗避让推理结论",
    "design_rationale": "设计说明",
    "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
    "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
    "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
    "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
  }
}`;

export { PROPOSAL_ITEM_GEMINI_SCHEMA };

interface ProposalDirectionSpec {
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

function buildBaseContextSummary(document: BimDocument): {
  availableBlocks: string;
  demolishableWallIds: string;
  loadBearingWallIds: string;
  roomClearSummary: string;
  openingSummary: string;
  mepSummary: string;
  compactBaseJson: string;
} {
  const availableBlocks = Object.values(CAD_BLOCK_LIBRARY)
    .map((b) => `${b.block_name} (${b.label}, ${b.defaultWidth}x${b.defaultDepth}mm)`)
    .join('\n');

  const demolishableWallIds = document.base_structure.walls
    .filter((w) => !w.is_load_bearing)
    .map((w) => `${w.id}: [${w.start.map(Math.round).join(',')}]->[${w.end.map(Math.round).join(',')}]`)
    .join('\n');

  const loadBearingWallIds = document.base_structure.walls
    .filter((w) => w.is_load_bearing)
    .map((w) => w.id)
    .join(', ');

  const roomClearBoxes = computeRoomClearBoxes(document.base_structure);
  const usableWallsMap = analyzeRoomUsableWalls(document.base_structure, null);
  const sideNameMap: Record<'north' | 'south' | 'east' | 'west', string> = {
    north: '北墙',
    south: '南墙',
    east: '东墙',
    west: '西墙',
  };

  const roomClearSummary = roomClearBoxes
    .map((r) => {
      const baseRoom = document.base_structure.rooms.find((br) => br.id === r.room_id);
      const adj = baseRoom?.adjacent_room_ids?.length
        ? `, 相邻: ${baseRoom.adjacent_room_ids.join(',')}`
        : '';
      const concaveNote = r.isConcave ? ' [L/T形房间主功能区，已剔除窄过道与外部凹陷区，严禁超出此主区]' : '';
      const walls = usableWallsMap.get(r.room_id) || [];
      const wallHints = walls
        .map((w) => {
          const axisLabel = w.side === 'north' || w.side === 'south' ? `Y=${w.innerCoord}` : `X=${w.innerCoord}`;
          const spanAxis = w.side === 'north' || w.side === 'south' ? 'X' : 'Y';
          const tags: string[] = [];
          if (w.usableForTallCabinet) tags.push(`实体无窗可贴柜/床头(rot=${w.backRotationDeg})`);
          else if (w.hasWindow) tags.push('含窗禁贴高柜');
          if (w.hasDoor) tags.push('含门禁堵门口');
          if (tags.length === 0) tags.push(`rot=${w.backRotationDeg}`);
          return `${sideNameMap[w.side]}(${axisLabel}, ${spanAxis}=${w.spanStart}..${w.spanEnd}, ${tags.join('/')})`;
        })
        .join('; ');
      const wallLine = wallHints ? `\n    墙面: ${wallHints}` : '';
      return `- ${r.room_id} (${r.label})${concaveNote}: 净空 X=[${r.clearMinX}, ${r.clearMaxX}] (宽 ${r.clearWidthMm}mm), Y=[${r.clearMinY}, ${r.clearMaxY}] (深 ${r.clearDepthMm}mm)${adj}${wallLine}`;
    })
    .join('\n');

  const wallMap = new Map(document.base_structure.walls.map((w) => [w.id, w]));
  const openingSummary = (document.base_structure.openings || [])
    .map((o) => {
      const hw = wallMap.get(o.wall_id);
      if (!hw) return '';
      const len = Math.max(1, Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]));
      const ux = (hw.end[0] - hw.start[0]) / len;
      const uy = (hw.end[1] - hw.start[1]) / len;
      const cx = Math.round(hw.start[0] + ux * (o.offset_from_start + o.width / 2));
      const cy = Math.round(hw.start[1] + uy * (o.offset_from_start + o.width / 2));
      return `- ${o.id} (${o.type}) on ${o.wall_id}, center=[${cx},${cy}], width=${Math.round(o.width)}mm, swing=${o.swing_dir || 'none'}`;
    })
    .filter(Boolean)
    .join('\n');

  const mepSummary = (document.base_structure.mep_nodes || [])
    .map((m) => `- ${m.id} (${m.type}): center=[${m.center.map(Math.round).join(',')}], radius=${Math.round(m.radius)}mm`)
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

async function generateAndSolveSingleProposal(params: {
  document: BimDocument;
  ctx: ReturnType<typeof buildBaseContextSummary>;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  direction: ProposalDirectionSpec;
  onProgress?: (msg: string) => void;
}): Promise<DesignProposal> {
  const { document, ctx, clientBrief, runtime, direction, onProgress } = params;

  const promptText = `你是一名资深室内方案总设计师与住宅 BIM 空间规划算法专家。
请基于以下已锁定的 2.5D BIM 原始结构基准数据与业主居住需求，先在 proposal.planning_notes 字段中完成简明【两步 CoT 空间推理】：
- CoT Step 1（人体工学与净空核算）：逐房间核对净宽/净深（mm）与门扇开启位置、立管位置，确保主过道净宽 >= 800mm、床周通道 >= 550mm、餐椅拉出净距 >= 750mm；如空间偏小则主动选用小尺寸图块。
- CoT Step 2（精确排布）：根据核算结果给出精确坐标、旋转角与拆改墙段。

本次请严格输出 **1 套** 指定方向的平面拆改与家具排布方案：
- proposal_id 固定为 "${direction.id}"
- proposal_name 固定为 "${direction.name}"
- 设计方向要求：${direction.brief}

【业主居住需求】
${clientBrief || '三口之家改善居住，注重客餐厅采光通透、充足储物空间、独立办公学习区以及合理的卫浴干湿分离。'}

【各房间扣除墙厚后的室内净空坐标与连通关系（严禁超出）】
${ctx.roomClearSummary || '请严格参照 base_structure.rooms 内部坐标并向内收缩 150mm 墙厚'}

【原始门窗位置与开启方向（严禁阻挡门扇开启与窗前采光）】
${ctx.openingSummary || '无'}

【不可移位管井与立管坐标】
${ctx.mepSummary || '无'}

【结构与几何排布硬性红线（严禁违反）】
1. 承重墙列表（绝对禁止出现在 demolished_walls 中，也严禁在承重墙上开新洞）：${ctx.loadBearingWallIds || '无'}
2. 允许拆除的非承重墙列表（只能从以下 wall_id 中选择）：
${ctx.demolishableWallIds || '无'}
3. 坐便器 TOILET_STD 距排污立管 sewage_stack <= 1500mm；灶具距烟道 flue <= 3500mm；洗手台/洗衣机距排水点 <= 3500mm。
4. insert_point 为家具【几何中心点 [cx, cy]】，rotation_deg 仅用 0/90/180/270；当 rotation_deg=0 或 180 时占用 [cx±width/2, cy±depth/2]，rotation_deg=90 或 270 时宽高互换。
5. 局部坐标系与靠墙约定（严禁搞反）：局部 -Y 为家具背面/靠墙面，局部 +Y 为正面/开门站立面。因此 rotation_deg=0 背靠北墙(-Y)、90 背靠东墙(+X)、180 背靠南墙(+Y)、270 背靠西墙(-X)。
6. 高柜与靠墙家具贴墙硬约束：衣柜(WARDROBE)、书柜、餐边柜、鞋柜、电视柜、冰箱、厨柜、床头(BED)必须紧贴对应房间的【实体无窗墙面】（距墙内壁 20~50mm），严禁悬空摆在房间中央，严禁高柜遮挡窗户/飘窗，严禁任何家具侵入房门/卫生间门扇开启区；床头柜(NIGHTSTAND)必须紧贴同房间床头左右两侧（距床边 40~80mm）。
7. 客餐厅(LDK)分区约束：客餐厅家具必须全部落在主功能区净空内（严禁把沙发/餐桌塞入窄走廊或凹陷隔壁房间）；客厅组（沙发+茶几+电视柜，沙发与电视柜对向、茶几居中）与餐厅组（餐桌+餐边柜）必须清晰分区，两组家具边缘净距 >= 1000mm。
8. 主通行过道净宽必须 >= 800mm；冰箱/洗衣机/衣柜/浴室柜正面（局部 +Y 朝向）留出 >= 650mm 站立开门空间。
9. furniture_blocks.block_name 必须严格从以下标准图块库选用：
${ctx.availableBlocks}

【原始结构基准 JSON（精简几何版）】
${ctx.compactBaseJson}`;

  const res = await defaultVisionAdapter.invokeStructuredJson<{
    proposal?: DesignProposal;
    design_proposals?: DesignProposal[];
  }>(runtime, {
    promptText,
    geminiSchema: SINGLE_PROPOSAL_GEMINI_SCHEMA,
    openaiJsonHint: SINGLE_PROPOSAL_OPENAI_JSON_HINT,
    thinkingMode: 'off',
    maxTokens: 16384,
    progressLabel: `正在生成${direction.name}`,
    onProgress,
  });

  const rawProp = res.data.proposal || res.data.design_proposals?.[0];
  if (!rawProp) {
    throw new Error(`模型未返回有效的「${direction.name}」数据`);
  }

  const normalizedRaw: DesignProposal = {
    ...rawProp,
    proposal_id: rawProp.proposal_id || direction.id,
    proposal_name: rawProp.proposal_name || direction.name,
  };

  const solved = enforceAndSolveProposal(document.base_structure, normalizedRaw);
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
  let enriched = enrichProposalWithConstructionPlans(document.meta, document.base_structure, solved, {
    preserveManualMep: false,
  }).proposal;

  const audit = runUnifiedAudit(document, enriched, { includeBlueChecklist: false });
  if (audit.redCount > 0) {
    onProgress?.(`方案「${enriched.proposal_name}」检测到 ${audit.redCount} 项红色碰撞，正在执行定向自修复...`);
    const seenIssueKeys = new Set<string>();
    const redIssues = audit.issues
      .filter((iss) => iss.severity === 'red')
      .filter((iss) => {
        const key = `${iss.ruleCode}:${iss.title}:${iss.detail}`;
        if (seenIssueKeys.has(key)) return false;
        seenIssueKeys.add(key);
        return true;
      })
      .slice(0, 24)
      .map((iss) => `- [${iss.ruleCode}] ${iss.title}: ${iss.detail}`)
      .join('\n');

    try {
      const repairRes = await defaultVisionAdapter.invokeStructuredJson<{ proposal?: DesignProposal }>(
        runtime,
        {
          promptText: `以下空间方案在 BIM 硬碰撞审计中存在 ${audit.redCount} 处红色违规，请仅微调违规家具的坐标、尺寸规格（可换小号图块）或旋转角以彻底消除碰撞，严禁将高柜/衣柜/床头推离实体墙或推向门窗，保持其余合理布局不变：
【红色违规清单】
${redIssues}
【各房间主功能区净空与可用实体墙（严禁超出主区或遮挡门窗）】
${ctx.roomClearSummary}
【原始门窗位置与开启方向（严禁阻挡门扇开启与窗前采光）】
${ctx.openingSummary || '无'}
【朝向与靠墙规则】
- 局部 -Y 为背面/靠墙面：rotation_deg=0 背靠北墙(-Y)、90 背靠东墙(+X)、180 背靠南墙(+Y)、270 背靠西墙(-X)。
- 衣柜/餐边柜/电视柜/床头必须紧贴无窗实体墙；客餐厅沙发组与餐桌组净距 >= 1000mm；床头柜紧贴床头两侧。
【待修复方案 JSON】
${JSON.stringify({
  proposal_id: enriched.proposal_id,
  proposal_name: enriched.proposal_name,
  design_rationale: enriched.design_rationale,
  demolished_walls: enriched.demolished_walls,
  new_walls: enriched.new_walls,
  new_openings: enriched.new_openings,
  furniture_blocks: enriched.furniture_blocks,
})}`,
          geminiSchema: SINGLE_PROPOSAL_GEMINI_SCHEMA,
          openaiJsonHint: SINGLE_PROPOSAL_OPENAI_JSON_HINT,
          thinkingMode: 'off',
          maxTokens: 16384,
          progressLabel: `正在定向修复${direction.name}`,
        }
      );
      if (repairRes.data.proposal) {
        const repairedSolved = enforceAndSolveProposal(document.base_structure, repairRes.data.proposal);
        enriched = enrichProposalWithConstructionPlans(
          document.meta,
          document.base_structure,
          repairedSolved,
          { preserveManualMep: false }
        ).proposal;
      }
    } catch {
      // Keep solved proposal if optional repair fails
    }
  }

  return enriched;
}

/**
 * Generates 1 or 3 constructible BIM proposals using CoT spatial planning,
 * followed by deterministic ergonomic solving + UnifiedAuditEngine check + 1 targeted self-repair pass if red clashes remain.
 * For 3 proposals, runs 3 mutually exclusive directions in parallel to avoid single-request output truncation and long latency.
 */
export async function runCotSpatialPlanning(params: {
  document: BimDocument;
  clientBrief?: string;
  runtime: ResolvedSlotRuntime;
  proposalCount?: 1 | 3;
  onProgress?: (msg: string) => void;
}): Promise<DesignProposal[]> {
  const { document, clientBrief, runtime, proposalCount = 3, onProgress } = params;
  const ctx = buildBaseContextSummary(document);
  const directions = proposalCount === 1 ? [SINGLE_PROPOSAL_DIRECTION] : THREE_PROPOSAL_DIRECTIONS;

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
    throw firstError instanceof Error
      ? firstError
      : new Error('模型未返回有效的设计方案数据');
  }

  return finalProposals;
}
