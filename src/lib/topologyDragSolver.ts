import {
  type BaseStructure,
  type Opening,
  type Point2D,
  type Wall,
  wallLengthMm,
} from '../shared/bimSchema';
import { projectPointAlongWall } from './baseEditorHelpers';

export const AUTO_WELD_TOL_MM = 35;

export interface ConnectedWallRef {
  wallId: string;
  which: 'start' | 'end';
  origPoint: Point2D;
}

export interface ConnectedRoomVertexRef {
  roomId: string;
  vertexIndex: number;
  origPoint: Point2D;
}

export interface OpeningWorldAnchor {
  openingId: string;
  wallId: string;
  origWorldCenter: Point2D;
  width: number;
}

export interface WallDragTopologySnapshot {
  kind: 'wall_end' | 'wall_body';
  targetWallId: string;
  which?: 'start' | 'end';
  origStart: Point2D;
  origEnd: Point2D;
  /** Endpoints of OTHER walls welded to the moving endpoint(s) */
  startConnectedWalls: ConnectedWallRef[];
  endConnectedWalls: ConnectedWallRef[];
  /** Room polygon vertices welded to the moving endpoint(s) */
  startConnectedRooms: ConnectedRoomVertexRef[];
  endConnectedRooms: ConnectedRoomVertexRef[];
  /** World-space anchors for openings on all affected walls so they never drift */
  openingAnchors: OpeningWorldAnchor[];
}

export interface TopologyDragResult {
  base: BaseStructure;
  weldedPoints: Point2D[];
  blockedByOpening: boolean;
}

function ptDist(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function computeOpeningWorldCenter(wall: Pick<Wall, 'start' | 'end'>, op: Opening): Point2D {
  const len = wallLengthMm(wall.start, wall.end) || 1;
  const ux = (wall.end[0] - wall.start[0]) / len;
  const uy = (wall.end[1] - wall.start[1]) / len;
  const midOff = op.offset_from_start + op.width / 2;
  return [wall.start[0] + ux * midOff, wall.start[1] + uy * midOff];
}

/**
 * Capture a topology snapshot at the start of a wall endpoint or wall body drag.
 * Finds all neighboring wall endpoints and room vertices within AUTO_WELD_TOL_MM (35mm)
 * and records world-space centers of all openings on affected walls.
 */
export function captureWallDragTopology(
  base: BaseStructure,
  wallId: string,
  kind: 'wall_end' | 'wall_body',
  which?: 'start' | 'end'
): WallDragTopologySnapshot | null {
  const target = base.walls.find((w) => w.id === wallId);
  if (!target) return null;

  const startConnectedWalls: ConnectedWallRef[] = [];
  const endConnectedWalls: ConnectedWallRef[] = [];
  const startConnectedRooms: ConnectedRoomVertexRef[] = [];
  const endConnectedRooms: ConnectedRoomVertexRef[] = [];

  const trackStart = kind === 'wall_body' || which === 'start';
  const trackEnd = kind === 'wall_body' || which === 'end';

  for (const w of base.walls) {
    if (w.id === wallId) continue;
    if (trackStart) {
      if (ptDist(w.start, target.start) <= AUTO_WELD_TOL_MM) {
        startConnectedWalls.push({ wallId: w.id, which: 'start', origPoint: [...w.start] });
      } else if (ptDist(w.end, target.start) <= AUTO_WELD_TOL_MM) {
        startConnectedWalls.push({ wallId: w.id, which: 'end', origPoint: [...w.end] });
      }
    }
    if (trackEnd) {
      if (ptDist(w.start, target.end) <= AUTO_WELD_TOL_MM) {
        endConnectedWalls.push({ wallId: w.id, which: 'start', origPoint: [...w.start] });
      } else if (ptDist(w.end, target.end) <= AUTO_WELD_TOL_MM) {
        endConnectedWalls.push({ wallId: w.id, which: 'end', origPoint: [...w.end] });
      }
    }
  }

  for (const room of base.rooms) {
    room.polygon.forEach((pt, vertexIndex) => {
      if (trackStart && ptDist(pt, target.start) <= AUTO_WELD_TOL_MM) {
        startConnectedRooms.push({ roomId: room.id, vertexIndex, origPoint: [...pt] });
      } else if (trackEnd && ptDist(pt, target.end) <= AUTO_WELD_TOL_MM) {
        endConnectedRooms.push({ roomId: room.id, vertexIndex, origPoint: [...pt] });
      }
    });
  }

  const affectedWallIds = new Set<string>([wallId]);
  for (const c of startConnectedWalls) affectedWallIds.add(c.wallId);
  for (const c of endConnectedWalls) affectedWallIds.add(c.wallId);

  const wallMap = new Map(base.walls.map((w) => [w.id, w]));
  const openingAnchors: OpeningWorldAnchor[] = [];
  for (const op of base.openings) {
    if (!affectedWallIds.has(op.wall_id)) continue;
    const host = wallMap.get(op.wall_id);
    if (!host) continue;
    openingAnchors.push({
      openingId: op.id,
      wallId: op.wall_id,
      origWorldCenter: computeOpeningWorldCenter(host, op),
      width: op.width,
    });
  }

  return {
    kind,
    targetWallId: wallId,
    which,
    origStart: [...target.start],
    origEnd: [...target.end],
    startConnectedWalls,
    endConnectedWalls,
    startConnectedRooms,
    endConnectedRooms,
    openingAnchors,
  };
}

/**
 * Apply rubber-band auto-welded wall drag to BaseStructure.
 * - When `detachCorners` is true (holding Alt), only the target wall moves.
 * - Openings on stretched/shifted walls stay anchored to their world position (or follow target wall translation)
 *   and block over-shortening below opening.width + 60mm.
 */
export function applyAutoWeldedWallDrag(
  base: BaseStructure,
  snap: WallDragTopologySnapshot,
  nextStart: Point2D,
  nextEnd: Point2D,
  detachCorners = false
): TopologyDragResult {
  const startDx = nextStart[0] - snap.origStart[0];
  const startDy = nextStart[1] - snap.origStart[1];
  const endDx = nextEnd[0] - snap.origEnd[0];
  const endDy = nextEnd[1] - snap.origEnd[1];

  // Build candidate next walls
  const nextWallMap = new Map<string, Wall>();
  for (const w of base.walls) {
    nextWallMap.set(w.id, w);
  }

  const targetWall = nextWallMap.get(snap.targetWallId);
  if (!targetWall) {
    return { base, weldedPoints: [], blockedByOpening: false };
  }
  nextWallMap.set(snap.targetWallId, { ...targetWall, start: nextStart, end: nextEnd });

  const weldedPoints: Point2D[] = [];
  if (!detachCorners) {
    if (snap.startConnectedWalls.length > 0 && (startDx !== 0 || startDy !== 0)) {
      weldedPoints.push(nextStart);
    }
    if (snap.endConnectedWalls.length > 0 && (endDx !== 0 || endDy !== 0)) {
      weldedPoints.push(nextEnd);
    }

    for (const c of snap.startConnectedWalls) {
      const cw = nextWallMap.get(c.wallId);
      if (!cw) continue;
      const movedPt: Point2D = [
        Math.round(c.origPoint[0] + startDx),
        Math.round(c.origPoint[1] + startDy),
      ];
      nextWallMap.set(c.wallId, { ...cw, [c.which]: movedPt });
    }
    for (const c of snap.endConnectedWalls) {
      const cw = nextWallMap.get(c.wallId);
      if (!cw) continue;
      const movedPt: Point2D = [
        Math.round(c.origPoint[0] + endDx),
        Math.round(c.origPoint[1] + endDy),
      ];
      nextWallMap.set(c.wallId, { ...cw, [c.which]: movedPt });
    }
  }

  // Validate minimum wall length for all affected walls hosting openings
  const anchorMap = new Map(snap.openingAnchors.map((a) => [a.openingId, a]));
  for (const anchor of snap.openingAnchors) {
    const host = nextWallMap.get(anchor.wallId);
    if (!host) continue;
    const nextLen = wallLengthMm(host.start, host.end);
    if (nextLen < anchor.width + 60) {
      return { base, weldedPoints, blockedByOpening: true };
    }
  }

  // Re-anchor openings so they stay locked in world space when wall.start moves
  const nextOpenings = base.openings.map((op) => {
    const anchor = anchorMap.get(op.id);
    if (!anchor) return op;
    const host = nextWallMap.get(op.wall_id);
    if (!host) return op;
    // For wall_body translation of the target wall itself, keep opening's offset_from_start intact
    if (snap.kind === 'wall_body' && op.wall_id === snap.targetWallId) {
      return op;
    }
    const nextLen = wallLengthMm(host.start, host.end);
    const projCenter = projectPointAlongWall(host, anchor.origWorldCenter);
    const maxOff = Math.max(0, Math.round(nextLen - op.width));
    const nextOff = Math.max(0, Math.min(maxOff, Math.round(projCenter - op.width / 2)));
    if (nextOff === op.offset_from_start) return op;
    return { ...op, offset_from_start: nextOff };
  });

  // Update welded room polygon vertices
  let nextRooms = base.rooms;
  if (!detachCorners && (snap.startConnectedRooms.length > 0 || snap.endConnectedRooms.length > 0)) {
    const roomEdits = new Map<string, Map<number, Point2D>>();
    for (const r of snap.startConnectedRooms) {
      let m = roomEdits.get(r.roomId);
      if (!m) {
        m = new Map();
        roomEdits.set(r.roomId, m);
      }
      m.set(r.vertexIndex, [
        Math.round(r.origPoint[0] + startDx),
        Math.round(r.origPoint[1] + startDy),
      ]);
    }
    for (const r of snap.endConnectedRooms) {
      let m = roomEdits.get(r.roomId);
      if (!m) {
        m = new Map();
        roomEdits.set(r.roomId, m);
      }
      m.set(r.vertexIndex, [
        Math.round(r.origPoint[0] + endDx),
        Math.round(r.origPoint[1] + endDy),
      ]);
    }
    nextRooms = base.rooms.map((room) => {
      const edits = roomEdits.get(room.id);
      if (!edits) return room;
      return {
        ...room,
        polygon: room.polygon.map((pt, idx) => edits.get(idx) ?? pt),
      };
    });
  }

  return {
    base: {
      ...base,
      walls: base.walls.map((w) => nextWallMap.get(w.id) || w),
      openings: nextOpenings,
      rooms: nextRooms,
    },
    weldedPoints,
    blockedByOpening: false,
  };
}
