import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Camera,
  Check,
  ChevronDown,
  CloudCheck,
  CloudOff,
  Code2,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FolderKanban,
  Image as ImageIcon,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Moon,
  Save,
  SlidersHorizontal,
  Sun,
  Wand2,
} from 'lucide-react';
import type {
  BimDocument,
  CadLayerId,
  DesignPlanAsset,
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
import { DesignPlanStudioModal } from './components/DesignPlanStudioModal';
import { ExportPreflightDialog } from './components/ExportPreflightDialog';
import { ViewportModeSwitcher } from './components/workspace/ViewportModeSwitcher';
import { useBimStore } from './store/useBimStore';
import { useUnifiedAudit } from './store/useAuditStore';
import { type WorkspaceViewMode, useViewportStore } from './store/useViewportStore';
import { useWorkflowStore } from './store/useWorkflowStore';
import { useRenderStore } from './store/useRenderStore';
import { useCloudProjects } from './hooks/useCloudProjects';
import { runAsyncJob, useAiPipeline } from './hooks/useAiPipeline';
import { useBimMutations } from './hooks/useBimMutations';
import { EXPORT_SHEET_META, useExportPipeline } from './hooks/useExportPipeline';
import { loadWorkspaceCache, saveWorkspaceCache } from './lib/workspaceCache';

const Model3dWorkspace = lazy(() => import('./components/Model3dWorkspace'));
const RenderWorkspace = lazy(() => import('./components/RenderWorkspace'));
const Bim3dViewport = lazy(() => import('./components/Bim3dViewport'));
const WallElevationEditor = lazy(() => import('./components/elevation/WallElevationEditor'));

// Milestone 2a: 3D (model3d) is unlocked for both base and unfinalized design stages;
// only BOQ and Render require a finalized proposal.
const requiresFinalizedProposal = (s: WorkflowStage): boolean => s === 'boq' || s === 'render';

const NAV_ITEMS: { id: WorkflowStage; label: string }[] = [
  { id: 'base', label: '1. 户型底图' },
  { id: 'design', label: '2. AI 方案' },
  { id: 'boq', label: '3. 工程算量' },
  { id: 'model3d', label: '4. 3D 白模' },
  { id: 'render', label: '5. 装修效果图' },
];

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
      const hasCachedFinalized = Boolean(
        initialCache.finalizedProposalId &&
          initialCache.doc.design_proposals?.some(
            (p) => p.proposal_id === initialCache.finalizedProposalId
          )
      );
      const resolvedStage: WorkflowStage =
        cached === 'base' || cached === 'design' || cached === 'model3d'
          ? cached
          : cached === 'boq' || cached === 'render'
            ? hasCachedFinalized
              ? cached
              : 'design'
            : cached === 'export'
              ? 'design'
              : 'base';
      useBimStore.getState().resetDocument(initialCache.doc, {
        activeProposalId:
          initialCache.activeProposalId ?? initialCache.doc.design_proposals?.[0]?.proposal_id ?? null,
        finalizedProposalId: initialCache.finalizedProposalId ?? null,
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
  const finalizedProposalId = useBimStore((s) => s.finalizedProposalId);
  const resetDocument = useBimStore((s) => s.resetDocument);
  const handleBeginDragHistory = useBimStore((s) => s.beginDragHistory);
  const setDocNoHistory = useBimStore((s) => s.setDocNoHistory);
  const setActiveProposalId = useBimStore((s) => s.setActiveProposalId);
  const setFinalizedProposalId = useBimStore((s) => s.setFinalizedProposalId);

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

  // Colored design-plan underlay shared between cloud & AI pipeline
  const [designPlanCandidates, setDesignPlanCandidates] = useState<DesignPlanAsset[]>([]);
  const [canvasDesignPlanId, setCanvasDesignPlanId] = useState<string | null>(null);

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

  const validFinalizedProposalId = useMemo(
    () =>
      finalizedProposalId && doc.design_proposals.some((p) => p.proposal_id === finalizedProposalId)
        ? finalizedProposalId
        : null,
    [doc.design_proposals, finalizedProposalId]
  );

  const finalizedProposal = useMemo(
    () =>
      validFinalizedProposalId
        ? doc.design_proposals.find((p) => p.proposal_id === validFinalizedProposalId) || null
        : null,
    [doc.design_proposals, validFinalizedProposalId]
  );

  const activeProposal = useMemo(
    () =>
      doc.design_proposals.find((p) => p.proposal_id === activeProposalId) ||
      doc.design_proposals[0] ||
      null,
    [doc.design_proposals, activeProposalId]
  );

  // Proposal fed into 3D views (works even without finalized proposal)
  const effective3dProposal = useMemo(
    () => (stage === 'base' ? null : finalizedProposal ?? activeProposal ?? null),
    [stage, finalizedProposal, activeProposal]
  );

  // Guard BOQ & Render stages when no finalized proposal exists (3D is unlocked)
  useEffect(() => {
    if (requiresFinalizedProposal(stage) && !finalizedProposal) {
      setStage(doc.design_proposals.length > 0 ? 'design' : 'base');
    }
  }, [stage, finalizedProposal, doc.design_proposals.length, setStage]);

  // Domain Hook 1: Cloud Auth & Projects
  const cloud = useCloudProjects({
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
  });

  // Cloud-first SSOT: only persist localStorage draft when NOT logged in
  useEffect(() => {
    if (!cloud.authBootChecked || cloud.authUser) return;
    if (doc.base_structure.walls.length === 0) return;
    saveWorkspaceCache({
      doc,
      stage,
      activeProposalId,
      finalizedProposalId: validFinalizedProposalId,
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
    validFinalizedProposalId,
    boqSettings,
    boqUnitPriceOverrides,
  ]);

  // Domain Hook 2: AI Pipeline (CV Parse, Proposal Generation, Colored Design Plans)
  const ai = useAiPipeline({
    doc,
    docRef: cloud.docRef,
    authUserRef: cloud.authUserRef,
    activeProjectId: cloud.activeProjectId,
    designPlanCandidates,
    setDesignPlanCandidates,
    canvasDesignPlanId,
    setCanvasDesignPlanId,
    createCloudProjectFromCurrent: cloud.createCloudProjectFromCurrent,
    ensureActiveProjectId: cloud.ensureActiveProjectId,
    setStorageUsedBytes: cloud.setStorageUsedBytes,
    setStorageQuotaBytes: cloud.setStorageQuotaBytes,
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
    () => calculateBimBoq(doc, finalizedProposal, effectiveBoqSettings, boqUnitPriceOverrides),
    [doc, finalizedProposal, effectiveBoqSettings, boqUnitPriceOverrides]
  );

  // Domain Hook 4: Export Pipeline (DXF / PDF / JSON / BOQ / 3D / Render)
  const exporter = useExportPipeline({
    doc,
    activeProposal,
    finalizedProposal,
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

  // Enrich active/finalized proposal when entering BOQ / 3D / Render if missing deep plans
  useEffect(() => {
    const targetProp = stage === 'model3d' ? effective3dProposal : finalizedProposal;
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
  }, [stage, doc.base_structure.walls.length, effective3dProposal, finalizedProposal, setDocNoHistory]);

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
      setActiveProposalId(id);
      setActiveTool('select');
      setSelectedEntity(null);
      setFocusPoint(null);
    },
    [setActiveProposalId, setActiveTool, setSelectedEntity, setFocusPoint]
  );

  const handleToggleFinalizeProposal = useCallback(
    (proposalId: string) => {
      const target = doc.design_proposals.find((p) => p.proposal_id === proposalId);
      if (!target) return;
      if (validFinalizedProposalId === proposalId) {
        setFinalizedProposalId(null);
        showToast('已解除定案锁定，可继续比选方案');
      } else {
        setFinalizedProposalId(proposalId);
        setActiveProposalId(proposalId);
        showToast(`已定案：「${target.proposal_name}」`);
      }
    },
    [doc.design_proposals, validFinalizedProposalId, setFinalizedProposalId, setActiveProposalId, showToast]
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
      if (requiresFinalizedProposal(next) && !finalizedProposal) {
        showToast('请先在「2. AI 方案」中点击「设为定案」确定方案');
        return;
      }
      if (
        requiresFinalizedProposal(next) &&
        finalizedProposal &&
        activeProposalId !== finalizedProposal.proposal_id
      ) {
        setActiveProposalId(finalizedProposal.proposal_id);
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
      finalizedProposal,
      activeProposalId,
      viewMode,
      leftDrawerTab,
      setActiveProposalId,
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
    finalizedProposalId: validFinalizedProposalId,
    onSelectProposal: handleSelectProposal,
    onToggleFinalizeProposal: handleToggleFinalizeProposal,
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
      {/* Architectural Studio 48px Top Bar */}
      <header
        className="h-12 shrink-0 border-b px-4 flex items-center justify-between gap-3 z-30"
        style={{
          backgroundColor: 'var(--surface-card)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {/* Zone 1: Brand + Area Metric + View Mode Switcher */}
        <div className="flex items-center gap-2.5 min-w-0 shrink-0">
          <div
            className="text-sm font-bold tracking-tight whitespace-nowrap"
            style={{ color: 'var(--ink-primary)' }}
          >
            灵拓 AI
          </div>
          {doc.base_structure.walls.length > 0 && (
            <>
              <span
                aria-hidden="true"
                className="h-3.5 w-px"
                style={{ backgroundColor: 'var(--border-hairline)' }}
              />
              <span
                className="hidden md:inline-flex items-center text-[11px] font-mono tabular-nums whitespace-nowrap"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {doc.meta.usable_area_m2 > 0
                  ? `${doc.meta.usable_area_m2.toFixed(1)} m²`
                  : `${doc.base_structure.walls.length} 墙`}
              </span>
            </>
          )}
          {showViewModeSwitcher && (
            <>
              <span
                aria-hidden="true"
                className="h-3.5 w-px"
                style={{ backgroundColor: 'var(--border-hairline)' }}
              />
              <ViewportModeSwitcher
                viewMode={activeSwitcherMode}
                onSelectViewMode={handleSelectViewMode}
                measurementMode={doc.meta.measurement_mode || 'estimated'}
                calibratedWallCount={doc.meta.calibrated_wall_ids?.length || 0}
                totalWallCount={doc.base_structure.walls.length}
                onToggleMeasurementMode={handleToggleMeasurementMode}
              />
            </>
          )}
        </div>

        {/* Zone 2: 5-Stage Professional CAD Deepening Workflow Switcher */}
        <nav className="flex items-center gap-4 text-xs font-medium overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const active = stage === item.id;
            const locked = requiresFinalizedProposal(item.id) && !finalizedProposal;
            return (
              <button
                key={item.id}
                type="button"
                disabled={locked}
                title={locked ? '请先在「2. AI 方案」中设为定案' : undefined}
                onClick={() => handleStageChange(item.id)}
                className={`h-12 border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1 ${
                  locked
                    ? 'border-transparent text-slate-300 cursor-not-allowed'
                    : active
                      ? 'font-semibold cursor-pointer'
                      : 'border-transparent hover:opacity-100 opacity-75 cursor-pointer'
                }`}
                style={{
                  borderBottomColor: active && !locked ? 'var(--card-blue)' : 'transparent',
                  color: locked
                    ? undefined
                    : active
                      ? 'var(--card-blue)'
                      : 'var(--ink-secondary)',
                }}
              >
                {locked && <Lock className="w-3 h-3 shrink-0" />}
                {item.label}
              </button>
            );
          })}
          {(designPlanCandidates.length > 0 ||
            doc.base_structure.walls.length >= 3 ||
            Boolean(rectifiedOverlayUrl || cvResult?.base64Payload)) && (
            <button
              type="button"
              disabled={ai.isGeneratingDesignPlans}
              onClick={() => ai.openDesignPlanStudio()}
              title="打开方案 B 强约束 2D 彩平工作台"
              className="h-7 px-2.5 rounded-sm border text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              style={{
                backgroundColor:
                  designPlanCandidates.length > 0 ? 'var(--card-blue-bg)' : 'var(--surface-card)',
                borderColor:
                  designPlanCandidates.length > 0 ? 'var(--card-blue)' : 'var(--border-hairline)',
                color: 'var(--card-blue)',
              }}
            >
              {ai.isGeneratingDesignPlans ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : designPlanCandidates.length > 0 ? (
                <ImageIcon className="w-3.5 h-3.5" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" />
              )}
              {ai.isGeneratingDesignPlans
                ? ai.designPlanProgress || '彩平出图中...'
                : designPlanCandidates.length > 0
                  ? `2D 彩平图 (${designPlanCandidates.length})`
                  : '2D 彩平工作台'}
            </button>
          )}
        </nav>

        {/* Zone 3: Cloud Account + Model Config + Theme Toggle + Export Split Action */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {cloud.authUser ? (
            <>
              <div className="inline-flex items-center rounded-md border border-slate-200/90 bg-slate-50 overflow-hidden">
                <button
                  type="button"
                  onClick={() => cloud.setProjectsModalOpen(true)}
                  title="查看与切换云端项目"
                  className="h-7 px-2 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer max-w-[168px]"
                >
                  <FolderKanban className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                  <span className="truncate hidden md:inline">
                    {cloud.projects.find((p) => p.id === cloud.activeProjectId)?.name || '我的项目'}
                  </span>
                  {cloud.activeProjectId && (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-mono shrink-0 ${
                        cloud.cloudSyncStatus === 'saving'
                          ? 'text-amber-600'
                          : cloud.cloudSyncStatus === 'error'
                            ? 'text-rose-600'
                            : 'text-emerald-600'
                      }`}
                      title={
                        cloud.cloudSyncStatus === 'saving'
                          ? '云端同步中'
                          : cloud.cloudSyncStatus === 'error'
                            ? '云端同步失败'
                            : '已归档至云端'
                      }
                    >
                      {cloud.cloudSyncStatus === 'saving' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : cloud.cloudSyncStatus === 'error' ? (
                        <CloudOff className="w-3 h-3" />
                      ) : (
                        <CloudCheck className="w-3 h-3" />
                      )}
                    </span>
                  )}
                </button>
                {doc.base_structure.walls.length > 0 && (
                  <button
                    type="button"
                    disabled={cloud.cloudSyncStatus === 'saving'}
                    onClick={() => void cloud.flushCloudSave()}
                    title={cloud.cloudSyncStatus === 'error' ? '重试云端保存' : '立即同步当前工程至云端'}
                    className="h-7 px-1.5 border-l border-slate-200/90 hover:bg-slate-100 text-slate-500 hover:text-blue-600 flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45"
                  >
                    <Save className="w-3 h-3" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  cloud.setModelHighlightSlot(null);
                  cloud.setModelReasonHint(null);
                  cloud.setModelModalOpen(true);
                }}
                title="配置 AI 模型与 API Key"
                className="relative h-7 px-2 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="hidden sm:inline">模型设置</span>
                {cloud.modelConfig && !cloud.modelConfig.hasAnyConfiguredKey && (
                  <span
                    className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                    title="尚未配置个人 API Key"
                  />
                )}
              </button>

              <button
                type="button"
                onClick={() => void cloud.handleLogout()}
                title={`当前账号：${cloud.authUser.email}（点击退出登录）`}
                className="h-7 px-2 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-600 text-[11px] flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span className="hidden lg:inline max-w-[72px] truncate">{cloud.authUser.name}</span>
                <LogOut className="w-3 h-3 shrink-0" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                cloud.setAuthReasonHint(null);
                cloud.setAuthModalOpen(true);
              }}
              className="h-7 px-2.5 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5 text-blue-600" />
              登录 / 注册
            </button>
          )}

          <button
            type="button"
            onClick={() => setAppTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            aria-label={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            className="h-7 w-7 rounded-md border border-slate-200/90 bg-slate-50 hover:bg-slate-100 text-slate-600 hover:text-slate-900 flex items-center justify-center transition-colors cursor-pointer"
          >
            {appTheme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
          </button>

          <div ref={exporter.exportMenuRef} className="relative flex items-center">
            {stage === 'boq' ? (
              <button
                type="button"
                onClick={exporter.handleDownloadBoqExcel}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                导出 Excel
              </button>
            ) : stage === 'model3d' ? (
              <button
                type="button"
                onClick={() => {
                  if (!exporter.model3dExportersRef.current) {
                    showToast('请先载入户型模型后再导出 GLB');
                    return;
                  }
                  void exporter.model3dExportersRef.current.exportGlb();
                }}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Box className="w-3.5 h-3.5" />
                导出 GLB
              </button>
            ) : stage === 'render' ? (
              <button
                type="button"
                onClick={() => {
                  if (!exporter.renderExportersRef.current) {
                    showToast('请先在「2. AI 方案」中选定定案方案并生成效果图');
                    return;
                  }
                  exporter.renderExportersRef.current.downloadActivePng();
                }}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <ImageIcon className="w-3.5 h-3.5" />
                下载效果图 PNG
              </button>
            ) : (
              <button
                type="button"
                onClick={exporter.handleDownloadDxf}
                className="h-7 pl-2.5 pr-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-l-md transition-colors flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                导出 DXF
              </button>
            )}
            <button
              type="button"
              onClick={() => exporter.setExportMenuOpen((v) => !v)}
              title="导出选项与数据契约"
              aria-label="展开导出选项"
              className="h-7 px-1.5 text-white bg-blue-600 hover:bg-blue-700 border-l border-blue-500/70 rounded-r-md transition-colors flex items-center justify-center cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>

            {exporter.exportMenuOpen && (
              <div className="absolute right-0 top-9 z-40 w-64 bg-white rounded-lg border border-slate-200/90 shadow-lg p-3 space-y-3">
                {stage !== 'boq' && stage !== 'model3d' && stage !== 'render' && (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-medium text-slate-500">
                        <span>DXF 出图范围</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {exporter.dxfOptions.sheets.length}/{EXPORT_SHEET_META.length}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        {EXPORT_SHEET_META.map((s) => {
                          const selected = exporter.dxfOptions.sheets.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => exporter.handleToggleDxfSheet(s.id)}
                              title={`${s.code} ${s.label}`}
                              className={`h-6 px-1 rounded text-[10px] font-mono font-medium border transition-colors cursor-pointer flex items-center justify-center gap-0.5 ${
                                selected
                                  ? 'bg-blue-50 border-blue-300 text-blue-700'
                                  : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
                              }`}
                            >
                              {selected && <Check className="w-2.5 h-2.5 shrink-0" />}
                              {s.code}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1 pt-2 border-t border-slate-100 text-xs text-slate-700">
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含尺寸标注</span>
                        <input
                          type="checkbox"
                          checked={exporter.dxfOptions.includeDimensions}
                          onChange={(e) =>
                            exporter.setDxfOptions((prev) => ({
                              ...prev,
                              includeDimensions: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含房间标签</span>
                        <input
                          type="checkbox"
                          checked={exporter.dxfOptions.includeRoomTags}
                          onChange={(e) =>
                            exporter.setDxfOptions((prev) => ({
                              ...prev,
                              includeRoomTags: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                      <label className="flex items-center justify-between py-0.5 cursor-pointer">
                        <span>包含图签图框</span>
                        <input
                          type="checkbox"
                          checked={exporter.dxfOptions.includeTitleBlocks}
                          onChange={(e) =>
                            exporter.setDxfOptions((prev) => ({
                              ...prev,
                              includeTitleBlocks: e.target.checked,
                            }))
                          }
                          className="rounded border-slate-300 accent-blue-600"
                        />
                      </label>
                    </div>
                  </>
                )}

                <div
                  className={`space-y-1 ${stage !== 'boq' && stage !== 'model3d' && stage !== 'render' ? 'pt-2 border-t border-slate-100' : ''}`}
                >
                  {stage === 'render' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.renderExportersRef.current) {
                            showToast('请先选定定案方案并生成效果图');
                            return;
                          }
                          exporter.renderExportersRef.current.downloadActivePng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <ImageIcon className="w-3.5 h-3.5 text-blue-600" />
                        下载当前效果图 (.png)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.renderExportersRef.current) {
                            showToast('请先选定定案方案');
                            return;
                          }
                          exporter.renderExportersRef.current.downloadClayPng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-slate-500" />
                        保存当前视角白模底图 (.png)
                      </button>
                    </>
                  )}
                  {stage === 'model3d' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          exporter.model3dExportersRef.current.exportObj();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Box className="w-3.5 h-3.5 text-slate-500" />
                        导出 OBJ 模型 (.obj)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          exporter.model3dExportersRef.current.exportSketchUpDae();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-blue-600" />
                        导出 SketchUp 模型 (.dae)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          exporter.model3dExportersRef.current.exportSketchUpRuby();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <FileCode2 className="w-3.5 h-3.5 text-slate-500" />
                        下载 SketchUp 图层脚本 (.rb)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          exporter.setExportMenuOpen(false);
                          if (!exporter.model3dExportersRef.current) {
                            showToast('请先载入户型模型');
                            return;
                          }
                          exporter.model3dExportersRef.current.capturePng();
                        }}
                        className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                      >
                        <Camera className="w-3.5 h-3.5 text-slate-500" />
                        保存当前视角白模 PNG
                      </button>
                    </>
                  )}
                  {stage === 'boq' && (
                    <button
                      type="button"
                      onClick={() => {
                        exporter.setExportMenuOpen(false);
                        exporter.handleDownloadBoqCsv();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5 text-slate-500" />
                      导出工程量 CSV
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      exporter.setExportMenuOpen(false);
                      exporter.handleDownloadPdf();
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-blue-600" />
                    导出矢量施工图册 (.pdf)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exporter.setExportMenuOpen(false);
                      exporter.handleDownloadJson();
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5 text-slate-500" />
                    导出 BIM JSON
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exporter.setExportMenuOpen(false);
                      exporter.setCodeModalOpen(true);
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs text-slate-700 hover:bg-slate-100 flex items-center gap-2 cursor-pointer"
                  >
                    <Code2 className="w-3.5 h-3.5 text-slate-500" />
                    数据与 Python 脚本
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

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
              finalizedProposal={finalizedProposal}
              wardrobeHeightMm={effectiveBoqSettings.wardrobeHeightMm}
              gallery={renderGallery}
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
              hasFinalizedProposal={Boolean(finalizedProposal)}
              report={boqReport}
              unitPriceOverrides={boqUnitPriceOverrides}
              isConstructionStale={isConstructionStale}
              hasDeepConstructionPlans={Boolean(
                finalizedProposal?.paving_plan && finalizedProposal?.ceiling_plan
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
                  designPlanUnderlayUrl={
                    designPlanCandidates.find((p) => p.id === canvasDesignPlanId)?.imageDataUrl ||
                    activeProposal?.design_plan_image_url ||
                    null
                  }
                  designPlanUnderlayLabel={
                    designPlanCandidates.find((p) => p.id === canvasDesignPlanId)?.planName ||
                    (activeProposal?.design_plan_image_url ? activeProposal.proposal_name : null)
                  }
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

      {/* 2D Colored Design Plan Architectural Studio Modal */}
      <DesignPlanStudioModal
        open={ai.designPlanStudioOpen}
        plans={designPlanCandidates}
        proposals={doc.design_proposals}
        activeProposalId={activeProposal?.proposal_id || null}
        defaultStyleId={renderStyleId}
        initialPlanId={ai.designPlanStudioInitialId}
        originalFloorplanUrl={rectifiedOverlayUrl || cvResult?.previewDataUrl || null}
        activeCanvasPlanId={canvasDesignPlanId}
        jointParsingPlanId={ai.jointParsingPlanId}
        isGenerating={ai.isGeneratingDesignPlans}
        generateProgress={ai.designPlanProgress}
        generateStages={ai.designPlanStages}
        qaHistory={ai.designPlanQaHistory}
        canGenerate={
          doc.base_structure.walls.length >= 3 ||
          Boolean(rectifiedOverlayUrl || cvResult?.base64Payload)
        }
        onClose={() => ai.setDesignPlanStudioOpen(false)}
        onJointParse={(plan) => void ai.handleJointParseDesignPlan(plan)}
        onImportExternalPlan={(file) => void ai.handleImportExternalDesignPlan(file)}
        onDeletePlan={(plan) => void ai.handleDeleteDesignPlan(plan)}
        onToggleCanvasUnderlay={(plan) => {
          setCanvasDesignPlanId(plan ? plan.id : null);
          showToast(
            plan
              ? `已将「${plan.planName}」叠放到 2D CAD 画布底图，可在底部工具栏切换原图/彩平与透明度`
              : '已取消 2D 彩平图画布叠放'
          );
        }}
        onLocateProposal={(pid) => {
          setActiveProposalId(pid);
          setStage('design');
        }}
        onGenerateSchemeB={(params) => void ai.handleGenerateDesignPlans(params)}
        onRegenerate={(count) => void ai.handleGenerateDesignPlans(count)}
      />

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
