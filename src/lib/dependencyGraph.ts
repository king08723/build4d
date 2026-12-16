import type {
  BimDocument,
  DesignProposal,
  Point2D,
} from '../shared/bimSchema';

export interface EditImpactChange {
  kind: 'delete_wall' | 'demolish_wall' | 'move_wall';
  wallId: string;
}

export interface EditImpactSummary {
  totalAffected: number;
  openingIds: string[];
  mepPointIds: string[];
  furnitureIndices: number[];
  furnitureLabels: string[];
  ceilingZoneIds: string[];
  pavingZoneIds: string[];
  summaryText: string;
}

function pointToSegmentDist(pt: Point2D, a: Point2D, b: Point2D): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * vx + (pt[1] - a[1]) * vy) / lenSq));
  return Math.hypot(pt[0] - (a[0] + t * vx), pt[1] - (a[1] + t * vy));
}

function polygonTouchesSegment(poly: Point2D[], a: Point2D, b: Point2D, tolMm: number): boolean {
  for (const pt of poly) {
    if (pointToSegmentDist(pt, a, b) <= tolMm) return true;
  }
  return false;
}

/**
 * Cross-stage dependency impact analyzer:
 * Scans downstream openings, wall-attached MEP points, wall-adjacent furniture,
 * ceiling zones, and paving zones that would be impacted by modifying/deleting a wall.
 */
export function analyzeEditImpact(
  doc: BimDocument,
  proposal: DesignProposal | null,
  change: EditImpactChange
): EditImpactSummary {
  const wall =
    doc.base_structure.walls.find((w) => w.id === change.wallId) ||
    proposal?.new_walls.find((nw) => nw.id === change.wallId);

  if (!wall) {
    return {
      totalAffected: 0,
      openingIds: [],
      mepPointIds: [],
      furnitureIndices: [],
      furnitureLabels: [],
      ceilingZoneIds: [],
      pavingZoneIds: [],
      summaryText: '',
    };
  }

  const openingIds = [
    ...doc.base_structure.openings.filter((o) => o.wall_id === change.wallId).map((o) => o.id),
    ...(proposal?.new_openings || []).filter((o) => o.wall_id === change.wallId).map((o) => o.id),
  ];

  const mepThreshold = wall.thickness / 2 + 220;
  const mepPointIds = (proposal?.mep_points || [])
    .filter((mp) => pointToSegmentDist(mp.position, wall.start, wall.end) <= mepThreshold)
    .map((mp) => mp.id);

  const furnitureIndices: number[] = [];
  const furnitureLabels: string[] = [];
  (proposal?.furniture_blocks || []).forEach((fb, idx) => {
    const reach = Math.max(fb.width, fb.depth) / 2 + wall.thickness / 2 + 120;
    if (pointToSegmentDist(fb.insert_point, wall.start, wall.end) <= reach) {
      furnitureIndices.push(idx);
      furnitureLabels.push(fb.block_name);
    }
  });

  const ceilingZoneIds = (proposal?.ceiling_plan?.zones || [])
    .filter((z) => polygonTouchesSegment(z.polygon, wall.start, wall.end, wall.thickness + 80))
    .map((z) => z.id);

  const pavingZoneIds = (proposal?.paving_plan?.zones || [])
    .filter((z) => polygonTouchesSegment(z.polygon, wall.start, wall.end, wall.thickness + 80))
    .map((z) => z.id);

  const totalAffected =
    openingIds.length +
    mepPointIds.length +
    furnitureIndices.length +
    ceilingZoneIds.length +
    pavingZoneIds.length;

  const parts: string[] = [];
  if (openingIds.length > 0) parts.push(`${openingIds.length} 个门窗洞口`);
  if (mepPointIds.length > 0) parts.push(`${mepPointIds.length} 个水电点位`);
  if (furnitureIndices.length > 0) parts.push(`${furnitureIndices.length} 组贴墙家具`);
  if (ceilingZoneIds.length > 0) parts.push(`${ceilingZoneIds.length} 个吊顶分区`);
  if (pavingZoneIds.length > 0) parts.push(`${pavingZoneIds.length} 个铺贴分区`);

  const actionLabel =
    change.kind === 'delete_wall'
      ? '删除'
      : change.kind === 'demolish_wall'
        ? '拆改'
        : '移动';

  return {
    totalAffected,
    openingIds,
    mepPointIds,
    furnitureIndices,
    furnitureLabels,
    ceilingZoneIds,
    pavingZoneIds,
    summaryText:
      parts.length > 0 ? `${actionLabel}墙体 ${change.wallId} 将影响 ${parts.join('、')}` : '',
  };
}
