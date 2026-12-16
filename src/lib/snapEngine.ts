import type { Point2D } from '../shared/bimSchema';

export interface SnapSegment {
  start: Point2D;
  end: Point2D;
  thickness?: number;
}

export type SnapKind = 'endpoint' | 'midpoint' | 'extension' | 'perpendicular' | 'angle' | 'grid';

export interface SnapGuide {
  kind: 'axis' | 'extension' | 'perpendicular';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface SnapResult {
  point: Point2D;
  kind: SnapKind;
  snapped: boolean;
  /** World-space point where the snap marker should render (endpoint square / midpoint triangle) */
  markerPoint?: Point2D;
  guides: SnapGuide[];
  angleDeg?: number;
}

export interface SnapOptions {
  /** World-space mm per screen pixel (= 1 / screenScale). Used to convert px thresholds to mm. */
  mmPerPx: number;
  /** Disable all magnetic snapping (e.g. when holding Cmd/Ctrl). */
  disableSnap?: boolean;
  /** Lock to 0° / 90° orthogonal relative to anchorPoint (e.g. when holding Shift). */
  orthoLock?: boolean;
  /** Optional anchor point for drawing a segment (enables angle/ortho/perpendicular snapping). */
  anchorPoint?: Point2D | null;
  /** Fallback grid step in mm (default 50). */
  gridStepMm?: number;
  /** Optional endpoint to exclude (e.g. the wall endpoint currently being dragged). */
  excludePoint?: Point2D | null;
}

const ENDPOINT_PX = 12;
const MIDPOINT_PX = 10;
const EXTENSION_PX = 10;
const ANGLE_TOLERANCE_DEG = 5;
const SNAP_ANGLES_DEG = [0, 45, 90, 135, 180, -45, -90, -135, -180];

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function isSamePt(a: Point2D, b: Point2D | null | undefined): boolean {
  if (!b) return false;
  return Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1;
}

function snapToGrid(pt: Point2D, step: number): Point2D {
  return [Math.round(pt[0] / step) * step, Math.round(pt[1] / step) * step];
}

/**
 * Unified CAD geometric snap engine:
 * Priority: Endpoint (12px) > Midpoint (10px) > Extension/Perpendicular (10px) > Angle (0/45/90° ±5°) > Grid (50mm)
 */
export function computeGeometricSnap(
  rawPt: Point2D,
  segments: SnapSegment[],
  options: SnapOptions
): SnapResult {
  const {
    mmPerPx,
    disableSnap = false,
    orthoLock = false,
    anchorPoint = null,
    gridStepMm = 50,
    excludePoint = null,
  } = options;

  const safeMmPerPx = Math.max(1, Math.min(80, Number.isFinite(mmPerPx) ? mmPerPx : 12));
  const endpointTol = Math.max(40, ENDPOINT_PX * safeMmPerPx);
  const midpointTol = Math.max(35, MIDPOINT_PX * safeMmPerPx);
  const extTol = Math.max(35, EXTENSION_PX * safeMmPerPx);

  // Apply Shift orthogonal constraint relative to anchor first when requested
  let workingPt: Point2D = rawPt;
  let angleLockedDeg: number | undefined;
  if (anchorPoint && orthoLock) {
    const dx = rawPt[0] - anchorPoint[0];
    const dy = rawPt[1] - anchorPoint[1];
    if (Math.abs(dx) >= Math.abs(dy)) {
      workingPt = [rawPt[0], anchorPoint[1]];
      angleLockedDeg = dx >= 0 ? 0 : 180;
    } else {
      workingPt = [anchorPoint[0], rawPt[1]];
      angleLockedDeg = dy >= 0 ? 90 : -90;
    }
  }

  if (disableSnap) {
    const rounded: Point2D = [Math.round(workingPt[0]), Math.round(workingPt[1])];
    return {
      point: rounded,
      kind: 'grid',
      snapped: false,
      guides: [],
      angleDeg: angleLockedDeg,
    };
  }

  // 1. Endpoint snap (highest priority, 12px)
  let bestEndDist = endpointTol;
  let bestEndPt: Point2D | null = null;
  for (const seg of segments) {
    for (const ep of [seg.start, seg.end]) {
      if (isSamePt(ep, excludePoint)) continue;
      const d = dist(workingPt, ep);
      if (d < bestEndDist) {
        bestEndDist = d;
        bestEndPt = ep;
      }
    }
  }
  if (bestEndPt) {
    const pt: Point2D = [Math.round(bestEndPt[0]), Math.round(bestEndPt[1])];
    return {
      point: pt,
      kind: 'endpoint',
      snapped: true,
      markerPoint: pt,
      guides: [],
      angleDeg: anchorPoint
        ? Math.round((Math.atan2(pt[1] - anchorPoint[1], pt[0] - anchorPoint[0]) * 180) / Math.PI)
        : undefined,
    };
  }

  // 2. Midpoint snap (10px)
  let bestMidDist = midpointTol;
  let bestMidPt: Point2D | null = null;
  for (const seg of segments) {
    const mid: Point2D = [(seg.start[0] + seg.end[0]) / 2, (seg.start[1] + seg.end[1]) / 2];
    const d = dist(workingPt, mid);
    if (d < bestMidDist) {
      bestMidDist = d;
      bestMidPt = mid;
    }
  }
  if (bestMidPt) {
    const pt: Point2D = [Math.round(bestMidPt[0]), Math.round(bestMidPt[1])];
    return {
      point: pt,
      kind: 'midpoint',
      snapped: true,
      markerPoint: pt,
      guides: [],
      angleDeg: anchorPoint
        ? Math.round((Math.atan2(pt[1] - anchorPoint[1], pt[0] - anchorPoint[0]) * 180) / Math.PI)
        : undefined,
    };
  }

  // 3. Extension / Axis alignment to existing endpoints (X or Y alignment, 10px)
  let bestAlignXDist = extTol;
  let alignXRef: Point2D | null = null;
  let bestAlignYDist = extTol;
  let alignYRef: Point2D | null = null;
  for (const seg of segments) {
    for (const ep of [seg.start, seg.end]) {
      if (isSamePt(ep, excludePoint)) continue;
      const dx = Math.abs(workingPt[0] - ep[0]);
      if (dx < bestAlignXDist) {
        bestAlignXDist = dx;
        alignXRef = ep;
      }
      const dy = Math.abs(workingPt[1] - ep[1]);
      if (dy < bestAlignYDist) {
        bestAlignYDist = dy;
        alignYRef = ep;
      }
    }
  }

  if (alignXRef || alignYRef) {
    const snappedX = alignXRef
      ? Math.round(alignXRef[0])
      : Math.round(workingPt[0] / gridStepMm) * gridStepMm;
    const snappedY = alignYRef
      ? Math.round(alignYRef[1])
      : Math.round(workingPt[1] / gridStepMm) * gridStepMm;
    const finalPt: Point2D = [
      orthoLock && anchorPoint && Math.abs(workingPt[0] - anchorPoint[0]) < 1
        ? anchorPoint[0]
        : snappedX,
      orthoLock && anchorPoint && Math.abs(workingPt[1] - anchorPoint[1]) < 1
        ? anchorPoint[1]
        : snappedY,
    ];
    const guides: SnapGuide[] = [];
    if (alignXRef) {
      guides.push({
        kind: 'extension',
        x1: alignXRef[0],
        y1: alignXRef[1],
        x2: finalPt[0],
        y2: finalPt[1],
      });
    }
    if (alignYRef) {
      guides.push({
        kind: 'extension',
        x1: alignYRef[0],
        y1: alignYRef[1],
        x2: finalPt[0],
        y2: finalPt[1],
      });
    }
    return {
      point: finalPt,
      kind: 'extension',
      snapped: true,
      guides,
      angleDeg: anchorPoint
        ? Math.round(
            (Math.atan2(finalPt[1] - anchorPoint[1], finalPt[0] - anchorPoint[0]) * 180) / Math.PI
          )
        : undefined,
    };
  }

  // 4. Angle snap (0° / 45° / 90° ±5°) relative to anchorPoint
  if (anchorPoint) {
    const dx = workingPt[0] - anchorPoint[0];
    const dy = workingPt[1] - anchorPoint[1];
    const len = Math.hypot(dx, dy);
    if (len >= 20) {
      const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (orthoLock && angleLockedDeg !== undefined) {
        const snappedLen = Math.round(len / gridStepMm) * gridStepMm;
        const rad = (angleLockedDeg * Math.PI) / 180;
        const pt: Point2D = [
          Math.round(anchorPoint[0] + Math.cos(rad) * snappedLen),
          Math.round(anchorPoint[1] + Math.sin(rad) * snappedLen),
        ];
        return {
          point: pt,
          kind: 'angle',
          snapped: true,
          guides: [],
          angleDeg: angleLockedDeg,
        };
      }
      for (const targetDeg of SNAP_ANGLES_DEG) {
        if (Math.abs(rawDeg - targetDeg) <= ANGLE_TOLERANCE_DEG) {
          const snappedLen = Math.round(len / gridStepMm) * gridStepMm;
          const rad = (targetDeg * Math.PI) / 180;
          const pt: Point2D = [
            Math.round(anchorPoint[0] + Math.cos(rad) * snappedLen),
            Math.round(anchorPoint[1] + Math.sin(rad) * snappedLen),
          ];
          return {
            point: pt,
            kind: 'angle',
            snapped: true,
            guides: [],
            angleDeg: targetDeg,
          };
        }
      }
    }
  }

  // 5. Fallback grid snap
  const gridPt = snapToGrid(workingPt, gridStepMm);
  return {
    point: gridPt,
    kind: 'grid',
    snapped: false,
    guides: [],
    angleDeg: anchorPoint
      ? Math.round(
          (Math.atan2(gridPt[1] - anchorPoint[1], gridPt[0] - anchorPoint[0]) * 180) / Math.PI
        )
      : undefined,
  };
}

/**
 * Project a point to an exact distance (mm) along the direction from anchor to currentPt.
 * Used for CAD Dynamic Numeric Input (typing "3200" + Enter while drafting a wall/beam).
 */
export function projectPointAtExactLength(
  anchor: Point2D,
  currentPt: Point2D,
  targetLengthMm: number
): Point2D {
  const dx = currentPt[0] - anchor[0];
  const dy = currentPt[1] - anchor[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-3) {
    return [Math.round(anchor[0] + targetLengthMm), Math.round(anchor[1])];
  }
  return [
    Math.round(anchor[0] + (dx / len) * targetLengthMm),
    Math.round(anchor[1] + (dy / len) * targetLengthMm),
  ];
}
