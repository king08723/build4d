import { useCallback, useState } from 'react';
import type { BimDocument, DesignPlanAsset, DesignProposal } from '../shared/bimSchema';
import type { FloorplanQaReport, JobStageSnapshot } from '../shared/jobProgress';
import type { AuthUser, ModelSlotId } from '../shared/modelConfig';
import { analyzeFloorplanBitmap } from '../lib/cvPreAnalyzer';
import type { RectificationStats } from '../lib/floorplanRectifier';
import { enrichProposalWithConstructionPlans } from '../lib/constructionSync';
import type { RenderStyleId } from '../lib/renderPromptBuilder';
import { useBimStore } from '../store/useBimStore';
import { useViewportStore } from '../store/useViewportStore';
import { useWorkflowStore } from '../store/useWorkflowStore';
import { useRenderStore } from '../store/useRenderStore';

export class ApiJobError extends Error {
  status: number;
  code?: string;
  slot?: ModelSlotId;
  details?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    extra?: { code?: string; slot?: ModelSlotId; details?: Record<string, unknown> }
  ) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.slot = extra?.slot;
    this.details = extra?.details;
  }
}

export interface JobProgressMeta {
  stages?: JobStageSnapshot[];
  qaHistory?: FloorplanQaReport[];
  degradationNotices?: string[];
}

interface JobStatusPayload<T> {
  status?: 'running' | 'completed' | 'failed';
  progress?: string;
  stages?: JobStageSnapshot[];
  qaHistory?: FloorplanQaReport[];
  degradationNotices?: string[];
  result?: T;
  error?: string;
  errorStatus?: number;
  code?: string;
  slot?: ModelSlotId;
  details?: Record<string, unknown>;
}

export async function runAsyncJob<T>(
  startUrl: string,
  body: unknown,
  onProgress?: (text: string, meta?: JobProgressMeta) => void
): Promise<T> {
  let startRes: Response;
  try {
    startRes = await fetch(startUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('无法连接到推理服务，请刷新页面后重试');
  }

  const startRaw = await startRes.text();
  let startPayload: {
    jobId?: string;
    progress?: string;
    stages?: JobStageSnapshot[];
    error?: string;
    code?: string;
    slot?: ModelSlotId;
    details?: Record<string, unknown>;
  } = {};
  try {
    startPayload = startRaw ? JSON.parse(startRaw) : {};
  } catch {
    throw new ApiJobError(
      startRes.status,
      `服务器返回异常响应（HTTP ${startRes.status}），请刷新页面后重试`
    );
  }

  if (!startRes.ok || !startPayload.jobId) {
    throw new ApiJobError(
      startRes.status,
      startPayload.error || `任务启动失败（HTTP ${startRes.status}）`,
      { code: startPayload.code, slot: startPayload.slot, details: startPayload.details }
    );
  }

  if (startPayload.progress || startPayload.stages) {
    onProgress?.(startPayload.progress || '任务已启动...', { stages: startPayload.stages });
  }

  const jobId = startPayload.jobId;
  const maxWaitMs = 8 * 60 * 1000;
  const startedAt = Date.now();

  // Prefer SSE real-time stage stream; automatically fall back to 2s polling if EventSource fails
  if (typeof EventSource !== 'undefined') {
    const sseOutcome = await new Promise<
      { kind: 'done'; result: T } | { kind: 'error'; err: Error } | { kind: 'fallback' }
    >((resolve) => {
      let settled = false;
      const es = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/stream`);
      const timeoutId = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        es.close();
        resolve({ kind: 'error', err: new Error('AI 深度推理耗时过长，请稍后重试') });
      }, maxWaitMs);

      const finish = (outcome: { kind: 'done'; result: T } | { kind: 'error'; err: Error } | { kind: 'fallback' }) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        es.close();
        resolve(outcome);
      };

      es.onmessage = (evt) => {
        try {
          const payload = JSON.parse(evt.data) as JobStatusPayload<T>;
          if (payload.progress || payload.stages) {
            onProgress?.(payload.progress || '', {
              stages: payload.stages,
              qaHistory: payload.qaHistory,
              degradationNotices: payload.degradationNotices,
            });
          }
          if (payload.status === 'completed' && payload.result !== undefined) {
            finish({ kind: 'done', result: payload.result });
          } else if (payload.status === 'failed') {
            finish({
              kind: 'error',
              err: new ApiJobError(
                payload.errorStatus || 500,
                payload.error || 'AI 推理任务执行失败，请重试',
                { code: payload.code, slot: payload.slot, details: payload.details }
              ),
            });
          }
        } catch {
          // Ignore malformed SSE ping/frame
        }
      };

      es.onerror = () => {
        // Fall back gracefully to HTTP polling
        finish({ kind: 'fallback' });
      };
    });

    if (sseOutcome.kind === 'done') return sseOutcome.result;
    if (sseOutcome.kind === 'error') throw sseOutcome.err;
  }

  let consecutiveNetErrors = 0;

  while (Date.now() - startedAt < maxWaitMs) {
    await new Promise((resolve) => setTimeout(resolve, 2000));

    let pollRes: Response;
    try {
      pollRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
        method: 'GET',
        cache: 'no-store',
      });
      consecutiveNetErrors = 0;
    } catch {
      consecutiveNetErrors += 1;
      if (consecutiveNetErrors >= 5) {
        throw new Error('与服务器的连接中断，请检查网络或刷新页面后重试');
      }
      continue;
    }

    const pollRaw = await pollRes.text();
    let pollPayload: JobStatusPayload<T> = {};
    try {
      pollPayload = pollRaw ? JSON.parse(pollRaw) : {};
    } catch {
      consecutiveNetErrors += 1;
      if (consecutiveNetErrors >= 5) {
        throw new Error(`服务器返回异常响应（HTTP ${pollRes.status}），请刷新页面后重试`);
      }
      continue;
    }

    if (!pollRes.ok) {
      throw new ApiJobError(
        pollRes.status,
        pollPayload.error || `查询任务状态失败（HTTP ${pollRes.status}）`,
        { code: pollPayload.code, slot: pollPayload.slot, details: pollPayload.details }
      );
    }

    if (pollPayload.progress || pollPayload.stages) {
      onProgress?.(pollPayload.progress || '', {
        stages: pollPayload.stages,
        qaHistory: pollPayload.qaHistory,
        degradationNotices: pollPayload.degradationNotices,
      });
    }

    if (pollPayload.status === 'completed' && pollPayload.result !== undefined) {
      return pollPayload.result;
    }

    if (pollPayload.status === 'failed') {
      throw new ApiJobError(
        pollPayload.errorStatus || 500,
        pollPayload.error || 'AI 推理任务执行失败，请重试',
        { code: pollPayload.code, slot: pollPayload.slot, details: pollPayload.details }
      );
    }
  }

  throw new Error('AI 深度推理耗时过长，请稍后重试');
}

export interface GenerateSchemeBDesignPlanParams {
  proposalId?: string;
  styleId?: RenderStyleId;
  moodboardBase64?: string;
  moodboardMimeType?: string;
  maxQaRetries?: number;
  enableVisionQa?: boolean;
}

export interface UseAiPipelineParams {
  doc: BimDocument;
  docRef: React.MutableRefObject<BimDocument>;
  authUserRef: React.MutableRefObject<AuthUser | null>;
  activeProjectId: string | null;
  designPlanCandidates: DesignPlanAsset[];
  setDesignPlanCandidates: React.Dispatch<React.SetStateAction<DesignPlanAsset[]>>;
  canvasDesignPlanId: string | null;
  setCanvasDesignPlanId: React.Dispatch<React.SetStateAction<string | null>>;
  createCloudProjectFromCurrent: (
    targetDoc: BimDocument,
    explicitName?: string
  ) => Promise<string | null>;
  ensureActiveProjectId: (targetDoc?: BimDocument) => Promise<string | null>;
  setStorageUsedBytes: React.Dispatch<React.SetStateAction<number>>;
  setStorageQuotaBytes: React.Dispatch<React.SetStateAction<number>>;
  setAuthReasonHint: React.Dispatch<React.SetStateAction<string | null>>;
  setAuthModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setModelHighlightSlot: React.Dispatch<React.SetStateAction<ModelSlotId | null>>;
  setModelReasonHint: React.Dispatch<React.SetStateAction<string | null>>;
  setModelModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: (msg: string) => void;
}

export function useAiPipeline({
  doc,
  docRef,
  authUserRef,
  activeProjectId,
  setDesignPlanCandidates,
  setCanvasDesignPlanId,
  createCloudProjectFromCurrent,
  ensureActiveProjectId,
  setStorageUsedBytes,
  setStorageQuotaBytes,
  setAuthReasonHint,
  setAuthModalOpen,
  setModelHighlightSlot,
  setModelReasonHint,
  setModelModalOpen,
  showToast,
}: UseAiPipelineParams) {
  const resetDocument = useBimStore((s) => s.resetDocument);
  const commitDoc = useBimStore((s) => s.commitDoc);
  const setAiOriginalProposals = useBimStore((s) => s.setAiOriginalProposals);
  const setActiveProposalId = useBimStore((s) => s.setActiveProposalId);
  const setFinalizedProposalId = useBimStore((s) => s.setFinalizedProposalId);

  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);

  const cvResult = useWorkflowStore((s) => s.cvResult);
  const rectifiedOverlayUrl = useWorkflowStore((s) => s.rectifiedOverlayUrl);
  const clientBrief = useWorkflowStore((s) => s.clientBrief);
  const setCvResult = useWorkflowStore((s) => s.setCvResult);
  const setRectifiedOverlayUrl = useWorkflowStore((s) => s.setRectifiedOverlayUrl);
  const setSemanticOverlayUrl = useWorkflowStore((s) => s.setSemanticOverlayUrl);
  const setScaleCalibrateHintVisible = useWorkflowStore((s) => s.setScaleCalibrateHintVisible);
  const setIsParsing = useWorkflowStore((s) => s.setIsParsing);
  const setParseProgress = useWorkflowStore((s) => s.setParseProgress);
  const setParseStages = useWorkflowStore((s) => s.setParseStages);
  const setParseMeta = useWorkflowStore((s) => s.setParseMeta);
  const setParseError = useWorkflowStore((s) => s.setParseError);
  const setParseErrorDetail = useWorkflowStore((s) => s.setParseErrorDetail);
  const setRectificationStats = useWorkflowStore((s) => s.setRectificationStats);
  const setIsGeneratingProposals = useWorkflowStore((s) => s.setIsGeneratingProposals);
  const setDesignProgress = useWorkflowStore((s) => s.setDesignProgress);
  const setDesignError = useWorkflowStore((s) => s.setDesignError);
  const setStage = useWorkflowStore((s) => s.setStage);
  const setLeftDrawerTab = useWorkflowStore((s) => s.setLeftDrawerTab);
  const setLeftPanelOpen = useWorkflowStore((s) => s.setLeftPanelOpen);

  const setRenderGallery = useRenderStore((s) => s.setRenderGallery);
  const renderStyleId = useRenderStore((s) => s.renderStyleId);

  const [isGeneratingDesignPlans, setIsGeneratingDesignPlans] = useState(false);
  const [designPlanProgress, setDesignPlanProgress] = useState<string | null>(null);
  const [designPlanStages, setDesignPlanStages] = useState<JobStageSnapshot[]>([]);
  const [designPlanQaHistory, setDesignPlanQaHistory] = useState<FloorplanQaReport[]>([]);
  const [designPlanStudioOpen, setDesignPlanStudioOpen] = useState(false);
  const [designPlanStudioInitialId, setDesignPlanStudioInitialId] = useState<string | null>(null);
  const [jointParsingPlanId, setJointParsingPlanId] = useState<string | null>(null);

  const handleAiError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiJobError) {
        if (err.code === 'AUTH_REQUIRED' || err.status === 401) {
          setAuthReasonHint(err.message || '请先登录后再调用 AI 服务');
          setAuthModalOpen(true);
          return;
        }
        if (err.code === 'MODEL_CONFIG_REQUIRED') {
          setModelHighlightSlot(err.slot || null);
          setModelReasonHint(err.message);
          setModelModalOpen(true);
          return;
        }
      }
      showToast(err instanceof Error ? err.message : '操作失败，请重试');
    },
    [
      setAuthReasonHint,
      setAuthModalOpen,
      setModelHighlightSlot,
      setModelReasonHint,
      setModelModalOpen,
      showToast,
    ]
  );

  const handleUploadFile = useCallback(
    async (file: File) => {
      setParseError(null);
      setParseErrorDetail(null);
      setParseStages([]);
      setParseMeta(null);
      try {
        const analysis = await analyzeFloorplanBitmap(file);
        setCvResult(analysis);
        setScaleCalibrateHintVisible(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '位图预分析失败';
        setParseError(msg);
        setParseErrorDetail({ message: msg });
      }
    },
    [setCvResult, setParseError, setParseErrorDetail, setParseStages, setParseMeta, setScaleCalibrateHintVisible]
  );

  const handleRunHybridParse = useCallback(async (overrideFileAnalysis?: { base64: string; mimeType: string }): Promise<boolean> => {
    const imgB64 = overrideFileAnalysis?.base64 || cvResult?.originalBase64Payload || cvResult?.base64Payload;
    const imgMime = overrideFileAnalysis?.mimeType || cvResult?.originalMimeType || cvResult?.mimeType;
    if (!imgB64 || !imgMime) return false;
    setIsParsing(true);
    setParseProgress('正在启动 5 色语义翻译与确定性 CV 矢量化...');
    setParseStages([]);
    setParseError(null);
    setParseErrorDetail(null);
    try {
      const payload = await runAsyncJob<{
        document?: BimDocument;
        stats?: RectificationStats;
        rectifiedImageDataUrl?: string;
        semanticOverlayDataUrl?: string;
        preprocessMeta?: {
          sourceType?: string;
        };
        extractionMeta?: {
          translatorModel?: string;
          ocrItemCount?: number;
          cvLatencyMs?: number;
          retryCount?: number;
          calibrationSource?: string;
          calibrationSummary?: string;
        };
      }>(
        '/api/jobs/parse-floorplan',
        {
          imageBase64: imgB64,
          mimeType: imgMime,
          projectName: doc.meta.project_name || '解析户型工程',
        },
        (msg, meta) => {
          if (msg) setParseProgress(msg);
          if (meta?.stages) setParseStages(meta.stages);
        }
      );
      if (!payload.document) {
        throw new Error('语义底图解析未返回有效 BIM 数据');
      }
      resetDocument(payload.document, {
        originalsMap: {},
        activeProposalId: null,
        finalizedProposalId: null,
      });
      setRectifiedOverlayUrl(payload.rectifiedImageDataUrl || null);
      setSemanticOverlayUrl(payload.semanticOverlayDataUrl || null);
      setRectificationStats(payload.stats || null);
      setParseMeta({
        sourceType: payload.preprocessMeta?.sourceType,
        translatorModel: payload.extractionMeta?.translatorModel,
        ocrItemCount: payload.extractionMeta?.ocrItemCount,
        cvLatencyMs: payload.extractionMeta?.cvLatencyMs,
        retryCount: payload.extractionMeta?.retryCount,
        calibrationSource: payload.extractionMeta?.calibrationSource,
        calibrationSummary: payload.extractionMeta?.calibrationSummary,
        semanticPreviewDataUrl: payload.semanticOverlayDataUrl,
      });
      setRenderGallery([]);
      setSelectedEntity(null);
      setStage('base');
      setScaleCalibrateHintVisible(false);
      setLeftPanelOpen(false);
      if (authUserRef.current) {
        void createCloudProjectFromCurrent(payload.document).catch(() => {
          // Ignore silent cloud creation error
        });
      }
      showToast('矢量化完成，已开启 35% 原图透底（按 V 键速切透明度）');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解析请求失败';
      setParseError(msg);
      const apiErr = err instanceof ApiJobError ? err : null;
      const details = apiErr?.details as
        | {
            reasons?: string[];
            originalPreviewDataUrl?: string;
            failedSemanticPreviewDataUrl?: string;
            rectifiedImageDataUrl?: string;
            imageWidthPx?: number;
            imageHeightPx?: number;
          }
        | undefined;
      setParseErrorDetail({
        message: msg,
        code: apiErr?.code,
        slot: apiErr?.slot,
        reasons: details?.reasons,
        originalPreviewDataUrl: details?.originalPreviewDataUrl,
        failedSemanticPreviewDataUrl: details?.failedSemanticPreviewDataUrl,
        rectifiedImageDataUrl: details?.rectifiedImageDataUrl,
        imageWidthPx: details?.imageWidthPx,
        imageHeightPx: details?.imageHeightPx,
      });
      if (apiErr?.code !== 'QUALITY_GATE_FAILED') {
        handleAiError(err);
      }
      return false;
    } finally {
      setIsParsing(false);
      setParseProgress(null);
    }
  }, [
    cvResult,
    doc.meta.project_name,
    resetDocument,
    setIsParsing,
    setParseProgress,
    setParseStages,
    setParseMeta,
    setParseError,
    setParseErrorDetail,
    setRectifiedOverlayUrl,
    setSemanticOverlayUrl,
    setRectificationStats,
    setRenderGallery,
    setSelectedEntity,
    setStage,
    setScaleCalibrateHintVisible,
    setLeftPanelOpen,
    authUserRef,
    createCloudProjectFromCurrent,
    showToast,
    handleAiError,
  ]);

  const handleGenerateProposals = useCallback(async () => {
    setIsGeneratingProposals(true);
    setDesignProgress('正在提交 CoT AI 方案规划任务...');
    setDesignError(null);
    try {
      const payload = await runAsyncJob<{ proposals?: DesignProposal[] }>(
        '/api/jobs/generate-proposals',
        {
          document: {
            meta: doc.meta,
            base_structure: doc.base_structure,
            design_proposals: [],
          },
          clientBrief,
        },
        (msg) => setDesignProgress(msg)
      );
      const nextProposals: DesignProposal[] = payload.proposals || [];
      if (nextProposals.length === 0) {
        throw new Error('模型未生成有效方案，请重试');
      }
      const originalsMap: Record<string, DesignProposal> = {};
      for (const p of nextProposals) {
        originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
      }
      setAiOriginalProposals(originalsMap);
      commitDoc((prev) => ({
        ...prev,
        meta: { ...prev.meta, baseline_locked: true },
        design_proposals: nextProposals,
      }));
      setActiveProposalId(nextProposals[0].proposal_id);
      setFinalizedProposalId(null);
      setRenderGallery([]);
      setStage('design');
      setSelectedEntity(null);
      showToast(`已生成 ${nextProposals.length} 套互斥平面方案并通过红线校验`);
    } catch (err) {
      setDesignError(err instanceof Error ? err.message : '方案生成请求失败');
      handleAiError(err);
    } finally {
      setIsGeneratingProposals(false);
      setDesignProgress(null);
    }
  }, [
    doc.meta,
    doc.base_structure,
    clientBrief,
    setIsGeneratingProposals,
    setDesignProgress,
    setDesignError,
    setAiOriginalProposals,
    commitDoc,
    setActiveProposalId,
    setFinalizedProposalId,
    setRenderGallery,
    setStage,
    setSelectedEntity,
    showToast,
    handleAiError,
  ]);

  const getOriginalFloorplanBase64 = useCallback((): { base64: string; mimeType: string } | null => {
    if (rectifiedOverlayUrl) {
      const m = /^data:([^;,]+);base64,(.*)$/i.exec(rectifiedOverlayUrl);
      if (m && m[2]) return { mimeType: m[1], base64: m[2] };
    }
    if (cvResult?.base64Payload) {
      return { base64: cvResult.base64Payload, mimeType: cvResult.mimeType || 'image/jpeg' };
    }
    return null;
  }, [rectifiedOverlayUrl, cvResult]);

  const resolveDesignPlanBase64 = useCallback(
    async (plan: DesignPlanAsset): Promise<{ base64: string; mimeType: string }> => {
      if (plan.imageBase64) {
        return { base64: plan.imageBase64, mimeType: plan.mimeType || 'image/png' };
      }
      const dataMatch = /^data:([^;,]+);base64,(.*)$/i.exec(plan.imageDataUrl);
      if (dataMatch && dataMatch[2]) {
        return { mimeType: dataMatch[1], base64: dataMatch[2] };
      }
      const resp = await fetch(plan.imageDataUrl, { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`读取已保存彩平图失败（HTTP ${resp.status}）`);
      }
      const blob = await resp.blob();
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const idx = result.indexOf(',');
          resolve(idx >= 0 ? result.slice(idx + 1) : result);
        };
        reader.onerror = () => reject(new Error('读取彩平图数据失败'));
        reader.readAsDataURL(blob);
      });
      return { base64, mimeType: blob.type || plan.mimeType || 'image/png' };
    },
    []
  );

  const openDesignPlanStudio = useCallback((planId?: string) => {
    setDesignPlanStudioInitialId(planId || null);
    setDesignPlanStudioOpen(true);
  }, []);

  /**
   * Scheme B Mainline: renders a strongly constrained 2D colored floorplan from BimDocument + DesignProposal,
   * running deterministic pixel verification + 4-redline Vision QA loop.
   */
  const handleGenerateDesignPlans = useCallback(
    async (optionsOrCount?: number | GenerateSchemeBDesignPlanParams) => {
      const opts: GenerateSchemeBDesignPlanParams =
        typeof optionsOrCount === 'number'
          ? { proposalId: doc.design_proposals[0]?.proposal_id }
          : optionsOrCount || {};

      const orig = getOriginalFloorplanBase64();
      const hasWalls = doc.base_structure.walls.length >= 3;
      if (!hasWalls && !orig) {
        showToast('请先完成户型结构解析，再生成方案 B 强约束 2D 彩平图');
        return;
      }
      if (isGeneratingDesignPlans) return;

      setIsGeneratingDesignPlans(true);
      setDesignPlanProgress('正在启动方案 B 强约束彩平图管线...');
      setDesignPlanStages([]);
      setDesignPlanQaHistory([]);

      try {
        const res = await runAsyncJob<{
          designPlans?: Array<{
            planId: string;
            planName: string;
            directionFocus: string;
            proposalId?: string;
            styleId?: string;
            qaScore?: number;
            qaPassed?: boolean;
            qaReportSummary?: string;
            constraintPreviewUrl?: string;
            degradationApplied?: string[];
            imageBase64: string;
            mimeType: string;
            imageDataUrl: string;
          }>;
          generatedProposal?: DesignProposal;
          qaHistory?: FloorplanQaReport[];
        }>(
          '/api/jobs/generate-design-plans',
          {
            ...(orig ? { originalImageBase64: orig.base64, originalMimeType: orig.mimeType } : {}),
            document: doc,
            proposalId: opts.proposalId || doc.design_proposals[0]?.proposal_id,
            styleId: opts.styleId || renderStyleId,
            clientBrief,
            ...(opts.moodboardBase64
              ? {
                  moodboardImageBase64: opts.moodboardBase64,
                  moodboardMimeType: opts.moodboardMimeType || 'image/jpeg',
                }
              : {}),
            maxQaRetries: opts.maxQaRetries ?? 2,
            enableVisionQa: opts.enableVisionQa !== false,
          },
          (msg, meta) => {
            if (msg) setDesignPlanProgress(msg);
            if (meta?.stages) setDesignPlanStages(meta.stages);
            if (meta?.qaHistory) setDesignPlanQaHistory(meta.qaHistory);
          }
        );

        if (res.generatedProposal) {
          const genProp = res.generatedProposal;
          commitDoc((prev) => ({
            ...prev,
            meta: { ...prev.meta, baseline_locked: true },
            design_proposals: [genProp, ...prev.design_proposals],
          }));
          setActiveProposalId(genProp.proposal_id);
        }

        const rawPlans = res.designPlans || [];
        if (rawPlans.length === 0) {
          throw new Error('未生成有效彩平图，请重试');
        }
        if (res.qaHistory) {
          setDesignPlanQaHistory(res.qaHistory);
        }

        const batchId = `batch_${Date.now().toString(36)}`;
        const now = Date.now();
        let nextAssets: DesignPlanAsset[] = rawPlans.map((p, idx) => ({
          id: `dplan_${now.toString(36)}_${idx}`,
          planId: p.planId,
          planName: p.planName,
          directionFocus: p.directionFocus,
          mimeType: p.mimeType || 'image/png',
          imageBase64: p.imageBase64,
          imageDataUrl: p.imageDataUrl,
          proposalId: p.proposalId || opts.proposalId || null,
          batchId,
          styleId: p.styleId,
          qaScore: p.qaScore,
          qaPassed: p.qaPassed,
          qaReportSummary: p.qaReportSummary,
          constraintPreviewUrl: p.constraintPreviewUrl,
          degradationApplied: p.degradationApplied,
          createdAt: now + idx,
          persisted: false,
        }));

        let savedToCloud = false;
        if (authUserRef.current) {
          try {
            const targetProjectId = await ensureActiveProjectId(docRef.current);
            if (targetProjectId) {
              const saveRes = await fetch(
                `/api/projects/${encodeURIComponent(targetProjectId)}/design-plans`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    replaceUnlinkedDrafts: false,
                    plans: nextAssets.map((a) => ({
                      planId: a.planId,
                      planName: a.planName,
                      directionFocus: a.directionFocus,
                      imageDataUrl: a.imageDataUrl,
                      proposalId: a.proposalId,
                      batchId: a.batchId,
                      createdAt: a.createdAt,
                    })),
                  }),
                }
              );
              if (saveRes.ok) {
                const saveData = (await saveRes.json()) as {
                  designPlans?: DesignPlanAsset[];
                  storageUsedBytes?: number;
                  storageQuotaBytes?: number;
                };
                if (Array.isArray(saveData.designPlans) && saveData.designPlans.length > 0) {
                  // Re-attach transient QA metadata onto persisted records
                  nextAssets = saveData.designPlans.map((saved, idx) => {
                    const localMatch = nextAssets.find(
                      (na) => na.createdAt === saved.createdAt || na.planName === saved.planName
                    ) || nextAssets[idx];
                    return {
                      ...saved,
                      ...(localMatch
                        ? {
                            styleId: localMatch.styleId,
                            qaScore: localMatch.qaScore,
                            qaPassed: localMatch.qaPassed,
                            qaReportSummary: localMatch.qaReportSummary,
                            constraintPreviewUrl: localMatch.constraintPreviewUrl,
                            degradationApplied: localMatch.degradationApplied,
                          }
                        : {}),
                    };
                  });
                  savedToCloud = true;
                }
                if (typeof saveData.storageUsedBytes === 'number') {
                  setStorageUsedBytes(saveData.storageUsedBytes);
                }
                if (typeof saveData.storageQuotaBytes === 'number') {
                  setStorageQuotaBytes(saveData.storageQuotaBytes);
                }
              }
            }
          } catch {
            // Keep generated assets in session state if cloud persistence fails
          }
        }

        if (savedToCloud) {
          setDesignPlanCandidates(nextAssets);
        } else {
          setDesignPlanCandidates((prev) => [...nextAssets, ...prev]);
        }

        const focusAsset =
          nextAssets.find((p) => p.batchId === batchId) || nextAssets[0] || null;
        setDesignPlanStudioInitialId(focusAsset?.id || null);
        setDesignPlanStudioOpen(true);
        showToast(
          focusAsset?.qaReportSummary
            ? `2D 彩平图已生成（${focusAsset.qaReportSummary}）`
            : `已生成 ${rawPlans.length} 张 2D 彩平图`
        );
      } catch (err) {
        handleAiError(err);
        showToast(err instanceof Error ? err.message : '彩平图生成失败');
      } finally {
        setIsGeneratingDesignPlans(false);
        setDesignPlanProgress(null);
      }
    },
    [
      doc,
      getOriginalFloorplanBase64,
      isGeneratingDesignPlans,
      renderStyleId,
      clientBrief,
      commitDoc,
      setActiveProposalId,
      authUserRef,
      docRef,
      ensureActiveProjectId,
      setStorageUsedBytes,
      setStorageQuotaBytes,
      setDesignPlanCandidates,
      showToast,
      handleAiError,
    ]
  );

  const handleJointParseDesignPlan = useCallback(
    async (plan: DesignPlanAsset) => {
      const orig = getOriginalFloorplanBase64();
      if (!orig || doc.base_structure.walls.length === 0) {
        showToast('双图联解析需要先完成原始户型骨架识别');
        return;
      }
      if (jointParsingPlanId) return;
      setJointParsingPlanId(plan.id);
      try {
        const planPayload = await resolveDesignPlanBase64(plan);
        const res = await runAsyncJob<{ proposal?: DesignProposal }>(
          '/api/jobs/joint-parse-proposal',
          {
            originalImageBase64: orig.base64,
            originalMimeType: orig.mimeType,
            designPlanImageBase64: planPayload.base64,
            designPlanMimeType: planPayload.mimeType,
            designPlanImageUrl: plan.persisted ? plan.imageDataUrl : undefined,
            document: doc,
            proposalId: `prop_joint_${Date.now().toString(36)}`,
            proposalName: `${plan.planName}（外部导入联解析）`,
            clientBrief,
          },
          (msg) => showToast(msg)
        );
        if (!res.proposal) {
          throw new Error('双图联解析未返回有效 BIM 方案');
        }
        const enriched = enrichProposalWithConstructionPlans(
          doc.meta,
          doc.base_structure,
          res.proposal,
          { preserveManualMep: false }
        ).proposal;

        commitDoc((prev) => ({
          ...prev,
          meta: { ...prev.meta, baseline_locked: true },
          design_proposals: [enriched, ...prev.design_proposals],
        }));

        setDesignPlanCandidates((prev) =>
          prev.map((item) =>
            item.id === plan.id ? { ...item, proposalId: enriched.proposal_id } : item
          )
        );
        if (activeProjectId && plan.persisted) {
          void fetch(
            `/api/projects/${encodeURIComponent(activeProjectId)}/design-plans/${encodeURIComponent(plan.id)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ proposalId: enriched.proposal_id }),
            }
          ).catch(() => {});
        }

        setActiveProposalId(enriched.proposal_id);
        setFinalizedProposalId(enriched.proposal_id);
        setCanvasDesignPlanId(plan.id);
        setDesignPlanStudioOpen(false);
        setStage('design');
        setLeftDrawerTab('audit');
        setLeftPanelOpen(true);
        showToast(`「${enriched.proposal_name}」联解析完成，彩平图已锁定并关联至画布底图`);
      } catch (err) {
        handleAiError(err);
        showToast(err instanceof Error ? err.message : '双图联解析失败');
      } finally {
        setJointParsingPlanId(null);
      }
    },
    [
      getOriginalFloorplanBase64,
      resolveDesignPlanBase64,
      doc,
      jointParsingPlanId,
      clientBrief,
      commitDoc,
      activeProjectId,
      setDesignPlanCandidates,
      setActiveProposalId,
      setFinalizedProposalId,
      setCanvasDesignPlanId,
      setStage,
      setLeftDrawerTab,
      setLeftPanelOpen,
      showToast,
      handleAiError,
    ]
  );

  /**
   * Imports an external designer 2D colored floorplan file as a draft asset and optionally runs joint parse.
   */
  const handleImportExternalDesignPlan = useCallback(
    async (file: File) => {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error('读取外部彩平图文件失败'));
          reader.readAsDataURL(file);
        });
        const match = /^data:([^;,]+);base64,(.*)$/i.exec(dataUrl);
        if (!match?.[2]) throw new Error('外部彩平图格式无效');
        const asset: DesignPlanAsset = {
          id: `ext_${Date.now().toString(36)}`,
          planId: `ext_${Date.now().toString(36)}`,
          planName: file.name.replace(/\.[^.]+$/, '') || '外部导入彩平图',
          directionFocus: '外部设计师彩平图导入（可点击下方按钮反解析为 BIM 方案）',
          mimeType: match[1].toLowerCase(),
          imageBase64: match[2],
          imageDataUrl: dataUrl,
          proposalId: null,
          createdAt: Date.now(),
          persisted: false,
        };
        setDesignPlanCandidates((prev) => [asset, ...prev]);
        setDesignPlanStudioInitialId(asset.id);
        setDesignPlanStudioOpen(true);
        showToast('已导入外部彩平图，可点击「反解析为 BIM 方案」或叠放到画布');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导入外部彩平图失败');
      }
    },
    [setDesignPlanCandidates, showToast]
  );

  const handleDeleteDesignPlan = useCallback(
    async (plan: DesignPlanAsset) => {
      if (activeProjectId && plan.persisted) {
        try {
          const res = await fetch(
            `/api/projects/${encodeURIComponent(activeProjectId)}/design-plans/${encodeURIComponent(plan.id)}`,
            { method: 'DELETE' }
          );
          if (res.ok) {
            const data = (await res.json()) as {
              storageUsedBytes?: number;
              storageQuotaBytes?: number;
            };
            if (typeof data.storageUsedBytes === 'number') {
              setStorageUsedBytes(data.storageUsedBytes);
            }
            if (typeof data.storageQuotaBytes === 'number') {
              setStorageQuotaBytes(data.storageQuotaBytes);
            }
          }
        } catch {
          showToast('删除云端彩平图失败，请稍后重试');
          return;
        }
      }
      setDesignPlanCandidates((prev) => prev.filter((item) => item.id !== plan.id));
      setCanvasDesignPlanId((curr) => (curr === plan.id ? null : curr));
      showToast(`已删除「${plan.planName}」`);
    },
    [
      activeProjectId,
      setStorageUsedBytes,
      setStorageQuotaBytes,
      setDesignPlanCandidates,
      setCanvasDesignPlanId,
      showToast,
    ]
  );

  return {
    isGeneratingDesignPlans,
    designPlanProgress,
    designPlanStages,
    designPlanQaHistory,
    designPlanStudioOpen,
    setDesignPlanStudioOpen,
    designPlanStudioInitialId,
    jointParsingPlanId,
    handleAiError,
    handleUploadFile,
    handleRunHybridParse,
    handleGenerateProposals,
    openDesignPlanStudio,
    handleGenerateDesignPlans,
    handleJointParseDesignPlan,
    handleImportExternalDesignPlan,
    handleDeleteDesignPlan,
  };
}
