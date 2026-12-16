import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  HVAC_VENT_META,
  LUMINAIRE_META,
  MEP_POINT_META,
  type Beam,
  type BimDocument,
  type CeilingZone,
  type CrossDisciplineClash,
  type CurtainBox,
  type DataProvenance,
  type DesignProposal,
  type ExportSheetId,
  type FurnitureBlock,
  type HvacVent,
  type HvacVentKind,
  type LightingCircuit,
  type LuminaireKind,
  type LuminairePoint,
  type MepNode,
  type NewWall,
  type Opening,
  type PavingZone,
  type Point2D,
  type ProposalMepPoint,
  type ProposalMepPointKind,
  type RoomFinishOffset,
  type SelectedEntity,
  type SiteChecklistItem,
  type ThresholdStone,
  type Wall,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { getBlockDefinition } from '../shared/cadBlocks';
import { enforceAndSolveProposal } from '../lib/ergonomicSolver';
import {
  DEFAULT_OPENING_SPECS,
  computeOpeningPlacementOnWall,
  createDefaultRoomPolygon,
} from '../lib/baseEditorHelpers';
import {
  type SyncTargetSheet,
  applyRoomElevationUpdate,
  applyScaleCalibrationToDoc,
  enrichProposalWithConstructionPlans,
} from '../lib/constructionSync';
import { rebuildLightingCircuits } from '../lib/ceilingSolver';
import {
  optimizeSinglePavingZone,
  recalculatePavingZoneMetrics,
  summarizePavingPlan,
} from '../lib/pavingSolver';
import {
  type ClipboardSummary,
  type EntityClipboardState,
  buildClipboardPayload,
  canCopyEntity,
  executeClipboardPaste,
} from '../lib/entityClipboard';
import {
  applyQuickFixToDocument,
  applySiteChecklistToggle,
  applyVerifyActionToDocument,
  applyYellowIssueWaiver,
  removeYellowIssueWaiver,
} from '../lib/triColorAuditActions';
import { solveWallLengthChange } from '../lib/orthogonalWallSolver';
import { analyzeEditImpact } from '../lib/dependencyGraph';
import type { BimIssue, BimQuickFix, BimVerifyAction } from '../lib/rules';
import { useBimStore } from '../store/useBimStore';
import { useViewportStore } from '../store/useViewportStore';
import { useWorkflowStore } from '../store/useWorkflowStore';

function pointInPolygon(pt: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function applyMepPointMoveWithCrossLinks(
  p: DesignProposal,
  index: number,
  nextPos: Point2D
): DesignProposal {
  const mepList = p.mep_points || [];
  const target = mepList[index];
  if (!target) return p;
  const oldPos = target.position;
  const nextMepPoints = mepList.map((mp, i) =>
    i === index ? { ...mp, position: nextPos, source: 'manual' as const } : mp
  );

  let nextCeilingPlan = p.ceiling_plan;
  if (nextCeilingPlan && (target.kind === 'switch_panel' || target.label.includes('床头'))) {
    let circuitChanged = false;
    const updatedCircuits = nextCeilingPlan.circuits.map((c) => {
      const mepIds = c.switch_mep_ids
        ? [...c.switch_mep_ids]
        : c.switch_positions.map(() => null as string | null);
      let localChanged = false;
      const updatedPositions = c.switch_positions.map((sp, sIdx) => {
        const boundMatch = mepIds[sIdx] === target.id;
        const legacyNear =
          !mepIds[sIdx] && Math.hypot(sp[0] - oldPos[0], sp[1] - oldPos[1]) <= 160;
        if (boundMatch || legacyNear) {
          mepIds[sIdx] = target.id;
          localChanged = true;
          return nextPos;
        }
        return sp;
      });
      if (!localChanged) return c;
      circuitChanged = true;
      return {
        ...c,
        switch_positions: updatedPositions,
        switch_mep_ids: mepIds,
      };
    });
    if (circuitChanged) {
      nextCeilingPlan = {
        ...nextCeilingPlan,
        circuits: rebuildLightingCircuits(updatedCircuits, nextCeilingPlan.luminaires),
      };
    }
  }

  let nextPavingPlan = p.paving_plan;
  if (nextPavingPlan && target.kind === 'drain_outlet') {
    let pavingChanged = false;
    const updatedZones = nextPavingPlan.zones.map((z) => {
      if (!z.drain_slope_arrow) return z;
      const boundMatch = z.drain_mep_id === target.id;
      const legacyNear =
        !z.drain_mep_id &&
        Math.hypot(z.drain_slope_arrow.to[0] - oldPos[0], z.drain_slope_arrow.to[1] - oldPos[1]) <=
          160;
      if (!boundMatch && !legacyNear) return z;
      pavingChanged = true;
      return {
        ...z,
        drain_mep_id: target.id,
        drain_slope_arrow: {
          ...z.drain_slope_arrow,
          to: nextPos,
        },
      };
    });
    if (pavingChanged) {
      nextPavingPlan = {
        ...nextPavingPlan,
        zones: updatedZones,
      };
    }
  }

  return {
    ...p,
    mep_points: nextMepPoints,
    ceiling_plan: nextCeilingPlan,
    paving_plan: nextPavingPlan,
  };
}

export function applyFurnitureMoveWithCrossLinks(
  p: DesignProposal,
  index: number,
  nextCenter: Point2D,
  linkHosted: boolean
): DesignProposal {
  const prevFurn = p.furniture_blocks[index];
  if (!prevFurn) return p;
  const dx = Math.round(nextCenter[0] - prevFurn.insert_point[0]);
  const dy = Math.round(nextCenter[1] - prevFurn.insert_point[1]);

  let nextProposal: DesignProposal = {
    ...p,
    furniture_blocks: p.furniture_blocks.map((f, i) =>
      i === index ? { ...f, insert_point: nextCenter } : f
    ),
  };

  if (!linkHosted || (dx === 0 && dy === 0)) {
    return nextProposal;
  }

  const mepList = nextProposal.mep_points || [];
  for (let i = 0; i < mepList.length; i++) {
    const mp = mepList[i];
    if (mp.host_furniture_index === index) {
      const shiftedPos: Point2D = [mp.position[0] + dx, mp.position[1] + dy];
      nextProposal = applyMepPointMoveWithCrossLinks(nextProposal, i, shiftedPos);
    }
  }

  if (nextProposal.ceiling_plan) {
    let lumChanged = false;
    const nextLuminaires = nextProposal.ceiling_plan.luminaires.map((lt) => {
      if (lt.host_furniture_index !== index) return lt;
      lumChanged = true;
      return {
        ...lt,
        position: [lt.position[0] + dx, lt.position[1] + dy] as Point2D,
        end_position: lt.end_position
          ? ([lt.end_position[0] + dx, lt.end_position[1] + dy] as Point2D)
          : undefined,
      };
    });
    if (lumChanged) {
      nextProposal = {
        ...nextProposal,
        ceiling_plan: {
          ...nextProposal.ceiling_plan,
          luminaires: nextLuminaires,
          circuits: rebuildLightingCircuits(nextProposal.ceiling_plan.circuits, nextLuminaires),
        },
      };
    }
  }

  return nextProposal;
}

export interface UseBimMutationsParams {
  doc: BimDocument;
  activeProposal: DesignProposal | null;
  showToast: (msg: string) => void;
}

function entityStillExistsInDoc(
  doc: BimDocument,
  activeProposalId: string | null,
  entity: SelectedEntity
): boolean {
  if (!entity) return false;
  const base = doc.base_structure;
  const prop =
    (activeProposalId
      ? doc.design_proposals.find((p) => p.proposal_id === activeProposalId)
      : null) ||
    doc.design_proposals[0] ||
    null;

  switch (entity.kind) {
    case 'wall':
      return base.walls.some((w) => w.id === entity.id);
    case 'opening':
      return base.openings.some((o) => o.id === entity.id);
    case 'beam':
      return base.beams.some((b) => b.id === entity.id);
    case 'mep':
      return base.mep_nodes.some((m) => m.id === entity.id);
    case 'room':
      return (
        base.rooms.some((r) => r.id === entity.id) ||
        Boolean(prop?.post_rooms?.some((r) => r.id === entity.id))
      );
    case 'new_wall':
      return Boolean(prop && entity.index >= 0 && entity.index < prop.new_walls.length);
    case 'new_opening':
      return Boolean(prop && entity.index >= 0 && entity.index < prop.new_openings.length);
    case 'furniture':
      return Boolean(prop && entity.index >= 0 && entity.index < prop.furniture_blocks.length);
    case 'mep_point':
      return Boolean(prop && entity.index >= 0 && entity.index < (prop.mep_points?.length || 0));
    case 'ceiling_zone':
      return Boolean(
        prop?.ceiling_plan && entity.index >= 0 && entity.index < prop.ceiling_plan.zones.length
      );
    case 'curtain_box':
      return Boolean(
        prop?.ceiling_plan &&
          entity.index >= 0 &&
          entity.index < prop.ceiling_plan.curtain_boxes.length
      );
    case 'hvac_vent':
      return Boolean(
        prop?.ceiling_plan &&
          entity.index >= 0 &&
          entity.index < prop.ceiling_plan.hvac_vents.length
      );
    case 'luminaire':
      return Boolean(
        prop?.ceiling_plan &&
          entity.index >= 0 &&
          entity.index < prop.ceiling_plan.luminaires.length
      );
    case 'paving_zone':
      return Boolean(
        prop?.paving_plan && entity.index >= 0 && entity.index < prop.paving_plan.zones.length
      );
    case 'threshold':
      return Boolean(
        prop?.paving_plan && entity.index >= 0 && entity.index < prop.paving_plan.thresholds.length
      );
    default:
      return false;
  }
}

export function useBimMutations({ doc, activeProposal, showToast }: UseBimMutationsParams) {
  const aiOriginalProposals = useBimStore((s) => s.aiOriginalProposals);
  const commitDoc = useBimStore((s) => s.commitDoc);
  const commitDebounced = useBimStore((s) => s.commitDebounced);
  const updateDocDuringDrag = useBimStore((s) => s.updateDocDuringDrag);
  const setDocNoHistory = useBimStore((s) => s.setDocNoHistory);
  const undoBim = useBimStore((s) => s.undo);
  const redoBim = useBimStore((s) => s.redo);

  const selectedEntity = useViewportStore((s) => s.selectedEntity);
  const selectedEntities = useViewportStore((s) => s.selectedEntities);
  const activeTool = useViewportStore((s) => s.activeTool);
  const designSheet = useViewportStore((s) => s.designSheet);
  const showQuadPreview = useViewportStore((s) => s.showQuadPreview);
  const linkFurnitureMove = useViewportStore((s) => s.linkFurnitureMove);
  const pendingOpeningType = useViewportStore((s) => s.pendingOpeningType);
  const newDoorType = useViewportStore((s) => s.newDoorType);
  const setSelectedEntity = useViewportStore((s) => s.setSelectedEntity);
  const setSelectedEntities = useViewportStore((s) => s.setSelectedEntities);
  const setActiveTool = useViewportStore((s) => s.setActiveTool);
  const setFocusPoint = useViewportStore((s) => s.setFocusPoint);
  const setDesignSheet = useViewportStore((s) => s.setDesignSheet);
  const setShowQuadPreview = useViewportStore((s) => s.setShowQuadPreview);
  const setShowMepOverlay = useViewportStore((s) => s.setShowMepOverlay);
  const setPendingFurnitureBlock = useViewportStore((s) => s.setPendingFurnitureBlock);
  const setPendingFurnitureRotation = useViewportStore((s) => s.setPendingFurnitureRotation);

  const stage = useWorkflowStore((s) => s.stage);
  const setStage = useWorkflowStore((s) => s.setStage);
  const setLeftPanelOpen = useWorkflowStore((s) => s.setLeftPanelOpen);
  const setRightPanelOpen = useWorkflowStore((s) => s.setRightPanelOpen);

  const [entityClipboard, setEntityClipboard] = useState<EntityClipboardState | null>(null);

  const handleUndo = useCallback(() => {
    undoBim();
    const { doc: restoredDoc, activeProposalId } = useBimStore.getState();
    const curSel = useViewportStore.getState().selectedEntity;
    if (curSel && !entityStillExistsInDoc(restoredDoc, activeProposalId, curSel)) {
      setSelectedEntity(null);
    }
  }, [undoBim, setSelectedEntity]);

  const handleRedo = useCallback(() => {
    redoBim();
    const { doc: restoredDoc, activeProposalId } = useBimStore.getState();
    const curSel = useViewportStore.getState().selectedEntity;
    if (curSel && !entityStillExistsInDoc(restoredDoc, activeProposalId, curSel)) {
      setSelectedEntity(null);
    }
  }, [redoBim, setSelectedEntity]);

  const handleToggleBaselineLock = useCallback(() => {
    const nextLocked = !doc.meta.baseline_locked;
    setDocNoHistory((prev) => ({
      ...prev,
      meta: { ...prev.meta, baseline_locked: nextLocked },
    }));
    setActiveTool('select');
    if (nextLocked) {
      setStage('design');
      showToast('原始结构基准已锁定，进入 AI 方案设计');
    } else {
      showToast('原始结构基准已解锁，可继续微调墙体与管井');
    }
  }, [doc.meta.baseline_locked, setDocNoHistory, setActiveTool, setStage, showToast]);

  const handleToggleWallLoadBearing = useCallback(
    (wallId: string) => {
      if (doc.meta.baseline_locked) return;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.map((w) =>
            w.id === wallId
              ? {
                  ...w,
                  is_load_bearing: !w.is_load_bearing,
                  demolishable: w.is_load_bearing,
                  thickness: !w.is_load_bearing
                    ? Math.max(200, w.thickness)
                    : Math.min(120, w.thickness),
                  structural_role: !w.is_load_bearing ? 'load_bearing_wall' : 'partition_wall',
                  load_bearing_source: 'manual',
                  user_verified: true,
                }
              : w
          ),
        },
      }));
    },
    [doc.meta.baseline_locked, commitDoc]
  );

  const handleUpdateWall = useCallback(
    (updated: Wall) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.map((w) => (w.id === updated.id ? updated : w)),
        },
      }));
    },
    [commitDoc]
  );

  const handleUpdateWallEndpoint = useCallback(
    (wallId: string, which: 'start' | 'end', nextPt: Point2D) => {
      updateDocDuringDrag((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.map((w) =>
            w.id === wallId ? { ...w, [which]: nextPt } : w
          ),
        },
      }));
    },
    [updateDocDuringDrag]
  );

  const handleTranslateWall = useCallback(
    (wallId: string, start: Point2D, end: Point2D) => {
      updateDocDuringDrag((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.map((w) =>
            w.id === wallId ? { ...w, start, end } : w
          ),
        },
      }));
    },
    [updateDocDuringDrag]
  );

  const handleAddWall = useCallback(
    (start: Point2D, end: Point2D) => {
      const nextId = `w_${String(doc.base_structure.walls.length + 1).padStart(2, '0')}`;
      const newWall: Wall = {
        id: nextId,
        start,
        end,
        thickness: 120,
        is_load_bearing: false,
        demolishable: true,
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: [...prev.base_structure.walls, newWall],
        },
      }));
      setSelectedEntity({ kind: 'wall', id: nextId });
    },
    [doc.base_structure.walls.length, commitDoc, setSelectedEntity]
  );

  const handleSolveWallLength = useCallback(
    (
      wallId: string,
      targetLengthMm: number,
      linkCorners = true,
      anchorEnd: 'start' | 'center' | 'end' = 'start'
    ): { ok: boolean; reason?: string } => {
      if (doc.meta.baseline_locked) return { ok: false, reason: '底图已锁定' };
      if (!linkCorners) {
        const w = doc.base_structure.walls.find((x) => x.id === wallId);
        if (!w) return { ok: false, reason: '未找到墙体' };
        const curLen = wallLengthMm(w.start, w.end);
        if (curLen < 1) return { ok: false, reason: '墙长无效' };
        const ux = (w.end[0] - w.start[0]) / curLen;
        const uy = (w.end[1] - w.start[1]) / curLen;
        const delta = targetLengthMm - curLen;
        let nextStart: Point2D = w.start;
        let nextEnd: Point2D = w.end;
        if (anchorEnd === 'start') {
          nextEnd = [
            Math.round(w.start[0] + ux * targetLengthMm),
            Math.round(w.start[1] + uy * targetLengthMm),
          ];
        } else if (anchorEnd === 'end') {
          nextStart = [
            Math.round(w.end[0] - ux * targetLengthMm),
            Math.round(w.end[1] - uy * targetLengthMm),
          ];
        } else {
          nextStart = [
            Math.round(w.start[0] - (ux * delta) / 2),
            Math.round(w.start[1] - (uy * delta) / 2),
          ];
          nextEnd = [
            Math.round(w.end[0] + (ux * delta) / 2),
            Math.round(w.end[1] + (uy * delta) / 2),
          ];
        }
        commitDoc(
          (prev) => ({
            ...prev,
            meta: {
              ...prev.meta,
              calibrated_wall_ids: Array.from(
                new Set([...(prev.meta.calibrated_wall_ids || []), wallId])
              ),
            },
            base_structure: {
              ...prev.base_structure,
              walls: prev.base_structure.walls.map((x) =>
                x.id === wallId ? { ...x, start: nextStart, end: nextEnd } : x
              ),
            },
          }),
          `调整 ${wallId} 净长至 ${Math.round(targetLengthMm)}mm`
        );
        showToast(`已单墙调整 ${wallId} 净长至 ${Math.round(targetLengthMm)}mm`);
        return { ok: true };
      }

      const res = solveWallLengthChange(doc, wallId, targetLengthMm, { anchorEnd });
      if (!res.ok) {
        showToast(res.reason || '墙体联动闭合解算未通过');
        return { ok: false, reason: res.reason };
      }
      commitDoc(() => res.document, `联动校准 ${wallId} 净长至 ${Math.round(targetLengthMm)}mm`);
      showToast(
        `已实测校准 ${wallId}（${res.deltaMm >= 0 ? '+' : ''}${res.deltaMm}mm），联动平移 ${res.movedWallIds.length} 面墙、更新 ${res.updatedRoomIds.length} 个房间`
      );
      return { ok: true };
    },
    [doc, commitDoc, showToast]
  );

  const handleDeleteWall = useCallback(
    (wallId: string) => {
      const impact = analyzeEditImpact(doc, activeProposal, { kind: 'delete_wall', wallId });
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.filter((w) => w.id !== wallId),
          openings: prev.base_structure.openings.filter((o) => o.wall_id !== wallId),
        },
      }));
      setSelectedEntity(null);
      if (impact.totalAffected > 0) {
        showToast(`注意：${impact.summaryText}（按 Ctrl+Z 可撤销）`);
      }
    },
    [doc, activeProposal, commitDoc, setSelectedEntity, showToast]
  );

  const handleUpdateOpening = useCallback(
    (updated: Opening) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.map((o) => (o.id === updated.id ? updated : o)),
        },
      }));
    },
    [commitDoc]
  );

  const handleUpdateOpeningDrag = useCallback(
    (openingId: string, patch: { offset_from_start?: number; width?: number }) => {
      updateDocDuringDrag((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.map((o) =>
            o.id === openingId ? { ...o, ...patch, source: 'verified' } : o
          ),
        },
      }));
    },
    [updateDocDuringDrag]
  );

  const handleAddBaseOpening = useCallback(
    (wallId: string, clickWorldPt: Point2D) => {
      if (doc.meta.baseline_locked) return;
      const hostWall = doc.base_structure.walls.find((w) => w.id === wallId);
      if (!hostWall) return;
      const spec = DEFAULT_OPENING_SPECS[pendingOpeningType];
      const placed = computeOpeningPlacementOnWall(hostWall, clickWorldPt, spec.width);
      if (!placed) {
        showToast('该墙段过短（不足 300mm），无法放置门窗洞口');
        return;
      }
      const existingIds = new Set(doc.base_structure.openings.map((o) => o.id));
      let seq = doc.base_structure.openings.length + 1;
      const prefix = spec.type === 'window' || spec.type === 'bay_window' ? 'win' : 'door';
      let nextId = `${prefix}_${String(seq).padStart(2, '0')}`;
      while (existingIds.has(nextId)) {
        seq += 1;
        nextId = `${prefix}_${String(seq).padStart(2, '0')}`;
      }
      const newOpening: Opening = {
        id: nextId,
        wall_id: wallId,
        type: spec.type,
        offset_from_start: placed.offset_from_start,
        width: placed.width,
        height: spec.height,
        sill_height_ld: spec.sill_height_ld,
        swing_dir: spec.swing_dir,
        source: 'verified',
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: [...prev.base_structure.openings, newOpening],
        },
      }));
      setSelectedEntity({ kind: 'opening', id: nextId });
      setRightPanelOpen(true);
      showToast(`已添加${spec.label}（${placed.width}×${spec.height}mm），可拖动移位或调宽`);
    },
    [
      doc.meta.baseline_locked,
      doc.base_structure.walls,
      doc.base_structure.openings,
      pendingOpeningType,
      commitDoc,
      setSelectedEntity,
      setRightPanelOpen,
      showToast,
    ]
  );

  const handleDeleteOpening = useCallback(
    (openingId: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.filter((o) => o.id !== openingId),
        },
      }));
      setSelectedEntity(null);
      showToast('已删除该门窗洞口');
    },
    [commitDoc, setSelectedEntity, showToast]
  );

  const handleUpdateBeam = useCallback(
    (updated: Beam) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          beams: prev.base_structure.beams.map((b) => (b.id === updated.id ? updated : b)),
        },
      }));
    },
    [commitDoc]
  );

  const handleUpdateBeamEndpoint = useCallback(
    (beamId: string, which: 'start' | 'end', nextPt: Point2D) => {
      updateDocDuringDrag((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          beams: prev.base_structure.beams.map((b) =>
            b.id === beamId ? { ...b, [which]: nextPt, source: 'verified' } : b
          ),
        },
      }));
    },
    [updateDocDuringDrag]
  );

  const handleAddBeam = useCallback(
    (start: Point2D, end: Point2D) => {
      const existingIds = new Set(doc.base_structure.beams.map((b) => b.id));
      let seq = doc.base_structure.beams.length + 1;
      let nextId = `beam_${String(seq).padStart(2, '0')}`;
      while (existingIds.has(nextId)) {
        seq += 1;
        nextId = `beam_${String(seq).padStart(2, '0')}`;
      }
      const newBeam: Beam = {
        id: nextId,
        start,
        end,
        width_lk: 240,
        height_lg: 360,
        source: 'verified',
        is_custom: true,
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          beams: [...prev.base_structure.beams, newBeam],
        },
      }));
      setSelectedEntity({ kind: 'beam', id: nextId });
      setRightPanelOpen(true);
      showToast(`已补充结构梁 ${nextId}（LK240×LG360），可在右侧直接调整截面`);
    },
    [doc.base_structure.beams, commitDoc, setSelectedEntity, setRightPanelOpen, showToast]
  );

  const handleDeleteBeam = useCallback(
    (id: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          beams: prev.base_structure.beams.filter((b) => b.id !== id),
        },
      }));
      setSelectedEntity(null);
    },
    [commitDoc, setSelectedEntity]
  );

  const handleUpdateRoom = useCallback(
    (
      roomId: string,
      patch: {
        elevation_mm?: number;
        elevation_source?: DataProvenance;
        original_label?: string;
        finish_offset?: RoomFinishOffset;
      }
    ) => {
      commitDoc((prev) => applyRoomElevationUpdate(prev, roomId, patch));
    },
    [commitDoc]
  );

  const handleAddRoom = useCallback(
    (center: Point2D) => {
      if (doc.meta.baseline_locked) return;
      const existingIds = new Set(doc.base_structure.rooms.map((r) => r.id));
      let seq = doc.base_structure.rooms.length + 1;
      let nextId = `room_${String(seq).padStart(2, '0')}`;
      while (existingIds.has(nextId)) {
        seq += 1;
        nextId = `room_${String(seq).padStart(2, '0')}`;
      }
      const nextRoom = {
        id: nextId,
        original_label: `新房间 ${seq}`,
        polygon: createDefaultRoomPolygon(center),
        elevation_mm: 0,
        elevation_source: 'verified' as const,
        adjacent_room_ids: [],
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: [...prev.base_structure.rooms, nextRoom],
        },
      }));
      setActiveTool('select');
      setSelectedEntity({ kind: 'room', id: nextId });
      setRightPanelOpen(true);
      showToast('已添加矩形房间，可拖动顶点调整轮廓或在右侧改名');
    },
    [
      doc.meta.baseline_locked,
      doc.base_structure.rooms,
      commitDoc,
      setActiveTool,
      setSelectedEntity,
      setRightPanelOpen,
      showToast,
    ]
  );

  const handleDeleteRoom = useCallback(
    (roomId: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: prev.base_structure.rooms.filter((r) => r.id !== roomId),
        },
      }));
      setSelectedEntity(null);
      showToast('已删除该房间区域');
    },
    [commitDoc, setSelectedEntity, showToast]
  );

  const handleUpdateRoomPolygon = useCallback(
    (roomId: string, polygon: Point2D[], isDrag = false) => {
      const updater = (prev: BimDocument): BimDocument => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          rooms: prev.base_structure.rooms.map((r) =>
            r.id === roomId ? { ...r, polygon } : r
          ),
        },
      });
      if (isDrag) {
        updateDocDuringDrag(updater);
      } else {
        commitDoc(updater);
      }
    },
    [commitDoc, updateDocDuringDrag]
  );

  const handleConfirmWallVerified = useCallback(
    (wallId: string) => {
      if (doc.meta.baseline_locked) return;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.map((w) =>
            w.id === wallId ? { ...w, user_verified: true, load_bearing_source: 'manual' } : w
          ),
        },
      }));
      showToast(`已确认 ${wallId} 结构属性`);
    },
    [doc.meta.baseline_locked, commitDoc, showToast]
  );

  const handleConfirmAllLoadBearing = useCallback(() => {
    if (doc.meta.baseline_locked) return;
    commitDoc((prev) => ({
      ...prev,
      base_structure: {
        ...prev.base_structure,
        walls: prev.base_structure.walls.map((w) =>
          w.is_load_bearing ? { ...w, user_verified: true } : w
        ),
      },
    }));
    showToast('已一键确认全部承重墙');
  }, [doc.meta.baseline_locked, commitDoc, showToast]);

  const handleSplitWallAtMidpoint = useCallback(
    (wallId: string) => {
      if (doc.meta.baseline_locked) return;
      const target = doc.base_structure.walls.find((w) => w.id === wallId);
      if (!target) return;
      const len = wallLengthMm(target.start, target.end);
      if (len < 600) {
        showToast('墙段长度不足 600mm，无法打断');
        return;
      }
      const midPt: Point2D = [
        Math.round((target.start[0] + target.end[0]) / 2 / 10) * 10,
        Math.round((target.start[1] + target.end[1]) / 2 / 10) * 10,
      ];
      const halfLen = wallLengthMm(target.start, midPt);
      const existingIds = new Set(doc.base_structure.walls.map((w) => w.id));
      let seq = doc.base_structure.walls.length + 1;
      let secondId = `${wallId}_B`;
      while (existingIds.has(secondId)) {
        secondId = `W_SP_${seq++}`;
      }
      const wA: Wall = { ...target, end: midPt, user_verified: true };
      const wB: Wall = { ...target, id: secondId, start: midPt, user_verified: true };

      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          walls: prev.base_structure.walls.flatMap((w) => (w.id === wallId ? [wA, wB] : [w])),
          openings: prev.base_structure.openings.map((op) => {
            if (op.wall_id !== wallId) return op;
            const centerOff = op.offset_from_start + op.width / 2;
            if (centerOff >= halfLen) {
              return {
                ...op,
                wall_id: secondId,
                offset_from_start: Math.max(0, Math.round(op.offset_from_start - halfLen)),
              };
            }
            return op;
          }),
        },
      }));
      setSelectedEntity({ kind: 'wall', id: wallId });
      showToast(`已打断 ${wallId}，可分别切换两段承重/拆改属性`);
    },
    [doc.meta.baseline_locked, doc.base_structure.walls, commitDoc, setSelectedEntity, showToast]
  );

  const handleCalibrateScaleByWall = useCallback(
    (wallId: string, targetMm: number) => {
      if (doc.meta.baseline_locked) return;
      const target = doc.base_structure.walls.find((w) => w.id === wallId);
      if (!target) return;
      const curLen = wallLengthMm(target.start, target.end);
      if (curLen < 100 || !Number.isFinite(targetMm) || targetMm < 200 || targetMm > 50000) return;
      const ratio = targetMm / curLen;
      if (ratio < 0.1 || ratio > 10) return;
      commitDoc((prev) => applyScaleCalibrationToDoc(prev, ratio));
      showToast(`已按 ${wallId} 实测 ${Math.round(targetMm)}mm 完成全图全局定尺`);
    },
    [doc.meta.baseline_locked, doc.base_structure.walls, commitDoc, showToast]
  );

  const handleMaterializeGhostMep = useCallback(
    (mepId: string) => {
      if (doc.meta.baseline_locked) return;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.map((m) =>
            m.id === mepId
              ? { ...m, is_suggested_ghost: false, movable: false, source: 'verified' }
              : m
          ),
        },
      }));
      setSelectedEntity({ kind: 'mep', id: mepId });
      showToast('已确认实体化厨卫管井，可拖动调整准确角落位置');
    },
    [doc.meta.baseline_locked, commitDoc, setSelectedEntity, showToast]
  );

  const handleDismissGhostMep = useCallback(
    (mepId: string) => {
      if (doc.meta.baseline_locked) return;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.filter((m) => m.id !== mepId),
        },
      }));
      showToast('已移除建议管井提示');
    },
    [doc.meta.baseline_locked, commitDoc, showToast]
  );

  const handleUpdateOpeningType = useCallback(
    (openingId: string, nextType: Opening['type']) => {
      if (doc.meta.baseline_locked) return;
      const spec = DEFAULT_OPENING_SPECS[nextType];
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.map((op) =>
            op.id === openingId
              ? {
                  ...op,
                  type: nextType,
                  height: spec.height,
                  sill_height_ld: spec.sill_height_ld,
                  swing_dir: spec.swing_dir ? op.swing_dir || spec.swing_dir : null,
                  source: 'verified',
                }
              : op
          ),
        },
      }));
    },
    [doc.meta.baseline_locked, commitDoc]
  );

  const handleApplyScaleCalibration = useCallback(
    (ratio: number, measuredMm: number, targetMm: number) => {
      if (!Number.isFinite(ratio) || ratio < 0.1 || ratio > 10) return;
      commitDoc((prev) => applyScaleCalibrationToDoc(prev, ratio));
      showToast(`比例尺已校准（${measuredMm}mm → ${targetMm}mm，缩放系数 ${ratio.toFixed(3)}）`);
    },
    [commitDoc, showToast]
  );

  const handleUpdateMep = useCallback(
    (updated: MepNode) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.map((m) => (m.id === updated.id ? updated : m)),
        },
      }));
    },
    [commitDoc]
  );

  const handleMoveMepNode = useCallback(
    (mepId: string, center: Point2D) => {
      updateDocDuringDrag((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.map((m) =>
            m.id === mepId ? { ...m, center, source: 'verified' } : m
          ),
        },
      }));
    },
    [updateDocDuringDrag]
  );

  const handleAddMepNode = useCallback(
    (center: Point2D) => {
      const existingIds = new Set(doc.base_structure.mep_nodes.map((m) => m.id));
      let seq = doc.base_structure.mep_nodes.length + 1;
      let nextId = `pipe_${String(seq).padStart(2, '0')}`;
      while (existingIds.has(nextId)) {
        seq += 1;
        nextId = `pipe_${String(seq).padStart(2, '0')}`;
      }
      const node: MepNode = {
        id: nextId,
        type: 'sewage_stack',
        center,
        radius: 55,
        movable: false,
        source: 'verified',
      };
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: [...prev.base_structure.mep_nodes, node],
        },
      }));
      setSelectedEntity({ kind: 'mep', id: nextId });
      setRightPanelOpen(true);
    },
    [doc.base_structure.mep_nodes, commitDoc, setSelectedEntity, setRightPanelOpen]
  );

  const handleDeleteMep = useCallback(
    (id: string) => {
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          mep_nodes: prev.base_structure.mep_nodes.filter((m) => m.id !== id),
        },
      }));
      setSelectedEntity(null);
    },
    [commitDoc, setSelectedEntity]
  );

  // Proposal-level helpers
  const commitActiveProposal = useCallback(
    (updater: (p: DesignProposal) => DesignProposal) => {
      if (!activeProposal) return;
      const targetId = activeProposal.proposal_id;
      commitDoc((prev) => ({
        ...prev,
        design_proposals: prev.design_proposals.map((p) =>
          p.proposal_id === targetId ? updater(p) : p
        ),
      }));
    },
    [activeProposal, commitDoc]
  );

  const commitActiveProposalDebounced = useCallback(
    (
      groupKey: string,
      updater: (p: DesignProposal) => DesignProposal,
      windowMs = 400,
      label?: string
    ) => {
      if (!activeProposal) return;
      const targetId = activeProposal.proposal_id;
      commitDebounced(
        groupKey,
        (prev) => ({
          ...prev,
          design_proposals: prev.design_proposals.map((p) =>
            p.proposal_id === targetId ? updater(p) : p
          ),
        }),
        windowMs,
        label
      );
    },
    [activeProposal, commitDebounced]
  );

  const dragActiveProposal = useCallback(
    (updater: (p: DesignProposal) => DesignProposal) => {
      if (!activeProposal) return;
      const targetId = activeProposal.proposal_id;
      updateDocDuringDrag((prev) => ({
        ...prev,
        design_proposals: prev.design_proposals.map((p) =>
          p.proposal_id === targetId ? updater(p) : p
        ),
      }));
    },
    [activeProposal, updateDocDuringDrag]
  );

  const detectRoomIdAtPoint = useCallback(
    (pt: Point2D): string => {
      const rooms = doc.base_structure.rooms;
      for (const r of rooms) {
        if (r.polygon.length >= 3 && pointInPolygon(pt, r.polygon)) {
          return r.id;
        }
      }
      let bestId = rooms[0]?.id || 'r_living';
      let bestDist = Infinity;
      for (const r of rooms) {
        const c = polygonCentroid(r.polygon);
        const d = Math.hypot(c[0] - pt[0], c[1] - pt[1]);
        if (d < bestDist) {
          bestDist = d;
          bestId = r.id;
        }
      }
      return bestId;
    },
    [doc.base_structure.rooms]
  );

  const handleMoveFurniture = useCallback(
    (index: number, nextCenter: Point2D) => {
      dragActiveProposal((p) =>
        applyFurnitureMoveWithCrossLinks(p, index, nextCenter, linkFurnitureMove)
      );
    },
    [dragActiveProposal, linkFurnitureMove]
  );

  const handleUpdateFurniture = useCallback(
    (index: number, furn: FurnitureBlock) => {
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: p.furniture_blocks.map((f, i) => (i === index ? furn : f)),
      }));
    },
    [commitActiveProposal]
  );

  const handleDeleteFurniture = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: p.furniture_blocks.filter((_, i) => i !== index),
        mep_points: p.mep_points?.map((mp) => {
          if (mp.host_furniture_index === undefined) return mp;
          if (mp.host_furniture_index === index) return { ...mp, host_furniture_index: undefined };
          if (mp.host_furniture_index > index) {
            return { ...mp, host_furniture_index: mp.host_furniture_index - 1 };
          }
          return mp;
        }),
        ceiling_plan: p.ceiling_plan
          ? {
              ...p.ceiling_plan,
              luminaires: p.ceiling_plan.luminaires.map((lt) => {
                if (lt.host_furniture_index === undefined) return lt;
                if (lt.host_furniture_index === index) {
                  return { ...lt, host_furniture_index: undefined };
                }
                if (lt.host_furniture_index > index) {
                  return { ...lt, host_furniture_index: lt.host_furniture_index - 1 };
                }
                return lt;
              }),
            }
          : undefined,
      }));
      setSelectedEntity(null);
    },
    [commitActiveProposal, setSelectedEntity]
  );

  const handleToggleDemolishWall = useCallback(
    (wallId: string) => {
      if (!activeProposal) return;
      const wall = doc.base_structure.walls.find((w) => w.id === wallId);
      if (!wall) return;
      if (wall.is_load_bearing) {
        showToast('该墙体为承重墙，结构红线严禁拆除');
        return;
      }
      const alreadyDemo = activeProposal.demolished_walls.some((d) => d.wall_id === wallId);
      const impact = !alreadyDemo
        ? analyzeEditImpact(doc, activeProposal, { kind: 'demolish_wall', wallId })
        : null;
      commitActiveProposal((p) => ({
        ...p,
        demolished_walls: alreadyDemo
          ? p.demolished_walls.filter((d) => d.wall_id !== wallId)
          : [...p.demolished_walls, { wall_id: wallId, segment: [wall.start, wall.end] }],
      }));
      showToast(
        alreadyDemo
          ? '已恢复保留该非承重墙（已同步至 A-02 墙体拆除图）'
          : impact && impact.totalAffected > 0
            ? `已拆改该墙（提示：${impact.summaryText}，按 Ctrl+Z 可撤销）`
            : '已标记拆除该非承重墙（已同步至 A-02 墙体拆除图）'
      );
    },
    [activeProposal, doc.base_structure.walls, commitActiveProposal, showToast]
  );

  const handleAddNewWall = useCallback(
    (start: Point2D, end: Point2D) => {
      if (!activeProposal) return;
      const nextIdx = activeProposal.new_walls.length;
      const newWall: NewWall = {
        id: `nw_${String(nextIdx + 1).padStart(2, '0')}`,
        start,
        end,
        thickness: 120,
        material: 'light_brick',
      };
      commitActiveProposal((p) => ({
        ...p,
        new_walls: [...p.new_walls, newWall],
      }));
      setSelectedEntity({ kind: 'new_wall', index: nextIdx });
      showToast('已绘制新建隔墙（已同步至 A-03 新建墙体图）');
    },
    [activeProposal, commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleUpdateNewWall = useCallback(
    (index: number, updated: NewWall) => {
      commitActiveProposal((p) => ({
        ...p,
        new_walls: p.new_walls.map((nw, i) => (i === index ? updated : nw)),
      }));
    },
    [commitActiveProposal]
  );

  const handleUpdateNewWallEndpoint = useCallback(
    (index: number, which: 'start' | 'end', nextPt: Point2D) => {
      dragActiveProposal((p) => ({
        ...p,
        new_walls: p.new_walls.map((nw, i) => (i === index ? { ...nw, [which]: nextPt } : nw)),
      }));
    },
    [dragActiveProposal]
  );

  const handleDeleteNewWall = useCallback(
    (index: number) => {
      commitActiveProposal((p) => {
        const targetWall = p.new_walls[index];
        return {
          ...p,
          new_walls: p.new_walls.filter((_, i) => i !== index),
          new_openings: targetWall
            ? p.new_openings.filter((op) => op.wall_id !== targetWall.id)
            : p.new_openings,
        };
      });
      setSelectedEntity(null);
      showToast('已删除该新建隔墙');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleAddDoorOnWall = useCallback(
    (
      wallId: string,
      wallStart: Point2D,
      wallEnd: Point2D,
      isLoadBearing: boolean,
      clickWorldPt: Point2D
    ) => {
      if (!activeProposal) return;
      if (isLoadBearing) {
        showToast('承重墙为结构红线，严禁新开洞口');
        return;
      }
      const doorWidth = newDoorType === 'sliding_door' ? 1500 : 850;
      const len = wallLengthMm(wallStart, wallEnd);
      if (len < doorWidth + 160) {
        showToast(`该墙段长度仅 ${Math.round(len)}mm，不足以开启 ${doorWidth}mm 门洞`);
        return;
      }
      const ux = (wallEnd[0] - wallStart[0]) / len;
      const uy = (wallEnd[1] - wallStart[1]) / len;
      const proj = (clickWorldPt[0] - wallStart[0]) * ux + (clickWorldPt[1] - wallStart[1]) * uy;
      const clamped = Math.max(80, Math.min(len - doorWidth - 80, proj - doorWidth / 2));
      const offset = Math.max(80, Math.min(len - doorWidth - 80, Math.round(clamped / 50) * 50));

      const nextIdx = activeProposal.new_openings.length;
      const newOpening: Opening = {
        id: `nd_${String(nextIdx + 1).padStart(2, '0')}`,
        wall_id: wallId,
        type: newDoorType,
        offset_from_start: offset,
        width: doorWidth,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: newDoorType === 'sliding_door' ? null : 'left_in',
      };
      commitActiveProposal((p) => ({
        ...p,
        new_openings: [...p.new_openings, newOpening],
      }));
      setSelectedEntity({ kind: 'new_opening', index: nextIdx });
      showToast(
        `已开启 ${newDoorType === 'sliding_door' ? '推拉门' : '平开门'}（已同步至 A-03 与 A-04 图纸）`
      );
    },
    [activeProposal, newDoorType, commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleUpdateNewOpening = useCallback(
    (index: number, updated: Opening) => {
      commitActiveProposal((p) => ({
        ...p,
        new_openings: p.new_openings.map((op, i) => (i === index ? updated : op)),
      }));
    },
    [commitActiveProposal]
  );

  const handleDeleteNewOpening = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        new_openings: p.new_openings.filter((_, i) => i !== index),
      }));
      setSelectedEntity(null);
      showToast('已删除该新开门洞');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handlePlaceFurnitureAt = useCallback(
    (blockName: string, center: Point2D, rotationDeg: number) => {
      if (!activeProposal) return;
      const def = getBlockDefinition(blockName);
      const newBlock: FurnitureBlock = {
        block_name: def.block_name,
        room_id: detectRoomIdAtPoint(center),
        insert_point: center,
        rotation_deg: rotationDeg,
        width: def.defaultWidth,
        depth: def.defaultDepth,
      };
      const nextIdx = activeProposal.furniture_blocks.length;
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: [...p.furniture_blocks, newBlock],
      }));
      setSelectedEntity({ kind: 'furniture', index: nextIdx });
      showToast(`已放置 ${def.label}（可继续点击放置，或按 Esc 返回选择）`);
    },
    [activeProposal, detectRoomIdAtPoint, commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleInsertFurnitureBlock = useCallback(
    (blockName: string) => {
      if (!activeProposal) return;
      setPendingFurnitureBlock(blockName);
      setPendingFurnitureRotation(0);
      setStage('design');
      setActiveTool('place_furniture');
      const def = getBlockDefinition(blockName);
      showToast(`已切换至放置「${def.label}」，请在画布上点击位置（按 R 旋转）`);
    },
    [
      activeProposal,
      setPendingFurnitureBlock,
      setPendingFurnitureRotation,
      setStage,
      setActiveTool,
      showToast,
    ]
  );

  const handleRotateSelectedFurniture = useCallback(() => {
    if (activeTool === 'place_furniture') {
      setPendingFurnitureRotation((r) => (r + 90) % 360);
      return;
    }
    if (!activeProposal) return;
    if (selectedEntity?.kind === 'furniture') {
      const idx = selectedEntity.index;
      commitActiveProposal((p) => ({
        ...p,
        furniture_blocks: p.furniture_blocks.map((f, i) =>
          i === idx ? { ...f, rotation_deg: (f.rotation_deg + 90) % 360 } : f
        ),
      }));
    } else if (selectedEntity?.kind === 'hvac_vent') {
      const idx = selectedEntity.index;
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                  i === idx
                    ? { ...v, rotation_deg: (v.rotation_deg + 90) % 360, source: 'manual' as const }
                    : v
                ),
              },
            }
          : p
      );
    }
  }, [activeTool, activeProposal, selectedEntity, commitActiveProposal, setPendingFurnitureRotation]);

  const handleDuplicateSelectedFurniture = useCallback(() => {
    if (!activeProposal || selectedEntity?.kind !== 'furniture') return;
    const source = activeProposal.furniture_blocks[selectedEntity.index];
    if (!source) return;
    const clone: FurnitureBlock = {
      ...source,
      insert_point: [source.insert_point[0] + 250, source.insert_point[1] + 250],
    };
    const nextIdx = activeProposal.furniture_blocks.length;
    commitActiveProposal((p) => ({
      ...p,
      furniture_blocks: [...p.furniture_blocks, clone],
    }));
    setSelectedEntity({ kind: 'furniture', index: nextIdx });
    showToast('已复制当前家具图块');
  }, [activeProposal, selectedEntity, commitActiveProposal, setSelectedEntity, showToast]);

  const handleFlipSelectedOpening = useCallback(() => {
    const cycle: Record<Exclude<Opening['swing_dir'], null>, Exclude<Opening['swing_dir'], null>> = {
      left_in: 'right_in',
      right_in: 'right_out',
      right_out: 'left_out',
      left_out: 'left_in',
    };
    if (selectedEntity?.kind === 'opening') {
      const targetId = selectedEntity.id;
      commitDoc((prev) => ({
        ...prev,
        base_structure: {
          ...prev.base_structure,
          openings: prev.base_structure.openings.map((op) =>
            op.id === targetId && (op.type === 'door' || op.type === 'entry_door')
              ? {
                  ...op,
                  swing_dir: cycle[op.swing_dir || 'left_in'],
                  source: 'verified',
                }
              : op
          ),
        },
      }));
      return;
    }
    if (!activeProposal || selectedEntity?.kind !== 'new_opening') return;
    const idx = selectedEntity.index;
    commitActiveProposal((p) => ({
      ...p,
      new_openings: p.new_openings.map((op, i) =>
        i === idx && op.swing_dir ? { ...op, swing_dir: cycle[op.swing_dir] } : op
      ),
    }));
  }, [activeProposal, selectedEntity, commitActiveProposal, commitDoc]);

  const handleSyncConstructionPlans = useCallback(
    (preserveManualMep: boolean, targetSheet: SyncTargetSheet = 'all') => {
      if (!activeProposal) return;
      const summary = enrichProposalWithConstructionPlans(
        doc.meta,
        doc.base_structure,
        activeProposal,
        { preserveManualMep, targetSheet }
      );
      commitActiveProposal(() => summary.proposal);
      if (targetSheet === 'all' || targetSheet === 'mep') {
        setShowMepOverlay(true);
      }
      const preservedTotal =
        summary.preservedManualMep +
        summary.preservedManualCeilingCount +
        summary.preservedManualLightingCount +
        summary.preservedManualPavingCount;
      const sheetNameMap: Record<SyncTargetSheet, string> = {
        all: 'A-05~A-08',
        mep: 'A-05 水电点位图',
        ceiling: 'A-06 天花吊顶图',
        lighting: 'A-07 灯位灯控图',
        paving: 'A-08 地面铺贴图',
      };
      showToast(
        `已同步 ${sheetNameMap[targetSheet]}（重建 ${summary.postRoomCount} 空间${
          preservedTotal > 0 ? ` · 保留 ${preservedTotal} 项手动锁定` : ''
        }）`
      );
    },
    [activeProposal, doc.meta, doc.base_structure, commitActiveProposal, setShowMepOverlay, showToast]
  );

  const handleSelectDesignSheet = useCallback(
    (nextSheet: ExportSheetId) => {
      setDesignSheet(nextSheet);
      setActiveTool(
        nextSheet === 'demolition'
          ? 'toggle_demolish'
          : nextSheet === 'construction'
            ? 'draw_new_wall'
            : 'select'
      );
      setSelectedEntity(null);
      if (
        activeProposal &&
        (nextSheet === 'ceiling' ||
          nextSheet === 'lighting' ||
          nextSheet === 'paving' ||
          nextSheet === 'mep') &&
        (!activeProposal.ceiling_plan || !activeProposal.paving_plan)
      ) {
        const summary = enrichProposalWithConstructionPlans(
          doc.meta,
          doc.base_structure,
          activeProposal,
          { preserveManualMep: true }
        );
        commitActiveProposal(() => summary.proposal);
      }
    },
    [
      activeProposal,
      doc.meta,
      doc.base_structure,
      commitActiveProposal,
      setDesignSheet,
      setActiveTool,
      setSelectedEntity,
    ]
  );

  const handleAddMepPointAt = useCallback(
    (kind: ProposalMepPointKind, position: Point2D) => {
      if (!activeProposal) return;
      const meta = MEP_POINT_META[kind];
      const existing = activeProposal.mep_points || [];
      const prefix = meta.system === 'electrical' ? 'el' : 'pl';
      const nextNum = existing.filter((p) => p.system === meta.system).length + 1;
      const newPt: ProposalMepPoint = {
        id: `${prefix}_m${String(nextNum).padStart(2, '0')}`,
        system: meta.system,
        kind,
        position,
        elevation_mm: meta.defaultElevationMm,
        label: meta.label,
        circuit_note: meta.defaultNote,
        source: 'manual',
      };
      const nextIdx = existing.length;
      commitActiveProposal((p) => ({
        ...p,
        mep_points: [...(p.mep_points || []), newPt],
      }));
      setShowMepOverlay(true);
      setSelectedEntity({ kind: 'mep_point', index: nextIdx });
      showToast(`已添加「${meta.label} H+${meta.defaultElevationMm}」（已同步至 A-05 水电点位图）`);
    },
    [activeProposal, commitActiveProposal, setShowMepOverlay, setSelectedEntity, showToast]
  );

  const handleUpdateMepPoint = useCallback(
    (index: number, updated: ProposalMepPoint) => {
      commitActiveProposal((p) => ({
        ...p,
        mep_points: (p.mep_points || []).map((mp, i) =>
          i === index ? { ...updated, source: 'manual' } : mp
        ),
      }));
    },
    [commitActiveProposal]
  );

  const handleMoveMepPoint = useCallback(
    (index: number, nextPos: Point2D) => {
      dragActiveProposal((p) => applyMepPointMoveWithCrossLinks(p, index, nextPos));
    },
    [dragActiveProposal]
  );

  const handleDeleteMepPoint = useCallback(
    (index: number) => {
      commitActiveProposal((p) => ({
        ...p,
        mep_points: (p.mep_points || []).filter((_, i) => i !== index),
      }));
      setSelectedEntity(null);
      showToast('已删除该水电点位');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleDuplicateSelectedMepPoint = useCallback(() => {
    if (!activeProposal || selectedEntity?.kind !== 'mep_point') return;
    const list = activeProposal.mep_points || [];
    const src = list[selectedEntity.index];
    if (!src) return;
    const prefix = src.system === 'electrical' ? 'el' : 'pl';
    const nextNum = list.filter((p) => p.system === src.system).length + 1;
    const clone: ProposalMepPoint = {
      ...src,
      id: `${prefix}_m${String(nextNum).padStart(2, '0')}`,
      position: [src.position[0] + 200, src.position[1] + 200],
      source: 'manual',
    };
    const nextIdx = list.length;
    commitActiveProposal((p) => ({
      ...p,
      mep_points: [...(p.mep_points || []), clone],
    }));
    setSelectedEntity({ kind: 'mep_point', index: nextIdx });
    showToast('已复制当前水电点位');
  }, [activeProposal, selectedEntity, commitActiveProposal, setSelectedEntity, showToast]);

  const handleUpdateCeilingZone = useCallback(
    (index: number, updated: CeilingZone) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                zones: p.ceiling_plan.zones.map((z, i) => {
                  if (i !== index) return z;
                  const explicitToggle = updated.source !== z.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleDeleteCeilingZone = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                zones: p.ceiling_plan.zones.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该吊顶分区');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleUpdateCurtainBox = useCallback(
    (index: number, updated: CurtainBox) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                curtain_boxes: p.ceiling_plan.curtain_boxes.map((cb, i) => {
                  if (i !== index) return cb;
                  const explicitToggle =
                    updated.source !== cb.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleDeleteCurtainBox = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                curtain_boxes: p.ceiling_plan.curtain_boxes.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该窗帘盒');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleAddHvacVentAt = useCallback(
    (kind: HvacVentKind, center: Point2D) => {
      if (!activeProposal?.ceiling_plan) return;
      const meta = HVAC_VENT_META[kind];
      const existing = activeProposal.ceiling_plan.hvac_vents;
      const newVent: HvacVent = {
        id: `hv_m${String(existing.length + 1).padStart(2, '0')}`,
        room_id: detectRoomIdAtPoint(center),
        kind,
        center,
        width_mm: meta.defaultWidthMm,
        depth_mm: meta.defaultDepthMm,
        rotation_deg: 0,
        label: meta.label,
        source: 'manual',
      };
      const nextIdx = existing.length;
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: [...p.ceiling_plan.hvac_vents, newVent],
              },
            }
          : p
      );
      setSelectedEntity({ kind: 'hvac_vent', index: nextIdx });
      showToast(`已添加「${meta.label}」并自动锁定（按 R 旋转，拖拽调整位置）`);
    },
    [activeProposal, detectRoomIdAtPoint, commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleUpdateHvacVent = useCallback(
    (index: number, updated: HvacVent) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) => {
                  if (i !== index) return v;
                  const explicitToggle =
                    updated.source !== v.source && updated.source !== undefined;
                  return { ...updated, source: explicitToggle ? updated.source : 'manual' };
                }),
              },
            }
          : p
      );
    },
    [commitActiveProposal]
  );

  const handleMoveHvacVent = useCallback(
    (index: number, nextCenter: Point2D) => {
      dragActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                  i === index ? { ...v, center: nextCenter, source: 'manual' } : v
                ),
              },
            }
          : p
      );
    },
    [dragActiveProposal]
  );

  const handleDeleteHvacVent = useCallback(
    (index: number) => {
      commitActiveProposal((p) =>
        p.ceiling_plan
          ? {
              ...p,
              ceiling_plan: {
                ...p.ceiling_plan,
                hvac_vents: p.ceiling_plan.hvac_vents.filter((_, i) => i !== index),
              },
            }
          : p
      );
      setSelectedEntity(null);
      showToast('已删除该风口 / 检修口');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleDuplicateSelectedHvacVent = useCallback(() => {
    if (!activeProposal?.ceiling_plan || selectedEntity?.kind !== 'hvac_vent') return;
    const list = activeProposal.ceiling_plan.hvac_vents;
    const src = list[selectedEntity.index];
    if (!src) return;
    const clone: HvacVent = {
      ...src,
      id: `hv_m${String(list.length + 1).padStart(2, '0')}`,
      center: [src.center[0] + 250, src.center[1] + 250],
      source: 'manual',
    };
    const nextIdx = list.length;
    commitActiveProposal((p) =>
      p.ceiling_plan
        ? {
            ...p,
            ceiling_plan: {
              ...p.ceiling_plan,
              hvac_vents: [...p.ceiling_plan.hvac_vents, clone],
            },
          }
        : p
    );
    setSelectedEntity({ kind: 'hvac_vent', index: nextIdx });
    showToast('已复制当前风口 / 检修口');
  }, [activeProposal, selectedEntity, commitActiveProposal, setSelectedEntity, showToast]);

  const handleAddLuminaireAt = useCallback(
    (kind: LuminaireKind, position: Point2D) => {
      if (!activeProposal?.ceiling_plan) return;
      const plan = activeProposal.ceiling_plan;
      const meta = LUMINAIRE_META[kind];
      const roomId = detectRoomIdAtPoint(position);
      const matchedZone = plan.zones.find((z) => z.room_id === roomId);
      const matchedCircuit =
        (matchedZone && plan.circuits.find((c) => c.room_label === matchedZone.room_label)) ||
        plan.circuits[0];
      const circuitId = matchedCircuit?.id || 'C1';
      const newLt: LuminairePoint = {
        id: `lt_m${String(plan.luminaires.length + 1).padStart(2, '0')}`,
        room_id: roomId,
        kind,
        position,
        end_position: kind === 'linear_strip' ? [position[0] + 1200, position[1]] : undefined,
        circuit_id: circuitId,
        watt_spec: meta.defaultWattSpec,
        label: meta.label,
        source: 'manual',
      };
      const nextIdx = plan.luminaires.length;
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = [...p.ceiling_plan.luminaires, newLt];
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
      setSelectedEntity({ kind: 'luminaire', index: nextIdx });
      showToast(`已布置「${meta.label}」并接入 ${circuitId} 回路（已锁定防覆盖）`);
    },
    [activeProposal, detectRoomIdAtPoint, commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleUpdateLuminaire = useCallback(
    (index: number, updated: LuminairePoint) => {
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) => {
          if (i !== index) return lt;
          const explicitToggle = updated.source !== lt.source && updated.source !== undefined;
          return { ...updated, source: explicitToggle ? updated.source : 'manual' };
        });
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
    },
    [commitActiveProposal]
  );

  const handleMoveLuminaire = useCallback(
    (index: number, nextPos: Point2D, nextEndPos?: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) =>
          i === index
            ? {
                ...lt,
                position: nextPos,
                end_position: nextEndPos !== undefined ? nextEndPos : lt.end_position,
                source: 'manual' as const,
              }
            : lt
        );
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
    },
    [dragActiveProposal]
  );

  const handleDeleteLuminaire = useCallback(
    (index: number) => {
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextLuminaires = p.ceiling_plan.luminaires.filter((_, i) => i !== index);
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            luminaires: nextLuminaires,
            circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
          },
        };
      });
      setSelectedEntity(null);
      showToast('已删除该灯具并重算灯控连线');
    },
    [commitActiveProposal, setSelectedEntity, showToast]
  );

  const handleDuplicateSelectedLuminaire = useCallback(() => {
    if (!activeProposal?.ceiling_plan || selectedEntity?.kind !== 'luminaire') return;
    const list = activeProposal.ceiling_plan.luminaires;
    const src = list[selectedEntity.index];
    if (!src) return;
    const clone: LuminairePoint = {
      ...src,
      id: `lt_m${String(list.length + 1).padStart(2, '0')}`,
      position: [src.position[0] + 250, src.position[1] + 250],
      end_position: src.end_position
        ? [src.end_position[0] + 250, src.end_position[1] + 250]
        : undefined,
      source: 'manual',
    };
    const nextIdx = list.length;
    commitActiveProposal((p) => {
      if (!p.ceiling_plan) return p;
      const nextLuminaires = [...p.ceiling_plan.luminaires, clone];
      return {
        ...p,
        ceiling_plan: {
          ...p.ceiling_plan,
          luminaires: nextLuminaires,
          circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
        },
      };
    });
    setSelectedEntity({ kind: 'luminaire', index: nextIdx });
    showToast('已复制当前灯具');
  }, [activeProposal, selectedEntity, commitActiveProposal, setSelectedEntity, showToast]);

  const handleMoveLightingSwitch = useCallback(
    (circuitIndex: number, switchIndex: number, nextPos: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const targetCircuit = p.ceiling_plan.circuits[circuitIndex];
        const oldSwPos = targetCircuit?.switch_positions[switchIndex];
        let boundMepId = targetCircuit?.switch_mep_ids?.[switchIndex] || null;
        const mepList = p.mep_points || [];

        if (!boundMepId && oldSwPos) {
          const nearSw = mepList.find(
            (mp) =>
              (mp.kind === 'switch_panel' || mp.label.includes('床头')) &&
              Math.hypot(mp.position[0] - oldSwPos[0], mp.position[1] - oldSwPos[1]) <= 160
          );
          if (nearSw) boundMepId = nearSw.id;
        }

        const nextMepPoints = boundMepId
          ? mepList.map((mp) =>
              mp.id === boundMepId ? { ...mp, position: nextPos, source: 'manual' as const } : mp
            )
          : p.mep_points;

        const nextCircuits = p.ceiling_plan.circuits.map((c, ci) => {
          const mepIds = c.switch_mep_ids
            ? [...c.switch_mep_ids]
            : c.switch_positions.map(() => null as string | null);
          let changed = false;
          const nextPositions = c.switch_positions.map((sp, si) => {
            if (ci === circuitIndex && si === switchIndex) {
              if (boundMepId) mepIds[si] = boundMepId;
              changed = true;
              return nextPos;
            }
            if (boundMepId && mepIds[si] === boundMepId) {
              changed = true;
              return nextPos;
            }
            return sp;
          });
          return changed ? { ...c, switch_positions: nextPositions, switch_mep_ids: mepIds } : c;
        });

        return {
          ...p,
          mep_points: nextMepPoints,
          ceiling_plan: {
            ...p.ceiling_plan,
            circuits: rebuildLightingCircuits(nextCircuits, p.ceiling_plan.luminaires),
          },
        };
      });
    },
    [dragActiveProposal]
  );

  const handleUpdateLightingCircuitControl = useCallback(
    (circuitId: string, controlType: LightingCircuit['control_type']) => {
      const targetCount = controlType === '3-way' ? 3 : controlType === '2-way' ? 2 : 1;
      commitActiveProposal((p) => {
        if (!p.ceiling_plan) return p;
        const nextCircuits = p.ceiling_plan.circuits.map((c) => {
          if (c.id !== circuitId) return c;
          const sw = [...c.switch_positions];
          const mepIds = c.switch_mep_ids
            ? [...c.switch_mep_ids]
            : sw.map(() => null as string | null);
          const firstLight = p.ceiling_plan?.luminaires.find((l) => l.circuit_id === circuitId);
          while (sw.length < targetCount) {
            const anchor = sw[sw.length - 1] || firstLight?.position || [1000, 1000];
            sw.push([Math.round(anchor[0] + 600), Math.round(anchor[1] + 450)]);
            mepIds.push(null);
          }
          return {
            ...c,
            control_type: controlType,
            switch_positions: sw.slice(0, targetCount),
            switch_mep_ids: mepIds.slice(0, targetCount),
          };
        });
        return {
          ...p,
          ceiling_plan: {
            ...p.ceiling_plan,
            circuits: rebuildLightingCircuits(nextCircuits, p.ceiling_plan.luminaires),
          },
        };
      });
      showToast(
        `回路 ${circuitId} 已切换为${controlType === '3-way' ? '三控' : controlType === '2-way' ? '双控' : '单控'}（可拖动画布开关位置）`
      );
    },
    [commitActiveProposal, showToast]
  );

  const handleUpdatePavingZone = useCallback(
    (index: number, updated: PavingZone) => {
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => {
          if (i !== index) return z;
          const explicitToggle = updated.source !== z.source && updated.source !== undefined;
          return recalculatePavingZoneMetrics({
            ...updated,
            source: explicitToggle ? updated.source : 'manual',
          });
        });
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
    },
    [commitActiveProposal]
  );

  const handleMovePavingStartPoint = useCallback(
    (zoneIndex: number, nextPoint: Point2D) => {
      dragActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => {
          if (i !== zoneIndex) return z;
          const dx = nextPoint[0] - z.start_point[0];
          const dy = nextPoint[1] - z.start_point[1];
          const nextOrigin: Point2D = [
            Math.round(z.grid_origin[0] + dx),
            Math.round(z.grid_origin[1] + dy),
          ];
          return recalculatePavingZoneMetrics({
            ...z,
            start_point: nextPoint,
            grid_origin: nextOrigin,
            source: 'manual',
          });
        });
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
    },
    [dragActiveProposal]
  );

  const handleOptimizePavingZone = useCallback(
    (index: number) => {
      const target = activeProposal?.paving_plan?.zones[index];
      if (!target) return;
      const opt = { ...optimizeSinglePavingZone(target), source: 'manual' as const };
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        const nextZones = p.paving_plan.zones.map((z, i) => (i === index ? opt : z));
        return {
          ...p,
          paving_plan: summarizePavingPlan({
            ...p.paving_plan,
            zones: nextZones,
          }),
        };
      });
      showToast(`已为「${opt.room_label}」自动优化起铺点（当前预估损耗 ${opt.waste_percent}%）`);
    },
    [activeProposal, commitActiveProposal, showToast]
  );

  const handleUpdateThreshold = useCallback(
    (index: number, updated: ThresholdStone) => {
      commitActiveProposal((p) => {
        if (!p.paving_plan) return p;
        return {
          ...p,
          paving_plan: {
            ...p.paving_plan,
            thresholds: p.paving_plan.thresholds.map((th, i) => {
              if (i !== index) return th;
              const explicitToggle = updated.source !== th.source && updated.source !== undefined;
              return { ...updated, source: explicitToggle ? updated.source : 'manual' };
            }),
          },
        };
      });
    },
    [commitActiveProposal]
  );

  const handleQuickSelectEntity = useCallback(
    (entity: SelectedEntity, targetSheet?: 'ceiling' | 'lighting' | 'paving') => {
      setStage('design');
      if (targetSheet) {
        setDesignSheet(targetSheet);
        setActiveTool('select');
        if (activeProposal && (!activeProposal.ceiling_plan || !activeProposal.paving_plan)) {
          const summary = enrichProposalWithConstructionPlans(
            doc.meta,
            doc.base_structure,
            activeProposal,
            { preserveManualMep: true }
          );
          commitActiveProposal(() => summary.proposal);
        }
      }
      setSelectedEntity(entity);
    },
    [
      activeProposal,
      doc.meta,
      doc.base_structure,
      commitActiveProposal,
      setStage,
      setDesignSheet,
      setActiveTool,
      setSelectedEntity,
    ]
  );

  const handleFocusClash = useCallback(
    (clash: CrossDisciplineClash) => {
      setStage('design');
      setDesignSheet(clash.sheet);
      setActiveTool('select');
      if (clash.sheet === 'mep') {
        setShowMepOverlay(true);
      }
      setFocusPoint(clash.focusPoint);
      setSelectedEntity(clash.entity ?? null);
    },
    [setStage, setDesignSheet, setActiveTool, setShowMepOverlay, setFocusPoint, setSelectedEntity]
  );

  const handleDeleteSelectedEntity = useCallback(() => {
    if (!selectedEntity) return;
    if (selectedEntity.kind === 'furniture') {
      handleDeleteFurniture(selectedEntity.index);
    } else if (selectedEntity.kind === 'mep_point') {
      handleDeleteMepPoint(selectedEntity.index);
    } else if (selectedEntity.kind === 'new_wall') {
      handleDeleteNewWall(selectedEntity.index);
    } else if (selectedEntity.kind === 'new_opening') {
      handleDeleteNewOpening(selectedEntity.index);
    } else if (selectedEntity.kind === 'ceiling_zone') {
      handleDeleteCeilingZone(selectedEntity.index);
    } else if (selectedEntity.kind === 'curtain_box') {
      handleDeleteCurtainBox(selectedEntity.index);
    } else if (selectedEntity.kind === 'hvac_vent') {
      handleDeleteHvacVent(selectedEntity.index);
    } else if (selectedEntity.kind === 'luminaire') {
      handleDeleteLuminaire(selectedEntity.index);
    } else if (selectedEntity.kind === 'wall' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteWall(selectedEntity.id);
    } else if (selectedEntity.kind === 'opening' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteOpening(selectedEntity.id);
    } else if (selectedEntity.kind === 'room' && stage === 'base' && !doc.meta.baseline_locked) {
      handleDeleteRoom(selectedEntity.id);
    } else if (selectedEntity.kind === 'beam') {
      const targetBeam = doc.base_structure.beams.find((b) => b.id === selectedEntity.id);
      if (targetBeam && (targetBeam.is_custom || !doc.meta.baseline_locked)) {
        handleDeleteBeam(selectedEntity.id);
      }
    } else if (selectedEntity.kind === 'mep') {
      handleDeleteMep(selectedEntity.id);
    }
  }, [
    selectedEntity,
    stage,
    doc.meta.baseline_locked,
    doc.base_structure.beams,
    handleDeleteFurniture,
    handleDeleteMepPoint,
    handleDeleteNewWall,
    handleDeleteNewOpening,
    handleDeleteCeilingZone,
    handleDeleteCurtainBox,
    handleDeleteHvacVent,
    handleDeleteLuminaire,
    handleDeleteWall,
    handleDeleteOpening,
    handleDeleteRoom,
    handleDeleteBeam,
    handleDeleteMep,
  ]);

  const handleResetProposal = useCallback(() => {
    if (!activeProposal) return;
    const orig = aiOriginalProposals[activeProposal.proposal_id];
    if (!orig) return;
    const cloned: DesignProposal = JSON.parse(JSON.stringify(orig));
    commitActiveProposal(() => cloned);
    setSelectedEntity(null);
    setFocusPoint(null);
    showToast('已还原至 AI 原始生成方案（按 Ctrl+Z 可撤销还原）');
  }, [activeProposal, aiOriginalProposals, commitActiveProposal, setSelectedEntity, setFocusPoint, showToast]);

  const handleAutoSolveCollisions = useCallback(() => {
    if (!activeProposal) return;
    const solved = enforceAndSolveProposal(doc.base_structure, activeProposal);
    const enriched = enrichProposalWithConstructionPlans(doc.meta, doc.base_structure, solved, {
      preserveManualMep: true,
    }).proposal;
    commitActiveProposal(() => enriched);
    setFocusPoint(null);
    showToast('已执行毫米级防碰撞求解并同步更新 A-05~A-08 施工深化图');
  }, [activeProposal, doc.base_structure, doc.meta, commitActiveProposal, setFocusPoint, showToast]);

  const handleUpdateMeta = useCallback(
    (patch: Partial<BimDocument['meta']>) => {
      setDocNoHistory((prev) => {
        const nextMeta = { ...prev.meta, ...patch };
        const zChanged =
          patch.slab_height_mm !== undefined || patch.floor_buildup_mm !== undefined;
        return {
          ...prev,
          meta: nextMeta,
          design_proposals: zChanged
            ? prev.design_proposals.map((p) =>
                p.ceiling_plan
                  ? enrichProposalWithConstructionPlans(nextMeta, prev.base_structure, p, {
                      preserveManualMep: true,
                      targetSheet: 'ceiling',
                    }).proposal
                  : p
              )
            : prev.design_proposals,
        };
      });
    },
    [setDocNoHistory]
  );

  const handleFocusAuditIssue = useCallback(
    (pt?: Point2D, entity?: SelectedEntity) => {
      if (stage !== 'design') {
        setStage('design');
      }
      if (pt) setFocusPoint(pt);
      if (entity) {
        setSelectedEntity(entity);
        setRightPanelOpen(true);
      }
    },
    [stage, setStage, setFocusPoint, setSelectedEntity, setRightPanelOpen]
  );

  const handleExecuteAuditQuickFix = useCallback(
    (quickFix: BimQuickFix) => {
      if (!activeProposal) return;
      let summary = '';
      commitDoc((prev) => {
        const res = applyQuickFixToDocument(prev, activeProposal.proposal_id, quickFix);
        summary = res.summary;
        return res.changed ? res.document : prev;
      });
      if (summary) showToast(summary);
    },
    [activeProposal, commitDoc, showToast]
  );

  const handleVerifyAuditMeasurement = useCallback(
    (verifyAction: BimVerifyAction, measuredValue: number) => {
      if (!activeProposal) return;
      let summary = '';
      commitDoc((prev) => {
        const res = applyVerifyActionToDocument(
          prev,
          activeProposal.proposal_id,
          verifyAction,
          measuredValue
        );
        summary = res.summary;
        if (!res.changed) return prev;
        if (
          verifyAction.targetType === 'meta' &&
          (verifyAction.field === 'slab_height_mm' || verifyAction.field === 'floor_buildup_mm')
        ) {
          return {
            ...res.document,
            design_proposals: res.document.design_proposals.map((p) =>
              p.ceiling_plan
                ? enrichProposalWithConstructionPlans(
                    res.document.meta,
                    res.document.base_structure,
                    p,
                    {
                      preserveManualMep: true,
                      targetSheet: 'ceiling',
                    }
                  ).proposal
                : p
            ),
          };
        }
        return res.document;
      });
      if (summary) showToast(`${summary}，已即时重算三色体检`);
    },
    [activeProposal, commitDoc, showToast]
  );

  const handleToggleSiteChecklistItem = useCallback(
    (
      allRuleItems: SiteChecklistItem[],
      itemId: string,
      patch: { checked?: boolean; verifiedNote?: string }
    ) => {
      if (!activeProposal) return;
      commitDoc((prev) =>
        applySiteChecklistToggle(prev, activeProposal.proposal_id, allRuleItems, itemId, patch)
      );
    },
    [activeProposal, commitDoc]
  );

  const handleWaiveYellowIssue = useCallback(
    (issue: BimIssue, reason: string) => {
      if (!activeProposal) return;
      commitDoc((prev) => applyYellowIssueWaiver(prev, activeProposal.proposal_id, issue, reason));
      showToast('已豁免该黄灯警告（若后续编辑导致恶化或升红将自动失效）');
    },
    [activeProposal, commitDoc, showToast]
  );

  const handleUnwaiveYellowIssue = useCallback(
    (issueId: string) => {
      if (!activeProposal) return;
      commitDoc((prev) => removeYellowIssueWaiver(prev, activeProposal.proposal_id, issueId));
      showToast('已恢复该黄灯警告');
    },
    [activeProposal, commitDoc, showToast]
  );

  // Clipboard
  const canCopySelected = useMemo(
    () => canCopyEntity(doc, activeProposal, stage, selectedEntity),
    [doc, activeProposal, stage, selectedEntity]
  );

  const clipboardSummary = useMemo<ClipboardSummary | null>(
    () =>
      entityClipboard
        ? {
            domain: entityClipboard.payload.domain,
            kind: entityClipboard.payload.kind,
            label: entityClipboard.payload.label,
          }
        : null,
    [entityClipboard]
  );

  const handleCopySelectedEntity = useCallback((): boolean => {
    const res = buildClipboardPayload(doc, activeProposal, stage, selectedEntity);
    if (!res.ok) {
      if (res.message) showToast(res.message);
      return false;
    }
    setEntityClipboard({ payload: res.payload, pasteCount: 0 });
    showToast(`已复制「${res.payload.label}」（按 Ctrl+V 黏贴，或右键黏贴到此处）`);
    return true;
  }, [doc, activeProposal, stage, selectedEntity, showToast]);

  const handlePasteEntity = useCallback(
    (targetWorldPt?: Point2D): boolean => {
      if (stage !== 'base' && stage !== 'design') return false;
      if (!entityClipboard) {
        showToast('剪贴板为空，请先选中元素并复制（Ctrl+C）');
        return false;
      }
      const res = executeClipboardPaste({
        clipboard: entityClipboard,
        doc,
        activeProposal,
        stage,
        designSheet,
        selectedEntity,
        targetWorldPt,
      });
      if (!res.ok) {
        showToast(res.message);
        return false;
      }
      setEntityClipboard((prev) => (prev ? { ...prev, pasteCount: res.nextPasteCount } : prev));
      setActiveTool('select');
      if (res.domain === 'base') {
        commitDoc(() => res.nextDoc);
        setSelectedEntity(res.nextSelected);
        showToast(res.message);
        return true;
      }
      if (showQuadPreview) {
        setShowQuadPreview(false);
      }
      if (res.targetSheet) {
        setDesignSheet(res.targetSheet);
      }
      commitActiveProposal(() => res.nextProposal);
      setSelectedEntity(res.nextSelected);
      showToast(res.message);
      return true;
    },
    [
      stage,
      entityClipboard,
      doc,
      activeProposal,
      designSheet,
      selectedEntity,
      showQuadPreview,
      commitDoc,
      commitActiveProposal,
      setActiveTool,
      setSelectedEntity,
      setShowQuadPreview,
      setDesignSheet,
      showToast,
    ]
  );

  const handleCloneSelectedEntity = useCallback((): boolean => {
    const copied = buildClipboardPayload(doc, activeProposal, stage, selectedEntity);
    if (!copied.ok) {
      if (copied.message) showToast(copied.message);
      return false;
    }
    const freshClipboard: EntityClipboardState = { payload: copied.payload, pasteCount: 0 };
    const res = executeClipboardPaste({
      clipboard: freshClipboard,
      doc,
      activeProposal,
      stage,
      designSheet,
      selectedEntity: null,
    });
    if (!res.ok) {
      setEntityClipboard(freshClipboard);
      showToast(res.message);
      return false;
    }
    setEntityClipboard({ payload: copied.payload, pasteCount: res.nextPasteCount });
    setActiveTool('select');
    if (res.domain === 'base') {
      commitDoc(() => res.nextDoc);
      setSelectedEntity(res.nextSelected);
      showToast(res.message.replace('已黏贴', '已克隆'));
      return true;
    }
    if (showQuadPreview) {
      setShowQuadPreview(false);
    }
    if (res.targetSheet) {
      setDesignSheet(res.targetSheet);
    }
    commitActiveProposal(() => res.nextProposal);
    setSelectedEntity(res.nextSelected);
    showToast(res.message.replace('已黏贴', '已克隆'));
    return true;
  }, [
    doc,
    activeProposal,
    stage,
    selectedEntity,
    designSheet,
    showQuadPreview,
    commitDoc,
    commitActiveProposal,
    setActiveTool,
    setSelectedEntity,
    setShowQuadPreview,
    setDesignSheet,
    showToast,
  ]);

  // Global keyboard shortcuts for CAD/BIM editing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const code = e.code;

      if (mod && (key === 'z' || code === 'KeyZ') && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      if (
        (mod && (key === 'z' || code === 'KeyZ') && e.shiftKey) ||
        (mod && (key === 'y' || code === 'KeyY'))
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }

      if ((stage === 'base' || stage === 'design') && mod && !e.shiftKey && !e.altKey) {
        if (key === 'c' || code === 'KeyC') {
          const nativeTextSelection = window.getSelection?.()?.toString();
          if (nativeTextSelection && nativeTextSelection.trim().length > 0) {
            return;
          }
          if (selectedEntity) {
            e.preventDefault();
            handleCopySelectedEntity();
          }
          return;
        }
        if (key === 'v' || code === 'KeyV') {
          if (entityClipboard) {
            e.preventDefault();
            handlePasteEntity();
          }
          return;
        }
        if (key === 'd' || code === 'KeyD') {
          if (selectedEntity) {
            e.preventDefault();
            handleCloneSelectedEntity();
          }
          return;
        }
      }

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (activeTool !== 'select') {
          setActiveTool('select');
          return;
        }
        if (selectedEntity !== null) {
          setSelectedEntity(null);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedEntities.length > 1) {
          e.preventDefault();
          const wallIds = new Set(
            selectedEntities.filter((x) => x.kind === 'wall').map((x) => x.id)
          );
          const openingIds = new Set(
            selectedEntities.filter((x) => x.kind === 'opening').map((x) => x.id)
          );
          const beamIds = new Set(
            selectedEntities.filter((x) => x.kind === 'beam').map((x) => x.id)
          );
          const mepIds = new Set(selectedEntities.filter((x) => x.kind === 'mep').map((x) => x.id));
          const furnIdx = new Set(
            selectedEntities.filter((x) => x.kind === 'furniture').map((x) => x.index)
          );
          const mepPtIdx = new Set(
            selectedEntities.filter((x) => x.kind === 'mep_point').map((x) => x.index)
          );
          const hvacIdx = new Set(
            selectedEntities.filter((x) => x.kind === 'hvac_vent').map((x) => x.index)
          );
          const lumIdx = new Set(
            selectedEntities.filter((x) => x.kind === 'luminaire').map((x) => x.index)
          );
          const newWallIdx = new Set(
            selectedEntities.filter((x) => x.kind === 'new_wall').map((x) => x.index)
          );
          const targetPropId = activeProposal?.proposal_id;
          const canEditBase = stage === 'base' && !doc.meta.baseline_locked;

          commitDoc(
            (prev) => ({
              ...prev,
              base_structure: {
                ...prev.base_structure,
                walls: canEditBase
                  ? prev.base_structure.walls.filter((w) => !wallIds.has(w.id))
                  : prev.base_structure.walls,
                openings: canEditBase
                  ? prev.base_structure.openings.filter(
                      (o) => !openingIds.has(o.id) && !wallIds.has(o.wall_id)
                    )
                  : prev.base_structure.openings,
                beams: prev.base_structure.beams.filter(
                  (b) => !(beamIds.has(b.id) && (canEditBase || b.is_custom))
                ),
                mep_nodes: prev.base_structure.mep_nodes.filter((m) => !mepIds.has(m.id)),
              },
              design_proposals: targetPropId
                ? prev.design_proposals.map((p) => {
                    if (p.proposal_id !== targetPropId) return p;
                    const nextLuminaires = p.ceiling_plan
                      ? p.ceiling_plan.luminaires.filter((_, i) => !lumIdx.has(i))
                      : undefined;
                    return {
                      ...p,
                      new_walls: p.new_walls.filter((_, i) => !newWallIdx.has(i)),
                      furniture_blocks: p.furniture_blocks.filter((_, i) => !furnIdx.has(i)),
                      mep_points: (p.mep_points || []).filter((_, i) => !mepPtIdx.has(i)),
                      ceiling_plan: p.ceiling_plan
                        ? {
                            ...p.ceiling_plan,
                            hvac_vents: p.ceiling_plan.hvac_vents.filter((_, i) => !hvacIdx.has(i)),
                            luminaires: nextLuminaires || p.ceiling_plan.luminaires,
                            circuits: rebuildLightingCircuits(
                              p.ceiling_plan.circuits,
                              nextLuminaires || p.ceiling_plan.luminaires
                            ),
                          }
                        : p.ceiling_plan,
                    };
                  })
                : prev.design_proposals,
            }),
            `批量删除 ${selectedEntities.length} 个图元`
          );
          setSelectedEntities([]);
          showToast(`已批量删除 ${selectedEntities.length} 个图元（Ctrl+Z 可撤销）`);
          return;
        }
        if (selectedEntity) {
          e.preventDefault();
          handleDeleteSelectedEntity();
        }
        return;
      }

      // P1-4: Single-key CAD tool & construction sheet shortcuts
      if ((stage === 'base' || stage === 'design') && !mod && !e.altKey && !e.shiftKey) {
        if (key === 'v' || code === 'KeyV') {
          e.preventDefault();
          setActiveTool('select');
          return;
        }
        if (key === 'w' || code === 'KeyW') {
          if (stage === 'base' && !doc.meta.baseline_locked) {
            e.preventDefault();
            setActiveTool('draw_wall');
            return;
          }
          if (stage === 'design' && activeProposal && designSheet !== 'original') {
            e.preventDefault();
            setActiveTool('draw_new_wall');
            return;
          }
        }
        if (key === 'd' || code === 'KeyD') {
          if (stage === 'base' && !doc.meta.baseline_locked) {
            e.preventDefault();
            setActiveTool('add_opening');
            return;
          }
          if (stage === 'design' && activeProposal && (designSheet === 'layout' || designSheet === 'construction')) {
            e.preventDefault();
            setActiveTool('add_door');
            return;
          }
        }
        if (key === 'b' || code === 'KeyB') {
          if (stage === 'base' || (stage === 'design' && activeProposal && designSheet !== 'original')) {
            e.preventDefault();
            setActiveTool('draw_beam');
            return;
          }
        }
        if (key === 'f' || code === 'KeyF') {
          if (stage === 'design' && activeProposal && designSheet === 'layout') {
            e.preventDefault();
            setActiveTool('place_furniture');
            return;
          }
        }
        if (key === 'e' || code === 'KeyE') {
          if (stage === 'base') {
            e.preventDefault();
            setActiveTool('add_mep');
            return;
          }
          if (stage === 'design' && activeProposal && (designSheet === 'layout' || designSheet === 'mep')) {
            e.preventDefault();
            setActiveTool('place_mep_point');
            return;
          }
        }
        if (key === 'm' || code === 'KeyM') {
          e.preventDefault();
          setActiveTool(activeTool === 'calibrate_scale' ? 'select' : 'calibrate_scale');
          return;
        }
        if (stage === 'design' && activeProposal && /^[1-8]$/.test(e.key)) {
          const sheetOrder: ExportSheetId[] = [
            'original',
            'demolition',
            'construction',
            'layout',
            'mep',
            'ceiling',
            'lighting',
            'paving',
          ];
          const targetSheet = sheetOrder[Number(e.key) - 1];
          if (targetSheet) {
            e.preventDefault();
            handleSelectDesignSheet(targetSheet);
            return;
          }
        }
      }

      if ((key === 'r' || code === 'KeyR') && !mod && !e.altKey) {
        if (
          activeTool === 'place_furniture' ||
          selectedEntity?.kind === 'furniture' ||
          selectedEntity?.kind === 'hvac_vent'
        ) {
          e.preventDefault();
          handleRotateSelectedFurniture();
        }
        return;
      }

      if ((e.key === '[' || e.key === '【' || code === 'BracketLeft') && !mod && !e.altKey) {
        e.preventDefault();
        setLeftPanelOpen((v) => !v);
        return;
      }

      if ((e.key === ']' || e.key === '】' || code === 'BracketRight') && !mod && !e.altKey) {
        e.preventDefault();
        setRightPanelOpen((v) => !v);
        return;
      }

      if (
        selectedEntity &&
        (stage === 'base' || stage === 'design') &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        // P0-4: Standard CAD/Figma polarity: Arrow = 10mm fine, Shift+Arrow = 100mm coarse
        const step = e.shiftKey ? 100 : 10;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;

        // P0-4 + P1-3: Batch nudge when multiple entities are selected
        if (selectedEntities.length > 1) {
          e.preventDefault();
          const wallIds = new Set(
            selectedEntities.filter((x) => x.kind === 'wall').map((x) => x.id)
          );
          const beamIds = new Set(
            selectedEntities.filter((x) => x.kind === 'beam').map((x) => x.id)
          );
          const mepIds = new Set(selectedEntities.filter((x) => x.kind === 'mep').map((x) => x.id));
          const furnIdxs = selectedEntities
            .filter((x) => x.kind === 'furniture')
            .map((x) => x.index);
          const mepPtIdxs = selectedEntities
            .filter((x) => x.kind === 'mep_point')
            .map((x) => x.index);
          const hvacIdxs = new Set(
            selectedEntities.filter((x) => x.kind === 'hvac_vent').map((x) => x.index)
          );
          const lumIdxs = new Set(
            selectedEntities.filter((x) => x.kind === 'luminaire').map((x) => x.index)
          );
          const newWallIdxs = new Set(
            selectedEntities.filter((x) => x.kind === 'new_wall').map((x) => x.index)
          );
          const targetPropId = activeProposal?.proposal_id;
          const canEditBase = stage === 'base' && !doc.meta.baseline_locked;

          commitDebounced(`nudge:multi:${selectedEntities.length}`, (prev) => ({
            ...prev,
            base_structure: {
              ...prev.base_structure,
              walls: canEditBase
                ? prev.base_structure.walls.map((w) =>
                    wallIds.has(w.id)
                      ? {
                          ...w,
                          start: [w.start[0] + dx, w.start[1] + dy] as Point2D,
                          end: [w.end[0] + dx, w.end[1] + dy] as Point2D,
                        }
                      : w
                  )
                : prev.base_structure.walls,
              beams: prev.base_structure.beams.map((b) =>
                beamIds.has(b.id) && (canEditBase || b.is_custom)
                  ? {
                      ...b,
                      start: [b.start[0] + dx, b.start[1] + dy] as Point2D,
                      end: [b.end[0] + dx, b.end[1] + dy] as Point2D,
                      source: 'verified',
                    }
                  : b
              ),
              mep_nodes: prev.base_structure.mep_nodes.map((n) =>
                mepIds.has(n.id)
                  ? { ...n, center: [n.center[0] + dx, n.center[1] + dy] as Point2D }
                  : n
              ),
            },
            design_proposals: targetPropId
              ? prev.design_proposals.map((p) => {
                  if (p.proposal_id !== targetPropId) return p;
                  let nextProp: DesignProposal = {
                    ...p,
                    new_walls: p.new_walls.map((nw, i) =>
                      newWallIdxs.has(i)
                        ? {
                            ...nw,
                            start: [nw.start[0] + dx, nw.start[1] + dy] as Point2D,
                            end: [nw.end[0] + dx, nw.end[1] + dy] as Point2D,
                          }
                        : nw
                    ),
                  };
                  for (const idx of furnIdxs) {
                    const cur = nextProp.furniture_blocks[idx];
                    if (cur) {
                      nextProp = applyFurnitureMoveWithCrossLinks(
                        nextProp,
                        idx,
                        [cur.insert_point[0] + dx, cur.insert_point[1] + dy],
                        linkFurnitureMove
                      );
                    }
                  }
                  for (const idx of mepPtIdxs) {
                    const cur = (nextProp.mep_points || [])[idx];
                    if (cur) {
                      nextProp = applyMepPointMoveWithCrossLinks(nextProp, idx, [
                        cur.position[0] + dx,
                        cur.position[1] + dy,
                      ]);
                    }
                  }
                  if (nextProp.ceiling_plan && (hvacIdxs.size > 0 || lumIdxs.size > 0)) {
                    const nextLums = nextProp.ceiling_plan.luminaires.map((lt, i) =>
                      lumIdxs.has(i)
                        ? {
                            ...lt,
                            position: [lt.position[0] + dx, lt.position[1] + dy] as Point2D,
                            end_position: lt.end_position
                              ? ([lt.end_position[0] + dx, lt.end_position[1] + dy] as Point2D)
                              : undefined,
                            source: 'manual' as const,
                          }
                        : lt
                    );
                    nextProp = {
                      ...nextProp,
                      ceiling_plan: {
                        ...nextProp.ceiling_plan,
                        hvac_vents: nextProp.ceiling_plan.hvac_vents.map((v, i) =>
                          hvacIdxs.has(i)
                            ? { ...v, center: [v.center[0] + dx, v.center[1] + dy], source: 'manual' }
                            : v
                        ),
                        luminaires: nextLums,
                        circuits: rebuildLightingCircuits(nextProp.ceiling_plan.circuits, nextLums),
                      },
                    };
                  }
                  return nextProp;
                })
              : prev.design_proposals,
          }));
          return;
        }

        if (selectedEntity.kind === 'wall' && stage === 'base' && !doc.meta.baseline_locked) {
          e.preventDefault();
          const wallId = selectedEntity.id;
          commitDebounced(`nudge:wall:${wallId}`, (prev) => ({
            ...prev,
            base_structure: {
              ...prev.base_structure,
              walls: prev.base_structure.walls.map((w) =>
                w.id === wallId
                  ? {
                      ...w,
                      start: [w.start[0] + dx, w.start[1] + dy] as Point2D,
                      end: [w.end[0] + dx, w.end[1] + dy] as Point2D,
                    }
                  : w
              ),
            },
          }));
          return;
        }

        if (selectedEntity.kind === 'opening' && stage === 'base' && !doc.meta.baseline_locked) {
          const opId = selectedEntity.id;
          const op = doc.base_structure.openings.find((o) => o.id === opId);
          const hostWall = op ? doc.base_structure.walls.find((w) => w.id === op.wall_id) : null;
          if (op && hostWall) {
            const len = wallLengthMm(hostWall.start, hostWall.end);
            if (len > 1) {
              const ux = (hostWall.end[0] - hostWall.start[0]) / len;
              const uy = (hostWall.end[1] - hostWall.start[1]) / len;
              const deltaAlong = Math.round(dx * ux + dy * uy);
              if (deltaAlong !== 0) {
                e.preventDefault();
                commitDebounced(`nudge:opening:${opId}`, (prev) => ({
                  ...prev,
                  base_structure: {
                    ...prev.base_structure,
                    openings: prev.base_structure.openings.map((item) => {
                      if (item.id !== opId) return item;
                      const maxOff = Math.max(0, Math.round(len - item.width));
                      const nextOff = Math.max(0, Math.min(maxOff, item.offset_from_start + deltaAlong));
                      return { ...item, offset_from_start: nextOff, source: 'verified' };
                    }),
                  },
                }));
              }
            }
          }
          return;
        }

        if (selectedEntity.kind === 'beam') {
          const beamId = selectedEntity.id;
          const b = doc.base_structure.beams.find((item) => item.id === beamId);
          if (b && (!doc.meta.baseline_locked || b.is_custom)) {
            e.preventDefault();
            commitDebounced(`nudge:beam:${beamId}`, (prev) => ({
              ...prev,
              base_structure: {
                ...prev.base_structure,
                beams: prev.base_structure.beams.map((item) =>
                  item.id === beamId
                    ? {
                        ...item,
                        start: [item.start[0] + dx, item.start[1] + dy] as Point2D,
                        end: [item.end[0] + dx, item.end[1] + dy] as Point2D,
                        source: 'verified',
                      }
                    : item
                ),
              },
            }));
          }
          return;
        }

        if (selectedEntity.kind === 'mep') {
          e.preventDefault();
          const mepId = selectedEntity.id;
          commitDebounced(`nudge:mep:${mepId}`, (prev) => ({
            ...prev,
            base_structure: {
              ...prev.base_structure,
              mep_nodes: prev.base_structure.mep_nodes.map((n) =>
                n.id === mepId
                  ? { ...n, center: [n.center[0] + dx, n.center[1] + dy] as Point2D }
                  : n
              ),
            },
          }));
          return;
        }

        if (activeProposal) {
          if (selectedEntity.kind === 'new_wall') {
            e.preventDefault();
            const idx = selectedEntity.index;
            commitActiveProposalDebounced(`nudge:new_wall:${idx}`, (p) => ({
              ...p,
              new_walls: p.new_walls.map((nw, i) =>
                i === idx
                  ? {
                      ...nw,
                      start: [nw.start[0] + dx, nw.start[1] + dy] as Point2D,
                      end: [nw.end[0] + dx, nw.end[1] + dy] as Point2D,
                    }
                  : nw
              ),
            }));
            return;
          }

          if (selectedEntity.kind === 'new_opening') {
            const idx = selectedEntity.index;
            const op = activeProposal.new_openings[idx];
            const hostWall = op
              ? doc.base_structure.walls.find((w) => w.id === op.wall_id) ||
                activeProposal.new_walls.find((nw, ni) => (nw.id || `nw_${ni + 1}`) === op.wall_id)
              : null;
            if (op && hostWall) {
              const len = wallLengthMm(hostWall.start, hostWall.end);
              if (len > 1) {
                const ux = (hostWall.end[0] - hostWall.start[0]) / len;
                const uy = (hostWall.end[1] - hostWall.start[1]) / len;
                const deltaAlong = Math.round(dx * ux + dy * uy);
                if (deltaAlong !== 0) {
                  e.preventDefault();
                  commitActiveProposalDebounced(`nudge:new_opening:${idx}`, (p) => ({
                    ...p,
                    new_openings: p.new_openings.map((item, i) => {
                      if (i !== idx) return item;
                      const maxOff = Math.max(0, Math.round(len - item.width));
                      const nextOff = Math.max(0, Math.min(maxOff, item.offset_from_start + deltaAlong));
                      return { ...item, offset_from_start: nextOff };
                    }),
                  }));
                }
              }
            }
            return;
          }

          if (selectedEntity.kind === 'furniture') {
            e.preventDefault();
            const idx = selectedEntity.index;
            commitActiveProposalDebounced(`nudge:furniture:${idx}`, (p) => {
              const cur = p.furniture_blocks[idx];
              if (!cur) return p;
              return applyFurnitureMoveWithCrossLinks(
                p,
                idx,
                [cur.insert_point[0] + dx, cur.insert_point[1] + dy],
                linkFurnitureMove
              );
            });
            return;
          }

          if (selectedEntity.kind === 'mep_point') {
            e.preventDefault();
            const idx = selectedEntity.index;
            commitActiveProposalDebounced(`nudge:mep_point:${idx}`, (p) => {
              const cur = (p.mep_points || [])[idx];
              if (!cur) return p;
              return applyMepPointMoveWithCrossLinks(p, idx, [
                cur.position[0] + dx,
                cur.position[1] + dy,
              ]);
            });
            return;
          }

          if (selectedEntity.kind === 'hvac_vent') {
            e.preventDefault();
            const idx = selectedEntity.index;
            commitActiveProposalDebounced(`nudge:hvac_vent:${idx}`, (p) =>
              p.ceiling_plan
                ? {
                    ...p,
                    ceiling_plan: {
                      ...p.ceiling_plan,
                      hvac_vents: p.ceiling_plan.hvac_vents.map((v, i) =>
                        i === idx
                          ? { ...v, center: [v.center[0] + dx, v.center[1] + dy], source: 'manual' }
                          : v
                      ),
                    },
                  }
                : p
            );
            return;
          }

          if (selectedEntity.kind === 'luminaire') {
            e.preventDefault();
            const idx = selectedEntity.index;
            commitActiveProposalDebounced(`nudge:luminaire:${idx}`, (p) => {
              if (!p.ceiling_plan) return p;
              const nextLuminaires = p.ceiling_plan.luminaires.map((lt, i) =>
                i === idx
                  ? {
                      ...lt,
                      position: [lt.position[0] + dx, lt.position[1] + dy] as Point2D,
                      end_position: lt.end_position
                        ? ([lt.end_position[0] + dx, lt.end_position[1] + dy] as Point2D)
                        : undefined,
                      source: 'manual' as const,
                    }
                  : lt
              );
              return {
                ...p,
                ceiling_plan: {
                  ...p.ceiling_plan,
                  luminaires: nextLuminaires,
                  circuits: rebuildLightingCircuits(p.ceiling_plan.circuits, nextLuminaires),
                },
              };
            });
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    doc,
    activeTool,
    activeProposal,
    selectedEntity,
    selectedEntities,
    designSheet,
    linkFurnitureMove,
    handleUndo,
    handleRedo,
    handleCopySelectedEntity,
    handlePasteEntity,
    handleCloneSelectedEntity,
    entityClipboard,
    stage,
    handleDeleteSelectedEntity,
    handleRotateSelectedFurniture,
    handleSelectDesignSheet,
    commitDoc,
    commitDebounced,
    commitActiveProposalDebounced,
    setActiveTool,
    setSelectedEntity,
    setSelectedEntities,
    setLeftPanelOpen,
    setRightPanelOpen,
    showToast,
  ]);

  return {
    handleUndo,
    handleRedo,
    handleToggleBaselineLock,
    handleToggleWallLoadBearing,
    handleUpdateWall,
    handleSolveWallLength,
    handleUpdateWallEndpoint,
    handleTranslateWall,
    handleAddWall,
    handleDeleteWall,
    handleUpdateOpening,
    handleUpdateOpeningDrag,
    handleAddBaseOpening,
    handleDeleteOpening,
    handleUpdateBeam,
    handleUpdateBeamEndpoint,
    handleAddBeam,
    handleDeleteBeam,
    handleUpdateRoom,
    handleAddRoom,
    handleDeleteRoom,
    handleUpdateRoomPolygon,
    handleApplyScaleCalibration,
    handleConfirmWallVerified,
    handleConfirmAllLoadBearing,
    handleSplitWallAtMidpoint,
    handleCalibrateScaleByWall,
    handleMaterializeGhostMep,
    handleDismissGhostMep,
    handleUpdateOpeningType,
    handleUpdateMep,
    handleMoveMepNode,
    handleAddMepNode,
    handleDeleteMep,
    commitActiveProposal,
    handleMoveFurniture,
    handleUpdateFurniture,
    handleDeleteFurniture,
    handleToggleDemolishWall,
    handleAddNewWall,
    handleUpdateNewWall,
    handleUpdateNewWallEndpoint,
    handleDeleteNewWall,
    handleAddDoorOnWall,
    handleUpdateNewOpening,
    handleDeleteNewOpening,
    handlePlaceFurnitureAt,
    handleInsertFurnitureBlock,
    handleRotateSelectedFurniture,
    handleDuplicateSelectedFurniture,
    handleFlipSelectedOpening,
    handleSyncConstructionPlans,
    handleSelectDesignSheet,
    handleAddMepPointAt,
    handleUpdateMepPoint,
    handleMoveMepPoint,
    handleDeleteMepPoint,
    handleDuplicateSelectedMepPoint,
    handleUpdateCeilingZone,
    handleDeleteCeilingZone,
    handleUpdateCurtainBox,
    handleDeleteCurtainBox,
    handleAddHvacVentAt,
    handleUpdateHvacVent,
    handleMoveHvacVent,
    handleDeleteHvacVent,
    handleDuplicateSelectedHvacVent,
    handleAddLuminaireAt,
    handleUpdateLuminaire,
    handleMoveLuminaire,
    handleDeleteLuminaire,
    handleDuplicateSelectedLuminaire,
    handleMoveLightingSwitch,
    handleUpdateLightingCircuitControl,
    handleUpdatePavingZone,
    handleMovePavingStartPoint,
    handleOptimizePavingZone,
    handleUpdateThreshold,
    handleQuickSelectEntity,
    handleFocusClash,
    handleDeleteSelectedEntity,
    handleResetProposal,
    handleAutoSolveCollisions,
    handleUpdateMeta,
    handleFocusAuditIssue,
    handleExecuteAuditQuickFix,
    handleVerifyAuditMeasurement,
    handleToggleSiteChecklistItem,
    handleWaiveYellowIssue,
    handleUnwaiveYellowIssue,
    canCopySelected,
    clipboardSummary,
    handleCopySelectedEntity,
    handlePasteEntity,
    handleCloneSelectedEntity,
  };
}
