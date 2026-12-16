import React, { useEffect, useRef } from 'react';
import { Box, Check, ChevronDown, Columns2, Ruler, Square } from 'lucide-react';
import type { MeasurementMode } from '../../shared/bimSchema';
import type { WorkspaceViewMode } from '../../store/useViewportStore';
import { Tooltip } from '../ui/Tooltip';

export type ViewportSwitcherDensity = 'full' | 'short' | 'icon' | 'dropdown';

export interface ViewportModeSwitcherProps {
  viewMode: WorkspaceViewMode;
  onSelectViewMode: (mode: WorkspaceViewMode) => void;
  measurementMode: MeasurementMode;
  calibratedWallCount: number;
  totalWallCount: number;
  onToggleMeasurementMode?: () => void;
  density?: ViewportSwitcherDensity;
  showMeasurementPill?: boolean;
  dropdownOpen?: boolean;
  onDropdownOpenChange?: (open: boolean) => void;
}

const VIEWPORT_MODES: {
  id: WorkspaceViewMode;
  label: string;
  shortLabel: string;
  icon: React.ReactNode;
  title: string;
}[] = [
  {
    id: '2d',
    label: '2D 平面',
    shortLabel: '2D',
    icon: <Square className="w-3 h-3 shrink-0" />,
    title: '单视口 2D 施工制图画布',
  },
  {
    id: 'split_2d_3d',
    label: '2D+3D 分屏',
    shortLabel: '分屏',
    icon: <Columns2 className="w-3 h-3 shrink-0" />,
    title: '2D 平面编辑 + 3D 实时分屏联动（拖拽暂停、松手同步）',
  },
  {
    id: 'elevation',
    label: '墙面立面',
    shortLabel: '立面',
    icon: <Ruler className="w-3 h-3 shrink-0" />,
    title: '展开墙面 2D 立面图，精准拖拽水电插座高度与吊顶下挂线',
  },
  {
    id: '3d',
    label: '3D 漫游',
    shortLabel: '3D',
    icon: <Box className="w-3 h-3 shrink-0" />,
    title: '进入完整 3D 白模与漫游工作台',
  },
];

export const ViewportModeSwitcher: React.FC<ViewportModeSwitcherProps> = ({
  viewMode,
  onSelectViewMode,
  measurementMode,
  calibratedWallCount,
  totalWallCount,
  onToggleMeasurementMode,
  density = 'full',
  showMeasurementPill = true,
  dropdownOpen = false,
  onDropdownOpenChange,
}) => {
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const isMeasured = measurementMode === 'measured';
  const activeMode = VIEWPORT_MODES.find((m) => m.id === viewMode) ?? VIEWPORT_MODES[0];

  useEffect(() => {
    if (!dropdownOpen || !onDropdownOpenChange) return;
    const onPointerDown = (e: PointerEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        onDropdownOpenChange(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [dropdownOpen, onDropdownOpenChange]);

  return (
    <div className="flex items-center gap-2 shrink-0">
      {density === 'dropdown' ? (
        <div ref={dropdownRef} className="relative">
          <button
            type="button"
            onClick={() => onDropdownOpenChange?.(!dropdownOpen)}
            aria-haspopup="menu"
            aria-expanded={dropdownOpen}
            aria-label={`切换视图模式（当前：${activeMode.label}）`}
            title={`当前视图：${activeMode.label}`}
            className="h-7 px-2 rounded-md border text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500"
            style={{
              backgroundColor: 'var(--surface-paper)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--card-blue)',
            }}
          >
            {activeMode.icon}
            <span>{activeMode.shortLabel}</span>
            <ChevronDown className="w-3 h-3 opacity-70 shrink-0" />
          </button>

          {dropdownOpen && (
            <div
              role="menu"
              aria-label="视图模式切换"
              className="absolute left-0 top-9 z-40 w-52 rounded-lg border shadow-lg p-1.5 space-y-1"
              style={{
                backgroundColor: 'var(--surface-card)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-primary)',
              }}
            >
              <div
                className="px-2 py-1 text-[10px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                视图模式
              </div>
              {VIEWPORT_MODES.map((m) => {
                const active = viewMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    title={m.title}
                    onClick={() => {
                      onSelectViewMode(m.id);
                      onDropdownOpenChange?.(false);
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    style={{
                      backgroundColor: active ? 'var(--card-blue-bg)' : 'transparent',
                      color: active ? 'var(--card-blue)' : 'var(--ink-primary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-2">
                      {m.icon}
                      <span>{m.label}</span>
                    </span>
                    {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}

              {totalWallCount > 0 && onToggleMeasurementMode && (
                <div
                  className="pt-1 mt-1 border-t"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onToggleMeasurementMode();
                      onDropdownOpenChange?.(false);
                    }}
                    className="w-full h-7 px-2 rounded-md text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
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
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div
          role="group"
          aria-label="视图模式切换"
          className="inline-flex items-center p-0.5 rounded-md border"
          style={{
            backgroundColor: 'var(--surface-paper)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          {VIEWPORT_MODES.map((m) => {
            const active = viewMode === m.id;
            return (
              <Tooltip key={m.id} content={m.title} side="bottom">
                <button
                  type="button"
                  onClick={() => onSelectViewMode(m.id)}
                  aria-pressed={active}
                  aria-label={m.label}
                  className={`h-6 rounded text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500 ${
                    density === 'icon' ? 'w-6 px-0' : density === 'short' ? 'px-1.5' : 'px-2'
                  }`}
                  style={{
                    backgroundColor: active ? 'var(--surface-card)' : 'transparent',
                    color: active ? 'var(--card-blue)' : 'var(--ink-secondary)',
                    boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                  }}
                >
                  {m.icon}
                  {density === 'full' && <span>{m.label}</span>}
                  {density === 'short' && <span>{m.shortLabel}</span>}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}

      {/* Dual-Track Measurement Mode Pill */}
      {totalWallCount > 0 && showMeasurementPill && density !== 'dropdown' && (
        <button
          type="button"
          onClick={onToggleMeasurementMode}
          title={
            isMeasured
              ? `实测精准模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换`
              : `估算草案模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换为实测精准模式`
          }
          className="inline-flex items-center gap-1.5 h-7 px-2 rounded-md border text-[11px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500"
          style={{
            backgroundColor: 'var(--surface-paper)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-primary)',
          }}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              isMeasured ? 'bg-emerald-600' : 'bg-amber-500'
            }`}
          />
          <span>{isMeasured ? '精准模式' : '估算模式'}</span>
          <span
            className="text-[10px] font-mono tabular-nums"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {calibratedWallCount}/{totalWallCount}
          </span>
        </button>
      )}
    </div>
  );
};
