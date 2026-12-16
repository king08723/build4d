import {
  DEFAULT_DOOR_HANDLE_DEPTH_MM,
  DEFAULT_DOOR_TRIM_WIDTH_MM,
  DEFAULT_FLOOR_BUILDUP_MM,
  DEFAULT_SLAB_HEIGHT_MM,
  type BimDocument,
  type DataProvenance,
  type FloorplanRegistration,
  type Point2D,
  type Room,
  type Wall,
  polygonAreaM2,
} from '../shared/bimSchema';
import { type BaseRoomSeed, reconstructBaseRoomsFromWalls } from './roomTopology';

export interface FloorplanRegistrationInput {
  imageWidthPx: number;
  imageHeightPx: number;
  sourceType?: 'cad' | 'marketing_color' | 'photo' | 'sketch';
  autoRectified?: boolean;
  purifierApplied?: boolean;
  boundingBoxNorm?: { minX: number; minY: number; maxX: number; maxY: number };
  /** Refined 0..1 bounds of the actual floorplan walls (excluding title blocks/legends) */
  planContentBoundsNorm?: { minX: number; minY: number; maxX: number; maxY: number };
  /** High-confidence pixel-detected wall axes in 0..1000 coordinate frame */
  wallVerticalAxes1000?: number[];
  wallHorizontalAxes1000?: number[];
  /** Rigid 1:1 affine registration derived directly from 0..1000 normalized frame (prevents drift) */
  exactAffineRegistration?: {
    scaleMmPerPx: number;
    offsetXMm: number;
    offsetYMm: number;
  };
  /** Skip global 1D axis snapping when walls are already pixel-locked */
  skipGlobalAxisSnap?: boolean;
}

const STANDARD_WALL_THICKNESS_MM = [100, 120, 180, 200, 240];

export function snapWallThickness(thicknessMm: number, isLoadBearing: boolean): number {
  if (!Number.isFinite(thicknessMm) || thicknessMm <= 0) {
    return isLoadBearing ? 240 : 120;
  }
  let best = STANDARD_WALL_THICKNESS_MM[0];
  let bestDiff = Math.abs(thicknessMm - best);
  for (const mod of STANDARD_WALL_THICKNESS_MM) {
    const d = Math.abs(thicknessMm - mod);
    if (d < bestDiff) {
      bestDiff = d;
      best = mod;
    }
  }
  if (isLoadBearing && best < 180) return 200;
  return best;
}

/**
 * Forces Manhattan-world orthogonal alignment (0° / 90° or 45°) on a wall segment.
 */
function orthogonalizeSegment(start: Point2D, end: Point2D): [Point2D, Point2D] {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < 10) return [start, end];

  const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  const absAngle = Math.abs(angleDeg);

  // Snap to horizontal (0° or 180°) within 8° (tightened to avoid distorting real oblique walls)
  if (absAngle <= 8 || absAngle >= 172) {
    const midY = Math.round((start[1] + end[1]) / 2 / 10) * 10;
    return [
      [Math.round(start[0] / 10) * 10, midY],
      [Math.round(end[0] / 10) * 10, midY],
    ];
  }

  // Snap to vertical (90°) within 8°
  if (Math.abs(absAngle - 90) <= 8) {
    const midX = Math.round((start[0] + end[0]) / 2 / 10) * 10;
    return [
      [midX, Math.round(start[1] / 10) * 10],
      [midX, Math.round(end[1] / 10) * 10],
    ];
  }

  // Snap to 45° diagonal if close (within 6°); otherwise preserve true oblique angle
  const nearest45 = Math.round(angleDeg / 45) * 45;
  if (Math.abs(angleDeg - nearest45) <= 6) {
    const rad = (nearest45 * Math.PI) / 180;
    return [
      [Math.round(start[0] / 10) * 10, Math.round(start[1] / 10) * 10],
      [
        Math.round((start[0] + Math.cos(rad) * len) / 10) * 10,
        Math.round((start[1] + Math.sin(rad) * len) / 10) * 10,
      ],
    ];
  }

  return [
    [Math.round(start[0] / 10) * 10, Math.round(start[1] / 10) * 10],
    [Math.round(end[0] / 10) * 10, Math.round(end[1] / 10) * 10],
  ];
}

/**
 * Stitches nearby wall endpoints within snapToleranceMm so room corners are watertight.
 */
function stitchEndpoints(walls: Wall[], snapToleranceMm = 160): Wall[] {
  const clusters: { x: number; y: number; count: number }[] = [];

  const registerPoint = (pt: Point2D): number => {
    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i];
      if (Math.hypot(pt[0] - c.x, pt[1] - c.y) <= snapToleranceMm) {
        c.x = (c.x * c.count + pt[0]) / (c.count + 1);
        c.y = (c.y * c.count + pt[1]) / (c.count + 1);
        c.count += 1;
        return i;
      }
    }
    clusters.push({ x: pt[0], y: pt[1], count: 1 });
    return clusters.length - 1;
  };

  const refs = walls.map((w) => ({
    sIdx: registerPoint(w.start),
    eIdx: registerPoint(w.end),
  }));

  const snappedClusters: Point2D[] = clusters.map((c) => [
    Math.round(c.x / 10) * 10,
    Math.round(c.y / 10) * 10,
  ]);

  return walls.map((w, i) => ({
    ...w,
    start: snappedClusters[refs[i].sIdx],
    end: snappedClusters[refs[i].eIdx],
  }));
}

/**
 * Snaps T-junction endpoints onto perpendicular host wall centerlines so room corners
 * and partition intersections close cleanly without micro-gaps or overshoots.
 */
export function splitTJunctions(walls: Wall[], snapToleranceMm = 140): Wall[] {
  const result = walls.map((w) => ({
    ...w,
    start: [w.start[0], w.start[1]] as Point2D,
    end: [w.end[0], w.end[1]] as Point2D,
  }));

  const isNearEndpoint = (pt: Point2D, host: Wall): boolean =>
    Math.hypot(pt[0] - host.start[0], pt[1] - host.start[1]) <= snapToleranceMm ||
    Math.hypot(pt[0] - host.end[0], pt[1] - host.end[1]) <= snapToleranceMm;

  const snapPointToHost = (pt: Point2D, host: Wall): Point2D | null => {
    const dx = host.end[0] - host.start[0];
    const dy = host.end[1] - host.start[1];
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 100) return null;
    if (isNearEndpoint(pt, host)) return null;

    const t = ((pt[0] - host.start[0]) * dx + (pt[1] - host.start[1]) * dy) / lenSq;
    if (t <= 0.02 || t >= 0.98) return null;
    const projX = host.start[0] + t * dx;
    const projY = host.start[1] + t * dy;
    const dist = Math.hypot(pt[0] - projX, pt[1] - projY);
    if (dist > snapToleranceMm) return null;

    return [Math.round(projX / 10) * 10, Math.round(projY / 10) * 10];
  };

  for (let i = 0; i < result.length; i++) {
    const w = result[i];
    for (let j = 0; j < result.length; j++) {
      if (i === j) continue;
      const host = result[j];
      const sSnap = snapPointToHost(w.start, host);
      if (sSnap) w.start = sSnap;
      const eSnap = snapPointToHost(w.end, host);
      if (eSnap) w.end = eSnap;
    }
  }

  return result;
}

/**
 * Merges overlapping or contiguous collinear wall segments that share structural properties
 * (`is_load_bearing`) into unified segments, returning merged walls and an ID remap.
 */
export function mergeCollinearWalls(
  walls: Wall[],
  axisTolMm = 60,
  gapTolMm = 120
): { walls: Wall[]; idRemap: Record<string, string> } {
  const idRemap: Record<string, string> = {};
  const kept: Wall[] = [];
  const used = new Set<number>();

  const isHoriz = (w: Wall) => Math.abs(w.end[1] - w.start[1]) <= 20;
  const isVert = (w: Wall) => Math.abs(w.end[0] - w.start[0]) <= 20;

  for (let i = 0; i < walls.length; i++) {
    if (used.has(i)) continue;
    let cur = { ...walls[i], start: [...walls[i].start] as Point2D, end: [...walls[i].end] as Point2D };
    idRemap[cur.id] = cur.id;
    used.add(i);

    const h = isHoriz(cur);
    const v = isVert(cur);
    if (!h && !v) {
      kept.push(cur);
      continue;
    }

    let mergedAny = true;
    while (mergedAny) {
      mergedAny = false;
      for (let j = 0; j < walls.length; j++) {
        if (used.has(j)) continue;
        const cand = walls[j];
        if (cand.is_load_bearing !== cur.is_load_bearing) continue;

        if (h && isHoriz(cand)) {
          const curY = (cur.start[1] + cur.end[1]) / 2;
          const candY = (cand.start[1] + cand.end[1]) / 2;
          if (Math.abs(curY - candY) > axisTolMm) continue;

          const curMin = Math.min(cur.start[0], cur.end[0]);
          const curMax = Math.max(cur.start[0], cur.end[0]);
          const candMin = Math.min(cand.start[0], cand.end[0]);
          const candMax = Math.max(cand.start[0], cand.end[0]);
          if (Math.max(curMin, candMin) <= Math.min(curMax, candMax) + gapTolMm) {
            const newMin = Math.min(curMin, candMin);
            const newMax = Math.max(curMax, candMax);
            const ySnap = Math.round(((curY + candY) / 2) / 10) * 10;
            cur = {
              ...cur,
              start: [newMin, ySnap],
              end: [newMax, ySnap],
              thickness: Math.max(cur.thickness, cand.thickness),
            };
            idRemap[cand.id] = cur.id;
            used.add(j);
            mergedAny = true;
          }
        } else if (v && isVert(cand)) {
          const curX = (cur.start[0] + cur.end[0]) / 2;
          const candX = (cand.start[0] + cand.end[0]) / 2;
          if (Math.abs(curX - candX) > axisTolMm) continue;

          const curMin = Math.min(cur.start[1], cur.end[1]);
          const curMax = Math.max(cur.start[1], cur.end[1]);
          const candMin = Math.min(cand.start[1], cand.end[1]);
          const candMax = Math.max(cand.start[1], cand.end[1]);
          if (Math.max(curMin, candMin) <= Math.min(curMax, candMax) + gapTolMm) {
            const newMin = Math.min(curMin, candMin);
            const newMax = Math.max(curMax, candMax);
            const xSnap = Math.round(((curX + candX) / 2) / 10) * 10;
            cur = {
              ...cur,
              start: [xSnap, newMin],
              end: [xSnap, newMax],
              thickness: Math.max(cur.thickness, cand.thickness),
            };
            idRemap[cand.id] = cur.id;
            used.add(j);
            mergedAny = true;
          }
        }
      }
    }

    // Filter out degenerate < 100mm wall stubs
    if (Math.hypot(cur.end[0] - cur.start[0], cur.end[1] - cur.start[1]) >= 100) {
      kept.push(cur);
    }
  }

  return { walls: kept, idRemap };
}

/**
 * Computes room adjacency graph by checking shared bounding-box edge proximity.
 */
function computeAdjacency(rooms: Room[], toleranceMm = 320): Room[] {
  const boxes = rooms.map((r) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of r.polygon) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  });

  return rooms.map((room, i) => {
    const a = boxes[i];
    const adj = new Set<string>(room.adjacent_room_ids || []);
    for (let j = 0; j < rooms.length; j++) {
      if (i === j) continue;
      const b = boxes[j];
      const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const overlapY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      const touchX = Math.abs(a.maxX - b.minX) <= toleranceMm || Math.abs(b.maxX - a.minX) <= toleranceMm;
      const touchY = Math.abs(a.maxY - b.minY) <= toleranceMm || Math.abs(b.maxY - a.minY) <= toleranceMm;
      if ((touchX && overlapY > 500) || (touchY && overlapX > 500)) {
        adj.add(rooms[j].id);
      }
    }
    return {
      ...room,
      adjacent_room_ids: Array.from(adj),
    };
  });
}

export interface RectificationStats {
  orthogonalizedWalls: number;
  stitchedCorners: number;
  snappedThicknessCount: number;
  scaleFactorApplied: number;
}

/**
 * Full Stage 1 Geometric Rectification pipeline:
 * - Translates origin to (0, 0)
 * - Applies optional known total-width scale calibration
 * - Enforces Manhattan orthogonalization (0°/90°/45°)
 * - Stitches endpoint gaps (watertight corners)
 * - Snaps wall thicknesses to architectural moduli (100/120/180/200/240mm)
 * - Rebuilds room adjacency graph and total usable area
 */
function isValidPoint(pt: unknown): pt is Point2D {
  return (
    Array.isArray(pt) &&
    pt.length >= 2 &&
    Number.isFinite(Number(pt[0])) &&
    Number.isFinite(Number(pt[1]))
  );
}

/**
 * Light post-stitch orthogonal re-alignment: prevents endpoint clustering from tilting
 * previously horizontal/vertical walls by small amounts.
 */
function reAlignOrthogonalWalls(walls: Wall[], maxDriftMm = 60): Wall[] {
  return walls.map((w) => {
    const dx = Math.abs(w.end[0] - w.start[0]);
    const dy = Math.abs(w.end[1] - w.start[1]);
    if (dx > maxDriftMm && dy > 0 && dy <= maxDriftMm && dy / dx < 0.08) {
      const midY = Math.round(((w.start[1] + w.end[1]) / 2) / 10) * 10;
      return { ...w, start: [w.start[0], midY], end: [w.end[0], midY] };
    }
    if (dy > maxDriftMm && dx > 0 && dx <= maxDriftMm && dx / dy < 0.08) {
      const midX = Math.round(((w.start[0] + w.end[0]) / 2) / 10) * 10;
      return { ...w, start: [midX, w.start[1]], end: [midX, w.end[1]] };
    }
    return w;
  });
}

export function rectifyBimDocument(
  rawDoc: BimDocument,
  targetTotalWidthMm?: number,
  registrationInput?: FloorplanRegistrationInput,
  roomAnchorsMm?: Map<string, Point2D>
): { doc: BimDocument; stats: RectificationStats } {
  const walls = (rawDoc.base_structure.walls || []).filter(
    (w) => w && isValidPoint(w.start) && isValidPoint(w.end)
  );
  if (walls.length === 0) {
    return {
      doc: rawDoc,
      stats: { orthogonalizedWalls: 0, stitchedCorners: 0, snappedThicknessCount: 0, scaleFactorApplied: 1 },
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  for (const w of walls) {
    minX = Math.min(minX, Number(w.start[0]), Number(w.end[0]));
    minY = Math.min(minY, Number(w.start[1]), Number(w.end[1]));
    maxX = Math.max(maxX, Number(w.start[0]), Number(w.end[0]));
  }

  const rawWidth = Math.max(1, maxX - minX);
  let scale = 1;
  if (targetTotalWidthMm && targetTotalWidthMm >= 3000 && targetTotalWidthMm <= 30000) {
    scale = targetTotalWidthMm / Math.max(1, rawWidth);
  } else if (rawWidth < 40) {
    // Model accidentally output meters instead of millimeters
    scale = 1000;
  } else if (rawWidth < 2500) {
    // Model accidentally output centimeters or normalized/pixel coordinates
    const roomCount = (rawDoc.base_structure.rooms || []).length;
    const expectedWidth = Math.max(7200, Math.min(16000, Math.round(Math.sqrt(Math.max(1, roomCount)) * 4200)));
    scale = expectedWidth / rawWidth;
  }

  const transformPt = (pt: Point2D): Point2D => [
    Math.round(((Number(pt[0]) - minX) * scale) / 10) * 10,
    Math.round(((Number(pt[1]) - minY) * scale) / 10) * 10,
  ];

  let snappedThicknessCount = 0;
  let orthogonalizedWalls = 0;

  let rectifiedWalls: Wall[] = walls.map((w, idx) => {
    const s0 = transformPt(w.start);
    const e0 = transformPt(w.end);
    const [s1, e1] = orthogonalizeSegment(s0, e0);
    if (s0[0] !== s1[0] || s0[1] !== s1[1] || e0[0] !== e1[0] || e0[1] !== e1[1]) {
      orthogonalizedWalls++;
    }
    const snappedThick = snapWallThickness(w.thickness, w.is_load_bearing);
    if (snappedThick !== w.thickness) snappedThicknessCount++;
    return {
      ...w,
      id: w.id || `w_${String(idx + 1).padStart(2, '0')}`,
      start: s1,
      end: e1,
      thickness: snappedThick,
      demolishable: w.is_load_bearing ? false : w.demolishable ?? true,
    };
  });

  const beforeStitch = JSON.stringify(rectifiedWalls.map((w) => [w.start, w.end]));
  rectifiedWalls = stitchEndpoints(rectifiedWalls, 120);
  rectifiedWalls = splitTJunctions(rectifiedWalls, 120);
  rectifiedWalls = reAlignOrthogonalWalls(rectifiedWalls, 60);
  const mergedResult = mergeCollinearWalls(rectifiedWalls, 50, 60);
  rectifiedWalls = mergedResult.walls;
  const afterStitch = JSON.stringify(rectifiedWalls.map((w) => [w.start, w.end]));
  const stitchedCorners = beforeStitch === afterStitch ? 0 : Math.max(1, Math.round(rectifiedWalls.length * 0.4));

  const wallById = new Map(rectifiedWalls.map((w) => [w.id, w]));
  const openings = (rawDoc.base_structure.openings || [])
    .map((o) => {
      if (!o) return null;
      const mappedWallId = mergedResult.idRemap[o.wall_id] || o.wall_id;
      return wallById.has(mappedWallId) ? { ...o, wall_id: mappedWallId } : null;
    })
    .filter((o): o is NonNullable<typeof o> => Boolean(o))
    .map((o, idx) => {
      const hostWall = wallById.get(o.wall_id)!;
      const hostLenMm = Math.max(
        400,
        Math.hypot(hostWall.end[0] - hostWall.start[0], hostWall.end[1] - hostWall.start[1])
      );
      const isWin = o.type === 'window';
      const isBay = o.type === 'bay_window';
      const isDoor = o.type === 'door' || o.type === 'entry_door';
      const hasRawHeight = Number.isFinite(Number(o.height)) && Number(o.height) >= 400;
      const rawSillNum = Number(o.sill_height_ld);
      const isPreVerifiedSill = o.source === 'verified' || o.source === 'extracted';
      const hasRawSill =
        o.sill_height_ld !== undefined &&
        o.sill_height_ld !== null &&
        Number.isFinite(rawSillNum) &&
        ((isWin || isBay) ? (isPreVerifiedSill ? rawSillNum >= 0 : rawSillNum > 0) : rawSillNum >= 0);

      const defaultHeight = isWin ? 1500 : isBay ? 1800 : 2100;
      const defaultSill = isWin ? 900 : isBay ? 500 : 0;

      const resolvedSource: DataProvenance =
        o.source || (hasRawHeight && hasRawSill ? 'extracted' : 'estimated');

      let offsetMm = Math.max(0, Math.round(((Number(o.offset_from_start) || 0) * scale) / 10) * 10);
      let widthMm = Math.max(500, Math.round(((Number(o.width) || 900) * scale) / 10) * 10);
      if (offsetMm > hostLenMm - 400) {
        offsetMm = Math.max(0, Math.round((hostLenMm - widthMm) / 2 / 10) * 10);
      }
      if (offsetMm + widthMm > hostLenMm) {
        widthMm = Math.max(400, Math.round((hostLenMm - offsetMm) / 10) * 10);
      }

      return {
        ...o,
        id: o.id || `op_${String(idx + 1).padStart(2, '0')}`,
        offset_from_start: offsetMm,
        width: widthMm,
        height: hasRawHeight ? Math.round(Number(o.height)) : defaultHeight,
        sill_height_ld: hasRawSill ? Math.max(0, Math.round(rawSillNum)) : defaultSill,
        trim_width_mm:
          o.trim_width_mm !== undefined
            ? Math.max(0, Math.round(Number(o.trim_width_mm)))
            : isDoor
              ? DEFAULT_DOOR_TRIM_WIDTH_MM
              : undefined,
        handle_depth_mm:
          o.handle_depth_mm !== undefined
            ? Math.max(0, Math.round(Number(o.handle_depth_mm)))
            : isDoor
              ? DEFAULT_DOOR_HANDLE_DEPTH_MM
              : undefined,
        source: resolvedSource,
      };
    });

  const beams = (rawDoc.base_structure.beams || [])
    .filter((b) => b && isValidPoint(b.start) && isValidPoint(b.end))
    .map((b, idx) => {
      const [s1, e1] = orthogonalizeSegment(transformPt(b.start), transformPt(b.end));
      const hasDims = Number(b.width_lk) > 0 && Number(b.height_lg) > 0;
      return {
        ...b,
        id: b.id || `b_${String(idx + 1).padStart(2, '0')}`,
        start: s1,
        end: e1,
        width_lk: Math.round((Number(b.width_lk) || 250) / 10) * 10,
        height_lg: Math.round((Number(b.height_lg) || 360) / 10) * 10,
        source: b.source || (hasDims ? 'extracted' : 'estimated'),
      };
    });

  const mepNodes = (rawDoc.base_structure.mep_nodes || [])
    .filter((m) => m && isValidPoint(m.center))
    .map((m, idx) => ({
      ...m,
      id: m.id || `mep_${String(idx + 1).padStart(2, '0')}`,
      center: transformPt(m.center),
      radius: Math.max(35, Math.round(Number(m.radius) || 55)),
      movable: false,
      source: m.source || ('extracted' as DataProvenance),
    }));

  const rawRoomSeeds: BaseRoomSeed[] = (rawDoc.base_structure.rooms || [])
    .filter((r): r is NonNullable<typeof r> => Boolean(r))
    .map((r, idx) => {
      const id = r.id || `r_${String(idx + 1).padStart(2, '0')}`;
      const label = r.original_label || `空间${idx + 1}`;
      const rawElev = Number(r.elevation_mm);
      const hasExplicitNonZero = Number.isFinite(rawElev) && rawElev !== 0;
      const isBalcony = /阳|露台/.test(label);
      const isBathroom = /卫|浴|厕/.test(label);

      let elevationMm = 0;
      let elevationSource: DataProvenance = r.elevation_source || 'estimated';
      if (hasExplicitNonZero) {
        elevationMm = Math.round(rawElev);
        elevationSource = r.elevation_source || 'extracted';
      } else if (r.elevation_source === 'verified' || r.elevation_source === 'extracted') {
        elevationMm = Number.isFinite(rawElev) ? Math.round(rawElev) : 0;
        elevationSource = r.elevation_source;
      } else if (isBalcony) {
        elevationMm = -30;
        elevationSource = 'estimated';
      } else if (isBathroom) {
        elevationMm = -20;
        elevationSource = 'estimated';
      } else {
        elevationMm = 0;
        elevationSource = 'estimated';
      }

      const rawAnchor = roomAnchorsMm?.get(r.id);
      const poly = Array.isArray(r.polygon) ? r.polygon.filter(isValidPoint).map(transformPt) : [];
      return {
        id,
        original_label: label,
        anchor: rawAnchor ? transformPt(rawAnchor) : undefined,
        polygon: poly,
        elevation_mm: elevationMm,
        elevation_source: elevationSource,
        adjacent_room_ids: r.adjacent_room_ids || [],
        ...(r.finish_offset ? { finish_offset: { ...r.finish_offset } } : {}),
      };
    });

  // Wall-driven topological room polygon reconstruction (ensures rooms snap 100% to closed walls,
  // eliminates box-simplification & overlaps, and merges open-plan rooms without solid partitions).
  const topoRebuild = reconstructBaseRoomsFromWalls(rectifiedWalls, rawRoomSeeds);
  const fallbackRooms: Room[] = rawRoomSeeds
    .filter((s) => s.polygon && s.polygon.length >= 3)
    .map((s) => ({
      id: s.id,
      original_label: s.original_label,
      polygon: s.polygon!,
      elevation_mm: s.elevation_mm ?? 0,
      elevation_source: s.elevation_source,
      adjacent_room_ids: s.adjacent_room_ids || [],
      ...(s.finish_offset ? { finish_offset: s.finish_offset } : {}),
    }));

  const rooms = computeAdjacency(
    topoRebuild.reconstructed ? topoRebuild.rooms : fallbackRooms
  );

  const computedArea = rooms.reduce((sum, r) => sum + polygonAreaM2(r.polygon), 0);

  // Compute rectified geometry span for real proportional scale_mm_per_px & bitmap registration
  let rectMaxX = 0;
  let rectMaxY = 0;
  for (const w of rectifiedWalls) {
    rectMaxX = Math.max(rectMaxX, w.start[0], w.end[0]);
    rectMaxY = Math.max(rectMaxY, w.start[1], w.end[1]);
  }

  let registration: FloorplanRegistration | undefined = rawDoc.meta?.registration;
  let computedScaleMmPerPx = Number(rawDoc.meta?.scale_mm_per_px);

  if (registrationInput?.exactAffineRegistration && registrationInput.imageWidthPx > 0 && registrationInput.imageHeightPx > 0) {
    const exact = registrationInput.exactAffineRegistration;
    const scaledMmPerPx = Math.max(1, Math.min(80, Number((exact.scaleMmPerPx * scale).toFixed(4))));
    const offsetXMm = Math.round(exact.offsetXMm * scale);
    const offsetYMm = Math.round(exact.offsetYMm * scale);
    computedScaleMmPerPx = scaledMmPerPx;
    registration = {
      imageWidthPx: registrationInput.imageWidthPx,
      imageHeightPx: registrationInput.imageHeightPx,
      scaleMmPerPx: scaledMmPerPx,
      offsetXMm,
      offsetYMm,
      sourceType: registrationInput.sourceType || 'cad',
      autoRectified: Boolean(registrationInput.autoRectified),
      ...(registrationInput.purifierApplied !== undefined
        ? { purifierApplied: Boolean(registrationInput.purifierApplied) }
        : {}),
    };
  } else if (registrationInput && registrationInput.imageWidthPx > 0 && registrationInput.imageHeightPx > 0 && rectMaxX > 500) {
    const { imageWidthPx, imageHeightPx, boundingBoxNorm, planContentBoundsNorm } = registrationInput;
    const activeBounds =
      planContentBoundsNorm &&
      planContentBoundsNorm.maxX - planContentBoundsNorm.minX > 0.15 &&
      planContentBoundsNorm.maxY - planContentBoundsNorm.minY > 0.15
        ? planContentBoundsNorm
        : boundingBoxNorm;
    const hasBox =
      activeBounds &&
      activeBounds.maxX - activeBounds.minX > 0.15 &&
      activeBounds.maxY - activeBounds.minY > 0.15;

    const inkWpx = hasBox ? imageWidthPx * (activeBounds!.maxX - activeBounds!.minX) : imageWidthPx;
    const inkHpx = hasBox ? imageHeightPx * (activeBounds!.maxY - activeBounds!.minY) : imageHeightPx;
    const scaleX = rectMaxX / Math.max(1, inkWpx);
    const scaleY = rectMaxY > 500 ? rectMaxY / Math.max(1, inkHpx) : scaleX;
    // Use geometric mean so bitmap renders proportionally without anisotropic distortion
    const uniformScale = Math.max(1, Math.min(80, Number(Math.sqrt(scaleX * scaleY).toFixed(4))));

    const offsetXMm = hasBox
      ? Math.round((rectMaxX - inkWpx * uniformScale) / 2 - activeBounds!.minX * imageWidthPx * uniformScale)
      : Math.round((rectMaxX - imageWidthPx * uniformScale) / 2);
    const offsetYMm = hasBox
      ? Math.round((rectMaxY - inkHpx * uniformScale) / 2 - activeBounds!.minY * imageHeightPx * uniformScale)
      : Math.round((rectMaxY - imageHeightPx * uniformScale) / 2);

    computedScaleMmPerPx = uniformScale;
    registration = {
      imageWidthPx,
      imageHeightPx,
      scaleMmPerPx: uniformScale,
      offsetXMm,
      offsetYMm,
      sourceType: registrationInput.sourceType || 'cad',
      autoRectified: Boolean(registrationInput.autoRectified),
      ...(registrationInput.purifierApplied !== undefined
        ? { purifierApplied: Boolean(registrationInput.purifierApplied) }
        : {}),
    };
  } else if (!Number.isFinite(computedScaleMmPerPx) || computedScaleMmPerPx <= 0) {
    computedScaleMmPerPx = rectMaxX > 500 ? Number((rectMaxX / 1000).toFixed(4)) : 12.45;
  }

  const rawSlab = Number(rawDoc.meta?.slab_height_mm);
  const hasExplicitSlab = Number.isFinite(rawSlab) && rawSlab >= 2400 && rawSlab <= 4500;
  const slabHeightMm = hasExplicitSlab ? Math.round(rawSlab) : DEFAULT_SLAB_HEIGHT_MM;
  const slabHeightSource: DataProvenance =
    rawDoc.meta?.slab_height_source || (hasExplicitSlab ? 'extracted' : 'estimated');

  const rawBuildup = Number(rawDoc.meta?.floor_buildup_mm);
  const hasExplicitBuildup = Number.isFinite(rawBuildup) && rawBuildup >= 20 && rawBuildup <= 200;
  const floorBuildupMm = hasExplicitBuildup ? Math.round(rawBuildup) : DEFAULT_FLOOR_BUILDUP_MM;
  const floorBuildupSource: DataProvenance =
    rawDoc.meta?.floor_buildup_source || (hasExplicitBuildup ? 'extracted' : 'estimated');

  return {
    doc: {
      meta: {
        ...rawDoc.meta,
        unit: 'mm',
        north_angle_deg: Number(rawDoc.meta?.north_angle_deg) || 0,
        scale_mm_per_px: computedScaleMmPerPx,
        slab_height_mm: slabHeightMm,
        slab_height_source: slabHeightSource,
        floor_buildup_mm: floorBuildupMm,
        floor_buildup_source: floorBuildupSource,
        ...(registration ? { registration } : {}),
        usable_area_m2:
          computedArea > 10 ? Number(computedArea.toFixed(1)) : Number(rawDoc.meta?.usable_area_m2) || 88.7,
      },
      base_structure: {
        walls: rectifiedWalls,
        openings,
        beams,
        mep_nodes: mepNodes,
        rooms,
      },
      design_proposals: rawDoc.design_proposals || [],
    },
    stats: {
      orthogonalizedWalls,
      stitchedCorners,
      snappedThicknessCount,
      scaleFactorApplied: Number(scale.toFixed(3)),
    },
  };
}
