import { useCallback } from 'react';
import type { BimDocument, DesignProposal } from '../shared/bimSchema';
import type { JobStageSnapshot } from '../shared/jobProgress';
import type { AuthUser, ModelSlotId } from '../shared/modelConfig';
import { analyzeFloorplanBitmap } from '../lib/cvPreAnalyzer';
import type { RectificationStats } from '../lib/floorplanRectifier';
import { useBimStore } from '../store/useBimStore';
import { useViewportStore } from '../store/useViewportStore';
import { useWorkflowStore } from '../store/useWorkflowStore';
import { useRenderStore } from '../store/useRenderStore';

export const MAX_HISTORY_PROPOSALS = 5;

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
  degradationNotices?: string[];
}

interface JobStatusPayload<T> {
  status?: 'running' | 'completed' | 'failed';
  progress?: string;
  stages?: JobStageSnapshot[];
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

export interface UseAiPipelineParams {
  doc: BimDocument;
  authUserRef: React.MutableRefObject<AuthUser | null>;
  createCloudProjectFromCurrent: (
    targetDoc: BimDocument,
    explicitName?: string
  ) => Promise<string | null>;
  setAuthReasonHint: React.Dispatch<React.SetStateAction<string | null>>;
  setAuthModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setModelHighlightSlot: React.Dispatch<React.SetStateAction<ModelSlotId | null>>;
  setModelReasonHint: React.Dispatch<React.SetStateAction<string | null>>;
  setModelModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showToast: (msg: string) => void;
}

export function useAiPipeline({
  doc,
  authUserRef,
  createCloudProjectFromCurrent,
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

  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);

  const cvResult = useWorkflowStore((s) => s.cvResult);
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
  const setLeftPanelOpen = useWorkflowStore((s) => s.setLeftPanelOpen);

  const setRenderGallery = useRenderStore((s) => s.setRenderGallery);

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
    const existingCount = (useBimStore.getState().doc.design_proposals || []).length;
    if (existingCount >= MAX_HISTORY_PROPOSALS + 1) {
      showToast('历史方案存储已满，请先删除部分历史方案后再生成');
      return;
    }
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
      const rawGenerated = nextProposals[0];
      const storeState = useBimStore.getState();
      const existingProposals = storeState.doc.design_proposals || [];
      const existingIds = new Set(existingProposals.map((p) => p.proposal_id));
      const uniqueProposalId = existingIds.has(rawGenerated.proposal_id)
        ? `${rawGenerated.proposal_id}_${Date.now().toString(36)}`
        : rawGenerated.proposal_id;
      const generatedProposal: DesignProposal = {
        ...rawGenerated,
        proposal_id: uniqueProposalId,
      };

      const prevActive =
        existingProposals.find((p) => p.proposal_id === storeState.activeProposalId) ||
        existingProposals[0] ||
        null;
      const otherHistory = existingProposals.filter(
        (p) => !prevActive || p.proposal_id !== prevActive.proposal_id
      );
      const retainedHistory = (prevActive ? [prevActive, ...otherHistory] : otherHistory).slice(
        0,
        MAX_HISTORY_PROPOSALS
      );
      const mergedProposals = [generatedProposal, ...retainedHistory];

      const prevOriginals = storeState.aiOriginalProposals || {};
      const originalsMap: Record<string, DesignProposal> = {
        [generatedProposal.proposal_id]: JSON.parse(JSON.stringify(generatedProposal)),
      };
      for (const p of retainedHistory) {
        originalsMap[p.proposal_id] = prevOriginals[p.proposal_id]
          ? prevOriginals[p.proposal_id]
          : JSON.parse(JSON.stringify(p));
      }
      setAiOriginalProposals(originalsMap);
      commitDoc(
        (prev) => ({
          ...prev,
          meta: { ...prev.meta, baseline_locked: true },
          design_proposals: mergedProposals,
        }),
        '生成新 AI 方案'
      );
      setActiveProposalId(generatedProposal.proposal_id);
      const retainedIds = new Set(mergedProposals.map((p) => p.proposal_id));
      setRenderGallery((prev) =>
        prev.filter((r) => !r.proposalId || retainedIds.has(r.proposalId))
      );
      setStage('design');
      setSelectedEntity(null);
      showToast(
        retainedHistory.length > 0
          ? '已生成新 AI 方案，原方案已归档至历史方案'
          : '已生成 AI 方案并通过红线校验'
      );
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
    setRenderGallery,
    setStage,
    setSelectedEntity,
    showToast,
    handleAiError,
  ]);

  return {
    handleAiError,
    handleUploadFile,
    handleRunHybridParse,
    handleGenerateProposals,
  };
}
