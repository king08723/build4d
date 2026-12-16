import sharp from 'sharp';
import type {
  BaseStructure,
  Opening,
  Point2D,
} from '../../shared/bimSchema';
import { buildDoorKeepOutZones } from '../../lib/ergonomicSolver';
import { buildDoorSwingGeometry } from '../../lib/rules/geometry2d';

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
