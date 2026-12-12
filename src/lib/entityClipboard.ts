import {
  DEFAULT_OPENING_SPECS,
  MIN_OPENING_WIDTH_MM,
  computeOpeningPlacementOnWall,
  projectPointAlongWall,
} from './baseEditorHelpers';
import { rebuildLightingCircuits } from './ceilingSolver';
import { enrichProposalWithConstructionPlans } from './constructionSync';
import { getBlockDefinition } from '../shared/cadBlocks';
import {
  polygonCentroid,
  wallLengthMm,
  type Beam,
  type BimDocument,
  type CurtainBox,
  type DesignProposal,
  type ExportSheetId,
  type FurnitureBlock,
  type HvacVent,
  type LuminairePoint,
  type MepNode,
  type NewWall,
  type Opening,
  type Point2D,
  type ProposalMepPoint,
  type Room,
  type SelectedEntity,
  type Wall,
  type WorkflowStage,
} from '../shared/bimSchema';
import { getActiveWallSegments, isOpeningDemolished } from './wallGeometry';

export type EntityClipboardPayload =
  | { domain: 'base'; kind: 'wall'; label: string; data: Wall }
  | { domain: 'base'; kind: 'opening'; label: string; data: Opening }
  | { domain: 'base'; kind: 'room'; label: string; data: Room }
  | { domain: 'base'; kind: 'beam'; label: string; data: Beam }
  | { domain: 'base'; kind: 'mep'; label: string; data: MepNode }
  | { domain: 'design'; kind: 'furniture'; label: string; data: FurnitureBlock }
  | { domain: 'design'; kind: 'mep_point'; label: string; data: ProposalMepPoint }
  | { domain: 'design'; kind: 'new_wall'; label: string; data: NewWall }
  | { domain: 'design'; kind: 'new_opening'; label: string; data: Opening }
  | { domain: 'design'; kind: 'hvac_vent'; label: string; data: HvacVent }
  | { domain: 'design'; kind: 'curtain_box'; label: string; data: CurtainBox }
  | { domain: 'design'; kind: 'luminaire'; label: string; data: LuminairePoint };

export interface EntityClipboardState {
  payload: EntityClipboardPayload;
  pasteCount: number;
}

export interface ClipboardSummary {
  domain: 'base' | 'design';
  kind: EntityClipboardPayload['kind'];
  label: string;
}

const STEP_OFFSET_MM = 250;
const SNAP_MM = 50;
const OPENING_GAP_MM = 40;
const WALL_SEARCH_RADIUS_MM = 1600;

function snap50(v: number): number {
  return Math.round(v / SNAP_MM) * SNAP_MM;
}

function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function nextUniqueId(existingIds: Iterable<string>, prefix: string, startSeq: number): string {
  const used = new Set(existingIds);
  let seq = Math.max(1, startSeq);
  let candidate = `${prefix}_${String(seq).padStart(2, '0')}`;
  while (used.has(candidate)) {
    seq += 1;
    candidate = `${prefix}_${String(seq).padStart(2, '0')}`;
  }
  return candidate;
}

function pointToSegmentDistMm(pt: Point2D, a: Point2D, b: Point2D): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / lenSq));
  const px = a[0] + t * dx;
  const py = a[1] + t * dy;
  return Math.hypot(pt[0] - px, pt[1] - py);
}

function pointInPolygon(pt: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect =
      yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function resolveRoomIdAtPoint(
  pt: Point2D,
  doc: BimDocument,
  proposal: DesignProposal | null,
  fallbackRoomId: string
): string {
  if (proposal?.post_rooms) {
    for (const r of proposal.post_rooms) {
      if (r.polygon.length >= 3 && pointInPolygon(pt, r.polygon)) {
        return r.id;
      }
    }
  }
  for (const r of doc.base_structure.rooms) {
    if (r.polygon.length >= 3 && pointInPolygon(pt, r.polygon)) {
      return r.id;
    }
  }
  return fallbackRoomId;
}

interface CandidateWall {
  id: string;
  start: Point2D;
  end: Point2D;
  is_load_bearing: boolean;
}

function findNonOverlappingSlotOnWall(
  wall: CandidateWall,
  desiredWidth: number,
  preferredOffset: number,
  existingOnWall: Pick<Opening, 'offset_from_start' | 'width'>[],
  requireDoorMargin: boolean
): { offset_from_start: number; width: number } | null {
  const len = wallLengthMm(wall.start, wall.end);
  if (requireDoorMargin && len < desiredWidth + 160) {
    return null;
  }
  if (len < MIN_OPENING_WIDTH_MM) {
    return null;
  }

  const margin = len >= desiredWidth + 160 ? 80 : 0;
  const maxWidth = Math.max(
    MIN_OPENING_WIDTH_MM,
    Math.floor((len - margin * 2) / SNAP_MM) * SNAP_MM
  );
  const width = requireDoorMargin
    ? desiredWidth
    : Math.max(MIN_OPENING_WIDTH_MM, Math.min(desiredWidth, maxWidth || len));

  const maxOffset = Math.max(0, Math.round(len - width - margin));
  const minOffset = Math.min(margin, maxOffset);
  if (maxOffset < minOffset) return null;

  const isFree = (cand: number): boolean => {
    if (cand < minOffset - 1 || cand > maxOffset + 1) return false;
    return existingOnWall.every(
      (op) =>
        cand + width + OPENING_GAP_MM <= op.offset_from_start ||
        cand >= op.offset_from_start + op.width + OPENING_GAP_MM
    );
  };

  const clampedPref = Math.max(minOffset, Math.min(maxOffset, snap50(preferredOffset)));
  if (isFree(clampedPref)) {
    return { offset_from_start: clampedPref, width };
  }

  const maxSteps = Math.ceil((maxOffset - minOffset) / SNAP_MM) + 2;
  for (let s = 1; s <= maxSteps; s += 1) {
    const forward = clampedPref + s * SNAP_MM;
    if (forward <= maxOffset && isFree(forward)) {
      return { offset_from_start: forward, width };
    }
    const backward = clampedPref - s * SNAP_MM;
    if (backward >= minOffset && isFree(backward)) {
      return { offset_from_start: backward, width };
    }
  }

  return null;
}

export function canCopyEntity(
  doc: BimDocument,
  activeProposal: DesignProposal | null,
  stage: WorkflowStage,
  selectedEntity: SelectedEntity
): boolean {
  if (!selectedEntity) return false;
  if (
    selectedEntity.kind === 'ceiling_zone' ||
    selectedEntity.kind === 'paving_zone' ||
    selectedEntity.kind === 'threshold'
  ) {
    return false;
  }

  if (
    selectedEntity.kind === 'wall' ||
    selectedEntity.kind === 'opening' ||
    selectedEntity.kind === 'room'
  ) {
    if (stage !== 'base' || doc.meta.baseline_locked) return false;
    if (selectedEntity.kind === 'wall') {
      return doc.base_structure.walls.some((w) => w.id === selectedEntity.id);
    }
    if (selectedEntity.kind === 'opening') {
      return doc.base_structure.openings.some((o) => o.id === selectedEntity.id);
    }
    return doc.base_structure.rooms.some((r) => r.id === selectedEntity.id);
  }

  if (selectedEntity.kind === 'beam') {
    if (stage !== 'base') return false;
    const b = doc.base_structure.beams.find((item) => item.id === selectedEntity.id);
    return Boolean(b && (b.is_custom || !doc.meta.baseline_locked));
  }

  if (selectedEntity.kind === 'mep') {
    if (stage !== 'base') return false;
    return doc.base_structure.mep_nodes.some((m) => m.id === selectedEntity.id);
  }

  if (stage !== 'design' || !activeProposal) return false;

  switch (selectedEntity.kind) {
    case 'furniture':
      return Boolean(activeProposal.furniture_blocks[selectedEntity.index]);
    case 'mep_point':
      return Boolean((activeProposal.mep_points || [])[selectedEntity.index]);
    case 'new_wall':
      return Boolean(activeProposal.new_walls[selectedEntity.index]);
    case 'new_opening':
      return Boolean(activeProposal.new_openings[selectedEntity.index]);
    case 'hvac_vent':
      return Boolean(activeProposal.ceiling_plan?.hvac_vents[selectedEntity.index]);
    case 'curtain_box':
      return Boolean(activeProposal.ceiling_plan?.curtain_boxes[selectedEntity.index]);
    case 'luminaire':
      return Boolean(activeProposal.ceiling_plan?.luminaires[selectedEntity.index]);
    default:
      return false;
  }
}

export function buildClipboardPayload(
  doc: BimDocument,
  activeProposal: DesignProposal | null,
  stage: WorkflowStage,
  selectedEntity: SelectedEntity
): { ok: true; payload: EntityClipboardPayload } | { ok: false; message?: string } {
  if (!selectedEntity) return { ok: false };

  if (
    selectedEntity.kind === 'ceiling_zone' ||
    selectedEntity.kind === 'paving_zone' ||
    selectedEntity.kind === 'threshold'
  ) {
    return {
      ok: false,
      message: '房间绑定的吊顶分区、铺贴分区与过门石不支持几何复制',
    };
  }

  const base = doc.base_structure;

  if (
    selectedEntity.kind === 'wall' ||
    selectedEntity.kind === 'opening' ||
    selectedEntity.kind === 'room' ||
    selectedEntity.kind === 'beam' ||
    selectedEntity.kind === 'mep'
  ) {
    if (stage !== 'base') {
      return {
        ok: false,
        message: '底图构件请在「1. 户型底图」阶段解锁后复制与编辑',
      };
    }
    if (
      doc.meta.baseline_locked &&
      (selectedEntity.kind === 'wall' ||
        selectedEntity.kind === 'opening' ||
        selectedEntity.kind === 'room')
    ) {
      return {
        ok: false,
        message: '当前底图已锁定，请先解锁底图后再复制该构件',
      };
    }

    if (selectedEntity.kind === 'wall') {
      const w = base.walls.find((item) => item.id === selectedEntity.id);
      if (!w) return { ok: false };
      return {
        ok: true,
        payload: {
          domain: 'base',
          kind: 'wall',
          label: `${w.is_load_bearing ? '承重墙' : '非承重墙'} ${w.id}`,
          data: deepClone(w),
        },
      };
    }

    if (selectedEntity.kind === 'opening') {
      const op = base.openings.find((item) => item.id === selectedEntity.id);
      if (!op) return { ok: false };
      const specLabel = DEFAULT_OPENING_SPECS[op.type]?.label || '门窗';
      return {
        ok: true,
        payload: {
          domain: 'base',
          kind: 'opening',
          label: `${specLabel} ${op.width}×${op.height}`,
          data: deepClone(op),
        },
      };
    }

    if (selectedEntity.kind === 'room') {
      const r = base.rooms.find((item) => item.id === selectedEntity.id);
      if (!r) return { ok: false };
      return {
        ok: true,
        payload: {
          domain: 'base',
          kind: 'room',
          label: `房间「${r.original_label}」`,
          data: deepClone(r),
        },
      };
    }

    if (selectedEntity.kind === 'beam') {
      const b = base.beams.find((item) => item.id === selectedEntity.id);
      if (!b) return { ok: false };
      if (doc.meta.baseline_locked && !b.is_custom) {
        return {
          ok: false,
          message: '当前底图已锁定，原生结构梁不可复制，解锁后可操作',
        };
      }
      return {
        ok: true,
        payload: {
          domain: 'base',
          kind: 'beam',
          label: `结构梁 LK${b.width_lk}×LG${b.height_lg}`,
          data: deepClone(b),
        },
      };
    }

    if (selectedEntity.kind === 'mep') {
      const m = base.mep_nodes.find((item) => item.id === selectedEntity.id);
      if (!m) return { ok: false };
      return {
        ok: true,
        payload: {
          domain: 'base',
          kind: 'mep',
          label: `管井设施 ${m.id}`,
          data: deepClone(m),
        },
      };
    }
  }

  if (stage !== 'design' || !activeProposal) {
    return { ok: false };
  }

  if (selectedEntity.kind === 'furniture') {
    const furn = activeProposal.furniture_blocks[selectedEntity.index];
    if (!furn) return { ok: false };
    const def = getBlockDefinition(furn.block_name);
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'furniture',
        label: def.label,
        data: deepClone(furn),
      },
    };
  }

  if (selectedEntity.kind === 'mep_point') {
    const mp = (activeProposal.mep_points || [])[selectedEntity.index];
    if (!mp) return { ok: false };
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'mep_point',
        label: mp.label,
        data: deepClone(mp),
      },
    };
  }

  if (selectedEntity.kind === 'new_wall') {
    const nw = activeProposal.new_walls[selectedEntity.index];
    if (!nw) return { ok: false };
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'new_wall',
        label: `新建隔墙 ${nw.id || ''}`.trim(),
        data: deepClone(nw),
      },
    };
  }

  if (selectedEntity.kind === 'new_opening') {
    const op = activeProposal.new_openings[selectedEntity.index];
    if (!op) return { ok: false };
    const label = op.type === 'sliding_door' ? `新建推拉门 ${op.width}mm` : `新建平开门 ${op.width}mm`;
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'new_opening',
        label,
        data: deepClone(op),
      },
    };
  }

  if (selectedEntity.kind === 'hvac_vent' && activeProposal.ceiling_plan) {
    const hv = activeProposal.ceiling_plan.hvac_vents[selectedEntity.index];
    if (!hv) return { ok: false };
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'hvac_vent',
        label: hv.label,
        data: deepClone(hv),
      },
    };
  }

  if (selectedEntity.kind === 'curtain_box' && activeProposal.ceiling_plan) {
    const cb = activeProposal.ceiling_plan.curtain_boxes[selectedEntity.index];
    if (!cb) return { ok: false };
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'curtain_box',
        label: cb.label,
        data: deepClone(cb),
      },
    };
  }

  if (selectedEntity.kind === 'luminaire' && activeProposal.ceiling_plan) {
    const lt = activeProposal.ceiling_plan.luminaires[selectedEntity.index];
    if (!lt) return { ok: false };
    return {
      ok: true,
      payload: {
        domain: 'design',
        kind: 'luminaire',
        label: lt.label,
        data: deepClone(lt),
      },
    };
  }

  return { ok: false };
}

export type ExecutePasteResult =
  | { ok: false; message: string }
  | {
      ok: true;
      domain: 'base';
      nextDoc: BimDocument;
      nextSelected: SelectedEntity;
      nextPasteCount: number;
      message: string;
    }
  | {
      ok: true;
      domain: 'design';
      nextProposal: DesignProposal;
      nextSelected: SelectedEntity;
      targetSheet?: ExportSheetId;
      nextPasteCount: number;
      message: string;
    };

function resolveDesignTargetSheet(
  kind: Extract<EntityClipboardPayload, { domain: 'design' }>['kind'],
  currentSheet: ExportSheetId
): ExportSheetId | undefined {
  switch (kind) {
    case 'furniture':
      return currentSheet === 'layout' ? undefined : 'layout';
    case 'mep_point':
      return currentSheet === 'mep' ? undefined : 'mep';
    case 'new_wall':
    case 'new_opening':
      return currentSheet === 'construction' || currentSheet === 'layout'
        ? undefined
        : 'construction';
    case 'hvac_vent':
    case 'curtain_box':
      return currentSheet === 'ceiling' ? undefined : 'ceiling';
    case 'luminaire':
      return currentSheet === 'lighting' ? undefined : 'lighting';
  }
}

export function executeClipboardPaste(params: {
  clipboard: EntityClipboardState;
  doc: BimDocument;
  activeProposal: DesignProposal | null;
  stage: WorkflowStage;
  designSheet: ExportSheetId;
  selectedEntity: SelectedEntity;
  targetWorldPt?: Point2D;
}): ExecutePasteResult {
  const { clipboard, doc, activeProposal, stage, designSheet, selectedEntity, targetWorldPt } =
    params;
  const { payload } = clipboard;
  const step = clipboard.pasteCount + 1;
  const delta = STEP_OFFSET_MM * step;
  const nextPasteCount = targetWorldPt ? clipboard.pasteCount : step;

  // =========================================================================
  // 1. Base Structure Entities (strictly allowed in Stage 1 Base only)
  // =========================================================================
  if (payload.domain === 'base') {
    if (stage !== 'base') {
      return {
        ok: false,
        message: `剪贴板中的「${payload.label}」属于底图构件，请切回「1. 户型底图」阶段黏贴`,
      };
    }
    if (
      doc.meta.baseline_locked &&
      (payload.kind === 'wall' || payload.kind === 'opening' || payload.kind === 'room')
    ) {
      return {
        ok: false,
        message: '底图当前已锁定，请先在左侧解锁底图后再黏贴构件',
      };
    }

    const base = doc.base_structure;

    if (payload.kind === 'wall') {
      const src = payload.data;
      const nextId = nextUniqueId(
        base.walls.map((w) => w.id),
        'w',
        base.walls.length + 1
      );
      let start: Point2D;
      let end: Point2D;
      if (targetWorldPt) {
        const mx = (src.start[0] + src.end[0]) / 2;
        const my = (src.start[1] + src.end[1]) / 2;
        const dx = snap50(targetWorldPt[0] - mx);
        const dy = snap50(targetWorldPt[1] - my);
        start = [src.start[0] + dx, src.start[1] + dy];
        end = [src.end[0] + dx, src.end[1] + dy];
      } else {
        start = [src.start[0] + delta, src.start[1] + delta];
        end = [src.end[0] + delta, src.end[1] + delta];
      }
      const clone: Wall = {
        ...deepClone(src),
        id: nextId,
        start,
        end,
      };
      return {
        ok: true,
        domain: 'base',
        nextDoc: {
          ...doc,
          base_structure: { ...base, walls: [...base.walls, clone] },
        },
        nextSelected: { kind: 'wall', id: nextId },
        nextPasteCount,
        message: `已黏贴${clone.is_load_bearing ? '承重墙' : '非承重墙'} ${nextId}`,
      };
    }

    if (payload.kind === 'beam') {
      const src = payload.data;
      const nextId = nextUniqueId(
        base.beams.map((b) => b.id),
        'beam',
        base.beams.length + 1
      );
      let start: Point2D;
      let end: Point2D;
      if (targetWorldPt) {
        const mx = (src.start[0] + src.end[0]) / 2;
        const my = (src.start[1] + src.end[1]) / 2;
        const dx = snap50(targetWorldPt[0] - mx);
        const dy = snap50(targetWorldPt[1] - my);
        start = [src.start[0] + dx, src.start[1] + dy];
        end = [src.end[0] + dx, src.end[1] + dy];
      } else {
        start = [src.start[0] + delta, src.start[1] + delta];
        end = [src.end[0] + delta, src.end[1] + delta];
      }
      const clone: Beam = {
        ...deepClone(src),
        id: nextId,
        start,
        end,
        is_custom: true,
        source: 'verified',
      };
      return {
        ok: true,
        domain: 'base',
        nextDoc: {
          ...doc,
          base_structure: { ...base, beams: [...base.beams, clone] },
        },
        nextSelected: { kind: 'beam', id: nextId },
        nextPasteCount,
        message: `已黏贴结构梁 ${nextId}`,
      };
    }

    if (payload.kind === 'mep') {
      const src = payload.data;
      const nextId = nextUniqueId(
        base.mep_nodes.map((m) => m.id),
        'pipe',
        base.mep_nodes.length + 1
      );
      const center: Point2D = targetWorldPt
        ? [snap50(targetWorldPt[0]), snap50(targetWorldPt[1])]
        : [src.center[0] + delta, src.center[1] + delta];
      const clone: MepNode = {
        ...deepClone(src),
        id: nextId,
        center,
        source: 'verified',
      };
      return {
        ok: true,
        domain: 'base',
        nextDoc: {
          ...doc,
          base_structure: { ...base, mep_nodes: [...base.mep_nodes, clone] },
        },
        nextSelected: { kind: 'mep', id: nextId },
        nextPasteCount,
        message: `已黏贴管井设施 ${nextId}`,
      };
    }

    if (payload.kind === 'room') {
      const src = payload.data;
      const nextId = nextUniqueId(
        base.rooms.map((r) => r.id),
        'room',
        base.rooms.length + 1
      );
      let polygon: Point2D[];
      if (targetWorldPt) {
        const c = polygonCentroid(src.polygon);
        const dx = snap50(targetWorldPt[0] - c[0]);
        const dy = snap50(targetWorldPt[1] - c[1]);
        polygon = src.polygon.map((pt) => [pt[0] + dx, pt[1] + dy] as Point2D);
      } else {
        polygon = src.polygon.map((pt) => [pt[0] + delta, pt[1] + delta] as Point2D);
      }
      const cleanBaseName = src.original_label.replace(/\s*\(副本(?:\s*\d+)?\)$/, '');
      const copyCount =
        base.rooms.filter((r) => r.original_label.startsWith(cleanBaseName)).length + 1;
      const clone: Room = {
        ...deepClone(src),
        id: nextId,
        original_label: `${cleanBaseName} ${copyCount}`,
        polygon,
        adjacent_room_ids: [],
        elevation_source: 'verified',
      };
      return {
        ok: true,
        domain: 'base',
        nextDoc: {
          ...doc,
          base_structure: { ...base, rooms: [...base.rooms, clone] },
        },
        nextSelected: { kind: 'room', id: nextId },
        nextPasteCount,
        message: `已黏贴房间「${clone.original_label}」`,
      };
    }

    if (payload.kind === 'opening') {
      const src = payload.data;
      const candidates: CandidateWall[] = base.walls.map((w) => ({
        id: w.id,
        start: w.start,
        end: w.end,
        is_load_bearing: w.is_load_bearing,
      }));

      let targetWall: CandidateWall | undefined;
      let preferredOffset = 0;

      if (targetWorldPt) {
        let bestDist = WALL_SEARCH_RADIUS_MM;
        for (const w of candidates) {
          const d = pointToSegmentDistMm(targetWorldPt, w.start, w.end);
          if (d <= bestDist) {
            bestDist = d;
            targetWall = w;
          }
        }
        if (!targetWall) {
          return {
            ok: false,
            message: '右键位置附近未找到墙体，请在目标墙段上右键「黏贴到此处」',
          };
        }
        const placed = computeOpeningPlacementOnWall(targetWall, targetWorldPt, src.width);
        if (!placed) {
          return { ok: false, message: '目标墙段过短（不足 300mm），无法放置门窗洞口' };
        }
        preferredOffset = placed.offset_from_start;
      } else if (selectedEntity?.kind === 'wall') {
        targetWall = candidates.find((w) => w.id === selectedEntity.id);
        if (!targetWall) {
          return { ok: false, message: '未找到当前选中的目标墙体' };
        }
        const wLen = wallLengthMm(targetWall.start, targetWall.end);
        preferredOffset = snap50(Math.max(0, (wLen - src.width) / 2));
      } else {
        targetWall = candidates.find((w) => w.id === src.wall_id);
        if (!targetWall) {
          return {
            ok: false,
            message: '原宿主墙体已不存在，请先选中目标墙体再黏贴，或在墙体上右键「黏贴到此处」',
          };
        }
        preferredOffset = src.offset_from_start + (src.width + 150) * step;
      }

      const existingOnWall = base.openings.filter((o) => o.wall_id === targetWall!.id);
      const slot = findNonOverlappingSlotOnWall(
        targetWall,
        src.width,
        preferredOffset,
        existingOnWall,
        false
      );
      if (!slot) {
        return {
          ok: false,
          message: '目标墙段剩余空间不足，请先点选其他墙体再按 Ctrl+V，或在目标墙上右键「黏贴到此处」',
        };
      }

      const prefix = src.type === 'window' || src.type === 'bay_window' ? 'win' : 'door';
      const nextId = nextUniqueId(
        base.openings.map((o) => o.id),
        prefix,
        base.openings.length + 1
      );
      const clone: Opening = {
        ...deepClone(src),
        id: nextId,
        wall_id: targetWall.id,
        offset_from_start: slot.offset_from_start,
        width: slot.width,
        source: 'verified',
      };
      const specLabel = DEFAULT_OPENING_SPECS[clone.type]?.label || '门窗';
      return {
        ok: true,
        domain: 'base',
        nextDoc: {
          ...doc,
          base_structure: { ...base, openings: [...base.openings, clone] },
        },
        nextSelected: { kind: 'opening', id: nextId },
        nextPasteCount,
        message: `已在墙体 ${targetWall.id} 黏贴${specLabel}（${clone.width}×${clone.height}mm）`,
      };
    }
  }

  // =========================================================================
  // 2. Design Proposal Entities (Stage 2 AI Proposal, supports cross-proposal)
  // =========================================================================
  if (stage !== 'design' || !activeProposal) {
    return {
      ok: false,
      message: `剪贴板中的「${payload.label}」属于方案元素，请切换到「2. AI 方案」阶段后黏贴`,
    };
  }

  // Ensure ceiling_plan exists if pasting ceiling/lighting elements into an uninitialized proposal
  const workingProposal =
    (payload.kind === 'hvac_vent' ||
      payload.kind === 'curtain_box' ||
      payload.kind === 'luminaire') &&
    !activeProposal.ceiling_plan
      ? enrichProposalWithConstructionPlans(doc.meta, doc.base_structure, activeProposal, {
          preserveManualMep: true,
          targetSheet: 'all',
        }).proposal
      : activeProposal;

  const targetSheet = resolveDesignTargetSheet(payload.kind, designSheet);
  const sheetJumpNote = targetSheet ? '（已自动切换至对应施工图）' : '';

  if (payload.kind === 'furniture') {
    const src = payload.data;
    const insertPt: Point2D = targetWorldPt
      ? [snap50(targetWorldPt[0]), snap50(targetWorldPt[1])]
      : [src.insert_point[0] + delta, src.insert_point[1] + delta];
    const nextIdx = workingProposal.furniture_blocks.length;
    const clone: FurnitureBlock = {
      ...deepClone(src),
      id: nextUniqueId(
        workingProposal.furniture_blocks.map((f, idx) => f.id || `furn_${idx + 1}`),
        'furn',
        nextIdx + 1
      ),
      insert_point: insertPt,
      room_id: resolveRoomIdAtPoint(insertPt, doc, workingProposal, src.room_id),
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        furniture_blocks: [...workingProposal.furniture_blocks, clone],
      },
      nextSelected: { kind: 'furniture', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴「${payload.label}」${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'mep_point') {
    const src = payload.data;
    const list = workingProposal.mep_points || [];
    const pos: Point2D = targetWorldPt
      ? [snap50(targetWorldPt[0]), snap50(targetWorldPt[1])]
      : [src.position[0] + delta, src.position[1] + delta];
    const prefix = src.system === 'electrical' ? 'el_m' : 'pl_m';
    const nextId = nextUniqueId(
      list.map((p) => p.id),
      prefix,
      list.filter((p) => p.system === src.system).length + 1
    );
    const nextIdx = list.length;
    const clone: ProposalMepPoint = {
      ...deepClone(src),
      id: nextId,
      position: pos,
      host_furniture_index: undefined,
      source: 'manual',
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        mep_points: [...list, clone],
      },
      nextSelected: { kind: 'mep_point', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴水电点位「${clone.label}」${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'new_wall') {
    const src = payload.data;
    const list = workingProposal.new_walls;
    const nextIdx = list.length;
    const nextId = nextUniqueId(
      list.map((w, idx) => w.id || `nw_${String(idx + 1).padStart(2, '0')}`),
      'nw',
      nextIdx + 1
    );
    let start: Point2D;
    let end: Point2D;
    if (targetWorldPt) {
      const mx = (src.start[0] + src.end[0]) / 2;
      const my = (src.start[1] + src.end[1]) / 2;
      const dx = snap50(targetWorldPt[0] - mx);
      const dy = snap50(targetWorldPt[1] - my);
      start = [src.start[0] + dx, src.start[1] + dy];
      end = [src.end[0] + dx, src.end[1] + dy];
    } else {
      start = [src.start[0] + delta, src.start[1] + delta];
      end = [src.end[0] + delta, src.end[1] + delta];
    }
    const clone: NewWall = {
      ...deepClone(src),
      id: nextId,
      start,
      end,
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        new_walls: [...list, clone],
      },
      nextSelected: { kind: 'new_wall', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴新建隔墙 ${nextId}${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'new_opening') {
    const src = payload.data;
    const activeBaseWallIds = new Set(
      getActiveWallSegments(doc.base_structure, workingProposal, { includeNewWalls: false }).map(
        (seg) => seg.sourceWallId
      )
    );
    const baseCandidates: CandidateWall[] = doc.base_structure.walls
      .filter((w) => activeBaseWallIds.has(w.id))
      .map((w) => ({
        id: w.id,
        start: w.start,
        end: w.end,
        is_load_bearing: w.is_load_bearing,
      }));
    const newWallCandidates: CandidateWall[] = workingProposal.new_walls.map((nw, idx) => ({
      id: nw.id || `nw_${String(idx + 1).padStart(2, '0')}`,
      start: nw.start,
      end: nw.end,
      is_load_bearing: false,
    }));
    const allWalls: CandidateWall[] = [...baseCandidates, ...newWallCandidates];

    let targetWall: CandidateWall | undefined;
    let preferredOffset = 0;

    if (targetWorldPt) {
      let bestDist = WALL_SEARCH_RADIUS_MM;
      for (const w of allWalls) {
        const d = pointToSegmentDistMm(targetWorldPt, w.start, w.end);
        if (d <= bestDist) {
          bestDist = d;
          targetWall = w;
        }
      }
      if (!targetWall) {
        return {
          ok: false,
          message: '右键位置附近未找到可用墙体，请在非承重墙或新建墙上右键「黏贴到此处」',
        };
      }
      if (targetWall.is_load_bearing) {
        return { ok: false, message: '承重墙为结构红线，严禁新开洞口' };
      }
      const proj = projectPointAlongWall(targetWall, targetWorldPt);
      preferredOffset = snap50(proj - src.width / 2);
    } else if (selectedEntity?.kind === 'wall') {
      const baseWall = doc.base_structure.walls.find((w) => w.id === selectedEntity.id);
      if (baseWall?.is_load_bearing) {
        return { ok: false, message: '当前选中的是承重墙（结构红线），严禁新开洞口' };
      }
      targetWall = allWalls.find((w) => w.id === selectedEntity.id);
      if (!targetWall) {
        return { ok: false, message: '当前选中的墙体已被拆除，无法贴入门洞' };
      }
      const wLen = wallLengthMm(targetWall.start, targetWall.end);
      preferredOffset = snap50(Math.max(80, (wLen - src.width) / 2));
    } else if (selectedEntity?.kind === 'new_wall') {
      targetWall = newWallCandidates[selectedEntity.index];
      if (!targetWall) {
        return { ok: false, message: '未找到当前选中的新建墙体' };
      }
      const wLen = wallLengthMm(targetWall.start, targetWall.end);
      preferredOffset = snap50(Math.max(80, (wLen - src.width) / 2));
    } else {
      targetWall = allWalls.find((w) => w.id === src.wall_id);
      if (!targetWall) {
        return {
          ok: false,
          message: '当前方案中未找到原宿主墙体，请先选中一段非承重墙/新建墙再黏贴，或在墙上右键黏贴',
        };
      }
      if (targetWall.is_load_bearing) {
        return { ok: false, message: '原宿主墙为承重墙红线，严禁新开洞口' };
      }
      preferredOffset = src.offset_from_start + (src.width + 150) * step;
    }

    const baseHost = doc.base_structure.walls.find((w) => w.id === targetWall!.id);
    const existingBaseOps = baseHost
      ? doc.base_structure.openings.filter(
          (o) => o.wall_id === targetWall!.id && !isOpeningDemolished(o, baseHost, workingProposal)
        )
      : [];
    const existingNewOps = workingProposal.new_openings.filter((o) => o.wall_id === targetWall!.id);
    const slot = findNonOverlappingSlotOnWall(
      targetWall,
      src.width,
      preferredOffset,
      [...existingBaseOps, ...existingNewOps],
      true
    );
    if (!slot) {
      return {
        ok: false,
        message: `墙体 ${targetWall.id} 剩余可用长度不足（需至少 ${src.width + 160}mm 无冲突空间），请选中其他墙体或在目标墙右键黏贴`,
      };
    }

    const list = workingProposal.new_openings;
    const nextIdx = list.length;
    const nextId = nextUniqueId(
      list.map((o) => o.id),
      'nd',
      nextIdx + 1
    );
    const clone: Opening = {
      ...deepClone(src),
      id: nextId,
      wall_id: targetWall.id,
      offset_from_start: slot.offset_from_start,
      width: slot.width,
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        new_openings: [...list, clone],
      },
      nextSelected: { kind: 'new_opening', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已在墙体 ${targetWall.id} 黏贴${clone.type === 'sliding_door' ? '推拉门' : '平开门'}${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'hvac_vent' && workingProposal.ceiling_plan) {
    const src = payload.data;
    const list = workingProposal.ceiling_plan.hvac_vents;
    const center: Point2D = targetWorldPt
      ? [snap50(targetWorldPt[0]), snap50(targetWorldPt[1])]
      : [src.center[0] + delta, src.center[1] + delta];
    const nextIdx = list.length;
    const nextId = nextUniqueId(
      list.map((v) => v.id),
      'hv_m',
      nextIdx + 1
    );
    const clone: HvacVent = {
      ...deepClone(src),
      id: nextId,
      center,
      room_id: resolveRoomIdAtPoint(center, doc, workingProposal, src.room_id),
      source: 'manual',
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        ceiling_plan: {
          ...workingProposal.ceiling_plan,
          hvac_vents: [...list, clone],
        },
      },
      nextSelected: { kind: 'hvac_vent', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴「${clone.label}」${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'curtain_box' && workingProposal.ceiling_plan) {
    const src = payload.data;
    const list = workingProposal.ceiling_plan.curtain_boxes;
    let polygon: Point2D[];
    if (targetWorldPt) {
      const c = polygonCentroid(src.polygon);
      const dx = snap50(targetWorldPt[0] - c[0]);
      const dy = snap50(targetWorldPt[1] - c[1]);
      polygon = src.polygon.map((pt) => [pt[0] + dx, pt[1] + dy] as Point2D);
    } else {
      polygon = src.polygon.map((pt) => [pt[0] + delta, pt[1] + delta] as Point2D);
    }
    const nextIdx = list.length;
    const nextId = nextUniqueId(
      list.map((cb) => cb.id),
      'cb_m',
      nextIdx + 1
    );
    const clone: CurtainBox = {
      ...deepClone(src),
      id: nextId,
      polygon,
      source: 'manual',
    };
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        ceiling_plan: {
          ...workingProposal.ceiling_plan,
          curtain_boxes: [...list, clone],
        },
      },
      nextSelected: { kind: 'curtain_box', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴「${clone.label}」${sheetJumpNote}`,
    };
  }

  if (payload.kind === 'luminaire' && workingProposal.ceiling_plan) {
    const src = payload.data;
    const cp = workingProposal.ceiling_plan;
    const list = cp.luminaires;
    let position: Point2D;
    let end_position: Point2D | undefined;

    if (src.end_position) {
      if (targetWorldPt) {
        const cx = (src.position[0] + src.end_position[0]) / 2;
        const cy = (src.position[1] + src.end_position[1]) / 2;
        const dx = snap50(targetWorldPt[0] - cx);
        const dy = snap50(targetWorldPt[1] - cy);
        position = [src.position[0] + dx, src.position[1] + dy];
        end_position = [src.end_position[0] + dx, src.end_position[1] + dy];
      } else {
        position = [src.position[0] + delta, src.position[1] + delta];
        end_position = [src.end_position[0] + delta, src.end_position[1] + delta];
      }
    } else {
      position = targetWorldPt
        ? [snap50(targetWorldPt[0]), snap50(targetWorldPt[1])]
        : [src.position[0] + delta, src.position[1] + delta];
      end_position = undefined;
    }

    const validCircuit = cp.circuits.some((c) => c.id === src.circuit_id)
      ? src.circuit_id
      : cp.circuits[0]?.id || src.circuit_id || 'C1';

    const nextIdx = list.length;
    const nextId = nextUniqueId(
      list.map((lt) => lt.id),
      'lt_m',
      nextIdx + 1
    );
    const clone: LuminairePoint = {
      ...deepClone(src),
      id: nextId,
      position,
      end_position,
      room_id: resolveRoomIdAtPoint(position, doc, workingProposal, src.room_id),
      circuit_id: validCircuit,
      host_furniture_index: undefined,
      source: 'manual',
    };
    const nextLuminaires = [...list, clone];
    return {
      ok: true,
      domain: 'design',
      nextProposal: {
        ...workingProposal,
        ceiling_plan: {
          ...cp,
          luminaires: nextLuminaires,
          circuits: rebuildLightingCircuits(cp.circuits, nextLuminaires),
        },
      },
      nextSelected: { kind: 'luminaire', index: nextIdx },
      targetSheet,
      nextPasteCount,
      message: `已黏贴「${clone.label}」并接入 ${validCircuit} 回路${sheetJumpNote}`,
    };
  }

  return { ok: false, message: '当前环境无法黏贴该剪贴板构件' };
}
