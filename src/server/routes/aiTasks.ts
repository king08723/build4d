import crypto from 'crypto';
import { Router } from 'express';
import { Type, type Schema } from '@google/genai';
import {
  type BimDocument,
  type DesignProposal,
} from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import type { ModelSlotId } from '../../shared/modelConfig';
import { rectifyBimDocument } from '../../lib/floorplanRectifier';
import { computeRoomClearBoxes, enforceAndSolveProposal } from '../../lib/ergonomicSolver';
import { enrichProposalWithConstructionPlans } from '../../lib/constructionSync';
import { DEFAULT_DXF_OPTIONS, exportBimToDxf } from '../../lib/dxfExporter';
import { type AppDatabase, StorageError, type SaveProjectRenderInput } from '../db';
import {
  LlmError,
  type ResolvedSlotRuntime,
  formatLlmError,
  invokeGeminiStructuredJson,
  invokeImageRender,
  invokeOpenAiStructuredJson,
  resolveSlotRuntimeConfig,
} from '../llmRouter';
import { preprocessFloorplanImage } from '../services/imagePreprocessor';
import {
  type AuthedRequest,
  HttpTaskError,
  createRequireAuth,
  sendErrorResponse,
} from './common';

type AsyncJobStatus = 'running' | 'completed' | 'failed';

interface AsyncJob {
  id: string;
  userId: string;
  kind:
    | 'parse-floorplan'
    | 'generate-proposals'
    | 'generate-render'
    | 'generate-design-plans'
    | 'joint-parse-proposal';
  status: AsyncJobStatus;
  progress: string;
  createdAt: number;
  updatedAt: number;
  result?: unknown;
  error?: string;
  errorStatus?: number;
  errorCode?: string;
  errorSlot?: ModelSlotId;
}

const JOB_TTL_MS = 15 * 60 * 1000;
const RENDER_COMPLETED_TTL_MS = 2 * 60 * 1000;
const asyncJobs = new Map<string, AsyncJob>();

function pruneExpiredJobs() {
  const now = Date.now();
  for (const [id, job] of asyncJobs.entries()) {
    const ttl =
      job.kind === 'generate-render' && job.status !== 'running'
        ? RENDER_COMPLETED_TTL_MS
        : JOB_TTL_MS;
    if (now - job.updatedAt > ttl) {
      asyncJobs.delete(id);
    }
  }
}

function getMaxConcurrentJobs(): number {
  const parsed = Number(process.env.USER_MAX_CONCURRENT_JOBS);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : 2;
}

function countUserRunningJobs(userId: string): number {
  pruneExpiredJobs();
  let count = 0;
  for (const job of asyncJobs.values()) {
    if (job.userId === userId && job.status === 'running') {
      count += 1;
    }
  }
  return count;
}

function createAsyncJob(
  userId: string,
  kind: AsyncJob['kind'],
  initialProgress: string
): AsyncJob {
  pruneExpiredJobs();
  const now = Date.now();
  const job: AsyncJob = {
    id: crypto.randomUUID(),
    userId,
    kind,
    status: 'running',
    progress: initialProgress,
    createdAt: now,
    updatedAt: now,
  };
  asyncJobs.set(job.id, job);
  return job;
}

function attachJobError(job: AsyncJob, err: unknown) {
  job.status = 'failed';
  if (err instanceof HttpTaskError || err instanceof LlmError) {
    job.errorStatus = err.status;
    job.error = err.message;
    job.errorCode = err.code;
    job.errorSlot = err.slot;
  } else if (err instanceof StorageError) {
    job.errorStatus = err.status;
    job.error = err.message;
    job.errorCode = err.code;
  } else {
    const formatted = formatLlmError(err);
    job.errorStatus = formatted.status;
    job.error = formatted.message;
    job.errorCode = formatted.code;
    job.errorSlot = formatted.slot;
  }
  job.updatedAt = Date.now();
}

function enforceUserConcurrencyLimit(userId: string) {
  const maxConcurrent = getMaxConcurrentJobs();
  if (countUserRunningJobs(userId) >= maxConcurrent) {
    throw new HttpTaskError(
      429,
      `当前同时进行的 AI 任务已达上限（最多 ${maxConcurrent} 个），请等待现有任务完成后再试。`
    );
  }
}

// ---- Payloads ----

interface ParseFloorplanPayload {
  imageBase64?: string;
  mimeType?: string;
  targetTotalWidthMm?: number;
  cvHints?: {
    widthPx: number;
    heightPx: number;
    aspectRatio: number;
    solidBlackRatio: number;
    detectedVerticalAxesNorm: number[];
    detectedHorizontalAxesNorm: number[];
  };
  projectName?: string;
}

interface GenerateProposalsPayload {
  document?: BimDocument;
  clientBrief?: string;
}

interface GenerateDesignPlansPayload {
  originalImageBase64?: string;
  originalMimeType?: string;
  document?: BimDocument;
  clientBrief?: string;
  count?: number;
}

interface JointParseProposalPayload {
  originalImageBase64?: string;
  originalMimeType?: string;
  designPlanImageBase64?: string;
  designPlanMimeType?: string;
  designPlanImageUrl?: string;
  document?: BimDocument;
  proposalId?: string;
  proposalName?: string;
  clientBrief?: string;
}

interface GenerateRenderPayload {
  promptText?: string;
  roomLabel?: string;
  styleLabel?: string;
  lightingLabel?: string;
  aspectRatio?: '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16';
  imageSize?: '1K' | '2K' | '4K';
  clayImageBase64?: string;
  clayMimeType?: string;
  referenceImageBase64?: string;
  referenceMimeType?: string;
  editMode?: 'generate' | 'inpaint';
  sourceImageBase64?: string;
  sourceMimeType?: string;
  maskGuideImageBase64?: string;
  maskGuideMimeType?: string;
}

// ---- Schemas ----

export const FLOORPLAN_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    meta: {
      type: Type.OBJECT,
      properties: {
        unit: { type: Type.STRING },
        north_angle_deg: { type: Type.NUMBER },
        usable_area_m2: { type: Type.NUMBER },
        scale_mm_per_px: { type: Type.NUMBER },
        slab_height_mm: { type: Type.NUMBER, nullable: true },
        floor_buildup_mm: { type: Type.NUMBER, nullable: true },
      },
      required: ['unit', 'north_angle_deg', 'usable_area_m2', 'scale_mm_per_px'],
    },
    base_structure: {
      type: Type.OBJECT,
      properties: {
        walls: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              start: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              end: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              thickness: { type: Type.NUMBER },
              is_load_bearing: { type: Type.BOOLEAN },
              demolishable: { type: Type.BOOLEAN },
            },
            required: ['id', 'start', 'end', 'thickness', 'is_load_bearing', 'demolishable'],
          },
        },
        openings: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              wall_id: { type: Type.STRING },
              type: { type: Type.STRING },
              offset_from_start: { type: Type.NUMBER },
              width: { type: Type.NUMBER },
              height: { type: Type.NUMBER, nullable: true },
              sill_height_ld: { type: Type.NUMBER, nullable: true },
              swing_dir: { type: Type.STRING, nullable: true },
            },
            required: ['id', 'wall_id', 'type', 'offset_from_start', 'width'],
          },
        },
        beams: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              start: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              end: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              width_lk: { type: Type.NUMBER },
              height_lg: { type: Type.NUMBER },
            },
            required: ['id', 'start', 'end', 'width_lk', 'height_lg'],
          },
        },
        mep_nodes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              type: { type: Type.STRING },
              center: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              radius: { type: Type.NUMBER },
              movable: { type: Type.BOOLEAN },
            },
            required: ['id', 'type', 'center', 'radius', 'movable'],
          },
        },
        rooms: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              original_label: { type: Type.STRING },
              polygon: {
                type: Type.ARRAY,
                items: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              },
              elevation_mm: { type: Type.NUMBER, nullable: true },
              adjacent_room_ids: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['id', 'original_label', 'polygon', 'adjacent_room_ids'],
          },
        },
      },
      required: ['walls', 'openings', 'beams', 'mep_nodes', 'rooms'],
    },
  },
  required: ['meta', 'base_structure'],
};

export const FLOORPLAN_OPENAI_JSON_HINT = `【输出 JSON 契约（必须严格只输出单个合法 JSON 对象，字段名不可变更）】
{
  "meta": {
    "unit": "mm",
    "north_angle_deg": 0,
    "usable_area_m2": 88.5,
    "scale_mm_per_px": 12.0,
    "slab_height_mm": null,
    "floor_buildup_mm": null
  },
  "base_structure": {
    "walls": [{ "id": "W1", "start": [0,0], "end": [3600,0], "thickness": 240, "is_load_bearing": true, "demolishable": false }],
    "openings": [{ "id": "O1", "wall_id": "W1", "type": "window|bay_window|door|entry_door|sliding_door", "offset_from_start": 600, "width": 1500, "height": null, "sill_height_ld": null, "swing_dir": null }],
    "beams": [{ "id": "B1", "start": [0,3600], "end": [4200,3600], "width_lk": 240, "height_lg": 450 }],
    "mep_nodes": [{ "id": "M1", "type": "flue|sewage_stack|water_riser|floor_drain|ac_hole|gas_meter|main_water_valve", "center": [1200,800], "radius": 180, "movable": false }],
    "rooms": [{ "id": "R1", "original_label": "客厅", "polygon": [[0,0],[4200,0],[4200,3600],[0,3600]], "elevation_mm": 0, "adjacent_room_ids": ["R2"] }]
  }
}`;

const PROPOSAL_ITEM_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    proposal_id: { type: Type.STRING },
    proposal_name: { type: Type.STRING },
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

const PROPOSALS_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    design_proposals: {
      type: Type.ARRAY,
      items: PROPOSAL_ITEM_GEMINI_SCHEMA,
    },
  },
  required: ['design_proposals'],
};

const SINGLE_PROPOSAL_GEMINI_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    proposal: PROPOSAL_ITEM_GEMINI_SCHEMA,
  },
  required: ['proposal'],
};

const PROPOSALS_OPENAI_JSON_HINT = `【输出 JSON 契约（必须严格只输出单个合法 JSON 对象，包含 3 套方案，字段名不可变更）】
{
  "design_proposals": [
    {
      "proposal_id": "prop_a",
      "proposal_name": "方案A：保守稳健优化型",
      "design_rationale": "设计说明",
      "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
      "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
      "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
      "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
    }
  ]
}`;

const SINGLE_PROPOSAL_OPENAI_JSON_HINT = `【输出 JSON 契约（必须严格只输出单个合法 JSON 对象，字段名不可变更）】
{
  "proposal": {
    "proposal_id": "prop_joint_1",
    "proposal_name": "彩平联解析方案",
    "design_rationale": "对齐原骨架与彩平图解析得到的拆改与家具排布",
    "alignment_confidence": 0.92,
    "demolished_walls": [{ "wall_id": "W3", "segment": [[1200,2400],[3600,2400]] }],
    "new_walls": [{ "id": "NW1", "start": [1800,2400], "end": [1800,3600], "thickness": 120, "material": "light_brick" }],
    "new_openings": [{ "id": "NO1", "wall_id": "NW1", "type": "door", "offset_from_start": 200, "width": 850, "height": 2100, "sill_height_ld": 0, "swing_dir": "left_in" }],
    "furniture_blocks": [{ "block_name": "SOFA_3SEAT_2400", "room_id": "R1", "insert_point": [2400,1800], "rotation_deg": 0, "width": 2400, "depth": 950 }]
  }
}`;

// ---- Step A: Zero-Intervention Preprocess + Skeleton Extraction ----

async function runParseFloorplanTask(
  body: ParseFloorplanPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void
) {
  const { imageBase64, mimeType, targetTotalWidthMm, cvHints, projectName } = body;
  if (!imageBase64 || !mimeType) {
    throw new HttpTaskError(400, '缺少户型位图数据（imageBase64 / mimeType）');
  }

  onProgress?.('正在执行服务端全自动透视拉平、纠偏与去阴影预处理...');
  const pre = await preprocessFloorplanImage({
    imageBase64,
    mimeType,
    fallbackDims: { widthPx: cvHints?.widthPx, heightPx: cvHints?.heightPx },
  });

  const effectiveAspect = pre.aspectRatio || cvHints?.aspectRatio || 1.3;
  const effectiveVAxes = pre.detectedVerticalAxesNorm.length
    ? pre.detectedVerticalAxesNorm
    : cvHints?.detectedVerticalAxesNorm || [];
  const effectiveHAxes = pre.detectedHorizontalAxesNorm.length
    ? pre.detectedHorizontalAxesNorm
    : cvHints?.detectedHorizontalAxesNorm || [];
  const effectiveSolidBlack = pre.solidBlackRatio || cvHints?.solidBlackRatio || 0;

  const hasUserWidth = Boolean(targetTotalWidthMm && targetTotalWidthMm >= 3000);
  const estimatedWidthMm = hasUserWidth ? targetTotalWidthMm! : 11500;
  const estimatedHeightMm = Math.round(estimatedWidthMm / Math.max(0.5, effectiveAspect));

  const scaleInstruction = hasUserWidth
    ? `- 用户已指定外围总宽约 ${estimatedWidthMm} mm（结合宽高比 ${effectiveAspect}，总进深约 ${estimatedHeightMm} mm），请严格按此真实尺度输出所有墙体毫米坐标。`
    : `- 图像宽高比：${effectiveAspect}（图像尺寸 ${pre.widthPx}×${pre.heightPx}px，输入类型识别为 ${pre.sourceType}）。请**优先读取原图上印刷的真实尺寸数字（单位 mm，如 3600、4200、12600 等）**作为坐标系比例尺；若原图无任何尺寸标注，请按中国住宅建筑标准开间模数合理推算（客厅开间通常 3600~4500mm，主卧开间 3200~3800mm，次卧 2700~3300mm，卫生间短边 1600~2200mm，厨房 1800~2600mm，入户门宽 900~1000mm，室内门宽 800~900mm），切勿压缩户型真实比例。`;

  const promptText = `你是一名资深住宅 BIM 架构师与计算机视觉解析工程师。
请仔细分析这张经过自动拉平与去阴影预处理的室内原始户型平面图，输出严格符合 2.5D BIM JSON 规范的结构化建筑拓扑数据。

已知先验信息：
${scaleInstruction}
- 预检垂直主轴归一化坐标 (0~1)：${JSON.stringify(effectiveVAxes)}
- 预检水平主轴归一化坐标 (0~1)：${JSON.stringify(effectiveHAxes)}
- 实心黑色承重区域像素占比：${effectiveSolidBlack}

严格工程解析与溯源原则（宁缺毋滥，严禁幻觉捏造）：
1. 坐标系单位为毫米 (mm)，左上角为原点 [0, 0]，X 向右递增，Y 向下递增。
2. 基准层高与找平（meta.slab_height_mm, meta.floor_buildup_mm）：仅当原图明确标注了层高/梁下净高/地暖找平厚度时填入真实毫米值；若原图未标注，请填 null（系统将自动挂国标默认兜底值并标记 estimated）。
3. 墙体（walls）：
   - 区分实心黑色承重墙/外墙（is_load_bearing: true, demolishable: false, thickness 取 200 或 240）与空心双线非承重隔墙（is_load_bearing: false, demolishable: true, thickness 取 120 或 100）。
   - 所有墙体必须尽量横平竖直（0°/90°），首尾相接形成闭合空间。
4. 门窗洞口（openings）：必须挂载到对应 wall_id 上，识别 window / bay_window / door / entry_door / sliding_door，填写准确的 offset_from_start、width 与 swing_dir；height 与 sill_height_ld 仅在图面有明确 CH/MH/LD 标注时填写实测值，未标注请填 null。
5. 结构梁（beams）：**仅识别原图明确绘制的虚线梁位及 LK/LG 截面参数；若原图未标注任何梁位，beams 必须返回空数组 []，绝对禁止凭空臆造或推断横梁**。
6. 管井与隐蔽设施节点（mep_nodes）：准确识别图面明确可见的厨房烟道（flue）、卫生间排污立管（sewage_stack）、给水立管（water_riser）、地漏（floor_drain）、空调孔（ac_hole）、燃气表（gas_meter）、总水阀（main_water_valve），movable 一律为 false；未标出的不要臆造。
7. 房间多边形（rooms）：为每个独立功能空间输出闭合顶点 polygon 与中文 original_label（如 客厅、餐厅、主卧、次卧、厨房、卫生间、阳台、玄关、书房、储物间等）；仅在图面有明确地面标高/下沉数字标注（如 -40、-350、+100）时填入 elevation_mm，未标注填 0 或 null。`;

  onProgress?.(`正在调用「${runtime.model}」进行视觉识图与渐进式拓扑抽取...`);

  const rawText =
    runtime.protocol === 'gemini'
      ? await invokeGeminiStructuredJson({
          runtime,
          promptText,
          image: { base64: pre.rectifiedImageBase64, mimeType: pre.mimeType },
          geminiSchema: FLOORPLAN_GEMINI_SCHEMA,
          progressLabel: '正在输出 BIM 墙体结构数据',
          onProgress,
        })
      : await invokeOpenAiStructuredJson({
          runtime,
          promptText,
          image: { base64: pre.rectifiedImageBase64, mimeType: pre.mimeType },
          openaiJsonHint: FLOORPLAN_OPENAI_JSON_HINT,
          progressLabel: '正在输出 BIM 墙体结构数据',
          onProgress,
        });

  if (!rawText) {
    throw new HttpTaskError(502, '模型未返回结构化解析结果');
  }

  onProgress?.('正在执行正交规整、渐进式溯源标注与等比配准...');
  let parsed: BimDocument;
  try {
    parsed = JSON.parse(rawText) as BimDocument;
  } catch {
    throw new HttpTaskError(502, '模型返回的户型 JSON 格式无法解析，建议更换视觉能力更强的模型后重试');
  }
  if (!parsed?.base_structure?.walls || parsed.base_structure.walls.length < 3) {
    throw new HttpTaskError(
      422,
      '未能从该图片中识别出完整墙体结构，请上传清晰的户型平面图（CAD / 拍照 / 手绘均可）后重试。'
    );
  }

  parsed.meta = {
    ...parsed.meta,
    unit: 'mm',
    project_name: projectName || '上传户型解析工程',
    baseline_locked: false,
  };
  parsed.design_proposals = [];

  const { doc: rectifiedDoc, stats } = rectifyBimDocument(parsed, targetTotalWidthMm, {
    imageWidthPx: pre.widthPx,
    imageHeightPx: pre.heightPx,
    sourceType: pre.sourceType,
    autoRectified: pre.autoRectified,
    boundingBoxNorm: pre.boundingBoxNorm,
  });

  return {
    document: rectifiedDoc,
    stats,
    preprocessMeta: {
      sourceType: pre.sourceType,
      autoRectified: pre.autoRectified,
      skewAngleDeg: pre.skewAngleDeg,
      perspectiveCorrected: pre.perspectiveCorrected,
      deshadowApplied: pre.deshadowApplied,
      widthPx: pre.widthPx,
      heightPx: pre.heightPx,
    },
    rectifiedImageDataUrl: `data:${pre.mimeType};base64,${pre.rectifiedImageBase64}`,
  };
}

// ---- Step B: Generate 1~N Colored 2D Floorplan Design Images ----

const DESIGN_PLAN_DIRECTIONS = [
  {
    id: 'plan_a',
    name: '方案A：保守稳健收纳型',
    focus: '最小拆改，严格保留原有格局边界，优化动线流畅度与全屋通顶收纳柜排布',
  },
  {
    id: 'plan_b',
    name: '方案B：LDK 客餐厨一体开放型',
    focus: '适度拆除可拆非承重隔墙，放大客餐厨公共社交区采光与岛台互动',
  },
  {
    id: 'plan_c',
    name: '方案C：居住品质升级型',
    focus: '强调卫浴干湿分离、主卧套房衣帽间或独立灵活书房布局',
  },
];

async function runGenerateDesignPlanImagesTask(
  body: GenerateDesignPlansPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void
) {
  const { originalImageBase64, originalMimeType, document, clientBrief } = body;
  if (!originalImageBase64) {
    throw new HttpTaskError(400, '缺少拉平后的原始户型底图（originalImageBase64）');
  }
  const cleanOrig = normalizeOptionalBase64Image(
    originalImageBase64,
    originalMimeType,
    'image/jpeg',
    '原始户型底图'
  );
  if (!cleanOrig.base64) {
    throw new HttpTaskError(400, '原始户型底图 Base64 为空');
  }

  const count = Math.max(1, Math.min(3, Math.round(Number(body.count) || 1)));
  const directions = DESIGN_PLAN_DIRECTIONS.slice(0, count);
  const roomSummary = (document?.base_structure?.rooms || [])
    .map((r) => r.original_label)
    .filter(Boolean)
    .join('、');

  const aspectRatio: '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16' = (() => {
    const reg = document?.meta?.registration;
    if (!reg || !reg.imageHeightPx) return '4:3';
    const r = reg.imageWidthPx / reg.imageHeightPx;
    if (r >= 1.55) return '16:9';
    if (r >= 1.38) return '3:2';
    if (r >= 1.15) return '4:3';
    if (r >= 0.85) return '1:1';
    return '3:4';
  })();

  const plans: Array<{
    planId: string;
    planName: string;
    directionFocus: string;
    imageBase64: string;
    mimeType: string;
    imageDataUrl: string;
  }> = [];

  for (let i = 0; i < directions.length; i++) {
    const dir = directions[i];
    onProgress?.(`正在生成第 ${i + 1}/${directions.length} 张 2D 平面设计彩平图（${dir.name}）...`);
    const promptText = `你是一名顶级住宅室内建筑师。请严格以输入图像中的原始户型外轮廓、黑色实心承重墙、外窗位置与卫生间/厨房管井位置为绝对基准，绘制一张**正投影 2D 建筑平面布置彩平图（Top-down 2D Architectural Colored Floorplan）**。
【本方案设计方向】${dir.name}：${dir.focus}
【业主需求】${clientBrief || '三口之家改善居住，注重采光通透、动线合理与充足储物空间。'}
${roomSummary ? `【原始主要功能区】${roomSummary}` : ''}
【严格制图约束】
1. 必须保持与原图 100% 一致的视角（纯正顶视 2D 平面图，严禁斜视角或 3D 透视）、相同的长宽比例与外墙轮廓，严禁移动或拆除原图实心黑色承重墙、外窗与公共管井。
2. 清晰绘制所有家具俯视图（沙发、茶几、电视柜、餐桌椅、双人床/单人床、衣柜、橱柜台面、洗手台、马桶、淋浴房、书桌）与明确清晰的门扇开启弧线。
3. 使用建筑事务所专业彩平图配色：浅暖木地板/柔光石材地砖肌理，黑色粗实线承重墙，清晰白底与柔和投影，图面干净无多余水印和乱码文字。`;

    const rendered = await invokeImageRender({
      runtime,
      promptText,
      images: [{ base64: cleanOrig.base64, mimeType: cleanOrig.mimeType || 'image/jpeg' }],
      aspectRatio,
      imageSize: '2K',
      editMode: 'generate',
    });

    const outMime = rendered.mimeType || 'image/png';
    plans.push({
      planId: dir.id,
      planName: dir.name,
      directionFocus: dir.focus,
      imageBase64: rendered.imageBase64,
      mimeType: outMime,
      imageDataUrl: `data:${outMime};base64,${rendered.imageBase64}`,
    });
  }

  return { designPlans: plans };
}

// ---- Step C: Dual-Image Joint Alignment Parsing (Original Skeleton + 2D Design Plan -> Constructible BIM Proposal) ----

async function runJointParseProposalTask(
  body: JointParseProposalPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void
) {
  const { document, proposalId, proposalName, clientBrief } = body;
  if (!document?.base_structure) {
    throw new HttpTaskError(400, '缺少已锁定的原始结构基准数据（base_structure）');
  }

  const origImg = normalizeOptionalBase64Image(
    body.originalImageBase64,
    body.originalMimeType,
    'image/jpeg',
    '原始户型底图'
  );
  const planImg = normalizeOptionalBase64Image(
    body.designPlanImageBase64,
    body.designPlanMimeType,
    'image/png',
    '平面设计彩平图'
  );
  if (!origImg.base64 || !planImg.base64) {
    throw new HttpTaskError(400, '双图联解析需要同时提供原始户型图（图1）与 2D 平面设计图（图2）');
  }

  const availableBlocks = Object.values(CAD_BLOCK_LIBRARY)
    .map((b) => `${b.block_name} (${b.label}, ${b.defaultWidth}x${b.defaultDepth}mm)`)
    .join('\n');

  const demolishableWallIds = document.base_structure.walls
    .filter((w) => !w.is_load_bearing)
    .map((w) => `${w.id}: [${w.start.join(',')}]->[${w.end.join(',')}]`)
    .join('\n');

  const loadBearingWallIds = document.base_structure.walls
    .filter((w) => w.is_load_bearing)
    .map((w) => w.id)
    .join(', ');

  const roomClearBoxes = computeRoomClearBoxes(document.base_structure);
  const roomClearSummary = roomClearBoxes
    .map(
      (r) =>
        `- ${r.room_id} (${r.label}): 室内可用净空 X=[${r.clearMinX}, ${r.clearMaxX}] (净宽 ${r.clearWidthMm}mm), Y=[${r.clearMinY}, ${r.clearMaxY}] (净深 ${r.clearDepthMm}mm)`
    )
    .join('\n');

  const promptText = `你是一名资深住宅 BIM 架构师与双图视觉对齐解析专家。
你将同时看到两张图：
- **图 1**：已拉平并配准的原始户型结构骨架底图（对应下方已锁定的 base_structure 毫米坐标系）；
- **图 2**：基于该户型生成的 2D 平面设计彩平图。

请将【图 2】中的拆改墙体、新建隔墙、新开门洞与全部家具/洁具/定制柜精确对齐映射回【图 1】的毫米坐标系中，输出 1 套可施工的轻量化 BIM DesignProposal JSON，并评估双图对齐置信度 alignment_confidence（0~1）。

【方案标识】proposal_id="${proposalId || 'prop_joint_1'}", proposal_name="${proposalName || '双图联解析方案'}"
${clientBrief ? `【参考需求】${clientBrief}` : ''}

【各房间已扣除墙厚后的室内净空坐标范围】
${roomClearSummary || '请严格参照 base_structure.rooms 内部坐标'}

【严格结构红线（严禁违反）】
1. 承重墙列表（绝对禁止拆除，也禁止在承重墙上开新洞）：${loadBearingWallIds || '无'}
2. 允许拆除的非承重墙列表（只能从以下 wall_id 中选择，若为局部拆墙请在 segment 中给出精确的起止点坐标）：
${demolishableWallIds || '无'}
3. 排污立管（sewage_stack）与厨房烟道（flue）不可移位；马桶尽量距排污立管 <= 1500mm。
4. insert_point 必须是家具的【几何中心点 [cx, cy]】，rotation_deg 仅用 0/90/180/270，家具不得压墙或越界。
5. furniture_blocks.block_name 必须严格从以下标准图块库中选用：
${availableBlocks}

【已锁定的原始结构基准 JSON】
${JSON.stringify({ meta: document.meta, base_structure: document.base_structure })}`;

  onProgress?.(`正在调用「${runtime.model}」执行原始骨架 + 平面设计图双图对齐联解析...`);

  const images = [
    { base64: origImg.base64, mimeType: origImg.mimeType || 'image/jpeg' },
    { base64: planImg.base64, mimeType: planImg.mimeType || 'image/png' },
  ];

  const rawText =
    runtime.protocol === 'gemini'
      ? await invokeGeminiStructuredJson({
          runtime,
          promptText,
          images,
          geminiSchema: SINGLE_PROPOSAL_GEMINI_SCHEMA,
          progressLabel: '正在双图对齐解析 BIM 方案',
          onProgress,
        })
      : await invokeOpenAiStructuredJson({
          runtime,
          promptText,
          images,
          openaiJsonHint: SINGLE_PROPOSAL_OPENAI_JSON_HINT,
          progressLabel: '正在双图对齐解析 BIM 方案',
          onProgress,
        });

  if (!rawText) {
    throw new HttpTaskError(502, '双图联解析未返回有效方案数据');
  }

  onProgress?.('正在执行防碰撞自修复与施工深化同步...');
  let parsed: { proposal?: DesignProposal } & Partial<DesignProposal>;
  try {
    parsed = JSON.parse(rawText) as { proposal?: DesignProposal } & Partial<DesignProposal>;
  } catch {
    throw new HttpTaskError(502, '双图联解析返回的 JSON 无法解析，请重试');
  }

  const rawProposal: DesignProposal | undefined =
    parsed.proposal ||
    (parsed.furniture_blocks
      ? (parsed as DesignProposal)
      : undefined);

  if (!rawProposal) {
    throw new HttpTaskError(502, '双图联解析返回结构缺少 proposal 对象');
  }

  const normalizedRawProposal: DesignProposal = {
    proposal_id: rawProposal.proposal_id || proposalId || 'prop_joint_1',
    proposal_name: rawProposal.proposal_name || proposalName || '双图联解析方案',
    design_rationale: rawProposal.design_rationale || '由原始结构骨架与 2D 平面设计图双图对齐联解析生成',
    demolished_walls: Array.isArray(rawProposal.demolished_walls) ? rawProposal.demolished_walls : [],
    new_walls: Array.isArray(rawProposal.new_walls) ? rawProposal.new_walls : [],
    new_openings: Array.isArray(rawProposal.new_openings) ? rawProposal.new_openings : [],
    furniture_blocks: Array.isArray(rawProposal.furniture_blocks) ? rawProposal.furniture_blocks : [],
    alignment_confidence: rawProposal.alignment_confidence,
  };

  const solved = enforceAndSolveProposal(document.base_structure, normalizedRawProposal);
  const enriched = enrichProposalWithConstructionPlans(document.meta, document.base_structure, solved, {
    preserveManualMep: false,
  }).proposal;

  const finalProposal: DesignProposal = {
    ...enriched,
    design_plan_image_url:
      body.designPlanImageUrl || `data:${planImg.mimeType || 'image/png'};base64,${planImg.base64}`,
    alignment_confidence:
      typeof rawProposal.alignment_confidence === 'number' &&
      Number.isFinite(rawProposal.alignment_confidence)
        ? Math.max(0, Math.min(1, Number(rawProposal.alignment_confidence.toFixed(2))))
        : 0.85,
  };

  return { proposal: finalProposal };
}

// ---- Multi-Proposal BIM Planning ----

async function runGenerateProposalsTask(
  body: GenerateProposalsPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void
) {
  const { document, clientBrief } = body;
  if (!document || !document.base_structure) {
    throw new HttpTaskError(400, '缺少已锁定的原始结构基准数据（base_structure）');
  }

  const availableBlocks = Object.values(CAD_BLOCK_LIBRARY)
    .map((b) => `${b.block_name} (${b.label}, ${b.defaultWidth}x${b.defaultDepth}mm)`)
    .join('\n');

  const demolishableWallIds = document.base_structure.walls
    .filter((w) => !w.is_load_bearing)
    .map((w) => `${w.id}: [${w.start.join(',')}]->[${w.end.join(',')}]`)
    .join('\n');

  const loadBearingWallIds = document.base_structure.walls
    .filter((w) => w.is_load_bearing)
    .map((w) => w.id)
    .join(', ');

  const roomClearBoxes = computeRoomClearBoxes(document.base_structure);
  const roomClearSummary = roomClearBoxes
    .map(
      (r) =>
        `- ${r.room_id} (${r.label}): 室内可用净空 X=[${r.clearMinX}, ${r.clearMaxX}] (净宽 ${r.clearWidthMm}mm), Y=[${r.clearMinY}, ${r.clearMaxY}] (净深 ${r.clearDepthMm}mm)`
    )
    .join('\n');

  const promptText = `你是一名资深室内方案总设计师与住宅空间规划算法专家。
请基于以下已锁定的 2.5D BIM 原始结构基准数据与业主居住需求，并发输出 **3 套互斥且具明显差异化设计方向** 的平面拆改与家具排布方案：
- 方案A：保守稳健优化型（最小拆改，极致收纳与动线优化）
- 方案B：LDK 餐厨一体开放型（拆除合适非承重隔墙，放大公共采光社交区）
- 方案C：居住品质升级型（如干湿三分离 / 主卧套房衣帽间 / 灵活独立书房）

【业主居住需求】
${clientBrief || '三口之家改善居住，注重客餐厅采光通透、充足储物空间、独立办公学习区以及合理的卫浴干湿分离。'}

【各房间已扣除墙厚后的室内净空坐标范围（极重要，家具外轮廓严禁超出）】
${roomClearSummary || '请严格参照 base_structure.rooms 内部坐标并向内收缩 150mm 墙厚'}

【结构与几何排布硬性红线（严禁违反）】
1. 承重墙列表（绝对禁止出现在 demolished_walls 中，也严禁在承重墙上开新洞）：${loadBearingWallIds || '无'}
2. 允许拆除的非承重墙列表（只能从以下 wall_id 中选择）：
${demolishableWallIds || '无'}
3. 排污立管（sewage_stack）与厨房公共烟道（flue）不可移位：
   - 坐便器 TOILET_STD 中心点距最近排污立管必须 <= 1500mm；
   - 浴室柜 VANITY_*、洗衣机 WASHER_*、洗碗机 DISHWASHER_600 与橱柜水槽距最近排水立管/地漏尽量 <= 3500mm；
   - 厨房灶具橱柜距公共烟道 flue 尽量 <= 3500mm，确保排烟顺畅。
4. 家具与电器坐标及开门净区定义（极重要）：
   - insert_point 是家具的【几何中心点 [cx, cy]】（不是左上角！）。
   - 当 rotation_deg 为 0 或 180 时，家具占用的范围是 X:[cx - width/2, cx + width/2], Y:[cy - depth/2, cy + depth/2]。
   - 当 rotation_deg 为 90 或 270 时，宽高互换，占用范围是 X:[cx - depth/2, cx + depth/2], Y:[cy - width/2, cy + width/2]。
   - 每件家具的占用范围必须**完全落在所属房间 room_id 的室内净空范围内**，绝不可压到任何保留墙体或新建墙体，也绝不可超出外墙。
   - 冰箱 FRIDGE_900、洗衣机 WASHER_*、浴室柜 VANITY_*、衣柜 WARDROBE_* 正面（局部 +Y 方向）需留足 600~750mm 开门与站立操作净区，避免正面对墙或被其他家具堵死。
   - 若某房间净宽/净深较小，请优先选用匹配尺寸的家具（如小卧室用 BED_1500x2000 或 BED_1200x2000，小餐厅用 DINING_TABLE_4P，小客厅用 SOFA_3SEAT_2400 而非 SOFA_L_2800）。
5. furniture_blocks 的 block_name 必须严格从以下预制标准 CAD 图块库名称中选用，width/depth 请直接使用对应图块标准尺寸：
${availableBlocks}
6. rotation_deg 仅使用 0、90、180、270。

【原始结构基准 JSON】
${JSON.stringify({ meta: document.meta, base_structure: document.base_structure })}`;

  onProgress?.(`正在调用「${runtime.model}」深度推理三套空间布局方案...`);

  const rawText =
    runtime.protocol === 'gemini'
      ? await invokeGeminiStructuredJson({
          runtime,
          promptText,
          geminiSchema: PROPOSALS_GEMINI_SCHEMA,
          progressLabel: '正在生成三套拆改方案',
          onProgress,
        })
      : await invokeOpenAiStructuredJson({
          runtime,
          promptText,
          openaiJsonHint: PROPOSALS_OPENAI_JSON_HINT,
          progressLabel: '正在生成三套拆改方案',
          onProgress,
        });

  if (!rawText) {
    throw new HttpTaskError(502, '模型未返回有效的设计方案数据');
  }

  onProgress?.('正在执行毫米级防碰撞与施工深化求解...');
  let parsed: { design_proposals?: DesignProposal[] };
  try {
    parsed = JSON.parse(rawText) as { design_proposals?: DesignProposal[] };
  } catch {
    throw new HttpTaskError(502, '模型返回的方案 JSON 格式无法解析，建议更换推理模型或重试');
  }
  const solvedProposals = (parsed.design_proposals || []).map((prop) => {
    const solved = enforceAndSolveProposal(document.base_structure, prop);
    return enrichProposalWithConstructionPlans(document.meta, document.base_structure, solved, {
      preserveManualMep: false,
    }).proposal;
  });

  return { proposals: solvedProposals };
}

// ---- Image Render Helpers ----

const VALID_ASPECT_RATIOS = new Set(['16:9', '4:3', '3:2', '1:1', '3:4', '9:16']);
const VALID_IMAGE_SIZES = new Set(['1K', '2K', '4K']);
const VALID_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

interface RenderPersistTarget {
  projectId: string;
  proposalId: string;
  proposalName?: string;
  slotId: string;
  slotLabel: string;
  roomId: string;
  roomLabel: string;
  styleId: string;
  styleLabel: string;
  lightingLabel: string;
  isStyleAnchor?: boolean;
  usedStyleAnchor?: boolean;
  usedHiddenWall?: boolean;
}

interface NormalizedRenderPayload {
  promptText: string;
  roomLabel?: string;
  styleLabel?: string;
  aspectRatio: '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16';
  imageSize: '1K' | '2K' | '4K';
  editMode: 'generate' | 'inpaint';
  clayImageBase64?: string;
  clayMimeType?: string;
  referenceImageBase64?: string;
  referenceMimeType?: string;
  sourceImageBase64?: string;
  sourceMimeType?: string;
  maskGuideImageBase64?: string;
  maskGuideMimeType?: string;
  persistTarget?: RenderPersistTarget;
}

function normalizeOptionalBase64Image(
  rawData: unknown,
  rawMime: unknown,
  defaultMime: string,
  fieldLabel: string
): { base64?: string; mimeType?: string } {
  if (rawData === undefined || rawData === null || rawData === '') {
    return {};
  }
  if (typeof rawData !== 'string') {
    throw new HttpTaskError(400, `${fieldLabel}数据格式无效，必须为 Base64 字符串`);
  }

  let base64 = rawData.trim();
  let detectedMime: string | undefined;
  const dataUrlMatch = /^data:([^;,]+);base64,(.*)$/i.exec(base64);
  if (dataUrlMatch) {
    detectedMime = dataUrlMatch[1].trim().toLowerCase();
    base64 = dataUrlMatch[2].trim();
  }
  if (!base64) {
    return {};
  }

  if (rawMime !== undefined && rawMime !== null && rawMime !== '') {
    if (typeof rawMime !== 'string' || !VALID_IMAGE_MIMES.has(rawMime)) {
      throw new HttpTaskError(400, `不支持的${fieldLabel}格式：${String(rawMime)}`);
    }
    return { base64, mimeType: rawMime };
  }

  if (detectedMime && !VALID_IMAGE_MIMES.has(detectedMime)) {
    throw new HttpTaskError(400, `不支持的${fieldLabel}格式：${detectedMime}`);
  }

  return { base64, mimeType: detectedMime || defaultMime };
}

function validateAndNormalizeRenderPayload(rawBody: unknown): NormalizedRenderPayload {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new HttpTaskError(400, '缺少效果图渲染请求体');
  }
  const body = rawBody as Record<string, unknown>;

  if (typeof body.promptText !== 'string' || !body.promptText.trim()) {
    throw new HttpTaskError(400, '缺少效果图渲染提示词（promptText）');
  }

  const aspectRatioRaw = body.aspectRatio === undefined ? '16:9' : body.aspectRatio;
  if (typeof aspectRatioRaw !== 'string' || !VALID_ASPECT_RATIOS.has(aspectRatioRaw)) {
    throw new HttpTaskError(400, `不支持的画幅比例：${String(aspectRatioRaw)}`);
  }

  const imageSizeRaw = body.imageSize === undefined ? '2K' : body.imageSize;
  if (typeof imageSizeRaw !== 'string' || !VALID_IMAGE_SIZES.has(imageSizeRaw)) {
    throw new HttpTaskError(400, `不支持的输出清晰度：${String(imageSizeRaw)}`);
  }

  const editModeRaw = body.editMode === undefined ? 'generate' : body.editMode;
  if (editModeRaw !== 'generate' && editModeRaw !== 'inpaint') {
    throw new HttpTaskError(400, `不支持的渲染模式：${String(editModeRaw)}`);
  }

  const clay = normalizeOptionalBase64Image(
    body.clayImageBase64,
    body.clayMimeType,
    'image/png',
    '白模底图'
  );
  const reference = normalizeOptionalBase64Image(
    body.referenceImageBase64,
    body.referenceMimeType,
    'image/jpeg',
    '参考图'
  );
  const source = normalizeOptionalBase64Image(
    body.sourceImageBase64,
    body.sourceMimeType,
    'image/jpeg',
    '局部重绘原图'
  );
  const maskGuide = normalizeOptionalBase64Image(
    body.maskGuideImageBase64,
    body.maskGuideMimeType,
    'image/jpeg',
    '选区标注图'
  );

  if (editModeRaw === 'inpaint' && (!source.base64 || !maskGuide.base64)) {
    throw new HttpTaskError(400, '局部重绘模式缺少原图或选区标注图数据');
  }

  let persistTarget: RenderPersistTarget | undefined;
  if (body.persistTarget && typeof body.persistTarget === 'object' && !Array.isArray(body.persistTarget)) {
    const pt = body.persistTarget as Record<string, unknown>;
    if (
      typeof pt.projectId === 'string' &&
      pt.projectId.trim() &&
      typeof pt.proposalId === 'string' &&
      pt.proposalId.trim() &&
      typeof pt.slotId === 'string' &&
      pt.slotId.trim()
    ) {
      persistTarget = {
        projectId: pt.projectId.trim(),
        proposalId: pt.proposalId.trim(),
        proposalName: typeof pt.proposalName === 'string' ? pt.proposalName.trim() : undefined,
        slotId: pt.slotId.trim(),
        slotLabel: typeof pt.slotLabel === 'string' ? pt.slotLabel.trim() : pt.slotId.trim(),
        roomId: typeof pt.roomId === 'string' ? pt.roomId.trim() : '',
        roomLabel: typeof pt.roomLabel === 'string' ? pt.roomLabel.trim() : '',
        styleId: typeof pt.styleId === 'string' ? pt.styleId.trim() : 'modern_minimal',
        styleLabel: typeof pt.styleLabel === 'string' ? pt.styleLabel.trim() : '现代极简',
        lightingLabel: typeof pt.lightingLabel === 'string' ? pt.lightingLabel.trim() : '',
        isStyleAnchor: Boolean(pt.isStyleAnchor),
        usedStyleAnchor: Boolean(pt.usedStyleAnchor),
        usedHiddenWall: Boolean(pt.usedHiddenWall),
      };
    }
  }

  return {
    promptText: body.promptText.trim(),
    roomLabel: typeof body.roomLabel === 'string' ? body.roomLabel.trim() || undefined : undefined,
    styleLabel: typeof body.styleLabel === 'string' ? body.styleLabel.trim() || undefined : undefined,
    aspectRatio: aspectRatioRaw as NormalizedRenderPayload['aspectRatio'],
    imageSize: imageSizeRaw as NormalizedRenderPayload['imageSize'],
    editMode: editModeRaw,
    clayImageBase64: clay.base64,
    clayMimeType: clay.mimeType,
    referenceImageBase64: reference.base64,
    referenceMimeType: reference.mimeType,
    sourceImageBase64: source.base64,
    sourceMimeType: source.mimeType,
    maskGuideImageBase64: maskGuide.base64,
    maskGuideMimeType: maskGuide.mimeType,
    persistTarget,
  };
}

async function runGenerateRenderTask(
  body: NormalizedRenderPayload | GenerateRenderPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void
) {
  const {
    promptText,
    roomLabel,
    styleLabel,
    aspectRatio,
    imageSize,
    editMode,
    clayImageBase64,
    clayMimeType,
    referenceImageBase64,
    referenceMimeType,
    sourceImageBase64,
    sourceMimeType,
    maskGuideImageBase64,
    maskGuideMimeType,
  } =
    'editMode' in body && (body as NormalizedRenderPayload).aspectRatio && body.promptText
      ? (body as NormalizedRenderPayload)
      : validateAndNormalizeRenderPayload(body);

  const images: Array<{ base64: string; mimeType: string }> = [];
  if (editMode === 'inpaint') {
    if (sourceImageBase64) {
      images.push({ base64: sourceImageBase64, mimeType: sourceMimeType || 'image/jpeg' });
    }
    if (maskGuideImageBase64) {
      images.push({ base64: maskGuideImageBase64, mimeType: maskGuideMimeType || 'image/jpeg' });
    }
  } else {
    if (clayImageBase64) {
      images.push({ base64: clayImageBase64, mimeType: clayMimeType || 'image/png' });
    }
    if (referenceImageBase64) {
      images.push({ base64: referenceImageBase64, mimeType: referenceMimeType || 'image/jpeg' });
    }
  }

  const labelHint = [roomLabel, styleLabel].filter(Boolean).join(' · ');
  if (editMode === 'inpaint') {
    onProgress?.(
      roomLabel
        ? `正在调用「${runtime.model}」精修「${roomLabel}」局部选区（${imageSize}）...`
        : `正在调用「${runtime.model}」精修局部选区（${imageSize}）...`
    );
  } else {
    const baseHint = clayImageBase64 ? '基于 3D 白模结构' : '基于定案空间结构';
    onProgress?.(
      labelHint
        ? `正在调用「${runtime.model}」${baseHint}渲染「${labelHint}」（${imageSize}）...`
        : `正在调用「${runtime.model}」渲染高精室内效果图（${imageSize}）...`
    );
  }

  return invokeImageRender({
    runtime,
    promptText,
    images,
    aspectRatio,
    imageSize,
    editMode,
  });
}

// ---- Router Factory ----

export function createAiTasksRouter(appDb: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(appDb);

  router.get('/api/jobs/:jobId', requireAuth, (req: AuthedRequest, res) => {
    pruneExpiredJobs();
    const job = asyncJobs.get(req.params.jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '任务不存在或已过期，请重新发起请求。' });
      return;
    }
    res.json({
      jobId: job.id,
      status: job.status,
      progress: job.progress,
      elapsedMs: Date.now() - job.createdAt,
      result: job.status === 'completed' ? job.result : undefined,
      error: job.status === 'failed' ? job.error : undefined,
      errorStatus: job.status === 'failed' ? job.errorStatus : undefined,
      code: job.status === 'failed' ? job.errorCode : undefined,
      slot: job.status === 'failed' ? job.errorSlot : undefined,
    });
  });

  // Step A: Async auto-preprocess + floorplan skeleton parse
  router.post('/api/jobs/parse-floorplan', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as ParseFloorplanPayload;
    if (!body?.imageBase64 || !body?.mimeType) {
      res.status(400).json({ error: '缺少户型位图数据（imageBase64 / mimeType）' });
      return;
    }

    let runtime: ResolvedSlotRuntime;
    try {
      enforceUserConcurrencyLimit(userId);
      runtime = resolveSlotRuntimeConfig(appDb, userId, 'vision');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const job = createAsyncJob(userId, 'parse-floorplan', '正在执行自动拉平去阴影与视觉拓扑推理...');
    void runParseFloorplanTask(body, runtime, (msg) => {
      job.progress = msg;
      job.updatedAt = Date.now();
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
  });

  // Step B: Async generate 1~N 2D colored design plan images
  router.post('/api/jobs/generate-design-plans', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as GenerateDesignPlansPayload;
    if (!body?.originalImageBase64) {
      res.status(400).json({ error: '缺少原始户型底图数据（originalImageBase64）' });
      return;
    }

    let runtime: ResolvedSlotRuntime;
    try {
      enforceUserConcurrencyLimit(userId);
      runtime = resolveSlotRuntimeConfig(appDb, userId, 'render');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const job = createAsyncJob(userId, 'generate-design-plans', '正在基于原始骨架生成 2D 平面设计彩平图...');
    void runGenerateDesignPlanImagesTask(body, runtime, (msg) => {
      job.progress = msg;
      job.updatedAt = Date.now();
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
  });

  // Step C: Async dual-image joint alignment parsing (Original skeleton + 2D Design Plan -> BIM Proposal)
  router.post('/api/jobs/joint-parse-proposal', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as JointParseProposalPayload;
    if (!body?.document?.base_structure || !body.originalImageBase64 || !body.designPlanImageBase64) {
      res.status(400).json({ error: '双图联解析需要原始结构数据、原始底图与 2D 平面设计图' });
      return;
    }

    let runtime: ResolvedSlotRuntime;
    try {
      enforceUserConcurrencyLimit(userId);
      runtime = resolveSlotRuntimeConfig(appDb, userId, 'vision');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const job = createAsyncJob(userId, 'joint-parse-proposal', '正在执行原图与彩平图双图对齐联解析...');
    void runJointParseProposalTask(body, runtime, (msg) => {
      job.progress = msg;
      job.updatedAt = Date.now();
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
  });

  // Classic 3-proposal BIM planning job
  router.post('/api/jobs/generate-proposals', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as GenerateProposalsPayload;
    if (!body?.document?.base_structure) {
      res.status(400).json({ error: '缺少已锁定的原始结构基准数据（base_structure）' });
      return;
    }

    let runtime: ResolvedSlotRuntime;
    try {
      enforceUserConcurrencyLimit(userId);
      runtime = resolveSlotRuntimeConfig(appDb, userId, 'planning');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const job = createAsyncJob(userId, 'generate-proposals', 'AI 正在深度推理三套空间布局方案...');
    void runGenerateProposalsTask(body, runtime, (msg) => {
      job.progress = msg;
      job.updatedAt = Date.now();
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
  });

  router.post('/api/jobs/generate-render', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    let normalized: NormalizedRenderPayload;
    let runtime: ResolvedSlotRuntime;
    try {
      normalized = validateAndNormalizeRenderPayload(req.body);
      enforceUserConcurrencyLimit(userId);
      runtime = resolveSlotRuntimeConfig(appDb, userId, 'render');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const job = createAsyncJob(userId, 'generate-render', '正在准备 3D 白模底图与渲染上下文...');
    void runGenerateRenderTask(normalized, runtime, (msg) => {
      job.progress = msg;
      job.updatedAt = Date.now();
    })
      .then((result) => {
        if (normalized.editMode !== 'inpaint' && normalized.persistTarget) {
          const pt = normalized.persistTarget;
          try {
            job.progress = '正在写入云端项目图库...';
            job.updatedAt = Date.now();
            const savedRender = appDb.saveProjectRender(userId, pt.projectId, {
              proposalId: pt.proposalId,
              proposalName: pt.proposalName,
              slotId: pt.slotId,
              slotLabel: pt.slotLabel,
              roomId: pt.roomId,
              roomLabel: pt.roomLabel,
              styleId: pt.styleId,
              styleLabel: pt.styleLabel,
              lightingLabel: pt.lightingLabel,
              aspectRatio: normalized.aspectRatio as SaveProjectRenderInput['aspectRatio'],
              resolution: normalized.imageSize as SaveProjectRenderInput['resolution'],
              promptText: normalized.promptText,
              imageDataUrl: `data:${result.mimeType || 'image/png'};base64,${result.imageBase64}`,
              clayDataUrl: normalized.clayImageBase64
                ? `data:${normalized.clayMimeType || 'image/png'};base64,${normalized.clayImageBase64}`
                : null,
              isStyleAnchor: pt.isStyleAnchor,
              usedStyleAnchor: pt.usedStyleAnchor,
              usedHiddenWall: pt.usedHiddenWall,
              modelNotes: result.modelNotes,
            });
            job.status = 'completed';
            job.result = {
              imageBase64: '',
              mimeType: result.mimeType,
              modelNotes: result.modelNotes,
              savedRender,
              storageUsedBytes: appDb.getUserStorageUsageBytes(userId),
              storageQuotaBytes: appDb.getStorageQuotaBytes(),
            };
            job.updatedAt = Date.now();
            return;
          } catch (persistErr) {
            const persistMessage =
              persistErr instanceof Error ? persistErr.message : '效果图云端直落盘失败';
            job.status = 'completed';
            job.result = {
              ...result,
              persistError: persistMessage,
            };
            job.updatedAt = Date.now();
            return;
          }
        }

        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
  });

  // Sync convenience endpoints
  router.post('/api/generate-render', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const runtime = resolveSlotRuntimeConfig(appDb, req.authUser!.id, 'render');
      const result = await runGenerateRenderTask(req.body as GenerateRenderPayload, runtime);
      res.json(result);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/parse-floorplan', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const runtime = resolveSlotRuntimeConfig(appDb, req.authUser!.id, 'vision');
      const result = await runParseFloorplanTask(req.body as ParseFloorplanPayload, runtime);
      res.json(result);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/generate-proposals', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const runtime = resolveSlotRuntimeConfig(appDb, req.authUser!.id, 'planning');
      const result = await runGenerateProposalsTask(req.body as GenerateProposalsPayload, runtime);
      res.json(result);
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  router.post('/api/export-dxf', (req, res) => {
    try {
      const { document, proposalId, options } = req.body as {
        document?: BimDocument;
        proposalId?: string;
        options?: typeof DEFAULT_DXF_OPTIONS;
      };

      if (!document || !document.base_structure) {
        res.status(400).json({ error: '缺少 2.5D BIM 数据' });
        return;
      }

      const activeProposal =
        document.design_proposals.find((p) => p.proposal_id === proposalId) ||
        document.design_proposals[0] ||
        null;

      const dxfContent = exportBimToDxf(document, activeProposal, options || DEFAULT_DXF_OPTIONS);
      const filename = encodeURIComponent(
        `${document.meta.project_name || 'floorplan'}_${activeProposal?.proposal_id || 'base'}_8sheets.dxf`
      );

      res.setHeader('Content-Type', 'application/dxf; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
      res.send(dxfContent);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'DXF 导出失败' });
    }
  });

  return router;
}
