import {
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type CeilingZone,
  type DesignProposal,
  type OpeningType,
  type Point2D,
  type ProposalMepPoint,
  type RoomFinishOffset,
  type SelectedEntity,
  wallLengthMm,
} from '../shared/bimSchema';
import {
  getDefaultFinishOffsetForKind,
  inferRoomFunctionKindFromLabel,
} from '../shared/bimNormalizer';
import { getBlockDefinition } from '../shared/cadBlocks';
import { getBlock3DSpec } from './bim3dCatalog';
import { pointInPolygon2D } from './roomTopology';
import { isOpeningDemolished } from './wallGeometry';
import type { BimIssue } from './rules/types';

export type ElevationWallFace = 'front' | 'back';

export interface ElevationWallInfo {
  id: string;
  start: Point2D;
  end: Point2D;
  thickness: number;
  lengthMm: number;
  isLoadBearing: boolean;
  isNewWall: boolean;
  newWallIndex?: number;
  /** Unit tangent from start -> end */
  ux: number;
  uy: number;
  /** Unit outward normal for the viewed face */
  nx: number;
  ny: number;
}

export interface ElevationRoomContext {
  id: string;
  label: string;
  finishOffset: RoomFinishOffset;
  elevationMm: number;
}

export interface ProjectedOpening {
  id: string;
  type: OpeningType;
  uStart: number;
  uEnd: number;
  width: number;
  height: number;
  sillHeight: number;
  /** Relative to raw structural floor (mm) */
  zBottom: number;
  zTop: number;
  isNew: boolean;
  newOpeningIndex?: number;
}

export interface ProjectedBeam {
  id: string;
  uStart: number;
  uEnd: number;
  widthLk: number;
  heightLg: number;
  zBottom: number;
  zTop: number;
}

export interface ProjectedFurniture {
  index: number;
  blockName: string;
  label: string;
  uStart: number;
  uEnd: number;
  /** Relative to finished floor (mm) */
  zBottom: number;
  zTop: number;
  depthFromWallMm: number;
}

export interface ProjectedMepPoint {
  index: number;
  point: ProposalMepPoint;
  u: number;
  /** Elevation from finished floor (mm) */
  z: number;
  depthFromWallMm: number;
}

export interface ProjectedElevationIssue {
  issue: BimIssue;
  u: number;
  z: number;
}

export interface WallElevationProjection {
  wall: ElevationWallInfo;
  face: ElevationWallFace;
  slabHeightMm: number;
  room: ElevationRoomContext | null;
  oppositeRoomLabel: string | null;
  floorFinishZMm: number;
  wallFinishThicknessMm: number;
  ceilingZone: CeilingZone | null;
  ceilingZoneIndex: number | null;
  /** Ceiling underside relative to raw floor (mm), or null if no drop ceiling */
  ceilingFinishZRawMm: number | null;
  /** Ceiling drop below structural slab (mm) */
  ceilingDropMm: number;
  openings: ProjectedOpening[];
  beams: ProjectedBeam[];
  furniture: ProjectedFurniture[];
  mepPoints: ProjectedMepPoint[];
  issues: ProjectedElevationIssue[];
}

export interface WallListItem {
  id: string;
  label: string;
  lengthMm: number;
  isNewWall: boolean;
  isLoadBearing: boolean;
}

export function listElevationWalls(
  doc: BimDocument,
  proposal: DesignProposal | null
): WallListItem[] {
  const demolishedFull = new Set(
    (proposal?.demolished_walls || [])
      .filter((d) => {
        const w = doc.base_structure.walls.find((x) => x.id === d.wall_id);
        if (!w) return false;
        const len = wallLengthMm(w.start, w.end);
        const segLen = wallLengthMm(d.segment[0], d.segment[1]);
        return segLen >= len * 0.95;
      })
      .map((d) => d.wall_id)
  );

  const items: WallListItem[] = [];
  for (const w of doc.base_structure.walls) {
    if (demolishedFull.has(w.id)) continue;
    const len = Math.round(wallLengthMm(w.start, w.end));
    if (len < 300) continue;
    items.push({
      id: w.id,
      label: `${w.id}${w.is_load_bearing ? ' · 承重墙' : ' · 原墙'} (${len}mm)`,
      lengthMm: len,
      isNewWall: false,
      isLoadBearing: w.is_load_bearing,
    });
  }
  (proposal?.new_walls || []).forEach((nw, idx) => {
    const len = Math.round(wallLengthMm(nw.start, nw.end));
    if (len < 300) return;
    const nwId = nw.id || `nw_${idx + 1}`;
    items.push({
      id: nwId,
      label: `${nwId} · 新建隔墙 (${len}mm)`,
      lengthMm: len,
      isNewWall: true,
      isLoadBearing: false,
    });
  });
  return items;
}

export function resolveWallInfo(
  doc: BimDocument,
  proposal: DesignProposal | null,
  wallId: string,
  face: ElevationWallFace
): ElevationWallInfo | null {
  const baseWall = doc.base_structure.walls.find((w) => w.id === wallId);
  if (baseWall) {
    const lengthMm = wallLengthMm(baseWall.start, baseWall.end);
    if (lengthMm < 1) return null;
    const ux = (baseWall.end[0] - baseWall.start[0]) / lengthMm;
    const uy = (baseWall.end[1] - baseWall.start[1]) / lengthMm;
    const sign = face === 'front' ? 1 : -1;
    return {
      id: baseWall.id,
      start: baseWall.start,
      end: baseWall.end,
      thickness: baseWall.thickness,
      lengthMm,
      isLoadBearing: baseWall.is_load_bearing,
      isNewWall: false,
      ux,
      uy,
      nx: -uy * sign,
      ny: ux * sign,
    };
  }

  const nwIdx = (proposal?.new_walls || []).findIndex(
    (nw, idx) => (nw.id || `nw_${idx + 1}`) === wallId
  );
  if (nwIdx >= 0 && proposal) {
    const nw = proposal.new_walls[nwIdx];
    const nwId = nw.id || `nw_${nwIdx + 1}`;
    const lengthMm = wallLengthMm(nw.start, nw.end);
    if (lengthMm < 1) return null;
    const ux = (nw.end[0] - nw.start[0]) / lengthMm;
    const uy = (nw.end[1] - nw.start[1]) / lengthMm;
    const sign = face === 'front' ? 1 : -1;
    return {
      id: nwId,
      start: nw.start,
      end: nw.end,
      thickness: nw.thickness,
      lengthMm,
      isLoadBearing: false,
      isNewWall: true,
      newWallIndex: nwIdx,
      ux,
      uy,
      nx: -uy * sign,
      ny: ux * sign,
    };
  }

  return null;
}

/**
 * Projects a 2D world point (mm) into wall-local coordinates:
 * - `u`: horizontal position along the viewed wall face (0 .. wall.lengthMm, left-to-right)
 * - `depth`: signed perpendicular distance from wall centerline along the viewed face outward normal
 */
export function worldToWallUV(
  pt: Point2D,
  wall: Pick<ElevationWallInfo, 'start' | 'lengthMm' | 'ux' | 'uy' | 'nx' | 'ny'>,
  face: ElevationWallFace
): { u: number; depth: number } {
  const dx = pt[0] - wall.start[0];
  const dy = pt[1] - wall.start[1];
  const along = dx * wall.ux + dy * wall.uy;
  const depth = dx * wall.nx + dy * wall.ny;
  const u = face === 'front' ? along : wall.lengthMm - along;
  return { u, depth };
}

/**
 * Exact inverse of `worldToWallUV`: maps wall-local `(u, depth)` back to 2D world coordinates (mm).
 */
export function wallUVToWorld(
  u: number,
  depthFromCenterMm: number,
  wall: Pick<ElevationWallInfo, 'start' | 'lengthMm' | 'ux' | 'uy' | 'nx' | 'ny'>,
  face: ElevationWallFace
): Point2D {
  const along = face === 'front' ? u : wall.lengthMm - u;
  return [
    Math.round(wall.start[0] + wall.ux * along + wall.nx * depthFromCenterMm),
    Math.round(wall.start[1] + wall.uy * along + wall.ny * depthFromCenterMm),
  ];
}

function findRoomAtProbe(
  doc: BimDocument,
  proposal: DesignProposal | null,
  wall: ElevationWallInfo
): ElevationRoomContext | null {
  const midX = (wall.start[0] + wall.end[0]) / 2;
  const midY = (wall.start[1] + wall.end[1]) / 2;
  const probeOffsets = [wall.thickness / 2 + 220, wall.thickness / 2 + 100, wall.thickness / 2 + 420];

  const baseRoomById = new Map(doc.base_structure.rooms.map((r) => [r.id, r]));

  for (const offset of probeOffsets) {
    const probe: Point2D = [midX + wall.nx * offset, midY + wall.ny * offset];

    if (proposal?.post_rooms?.length) {
      for (const pr of proposal.post_rooms) {
        if (pr.polygon.length >= 3 && pointInPolygon2D(probe, pr.polygon)) {
          const linkedBase = pr.base_room_ids?.[0] ? baseRoomById.get(pr.base_room_ids[0]) : undefined;
          const finishOffset =
            pr.finish_offset ||
            linkedBase?.finish_offset ||
            getDefaultFinishOffsetForKind(pr.function_kind);
          return {
            id: pr.id,
            label: pr.label,
            finishOffset,
            elevationMm: pr.elevation_mm ?? 0,
          };
        }
      }
    }

    for (const br of doc.base_structure.rooms) {
      if (br.polygon.length >= 3 && pointInPolygon2D(probe, br.polygon)) {
        const kind = inferRoomFunctionKindFromLabel(br.original_label);
        const finishOffset = br.finish_offset || getDefaultFinishOffsetForKind(kind);
        return {
          id: br.id,
          label: br.original_label,
          finishOffset,
          elevationMm: br.elevation_mm ?? 0,
        };
      }
    }
  }

  return null;
}

function getFurnitureCorners(
  cx: number,
  cy: number,
  width: number,
  depth: number,
  rotationDeg: number
): Point2D[] {
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = width / 2;
  const hd = depth / 2;
  const locals: Point2D[] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return locals.map(([lx, ly]) => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
}

function entityMatchesWallElevation(
  entity: SelectedEntity | undefined,
  wallId: string,
  openingIds: Set<string>,
  mepIndices: Set<number>,
  furnIndices: Set<number>,
  ceilingZoneIndex: number | null
): boolean {
  if (!entity) return false;
  if (entity.kind === 'wall' && entity.id === wallId) return true;
  if (entity.kind === 'opening' && openingIds.has(entity.id)) return true;
  if (entity.kind === 'mep_point' && mepIndices.has(entity.index)) return true;
  if (entity.kind === 'furniture' && furnIndices.has(entity.index)) return true;
  if (entity.kind === 'ceiling_zone' && ceilingZoneIndex !== null && entity.index === ceilingZoneIndex) {
    return true;
  }
  return false;
}

export function buildWallElevationProjection(
  doc: BimDocument,
  proposal: DesignProposal | null,
  wallId: string,
  face: ElevationWallFace,
  options?: {
    issues?: BimIssue[];
    wardrobeHeightMm?: number;
  }
): WallElevationProjection | null {
  const wall = resolveWallInfo(doc, proposal, wallId, face);
  if (!wall) return null;

  const oppositeWall = resolveWallInfo(doc, proposal, wallId, face === 'front' ? 'back' : 'front');
  const slabHeightMm = doc.meta.slab_height_mm ?? DEFAULT_SLAB_HEIGHT_MM;
  const room = findRoomAtProbe(doc, proposal, wall);
  const oppositeRoom = oppositeWall ? findRoomAtProbe(doc, proposal, oppositeWall) : null;

  const floorFinishZMm = room?.finishOffset.floor_mm ?? doc.meta.floor_buildup_mm ?? 50;
  const wallFinishThicknessMm = room?.finishOffset.wall_mm ?? 15;
  const netHeightMm = Math.max(2000, slabHeightMm - floorFinishZMm);

  // Match ceiling zone for the room on this face
  let ceilingZone: CeilingZone | null = null;
  let ceilingZoneIndex: number | null = null;
  if (proposal?.ceiling_plan?.zones?.length && room) {
    const idx = proposal.ceiling_plan.zones.findIndex(
      (z) => z.room_id === room.id || z.room_label === room.label
    );
    if (idx >= 0) {
      ceilingZone = proposal.ceiling_plan.zones[idx];
      ceilingZoneIndex = idx;
    }
  }

  const ceilingDropMm = ceilingZone
    ? ceilingZone.drop_mm
    : room?.finishOffset.ceiling_mm ?? 0;
  const ceilingFinishZRawMm =
    ceilingDropMm > 0 ? Math.max(floorFinishZMm + 1800, slabHeightMm - ceilingDropMm) : null;

  // 1. Project Openings on this wall
  const openings: ProjectedOpening[] = [];
  const baseWallRaw = doc.base_structure.walls.find((w) => w.id === wallId);
  for (const op of doc.base_structure.openings) {
    if (op.wall_id !== wallId) continue;
    if (baseWallRaw && proposal && isOpeningDemolished(op, baseWallRaw, proposal)) continue;
    const rawU1 = op.offset_from_start;
    const rawU2 = op.offset_from_start + op.width;
    const uStart = face === 'front' ? rawU1 : wall.lengthMm - rawU2;
    const uEnd = face === 'front' ? rawU2 : wall.lengthMm - rawU1;
    const zBottom = floorFinishZMm + op.sill_height_ld;
    openings.push({
      id: op.id,
      type: op.type,
      uStart: Math.max(0, uStart),
      uEnd: Math.min(wall.lengthMm, uEnd),
      width: op.width,
      height: op.height,
      sillHeight: op.sill_height_ld,
      zBottom,
      zTop: zBottom + op.height,
      isNew: false,
    });
  }

  (proposal?.new_openings || []).forEach((op, idx) => {
    if (op.wall_id !== wallId) return;
    const rawU1 = op.offset_from_start;
    const rawU2 = op.offset_from_start + op.width;
    const uStart = face === 'front' ? rawU1 : wall.lengthMm - rawU2;
    const uEnd = face === 'front' ? rawU2 : wall.lengthMm - rawU1;
    const zBottom = floorFinishZMm + op.sill_height_ld;
    openings.push({
      id: op.id,
      type: op.type,
      uStart: Math.max(0, uStart),
      uEnd: Math.min(wall.lengthMm, uEnd),
      width: op.width,
      height: op.height,
      sillHeight: op.sill_height_ld,
      zBottom,
      zTop: zBottom + op.height,
      isNew: true,
      newOpeningIndex: idx,
    });
  });

  // 2. Project Structural Beams overlapping/adjacent to this wall plane
  const beams: ProjectedBeam[] = [];
  const beamProximityMm = wall.thickness / 2 + 350;
  for (const b of doc.base_structure.beams) {
    const p1 = worldToWallUV(b.start, wall, face);
    const p2 = worldToWallUV(b.end, wall, face);
    const minDepth = Math.min(p1.depth, p2.depth);
    const maxDepth = Math.max(p1.depth, p2.depth);
    // Beam either runs parallel near this wall or crosses through it
    const nearWall = maxDepth >= -beamProximityMm && minDepth <= beamProximityMm;
    if (!nearWall) continue;
    const uMin = Math.max(0, Math.min(p1.u, p2.u));
    const uMax = Math.min(wall.lengthMm, Math.max(p1.u, p2.u));
    const spanU = uMax - uMin;
    // If beam is perpendicular (crossing), project its width_lk around the crossing u
    const halfW = b.width_lk / 2;
    const projUStart = spanU < b.width_lk ? Math.max(0, (uMin + uMax) / 2 - halfW) : uMin;
    const projUEnd = spanU < b.width_lk ? Math.min(wall.lengthMm, (uMin + uMax) / 2 + halfW) : uMax;
    if (projUEnd - projUStart < 40) continue;
    beams.push({
      id: b.id,
      uStart: projUStart,
      uEnd: projUEnd,
      widthLk: b.width_lk,
      heightLg: b.height_lg,
      zBottom: Math.max(floorFinishZMm + 1600, slabHeightMm - b.height_lg),
      zTop: slabHeightMm,
    });
  }

  // 3. Project Wall-Adjacent Furniture Silhouettes on the viewed face
  const furniture: ProjectedFurniture[] = [];
  const furnMaxDepthMm = wall.thickness / 2 + 450;
  const wardrobeHeightMm = options?.wardrobeHeightMm ?? 2400;
  (proposal?.furniture_blocks || []).forEach((fb, idx) => {
    const corners = getFurnitureCorners(
      fb.insert_point[0],
      fb.insert_point[1],
      fb.width,
      fb.depth,
      fb.rotation_deg
    );
    const projected = corners.map((c) => worldToWallUV(c, wall, face));
    const minDepth = Math.min(...projected.map((p) => p.depth));
    const maxDepth = Math.max(...projected.map((p) => p.depth));
    // Must be on the viewed face side and close to this wall
    if (maxDepth < wall.thickness / 2 - 60 || minDepth > furnMaxDepthMm) return;

    const uMin = Math.max(0, Math.min(...projected.map((p) => p.u)));
    const uMax = Math.min(wall.lengthMm, Math.max(...projected.map((p) => p.u)));
    if (uMax - uMin < 100) return;

    const spec = getBlock3DSpec(fb.block_name, wardrobeHeightMm, netHeightMm);
    const def = getBlockDefinition(fb.block_name);
    const zBottom = fb.z_min_mm ?? 0;
    const zTop = fb.z_max_mm ?? spec.totalHeightMm;

    furniture.push({
      index: idx,
      blockName: fb.block_name,
      label: def.label,
      uStart: uMin,
      uEnd: uMax,
      zBottom,
      zTop,
      depthFromWallMm: Math.max(0, Math.round(minDepth - wall.thickness / 2)),
    });
  });

  // 4. Project MEP Points snapped/near this wall on the viewed face
  const mepPoints: ProjectedMepPoint[] = [];
  const mepSnapDistMm = wall.thickness / 2 + 240;
  (proposal?.mep_points || []).forEach((mp, idx) => {
    const { u, depth } = worldToWallUV(mp.position, wall, face);
    if (u < -80 || u > wall.lengthMm + 80) return;
    // Accept points on the viewed face side (or embedded right on the wall centerline)
    if (depth < -15 || depth > mepSnapDistMm) return;
    mepPoints.push({
      index: idx,
      point: mp,
      u: Math.max(0, Math.min(wall.lengthMm, u)),
      z: mp.elevation_mm,
      depthFromWallMm: Math.round(depth),
    });
  });

  // 5. Project related Audit Issues (active Red & Yellow) onto the wall elevation
  const openingIds = new Set(openings.map((o) => o.id));
  const mepIndices = new Set(mepPoints.map((m) => m.index));
  const furnIndices = new Set(furniture.map((f) => f.index));
  const issues: ProjectedElevationIssue[] = [];

  for (const issue of options?.issues || []) {
    if (issue.severity === 'blue' || issue.waived) continue;
    const matchesEntity = entityMatchesWallElevation(
      issue.entity,
      wallId,
      openingIds,
      mepIndices,
      furnIndices,
      ceilingZoneIndex
    );
    let u = wall.lengthMm / 2;
    let z = 1200;
    let nearByPoint = false;

    if (issue.focusPoint) {
      const uv = worldToWallUV(issue.focusPoint, wall, face);
      if (
        uv.u >= -120 &&
        uv.u <= wall.lengthMm + 120 &&
        uv.depth >= -(wall.thickness / 2 + 120) &&
        uv.depth <= wall.thickness / 2 + 450
      ) {
        u = Math.max(80, Math.min(wall.lengthMm - 80, uv.u));
        nearByPoint = true;
      }
    }

    if (!matchesEntity && !nearByPoint) continue;

    const ent = issue.entity;
    if (ent?.kind === 'mep_point') {
      const mp = mepPoints.find((m) => m.index === ent.index);
      if (mp) {
        u = mp.u;
        z = mp.z;
      }
    } else if (ent?.kind === 'opening') {
      const op = openings.find((o) => o.id === ent.id);
      if (op) {
        u = (op.uStart + op.uEnd) / 2;
        z = Math.min(slabHeightMm - 200, op.zTop);
      }
    } else if (ent?.kind === 'furniture') {
      const f = furniture.find((item) => item.index === ent.index);
      if (f) {
        u = (f.uStart + f.uEnd) / 2;
        z = Math.min(slabHeightMm - 200, f.zTop);
      }
    }

    issues.push({ issue, u, z });
  }

  return {
    wall,
    face,
    slabHeightMm,
    room,
    oppositeRoomLabel: oppositeRoom?.label ?? null,
    floorFinishZMm,
    wallFinishThicknessMm,
    ceilingZone,
    ceilingZoneIndex,
    ceilingFinishZRawMm,
    ceilingDropMm,
    openings,
    beams,
    furniture,
    mepPoints,
    issues,
  };
}
