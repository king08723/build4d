import {
  CURRENT_BIM_SCHEMA_VERSION,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type ConstructionPhase,
  type DataProvenance,
  type DesignProposal,
  type MeasurementMode,
  type PostRenovationRoom,
  type Room,
  type RoomFinishOffset,
  type RoomFunctionKind,
  type WaivedIssueRecord,
} from './bimSchema';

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

function normalizeProposal(
  proposal: DesignProposal,
  baseRoomMap: Map<string, Room>,
  fallbackFloorMm?: number
): DesignProposal {
  const waived = normalizeWaivedIssues(proposal.waived_issue_ids);
  return {
    ...proposal,
    demolished_walls: proposal.demolished_walls || [],
    new_walls: (proposal.new_walls || []).map((nw) => ({
      ...nw,
      phase: resolvePhase(nw.phase, 'masonry'),
    })),
    new_openings: (proposal.new_openings || []).map((op) => ({
      ...op,
      phase: resolvePhase(op.phase, 'installation'),
    })),
    furniture_blocks: (proposal.furniture_blocks || []).map((fb) => ({
      ...fb,
      phase: resolvePhase(fb.phase, 'installation'),
    })),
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
