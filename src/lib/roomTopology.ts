import {
  type BaseStructure,
  type DesignProposal,
  type FurnitureBlock,
  type Point2D,
  type PostRenovationRoom,
  type RoomFunctionKind,
  polygonAreaM2,
  polygonCentroid,
} from '../shared/bimSchema';
import {
  type ActiveWallSegment,
  getActiveWallSegments,
} from './wallGeometry';

export type { ActiveWallSegment };

export function collectActiveSolidWalls(
  base: BaseStructure,
  proposal: DesignProposal | null
): ActiveWallSegment[] {
  return getActiveWallSegments(base, proposal, { includeNewWalls: true });
}

export function pointInPolygon2D(pt: Point2D, poly: Point2D[]): boolean {
  if (poly.length < 3) return false;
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

export function classifyRoomFunction(label: string, furnitureInRoom: FurnitureBlock[] = []): RoomFunctionKind {
  const txt = label.trim();
  const hasKitchenWord = txt.includes('厨') || txt.includes('灶');
  const hasLivingWord = txt.includes('客') || txt.includes('厅');
  const hasDiningWord = txt.includes('餐');
  if (txt.includes('LDK') || (hasLivingWord && hasKitchenWord)) return 'ldk';
  if (txt.includes('卫') || txt.includes('浴') || txt.includes('厕') || txt.includes('洗')) return 'bathroom';
  if (hasKitchenWord) return 'kitchen';
  if (txt.includes('阳') || txt.includes('露台') || txt.includes('家政')) return 'balcony';
  if (txt.includes('玄') || txt.includes('门厅') || txt.includes('入户')) return 'entry';
  if (txt.includes('过道') || txt.includes('走道') || txt.includes('走廊')) return 'corridor';
  if (txt.includes('书') || txt.includes('办公')) return 'study';
  if (txt.includes('衣帽') || txt.includes('储')) return 'storage';
  if (txt.includes('卧') || txt.includes('儿童') || txt.includes('长辈') || txt.includes('次卧') || txt.includes('主卧')) {
    return 'bedroom';
  }
  if (hasDiningWord && !hasLivingWord) return 'dining';
  if (hasLivingWord) return 'living';

  // Fallback inference from placed furniture blocks
  const names = furnitureInRoom.map((f) => f.block_name.toUpperCase());
  if (names.some((n) => n.includes('TOILET') || n.includes('SHOWER') || n.includes('VANITY'))) return 'bathroom';
  if (names.some((n) => n.includes('KITCHEN') || n.includes('FRIDGE'))) return 'kitchen';
  if (names.some((n) => n.includes('BED'))) return 'bedroom';
  if (names.some((n) => n.includes('SOFA') || n.includes('TV'))) return 'living';
  if (names.some((n) => n.includes('DINING'))) return 'dining';
  if (names.some((n) => n.includes('DESK'))) return 'study';
  return 'living';
}

export function isWetRoomFunction(kind: RoomFunctionKind): boolean {
  return kind === 'bathroom' || kind === 'kitchen' || kind === 'balcony';
}

function clusterSortedCoords(raw: number[], tolMm = 90): number[] {
  if (raw.length === 0) return [];
  const sorted = [...raw].sort((a, b) => a - b);
  const clusters: number[][] = [[sorted[0]]];
  for (let i = 1; i < sorted.length; i++) {
    const cur = clusters[clusters.length - 1];
    if (sorted[i] - cur[cur.length - 1] <= tolMm) {
      cur.push(sorted[i]);
    } else {
      clusters.push([sorted[i]]);
    }
  }
  return clusters.map((c) => Math.round(c.reduce((s, v) => s + v, 0) / c.length));
}

function segmentBlocksVerticalEdge(
  x: number,
  y1: number,
  y2: number,
  walls: ActiveWallSegment[],
  tolMm = 110
): boolean {
  const midY = (y1 + y2) / 2;
  const edgeLen = Math.abs(y2 - y1);
  if (edgeLen < 10) return false;
  for (const w of walls) {
    const isVert = Math.abs(w.start[0] - w.end[0]) <= 120;
    if (!isVert) continue;
    const wx = (w.start[0] + w.end[0]) / 2;
    if (Math.abs(wx - x) > Math.max(tolMm, w.thickness / 2 + 40)) continue;
    const wMinY = Math.min(w.start[1], w.end[1]) - 60;
    const wMaxY = Math.max(w.start[1], w.end[1]) + 60;
    if (midY >= wMinY && midY <= wMaxY) {
      const overlap = Math.min(Math.max(y1, y2), wMaxY) - Math.max(Math.min(y1, y2), wMinY);
      if (overlap >= edgeLen * 0.55) return true;
    }
  }
  return false;
}

function segmentBlocksHorizontalEdge(
  y: number,
  x1: number,
  x2: number,
  walls: ActiveWallSegment[],
  tolMm = 110
): boolean {
  const midX = (x1 + x2) / 2;
  const edgeLen = Math.abs(x2 - x1);
  if (edgeLen < 10) return false;
  for (const w of walls) {
    const isHoriz = Math.abs(w.start[1] - w.end[1]) <= 120;
    if (!isHoriz) continue;
    const wy = (w.start[1] + w.end[1]) / 2;
    if (Math.abs(wy - y) > Math.max(tolMm, w.thickness / 2 + 40)) continue;
    const wMinX = Math.min(w.start[0], w.end[0]) - 60;
    const wMaxX = Math.max(w.start[0], w.end[0]) + 60;
    if (midX >= wMinX && midX <= wMaxX) {
      const overlap = Math.min(Math.max(x1, x2), wMaxX) - Math.max(Math.min(x1, x2), wMinX);
      if (overlap >= edgeLen * 0.55) return true;
    }
  }
  return false;
}

/**
 * Traces the outer boundary orthogonal polygon of a 4-connected cluster of grid cells
 * and simplifies collinear consecutive vertices.
 */
function traceCellClusterPolygon(
  cells: Array<[number, number]>,
  xs: number[],
  ys: number[]
): Point2D[] {
  const cellSet = new Set(cells.map(([ix, iy]) => `${ix},${iy}`));
  // Collect directed boundary half-edges (CW around interior in screen Y-down coordinates)
  interface DirEdge {
    from: [number, number];
    to: [number, number];
  }
  const edges: DirEdge[] = [];

  for (const [ix, iy] of cells) {
    // Top edge: (ix, iy) -> (ix+1, iy)
    if (!cellSet.has(`${ix},${iy - 1}`)) {
      edges.push({ from: [ix, iy], to: [ix + 1, iy] });
    }
    // Right edge: (ix+1, iy) -> (ix+1, iy+1)
    if (!cellSet.has(`${ix + 1},${iy}`)) {
      edges.push({ from: [ix + 1, iy], to: [ix + 1, iy + 1] });
    }
    // Bottom edge: (ix+1, iy+1) -> (ix, iy+1)
    if (!cellSet.has(`${ix},${iy + 1}`)) {
      edges.push({ from: [ix + 1, iy + 1], to: [ix, iy + 1] });
    }
    // Left edge: (ix, iy+1) -> (ix, iy)
    if (!cellSet.has(`${ix - 1},${iy}`)) {
      edges.push({ from: [ix, iy + 1], to: [ix, iy] });
    }
  }

  if (edges.length === 0) return [];

  const outgoing = new Map<string, DirEdge[]>();
  for (const e of edges) {
    const k = `${e.from[0]},${e.from[1]}`;
    const list = outgoing.get(k) || [];
    list.push(e);
    outgoing.set(k, list);
  }

  // Extract all closed loops and keep the largest-area outer loop
  const used = new Set<DirEdge>();
  let bestPoly: Point2D[] = [];
  let bestArea = -1;

  for (const startEdge of edges) {
    if (used.has(startEdge)) continue;
    const loopIndices: [number, number][] = [];
    let cur: DirEdge | undefined = startEdge;
    let guard = 0;

    while (cur && !used.has(cur) && guard < 2000) {
      const active: DirEdge = cur;
      guard++;
      used.add(active);
      loopIndices.push(active.from);
      const nextKey: string = `${active.to[0]},${active.to[1]}`;
      const cands: DirEdge[] = (outgoing.get(nextKey) || []).filter((e) => !used.has(e));
      if (cands.length === 0) break;
      if (cands.length === 1) {
        cur = cands[0];
      } else {
        // Prefer turning right (outermost boundary)
        const dx: number = active.to[0] - active.from[0];
        const dy: number = active.to[1] - active.from[1];
        const nextEdge: DirEdge =
          cands.find((c: DirEdge): boolean => {
            const ndx = c.to[0] - c.from[0];
            const ndy = c.to[1] - c.from[1];
            return dx * ndy - dy * ndx > 0;
          }) || cands[0];
        cur = nextEdge;
      }
    }

    if (loopIndices.length >= 4) {
      const worldPts: Point2D[] = loopIndices.map(([gx, gy]) => [xs[gx], ys[gy]]);
      const simplified = simplifyOrthogonalPolygon(worldPts);
      const area = polygonAreaM2(simplified);
      if (area > bestArea) {
        bestArea = area;
        bestPoly = simplified;
      }
    }
  }

  return bestPoly;
}

function simplifyOrthogonalPolygon(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const out: Point2D[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];
    const collinearX = Math.abs(prev[0] - curr[0]) < 1 && Math.abs(curr[0] - next[0]) < 1;
    const collinearY = Math.abs(prev[1] - curr[1]) < 1 && Math.abs(curr[1] - next[1]) < 1;
    if (!collinearX && !collinearY) {
      out.push(curr);
    }
  }
  return out.length >= 3 ? out : pts;
}

function resolveRoomElevationMm(
  rawElev: number | undefined,
  elevSource: 'extracted' | 'estimated' | 'verified' | undefined,
  fnKind: RoomFunctionKind
): { elevation_mm: number; elevation_source: 'extracted' | 'estimated' | 'verified' } {
  const isFiniteVal = typeof rawElev === 'number' && Number.isFinite(rawElev);
  if (isFiniteVal && (rawElev !== 0 || elevSource === 'verified' || elevSource === 'extracted')) {
    return {
      elevation_mm: rawElev,
      elevation_source: elevSource || 'extracted',
    };
  }
  if (isFiniteVal && rawElev === 0 && elevSource === 'estimated') {
    return { elevation_mm: 0, elevation_source: 'estimated' };
  }
  if (fnKind === 'bathroom') {
    return { elevation_mm: -20, elevation_source: 'estimated' };
  }
  return {
    elevation_mm: isFiniteVal ? rawElev : 0,
    elevation_source: elevSource || 'estimated',
  };
}

function fallbackFromBaseRooms(
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  return base.rooms.map((r) => {
    const furns = (proposal?.furniture_blocks || []).filter((f) =>
      pointInPolygon2D(f.insert_point, r.polygon)
    );
    const fn = classifyRoomFunction(r.original_label, furns);
    const wet = isWetRoomFunction(fn);
    const elev = resolveRoomElevationMm(r.elevation_mm, r.elevation_source, fn);
    return {
      id: r.id,
      label: r.original_label,
      function_kind: fn,
      polygon: r.polygon,
      area_m2: Number(polygonAreaM2(r.polygon).toFixed(2)),
      elevation_mm: elev.elevation_mm,
      elevation_source: elev.elevation_source,
      base_room_ids: [r.id],
      is_wet_zone: wet,
      source: 'fallback_base',
    };
  });
}

/**
 * Post-Renovation Topological Room Polygonization Engine.
 * Reconstructs real enclosed room polygons from active walls (retained + newly built - demolished),
 * automatically merging open LDK spaces when partition walls are removed and splitting new spaces
 * (e.g. dry/wet separation, walk-in closets) when new walls are constructed.
 */
export function reconstructPostRenovationRooms(
  base: BaseStructure,
  proposal: DesignProposal | null
): PostRenovationRoom[] {
  const walls = collectActiveSolidWalls(base, proposal);
  if (walls.length < 4) {
    return fallbackFromBaseRooms(base, proposal);
  }

  const rawXs: number[] = [];
  const rawYs: number[] = [];
  for (const w of walls) {
    rawXs.push(w.start[0], w.end[0]);
    rawYs.push(w.start[1], w.end[1]);
  }
  const xs = clusterSortedCoords(rawXs, 95);
  const ys = clusterSortedCoords(rawYs, 95);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  if (nx < 1 || ny < 1 || nx > 60 || ny > 60) {
    return fallbackFromBaseRooms(base, proposal);
  }

  // Build blocked edge grids:
  // vBlocked[ix][iy] = vertical grid edge at x = xs[ix] between ys[iy] and ys[iy+1]
  // hBlocked[ix][iy] = horizontal grid edge at y = ys[iy] between xs[ix] and xs[ix+1]
  const vBlocked: boolean[][] = Array.from({ length: xs.length }, (_, ix) =>
    Array.from({ length: ny }, (_, iy) => segmentBlocksVerticalEdge(xs[ix], ys[iy], ys[iy + 1], walls))
  );
  const hBlocked: boolean[][] = Array.from({ length: nx }, (_, ix) =>
    Array.from({ length: ys.length }, (_, iy) => segmentBlocksHorizontalEdge(ys[iy], xs[ix], xs[ix + 1], walls))
  );

  // Mark exterior cells via BFS starting from outside border edges that are not blocked by walls
  const isExterior: boolean[][] = Array.from({ length: nx }, () => Array(ny).fill(false));
  const queue: [number, number][] = [];

  for (let ix = 0; ix < nx; ix++) {
    if (!hBlocked[ix][0] && !isExterior[ix][0]) {
      isExterior[ix][0] = true;
      queue.push([ix, 0]);
    }
    if (!hBlocked[ix][ny] && !isExterior[ix][ny - 1]) {
      isExterior[ix][ny - 1] = true;
      queue.push([ix, ny - 1]);
    }
  }
  for (let iy = 0; iy < ny; iy++) {
    if (!vBlocked[0][iy] && !isExterior[0][iy]) {
      isExterior[0][iy] = true;
      queue.push([0, iy]);
    }
    if (!vBlocked[nx][iy] && !isExterior[nx - 1][iy]) {
      isExterior[nx - 1][iy] = true;
      queue.push([nx - 1, iy]);
    }
  }

  while (queue.length > 0) {
    const [cx, cy] = queue.shift()!;
    // Left
    if (cx > 0 && !vBlocked[cx][cy] && !isExterior[cx - 1][cy]) {
      isExterior[cx - 1][cy] = true;
      queue.push([cx - 1, cy]);
    }
    // Right
    if (cx < nx - 1 && !vBlocked[cx + 1][cy] && !isExterior[cx + 1][cy]) {
      isExterior[cx + 1][cy] = true;
      queue.push([cx + 1, cy]);
    }
    // Up
    if (cy > 0 && !hBlocked[cx][cy] && !isExterior[cx][cy - 1]) {
      isExterior[cx][cy - 1] = true;
      queue.push([cx, cy - 1]);
    }
    // Down
    if (cy < ny - 1 && !hBlocked[cx][cy + 1] && !isExterior[cx][cy + 1]) {
      isExterior[cx][cy + 1] = true;
      queue.push([cx, cy + 1]);
    }
  }

  // Group remaining interior cells into 4-connected rooms
  const visited: boolean[][] = Array.from({ length: nx }, () => Array(ny).fill(false));
  const reconstructed: PostRenovationRoom[] = [];
  let seq = 1;

  for (let ix = 0; ix < nx; ix++) {
    for (let iy = 0; iy < ny; iy++) {
      if (isExterior[ix][iy] || visited[ix][iy]) continue;
      const cluster: [number, number][] = [];
      const q: [number, number][] = [[ix, iy]];
      visited[ix][iy] = true;

      while (q.length > 0) {
        const [cx, cy] = q.shift()!;
        cluster.push([cx, cy]);
        if (cx > 0 && !vBlocked[cx][cy] && !isExterior[cx - 1][cy] && !visited[cx - 1][cy]) {
          visited[cx - 1][cy] = true;
          q.push([cx - 1, cy]);
        }
        if (cx < nx - 1 && !vBlocked[cx + 1][cy] && !isExterior[cx + 1][cy] && !visited[cx + 1][cy]) {
          visited[cx + 1][cy] = true;
          q.push([cx + 1, cy]);
        }
        if (cy > 0 && !hBlocked[cx][cy] && !isExterior[cx][cy - 1] && !visited[cx][cy - 1]) {
          visited[cx][cy - 1] = true;
          q.push([cx, cy - 1]);
        }
        if (cy < ny - 1 && !hBlocked[cx][cy + 1] && !isExterior[cx][cy + 1] && !visited[cx][cy + 1]) {
          visited[cx][cy + 1] = true;
          q.push([cx, cy + 1]);
        }
      }

      const poly = traceCellClusterPolygon(cluster, xs, ys);
      const areaM2 = polygonAreaM2(poly);
      if (poly.length < 3 || areaM2 < 1.1) continue;

      // Determine semantic room identity & elevation from overlapped base rooms + contained furniture
      const baseHits = new Map<
        string,
        {
          id: string;
          label: string;
          weight: number;
          elevation_mm: number;
          elevation_source?: 'extracted' | 'estimated' | 'verified';
        }
      >();
      for (const [cx, cy] of cluster) {
        const cellMid: Point2D = [(xs[cx] + xs[cx + 1]) / 2, (ys[cy] + ys[cy + 1]) / 2];
        const cellArea = ((xs[cx + 1] - xs[cx]) * (ys[cy + 1] - ys[cy])) / 1_000_000;
        for (const br of base.rooms) {
          if (pointInPolygon2D(cellMid, br.polygon)) {
            const prev = baseHits.get(br.id);
            baseHits.set(br.id, {
              id: br.id,
              label: br.original_label,
              weight: (prev?.weight || 0) + cellArea,
              elevation_mm: br.elevation_mm,
              elevation_source: br.elevation_source,
            });
            break;
          }
        }
      }

      const furnInRoom = (proposal?.furniture_blocks || []).filter((f) =>
        pointInPolygon2D(f.insert_point, poly)
      );

      const allHitsSorted = Array.from(baseHits.values()).sort((a, b) => b.weight - a.weight);
      const significantHits = allHitsSorted.filter((h) => h.weight >= Math.min(1.5, areaM2 * 0.18));

      let label = '';
      if (significantHits.length >= 2) {
        const uniqueLabels = Array.from(new Set(significantHits.map((h) => h.label)));
        if (
          uniqueLabels.some((l) => l.includes('客') || l.includes('餐')) &&
          uniqueLabels.some((l) => l.includes('厨'))
        ) {
          label = 'LDK 客餐厨公区';
        } else {
          label = uniqueLabels.slice(0, 2).join('/');
        }
      } else if (significantHits.length === 1) {
        label = significantHits[0].label;
      } else {
        // Infer from furniture or fallback nearest base room
        const fn = classifyRoomFunction('', furnInRoom);
        const defaultName: Record<RoomFunctionKind, string> = {
          living: '客厅',
          dining: '餐厅',
          ldk: 'LDK 公区',
          bedroom: '卧室',
          study: '书房',
          kitchen: '厨房',
          bathroom: '卫生间',
          balcony: '阳台',
          entry: '玄关',
          corridor: '过道',
          storage: '衣帽储物间',
        };
        label = defaultName[fn];
      }

      const fnKind = classifyRoomFunction(label, furnInRoom);
      const wet = isWetRoomFunction(fnKind);
      const dominantHit = significantHits[0] || allHitsSorted[0];
      const linkedBaseIds = (significantHits.length > 0 ? significantHits : allHitsSorted).map(
        (h) => h.id
      );
      const resolvedElev = dominantHit
        ? resolveRoomElevationMm(dominantHit.elevation_mm, dominantHit.elevation_source, fnKind)
        : {
            elevation_mm: fnKind === 'bathroom' ? -20 : 0,
            elevation_source: 'estimated' as const,
          };
      reconstructed.push({
        id: `pr_${String(seq++).padStart(2, '0')}`,
        label,
        function_kind: fnKind,
        polygon: poly,
        area_m2: Number(areaM2.toFixed(2)),
        elevation_mm: resolvedElev.elevation_mm,
        elevation_source: resolvedElev.elevation_source,
        base_room_ids: linkedBaseIds,
        is_wet_zone: wet,
        source: 'reconstructed',
      });
    }
  }

  // Sanity guard: if exterior leakage caused too few rooms compared to base structure, fall back gracefully
  const totalBaseArea = base.rooms.reduce((s, r) => s + polygonAreaM2(r.polygon), 0);
  const totalReconstructed = reconstructed.reduce((s, r) => s + r.area_m2, 0);
  if (reconstructed.length === 0 || (totalBaseArea > 15 && totalReconstructed < totalBaseArea * 0.45)) {
    return fallbackFromBaseRooms(base, proposal);
  }

  // Guard against flood-fill leaking across open doorways and swallowing private rooms
  // (bedrooms/bathrooms) together with living/dining into one giant blob. Intentional
  // public-zone LDK merges (living + dining + kitchen/balcony) are preserved.
  const baseAsPost = fallbackFromBaseRooms(base, proposal);
  const usedBaseIds = new Set<string>();
  const resolved: PostRenovationRoom[] = [];
  const isCoreKind = (k: RoomFunctionKind) =>
    k === 'living' || k === 'dining' || k === 'ldk' || k === 'bedroom' || k === 'bathroom';

  for (const pr of reconstructed) {
    const enclosedBase = baseAsPost.filter((br) => {
      if (usedBaseIds.has(br.id)) return false;
      return pointInPolygon2D(polygonCentroid(br.polygon), pr.polygon);
    });
    const bedroomCount = enclosedBase.filter((br) => br.function_kind === 'bedroom').length;
    const bathroomCount = enclosedBase.filter((br) => br.function_kind === 'bathroom').length;
    const distinctCoreKinds = new Set(
      enclosedBase.map((br) => br.function_kind).filter(isCoreKind)
    );
    const hasPrivateCore = bedroomCount > 0 || bathroomCount > 0;
    const isOverMergedBlob =
      enclosedBase.length >= 2 &&
      (bedroomCount >= 2 || bathroomCount >= 2 || (hasPrivateCore && distinctCoreKinds.size >= 2));

    if (isOverMergedBlob) {
      for (const br of enclosedBase) {
        usedBaseIds.add(br.id);
        resolved.push(br);
      }
    } else {
      for (const br of enclosedBase) usedBaseIds.add(br.id);
      resolved.push(pr);
    }
  }

  return resolved.length > 0 ? resolved : baseAsPost;
}

export function findPostRoomAtPoint(
  pt: Point2D,
  rooms: PostRenovationRoom[]
): PostRenovationRoom | null {
  for (const r of rooms) {
    if (pointInPolygon2D(pt, r.polygon)) return r;
  }
  let best: PostRenovationRoom | null = null;
  let bestDist = Infinity;
  for (const r of rooms) {
    const c = polygonCentroid(r.polygon);
    const d = Math.hypot(c[0] - pt[0], c[1] - pt[1]);
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}
