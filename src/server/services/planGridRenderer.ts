import sharp from 'sharp';
import type {
  AutonomousProposalAudit,
  BaseStructure,
  DesignProposal,
  FurnitureBlock,
  Opening,
  Point2D,
} from '../../shared/bimSchema';
import { buildDoorKeepOutZones } from '../../lib/ergonomicSolver';
import { buildDoorSwingGeometry } from '../../lib/rules/geometry2d';
import { getActiveOpenings, getActiveWallSegments } from '../../lib/wallGeometry';
import type { CompiledFloorplanTopology, CompiledRoomTopology } from '../../lib/topologyCompiler';
import { createObbFromPose } from '../../lib/solver/obb2dFast';
import {
  createRoomGridWorkspace,
  rasterizeObstaclesOntoGrid,
  runAStarOnCurrentGrid,
} from '../../lib/solver/occupancyGridAStar';

export interface RenderedGridImage {
  base64: string;
  mimeType: 'image/png';
  width: number;
  height: number;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function computeSceneBounds(base: BaseStructure): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const w of base.walls) {
    expand(w.start[0], w.start[1]);
    expand(w.end[0], w.end[1]);
  }
  for (const r of base.rooms) {
    for (const p of r.polygon) expand(p[0], p[1]);
  }
  for (const m of base.mep_nodes || []) {
    expand(m.center[0], m.center[1]);
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 10000, maxY: 8000 };
  }
  return { minX, minY, maxX, maxY };
}

function polygonCentroidSimple(poly: Point2D[]): Point2D {
  if (poly.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const [x, y] of poly) {
    sx += x;
    sy += y;
  }
  return [sx / poly.length, sy / poly.length];
}

function formatMepShortTag(type: string): string {
  const t = type.toLowerCase();
  if (t.includes('sewage')) return 'SEW';
  if (t.includes('flue')) return 'FLUE';
  if (t.includes('drain')) return 'DRN';
  if (t.includes('water')) return 'H2O';
  if (t.includes('gas')) return 'GAS';
  return 'MEP';
}

function isWindowType(type: Opening['type']): boolean {
  return type === 'window' || type === 'bay_window' || type === 'french_window';
}

function buildGridSvg(params: {
  base: BaseStructure;
  maxEdgePx: number;
}): { svg: string; width: number; height: number } {
  const { base, maxEdgePx } = params;
  const rawBounds = computeSceneBounds(base);

  const worldPadMm = 600;
  const minX = Math.floor((rawBounds.minX - worldPadMm) / 1000) * 1000;
  const minY = Math.floor((rawBounds.minY - worldPadMm) / 1000) * 1000;
  const maxX = Math.ceil((rawBounds.maxX + worldPadMm) / 1000) * 1000;
  const maxY = Math.ceil((rawBounds.maxY + worldPadMm) / 1000) * 1000;

  const worldW = Math.max(1000, maxX - minX);
  const worldH = Math.max(1000, maxY - minY);

  const marginLeft = 52;
  const marginTop = 36;
  const marginRight = 20;
  const marginBottom = 42;

  const availMax = Math.max(480, maxEdgePx - Math.max(marginLeft + marginRight, marginTop + marginBottom));
  const scale = availMax / Math.max(worldW, worldH);

  const plotW = Math.round(worldW * scale);
  const plotH = Math.round(worldH * scale);
  const width = plotW + marginLeft + marginRight;
  const height = plotH + marginTop + marginBottom;

  const tx = (wx: number) => +(marginLeft + (wx - minX) * scale).toFixed(1);
  const ty = (wy: number) => +(marginTop + (wy - minY) * scale).toFixed(1);
  const ts = (lenMm: number) => +(lenMm * scale).toFixed(1);

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`);

  // 1. 1000mm coordinate grid + axis labels
  parts.push(`<g stroke="#E5E7EB" stroke-width="1">`);
  for (let gx = minX; gx <= maxX; gx += 1000) {
    const px = tx(gx);
    parts.push(`<line x1="${px}" y1="${marginTop}" x2="${px}" y2="${marginTop + plotH}"/>`);
  }
  for (let gy = minY; gy <= maxY; gy += 1000) {
    const py = ty(gy);
    parts.push(`<line x1="${marginLeft}" y1="${py}" x2="${marginLeft + plotW}" y2="${py}"/>`);
  }
  parts.push(`</g>`);

  parts.push(
    `<g font-family="Arial, Helvetica, sans-serif" font-size="10" fill="#6B7280">`
  );
  for (let gx = minX; gx <= maxX; gx += 1000) {
    const px = tx(gx);
    parts.push(
      `<text x="${px}" y="${marginTop - 8}" text-anchor="middle">${gx}</text>`
    );
  }
  for (let gy = minY; gy <= maxY; gy += 1000) {
    const py = ty(gy);
    parts.push(
      `<text x="${marginLeft - 6}" y="${py + 3}" text-anchor="end">${gy}</text>`
    );
  }
  parts.push(`</g>`);

  // 2. Room fills
  const roomPalette = ['#F8FAFC', '#F1F5F9', '#FEFCE8', '#F0FDF4', '#EFF6FF', '#FDF2F8'];
  parts.push(`<g>`);
  base.rooms.forEach((room, idx) => {
    if (!room.polygon || room.polygon.length < 3) return;
    const pts = room.polygon.map(([x, y]) => `${tx(x)},${ty(y)}`).join(' ');
    const fill = roomPalette[idx % roomPalette.length];
    parts.push(
      `<polygon points="${pts}" fill="${fill}" fill-opacity="0.72" stroke="#CBD5E1" stroke-width="1"/>`
    );
  });
  parts.push(`</g>`);

  // 3. Base walls (load-bearing = thick black solid; non-load-bearing = blue dashed)
  parts.push(`<g stroke-linecap="square">`);
  for (const w of base.walls) {
    const x1 = tx(w.start[0]);
    const y1 = ty(w.start[1]);
    const x2 = tx(w.end[0]);
    const y2 = ty(w.end[1]);
    const sw = Math.max(2.5, Math.min(10, ts(w.thickness || 180)));
    if (w.is_load_bearing) {
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#111827" stroke-width="${sw}"/>`);
    } else {
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#2563EB" stroke-width="${sw}" stroke-dasharray="8 4"/>`
      );
    }
  }
  parts.push(`</g>`);

  // 4. Door swing sectors, no-go boxes, and windows
  const wallMap = new Map(base.walls.map((w) => [w.id, w]));
  const doorZones = buildDoorKeepOutZones(base, null);
  parts.push(`<g>`);
  for (const z of doorZones) {
    const x = tx(z.box.minX);
    const y = ty(z.box.minY);
    const w = Math.max(2, tx(z.box.maxX) - x);
    const h = Math.max(2, ty(z.box.maxY) - y);
    parts.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#EF4444" fill-opacity="0.12" stroke="#EF4444" stroke-width="1" stroke-dasharray="3 2"/>`
    );
  }
  for (const o of base.openings || []) {
    const hw = wallMap.get(o.wall_id);
    if (!hw) continue;
    const len = Math.max(1, Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]));
    const ux = (hw.end[0] - hw.start[0]) / len;
    const uy = (hw.end[1] - hw.start[1]) / len;
    const p1x = hw.start[0] + ux * o.offset_from_start;
    const p1y = hw.start[1] + uy * o.offset_from_start;
    const p2x = hw.start[0] + ux * (o.offset_from_start + o.width);
    const p2y = hw.start[1] + uy * (o.offset_from_start + o.width);

    if (isWindowType(o.type)) {
      parts.push(
        `<line x1="${tx(p1x)}" y1="${ty(p1y)}" x2="${tx(p2x)}" y2="${ty(p2y)}" stroke="#06B6D4" stroke-width="5"/>`
      );
    } else {
      parts.push(
        `<line x1="${tx(p1x)}" y1="${ty(p1y)}" x2="${tx(p2x)}" y2="${ty(p2y)}" stroke="#DC2626" stroke-width="3"/>`
      );
      if (o.swing_dir) {
        const swing = buildDoorSwingGeometry(o, hw, 8);
        if (swing && swing.sectorPoints.length >= 3) {
          const pts = swing.sectorPoints.map(([sx, sy]) => `${tx(sx)},${ty(sy)}`).join(' ');
          parts.push(
            `<polygon points="${pts}" fill="#EF4444" fill-opacity="0.22" stroke="#DC2626" stroke-width="1.2"/>`
          );
        }
      }
    }
  }
  parts.push(`</g>`);

  // 5. MEP risers & shafts
  parts.push(`<g font-family="Arial, Helvetica, sans-serif" font-size="9" font-weight="bold">`);
  for (const m of base.mep_nodes || []) {
    const cx = tx(m.center[0]);
    const cy = ty(m.center[1]);
    const r = Math.max(6, Math.min(14, ts(m.radius || 120)));
    const tag = formatMepShortTag(m.type);
    parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="#F59E0B" fill-opacity="0.85" stroke="#92400E" stroke-width="1.5"/>`);
    parts.push(`<text x="${cx}" y="${cy - r - 2}" text-anchor="middle" fill="#92400E">${escapeXml(tag)}</text>`);
  }
  parts.push(`</g>`);

  // 6. Room IDs and Wall IDs on top for legibility
  parts.push(`<g font-family="Arial, Helvetica, sans-serif">`);
  for (const room of base.rooms) {
    if (!room.polygon || room.polygon.length < 3) continue;
    const [cx, cy] = polygonCentroidSimple(room.polygon);
    parts.push(
      `<text x="${tx(cx)}" y="${ty(cy)}" text-anchor="middle" font-size="13" font-weight="bold" fill="#334155" fill-opacity="0.85">${escapeXml(room.id)}</text>`
    );
  }
  for (const w of base.walls) {
    const mx = tx((w.start[0] + w.end[0]) / 2);
    const my = ty((w.start[1] + w.end[1]) / 2);
    const color = w.is_load_bearing ? '#111827' : '#1D4ED8';
    parts.push(
      `<rect x="${mx - 12}" y="${my - 7}" width="24" height="12" rx="2" fill="#FFFFFF" fill-opacity="0.82"/>`
    );
    parts.push(
      `<text x="${mx}" y="${my + 2}" text-anchor="middle" font-size="8.5" font-weight="bold" fill="${color}">${escapeXml(w.id)}</text>`
    );
  }
  parts.push(`</g>`);

  // 7. Bottom Legend Bar
  const ly = height - 16;
  const legendText =
    'Grid=1000mm (+X East, +Y South) | Black=Load-Bearing | BlueDash=Demolishable | Cyan=Window | RedSector=DoorNoGo | Amber=MEP';
  parts.push(
    `<text x="${marginLeft}" y="${ly}" font-family="Arial, Helvetica, sans-serif" font-size="10" fill="#374151">${escapeXml(legendText)}</text>`
  );

  parts.push(`</svg>`);
  return { svg: parts.join('\n'), width, height };
}

export async function renderPlanningGridPng(
  base: BaseStructure,
  opts?: { maxEdgePx?: number }
): Promise<RenderedGridImage> {
  const { svg, width, height } = buildGridSvg({
    base,
    maxEdgePx: opts?.maxEdgePx ?? 1024,
  });
  const buf = await sharp(Buffer.from(svg, 'utf8')).png({ compressionLevel: 8 }).toBuffer();
  return {
    base64: buf.toString('base64'),
    mimeType: 'image/png',
    width,
    height,
  };
}

// ============================================================================
// Phase 4: Diagnostic Plan Renderer (Furniture + A* Paths + Sightlines + Conflicts)
// ============================================================================

export interface DiagnosticPathOverlay {
  room_id: string;
  points: Point2D[];
  blocked?: boolean;
  label?: string;
}

export interface DiagnosticSightlineOverlay {
  room_id: string;
  from: Point2D;
  to: Point2D;
  kind: 'focal_axis' | 'portal_sightline' | 'daylight_axis';
  blocked?: boolean;
}

export interface RenderDiagnosticPlanParams {
  base: BaseStructure;
  proposal: DesignProposal;
  postTopology?: CompiledFloorplanTopology;
  auditReport?: AutonomousProposalAudit;
  astarPaths?: DiagnosticPathOverlay[];
  sightlines?: DiagnosticSightlineOverlay[];
  focusRoomIds?: string[];
  maxEdgePx?: number;
}

function computeDiagnosticBounds(
  base: BaseStructure,
  proposal: DesignProposal,
  postTopology?: CompiledFloorplanTopology
): { minX: number; minY: number; maxX: number; maxY: number } {
  const b = computeSceneBounds(base);
  let { minX, minY, maxX, maxY } = b;
  const expand = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const nw of proposal.new_walls || []) {
    expand(nw.start[0], nw.start[1]);
    expand(nw.end[0], nw.end[1]);
  }
  for (const f of proposal.furniture_blocks || []) {
    const r = Math.hypot(f.width || 600, f.depth || 600) / 2;
    expand(f.insert_point[0] - r, f.insert_point[1] - r);
    expand(f.insert_point[0] + r, f.insert_point[1] + r);
  }
  for (const room of postTopology?.rooms || []) {
    for (const p of room.polygon) expand(p[0], p[1]);
  }
  return { minX, minY, maxX, maxY };
}

function shortenBlockLabel(block: FurnitureBlock): string {
  const raw = block.block_name
    .replace(/_(COMPACT|STANDARD|GENEROUS)$/i, '')
    .replace(/^KITCHEN_COUNTER_/, 'KIT_')
    .replace(/^WARDROBE_SLIDING_/, 'WRB_S_')
    .replace(/^WARDROBE_/, 'WRB_')
    .replace(/^DINING_BANQUETTE_/, 'BANQ_')
    .replace(/^DINING_TABLE_/, 'DIN_')
    .replace(/^COFFEE_TABLE_/, 'CT_')
    .replace(/^TV_CONSOLE_/, 'TV_')
    .replace(/^NIGHTSTAND_/, 'NS_')
    .replace(/^SHOE_CABINET_/, 'SHOE_');
  return raw.length > 14 ? raw.slice(0, 14) : raw;
}

function deriveAStarOverlaysFromTopology(
  postTopology: CompiledFloorplanTopology,
  proposal: DesignProposal
): DiagnosticPathOverlay[] {
  const overlays: DiagnosticPathOverlay[] = [];
  const blocksByRoom = new Map<string, FurnitureBlock[]>();
  for (const b of proposal.furniture_blocks || []) {
    const list = blocksByRoom.get(b.room_id) || [];
    list.push(b);
    blocksByRoom.set(b.room_id, list);
  }

  for (const room of postTopology.rooms) {
    if (!room.polygon || room.polygon.length < 3 || room.portals.length === 0) continue;
    const roomBlocks = blocksByRoom.get(room.room_id) || [];
    const obbs = roomBlocks.map((b) =>
      createObbFromPose(b.insert_point[0], b.insert_point[1], b.width, b.depth, b.rotation_deg)
    );
    const ws = createRoomGridWorkspace(room.polygon, 100);
    // Inflate by 280mm radius (~560mm corridor clear width) for diagnostic visual walkway trace
    rasterizeObstaclesOntoGrid(ws, obbs, 280);

    const primaryPortal = room.portals[0];
    const startPt: Point2D = primaryPortal.threshold_center;
    const targets: Array<{ pt: Point2D; label: string }> = [];

    // Secondary portal(s)
    for (let i = 1; i < Math.min(room.portals.length, 3); i++) {
      targets.push({ pt: room.portals[i].threshold_center, label: `portal_${i}` });
    }

    // Window midpoint if present
    for (const seg of room.wall_segments) {
      const win = seg.openings.find(
        (o) => o.kind === 'window' || o.kind === 'bay_window' || o.kind === 'french_window'
      );
      if (win) {
        const dx = seg.inner_end[0] - seg.inner_start[0];
        const dy = seg.inner_end[1] - seg.inner_start[1];
        const len = Math.max(1, Math.hypot(dx, dy));
        const midS = (win.s_start_mm + win.s_end_mm) / 2;
        targets.push({
          pt: [
            seg.inner_start[0] + (dx / len) * midS + seg.inward_normal[0] * 350,
            seg.inner_start[1] + (dy / len) * midS + seg.inward_normal[1] * 350,
          ],
          label: 'window',
        });
        break;
      }
    }

    // Fallback: room centroid if no secondary target
    if (targets.length === 0) {
      targets.push({ pt: polygonCentroidSimple(room.polygon), label: 'center' });
    }

    for (const target of targets.slice(0, 2)) {
      const res = runAStarOnCurrentGrid(ws, startPt, target.pt, true);
      if (res.connected && res.pathPoints && res.pathPoints.length >= 2) {
        overlays.push({
          room_id: room.room_id,
          points: res.pathPoints,
          blocked: false,
          label: target.label,
        });
      } else {
        overlays.push({
          room_id: room.room_id,
          points: [startPt, target.pt],
          blocked: true,
          label: `${target.label}_blocked`,
        });
      }
    }
  }
  return overlays;
}

function deriveSightlineOverlays(
  proposal: DesignProposal,
  postTopology?: CompiledFloorplanTopology
): DiagnosticSightlineOverlay[] {
  const rays: DiagnosticSightlineOverlay[] = [];

  for (const ax of proposal.focal_axes || []) {
    const dirLen = Math.hypot(ax.primary_dir[0], ax.primary_dir[1]);
    if (dirLen < 1e-3) continue;
    const ux = ax.primary_dir[0] / dirLen;
    const uy = ax.primary_dir[1] / dirLen;
    const rayLenMm = ax.kind === 'living_seating' ? 2400 : 1400;
    rays.push({
      room_id: ax.room_id,
      from: ax.center,
      to: [ax.center[0] + ux * rayLenMm, ax.center[1] + uy * rayLenMm],
      kind: 'focal_axis',
    });
  }

  for (const room of postTopology?.rooms || []) {
    const center = polygonCentroidSimple(room.polygon);
    for (const portal of room.portals.slice(0, 2)) {
      const dx = center[0] - portal.threshold_center[0];
      const dy = center[1] - portal.threshold_center[1];
      const len = Math.hypot(dx, dy);
      if (len < 300) continue;
      const dist = Math.min(1800, len * 0.75);
      rays.push({
        room_id: room.room_id,
        from: portal.threshold_center,
        to: [
          portal.threshold_center[0] + (dx / len) * dist,
          portal.threshold_center[1] + (dy / len) * dist,
        ],
        kind: 'portal_sightline',
      });
    }
  }

  return rays;
}

export function buildDiagnosticPlanSvg(
  params: RenderDiagnosticPlanParams
): { svg: string; width: number; height: number } {
  const {
    base,
    proposal,
    postTopology,
    auditReport = proposal.audit_report,
    focusRoomIds,
    maxEdgePx = 1200,
  } = params;

  const rawBounds = computeDiagnosticBounds(base, proposal, postTopology);
  const worldPadMm = 650;
  const minX = Math.floor((rawBounds.minX - worldPadMm) / 1000) * 1000;
  const minY = Math.floor((rawBounds.minY - worldPadMm) / 1000) * 1000;
  const maxX = Math.ceil((rawBounds.maxX + worldPadMm) / 1000) * 1000;
  const maxY = Math.ceil((rawBounds.maxY + worldPadMm) / 1000) * 1000;

  const worldW = Math.max(1000, maxX - minX);
  const worldH = Math.max(1000, maxY - minY);

  const marginLeft = 52;
  const marginTop = 38;
  const marginRight = 24;
  const marginBottom = 50;

  const availMax = Math.max(
    520,
    maxEdgePx - Math.max(marginLeft + marginRight, marginTop + marginBottom)
  );
  const scale = availMax / Math.max(worldW, worldH);

  const plotW = Math.round(worldW * scale);
  const plotH = Math.round(worldH * scale);
  const width = plotW + marginLeft + marginRight;
  const height = plotH + marginTop + marginBottom;

  const tx = (wx: number) => +(marginLeft + (wx - minX) * scale).toFixed(1);
  const ty = (wy: number) => +(marginTop + (wy - minY) * scale).toFixed(1);
  const ts = (lenMm: number) => +(lenMm * scale).toFixed(1);

  const focusSet = new Set(focusRoomIds || []);
  const parts: string[] = [];

  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );
  parts.push(`<defs>`);
  parts.push(
    `<marker id="diag-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#2563EB"/></marker>`
  );
  parts.push(
    `<marker id="diag-arrow-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#8B5CF6"/></marker>`
  );
  parts.push(`</defs>`);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`);

  // 1. 1000mm coordinate grid
  parts.push(`<g stroke="#E5E7EB" stroke-width="1">`);
  for (let gx = minX; gx <= maxX; gx += 1000) {
    const px = tx(gx);
    parts.push(`<line x1="${px}" y1="${marginTop}" x2="${px}" y2="${marginTop + plotH}"/>`);
  }
  for (let gy = minY; gy <= maxY; gy += 1000) {
    const py = ty(gy);
    parts.push(`<line x1="${marginLeft}" y1="${py}" x2="${marginLeft + plotW}" y2="${py}"/>`);
  }
  parts.push(`</g>`);

  // 2. Post-renovation rooms
  const roomPalette = ['#F8FAFC', '#F1F5F9', '#FEFCE8', '#F0FDF4', '#EFF6FF', '#FDF2F8'];
  const renderRooms: Array<{ id: string; label: string; polygon: Point2D[] }> =
    postTopology && postTopology.rooms.length > 0
      ? postTopology.rooms.map((r: CompiledRoomTopology) => ({
          id: r.room_id,
          label: r.label,
          polygon: r.polygon,
        }))
      : proposal.post_rooms && proposal.post_rooms.length > 0
        ? proposal.post_rooms.map((r) => ({ id: r.id, label: r.label, polygon: r.polygon }))
        : base.rooms.map((r) => ({ id: r.id, label: r.original_label, polygon: r.polygon }));

  parts.push(`<g data-layer="rooms">`);
  renderRooms.forEach((room, idx) => {
    if (!room.polygon || room.polygon.length < 3) return;
    const pts = room.polygon.map(([x, y]) => `${tx(x)},${ty(y)}`).join(' ');
    const isFocused = focusSet.has(room.id);
    const fill = isFocused ? '#FEF3C7' : roomPalette[idx % roomPalette.length];
    const stroke = isFocused ? '#D946EF' : '#CBD5E1';
    const strokeW = isFocused ? 2.5 : 1;
    const dash = isFocused ? ' stroke-dasharray="6 3"' : '';
    parts.push(
      `<polygon points="${pts}" fill="${fill}" fill-opacity="${isFocused ? '0.55' : '0.72'}" stroke="${stroke}" stroke-width="${strokeW}"${dash}/>`
    );
  });
  parts.push(`</g>`);

  // 3. Demolished walls (faint dashed gray) + Active post-renovation walls
  parts.push(`<g data-layer="walls" stroke-linecap="square">`);
  for (const dw of proposal.demolished_walls || []) {
    if (!dw.segment || dw.segment.length < 2) continue;
    const [p1, p2] = dw.segment;
    parts.push(
      `<line x1="${tx(p1[0])}" y1="${ty(p1[1])}" x2="${tx(p2[0])}" y2="${ty(p2[1])}" stroke="#9CA3AF" stroke-width="2" stroke-dasharray="4 4"/>`
    );
  }
  const activeWalls = getActiveWallSegments(base, proposal, { includeNewWalls: true });
  for (const w of activeWalls) {
    const x1 = tx(w.start[0]);
    const y1 = ty(w.start[1]);
    const x2 = tx(w.end[0]);
    const y2 = ty(w.end[1]);
    const sw = Math.max(2.5, Math.min(10, ts(w.thickness || 150)));
    if (w.kind === 'new') {
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#0F766E" stroke-width="${sw}"/>`);
    } else if (w.is_load_bearing) {
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#111827" stroke-width="${sw}"/>`);
    } else {
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#334155" stroke-width="${sw}"/>`);
    }
  }
  parts.push(`</g>`);

  // 4. Active openings & door swing no-go zones
  const activeOpenings = getActiveOpenings(base, proposal);

  parts.push(`<g data-layer="openings">`);
  for (const resolved of activeOpenings) {
    const o = resolved.opening;
    const hw = resolved.hostWall;
    const len = Math.max(1, Math.hypot(hw.end[0] - hw.start[0], hw.end[1] - hw.start[1]));
    const ux = (hw.end[0] - hw.start[0]) / len;
    const uy = (hw.end[1] - hw.start[1]) / len;
    const p1x = hw.start[0] + ux * o.offset_from_start;
    const p1y = hw.start[1] + uy * o.offset_from_start;
    const p2x = hw.start[0] + ux * (o.offset_from_start + o.width);
    const p2y = hw.start[1] + uy * (o.offset_from_start + o.width);

    if (isWindowType(o.type)) {
      parts.push(
        `<line x1="${tx(p1x)}" y1="${ty(p1y)}" x2="${tx(p2x)}" y2="${ty(p2y)}" stroke="#06B6D4" stroke-width="5"/>`
      );
    } else {
      parts.push(
        `<line x1="${tx(p1x)}" y1="${ty(p1y)}" x2="${tx(p2x)}" y2="${ty(p2y)}" stroke="#DC2626" stroke-width="3"/>`
      );
      if (o.swing_dir) {
        const swing = buildDoorSwingGeometry(o, hw, 8);
        if (swing && swing.sectorPoints.length >= 3) {
          const pts = swing.sectorPoints.map(([sx, sy]) => `${tx(sx)},${ty(sy)}`).join(' ');
          parts.push(
            `<polygon points="${pts}" fill="#EF4444" fill-opacity="0.16" stroke="#DC2626" stroke-width="1" stroke-dasharray="3 2"/>`
          );
        }
      }
    }
  }
  parts.push(`</g>`);

  // 5. Furniture blocks (rotated OBBs + front-facing (+Y) indicator + labels)
  parts.push(`<g data-layer="furniture">`);
  for (const f of proposal.furniture_blocks || []) {
    const cx = tx(f.insert_point[0]);
    const cy = ty(f.insert_point[1]);
    const wPx = Math.max(4, ts(f.width || 600));
    const dPx = Math.max(4, ts(f.depth || 600));
    const isMust = f.requirement_level !== 'optional';
    const fill = isMust ? '#DBEAFE' : '#E0E7FF';
    const stroke = isMust ? '#1D4ED8' : '#6366F1';
    const label = shortenBlockLabel(f);

    parts.push(`<g transform="translate(${cx},${cy}) rotate(${+(f.rotation_deg || 0).toFixed(1)})">`);
    parts.push(
      `<rect x="${(-wPx / 2).toFixed(1)}" y="${(-dPx / 2).toFixed(1)}" width="${wPx.toFixed(1)}" height="${dPx.toFixed(1)}" fill="${fill}" fill-opacity="0.82" stroke="${stroke}" stroke-width="1.4" rx="1.5"/>`
    );
    // Front edge indicator (local +Y is the user-access front side)
    parts.push(
      `<line x1="${(-wPx * 0.36).toFixed(1)}" y1="${(dPx / 2 - 1.5).toFixed(1)}" x2="${(wPx * 0.36).toFixed(1)}" y2="${(dPx / 2 - 1.5).toFixed(1)}" stroke="#0284C7" stroke-width="2.2"/>`
    );
    parts.push(
      `<text x="0" y="3" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="7.5" font-weight="bold" fill="#1E3A8A">${escapeXml(label)}</text>`
    );
    parts.push(`</g>`);
  }
  parts.push(`</g>`);

  // 6. A* circulation trajectories
  const astarPaths =
    params.astarPaths ?? (postTopology ? deriveAStarOverlaysFromTopology(postTopology, proposal) : []);
  parts.push(`<g data-layer="astar_paths" fill="none">`);
  for (const path of astarPaths) {
    if (path.points.length < 2) continue;
    const pts = path.points.map(([x, y]) => `${tx(x)},${ty(y)}`).join(' ');
    if (path.blocked) {
      parts.push(
        `<polyline points="${pts}" stroke="#DC2626" stroke-width="2.4" stroke-dasharray="6 4" stroke-opacity="0.88"/>`
      );
    } else {
      parts.push(
        `<polyline points="${pts}" stroke="#10B981" stroke-width="2.2" stroke-dasharray="5 3" stroke-opacity="0.9"/>`
      );
      const start = path.points[0];
      const end = path.points[path.points.length - 1];
      parts.push(`<circle cx="${tx(start[0])}" cy="${ty(start[1])}" r="3" fill="#059669"/>`);
      parts.push(`<circle cx="${tx(end[0])}" cy="${ty(end[1])}" r="3" fill="#059669"/>`);
    }
  }
  parts.push(`</g>`);

  // 7. Sightlines & focal axes
  const sightlines = params.sightlines ?? deriveSightlineOverlays(proposal, postTopology);
  parts.push(`<g data-layer="sightlines">`);
  for (const ray of sightlines) {
    const x1 = tx(ray.from[0]);
    const y1 = ty(ray.from[1]);
    const x2 = tx(ray.to[0]);
    const y2 = ty(ray.to[1]);
    if (ray.kind === 'focal_axis') {
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#2563EB" stroke-width="1.8" stroke-dasharray="4 2" marker-end="url(#diag-arrow-blue)"/>`
      );
    } else {
      parts.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#8B5CF6" stroke-width="1.3" stroke-dasharray="3 3" stroke-opacity="0.75" marker-end="url(#diag-arrow-purple)"/>`
      );
    }
  }
  parts.push(`</g>`);

  // 8. Red (hard_conflicts) & Orange (tight_warnings) diagnostic highlights
  parts.push(`<g data-layer="conflicts" font-family="Arial, Helvetica, sans-serif">`);
  const hardConflicts = auditReport?.hard_conflicts || [];
  const tightWarnings = auditReport?.tight_warnings || [];

  for (const c of tightWarnings) {
    const cx = tx(c.focus_point[0]);
    const cy = ty(c.focus_point[1]);
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="14" fill="#F97316" fill-opacity="0.18" stroke="#EA580C" stroke-width="2" stroke-dasharray="4 2"/>`
    );
    if (c.dimension_line) {
      const x1 = tx(c.dimension_line.p1[0]);
      const y1 = ty(c.dimension_line.p1[1]);
      const x2 = tx(c.dimension_line.p2[0]);
      const y2 = ty(c.dimension_line.p2[1]);
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#EA580C" stroke-width="1.8"/>`);
    }
    const tag = `TIGHT ${c.rule_code}${c.actual_mm !== undefined ? ` ${Math.round(c.actual_mm)}mm` : ''}`;
    parts.push(
      `<rect x="${cx - 38}" y="${cy - 24}" width="76" height="12" rx="2" fill="#FFF7ED" stroke="#EA580C" stroke-width="0.8"/>`
    );
    parts.push(
      `<text x="${cx}" y="${cy - 15}" text-anchor="middle" font-size="7.5" font-weight="bold" fill="#C2410C">${escapeXml(tag)}</text>`
    );
  }

  for (const c of hardConflicts) {
    const cx = tx(c.focus_point[0]);
    const cy = ty(c.focus_point[1]);
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="16" fill="#EF4444" fill-opacity="0.24" stroke="#DC2626" stroke-width="2.4"/>`
    );
    parts.push(
      `<line x1="${cx - 6}" y1="${cy - 6}" x2="${cx + 6}" y2="${cy + 6}" stroke="#DC2626" stroke-width="2"/>`
    );
    parts.push(
      `<line x1="${cx + 6}" y1="${cy - 6}" x2="${cx - 6}" y2="${cy + 6}" stroke="#DC2626" stroke-width="2"/>`
    );
    if (c.dimension_line) {
      const x1 = tx(c.dimension_line.p1[0]);
      const y1 = ty(c.dimension_line.p1[1]);
      const x2 = tx(c.dimension_line.p2[0]);
      const y2 = ty(c.dimension_line.p2[1]);
      parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#DC2626" stroke-width="2.2"/>`);
    }
    const tag = `HARD ${c.rule_code}${c.actual_mm !== undefined ? ` ${Math.round(c.actual_mm)}mm` : ''}`;
    parts.push(
      `<rect x="${cx - 42}" y="${cy - 27}" width="84" height="13" rx="2" fill="#FEF2F2" stroke="#DC2626" stroke-width="1"/>`
    );
    parts.push(
      `<text x="${cx}" y="${cy - 18}" text-anchor="middle" font-size="8" font-weight="bold" fill="#991B1B">${escapeXml(tag)}</text>`
    );
  }
  parts.push(`</g>`);

  // 9. Room labels on top
  parts.push(`<g data-layer="room_labels" font-family="Arial, Helvetica, sans-serif">`);
  for (const room of renderRooms) {
    if (!room.polygon || room.polygon.length < 3) continue;
    const [cx, cy] = polygonCentroidSimple(room.polygon);
    const isFocused = focusSet.has(room.id);
    const text = isFocused ? `${room.id} [FOCUS]` : room.id;
    parts.push(
      `<rect x="${tx(cx) - 26}" y="${ty(cy) - 8}" width="52" height="14" rx="3" fill="#FFFFFF" fill-opacity="0.82"/>`
    );
    parts.push(
      `<text x="${tx(cx)}" y="${ty(cy) + 2}" text-anchor="middle" font-size="9.5" font-weight="bold" fill="${isFocused ? '#A21CAF' : '#334155'}">${escapeXml(text)}</text>`
    );
  }
  parts.push(`</g>`);

  // 10. Diagnostic Legend & Score Header
  const scoreSummary = auditReport
    ? `Score=${auditReport.scores.overall}/100 | Hard=${hardConflicts.length} | Tight=${tightWarnings.length}`
    : `Blocks=${(proposal.furniture_blocks || []).length}`;
  parts.push(
    `<text x="${marginLeft}" y="22" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="bold" fill="#0F172A">${escapeXml(`V2 Diagnostic Plan — ${scoreSummary}`)}</text>`
  );
  const legendText =
    'BlueBox=Furniture(CyanBar=Front+Y) | GreenDash=A*Path | BlueArrow=FocalAxis | PurpleArrow=PortalSight | RedRing=HardConflict | OrangeRing=TightWarn';
  parts.push(
    `<text x="${marginLeft}" y="${height - 16}" font-family="Arial, Helvetica, sans-serif" font-size="9.5" fill="#374151">${escapeXml(legendText)}</text>`
  );

  parts.push(`</svg>`);
  return { svg: parts.join('\n'), width, height };
}

export async function renderDiagnosticPlanPng(
  params: RenderDiagnosticPlanParams
): Promise<RenderedGridImage> {
  const { svg, width, height } = buildDiagnosticPlanSvg(params);
  const buf = await sharp(Buffer.from(svg, 'utf8')).png({ compressionLevel: 8 }).toBuffer();
  return {
    base64: buf.toString('base64'),
    mimeType: 'image/png',
    width,
    height,
  };
}
