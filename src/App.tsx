import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BimDocument,
  CadLayerId,
  DesignProposal,
  DrawingSheetMode,
  SelectedEntity,
  WorkflowStage,
} from './shared/bimSchema';
import { evaluateProposalCompliance } from './lib/ergonomicSolver';
import {
  enrichProposalWithConstructionPlans,
  isConstructionPlanStale,
} from './lib/constructionSync';
import {
  DEFAULT_BOQ_SETTINGS,
  type BoqCalculationSettings,
  calculateBimBoq,
} from './lib/boqCalculator';
import type { GeneratedRenderItem } from './lib/renderPromptBuilder';
import { CadCanvas } from './components/CadCanvas';
import { LeftSidebar } from './components/LeftSidebar';
import { RightInspector } from './components/RightInspector';
import { CodeExportModal } from './components/CodeExportModal';
import { AuthModal } from './components/AuthModal';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { ProjectsModal } from './components/ProjectsModal';
import { BoqWorkspace } from './components/BoqWorkspace';
import { ExportPreflightDialog } from './components/ExportPreflightDialog';
import { TopHeaderBar } from './components/workspace/TopHeaderBar';
import { useBimStore } from './store/useBimStore';
import { useUnifiedAudit } from './store/useAuditStore';
import { type WorkspaceViewMode, useViewportStore } from './store/useViewportStore';
import { useWorkflowStore } from './store/useWorkflowStore';
import { useRenderStore } from './store/useRenderStore';
import { useCloudProjects } from './hooks/useCloudProjects';
import { runAsyncJob, useAiPipeline } from './hooks/useAiPipeline';
import { useBimMutations } from './hooks/useBimMutations';
import { useExportPipeline } from './hooks/useExportPipeline';
import { loadWorkspaceCache, saveWorkspaceCache } from './lib/workspaceCache';

const Model3dWorkspace = lazy(() => import('./components/Model3dWorkspace'));
const RenderWorkspace = lazy(() => import('./components/RenderWorkspace'));
const Bim3dViewport = lazy(() => import('./components/Bim3dViewport'));
const WallElevationEditor = lazy(() => import('./components/elevation/WallElevationEditor'));

// 3D (model3d) is unlocked for both base and design stages;
// BOQ and Render require an active design proposal.
const requiresProposal = (s: WorkflowStage): boolean => s === 'boq' || s === 'render';

export default function App() {
  const initialCacheRef = useRef<ReturnType<typeof loadWorkspaceCache> | undefined>(undefined);
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = loadWorkspaceCache();
  }
  const initialCache = initialCacheRef.current;

  // Hydrate Zustand stores once from optional dev localStorage cache
  const storeHydratedRef = useRef(false);
  if (!storeHydratedRef.current) {
    storeHydratedRef.current = true;
    if (initialCache?.doc) {
      const cached = initialCache.stage as string | undefined;
      const hasCachedProposal = Boolean(initialCache.doc.design_proposals?.length);
      const resolvedStage: WorkflowStage =
        cached === 'base' || cached === 'design' || cached === 'model3d'
          ? cached
          : cached === 'boq' || cached === 'render'
            ? hasCachedProposal
              ? cached
              : 'design'
            : cached === 'export'
              ? 'design'
              : 'base';
      const fallbackProposalId =
        initialCache.activeProposalId ??
        initialCache.finalizedProposalId ??
        initialCache.doc.design_proposals?.[0]?.proposal_id ??
        null;
      useBimStore.getState().resetDocument(initialCache.doc, {
        activeProposalId: fallbackProposalId,
      });
      useWorkflowStore.setState({
        stage: resolvedStage,
        leftDrawerTab: resolvedStage === 'design' ? 'ai' : 'import',
      });
    }
  }

  // Domain Store 1: BIM SSOT & Undo/Redo History
  const doc = useBimStore((s) => s.doc);
  const canUndo = useBimStore((s) => s.past.length > 0);
  const canRedo = useBimStore((s) => s.future.length > 0);
  const aiOriginalProposals = useBimStore((s) => s.aiOriginalProposals);
  const activeProposalId = useBimStore((s) => s.activeProposalId);
  const resetDocument = useBimStore((s) => s.resetDocument);
  const handleBeginDragHistory = useBimStore((s) => s.beginDragHistory);
  const setDocNoHistory = useBimStore((s) => s.setDocNoHistory);
  const setActiveProposalId = useBimStore((s) => s.setActiveProposalId);
  const setAiOriginalProposals = useBimStore((s) => s.setAiOriginalProposals);

  // Domain Store 2: Viewport & Drafting Tools
  const visibleLayers = useViewportStore((s) => s.visibleLayers);
  const selectedEntity = useViewportStore((s) => s.selectedEntity);
  const activeTool = useViewportStore((s) => s.activeTool);
  const focusPoint = useViewportStore((s) => s.focusPoint);
  const designSheet = useViewportStore((s) => s.designSheet);
  const showQuadPreview = useViewportStore((s) => s.showQuadPreview);
  const showRenovationOverlay = useViewportStore((s) => s.showRenovationOverlay);
  const showMepOverlay = useViewportStore((s) => s.showMepOverlay);
  const linkFurnitureMove = useViewportStore((s) => s.linkFurnitureMove);
  const pendingFurnitureBlock = useViewportStore((s) => s.pendingFurnitureBlock);
  const pendingFurnitureRotation = useViewportStore((s) => s.pendingFurnitureRotation);
  const pendingMepKind = useViewportStore((s) => s.pendingMepKind);
  const pendingHvacKind = useViewportStore((s) => s.pendingHvacKind);
  const pendingLuminaireKind = useViewportStore((s) => s.pendingLuminaireKind);
  const pendingOpeningType = useViewportStore((s) => s.pendingOpeningType);
  const newDoorType = useViewportStore((s) => s.newDoorType);
  const viewMode = useViewportStore((s) => s.viewMode);
  const splitRatio = useViewportStore((s) => s.splitRatio);
  const isDragging2D = useViewportStore((s) => s.isDragging2D);
  const activeElevationWallId = useViewportStore((s) => s.activeElevationWallId);
  const activeElevationFace = useViewportStore((s) => s.activeElevationFace);
  const toggleLayer = useViewportStore((s) => s.toggleLayer);
  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const setFocusPoint = useViewportStore((s) => s.setFocusPoint);
  const setShowQuadPreview = useViewportStore((s) => s.setShowQuadPreview);
  const setShowRenovationOverlay = useViewportStore((s) => s.setShowRenovationOverlay);
  const setShowMepOverlay = useViewportStore((s) => s.setShowMepOverlay);
  const setLinkFurnitureMove = useViewportStore((s) => s.setLinkFurnitureMove);
  const setPendingFurnitureBlock = useViewportStore((s) => s.setPendingFurnitureBlock);
  const setPendingFurnitureRotation = useViewportStore((s) => s.setPendingFurnitureRotation);
  const setPendingMepKind = useViewportStore((s) => s.setPendingMepKind);
  const setPendingHvacKind = useViewportStore((s) => s.setPendingHvacKind);
  const setPendingLuminaireKind = useViewportStore((s) => s.setPendingLuminaireKind);
  const setPendingOpeningType = useViewportStore((s) => s.setPendingOpeningType);
  const setNewDoorType = useViewportStore((s) => s.setNewDoorType);
  const setViewMode = useViewportStore((s) => s.setViewMode);
  const setSplitRatio = useViewportStore((s) => s.setSplitRatio);
  const setActiveElevationWall = useViewportStore((s) => s.setActiveElevationWall);

  // Domain Store 3: Workflow & AI Pipeline UI State
  const stage = useWorkflowStore((s) => s.stage);
  const leftPanelOpen = useWorkflowStore((s) => s.leftPanelOpen);
  const rightPanelOpen = useWorkflowStore((s) => s.rightPanelOpen);
  const leftDrawerTab = useWorkflowStore((s) => s.leftDrawerTab);
  const appTheme = useWorkflowStore((s) => s.appTheme);
  const toastMessage = useWorkflowStore((s) => s.toastMessage);
  const cvResult = useWorkflowStore((s) => s.cvResult);
  const rectifiedOverlayUrl = useWorkflowStore((s) => s.rectifiedOverlayUrl);
  const semanticOverlayUrl = useWorkflowStore((s) => s.semanticOverlayUrl);
  const isParsing = useWorkflowStore((s) => s.isParsing);
  const parseProgress = useWorkflowStore((s) => s.parseProgress);
  const parseStages = useWorkflowStore((s) => s.parseStages);
  const parseMeta = useWorkflowStore((s) => s.parseMeta);
  const parseError = useWorkflowStore((s) => s.parseError);
  const parseErrorDetail = useWorkflowStore((s) => s.parseErrorDetail);
  const rectificationStats = useWorkflowStore((s) => s.rectificationStats);
  const clientBrief = useWorkflowStore((s) => s.clientBrief);
  const isGeneratingProposals = useWorkflowStore((s) => s.isGeneratingProposals);
  const designProgress = useWorkflowStore((s) => s.designProgress);
  const designError = useWorkflowStore((s) => s.designError);
  const setStage = useWorkflowStore((s) => s.setStage);
  const setLeftPanelOpen = useWorkflowStore((s) => s.setLeftPanelOpen);
  const setRightPanelOpen = useWorkflowStore((s) => s.setRightPanelOpen);
  const setLeftDrawerTab = useWorkflowStore((s) => s.setLeftDrawerTab);
  const setAppTheme = useWorkflowStore((s) => s.setAppTheme);
  const setToastMessage = useWorkflowStore((s) => s.setToastMessage);
  const setCvResult = useWorkflowStore((s) => s.setCvResult);
  const setRectifiedOverlayUrl = useWorkflowStore((s) => s.setRectifiedOverlayUrl);
  const setSemanticOverlayUrl = useWorkflowStore((s) => s.setSemanticOverlayUrl);
  const setParseError = useWorkflowStore((s) => s.setParseError);
  const setParseErrorDetail = useWorkflowStore((s) => s.setParseErrorDetail);
  const setRectificationStats = useWorkflowStore((s) => s.setRectificationStats);
  const setClientBrief = useWorkflowStore((s) => s.setClientBrief);
  const setDesignError = useWorkflowStore((s) => s.setDesignError);

  // Domain Store 4: Stage 5 Render Gallery & Style State
  const renderGallery = useRenderStore((s) => s.renderGallery);
  const renderStyleId = useRenderStore((s) => s.renderStyleId);
  const renderSyncStates = useRenderStore((s) => s.renderSyncStates);
  const setRenderGallery = useRenderStore((s) => s.setRenderGallery);
  const setRenderStyleId = useRenderStore((s) => s.setRenderStyleId);

  // Split-screen container ref for smooth divider dragging
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const [isResizingSplit, setIsResizingSplit] = useState(false);

  // Stage 3: BOQ Calculation & Pricing state
  const [boqSettings, setBoqSettings] = useState<BoqCalculationSettings>(() => ({
    ...DEFAULT_BOQ_SETTINGS,
    ...(initialCache?.boqSettings || {}),
    slabHeightMm:
      initialCache?.doc?.meta?.slab_height_mm ||
      initialCache?.boqSettings?.slabHeightMm ||
      DEFAULT_BOQ_SETTINGS.slabHeightMm,
    floorBuildupMm:
      initialCache?.doc?.meta?.floor_buildup_mm ??
      initialCache?.boqSettings?.floorBuildupMm ??
      DEFAULT_BOQ_SETTINGS.floorBuildupMm,
  }));
  const [boqUnitPriceOverrides, setBoqUnitPriceOverrides] = useState<Record<string, number>>(
    () => initialCache?.boqUnitPriceOverrides || {}
  );

  useEffect(() => {
    window.document.documentElement.dataset.theme = appTheme;
    try {
      window.localStorage.setItem('build4d_theme_v1', appTheme);
    } catch {
      // Ignore storage errors
    }
  }, [appTheme]);

  useEffect(() => {
    if (stage === 'base' && (leftDrawerTab === 'ai' || leftDrawerTab === 'audit')) {
      setLeftDrawerTab('import');
    } else if (stage === 'design' && leftDrawerTab === 'import') {
      setLeftDrawerTab('ai');
    }
  }, [stage, leftDrawerTab, setLeftDrawerTab]);

  const showToast = useCallback(
    (msg: string) => {
      setToastMessage(msg);
      setTimeout(() => {
        setToastMessage((prev) => (prev === msg ? null : prev));
      }, 3000);
    },
    [setToastMessage]
  );

  const activeProposal = useMemo(
    () =>
      doc.design_proposals.find((p) => p.proposal_id === activeProposalId) ||
      doc.design_proposals[0] ||
      null,
    [doc.design_proposals, activeProposalId]
  );

  // Proposal fed into 3D views
  const effective3dProposal = useMemo(
    () => (stage === 'base' ? null : activeProposal ?? null),
    [stage, activeProposal]
  );

  // Render gallery scoped to the current proposal (preserves history proposals' renders)
  const activeProposalRenderGallery = useMemo(() => {
    if (!activeProposal) return [];
    return renderGallery.filter(
      (r) => !r.proposalId || r.proposalId === activeProposal.proposal_id
    );
  }, [renderGallery, activeProposal]);

  // Guard BOQ & Render stages when no proposal exists (3D is unlocked)
  useEffect(() => {
    if (requiresProposal(stage) && !activeProposal) {
      setStage(doc.base_structure.walls.length > 0 ? 'design' : 'base');
    }
  }, [stage, activeProposal, doc.base_structure.walls.length, setStage]);

  // Domain Hook 1: Cloud Auth & Projects
  const cloud = useCloudProjects({
    doc,
    stage,
    activeProposalId,
    boqSettings,
    setBoqSettings,
    boqUnitPriceOverrides,
    setBoqUnitPriceOverrides,
    clientBrief,
    showToast,
  });

  // Cloud-first SSOT: only persist localStorage draft when NOT logged in
  useEffect(() => {
    if (!cloud.authBootChecked || cloud.authUser) return;
    if (doc.base_structure.walls.length === 0) return;
    saveWorkspaceCache({
      doc,
      stage,
      activeProposalId,
      boqSettings,
      boqUnitPriceOverrides,
      savedAt: Date.now(),
    });
  }, [
    cloud.authBootChecked,
    cloud.authUser,
    doc,
    stage,
    activeProposalId,
    boqSettings,
    boqUnitPriceOverrides,
  ]);

  // Domain Hook 2: AI Pipeline (CV Parse & Proposal Generation)
  const ai = useAiPipeline({
    doc,
    authUserRef: cloud.authUserRef,
    createCloudProjectFromCurrent: cloud.createCloudProjectFromCurrent,
    setAuthReasonHint: cloud.setAuthReasonHint,
    setAuthModalOpen: cloud.setAuthModalOpen,
    setModelHighlightSlot: cloud.setModelHighlightSlot,
    setModelReasonHint: cloud.setModelReasonHint,
    setModelModalOpen: cloud.setModelModalOpen,
    showToast,
  });

  // Domain Hook 3: BIM Mutations, Audit Actions, Clipboard & Shortcuts
  const mutations = useBimMutations({
    doc,
    activeProposal,
    showToast,
  });

  // Unified Audit & BOQ derived computations
  const unifiedAudit = useUnifiedAudit(activeProposal, {
    wardrobeHeightMm: boqSettings.wardrobeHeightMm,
  });

  const complianceReport = useMemo(() => {
    if (!activeProposal) return null;
    return evaluateProposalCompliance(doc.base_structure, activeProposal, doc.meta, unifiedAudit);
  }, [doc.base_structure, doc.meta, activeProposal, unifiedAudit]);

  const isConstructionStale = useMemo(
    () => isConstructionPlanStale(doc.meta, doc.base_structure, activeProposal),
    [doc.meta, doc.base_structure, activeProposal]
  );

  const crossClashes = unifiedAudit.crossClashes;
  const clashCountBySheet = unifiedAudit.clashCountBySheet;

  const effectiveBoqSettings = useMemo<BoqCalculationSettings>(
    () => ({
      ...boqSettings,
      slabHeightMm: doc.meta.slab_height_mm || boqSettings.slabHeightMm,
      floorBuildupMm: doc.meta.floor_buildup_mm ?? boqSettings.floorBuildupMm,
    }),
    [boqSettings, doc.meta.slab_height_mm, doc.meta.floor_buildup_mm]
  );

  const boqReport = useMemo(
    () => calculateBimBoq(doc, activeProposal, effectiveBoqSettings, boqUnitPriceOverrides),
    [doc, activeProposal, effectiveBoqSettings, boqUnitPriceOverrides]
  );

  // Domain Hook 4: Export Pipeline (DXF / PDF / JSON / BOQ / 3D / Render)
  const exporter = useExportPipeline({
    doc,
    activeProposal,
    finalizedProposal: activeProposal,
    boqReport,
    unifiedAudit,
    showToast,
  });

  const canResetProposal = useMemo(() => {
    if (!activeProposal) return false;
    const orig = aiOriginalProposals[activeProposal.proposal_id];
    if (!orig) return false;
    return JSON.stringify(activeProposal) !== JSON.stringify(orig);
  }, [activeProposal, aiOriginalProposals]);

  // Enrich active proposal when entering BOQ / 3D / Render if missing deep plans
  useEffect(() => {
    const targetProp = stage === 'model3d' ? effective3dProposal : activeProposal;
    if (
      (stage !== 'boq' && stage !== 'model3d' && stage !== 'render') ||
      doc.base_structure.walls.length === 0 ||
      !targetProp ||
      (targetProp.paving_plan && targetProp.ceiling_plan)
    ) {
      return;
    }
    setDocNoHistory((prev) => ({
      ...prev,
      design_proposals: prev.design_proposals.map((p) =>
        p.proposal_id !== targetProp.proposal_id || (p.paving_plan && p.ceiling_plan)
          ? p
          : enrichProposalWithConstructionPlans(prev.meta, prev.base_structure, p, {
              preserveManualMep: true,
              targetSheet: 'all',
            }).proposal
      ),
    }));
  }, [stage, doc.base_structure.walls.length, effective3dProposal, activeProposal, setDocNoHistory]);

  const sheetMode: DrawingSheetMode =
    stage === 'base' ? 'original' : showQuadPreview ? 'quad' : designSheet;

  const handleCanvasSelectEntity = useCallback(
    (entity: SelectedEntity) => {
      setSelectedEntity(entity);
      if (stage === 'base' || stage === 'design') {
        setRightPanelOpen(Boolean(entity));
      }
    },
    [stage, setSelectedEntity, setRightPanelOpen]
  );

  // Close right inspector when clicking outside canvas/inspector
  useEffect(() => {
    if (stage !== 'base' && stage !== 'design') {
      setRightPanelOpen(false);
    }
  }, [stage, setRightPanelOpen]);

  const handleSelectProposal = useCallback(
    (id: string) => {
      const target = doc.design_proposals.find((p) => p.proposal_id === id);
      setActiveProposalId(id);
      setActiveTool('select');
      setSelectedEntity(null);
      setFocusPoint(null);
      if (target && id !== activeProposalId) {
        showToast(`已切换加载历史方案：「${target.proposal_name}」`);
      }
    },
    [
      doc.design_proposals,
      activeProposalId,
      setActiveProposalId,
      setActiveTool,
      setSelectedEntity,
      setFocusPoint,
      showToast,
    ]
  );

  const handleDeleteHistoryProposal = useCallback(
    (proposalId: string) => {
      if (proposalId === activeProposal?.proposal_id) return;
      const target = doc.design_proposals.find((p) => p.proposal_id === proposalId);
      if (!target) return;
      setDocNoHistory((prev) => ({
        ...prev,
        design_proposals: prev.design_proposals.filter((p) => p.proposal_id !== proposalId),
      }));
      const nextOriginals = { ...useBimStore.getState().aiOriginalProposals };
      delete nextOriginals[proposalId];
      setAiOriginalProposals(nextOriginals);
      setRenderGallery((prev) => prev.filter((r) => r.proposalId !== proposalId));
      useWorkflowStore.getState().setDesignError(null);
      showToast(`已删除历史方案：「${target.proposal_name}」`);
    },
    [
      activeProposal?.proposal_id,
      doc.design_proposals,
      setDocNoHistory,
      setAiOriginalProposals,
      setRenderGallery,
      showToast,
    ]
  );

  const handleUpdateBoqSettings = useCallback(
    (patch: Partial<BoqCalculationSettings>) => {
      setBoqSettings((prev) => ({ ...prev, ...patch }));
      if (patch.slabHeightMm !== undefined || patch.floorBuildupMm !== undefined) {
        setDocNoHistory((prev) => ({
          ...prev,
          meta: {
            ...prev.meta,
            ...(patch.slabHeightMm !== undefined ? { slab_height_mm: patch.slabHeightMm } : {}),
            ...(patch.floorBuildupMm !== undefined
              ? { floor_buildup_mm: patch.floorBuildupMm }
              : {}),
          },
        }));
      }
    },
    [setDocNoHistory]
  );

  const handleUpdateBoqUnitPrice = useCallback((itemId: string, price: number | null) => {
    setBoqUnitPriceOverrides((prev) => {
      if (price === null) {
        const next = { ...prev };
        delete next[itemId];
        return next;
      }
      return { ...prev, [itemId]: price };
    });
  }, []);

  const handleResetBoqPrices = useCallback(() => {
    setBoqUnitPriceOverrides({});
    showToast('已恢复当前档位的默认参考单价');
  }, [showToast]);

  const handleStageChange = useCallback(
    (next: WorkflowStage) => {
      if (requiresProposal(next) && !activeProposal) {
        showToast('请先在「2. AI 方案」中生成方案');
        return;
      }
      setStage(next);
      if (next === 'model3d') {
        setViewMode('3d');
      } else if ((next === 'base' || next === 'design') && viewMode === '3d') {
        setViewMode('2d');
      }
      setActiveTool('select');
      setFocusPoint(null);
      if (next !== 'design') {
        setShowQuadPreview(false);
      }
      if (next === 'base' && (leftDrawerTab === 'ai' || leftDrawerTab === 'audit')) {
        setLeftDrawerTab('import');
      } else if (next === 'design' && leftDrawerTab === 'import') {
        setLeftDrawerTab('ai');
      }
    },
    [
      activeProposal,
      viewMode,
      leftDrawerTab,
      setStage,
      setViewMode,
      setActiveTool,
      setFocusPoint,
      setShowQuadPreview,
      setLeftDrawerTab,
      showToast,
    ]
  );

  const handleOpenWallElevation = useCallback(
    (wallId: string, face: 'front' | 'back' = 'front') => {
      setActiveElevationWall(wallId, face);
      setViewMode('elevation');
      if (stage === 'model3d' || stage === 'boq' || stage === 'render') {
        setStage(doc.design_proposals.length > 0 ? 'design' : 'base');
      }
      setShowQuadPreview(false);
    },
    [stage, doc.design_proposals.length, setActiveElevationWall, setViewMode, setStage, setShowQuadPreview]
  );

  const handleSelectViewMode = useCallback(
    (nextMode: WorkspaceViewMode) => {
      if (nextMode === 'elevation') {
        if (selectedEntity?.kind === 'wall') {
          setActiveElevationWall(selectedEntity.id);
        } else if (selectedEntity?.kind === 'new_wall' && activeProposal) {
          const nw = activeProposal.new_walls[selectedEntity.index];
          if (nw) setActiveElevationWall(nw.id || `nw_${selectedEntity.index + 1}`);
        }
      }
      setViewMode(nextMode);
      if (nextMode === '3d') {
        setStage('model3d');
      } else if (stage === 'model3d') {
        setStage(doc.design_proposals.length > 0 ? 'design' : 'base');
      }
      if (nextMode === 'split_2d_3d' || nextMode === 'elevation') {
        setShowQuadPreview(false);
      }
    },
    [
      stage,
      doc.design_proposals.length,
      selectedEntity,
      activeProposal,
      setActiveElevationWall,
      setViewMode,
      setStage,
      setShowQuadPreview,
    ]
  );

  const handleToggleMeasurementMode = useCallback(() => {
    const nextMode = doc.meta.measurement_mode === 'measured' ? 'estimated' : 'measured';
    mutations.handleUpdateMeta({ measurement_mode: nextMode });
    showToast(
      nextMode === 'measured'
        ? '已切换为「实测精准模式」'
        : '已切换为「估算草案模式」（建议导出正式施工图前完成实测校准）'
    );
  }, [doc.meta.measurement_mode, mutations, showToast]);

  // Split divider drag handler
  const handleStartSplitResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsResizingSplit(true);
      const onMove = (ev: PointerEvent) => {
        const box = splitContainerRef.current?.getBoundingClientRect();
        if (!box || box.width <= 0) return;
        const ratio = (ev.clientX - box.left) / box.width;
        setSplitRatio(ratio);
      };
      const onUp = () => {
        setIsResizingSplit(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [setSplitRatio]
  );

  const handleToggleLayer = useCallback((id: CadLayerId) => toggleLayer(id), [toggleLayer]);

  const isSplit2d3d = (stage === 'base' || stage === 'design') && viewMode === 'split_2d_3d';
  const isElevationView = (stage === 'base' || stage === 'design') && viewMode === 'elevation';
  const showViewModeSwitcher = stage === 'base' || stage === 'design' || stage === 'model3d';
  const activeSwitcherMode: WorkspaceViewMode =
    stage === 'model3d'
      ? '3d'
      : viewMode === 'split_2d_3d'
        ? 'split_2d_3d'
        : viewMode === 'elevation'
          ? 'elevation'
          : '2d';

  const leftSidebarCommonProps = {
    stage,
    isOpen: leftPanelOpen,
    onToggleOpen: setLeftPanelOpen,
    activeTab: leftDrawerTab,
    onSelectTab: setLeftDrawerTab,
    document: doc,
    activeProposalId: activeProposal?.proposal_id || null,
    onSelectProposal: handleSelectProposal,
    onDeleteHistoryProposal: handleDeleteHistoryProposal,
    visibleLayers,
    onToggleLayer: handleToggleLayer,
    activeTool,
    onSelectTool: setActiveTool,
    onToggleBaselineLock: mutations.handleToggleBaselineLock,
    cvResult,
    isParsing,
    parseProgress,
    parseStages,
    parseMeta,
    parseError,
    rectificationStats,
    onUploadFile: ai.handleUploadFile,
    onRunHybridParse: ai.handleRunHybridParse,
    clientBrief,
    onClientBriefChange: setClientBrief,
    isGeneratingProposals,
    designProgress,
    designError,
    onGenerateProposals: ai.handleGenerateProposals,
    complianceReport,
    onAutoSolveCollisions: mutations.handleAutoSolveCollisions,
    onFocusPoint: (pt: [number, number]) => {
      setFocusPoint(pt);
      setStage('design');
    },
    onFocusIssue: mutations.handleFocusAuditIssue,
    onExecuteQuickFix: mutations.handleExecuteAuditQuickFix,
    onVerifyMeasurement: mutations.handleVerifyAuditMeasurement,
    onToggleChecklistItem: mutations.handleToggleSiteChecklistItem,
    onWaiveIssue: mutations.handleWaiveYellowIssue,
    onUnwaiveIssue: mutations.handleUnwaiveYellowIssue,
    showRenovationOverlay,
    onToggleRenovationOverlay: setShowRenovationOverlay,
    showMepOverlay,
    onToggleMepOverlay: setShowMepOverlay,
    pendingFurnitureBlock,
    onSelectPendingFurnitureBlock: (blockName: string) => {
      setPendingFurnitureBlock(blockName);
      setPendingFurnitureRotation(0);
    },
    pendingMepKind,
    onSelectPendingMepKind: setPendingMepKind,
    designSheet,
    pendingHvacKind,
    onSelectPendingHvacKind: setPendingHvacKind,
    pendingLuminaireKind,
    onSelectPendingLuminaireKind: setPendingLuminaireKind,
    onAutoGenerateMepPoints: mutations.handleSyncConstructionPlans,
    isConstructionStale,
    linkFurnitureMove,
    onToggleLinkFurnitureMove: setLinkFurnitureMove,
    crossClashes,
    onFocusClash: mutations.handleFocusClash,
    onGoToBaselineStage: () => handleStageChange('base'),
    newDoorType,
    onNewDoorTypeChange: setNewDoorType,
    pendingOpeningType,
    onPendingOpeningTypeChange: setPendingOpeningType,
    canUndo,
    canRedo,
    canResetProposal,
    onUndo: mutations.handleUndo,
    onRedo: mutations.handleRedo,
    onResetProposal: mutations.handleResetProposal,
    boqSettings: effectiveBoqSettings,
    onUpdateBoqSettings: handleUpdateBoqSettings,
    boqCustomPriceCount: Object.keys(boqUnitPriceOverrides).length,
    onResetBoqPrices: handleResetBoqPrices,
    onGoToDesignStage: () => handleStageChange('design'),
    dxfOptions: exporter.dxfOptions,
    onDxfOptionsChange: exporter.setDxfOptions,
    showQuadPreview,
    onToggleQuadPreview: setShowQuadPreview,
    onDownloadDxf: exporter.handleDownloadDxf,
    onDownloadJson: exporter.handleDownloadJson,
    onOpenCodeModal: () => exporter.setCodeModalOpen(true),
  };

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col"
      style={{ backgroundColor: 'var(--surface-paper)', color: 'var(--ink-primary)' }}
    >
      {/* Architectural Studio 48px Adaptive Top Bar */}
      <TopHeaderBar
        stage={stage}
        hasFinalizedProposal={Boolean(activeProposal)}
        requiresFinalizedProposal={requiresProposal}
        onStageChange={handleStageChange}
        usableAreaM2={doc.meta.usable_area_m2}
        totalWallCount={doc.base_structure.walls.length}
        calibratedWallCount={doc.meta.calibrated_wall_ids?.length || 0}
        measurementMode={doc.meta.measurement_mode || 'estimated'}
        onToggleMeasurementMode={handleToggleMeasurementMode}
        showViewModeSwitcher={showViewModeSwitcher}
        activeSwitcherMode={activeSwitcherMode}
        onSelectViewMode={handleSelectViewMode}
        appTheme={appTheme}
        onToggleTheme={() => setAppTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        cloud={cloud}
        exporter={exporter}
        showToast={showToast}
      />

      {/* Canvas-First Main Workspace */}
      <div className="relative flex-1 flex min-h-0 overflow-hidden">
        {stage === 'render' ? (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-[#F3EFE7] text-xs text-[#57524A]">
                正在初始化客户装修效果图画廊...
              </div>
            }
          >
            <RenderWorkspace
              document={doc}
              finalizedProposal={activeProposal}
              wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
              gallery={activeProposalRenderGallery}
              styleId={renderStyleId}
              onStyleIdChange={setRenderStyleId}
              activeProjectName={
                cloud.projects.find((p) => p.id === cloud.activeProjectId)?.name ||
                doc.meta.project_name ||
                '未命名户型工程'
              }
              isCloudAuthenticated={Boolean(cloud.authUser)}
              renderSyncStates={renderSyncStates}
              onAddRender={cloud.handleAddRender}
              onRetryRenderSync={cloud.handleRetryRenderSync}
              onDeleteRender={cloud.handleDeleteRender}
              onOpenProjectsModal={() => cloud.setProjectsModalOpen(true)}
              onGoToDesignStage={() => handleStageChange('design')}
              onGoToModel3dStage={() => handleStageChange('model3d')}
              onRegisterExporters={exporter.handleRegisterRenderExporters}
              onNotify={showToast}
              runRenderJob={async (payload, onProgress) => {
                try {
                  let enrichedPayload = payload;
                  if (
                    cloud.authUserRef.current &&
                    payload.editMode !== 'inpaint' &&
                    payload.persistMeta
                  ) {
                    const targetProjectId = await cloud.ensureActiveProjectId(cloud.docRef.current);
                    if (targetProjectId) {
                      enrichedPayload = {
                        ...payload,
                        persistTarget: {
                          ...payload.persistMeta,
                          projectId: targetProjectId,
                        },
                      };
                    }
                  }
                  return await runAsyncJob<{
                    imageBase64: string;
                    mimeType: string;
                    modelNotes?: string;
                    savedRender?: GeneratedRenderItem;
                    persistError?: string;
                    storageUsedBytes?: number;
                    storageQuotaBytes?: number;
                  }>('/api/jobs/generate-render', enrichedPayload, onProgress);
                } catch (err) {
                  ai.handleAiError(err);
                  throw err;
                }
              }}
            />
          </Suspense>
        ) : stage === 'model3d' ? (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-[#EEF1F5] text-xs text-slate-500">
                正在初始化 3D BIM 白模引擎...
              </div>
            }
          >
            <Model3dWorkspace
              document={doc}
              finalizedProposal={effective3dProposal}
              wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
              onUpdateMeta={mutations.handleUpdateMeta}
              onUpdateOpening={mutations.handleUpdateOpening}
              onUpdateNewOpening={mutations.handleUpdateNewOpening}
              onUpdateBeam={mutations.handleUpdateBeam}
              onUpdateMepPoint={mutations.handleUpdateMepPoint}
              onGoToBaseStage={() => handleStageChange('base')}
              onGoToDesignStage={() => handleStageChange('design')}
              onGoToRenderStage={() => handleStageChange('render')}
              onRegisterExporters={exporter.handleRegisterModel3dExporters}
              onNotify={showToast}
            />
          </Suspense>
        ) : stage === 'boq' ? (
          <>
            <LeftSidebar {...leftSidebarCommonProps} />
            <BoqWorkspace
              hasFloorplan={doc.base_structure.walls.length > 0}
              hasFinalizedProposal={Boolean(activeProposal)}
              report={boqReport}
              unitPriceOverrides={boqUnitPriceOverrides}
              isConstructionStale={isConstructionStale}
              hasDeepConstructionPlans={Boolean(
                activeProposal?.paving_plan && activeProposal?.ceiling_plan
              )}
              paramsOpen={leftPanelOpen}
              onToggleParams={() => setLeftPanelOpen((v) => !v)}
              onUpdateUnitPrice={handleUpdateBoqUnitPrice}
              onSyncConstructionPlans={() => mutations.handleSyncConstructionPlans(true, 'all')}
              onDownloadCsv={exporter.handleDownloadBoqCsv}
              onGoToBaseStage={() => handleStageChange('base')}
              onGoToDesignStage={() => handleStageChange('design')}
            />
          </>
        ) : (
          <>
            {isElevationView ? (
              <Suspense
                fallback={
                  <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                    正在初始化 2D 墙面立面编辑器...
                  </div>
                }
              >
                <WallElevationEditor
                  document={doc}
                  activeProposal={activeProposal}
                  wallId={activeElevationWallId}
                  face={activeElevationFace}
                  wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
                  issues={unifiedAudit.issues}
                  selectedEntity={selectedEntity}
                  darkCanvas={appTheme === 'dark'}
                  onSelectWall={(wId, f) => setActiveElevationWall(wId, f)}
                  onSelectEntity={handleCanvasSelectEntity}
                  onUpdateMepPoint={mutations.handleUpdateMepPoint}
                  onUpdateCeilingZone={mutations.handleUpdateCeilingZone}
                  onBackTo2d={() => handleSelectViewMode('2d')}
                />
              </Suspense>
            ) : (
            <div ref={splitContainerRef} className="relative flex-1 flex min-w-0 min-h-0">
              {/* Primary 2D CAD Viewport */}
              <div
                className="relative flex min-w-0 min-h-0"
                style={{
                  flexBasis: isSplit2d3d ? `${(splitRatio * 100).toFixed(2)}%` : '100%',
                  flexGrow: isSplit2d3d ? 0 : 1,
                  flexShrink: 0,
                }}
              >
                <CadCanvas
                  document={doc}
                  activeProposal={activeProposal}
                  sheetMode={sheetMode}
                  designSheet={stage === 'design' ? designSheet : undefined}
                  onSelectDesignSheet={
                    stage === 'design' ? mutations.handleSelectDesignSheet : undefined
                  }
                  previewSheets={exporter.dxfOptions.sheets}
                  visibleLayers={visibleLayers}
                  selectedEntity={selectedEntity}
                  onSelectEntity={handleCanvasSelectEntity}
                  activeTool={activeTool}
                  isBaselineLocked={Boolean(doc.meta.baseline_locked)}
                  showRenovationOverlay={showRenovationOverlay}
                  showMepOverlay={showMepOverlay}
                  pendingFurnitureBlock={pendingFurnitureBlock}
                  pendingFurnitureRotation={pendingFurnitureRotation}
                  pendingMepKind={pendingMepKind}
                  pendingHvacKind={pendingHvacKind}
                  pendingLuminaireKind={pendingLuminaireKind}
                  pendingOpeningType={pendingOpeningType}
                  newDoorType={newDoorType}
                  onToggleWallLoadBearing={mutations.handleToggleWallLoadBearing}
                  onUpdateWallEndpoint={mutations.handleUpdateWallEndpoint}
                  onTranslateWall={mutations.handleTranslateWall}
                  onAddWall={mutations.handleAddWall}
                  onAddBaseOpening={mutations.handleAddBaseOpening}
                  onUpdateOpeningDrag={mutations.handleUpdateOpeningDrag}
                  onAddBeam={mutations.handleAddBeam}
                  onUpdateBeamEndpoint={mutations.handleUpdateBeamEndpoint}
                  onAddMepNode={mutations.handleAddMepNode}
                  onMoveMepNode={mutations.handleMoveMepNode}
                  onAddRoom={mutations.handleAddRoom}
                  onUpdateRoomPolygon={mutations.handleUpdateRoomPolygon}
                  onApplyScaleCalibration={(ratio, measuredMm, targetMm) => {
                    mutations.handleApplyScaleCalibration(ratio, measuredMm, targetMm);
                  }}
                  onSelectTool={setActiveTool}
                  onMoveFurniture={mutations.handleMoveFurniture}
                  onToggleDemolishWall={mutations.handleToggleDemolishWall}
                  onAddNewWall={mutations.handleAddNewWall}
                  onUpdateNewWallEndpoint={mutations.handleUpdateNewWallEndpoint}
                  onPlaceFurnitureAt={mutations.handlePlaceFurnitureAt}
                  onAddDoorOnWall={mutations.handleAddDoorOnWall}
                  onAddMepPointAt={mutations.handleAddMepPointAt}
                  onMoveMepPoint={mutations.handleMoveMepPoint}
                  onDuplicateSelectedMepPoint={mutations.handleDuplicateSelectedMepPoint}
                  onAddHvacVentAt={mutations.handleAddHvacVentAt}
                  onMoveHvacVent={mutations.handleMoveHvacVent}
                  onDuplicateSelectedHvacVent={mutations.handleDuplicateSelectedHvacVent}
                  onAddLuminaireAt={mutations.handleAddLuminaireAt}
                  onMoveLuminaire={mutations.handleMoveLuminaire}
                  onDuplicateSelectedLuminaire={mutations.handleDuplicateSelectedLuminaire}
                  onMoveLightingSwitch={mutations.handleMoveLightingSwitch}
                  onMovePavingStartPoint={mutations.handleMovePavingStartPoint}
                  onBeginDragHistory={handleBeginDragHistory}
                  onRotateSelectedFurniture={mutations.handleRotateSelectedFurniture}
                  onDuplicateSelectedFurniture={mutations.handleDuplicateSelectedFurniture}
                  onFlipSelectedOpening={mutations.handleFlipSelectedOpening}
                  onDeleteSelectedEntity={mutations.handleDeleteSelectedEntity}
                  canCopySelected={mutations.canCopySelected}
                  clipboardSummary={mutations.clipboardSummary}
                  onCopySelectedEntity={mutations.handleCopySelectedEntity}
                  onPasteEntity={mutations.handlePasteEntity}
                  onCloneSelectedEntity={mutations.handleCloneSelectedEntity}
                  canUndo={canUndo}
                  canRedo={canRedo}
                  onUndo={mutations.handleUndo}
                  onRedo={mutations.handleRedo}
                  overlayBitmapUrl={rectifiedOverlayUrl || cvResult?.previewDataUrl || null}
                  semanticOverlayUrl={semanticOverlayUrl}
                  workflowStage={stage}
                  isParsing={isParsing}
                  parseProgress={parseProgress}
                  parseStages={parseStages}
                  parseErrorDetail={parseErrorDetail}
                  focusPoint={focusPoint}
                  leftPanelOpen={leftPanelOpen}
                  rightPanelOpen={rightPanelOpen}
                  darkCanvas={appTheme === 'dark'}
                  onToggleLeftPanel={() => setLeftPanelOpen((v) => !v)}
                  onToggleRightPanel={() => setRightPanelOpen((v) => !v)}
                  isConstructionStale={isConstructionStale}
                  onSyncConstructionPlans={(preserve) =>
                    mutations.handleSyncConstructionPlans(preserve, 'all')
                  }
                  clashCountBySheet={clashCountBySheet}
                  onGoToBaselineStage={() => handleStageChange('base')}
                  ruleIssues={complianceReport?.issues}
                  onConfirmWallVerified={mutations.handleConfirmWallVerified}
                  onConfirmAllLoadBearing={mutations.handleConfirmAllLoadBearing}
                  onSplitWallAtMidpoint={mutations.handleSplitWallAtMidpoint}
                  onCalibrateScaleByWall={mutations.handleCalibrateScaleByWall}
                  onSolveWallLength={mutations.handleSolveWallLength}
                  onUpdateOpening={mutations.handleUpdateOpening}
                  onMaterializeGhostMep={mutations.handleMaterializeGhostMep}
                  onDismissGhostMep={mutations.handleDismissGhostMep}
                  onUpdateOpeningType={mutations.handleUpdateOpeningType}
                  onToggleBaselineLock={mutations.handleToggleBaselineLock}
                  onUploadAndParseFile={async (file) => {
                    await ai.handleUploadFile(file);
                    const latest = useWorkflowStore.getState().cvResult;
                    if (latest) {
                      void ai.handleRunHybridParse({
                        base64: latest.originalBase64Payload || latest.base64Payload,
                        mimeType: latest.originalMimeType || latest.mimeType,
                      });
                    }
                  }}
                  onRetryParse={() => void ai.handleRunHybridParse()}
                  onOpenModelSettings={(slot) => {
                    cloud.setModelHighlightSlot(slot || 'purifier');
                    cloud.setModelReasonHint('请配置支持图像编辑的模型（推荐火山方舟 Seedream 5.0 或 Gemini Image）用于 5 色语义底图翻译');
                    cloud.setModelModalOpen(true);
                  }}
                  onManualTraceWithUnderlay={(detail) => {
                    if (detail.rectifiedImageDataUrl) {
                      setRectifiedOverlayUrl(detail.rectifiedImageDataUrl);
                      const imgW = detail.imageWidthPx || 1200;
                      const imgH = detail.imageHeightPx || 900;
                      const estMmPerPx = Number((12000 / Math.max(400, imgW)).toFixed(4));
                      mutations.handleUpdateMeta({
                        scale_mm_per_px: estMmPerPx,
                        registration: {
                          imageWidthPx: imgW,
                          imageHeightPx: imgH,
                          scaleMmPerPx: estMmPerPx,
                          offsetXMm: 0,
                          offsetYMm: 0,
                          sourceType: 'photo',
                          autoRectified: true,
                        },
                      });
                    }
                    setParseError(null);
                    setParseErrorDetail(null);
                    setActiveTool('draw_wall');
                    showToast('已叠放原图底图，请直接沿墙线手动描墙');
                  }}
                />
              </div>

              {/* Resizable Divider + Real-Time Linked 3D Viewport in Split Mode */}
              {isSplit2d3d && (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调整 2D 与 3D 分屏比例"
                    onPointerDown={handleStartSplitResize}
                    className={`w-1.5 shrink-0 cursor-col-resize transition-colors z-10 ${
                      isResizingSplit ? 'bg-blue-500' : 'hover:bg-blue-400/70'
                    }`}
                    style={{
                      backgroundColor: isResizingSplit ? undefined : 'var(--border-hairline)',
                    }}
                  />
                  <div className="flex-1 flex min-w-0 min-h-0">
                    <Suspense
                      fallback={
                        <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
                          正在加载 3D 联动视口...
                        </div>
                      }
                    >
                      <Bim3dViewport
                        document={doc}
                        proposal={effective3dProposal}
                        wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
                        selectedEntity={selectedEntity}
                        onSelectEntity={handleCanvasSelectEntity}
                        onFocusPoint={setFocusPoint}
                        isDragging2D={isDragging2D}
                        onOpenFull3d={() => handleSelectViewMode('3d')}
                        darkCanvas={appTheme === 'dark'}
                      />
                    </Suspense>
                  </div>
                </>
              )}
            </div>
            )}

            <LeftSidebar {...leftSidebarCommonProps} />

            <RightInspector
              isOpen={rightPanelOpen}
              onClose={() => setRightPanelOpen(false)}
              darkCanvas={appTheme === 'dark'}
              document={doc}
              activeProposal={activeProposal}
              selectedEntity={selectedEntity}
              isBaselineLocked={Boolean(doc.meta.baseline_locked) || stage !== 'base'}
              onUpdateWall={mutations.handleUpdateWall}
              onDeleteWall={mutations.handleDeleteWall}
              onUpdateNewWall={mutations.handleUpdateNewWall}
              onDeleteNewWall={mutations.handleDeleteNewWall}
              onUpdateNewOpening={mutations.handleUpdateNewOpening}
              onDeleteNewOpening={mutations.handleDeleteNewOpening}
              onUpdateOpening={mutations.handleUpdateOpening}
              onDeleteOpening={mutations.handleDeleteOpening}
              onUpdateBeam={mutations.handleUpdateBeam}
              onDeleteBeam={mutations.handleDeleteBeam}
              onUpdateMep={mutations.handleUpdateMep}
              onDeleteMep={mutations.handleDeleteMep}
              onUpdateRoom={mutations.handleUpdateRoom}
              onDeleteRoom={mutations.handleDeleteRoom}
              onUpdateFurniture={mutations.handleUpdateFurniture}
              onDeleteFurniture={mutations.handleDeleteFurniture}
              onUpdateMepPoint={mutations.handleUpdateMepPoint}
              onDeleteMepPoint={mutations.handleDeleteMepPoint}
              onUpdateCeilingZone={mutations.handleUpdateCeilingZone}
              onDeleteCeilingZone={mutations.handleDeleteCeilingZone}
              onUpdateCurtainBox={mutations.handleUpdateCurtainBox}
              onDeleteCurtainBox={mutations.handleDeleteCurtainBox}
              onUpdateHvacVent={mutations.handleUpdateHvacVent}
              onDeleteHvacVent={mutations.handleDeleteHvacVent}
              onUpdateLuminaire={mutations.handleUpdateLuminaire}
              onDeleteLuminaire={mutations.handleDeleteLuminaire}
              onUpdateLightingCircuitControl={mutations.handleUpdateLightingCircuitControl}
              onUpdatePavingZone={mutations.handleUpdatePavingZone}
              onOptimizePavingZone={mutations.handleOptimizePavingZone}
              onUpdateThreshold={mutations.handleUpdateThreshold}
              onQuickSelectEntity={mutations.handleQuickSelectEntity}
              onInsertFurnitureBlock={mutations.handleInsertFurnitureBlock}
              onUpdateMeta={mutations.handleUpdateMeta}
              onOpenWallElevation={handleOpenWallElevation}
              onSolveWallLength={mutations.handleSolveWallLength}
            />
          </>
        )}
      </div>

      {/* Transient Notification Banner */}
      {toastMessage && (
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-medium shadow-lg pointer-events-none">
          {toastMessage}
        </div>
      )}

      {/* Soft Export Gate Preflight Dialog (DXF & Vector PDF) */}
      <ExportPreflightDialog
        open={exporter.preflightKind !== null}
        exportKind={exporter.preflightKind || 'dxf'}
        measurementMode={doc.meta.measurement_mode || 'estimated'}
        calibratedWallCount={doc.meta.calibrated_wall_ids?.length || 0}
        totalWallCount={doc.base_structure.walls.length}
        audit={unifiedAudit}
        sheetCount={exporter.dxfOptions.sheets.length}
        onClose={() => exporter.setPreflightKind(null)}
        onConfirmExport={exporter.handleConfirmPreflightExport}
        onFocusIssue={mutations.handleFocusAuditIssue}
      />

      {/* BIM JSON & Python Starter Modal */}
      <CodeExportModal
        open={exporter.codeModalOpen}
        onClose={() => exporter.setCodeModalOpen(false)}
        document={doc}
      />

      <AuthModal
        open={cloud.authModalOpen}
        inviteRequired={cloud.inviteRequired}
        reasonHint={cloud.authReasonHint}
        onClose={() => cloud.setAuthModalOpen(false)}
        onSuccess={cloud.handleAuthSuccess}
      />

      <ModelSettingsModal
        open={cloud.modelModalOpen}
        config={cloud.modelConfig}
        highlightSlot={cloud.modelHighlightSlot}
        reasonHint={cloud.modelReasonHint}
        onClose={() => cloud.setModelModalOpen(false)}
        onSaved={(next) => cloud.setModelConfig(next)}
        onNotify={showToast}
      />

      <ProjectsModal
        open={cloud.projectsModalOpen}
        projects={cloud.projects}
        activeProjectId={cloud.activeProjectId}
        hasCurrentWalls={doc.base_structure.walls.length > 0}
        storageUsedBytes={cloud.storageUsedBytes}
        storageQuotaBytes={cloud.storageQuotaBytes}
        loadingProjectId={cloud.loadingProjectId}
        onClose={() => cloud.setProjectsModalOpen(false)}
        onSelectProject={(pid) => {
          cloud.setProjectsModalOpen(false);
          void cloud.loadProjectDetail(pid);
        }}
        onCreateBlankProject={cloud.handleCreateBlankProject}
        onSaveCurrentAsProject={() => void cloud.handleSaveCurrentAsProject()}
        onRenameProject={cloud.handleRenameProject}
        onDeleteProject={cloud.handleDeleteProject}
      />
    </div>
  );
}
