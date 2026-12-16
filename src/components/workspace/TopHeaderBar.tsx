import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MoreHorizontal,
  Save,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import type { ExportSheetId, MeasurementMode, WorkflowStage } from '../../shared/bimSchema';
import type { DxfExportOptions } from '../../lib/dxfExporter';
import type { WorkspaceViewMode } from '../../store/useViewportStore';
import type { Model3dExportActions } from '../Model3dWorkspace';
import type { RenderExportActions } from '../RenderWorkspace';
import { EXPORT_SHEET_META } from '../../hooks/useExportPipeline';
import {
  ViewportModeSwitcher,
  type ViewportSwitcherDensity,
} from './ViewportModeSwitcher';

export interface TopHeaderNavItem {
  id: WorkflowStage;
  label: string;
  shortLabel: string;
}

export const TOP_HEADER_NAV_ITEMS: TopHeaderNavItem[] = [
  { id: 'base', label: '1. 户型底图', shortLabel: '户型底图' },
  { id: 'design', label: '2. AI 方案', shortLabel: 'AI 方案' },
  { id: 'render', label: '3. 装修效果图', shortLabel: '效果图' },
  { id: 'boq', label: '4. 工程算量', shortLabel: '工程算量' },
];

/**
 * 3D 白模不再作为顶部阶段入口：它由视图切换器的「3D 漫游」进入（stage 仍为 model3d，
 * 功能与导出链路完全不变）。此处仅为折叠态触发器保留当前阶段的状态标签。
 */
const STAGE_FALLBACK_LABELS: Partial<Record<WorkflowStage, string>> = {
  model3d: '3D 白模',
};

type NavDisplayMode = 'full' | 'short' | 'dropdown';
type ActivePopover = 'none' | 'export' | 'stage' | 'viewport' | 'more';

interface HeaderLayoutConfig {
  showMetric: boolean;
  showMeasurementPill: boolean;
  viewportDensity: ViewportSwitcherDensity;
  navMode: NavDisplayMode;
  showProjectName: boolean;
  showUserName: boolean;
  showModelLabel: boolean;
  foldUtilitiesToMore: boolean;
  exportCompact: boolean;
}

interface ContentBudgetInput {
  showViewModeSwitcher: boolean;
  hasModel: boolean;
  isAuthenticated: boolean;
}

function estimateWidth(cfg: HeaderLayoutConfig, input: ContentBudgetInput): number {
  let width = 96; // Brand + outer padding + section gaps

  if (cfg.showMetric && input.hasModel) {
    width += 76;
  }

  if (input.showViewModeSwitcher) {
    if (cfg.viewportDensity === 'full') width += 322;
    else if (cfg.viewportDensity === 'short') width += 206;
    else if (cfg.viewportDensity === 'icon') width += 116;
    else width += 84;

    if (cfg.showMeasurementPill && input.hasModel && cfg.viewportDensity !== 'dropdown') {
      width += 114;
    }
  }

  if (cfg.navMode === 'full') width += 372;
  else if (cfg.navMode === 'short') width += 258;
  else width += 124;

  // Export button (always collapsed into a single trigger)
  width += cfg.exportCompact ? 38 : 78;

  // Cloud / Auth section
  if (input.isAuthenticated) {
    width += cfg.showProjectName ? 156 : input.hasModel ? 76 : 52;
    if (cfg.foldUtilitiesToMore) {
      width += 36;
    } else {
      width += cfg.showModelLabel ? 92 : 36; // Model settings
      width += 34; // Theme toggle
      width += cfg.showUserName ? 96 : 36; // Account / logout
    }
  } else {
    width += cfg.foldUtilitiesToMore ? 116 : 138; // Login + theme/more
  }

  // Reserve a small breathing buffer if a measurement pill is tucked into More
  const needsMoreForHiddenMeasurement =
    input.showViewModeSwitcher &&
    input.hasModel &&
    !cfg.showMeasurementPill &&
    cfg.viewportDensity !== 'dropdown' &&
    !cfg.foldUtilitiesToMore;
  if (needsMoreForHiddenMeasurement) {
    width += 36;
  }

  return width;
}

function resolveHeaderLayout(
  headerWidth: number,
  input: ContentBudgetInput
): HeaderLayoutConfig {
  const cfg: HeaderLayoutConfig = {
    showMetric: input.hasModel,
    showMeasurementPill: input.showViewModeSwitcher && input.hasModel,
    viewportDensity: 'full',
    navMode: 'full',
    showProjectName: input.isAuthenticated,
    showUserName: input.isAuthenticated,
    showModelLabel: input.isAuthenticated,
    foldUtilitiesToMore: false,
    exportCompact: false,
  };

  const budget = Math.max(360, headerWidth - 20);
  const fits = () => estimateWidth(cfg, input) <= budget;

  if (fits()) return cfg;

  // Step 1: Compact username into icon/tooltip
  cfg.showUserName = false;
  if (fits()) return cfg;

  // Step 2: Move measurement mode pill out of inline bar into overflow/dropdown
  cfg.showMeasurementPill = false;
  if (fits()) return cfg;

  // Step 3: Shorten viewport switcher labels (2D / 分屏 / 立面 / 3D)
  if (input.showViewModeSwitcher) {
    cfg.viewportDensity = 'short';
    if (fits()) return cfg;
  }

  // Step 4: Turn model settings into icon-only button
  cfg.showModelLabel = false;
  if (fits()) return cfg;

  // Step 5: Move area/wall metric into More summary
  cfg.showMetric = false;
  if (fits()) return cfg;

  // Step 6: Drop stage number prefixes while keeping all 4 stages directly clickable
  cfg.navMode = 'short';
  if (fits()) return cfg;

  // Step 7: Fold secondary utilities (model settings, theme, logout, measurement mode) into More
  cfg.foldUtilitiesToMore = true;
  if (fits()) return cfg;

  // Step 8: Turn viewport switcher into icon-only segmented buttons
  if (input.showViewModeSwitcher) {
    cfg.viewportDensity = 'icon';
    if (fits()) return cfg;
  }

  // Step 9: Compact cloud project pill to icon + sync status
  cfg.showProjectName = false;
  if (fits()) return cfg;

  // Step 10: Compact export trigger to icon-only
  cfg.exportCompact = true;
  if (fits()) return cfg;

  // Step 11: Fold viewport switcher into a single dropdown button
  if (input.showViewModeSwitcher) {
    cfg.viewportDensity = 'dropdown';
    if (fits()) return cfg;
  }

  // Step 12: Fold 4-stage workflow nav into a stage selector dropdown
  cfg.navMode = 'dropdown';
  return cfg;
}

export interface TopHeaderBarProps {
  stage: WorkflowStage;
  hasFinalizedProposal: boolean;
  requiresFinalizedProposal: (s: WorkflowStage) => boolean;
  onStageChange: (stage: WorkflowStage) => void;
  usableAreaM2: number;
  totalWallCount: number;
  calibratedWallCount: number;
  measurementMode: MeasurementMode;
  onToggleMeasurementMode: () => void;
  showViewModeSwitcher: boolean;
  activeSwitcherMode: WorkspaceViewMode;
  onSelectViewMode: (mode: WorkspaceViewMode) => void;
  appTheme: 'light' | 'dark';
  onToggleTheme: () => void;
  cloud: {
    authUser: { name: string; email: string } | null;
    projects: { id: string; name: string }[];
    activeProjectId: string | null;
    cloudSyncStatus: 'idle' | 'saving' | 'saved' | 'error';
    modelConfig: { hasAnyConfiguredKey: boolean } | null;
    setProjectsModalOpen: (open: boolean) => void;
    flushCloudSave: () => Promise<void> | void;
    setModelHighlightSlot: (slot: null) => void;
    setModelReasonHint: (hint: null) => void;
    setModelModalOpen: (open: boolean) => void;
    handleLogout: () => Promise<void> | void;
    setAuthReasonHint: (hint: null) => void;
    setAuthModalOpen: (open: boolean) => void;
  };
  exporter: {
    exportMenuRef: React.RefObject<HTMLDivElement | null>;
    exportMenuOpen: boolean;
    setExportMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
    dxfOptions: DxfExportOptions;
    setDxfOptions: React.Dispatch<React.SetStateAction<DxfExportOptions>>;
    handleToggleDxfSheet: (sheetId: ExportSheetId) => void;
    handleDownloadDxf: () => void;
    handleDownloadBoqExcel: () => void;
    handleDownloadBoqCsv: () => void;
    handleDownloadPdf: () => void;
    handleDownloadJson: () => void;
    setCodeModalOpen: (open: boolean) => void;
    model3dExportersRef: React.RefObject<Model3dExportActions | null>;
    renderExportersRef: React.RefObject<RenderExportActions | null>;
  };
  showToast: (msg: string) => void;
}

export const TopHeaderBar: React.FC<TopHeaderBarProps> = ({
  stage,
  hasFinalizedProposal,
  requiresFinalizedProposal,
  onStageChange,
  usableAreaM2,
  totalWallCount,
  calibratedWallCount,
  measurementMode,
  onToggleMeasurementMode,
  showViewModeSwitcher,
  activeSwitcherMode,
  onSelectViewMode,
  appTheme,
  onToggleTheme,
  cloud,
  exporter,
  showToast,
}) => {
  const headerRef = useRef<HTMLElement | null>(null);
  const stageMenuRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  const [headerWidth, setHeaderWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );
  const [localPopover, setLocalPopover] = useState<Exclude<ActivePopover, 'export'>>('none');

  // Measure actual header width with ResizeObserver for smooth content-aware adaptation
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 0) setHeaderWidth(next);
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width || el.getBoundingClientRect().width);
      if (width > 0) setHeaderWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const hasModel = totalWallCount > 0;
  const isAuthenticated = Boolean(cloud.authUser);

  const layout = useMemo(
    () =>
      resolveHeaderLayout(headerWidth, {
        showViewModeSwitcher,
        hasModel,
        isAuthenticated,
      }),
    [headerWidth, showViewModeSwitcher, hasModel, isAuthenticated]
  );

  // Determine whether the "More" overflow trigger is needed to keep every hidden/low-frequency control reachable
  const hasHiddenMeasurementControl =
    showViewModeSwitcher &&
    hasModel &&
    !layout.showMeasurementPill &&
    layout.viewportDensity !== 'dropdown';
  const hasHiddenMetric = hasModel && !layout.showMetric;
  const showMoreButton = layout.foldUtilitiesToMore || hasHiddenMeasurementControl;

  const hasUnconfiguredKeyWarning = Boolean(
    cloud.authUser && cloud.modelConfig && !cloud.modelConfig.hasAnyConfiguredKey
  );

  const closeAllPopovers = useCallback(() => {
    setLocalPopover('none');
    exporter.setExportMenuOpen(false);
  }, [exporter]);

  const toggleLocalPopover = useCallback(
    (target: Exclude<ActivePopover, 'export' | 'none'>) => {
      exporter.setExportMenuOpen(false);
      setLocalPopover((prev) => (prev === target ? 'none' : target));
    },
    [exporter]
  );

  const handleToggleExportMenu = useCallback(() => {
    setLocalPopover('none');
    exporter.setExportMenuOpen((prev) => !prev);
  }, [exporter]);

  // Close local popovers on outside click
  useEffect(() => {
    if (localPopover === 'none') return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (localPopover === 'stage' && stageMenuRef.current && !stageMenuRef.current.contains(target)) {
        setLocalPopover('none');
      } else if (localPopover === 'more' && moreMenuRef.current && !moreMenuRef.current.contains(target)) {
        setLocalPopover('none');
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [localPopover]);

  // Close any open header popover on Escape key
  useEffect(() => {
    if (localPopover === 'none' && !exporter.exportMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeAllPopovers();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [localPopover, exporter.exportMenuOpen, closeAllPopovers]);

  // Ensure popovers close cleanly if layout changes hide their trigger
  useEffect(() => {
    if (localPopover === 'stage' && layout.navMode !== 'dropdown') {
      setLocalPopover('none');
    } else if (localPopover === 'viewport' && layout.viewportDensity !== 'dropdown') {
      setLocalPopover('none');
    } else if (localPopover === 'more' && !showMoreButton) {
      setLocalPopover('none');
    }
  }, [localPopover, layout.navMode, layout.viewportDensity, showMoreButton]);

  const activeNavItem =
    TOP_HEADER_NAV_ITEMS.find((item) => item.id === stage) ?? {
      id: stage,
      label: STAGE_FALLBACK_LABELS[stage] ?? TOP_HEADER_NAV_ITEMS[0].label,
      shortLabel: STAGE_FALLBACK_LABELS[stage] ?? TOP_HEADER_NAV_ITEMS[0].shortLabel,
    };
  const metricText =
    usableAreaM2 > 0 ? `${usableAreaM2.toFixed(1)} m²` : `${totalWallCount} 墙`;
  const isMeasured = measurementMode === 'measured';
  const activeProjectName =
    cloud.projects.find((p) => p.id === cloud.activeProjectId)?.name || '我的项目';

  // Primary export action contextualized to the current workflow stage
  const primaryExportAction = useMemo(() => {
    if (stage === 'boq') {
      return {
        label: '导出工程量 Excel (.xlsx)',
        hint: '当前阶段推荐',
        icon: <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />,
        onClick: () => {
          exporter.setExportMenuOpen(false);
          exporter.handleDownloadBoqExcel();
        },
      };
    }
    if (stage === 'model3d') {
      return {
        label: '导出 3D 白模 (.glb)',
        hint: '当前阶段推荐',
        icon: <Box className="w-3.5 h-3.5 shrink-0" />,
        onClick: () => {
          exporter.setExportMenuOpen(false);
          if (!exporter.model3dExportersRef.current) {
            showToast('请先载入户型模型后再导出 GLB');
            return;
          }
          void exporter.model3dExportersRef.current.exportGlb();
        },
      };
    }
    if (stage === 'render') {
      return {
        label: '下载当前效果图 (.png)',
        hint: '当前阶段推荐',
        icon: <ImageIcon className="w-3.5 h-3.5 shrink-0" />,
        onClick: () => {
          exporter.setExportMenuOpen(false);
          if (!exporter.renderExportersRef.current) {
            showToast('请先在「2. AI 方案」中生成方案并渲染效果图');
            return;
          }
          exporter.renderExportersRef.current.downloadActivePng();
        },
      };
    }
    return {
      label: '导出施工图 DXF (.dxf)',
      hint: '当前阶段推荐',
      icon: <Download className="w-3.5 h-3.5 shrink-0" />,
      onClick: () => {
        exporter.setExportMenuOpen(false);
        exporter.handleDownloadDxf();
      },
    };
  }, [stage, exporter, showToast]);

  const showDxfOptions = stage !== 'boq' && stage !== 'model3d' && stage !== 'render';

  const utilityButtonStyle: React.CSSProperties = {
    backgroundColor: 'var(--surface-paper)',
    borderColor: 'var(--border-hairline)',
    color: 'var(--ink-primary)',
  };

  return (
    <header
      ref={headerRef}
      className="h-12 shrink-0 border-b px-3 sm:px-4 flex items-center justify-between gap-2 sm:gap-3 z-30"
      style={{
        backgroundColor: 'var(--surface-card)',
        borderColor: 'var(--border-hairline)',
      }}
    >
      {/* Zone 1: Brand + Optional Metric + Adaptive View Mode Switcher */}
      <div className="flex items-center gap-2 min-w-0 shrink-0">
        <div
          className="text-sm font-bold tracking-tight whitespace-nowrap"
          style={{ color: 'var(--ink-primary)' }}
        >
          灵拓 AI
        </div>

        {hasModel && layout.showMetric && (
          <>
            <span
              aria-hidden="true"
              className="h-3.5 w-px shrink-0"
              style={{ backgroundColor: 'var(--border-hairline)' }}
            />
            <span
              className="inline-flex items-center text-[11px] font-mono tabular-nums whitespace-nowrap"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {metricText}
            </span>
          </>
        )}

        {showViewModeSwitcher && (
          <>
            <span
              aria-hidden="true"
              className="h-3.5 w-px shrink-0"
              style={{ backgroundColor: 'var(--border-hairline)' }}
            />
            <ViewportModeSwitcher
              viewMode={activeSwitcherMode}
              onSelectViewMode={onSelectViewMode}
              measurementMode={measurementMode}
              calibratedWallCount={calibratedWallCount}
              totalWallCount={totalWallCount}
              onToggleMeasurementMode={onToggleMeasurementMode}
              density={layout.viewportDensity}
              showMeasurementPill={layout.showMeasurementPill}
              dropdownOpen={localPopover === 'viewport'}
              onDropdownOpenChange={(open) => {
                if (open) {
                  exporter.setExportMenuOpen(false);
                  setLocalPopover('viewport');
                } else if (localPopover === 'viewport') {
                  setLocalPopover('none');
                }
              }}
            />
          </>
        )}
      </div>

      {/* Zone 2: 4-Stage Professional CAD Deepening Workflow Switcher */}
      {layout.navMode === 'dropdown' ? (
        <div ref={stageMenuRef} className="relative min-w-0">
          <button
            type="button"
            onClick={() => toggleLocalPopover('stage')}
            aria-haspopup="menu"
            aria-expanded={localPopover === 'stage'}
            aria-label={`切换工作阶段（当前：${activeNavItem.label}）`}
            className="h-7 px-2.5 rounded-md border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--card-blue-bg)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--card-blue)',
            }}
          >
            <span className="truncate max-w-[116px]">{activeNavItem.label}</span>
            <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-80" />
          </button>

          {localPopover === 'stage' && (
            <div
              role="menu"
              aria-label="工作阶段导航"
              className="absolute left-1/2 -translate-x-1/2 top-9 z-40 w-48 rounded-lg border shadow-lg p-1.5 space-y-0.5"
              style={{
                backgroundColor: 'var(--surface-card)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            >
              {TOP_HEADER_NAV_ITEMS.map((item) => {
                const active = stage === item.id;
                const locked = requiresFinalizedProposal(item.id) && !hasFinalizedProposal;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    disabled={locked}
                    title={locked ? '请先在「2. AI 方案」中生成方案' : undefined}
                    onClick={() => {
                      onStageChange(item.id);
                      setLocalPopover('none');
                    }}
                    className={`w-full h-8 px-2.5 rounded-md text-xs flex items-center justify-between gap-2 transition-colors ${
                      locked
                        ? 'opacity-45 cursor-not-allowed'
                        : active
                          ? 'font-semibold cursor-pointer'
                          : 'cursor-pointer hover:opacity-90'
                    }`}
                    style={{
                      backgroundColor: active && !locked ? 'var(--card-blue-bg)' : 'transparent',
                      color: locked
                        ? 'var(--ink-secondary)'
                        : active
                          ? 'var(--card-blue)'
                          : 'var(--ink-primary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {locked && <Lock className="w-3 h-3 shrink-0" />}
                      <span>{item.label}</span>
                    </span>
                    {active && !locked && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <nav
          aria-label="工作流阶段"
          className={`flex items-center text-xs font-medium min-w-0 ${
            layout.navMode === 'short' ? 'gap-2.5' : 'gap-4'
          }`}
        >
          {TOP_HEADER_NAV_ITEMS.map((item) => {
            const active = stage === item.id;
            const locked = requiresFinalizedProposal(item.id) && !hasFinalizedProposal;
            return (
              <button
                key={item.id}
                type="button"
                disabled={locked}
                title={locked ? '请先在「2. AI 方案」中生成方案' : item.label}
                onClick={() => onStageChange(item.id)}
                className={`h-12 border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1 ${
                  locked
                    ? 'border-transparent opacity-40 cursor-not-allowed'
                    : active
                      ? 'font-semibold cursor-pointer'
                      : 'border-transparent hover:opacity-100 opacity-75 cursor-pointer'
                }`}
                style={{
                  borderBottomColor: active && !locked ? 'var(--card-blue)' : 'transparent',
                  color: locked
                    ? 'var(--ink-secondary)'
                    : active
                      ? 'var(--card-blue)'
                      : 'var(--ink-secondary)',
                }}
              >
                {locked && <Lock className="w-3 h-3 shrink-0" />}
                {layout.navMode === 'short' ? item.shortLabel : item.label}
              </button>
            );
          })}
        </nav>
      )}

      {/* Zone 3: Cloud Project + Adaptive Utilities + Unified Collapsed Export */}
      <div className="flex items-center gap-1.5 shrink-0">
        {cloud.authUser ? (
          <>
            {/* Cloud Project & Sync Control (Always directly accessible) */}
            <div
              className="inline-flex items-center rounded-md border overflow-hidden"
              style={utilityButtonStyle}
            >
              <button
                type="button"
                onClick={() => cloud.setProjectsModalOpen(true)}
                title={`查看与切换云端项目（${activeProjectName}）`}
                aria-label={`查看与切换云端项目：${activeProjectName}`}
                className="h-7 px-2 text-[11px] font-medium flex items-center gap-1.5 transition-opacity hover:opacity-85 cursor-pointer max-w-[148px]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <FolderKanban
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: 'var(--card-blue)' }}
                />
                {layout.showProjectName && (
                  <span className="truncate">{activeProjectName}</span>
                )}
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
              {hasModel && (
                <button
                  type="button"
                  disabled={cloud.cloudSyncStatus === 'saving'}
                  onClick={() => void cloud.flushCloudSave()}
                  title={
                    cloud.cloudSyncStatus === 'error'
                      ? '重试云端保存'
                      : '立即同步当前工程至云端'
                  }
                  aria-label={
                    cloud.cloudSyncStatus === 'error'
                      ? '重试云端保存'
                      : '立即同步当前工程至云端'
                  }
                  className="h-7 px-1.5 border-l flex items-center justify-center transition-opacity hover:opacity-80 cursor-pointer disabled:opacity-45"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <Save className="w-3 h-3" />
                </button>
              )}
            </div>

            {!layout.foldUtilitiesToMore && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    cloud.setModelHighlightSlot(null);
                    cloud.setModelReasonHint(null);
                    cloud.setModelModalOpen(true);
                  }}
                  title="配置 AI 模型与 API Key"
                  aria-label="配置 AI 模型与 API Key"
                  className="relative h-7 px-2 rounded-md border text-[11px] font-medium flex items-center gap-1.5 transition-opacity hover:opacity-85 cursor-pointer"
                  style={utilityButtonStyle}
                >
                  <SlidersHorizontal
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--card-blue)' }}
                  />
                  {layout.showModelLabel && <span className="whitespace-nowrap">模型设置</span>}
                  {hasUnconfiguredKeyWarning && (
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
                  aria-label={`退出登录（当前账号：${cloud.authUser.email}）`}
                  className="h-7 px-2 rounded-md border text-[11px] flex items-center gap-1 transition-opacity hover:opacity-85 cursor-pointer"
                  style={{
                    ...utilityButtonStyle,
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {layout.showUserName && (
                    <span className="max-w-[72px] truncate">{cloud.authUser.name}</span>
                  )}
                  <LogOut className="w-3 h-3 shrink-0" />
                </button>
              </>
            )}
          </>
        ) : (
          <button
            type="button"
            onClick={() => {
              cloud.setAuthReasonHint(null);
              cloud.setAuthModalOpen(true);
            }}
            className="h-7 px-2.5 rounded-md border text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap transition-opacity hover:opacity-85 cursor-pointer"
            style={utilityButtonStyle}
          >
            <LogIn className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--card-blue)' }} />
            <span>{layout.exportCompact ? '登录' : '登录 / 注册'}</span>
          </button>
        )}

        {/* Theme toggle inline when utilities are not folded */}
        {!layout.foldUtilitiesToMore && (
          <button
            type="button"
            onClick={onToggleTheme}
            title={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            aria-label={appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}
            className="h-7 w-7 rounded-md border flex items-center justify-center transition-opacity hover:opacity-85 cursor-pointer"
            style={{
              ...utilityButtonStyle,
              color: 'var(--ink-secondary)',
            }}
          >
            {appTheme === 'dark' ? (
              <Sun className="w-3.5 h-3.5" />
            ) : (
              <Moon className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        {/* Unified Collapsed Export Dropdown (Low-frequency action folded by default) */}
        <div ref={exporter.exportMenuRef} className="relative flex items-center">
          <button
            type="button"
            onClick={handleToggleExportMenu}
            aria-haspopup="menu"
            aria-expanded={exporter.exportMenuOpen}
            title={`导出选项（当前推荐：${primaryExportAction.label}）`}
            aria-label="展开导出菜单"
            className={`h-7 rounded-md border text-xs font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-opacity hover:opacity-85 cursor-pointer ${
              layout.exportCompact ? 'w-7 px-0' : 'px-2'
            }`}
            style={{
              backgroundColor: exporter.exportMenuOpen
                ? 'var(--card-blue-bg)'
                : 'var(--surface-paper)',
              borderColor: exporter.exportMenuOpen
                ? 'var(--card-blue)'
                : 'var(--border-hairline)',
              color: exporter.exportMenuOpen ? 'var(--card-blue)' : 'var(--ink-primary)',
            }}
          >
            <Download
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: 'var(--card-blue)' }}
            />
            {!layout.exportCompact && (
              <>
                <span className="text-[11px]">导出</span>
                <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
              </>
            )}
          </button>

          {exporter.exportMenuOpen && (
            <div
              role="menu"
              aria-label="导出选项与数据契约"
              className="absolute right-0 top-9 z-40 w-68 max-w-[calc(100vw-24px)] rounded-lg border shadow-lg p-3 space-y-3"
              style={{
                backgroundColor: 'var(--surface-card)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            >
              {/* Primary contextual export action highlighted at top of collapsed menu */}
              <button
                type="button"
                role="menuitem"
                onClick={primaryExportAction.onClick}
                className="w-full px-2.5 py-2 rounded-md text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  {primaryExportAction.icon}
                  <span className="truncate">{primaryExportAction.label}</span>
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/15 shrink-0">
                  推荐
                </span>
              </button>

              {showDxfOptions && (
                <>
                  <div className="space-y-1.5">
                    <div
                      className="flex items-center justify-between text-[11px] font-medium"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <span>DXF 出图范围</span>
                      <span className="font-mono tabular-nums opacity-80">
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
                            className="h-6 px-1 rounded text-[10px] font-mono font-medium border transition-colors cursor-pointer flex items-center justify-center gap-0.5"
                            style={{
                              backgroundColor: selected
                                ? 'var(--card-blue-bg)'
                                : 'var(--surface-paper)',
                              borderColor: selected
                                ? 'var(--card-blue)'
                                : 'var(--border-hairline)',
                              color: selected ? 'var(--card-blue)' : 'var(--ink-secondary)',
                            }}
                          >
                            {selected && <Check className="w-2.5 h-2.5 shrink-0" />}
                            {s.code}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div
                    className="space-y-1 pt-2 border-t text-xs"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-primary)',
                    }}
                  >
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
                        className="rounded accent-blue-600"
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
                        className="rounded accent-blue-600"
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
                        className="rounded accent-blue-600"
                      />
                    </label>
                  </div>
                </>
              )}

              <div
                className="space-y-1 pt-2 border-t"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                {stage === 'render' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      exporter.setExportMenuOpen(false);
                      if (!exporter.renderExportersRef.current) {
                        showToast('请先在「2. AI 方案」中生成方案');
                        return;
                      }
                      exporter.renderExportersRef.current.downloadClayPng();
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Camera className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    保存当前视角白模底图 (.png)
                  </button>
                )}

                {stage === 'model3d' && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        exporter.setExportMenuOpen(false);
                        if (!exporter.model3dExportersRef.current) {
                          showToast('请先载入户型模型');
                          return;
                        }
                        exporter.model3dExportersRef.current.exportObj();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Box className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      导出 OBJ 模型 (.obj)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        exporter.setExportMenuOpen(false);
                        if (!exporter.model3dExportersRef.current) {
                          showToast('请先载入户型模型');
                          return;
                        }
                        exporter.model3dExportersRef.current.exportSketchUpDae();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Download
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: 'var(--card-blue)' }}
                      />
                      导出 SketchUp 模型 (.dae)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        exporter.setExportMenuOpen(false);
                        if (!exporter.model3dExportersRef.current) {
                          showToast('请先载入户型模型');
                          return;
                        }
                        exporter.model3dExportersRef.current.exportSketchUpRuby();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      下载 SketchUp 图层脚本 (.rb)
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        exporter.setExportMenuOpen(false);
                        if (!exporter.model3dExportersRef.current) {
                          showToast('请先载入户型模型');
                          return;
                        }
                        exporter.model3dExportersRef.current.capturePng();
                      }}
                      className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      <Camera className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      保存当前视角白模 PNG
                    </button>
                  </>
                )}

                {stage === 'boq' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      exporter.setExportMenuOpen(false);
                      exporter.handleDownloadBoqCsv();
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <FileText className="w-3.5 h-3.5 shrink-0 opacity-70" />
                    导出工程量 CSV
                  </button>
                )}

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    exporter.setExportMenuOpen(false);
                    exporter.handleDownloadPdf();
                  }}
                  className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <FileText
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--card-blue)' }}
                  />
                  导出矢量施工图册 (.pdf)
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    exporter.setExportMenuOpen(false);
                    exporter.handleDownloadJson();
                  }}
                  className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <FileJson className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  导出 BIM JSON
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    exporter.setExportMenuOpen(false);
                    exporter.setCodeModalOpen(true);
                  }}
                  className="w-full h-7 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <Code2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  数据与 Python 脚本
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Overflow "More" Menu (Shown only when narrow width folds secondary controls) */}
        {showMoreButton && (
          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              onClick={() => toggleLocalPopover('more')}
              aria-haspopup="menu"
              aria-expanded={localPopover === 'more'}
              title="更多菜单与设置"
              aria-label="更多菜单与设置"
              className="relative h-7 w-7 rounded-md border flex items-center justify-center transition-opacity hover:opacity-85 cursor-pointer"
              style={{
                backgroundColor:
                  localPopover === 'more' ? 'var(--card-blue-bg)' : 'var(--surface-paper)',
                borderColor:
                  localPopover === 'more' ? 'var(--card-blue)' : 'var(--border-hairline)',
                color:
                  localPopover === 'more' ? 'var(--card-blue)' : 'var(--ink-secondary)',
              }}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
              {layout.foldUtilitiesToMore && hasUnconfiguredKeyWarning && (
                <span
                  className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500"
                  title="尚未配置个人 API Key"
                />
              )}
            </button>

            {localPopover === 'more' && (
              <div
                role="menu"
                aria-label="更多选项"
                className="absolute right-0 top-9 z-40 w-56 max-w-[calc(100vw-24px)] rounded-lg border shadow-lg p-1.5 space-y-1"
                style={{
                  backgroundColor: 'var(--surface-card)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-primary)',
                }}
              >
                {hasHiddenMetric && (
                  <div
                    className="px-2 py-1 text-[11px] flex items-center justify-between border-b mb-1"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <span>当前户型</span>
                    <span className="font-mono tabular-nums">{metricText}</span>
                  </div>
                )}

                {hasHiddenMeasurementControl && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onToggleMeasurementMode();
                      setLocalPopover('none');
                    }}
                    title={
                      isMeasured
                        ? `实测精准模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换`
                        : `估算草案模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换为实测精准模式`
                    }
                    className="w-full h-8 px-2 rounded-md text-xs flex items-center justify-between gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isMeasured ? 'bg-emerald-600' : 'bg-amber-500'
                        }`}
                      />
                      <span>{isMeasured ? '精准模式' : '估算模式'}</span>
                    </span>
                    <span
                      className="text-[10px] font-mono tabular-nums"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {calibratedWallCount}/{totalWallCount}
                    </span>
                  </button>
                )}

                {layout.foldUtilitiesToMore && cloud.authUser && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setLocalPopover('none');
                      cloud.setModelHighlightSlot(null);
                      cloud.setModelReasonHint(null);
                      cloud.setModelModalOpen(true);
                    }}
                    className="w-full h-8 px-2 rounded-md text-xs flex items-center justify-between gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2">
                      <SlidersHorizontal
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: 'var(--card-blue)' }}
                      />
                      <span>模型设置</span>
                    </span>
                    {hasUnconfiguredKeyWarning && (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"
                        title="尚未配置个人 API Key"
                      />
                    )}
                  </button>
                )}

                {layout.foldUtilitiesToMore && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onToggleTheme();
                      setLocalPopover('none');
                    }}
                    className="w-full h-8 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    {appTheme === 'dark' ? (
                      <Sun className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    ) : (
                      <Moon className="w-3.5 h-3.5 shrink-0 opacity-80" />
                    )}
                    <span>{appTheme === 'dark' ? '切换浅色白图模式' : '切换深色暗房模式'}</span>
                  </button>
                )}

                {layout.foldUtilitiesToMore && cloud.authUser && (
                  <div
                    className="pt-1 mt-1 border-t space-y-0.5"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div
                      className="px-2 py-1 text-[10px] truncate"
                      style={{ color: 'var(--ink-secondary)' }}
                      title={cloud.authUser.email}
                    >
                      {cloud.authUser.name} · {cloud.authUser.email}
                    </div>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setLocalPopover('none');
                        void cloud.handleLogout();
                      }}
                      className="w-full h-8 px-2 rounded-md text-xs flex items-center gap-2 transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <LogOut className="w-3.5 h-3.5 shrink-0" />
                      <span>退出登录</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  );
};
