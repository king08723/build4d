import crypto from 'crypto';
import { Router } from 'express';
import {
  type BimDocument,
  type DesignProposal,
} from '../../shared/bimSchema';
import type {
  JobStageSnapshot,
} from '../../shared/jobProgress';
import type { ModelSlotId } from '../../shared/modelConfig';
import { DEFAULT_DXF_OPTIONS, exportBimToDxf } from '../../lib/dxfExporter';
import { type AppDatabase, StorageError, type SaveProjectRenderInput } from '../db';
import {
  LlmError,
  type ResolvedSlotRuntime,
  formatLlmError,
  invokeImageRender,
  resolveSlotRuntimeConfig,
} from '../llmRouter';
import {
  type CvSidecarClient,
  type SidecarSourceType,
  defaultCvSidecarClient,
} from '../services/cvSidecarClient';
import { adaptSidecarOutputToBimDocument } from '../services/cvToBimAdapter';
import {
  buildPreviewDataUrl,
  translateTo5ColorSemanticMap,
} from '../services/semanticFloorplanTranslator';
import {
  type PlannerEngineVersion,
  resolvePlannerEngineVersion,
  runCotSpatialPlanning,
} from '../services/spatialPlanner';
import { runRegenerateRoomV2 } from '../services/spatialPlannerV2';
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
    | 'regenerate-room'
    | 'generate-render';
  status: AsyncJobStatus;
  progress: string;
  stages: JobStageSnapshot[];
  degradationNotices?: string[];
  createdAt: number;
  updatedAt: number;
  result?: unknown;
  error?: string;
  errorStatus?: number;
  errorCode?: string;
  errorSlot?: ModelSlotId;
  errorDetails?: Record<string, unknown>;
  listeners: Set<() => void>;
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
    if (now - job.updatedAt > ttl && job.listeners.size === 0) {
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
  initialProgress: string,
  initialStages: JobStageSnapshot[] = []
): AsyncJob {
  pruneExpiredJobs();
  const now = Date.now();
  const job: AsyncJob = {
    id: crypto.randomUUID(),
    userId,
    kind,
    status: 'running',
    progress: initialProgress,
    stages: initialStages,
    createdAt: now,
    updatedAt: now,
    listeners: new Set(),
  };
  asyncJobs.set(job.id, job);
  return job;
}

function notifyJobListeners(job: AsyncJob) {
  for (const fn of job.listeners) {
    try {
      fn();
    } catch {
      // Ignore individual SSE subscriber errors
    }
  }
}

function updateJobStage(
  job: AsyncJob,
  stageId: string,
  patch: Partial<JobStageSnapshot> & { progressText?: string }
) {
  const now = Date.now();
  const idx = job.stages.findIndex((s) => s.id === stageId);
  if (idx >= 0) {
    const cur = job.stages[idx];
    const nextStatus = patch.status ?? cur.status;
    const startedAt =
      cur.startedAt ?? (nextStatus === 'running' || nextStatus === 'completed' ? now : undefined);
    const finishedAt =
      nextStatus === 'completed' || nextStatus === 'skipped' || nextStatus === 'failed'
        ? patch.finishedAt ?? now
        : cur.finishedAt;
    const durationMs =
      startedAt && finishedAt ? Math.max(0, finishedAt - startedAt) : cur.durationMs;

    job.stages[idx] = {
      ...cur,
      ...patch,
      status: nextStatus,
      startedAt,
      finishedAt,
      durationMs,
    };
  }
  if (patch.progressText) {
    job.progress = patch.progressText;
  } else if (patch.detail) {
    job.progress = patch.detail;
  }
  job.updatedAt = now;
  notifyJobListeners(job);
}

function attachJobError(job: AsyncJob, err: unknown) {
  job.status = 'failed';
  if (err instanceof HttpTaskError) {
    job.errorStatus = err.status;
    job.error = err.message;
    job.errorCode = err.code;
    job.errorSlot = err.slot;
    job.errorDetails = err.details;
  } else if (err instanceof LlmError) {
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
  notifyJobListeners(job);
}

function serializeJobSnapshot(job: AsyncJob) {
  return {
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    stages: job.stages,
    degradationNotices: job.degradationNotices,
    elapsedMs: Date.now() - job.createdAt,
    result: job.status === 'completed' ? job.result : undefined,
    error: job.status === 'failed' ? job.error : undefined,
    errorStatus: job.status === 'failed' ? job.errorStatus : undefined,
    code: job.status === 'failed' ? job.errorCode : undefined,
    slot: job.status === 'failed' ? job.errorSlot : undefined,
    details: job.status === 'failed' ? job.errorDetails : undefined,
  };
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
  projectName?: string;
  sourceTypeOverride?: SidecarSourceType;
}

interface GenerateProposalsPayload {
  document?: BimDocument;
  clientBrief?: string;
  plannerEngine?: PlannerEngineVersion;
}

interface RegenerateRoomPayload {
  document?: BimDocument;
  proposalId?: string;
  proposal?: DesignProposal;
  targetRoomIds?: string[];
  roomId?: string;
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

// ---- Stage 1 Mainline: 5-Color Semantic Map + Parallel RapidOCR + Deterministic CV Sidecar ----

export async function runParseFloorplanTask(
  body: ParseFloorplanPayload,
  translatorRuntime: ResolvedSlotRuntime,
  opts?: {
    job?: AsyncJob;
    appDb?: AppDatabase;
    userId?: string;
    onProgress?: (msg: string) => void;
    sidecarClient?: CvSidecarClient;
    customTranslate?: typeof translateTo5ColorSemanticMap;
  }
) {
  const startedAt = Date.now();
  const { imageBase64, mimeType, targetTotalWidthMm, projectName, sourceTypeOverride } = body;
  if (!imageBase64 || !mimeType) {
    throw new HttpTaskError(400, '缺少户型位图数据（imageBase64 / mimeType）');
  }

  const sidecar = opts?.sidecarClient || defaultCvSidecarClient;
  const doTranslate = opts?.customTranslate || translateTo5ColorSemanticMap;

  const reportProgress = (msg: string) => {
    opts?.onProgress?.(msg);
    if (opts?.job) {
      opts.job.progress = msg;
      opts.job.updatedAt = Date.now();
      notifyJobListeners(opts.job);
    }
  };

  // Stage 1: Sidecar Normalize (border trim, deskew, max 2048px)
  if (opts?.job) {
    updateJobStage(opts.job, 'preprocess', {
      status: 'running',
      progressText: '正在执行图像规范化与纠偏（2048px）...',
    });
  } else {
    reportProgress('正在执行图像规范化与纠偏...');
  }

  const pre = await sidecar.preprocess({ imageBase64, mimeType, sourceTypeOverride });
  const originalPreviewDataUrl = await buildPreviewDataUrl(pre.normalized_image_base64, 720);

  if (opts?.job) {
    updateJobStage(opts.job, 'preprocess', {
      status: 'completed',
      detail: `识别为「${pre.source_type}」(${pre.width_px}×${pre.height_px}px${Math.abs(pre.skew_angle_deg) >= 0.4 ? `，已纠偏 ${pre.skew_angle_deg}°` : ''})`,
    });
    updateJobStage(opts.job, 'semantic_and_ocr', {
      status: 'running',
      progressText: `正在并行执行 5 色语义底图翻译（${translatorRuntime.model}）与原图文字 OCR...`,
    });
  } else {
    reportProgress('正在并行执行 5 色语义底图翻译与原图 OCR...');
  }

  // Stage 2A + 2B in parallel
  const [semanticFirst, ocrRes] = await Promise.all([
    doTranslate({
      runtime: translatorRuntime,
      normalizedImageBase64: pre.normalized_image_base64,
      mimeType: pre.mime_type,
      widthPx: pre.width_px,
      heightPx: pre.height_px,
      sourceType: pre.source_type,
      strictRetry: false,
    }),
    sidecar.ocr({ normalizedImageBase64: pre.normalized_image_base64 }).catch(() => ({
      items: [],
      latency_ms: 0,
    })),
  ]);

  let semanticRes = semanticFirst;
  let retryCount = 0;

  if (opts?.job) {
    updateJobStage(opts.job, 'semantic_and_ocr', {
      status: 'completed',
      detail: `语义图已生成（${semanticRes.usedModel}）· 并行 OCR 检出 ${ocrRes.items.length} 条标注`,
      previewDataUrl: semanticRes.previewDataUrl,
      previewLabel: '5 色语义结构底图',
    });
    updateJobStage(opts.job, 'align_and_vectorize', {
      status: 'running',
      progressText: '正在执行 ECC 仿射配准、质检门禁与确定性 CV 矢量化...',
    });
  } else {
    reportProgress('正在执行 ECC 配准、质检门禁与 CV 矢量化...');
  }

  // Stage 2.5 + 3: Registration, Quality Gate, Vectorization (1 silent strict retry on gate failure)
  let vecRes = await sidecar.vectorize({
    normalizedImageBase64: pre.normalized_image_base64,
    semanticImageBase64: semanticRes.semanticImageBase64,
    ocrItems: ocrRes.items,
    targetTotalWidthMm,
    sourceType: pre.source_type,
  });

  if (!vecRes.quality_gate.passed) {
    retryCount = 1;
    if (opts?.job) {
      updateJobStage(opts.job, 'align_and_vectorize', {
        status: 'running',
        progressText: '首轮 5 色图未通过质检门禁，正在自动加强约束重试一次...',
      });
    } else {
      reportProgress('质检门禁未通过，正在加强约束重试 5 色翻译...');
    }

    semanticRes = await doTranslate({
      runtime: translatorRuntime,
      normalizedImageBase64: pre.normalized_image_base64,
      mimeType: pre.mime_type,
      widthPx: pre.width_px,
      heightPx: pre.height_px,
      sourceType: pre.source_type,
      strictRetry: true,
    });

    vecRes = await sidecar.vectorize({
      normalizedImageBase64: pre.normalized_image_base64,
      semanticImageBase64: semanticRes.semanticImageBase64,
      ocrItems: ocrRes.items,
      targetTotalWidthMm,
      sourceType: pre.source_type,
    });

    if (opts?.job) {
      updateJobStage(opts.job, 'semantic_and_ocr', {
        status: 'completed',
        detail: `加强重试完成（${semanticRes.usedModel}）· OCR 检出 ${ocrRes.items.length} 条标注`,
        previewDataUrl: semanticRes.previewDataUrl,
        previewLabel: '5 色语义结构底图（重试）',
      });
    }
  }

  if (!vecRes.quality_gate.passed) {
    const failedPreviewUrl = vecRes.aligned_semantic_preview_base64
      ? `data:image/png;base64,${vecRes.aligned_semantic_preview_base64}`
      : semanticRes.previewDataUrl;
    const reasonText = vecRes.quality_gate.reasons.join('；') || '5 色结构图未通过几何质检';
    if (opts?.job) {
      updateJobStage(opts.job, 'align_and_vectorize', {
        status: 'failed',
        detail: reasonText,
        previewDataUrl: failedPreviewUrl,
        previewLabel: '未通过质检的 5 色图',
      });
    }
    throw new HttpTaskError(422, `语义底图质检未通过：${reasonText}`, {
      code: 'QUALITY_GATE_FAILED',
      details: {
        reasons: vecRes.quality_gate.reasons,
        originalPreviewDataUrl,
        failedSemanticPreviewDataUrl: failedPreviewUrl,
        rectifiedImageDataUrl: `data:${pre.mime_type};base64,${pre.normalized_image_base64}`,
        imageWidthPx: pre.width_px,
        imageHeightPx: pre.height_px,
      },
    });
  }

  if (opts?.job) {
    updateJobStage(opts.job, 'align_and_vectorize', {
      status: 'completed',
      detail: `配准矢量化完成（${vecRes.latency_ms}ms）· ${vecRes.walls.length} 墙 / ${vecRes.openings.length} 门窗 / ${vecRes.rooms.length} 闭合区`,
      ...(vecRes.aligned_semantic_preview_base64
        ? {
            previewDataUrl: `data:image/png;base64,${vecRes.aligned_semantic_preview_base64}`,
            previewLabel: '配准后 5 色语义图',
          }
        : {}),
    });
    updateJobStage(opts.job, 'bim_assembly', {
      status: 'running',
      progressText: '正在执行 4 级自动定尺与家装 BIM 拓扑装配...',
    });
  }

  // Stage 4: Deterministic Sidecar -> BimDocument Adaptation
  const { doc: rectifiedDoc, stats } = adaptSidecarOutputToBimDocument({
    preprocess: pre,
    vectorize: vecRes,
    projectName,
  });

  if (rectifiedDoc.base_structure.walls.length < 3) {
    throw new HttpTaskError(422, '矢量化墙体少于 3 道，未能构成完整户型，请重试或叠底图手动描墙。', {
      code: 'QUALITY_GATE_FAILED',
      details: {
        reasons: ['识别出的有效墙体少于 3 道'],
        originalPreviewDataUrl,
        failedSemanticPreviewDataUrl: semanticRes.previewDataUrl,
        rectifiedImageDataUrl: `data:${pre.mime_type};base64,${pre.normalized_image_base64}`,
        imageWidthPx: pre.width_px,
        imageHeightPx: pre.height_px,
      },
    });
  }

  if (opts?.job) {
    updateJobStage(opts.job, 'bim_assembly', {
      status: 'completed',
      detail: `${rectifiedDoc.meta.calibration?.referenceSummary || '自动定尺完成'} · 面积 ${rectifiedDoc.meta.usable_area_m2}㎡`,
    });
  }

  if (opts?.appDb && opts?.userId) {
    try {
      opts.appDb.recordPipelineMetric(opts.userId, {
        jobKind: 'parse-floorplan',
        sourceType: pre.source_type,
        model: semanticRes.usedModel,
        purifierApplied: true,
        qaPassed: true,
        retryCount,
        degradationApplied: semanticRes.degradationApplied,
        durationMs: Date.now() - startedAt,
      });
    } catch {
      // Non-fatal metric write
    }
  }

  const semanticOverlayDataUrl = vecRes.aligned_semantic_preview_base64
    ? `data:image/png;base64,${vecRes.aligned_semantic_preview_base64}`
    : semanticRes.previewDataUrl;

  return {
    document: rectifiedDoc,
    stats,
    preprocessMeta: {
      sourceType: pre.source_type,
      detectedSourceType: pre.detected_source_type || pre.source_type,
      classificationReason: pre.classification_reason || '',
      darkBgInverted: Boolean(pre.dark_bg_inverted),
      autoRectified: true,
      skewAngleDeg: pre.skew_angle_deg,
      widthPx: pre.width_px,
      heightPx: pre.height_px,
    },
    rectifiedImageDataUrl: `data:${pre.mime_type};base64,${pre.normalized_image_base64}`,
    semanticOverlayDataUrl,
    extractionMeta: {
      pipelineTrack: 'semantic_cv_v2',
      llmCallCount: 1 + retryCount,
      retryCount,
      translatorModel: semanticRes.usedModel,
      ocrItemCount: ocrRes.items.length,
      cvLatencyMs: vecRes.latency_ms,
      calibrationSource: rectifiedDoc.meta.calibration?.source,
      calibrationSummary: rectifiedDoc.meta.calibration?.referenceSummary,
    },
  };
}

// ---- Multi-Proposal BIM Planning (CoT / Neuro-Symbolic V2 Spatial Planner) ----

function buildProposalJobStages(engine: PlannerEngineVersion): JobStageSnapshot[] {
  if (engine === 'v2') {
    return [
      { id: 'topology_compile', label: '1. 拓扑编译与房间几何分析', status: 'pending' },
      { id: 'macro_renovation', label: '2. 宏观结构拆改与分区规划', status: 'pending' },
      { id: 'room_semantic', label: '3. 并发单房间语义布局规划', status: 'pending' },
      { id: 'layout_solve', label: '4. 空间落位与人体工学求解', status: 'pending' },
      { id: 'construction_sync', label: '5. 水电/吊顶/铺贴施工图深化', status: 'pending' },
    ];
  }
  return [
    { id: 'cot_planning', label: '1. CoT 空间规划与人体工学推理', status: 'pending' },
    { id: 'construction_sync', label: '2. 施工图深化与合规校核', status: 'pending' },
  ];
}

function buildRegenerateRoomJobStages(): JobStageSnapshot[] {
  return [
    { id: 'topology_compile', label: '1. 编译目标房间拆改后拓扑', status: 'pending' },
    { id: 'room_semantic', label: '2. 单房间隔离语义布局规划', status: 'pending' },
    { id: 'layout_solve', label: '3. 目标房间家具求解（其余房间锁定）', status: 'pending' },
    { id: 'construction_sync', label: '4. 施工深化图同步刷新', status: 'pending' },
  ];
}

async function runGenerateProposalsTask(
  body: GenerateProposalsPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void,
  job?: AsyncJob
) {
  const { document, clientBrief, plannerEngine } = body;
  if (!document || !document.base_structure) {
    throw new HttpTaskError(400, '缺少已锁定的原始结构基准数据（base_structure）');
  }

  const resolvedEngine = resolvePlannerEngineVersion(plannerEngine);
  const solvedProposals = await runCotSpatialPlanning({
    document,
    clientBrief,
    runtime,
    proposalCount: 1,
    plannerEngine: resolvedEngine,
    onProgress,
    onStageChange: job
      ? (stageId, status, detail) => {
          updateJobStage(job, stageId, { status, detail });
        }
      : undefined,
  });

  return { proposals: solvedProposals };
}

async function runRegenerateRoomTask(
  body: RegenerateRoomPayload,
  runtime: ResolvedSlotRuntime,
  onProgress?: (msg: string) => void,
  job?: AsyncJob
) {
  const { document, proposalId, proposal: explicitProposal, targetRoomIds, roomId, clientBrief } =
    body;
  if (!document || !document.base_structure) {
    throw new HttpTaskError(400, '缺少已锁定的原始结构基准数据（base_structure）');
  }

  const targetProposal =
    explicitProposal ||
    (proposalId
      ? document.design_proposals.find((p) => p.proposal_id === proposalId)
      : document.design_proposals[0]);
  if (!targetProposal) {
    throw new HttpTaskError(400, '缺少待局部重生成的目标设计方案（proposal / proposalId）');
  }

  const normalizedRoomIds = Array.from(
    new Set(
      [...(Array.isArray(targetRoomIds) ? targetRoomIds : []), ...(roomId ? [roomId] : [])]
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean)
    )
  );
  if (normalizedRoomIds.length === 0) {
    throw new HttpTaskError(400, '缺少需要重生成的目标房间 ID（targetRoomIds / roomId）');
  }

  const result = await runRegenerateRoomV2({
    document,
    proposal: targetProposal,
    targetRoomIds: normalizedRoomIds,
    clientBrief,
    runtime,
    onProgress,
    onStageChange: job
      ? (stageId, status, detail) => {
          updateJobStage(job, stageId, { status, detail });
        }
      : undefined,
  });

  return {
    proposal: result.proposal,
    regeneratedRoomIds: result.regeneratedRoomIds,
    warnings: result.warnings,
  };
}

// ---- Image Render Helpers (3D Interior + Inpaint) ----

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
    taskKind: editMode === 'inpaint' ? 'interior_inpaint' : 'interior_3d',
  });
}

// ---- Router Factory ----

export function createAiTasksRouter(appDb: AppDatabase): Router {
  const router = Router();
  const requireAuth = createRequireAuth(appDb);

  // Polling endpoint (structured stages + backward-compatible progress string)
  router.get('/api/jobs/:jobId', requireAuth, (req: AuthedRequest, res) => {
    pruneExpiredJobs();
    const job = asyncJobs.get(req.params.jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '任务不存在或已过期，请重新发起请求。' });
      return;
    }
    res.json(serializeJobSnapshot(job));
  });

  // SSE streaming endpoint with automatic fallback to polling
  router.get('/api/jobs/:jobId/stream', requireAuth, (req: AuthedRequest, res) => {
    pruneExpiredJobs();
    const job = asyncJobs.get(req.params.jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '任务不存在或已过期，请重新发起请求。' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const pushState = () => {
      const snap = serializeJobSnapshot(job);
      res.write(`data: ${JSON.stringify(snap)}\n\n`);
      if (job.status !== 'running') {
        cleanup();
        res.end();
      }
    };

    const heartbeat = setInterval(() => {
      res.write(': ping\n\n');
    }, 15000);

    const cleanup = () => {
      clearInterval(heartbeat);
      job.listeners.delete(pushState);
    };

    job.listeners.add(pushState);
    req.on('close', cleanup);
    pushState();
  });

  // Pipeline observability metrics summary
  router.get('/api/ai/metrics', requireAuth, (req: AuthedRequest, res) => {
    try {
      const limit = Number(req.query.limit) || 50;
      const metrics = appDb.listPipelineMetrics(req.authUser!.id, limit);
      res.json({ metrics });
    } catch (err) {
      sendErrorResponse(res, err);
    }
  });

  // Module A: 5-Color Semantic Translation + Parallel RapidOCR + Deterministic CV Sidecar
  router.post('/api/jobs/parse-floorplan', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as ParseFloorplanPayload;
    if (!body?.imageBase64 || !body?.mimeType) {
      res.status(400).json({ error: '缺少户型位图数据（imageBase64 / mimeType）' });
      return;
    }

    let translatorRuntime: ResolvedSlotRuntime;
    try {
      enforceUserConcurrencyLimit(userId);
      translatorRuntime = resolveSlotRuntimeConfig(appDb, userId, 'purifier');
    } catch (err) {
      sendErrorResponse(res, err);
      return;
    }

    const stages: JobStageSnapshot[] = [
      { id: 'preprocess', label: '1. 图像预处理与规范化 (2048px)', status: 'pending' },
      { id: 'semantic_and_ocr', label: '2. 5 色语义底图翻译 + 并行 OCR', status: 'pending' },
      { id: 'align_and_vectorize', label: '3. ECC 仿射配准、质检与矢量化', status: 'pending' },
      { id: 'bim_assembly', label: '4. 4 级自动定尺与 BIM 装配', status: 'pending' },
    ];
    const job = createAsyncJob(userId, 'parse-floorplan', '正在启动 5 色语义底图与确定性矢量化管线...', stages);

    void runParseFloorplanTask(body, translatorRuntime, {
      job,
      appDb,
      userId,
      onProgress: (msg) => {
        job.progress = msg;
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      },
    })
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.progress = '底图语义翻译与矢量化完成';
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      progress: job.progress,
      stages: job.stages,
    });
  });

  // Multi-proposal CoT BIM planning job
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

    const resolvedEngine = resolvePlannerEngineVersion(body?.plannerEngine);
    const stages = buildProposalJobStages(resolvedEngine);
    const job = createAsyncJob(
      userId,
      'generate-proposals',
      resolvedEngine === 'v2'
        ? '正在启动神经符号 V2 空间规划管线...'
        : 'AI 正在深度推理 CoT 空间布局方案...',
      stages
    );
    const PROPOSAL_JOB_TIMEOUT_MS = 6 * 60 * 1000;
    let settled = false;
    const jobTimeout = setTimeout(() => {
      if (settled || job.status !== 'running') return;
      settled = true;
      console.error(
        `[aiTasks] generate-proposals job ${job.id} exceeded ${PROPOSAL_JOB_TIMEOUT_MS}ms (model=${runtime.model}, lastProgress=${job.progress})`
      );
      attachJobError(
        job,
        new HttpTaskError(
          504,
          `方案生成超时（模型「${runtime.model}」响应超过 6 分钟，最后阶段：${job.progress}），请重试或切换更快的推理模型`
        )
      );
    }, PROPOSAL_JOB_TIMEOUT_MS);

    void runGenerateProposalsTask(
      body,
      runtime,
      (msg) => {
        if (settled) return;
        job.progress = msg;
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      },
      job
    )
      .then((result) => {
        if (settled) return;
        settled = true;
        clearTimeout(jobTimeout);
        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(jobTimeout);
        attachJobError(job, err);
      });

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      progress: job.progress,
      stages: job.stages,
    });
  });

  // Single-room isolated regeneration job (V2 closed-boundary Stage 2)
  router.post('/api/jobs/regenerate-room', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.authUser!.id;
    const body = req.body as RegenerateRoomPayload;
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

    const stages = buildRegenerateRoomJobStages();
    const job = createAsyncJob(
      userId,
      'regenerate-room',
      '正在启动单房间隔离局部重生成...',
      stages
    );

    void runRegenerateRoomTask(
      body,
      runtime,
      (msg) => {
        job.progress = msg;
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      },
      job
    )
      .then((result) => {
        job.status = 'completed';
        job.result = result;
        job.progress = '单房间局部重生成完成';
        job.updatedAt = Date.now();
        notifyJobListeners(job);
      })
      .catch((err) => {
        attachJobError(job, err);
      });

    res.status(202).json({
      jobId: job.id,
      status: job.status,
      progress: job.progress,
      stages: job.stages,
    });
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
      notifyJobListeners(job);
    })
      .then((result) => {
        if (normalized.editMode !== 'inpaint' && normalized.persistTarget) {
          const pt = normalized.persistTarget;
          try {
            job.progress = '正在写入云端项目图库...';
            job.updatedAt = Date.now();
            notifyJobListeners(job);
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
            notifyJobListeners(job);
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
            notifyJobListeners(job);
            return;
          }
        }

        job.status = 'completed';
        job.result = result;
        job.updatedAt = Date.now();
        notifyJobListeners(job);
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
      const translatorRuntime = resolveSlotRuntimeConfig(appDb, req.authUser!.id, 'purifier');
      const result = await runParseFloorplanTask(req.body as ParseFloorplanPayload, translatorRuntime, {
        appDb,
        userId: req.authUser!.id,
      });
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

  router.post('/api/regenerate-room', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const runtime = resolveSlotRuntimeConfig(appDb, req.authUser!.id, 'planning');
      const result = await runRegenerateRoomTask(req.body as RegenerateRoomPayload, runtime);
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
