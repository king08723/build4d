import {
  CURRENT_BIM_SCHEMA_VERSION,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type AutonomousAuditEntry,
  type AutonomousAuditLevel,
  type AutonomousProposalAudit,
  type BimDocument,
  type ClusterFocalAxis,
  type ConstructionPhase,
  type DataProvenance,
  type DesignProposal,
  type FurnitureBlock,
  type MeasurementMode,
  type Point2D,
  type PostRenovationRoom,
  type ProposalSelfScores,
  type Room,
  type RoomFinishOffset,
  type RoomFunctionKind,
  type WaivedIssueRecord,
} from './bimSchema';
import type { RoomSemanticLayoutIR } from './spatialIrSchema';

const VALID_PHASES = new Set<ConstructionPhase>([
  'demolition',
  'masonry',
  'mep_rough',
  'tiling',
  'carpentry',
  'painting',
  'installation',
]);

const VALID_PROVENANCE = new Set<DataProvenance>(['extracted', 'estimated', 'verified']);

/**
 * Default room-level finish construction build-up offsets (mm).
 * Wet rooms (kitchen/bathroom) account for adhesive + tile + waterproof membrane (~35mm per wall face).
 * Dry rooms account for plaster leveling + putty + paint (~15mm per wall face).
 */
export const DEFAULT_ROOM_FINISH_OFFSETS: Record<RoomFunctionKind, RoomFinishOffset> = {
  kitchen: { wall_mm: 35, floor_mm: 45, ceiling_mm: 260, source: 'estimated' },
  bathroom: { wall_mm: 35, floor_mm: 45, ceiling_mm: 260, source: 'estimated' },
  balcony: { wall_mm: 25, floor_mm: 40, ceiling_mm: 150, source: 'estimated' },
  living: { wall_mm: 15, floor_mm: 45, ceiling_mm: 0, source: 'estimated' },
  dining: { wall_mm: 15, floor_mm: 45, ceiling_mm: 0, source: 'estimated' },
  ldk: { wall_mm: 15, floor_mm: 45, ceiling_mm: 0, source: 'estimated' },
  entry: { wall_mm: 15, floor_mm: 45, ceiling_mm: 0, source: 'estimated' },
  corridor: { wall_mm: 15, floor_mm: 45, ceiling_mm: 0, source: 'estimated' },
  bedroom: { wall_mm: 15, floor_mm: 25, ceiling_mm: 0, source: 'estimated' },
  study: { wall_mm: 15, floor_mm: 25, ceiling_mm: 0, source: 'estimated' },
  storage: { wall_mm: 15, floor_mm: 25, ceiling_mm: 0, source: 'estimated' },
};

/**
 * Lightweight room function classifier kept in src/shared/ so both client and server
 * can normalize legacy documents without pulling browser/geometry dependencies.
 */
export function inferRoomFunctionKindFromLabel(label: string): RoomFunctionKind {
  const s = (label || '').toLowerCase();
  if (/卫|厕|浴|bath|wc|toilet|洗漱/.test(s)) return 'bathroom';
  if (/厨|kitchen/.test(s)) return 'kitchen';
  if (/阳|露台|balcony|terrace/.test(s)) return 'balcony';
  if (/书房|办公|study|office/.test(s)) return 'study';
  if (/卧|睡|床|房|bed|master|次卧|主卧|儿童/.test(s)) return 'bedroom';
  if (/客餐厅|ldk/.test(s)) return 'ldk';
  if (/餐|dining/.test(s)) return 'dining';
  if (/玄关|入户|门厅|entry|foyer/.test(s)) return 'entry';
  if (/过道|走廊|廊|corridor|hall/.test(s)) return 'corridor';
  if (/储|衣帽|杂物|storage|closet/.test(s)) return 'storage';
  return 'living';
}

function clampNonNegativeMm(value: unknown, fallback: number, maxMm = 600): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(maxMm, Math.round(num)));
}

function resolvePhase(raw: unknown, fallback: ConstructionPhase): ConstructionPhase {
  return typeof raw === 'string' && VALID_PHASES.has(raw as ConstructionPhase)
    ? (raw as ConstructionPhase)
    : fallback;
}

export function getDefaultFinishOffsetForKind(
  kind: RoomFunctionKind,
  fallbackFloorMm?: number
): RoomFinishOffset {
  const base = DEFAULT_ROOM_FINISH_OFFSETS[kind] ?? DEFAULT_ROOM_FINISH_OFFSETS.living;
  const hasExplicitFloor = typeof fallbackFloorMm === 'number' && Number.isFinite(fallbackFloorMm);
  return {
    wall_mm: base.wall_mm,
    floor_mm:
      hasExplicitFloor && fallbackFloorMm !== DEFAULT_FLOOR_BUILDUP_MM
        ? clampNonNegativeMm(fallbackFloorMm, base.floor_mm, 300)
        : base.floor_mm,
    ceiling_mm: base.ceiling_mm,
    source: 'estimated',
  };
}

export function normalizeRoomFinishOffset(
  raw: Partial<RoomFinishOffset> | undefined,
  kind: RoomFunctionKind,
  fallbackFloorMm?: number
): RoomFinishOffset {
  const defaults = getDefaultFinishOffsetForKind(kind, fallbackFloorMm);
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const source: DataProvenance =
    typeof raw.source === 'string' && VALID_PROVENANCE.has(raw.source as DataProvenance)
      ? (raw.source as DataProvenance)
      : defaults.source ?? 'estimated';
  return {
    wall_mm: clampNonNegativeMm(raw.wall_mm, defaults.wall_mm, 200),
    floor_mm: clampNonNegativeMm(raw.floor_mm, defaults.floor_mm, 300),
    ceiling_mm: clampNonNegativeMm(raw.ceiling_mm, defaults.ceiling_mm, 800),
    source,
  };
}

function normalizeWaivedIssues(
  raw: Record<string, WaivedIssueRecord> | undefined
): Record<string, WaivedIssueRecord> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, WaivedIssueRecord> = {};
  let hasEntries = false;
  for (const [key, val] of Object.entries(raw)) {
    if (!key || !val || typeof val !== 'object') continue;
    const snap = val.metric_snapshot;
    const normalizedSnap =
      snap && typeof snap === 'object'
        ? {
            ...(typeof snap.actual_mm === 'number' && Number.isFinite(snap.actual_mm)
              ? { actual_mm: snap.actual_mm }
              : {}),
            ...(typeof snap.required_mm === 'number' && Number.isFinite(snap.required_mm)
              ? { required_mm: snap.required_mm }
              : {}),
            ...(typeof snap.deficit_mm === 'number' && Number.isFinite(snap.deficit_mm)
              ? { deficit_mm: snap.deficit_mm }
              : {}),
            ...(typeof snap.metric_value === 'number' && Number.isFinite(snap.metric_value)
              ? { metric_value: snap.metric_value }
              : {}),
            ...(snap.worsen_direction === 'higher_is_worse' ||
            snap.worsen_direction === 'lower_is_worse'
              ? { worsen_direction: snap.worsen_direction }
              : {}),
          }
        : undefined;
    out[key] = {
      reason: typeof val.reason === 'string' ? val.reason : '',
      waived_at:
        typeof val.waived_at === 'number' && Number.isFinite(val.waived_at) ? val.waived_at : 0,
      severity: 'yellow',
      ...(normalizedSnap && Object.keys(normalizedSnap).length > 0
        ? { metric_snapshot: normalizedSnap }
        : {}),
    };
    hasEntries = true;
  }
  return hasEntries ? out : undefined;
}

function normalizeBaseRoom(room: Room, fallbackFloorMm?: number): Room {
  const kind = inferRoomFunctionKindFromLabel(room.original_label);
  return {
    ...room,
    finish_offset: normalizeRoomFinishOffset(room.finish_offset, kind, fallbackFloorMm),
  };
}

function normalizePostRoom(
  room: PostRenovationRoom,
  baseRoomMap: Map<string, Room>,
  fallbackFloorMm?: number
): PostRenovationRoom {
  const kind = room.function_kind || inferRoomFunctionKindFromLabel(room.label);
  const linkedBase =
    (room.base_room_ids?.length === 1 ? baseRoomMap.get(room.base_room_ids[0]) : undefined) ??
    baseRoomMap.get(room.id);
  const finishOffset = room.finish_offset
    ? normalizeRoomFinishOffset(room.finish_offset, kind, fallbackFloorMm)
    : linkedBase?.finish_offset
      ? normalizeRoomFinishOffset(linkedBase.finish_offset, kind, fallbackFloorMm)
      : getDefaultFinishOffsetForKind(kind, fallbackFloorMm);

  return {
    ...room,
    finish_offset: finishOffset,
  };
}

const VALID_TRACKS = new Set<'A' | 'B' | 'C' | 'D'>(['A', 'B', 'C', 'D']);
const VALID_AUDIT_LEVELS = new Set<AutonomousAuditLevel>([
  'hard_conflict',
  'tight_warning',
  'practical_compromise',
]);
const VALID_FOCAL_AXIS_KINDS = new Set<ClusterFocalAxis['kind']>([
  'living_seating',
  'dining_table',
  'bed_headboard',
  'study_desk',
  'kitchen_work_line',
]);

function isFinitePoint2D(pt: unknown): pt is Point2D {
  return (
    Array.isArray(pt) &&
    pt.length === 2 &&
    typeof pt[0] === 'number' &&
    Number.isFinite(pt[0]) &&
    typeof pt[1] === 'number' &&
    Number.isFinite(pt[1])
  );
}

function clampScore(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num * 10) / 10));
}

function normalizeAuditEntry(
  raw: unknown,
  fallbackLevel: AutonomousAuditLevel
): AutonomousAuditEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<AutonomousAuditEntry>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  const level: AutonomousAuditLevel =
    typeof r.level === 'string' && VALID_AUDIT_LEVELS.has(r.level as AutonomousAuditLevel)
      ? (r.level as AutonomousAuditLevel)
      : fallbackLevel;
  const track: 'A' | 'B' | 'C' | 'D' =
    typeof r.winning_track === 'string' && VALID_TRACKS.has(r.winning_track as 'A' | 'B' | 'C' | 'D')
      ? (r.winning_track as 'A' | 'B' | 'C' | 'D')
      : 'A';
  const focusPoint: Point2D = isFinitePoint2D(r.focus_point) ? [r.focus_point[0], r.focus_point[1]] : [0, 0];
  const dl = r.dimension_line;
  const normalizedDl =
    dl &&
    typeof dl === 'object' &&
    isFinitePoint2D(dl.p1) &&
    isFinitePoint2D(dl.p2) &&
    typeof dl.actualMm === 'number' &&
    Number.isFinite(dl.actualMm) &&
    typeof dl.requiredMm === 'number' &&
    Number.isFinite(dl.requiredMm)
      ? {
          p1: [dl.p1[0], dl.p1[1]] as Point2D,
          p2: [dl.p2[0], dl.p2[1]] as Point2D,
          actualMm: dl.actualMm,
          requiredMm: dl.requiredMm,
        }
      : undefined;

  return {
    id: r.id,
    level,
    room_id: typeof r.room_id === 'string' ? r.room_id : '',
    room_label: typeof r.room_label === 'string' ? r.room_label : '',
    rule_code: typeof r.rule_code === 'string' ? r.rule_code : 'V2-AUDIT',
    winning_track: track,
    ...(typeof r.actual_mm === 'number' && Number.isFinite(r.actual_mm) ? { actual_mm: r.actual_mm } : {}),
    ...(typeof r.standard_mm === 'number' && Number.isFinite(r.standard_mm)
      ? { standard_mm: r.standard_mm }
      : {}),
    focus_point: focusPoint,
    ...(normalizedDl ? { dimension_line: normalizedDl } : {}),
    related_block_names: Array.isArray(r.related_block_names)
      ? r.related_block_names.filter((b): b is string => typeof b === 'string' && b.length > 0)
      : [],
    summary_zh: typeof r.summary_zh === 'string' ? r.summary_zh : '',
    ...(typeof r.suggested_manual_fix_zh === 'string' && r.suggested_manual_fix_zh.trim().length > 0
      ? { suggested_manual_fix_zh: r.suggested_manual_fix_zh }
      : {}),
  };
}

function normalizeAuditReport(raw: unknown): AutonomousProposalAudit | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<AutonomousProposalAudit>;
  const rawScores = (r.scores && typeof r.scores === 'object' ? r.scores : {}) as Partial<ProposalSelfScores>;
  const scores: ProposalSelfScores = {
    overall: clampScore(rawScores.overall, 0),
    feasibility: clampScore(rawScores.feasibility, 0),
    ergonomics: clampScore(rawScores.ergonomics, 0),
    circulation: clampScore(rawScores.circulation, 0),
    storage_efficiency: clampScore(rawScores.storage_efficiency, 0),
    daylight_sightline: clampScore(rawScores.daylight_sightline, 0),
  };

  const winningTrackByRoom: Record<string, 'A' | 'B' | 'C' | 'D'> = {};
  if (r.winning_track_by_room && typeof r.winning_track_by_room === 'object') {
    for (const [roomId, track] of Object.entries(r.winning_track_by_room)) {
      if (roomId && typeof track === 'string' && VALID_TRACKS.has(track as 'A' | 'B' | 'C' | 'D')) {
        winningTrackByRoom[roomId] = track as 'A' | 'B' | 'C' | 'D';
      }
    }
  }

  return {
    engine_version: 'neuro_symbolic_v2',
    generated_at:
      typeof r.generated_at === 'number' && Number.isFinite(r.generated_at) ? r.generated_at : 0,
    upstream_fingerprint: typeof r.upstream_fingerprint === 'string' ? r.upstream_fingerprint : '',
    solver_elapsed_ms:
      typeof r.solver_elapsed_ms === 'number' && Number.isFinite(r.solver_elapsed_ms)
        ? Math.max(0, r.solver_elapsed_ms)
        : 0,
    winning_track_by_room: winningTrackByRoom,
    scores,
    hard_conflicts: Array.isArray(r.hard_conflicts)
      ? r.hard_conflicts
          .map((e) => normalizeAuditEntry(e, 'hard_conflict'))
          .filter((e): e is AutonomousAuditEntry => e !== null)
      : [],
    tight_warnings: Array.isArray(r.tight_warnings)
      ? r.tight_warnings
          .map((e) => normalizeAuditEntry(e, 'tight_warning'))
          .filter((e): e is AutonomousAuditEntry => e !== null)
      : [],
    practical_compromises: Array.isArray(r.practical_compromises)
      ? r.practical_compromises
          .map((e) => normalizeAuditEntry(e, 'practical_compromise'))
          .filter((e): e is AutonomousAuditEntry => e !== null)
      : [],
  };
}

function normalizeFocalAxes(raw: unknown): ClusterFocalAxis[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ClusterFocalAxis[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const a = item as Partial<ClusterFocalAxis>;
    if (
      typeof a.room_id !== 'string' ||
      typeof a.cluster_id !== 'string' ||
      typeof a.kind !== 'string' ||
      !VALID_FOCAL_AXIS_KINDS.has(a.kind as ClusterFocalAxis['kind']) ||
      !isFinitePoint2D(a.center) ||
      !isFinitePoint2D(a.primary_dir)
    ) {
      continue;
    }
    const anchorIndices = Array.isArray(a.anchor_furniture_indices)
      ? a.anchor_furniture_indices.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)
      : [];
    const survivingNs = Array.isArray(a.surviving_nightstand_indices)
      ? a.surviving_nightstand_indices.filter(
          (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
        )
      : undefined;
    out.push({
      room_id: a.room_id,
      cluster_id: a.cluster_id,
      kind: a.kind as ClusterFocalAxis['kind'],
      center: [a.center[0], a.center[1]],
      primary_dir: [a.primary_dir[0], a.primary_dir[1]],
      anchor_furniture_indices: anchorIndices,
      ...(survivingNs ? { surviving_nightstand_indices: survivingNs } : {}),
    });
  }
  return out;
}

function normalizeRoomSemanticIrs(
  raw: unknown
): Record<string, RoomSemanticLayoutIR> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, RoomSemanticLayoutIR> = {};
  let hasEntries = false;
  for (const [roomId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!roomId || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const ir = val as Partial<RoomSemanticLayoutIR>;
    if (!Array.isArray(ir.nodes)) continue;
    out[roomId] = ir as RoomSemanticLayoutIR;
    hasEntries = true;
  }
  return hasEntries ? out : undefined;
}

function normalizeFurnitureBlock(fb: FurnitureBlock): FurnitureBlock {
  const out: FurnitureBlock = {
    ...fb,
    phase: resolvePhase(fb.phase, 'installation'),
  };
  if (out.requirement_level !== undefined && out.requirement_level !== 'must_have' && out.requirement_level !== 'optional') {
    delete out.requirement_level;
  }
  if (out.semantic_node_id !== undefined && typeof out.semantic_node_id !== 'string') {
    delete out.semantic_node_id;
  }
  if (out.cluster_id !== undefined && typeof out.cluster_id !== 'string') {
    delete out.cluster_id;
  }
  if (out.semantic_role !== undefined && typeof out.semantic_role !== 'string') {
    delete out.semantic_role;
  }
  if (out.morphed_from !== undefined && typeof out.morphed_from !== 'string') {
    delete out.morphed_from;
  }
  return out;
}

function normalizeProposal(
  proposal: DesignProposal,
  baseRoomMap: Map<string, Room>,
  fallbackFloorMm?: number
): DesignProposal {
  const waived = normalizeWaivedIssues(proposal.waived_issue_ids);
  const auditReport = normalizeAuditReport(proposal.audit_report);
  const focalAxes = normalizeFocalAxes(proposal.focal_axes);
  const roomSemanticIrs = normalizeRoomSemanticIrs(proposal.room_semantic_irs);
  const plannerEngine: 'v1' | 'v2' | undefined =
    proposal.planner_engine === 'v1' || proposal.planner_engine === 'v2'
      ? proposal.planner_engine
      : undefined;

  const baseRest: DesignProposal = { ...proposal };
  delete baseRest.audit_report;
  delete baseRest.focal_axes;
  delete baseRest.room_semantic_irs;
  delete baseRest.planner_engine;
  delete baseRest.waived_issue_ids;

  return {
    ...baseRest,
    demolished_walls: proposal.demolished_walls || [],
    new_walls: (proposal.new_walls || []).map((nw) => ({
      ...nw,
      phase: resolvePhase(nw.phase, 'masonry'),
    })),
    new_openings: (proposal.new_openings || []).map((op) => ({
      ...op,
      phase: resolvePhase(op.phase, 'installation'),
    })),
    furniture_blocks: (proposal.furniture_blocks || []).map(normalizeFurnitureBlock),
    ...(proposal.mep_points
      ? {
          mep_points: proposal.mep_points.map((mp) => ({
            ...mp,
            phase: resolvePhase(mp.phase, 'mep_rough'),
          })),
        }
      : {}),
    ...(proposal.post_rooms
      ? {
          post_rooms: proposal.post_rooms.map((pr) =>
            normalizePostRoom(pr, baseRoomMap, fallbackFloorMm)
          ),
        }
      : {}),
    ...(proposal.ceiling_plan
      ? {
          ceiling_plan: {
            ...proposal.ceiling_plan,
            zones: (proposal.ceiling_plan.zones || []).map((z) => ({
              ...z,
              phase: resolvePhase(z.phase, 'carpentry'),
            })),
            luminaires: (proposal.ceiling_plan.luminaires || []).map((lt) => ({
              ...lt,
              phase: resolvePhase(lt.phase, 'installation'),
            })),
          },
        }
      : {}),
    ...(proposal.paving_plan
      ? {
          paving_plan: {
            ...proposal.paving_plan,
            zones: (proposal.paving_plan.zones || []).map((z) => ({
              ...z,
              phase: resolvePhase(z.phase, 'tiling'),
            })),
          },
        }
      : {}),
    ...(waived ? { waived_issue_ids: waived } : {}),
    ...(auditReport ? { audit_report: auditReport } : {}),
    ...(focalAxes ? { focal_axes: focalAxes } : {}),
    ...(roomSemanticIrs ? { room_semantic_irs: roomSemanticIrs } : {}),
    ...(plannerEngine ? { planner_engine: plannerEngine } : {}),
  };
}

/**
 * Pure, idempotent read-time normalizer upgrading v1 legacy BimDocument JSONs
 * (from SQLite, localStorage, or file import) to Schema v2 without mutating the input.
 */
export function normalizeBimDocument(raw: BimDocument): BimDocument {
  const rawMeta = raw?.meta ?? ({} as BimDocument['meta']);
  const calibratedWallIds = Array.isArray(rawMeta.calibrated_wall_ids)
    ? Array.from(
        new Set(
          rawMeta.calibrated_wall_ids.filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0
          )
        )
      )
    : undefined;

  const measurementMode: MeasurementMode =
    rawMeta.measurement_mode === 'measured' || rawMeta.measurement_mode === 'estimated'
      ? rawMeta.measurement_mode
      : calibratedWallIds && calibratedWallIds.length > 0
        ? 'measured'
        : 'estimated';

  const floorBuildupMm =
    typeof rawMeta.floor_buildup_mm === 'number' && Number.isFinite(rawMeta.floor_buildup_mm)
      ? rawMeta.floor_buildup_mm
      : DEFAULT_FLOOR_BUILDUP_MM;

  const meta: BimDocument['meta'] = {
    ...rawMeta,
    unit: 'mm',
    north_angle_deg:
      typeof rawMeta.north_angle_deg === 'number' && Number.isFinite(rawMeta.north_angle_deg)
        ? rawMeta.north_angle_deg
        : 0,
    usable_area_m2:
      typeof rawMeta.usable_area_m2 === 'number' && Number.isFinite(rawMeta.usable_area_m2)
        ? rawMeta.usable_area_m2
        : 0,
    scale_mm_per_px:
      typeof rawMeta.scale_mm_per_px === 'number' && Number.isFinite(rawMeta.scale_mm_per_px)
        ? rawMeta.scale_mm_per_px
        : 12.45,
    slab_height_mm:
      typeof rawMeta.slab_height_mm === 'number' && Number.isFinite(rawMeta.slab_height_mm)
        ? rawMeta.slab_height_mm
        : DEFAULT_SLAB_HEIGHT_MM,
    floor_buildup_mm: floorBuildupMm,
    schema_version: CURRENT_BIM_SCHEMA_VERSION,
    measurement_mode: measurementMode,
    ...(calibratedWallIds ? { calibrated_wall_ids: calibratedWallIds } : {}),
  };

  const rawBase = raw?.base_structure ?? {
    walls: [],
    openings: [],
    beams: [],
    mep_nodes: [],
    rooms: [],
  };

  const normalizedRooms = (rawBase.rooms || []).map((r) => normalizeBaseRoom(r, floorBuildupMm));
  const baseRoomMap = new Map<string, Room>();
  for (const r of normalizedRooms) {
    baseRoomMap.set(r.id, r);
  }

  const base_structure: BimDocument['base_structure'] = {
    walls: (rawBase.walls || []).map((w) => ({
      ...w,
      phase: resolvePhase(w.phase, 'demolition'),
    })),
    openings: (rawBase.openings || []).map((op) => ({
      ...op,
      phase: resolvePhase(op.phase, 'installation'),
    })),
    beams: rawBase.beams || [],
    mep_nodes: rawBase.mep_nodes || [],
    rooms: normalizedRooms,
  };

  const design_proposals = (raw?.design_proposals || []).map((p) =>
    normalizeProposal(p, baseRoomMap, floorBuildupMm)
  );

  return {
    meta,
    base_structure,
    design_proposals,
  };
}
