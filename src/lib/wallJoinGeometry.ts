import type { Point2D } from '../shared/bimSchema';

export interface WallSegmentLike {
  id: string;
  start: Point2D;
  end: Point2D;
  thickness: number;
}

/**
 * Compute a clean 4-vertex polygon for a wall segment with orthogonal L-corner miters
 * and T-junction stem trimming so hatched load-bearing walls and partition walls never
 * cross-overlap or overshoot past exterior corners.
 */
export function computeJoinedWallPolygon(
  seg: WallSegmentLike,
  allSegments: readonly WallSegmentLike[]
): Point2D[] {
  const dx = seg.end[0] - seg.start[0];
  const dy = seg.end[1] - seg.start[1];
  const len = Math.hypot(dx, dy);
  const halfT = seg.thickness / 2;

  if (len < 1e-3) {
    return [
      [seg.start[0], seg.start[1] + halfT],
      [seg.end[0], seg.end[1] + halfT],
      [seg.end[0], seg.end[1] - halfT],
      [seg.start[0], seg.start[1] - halfT],
    ];
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  // Offsets along seg's unit direction u at start (sLeft, sRight) and end (eLeft, eRight)
  let sLeft = 0;
  let sRight = 0;
  let eLeft = 0;
  let eRight = 0;

  const solveEndpoint = (isEnd: boolean): { left: number; right: number } => {
    const px = isEnd ? seg.end[0] : seg.start[0];
    const py = isEnd ? seg.end[1] : seg.start[1];
    const outX = isEnd ? ux : -ux;
    const outY = isEnd ? uy : -uy;

    let hasTStem = false;
    let tTrimDist = 0;
    let tCenterShift = 0;

    let posSideWall: { thick: number; tCenter: number } | null = null;
    let negSideWall: { thick: number; tCenter: number } | null = null;

    for (const other of allSegments) {
      if (other.id === seg.id) continue;
      const odx = other.end[0] - other.start[0];
      const ody = other.end[1] - other.start[1];
      const olen = Math.hypot(odx, ody);
      if (olen < 1e-3) continue;
      const oux = odx / olen;
      const ouy = ody / olen;

      const tol = Math.max(seg.thickness, other.thickness) * 0.65;
      const rx = px - other.start[0];
      const ry = py - other.start[1];

      // If another collinear segment continues straight past this endpoint (e.g. a load-bearing wall
      // transitioning into a collinear partition wall at a T-junction), keep a flat butt joint here
      // instead of mitering across the continuation.
      if (Math.abs(ux * oux + uy * ouy) > 0.95) {
        const perpDistCol = Math.abs(rx * -uy + ry * ux);
        if (perpDistCol <= tol) {
          const dStart = Math.hypot(other.start[0] - px, other.start[1] - py);
          const dEnd = Math.hypot(other.end[0] - px, other.end[1] - py);
          if (dStart <= tol || dEnd <= tol) {
            const farX = dStart <= dEnd ? other.end[0] : other.start[0];
            const farY = dStart <= dEnd ? other.end[1] : other.start[1];
            const forwardProj = (farX - px) * outX + (farY - py) * outY;
            if (forwardProj > tol * 0.5) {
              return { left: 0, right: 0 };
            }
          }
        }
        continue;
      }

      // Orthogonal check (~8.6 deg tolerance)
      if (Math.abs(ux * oux + uy * ouy) > 0.15) continue;

      const proj = rx * oux + ry * ouy;
      const perpDist = Math.abs(rx * -ouy + ry * oux);

      if (perpDist > tol || proj < -tol || proj > olen + tol) continue;

      // Signed distance along outU from P to other's centerline
      const denom = outX * ouy - outY * oux;
      if (Math.abs(denom) < 1e-4) continue;
      const tCenter = ((other.start[0] - px) * ouy - (other.start[1] - py) * oux) / denom;
      if (Math.abs(tCenter) > tol) continue;

      const endTol = Math.max(seg.thickness, other.thickness) * 0.75;
      const marginStart = proj;
      const marginEnd = olen - proj;

      if (marginStart > endTol && marginEnd > endTol) {
        // Pure T-junction: seg is the stem hitting the interior of other
        hasTStem = true;
        const candidateTrim = other.thickness / 2;
        if (candidateTrim >= tTrimDist) {
          tTrimDist = candidateTrim;
          tCenterShift = tCenter;
        }
      } else {
        // Endpoint-to-endpoint L-corner (or split T-junction if walls exist on both +n and -n sides)
        const awayX = marginStart <= marginEnd ? oux : -oux;
        const awayY = marginStart <= marginEnd ? ouy : -ouy;
        const sideDot = awayX * nx + awayY * ny;
        if (sideDot > 0) {
          if (!posSideWall || other.thickness > posSideWall.thick) {
            posSideWall = { thick: other.thickness, tCenter };
          }
        } else if (sideDot < 0) {
          if (!negSideWall || other.thickness > negSideWall.thick) {
            negSideWall = { thick: other.thickness, tCenter };
          }
        }
      }
    }

    // If perpendicular walls continue on BOTH sides (+n and -n), treat as a T-junction stem
    if (!hasTStem && posSideWall && negSideWall) {
      hasTStem = true;
      tTrimDist = Math.max(posSideWall.thick, negSideWall.thick) / 2;
      tCenterShift = (posSideWall.tCenter + negSideWall.tCenter) * 0.5;
    }

    let tLeft = 0;
    let tRight = 0;

    if (hasTStem) {
      const tFace = tCenterShift - tTrimDist;
      tLeft = tFace;
      tRight = tFace;
    } else if (posSideWall) {
      // +n (left) is inner side, -n (right) is outer side
      tLeft = posSideWall.tCenter - posSideWall.thick / 2;
      tRight = posSideWall.tCenter + posSideWall.thick / 2;
    } else if (negSideWall) {
      // -n (right) is inner side, +n (left) is outer side
      tLeft = negSideWall.tCenter + negSideWall.thick / 2;
      tRight = negSideWall.tCenter - negSideWall.thick / 2;
    }

    // Clamp so short segments never self-invert
    const maxPull = Math.max(0, len * 0.45);
    const clampT = (val: number) => Math.max(-maxPull, Math.min(maxPull, val));
    tLeft = clampT(tLeft);
    tRight = clampT(tRight);

    return {
      left: isEnd ? tLeft : -tLeft,
      right: isEnd ? tRight : -tRight,
    };
  };

  const sOff = solveEndpoint(false);
  const eOff = solveEndpoint(true);
  sLeft = sOff.left;
  sRight = sOff.right;
  eLeft = eOff.left;
  eRight = eOff.right;

  return [
    [seg.start[0] + nx * halfT + ux * sLeft, seg.start[1] + ny * halfT + uy * sLeft],
    [seg.end[0] + nx * halfT + ux * eLeft, seg.end[1] + ny * halfT + uy * eLeft],
    [seg.end[0] - nx * halfT + ux * eRight, seg.end[1] - ny * halfT + uy * eRight],
    [seg.start[0] - nx * halfT + ux * sRight, seg.start[1] - ny * halfT + uy * sRight],
  ];
}

export function formatWallPolygonPoints(pts: readonly Point2D[]): string {
  return pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
}
