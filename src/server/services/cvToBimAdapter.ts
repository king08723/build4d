import { normalizeBimDocument } from '../../shared/bimNormalizer';
import {
  DEFAULT_DOOR_HANDLE_DEPTH_MM,
  DEFAULT_DOOR_TRIM_WIDTH_MM,
  type BimDocument,
  type Opening,
  type OpeningType,
  type Room,
  type RoomFunctionKind,
  type Wall,
} from '../../shared/bimSchema';
import type { RectificationStats } from '../../lib/floorplanRectifier';
import type {
  SidecarPreprocessResponse,
  SidecarVectorOpening,
  SidecarVectorizeResponse,
} from './cvSidecarClient';

const VALID_ROOM_KINDS = new Set<RoomFunctionKind>([
  'living',
  'dining',
  'ldk',
  'bedroom',
  'study',
  'kitchen',
  'bathroom',
  'balcony',
  'entry',
  'corridor',
  'storage',
]);

function mapSubtypeToOpeningType(op: SidecarVectorOpening): OpeningType {
  switch (op.subtype) {
    case 'entry_door':
      return 'entry_door';
    case 'sliding_door':
      return 'sliding_door';
    case 'bay_window':
      return 'bay_window';
    case 'french_window':
      return 'french_window';
    case 'archway':
      return 'archway';
    case 'regular_window':
      return 'window';
    default:
      return op.category === 'window' ? 'window' : 'door';
  }
}

function mapRoomType(rawType: string): Room['room_type'] {
  if (VALID_ROOM_KINDS.has(rawType as RoomFunctionKind)) {
    return rawType as RoomFunctionKind;
  }
  return 'other';
}

export function adaptSidecarOutputToBimDocument(params: {
  preprocess: SidecarPreprocessResponse;
  vectorize: SidecarVectorizeResponse;
  projectName?: string;
}): { doc: BimDocument; stats: RectificationStats } {
  const { preprocess, vectorize, projectName } = params;
  const cal = vectorize.calibration;
  const mmPerPx = cal?.mm_per_pixel && cal.mm_per_pixel > 0 ? cal.mm_per_pixel : 12.0;

  const walls: Wall[] = vectorize.walls.map((w) => ({
    id: w.id,
    start: [Math.round(w.start_mm[0]), Math.round(w.start_mm[1])],
    end: [Math.round(w.end_mm[0]), Math.round(w.end_mm[1])],
    thickness: Math.round(w.thickness_mm),
    is_load_bearing: Boolean(w.is_load_bearing),
    demolishable: !w.is_load_bearing,
    load_bearing_source: 'pixel_verified',
    pixel_alignment_score: w.confidence,
    structural_role: w.structural_role,
    user_verified: false,
  }));

  const wallMap = new Map(walls.map((w) => [w.id, w]));

  const openings: Opening[] = vectorize.openings
    .filter((o) => wallMap.has(o.wall_id))
    .map((o) => {
      const host = wallMap.get(o.wall_id)!;
      const wallLenMm = Math.max(
        300,
        Math.hypot(host.end[0] - host.start[0], host.end[1] - host.start[1])
      );
      const t0 = Math.max(0, Math.min(0.95, o.t_start));
      const t1 = Math.max(t0 + 0.03, Math.min(1, o.t_end));
      const offset = Math.max(0, Math.round((t0 * wallLenMm) / 10) * 10);
      const maxSpanMm = Math.max(100, Math.round(wallLenMm - offset));
      const rawWidthMm = Math.round(((t1 - t0) * wallLenMm) / 10) * 10;
      const minWidthMm = o.category === 'window' ? 300 : 500;
      const width = Math.min(maxSpanMm, Math.max(minWidthMm, rawWidthMm));
      const opType = mapSubtypeToOpeningType(o);
      const isDoor =
        opType === 'door' || opType === 'entry_door' || opType === 'sliding_door';

      return {
        id: o.id,
        wall_id: o.wall_id,
        type: opType,
        offset_from_start: offset,
        width,
        height: Math.round(o.opening_height_mm),
        sill_height_ld: Math.max(0, Math.round(o.sill_height_mm)),
        swing_dir: o.swing_dir ?? null,
        ...(isDoor
          ? {
              trim_width_mm: DEFAULT_DOOR_TRIM_WIDTH_MM,
              handle_depth_mm: DEFAULT_DOOR_HANDLE_DEPTH_MM,
            }
          : {}),
        source: 'extracted',
      };
    });

  // Compute room adjacency via shared wall_ids
  const roomsByWall = new Map<string, string[]>();
  for (const r of vectorize.rooms) {
    for (const wid of r.wall_ids) {
      const arr = roomsByWall.get(wid) || [];
      arr.push(r.id);
      roomsByWall.set(wid, arr);
    }
  }

  const rooms: Room[] = vectorize.rooms.map((r) => {
    const adj = new Set<string>();
    for (const wid of r.wall_ids) {
      for (const peer of roomsByWall.get(wid) || []) {
        if (peer !== r.id) adj.add(peer);
      }
    }
    return {
      id: r.id,
      original_label: r.name,
      room_type: mapRoomType(r.room_type),
      polygon: r.polygon_mm.map((pt) => [Math.round(pt[0]), Math.round(pt[1])]),
      elevation_mm: r.room_type === 'bathroom' || r.room_type === 'balcony' ? -20 : 0,
      elevation_source: 'estimated',
      adjacent_room_ids: Array.from(adj),
    };
  });

  const mepNodes = vectorize.mep_nodes.map((m) => ({
    id: m.id,
    type: m.type,
    center: [Math.round(m.center_mm[0]), Math.round(m.center_mm[1])] as [number, number],
    radius: Math.round(m.radius_mm),
    movable: Boolean(m.is_suggested_ghost),
    source: m.is_suggested_ghost ? ('estimated' as const) : ('extracted' as const),
    is_suggested_ghost: Boolean(m.is_suggested_ghost),
    polygon: m.polygon_mm.map((p) => [Math.round(p[0]), Math.round(p[1])] as [number, number]),
    ...(m.room_id ? { room_id: m.room_id } : {}),
  }));

  const usableAreaM2 = Number(
    rooms.reduce((sum, _r, idx) => sum + (vectorize.rooms[idx]?.area_sqm || 0), 0).toFixed(1)
  );

  const offsetXMm = Math.round(vectorize.plan_origin_offset_mm?.[0] ?? 0);
  const offsetYMm = Math.round(vectorize.plan_origin_offset_mm?.[1] ?? 0);
  const pixelToMmMatrix: [number, number, number, number, number, number] = [
    Number(mmPerPx.toFixed(6)),
    0,
    offsetXMm,
    0,
    Number(mmPerPx.toFixed(6)),
    offsetYMm,
  ];

  const rawDoc: BimDocument = {
    meta: {
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: usableAreaM2 > 1 ? usableAreaM2 : 85.0,
      scale_mm_per_px: Number(mmPerPx.toFixed(4)),
      project_name: projectName || '上传户型解析工程',
      baseline_locked: false,
      pipeline_used: 'semantic_cv_v2',
      measurement_mode: cal?.source === 'user_calibrated' ? 'measured' : 'estimated',
      registration: {
        imageWidthPx: vectorize.image_size_px.width || preprocess.width_px,
        imageHeightPx: vectorize.image_size_px.height || preprocess.height_px,
        scaleMmPerPx: Number(mmPerPx.toFixed(4)),
        offsetXMm,
        offsetYMm,
        sourceType: preprocess.source_type,
        autoRectified: true,
        purifierApplied: true,
        underlayAlignMatrix: pixelToMmMatrix,
      },
      ...(cal
        ? {
            calibration: {
              mmPerPixel: cal.mm_per_pixel,
              source: cal.source,
              confidence: cal.confidence,
              referenceSummary: cal.reference_summary,
            },
          }
        : {}),
    },
    base_structure: {
      walls,
      openings,
      beams: [],
      mep_nodes: mepNodes,
      rooms,
    },
    design_proposals: [],
  };

  const doc = normalizeBimDocument(rawDoc);
  const stats: RectificationStats = {
    orthogonalizedWalls: walls.length,
    stitchedCorners: Math.max(0, walls.length - 1),
    snappedThicknessCount: walls.length,
    scaleFactorApplied: Number(mmPerPx.toFixed(3)),
  };

  return { doc, stats };
}
