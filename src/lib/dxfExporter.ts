import {
  CAD_LAYERS,
  MEP_POINT_META,
  type BimDocument,
  type DesignProposal,
  type ExportSheetId,
  type LuminaireKind,
  type Opening,
  type Point2D,
  type ProposalMepPointKind,
  type Wall,
  polygonAreaM2,
  polygonCentroid,
  wallLengthMm,
} from '../shared/bimSchema';
import { CAD_BLOCK_LIBRARY, getBlockDefinition } from '../shared/cadBlocks';
import { enrichProposalWithConstructionPlans } from './constructionSync';
import {
  getActiveWallSegments,
  getDemolishedWallSegments,
  isOpeningDemolished,
} from './wallGeometry';

/**
 * Industrial-Grade AutoCAD DXF (AC1009 / R12 universal ASCII) Exporter.
 * Generates up to 8 side-by-side standard residential construction drawings:
 *   A-01 原始结构图 (Original Structure)
 *   A-02 墙体拆除图 (Demolition Plan)
 *   A-03 新建墙体图 (New Construction Plan)
 *   A-04 平面布置图 (Furniture Layout Plan)
 *   A-05 水电点位图 (Electrical & Plumbing MEP Plan)
 *   A-06 天花吊顶标高图 (Reflected Ceiling Elevation, HVAC & Curtain Pelmets)
 *   A-07 灯位与灯控回路图 (Lighting Fixtures & 1-Way/2-Way Switching Circuits)
 *   A-08 地面铺贴图 (Floor Paving Finish Grids, Optimal Start Points & Threshold Stones)
 */
class DxfWriter {
  private lines: string[] = [];

  pair(code: number, value: string | number) {
    this.lines.push(String(code));
    if (typeof value === 'number') {
      this.lines.push(Number.isFinite(value) ? Number(value.toFixed(3)).toString() : '0');
    } else {
      this.lines.push(value ?? '');
    }
  }

  line(layer: string, x1: number, y1: number, x2: number, y2: number) {
    this.pair(0, 'LINE');
    this.pair(8, layer);
    this.pair(10, x1);
    this.pair(20, y1);
    this.pair(30, 0);
    this.pair(11, x2);
    this.pair(21, y2);
    this.pair(31, 0);
  }

  polyline(layer: string, pts: Point2D[], closed = true) {
    if (pts.length < 2) return;
    for (let i = 0; i < pts.length - 1; i++) {
      this.line(layer, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    }
    if (closed && pts.length >= 3) {
      this.line(layer, pts[pts.length - 1][0], pts[pts.length - 1][1], pts[0][0], pts[0][1]);
    }
  }

  rect(layer: string, x: number, y: number, w: number, h: number) {
    this.line(layer, x, y, x + w, y);
    this.line(layer, x + w, y, x + w, y + h);
    this.line(layer, x + w, y + h, x, y + h);
    this.line(layer, x, y + h, x, y);
  }

  solidQuad(layer: string, p1: Point2D, p2: Point2D, p3: Point2D, p4: Point2D) {
    this.pair(0, 'SOLID');
    this.pair(8, layer);
    this.pair(10, p1[0]);
    this.pair(20, p1[1]);
    this.pair(30, 0);
    this.pair(11, p2[0]);
    this.pair(21, p2[1]);
    this.pair(31, 0);
    this.pair(12, p4[0]);
    this.pair(22, p4[1]);
    this.pair(32, 0);
    this.pair(13, p3[0]);
    this.pair(23, p3[1]);
    this.pair(33, 0);
  }

  circle(layer: string, cx: number, cy: number, r: number) {
    this.pair(0, 'CIRCLE');
    this.pair(8, layer);
    this.pair(10, cx);
    this.pair(20, cy);
    this.pair(30, 0);
    this.pair(40, r);
  }

  arc(layer: string, cx: number, cy: number, r: number, startDeg: number, endDeg: number) {
    this.pair(0, 'ARC');
    this.pair(8, layer);
    this.pair(10, cx);
    this.pair(20, cy);
    this.pair(30, 0);
    this.pair(40, r);
    this.pair(50, startDeg);
    this.pair(51, endDeg);
  }

  quadBezierApprox(layer: string, p0: Point2D, p1: Point2D, p2: Point2D, steps = 10) {
    let prev = p0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const cur: Point2D = [
        omt * omt * p0[0] + 2 * omt * t * p1[0] + t * t * p2[0],
        omt * omt * p0[1] + 2 * omt * t * p1[1] + t * t * p2[1],
      ];
      this.line(layer, prev[0], prev[1], cur[0], cur[1]);
      prev = cur;
    }
  }

  text(layer: string, x: number, y: number, height: number, content: string, rotationDeg = 0) {
    this.pair(0, 'TEXT');
    this.pair(8, layer);
    this.pair(10, x);
    this.pair(20, y);
    this.pair(30, 0);
    this.pair(40, height);
    this.pair(1, content);
    if (rotationDeg !== 0) {
      this.pair(50, rotationDeg);
    }
  }

  insert(
    layer: string,
    blockName: string,
    x: number,
    y: number,
    scaleX = 1,
    scaleY = 1,
    rotationDeg = 0
  ) {
    this.pair(0, 'INSERT');
    this.pair(8, layer);
    this.pair(2, blockName);
    this.pair(10, x);
    this.pair(20, y);
    this.pair(30, 0);
    this.pair(41, scaleX);
    this.pair(42, scaleY);
    this.pair(43, 1);
    this.pair(50, rotationDeg);
  }

  toString(): string {
    return this.lines.join('\r\n') + '\r\n';
  }
}

function wallQuadCad(start: Point2D, end: Point2D, thickness: number): [Point2D, Point2D, Point2D, Point2D] {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (thickness / 2);
  const ny = (dx / len) * (thickness / 2);
  return [
    [start[0] + nx, start[1] + ny],
    [end[0] + nx, end[1] + ny],
    [end[0] - nx, end[1] - ny],
    [start[0] - nx, start[1] - ny],
  ];
}

function drawAnsi31HatchInWall(
  w: DxfWriter,
  layer: string,
  start: Point2D,
  end: Point2D,
  thickness: number
) {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < 40) return;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const halfT = thickness / 2;
  const step = Math.max(90, thickness * 0.9);
  for (let d = 0; d < len - halfT; d += step) {
    const p1x = start[0] + ux * d - nx * halfT;
    const p1y = start[1] + uy * d - ny * halfT;
    const d2 = Math.min(len, d + thickness);
    const p2x = start[0] + ux * d2 + nx * halfT;
    const p2y = start[1] + uy * d2 + ny * halfT;
    w.line(layer, p1x, p1y, p2x, p2y);
  }
}

/** Clips an infinite horizontal or vertical line against a 2D polygon and returns interior segments */
function clipHorizontalLineToPolygon(y: number, poly: Point2D[]): [number, number][] {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
      const t = (y - a[1]) / (b[1] - a[1]);
      xs.push(a[0] + t * (b[0] - a[0]));
    }
  }
  xs.sort((a, b) => a - b);
  const segs: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > 20) segs.push([xs[i], xs[i + 1]]);
  }
  return segs;
}

function clipVerticalLineToPolygon(x: number, poly: Point2D[]): [number, number][] {
  const ys: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((a[0] <= x && b[0] > x) || (b[0] <= x && a[0] > x)) {
      const t = (x - a[0]) / (b[0] - a[0]);
      ys.push(a[1] + t * (b[1] - a[1]));
    }
  }
  ys.sort((a, b) => a - b);
  const segs: [number, number][] = [];
  for (let i = 0; i + 1 < ys.length; i += 2) {
    if (ys[i + 1] - ys[i] > 20) segs.push([ys[i], ys[i + 1]]);
  }
  return segs;
}

export interface DxfExportAuditSummary {
  redCount: number;
  yellowActiveCount: number;
  yellowWaivedCount: number;
}

export interface DxfExportOptions {
  sheets: ExportSheetId[];
  includeDimensions: boolean;
  includeRoomTags: boolean;
  includeTitleBlocks: boolean;
  auditSummary?: DxfExportAuditSummary;
}

export const DEFAULT_DXF_OPTIONS: DxfExportOptions = {
  sheets: ['original', 'demolition', 'construction', 'layout', 'mep', 'ceiling', 'lighting', 'paving'],
  includeDimensions: true,
  includeRoomTags: true,
  includeTitleBlocks: true,
};

export function exportBimToDxf(
  doc: BimDocument,
  proposalInput: DesignProposal | null,
  options: DxfExportOptions = DEFAULT_DXF_OPTIONS
): string {
  // Ensure A-05~A-08 plans are computed if exporting them
  const proposal =
    proposalInput && (!proposalInput.ceiling_plan || !proposalInput.paving_plan)
      ? enrichProposalWithConstructionPlans(doc.meta, doc.base_structure, proposalInput, {
          preserveManualMep: true,
        }).proposal
      : proposalInput;

  const dxf = new DxfWriter();
  const base = doc.base_structure;

  let maxX = 10000;
  let maxY = 8000;
  for (const wall of base.walls) {
    maxX = Math.max(maxX, wall.start[0], wall.end[0]);
    maxY = Math.max(maxY, wall.start[1], wall.end[1]);
  }

  const toCad = (pt: Point2D, offsetX: number): Point2D => [pt[0] + offsetX, maxY - pt[1]];

  // 1. HEADER SECTION
  dxf.pair(0, 'SECTION');
  dxf.pair(2, 'HEADER');
  dxf.pair(9, '$ACADVER');
  dxf.pair(1, 'AC1009');
  dxf.pair(9, '$INSUNITS');
  dxf.pair(70, 4);
  dxf.pair(9, '$MEASUREMENT');
  dxf.pair(70, 1);
  dxf.pair(0, 'ENDSEC');

  // 2. TABLES SECTION (LTYPE + LAYER)
  dxf.pair(0, 'SECTION');
  dxf.pair(2, 'TABLES');

  dxf.pair(0, 'TABLE');
  dxf.pair(2, 'LTYPE');
  dxf.pair(70, 2);

  dxf.pair(0, 'LTYPE');
  dxf.pair(2, 'CONTINUOUS');
  dxf.pair(70, 0);
  dxf.pair(3, 'Solid line');
  dxf.pair(72, 65);
  dxf.pair(73, 0);
  dxf.pair(40, 0);

  dxf.pair(0, 'LTYPE');
  dxf.pair(2, 'DASHED');
  dxf.pair(70, 0);
  dxf.pair(3, 'Dashed __ __ __');
  dxf.pair(72, 65);
  dxf.pair(73, 2);
  dxf.pair(40, 220);
  dxf.pair(49, 140);
  dxf.pair(49, -80);

  dxf.pair(0, 'ENDTAB');

  dxf.pair(0, 'TABLE');
  dxf.pair(2, 'LAYER');
  dxf.pair(70, CAD_LAYERS.length + 1);

  dxf.pair(0, 'LAYER');
  dxf.pair(2, '0');
  dxf.pair(70, 0);
  dxf.pair(62, 7);
  dxf.pair(6, 'CONTINUOUS');

  for (const layer of CAD_LAYERS) {
    dxf.pair(0, 'LAYER');
    dxf.pair(2, layer.id);
    dxf.pair(70, layer.lockedByDefault ? 4 : 0);
    dxf.pair(62, layer.aciColor);
    dxf.pair(6, layer.linetype);
  }
  dxf.pair(0, 'ENDTAB');
  dxf.pair(0, 'ENDSEC');

  // 3. BLOCKS SECTION
  dxf.pair(0, 'SECTION');
  dxf.pair(2, 'BLOCKS');

  const defineBlock = (name: string, drawFn: () => void) => {
    dxf.pair(0, 'BLOCK');
    dxf.pair(8, '0');
    dxf.pair(2, name);
    dxf.pair(70, 0);
    dxf.pair(10, 0);
    dxf.pair(20, 0);
    dxf.pair(30, 0);
    drawFn();
    dxf.pair(0, 'ENDBLK');
  };

  for (const def of Object.values(CAD_BLOCK_LIBRARY)) {
    defineBlock(def.block_name, () => {
      const bw = def.defaultWidth;
      const bd = def.defaultDepth;
      const minDim = Math.min(bw, bd);
      for (const prim of def.primitives) {
        if (prim.kind === 'rect') {
          dxf.rect('0', prim.x * bw, -(prim.y + prim.h) * bd, prim.w * bw, prim.h * bd);
        } else if (prim.kind === 'line') {
          dxf.line('0', prim.x1 * bw, -prim.y1 * bd, prim.x2 * bw, -prim.y2 * bd);
        } else if (prim.kind === 'circle') {
          dxf.circle('0', prim.cx * bw, -prim.cy * bd, prim.r * minDim);
        } else if (prim.kind === 'arc') {
          dxf.arc('0', prim.cx * bw, -prim.cy * bd, prim.r * minDim, prim.startDeg, prim.endDeg);
        }
      }
    });
  }

  defineBlock('BLK_DOOR_SWING', () => {
    dxf.rect('0', 0, 0, 45, 1000);
    dxf.arc('0', 0, 0, 1000, 0, 90);
    dxf.line('0', 0, -100, 0, 100);
    dxf.line('0', 1000, -100, 1000, 100);
  });

  defineBlock('BLK_WINDOW_STD', () => {
    dxf.rect('0', 0, -100, 1000, 200);
    dxf.line('0', 0, -30, 1000, -30);
    dxf.line('0', 0, 30, 1000, 30);
  });

  defineBlock('BLK_SEWAGE_STACK', () => {
    dxf.circle('0', 0, 0, 55);
    dxf.line('0', -55, 0, 55, 0);
    dxf.line('0', 0, -55, 0, 55);
  });

  defineBlock('BLK_FLUE_SHAFT', () => {
    dxf.rect('0', -170, -170, 340, 340);
    dxf.line('0', -170, -170, 170, 170);
    dxf.line('0', 170, -170, -170, 170);
  });

  defineBlock('BLK_NORTH_ARROW', () => {
    dxf.circle('0', 0, 0, 240);
    dxf.line('0', 0, -240, 0, 300);
    dxf.line('0', 0, 300, -110, 60);
    dxf.line('0', 0, 300, 110, 60);
    dxf.text('0', -60, 340, 160, 'N');
  });

  // MEP Blocks
  defineBlock('BLK_MEP_SOCKET', () => {
    dxf.arc('0', 0, 0, 75, 0, 180);
    dxf.line('0', -75, 0, 75, 0);
    dxf.line('0', 0, 0, 0, 115);
  });
  defineBlock('BLK_MEP_SWITCH', () => {
    dxf.circle('0', 0, 0, 50);
    dxf.line('0', 35, 35, 110, 110);
    dxf.line('0', 110, 110, 145, 80);
  });
  defineBlock('BLK_MEP_DATA', () => {
    dxf.line('0', -70, -50, 70, -50);
    dxf.line('0', 70, -50, 0, 80);
    dxf.line('0', 0, 80, -70, -50);
  });
  defineBlock('BLK_MEP_DIST_STRONG', () => {
    dxf.rect('0', -140, -70, 280, 140);
    dxf.line('0', -140, -70, 140, 70);
  });
  defineBlock('BLK_MEP_DIST_WEAK', () => {
    dxf.rect('0', -130, -65, 260, 130);
    dxf.line('0', -130, -65, 130, 65);
    dxf.line('0', -130, 65, 130, -65);
  });
  defineBlock('BLK_MEP_WATER', () => {
    dxf.circle('0', -55, 0, 42);
    dxf.circle('0', 55, 0, 42);
    dxf.line('0', -13, 0, 13, 0);
  });
  defineBlock('BLK_MEP_DRAIN', () => {
    dxf.circle('0', 0, 0, 68);
    dxf.line('0', -68, 0, 68, 0);
    dxf.line('0', 0, -68, 0, 68);
  });

  // Ceiling & Lighting Blocks (A-06 / A-07)
  defineBlock('BLK_DOWNLIGHT', () => {
    dxf.circle('0', 0, 0, 75);
    dxf.circle('0', 0, 0, 32);
  });
  defineBlock('BLK_SPOTLIGHT', () => {
    dxf.circle('0', 0, 0, 68);
    dxf.line('0', -48, -48, 48, 48);
    dxf.line('0', 48, -48, -48, 48);
  });
  defineBlock('BLK_PENDANT', () => {
    dxf.circle('0', 0, 0, 140);
    dxf.circle('0', 0, 0, 65);
    dxf.line('0', -170, 0, 170, 0);
    dxf.line('0', 0, -170, 0, 170);
  });
  defineBlock('BLK_PANEL_LIGHT', () => {
    dxf.rect('0', -180, -180, 360, 360);
    dxf.line('0', -180, -180, 180, 180);
  });
  defineBlock('BLK_BATH_HEATER', () => {
    dxf.rect('0', -300, -150, 600, 300);
    dxf.line('0', -300, -150, 300, 150);
    dxf.line('0', -300, 150, 300, -150);
  });

  // Floor Paving Start Point Block (A-08)
  defineBlock('BLK_START_POINT', () => {
    dxf.circle('0', 0, 0, 110);
    dxf.line('0', -180, 0, 180, 0);
    dxf.line('0', 0, -180, 0, 180);
  });

  dxf.pair(0, 'ENDSEC');

  // 4. ENTITIES SECTION
  dxf.pair(0, 'SECTION');
  dxf.pair(2, 'ENTITIES');

  const sheetGap = 4600;
  const sheetStride = maxX + sheetGap;
  const wallMap = new Map<string, Wall>();
  for (const wall of base.walls) wallMap.set(wall.id, wall);
  const activeBaseWallSegments = getActiveWallSegments(base, proposal, { includeNewWalls: false });
  const demolishedWallSpans = getDemolishedWallSegments(base, proposal);

  const drawWallEntity = (
    start: Point2D,
    end: Point2D,
    thickness: number,
    layer: string,
    fillMode: 'SOLID' | 'ANSI31' | 'NONE',
    offsetX: number
  ) => {
    const cStart = toCad(start, offsetX);
    const cEnd = toCad(end, offsetX);
    const [p1, p2, p3, p4] = wallQuadCad(cStart, cEnd, thickness);
    if (fillMode === 'SOLID') {
      dxf.solidQuad(layer, p1, p2, p3, p4);
    }
    dxf.line(layer, p1[0], p1[1], p2[0], p2[1]);
    dxf.line(layer, p2[0], p2[1], p3[0], p3[1]);
    dxf.line(layer, p3[0], p3[1], p4[0], p4[1]);
    dxf.line(layer, p4[0], p4[1], p1[0], p1[1]);
    if (fillMode === 'ANSI31') {
      drawAnsi31HatchInWall(dxf, layer, cStart, cEnd, thickness);
    }
  };

  const drawOpeningInsert = (op: Opening, wall: Wall, offsetX: number) => {
    const len = wallLengthMm(wall.start, wall.end) || 1;
    const ux = (wall.end[0] - wall.start[0]) / len;
    const uy = (wall.end[1] - wall.start[1]) / len;
    const worldStart: Point2D = [
      wall.start[0] + ux * op.offset_from_start,
      wall.start[1] + uy * op.offset_from_start,
    ];
    const worldEnd: Point2D = [
      wall.start[0] + ux * (op.offset_from_start + op.width),
      wall.start[1] + uy * (op.offset_from_start + op.width),
    ];
    const cStart = toCad(worldStart, offsetX);
    const cEnd = toCad(worldEnd, offsetX);
    const angleDeg = (Math.atan2(cEnd[1] - cStart[1], cEnd[0] - cStart[0]) * 180) / Math.PI;
    const scaleX = op.width / 1000;

    if (op.type === 'window' || op.type === 'bay_window' || op.type === 'french_window') {
      dxf.insert('06_DOOR_WIN', 'BLK_WINDOW_STD', cStart[0], cStart[1], scaleX, wall.thickness / 200, angleDeg);
      if (options.includeDimensions) {
        const midX = (cStart[0] + cEnd[0]) / 2;
        const midY = (cStart[1] + cEnd[1]) / 2;
        dxf.text(
          '09_DIM_ANNO',
          midX - 280,
          midY + 260,
          110,
          `CK${op.width} CH${op.height} LD${op.sill_height_ld}`
        );
      }
    } else if (op.type === 'archway') {
      // Open archway: leave clear structural opening without swing arc block
    } else {
      const flipY = op.swing_dir === 'right_in' || op.swing_dir === 'left_out' ? -scaleX : scaleX;
      dxf.insert('06_DOOR_WIN', 'BLK_DOOR_SWING', cStart[0], cStart[1], scaleX, flipY, angleDeg);
    }
  };

  const drawDimensionsAndTitle = (
    sheetTitle: string,
    sheetCode: string,
    offsetX: number,
    sheetKey: ExportSheetId
  ) => {
    if (options.includeTitleBlocks) {
      const pad = 1600;
      const frameX = offsetX - pad;
      const frameY = -pad - 700;
      const frameW = maxX + pad * 2;
      const frameH = maxY + pad * 2 + 700;
      dxf.rect('09_DIM_ANNO', frameX, frameY, frameW, frameH);
      dxf.line('09_DIM_ANNO', frameX, frameY + 600, frameX + frameW, frameY + 600);
      const modeStamp =
        doc.meta.measurement_mode === 'measured'
          ? '[实测精准施工版]'
          : '[估算草案 - 严禁直接用于施工]';
      const auditStamp = options.auditSummary
        ? ` | 红灯:${options.auditSummary.redCount} 已豁免黄灯:${options.auditSummary.yellowWaivedCount}`
        : '';
      dxf.text(
        '09_DIM_ANNO',
        frameX + 240,
        frameY + 210,
        240,
        `${sheetCode} ${sheetTitle} | ${doc.meta.project_name || 'AI 住宅平面方案'} | ${modeStamp}${auditStamp} | 1:50 | UNIT: mm | ${doc.meta.usable_area_m2}m2`
      );
      dxf.insert(
        '09_DIM_ANNO',
        'BLK_NORTH_ARROW',
        frameX + frameW - 600,
        frameY + frameH - 650,
        1,
        1,
        -doc.meta.north_angle_deg
      );
    }

    if (options.includeDimensions) {
      const xAxes = Array.from(
        new Set(base.walls.flatMap((w) => [Math.round(w.start[0]), Math.round(w.end[0])]))
      ).sort((a, b) => a - b);
      const yAxes = Array.from(
        new Set(base.walls.flatMap((w) => [Math.round(w.start[1]), Math.round(w.end[1])]))
      ).sort((a, b) => a - b);

      if (xAxes.length >= 2) {
        const topTier1Y = maxY + 550;
        const topTier2Y = maxY + 950;
        dxf.line('09_DIM_ANNO', offsetX + xAxes[0], topTier1Y, offsetX + xAxes[xAxes.length - 1], topTier1Y);
        for (let i = 0; i < xAxes.length; i++) {
          const ax = offsetX + xAxes[i];
          dxf.line('09_DIM_ANNO', ax, maxY + 220, ax, topTier2Y + 120);
          if (i < xAxes.length - 1) {
            const span = xAxes[i + 1] - xAxes[i];
            if (span >= 400) {
              dxf.text('09_DIM_ANNO', ax + span / 2 - 140, topTier1Y + 70, 120, String(span));
            }
          }
        }
        dxf.line('09_DIM_ANNO', offsetX, topTier2Y, offsetX + maxX, topTier2Y);
        dxf.text('09_DIM_ANNO', offsetX + maxX / 2 - 200, topTier2Y + 70, 140, String(Math.round(maxX)));
      }

      if (yAxes.length >= 2) {
        const leftTier1X = offsetX - 550;
        const leftTier2X = offsetX - 950;
        dxf.line('09_DIM_ANNO', leftTier1X, 0, leftTier1X, maxY);
        for (let i = 0; i < yAxes.length; i++) {
          const ay = maxY - yAxes[i];
          dxf.line('09_DIM_ANNO', leftTier2X - 120, ay, offsetX - 220, ay);
          if (i < yAxes.length - 1) {
            const span = yAxes[i + 1] - yAxes[i];
            if (span >= 400) {
              dxf.text('09_DIM_ANNO', leftTier1X - 90, ay - span / 2 - 120, 120, String(span), 90);
            }
          }
        }
        dxf.line('09_DIM_ANNO', leftTier2X, 0, leftTier2X, maxY);
        dxf.text('09_DIM_ANNO', leftTier2X - 90, maxY / 2 - 160, 140, String(Math.round(maxY)), 90);
      }
    }

    if (options.includeRoomTags && sheetKey !== 'ceiling' && sheetKey !== 'paving') {
      const roomsForTags =
        sheetKey === 'original' || sheetKey === 'demolition' || !proposal?.post_rooms?.length
          ? base.rooms.map((r) => ({ label: r.original_label, polygon: r.polygon }))
          : proposal.post_rooms.map((r) => ({ label: r.label, polygon: r.polygon }));
      for (const room of roomsForTags) {
        const c = toCad(polygonCentroid(room.polygon), offsetX);
        const area = polygonAreaM2(room.polygon).toFixed(1);
        dxf.text('09_DIM_ANNO', c[0] - 260, c[1] + 40, 160, room.label);
        dxf.text('09_DIM_ANNO', c[0] - 260, c[1] - 180, 125, `${area}m2`);
      }
    }
  };

  const sheetMeta: Record<ExportSheetId, { code: string; title: string }> = {
    original: { code: 'A-01', title: '原始结构图' },
    demolition: { code: 'A-02', title: '墙体拆除图' },
    construction: { code: 'A-03', title: '新建墙体图' },
    layout: { code: 'A-04', title: `平面布置图${proposal ? ` (${proposal.proposal_name})` : ''}` },
    mep: { code: 'A-05', title: `水电点位图${proposal ? ` (${proposal.proposal_name})` : ''}` },
    ceiling: { code: 'A-06', title: `天花吊顶标高图${proposal ? ` (${proposal.proposal_name})` : ''}` },
    lighting: { code: 'A-07', title: `灯位与灯控回路图${proposal ? ` (${proposal.proposal_name})` : ''}` },
    paving: { code: 'A-08', title: `地面铺贴图${proposal ? ` (${proposal.proposal_name})` : ''}` },
  };

  const mepBlockByKind: Record<ProposalMepPointKind, string> = {
    socket_5hole: 'BLK_MEP_SOCKET',
    socket_high_power: 'BLK_MEP_SOCKET',
    socket_splashproof: 'BLK_MEP_SOCKET',
    data_network: 'BLK_MEP_DATA',
    switch_panel: 'BLK_MEP_SWITCH',
    dist_box_strong: 'BLK_MEP_DIST_STRONG',
    dist_box_weak: 'BLK_MEP_DIST_WEAK',
    water_cold_hot: 'BLK_MEP_WATER',
    drain_outlet: 'BLK_MEP_DRAIN',
  };

  const luminaireBlockByKind: Record<LuminaireKind, string> = {
    downlight: 'BLK_DOWNLIGHT',
    spotlight: 'BLK_SPOTLIGHT',
    pendant: 'BLK_PENDANT',
    linear_strip: 'BLK_DOWNLIGHT',
    panel_light: 'BLK_PANEL_LIGHT',
    bath_heater: 'BLK_BATH_HEATER',
    mirror_light: 'BLK_SPOTLIGHT',
  };

  const postRenovationSheets = new Set<ExportSheetId>([
    'construction',
    'layout',
    'mep',
    'ceiling',
    'lighting',
    'paving',
  ]);

  options.sheets.forEach((sheetKey, sheetIndex) => {
    const offsetX = sheetIndex * sheetStride;
    const meta = sheetMeta[sheetKey];
    const isPostSheet = postRenovationSheets.has(sheetKey);

    // Beams & Risers
    for (const beam of base.beams) {
      const s = toCad(beam.start, offsetX);
      const e = toCad(beam.end, offsetX);
      const [p1, p2, p3, p4] = wallQuadCad(s, e, beam.width_lk);
      dxf.line('05_BEAM_MEP', p1[0], p1[1], p2[0], p2[1]);
      dxf.line('05_BEAM_MEP', p3[0], p3[1], p4[0], p4[1]);
      dxf.text(
        '05_BEAM_MEP',
        (s[0] + e[0]) / 2 - 360,
        (s[1] + e[1]) / 2 + 160,
        115,
        `LK${beam.width_lk}xLG${beam.height_lg}`
      );
    }
    for (const node of base.mep_nodes) {
      if (node.is_suggested_ghost) continue;
      const c = toCad(node.center, offsetX);
      const blk = node.type === 'flue' ? 'BLK_FLUE_SHAFT' : 'BLK_SEWAGE_STACK';
      dxf.insert('05_BEAM_MEP', blk, c[0], c[1], 1, 1, 0);
    }

    // Base Walls (partial-wall demolition aware via wallGeometry SSOT)
    if (sheetKey === 'original') {
      for (const wall of base.walls) {
        if (wall.is_load_bearing) {
          drawWallEntity(wall.start, wall.end, wall.thickness, '01_WALL_LOAD', 'SOLID', offsetX);
        } else {
          drawWallEntity(wall.start, wall.end, wall.thickness, '02_WALL_ORIG', 'NONE', offsetX);
        }
      }
    } else if (sheetKey === 'demolition') {
      for (const seg of activeBaseWallSegments) {
        if (seg.is_load_bearing) {
          drawWallEntity(seg.start, seg.end, seg.thickness, '01_WALL_LOAD', 'SOLID', offsetX);
        } else {
          drawWallEntity(seg.start, seg.end, seg.thickness, '02_WALL_ORIG', 'NONE', offsetX);
        }
      }
      for (const span of demolishedWallSpans) {
        drawWallEntity(span.start, span.end, span.thickness, '03_WALL_DEMO', 'NONE', offsetX);
        const mid = toCad(
          [(span.start[0] + span.end[0]) / 2, (span.start[1] + span.end[1]) / 2],
          offsetX
        );
        dxf.text(
          '03_WALL_DEMO',
          mid[0] - 240,
          mid[1] + 140,
          125,
          `DEMO L=${Math.round(span.lengthMm)}`
        );
      }
    } else {
      for (const seg of activeBaseWallSegments) {
        if (seg.is_load_bearing) {
          drawWallEntity(seg.start, seg.end, seg.thickness, '01_WALL_LOAD', 'SOLID', offsetX);
        } else {
          drawWallEntity(seg.start, seg.end, seg.thickness, '02_WALL_ORIG', 'NONE', offsetX);
        }
      }
    }

    // New Walls on Post-Renovation Sheets
    if (isPostSheet && proposal) {
      for (const nw of proposal.new_walls) {
        drawWallEntity(
          nw.start,
          nw.end,
          nw.thickness,
          '04_WALL_NEW',
          sheetKey === 'construction' ? 'ANSI31' : 'NONE',
          offsetX
        );
      }
    }

    // Base & Proposal Openings (partial-wall demolition aware)
    for (const op of base.openings) {
      const wall = wallMap.get(op.wall_id);
      if (!wall) continue;
      if (sheetKey !== 'original' && isOpeningDemolished(op, wall, proposal)) continue;
      drawOpeningInsert(op, wall, offsetX);
    }

    if (isPostSheet && proposal?.new_openings?.length) {
      const newWallLookup = new Map<string, Wall>();
      proposal.new_walls.forEach((nw, idx) => {
        const id = nw.id || `nw_${String(idx + 1).padStart(2, '0')}`;
        newWallLookup.set(id, {
          id,
          start: nw.start,
          end: nw.end,
          thickness: nw.thickness,
          is_load_bearing: false,
          demolishable: true,
        });
      });
      for (const op of proposal.new_openings) {
        const baseHost = wallMap.get(op.wall_id);
        if (baseHost) {
          if (!isOpeningDemolished(op, baseHost, proposal)) {
            drawOpeningInsert(op, baseHost, offsetX);
          }
        } else {
          const newHost = newWallLookup.get(op.wall_id);
          if (newHost) {
            drawOpeningInsert(op, newHost, offsetX);
          }
        }
      }
    }

    // Furniture BLOCK INSERTs on Layout & MEP reference sheets
    if ((sheetKey === 'layout' || sheetKey === 'mep') && proposal) {
      for (const furn of proposal.furniture_blocks) {
        const def = getBlockDefinition(furn.block_name);
        const c = toCad(furn.insert_point, offsetX);
        const sx = furn.width / def.defaultWidth;
        const sy = furn.depth / def.defaultDepth;
        const cadRot = ((-furn.rotation_deg % 360) + 360) % 360;
        dxf.insert(def.layer, def.block_name, c[0], c[1], sx, sy, cadRot);
      }
    }

    // A-05 MEP Points
    if (sheetKey === 'mep' && proposal?.mep_points?.length) {
      for (const mp of proposal.mep_points) {
        const c = toCad(mp.position, offsetX);
        const layer = mp.system === 'electrical' ? '10_MEP_ELEC' : '11_MEP_PLUMB';
        const blk = mepBlockByKind[mp.kind];
        const code = mp.circuit_code || MEP_POINT_META[mp.kind].shortCode;
        dxf.insert(layer, blk, c[0], c[1], 1, 1, 0);
        dxf.text(layer, c[0] + 95, c[1] + 45, 95, `[${code}] ${mp.label} H+${mp.elevation_mm}`);
      }
    }

    // A-06 Reflected Ceiling Elevation Plan (12_CEILING_GEO)
    if (sheetKey === 'ceiling' && proposal?.ceiling_plan) {
      const cp = proposal.ceiling_plan;
      for (const zone of cp.zones) {
        const cadPoly = zone.polygon.map((p) => toCad(p, offsetX));
        dxf.polyline('12_CEILING_GEO', cadPoly, true);
        const c = toCad(polygonCentroid(zone.polygon), offsetX);
        dxf.text(
          '12_CEILING_GEO',
          c[0] - 320,
          c[1] + 50,
          140,
          `${zone.room_label} H=+${zone.finish_elevation_mm}`
        );
        dxf.text('12_CEILING_GEO', c[0] - 320, c[1] - 130, 100, zone.material_label);
      }
      for (const cb of cp.curtain_boxes) {
        const cadPoly = cb.polygon.map((p) => toCad(p, offsetX));
        dxf.polyline('12_CEILING_GEO', cadPoly, true);
        const c = toCad(polygonCentroid(cb.polygon), offsetX);
        dxf.text('12_CEILING_GEO', c[0] - 260, c[1], 95, cb.label);
      }
      for (const hv of cp.hvac_vents) {
        const c = toCad(hv.center, offsetX);
        const w = hv.rotation_deg === 90 ? hv.depth_mm : hv.width_mm;
        const h = hv.rotation_deg === 90 ? hv.width_mm : hv.depth_mm;
        dxf.rect('12_CEILING_GEO', c[0] - w / 2, c[1] - h / 2, w, h);
        dxf.line('12_CEILING_GEO', c[0] - w / 2, c[1] - h / 2, c[0] + w / 2, c[1] + h / 2);
        dxf.text('12_CEILING_GEO', c[0] - w / 2, c[1] + h / 2 + 50, 90, hv.label);
      }
    }

    // A-07 Lighting Fixtures & Switching Circuits (13_LIGHT_CTRL + Ceiling outline ref)
    if (sheetKey === 'lighting' && proposal?.ceiling_plan) {
      const cp = proposal.ceiling_plan;
      for (const zone of cp.zones) {
        if (zone.kind === 'perimeter_hvac') {
          dxf.polyline(
            '12_CEILING_GEO',
            zone.polygon.map((p) => toCad(p, offsetX)),
            true
          );
        }
      }
      for (const lt of cp.luminaires) {
        const c = toCad(lt.position, offsetX);
        if (lt.kind === 'linear_strip' && lt.end_position) {
          const e = toCad(lt.end_position, offsetX);
          dxf.line('13_LIGHT_CTRL', c[0], c[1], e[0], e[1]);
          dxf.text('13_LIGHT_CTRL', (c[0] + e[0]) / 2 - 180, (c[1] + e[1]) / 2 + 70, 95, `[${lt.circuit_id}] ${lt.label}`);
        } else {
          dxf.insert('13_LIGHT_CTRL', luminaireBlockByKind[lt.kind], c[0], c[1], 1, 1, 0);
          dxf.text('13_LIGHT_CTRL', c[0] + 100, c[1] + 40, 90, `[${lt.circuit_id}] ${lt.label}`);
        }
      }
      for (const cir of cp.circuits) {
        for (const sw of cir.switch_positions) {
          const cs = toCad(sw, offsetX);
          dxf.insert('10_MEP_ELEC', 'BLK_MEP_SWITCH', cs[0], cs[1], 1, 1, 0);
        }
        for (const arc of cir.arcs) {
          dxf.quadBezierApprox(
            '13_LIGHT_CTRL',
            toCad(arc.from, offsetX),
            toCad(arc.control, offsetX),
            toCad(arc.to, offsetX),
            10
          );
        }
      }
    }

    // A-08 Floor Paving Plan (14_FLOOR_PAVE)
    if (sheetKey === 'paving' && proposal?.paving_plan) {
      const pp = proposal.paving_plan;
      for (const z of pp.zones) {
        const minX = Math.min(...z.polygon.map((p) => p[0]));
        const maxXRoom = Math.max(...z.polygon.map((p) => p[0]));
        const minY = Math.min(...z.polygon.map((p) => p[1]));
        const maxYRoom = Math.max(...z.polygon.map((p) => p[1]));

        // Horizontal grid lines clipped to room polygon
        const startRow = Math.floor((minY - z.grid_origin[1]) / z.tile_height_mm);
        const endRow = Math.ceil((maxYRoom - z.grid_origin[1]) / z.tile_height_mm);
        for (let r = startRow; r <= endRow; r++) {
          const y = z.grid_origin[1] + r * z.tile_height_mm;
          const segs = clipHorizontalLineToPolygon(y, z.polygon);
          for (const [x1, x2] of segs) {
            const p1 = toCad([x1, y], offsetX);
            const p2 = toCad([x2, y], offsetX);
            dxf.line('14_FLOOR_PAVE', p1[0], p1[1], p2[0], p2[1]);
          }
        }

        // Vertical grid lines clipped to room polygon (staggered or straight)
        if (z.pattern === 'straight') {
          const startCol = Math.floor((minX - z.grid_origin[0]) / z.tile_width_mm);
          const endCol = Math.ceil((maxXRoom - z.grid_origin[0]) / z.tile_width_mm);
          for (let c = startCol; c <= endCol; c++) {
            const x = z.grid_origin[0] + c * z.tile_width_mm;
            const segs = clipVerticalLineToPolygon(x, z.polygon);
            for (const [y1, y2] of segs) {
              const p1 = toCad([x, y1], offsetX);
              const p2 = toCad([x, y2], offsetX);
              dxf.line('14_FLOOR_PAVE', p1[0], p1[1], p2[0], p2[1]);
            }
          }
        }

        // Start point marker
        const sp = toCad(z.start_point, offsetX);
        dxf.insert('14_FLOOR_PAVE', 'BLK_START_POINT', sp[0], sp[1], 1, 1, 0);
        dxf.text('14_FLOOR_PAVE', sp[0] + 130, sp[1] + 40, 95, '起铺点');

        // Room finish & BOM callout
        const c = toCad(polygonCentroid(z.polygon), offsetX);
        dxf.text('14_FLOOR_PAVE', c[0] - 320, c[1] + 80, 140, `${z.room_label} (${z.area_m2}m2)`);
        dxf.text('14_FLOOR_PAVE', c[0] - 320, c[1] - 90, 100, z.material_label);
        dxf.text(
          '14_FLOOR_PAVE',
          c[0] - 320,
          c[1] - 240,
          95,
          `约${z.total_order_count}片 · 损耗${z.waste_percent}%${z.elevation_offset_mm < 0 ? ` · 降板${z.elevation_offset_mm}mm` : ''}`
        );
      }

      for (const th of pp.thresholds) {
        if (th.kind === 'continuous') continue;
        dxf.polyline(
          '14_FLOOR_PAVE',
          th.polygon.map((p) => toCad(p, offsetX)),
          true
        );
        const c = toCad(th.center, offsetX);
        dxf.text('14_FLOOR_PAVE', c[0] - 180, c[1] + 70, 85, th.label);
      }
    }

    drawDimensionsAndTitle(meta.title, meta.code, offsetX, sheetKey);
  });

  dxf.pair(0, 'ENDSEC');
  dxf.pair(0, 'EOF');

  return dxf.toString();
}
