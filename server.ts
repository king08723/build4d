import crypto from 'crypto';
import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { BimDocument, DesignProposal } from './src/shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from './src/shared/cadBlocks';
import { rectifyBimDocument } from './src/lib/floorplanRectifier';
import { computeRoomClearBoxes, enforceAndSolveProposal } from './src/lib/ergonomicSolver';
import { enrichProposalWithConstructionPlans } from './src/lib/constructionSync';
import { DEFAULT_DXF_OPTIONS, exportBimToDxf } from './src/lib/dxfExporter';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type AsyncJobStatus = 'running' | 'completed' | 'failed';

interface AsyncJob {
  id: string;
  kind: 'parse-floorplan' | 'generate-proposals';
  status: AsyncJobStatus;
  progress: string;
  createdAt: number;
  updatedAt: number;
  result?: unknown;
  error?: string;
  errorStatus?: number;
}

const JOB_TTL_MS = 15 * 60 * 1000;
const asyncJobs = new Map<string, AsyncJob>();

function pruneExpiredJobs() {
  const now = Date.now();
  for (const [id, job] of asyncJobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      asyncJobs.delete(id);
    }
  }
}

function createAsyncJob(kind: AsyncJob['kind'], initialProgress: string): AsyncJob {
  pruneExpiredJobs();
  const now = Date.now();
  const job: AsyncJob = {
    id: crypto.randomUUID(),
    kind,
    status: 'running',
    progress: initialProgress,
    createdAt: now,
    updatedAt: now,
  };
  asyncJobs.set(job.id, job);
  return job;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      '服务器未配置有效的 GEMINI_API_KEY。请在 AI Studio 的 Settings > Secrets 面板中检查密钥配置。'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function callGeminiWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('high demand') ||
        msg.includes('DEADLINE_EXCEEDED') ||
        msg.includes('500') ||
        msg.includes('ECONNRESET');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
  throw lastErr;
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API 密钥无效或未配置，请在 Settings > Secrets 面板检查您的 API Key。',
    };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini API 请求额度已达上限，请稍后重试或在 Settings > Secrets 面板切换配额更高的密钥。',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      message: 'AI 模型服务当前处于高负载高峰期（503），系统已自动重试但仍繁忙，请稍候数秒后再次点击重试。',
    };
  }
  return { status: 500, message: `AI 推理服务调用失败：${raw}` };
}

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

class HttpTaskError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function runParseFloorplanTask(
  body: ParseFloorplanPayload,
  onProgress?: (msg: string) => void
) {
  const { imageBase64, mimeType, targetTotalWidthMm, cvHints, projectName } = body;
  if (!imageBase64 || !mimeType) {
    throw new HttpTaskError(400, '缺少户型位图数据（imageBase64 / mimeType）');
  }

  const ai = getGeminiClient();

  const hasUserWidth = Boolean(targetTotalWidthMm && targetTotalWidthMm >= 3000);
  const aspectRatio = cvHints?.aspectRatio || 1.3;
  const estimatedWidthMm = hasUserWidth ? targetTotalWidthMm! : 11500;
  const estimatedHeightMm = Math.round(estimatedWidthMm / Math.max(0.5, aspectRatio));

  const scaleInstruction = hasUserWidth
    ? `- 用户已指定外围总宽约 ${estimatedWidthMm} mm（结合宽高比 ${aspectRatio}，总进深约 ${estimatedHeightMm} mm），请严格按此真实尺度输出所有墙体毫米坐标。`
    : `- 图像宽高比：${aspectRatio}。请**优先读取原图上印刷的真实尺寸数字（单位 mm，如 3600、4200、12600 等）**作为坐标系比例尺；若原图无任何尺寸标注，请按中国住宅建筑标准开间模数合理推算（客厅开间通常 3600~4500mm，主卧开间 3200~3800mm，次卧 2700~3300mm，卫生间短边 1600~2200mm，厨房 1800~2600mm，入户门宽 900~1000mm，室内门宽 800~900mm），切勿压缩户型真实比例。`;

  const promptText = `你是一名资深住宅 BIM 架构师与计算机视觉解析工程师。
请仔细分析这张室内 CAD 原始户型平面图，并结合前端 OpenCV 预提取的几何先验信息，输出严格符合 2.5D BIM JSON 规范的结构化建筑拓扑数据。

已知先验信息：
${scaleInstruction}
- 预检垂直主轴归一化坐标 (0~1)：${JSON.stringify(cvHints?.detectedVerticalAxesNorm || [])}
- 预检水平主轴归一化坐标 (0~1)：${JSON.stringify(cvHints?.detectedHorizontalAxesNorm || [])}
- 实心黑色承重区域像素占比：${cvHints?.solidBlackRatio ?? '未知'}

严格工程解析要求：
1. 坐标系单位为毫米 (mm)，左上角为原点 [0, 0]，X 向右递增，Y 向下递增。
2. 墙体（walls）：
   - 区分实心黑色承重墙/外墙（is_load_bearing: true, demolishable: false, thickness 取 200 或 240）与空心双线非承重隔墙（is_load_bearing: false, demolishable: true, thickness 取 120 或 100）。
   - 所有墙体必须尽量横平竖直（0°/90°），首尾相接形成闭合空间。
3. 门窗洞口（openings）：必须挂载到对应 wall_id 上，识别 window / bay_window / door / entry_door / sliding_door，填写准确的 offset_from_start、width、height、sill_height_ld（窗台高 LD，门为 0）与 swing_dir。
4. 结构梁（beams）：识别虚线梁位及 LK/LG 截面参数；如原图未明显标注则基于客厅主跨距合理推断 1~2 道主梁。
5. 管井立管（mep_nodes）：准确识别厨房烟道（flue）与卫生间排污立管（sewage_stack），movable 一律为 false。
6. 房间多边形（rooms）：为每个独立功能空间输出闭合顶点 polygon 与中文 original_label（如 客厅、餐厅、主卧、次卧、厨房、卫生间、玄关、书房、储物间等）。`;

  onProgress?.('AI 深度视觉识别与墙体拓扑推理中...');

  const rawText = await callGeminiWithRetry(async () => {
    const stream = await ai.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: imageBase64,
            },
          },
          { text: promptText },
        ],
      },
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            meta: {
              type: Type.OBJECT,
              properties: {
                unit: { type: Type.STRING },
                north_angle_deg: { type: Type.NUMBER },
                usable_area_m2: { type: Type.NUMBER },
                scale_mm_per_px: { type: Type.NUMBER },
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
                      height: { type: Type.NUMBER },
                      sill_height_ld: { type: Type.NUMBER },
                      swing_dir: { type: Type.STRING, nullable: true },
                    },
                    required: ['id', 'wall_id', 'type', 'offset_from_start', 'width', 'height', 'sill_height_ld'],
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
                      elevation_mm: { type: Type.NUMBER },
                      adjacent_room_ids: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['id', 'original_label', 'polygon', 'elevation_mm', 'adjacent_room_ids'],
                  },
                },
              },
              required: ['walls', 'openings', 'beams', 'mep_nodes', 'rooms'],
            },
          },
          required: ['meta', 'base_structure'],
        },
      },
    });

    let acc = '';
    for await (const chunk of stream) {
      if (chunk.text) {
        acc += chunk.text;
        onProgress?.(`正在输出 BIM 墙体结构数据（${(acc.length / 1024).toFixed(1)} KB）...`);
      }
    }
    return acc.trim();
  });

  if (!rawText) {
    throw new Error('模型未返回结构化解析结果');
  }

  onProgress?.('正在执行正交规整与尺度校准...');
  const parsed = JSON.parse(rawText) as BimDocument;
  if (!parsed?.base_structure?.walls || parsed.base_structure.walls.length < 3) {
    throw new HttpTaskError(
      422,
      '未能从该图片中识别出完整墙体结构，请上传清晰的黑白 CAD 原始户型平面图后重试。'
    );
  }

  parsed.meta = {
    ...parsed.meta,
    unit: 'mm',
    project_name: projectName || '上传户型解析工程',
    baseline_locked: false,
    slab_height_mm: parsed.meta.slab_height_mm || 2850,
    floor_buildup_mm: parsed.meta.floor_buildup_mm || 50,
  };
  parsed.design_proposals = [];

  const { doc: rectifiedDoc, stats } = rectifyBimDocument(parsed, targetTotalWidthMm);
  return { document: rectifiedDoc, stats };
}

async function runGenerateProposalsTask(
  body: GenerateProposalsPayload,
  onProgress?: (msg: string) => void
) {
  const { document, clientBrief } = body;
  if (!document || !document.base_structure) {
    throw new HttpTaskError(400, '缺少已锁定的原始结构基准数据（base_structure）');
  }

  const ai = getGeminiClient();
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
1. 承重墙列表（绝对禁止出现在 demolished_walls 中）：${loadBearingWallIds || '无'}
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

  onProgress?.('AI 正在深度推理三套空间布局方案...');

  const rawText = await callGeminiWithRetry(async () => {
    const stream = await ai.models.generateContentStream({
      model: 'gemini-4-hydrogen',
      contents: promptText,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            design_proposals: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  proposal_id: { type: Type.STRING },
                  proposal_name: { type: Type.STRING },
                  design_rationale: { type: Type.STRING },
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
              },
            },
          },
          required: ['design_proposals'],
        },
      },
    });

    let acc = '';
    for await (const chunk of stream) {
      if (chunk.text) {
        acc += chunk.text;
        onProgress?.(`正在生成三套拆改方案（已接收 ${(acc.length / 1024).toFixed(1)} KB）...`);
      }
    }
    return acc.trim();
  });

  if (!rawText) {
    throw new Error('模型未返回有效的设计方案数据');
  }

  onProgress?.('正在执行毫米级防碰撞与施工深化求解...');
  const parsed = JSON.parse(rawText) as { design_proposals: DesignProposal[] };
  const solvedProposals = (parsed.design_proposals || []).map((prop) => {
    const solved = enforceAndSolveProposal(document.base_structure, prop);
    return enrichProposalWithConstructionPlans(document.meta, document.base_structure, solved, {
      preserveManualMep: false,
    }).proposal;
  });

  return { proposals: solvedProposals };
}

const app = express();
app.use(express.json({ limit: '16mb' }));

/**
 * Async Job Status Polling Endpoint (avoids HTTPS proxy idle/duration timeouts on Hydrogen HIGH)
 */
app.get('/api/jobs/:jobId', (req, res) => {
  pruneExpiredJobs();
  const job = asyncJobs.get(req.params.jobId);
  if (!job) {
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
  });
});

/**
 * Stage 1 Async Job API: Hybrid Vision + Gemini Multimodal Semantic Floorplan Parser
 */
app.post('/api/jobs/parse-floorplan', (req, res) => {
  const body = req.body as ParseFloorplanPayload;
  if (!body?.imageBase64 || !body?.mimeType) {
    res.status(400).json({ error: '缺少户型位图数据（imageBase64 / mimeType）' });
    return;
  }
  try {
    getGeminiClient();
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
    return;
  }

  const job = createAsyncJob('parse-floorplan', 'AI 深度视觉识别与墙体拓扑推理中...');
  void runParseFloorplanTask(body, (msg) => {
    job.progress = msg;
    job.updatedAt = Date.now();
  })
    .then((result) => {
      job.status = 'completed';
      job.result = result;
      job.updatedAt = Date.now();
    })
    .catch((err) => {
      job.status = 'failed';
      if (err instanceof HttpTaskError) {
        job.errorStatus = err.status;
        job.error = err.message;
      } else {
        const formatted = formatGeminiError(err);
        job.errorStatus = formatted.status;
        job.error = formatted.message;
      }
      job.updatedAt = Date.now();
    });

  res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
});

/**
 * Stage 3 Async Job API: Two-Tier AI Spatial Planning Engine
 */
app.post('/api/jobs/generate-proposals', (req, res) => {
  const body = req.body as GenerateProposalsPayload;
  if (!body?.document?.base_structure) {
    res.status(400).json({ error: '缺少已锁定的原始结构基准数据（base_structure）' });
    return;
  }
  try {
    getGeminiClient();
  } catch (err) {
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
    return;
  }

  const job = createAsyncJob('generate-proposals', 'AI 正在深度推理三套空间布局方案...');
  void runGenerateProposalsTask(body, (msg) => {
    job.progress = msg;
    job.updatedAt = Date.now();
  })
    .then((result) => {
      job.status = 'completed';
      job.result = result;
      job.updatedAt = Date.now();
    })
    .catch((err) => {
      job.status = 'failed';
      if (err instanceof HttpTaskError) {
        job.errorStatus = err.status;
        job.error = err.message;
      } else {
        const formatted = formatGeminiError(err);
        job.errorStatus = formatted.status;
        job.error = formatted.message;
      }
      job.updatedAt = Date.now();
    });

  res.status(202).json({ jobId: job.id, status: job.status, progress: job.progress });
});

/**
 * Stage 1 Direct API (retained for compatibility)
 */
app.post('/api/parse-floorplan', async (req, res) => {
  try {
    const result = await runParseFloorplanTask(req.body as ParseFloorplanPayload);
    res.json(result);
  } catch (err) {
    if (err instanceof HttpTaskError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

/**
 * Stage 3 Direct API (retained for compatibility)
 */
app.post('/api/generate-proposals', async (req, res) => {
  try {
    const result = await runGenerateProposalsTask(req.body as GenerateProposalsPayload);
    res.json(result);
  } catch (err) {
    if (err instanceof HttpTaskError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    const formatted = formatGeminiError(err);
    res.status(formatted.status).json({ error: formatted.message });
  }
});

/**
 * Stage 4 API: Server-side Parametric DXF 8-Sheet File Download (A-01 ~ A-08)
 */
app.post('/api/export-dxf', (req, res) => {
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

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const distDir = path.resolve(__dirname, 'dist');
  const httpServer = http.createServer(app);

  if (process.env.NODE_ENV === 'production' && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`[图构 CAD] Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
