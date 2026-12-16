import type { BimDocument, DesignProposal, FurnitureBlock, Point2D } from '../../shared/bimSchema';
import { getBlockDefinition } from '../../shared/cadBlocks';
import { getActiveOpenings, getActiveWallSegments } from '../../lib/wallGeometry';

export interface ConstraintAssetsBundle {
  widthPx: number;
  heightPx: number;
  aspectRatio: '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16';
  structureBaseBase64: string;
  structureBaseMimeType: 'image/png';
  structureMaskBase64: string;
  structureMaskMimeType: 'image/png';
  zoningGuideBase64: string;
  zoningGuideMimeType: 'image/png';
  compositeGuideBase64: string;
  compositeGuideMimeType: 'image/png';
  previewDataUrl: string;
  worldBoundsMm: { minX: number; minY: number; maxX: number; maxY: number };
  worldToPixel: { scalePxPerMm: number; offsetX: number; offsetY: number };
}

function mapDimensionsToAspectRatio(
  w: number,
  h: number
): '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16' {
  const r = w / Math.max(1, h);
  if (r >= 1.55) return '16:9';
  if (r >= 1.38) return '3:2';
  if (r >= 1.15) return '4:3';
  if (r >= 0.85) return '1:1';
  if (r >= 0.65) return '3:4';
  return '9:16';
}

function shortEnglishFurnitureTag(fb: FurnitureBlock): string {
  const name = (fb.block_name || '').toUpperCase();
  const def = getBlockDefinition(fb.block_name);
  if (name.includes('SOFA_L')) return 'L-SOFA';
  if (name.includes('SOFA')) return 'SOFA';
  if (name.includes('COFFEE')) return 'TABLE';
  if (name.includes('TV')) return 'TV UNIT';
  if (name.includes('DINING')) return 'DINING';
  if (name.includes('SIDEBOARD')) return 'SIDEBOARD';
  if (name.includes('BED_1800')) return 'KING BED';
  if (name.includes('BED_1500')) return 'QUEEN BED';
  if (name.includes('BED_1200')) return 'SINGLE BED';
  if (name.includes('BED')) return 'BED';
  if (name.includes('NIGHTSTAND')) return 'NIGHTSTAND';
  if (name.includes('WARDROBE')) return 'WARDROBE';
  if (name.includes('DESK')) return 'DESK';
  if (name.includes('CHAIR')) return 'CHAIR';
  if (name.includes('TOILET')) return 'TOILET';
  if (name.includes('VANITY')) return 'VANITY';
  if (name.includes('SHOWER')) return 'SHOWER';
  if (name.includes('TUB')) return 'BATHTUB';
  if (name.includes('WASHER')) return 'WASHER';
  if (name.includes('FRIDGE')) return 'FRIDGE';
  if (name.includes('STOVE') || name.includes('KITCHEN') || name.includes('COUNTER')) return 'KITCHEN';
  if (name.includes('SINK')) return 'SINK';
  if (name.includes('SHOE')) return 'SHOE CAB';
  if (name.includes('ISLAND')) return 'ISLAND';
  if (def?.category === 'living') return 'LIVING';
  if (def?.category === 'dining') return 'DINING';
  if (def?.category === 'bedroom') return 'BEDROOM';
  if (def?.category === 'kitchen') return 'KITCHEN';
  if (def?.category === 'bath') return 'BATH';
  if (def?.category === 'study') return 'STUDY';
  return 'FURNITURE';
}

function zoneColorForFurniture(fb: FurnitureBlock): { fill: string; stroke: string } {
  const def = getBlockDefinition(fb.block_name);
  const name = (fb.block_name || '').toUpperCase();
  if (name.includes('WARDROBE') || name.includes('CABINET') || name.includes('SHOE') || name.includes('SIDEBOARD')) {
    return { fill: '#A855F7', stroke: '#6B21A8' }; // Purple for built-in cabinetry
  }
  switch (def?.category) {
    case 'living':
      return { fill: '#F97316', stroke: '#C2410C' }; // Warm orange
    case 'dining':
      return { fill: '#EAB308', stroke: '#A16207' }; // Amber yellow
    case 'bedroom':
      return { fill: '#3B82F6', stroke: '#1D4ED8' }; // Royal blue
    case 'kitchen':
      return { fill: '#06B6D4', stroke: '#0E7490' }; // Cyan
    case 'bath':
      return { fill: '#10B981', stroke: '#047857' }; // Mint emerald
    case 'study':
      return { fill: '#6366F1', stroke: '#4338CA' }; // Indigo
    default:
      return { fill: '#64748B', stroke: '#334155' }; // Slate
  }
}

/**
 * Renders 100% pixel-aligned semantic constraint assets directly from the calibrated
 * `BimDocument` (SSOT) and selected `DesignProposal` using SVG -> sharp PNG rasterization.
 */
export async function renderConstraintAssetsFromBim(params: {
  document: BimDocument;
  proposal: DesignProposal;
  targetLongEdgePx?: number;
}): Promise<ConstraintAssetsBundle> {
  const { document, proposal } = params;
  const targetLongEdge = Math.max(1024, Math.min(2048, params.targetLongEdgePx ?? 2048));
  const padPx = Math.round(targetLongEdge * 0.04);

  const wallSegs = getActiveWallSegments(document.base_structure, proposal, {
    includeNewWalls: true,
  });
  const activeOpenings = getActiveOpenings(document.base_structure, proposal, {
    includeNewOpenings: true,
  });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const expand = (pt: Point2D, extra = 0) => {
    if (pt[0] - extra < minX) minX = pt[0] - extra;
    if (pt[1] - extra < minY) minY = pt[1] - extra;
    if (pt[0] + extra > maxX) maxX = pt[0] + extra;
    if (pt[1] + extra > maxY) maxY = pt[1] + extra;
  };

  for (const w of wallSegs) {
    const ht = (w.thickness || 180) / 2;
    expand(w.start, ht);
    expand(w.end, ht);
  }
  for (const r of document.base_structure.rooms || []) {
    for (const pt of r.polygon || []) expand(pt, 0);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10000;
    maxY = 8000;
  }

  const worldW = Math.max(1000, maxX - minX);
  const worldH = Math.max(1000, maxY - minY);
  const innerLong = targetLongEdge - padPx * 2;
  const scale = innerLong / Math.max(worldW, worldH);
  const widthPx = Math.max(512, Math.round(worldW * scale) + padPx * 2);
  const heightPx = Math.max(512, Math.round(worldH * scale) + padPx * 2);

  const toPxX = (wx: number) => (wx - minX) * scale + padPx;
  const toPxY = (wy: number) => (wy - minY) * scale + padPx;
  const toPx = (pt: Point2D): [number, number] => [toPxX(pt[0]), toPxY(pt[1])];

  // 1. Structural walls SVG fragments
  const baseWallLines: string[] = [];
  const maskWallLines: string[] = [];

  for (const w of wallSegs) {
    const [x1, y1] = toPx(w.start);
    const [x2, y2] = toPx(w.end);
    const strokeW = Math.max(4, w.thickness * scale);
    baseWallLines.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#222222" stroke-width="${strokeW.toFixed(1)}" stroke-linecap="square"/>`
    );
    if (w.is_load_bearing) {
      // Inflate locked load-bearing mask by +12px for structural protection margin
      maskWallLines.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#FFFFFF" stroke-width="${(strokeW + 12).toFixed(1)}" stroke-linecap="square"/>`
      );
    }
  }

  // 2. Carve openings in white and draw clean door/window symbols
  const openingElements: string[] = [];
  const maskOpeningElements: string[] = [];

  for (const { opening, hostWall } of activeOpenings) {
    const dx = hostWall.end[0] - hostWall.start[0];
    const dy = hostWall.end[1] - hostWall.start[1];
    const wallLen = Math.hypot(dx, dy);
    if (wallLen < 10) continue;

    const ux = dx / wallLen;
    const uy = dy / wallLen;
    // Perpendicular normal (pointing clockwise / inward-right)
    const nx = -uy;
    const ny = ux;

    const s0Mm = Math.max(0, opening.offset_from_start);
    const s1Mm = Math.min(wallLen, s0Mm + opening.width);
    if (s1Mm - s0Mm < 50) continue;

    const p0: Point2D = [hostWall.start[0] + ux * s0Mm, hostWall.start[1] + uy * s0Mm];
    const p1: Point2D = [hostWall.start[0] + ux * s1Mm, hostWall.start[1] + uy * s1Mm];
    const [ax, ay] = toPx(p0);
    const [bx, by] = toPx(p1);
    const thickPx = Math.max(5, hostWall.thickness * scale + 2);
    const openPx = Math.hypot(bx - ax, by - ay);

    // Punch white gap through wall
    openingElements.push(
      `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#FFFFFF" stroke-width="${thickPx.toFixed(1)}" stroke-linecap="butt"/>`
    );

    const isWindow =
      opening.type === 'window' || opening.type === 'bay_window' || opening.type === 'french_window';
    const isSliding = opening.type === 'sliding_door';

    if (isWindow) {
      // Triple-line architectural window glazing symbol
      const off = Math.max(2, thickPx * 0.28);
      openingElements.push(
        `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#222222" stroke-width="1.8"/>`,
        `<line x1="${(ax + nx * off).toFixed(1)}" y1="${(ay + ny * off).toFixed(1)}" x2="${(bx + nx * off).toFixed(1)}" y2="${(by + ny * off).toFixed(1)}" stroke="#222222" stroke-width="1.4"/>`,
        `<line x1="${(ax - nx * off).toFixed(1)}" y1="${(ay - ny * off).toFixed(1)}" x2="${(bx - nx * off).toFixed(1)}" y2="${(by - ny * off).toFixed(1)}" stroke="#222222" stroke-width="1.4"/>`
      );
      // Lock exterior windows & bay windows in structure_mask
      maskOpeningElements.push(
        `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#FFFFFF" stroke-width="${(thickPx + 10).toFixed(1)}" stroke-linecap="butt"/>`
      );
    } else if (isSliding) {
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const off = Math.max(2.5, thickPx * 0.18);
      openingElements.push(
        `<line x1="${(ax + nx * off).toFixed(1)}" y1="${(ay + ny * off).toFixed(1)}" x2="${(mx + nx * off + (bx - ax) * 0.08).toFixed(1)}" y2="${(my + ny * off + (by - ay) * 0.08).toFixed(1)}" stroke="#222222" stroke-width="2.5"/>`,
        `<line x1="${(mx - nx * off - (bx - ax) * 0.08).toFixed(1)}" y1="${(my - ny * off - (by - ay) * 0.08).toFixed(1)}" x2="${(bx - nx * off).toFixed(1)}" y2="${(by - ny * off).toFixed(1)}" stroke="#222222" stroke-width="2.5"/>`
      );
    } else {
      // Hinged door + 90° quarter-circle swing arc
      const dir = opening.swing_dir || 'left_in';
      const hingeAtB = dir.startsWith('right');
      const flipNormal = dir.endsWith('out') ? -1 : 1;
      const hx = hingeAtB ? bx : ax;
      const hy = hingeAtB ? by : ay;
      const latchX = hingeAtB ? ax : bx;
      const latchY = hingeAtB ? ay : by;
      const tipX = hx + nx * flipNormal * openPx;
      const tipY = hy + ny * flipNormal * openPx;

      // Cross product determines SVG arc sweep flag
      const crossZ = (latchX - hx) * (tipY - hy) - (latchY - hy) * (tipX - hx);
      const sweepFlag = crossZ >= 0 ? 1 : 0;

      openingElements.push(
        `<line x1="${hx.toFixed(1)}" y1="${hy.toFixed(1)}" x2="${tipX.toFixed(1)}" y2="${tipY.toFixed(1)}" stroke="#222222" stroke-width="2.6" stroke-linecap="round"/>`,
        `<path d="M ${latchX.toFixed(1)} ${latchY.toFixed(1)} A ${openPx.toFixed(1)} ${openPx.toFixed(1)} 0 0 ${sweepFlag} ${tipX.toFixed(1)} ${tipY.toFixed(1)}" fill="none" stroke="#555555" stroke-width="1.5" stroke-dasharray="5,4"/>`
      );
      if (opening.type === 'entry_door') {
        maskOpeningElements.push(
          `<line x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}" stroke="#FFFFFF" stroke-width="${(thickPx + 8).toFixed(1)}"/>`
        );
      }
    }
  }

  // 3. Fixed MEP shafts/flues (locked in both structure_base and structure_mask)
  const mepElements: string[] = [];
  const maskMepElements: string[] = [];
  for (const m of document.base_structure.mep_nodes || []) {
    if (m.is_suggested_ghost) continue;
    if (m.type !== 'flue' && m.type !== 'sewage_stack' && m.type !== 'water_riser') continue;
    const [cx, cy] = toPx(m.center);
    const half = Math.max(8, (m.radius || 160) * scale);
    const x0 = cx - half;
    const y0 = cy - half;
    const side = half * 2;
    mepElements.push(
      `<rect x="${x0.toFixed(1)}" y="${y0.toFixed(1)}" width="${side.toFixed(1)}" height="${side.toFixed(1)}" fill="#222222" stroke="#111111" stroke-width="2"/>`,
      `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${(x0 + side).toFixed(1)}" y2="${(y0 + side).toFixed(1)}" stroke="#FFFFFF" stroke-width="1.5"/>`,
      `<line x1="${(x0 + side).toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x0.toFixed(1)}" y2="${(y0 + side).toFixed(1)}" stroke="#FFFFFF" stroke-width="1.5"/>`
    );
    maskMepElements.push(
      `<rect x="${(x0 - 6).toFixed(1)}" y="${(y0 - 6).toFixed(1)}" width="${(side + 12).toFixed(1)}" height="${(side + 12).toFixed(1)}" fill="#FFFFFF"/>`
    );
  }

  // 4. Zoning guide blocks from proposal.furniture_blocks (translucent color boxes + front orientation + English tag)
  const zoningElements: string[] = [];
  for (const fb of proposal.furniture_blocks || []) {
    const [cx, cy] = toPx(fb.insert_point);
    const wPx = Math.max(18, fb.width * scale);
    const dPx = Math.max(18, fb.depth * scale);
    const rot = Number(fb.rotation_deg) || 0;
    const { fill, stroke } = zoneColorForFurniture(fb);
    const tag = shortEnglishFurnitureTag(fb);
    const fontSize = Math.max(10, Math.min(20, Math.round(Math.min(wPx, dPx) * 0.24)));

    zoningElements.push(
      `<g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) rotate(${rot.toFixed(1)})">
        <rect x="${(-wPx / 2).toFixed(1)}" y="${(-dPx / 2).toFixed(1)}" width="${wPx.toFixed(1)}" height="${dPx.toFixed(1)}" rx="3" fill="${fill}" fill-opacity="0.42" stroke="${stroke}" stroke-width="2.5"/>
        <line x1="${(-wPx * 0.38).toFixed(1)}" y1="${(dPx / 2 - 2).toFixed(1)}" x2="${(wPx * 0.38).toFixed(1)}" y2="${(dPx / 2 - 2).toFixed(1)}" stroke="${stroke}" stroke-width="4.5" stroke-linecap="round"/>
        <text x="0" y="${(fontSize * 0.35).toFixed(1)}" text-anchor="middle" font-family="DejaVu Sans, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#0F172A">${tag}</text>
      </g>`
    );
  }

  const structureBaseSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
  <rect x="0" y="0" width="${widthPx}" height="${heightPx}" fill="#FFFFFF"/>
  ${baseWallLines.join('\n  ')}
  ${openingElements.join('\n  ')}
  ${mepElements.join('\n  ')}
</svg>`;

  const structureMaskSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
  <rect x="0" y="0" width="${widthPx}" height="${heightPx}" fill="#000000"/>
  ${maskWallLines.join('\n  ')}
  ${maskOpeningElements.join('\n  ')}
  ${maskMepElements.join('\n  ')}
</svg>`;

  const zoningGuideSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}" viewBox="0 0 ${widthPx} ${heightPx}">
  <rect x="0" y="0" width="${widthPx}" height="${heightPx}" fill="#FFFFFF"/>
  ${zoningElements.join('\n  ')}
  ${baseWallLines.join('\n  ')}
  ${openingElements.join('\n  ')}
  ${mepElements.join('\n  ')}
</svg>`;

  const sharpMod = await import('sharp');
  const sharp = sharpMod.default;

  const [baseBuf, maskBuf, zoningBuf] = await Promise.all([
    sharp(Buffer.from(structureBaseSvg)).png().toBuffer(),
    sharp(Buffer.from(structureMaskSvg)).png().toBuffer(),
    sharp(Buffer.from(zoningGuideSvg)).png().toBuffer(),
  ]);

  const previewBuf = await sharp(zoningBuf)
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();

  const zoningBase64 = zoningBuf.toString('base64');

  return {
    widthPx,
    heightPx,
    aspectRatio: mapDimensionsToAspectRatio(widthPx, heightPx),
    structureBaseBase64: baseBuf.toString('base64'),
    structureBaseMimeType: 'image/png',
    structureMaskBase64: maskBuf.toString('base64'),
    structureMaskMimeType: 'image/png',
    zoningGuideBase64: zoningBase64,
    zoningGuideMimeType: 'image/png',
    compositeGuideBase64: zoningBase64,
    compositeGuideMimeType: 'image/png',
    previewDataUrl: `data:image/jpeg;base64,${previewBuf.toString('base64')}`,
    worldBoundsMm: { minX, minY, maxX, maxY },
    worldToPixel: {
      scalePxPerMm: Number(scale.toFixed(6)),
      offsetX: Math.round(padPx - minX * scale),
      offsetY: Math.round(padPx - minY * scale),
    },
  };
}
