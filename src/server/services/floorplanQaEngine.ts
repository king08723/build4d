import { Type, type Schema } from '@google/genai';
import type { BimDocument, DesignProposal } from '../../shared/bimSchema';
import type { FloorplanQaReport } from '../../shared/jobProgress';
import type { RenderStyleId } from '../../lib/renderPromptBuilder';
import type { AppDatabase } from '../db';
import { defaultImageGenAdapter } from '../providers/imageGenAdapter';
import type { ResolvedSlotRuntime, TaggedImageInput } from '../providers/types';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import type { ConstraintAssetsBundle } from './constraintAssetRenderer';
import { compileFloorplanRenderPrompt } from './floorplanPromptCompiler';
import { extractMoodboardPaletteText } from './moodboardExtractor';

const QA_VISION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    overall_score: { type: Type.NUMBER },
    structural_integrity: {
      type: Type.OBJECT,
      properties: {
        passed: { type: Type.BOOLEAN },
        issues: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['passed', 'issues'],
    },
    orthographic_2d: {
      type: Type.OBJECT,
      properties: {
        passed: { type: Type.BOOLEAN },
        issues: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['passed', 'issues'],
    },
    ergonomic_common_sense: {
      type: Type.OBJECT,
      properties: {
        passed: { type: Type.BOOLEAN },
        issues: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['passed', 'issues'],
    },
    visual_cleanliness: {
      type: Type.OBJECT,
      properties: {
        passed: { type: Type.BOOLEAN },
        issues: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: ['passed', 'issues'],
    },
    correction_directives_en: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: [
    'overall_score',
    'structural_integrity',
    'orthographic_2d',
    'ergonomic_common_sense',
    'visual_cleanliness',
    'correction_directives_en',
  ],
};

const QA_OPENAI_JSON_HINT = `【Vision QA JSON 契约（只输出单个合法 JSON 对象）】
{
  "overall_score": 88,
  "structural_integrity": { "passed": true, "issues": [] },
  "orthographic_2d": { "passed": true, "issues": [] },
  "ergonomic_common_sense": { "passed": true, "issues": [] },
  "visual_cleanliness": { "passed": true, "issues": [] },
  "correction_directives_en": []
}`;

function dilateBinaryMask(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const temp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[rowOff + x]) {
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(w - 1, x + radius);
        for (let xx = x0; xx <= x1; xx++) temp[rowOff + xx] = 1;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      for (let yy = y0; yy <= y1; yy++) {
        if (temp[yy * w + x]) {
          out[y * w + x] = 1;
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Gate 1: Deterministic pixel-level wall overlap & orthographic tilt verification at <= 768px.
 * Zero token cost, fast (~150ms), blocks severe structural drift or 2.5D projection immediately.
 */
export async function runDeterministicStructureCheck(params: {
  structureBaseBase64: string;
  structureMaskBase64: string;
  generatedBase64: string;
  maxEdgePx?: number;
}): Promise<FloorplanQaReport['pixelCheck']> {
  const sharpMod = await import('sharp');
  const sharp = sharpMod.default;
  const maxEdge = Math.max(256, Math.min(768, params.maxEdgePx ?? 768));

  const baseMeta = await sharp(Buffer.from(params.structureBaseBase64, 'base64')).metadata();
  const srcW = baseMeta.width || 1024;
  const srcH = baseMeta.height || 1024;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const w = Math.max(128, Math.round(srcW * scale));
  const h = Math.max(128, Math.round(srcH * scale));

  const [baseGray, maskGray, genGray] = await Promise.all([
    sharp(Buffer.from(params.structureBaseBase64, 'base64'))
      .flatten({ background: '#ffffff' })
      .resize(w, h, { fit: 'fill' })
      .grayscale()
      .raw()
      .toBuffer(),
    sharp(Buffer.from(params.structureMaskBase64, 'base64'))
      .flatten({ background: '#000000' })
      .resize(w, h, { fit: 'fill' })
      .grayscale()
      .raw()
      .toBuffer(),
    sharp(Buffer.from(params.generatedBase64, 'base64'))
      .flatten({ background: '#ffffff' })
      .resize(w, h, { fit: 'fill' })
      .grayscale()
      .raw()
      .toBuffer(),
  ]);

  const total = w * h;
  const baseWalls = new Uint8Array(total);
  const lockedWalls = new Uint8Array(total);
  const genDark = new Uint8Array(total);

  let baseWallCount = 0;
  let lockedWallCount = 0;
  let baseMinX = w, baseMaxX = 0, baseMinY = h, baseMaxY = 0;
  let genMinX = w, genMaxX = 0, genMinY = h, genMaxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const isBaseWall = baseGray[idx] < 110;
      const isMaskLocked = maskGray[idx] > 128;
      const isGenWall = genGray[idx] < 135;

      if (isBaseWall) {
        baseWalls[idx] = 1;
        baseWallCount++;
        if (x < baseMinX) baseMinX = x;
        if (x > baseMaxX) baseMaxX = x;
        if (y < baseMinY) baseMinY = y;
        if (y > baseMaxY) baseMaxY = y;
        if (isMaskLocked) {
          lockedWalls[idx] = 1;
          lockedWallCount++;
        }
      }
      if (isGenWall) {
        genDark[idx] = 1;
        if (x < genMinX) genMinX = x;
        if (x > genMaxX) genMaxX = x;
        if (y < genMinY) genMinY = y;
        if (y > genMaxY) genMaxY = y;
      }
    }
  }

  if (baseWallCount < 30) {
    return { wallRecall: 1, outlineDrift: 0, tiltSymmetryScore: 1, passed: true };
  }

  // Allow 3px morphological dilation tolerance for anti-aliasing / wall plaster finish
  const genDilated = dilateBinaryMask(genDark, w, h, 3);
  const useLocked = lockedWallCount >= 30;
  const targetWalls = useLocked ? lockedWalls : baseWalls;
  const targetCount = useLocked ? lockedWallCount : baseWallCount;

  let hitCount = 0;
  for (let i = 0; i < total; i++) {
    if (targetWalls[i] && genDilated[i]) hitCount++;
  }
  const wallRecall = Number((hitCount / Math.max(1, targetCount)).toFixed(3));

  // Detect ink/content spilling outside the building envelope
  const padPx = Math.max(6, Math.round(Math.min(w, h) * 0.02));
  const envMinX = Math.max(0, baseMinX - padPx);
  const envMaxX = Math.min(w - 1, baseMaxX + padPx);
  const envMinY = Math.max(0, baseMinY - padPx);
  const envMaxY = Math.min(h - 1, baseMaxY + padPx);

  let outerNonWhite = 0;
  let outerArea = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < envMinX || x > envMaxX || y < envMinY || y > envMaxY) {
        outerArea++;
        if (genGray[y * w + x] < 215) outerNonWhite++;
      }
    }
  }
  const outlineDrift = Number((outerNonWhite / Math.max(1, outerArea)).toFixed(3));

  // Check bounding box aspect symmetry between base walls and generated dark structures
  const baseSpanW = Math.max(1, baseMaxX - baseMinX);
  const baseSpanH = Math.max(1, baseMaxY - baseMinY);
  const genSpanW = Math.max(1, genMaxX - genMinX);
  const genSpanH = Math.max(1, genMaxY - genMinY);
  const wDiff = Math.abs(genSpanW - baseSpanW) / baseSpanW;
  const hDiff = Math.abs(genSpanH - baseSpanH) / baseSpanH;
  const tiltSymmetryScore = Number(Math.max(0, 1 - (wDiff + hDiff) * 0.8).toFixed(3));

  const reasons: string[] = [];
  if (wallRecall < 0.72) {
    reasons.push(`Locked structural wall overlap too low (wallRecall=${wallRecall} < 0.72)`);
  }
  if (outlineDrift > 0.16) {
    reasons.push(`Floorplan spilled outside structural boundary (outlineDrift=${outlineDrift} > 0.16)`);
  }
  if (tiltSymmetryScore < 0.72) {
    reasons.push(`Floorplan aspect/scale distorted (symmetry=${tiltSymmetryScore} < 0.72)`);
  }

  return {
    wallRecall,
    outlineDrift,
    tiltSymmetryScore,
    passed: reasons.length === 0,
    ...(reasons.length > 0 ? { reason: reasons.join('; ') } : {}),
  };
}

interface VisionQaRawResponse {
  overall_score: number;
  structural_integrity: { passed: boolean; issues: string[] };
  orthographic_2d: { passed: boolean; issues: string[] };
  ergonomic_common_sense: { passed: boolean; issues: string[] };
  visual_cleanliness: { passed: boolean; issues: string[] };
  correction_directives_en: string[];
}

/**
 * Gate 2: Vision QA verifying the 4 architectural redlines against `structure_base`.
 */
export async function runVisionQaRedlines(params: {
  structureBaseBase64: string;
  generatedBase64: string;
  generatedMimeType: string;
  runtime: ResolvedSlotRuntime;
}): Promise<NonNullable<FloorplanQaReport['visionQa']>> {
  const promptText = `You are a strict architectural drawing QA inspector.
Compare Image 1 (ground-truth structural blueprint \`structure_base\`) with Image 2 (generated 2D colored architectural floorplan).

Inspect Image 2 strictly against the 4 REDLINE criteria:
1. structural_integrity: All load-bearing dark walls, exterior walls, windows, entry door, and plumbing shafts in Image 1 must remain in exact positions and proportions without missing, shifted, or sealed openings.
2. orthographic_2d: Image 2 must be a STRICT 90-degree flat top-down orthographic 2D plan with ZERO 2.5D tilt, ZERO isometric wall height, and ZERO perspective vanishing point.
3. ergonomic_common_sense: Furniture proportions must be realistic, aisles unobstructed, doors able to swing freely, and bathroom/kitchen fixtures properly oriented without overlapping walls.
4. visual_cleanliness: Image 2 must be completely clean — ZERO leftover colored zoning rectangles, ZERO guide borders, ZERO English/Chinese label text (e.g., "KING BED", "SOFA", garbled text), ZERO dimension lines or watermarks.

Return overall_score (0..100). If any redline fails, provide concise actionable English fixes in correction_directives_en.`;

  const res = await defaultVisionAdapter.invokeStructuredJson<VisionQaRawResponse>(params.runtime, {
    promptText,
    images: [
      {
        role: 'structure_base',
        base64: params.structureBaseBase64,
        mimeType: 'image/png',
      },
      {
        role: 'source',
        base64: params.generatedBase64,
        mimeType: params.generatedMimeType,
      },
    ],
    geminiSchema: QA_VISION_SCHEMA,
    openaiJsonHint: QA_OPENAI_JSON_HINT,
    thinkingMode: 'low',
    progressLabel: '正在执行 2D 彩平图 4 红线 Vision QA 质检',
  });

  const d = res.data;
  return {
    overallScore: Math.max(0, Math.min(100, Math.round(Number(d.overall_score) || 0))),
    redlines: {
      structuralIntegrity: d.structural_integrity || { passed: true, issues: [] },
      orthographic2d: d.orthographic_2d || { passed: true, issues: [] },
      ergonomicCommonSense: d.ergonomic_common_sense || { passed: true, issues: [] },
      visualCleanliness: d.visual_cleanliness || { passed: true, issues: [] },
    },
    correctionDirectivesEn: Array.isArray(d.correction_directives_en)
      ? d.correction_directives_en.filter(Boolean)
      : [],
  };
}

export interface QaGenerationLoopResult {
  imageBase64: string;
  mimeType: string;
  modelNotes?: string;
  bestReport: FloorplanQaReport;
  qaHistory: FloorplanQaReport[];
  degradationApplied: string[];
}

/**
 * Generates a Scheme B 2D colored floorplan guarded by Gate 1 (pixel alignment check)
 * and Gate 2 (Vision QA 4 redlines), automatically retrying up to `maxRetries` times
 * and always returning the highest-scoring candidate.
 */
export async function generateFloorplanWithQaLoop(params: {
  document: BimDocument;
  proposal: DesignProposal;
  assets: ConstraintAssetsBundle;
  styleId: RenderStyleId | string;
  clientBrief?: string;
  renderRuntime: ResolvedSlotRuntime;
  visionRuntime?: ResolvedSlotRuntime;
  qaRuntime?: ResolvedSlotRuntime;
  moodboard?: { base64: string; mimeType: string };
  maxRetries?: number;
  enableVisionQa?: boolean;
  appDb?: AppDatabase;
  userId?: string;
  onProgress?: (msg: string, report?: FloorplanQaReport) => void;
}): Promise<QaGenerationLoopResult> {
  const {
    document,
    proposal,
    assets,
    styleId,
    clientBrief,
    renderRuntime,
    visionRuntime,
    qaRuntime,
    moodboard,
    appDb,
    userId,
    onProgress,
  } = params;

  const envRetryOn = process.env.ENABLE_FLOORPLAN_QA_RETRY !== 'false';
  const maxRetries = envRetryOn ? Math.max(0, Math.min(2, params.maxRetries ?? 2)) : 0;
  const maxAttempts = 1 + maxRetries;
  const effectiveQaRuntime = qaRuntime || visionRuntime;
  const useVisionQa = Boolean(params.enableVisionQa !== false && effectiveQaRuntime);

  const capabilities = defaultImageGenAdapter.resolveCapabilities(renderRuntime);
  const canUseMoodboardImg =
    Boolean(moodboard?.base64) &&
    capabilities.supportsMultiRef &&
    capabilities.maxReferenceImages >= 2 &&
    capabilities.supportsStyleMoodboard;

  let moodboardPaletteEn = '';
  if (moodboard?.base64 && !canUseMoodboardImg) {
    onProgress?.('当前生图模型不支持多图参考，正在用视觉模型提炼参考图色卡...');
    moodboardPaletteEn = await extractMoodboardPaletteText({
      imageBase64: moodboard.base64,
      mimeType: moodboard.mimeType,
      visionRuntime: visionRuntime || effectiveQaRuntime,
    });
  }

  let bestCandidate: {
    imageBase64: string;
    mimeType: string;
    modelNotes?: string;
    report: FloorplanQaReport;
    degradationApplied: string[];
  } | null = null;
  const qaHistory: FloorplanQaReport[] = [];

  let nextCorrectionDirectives: string[] = [];
  let nextPixelHint: string | undefined;
  const loopStartedAt = Date.now();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const attemptStartedAt = Date.now();
    onProgress?.(
      attempt === 1
        ? `正在调用「${renderRuntime.model}」渲染 2D 强约束彩平图...`
        : `第 ${attempt}/${maxAttempts} 次尝试：正在注入质检修正指令重新渲染彩平图...`
    );

    const promptText = compileFloorplanRenderPrompt({
      document,
      proposal,
      styleId,
      clientBrief,
      capabilities,
      hasMoodboardImage: Boolean(moodboard?.base64),
      moodboardPaletteEn,
      qaCorrectionDirectivesEn: nextCorrectionDirectives,
      pixelDriftHintEn: nextPixelHint,
    });

    const inputImages: TaggedImageInput[] = [
      {
        role: 'structure_base',
        base64: assets.structureBaseBase64,
        mimeType: assets.structureBaseMimeType,
      },
      {
        role: 'zoning_guide',
        base64: assets.zoningGuideBase64,
        mimeType: assets.zoningGuideMimeType,
      },
      ...(capabilities.supportsInpaintMask
        ? [
            {
              role: 'structure_mask' as const,
              base64: assets.structureMaskBase64,
              mimeType: assets.structureMaskMimeType,
            },
          ]
        : []),
      ...(canUseMoodboardImg && moodboard
        ? [
            {
              role: 'moodboard' as const,
              base64: moodboard.base64,
              mimeType: moodboard.mimeType,
            },
          ]
        : []),
    ];

    const genRes = await defaultImageGenAdapter.generate(renderRuntime, {
      taskKind: 'floorplan_colored',
      promptText,
      images: inputImages,
      aspectRatio: assets.aspectRatio,
      targetResolution: '2K',
      editMode: 'generate',
    });

    // Gate 1: Deterministic pixel alignment check
    onProgress?.(`第 ${attempt} 轮：正在执行墙体像素重合度确定性校验...`);
    const pixelCheck = await runDeterministicStructureCheck({
      structureBaseBase64: assets.structureBaseBase64,
      structureMaskBase64: assets.structureMaskBase64,
      generatedBase64: genRes.imageBase64,
    });

    let visionQa: FloorplanQaReport['visionQa'];
    let finalScore = Math.round(pixelCheck.wallRecall * 75 + (1 - pixelCheck.outlineDrift) * 25);
    let passed = pixelCheck.passed;

    if (!pixelCheck.passed) {
      nextPixelHint =
        pixelCheck.reason ||
        'Maintain 100% alignment with Image 1 dark structural walls and prevent 2.5D tilt or boundary overflow.';
      nextCorrectionDirectives = [
        'Keep every dark wall, window, and door in Image 1 strictly fixed without shifting or deleting walls.',
        'Ensure strict 90-degree flat top-down orthographic view with pure white outer margin.',
      ];
    } else if (useVisionQa && effectiveQaRuntime) {
      onProgress?.(`第 ${attempt} 轮：像素校验通过，正在执行 Vision QA 4 红线核查...`);
      try {
        visionQa = await runVisionQaRedlines({
          structureBaseBase64: assets.structureBaseBase64,
          generatedBase64: genRes.imageBase64,
          generatedMimeType: genRes.mimeType,
          runtime: effectiveQaRuntime,
        });
        const allRedlinesOk =
          visionQa.redlines.structuralIntegrity.passed &&
          visionQa.redlines.orthographic2d.passed &&
          visionQa.redlines.ergonomicCommonSense.passed &&
          visionQa.redlines.visualCleanliness.passed;
        passed = allRedlinesOk && visionQa.overallScore >= 75;
        finalScore = Math.round(visionQa.overallScore * 0.75 + pixelCheck.wallRecall * 25);
        if (!passed) {
          nextPixelHint = undefined;
          nextCorrectionDirectives =
            visionQa.correctionDirectivesEn.length > 0
              ? visionQa.correctionDirectivesEn
              : [
                  ...visionQa.redlines.structuralIntegrity.issues,
                  ...visionQa.redlines.orthographic2d.issues,
                  ...visionQa.redlines.ergonomicCommonSense.issues,
                  ...visionQa.redlines.visualCleanliness.issues,
                ].slice(0, 6);
        }
      } catch {
        // If Vision QA call fails transiently, fall back gracefully to deterministic pixel check result
        passed = pixelCheck.passed;
      }
    }

    const report: FloorplanQaReport = {
      attemptIndex: attempt,
      pixelCheck,
      ...(visionQa ? { visionQa } : {}),
      finalScore,
      passed,
      degradationApplied: genRes.degradationApplied,
      durationMs: Date.now() - attemptStartedAt,
    };
    qaHistory.push(report);
    onProgress?.(
      passed
        ? `第 ${attempt} 轮质检通过（综合得分 ${finalScore}/100，墙体重合度 ${Math.round(pixelCheck.wallRecall * 100)}%）`
        : `第 ${attempt} 轮未完全达标（得分 ${finalScore}/100），准备自动修正...`,
      report
    );

    if (!bestCandidate || report.finalScore > bestCandidate.report.finalScore) {
      bestCandidate = {
        imageBase64: genRes.imageBase64,
        mimeType: genRes.mimeType,
        modelNotes: genRes.modelNotes,
        report,
        degradationApplied: genRes.degradationApplied,
      };
    }

    if (passed) {
      break;
    }
  }

  const chosen = bestCandidate!;
  if (appDb && userId) {
    try {
      appDb.recordPipelineMetric(userId, {
        jobKind: 'generate-design-plans',
        model: renderRuntime.model,
        wallRecall: chosen.report.pixelCheck.wallRecall,
        outlineDrift: chosen.report.pixelCheck.outlineDrift,
        qaScore: chosen.report.finalScore,
        qaPassed: chosen.report.passed,
        retryCount: Math.max(0, qaHistory.length - 1),
        degradationApplied: chosen.degradationApplied,
        durationMs: Date.now() - loopStartedAt,
      });
    } catch {
      // Non-fatal observability write
    }
  }

  return {
    imageBase64: chosen.imageBase64,
    mimeType: chosen.mimeType,
    modelNotes: chosen.modelNotes,
    bestReport: chosen.report,
    qaHistory,
    degradationApplied: chosen.degradationApplied,
  };
}
