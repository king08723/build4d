import React, { useState } from 'react';
import { NumericCommitInput } from './ui/NumericCommitInput';
import {
  ChevronDown,
  ChevronRight,
  Lock,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import {
  DEFAULT_DOOR_HANDLE_DEPTH_MM,
  DEFAULT_DOOR_TRIM_WIDTH_MM,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  PAVING_PRESETS,
  type Beam,
  type BimDocument,
  type CeilingZone,
  type CeilingZoneKind,
  type CurtainBox,
  type DataProvenance,
  type DesignProposal,
  type FurnitureBlock,
  type HvacVent,
  type HvacVentKind,
  type LightingCircuit,
  type LuminaireKind,
  type LuminairePoint,
  type MepNode,
  type NewWall,
  type Opening,
  type PavingPatternKind,
  type PavingZone,
  type ProposalMepPoint,
  type ProposalMepPointKind,
  type RoomFinishOffset,
  type SelectedEntity,
  type ThresholdStone,
  type Wall,
  polygonAreaM2,
  wallLengthMm,
} from '../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, getBlockDefinition } from '../shared/cadBlocks';
import {
  getDefaultFinishOffsetForKind,
  inferRoomFunctionKindFromLabel,
} from '../shared/bimNormalizer';

interface RightInspectorProps {
  isOpen: boolean;
  onClose: () => void;
  darkCanvas?: boolean;
  document: BimDocument;
  activeProposal: DesignProposal | null;
  selectedEntity: SelectedEntity;
  isBaselineLocked: boolean;
  onUpdateWall: (wall: Wall) => void;
  onDeleteWall: (id: string) => void;
  onUpdateNewWall: (index: number, wall: NewWall) => void;
  onDeleteNewWall: (index: number) => void;
  onUpdateOpening: (opening: Opening) => void;
  onDeleteOpening?: (id: string) => void;
  onUpdateNewOpening: (index: number, opening: Opening) => void;
  onDeleteNewOpening: (index: number) => void;
  onUpdateBeam: (beam: Beam) => void;
  onDeleteBeam?: (id: string) => void;
  onUpdateMep: (node: MepNode) => void;
  onDeleteMep: (id: string) => void;
  onUpdateRoom?: (
    roomId: string,
    patch: {
      elevation_mm?: number;
      elevation_source?: DataProvenance;
      original_label?: string;
      finish_offset?: RoomFinishOffset;
    }
  ) => void;
  onDeleteRoom?: (roomId: string) => void;
  onUpdateFurniture: (index: number, furn: FurnitureBlock) => void;
  onDeleteFurniture: (index: number) => void;
  onUpdateMepPoint: (index: number, point: ProposalMepPoint) => void;
  onDeleteMepPoint: (index: number) => void;
  onUpdateCeilingZone?: (index: number, zone: CeilingZone) => void;
  onDeleteCeilingZone?: (index: number) => void;
  onUpdateCurtainBox?: (index: number, box: CurtainBox) => void;
  onDeleteCurtainBox?: (index: number) => void;
  onUpdateHvacVent?: (index: number, vent: HvacVent) => void;
  onDeleteHvacVent?: (index: number) => void;
  onUpdateLuminaire?: (index: number, luminaire: LuminairePoint) => void;
  onDeleteLuminaire?: (index: number) => void;
  onUpdateLightingCircuitControl?: (circuitId: string, controlType: LightingCircuit['control_type']) => void;
  onUpdatePavingZone?: (index: number, zone: PavingZone) => void;
  onOptimizePavingZone?: (index: number) => void;
  onUpdateThreshold?: (index: number, threshold: ThresholdStone) => void;
  onQuickSelectEntity?: (entity: SelectedEntity, targetSheet?: 'ceiling' | 'lighting' | 'paving') => void;
  onInsertFurnitureBlock: (blockName: string) => void;
  onUpdateMeta: (patch: Partial<BimDocument['meta']>) => void;
  onOpenWallElevation?: (wallId: string, face: 'front' | 'back') => void;
  onSolveWallLength?: (wallId: string, targetLengthMm: number, linkCorners: boolean) => void;
}

const WALL_THICKNESS_OPTIONS = [100, 120, 180, 200, 240];

const inputCls =
  'w-full h-7 px-2 text-xs font-mono tabular-nums bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600 disabled:opacity-50';
const textInputCls =
  'w-full h-7 px-2 text-xs bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600 disabled:opacity-50';
const selectCls =
  'w-full h-7 px-2 text-xs bg-slate-50/70 border border-slate-200 rounded-md text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600 disabled:opacity-50';
const labelCls = 'block text-[11px] text-slate-500 mb-1';

export const RightInspector: React.FC<RightInspectorProps> = ({
  isOpen,
  onClose,
  darkCanvas = false,
  document,
  activeProposal,
  selectedEntity,
  isBaselineLocked,
  onUpdateWall,
  onDeleteWall,
  onUpdateNewWall,
  onDeleteNewWall,
  onUpdateOpening,
  onDeleteOpening,
  onUpdateNewOpening,
  onDeleteNewOpening,
  onUpdateBeam,
  onDeleteBeam,
  onUpdateMep,
  onDeleteMep,
  onUpdateRoom,
  onDeleteRoom,
  onUpdateFurniture,
  onDeleteFurniture,
  onUpdateMepPoint,
  onDeleteMepPoint,
  onUpdateCeilingZone,
  onDeleteCeilingZone,
  onUpdateCurtainBox,
  onDeleteCurtainBox,
  onUpdateHvacVent,
  onDeleteHvacVent,
  onUpdateLuminaire,
  onDeleteLuminaire,
  onUpdateLightingCircuitControl,
  onUpdatePavingZone,
  onOptimizePavingZone,
  onUpdateThreshold,
  onQuickSelectEntity,
  onInsertFurnitureBlock,
  onUpdateMeta,
  onOpenWallElevation,
  onSolveWallLength,
}) => {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    meta: true,
    rooms: true,
    ceiling: false,
    paving: false,
    blocks: false,
  });

  const toggleSection = (key: string) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  const base = document.base_structure;

  const renderProvenanceBadge = (source?: DataProvenance) => {
    const resolved: DataProvenance = source || 'estimated';
    const meta =
      resolved === 'verified'
        ? { label: '已核实', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
        : resolved === 'extracted'
          ? { label: '已抽取', cls: 'bg-sky-50 text-sky-700 border-sky-200' }
          : { label: '估测默认', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    return (
      <span
        className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${meta.cls}`}
      >
        {meta.label}
      </span>
    );
  };

  const renderLockChip = (isManual: boolean, onToggle: () => void) => (
    <button
      type="button"
      onClick={onToggle}
      title={isManual ? '已锁定（同步保留），点击解锁' : '自动生成，点击锁定'}
      className={`h-6 px-1.5 text-[10px] font-medium rounded border flex items-center gap-1 cursor-pointer transition-colors ${
        isManual
          ? 'border-blue-300 bg-blue-50 text-blue-700'
          : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
      }`}
    >
      {isManual ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
      {isManual ? '已锁' : '自动'}
    </button>
  );

  const renderWallInspector = (wall: Wall) => {
    const len = Math.round(wallLengthMm(wall.start, wall.end));
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono text-slate-400">{wall.id}</div>
            <div className="text-xs font-semibold text-slate-900">
              {wall.is_load_bearing ? '承重墙' : '非承重墙'}
            </div>
          </div>
          {!isBaselineLocked && (
            <button
              type="button"
              onClick={() => onDeleteWall(wall.id)}
              title="删除墙体"
              className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">净长</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">{len} mm</span>
          </div>

          {!isBaselineLocked && onSolveWallLength && (
            <div className="p-2 rounded-md border border-slate-200/80 bg-slate-50/70 space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-slate-600">实测净长校准 (mm)</label>
                <span className="text-[10px] text-emerald-700">锁定墙角联动</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  key={`${wall.id}_${len}`}
                  type="number"
                  min={300}
                  max={50000}
                  step={10}
                  defaultValue={len}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const val = Number((e.target as HTMLInputElement).value);
                      if (Number.isFinite(val) && val >= 300) {
                        onSolveWallLength(wall.id, val, true);
                      }
                    }
                  }}
                  onBlur={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val) && val >= 300 && Math.abs(val - len) >= 1) {
                      onSolveWallLength(wall.id, val, true);
                    }
                  }}
                  className={inputCls}
                />
              </div>
            </div>
          )}

          {onOpenWallElevation && (
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenWallElevation(wall.id, 'front')}
                className="h-7 px-2 rounded-md border border-blue-200 bg-blue-50/70 hover:bg-blue-100/80 text-blue-700 text-[11px] font-medium cursor-pointer transition-colors"
              >
                展开正面立面
              </button>
              <button
                type="button"
                onClick={() => onOpenWallElevation(wall.id, 'back')}
                className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer transition-colors"
              >
                展开背面立面
              </button>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-medium text-slate-500">结构属性</label>
              {wall.load_bearing_source && (
                <span
                  className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                    wall.load_bearing_source === 'pixel_verified'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                      : wall.load_bearing_source === 'manual'
                        ? 'bg-slate-100 text-slate-600 border border-slate-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200/80'
                  }`}
                >
                  {wall.load_bearing_source === 'pixel_verified'
                    ? '实心像素确认'
                    : wall.load_bearing_source === 'manual'
                      ? '人工确认'
                      : 'AI 推断 · 建议复核'}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                disabled={isBaselineLocked}
                onClick={() =>
                  onUpdateWall({
                    ...wall,
                    is_load_bearing: true,
                    demolishable: false,
                    thickness: wall.thickness < 180 ? 200 : wall.thickness,
                    structural_role: wall.structural_role === 'column' ? 'column' : 'load_bearing_wall',
                    load_bearing_source: 'manual',
                    user_verified: true,
                  })
                }
                className={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer disabled:opacity-50 ${
                  wall.is_load_bearing ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                承重
              </button>
              <button
                type="button"
                disabled={isBaselineLocked}
                onClick={() =>
                  onUpdateWall({
                    ...wall,
                    is_load_bearing: false,
                    demolishable: true,
                    thickness: wall.thickness > 180 ? 120 : wall.thickness,
                    structural_role: 'partition_wall',
                    load_bearing_source: 'manual',
                    user_verified: true,
                  })
                }
                className={`py-1 text-[11px] font-medium rounded transition-colors cursor-pointer disabled:opacity-50 ${
                  !wall.is_load_bearing ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                非承重
              </button>
            </div>
            <div className="mt-2">
              <label className={labelCls}>结构角色</label>
              <select
                disabled={isBaselineLocked}
                value={
                  wall.structural_role ||
                  (wall.is_load_bearing ? 'load_bearing_wall' : 'partition_wall')
                }
                onChange={(e) => {
                  const role = e.target.value as NonNullable<Wall['structural_role']>;
                  const isLoad = role === 'load_bearing_wall' || role === 'column';
                  onUpdateWall({
                    ...wall,
                    structural_role: role,
                    is_load_bearing: isLoad,
                    demolishable: !isLoad,
                    user_verified: true,
                    load_bearing_source: 'manual',
                  });
                }}
                className={selectCls}
              >
                <option value="load_bearing_wall">承重墙 / 剪力墙</option>
                <option value="partition_wall">非承重隔墙</option>
                <option value="column">独立结构柱</option>
                <option value="balcony_railing">阳台栏板</option>
              </select>
            </div>
            {wall.is_load_bearing && wall.user_verified === false && !isBaselineLocked && (
              <button
                type="button"
                onClick={() =>
                  onUpdateWall({
                    ...wall,
                    user_verified: true,
                    load_bearing_source: 'manual',
                  })
                }
                className="mt-2 w-full h-7 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 text-[11px] font-medium cursor-pointer transition-colors"
              >
                确认承重无误（转为人工确认）
              </button>
            )}
          </div>

          <div>
            <label className={labelCls}>墙厚 (mm)</label>
            <div className="grid grid-cols-5 gap-1">
              {WALL_THICKNESS_OPTIONS.map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={isBaselineLocked}
                  onClick={() => onUpdateWall({ ...wall, thickness: t })}
                  className={`py-1 text-[11px] font-mono tabular-nums rounded border cursor-pointer disabled:opacity-50 ${
                    wall.thickness === t
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>起点 X</label>
              <NumericCommitInput
                step={10}
                disabled={isBaselineLocked}
                value={wall.start[0]}
                onCommit={(v) => onUpdateWall({ ...wall, start: [v, wall.start[1]] })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>起点 Y</label>
              <NumericCommitInput
                step={10}
                disabled={isBaselineLocked}
                value={wall.start[1]}
                onCommit={(v) => onUpdateWall({ ...wall, start: [wall.start[0], v] })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 X</label>
              <NumericCommitInput
                step={10}
                disabled={isBaselineLocked}
                value={wall.end[0]}
                onCommit={(v) => onUpdateWall({ ...wall, end: [v, wall.end[1]] })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 Y</label>
              <NumericCommitInput
                step={10}
                disabled={isBaselineLocked}
                value={wall.end[1]}
                onCommit={(v) => onUpdateWall({ ...wall, end: [wall.end[0], v] })}
                className={inputCls}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderOpeningInspector = (op: Opening) => {
    const isDoor = op.type === 'door' || op.type === 'entry_door';
    const trimWidth = op.trim_width_mm ?? (isDoor ? DEFAULT_DOOR_TRIM_WIDTH_MM : 0);
    const handleDepth = op.handle_depth_mm ?? (isDoor ? DEFAULT_DOOR_HANDLE_DEPTH_MM : 0);
    const updateVerified = (patch: Partial<Opening>) =>
      onUpdateOpening({ ...op, ...patch, source: 'verified' });

    return (
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono text-slate-400">
              {op.id} · {op.wall_id}
            </div>
            <div className="text-xs font-semibold text-slate-900">门窗洞口</div>
          </div>
          <div className="flex items-center gap-1.5">
            {renderProvenanceBadge(op.source)}
            {!isBaselineLocked && onDeleteOpening && (
              <button
                type="button"
                onClick={() => onDeleteOpening(op.id)}
                title="删除门窗洞口"
                className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>类型</label>
            <select
              value={op.type}
              onChange={(e) => updateVerified({ type: e.target.value as Opening['type'] })}
              className={selectCls}
            >
              <option value="window">普通窗</option>
              <option value="bay_window">飘窗</option>
              <option value="french_window">落地窗</option>
              <option value="door">平开门</option>
              <option value="entry_door">入户门</option>
              <option value="sliding_door">推拉门</option>
              <option value="archway">垭口</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>洞宽 (mm)</label>
              <input
                type="number"
                step={50}
                value={op.width}
                onChange={(e) => updateVerified({ width: Number(e.target.value) || 600 })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>洞高 (mm)</label>
              <input
                type="number"
                step={50}
                value={op.height}
                onChange={(e) => updateVerified({ height: Number(e.target.value) || 1500 })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>窗台高 LD</label>
              <input
                type="number"
                step={50}
                value={op.sill_height_ld}
                onChange={(e) =>
                  updateVerified({ sill_height_ld: Math.max(0, Number(e.target.value) || 0) })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>偏移 (mm)</label>
              <input
                type="number"
                step={50}
                disabled={isBaselineLocked}
                value={op.offset_from_start}
                onChange={(e) =>
                  updateVerified({
                    offset_from_start: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className={inputCls}
              />
            </div>
          </div>

          {isDoor && (
            <>
              <div>
                <label className={labelCls}>开启方向</label>
                <select
                  value={op.swing_dir || 'left_in'}
                  onChange={(e) =>
                    updateVerified({ swing_dir: e.target.value as Opening['swing_dir'] })
                  }
                  className={selectCls}
                >
                  <option value="left_in">左内开</option>
                  <option value="right_in">右内开</option>
                  <option value="left_out">左外开</option>
                  <option value="right_out">右外开</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>门套线宽 (mm)</label>
                  <input
                    type="number"
                    step={5}
                    min={0}
                    max={150}
                    value={trimWidth}
                    onChange={(e) =>
                      updateVerified({ trim_width_mm: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>把手突出 (mm)</label>
                  <input
                    type="number"
                    step={5}
                    min={0}
                    max={120}
                    value={handleDepth}
                    onChange={(e) =>
                      updateVerified({ handle_depth_mm: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className={inputCls}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  updateVerified({
                    trim_width_mm: trimWidth === 0 ? DEFAULT_DOOR_TRIM_WIDTH_MM : 0,
                  })
                }
                className={`w-full h-7 px-2 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                  trimWidth === 0
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {trimWidth === 0 ? '已设为无框隐形门 (套线 0mm)' : '一键切为无框隐形门 (0mm)'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderBeamInspector = (beam: Beam) => {
    const beamLen = Math.round(wallLengthMm(beam.start, beam.end));
    const canEditGeometry = Boolean(beam.is_custom) || !isBaselineLocked;
    return (
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono text-slate-400">
              {beam.id}
              {beam.is_custom ? ' · 补充梁' : ''}
            </div>
            <div className="text-xs font-semibold text-slate-900">结构梁</div>
          </div>
          <div className="flex items-center gap-1.5">
            {renderProvenanceBadge(beam.source)}
            {canEditGeometry && onDeleteBeam && (
              <button
                type="button"
                onClick={() => onDeleteBeam(beam.id)}
                title="删除横梁"
                className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">梁跨长度</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">{beamLen} mm</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>梁宽 LK (mm)</label>
              <input
                type="number"
                step={10}
                value={beam.width_lk}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    width_lk: Number(e.target.value) || 200,
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>梁高 LG (mm)</label>
              <input
                type="number"
                step={10}
                value={beam.height_lg}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    height_lg: Number(e.target.value) || 300,
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>起点 X</label>
              <input
                type="number"
                step={10}
                disabled={!canEditGeometry}
                value={beam.start[0]}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    start: [Number(e.target.value) || 0, beam.start[1]],
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>起点 Y</label>
              <input
                type="number"
                step={10}
                disabled={!canEditGeometry}
                value={beam.start[1]}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    start: [beam.start[0], Number(e.target.value) || 0],
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 X</label>
              <input
                type="number"
                step={10}
                disabled={!canEditGeometry}
                value={beam.end[0]}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    end: [Number(e.target.value) || 0, beam.end[1]],
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 Y</label>
              <input
                type="number"
                step={10}
                disabled={!canEditGeometry}
                value={beam.end[1]}
                onChange={(e) =>
                  onUpdateBeam({
                    ...beam,
                    end: [beam.end[0], Number(e.target.value) || 0],
                    source: 'verified',
                  })
                }
                className={inputCls}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderMepInspector = (node: MepNode) => (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-mono text-slate-400">{node.id}</div>
          <div className="text-xs font-semibold text-slate-900">原始管井 / 隐蔽节点</div>
        </div>
        <div className="flex items-center gap-1.5">
          {renderProvenanceBadge(node.source)}
          <button
            type="button"
            onClick={() => onDeleteMep(node.id)}
            title="删除管井节点"
            className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
        <div>
          <label className={labelCls}>节点类型</label>
          <select
            value={node.type}
            onChange={(e) =>
              onUpdateMep({
                ...node,
                type: e.target.value as MepNode['type'],
                source: 'verified',
              })
            }
            className={selectCls}
          >
            <option value="sewage_stack">排污立管</option>
            <option value="flue">公共烟道</option>
            <option value="water_riser">给水立管</option>
            <option value="floor_drain">地漏排水</option>
            <option value="ac_hole">外墙空调孔</option>
            <option value="gas_meter">燃气表 / 燃气立管</option>
            <option value="main_water_valve">入户总水阀</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>中心 X (mm)</label>
            <input
              type="number"
              step={10}
              value={node.center[0]}
              onChange={(e) =>
                onUpdateMep({
                  ...node,
                  center: [Number(e.target.value) || 0, node.center[1]],
                  source: 'verified',
                })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>中心 Y (mm)</label>
            <input
              type="number"
              step={10}
              value={node.center[1]}
              onChange={(e) =>
                onUpdateMep({
                  ...node,
                  center: [node.center[0], Number(e.target.value) || 0],
                  source: 'verified',
                })
              }
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>
              {node.type === 'flue' ? '半宽尺寸 (mm)' : '半径 (mm)'}
            </label>
            <input
              type="number"
              step={10}
              min={20}
              max={600}
              value={node.radius}
              onChange={(e) =>
                onUpdateMep({
                  ...node,
                  radius: Math.max(20, Math.min(600, Number(e.target.value) || 55)),
                  source: 'verified',
                })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>移位属性</label>
            <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => onUpdateMep({ ...node, movable: false, source: 'verified' })}
                className={`py-1 text-[10px] font-medium rounded transition-colors cursor-pointer ${
                  !node.movable ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                固定
              </button>
              <button
                type="button"
                onClick={() => onUpdateMep({ ...node, movable: true, source: 'verified' })}
                className={`py-1 text-[10px] font-medium rounded transition-colors cursor-pointer ${
                  node.movable ? 'bg-blue-600 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                可移
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  const renderRoomInspector = (roomId: string) => {
    const baseRoom = base.rooms.find((r) => r.id === roomId);
    const postRoom = activeProposal?.post_rooms?.find((r) => r.id === roomId);
    const linkedBaseRoom =
      baseRoom ||
      (postRoom?.base_room_ids?.length
        ? base.rooms.find((r) => r.id === postRoom.base_room_ids![0])
        : undefined);
    const label = baseRoom?.original_label || postRoom?.label || roomId;
    const elev = postRoom ? postRoom.elevation_mm : baseRoom?.elevation_mm ?? 0;
    const areaM2 = postRoom
      ? postRoom.area_m2
      : baseRoom
        ? polygonAreaM2(baseRoom.polygon)
        : 0;
    const source = postRoom?.elevation_source ?? linkedBaseRoom?.elevation_source;

    return (
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono text-slate-400">{roomId}</div>
            <div className="text-xs font-semibold text-slate-900">{label} · 空间属性</div>
          </div>
          <div className="flex items-center gap-1.5">
            {renderProvenanceBadge(source)}
            {baseRoom && !isBaselineLocked && onDeleteRoom && (
              <button
                type="button"
                onClick={() => onDeleteRoom(roomId)}
                title="删除房间"
                className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>房间名称</label>
            <input
              type="text"
              value={label}
              onChange={(e) =>
                onUpdateRoom?.(roomId, {
                  original_label: e.target.value,
                })
              }
              placeholder="例如：主卧 / 客厅 / 书房"
              className={textInputCls}
            />
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">套内面积</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              {areaM2.toFixed(2)} m²
            </span>
          </div>

          {baseRoom && !isBaselineLocked && (
            <div className="rounded-md bg-slate-50 border border-slate-200/80 px-2 py-1.5 text-[10px] text-slate-600 leading-relaxed">
              轮廓顶点：<span className="font-mono font-semibold text-slate-800">{baseRoom.polygon.length}</span> 个。画布可直接拖动顶点、点击边中点 <span className="font-mono font-semibold">+</span> 加点、双击或右键顶点删点。
            </div>
          )}

          <div>
            <label className={labelCls}>地面相对标高 elevation_mm (mm)</label>
            <input
              type="number"
              step={5}
              min={-500}
              max={500}
              value={elev}
              onChange={(e) => {
                const nextVal = Number(e.target.value);
                if (!Number.isFinite(nextVal)) return;
                onUpdateRoom?.(roomId, {
                  elevation_mm: Math.round(nextVal),
                  elevation_source: 'verified',
                });
              }}
              className={inputCls}
            />
            <div className="mt-1.5 grid grid-cols-4 gap-1">
              {[-40, -20, 0, 120].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() =>
                    onUpdateRoom?.(roomId, {
                      elevation_mm: preset,
                      elevation_source: 'verified',
                    })
                  }
                  className={`py-1 text-[10px] font-mono rounded border cursor-pointer ${
                    elev === preset
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {preset > 0 ? `+${preset}` : preset}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[10px] text-slate-500 leading-relaxed">
              负值表示下沉（如卫生间 -20、阳台 -40），正值表示抬高地台。修改后自动升级为已核实并同步 3D 地面与铺贴。
            </p>
          </div>

          {(() => {
            const roomKind = postRoom?.function_kind ?? inferRoomFunctionKindFromLabel(label);
            const currentFinish: RoomFinishOffset =
              postRoom?.finish_offset ??
              linkedBaseRoom?.finish_offset ??
              getDefaultFinishOffsetForKind(roomKind, document.meta.floor_buildup_mm);

            const updateFinish = (patch: Partial<RoomFinishOffset>) => {
              onUpdateRoom?.(roomId, {
                finish_offset: {
                  ...currentFinish,
                  ...patch,
                  source: 'verified',
                },
              });
            };

            return (
              <div className="space-y-2 border-t border-slate-200/80 pt-2.5">
                <div className="flex items-center justify-between">
                  <label className={labelCls}>完成面构造厚度 (mm)</label>
                  {renderProvenanceBadge(currentFinish.source)}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <span className="block text-[10px] text-slate-500 mb-0.5">单面墙厚</span>
                    <input
                      type="number"
                      min={0}
                      max={200}
                      step={5}
                      value={currentFinish.wall_mm}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v)) return;
                        updateFinish({ wall_mm: Math.max(0, Math.min(200, Math.round(v))) });
                      }}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-500 mb-0.5">地面抬高</span>
                    <input
                      type="number"
                      min={0}
                      max={300}
                      step={5}
                      value={currentFinish.floor_mm}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v)) return;
                        updateFinish({ floor_mm: Math.max(0, Math.min(300, Math.round(v))) });
                      }}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <span className="block text-[10px] text-slate-500 mb-0.5">顶面下挂</span>
                    <input
                      type="number"
                      min={0}
                      max={800}
                      step={10}
                      value={currentFinish.ceiling_mm}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isFinite(v)) return;
                        updateFinish({ ceiling_mm: Math.max(0, Math.min(800, Math.round(v))) });
                      }}
                      className={inputCls}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { label: '厨卫贴砖', wall_mm: 35, floor_mm: 45, ceiling_mm: 260 },
                    { label: '客餐地砖', wall_mm: 15, floor_mm: 45, ceiling_mm: 0 },
                    { label: '卧室地板', wall_mm: 15, floor_mm: 25, ceiling_mm: 0 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        updateFinish({
                          wall_mm: preset.wall_mm,
                          floor_mm: preset.floor_mm,
                          ceiling_mm: preset.ceiling_mm,
                        })
                      }
                      className="py-1 text-[10px] rounded border bg-white text-slate-600 border-slate-200 hover:bg-slate-50 cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-slate-500 leading-relaxed">
                  统一审核引擎自动按「毛坯净尺寸 - 完成面厚度」校核过道净宽与电器侧缝（如厨卫贴砖单面内缩 35mm）。
                </p>
              </div>
            );
          })()}
        </div>
      </div>
    );
  };

  const renderFurnitureInspector = (furn: FurnitureBlock, index: number) => {
    const def = getBlockDefinition(furn.block_name);
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono text-slate-400 truncate">{furn.block_name}</div>
            <div className="text-xs font-semibold text-slate-900 truncate">{def.label}</div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteFurniture(index)}
            title="删除图块"
            className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-slate-500">旋转</span>
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-mono tabular-nums text-slate-900">{furn.rotation_deg}°</span>
              <button
                type="button"
                onClick={() =>
                  onUpdateFurniture(index, { ...furn, rotation_deg: (furn.rotation_deg + 90) % 360 })
                }
                className="h-6 px-2 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded flex items-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3 h-3" />
                +90°
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>X (mm)</label>
              <NumericCommitInput
                step={50}
                value={furn.insert_point[0]}
                onCommit={(v) =>
                  onUpdateFurniture(index, {
                    ...furn,
                    insert_point: [v, furn.insert_point[1]],
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Y (mm)</label>
              <NumericCommitInput
                step={50}
                value={furn.insert_point[1]}
                onCommit={(v) =>
                  onUpdateFurniture(index, {
                    ...furn,
                    insert_point: [furn.insert_point[0], v],
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>宽 W</label>
              <NumericCommitInput
                min={300}
                max={6000}
                step={50}
                value={furn.width}
                onCommit={(v) => onUpdateFurniture(index, { ...furn, width: v })}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>深 D</label>
              <NumericCommitInput
                min={300}
                max={6000}
                step={50}
                value={furn.depth}
                onCommit={(v) => onUpdateFurniture(index, { ...furn, depth: v })}
                className={inputCls}
              />
            </div>
          </div>

          {(def.clearanceZone || def.utilityNeeds) && (
            <div className="pt-2.5 border-t border-slate-200/80 space-y-1 text-[11px]">
              {def.clearanceZone && (
                <div className="flex items-center justify-between text-slate-500">
                  <span>{def.clearanceZone.label}</span>
                  <span className="font-mono tabular-nums text-slate-800">
                    前 {def.clearanceZone.frontMm}
                    {def.clearanceZone.sideMm ? ` / 侧 ${def.clearanceZone.sideMm}` : ''} mm
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresDrain && (
                <div className="flex items-center justify-between text-slate-500">
                  <span>排水限距</span>
                  <span className="font-mono tabular-nums text-slate-800">
                    ≤ {def.utilityNeeds.maxDrainDistMm || 3500} mm
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresFlue && (
                <div className="flex items-center justify-between text-slate-500">
                  <span>烟道限距</span>
                  <span className="font-mono tabular-nums text-slate-800">
                    ≤ {def.utilityNeeds.maxFlueDistMm || 3500} mm
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresWater && (
                <div className="text-slate-500">给水：预留冷/热角阀</div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderMepPointInspector = (mp: ProposalMepPoint, index: number) => {
    const elevationPresets = [0, 300, 500, 1100, 1300, 2100];
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono text-slate-400">
              {mp.id} · {mp.source === 'auto' ? '自动' : '手动'}
            </div>
            <div className="text-xs font-semibold text-slate-900">
              {mp.system === 'electrical' ? '强弱电点位' : '给排水点位'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteMepPoint(index)}
            title="删除点位"
            className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>类型</label>
            <select
              value={mp.kind}
              onChange={(e) => {
                const nextKind = e.target.value as ProposalMepPointKind;
                const prevMeta = MEP_POINT_META[mp.kind];
                const nextMeta = MEP_POINT_META[nextKind];
                onUpdateMepPoint(index, {
                  ...mp,
                  kind: nextKind,
                  system: nextMeta.system,
                  elevation_mm: nextMeta.defaultElevationMm,
                  label: mp.label === prevMeta.label ? nextMeta.label : mp.label,
                  circuit_note: nextMeta.defaultNote,
                  source: 'manual',
                });
              }}
              className={selectCls}
            >
              {(Object.keys(MEP_POINT_META) as ProposalMepPointKind[]).map((k) => (
                <option key={k} value={k}>
                  {MEP_POINT_META[k].label} ({MEP_POINT_META[k].shortCode})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelCls}>标注</label>
            <input
              type="text"
              value={mp.label}
              onChange={(e) => onUpdateMepPoint(index, { ...mp, label: e.target.value, source: 'manual' })}
              className={textInputCls}
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] text-slate-500">标高 H (mm)</label>
              <span className="text-[11px] font-mono tabular-nums text-slate-800">H+{mp.elevation_mm}</span>
            </div>
            <NumericCommitInput
              step={50}
              min={0}
              max={2800}
              value={mp.elevation_mm}
              onCommit={(v) =>
                onUpdateMepPoint(index, {
                  ...mp,
                  elevation_mm: v,
                  source: 'manual',
                })
              }
              className={`${inputCls} mb-1.5`}
            />
            <div className="grid grid-cols-3 gap-1">
              {elevationPresets.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => onUpdateMepPoint(index, { ...mp, elevation_mm: h, source: 'manual' })}
                  className={`py-0.5 text-[10px] font-mono tabular-nums rounded border cursor-pointer ${
                    mp.elevation_mm === h
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  H+{h}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>X (mm)</label>
              <NumericCommitInput
                step={10}
                value={mp.position[0]}
                onCommit={(v) =>
                  onUpdateMepPoint(index, {
                    ...mp,
                    position: [v, mp.position[1]],
                    source: 'manual',
                  })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Y (mm)</label>
              <NumericCommitInput
                step={10}
                value={mp.position[1]}
                onCommit={(v) =>
                  onUpdateMepPoint(index, {
                    ...mp,
                    position: [mp.position[0], v],
                    source: 'manual',
                  })
                }
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <div>
              <label className={labelCls}>回路</label>
              <input
                type="text"
                value={mp.circuit_code || ''}
                onChange={(e) =>
                  onUpdateMepPoint(index, { ...mp, circuit_code: e.target.value, source: 'manual' })
                }
                placeholder="N2"
                className={inputCls}
              />
            </div>
            <div className="col-span-2">
              <label className={labelCls}>施工备注</label>
              <input
                type="text"
                value={mp.circuit_note || ''}
                onChange={(e) =>
                  onUpdateMepPoint(index, { ...mp, circuit_note: e.target.value, source: 'manual' })
                }
                placeholder="16A / 左热右冷"
                className={textInputCls}
              />
            </div>
          </div>

          {mp.safety_warning && (
            <div className="p-2 rounded-md bg-amber-50 border border-amber-200/80 text-[11px] text-amber-800">
              {mp.safety_warning}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderNewWallInspector = (nw: NewWall, index: number) => {
    const len = Math.round(wallLengthMm(nw.start, nw.end));
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono text-slate-400">{nw.id || `nw_${index + 1}`}</div>
            <div className="text-xs font-semibold text-slate-900">新建隔墙</div>
          </div>
          <button
            type="button"
            onClick={() => onDeleteNewWall(index)}
            title="删除新建墙"
            className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">净长</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">{len} mm</span>
          </div>

          {onOpenWallElevation && (
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => onOpenWallElevation(nw.id || `nw_${index + 1}`, 'front')}
                className="h-7 px-2 rounded-md border border-blue-200 bg-blue-50/70 hover:bg-blue-100/80 text-blue-700 text-[11px] font-medium cursor-pointer transition-colors"
              >
                展开正面立面
              </button>
              <button
                type="button"
                onClick={() => onOpenWallElevation(nw.id || `nw_${index + 1}`, 'back')}
                className="h-7 px-2 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-medium cursor-pointer transition-colors"
              >
                展开背面立面
              </button>
            </div>
          )}

          <div>
            <label className={labelCls}>材质</label>
            <select
              value={nw.material}
              onChange={(e) =>
                onUpdateNewWall(index, { ...nw, material: e.target.value as NewWall['material'] })
              }
              className={selectCls}
            >
              <option value="light_brick">轻质砖墙</option>
              <option value="gypsum_board">石膏板隔墙</option>
              <option value="glass_partition">玻璃隔断</option>
            </select>
          </div>

          <div>
            <label className={labelCls}>墙厚 (mm)</label>
            <div className="grid grid-cols-4 gap-1">
              {[100, 120, 180, 200].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onUpdateNewWall(index, { ...nw, thickness: t })}
                  className={`py-1 text-[11px] font-mono tabular-nums rounded border cursor-pointer ${
                    nw.thickness === t
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>起点 X</label>
              <input
                type="number"
                step={50}
                value={nw.start[0]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, start: [Number(e.target.value) || 0, nw.start[1]] })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>起点 Y</label>
              <input
                type="number"
                step={50}
                value={nw.start[1]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, start: [nw.start[0], Number(e.target.value) || 0] })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 X</label>
              <input
                type="number"
                step={50}
                value={nw.end[0]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, end: [Number(e.target.value) || 0, nw.end[1]] })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>终点 Y</label>
              <input
                type="number"
                step={50}
                value={nw.end[1]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, end: [nw.end[0], Number(e.target.value) || 0] })
                }
                className={inputCls}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderNewOpeningInspector = (op: Opening, index: number) => {
    const isSwingDoor = op.type === 'door' || op.type === 'entry_door';
    const trimWidth = op.trim_width_mm ?? (isSwingDoor ? DEFAULT_DOOR_TRIM_WIDTH_MM : 0);
    const handleDepth = op.handle_depth_mm ?? (isSwingDoor ? DEFAULT_DOOR_HANDLE_DEPTH_MM : 0);
    const updateVerified = (patch: Partial<Opening>) =>
      onUpdateNewOpening(index, { ...op, ...patch, source: 'verified' });

    return (
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[10px] font-mono text-slate-400">
              {op.id} · {op.wall_id}
            </div>
            <div className="text-xs font-semibold text-slate-900">新开门洞</div>
          </div>
          <div className="flex items-center gap-1.5">
            {renderProvenanceBadge(op.source)}
            <button
              type="button"
              onClick={() => onDeleteNewOpening(index)}
              title="删除门洞"
              className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>类型</label>
            <select
              value={op.type}
              onChange={(e) => {
                const nextType = e.target.value as Opening['type'];
                updateVerified({
                  type: nextType,
                  width: nextType === 'sliding_door' ? Math.max(1200, op.width) : Math.min(1000, op.width),
                  swing_dir: nextType === 'door' ? op.swing_dir || 'left_in' : null,
                });
              }}
              className={selectCls}
            >
              <option value="door">平开门</option>
              <option value="sliding_door">推拉门</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>门宽 (mm)</label>
              <input
                type="number"
                step={50}
                value={op.width}
                onChange={(e) =>
                  updateVerified({ width: Math.max(600, Number(e.target.value) || 850) })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>门高 (mm)</label>
              <input
                type="number"
                step={50}
                value={op.height}
                onChange={(e) =>
                  updateVerified({ height: Math.max(1800, Number(e.target.value) || 2100) })
                }
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>偏移 (mm)</label>
              <input
                type="number"
                step={50}
                value={op.offset_from_start}
                onChange={(e) =>
                  updateVerified({ offset_from_start: Math.max(0, Number(e.target.value) || 0) })
                }
                className={inputCls}
              />
            </div>
          </div>

          {isSwingDoor && (
            <>
              <div>
                <label className={labelCls}>开启方向</label>
                <select
                  value={op.swing_dir || 'left_in'}
                  onChange={(e) =>
                    updateVerified({ swing_dir: e.target.value as Opening['swing_dir'] })
                  }
                  className={selectCls}
                >
                  <option value="left_in">左内开</option>
                  <option value="right_in">右内开</option>
                  <option value="left_out">左外开</option>
                  <option value="right_out">右外开</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className={labelCls}>门套线宽 (mm)</label>
                  <input
                    type="number"
                    step={5}
                    min={0}
                    max={150}
                    value={trimWidth}
                    onChange={(e) =>
                      updateVerified({ trim_width_mm: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>把手突出 (mm)</label>
                  <input
                    type="number"
                    step={5}
                    min={0}
                    max={120}
                    value={handleDepth}
                    onChange={(e) =>
                      updateVerified({ handle_depth_mm: Math.max(0, Number(e.target.value) || 0) })
                    }
                    className={inputCls}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  updateVerified({
                    trim_width_mm: trimWidth === 0 ? DEFAULT_DOOR_TRIM_WIDTH_MM : 0,
                  })
                }
                className={`w-full h-7 px-2 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                  trimWidth === 0
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {trimWidth === 0 ? '已设为无框隐形门 (套线 0mm)' : '一键切为无框隐形门 (0mm)'}
              </button>
            </>
          )}
        </div>
      </div>
    );
  };

  const renderCeilingZoneInspector = (zone: CeilingZone, index: number) => {
    const netRawHeight =
      (document.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM) -
      (document.meta.floor_buildup_mm ?? DEFAULT_FLOOR_BUILDUP_MM);
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono text-slate-400">{zone.id} · A-06</div>
            <div className="text-xs font-semibold text-slate-900 truncate">{zone.room_label}</div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {renderLockChip(zone.source === 'manual', () =>
              onUpdateCeilingZone?.(index, {
                ...zone,
                source: zone.source === 'manual' ? 'auto' : 'manual',
              })
            )}
            {onDeleteCeilingZone && (
              <button
                type="button"
                onClick={() => onDeleteCeilingZone(index)}
                title="删除吊顶区"
                className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>吊顶形式</label>
            <select
              value={zone.kind}
              onChange={(e) => {
                const kind = e.target.value as CeilingZoneKind;
                const defaultDrop =
                  kind === 'perimeter_hvac' ? 320 : kind === 'wet_aluminum' ? 300 : kind === 'beam_wrap' ? 260 : 120;
                const defaultMat =
                  kind === 'perimeter_hvac'
                    ? '轻钢龙骨耐水石膏板空调边吊'
                    : kind === 'wet_aluminum'
                      ? '蜂窝大板/铝扣板防潮吊顶'
                      : kind === 'beam_wrap'
                        ? '轻钢龙骨石膏板包梁平顶'
                        : '轻钢龙骨双层石膏板无主灯平顶';
                onUpdateCeilingZone?.(index, {
                  ...zone,
                  kind,
                  drop_mm: defaultDrop,
                  finish_elevation_mm: Math.max(2000, netRawHeight - defaultDrop),
                  material_label: defaultMat,
                });
              }}
              className={selectCls}
            >
              <option value="flat_main">无主灯平顶</option>
              <option value="perimeter_hvac">空调边吊</option>
              <option value="beam_wrap">包梁吊顶</option>
              <option value="wet_aluminum">厨卫铝扣板</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>下吊 (mm)</label>
              <input
                type="number"
                step={20}
                min={0}
                max={800}
                value={zone.drop_mm}
                onChange={(e) => {
                  const drop = Math.max(0, Math.min(800, Number(e.target.value) || 0));
                  onUpdateCeilingZone?.(index, {
                    ...zone,
                    drop_mm: drop,
                    finish_elevation_mm: Math.max(2000, netRawHeight - drop),
                  });
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>净高 H+</label>
              <input
                type="number"
                step={20}
                min={2000}
                max={3600}
                value={zone.finish_elevation_mm}
                onChange={(e) => {
                  const elev = Math.max(2000, Number(e.target.value) || 2400);
                  onUpdateCeilingZone?.(index, {
                    ...zone,
                    finish_elevation_mm: elev,
                    drop_mm: Math.max(0, netRawHeight - elev),
                  });
                }}
                className={inputCls}
              />
            </div>
          </div>

          <div className="grid grid-cols-5 gap-1">
            {[80, 120, 200, 280, 320].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() =>
                  onUpdateCeilingZone?.(index, {
                    ...zone,
                    drop_mm: d,
                    finish_elevation_mm: Math.max(2000, netRawHeight - d),
                  })
                }
                className={`py-0.5 text-[10px] font-mono tabular-nums rounded border cursor-pointer ${
                  zone.drop_mm === d
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                -{d}
              </button>
            ))}
          </div>

          <div>
            <label className={labelCls}>房间名称</label>
            <input
              type="text"
              value={zone.room_label}
              onChange={(e) => onUpdateCeilingZone?.(index, { ...zone, room_label: e.target.value })}
              className={textInputCls}
            />
          </div>

          <div>
            <label className={labelCls}>材质工艺</label>
            <input
              type="text"
              value={zone.material_label}
              onChange={(e) => onUpdateCeilingZone?.(index, { ...zone, material_label: e.target.value })}
              className={textInputCls}
            />
          </div>
        </div>
      </div>
    );
  };

  const renderCurtainBoxInspector = (cb: CurtainBox, index: number) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono text-slate-400">{cb.id} · A-06</div>
          <div className="text-xs font-semibold text-slate-900 truncate">{cb.label}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {renderLockChip(cb.source === 'manual', () =>
            onUpdateCurtainBox?.(index, {
              ...cb,
              source: cb.source === 'manual' ? 'auto' : 'manual',
            })
          )}
          {onDeleteCurtainBox && (
            <button
              type="button"
              onClick={() => onDeleteCurtainBox(index)}
              title="删除窗帘盒"
              className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
        <div>
          <label className={labelCls}>轨道</label>
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() =>
                onUpdateCurtainBox?.(index, {
                  ...cb,
                  motorized: false,
                  width_mm: 200,
                  label: '暗藏窗帘盒 W=200',
                })
              }
              className={`py-1 text-[11px] font-medium rounded cursor-pointer ${
                !cb.motorized ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
              }`}
            >
              手动 200
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateCurtainBox?.(index, {
                  ...cb,
                  motorized: true,
                  width_mm: 250,
                  label: '电动双轨窗帘盒 W=250',
                })
              }
              className={`py-1 text-[11px] font-medium rounded cursor-pointer ${
                cb.motorized ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
              }`}
            >
              电动 250
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>宽 W</label>
            <input
              type="number"
              step={10}
              min={120}
              max={350}
              value={cb.width_mm}
              onChange={(e) => {
                const w = Math.max(120, Number(e.target.value) || 200);
                onUpdateCurtainBox?.(index, {
                  ...cb,
                  width_mm: w,
                  label: `${cb.motorized ? '电动双轨窗帘盒' : '暗藏窗帘盒'} W=${w}`,
                });
              }}
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>长 L</label>
            <input
              type="number"
              step={50}
              min={400}
              value={cb.length_mm}
              onChange={(e) =>
                onUpdateCurtainBox?.(index, { ...cb, length_mm: Math.max(400, Number(e.target.value) || 1200) })
              }
              className={inputCls}
            />
          </div>
        </div>

        <div>
          <label className={labelCls}>标注</label>
          <input
            type="text"
            value={cb.label}
            onChange={(e) => onUpdateCurtainBox?.(index, { ...cb, label: e.target.value })}
            className={textInputCls}
          />
        </div>
      </div>
    </div>
  );

  const renderHvacVentInspector = (hv: HvacVent, index: number) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono text-slate-400">{hv.id} · A-06</div>
          <div className="text-xs font-semibold text-slate-900 truncate">{hv.label}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {renderLockChip(hv.source === 'manual', () =>
            onUpdateHvacVent?.(index, {
              ...hv,
              source: hv.source === 'manual' ? 'auto' : 'manual',
            })
          )}
          {onDeleteHvacVent && (
            <button
              type="button"
              onClick={() => onDeleteHvacVent(index)}
              title="删除风口"
              className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
        <div>
          <label className={labelCls}>类型</label>
          <select
            value={hv.kind}
            onChange={(e) => {
              const kind = e.target.value as HvacVentKind;
              const meta = HVAC_VENT_META[kind];
              onUpdateHvacVent?.(index, {
                ...hv,
                kind,
                width_mm: meta.defaultWidthMm,
                depth_mm: meta.defaultDepthMm,
                label: meta.label,
              });
            }}
            className={selectCls}
          >
            {(Object.keys(HVAC_VENT_META) as HvacVentKind[]).map((k) => (
              <option key={k} value={k}>
                {HVAC_VENT_META[k].label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={labelCls}>标注</label>
          <input
            type="text"
            value={hv.label}
            onChange={(e) => onUpdateHvacVent?.(index, { ...hv, label: e.target.value })}
            className={textInputCls}
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>长 (mm)</label>
            <input
              type="number"
              step={50}
              min={150}
              max={2400}
              value={hv.width_mm}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, width_mm: Math.max(150, Number(e.target.value) || 450) })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>宽 (mm)</label>
            <input
              type="number"
              step={10}
              min={100}
              max={800}
              value={hv.depth_mm}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, depth_mm: Math.max(100, Number(e.target.value) || 180) })
              }
              className={inputCls}
            />
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-[11px] text-slate-500">旋转</span>
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-mono tabular-nums text-slate-900">{hv.rotation_deg}°</span>
            <button
              type="button"
              onClick={() => onUpdateHvacVent?.(index, { ...hv, rotation_deg: (hv.rotation_deg + 90) % 360 })}
              className="h-6 px-2 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded flex items-center gap-1 cursor-pointer"
            >
              <RotateCw className="w-3 h-3" />
              +90°
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>X (mm)</label>
            <input
              type="number"
              step={50}
              value={Math.round(hv.center[0])}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, center: [Number(e.target.value) || 0, hv.center[1]] })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>Y (mm)</label>
            <input
              type="number"
              step={50}
              value={Math.round(hv.center[1])}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, center: [hv.center[0], Number(e.target.value) || 0] })
              }
              className={inputCls}
            />
          </div>
        </div>
      </div>
    </div>
  );

  const renderLuminaireInspector = (lt: LuminairePoint, index: number) => {
    const circuits = activeProposal?.ceiling_plan?.circuits || [];
    const currentCircuit = circuits.find((c) => c.id === lt.circuit_id);
    const nextNewCircuitId = `C${circuits.length + 1}`;
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[10px] font-mono text-slate-400">{lt.id} · A-07</div>
            <div className="text-xs font-semibold text-slate-900 truncate">{lt.label}</div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {renderLockChip(lt.source === 'manual', () =>
              onUpdateLuminaire?.(index, {
                ...lt,
                source: lt.source === 'manual' ? 'auto' : 'manual',
              })
            )}
            {onDeleteLuminaire && (
              <button
                type="button"
                onClick={() => onDeleteLuminaire(index)}
                title="删除灯具"
                className="w-6 h-6 flex items-center justify-center text-slate-400 hover:text-red-600 rounded hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
          <div>
            <label className={labelCls}>类型</label>
            <select
              value={lt.kind}
              onChange={(e) => {
                const kind = e.target.value as LuminaireKind;
                const meta = LUMINAIRE_META[kind];
                onUpdateLuminaire?.(index, {
                  ...lt,
                  kind,
                  label: meta.label,
                  watt_spec: meta.defaultWattSpec,
                  end_position:
                    kind === 'linear_strip'
                      ? lt.end_position || [lt.position[0] + 1200, lt.position[1]]
                      : undefined,
                });
              }}
              className={selectCls}
            >
              {(Object.keys(LUMINAIRE_META) as LuminaireKind[]).map((k) => (
                <option key={k} value={k}>
                  {LUMINAIRE_META[k].label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>名称</label>
              <input
                type="text"
                value={lt.label}
                onChange={(e) => onUpdateLuminaire?.(index, { ...lt, label: e.target.value })}
                className={textInputCls}
              />
            </div>
            <div>
              <label className={labelCls}>功率色温</label>
              <input
                type="text"
                value={lt.watt_spec}
                onChange={(e) => onUpdateLuminaire?.(index, { ...lt, watt_spec: e.target.value })}
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>灯控回路</label>
            <div className="flex gap-1">
              <select
                value={lt.circuit_id}
                onChange={(e) => onUpdateLuminaire?.(index, { ...lt, circuit_id: e.target.value })}
                className={`flex-1 ${selectCls} font-mono`}
              >
                {circuits.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id} · {c.room_label}
                  </option>
                ))}
                {!circuits.some((c) => c.id === lt.circuit_id) && (
                  <option value={lt.circuit_id}>{lt.circuit_id}</option>
                )}
              </select>
              <button
                type="button"
                onClick={() => onUpdateLuminaire?.(index, { ...lt, circuit_id: nextNewCircuitId })}
                title={`新建回路 ${nextNewCircuitId}`}
                className="h-7 px-2 text-[11px] font-mono font-medium rounded-md border border-slate-200 hover:bg-slate-50 cursor-pointer shrink-0"
              >
                +{nextNewCircuitId}
              </button>
            </div>
          </div>

          {currentCircuit && onUpdateLightingCircuitControl && (
            <div>
              <label className={labelCls}>{currentCircuit.id} 控制方式</label>
              <div className="grid grid-cols-3 gap-0.5 p-0.5 bg-slate-100 rounded-md">
                {(
                  [
                    { id: '1-way', label: '单控' },
                    { id: '2-way', label: '双控' },
                    { id: '3-way', label: '三控' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateLightingCircuitControl(currentCircuit.id, opt.id)}
                    className={`py-1 text-[11px] font-medium rounded cursor-pointer ${
                      currentCircuit.control_type === opt.id
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelCls}>X (mm)</label>
              <input
                type="number"
                step={50}
                value={Math.round(lt.position[0])}
                onChange={(e) => {
                  const nx = Number(e.target.value) || 0;
                  const dx = nx - lt.position[0];
                  onUpdateLuminaire?.(index, {
                    ...lt,
                    position: [nx, lt.position[1]],
                    end_position: lt.end_position
                      ? [lt.end_position[0] + dx, lt.end_position[1]]
                      : undefined,
                  });
                }}
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Y (mm)</label>
              <input
                type="number"
                step={50}
                value={Math.round(lt.position[1])}
                onChange={(e) => {
                  const ny = Number(e.target.value) || 0;
                  const dy = ny - lt.position[1];
                  onUpdateLuminaire?.(index, {
                    ...lt,
                    position: [lt.position[0], ny],
                    end_position: lt.end_position
                      ? [lt.end_position[0], lt.end_position[1] + dy]
                      : undefined,
                  });
                }}
                className={inputCls}
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderPavingZoneInspector = (pz: PavingZone, index: number) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono text-slate-400">{pz.id} · A-08</div>
          <div className="text-xs font-semibold text-slate-900 truncate">{pz.room_label}</div>
        </div>
        {renderLockChip(pz.source === 'manual', () =>
          onUpdatePavingZone?.(index, {
            ...pz,
            source: pz.source === 'manual' ? 'auto' : 'manual',
          })
        )}
      </div>

      <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
        <div>
          <label className={labelCls}>常用规格</label>
          <div className="space-y-1">
            {PAVING_PRESETS.map((preset) => {
              const active =
                pz.material === preset.material &&
                pz.tile_width_mm === preset.tile_width_mm &&
                pz.tile_height_mm === preset.tile_height_mm &&
                pz.pattern === preset.pattern;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    onUpdatePavingZone?.(index, {
                      ...pz,
                      material: preset.material,
                      material_label: preset.material_label,
                      pattern: preset.pattern,
                      tile_width_mm: preset.tile_width_mm,
                      tile_height_mm: preset.tile_height_mm,
                      grout_mm: preset.grout_mm,
                    })
                  }
                  className={`w-full px-2 py-1.5 rounded-md border text-left text-[11px] transition-colors cursor-pointer ${
                    active
                      ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                      : 'border-slate-200/80 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className={labelCls}>铺贴方式</label>
          <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-100 rounded-md">
            {(
              [
                { id: 'straight', label: '正铺' },
                { id: 'staggered', label: '工字拼' },
              ] as { id: PavingPatternKind; label: string }[]
            ).map((pat) => (
              <button
                key={pat.id}
                type="button"
                onClick={() => onUpdatePavingZone?.(index, { ...pz, pattern: pat.id })}
                className={`py-1 text-[11px] font-medium rounded cursor-pointer ${
                  pz.pattern === pat.id ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
                }`}
              >
                {pat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelCls}>宽 (mm)</label>
            <input
              type="number"
              step={50}
              min={100}
              max={2400}
              value={pz.tile_width_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, {
                  ...pz,
                  tile_width_mm: Math.max(100, Number(e.target.value) || 600),
                })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>长 (mm)</label>
            <input
              type="number"
              step={50}
              min={100}
              max={2400}
              value={pz.tile_height_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, {
                  ...pz,
                  tile_height_mm: Math.max(100, Number(e.target.value) || 600),
                })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>留缝 (mm)</label>
            <input
              type="number"
              step={0.5}
              min={0}
              max={10}
              value={pz.grout_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, { ...pz, grout_mm: Math.max(0, Number(e.target.value) || 0) })
              }
              className={inputCls}
            />
          </div>
          <div>
            <label className={labelCls}>高差 (mm)</label>
            <input
              type="number"
              step={5}
              min={-50}
              max={50}
              value={pz.elevation_offset_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, { ...pz, elevation_offset_mm: Number(e.target.value) || 0 })
              }
              className={inputCls}
            />
          </div>
        </div>

        <div>
          <label className={labelCls}>材质标注</label>
          <input
            type="text"
            value={pz.material_label}
            onChange={(e) => onUpdatePavingZone?.(index, { ...pz, material_label: e.target.value })}
            className={textInputCls}
          />
        </div>

        {onOptimizePavingZone && (
          <button
            type="button"
            onClick={() => onOptimizePavingZone(index)}
            className="w-full h-7 px-2.5 text-[11px] font-medium rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-blue-600" />
            优化起铺点
          </button>
        )}

        <div className="pt-2 border-t border-slate-200/80 space-y-1 text-[11px] font-mono tabular-nums">
          <div className="flex justify-between">
            <span className="font-sans text-slate-500">面积</span>
            <span className="text-slate-900">{pz.area_m2} m²</span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-slate-500">整 / 裁</span>
            <span className="text-slate-900">
              {pz.full_tile_count} / {pz.cut_tile_count} 片
            </span>
          </div>
          <div className="flex justify-between">
            <span className="font-sans text-slate-500">备料 / 损耗</span>
            <span className="font-medium text-slate-900">
              {pz.total_order_count} 片 ({pz.waste_percent}%)
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  const renderThresholdInspector = (th: ThresholdStone, index: number) => (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-mono text-slate-400">{th.id} · A-08</div>
          <div className="text-xs font-semibold text-slate-900 truncate">{th.label}</div>
        </div>
        {renderLockChip(th.source === 'manual', () =>
          onUpdateThreshold?.(index, {
            ...th,
            source: th.source === 'manual' ? 'auto' : 'manual',
          })
        )}
      </div>

      <div className="space-y-2.5 border-t border-slate-200/80 pt-2.5">
        <div>
          <label className={labelCls}>收口形式</label>
          <div className="space-y-1">
            {(
              [
                { kind: 'threshold_stone', label: '过门石+止水坎', depth: 200 },
                { kind: 'metal_strip', label: '金属压条', depth: 45 },
                { kind: 'continuous', label: '通铺无压条', depth: 120 },
              ] as const
            ).map((opt) => (
              <button
                key={opt.kind}
                type="button"
                onClick={() =>
                  onUpdateThreshold?.(index, {
                    ...th,
                    kind: opt.kind,
                    label: opt.label,
                    depth_mm: opt.depth,
                  })
                }
                className={`w-full px-2.5 py-1.5 rounded-md border text-left text-[11px] font-medium cursor-pointer transition-colors ${
                  th.kind === opt.kind
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200/80 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className={labelCls}>标注</label>
          <input
            type="text"
            value={th.label}
            onChange={(e) => onUpdateThreshold?.(index, { ...th, label: e.target.value })}
            className={textInputCls}
          />
        </div>
      </div>
    </div>
  );

  // Resolve selected object
  let inspectorBody: React.ReactNode = null;
  if (selectedEntity?.kind === 'wall') {
    const w = base.walls.find((x) => x.id === selectedEntity.id);
    if (w) inspectorBody = renderWallInspector(w);
  } else if (selectedEntity?.kind === 'new_wall' && activeProposal) {
    const nw = activeProposal.new_walls[selectedEntity.index];
    if (nw) inspectorBody = renderNewWallInspector(nw, selectedEntity.index);
  } else if (selectedEntity?.kind === 'opening') {
    const o = base.openings.find((x) => x.id === selectedEntity.id);
    if (o) inspectorBody = renderOpeningInspector(o);
  } else if (selectedEntity?.kind === 'new_opening' && activeProposal) {
    const no = activeProposal.new_openings[selectedEntity.index];
    if (no) inspectorBody = renderNewOpeningInspector(no, selectedEntity.index);
  } else if (selectedEntity?.kind === 'beam') {
    const b = base.beams.find((x) => x.id === selectedEntity.id);
    if (b) inspectorBody = renderBeamInspector(b);
  } else if (selectedEntity?.kind === 'mep') {
    const m = base.mep_nodes.find((x) => x.id === selectedEntity.id);
    if (m) inspectorBody = renderMepInspector(m);
  } else if (selectedEntity?.kind === 'room') {
    inspectorBody = renderRoomInspector(selectedEntity.id);
  } else if (selectedEntity?.kind === 'furniture' && activeProposal) {
    const f = activeProposal.furniture_blocks[selectedEntity.index];
    if (f) inspectorBody = renderFurnitureInspector(f, selectedEntity.index);
  } else if (selectedEntity?.kind === 'mep_point' && activeProposal) {
    const mp = (activeProposal.mep_points || [])[selectedEntity.index];
    if (mp) inspectorBody = renderMepPointInspector(mp, selectedEntity.index);
  } else if (selectedEntity?.kind === 'ceiling_zone' && activeProposal?.ceiling_plan) {
    const cz = activeProposal.ceiling_plan.zones[selectedEntity.index];
    if (cz) inspectorBody = renderCeilingZoneInspector(cz, selectedEntity.index);
  } else if (selectedEntity?.kind === 'curtain_box' && activeProposal?.ceiling_plan) {
    const cb = activeProposal.ceiling_plan.curtain_boxes[selectedEntity.index];
    if (cb) inspectorBody = renderCurtainBoxInspector(cb, selectedEntity.index);
  } else if (selectedEntity?.kind === 'hvac_vent' && activeProposal?.ceiling_plan) {
    const hv = activeProposal.ceiling_plan.hvac_vents[selectedEntity.index];
    if (hv) inspectorBody = renderHvacVentInspector(hv, selectedEntity.index);
  } else if (selectedEntity?.kind === 'luminaire' && activeProposal?.ceiling_plan) {
    const lt = activeProposal.ceiling_plan.luminaires[selectedEntity.index];
    if (lt) inspectorBody = renderLuminaireInspector(lt, selectedEntity.index);
  } else if (selectedEntity?.kind === 'paving_zone' && activeProposal?.paving_plan) {
    const pz = activeProposal.paving_plan.zones[selectedEntity.index];
    if (pz) inspectorBody = renderPavingZoneInspector(pz, selectedEntity.index);
  } else if (selectedEntity?.kind === 'threshold' && activeProposal?.paving_plan) {
    const th = activeProposal.paving_plan.thresholds[selectedEntity.index];
    if (th) inspectorBody = renderThresholdInspector(th, selectedEntity.index);
  }

  return (
    <aside
      data-right-inspector="true"
      aria-hidden={!isOpen}
      inert={!isOpen}
      className={`absolute right-3 top-14 bottom-14 z-20 w-[268px] backdrop-blur-md rounded-lg flex flex-col overflow-hidden transition-[opacity,transform] duration-200 ease-out ${
        isOpen
          ? 'opacity-100 translate-x-0 pointer-events-auto'
          : 'opacity-0 translate-x-3 pointer-events-none'
      } ${
        darkCanvas
          ? 'bg-[#1A1916]/94 border border-white/12 shadow-2xl ring-1 ring-white/5'
          : 'bg-white/95 border border-slate-200/90 shadow-md'
      }`}
    >
      {/* Drawer Header */}
      <div
        className={`h-9 px-3 border-b flex items-center justify-between shrink-0 ${
          darkCanvas ? 'border-white/10' : 'border-slate-200/80'
        }`}
      >
        <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
          {inspectorBody && (
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                darkCanvas ? 'bg-[#58A4BC]' : 'bg-[#1E4D5C]'
              }`}
            />
          )}
          {inspectorBody ? '对象属性' : '工程属性'}
        </span>
        <button
          type="button"
          onClick={onClose}
          title="收起 (])"
          aria-label="收起属性抽屉"
          className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Drawer Content */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3">
        {inspectorBody ? (
          inspectorBody
        ) : (
          <>
            {/* Collapsible: Project Meta */}
            <section className="space-y-2">
              <button
                type="button"
                onClick={() => toggleSection('meta')}
                className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <span className="flex items-center gap-1">
                  {openSections.meta ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  基准参数
                </span>
                <span className="font-mono tabular-nums text-slate-400">
                  {document.meta.usable_area_m2} m²
                </span>
              </button>

              {openSections.meta && (
                <div className="space-y-2 pt-0.5">
                  <div>
                    <label className={labelCls}>项目名称</label>
                    <input
                      type="text"
                      value={document.meta.project_name || ''}
                      onChange={(e) => onUpdateMeta({ project_name: e.target.value })}
                      className={textInputCls}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={labelCls}>指北 (°)</label>
                      <input
                        type="number"
                        value={document.meta.north_angle_deg}
                        onChange={(e) =>
                          onUpdateMeta({ north_angle_deg: Number(e.target.value) || 0 })
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>套内 (m²)</label>
                      <input
                        type="number"
                        step={0.1}
                        value={document.meta.usable_area_m2}
                        onChange={(e) =>
                          onUpdateMeta({ usable_area_m2: Number(e.target.value) || 0 })
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] text-slate-500">层高 (mm)</label>
                        {renderProvenanceBadge(document.meta.slab_height_source)}
                      </div>
                      <input
                        type="number"
                        step={50}
                        min={2400}
                        max={3800}
                        value={document.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM}
                        onChange={(e) =>
                          onUpdateMeta({
                            slab_height_mm: Math.max(
                              2400,
                              Number(e.target.value) || DEFAULT_SLAB_HEIGHT_MM
                            ),
                            slab_height_source: 'verified',
                          })
                        }
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] text-slate-500">找平 (mm)</label>
                        {renderProvenanceBadge(document.meta.floor_buildup_source)}
                      </div>
                      <input
                        type="number"
                        step={10}
                        min={20}
                        max={150}
                        value={document.meta.floor_buildup_mm ?? DEFAULT_FLOOR_BUILDUP_MM}
                        onChange={(e) =>
                          onUpdateMeta({
                            floor_buildup_mm: Math.max(
                              20,
                              Number(e.target.value) || DEFAULT_FLOOR_BUILDUP_MM
                            ),
                            floor_buildup_source: 'verified',
                          })
                        }
                        className={inputCls}
                      />
                    </div>
                  </div>
                </div>
              )}
            </section>

            {/* Collapsible: Rooms */}
            <section className="pt-2.5 border-t border-slate-200/80 space-y-2">
              <button
                type="button"
                onClick={() => toggleSection('rooms')}
                className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <span className="flex items-center gap-1">
                  {openSections.rooms ? (
                    <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  空间面积
                </span>
                <span className="font-mono tabular-nums text-slate-400">
                  {activeProposal?.post_rooms?.length || base.rooms.length} 室
                </span>
              </button>

              {openSections.rooms && (
                <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden text-[11px]">
                  {activeProposal?.post_rooms?.length
                    ? activeProposal.post_rooms.map((room) => (
                        <button
                          key={room.id}
                          type="button"
                          onClick={() => onQuickSelectEntity?.({ kind: 'room', id: room.id })}
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                        >
                          <span className="text-slate-700 truncate">{room.label}</span>
                          <span className="font-mono tabular-nums text-slate-500 shrink-0">
                            {room.elevation_mm !== 0
                              ? `${room.elevation_mm > 0 ? '+' : ''}${room.elevation_mm}mm · `
                              : ''}
                            {room.area_m2.toFixed(1)} m²
                          </span>
                        </button>
                      ))
                    : base.rooms.map((room) => (
                        <button
                          key={room.id}
                          type="button"
                          onClick={() => onQuickSelectEntity?.({ kind: 'room', id: room.id })}
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                        >
                          <span className="text-slate-700 truncate">{room.original_label}</span>
                          <span className="font-mono tabular-nums text-slate-500 shrink-0">
                            {room.elevation_mm !== 0
                              ? `${room.elevation_mm > 0 ? '+' : ''}${room.elevation_mm}mm · `
                              : ''}
                            {polygonAreaM2(room.polygon).toFixed(1)} m²
                          </span>
                        </button>
                      ))}
                </div>
              )}
            </section>

            {/* Collapsible: Ceiling & Lighting (A-06/07) */}
            {activeProposal?.ceiling_plan && (
              <section className="pt-2.5 border-t border-slate-200/80 space-y-2">
                <button
                  type="button"
                  onClick={() => toggleSection('ceiling')}
                  className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <span className="flex items-center gap-1">
                    {openSections.ceiling ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    天花灯控
                  </span>
                  <span className="font-mono tabular-nums text-slate-400">
                    {activeProposal.ceiling_plan.luminaires.length}灯 ·{' '}
                    {activeProposal.ceiling_plan.circuits.length}路
                  </span>
                </button>

                {openSections.ceiling && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-1 text-center">
                      <div className="py-1 bg-slate-50 rounded">
                        <div className="text-[11px] font-semibold font-mono tabular-nums text-slate-900">
                          {activeProposal.ceiling_plan.curtain_boxes.length}
                        </div>
                        <div className="text-[10px] text-slate-400">窗帘盒</div>
                      </div>
                      <div className="py-1 bg-slate-50 rounded">
                        <div className="text-[11px] font-semibold font-mono tabular-nums text-slate-900">
                          {
                            activeProposal.ceiling_plan.hvac_vents.filter(
                              (v) => v.kind === 'supply_return'
                            ).length
                          }
                        </div>
                        <div className="text-[10px] text-slate-400">风口</div>
                      </div>
                      <div className="py-1 bg-slate-50 rounded">
                        <div className="text-[11px] font-semibold font-mono tabular-nums text-slate-900">
                          {
                            activeProposal.ceiling_plan.circuits.filter(
                              (c) => c.control_type !== '1-way'
                            ).length
                          }
                        </div>
                        <div className="text-[10px] text-slate-400">双控</div>
                      </div>
                    </div>
                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden text-[11px]">
                      {activeProposal.ceiling_plan.zones.slice(0, 8).map((z, idx) => (
                        <button
                          key={z.id}
                          type="button"
                          onClick={() =>
                            onQuickSelectEntity?.({ kind: 'ceiling_zone', index: idx }, 'ceiling')
                          }
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                        >
                          <span className="text-slate-700 truncate">{z.room_label}</span>
                          <span className="font-mono tabular-nums text-slate-900 shrink-0">
                            H+{z.finish_elevation_mm}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Collapsible: Paving Summary (A-08) */}
            {activeProposal?.paving_plan && (
              <section className="pt-2.5 border-t border-slate-200/80 space-y-2">
                <button
                  type="button"
                  onClick={() => toggleSection('paving')}
                  className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <span className="flex items-center gap-1">
                    {openSections.paving ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    地面铺贴
                  </span>
                  <span className="font-mono tabular-nums text-slate-400">
                    损 {activeProposal.paving_plan.avg_waste_percent}%
                  </span>
                </button>

                {openSections.paving && (
                  <div className="space-y-2">
                    <div className="text-[10px] font-mono tabular-nums text-slate-500 flex items-center justify-between">
                      <span>砖 {activeProposal.paving_plan.total_tile_area_m2}m²</span>
                      <span>木 {activeProposal.paving_plan.total_wood_area_m2}m²</span>
                      <span>
                        收口{' '}
                        {
                          activeProposal.paving_plan.thresholds.filter(
                            (t) => t.kind !== 'continuous'
                          ).length
                        }
                      </span>
                    </div>
                    <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-md overflow-hidden text-[11px]">
                      {activeProposal.paving_plan.zones.map((z, idx) => (
                        <button
                          key={z.id}
                          type="button"
                          onClick={() =>
                            onQuickSelectEntity?.({ kind: 'paving_zone', index: idx }, 'paving')
                          }
                          className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-800 truncate">{z.room_label}</div>
                            <div className="text-[10px] font-mono text-slate-400">
                              {z.tile_width_mm}×{z.tile_height_mm}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums text-slate-600 shrink-0">
                            {z.total_order_count}片 · {z.waste_percent}%
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* Collapsible: CAD Block Quick Insert */}
            {activeProposal && (
              <section className="pt-2.5 border-t border-slate-200/80 space-y-2">
                <button
                  type="button"
                  onClick={() => toggleSection('blocks')}
                  className="w-full flex items-center justify-between text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  <span className="flex items-center gap-1">
                    {openSections.blocks ? (
                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    )}
                    标准图块
                  </span>
                  <span className="font-mono tabular-nums text-slate-400">
                    {Object.keys(CAD_BLOCK_LIBRARY).length}
                  </span>
                </button>

                {openSections.blocks && (
                  <div className="space-y-1">
                    {Object.values(CAD_BLOCK_LIBRARY).map((blk) => (
                      <button
                        key={blk.block_name}
                        type="button"
                        onClick={() => onInsertFurnitureBlock(blk.block_name)}
                        className="w-full px-2 py-1.5 rounded-md border border-slate-200/80 hover:border-blue-500 hover:bg-blue-50/40 flex items-center justify-between text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-[11px] text-slate-800 truncate">{blk.label}</div>
                          <div className="text-[10px] font-mono tabular-nums text-slate-400">
                            {blk.defaultWidth}×{blk.defaultDepth}
                          </div>
                        </div>
                        <Plus className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
