import React from 'react';
import { Lock, Plus, RotateCw, Sparkles, Trash2, Unlock } from 'lucide-react';
import {
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  PAVING_PRESETS,
  type Beam,
  type BimDocument,
  type CeilingZone,
  type CeilingZoneKind,
  type CurtainBox,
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
  type SelectedEntity,
  type ThresholdStone,
  type Wall,
  polygonAreaM2,
  wallLengthMm,
} from '../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, getBlockDefinition } from '../shared/cadBlocks';

interface RightInspectorProps {
  document: BimDocument;
  activeProposal: DesignProposal | null;
  selectedEntity: SelectedEntity;
  isBaselineLocked: boolean;
  onUpdateWall: (wall: Wall) => void;
  onDeleteWall: (id: string) => void;
  onUpdateNewWall: (index: number, wall: NewWall) => void;
  onDeleteNewWall: (index: number) => void;
  onUpdateOpening: (opening: Opening) => void;
  onUpdateNewOpening: (index: number, opening: Opening) => void;
  onDeleteNewOpening: (index: number) => void;
  onUpdateBeam: (beam: Beam) => void;
  onUpdateMep: (node: MepNode) => void;
  onDeleteMep: (id: string) => void;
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
}

const WALL_THICKNESS_OPTIONS = [100, 120, 180, 200, 240];

export const RightInspector: React.FC<RightInspectorProps> = ({
  document,
  activeProposal,
  selectedEntity,
  isBaselineLocked,
  onUpdateWall,
  onDeleteWall,
  onUpdateNewWall,
  onDeleteNewWall,
  onUpdateOpening,
  onUpdateNewOpening,
  onDeleteNewOpening,
  onUpdateBeam,
  onUpdateMep,
  onDeleteMep,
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
}) => {
  const base = document.base_structure;

  const renderWallInspector = (wall: Wall) => {
    const len = Math.round(wallLengthMm(wall.start, wall.end));
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-slate-500">{wall.id}</div>
            <h3 className="text-sm font-semibold text-slate-900">
              {wall.is_load_bearing ? '承重墙 / 剪力墙' : '非承重轻质隔墙'}
            </h3>
          </div>
          {!isBaselineLocked && (
            <button
              type="button"
              onClick={() => onDeleteWall(wall.id)}
              title="删除该墙体"
              className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">几何净长</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">{len} mm</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">结构属性红线</label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isBaselineLocked}
                onClick={() =>
                  onUpdateWall({
                    ...wall,
                    is_load_bearing: true,
                    demolishable: false,
                    thickness: wall.thickness < 180 ? 200 : wall.thickness,
                  })
                }
                className={`py-1.5 px-2 text-xs font-medium rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                  wall.is_load_bearing
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                承重墙（不可拆）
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
                  })
                }
                className={`py-1.5 px-2 text-xs font-medium rounded-md border transition-colors cursor-pointer disabled:opacity-50 ${
                  !wall.is_load_bearing
                    ? 'bg-cyan-700 text-white border-cyan-700'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                非承重（可拆）
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">墙厚模数（mm）</label>
            <div className="grid grid-cols-5 gap-1">
              {WALL_THICKNESS_OPTIONS.map((t) => (
                <button
                  key={t}
                  type="button"
                  disabled={isBaselineLocked}
                  onClick={() => onUpdateWall({ ...wall, thickness: t })}
                  className={`py-1.5 text-xs font-mono tabular-nums rounded-md border cursor-pointer disabled:opacity-50 ${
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
              <label className="block text-[11px] text-slate-500 mb-1">起点 X (mm)</label>
              <input
                type="number"
                step={10}
                disabled={isBaselineLocked}
                value={wall.start[0]}
                onChange={(e) =>
                  onUpdateWall({ ...wall, start: [Number(e.target.value) || 0, wall.start[1]] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">起点 Y (mm)</label>
              <input
                type="number"
                step={10}
                disabled={isBaselineLocked}
                value={wall.start[1]}
                onChange={(e) =>
                  onUpdateWall({ ...wall, start: [wall.start[0], Number(e.target.value) || 0] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">终点 X (mm)</label>
              <input
                type="number"
                step={10}
                disabled={isBaselineLocked}
                value={wall.end[0]}
                onChange={(e) =>
                  onUpdateWall({ ...wall, end: [Number(e.target.value) || 0, wall.end[1]] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">终点 Y (mm)</label>
              <input
                type="number"
                step={10}
                disabled={isBaselineLocked}
                value={wall.end[1]}
                onChange={(e) =>
                  onUpdateWall({ ...wall, end: [wall.end[0], Number(e.target.value) || 0] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md disabled:bg-slate-50"
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderOpeningInspector = (op: Opening) => (
    <div className="space-y-4">
      <div>
        <div className="text-xs font-mono text-slate-500">
          {op.id} · 宿主墙 {op.wall_id}
        </div>
        <h3 className="text-sm font-semibold text-slate-900">门窗洞口参数（CK / CH / LD）</h3>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1">洞口类型</label>
          <select
            disabled={isBaselineLocked}
            value={op.type}
            onChange={(e) => onUpdateOpening({ ...op, type: e.target.value as Opening['type'] })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white disabled:bg-slate-50"
          >
            <option value="window">普通采光窗 (Window)</option>
            <option value="bay_window">飘窗 / 落地大窗 (Bay Window)</option>
            <option value="door">室内平开门 (Door)</option>
            <option value="entry_door">入户防盗门 (Entry Door)</option>
            <option value="sliding_door">推拉门 (Sliding Door)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">洞口宽 CK/MK (mm)</label>
            <input
              type="number"
              step={50}
              disabled={isBaselineLocked}
              value={op.width}
              onChange={(e) => onUpdateOpening({ ...op, width: Number(e.target.value) || 600 })}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">洞口高 CH/MH (mm)</label>
            <input
              type="number"
              step={50}
              disabled={isBaselineLocked}
              value={op.height}
              onChange={(e) => onUpdateOpening({ ...op, height: Number(e.target.value) || 1500 })}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">窗台离地高 LD (mm)</label>
            <input
              type="number"
              step={50}
              disabled={isBaselineLocked}
              value={op.sill_height_ld}
              onChange={(e) =>
                onUpdateOpening({ ...op, sill_height_ld: Math.max(0, Number(e.target.value) || 0) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">起点偏移 (mm)</label>
            <input
              type="number"
              step={50}
              disabled={isBaselineLocked}
              value={op.offset_from_start}
              onChange={(e) =>
                onUpdateOpening({
                  ...op,
                  offset_from_start: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        {(op.type === 'door' || op.type === 'entry_door') && (
          <div>
            <label className="block text-xs text-slate-500 mb-1">门扇开启方向</label>
            <select
              disabled={isBaselineLocked}
              value={op.swing_dir || 'left_in'}
              onChange={(e) =>
                onUpdateOpening({ ...op, swing_dir: e.target.value as Opening['swing_dir'] })
              }
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              <option value="left_in">左内开 (left_in)</option>
              <option value="right_in">右内开 (right_in)</option>
              <option value="left_out">左外开 (left_out)</option>
              <option value="right_out">右外开 (right_out)</option>
            </select>
          </div>
        )}
      </div>
    </div>
  );

  const renderBeamInspector = (beam: Beam) => (
    <div className="space-y-4">
      <div>
        <div className="text-xs font-mono text-slate-500">{beam.id}</div>
        <h3 className="text-sm font-semibold text-slate-900">结构梁位参数（LK / LG）</h3>
      </div>
      <div className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-[11px] text-slate-500 mb-1">梁宽 LK (mm)</label>
          <input
            type="number"
            step={10}
            disabled={isBaselineLocked}
            value={beam.width_lk}
            onChange={(e) => onUpdateBeam({ ...beam, width_lk: Number(e.target.value) || 200 })}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
          />
        </div>
        <div>
          <label className="block text-[11px] text-slate-500 mb-1">梁高 LG (mm)</label>
          <input
            type="number"
            step={10}
            disabled={isBaselineLocked}
            value={beam.height_lg}
            onChange={(e) => onUpdateBeam({ ...beam, height_lg: Number(e.target.value) || 300 })}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
          />
        </div>
      </div>
    </div>
  );

  const renderMepInspector = (node: MepNode) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-mono text-slate-500">{node.id} · 不可移位红线</div>
          <h3 className="text-sm font-semibold text-slate-900">管井 / 立管 / 烟道节点</h3>
        </div>
        {!isBaselineLocked && (
          <button
            type="button"
            onClick={() => onDeleteMep(node.id)}
            className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1">机电点位类型</label>
          <select
            disabled={isBaselineLocked}
            value={node.type}
            onChange={(e) => onUpdateMep({ ...node, type: e.target.value as MepNode['type'] })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
          >
            <option value="sewage_stack">主排污立管 (sewage_stack)</option>
            <option value="flue">厨房公共烟道 (flue)</option>
            <option value="water_riser">给水立管 (water_riser)</option>
            <option value="floor_drain">地漏排水点 (floor_drain)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">中心 X (mm)</label>
            <input
              type="number"
              step={10}
              disabled={isBaselineLocked}
              value={node.center[0]}
              onChange={(e) =>
                onUpdateMep({ ...node, center: [Number(e.target.value) || 0, node.center[1]] })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">中心 Y (mm)</label>
            <input
              type="number"
              step={10}
              disabled={isBaselineLocked}
              value={node.center[1]}
              onChange={(e) =>
                onUpdateMep({ ...node, center: [node.center[0], Number(e.target.value) || 0] })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>
      </div>
    </div>
  );

  const renderFurnitureInspector = (furn: FurnitureBlock, index: number) => {
    const def = getBlockDefinition(furn.block_name);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-slate-500">BLOCK · {furn.block_name}</div>
            <h3 className="text-sm font-semibold text-slate-900">{def.label}</h3>
          </div>
          <button
            type="button"
            onClick={() => onDeleteFurniture(index)}
            title="移除图块"
            className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between">
            <span className="text-xs text-slate-500">旋转角度</span>
            <div className="flex items-center gap-2">
              <span className="text-xs font-mono tabular-nums text-slate-900">{furn.rotation_deg}°</span>
              <button
                type="button"
                onClick={() =>
                  onUpdateFurniture(index, { ...furn, rotation_deg: (furn.rotation_deg + 90) % 360 })
                }
                className="px-2 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md flex items-center gap-1 cursor-pointer"
              >
                <RotateCw className="w-3 h-3" />
                +90°
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">插入点 X (mm)</label>
              <input
                type="number"
                step={50}
                value={furn.insert_point[0]}
                onChange={(e) =>
                  onUpdateFurniture(index, {
                    ...furn,
                    insert_point: [Number(e.target.value) || 0, furn.insert_point[1]],
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">插入点 Y (mm)</label>
              <input
                type="number"
                step={50}
                value={furn.insert_point[1]}
                onChange={(e) =>
                  onUpdateFurniture(index, {
                    ...furn,
                    insert_point: [furn.insert_point[0], Number(e.target.value) || 0],
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">宽 Width (mm)</label>
              <input
                type="number"
                step={50}
                value={furn.width}
                onChange={(e) =>
                  onUpdateFurniture(index, { ...furn, width: Math.max(300, Number(e.target.value) || 600) })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">深 Depth (mm)</label>
              <input
                type="number"
                step={50}
                value={furn.depth}
                onChange={(e) =>
                  onUpdateFurniture(index, { ...furn, depth: Math.max(300, Number(e.target.value) || 600) })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
          </div>

          {(def.clearanceZone || def.utilityNeeds) && (
            <div className="pt-3 border-t border-slate-200 space-y-1.5 text-xs">
              <div className="font-medium text-slate-800">安装净区与机电要求</div>
              {def.clearanceZone && (
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span>{def.clearanceZone.label}</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    前方 {def.clearanceZone.frontMm} mm
                    {def.clearanceZone.sideMm ? ` · 侧 ${def.clearanceZone.sideMm} mm` : ''}
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresDrain && (
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span>给排水立管限距</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    ≤ {def.utilityNeeds.maxDrainDistMm || 3500} mm
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresFlue && (
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <span>公共烟道排烟限距</span>
                  <span className="font-mono tabular-nums text-slate-900">
                    ≤ {def.utilityNeeds.maxFlueDistMm || 3500} mm
                  </span>
                </div>
              )}
              {def.utilityNeeds?.requiresWater && (
                <div className="text-[11px] text-slate-600">给水要求：需预留冷/热水进水角阀</div>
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
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-slate-500">
              {mp.id} · {mp.source === 'auto' ? '自动配点' : '手动编辑'}
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              {mp.system === 'electrical' ? '强弱电点位（A-05）' : '给排水点位（A-05）'}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => onDeleteMepPoint(index)}
            title="删除该水电点位"
            className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div>
            <label className="block text-xs text-slate-500 mb-1">点位类型</label>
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
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              {(Object.keys(MEP_POINT_META) as ProposalMepPointKind[]).map((k) => (
                <option key={k} value={k}>
                  {MEP_POINT_META[k].label} ({MEP_POINT_META[k].shortCode})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-slate-500 mb-1">图面标注名称</label>
            <input
              type="text"
              value={mp.label}
              onChange={(e) => onUpdateMepPoint(index, { ...mp, label: e.target.value, source: 'manual' })}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] text-slate-500">完成面安装标高 H (mm)</label>
              <span className="text-[11px] font-mono tabular-nums text-slate-700">H+{mp.elevation_mm}</span>
            </div>
            <input
              type="number"
              step={50}
              min={0}
              max={2800}
              value={mp.elevation_mm}
              onChange={(e) =>
                onUpdateMepPoint(index, {
                  ...mp,
                  elevation_mm: Math.max(0, Number(e.target.value) || 0),
                  source: 'manual',
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md mb-1.5"
            />
            <div className="grid grid-cols-3 gap-1">
              {elevationPresets.map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => onUpdateMepPoint(index, { ...mp, elevation_mm: h, source: 'manual' })}
                  className={`py-1 text-[11px] font-mono tabular-nums rounded-md border cursor-pointer ${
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
              <label className="block text-[11px] text-slate-500 mb-1">定位 X (mm)</label>
              <input
                type="number"
                step={10}
                value={mp.position[0]}
                onChange={(e) =>
                  onUpdateMepPoint(index, {
                    ...mp,
                    position: [Number(e.target.value) || 0, mp.position[1]],
                    source: 'manual',
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">定位 Y (mm)</label>
              <input
                type="number"
                step={10}
                value={mp.position[1]}
                onChange={(e) =>
                  onUpdateMepPoint(index, {
                    ...mp,
                    position: [mp.position[0], Number(e.target.value) || 0],
                    source: 'manual',
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">回路编号</label>
              <input
                type="text"
                value={mp.circuit_code || ''}
                onChange={(e) =>
                  onUpdateMepPoint(index, { ...mp, circuit_code: e.target.value, source: 'manual' })
                }
                placeholder="N2"
                className="w-full px-2 py-1.5 text-xs font-mono border border-slate-200 rounded-md"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-[11px] text-slate-500 mb-1">回路 / 施工说明</label>
              <input
                type="text"
                value={mp.circuit_note || ''}
                onChange={(e) =>
                  onUpdateMepPoint(index, { ...mp, circuit_note: e.target.value, source: 'manual' })
                }
                placeholder="如：16A 独立 4mm² 回路、左热右冷..."
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
              />
            </div>
          </div>

          {mp.safety_warning && (
            <div className="p-2.5 rounded-md bg-amber-50 border border-amber-200 text-[11px] text-amber-800 leading-relaxed">
              施工提示：{mp.safety_warning}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderNewWallInspector = (nw: NewWall, index: number) => {
    const len = Math.round(wallLengthMm(nw.start, nw.end));
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-xs font-mono text-slate-500">{nw.id || `nw_${index + 1}`} · 方案新建</div>
            <h3 className="text-sm font-semibold text-slate-900">新建隔墙属性（A-03）</h3>
          </div>
          <button
            type="button"
            onClick={() => onDeleteNewWall(index)}
            title="删除该新建墙"
            className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-500">几何净长</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">{len} mm</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">隔墙材质</label>
            <select
              value={nw.material}
              onChange={(e) =>
                onUpdateNewWall(index, { ...nw, material: e.target.value as NewWall['material'] })
              }
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              <option value="light_brick">轻质砖砌筑墙</option>
              <option value="gypsum_board">轻钢龙骨石膏板隔墙</option>
              <option value="glass_partition">金属框玻璃隔断</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">墙厚模数（mm）</label>
            <div className="grid grid-cols-4 gap-1">
              {[100, 120, 180, 200].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => onUpdateNewWall(index, { ...nw, thickness: t })}
                  className={`py-1.5 text-xs font-mono tabular-nums rounded-md border cursor-pointer ${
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
              <label className="block text-[11px] text-slate-500 mb-1">起点 X (mm)</label>
              <input
                type="number"
                step={50}
                value={nw.start[0]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, start: [Number(e.target.value) || 0, nw.start[1]] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">起点 Y (mm)</label>
              <input
                type="number"
                step={50}
                value={nw.start[1]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, start: [nw.start[0], Number(e.target.value) || 0] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">终点 X (mm)</label>
              <input
                type="number"
                step={50}
                value={nw.end[0]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, end: [Number(e.target.value) || 0, nw.end[1]] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">终点 Y (mm)</label>
              <input
                type="number"
                step={50}
                value={nw.end[1]}
                onChange={(e) =>
                  onUpdateNewWall(index, { ...nw, end: [nw.end[0], Number(e.target.value) || 0] })
                }
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderNewOpeningInspector = (op: Opening, index: number) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-mono text-slate-500">
            {op.id} · 宿主墙 {op.wall_id}
          </div>
          <h3 className="text-sm font-semibold text-slate-900">方案新开门洞（A-03 / A-04）</h3>
        </div>
        <button
          type="button"
          onClick={() => onDeleteNewOpening(index)}
          title="删除该新开门洞"
          className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1">门洞类型</label>
          <select
            value={op.type}
            onChange={(e) => {
              const nextType = e.target.value as Opening['type'];
              onUpdateNewOpening(index, {
                ...op,
                type: nextType,
                width: nextType === 'sliding_door' ? Math.max(1200, op.width) : Math.min(1000, op.width),
                swing_dir: nextType === 'door' ? op.swing_dir || 'left_in' : null,
              });
            }}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
          >
            <option value="door">室内平开门</option>
            <option value="sliding_door">推拉门</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">门宽 MK (mm)</label>
            <input
              type="number"
              step={50}
              value={op.width}
              onChange={(e) =>
                onUpdateNewOpening(index, { ...op, width: Math.max(600, Number(e.target.value) || 850) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">起点偏移 (mm)</label>
            <input
              type="number"
              step={50}
              value={op.offset_from_start}
              onChange={(e) =>
                onUpdateNewOpening(index, {
                  ...op,
                  offset_from_start: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        {op.type === 'door' && (
          <div>
            <label className="block text-xs text-slate-500 mb-1">开启方向</label>
            <select
              value={op.swing_dir || 'left_in'}
              onChange={(e) =>
                onUpdateNewOpening(index, { ...op, swing_dir: e.target.value as Opening['swing_dir'] })
              }
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              <option value="left_in">左内开</option>
              <option value="right_in">右内开</option>
              <option value="left_out">左外开</option>
              <option value="right_out">右外开</option>
            </select>
          </div>
        )}
      </div>
    </div>
  );

  const renderCeilingZoneInspector = (zone: CeilingZone, index: number) => {
    const netRawHeight =
      (document.meta.slab_height_mm ?? 2850) - (document.meta.floor_buildup_mm ?? 50);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-mono text-slate-500">{zone.id} · A-06 吊顶区</div>
            <h3 className="text-sm font-semibold text-slate-900 truncate">{zone.room_label}</h3>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                onUpdateCeilingZone?.(index, {
                  ...zone,
                  source: zone.source === 'manual' ? 'auto' : 'manual',
                })
              }
              title={zone.source === 'manual' ? '已手动锁定：同步时保留（点击解锁）' : '自动生成：点击锁定防覆盖'}
              className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 cursor-pointer ${
                zone.source === 'manual'
                  ? 'border-blue-300 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              {zone.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
              {zone.source === 'manual' ? '已锁' : '自动'}
            </button>
            {onDeleteCeilingZone && (
              <button
                type="button"
                onClick={() => onDeleteCeilingZone(index)}
                title="删除该吊顶区"
                className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div>
            <label className="block text-xs text-slate-500 mb-1">吊顶形式</label>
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
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              <option value="flat_main">大平顶 / 无主灯平顶</option>
              <option value="perimeter_hvac">空调 / 新风边吊</option>
              <option value="beam_wrap">包梁吊顶</option>
              <option value="wet_aluminum">厨卫铝扣板 / 防潮吊顶</option>
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-500 mb-1">下吊深度 (mm)</label>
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
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">完成净高 H+ (mm)</label>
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
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-1">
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
                className={`px-2 py-0.5 text-[11px] font-mono rounded border cursor-pointer ${
                  zone.drop_mm === d
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                降{d}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-xs text-slate-500 mb-1">房间名称</label>
            <input
              type="text"
              value={zone.room_label}
              onChange={(e) => onUpdateCeilingZone?.(index, { ...zone, room_label: e.target.value })}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-500 mb-1">材质与工艺标注</label>
            <input
              type="text"
              value={zone.material_label}
              onChange={(e) => onUpdateCeilingZone?.(index, { ...zone, material_label: e.target.value })}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
            />
          </div>
        </div>
      </div>
    );
  };

  const renderCurtainBoxInspector = (cb: CurtainBox, index: number) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-mono text-slate-500">{cb.id} · A-06 窗帘盒</div>
          <h3 className="text-sm font-semibold text-slate-900 truncate">{cb.label}</h3>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() =>
              onUpdateCurtainBox?.(index, {
                ...cb,
                source: cb.source === 'manual' ? 'auto' : 'manual',
              })
            }
            title={cb.source === 'manual' ? '已手动锁定：同步时保留（点击解锁）' : '自动生成：点击锁定防覆盖'}
            className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 cursor-pointer ${
              cb.source === 'manual'
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
            }`}
          >
            {cb.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            {cb.source === 'manual' ? '已锁' : '自动'}
          </button>
          {onDeleteCurtainBox && (
            <button
              type="button"
              onClick={() => onDeleteCurtainBox(index)}
              title="删除该窗帘盒"
              className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1">轨道类型</label>
          <div className="grid grid-cols-2 gap-1.5">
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
              className={`py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                !cb.motorized
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              手动双轨 200mm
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
              className={`py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                cb.motorized
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              电动双轨 250mm
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-500 mb-1">盒宽 W (mm)</label>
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
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">净长 L (mm)</label>
            <input
              type="number"
              step={50}
              min={400}
              value={cb.length_mm}
              onChange={(e) =>
                onUpdateCurtainBox?.(index, { ...cb, length_mm: Math.max(400, Number(e.target.value) || 1200) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-500 mb-1">标注文字</label>
          <input
            type="text"
            value={cb.label}
            onChange={(e) => onUpdateCurtainBox?.(index, { ...cb, label: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
          />
        </div>
      </div>
    </div>
  );

  const renderHvacVentInspector = (hv: HvacVent, index: number) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-mono text-slate-500">{hv.id} · A-06 风口/检修口</div>
          <h3 className="text-sm font-semibold text-slate-900 truncate">{hv.label}</h3>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() =>
              onUpdateHvacVent?.(index, {
                ...hv,
                source: hv.source === 'manual' ? 'auto' : 'manual',
              })
            }
            title={hv.source === 'manual' ? '已手动锁定：同步时保留（点击解锁）' : '自动生成：点击锁定防覆盖'}
            className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 cursor-pointer ${
              hv.source === 'manual'
                ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
            }`}
          >
            {hv.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            {hv.source === 'manual' ? '已锁' : '自动'}
          </button>
          {onDeleteHvacVent && (
            <button
              type="button"
              onClick={() => onDeleteHvacVent(index)}
              title="删除该风口/检修口"
              className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1">类型</label>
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
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
          >
            {(Object.keys(HVAC_VENT_META) as HvacVentKind[]).map((k) => (
              <option key={k} value={k}>
                {HVAC_VENT_META[k].label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs text-slate-500 mb-1">标注名称</label>
          <input
            type="text"
            value={hv.label}
            onChange={(e) => onUpdateHvacVent?.(index, { ...hv, label: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-500 mb-1">长度 (mm)</label>
            <input
              type="number"
              step={50}
              min={150}
              max={2400}
              value={hv.width_mm}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, width_mm: Math.max(150, Number(e.target.value) || 450) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">宽度 (mm)</label>
            <input
              type="number"
              step={10}
              min={100}
              max={800}
              value={hv.depth_mm}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, depth_mm: Math.max(100, Number(e.target.value) || 180) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => onUpdateHvacVent?.(index, { ...hv, rotation_deg: (hv.rotation_deg + 90) % 360 })}
          className="w-full py-1.5 px-2.5 text-xs font-medium rounded-md border border-slate-200 hover:bg-slate-50 flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" />
          旋转 90°（当前 {hv.rotation_deg}°）
        </button>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-500 mb-1">中心 X (mm)</label>
            <input
              type="number"
              step={50}
              value={Math.round(hv.center[0])}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, center: [Number(e.target.value) || 0, hv.center[1]] })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">中心 Y (mm)</label>
            <input
              type="number"
              step={50}
              value={Math.round(hv.center[1])}
              onChange={(e) =>
                onUpdateHvacVent?.(index, { ...hv, center: [hv.center[0], Number(e.target.value) || 0] })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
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
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-mono text-slate-500">{lt.id} · A-07 灯具</div>
            <h3 className="text-sm font-semibold text-slate-900 truncate">{lt.label}</h3>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() =>
                onUpdateLuminaire?.(index, {
                  ...lt,
                  source: lt.source === 'manual' ? 'auto' : 'manual',
                })
              }
              title={lt.source === 'manual' ? '已手动锁定：同步时保留（点击解锁）' : '自动生成：点击锁定防覆盖'}
              className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 cursor-pointer ${
                lt.source === 'manual'
                  ? 'border-blue-300 bg-blue-50 text-blue-700'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              }`}
            >
              {lt.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
              {lt.source === 'manual' ? '已锁' : '自动'}
            </button>
            {onDeleteLuminaire && (
              <button
                type="button"
                onClick={() => onDeleteLuminaire(index)}
                title="删除该灯具"
                className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div className="space-y-3 border-t border-slate-200 pt-3">
          <div>
            <label className="block text-xs text-slate-500 mb-1">灯具类型</label>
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
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
            >
              {(Object.keys(LUMINAIRE_META) as LuminaireKind[]).map((k) => (
                <option key={k} value={k}>
                  {LUMINAIRE_META[k].label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-500 mb-1">灯具名称</label>
            <input
              type="text"
              value={lt.label}
              onChange={(e) => onUpdateLuminaire?.(index, { ...lt, label: e.target.value })}
              className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-500 mb-1">功率与色温规格</label>
            <input
              type="text"
              value={lt.watt_spec}
              onChange={(e) => onUpdateLuminaire?.(index, { ...lt, watt_spec: e.target.value })}
              className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-500 mb-1">所属灯控回路</label>
            <div className="flex gap-1.5">
              <select
                value={lt.circuit_id}
                onChange={(e) => onUpdateLuminaire?.(index, { ...lt, circuit_id: e.target.value })}
                className="flex-1 px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-md bg-white"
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
                title={`新建独立回路 ${nextNewCircuitId}`}
                className="px-2 py-1.5 text-xs font-medium rounded-md border border-slate-200 hover:bg-slate-50 whitespace-nowrap cursor-pointer"
              >
                +{nextNewCircuitId}
              </button>
            </div>
          </div>

          {currentCircuit && onUpdateLightingCircuitControl && (
            <div>
              <label className="block text-xs text-slate-500 mb-1">
                {currentCircuit.id} 回路控制方式（画布可拖动开关）
              </label>
              <div className="grid grid-cols-3 gap-1">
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
                    className={`py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                      currentCircuit.control_type === opt.id
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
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
              <label className="block text-xs text-slate-500 mb-1">位置 X (mm)</label>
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
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">位置 Y (mm)</label>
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
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderPavingZoneInspector = (pz: PavingZone, index: number) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-mono text-slate-500">{pz.id} · A-08 地面铺贴区</div>
          <h3 className="text-sm font-semibold text-slate-900 truncate">{pz.room_label}</h3>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdatePavingZone?.(index, {
              ...pz,
              source: pz.source === 'manual' ? 'auto' : 'manual',
            })
          }
          title={pz.source === 'manual' ? '已手动锁定：同步时保留材质与起铺点（点击解锁）' : '自动生成：点击锁定防覆盖'}
          className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 shrink-0 cursor-pointer ${
            pz.source === 'manual'
              ? 'border-blue-300 bg-blue-50 text-blue-700'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          {pz.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          {pz.source === 'manual' ? '已锁' : '自动'}
        </button>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">一键切换常用材质规格</label>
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
                  className={`w-full px-2.5 py-1.5 rounded-md border text-left text-xs transition-colors cursor-pointer ${
                    active
                      ? 'border-blue-600 bg-blue-50 text-blue-700 font-medium'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-500 mb-1">铺贴方式</label>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                { id: 'straight', label: '正铺 / 通铺' },
                { id: 'staggered', label: '工字错缝拼' },
              ] as { id: PavingPatternKind; label: string }[]
            ).map((pat) => (
              <button
                key={pat.id}
                type="button"
                onClick={() => onUpdatePavingZone?.(index, { ...pz, pattern: pat.id })}
                className={`py-1.5 text-xs font-medium rounded-md border cursor-pointer ${
                  pz.pattern === pat.id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {pat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-500 mb-1">砖/板宽 (mm)</label>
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
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">砖/板长 (mm)</label>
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
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-xs text-slate-500 mb-1">留缝 (mm)</label>
            <input
              type="number"
              step={0.5}
              min={0}
              max={10}
              value={pz.grout_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, { ...pz, grout_mm: Math.max(0, Number(e.target.value) || 0) })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">降板高差 (mm)</label>
            <input
              type="number"
              step={5}
              min={-50}
              max={50}
              value={pz.elevation_offset_mm}
              onChange={(e) =>
                onUpdatePavingZone?.(index, { ...pz, elevation_offset_mm: Number(e.target.value) || 0 })
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-500 mb-1">材质标注文字</label>
          <input
            type="text"
            value={pz.material_label}
            onChange={(e) => onUpdatePavingZone?.(index, { ...pz, material_label: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
          />
        </div>

        {onOptimizePavingZone && (
          <button
            type="button"
            onClick={() => onOptimizePavingZone(index)}
            className="w-full py-1.5 px-2.5 text-xs font-medium rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-800 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-600" />
            自动优化当前房间起铺点
          </button>
        )}

        <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-[11px]">
          <div className="flex justify-between">
            <span className="text-slate-500">净面积</span>
            <span className="font-mono tabular-nums text-slate-900">{pz.area_m2} m²</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">整砖 / 裁切</span>
            <span className="font-mono tabular-nums text-slate-900">
              {pz.full_tile_count} / {pz.cut_tile_count} 片
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">建议备料 / 损耗</span>
            <span className="font-mono tabular-nums font-medium text-slate-900">
              约 {pz.total_order_count} 片 ({pz.waste_percent}%)
            </span>
          </div>
          <div className="text-[10px] text-slate-400 pt-1">
            提示：在画布上直接拖动红十字「起铺点」可实时平移砖缝分格。
          </div>
        </div>
      </div>
    </div>
  );

  const renderThresholdInspector = (th: ThresholdStone, index: number) => (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-mono text-slate-500">{th.id} · A-08 门洞收口</div>
          <h3 className="text-sm font-semibold text-slate-900 truncate">{th.label}</h3>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateThreshold?.(index, {
              ...th,
              source: th.source === 'manual' ? 'auto' : 'manual',
            })
          }
          title={th.source === 'manual' ? '已手动锁定：同步时保留（点击解锁）' : '自动生成：点击锁定防覆盖'}
          className={`px-1.5 py-1 text-[10px] font-medium rounded border flex items-center gap-1 shrink-0 cursor-pointer ${
            th.source === 'manual'
              ? 'border-blue-300 bg-blue-50 text-blue-700'
              : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
          }`}
        >
          {th.source === 'manual' ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          {th.source === 'manual' ? '已锁' : '自动'}
        </button>
      </div>

      <div className="space-y-3 border-t border-slate-200 pt-3">
        <div>
          <label className="block text-xs text-slate-500 mb-1.5">收口形式</label>
          <div className="space-y-1.5">
            {(
              [
                { kind: 'threshold_stone', label: '过门石+止水坎', depth: 200 },
                { kind: 'metal_strip', label: '极简金属压条', depth: 45 },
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
                className={`w-full px-2.5 py-2 rounded-md border text-left text-xs font-medium cursor-pointer transition-colors ${
                  th.kind === opt.kind
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-500 mb-1">标注文字</label>
          <input
            type="text"
            value={th.label}
            onChange={(e) => onUpdateThreshold?.(index, { ...th, label: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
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
    <aside className="w-[280px] h-full shrink-0 bg-white border-l border-slate-200 flex flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {inspectorBody ? (
          inspectorBody
        ) : (
          <>
            {/* Project Meta Overview */}
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">工程基准参数</h3>
              <div className="space-y-2.5">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">项目名称</label>
                  <input
                    type="text"
                    value={document.meta.project_name || ''}
                    onChange={(e) => onUpdateMeta({ project_name: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">指北针角度 (°)</label>
                    <input
                      type="number"
                      value={document.meta.north_angle_deg}
                      onChange={(e) =>
                        onUpdateMeta({ north_angle_deg: Number(e.target.value) || 0 })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">套内面积 (m²)</label>
                    <input
                      type="number"
                      step={0.1}
                      value={document.meta.usable_area_m2}
                      onChange={(e) =>
                        onUpdateMeta({ usable_area_m2: Number(e.target.value) || 0 })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">板底净高 (mm)</label>
                    <input
                      type="number"
                      step={50}
                      min={2400}
                      max={3800}
                      value={document.meta.slab_height_mm ?? 2850}
                      onChange={(e) =>
                        onUpdateMeta({
                          slab_height_mm: Math.max(2400, Number(e.target.value) || 2850),
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">地面找平厚 (mm)</label>
                    <input
                      type="number"
                      step={10}
                      min={20}
                      max={150}
                      value={document.meta.floor_buildup_mm ?? 50}
                      onChange={(e) =>
                        onUpdateMeta({
                          floor_buildup_mm: Math.max(20, Number(e.target.value) || 50),
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
                    />
                  </div>
                </div>
              </div>
            </section>

            {/* Room Area Breakdown (Post-renovation if available) */}
            <section className="pt-4 border-t border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-800">
                  {activeProposal?.post_rooms?.length ? '拆改后空间拓扑表' : '功能空间面积表'}
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-400">
                  {activeProposal?.post_rooms?.length || base.rooms.length} 空间
                </span>
              </div>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden text-xs">
                {activeProposal?.post_rooms?.length
                  ? activeProposal.post_rooms.map((room) => (
                      <div key={room.id} className="px-2.5 py-1.5 flex items-center justify-between bg-white">
                        <span className="text-slate-700 truncate">{room.label}</span>
                        <span className="font-mono tabular-nums text-slate-500 shrink-0">
                          {room.area_m2.toFixed(1)} m²
                        </span>
                      </div>
                    ))
                  : base.rooms.map((room) => (
                      <div key={room.id} className="px-2.5 py-1.5 flex items-center justify-between bg-white">
                        <span className="text-slate-700">{room.original_label}</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {polygonAreaM2(room.polygon).toFixed(1)} m²
                        </span>
                      </div>
                    ))}
              </div>
            </section>

            {/* Ceiling & Lighting Summary (A-06 / A-07) */}
            {activeProposal?.ceiling_plan && (
              <section className="pt-4 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">天花与灯控汇总 (A-06/07)</h3>
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    {activeProposal.ceiling_plan.luminaires.length}灯 · {activeProposal.ceiling_plan.circuits.length}路
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="py-1.5 bg-slate-50 rounded-md">
                    <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                      {activeProposal.ceiling_plan.curtain_boxes.length}
                    </div>
                    <div className="text-[10px] text-slate-500">窗帘盒</div>
                  </div>
                  <div className="py-1.5 bg-slate-50 rounded-md">
                    <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                      {activeProposal.ceiling_plan.hvac_vents.filter((v) => v.kind === 'supply_return').length}
                    </div>
                    <div className="text-[10px] text-slate-500">空调风口</div>
                  </div>
                  <div className="py-1.5 bg-slate-50 rounded-md">
                    <div className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                      {activeProposal.ceiling_plan.circuits.filter((c) => c.control_type !== '1-way').length}
                    </div>
                    <div className="text-[10px] text-slate-500">双控回路</div>
                  </div>
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden text-[11px]">
                  {activeProposal.ceiling_plan.zones.slice(0, 8).map((z, idx) => (
                    <button
                      key={z.id}
                      type="button"
                      onClick={() => onQuickSelectEntity?.({ kind: 'ceiling_zone', index: idx }, 'ceiling')}
                      className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                    >
                      <span className="text-slate-700 truncate">
                        {z.room_label} · {z.kind === 'perimeter_hvac' ? '空调边吊' : z.kind === 'wet_aluminum' ? '厨卫吊顶' : '平顶'}
                      </span>
                      <span className="font-mono tabular-nums text-slate-900 shrink-0">
                        H+{z.finish_elevation_mm}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Floor Paving BOM Summary (A-08) */}
            {activeProposal?.paving_plan && (
              <section className="pt-4 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">地面铺贴算量 (A-08)</h3>
                  <span className="text-[11px] font-mono tabular-nums text-slate-400">
                    均损 {activeProposal.paving_plan.avg_waste_percent}%
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-slate-500 flex items-center justify-between">
                  <span>瓷砖 {activeProposal.paving_plan.total_tile_area_m2} m²</span>
                  <span>地板 {activeProposal.paving_plan.total_wood_area_m2} m²</span>
                  <span>
                    收口 {activeProposal.paving_plan.thresholds.filter((t) => t.kind !== 'continuous').length} 处
                  </span>
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden text-[11px]">
                  {activeProposal.paving_plan.zones.map((z, idx) => (
                    <button
                      key={z.id}
                      type="button"
                      onClick={() => onQuickSelectEntity?.({ kind: 'paving_zone', index: idx }, 'paving')}
                      className="w-full px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white hover:bg-blue-50/50 text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-slate-800 truncate">{z.room_label}</div>
                        <div className="text-[10px] text-slate-400 truncate">
                          {z.tile_width_mm}×{z.tile_height_mm}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-slate-600 shrink-0">
                        {z.total_order_count}片 · {z.waste_percent}%
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Standard CAD Block Library Quick Insert */}
            {activeProposal && (
              <section className="pt-4 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-800">预制标准 CAD 图块库</h3>
                  <span className="text-[11px] text-slate-400">点击插入平面</span>
                </div>
                <div className="space-y-1">
                  {Object.values(CAD_BLOCK_LIBRARY).map((blk) => (
                    <button
                      key={blk.block_name}
                      type="button"
                      onClick={() => onInsertFurnitureBlock(blk.block_name)}
                      className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 hover:border-blue-500 hover:bg-blue-50/40 flex items-center justify-between text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs text-slate-800 truncate">{blk.label}</div>
                        <div className="text-[10px] font-mono text-slate-400 truncate">
                          {blk.block_name}
                        </div>
                      </div>
                      <Plus className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </aside>
  );
};
