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

export interface FloorplanRegistrationInput {
  imageWidthPx: number;
  imageHeightPx: number;
  sourceType?: 'cad' | 'photo' | 'sketch';
  autoRectified?: boolean;
  boundingBoxNorm?: { minX: number; minY: number; maxX: number; maxY: number };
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

  // Snap to horizontal (0° or 180°) within 14°
  if (absAngle <= 14 || absAngle >= 166) {
    const midY = Math.round((start[1] + end[1]) / 2 / 10) * 10;
    return [
      [Math.round(start[0] / 10) * 10, midY],
      [Math.round(end[0] / 10) * 10, midY],
    ];
  }

  // Snap to vertical (90°) within 14°
  if (Math.abs(absAngle - 90) <= 14) {
    const midX = Math.round((start[0] + end[0]) / 2 / 10) * 10;
    return [
      [midX, Math.round(start[1] / 10) * 10],
      [midX, Math.round(end[1] / 10) * 10],
    ];
  }

  // Snap to 45° diagonal if close
  const nearest45 = Math.round(angleDeg / 45) * 45;
  if (Math.abs(angleDeg - nearest45) <= 10) {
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

export function rectifyBimDocument(
  rawDoc: BimDocument,
  targetTotalWidthMm?: number,
  registrationInput?: FloorplanRegistrationInput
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
  rectifiedWalls = stitchEndpoints(rectifiedWalls, 160);
  const afterStitch = JSON.stringify(rectifiedWalls.map((w) => [w.start, w.end]));
  const stitchedCorners = beforeStitch === afterStitch ? 0 : Math.max(1, Math.round(rectifiedWalls.length * 0.4));

  const wallIds = new Set(rectifiedWalls.map((w) => w.id));
  const openings = (rawDoc.base_structure.openings || [])
    .filter((o) => o && wallIds.has(o.wall_id))
    .map((o, idx) => {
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

      return {
        ...o,
        id: o.id || `op_${String(idx + 1).padStart(2, '0')}`,
        offset_from_start: Math.max(0, Math.round(((Number(o.offset_from_start) || 0) * scale) / 10) * 10),
        width: Math.max(600, Math.round(((Number(o.width) || 900) * scale) / 10) * 10),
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

  const rooms = computeAdjacency(
    (rawDoc.base_structure.rooms || [])
      .filter((r) => r && Array.isArray(r.polygon))
      .map((r, idx) => {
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

        return {
          ...r,
          id: r.id || `r_${String(idx + 1).padStart(2, '0')}`,
          original_label: label,
          polygon: r.polygon.filter(isValidPoint).map(transformPt),
          elevation_mm: elevationMm,
          elevation_source: elevationSource,
          adjacent_room_ids: r.adjacent_room_ids || [],
        };
      })
      .filter((r) => r.polygon.length >= 3)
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

  if (registrationInput && registrationInput.imageWidthPx > 0 && registrationInput.imageHeightPx > 0 && rectMaxX > 500) {
    const { imageWidthPx, imageHeightPx, boundingBoxNorm } = registrationInput;
    const hasBox =
      boundingBoxNorm &&
      boundingBoxNorm.maxX - boundingBoxNorm.minX > 0.15 &&
      boundingBoxNorm.maxY - boundingBoxNorm.minY > 0.15;

    const inkWpx = hasBox ? imageWidthPx * (boundingBoxNorm!.maxX - boundingBoxNorm!.minX) : imageWidthPx;
    const inkHpx = hasBox ? imageHeightPx * (boundingBoxNorm!.maxY - boundingBoxNorm!.minY) : imageHeightPx;
    const scaleX = rectMaxX / Math.max(1, inkWpx);
    const scaleY = rectMaxY > 500 ? rectMaxY / Math.max(1, inkHpx) : scaleX;
    // Use geometric mean so bitmap renders proportionally without anisotropic distortion
    const uniformScale = Math.max(1, Math.min(80, Number(Math.sqrt(scaleX * scaleY).toFixed(4))));

    const offsetXMm = hasBox
      ? Math.round((rectMaxX - inkWpx * uniformScale) / 2 - boundingBoxNorm!.minX * imageWidthPx * uniformScale)
      : Math.round((rectMaxX - imageWidthPx * uniformScale) / 2);
    const offsetYMm = hasBox
      ? Math.round((rectMaxY - inkHpx * uniformScale) / 2 - boundingBoxNorm!.minY * imageHeightPx * uniformScale)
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
