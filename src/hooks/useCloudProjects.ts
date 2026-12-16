import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BimDocument,
  DesignPlanAsset,
  DesignProposal,
  WorkflowStage,
} from '../shared/bimSchema';
import type {
  AuthUser,
  ModelSlotId,
  ProjectSummary,
  PublicUserModelConfig,
} from '../shared/modelConfig';
import type { BoqCalculationSettings } from '../lib/boqCalculator';
import type { GeneratedRenderItem, RenderStyleId } from '../lib/renderPromptBuilder';
import type { RenderSlotSyncState } from '../components/RenderWorkspace';
import type { AuthSuccessPayload } from '../components/AuthModal';
import { EMPTY_BIM_DOCUMENT, useBimStore } from '../store/useBimStore';
import { useViewportStore } from '../store/useViewportStore';
import { useWorkflowStore } from '../store/useWorkflowStore';
import { useRenderStore } from '../store/useRenderStore';
import { clearWorkspaceCache } from '../lib/workspaceCache';

const LAST_ACTIVE_PROJECT_KEY = 'build4d_last_project_id_v1';

export function readUrlProjectId(): string | null {
  try {
    const id = new URLSearchParams(window.location.search).get('project')?.trim();
    return id || null;
  } catch {
    return null;
  }
}

export function syncUrlProjectId(projectId: string | null) {
  try {
    const url = new URL(window.location.href);
    if (projectId) {
      url.searchParams.set('project', projectId);
    } else {
      url.searchParams.delete('project');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore restricted history APIs
  }
}

export function readLastActiveProjectId(): string | null {
  try {
    return window.localStorage.getItem(LAST_ACTIVE_PROJECT_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function writeLastActiveProjectId(projectId: string | null) {
  try {
    if (projectId) {
      window.localStorage.setItem(LAST_ACTIVE_PROJECT_KEY, projectId);
    } else {
      window.localStorage.removeItem(LAST_ACTIVE_PROJECT_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export interface UseCloudProjectsParams {
  doc: BimDocument;
  stage: WorkflowStage;
  activeProposalId: string | null;
  validFinalizedProposalId: string | null;
  boqSettings: BoqCalculationSettings;
  setBoqSettings: React.Dispatch<React.SetStateAction<BoqCalculationSettings>>;
  boqUnitPriceOverrides: Record<string, number>;
  setBoqUnitPriceOverrides: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  clientBrief: string;
  setDesignPlanCandidates: React.Dispatch<React.SetStateAction<DesignPlanAsset[]>>;
  setCanvasDesignPlanId: React.Dispatch<React.SetStateAction<string | null>>;
  showToast: (msg: string) => void;
}

export function useCloudProjects({
  doc,
  stage,
  activeProposalId,
  validFinalizedProposalId,
  boqSettings,
  setBoqSettings,
  boqUnitPriceOverrides,
  setBoqUnitPriceOverrides,
  clientBrief,
  setDesignPlanCandidates,
  setCanvasDesignPlanId,
  showToast,
}: UseCloudProjectsParams) {
  const resetDocument = useBimStore((s) => s.resetDocument);
  const setDocNoHistory = useBimStore((s) => s.setDocNoHistory);
  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);
  const setFocusPoint = useViewportStore((s) => s.setFocusPoint);

  const setStage = useWorkflowStore((s) => s.setStage);
  const setClientBrief = useWorkflowStore((s) => s.setClientBrief);
  const setRectifiedOverlayUrl = useWorkflowStore((s) => s.setRectifiedOverlayUrl);
  const setCvResult = useWorkflowStore((s) => s.setCvResult);
  const setRectificationStats = useWorkflowStore((s) => s.setRectificationStats);
  const setParseError = useWorkflowStore((s) => s.setParseError);
  const setDesignError = useWorkflowStore((s) => s.setDesignError);

  const renderGallery = useRenderStore((s) => s.renderGallery);
  const renderStyleId = useRenderStore((s) => s.renderStyleId);
  const renderSyncStates = useRenderStore((s) => s.renderSyncStates);
  const setRenderGallery = useRenderStore((s) => s.setRenderGallery);
  const setRenderStyleId = useRenderStore((s) => s.setRenderStyleId);
  const setRenderSyncStates = useRenderStore((s) => s.setRenderSyncStates);

  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authBootChecked, setAuthBootChecked] = useState(false);
  const [cloudSessionReady, setCloudSessionReady] = useState(false);
  const [inviteRequired, setInviteRequired] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authReasonHint, setAuthReasonHint] = useState<string | null>(null);

  const [modelConfig, setModelConfig] = useState<PublicUserModelConfig | null>(null);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [modelHighlightSlot, setModelHighlightSlot] = useState<ModelSlotId | null>(null);
  const [modelReasonHint, setModelReasonHint] = useState<string | null>(null);

  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [projectsModalOpen, setProjectsModalOpen] = useState(false);
  const [loadingProjectId, setLoadingProjectId] = useState<string | null>(null);
  const [storageUsedBytes, setStorageUsedBytes] = useState(0);
  const [storageQuotaBytes, setStorageQuotaBytes] = useState(500 * 1024 * 1024);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const hydratingProjectRef = useRef(false);
  const creatingProjectPromiseRef = useRef<Promise<string | null> | null>(null);
  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = activeProjectId;
  const authUserRef = useRef<AuthUser | null>(null);
  authUserRef.current = authUser;
  const docRef = useRef<BimDocument>(doc);
  docRef.current = doc;
  const renderGalleryRef = useRef<GeneratedRenderItem[]>(renderGallery);
  renderGalleryRef.current = renderGallery;

  // Keep URL (?project=<id>) and lastActiveProjectId synced once cloud session is initialized
  useEffect(() => {
    if (!authBootChecked || !authUser || !cloudSessionReady) return;
    syncUrlProjectId(activeProjectId);
    writeLastActiveProjectId(activeProjectId);
  }, [authBootChecked, authUser, cloudSessionReady, activeProjectId]);

  const buildWorkspaceMetaPayload = useCallback(
    () => ({
      stage,
      activeProposalId,
      finalizedProposalId: validFinalizedProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      clientBrief,
      renderStyleId,
    }),
    [
      stage,
      activeProposalId,
      validFinalizedProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      clientBrief,
      renderStyleId,
    ]
  );

  const loadProjectDetail = useCallback(
    async (projectId: string) => {
      setLoadingProjectId(projectId);
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
          cache: 'no-store',
        });
        const data = (await res.json()) as {
          project?: ProjectSummary & {
            doc: BimDocument;
            workspaceMeta?: Record<string, unknown>;
          };
          renders?: GeneratedRenderItem[];
          designPlans?: DesignPlanAsset[];
          error?: string;
        };
        if (!res.ok || !data.project) {
          throw new Error(data.error || '加载云端项目失败');
        }

        hydratingProjectRef.current = true;
        clearWorkspaceCache();
        const loadedDoc = data.project.doc;
        const meta = (data.project.workspaceMeta || {}) as {
          stage?: WorkflowStage;
          activeProposalId?: string | null;
          finalizedProposalId?: string | null;
          boqSettings?: Partial<BoqCalculationSettings>;
          boqUnitPriceOverrides?: Record<string, number>;
          clientBrief?: string;
          renderStyleId?: RenderStyleId;
        };

        const originalsMap: Record<string, DesignProposal> = {};
        for (const p of loadedDoc.design_proposals || []) {
          originalsMap[p.proposal_id] = JSON.parse(JSON.stringify(p));
        }

        const loadedRenders = data.renders || [];
        const syncMap: Record<string, RenderSlotSyncState> = {};
        for (const r of loadedRenders) {
          syncMap[r.slotId] = { status: 'saved' };
        }

        resetDocument(loadedDoc, {
          originalsMap,
          activeProposalId:
            meta.activeProposalId ?? loadedDoc.design_proposals?.[0]?.proposal_id ?? null,
          finalizedProposalId: meta.finalizedProposalId ?? null,
        });
        setActiveProjectId(data.project.id);
        if (meta.boqSettings) {
          setBoqSettings((prev) => ({ ...prev, ...meta.boqSettings }));
        }
        if (meta.boqUnitPriceOverrides) {
          setBoqUnitPriceOverrides(meta.boqUnitPriceOverrides);
        }
        if (typeof meta.clientBrief === 'string' && meta.clientBrief.trim()) {
          setClientBrief(meta.clientBrief);
        }
        if (meta.renderStyleId) {
          setRenderStyleId(meta.renderStyleId);
        }
        setRenderGallery(loadedRenders);
        setRenderSyncStates(syncMap);
        setDesignPlanCandidates(Array.isArray(data.designPlans) ? data.designPlans : []);
        setCanvasDesignPlanId(null);
        setSelectedEntity(null);
        setFocusPoint(null);
        setParseError(null);
        setDesignError(null);
        setStage(meta.stage || (loadedDoc.design_proposals?.length > 0 ? 'design' : 'base'));
        setCloudSyncStatus('saved');
        setTimeout(() => {
          hydratingProjectRef.current = false;
        }, 120);
      } catch (err) {
        hydratingProjectRef.current = false;
        showToast(err instanceof Error ? err.message : '加载云端项目失败');
      } finally {
        setLoadingProjectId(null);
      }
    },
    [
      resetDocument,
      setBoqSettings,
      setBoqUnitPriceOverrides,
      setClientBrief,
      setRenderStyleId,
      setRenderGallery,
      setRenderSyncStates,
      setDesignPlanCandidates,
      setCanvasDesignPlanId,
      setSelectedEntity,
      setFocusPoint,
      setParseError,
      setDesignError,
      setStage,
      showToast,
    ]
  );

  const loadCloudSession = useCallback(
    async (_user: AuthUser, forceCloudHydration: boolean) => {
      try {
        const [modelRes, projRes] = await Promise.all([
          fetch('/api/settings/models', { cache: 'no-store' }),
          fetch('/api/projects', { cache: 'no-store' }),
        ]);

        if (modelRes.ok) {
          const modelData = (await modelRes.json()) as PublicUserModelConfig;
          setModelConfig(modelData);
        }
        if (projRes.ok) {
          const projData = (await projRes.json()) as {
            projects?: ProjectSummary[];
            storageUsedBytes?: number;
            storageQuotaBytes?: number;
          };
          const list = projData.projects || [];
          setProjects(list);
          if (typeof projData.storageUsedBytes === 'number') {
            setStorageUsedBytes(projData.storageUsedBytes);
          }
          if (typeof projData.storageQuotaBytes === 'number') {
            setStorageQuotaBytes(projData.storageQuotaBytes);
          }

          if (list.length > 0 && !activeProjectIdRef.current) {
            const urlProjectId = readUrlProjectId();
            const lastProjectId = readLastActiveProjectId();
            const preferred =
              (urlProjectId && list.find((p) => p.id === urlProjectId)?.id) ||
              (lastProjectId && list.find((p) => p.id === lastProjectId)?.id) ||
              (forceCloudHydration || docRef.current.base_structure.walls.length === 0
                ? list[0].id
                : null);

            if (preferred) {
              await loadProjectDetail(preferred);
            }
          }
        }
      } catch {
        // Ignore transient startup network failures
      } finally {
        setCloudSessionReady(true);
      }
    },
    [loadProjectDetail]
  );

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((res) => res.json())
      .then(
        (data: {
          user?: AuthUser | null;
          inviteRequired?: boolean;
          storageUsedBytes?: number;
          storageQuotaBytes?: number;
        }) => {
          if (cancelled) return;
          setInviteRequired(Boolean(data.inviteRequired));
          if (typeof data.storageUsedBytes === 'number') {
            setStorageUsedBytes(data.storageUsedBytes);
          }
          if (typeof data.storageQuotaBytes === 'number') {
            setStorageQuotaBytes(data.storageQuotaBytes);
          }
          if (data.user) {
            setAuthUser(data.user);
            void loadCloudSession(data.user, true);
          } else {
            setCloudSessionReady(true);
          }
        }
      )
      .catch(() => {
        if (!cancelled) {
          setCloudSessionReady(true);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthBootChecked(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [loadCloudSession]);

  const createCloudProjectFromCurrent = useCallback(
    async (targetDoc: BimDocument, explicitName?: string): Promise<string | null> => {
      if (!authUserRef.current) return null;
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: explicitName || targetDoc.meta.project_name || '未命名户型工程',
          doc: targetDoc,
          workspaceMeta: buildWorkspaceMetaPayload(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: ProjectSummary & { doc: BimDocument };
        error?: string;
      };
      if (!res.ok || !data.project) {
        throw new Error(data.error || '创建云端项目失败');
      }
      const summary: ProjectSummary = {
        id: data.project.id,
        name: data.project.name,
        usableAreaM2: data.project.usableAreaM2,
        wallCount: data.project.wallCount,
        proposalCount: data.project.proposalCount,
        renderCount: data.project.renderCount,
        createdAt: data.project.createdAt,
        updatedAt: data.project.updatedAt,
      };
      clearWorkspaceCache();
      activeProjectIdRef.current = summary.id;
      setProjects((prev) => [summary, ...prev.filter((p) => p.id !== summary.id)]);
      setActiveProjectId(summary.id);
      setCloudSyncStatus('saved');
      return summary.id;
    },
    [buildWorkspaceMetaPayload]
  );

  const ensureActiveProjectId = useCallback(
    async (targetDoc?: BimDocument): Promise<string | null> => {
      if (activeProjectIdRef.current) return activeProjectIdRef.current;
      if (!authUserRef.current) return null;
      if (creatingProjectPromiseRef.current) {
        return creatingProjectPromiseRef.current;
      }
      const docToSave = targetDoc || docRef.current;
      if (docToSave.base_structure.walls.length === 0) return null;

      setCloudSyncStatus('saving');
      const pending = createCloudProjectFromCurrent(docToSave)
        .catch((err) => {
          setCloudSyncStatus('error');
          throw err;
        })
        .finally(() => {
          creatingProjectPromiseRef.current = null;
        });

      creatingProjectPromiseRef.current = pending;
      return pending;
    },
    [createCloudProjectFromCurrent]
  );

  // Stage 1 auto-provisioning: once logged in and valid walls exist, auto-create cloud project
  useEffect(() => {
    if (!authBootChecked || !cloudSessionReady || !authUser) return;
    if (activeProjectId || hydratingProjectRef.current || loadingProjectId) return;
    if (doc.base_structure.walls.length === 0) return;

    void ensureActiveProjectId(doc).catch(() => {
      // Error state already reflected in cloudSyncStatus
    });
  }, [
    authBootChecked,
    cloudSessionReady,
    authUser,
    activeProjectId,
    loadingProjectId,
    doc,
    ensureActiveProjectId,
  ]);

  const flushCloudSave = useCallback(async () => {
    if (!authUserRef.current) {
      setAuthReasonHint('请先登录后同步到云端工程库');
      setAuthModalOpen(true);
      return;
    }
    if (docRef.current.base_structure.walls.length === 0) {
      showToast('当前画布暂无户型结构可保存');
      return;
    }
    setCloudSyncStatus('saving');
    try {
      const pid = await ensureActiveProjectId(docRef.current);
      if (!pid) return;
      const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: docRef.current.meta.project_name,
          doc: docRef.current,
          workspaceMeta: buildWorkspaceMetaPayload(),
        }),
      });
      if (!res.ok) {
        setCloudSyncStatus('error');
        showToast('云端保存失败，请稍后重试');
        return;
      }
      const data = (await res.json()) as { project?: ProjectSummary };
      if (data.project) {
        setProjects((prev) => {
          const others = prev.filter((p) => p.id !== data.project!.id);
          return [data.project!, ...others];
        });
      }
      setCloudSyncStatus('saved');
      showToast('项目已立即同步至云端');
    } catch (err) {
      setCloudSyncStatus('error');
      showToast(err instanceof Error ? err.message : '云端保存失败');
    }
  }, [ensureActiveProjectId, buildWorkspaceMetaPayload, showToast]);

  // Debounced auto-save active cloud project (1500ms)
  useEffect(() => {
    if (!authUser || !activeProjectId) return;
    if (hydratingProjectRef.current) return;
    if (doc.base_structure.walls.length === 0) return;

    setCloudSyncStatus('saving');
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/projects/${encodeURIComponent(activeProjectId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: doc.meta.project_name,
            doc,
            workspaceMeta: buildWorkspaceMetaPayload(),
          }),
        });
        if (!res.ok) {
          setCloudSyncStatus('error');
          return;
        }
        const data = (await res.json()) as { project?: ProjectSummary };
        if (data.project) {
          setProjects((prev) => {
            const others = prev.filter((p) => p.id !== data.project!.id);
            return [data.project!, ...others];
          });
        }
        setCloudSyncStatus('saved');
      } catch {
        setCloudSyncStatus('error');
      }
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [authUser, activeProjectId, doc, buildWorkspaceMetaPayload]);

  const hasPendingCloudWrites = useMemo(() => {
    if (cloudSyncStatus === 'saving') return true;
    return Object.values(renderSyncStates).some(
      (s) => s?.status === 'saving' || s?.status === 'error'
    );
  }, [cloudSyncStatus, renderSyncStates]);

  useEffect(() => {
    if (!hasPendingCloudWrites) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasPendingCloudWrites]);

  const uploadRenderToCloud = useCallback(
    async (item: GeneratedRenderItem) => {
      if (!authUserRef.current) return;
      setRenderSyncStates((prev) => ({
        ...prev,
        [item.slotId]: { status: 'saving' },
      }));
      try {
        const targetProjectId = await ensureActiveProjectId(docRef.current);
        if (!targetProjectId) {
          throw new Error('未能创建或绑定云端项目');
        }

        const res = await fetch(`/api/projects/${encodeURIComponent(targetProjectId)}/renders`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item),
        });
        const data = (await res.json().catch(() => ({}))) as {
          render?: GeneratedRenderItem;
          storageUsedBytes?: number;
          storageQuotaBytes?: number;
          error?: string;
        };
        if (!res.ok || !data.render) {
          throw new Error(data.error || '效果图云端落盘失败');
        }
        const persistedRender = data.render;
        setRenderGallery((prev) => [
          persistedRender,
          ...prev.filter((r) => r.slotId !== persistedRender.slotId),
        ]);
        setRenderSyncStates((prev) => ({
          ...prev,
          [persistedRender.slotId]: { status: 'saved' },
        }));
        if (typeof data.storageUsedBytes === 'number') {
          setStorageUsedBytes(data.storageUsedBytes);
        }
        if (typeof data.storageQuotaBytes === 'number') {
          setStorageQuotaBytes(data.storageQuotaBytes);
        }
        setProjects((prev) =>
          prev.map((p) => {
            if (p.id !== targetProjectId) return p;
            const slotCount = new Set([
              ...renderGalleryRef.current.map((r) => r.slotId),
              persistedRender.slotId,
            ]).size;
            return { ...p, renderCount: slotCount, updatedAt: Date.now() };
          })
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '效果图云端保存失败';
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'error', error: msg },
        }));
        showToast(`${msg}（可点击卡片上的“重试归档”或先导出 PNG）`);
      }
    },
    [ensureActiveProjectId, setRenderGallery, setRenderSyncStates, showToast]
  );

  const handleAddRender = useCallback(
    (
      item: GeneratedRenderItem,
      options?: {
        alreadyPersisted?: boolean;
        persistError?: string;
        storageUsedBytes?: number;
        storageQuotaBytes?: number;
      }
    ) => {
      setRenderGallery((prev) => [item, ...prev.filter((r) => r.slotId !== item.slotId)]);

      if (options?.alreadyPersisted) {
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'saved' },
        }));
        if (typeof options.storageUsedBytes === 'number') {
          setStorageUsedBytes(options.storageUsedBytes);
        }
        if (typeof options.storageQuotaBytes === 'number') {
          setStorageQuotaBytes(options.storageQuotaBytes);
        }
        const targetProjectId = activeProjectIdRef.current;
        if (targetProjectId) {
          setProjects((prev) =>
            prev.map((p) => {
              if (p.id !== targetProjectId) return p;
              const slotCount = new Set([
                ...renderGalleryRef.current.map((r) => r.slotId),
                item.slotId,
              ]).size;
              return { ...p, renderCount: slotCount, updatedAt: Date.now() };
            })
          );
        }
        return;
      }

      if (options?.persistError) {
        setRenderSyncStates((prev) => ({
          ...prev,
          [item.slotId]: { status: 'error', error: options.persistError },
        }));
        showToast(`${options.persistError}（可点击卡片上的“重试归档”或先导出 PNG）`);
        return;
      }

      if (!authUserRef.current) return;
      void uploadRenderToCloud(item);
    },
    [setRenderGallery, setRenderSyncStates, showToast, uploadRenderToCloud]
  );

  const handleRetryRenderSync = useCallback(
    (slotId: string) => {
      const target = renderGalleryRef.current.find((r) => r.slotId === slotId);
      if (!target) return;
      void uploadRenderToCloud(target);
    },
    [uploadRenderToCloud]
  );

  const handleDeleteRender = useCallback(
    (id: string) => {
      const target = renderGalleryRef.current.find((item) => item.id === id);
      const nextGallery = renderGalleryRef.current.filter((item) => item.id !== id);
      setRenderGallery(nextGallery);
      if (target) {
        setRenderSyncStates((prev) => {
          const next = { ...prev };
          delete next[target.slotId];
          return next;
        });
      }
      const pid = activeProjectIdRef.current;
      if (!authUserRef.current || !pid) return;
      setProjects((prev) =>
        prev.map((p) => (p.id === pid ? { ...p, renderCount: nextGallery.length } : p))
      );
      void fetch(`/api/projects/${encodeURIComponent(pid)}/renders/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
        .then((res) => res.json())
        .then((data: { storageUsedBytes?: number }) => {
          if (typeof data.storageUsedBytes === 'number') {
            setStorageUsedBytes(data.storageUsedBytes);
          }
        })
        .catch(() => {
          // Ignore silent delete error
        });
    },
    [setRenderGallery, setRenderSyncStates]
  );

  const handleAuthSuccess = useCallback(
    (payload: AuthSuccessPayload) => {
      setAuthUser(payload.user);
      setInviteRequired(payload.inviteRequired);
      setStorageUsedBytes(payload.storageUsedBytes);
      setStorageQuotaBytes(payload.storageQuotaBytes);
      setAuthModalOpen(false);
      setAuthReasonHint(null);
      setCloudSessionReady(false);
      showToast(`欢迎回来，${payload.user.name}`);
      void loadCloudSession(payload.user, docRef.current.base_structure.walls.length === 0);
    },
    [loadCloudSession, showToast]
  );

  const handleLogout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout network error
    }
    setAuthUser(null);
    setModelConfig(null);
    setProjects([]);
    setActiveProjectId(null);
    setRenderSyncStates({});
    syncUrlProjectId(null);
    writeLastActiveProjectId(null);
    setCloudSyncStatus('idle');
    setStorageUsedBytes(0);
    setProjectsModalOpen(false);
    setModelModalOpen(false);
    showToast('已退出登录');
  }, [setRenderSyncStates, showToast]);

  const handleCreateBlankProject = useCallback(() => {
    clearWorkspaceCache();
    activeProjectIdRef.current = null;
    setActiveProjectId(null);
    syncUrlProjectId(null);
    writeLastActiveProjectId(null);
    setCloudSyncStatus('idle');
    resetDocument(EMPTY_BIM_DOCUMENT, {
      originalsMap: {},
      activeProposalId: null,
      finalizedProposalId: null,
    });
    setRectifiedOverlayUrl(null);
    setRenderGallery([]);
    setRenderSyncStates({});
    setDesignPlanCandidates([]);
    setCanvasDesignPlanId(null);
    setSelectedEntity(null);
    setFocusPoint(null);
    setCvResult(null);
    setRectificationStats(null);
    setParseError(null);
    setDesignError(null);
    setStage('base');
    showToast('已新建空白工程画布');
  }, [
    resetDocument,
    setRectifiedOverlayUrl,
    setRenderGallery,
    setRenderSyncStates,
    setDesignPlanCandidates,
    setCanvasDesignPlanId,
    setSelectedEntity,
    setFocusPoint,
    setCvResult,
    setRectificationStats,
    setParseError,
    setDesignError,
    setStage,
    showToast,
  ]);

  const handleSaveCurrentAsProject = useCallback(async () => {
    if (!authUser) {
      setAuthReasonHint('请先登录后再保存项目到云端');
      setAuthModalOpen(true);
      return;
    }
    if (doc.base_structure.walls.length === 0) {
      showToast('当前画布暂无户型结构');
      return;
    }
    try {
      const baseName = doc.meta.project_name || '未命名户型工程';
      const nextName = activeProjectId ? `${baseName}（副本）` : baseName;
      await createCloudProjectFromCurrent(doc, nextName);
      showToast(`已保存云端项目：${nextName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存项目失败');
    }
  }, [authUser, doc, activeProjectId, createCloudProjectFromCurrent, showToast]);

  const handleRenameProject = useCallback(
    async (projectId: string, nextName: string) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: nextName }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        project?: ProjectSummary;
        error?: string;
      };
      if (!res.ok || !data.project) {
        showToast(data.error || '重命名失败');
        return;
      }
      setProjects((prev) => prev.map((p) => (p.id === projectId ? data.project! : p)));
      if (projectId === activeProjectId) {
        setDocNoHistory((prev) => ({
          ...prev,
          meta: { ...prev.meta, project_name: nextName },
        }));
      }
      showToast('项目名称已更新');
    },
    [activeProjectId, setDocNoHistory, showToast]
  );

  const handleDeleteProject = useCallback(
    async (projectId: string) => {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as {
        storageUsedBytes?: number;
        error?: string;
      };
      if (!res.ok) {
        showToast(data.error || '删除项目失败');
        return;
      }
      setProjects((prev) => prev.filter((p) => p.id !== projectId));
      if (typeof data.storageUsedBytes === 'number') {
        setStorageUsedBytes(data.storageUsedBytes);
      }
      if (projectId === activeProjectId) {
        handleCreateBlankProject();
      } else {
        showToast('已删除云端项目并释放图片配额');
      }
    },
    [activeProjectId, handleCreateBlankProject, showToast]
  );

  return {
    authUser,
    authUserRef,
    authBootChecked,
    cloudSessionReady,
    inviteRequired,
    authModalOpen,
    setAuthModalOpen,
    authReasonHint,
    setAuthReasonHint,
    modelConfig,
    setModelConfig,
    modelModalOpen,
    setModelModalOpen,
    modelHighlightSlot,
    setModelHighlightSlot,
    modelReasonHint,
    setModelReasonHint,
    projects,
    activeProjectId,
    activeProjectIdRef,
    projectsModalOpen,
    setProjectsModalOpen,
    loadingProjectId,
    storageUsedBytes,
    setStorageUsedBytes,
    storageQuotaBytes,
    setStorageQuotaBytes,
    cloudSyncStatus,
    docRef,
    loadProjectDetail,
    createCloudProjectFromCurrent,
    ensureActiveProjectId,
    flushCloudSave,
    handleAddRender,
    handleRetryRenderSync,
    handleDeleteRender,
    handleAuthSuccess,
    handleLogout,
    handleCreateBlankProject,
    handleSaveCurrentAsProject,
    handleRenameProject,
    handleDeleteProject,
  };
}
