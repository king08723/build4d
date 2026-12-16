import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudCheck,
  CloudOff,
  Columns2,
  Download,
  FolderKanban,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Maximize2,
  Paintbrush,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { BimDocument, DesignProposal } from '../shared/bimSchema';
import { generateCeilingAndLightingPlan } from '../lib/ceilingSolver';
import { reconstructPostRenovationRooms } from '../lib/roomTopology';
import {
  type FixedRenderSlotId,
  type FixedSpaceSlot,
  mapFixedRenderSlots,
} from '../lib/renderCameraSolver';
import {
  RENDER_STYLE_PRESETS,
  type GeneratedRenderItem,
  type RenderAspectRatio,
  type RenderResolution,
  type RenderStyleId,
  buildCustomCameraRenderPrompt,
  buildInpaintPrompt,
  buildSlotRenderPrompt,
} from '../lib/renderPromptBuilder';
import { type CustomRenderCameraJob, useRenderStore } from '../store/useRenderStore';
import {
  compositeInpaintedImage,
  prepareInpaintPayloads,
} from '../lib/inpaintMaskUtils';
import { ClayViewfinder, type ClayViewfinderHandle } from './ClayViewfinder';
import { InpaintOverlayCanvas } from './InpaintOverlayCanvas';

export interface RenderExportActions {
  downloadActivePng: () => void;
  downloadClayPng: () => void;
}

export interface RenderSlotSyncState {
  status: 'saving' | 'saved' | 'error';
  error?: string;
}

export interface RenderPersistMeta {
  proposalId: string;
  proposalName?: string;
  slotId: string;
  slotLabel: string;
  roomId: string;
  roomLabel: string;
  styleId: RenderStyleId;
  styleLabel: string;
  lightingLabel: string;
  isStyleAnchor?: boolean;
  usedStyleAnchor?: boolean;
  usedHiddenWall?: boolean;
}

interface RenderWorkspaceProps {
  document: BimDocument;
  finalizedProposal: DesignProposal | null;
  wardrobeHeightMm: number;
  gallery: GeneratedRenderItem[];
  styleId: RenderStyleId;
  onStyleIdChange: (styleId: RenderStyleId) => void;
  activeProjectName?: string;
  isCloudAuthenticated?: boolean;
  renderSyncStates?: Record<string, RenderSlotSyncState | undefined>;
  onAddRender: (
    item: GeneratedRenderItem,
    options?: {
      alreadyPersisted?: boolean;
      persistError?: string;
      storageUsedBytes?: number;
      storageQuotaBytes?: number;
    }
  ) => void;
  onRetryRenderSync?: (slotId: string) => void;
  onDeleteRender: (id: string) => void;
  onOpenProjectsModal?: () => void;
  onGoToDesignStage: () => void;
  onGoToModel3dStage?: () => void;
  onRegisterExporters?: (actions: RenderExportActions | null) => void;
  onNotify?: (msg: string) => void;
  runRenderJob: (
    payload: {
      promptText: string;
      roomLabel: string;
      styleLabel: string;
      lightingLabel: string;
      aspectRatio: RenderAspectRatio;
      imageSize: RenderResolution;
      clayImageBase64?: string;
      clayMimeType?: string;
      referenceImageBase64?: string;
      referenceMimeType?: string;
      editMode?: 'generate' | 'inpaint';
      sourceImageBase64?: string;
      sourceMimeType?: string;
      maskGuideImageBase64?: string;
      maskGuideMimeType?: string;
      persistMeta?: RenderPersistMeta;
      persistTarget?: RenderPersistMeta & { projectId: string };
    },
    onProgress?: (msg: string) => void
  ) => Promise<{
    imageBase64: string;
    mimeType: string;
    modelNotes?: string;
    savedRender?: GeneratedRenderItem;
    persistError?: string;
    storageUsedBytes?: number;
    storageQuotaBytes?: number;
  }>;
}

type StageViewMode = 'gallery' | 'single' | 'clay_compare';

type SlotRunStatus = 'idle' | 'queued' | 'rendering' | 'done' | 'error';

interface SlotRuntimeState {
  status: SlotRunStatus;
  progress: string | null;
  error: string | null;
}

const FIXED_ASPECT_RATIO: RenderAspectRatio = '16:9';
const FIXED_RESOLUTION: RenderResolution = '2K';

function triggerDataUrlDownload(dataUrl: string, filename: string) {
  const a = window.document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();
}

async function downloadDataUrlAsPng(dataUrl: string, filename: string): Promise<void> {
  if (dataUrl.startsWith('data:image/png;')) {
    triggerDataUrlDownload(dataUrl, filename);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error('PNG 导出解码失败'));
    img.onload = () => {
      const canvas = window.document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        triggerDataUrlDownload(dataUrl, filename);
        resolve();
        return;
      }
      ctx.drawImage(img, 0, 0);
      triggerDataUrlDownload(canvas.toDataURL('image/png'), filename);
      resolve();
    };
    img.src = dataUrl;
  });
}

function extractBase64AndMime(dataUrl: string): { base64: string; mimeType: string } | null {
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(dataUrl);
  if (!match || !match[2]) return null;
  return { mimeType: match[1], base64: match[2] };
}

/**
 * Downscales the Stage 1 Living Room 2K PNG anchor to <=1280px JPEG (0.88)
 * for fast, bandwidth-safe parallel Stage 2 style/material transfer.
 */
async function prepareStyleAnchorPayload(
  dataUrl: string
): Promise<{ base64: string; mimeType: string } | null> {
  if (!dataUrl) return null;
  const fallback = extractBase64AndMime(dataUrl);
  try {
    return await new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onerror = () => resolve(fallback);
      img.onload = () => {
        const maxSide = 1280;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w > maxSide || h > maxSide) {
          const s = maxSide / Math.max(w, h);
          w = Math.round(w * s);
          h = Math.round(h * s);
        }
        const canvas = window.document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(fallback);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        const compressedUrl = canvas.toDataURL('image/jpeg', 0.88);
        const parsed = extractBase64AndMime(compressedUrl);
        resolve(parsed || fallback);
      };
      img.src = dataUrl;
    });
  } catch {
    return fallback;
  }
}

export const RenderWorkspace: React.FC<RenderWorkspaceProps> = ({
  document,
  finalizedProposal,
  wardrobeHeightMm,
  gallery,
  styleId,
  onStyleIdChange,
  activeProjectName,
  isCloudAuthenticated = false,
  renderSyncStates = {},
  onAddRender,
  onRetryRenderSync,
  onDeleteRender,
  onOpenProjectsModal,
  onGoToDesignStage,
  onGoToModel3dStage,
  onRegisterExporters,
  onNotify,
  runRenderJob,
}) => {
  const clayEngineRef = useRef<ClayViewfinderHandle | null>(null);

  // Ensure Stage 5 always has a clean per-room ceiling & lighting plan, even for older saved
  // cloud projects whose ceiling_plan was missing or produced from an over-merged room blob.
  const effectiveProposal = useMemo<DesignProposal | null>(() => {
    if (!finalizedProposal) return null;
    const cp = finalizedProposal.ceiling_plan;
    const hasManualLights = Boolean(cp?.luminaires?.some((l) => l.source === 'manual'));
    const hasMergedBlobZone = Boolean(
      cp?.zones?.some(
        (z) =>
          (z.room_label.includes('卧室') && (z.room_label.includes('客') || z.room_label.includes('餐'))) ||
          (z.kind === 'flat_main' && (finalizedProposal.post_rooms?.some((pr) => pr.id === z.room_id && pr.area_m2 > 55) ?? false))
      )
    );
    if (cp && !hasMergedBlobZone) return finalizedProposal;
    if (cp && hasManualLights) return finalizedProposal;
    const freshRooms = reconstructPostRenovationRooms(document.base_structure, finalizedProposal);
    const freshCeiling = generateCeilingAndLightingPlan(
      document.meta,
      document.base_structure,
      finalizedProposal,
      freshRooms
    );
    return {
      ...finalizedProposal,
      post_rooms: freshRooms,
      ceiling_plan: freshCeiling,
    };
  }, [document, finalizedProposal]);

  // Deterministic 5-slot BIM mapping (skips missing rooms, splits LDK automatically)
  const slots = useMemo(() => {
    if (!effectiveProposal) return [];
    return mapFixedRenderSlots(document, effectiveProposal, wardrobeHeightMm);
  }, [document, effectiveProposal, wardrobeHeightMm]);

  // Primary anchor slot (Living Room if present, otherwise first available slot)
  const anchorSlot = useMemo<FixedSpaceSlot | null>(() => {
    if (slots.length === 0) return null;
    return slots.find((s) => s.slotId === 'living') || slots[0];
  }, [slots]);

  const secondarySlots = useMemo<FixedSpaceSlot[]>(() => {
    if (!anchorSlot) return [];
    return slots.filter((s) => s.slotId !== anchorSlot.slotId);
  }, [slots, anchorSlot]);

  const anchorLabel = anchorSlot?.slotLabel || '客厅';

  const rawCustomCameraQueue = useRenderStore((s) => s.customCameraQueue);
  const customCameraQueue = useMemo(
    () =>
      rawCustomCameraQueue.filter(
        (c) => !c.proposalId || !finalizedProposal || c.proposalId === finalizedProposal.proposal_id
      ),
    [rawCustomCameraQueue, finalizedProposal]
  );
  const focusedCustomCameraId = useRenderStore((s) => s.focusedCustomCameraId);
  const setFocusedCustomCameraId = useRenderStore((s) => s.setFocusedCustomCameraId);
  const removeCustomCamera = useRenderStore((s) => s.removeCustomCamera);

  const [slotStates, setSlotStates] = useState<Record<string, SlotRuntimeState | undefined>>({});
  const [batchPhase, setBatchPhase] = useState<'idle' | 'stage1_anchor' | 'stage2_parallel'>('idle');
  const [anchorUpdatedPromptSync, setAnchorUpdatedPromptSync] = useState(false);

  const [viewMode, setViewMode] = useState<StageViewMode>('gallery');
  const [focusedSlotId, setFocusedSlotId] = useState<string | null>(null);
  const [inpaintMode, setInpaintMode] = useState(false);
  const [inpaintSubmitting, setInpaintSubmitting] = useState(false);
  const [inpaintProgress, setInpaintProgress] = useState<string | null>(null);
  const [sliderPercent, setSliderPercent] = useState<number>(52);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState<number>(1);

  useEffect(() => {
    if (focusedCustomCameraId && customCameraQueue.some((c) => c.id === focusedCustomCameraId)) {
      setFocusedSlotId(focusedCustomCameraId);
      setViewMode('gallery');
    }
  }, [focusedCustomCameraId, customCameraQueue]);

  const latestBySlot = useMemo(() => {
    const map = new Map<string, GeneratedRenderItem>();
    for (const item of gallery) {
      const existing = map.get(item.slotId);
      if (!existing || item.createdAt >= existing.createdAt) {
        map.set(item.slotId, item);
      }
    }
    return map;
  }, [gallery]);

  const orderedCompletedRenders = useMemo(() => {
    const list: GeneratedRenderItem[] = [];
    const seenIds = new Set<string>();
    for (const slot of slots) {
      const item = latestBySlot.get(slot.slotId);
      if (item) {
        list.push(item);
        seenIds.add(item.slotId);
      }
    }
    for (const cam of customCameraQueue) {
      const item = latestBySlot.get(cam.id);
      if (item && !seenIds.has(item.slotId)) {
        list.push(item);
        seenIds.add(item.slotId);
      }
    }
    return list;
  }, [slots, customCameraQueue, latestBySlot]);

  useEffect(() => {
    const isPresetValid = focusedSlotId && slots.some((s) => s.slotId === focusedSlotId);
    const isCustomValid = focusedSlotId && customCameraQueue.some((c) => c.id === focusedSlotId);
    if (isPresetValid || isCustomValid) return;

    if (focusedCustomCameraId && customCameraQueue.some((c) => c.id === focusedCustomCameraId)) {
      setFocusedSlotId(focusedCustomCameraId);
      return;
    }
    if (slots.length > 0) {
      setFocusedSlotId((anchorSlot || slots[0]).slotId);
    } else if (customCameraQueue.length > 0) {
      setFocusedSlotId(customCameraQueue[0].id);
    } else {
      setFocusedSlotId(null);
    }
  }, [slots, customCameraQueue, anchorSlot, focusedSlotId, focusedCustomCameraId]);

  useEffect(() => {
    setSlotStates({});
    setBatchPhase('idle');
    setAnchorUpdatedPromptSync(false);
    setInpaintMode(false);
    setInpaintSubmitting(false);
    setInpaintProgress(null);
  }, [finalizedProposal?.proposal_id]);

  useEffect(() => {
    setInpaintMode(false);
  }, [focusedSlotId]);

  const focusedCustomJob = useMemo<CustomRenderCameraJob | null>(
    () => (focusedSlotId ? customCameraQueue.find((c) => c.id === focusedSlotId) || null : null),
    [customCameraQueue, focusedSlotId]
  );

  const focusedSlot = useMemo(
    () =>
      focusedCustomJob
        ? null
        : slots.find((s) => s.slotId === focusedSlotId) || anchorSlot || null,
    [slots, focusedSlotId, anchorSlot, focusedCustomJob]
  );

  const focusedRender = useMemo(() => {
    if (focusedCustomJob) return latestBySlot.get(focusedCustomJob.id) || null;
    return focusedSlot ? latestBySlot.get(focusedSlot.slotId) || null : null;
  }, [focusedCustomJob, focusedSlot, latestBySlot]);

  useEffect(() => {
    const hasClay = Boolean(focusedRender?.clayDataUrl || focusedCustomJob?.clayDataUrl);
    if (viewMode === 'clay_compare' && !hasClay) {
      setViewMode(focusedRender ? 'single' : 'gallery');
    } else if (viewMode === 'single' && !focusedRender) {
      setViewMode('gallery');
    }
  }, [viewMode, focusedRender, focusedCustomJob]);

  const isAnyRendering = useMemo(() => {
    if (batchPhase !== 'idle' || inpaintSubmitting) return true;
    return Object.values(slotStates).some(
      (s) => s?.status === 'rendering' || s?.status === 'queued'
    );
  }, [batchPhase, inpaintSubmitting, slotStates]);

  const updateSlotState = useCallback(
    (slotId: string, patch: Partial<SlotRuntimeState>) => {
      setSlotStates((prev) => ({
        ...prev,
        [slotId]: {
          status: prev[slotId]?.status || 'idle',
          progress: prev[slotId]?.progress ?? null,
          error: prev[slotId]?.error ?? null,
          ...patch,
        },
      }));
    },
    []
  );

  const handleDownloadRenderPng = useCallback(
    (item: GeneratedRenderItem | null) => {
      if (!item) {
        onNotify?.('请先一键生成全屋效果图再下载 PNG');
        return;
      }
      const safeProject = (document.meta.project_name || '户型').replace(/[\\/:*?"<>|]/g, '_');
      const safeSlot = item.slotLabel.replace(/[\\/:*?"<>|]/g, '_');
      const filename = `${safeProject}_${safeSlot}_${item.styleLabel}_${item.resolution}.png`;
      void downloadDataUrlAsPng(item.imageDataUrl, filename)
        .then(() => onNotify?.(`已下载效果图：${filename}`))
        .catch(() => {
          triggerDataUrlDownload(item.imageDataUrl, filename);
          onNotify?.(`已下载效果图：${filename}`);
        });
    },
    [document.meta.project_name, onNotify]
  );

  const handleDownloadAllPngs = useCallback(async () => {
    if (orderedCompletedRenders.length === 0) {
      onNotify?.('当前暂无已生成的套图可下载');
      return;
    }
    const safeProject = (document.meta.project_name || '户型').replace(/[\\/:*?"<>|]/g, '_');
    for (let i = 0; i < orderedCompletedRenders.length; i++) {
      const item = orderedCompletedRenders[i];
      const safeSlot = item.slotLabel.replace(/[\\/:*?"<>|]/g, '_');
      const idxTag = String(i + 1).padStart(2, '0');
      const filename = `${safeProject}_${idxTag}_${safeSlot}_${item.styleLabel}_${item.resolution}.png`;
      try {
        await downloadDataUrlAsPng(item.imageDataUrl, filename);
      } catch {
        triggerDataUrlDownload(item.imageDataUrl, filename);
      }
      if (i < orderedCompletedRenders.length - 1) {
        await new Promise((r) => setTimeout(r, 240));
      }
    }
    onNotify?.(`已开始导出全套 ${orderedCompletedRenders.length} 张 2K 效果图`);
  }, [orderedCompletedRenders, document.meta.project_name, onNotify]);

  const handleDownloadActiveClayPng = useCallback(() => {
    if (!finalizedProposal || (!focusedSlot && !focusedCustomJob)) {
      onNotify?.('请先在「2. AI 方案」中生成方案');
      return;
    }
    const existingClay = focusedRender?.clayDataUrl || focusedCustomJob?.clayDataUrl;
    const snapDataUrl =
      existingClay ||
      (focusedSlot ? clayEngineRef.current?.captureSlotSnapshot(focusedSlot)?.dataUrl || null : null);
    if (!snapDataUrl) {
      onNotify?.('当前环境无法截取 3D 白模 PNG');
      return;
    }
    const safeProject = (document.meta.project_name || '户型').replace(/[\\/:*?"<>|]/g, '_');
    const slotTitle = focusedCustomJob?.label || focusedSlot?.slotLabel || '视角';
    const filename = `${safeProject}_${slotTitle}_3D语义白模.png`;
    triggerDataUrlDownload(snapDataUrl, filename);
    onNotify?.(`已保存 3D 白模底图：${filename}`);
  }, [finalizedProposal, focusedSlot, focusedCustomJob, focusedRender, document.meta.project_name, onNotify]);

  // Register top bar export actions
  useEffect(() => {
    if (!onRegisterExporters) return;
    if (!finalizedProposal) {
      onRegisterExporters({
        downloadActivePng: () => onNotify?.('请先在「2. AI 方案」中生成方案并渲染效果图'),
        downloadClayPng: () => onNotify?.('请先在「2. AI 方案」中生成方案'),
      });
      return () => onRegisterExporters(null);
    }
    onRegisterExporters({
      downloadActivePng: () =>
        handleDownloadRenderPng(focusedRender || orderedCompletedRenders[0] || null),
      downloadClayPng: handleDownloadActiveClayPng,
    });
    return () => onRegisterExporters(null);
  }, [
    onRegisterExporters,
    finalizedProposal,
    focusedRender,
    orderedCompletedRenders,
    handleDownloadRenderPng,
    handleDownloadActiveClayPng,
    onNotify,
  ]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxOpen(false);
        setLightboxZoom(1);
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        orderedCompletedRenders.length > 1 &&
        focusedRender
      ) {
        const idx = orderedCompletedRenders.findIndex((r) => r.slotId === focusedRender.slotId);
        if (idx < 0) return;
        const nextIdx =
          e.key === 'ArrowLeft'
            ? (idx - 1 + orderedCompletedRenders.length) % orderedCompletedRenders.length
            : (idx + 1) % orderedCompletedRenders.length;
        setFocusedSlotId(orderedCompletedRenders[nextIdx].slotId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen, orderedCompletedRenders, focusedRender]);

  // Core single-slot render executor (used by both 1+4 batch and single-card redraw)
  const renderSingleSlot = useCallback(
    async (
      slot: FixedSpaceSlot,
      targetStyleId: RenderStyleId,
      styleAnchorImage: { base64: string; mimeType: string } | null,
      isAnchorRole: boolean
    ): Promise<GeneratedRenderItem> => {
      if (!finalizedProposal) {
        throw new Error('请先在「2. AI 方案」中生成方案');
      }

      const styleObj =
        RENDER_STYLE_PRESETS.find((s) => s.id === targetStyleId) || RENDER_STYLE_PRESETS[0];

      updateSlotState(slot.slotId, {
        status: 'rendering',
        progress: slot.useHiddenWall
          ? '正在执行隐墙剖切与射线防遮挡校验...'
          : '正在截取等高两点透视 3D 语义白模...',
        error: null,
      });

      const claySnap = clayEngineRef.current?.captureSlotSnapshot(slot) ?? null;

      const promptText = buildSlotRenderPrompt({
        document,
        proposal: effectiveProposal || finalizedProposal,
        slot,
        styleId: targetStyleId,
        hasClayBase: Boolean(claySnap),
        hasLivingStyleAnchor: Boolean(styleAnchorImage),
        anchorSlotLabel: anchorLabel,
      });

      const result = await runRenderJob(
        {
          promptText,
          roomLabel: slot.slotLabel,
          styleLabel: styleObj.label,
          lightingLabel: slot.lightingAuto.label,
          aspectRatio: FIXED_ASPECT_RATIO,
          imageSize: FIXED_RESOLUTION,
          clayImageBase64: claySnap?.base64,
          clayMimeType: claySnap?.mimeType,
          referenceImageBase64: styleAnchorImage?.base64,
          referenceMimeType: styleAnchorImage?.mimeType,
          persistMeta: {
            proposalId: finalizedProposal.proposal_id,
            proposalName: finalizedProposal.proposal_name,
            slotId: slot.slotId,
            slotLabel: slot.slotLabel,
            roomId: slot.roomId,
            roomLabel: slot.roomLabel,
            styleId: styleObj.id,
            styleLabel: styleObj.label,
            lightingLabel: slot.lightingAuto.label,
            isStyleAnchor: isAnchorRole,
            usedStyleAnchor: Boolean(styleAnchorImage),
            usedHiddenWall: slot.useHiddenWall,
          },
        },
        (msg) => {
          updateSlotState(slot.slotId, {
            status: 'rendering',
            progress: msg,
            error: null,
          });
        }
      );

      if (result.savedRender) {
        onAddRender(result.savedRender, {
          alreadyPersisted: true,
          storageUsedBytes: result.storageUsedBytes,
          storageQuotaBytes: result.storageQuotaBytes,
        });
        updateSlotState(slot.slotId, {
          status: 'done',
          progress: null,
          error: null,
        });
        return result.savedRender;
      }

      const newItem: GeneratedRenderItem = {
        id: `render_${slot.slotId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        proposalId: finalizedProposal.proposal_id,
        proposalName: finalizedProposal.proposal_name,
        slotId: slot.slotId,
        slotLabel: slot.slotLabel,
        roomId: slot.roomId,
        roomLabel: slot.roomLabel,
        styleId: styleObj.id,
        styleLabel: styleObj.label,
        lightingLabel: slot.lightingAuto.label,
        aspectRatio: FIXED_ASPECT_RATIO,
        resolution: FIXED_RESOLUTION,
        imageDataUrl: `data:${result.mimeType || 'image/png'};base64,${result.imageBase64}`,
        clayDataUrl: claySnap?.dataUrl ?? null,
        isStyleAnchor: isAnchorRole,
        usedStyleAnchor: Boolean(styleAnchorImage),
        usedHiddenWall: slot.useHiddenWall,
        createdAt: Date.now(),
        modelNotes: result.modelNotes,
      };

      onAddRender(newItem, {
        ...(result.persistError ? { persistError: result.persistError } : {}),
      });
      updateSlotState(slot.slotId, {
        status: 'done',
        progress: null,
        error: null,
      });

      return newItem;
    },
    [document, finalizedProposal, effectiveProposal, anchorLabel, onAddRender, runRenderJob, updateSlotState]
  );

  // Core single custom 3D free-camera render executor (inherits Living Room style anchor lock)
  const renderCustomCameraJob = useCallback(
    async (job: CustomRenderCameraJob): Promise<GeneratedRenderItem> => {
      if (!finalizedProposal) {
        throw new Error('请先在「2. AI 方案」中生成方案');
      }
      const styleObj =
        RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];

      let anchorImage: { base64: string; mimeType: string } | null = null;
      if (anchorSlot) {
        const anchorRender = latestBySlot.get(anchorSlot.slotId);
        if (anchorRender) {
          anchorImage = await prepareStyleAnchorPayload(anchorRender.imageDataUrl);
        }
      }

      updateSlotState(job.id, {
        status: 'rendering',
        progress: anchorImage
          ? `正在携带${anchorLabel}风格锁渲染 3D 自由机位...`
          : '正在基于锁定 3D 白模渲染不跑偏效果图...',
        error: null,
      });

      const parsedClay = extractBase64AndMime(job.clayDataUrl);
      const promptText = buildCustomCameraRenderPrompt({
        roomLabel: job.roomLabel,
        cameraLabel: job.label,
        styleId,
        fovDeg: job.fovDeg,
        hasLivingStyleAnchor: Boolean(anchorImage),
        anchorSlotLabel: anchorLabel,
      });

      const result = await runRenderJob(
        {
          promptText,
          roomLabel: job.label,
          styleLabel: styleObj.label,
          lightingLabel: `3D 自由机位 · FOV ${job.fovDeg}°`,
          aspectRatio: FIXED_ASPECT_RATIO,
          imageSize: FIXED_RESOLUTION,
          clayImageBase64: parsedClay?.base64,
          clayMimeType: parsedClay?.mimeType || 'image/png',
          referenceImageBase64: anchorImage?.base64,
          referenceMimeType: anchorImage?.mimeType,
          persistMeta: {
            proposalId: finalizedProposal.proposal_id,
            proposalName: finalizedProposal.proposal_name,
            slotId: job.id,
            slotLabel: job.label,
            roomId: job.id,
            roomLabel: job.roomLabel,
            styleId: styleObj.id,
            styleLabel: styleObj.label,
            lightingLabel: `3D 自由机位 · FOV ${job.fovDeg}°`,
            isStyleAnchor: false,
            usedStyleAnchor: Boolean(anchorImage),
            usedHiddenWall: false,
          },
        },
        (msg) => {
          updateSlotState(job.id, {
            status: 'rendering',
            progress: msg,
            error: null,
          });
        }
      );

      const newItem: GeneratedRenderItem = result.savedRender
        ? {
            ...result.savedRender,
            clayDataUrl: result.savedRender.clayDataUrl || job.clayDataUrl,
            isCustomCamera: true,
            cameraMeta: {
              positionMm: job.cameraPositionMm,
              targetMm: job.cameraTargetMm,
              fovDeg: job.fovDeg,
            },
          }
        : {
            id: `render_${job.id}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            proposalId: finalizedProposal.proposal_id,
            proposalName: finalizedProposal.proposal_name,
            slotId: job.id,
            slotLabel: job.label,
            roomId: job.id,
            roomLabel: job.roomLabel,
            styleId: styleObj.id,
            styleLabel: styleObj.label,
            lightingLabel: `3D 自由机位 · FOV ${job.fovDeg}°`,
            aspectRatio: FIXED_ASPECT_RATIO,
            resolution: FIXED_RESOLUTION,
            imageDataUrl: `data:${result.mimeType || 'image/png'};base64,${result.imageBase64}`,
            clayDataUrl: job.clayDataUrl,
            isStyleAnchor: false,
            usedStyleAnchor: Boolean(anchorImage),
            usedHiddenWall: false,
            createdAt: Date.now(),
            modelNotes: result.modelNotes,
            isCustomCamera: true,
            cameraMeta: {
              positionMm: job.cameraPositionMm,
              targetMm: job.cameraTargetMm,
              fovDeg: job.fovDeg,
            },
          };

      onAddRender(newItem, {
        alreadyPersisted: Boolean(result.savedRender),
        ...(result.persistError ? { persistError: result.persistError } : {}),
        ...(typeof result.storageUsedBytes === 'number'
          ? { storageUsedBytes: result.storageUsedBytes }
          : {}),
        ...(typeof result.storageQuotaBytes === 'number'
          ? { storageQuotaBytes: result.storageQuotaBytes }
          : {}),
      });
      updateSlotState(job.id, {
        status: 'done',
        progress: null,
        error: null,
      });
      return newItem;
    },
    [finalizedProposal, styleId, anchorSlot, anchorLabel, latestBySlot, runRenderJob, onAddRender, updateSlotState]
  );

  const handleRenderCustomCamera = async (job: CustomRenderCameraJob) => {
    if (!finalizedProposal || isAnyRendering) return;
    setFocusedSlotId(job.id);
    setFocusedCustomCameraId(job.id);
    try {
      await renderCustomCameraJob(job);
      onNotify?.(`已生成 3D 自由机位「${job.label}」2K 不跑偏效果图`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '自由机位渲染失败，请重试';
      updateSlotState(job.id, { status: 'error', progress: null, error: msg });
      onNotify?.(`「${job.label}」生成失败：${msg}`);
    }
  };

  // =========================================================================
  // Single-Shot Generation Mode (generates 1 space at a time to save debugging cost)
  // ponytail: single-shot mode while tuning render quality; avoids 5x cost & concurrent 429s
  // =========================================================================
  const handleGenerateWholeSet = async () => {
    if (!finalizedProposal || isAnyRendering) return;
    if (focusedCustomJob) {
      await handleRenderCustomCamera(focusedCustomJob);
      return;
    }
    const targetSlot = focusedSlot || anchorSlot;
    if (!targetSlot) return;

    const isAnchor = anchorSlot?.slotId === targetSlot.slotId;
    setAnchorUpdatedPromptSync(false);
    setViewMode('gallery');
    setFocusedSlotId(targetSlot.slotId);
    setBatchPhase(isAnchor ? 'stage1_anchor' : 'stage2_parallel');

    let styleAnchorImage: { base64: string; mimeType: string } | null = null;
    if (!isAnchor && anchorSlot) {
      const anchorRender = latestBySlot.get(anchorSlot.slotId);
      if (anchorRender) {
        styleAnchorImage = await prepareStyleAnchorPayload(anchorRender.imageDataUrl);
      }
    }

    updateSlotState(targetSlot.slotId, {
      status: 'rendering',
      progress: styleAnchorImage
        ? `正在携带${anchorLabel}风格锁渲染「${targetSlot.slotLabel}」...`
        : `正在渲染「${targetSlot.slotLabel}」高清效果图（单张模式）...`,
      error: null,
    });

    try {
      await renderSingleSlot(targetSlot, styleId, styleAnchorImage, isAnchor);
      if (isAnchor && secondarySlots.some((s) => latestBySlot.has(s.slotId))) {
        setAnchorUpdatedPromptSync(true);
      }
      onNotify?.(`已生成「${targetSlot.slotLabel}」效果图`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : `${targetSlot.slotLabel}效果图生成失败`;
      updateSlotState(targetSlot.slotId, {
        status: 'error',
        progress: null,
        error: msg,
      });
      onNotify?.(`「${targetSlot.slotLabel}」生成失败：${msg}`);
    } finally {
      setBatchPhase('idle');
    }
  };

  // =========================================================================
  // Single-Card Redraw Fallback (carries Living Room style anchor automatically)
  // =========================================================================
  const handleRedrawSlot = async (slot: FixedSpaceSlot) => {
    if (!finalizedProposal || isAnyRendering) return;
    const isAnchor = anchorSlot?.slotId === slot.slotId;

    // For non-anchor rooms, silently attach existing anchor render
    let anchorImage: { base64: string; mimeType: string } | null = null;
    if (!isAnchor && anchorSlot) {
      const anchorRender = latestBySlot.get(anchorSlot.slotId);
      if (anchorRender) {
        anchorImage = await prepareStyleAnchorPayload(anchorRender.imageDataUrl);
      }
    }

    try {
      await renderSingleSlot(slot, styleId, anchorImage, isAnchor);
      if (isAnchor && secondarySlots.some((s) => latestBySlot.has(s.slotId))) {
        setAnchorUpdatedPromptSync(true);
      }
      onNotify?.(`已重绘「${slot.slotLabel}」2K 效果图`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '单张重绘失败，请重试';
      updateSlotState(slot.slotId, {
        status: 'error',
        progress: null,
        error: msg,
      });
      onNotify?.(`「${slot.slotLabel}」重绘失败：${msg}`);
    }
  };

  // Sync remaining spaces after Living Room anchor is redrawn
  const handleSyncSecondaryToAnchor = async () => {
    if (!anchorSlot || secondarySlots.length === 0 || isAnyRendering) return;
    const anchorRender = latestBySlot.get(anchorSlot.slotId);
    if (!anchorRender) return;
    const anchorImage = await prepareStyleAnchorPayload(anchorRender.imageDataUrl);
    if (!anchorImage) return;

    setAnchorUpdatedPromptSync(false);
    setBatchPhase('stage2_parallel');
    await Promise.allSettled(
      secondarySlots.map((slot) =>
        renderSingleSlot(slot, anchorRender.styleId, anchorImage, false).catch((err) => {
          const msg = err instanceof Error ? err.message : '同步渲染失败';
          updateSlotState(slot.slotId, {
            status: 'error',
            progress: null,
            error: msg,
          });
        })
      )
    );
    setBatchPhase('idle');
    onNotify?.(`已根据最新${anchorLabel}主基准同步刷新其余空间`);
  };

  // =========================================================================
  // Localized Inpainting Pipeline (Brush Mask + Feathered 2K Composite)
  // =========================================================================
  const handleSubmitInpaint = async (
    slotMeta: { slotId: string; slotLabel: string; roomId: string; roomLabel: string },
    baseItem: GeneratedRenderItem,
    maskCanvas: HTMLCanvasElement,
    instruction: string
  ) => {
    if (!finalizedProposal || isAnyRendering) return;
    setInpaintSubmitting(true);
    setInpaintProgress('正在编码原图与涂抹选区...');

    try {
      const payloads = await prepareInpaintPayloads(baseItem.imageDataUrl, maskCanvas);
      const promptText = buildInpaintPrompt({
        roomLabel: slotMeta.slotLabel,
        styleId: baseItem.styleId,
        lightingLabel: baseItem.lightingLabel,
        instruction,
      });

      const result = await runRenderJob(
        {
          editMode: 'inpaint',
          promptText,
          roomLabel: slotMeta.slotLabel,
          styleLabel: baseItem.styleLabel,
          lightingLabel: baseItem.lightingLabel,
          aspectRatio: FIXED_ASPECT_RATIO,
          imageSize: FIXED_RESOLUTION,
          sourceImageBase64: payloads.source.base64,
          sourceMimeType: payloads.source.mimeType,
          maskGuideImageBase64: payloads.maskGuide.base64,
          maskGuideMimeType: payloads.maskGuide.mimeType,
        },
        (msg) => setInpaintProgress(msg)
      );

      setInpaintProgress('正在执行蒙版羽化并回贴至 2K 原图...');
      const generatedDataUrl = `data:${result.mimeType || 'image/png'};base64,${result.imageBase64}`;
      const compositedDataUrl = await compositeInpaintedImage(
        baseItem.imageDataUrl,
        generatedDataUrl,
        maskCanvas
      );

      const newItem: GeneratedRenderItem = {
        id: `inpaint_${slotMeta.slotId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        proposalId: finalizedProposal.proposal_id,
        proposalName: finalizedProposal.proposal_name,
        slotId: slotMeta.slotId,
        slotLabel: slotMeta.slotLabel,
        roomId: slotMeta.roomId,
        roomLabel: slotMeta.roomLabel,
        styleId: baseItem.styleId,
        styleLabel: baseItem.styleLabel,
        lightingLabel: baseItem.lightingLabel,
        aspectRatio: FIXED_ASPECT_RATIO,
        resolution: FIXED_RESOLUTION,
        imageDataUrl: compositedDataUrl,
        clayDataUrl: baseItem.clayDataUrl,
        isStyleAnchor: baseItem.isStyleAnchor,
        usedStyleAnchor: baseItem.usedStyleAnchor,
        usedHiddenWall: baseItem.usedHiddenWall,
        createdAt: Date.now(),
        modelNotes: result.modelNotes,
        parentRenderId: baseItem.id,
        editInstruction: instruction,
        isInpaintEdit: true,
        isCustomCamera: baseItem.isCustomCamera,
        cameraMeta: baseItem.cameraMeta,
      };

      onAddRender(newItem);
      setInpaintMode(false);
      onNotify?.(`「${slotMeta.slotLabel}」局部重绘完成（已覆盖该空间效果图，未涂抹区已锁定）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '局部重绘失败，请重试';
      onNotify?.(`「${slotMeta.slotLabel}」局部重绘失败：${msg}`);
    } finally {
      setInpaintSubmitting(false);
      setInpaintProgress(null);
    }
  };

  // =========================================================================
  // STRICT GATE: Unfinalized Proposal Empty State
  // =========================================================================
  if (!finalizedProposal) {
    return (
      <div className="render-atelier-theme render-atelier-grid flex-1 flex items-center justify-center p-6 overflow-auto">
        <div
          className="atelier-enter max-w-lg w-full rounded-sm border p-9 sm:p-11"
          style={{
            backgroundColor: 'var(--render-surface)',
            borderColor: 'var(--render-border-strong)',
            boxShadow: 'var(--render-shadow-mat)',
          }}
        >
          <div
            className="flex items-center justify-between mb-6 pb-4 border-b"
            style={{ borderColor: 'var(--render-border)' }}
          >
            <span
              className="text-[11px] font-mono tracking-[0.2em] uppercase"
              style={{ color: 'var(--render-accent)' }}
            >
              ATELIER · STAGE 05
            </span>
            <span
              className="inline-flex items-center gap-1.5 text-[11px] font-mono"
              style={{ color: 'var(--render-muted)' }}
            >
              <Lock className="w-3 h-3" />
              需先生成空间方案
            </span>
          </div>

          <h1
            className="font-editorial text-2xl sm:text-[28px] font-semibold tracking-tight leading-snug mb-3"
            style={{ color: 'var(--render-ink)' }}
          >
            请先生成您的 AI 空间方案
          </h1>

          <p
            className="text-sm leading-relaxed mb-7"
            style={{ color: 'var(--render-ink-soft)' }}
          >
            效果图工作台将基于「2. AI 方案」中的当前方案拆改格局、吊顶照明及铺装一键生成全屋套图；切换不同历史方案时，各自的效果图也将独立保留。
          </p>

          <div
            className="grid grid-cols-3 gap-3 mb-8 py-4 border-y text-[11px]"
            style={{ borderColor: 'var(--render-border)', color: 'var(--render-ink-soft)' }}
          >
            <div>
              <div className="font-mono text-[10px] mb-1" style={{ color: 'var(--render-accent)' }}>
                STEP 01
              </div>
              生成 AI 空间方案
            </div>
            <div>
              <div className="font-mono text-[10px] mb-1" style={{ color: 'var(--render-accent)' }}>
                STEP 02
              </div>
              微调当前平面布局
            </div>
            <div>
              <div className="font-mono text-[10px] mb-1" style={{ color: 'var(--render-accent)' }}>
                STEP 03
              </div>
              一键生成全屋套图
            </div>
          </div>

          <button
            type="button"
            onClick={onGoToDesignStage}
            className="w-full h-11 px-5 rounded-sm text-sm font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--render-accent)',
              color: 'var(--render-accent-ink)',
            }}
          >
            前往 2. AI 方案生成方案
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  }

  const activeStyleObj =
    RENDER_STYLE_PRESETS.find((s) => s.id === styleId) || RENDER_STYLE_PRESETS[0];
  const completedCount = orderedCompletedRenders.length;

  // Per-slot cloud archive status badge
  const renderCloudArchiveBadge = (
    slotId: string,
    activeItem: GeneratedRenderItem | null
  ) => {
    if (!activeItem) return null;
    const sync = renderSyncStates[slotId];

    if (sync?.status === 'saving') {
      return (
        <span
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono shrink-0"
          style={{
            backgroundColor: 'rgba(217, 119, 6, 0.12)',
            color: '#B45309',
          }}
        >
          <Loader2 className="w-2.5 h-2.5 animate-spin" />
          云端落盘中
        </span>
      );
    }

    if (sync?.status === 'error') {
      return (
        <button
          type="button"
          onClick={() => onRetryRenderSync?.(slotId)}
          title={sync.error || '点击重新同步至云端项目'}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono shrink-0 cursor-pointer transition-opacity hover:opacity-85"
          style={{
            backgroundColor: 'rgba(225, 29, 72, 0.12)',
            color: '#BE123C',
          }}
        >
          <CloudOff className="w-2.5 h-2.5" />
          同步失败 · 重试
        </button>
      );
    }

    if (isCloudAuthenticated || activeItem.imageDataUrl.startsWith('/api/projects/')) {
      return (
        <span
          className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono shrink-0"
          style={{
            backgroundColor: 'rgba(5, 150, 105, 0.1)',
            color: '#047857',
          }}
          title="已安全归档至当前云端项目（固定 5 槽位覆盖）"
        >
          <CloudCheck className="w-2.5 h-2.5" />
          云端已归档
        </span>
      );
    }

    return (
      <span
        className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono shrink-0"
        style={{
          backgroundColor: 'rgba(100, 116, 139, 0.12)',
          color: 'var(--render-muted)',
        }}
        title="未登录状态下仅保留临时预览，建议登录后自动归档"
      >
        临时预览
      </span>
    );
  };

  // Top thumbnail switcher strip (shown whenever renders or locked 3D custom cameras exist)
  const renderThumbnailStrip = (disableUnrendered: boolean) => {
    if ((completedCount === 0 && customCameraQueue.length === 0) || (slots.length === 0 && customCameraQueue.length === 0)) {
      return null;
    }

    return (
      <div className="space-y-3">
        {slots.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
            {slots.map((slot) => {
              const item = latestBySlot.get(slot.slotId);
              const rt = slotStates[slot.slotId];
              const isBusy = rt?.status === 'rendering' || rt?.status === 'queued';
              const isError = rt?.status === 'error';
              const active = !focusedCustomJob && (focusedSlot?.slotId ?? anchorSlot?.slotId) === slot.slotId;

              return (
                <button
                  key={slot.slotId}
                  type="button"
                  disabled={disableUnrendered && !item}
                  onClick={() => {
                    setFocusedCustomCameraId(null);
                    setFocusedSlotId(slot.slotId);
                  }}
                  className="group relative aspect-video rounded-xs border overflow-hidden transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed text-left"
                  style={{
                    backgroundColor: 'var(--render-stage)',
                    borderColor: active ? 'var(--render-accent)' : 'var(--render-border-strong)',
                    boxShadow: active ? '0 0 0 1px var(--render-accent)' : 'none',
                  }}
                >
                  {item ? (
                    <img
                      src={item.imageDataUrl}
                      alt={slot.slotLabel}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div
                      className="w-full h-full flex flex-col items-center justify-center px-2 text-center"
                      style={{ color: 'var(--render-muted)' }}
                    >
                      <span className="font-mono text-[10px] tracking-wider">{slot.shortCode}</span>
                      <span className="text-[11px] truncate max-w-full mt-0.5">
                        {isError ? '渲染失败' : slot.slotLabel}
                      </span>
                    </div>
                  )}

                  {isBusy && (
                    <div
                      className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-white"
                      style={{ backgroundColor: 'rgba(15, 23, 42, 0.58)' }}
                    >
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span className="text-[10px] font-mono">
                        {rt?.status === 'queued' ? '排队中' : '渲染中'}
                      </span>
                    </div>
                  )}

                  <div
                    className="absolute inset-x-0 bottom-0 px-2 py-1 flex items-center justify-between gap-1 text-[10px] text-white"
                    style={{
                      background:
                        'linear-gradient(180deg, rgba(15,23,42,0) 0%, rgba(15,23,42,0.82) 100%)',
                    }}
                  >
                    <span className="truncate font-medium">
                      <span className="font-mono opacity-80 mr-1">{slot.shortCode}</span>
                      {slot.slotLabel}
                    </span>
                    {active && (
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: 'var(--render-accent-glow, #FFFFFF)' }}
                      />
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {customCameraQueue.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider" style={{ color: 'var(--render-muted)' }}>
              <span>3D 自由机位（锁定不跑偏 · {customCameraQueue.length}）</span>
              {onGoToModel3dStage && (
                <button
                  type="button"
                  onClick={onGoToModel3dStage}
                  className="underline hover:opacity-80 cursor-pointer"
                  style={{ color: 'var(--render-accent)' }}
                >
                  + 回 3D 新增机位
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
              {customCameraQueue.map((cam, idx) => {
                const item = latestBySlot.get(cam.id);
                const rt = slotStates[cam.id];
                const isBusy = rt?.status === 'rendering' || rt?.status === 'queued';
                const active = focusedCustomJob?.id === cam.id;
                return (
                  <button
                    key={cam.id}
                    type="button"
                    disabled={disableUnrendered && !item}
                    onClick={() => {
                      setFocusedCustomCameraId(cam.id);
                      setFocusedSlotId(cam.id);
                    }}
                    className="group relative aspect-video rounded-xs border overflow-hidden transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed text-left"
                    style={{
                      backgroundColor: 'var(--render-stage)',
                      borderColor: active ? 'var(--render-accent)' : 'var(--render-border-strong)',
                      boxShadow: active ? '0 0 0 1px var(--render-accent)' : 'none',
                    }}
                  >
                    <img
                      src={item ? item.imageDataUrl : cam.clayDataUrl}
                      alt={cam.label}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    {!item && !isBusy && (
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-xs text-[9px] font-mono bg-slate-900/75 text-white">
                        白模待出图
                      </span>
                    )}
                    {isBusy && (
                      <div
                        className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-white"
                        style={{ backgroundColor: 'rgba(15, 23, 42, 0.58)' }}
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="text-[10px] font-mono">渲染中</span>
                      </div>
                    )}
                    <div
                      className="absolute inset-x-0 bottom-0 px-2 py-1 flex items-center justify-between gap-1 text-[10px] text-white"
                      style={{
                        background:
                          'linear-gradient(180deg, rgba(15,23,42,0) 0%, rgba(15,23,42,0.85) 100%)',
                      }}
                    >
                      <span className="truncate font-medium">
                        <span className="font-mono opacity-80 mr-1">C{idx + 1}</span>
                        {cam.label}
                      </span>
                      {active && (
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ backgroundColor: 'var(--render-accent-glow, #FFFFFF)' }}
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    );
  };

  // Reusable architectural plate renderer for gallery view
  const renderSlotPlate = (slot: FixedSpaceSlot, isHero: boolean) => {
    const item = latestBySlot.get(slot.slotId) || null;
    const rt = slotStates[slot.slotId];
    const isBusy = rt?.status === 'rendering' || rt?.status === 'queued';
    const isError = rt?.status === 'error';

    return (
      <article
        key={slot.slotId}
        className="group relative flex flex-col rounded-sm border overflow-hidden transition-all"
        style={{
          backgroundColor: 'var(--render-surface)',
          borderColor:
            focusedSlotId === slot.slotId
              ? 'var(--render-accent)'
              : 'var(--render-border-strong)',
          boxShadow: 'var(--render-shadow-mat)',
        }}
      >
        {/* Plate Header Strip */}
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--render-border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="font-mono text-[10px] tracking-[0.14em] uppercase shrink-0"
              style={{ color: 'var(--render-accent)' }}
            >
              {slot.shortCode}
            </span>
            <h3
              className="font-editorial text-sm font-semibold truncate"
              style={{ color: 'var(--render-ink)' }}
            >
              {slot.slotLabel}
            </h3>
            <span
              className="text-[11px] font-mono tabular-nums shrink-0"
              style={{ color: 'var(--render-muted)' }}
            >
              {slot.areaM2} m²
            </span>
            {isHero && (
              <span
                className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono tracking-wider uppercase shrink-0"
                style={{
                  backgroundColor: 'var(--render-accent-soft)',
                  color: 'var(--render-accent)',
                }}
              >
                主基准 · STYLE ANCHOR
              </span>
            )}
            {slot.useHiddenWall && (
              <span
                className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-xs text-[10px] font-mono border shrink-0"
                style={{
                  borderColor: 'var(--render-border-strong)',
                  color: 'var(--render-ink-soft)',
                }}
              >
                隐墙防畸变
              </span>
            )}
            {slot.isLdkSplit && (
              <span
                className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-xs text-[10px] font-mono border shrink-0"
                style={{
                  borderColor: 'var(--render-border-strong)',
                  color: 'var(--render-muted)',
                }}
              >
                LDK 自动分区
              </span>
            )}
            {renderCloudArchiveBadge(slot.slotId, item)}
          </div>

          {/* Lightweight Per-Card Fallback Action: Local Inpaint & Single Redraw */}
          <div className="flex items-center gap-1.5 shrink-0">
            {item && !isBusy && (
              <>
                <button
                  type="button"
                  disabled={isAnyRendering}
                  onClick={() => {
                    setFocusedSlotId(slot.slotId);
                    setInpaintMode((prev) => !prev);
                  }}
                  title="在当前效果图上涂抹区域并局部修改"
                  className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{
                    borderColor: inpaintMode ? 'var(--render-accent)' : 'var(--render-border-strong)',
                    backgroundColor: inpaintMode
                      ? 'var(--render-accent-soft)'
                      : 'var(--render-surface-elevated)',
                    color: inpaintMode ? 'var(--render-accent)' : 'var(--render-ink)',
                  }}
                >
                  <Paintbrush className="w-3 h-3" />
                  {inpaintMode ? '退出局部重绘' : '局部重绘'}
                </button>
                {item.clayDataUrl && !inpaintMode && (
                  <button
                    type="button"
                    onClick={() => {
                      setFocusedSlotId(slot.slotId);
                      setViewMode('clay_compare');
                    }}
                    title="3D 白模与效果图对比"
                    className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
                    style={{
                      borderColor: 'var(--render-border)',
                      color: 'var(--render-ink-soft)',
                    }}
                  >
                    <Columns2 className="w-3 h-3" />
                    <span className="hidden md:inline">白模对比</span>
                  </button>
                )}
                {!inpaintMode && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleDownloadRenderPng(item)}
                      title="下载 2K PNG"
                      className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer"
                      style={{
                        borderColor: 'var(--render-border)',
                        color: 'var(--render-ink-soft)',
                      }}
                    >
                      <Download className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isAnyRendering}
                      onClick={() => {
                        onDeleteRender(item.id);
                        onNotify?.(`已清空「${slot.slotLabel}」效果图`);
                      }}
                      title={`清空「${slot.slotLabel}」效果图并释放空间`}
                      className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer hover:text-rose-600 disabled:opacity-45"
                      style={{
                        borderColor: 'var(--render-border)',
                        color: 'var(--render-muted)',
                      }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </>
                )}
              </>
            )}
            {!inpaintMode && (
              <button
                type="button"
                disabled={isAnyRendering}
                onClick={() => void handleRedrawSlot(slot)}
                title={`仅重绘当前空间（自动继承${anchorLabel}风格锚定）`}
                className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                style={{
                  borderColor: 'var(--render-border-strong)',
                  color: 'var(--render-ink)',
                  backgroundColor: 'var(--render-surface-elevated)',
                }}
              >
                <RefreshCw className={`w-3 h-3 ${rt?.status === 'rendering' ? 'animate-spin' : ''}`} />
                单张重绘
              </button>
            )}
          </div>
        </div>

        {/* 16:9 Architectural Frame or In-Place Inpaint Canvas */}
        {inpaintMode && item && !isBusy ? (
          <InpaintOverlayCanvas
            imageDataUrl={item.imageDataUrl}
            slotLabel={slot.slotLabel}
            isSubmitting={inpaintSubmitting}
            progressText={inpaintProgress}
            onCancel={() => setInpaintMode(false)}
            onSubmit={(maskCanvas, instruction) =>
              handleSubmitInpaint(slot, item, maskCanvas, instruction)
            }
          />
        ) : (
        <div
          className="relative w-full aspect-video overflow-hidden"
          style={{ backgroundColor: 'var(--render-stage)' }}
        >
          {/* Architectural Corner Registration Marks */}
          <div className="pointer-events-none absolute inset-2.5 z-10">
            <span
              className="absolute top-0 left-0 w-2.5 h-2.5 border-t border-l"
              style={{ borderColor: 'var(--render-frame-mark)' }}
            />
            <span
              className="absolute top-0 right-0 w-2.5 h-2.5 border-t border-r"
              style={{ borderColor: 'var(--render-frame-mark)' }}
            />
            <span
              className="absolute bottom-0 left-0 w-2.5 h-2.5 border-b border-l"
              style={{ borderColor: 'var(--render-frame-mark)' }}
            />
            <span
              className="absolute bottom-0 right-0 w-2.5 h-2.5 border-b border-r"
              style={{ borderColor: 'var(--render-frame-mark)' }}
            />
          </div>

          {item ? (
            <button
              type="button"
              onClick={() => {
                setFocusedSlotId(slot.slotId);
                setViewMode('single');
              }}
              className="block w-full h-full relative cursor-zoom-in text-left"
              aria-label={`预览 ${slot.slotLabel} 效果图`}
            >
              <img
                src={item.imageDataUrl}
                alt={`${slot.slotLabel} - ${item.styleLabel}`}
                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.015]"
              />
              {/* Subtle bottom metadata overlay */}
              <div
                className="absolute inset-x-0 bottom-0 px-4 py-2.5 flex items-center justify-between text-[11px] text-white/95"
                style={{
                  background:
                    'linear-gradient(180deg, rgba(15,23,42,0) 0%, rgba(15,23,42,0.72) 100%)',
                }}
              >
                <span className="truncate font-medium">
                  {item.styleLabel} · {item.lightingLabel}
                </span>
                <span className="font-mono text-[10px] tracking-wider opacity-85 shrink-0 ml-2">
                  {item.aspectRatio} · {item.resolution}
                </span>
              </div>
            </button>
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center">
              <div
                className="text-[10px] font-mono tracking-[0.2em] uppercase mb-2"
                style={{ color: 'var(--render-muted)' }}
              >
                {slot.enLabel} · 16:9 · 2K
              </div>
              <div
                className="font-editorial text-base font-semibold mb-1.5"
                style={{ color: 'var(--render-ink)' }}
              >
                {slot.focusSummary}
              </div>
              <div
                className="text-xs max-w-xs leading-relaxed"
                style={{ color: 'var(--render-muted)' }}
              >
                {slot.lightingAuto.label}
              </div>
            </div>
          )}

          {/* Live Rendering / Queued Overlay */}
          {isBusy && (
            <div
              className="absolute inset-0 z-20 flex flex-col items-center justify-center p-5 text-center backdrop-blur-[2px]"
              style={{ backgroundColor: 'var(--render-overlay)', color: '#FFFFFF' }}
            >
              <Loader2 className="w-6 h-6 animate-spin mb-3" style={{ color: 'var(--render-accent-glow)' }} />
              <div className="text-xs font-semibold tracking-wide mb-1">
                {rt?.status === 'queued'
                  ? `阶段 2 队列就绪 · 等待${anchorLabel}主基准`
                  : isHero
                    ? `阶段 1 · 正在渲染${anchorLabel}主基准`
                    : `阶段 2 · 携带${anchorLabel}风格锚定渲染中`}
              </div>
              <div className="text-[11px] text-white/75 max-w-sm leading-relaxed">
                {rt?.progress || '正在构建 3D 语义白模与 PBR 光照...'}
              </div>
            </div>
          )}

          {/* Error Overlay */}
          {isError && !isBusy && (
            <div
              className="absolute inset-0 z-20 flex flex-col items-center justify-center p-5 text-center"
              style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)', color: '#FFFFFF' }}
            >
              <div className="text-xs font-semibold text-rose-300 mb-1.5">
                {slot.slotLabel} 渲染未能完成
              </div>
              <div className="text-[11px] text-white/80 max-w-sm mb-3 line-clamp-2">
                {rt?.error || '请点击重试'}
              </div>
              <button
                type="button"
                disabled={isAnyRendering}
                onClick={() => void handleRedrawSlot(slot)}
                className="h-8 px-3.5 rounded-xs text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                style={{
                  backgroundColor: 'var(--render-accent)',
                  color: 'var(--render-accent-ink)',
                }}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                单张重绘重试
              </button>
            </div>
          )}
        </div>
        )}
      </article>
    );
  };

  // Architectural plate renderer for locked 3D free-camera slots
  const renderCustomCameraPlate = (job: CustomRenderCameraJob) => {
    const item = latestBySlot.get(job.id) || null;
    const rt = slotStates[job.id];
    const isBusy = rt?.status === 'rendering' || rt?.status === 'queued';
    const isError = rt?.status === 'error';
    const posStr = `${(job.cameraPositionMm[0] / 1000).toFixed(1)}, ${(job.cameraPositionMm[1] / 1000).toFixed(1)}, ${(job.cameraPositionMm[2] / 1000).toFixed(2)}m`;
    const hasAnchor = Boolean(anchorSlot && latestBySlot.get(anchorSlot.slotId));

    return (
      <article
        key={job.id}
        className="group relative flex flex-col rounded-sm border overflow-hidden transition-all"
        style={{
          backgroundColor: 'var(--render-surface)',
          borderColor: 'var(--render-accent)',
          boxShadow: 'var(--render-shadow-mat)',
        }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between gap-3 flex-wrap"
          style={{ borderColor: 'var(--render-border)' }}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs font-mono text-[10px] tracking-wider uppercase shrink-0"
              style={{
                backgroundColor: 'var(--card-blue-bg, rgba(30,77,92,0.1))',
                color: 'var(--card-blue, #1E4D5C)',
              }}
            >
              3D 自由机位
            </span>
            <h3
              className="font-editorial text-sm font-semibold truncate"
              style={{ color: 'var(--render-ink)' }}
            >
              {job.label}
            </h3>
            <span
              className="text-[11px] font-mono tabular-nums shrink-0"
              style={{ color: 'var(--render-muted)' }}
            >
              FOV {job.fovDeg}° · 机位 ({posStr})
            </span>
            {hasAnchor && (
              <span
                className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs text-[10px] font-mono shrink-0"
                style={{
                  backgroundColor: 'var(--render-accent-soft)',
                  color: 'var(--render-accent)',
                }}
              >
                继承{anchorLabel}风格锁
              </span>
            )}
            {renderCloudArchiveBadge(job.id, item)}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {item && !isBusy && (
              <>
                <button
                  type="button"
                  disabled={isAnyRendering}
                  onClick={() => {
                    setFocusedSlotId(job.id);
                    setInpaintMode((prev) => !prev);
                  }}
                  title="在当前效果图上涂抹区域并局部修改"
                  className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-45"
                  style={{
                    borderColor: inpaintMode ? 'var(--render-accent)' : 'var(--render-border-strong)',
                    backgroundColor: inpaintMode
                      ? 'var(--render-accent-soft)'
                      : 'var(--render-surface-elevated)',
                    color: inpaintMode ? 'var(--render-accent)' : 'var(--render-ink)',
                  }}
                >
                  <Paintbrush className="w-3 h-3" />
                  {inpaintMode ? '退出局部重绘' : '局部重绘'}
                </button>
                {!inpaintMode && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setFocusedSlotId(job.id);
                        setViewMode('clay_compare');
                      }}
                      className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                      style={{
                        borderColor: 'var(--render-border)',
                        color: 'var(--render-ink-soft)',
                      }}
                    >
                      <Columns2 className="w-3 h-3" />
                      <span className="hidden md:inline">白模对比</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadRenderPng(item)}
                      title="下载 2K PNG"
                      className="h-7 px-2 rounded-xs border text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                      style={{
                        borderColor: 'var(--render-border)',
                        color: 'var(--render-ink-soft)',
                      }}
                    >
                      <Download className="w-3 h-3" />
                    </button>
                  </>
                )}
              </>
            )}
            {!inpaintMode && (
              <>
                <button
                  type="button"
                  disabled={isAnyRendering}
                  onClick={() => void handleRenderCustomCamera(job)}
                  className="h-7 px-2.5 rounded-xs text-[11px] font-semibold flex items-center gap-1 transition-opacity cursor-pointer disabled:opacity-45"
                  style={{
                    backgroundColor: 'var(--render-accent)',
                    color: 'var(--render-accent-ink)',
                  }}
                >
                  <Sparkles className="w-3 h-3" />
                  {item ? '重新渲染' : '立即生成不跑偏效果图'}
                </button>
                <button
                  type="button"
                  disabled={isAnyRendering}
                  onClick={() => {
                    for (const r of gallery) {
                      if (r.slotId === job.id) onDeleteRender(r.id);
                    }
                    removeCustomCamera(job.id);
                    onNotify?.(`已删除 3D 自由机位「${job.label}」`);
                  }}
                  title="删除此 3D 自由机位"
                  className="h-7 px-2 rounded-xs border text-[11px] flex items-center gap-1 cursor-pointer hover:text-rose-600 disabled:opacity-45"
                  style={{
                    borderColor: 'var(--render-border)',
                    color: 'var(--render-muted)',
                  }}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </>
            )}
          </div>
        </div>

        {inpaintMode && item && !isBusy ? (
          <InpaintOverlayCanvas
            imageDataUrl={item.imageDataUrl}
            slotLabel={job.label}
            isSubmitting={inpaintSubmitting}
            progressText={inpaintProgress}
            onCancel={() => setInpaintMode(false)}
            onSubmit={(maskCanvas, instruction) =>
              handleSubmitInpaint(
                { slotId: job.id, slotLabel: job.label, roomId: job.id, roomLabel: job.roomLabel },
                item,
                maskCanvas,
                instruction
              )
            }
          />
        ) : (
          <div
            className="relative w-full aspect-video overflow-hidden"
            style={{ backgroundColor: 'var(--render-stage)' }}
          >
            {item ? (
              <button
                type="button"
                onClick={() => {
                  setFocusedSlotId(job.id);
                  setViewMode('single');
                }}
                className="block w-full h-full relative cursor-zoom-in text-left"
                aria-label={`预览 ${job.label} 效果图`}
              >
                <img
                  src={item.imageDataUrl}
                  alt={job.label}
                  className="w-full h-full object-cover"
                />
                <div
                  className="absolute inset-x-0 bottom-0 px-4 py-2.5 flex items-center justify-between text-[11px] text-white/95"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(15,23,42,0) 0%, rgba(15,23,42,0.75) 100%)',
                  }}
                >
                  <span className="truncate font-medium">
                    {item.styleLabel} · 3D 自由机位锁定 · FOV {job.fovDeg}°
                  </span>
                  <span className="font-mono text-[10px] tracking-wider opacity-85 shrink-0 ml-2">
                    {item.aspectRatio} · {item.resolution}
                  </span>
                </div>
              </button>
            ) : (
              <div className="relative w-full h-full">
                <img
                  src={job.clayDataUrl}
                  alt={`${job.label} 3D 白模底图`}
                  className="w-full h-full object-cover"
                />
                <div
                  className="absolute inset-x-0 bottom-0 p-4 flex flex-wrap items-center justify-between gap-3 text-white"
                  style={{
                    background:
                      'linear-gradient(180deg, rgba(15,23,42,0) 0%, rgba(15,23,42,0.82) 100%)',
                  }}
                >
                  <div>
                    <div className="text-xs font-semibold">已锁定 3D 高清白模底图 · 几何结构不跑偏</div>
                    <div className="text-[11px] text-white/75 font-mono">
                      空间：{job.roomLabel} · 机位 ({posStr}) · FOV {job.fovDeg}°
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isAnyRendering}
                    onClick={() => void handleRenderCustomCamera(job)}
                    className="h-8 px-3.5 rounded-xs text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    style={{
                      backgroundColor: 'var(--render-accent)',
                      color: 'var(--render-accent-ink)',
                    }}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    生成此机位 2K 效果图
                  </button>
                </div>
              </div>
            )}

            {isBusy && (
              <div
                className="absolute inset-0 z-20 flex flex-col items-center justify-center p-5 text-center backdrop-blur-[2px]"
                style={{ backgroundColor: 'var(--render-overlay)', color: '#FFFFFF' }}
              >
                <Loader2 className="w-6 h-6 animate-spin mb-3" style={{ color: 'var(--render-accent-glow)' }} />
                <div className="text-xs font-semibold tracking-wide mb-1">
                  正在以 3D 锁定白模生成「{job.label}」
                </div>
                <div className="text-[11px] text-white/75 max-w-sm leading-relaxed">
                  {rt?.progress || '保持 100% 几何透视不跑偏，赋予精装光影与材质...'}
                </div>
              </div>
            )}

            {isError && !isBusy && (
              <div
                className="absolute inset-0 z-20 flex flex-col items-center justify-center p-5 text-center"
                style={{ backgroundColor: 'rgba(15, 23, 42, 0.84)', color: '#FFFFFF' }}
              >
                <div className="text-xs font-semibold text-rose-300 mb-1.5">{job.label} 渲染未能完成</div>
                <div className="text-[11px] text-white/80 max-w-sm mb-3 line-clamp-2">
                  {rt?.error || '请点击重试'}
                </div>
                <button
                  type="button"
                  disabled={isAnyRendering}
                  onClick={() => void handleRenderCustomCamera(job)}
                  className="h-8 px-3.5 rounded-xs text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--render-accent)',
                    color: 'var(--render-accent-ink)',
                  }}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重新渲染
                </button>
              </div>
            )}
          </div>
        )}
      </article>
    );
  };

  return (
    <div className="render-atelier-theme flex-1 flex min-h-0 overflow-hidden">
      {/* Offscreen Deterministic 3D BIM Clay Snapshot Engine */}
      <ClayViewfinder
        ref={clayEngineRef}
        document={document}
        proposal={effectiveProposal || finalizedProposal}
        wardrobeHeightMm={wardrobeHeightMm}
      />

      {/* ===================================================================
          LEFT: Minimalist Architectural Style Spec & 1+4 Pipeline Rail
         =================================================================== */}
      <aside
        className="w-[332px] lg:w-[360px] shrink-0 flex flex-col border-r min-h-0"
        style={{
          backgroundColor: 'var(--render-surface)',
          borderColor: 'var(--render-border)',
        }}
      >
        {/* Finalized Proposal Masthead */}
        <div
          className="px-5 py-4 border-b shrink-0"
          style={{ borderColor: 'var(--render-border)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono tracking-wider uppercase rounded-xs"
              style={{
                backgroundColor: 'var(--render-accent-soft)',
                color: 'var(--render-accent)',
              }}
            >
              <Check className="w-3 h-3" />
              定案已锁定
            </span>
            <span
              className="text-[10px] font-mono tracking-wider uppercase tabular-nums"
              style={{ color: 'var(--render-muted)' }}
            >
              {FIXED_ASPECT_RATIO} · {FIXED_RESOLUTION} 汇报级
            </span>
          </div>
          <h2
            className="font-editorial text-base font-semibold leading-snug truncate"
            style={{ color: 'var(--render-ink)' }}
            title={finalizedProposal.proposal_name}
          >
            {finalizedProposal.proposal_name}
          </h2>
          {/* Cloud Archive Telemetry Strip */}
          <div
            className="mt-3 pt-2.5 border-t flex items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: 'var(--render-border)' }}
          >
            <button
              type="button"
              onClick={onOpenProjectsModal}
              className="inline-flex items-center gap-1.5 min-w-0 cursor-pointer hover:opacity-80 text-left"
              style={{ color: 'var(--render-ink-soft)' }}
              title="点击查看或切换云端工程项目"
            >
              <FolderKanban className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--render-accent)' }} />
              <span className="truncate font-medium">
                {activeProjectName || document.meta.project_name || '当前工程'}
              </span>
            </button>
            <span
              className="font-mono text-[10px] tabular-nums shrink-0"
              style={{ color: 'var(--render-muted)' }}
            >
              {isCloudAuthenticated ? '云端直存' : '临时'} · {completedCount}/{slots.length || 5}
            </span>
          </div>
        </div>

        {/* Scrollable Style Selection + 1+4 Pipeline Status */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* 01. Architectural Style Spec */}
          <section className="space-y-3">
            <div className="flex items-baseline justify-between">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[11px]" style={{ color: 'var(--render-accent)' }}>
                  01
                </span>
                <h3
                  className="text-xs font-semibold tracking-wide"
                  style={{ color: 'var(--render-ink)' }}
                >
                  选择全屋装修风格
                </h3>
              </div>
              <span className="text-[10px] font-mono" style={{ color: 'var(--render-muted)' }}>
                全屋材质统一锁定
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {RENDER_STYLE_PRESETS.map((preset) => {
                const active = styleId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isAnyRendering}
                    onClick={() => onStyleIdChange(preset.id)}
                    className="text-left p-3 rounded-xs border transition-all cursor-pointer disabled:opacity-60"
                    style={{
                      backgroundColor: active
                        ? 'var(--render-surface-elevated)'
                        : 'transparent',
                      borderColor: active ? 'var(--render-accent)' : 'var(--render-border)',
                      boxShadow: active ? '0 0 0 1px var(--render-accent)' : 'none',
                    }}
                  >
                    <div className="flex items-center justify-between mb-1.5">
                      <span
                        className="text-xs font-semibold"
                        style={{ color: active ? 'var(--render-accent)' : 'var(--render-ink)' }}
                      >
                        {preset.label}
                      </span>
                      <span className="flex items-center -space-x-1">
                        {preset.swatch.map((hex, i) => (
                          <span
                            key={i}
                            className="w-3 h-3 rounded-full border border-white/80"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                    </div>
                    <div
                      className="text-[10px] leading-snug line-clamp-2"
                      style={{ color: 'var(--render-muted)' }}
                    >
                      {preset.subtitle}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 02. Locked 3D Free-Camera Queue */}
          <section className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--render-border)' }}>
            <div className="flex items-baseline justify-between">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-[11px]" style={{ color: 'var(--render-accent)' }}>
                  02
                </span>
                <h3
                  className="text-xs font-semibold tracking-wide"
                  style={{ color: 'var(--render-ink)' }}
                >
                  3D 自由锁定机位
                </h3>
              </div>
              <span className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--render-muted)' }}>
                {customCameraQueue.length} 机位
              </span>
            </div>

            {customCameraQueue.length === 0 ? (
              <div
                className="p-3 rounded-xs border border-dashed text-[11px] space-y-2"
                style={{
                  borderColor: 'var(--render-border-strong)',
                  color: 'var(--render-muted)',
                }}
              >
                <p className="leading-relaxed">
                  除 5 个标准机位外，可在 3D 白模中漫游到任意角度，点击「锁定当前机位」直连渲染不跑偏效果图。
                </p>
                {onGoToModel3dStage && (
                  <button
                    type="button"
                    onClick={onGoToModel3dStage}
                    className="h-7 px-2.5 rounded-xs border text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                    style={{
                      borderColor: 'var(--render-border-strong)',
                      color: 'var(--render-ink)',
                      backgroundColor: 'var(--render-surface-elevated)',
                    }}
                  >
                    <Camera className="w-3 h-3" />
                    去 3D 白模锁定自由机位
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-1.5">
                {customCameraQueue.map((cam) => {
                  const active = focusedCustomJob?.id === cam.id;
                  const done = Boolean(latestBySlot.get(cam.id));
                  return (
                    <div
                      key={cam.id}
                      className="p-2 rounded-xs border flex items-center gap-2 transition-colors"
                      style={{
                        borderColor: active ? 'var(--render-accent)' : 'var(--render-border)',
                        backgroundColor: active ? 'var(--render-accent-soft)' : 'transparent',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setFocusedCustomCameraId(cam.id);
                          setFocusedSlotId(cam.id);
                        }}
                        className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <img
                          src={latestBySlot.get(cam.id)?.imageDataUrl || cam.clayDataUrl}
                          alt={cam.label}
                          className="w-12 h-8 object-cover rounded-xs shrink-0 border border-black/10"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-semibold truncate" style={{ color: 'var(--render-ink)' }}>
                            {cam.label}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums" style={{ color: 'var(--render-muted)' }}>
                            FOV {cam.fovDeg}° · {done ? '已出图' : '待渲染'}
                          </div>
                        </div>
                      </button>
                      <button
                        type="button"
                        disabled={isAnyRendering}
                        onClick={() => {
                          for (const r of gallery) {
                            if (r.slotId === cam.id) onDeleteRender(r.id);
                          }
                          removeCustomCamera(cam.id);
                        }}
                        title="删除机位"
                        className="p-1 rounded hover:text-rose-600 cursor-pointer disabled:opacity-40"
                        style={{ color: 'var(--render-muted)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Sticky Primary Action Footer */}
        <div
          className="p-4 border-t shrink-0 space-y-2.5"
          style={{
            borderColor: 'var(--render-border)',
            backgroundColor: 'var(--render-surface)',
          }}
        >
          <button
            type="button"
            disabled={isAnyRendering || (slots.length === 0 && customCameraQueue.length === 0)}
            onClick={() => void handleGenerateWholeSet()}
            className="w-full h-11 px-4 rounded-xs text-sm font-semibold flex items-center justify-center gap-2 transition-opacity cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--render-accent)',
              color: 'var(--render-accent-ink)',
            }}
          >
            {isAnyRendering ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {`正在渲染「${focusedCustomJob?.label || (focusedSlot || anchorSlot)?.slotLabel || '客厅'}」效果图...`}
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                {focusedRender
                  ? `重新生成「${focusedCustomJob?.label || (focusedSlot || anchorSlot)?.slotLabel || '客厅'}」效果图`
                  : `生成「${focusedCustomJob?.label || (focusedSlot || anchorSlot)?.slotLabel || '客厅'}」效果图（单张）`}
              </>
            )}
          </button>

          <div
            className="flex items-center justify-between text-[10px] font-mono"
            style={{ color: 'var(--render-muted)' }}
          >
            <span>BIM 语义机位 · 自动光影对齐</span>
            <span>{FIXED_ASPECT_RATIO} · {FIXED_RESOLUTION}</span>
          </div>
        </div>
      </aside>

      {/* ===================================================================
          RIGHT: Editorial Monograph Presentation Stage
         =================================================================== */}
      <main className="render-atelier-grid flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Stage Header Bar */}
        <header
          className="h-12 px-5 border-b shrink-0 flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--render-glass)',
            borderColor: 'var(--render-border)',
          }}
        >
          <div className="flex items-center gap-2">
            {/* View Mode Segmented Switcher */}
            <div
              className="inline-flex items-center p-0.5 rounded-xs border"
              style={{
                backgroundColor: 'var(--render-stage)',
                borderColor: 'var(--render-border)',
              }}
            >
              <button
                type="button"
                onClick={() => setViewMode('gallery')}
                className="h-7 px-2.5 rounded-xs text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    viewMode === 'gallery' ? 'var(--render-surface)' : 'transparent',
                  color:
                    viewMode === 'gallery' ? 'var(--render-ink)' : 'var(--render-muted)',
                }}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                套图画廊
              </button>
              <button
                type="button"
                disabled={!focusedRender}
                onClick={() => setViewMode('single')}
                className="h-7 px-2.5 rounded-xs text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  backgroundColor:
                    viewMode === 'single' ? 'var(--render-surface)' : 'transparent',
                  color: viewMode === 'single' ? 'var(--render-ink)' : 'var(--render-muted)',
                }}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                单图精览
              </button>
              <button
                type="button"
                disabled={!focusedRender || !(focusedRender.clayDataUrl || focusedCustomJob?.clayDataUrl)}
                onClick={() => setViewMode('clay_compare')}
                className="h-7 px-2.5 rounded-xs text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                style={{
                  backgroundColor:
                    viewMode === 'clay_compare' ? 'var(--render-surface)' : 'transparent',
                  color:
                    viewMode === 'clay_compare' ? 'var(--render-ink)' : 'var(--render-muted)',
                }}
              >
                <Columns2 className="w-3.5 h-3.5" />
                白模对比
              </button>
            </div>

            {batchPhase !== 'idle' && (
              <span
                className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xs text-[11px] font-mono"
                style={{
                  backgroundColor: 'var(--render-accent-soft)',
                  color: 'var(--render-accent)',
                }}
              >
                <Loader2 className="w-3 h-3 animate-spin" />
                {batchPhase === 'stage1_anchor'
                  ? `阶段 1：正在生成${anchorLabel}主基准`
                  : `阶段 2：并行生成其余 ${secondarySlots.length} 空间`}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {viewMode !== 'gallery' && focusedRender && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setLightboxZoom(1);
                    setLightboxOpen(true);
                  }}
                  className="h-7 px-2.5 rounded-xs border text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: 'var(--render-surface)',
                    borderColor: 'var(--render-border-strong)',
                    color: 'var(--render-ink)',
                  }}
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  大图预览
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadRenderPng(focusedRender)}
                  className="h-7 px-2.5 rounded-xs border text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: 'var(--render-surface)',
                    borderColor: 'var(--render-border-strong)',
                    color: 'var(--render-ink)',
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  下载当前 PNG
                </button>
              </>
            )}

            <button
              type="button"
              disabled={completedCount === 0}
              onClick={() => void handleDownloadAllPngs()}
              className="h-7 px-3 rounded-xs text-xs font-medium flex items-center gap-1.5 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                backgroundColor: 'var(--render-accent)',
                color: 'var(--render-accent-ink)',
              }}
            >
              <Layers className="w-3.5 h-3.5" />
              下载全套 ({completedCount})
            </button>
          </div>
        </header>

        {/* Contextual Sync Banner when Living Room Anchor was redrawn */}
        {anchorUpdatedPromptSync && secondarySlots.length > 0 && (
          <div
            className="px-5 py-2.5 border-b flex items-center justify-between gap-3 text-xs shrink-0"
            style={{
              backgroundColor: 'var(--render-accent-soft)',
              borderColor: 'var(--render-border)',
              color: 'var(--render-ink)',
            }}
          >
            <span>
              <strong>{anchorSlot?.slotLabel}主基准</strong>已更新。是否以最新材质与色调重新统一其余{' '}
              {secondarySlots.length} 个空间？
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isAnyRendering}
                onClick={() => void handleSyncSecondaryToAnchor()}
                className="h-7 px-3 rounded-xs text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: 'var(--render-accent)',
                  color: 'var(--render-accent-ink)',
                }}
              >
                同步刷新其余空间
              </button>
              <button
                type="button"
                onClick={() => setAnchorUpdatedPromptSync(false)}
                className="h-7 px-2 rounded-xs text-xs cursor-pointer"
                style={{ color: 'var(--render-muted)' }}
              >
                暂不
              </button>
            </div>
          </div>
        )}

        {/* Stage Content Body */}
        {viewMode === 'gallery' ? (
          <div className="flex-1 overflow-y-auto p-5 lg:p-7">
            <div className="max-w-[1380px] mx-auto space-y-6 atelier-enter">
              {/* Monograph Masthead */}
              <div className="flex flex-wrap items-end justify-between gap-4 pb-3 border-b" style={{ borderColor: 'var(--render-border)' }}>
                <div>
                  <div
                    className="text-[10px] font-mono tracking-[0.22em] uppercase mb-1"
                    style={{ color: 'var(--render-accent)' }}
                  >
                    RESIDENTIAL BIM VISUALIZATION · {activeStyleObj.enName}
                  </div>
                  <h1
                    className="font-editorial text-xl sm:text-2xl font-semibold tracking-tight"
                    style={{ color: 'var(--render-ink)' }}
                  >
                    全屋方案效果图套图 · {activeStyleObj.label}
                  </h1>
                </div>
                <div
                  className="text-xs font-mono tabular-nums"
                  style={{ color: 'var(--render-muted)' }}
                >
                  等高两点透视 1.38m · 隐墙防畸变 · {anchorLabel}风格串联锁
                </div>
              </div>

              {slots.length === 0 && customCameraQueue.length === 0 ? (
                <div
                  className="rounded-sm border p-10 text-center text-sm"
                  style={{
                    backgroundColor: 'var(--render-surface)',
                    borderColor: 'var(--render-border)',
                    color: 'var(--render-muted)',
                  }}
                >
                  当前方案未检测到可渲染的居室空间，请返回底图或方案阶段检查房间区域。
                </div>
              ) : (
                <>
                  {renderThumbnailStrip(false)}

                  {focusedCustomJob ? (
                    <div className="w-full">{renderCustomCameraPlate(focusedCustomJob)}</div>
                  ) : (
                    (focusedSlot || anchorSlot) && (
                      <div className="w-full">
                        {renderSlotPlate(
                          (focusedSlot || anchorSlot)!,
                          (focusedSlot || anchorSlot)!.slotId === anchorSlot?.slotId
                        )}
                      </div>
                    )
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          /* Focused Single / Clay Compare View */
          <div className="flex-1 overflow-y-auto p-5 lg:p-7">
            <div className="max-w-[1160px] mx-auto space-y-4">
              {/* Top Thumbnail Switcher */}
              {renderThumbnailStrip(true)}

              {(focusedSlot || focusedCustomJob) && focusedRender && (() => {
                const activeSlotCode = focusedCustomJob ? '3D CAM' : focusedSlot!.shortCode;
                const activeSlotLabel = focusedCustomJob ? focusedCustomJob.label : focusedSlot!.slotLabel;
                const activeSlotId = focusedCustomJob ? focusedCustomJob.id : focusedSlot!.slotId;
                const activeRoomId = focusedCustomJob ? focusedCustomJob.id : focusedSlot!.roomId;
                const activeRoomLabel = focusedCustomJob ? focusedCustomJob.roomLabel : focusedSlot!.roomLabel;
                const activeClayUrl = focusedRender.clayDataUrl || focusedCustomJob?.clayDataUrl || null;
                return (
                <div
                  className="w-full rounded-sm border overflow-hidden"
                  style={{
                    backgroundColor: 'var(--render-surface)',
                    borderColor: 'var(--render-border-strong)',
                    boxShadow: 'var(--render-shadow-mat)',
                  }}
                >
                  {/* Top Info Bar */}
                  <div
                    className="px-4 py-2.5 border-b flex items-center justify-between gap-3"
                    style={{ borderColor: 'var(--render-border)' }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="font-mono text-[10px] tracking-[0.14em] uppercase"
                        style={{ color: 'var(--render-accent)' }}
                      >
                        {activeSlotCode}
                      </span>
                      <span
                        className="font-editorial text-sm font-semibold"
                        style={{ color: 'var(--render-ink)' }}
                      >
                        {activeSlotLabel}
                      </span>
                      <span
                        className="text-xs truncate"
                        style={{ color: 'var(--render-muted)' }}
                      >
                        {focusedRender.styleLabel} · {focusedRender.lightingLabel}
                      </span>
                      {renderCloudArchiveBadge(activeSlotId, focusedRender)}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isAnyRendering}
                        onClick={() => {
                          if (viewMode === 'clay_compare') {
                            setViewMode('single');
                            setInpaintMode(true);
                          } else {
                            setInpaintMode((prev) => !prev);
                          }
                        }}
                        className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-45"
                        style={{
                          borderColor:
                            inpaintMode && viewMode !== 'clay_compare'
                              ? 'var(--render-accent)'
                              : 'var(--render-border-strong)',
                          backgroundColor:
                            inpaintMode && viewMode !== 'clay_compare'
                              ? 'var(--render-accent-soft)'
                              : 'transparent',
                          color:
                            inpaintMode && viewMode !== 'clay_compare'
                              ? 'var(--render-accent)'
                              : 'var(--render-ink)',
                        }}
                      >
                        <Paintbrush className="w-3 h-3" />
                        {inpaintMode && viewMode !== 'clay_compare' ? '退出局部重绘' : '局部重绘'}
                      </button>
                      {viewMode === 'clay_compare' && (
                        <button
                          type="button"
                          onClick={handleDownloadActiveClayPng}
                          className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 cursor-pointer"
                          style={{
                            borderColor: 'var(--render-border)',
                            color: 'var(--render-ink-soft)',
                          }}
                        >
                          <Camera className="w-3 h-3" />
                          保存白模
                        </button>
                      )}
                      {!inpaintMode && (
                        <button
                          type="button"
                          disabled={isAnyRendering}
                          onClick={() =>
                            focusedCustomJob
                              ? void handleRenderCustomCamera(focusedCustomJob)
                              : focusedSlot
                                ? void handleRedrawSlot(focusedSlot)
                                : undefined
                          }
                          className="h-7 px-2.5 rounded-xs border text-[11px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-45"
                          style={{
                            borderColor: 'var(--render-border-strong)',
                            color: 'var(--render-ink)',
                          }}
                        >
                          <RefreshCw className="w-3 h-3" />
                          单张重绘
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Viewport */}
                  {inpaintMode && viewMode === 'single' ? (
                    <InpaintOverlayCanvas
                      imageDataUrl={focusedRender.imageDataUrl}
                      slotLabel={activeSlotLabel}
                      isSubmitting={inpaintSubmitting}
                      progressText={inpaintProgress}
                      onCancel={() => setInpaintMode(false)}
                      onSubmit={(maskCanvas, instruction) =>
                        handleSubmitInpaint(
                          {
                            slotId: activeSlotId,
                            slotLabel: activeSlotLabel,
                            roomId: activeRoomId,
                            roomLabel: activeRoomLabel,
                          },
                          focusedRender,
                          maskCanvas,
                          instruction
                        )
                      }
                    />
                  ) : (
                  <div className="relative w-full aspect-video select-none bg-slate-950">
                    {viewMode === 'clay_compare' && activeClayUrl ? (
                      <>
                        <img
                          src={focusedRender.imageDataUrl}
                          alt={activeSlotLabel}
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                        <div
                          className="absolute inset-0 overflow-hidden"
                          style={{ clipPath: `inset(0 ${100 - sliderPercent}% 0 0)` }}
                        >
                          <img
                            src={activeClayUrl}
                            alt="3D 语义白模底图"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div
                          className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white shadow"
                          style={{ left: `${sliderPercent}%` }}
                        />
                        <div className="pointer-events-none absolute top-3 left-3 px-2 py-0.5 rounded-xs text-[10px] font-mono bg-slate-900/75 text-white">
                          3D BIM 语义白模
                        </div>
                        <div className="pointer-events-none absolute top-3 right-3 px-2 py-0.5 rounded-xs text-[10px] font-mono bg-slate-900/75 text-white">
                          AI 写实效果图 · {focusedRender.resolution}
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          value={sliderPercent}
                          onChange={(e) => setSliderPercent(Number(e.target.value))}
                          aria-label="拖动对比 3D 白模与效果图"
                          className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                        />
                      </>
                    ) : (
                      <img
                        src={focusedRender.imageDataUrl}
                        alt={`${activeSlotLabel} - ${focusedRender.styleLabel}`}
                        onClick={() => {
                          setLightboxZoom(1);
                          setLightboxOpen(true);
                        }}
                        className="w-full h-full object-contain cursor-zoom-in"
                      />
                    )}
                  </div>
                  )}
                </div>
                );
              })()}
            </div>
          </div>
        )}
      </main>

      {/* ===================================================================
          FULLSCREEN LIGHTBOX
         =================================================================== */}
      {lightboxOpen && focusedRender && (
        <div
          className="fixed inset-0 z-50 flex flex-col"
          style={{ backgroundColor: 'var(--render-lightbox-bg)' }}
        >
          <div className="h-14 px-6 flex items-center justify-between border-b border-white/10 text-white shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <span className="font-editorial text-base font-semibold truncate">
                {focusedRender.slotLabel} · {focusedRender.styleLabel}
              </span>
              <span className="text-xs font-mono text-white/60">
                {focusedRender.aspectRatio} · {focusedRender.resolution} · {focusedRender.lightingLabel}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
                className="w-8 h-8 rounded-xs border border-white/15 flex items-center justify-center hover:bg-white/10 cursor-pointer"
                aria-label="缩小"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono w-10 text-center tabular-nums">
                {Math.round(lightboxZoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setLightboxZoom((z) => Math.min(2.5, Number((z + 0.5).toFixed(1))))}
                className="w-8 h-8 rounded-xs border border-white/15 flex items-center justify-center hover:bg-white/10 cursor-pointer"
                aria-label="放大"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => handleDownloadRenderPng(focusedRender)}
                className="h-8 px-3 rounded-xs bg-white/10 hover:bg-white/20 text-xs font-medium flex items-center gap-1.5 cursor-pointer ml-2"
              >
                <Download className="w-3.5 h-3.5" />
                下载 PNG
              </button>
              <button
                type="button"
                onClick={() => {
                  setLightboxOpen(false);
                  setLightboxZoom(1);
                }}
                className="w-8 h-8 rounded-xs border border-white/15 flex items-center justify-center hover:bg-white/10 cursor-pointer ml-1"
                aria-label="关闭大图预览"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="relative flex-1 flex items-center justify-center overflow-auto p-6">
            {orderedCompletedRenders.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const idx = orderedCompletedRenders.findIndex(
                    (r) => r.slotId === focusedRender.slotId
                  );
                  if (idx < 0) return;
                  const prevIdx =
                    (idx - 1 + orderedCompletedRenders.length) % orderedCompletedRenders.length;
                  setFocusedSlotId(orderedCompletedRenders[prevIdx].slotId);
                }}
                className="fixed left-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
                aria-label="上一张"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            <img
              src={focusedRender.imageDataUrl}
              alt={focusedRender.slotLabel}
              className="max-w-full max-h-full object-contain transition-transform duration-200"
              style={{ transform: `scale(${lightboxZoom})` }}
            />

            {orderedCompletedRenders.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  const idx = orderedCompletedRenders.findIndex(
                    (r) => r.slotId === focusedRender.slotId
                  );
                  if (idx < 0) return;
                  const nextIdx = (idx + 1) % orderedCompletedRenders.length;
                  setFocusedSlotId(orderedCompletedRenders[nextIdx].slotId);
                }}
                className="fixed right-5 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center cursor-pointer"
                aria-label="下一张"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default RenderWorkspace;
