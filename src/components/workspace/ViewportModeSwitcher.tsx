import React from 'react';
import { Box, Columns2, Ruler, Square } from 'lucide-react';
import type { MeasurementMode } from '../../shared/bimSchema';
import type { WorkspaceViewMode } from '../../store/useViewportStore';
import { Tooltip } from '../ui/Tooltip';

export interface ViewportModeSwitcherProps {
  viewMode: WorkspaceViewMode;
  onSelectViewMode: (mode: WorkspaceViewMode) => void;
  measurementMode: MeasurementMode;
  calibratedWallCount: number;
  totalWallCount: number;
  onToggleMeasurementMode?: () => void;
}

export const ViewportModeSwitcher: React.FC<ViewportModeSwitcherProps> = ({
  viewMode,
  onSelectViewMode,
  measurementMode,
  calibratedWallCount,
  totalWallCount,
  onToggleMeasurementMode,
}) => {
  const modes: { id: WorkspaceViewMode; label: string; icon: React.ReactNode; title: string }[] = [
    {
      id: '2d',
      label: '2D 平面',
      icon: <Square className="w-3 h-3" />,
      title: '单视口 2D 施工制图画布',
    },
    {
      id: 'split_2d_3d',
      label: '2D+3D 分屏',
      icon: <Columns2 className="w-3 h-3" />,
      title: '2D 平面编辑 + 3D 实时分屏联动（拖拽暂停、松手同步）',
    },
    {
      id: 'elevation',
      label: '墙面立面',
      icon: <Ruler className="w-3 h-3" />,
      title: '展开墙面 2D 立面图，精准拖拽水电插座高度与吊顶下挂线',
    },
    {
      id: '3d',
      label: '3D 漫游',
      icon: <Box className="w-3 h-3" />,
      title: '进入完整 3D 白模与漫游工作台',
    },
  ];

  const isMeasured = measurementMode === 'measured';

  return (
    <div className="flex items-center gap-2 shrink-0">
      {/* Segmented View Mode Switcher */}
      <div
        role="group"
        aria-label="视图模式切换"
        className="inline-flex items-center p-0.5 rounded-md border"
        style={{
          backgroundColor: 'var(--surface-paper)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {modes.map((m) => {
          const active = viewMode === m.id;
          return (
            <Tooltip key={m.id} content={m.title} side="bottom">
              <button
                type="button"
                onClick={() => onSelectViewMode(m.id)}
                aria-pressed={active}
                className="h-6 px-2 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500"
                style={{
                  backgroundColor: active ? 'var(--surface-card)' : 'transparent',
                  color: active ? 'var(--card-blue)' : 'var(--ink-secondary)',
                  boxShadow: active ? '0 1px 2px rgba(0,0,0,0.06)' : undefined,
                }}
              >
                {m.icon}
                <span>{m.label}</span>
              </button>
            </Tooltip>
          );
        })}
      </div>

      {/* Dual-Track Measurement Mode Pill */}
      {totalWallCount > 0 && (
        <button
          type="button"
          onClick={onToggleMeasurementMode}
          title={
            isMeasured
              ? `实测精准模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换`
              : `估算草案模式（已校准 ${calibratedWallCount}/${totalWallCount} 面墙），点击可切换为实测精准模式`
          }
          className="hidden xl:inline-flex items-center gap-1.5 h-7 px-2 rounded-md border text-[11px] font-medium whitespace-nowrap transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-500"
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
