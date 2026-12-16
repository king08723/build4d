import { jsPDF } from 'jspdf';
import type {
  BimDocument,
  DesignProposal,
  ExportSheetId,
  Point2D,
} from '../shared/bimSchema';
import { getActiveWallSegments, getDemolishedWallSegments } from './wallGeometry';
import { buildWallElevationProjection, listElevationWalls } from './elevationProjector';
import type { UnifiedAuditResult } from './rules/unifiedAuditEngine';

export interface PdfSheetExportOptions {
  sheets: ExportSheetId[];
  includeElevation?: boolean;
  includeAuditChecklist?: boolean;
  /** Optional lazy-loaded subset Chinese .ttf font URL (strictly vector font, never Canvas bitmap) */
  fontUrl?: string;
}

export interface PdfSheetExportResult {
  pdf: jsPDF;
  pageCount: number;
  modeStamp: string;
  fontLoaded: boolean;
}

const SHEET_LABELS: Record<ExportSheetId, { code: string; title: string }> = {
  original: { code: 'A-01', title: '原始结构图' },
  demolition: { code: 'A-02', title: '墙体拆除图' },
  construction: { code: 'A-03', title: '新建墙体图' },
  layout: { code: 'A-04', title: '平面布置图' },
  mep: { code: 'A-05', title: '水电点位图' },
  ceiling: { code: 'A-06', title: '天花吊顶图' },
  lighting: { code: 'A-07', title: '灯位灯控图' },
  paving: { code: 'A-08', title: '地面铺贴图' },
};

let cachedChineseFontBase64: string | null = null;
let fontFetchAttempted = false;

async function loadSubsetChineseFontBase64(fontUrl: string): Promise<string | null> {
  if (cachedChineseFontBase64) return cachedChineseFontBase64;
  if (fontFetchAttempted) return null;
  if (typeof fetch !== 'function' || typeof window === 'undefined') return null;
  fontFetchAttempted = true;
  try {
    const res = await fetch(fontUrl, { cache: 'force-cache' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html')) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 1024) return null;
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    cachedChineseFontBase64 = window.btoa(binary);
    return cachedChineseFontBase64;
  } catch {
    return null;
  }
}

/**
 * Pure-vector A3 landscape multi-page construction drawing set exporter (jsPDF).
 * Strictly uses lazy-loaded subset Chinese .ttf font (no offscreen Canvas bitmap text).
 */
export async function buildVectorConstructionPdf(
  doc: BimDocument,
  proposal: DesignProposal | null,
  audit: UnifiedAuditResult | null,
  options: PdfSheetExportOptions
): Promise<PdfSheetExportResult> {
  // A3 landscape: 420mm x 297mm
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a3',
    compress: true,
  });

  const fontBase64 = await loadSubsetChineseFontBase64(
    options.fontUrl || '/fonts/NotoSansSC-Subset.ttf'
  );
  let fontLoaded = false;
  if (fontBase64) {
    pdf.addFileToVFS('NotoSansSC-Subset.ttf', fontBase64);
    pdf.addFont('NotoSansSC-Subset.ttf', 'NotoSansSC', 'normal');
    pdf.setFont('NotoSansSC', 'normal');
    fontLoaded = true;
  } else {
    pdf.setFont('helvetica', 'normal');
  }

  const pageW = 420;
  const pageH = 297;
  const margin = 12;
  const titleBarH = 16;

  const isMeasured = doc.meta.measurement_mode === 'measured';
  const modeStamp = isMeasured
    ? '[实测精准施工版]'
    : '[估算草案 - 严禁直接用于施工]';
  const redCount = audit?.redCount ?? 0;
  const yellowActive = audit?.yellowCount ?? 0;
  const yellowWaived = audit?.yellowWaivedCount ?? 0;
  const projectName = doc.meta.project_name || 'AI Residential BIM Plan';

  const drawFrameAndTitleBlock = (code: string, title: string, pageNum: number, totalPages: number) => {
    pdf.setDrawColor(30, 41, 59);
    pdf.setLineWidth(0.45);
    pdf.rect(margin, margin, pageW - margin * 2, pageH - margin * 2);

    const tbY = pageH - margin - titleBarH;
    pdf.setLineWidth(0.3);
    pdf.line(margin, tbY, pageW - margin, tbY);

    pdf.setTextColor(15, 23, 42);
    pdf.setFontSize(10);
    const label = fontLoaded
      ? `${code} ${title}  |  ${projectName}  |  ${modeStamp}`
      : `${code}  |  ${isMeasured ? '[MEASURED]' : '[ESTIMATED DRAFT]'}  |  Area ${doc.meta.usable_area_m2}m2`;
    pdf.text(label, margin + 4, tbY + 6.5);

    pdf.setTextColor(71, 85, 105);
    pdf.setFontSize(8);
    const statusLine = fontLoaded
      ? `红灯: ${redCount}  |  黄灯: ${yellowActive} (已豁免 ${yellowWaived})  |  比例: 自适应 A3  |  单位: mm  |  第 ${pageNum}/${totalPages} 页`
      : `Red: ${redCount} | Yellow: ${yellowActive} (Waived ${yellowWaived}) | Scale: Fit A3 | Unit: mm | Page ${pageNum}/${totalPages}`;
    pdf.text(statusLine, margin + 4, tbY + 12.5);
  };

  // Compute bounding box of floorplan
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const w of doc.base_structure.walls) {
    minX = Math.min(minX, w.start[0], w.end[0]);
    minY = Math.min(minY, w.start[1], w.end[1]);
    maxX = Math.max(maxX, w.start[0], w.end[0]);
    maxY = Math.max(maxY, w.start[1], w.end[1]);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 10000;
    maxY = 8000;
  }
  const worldW = Math.max(1000, maxX - minX);
  const worldH = Math.max(1000, maxY - minY);

  const drawAreaW = pageW - margin * 2 - 24;
  const drawAreaH = pageH - margin * 2 - titleBarH - 22;
  const scale = Math.min(drawAreaW / worldW, drawAreaH / worldH);
  const offsetX = margin + 12 + (drawAreaW - worldW * scale) / 2;
  const offsetY = margin + 11 + (drawAreaH - worldH * scale) / 2;

  const toPdf = (pt: Point2D): [number, number] => [
    offsetX + (pt[0] - minX) * scale,
    offsetY + (pt[1] - minY) * scale,
  ];

  const sheetsToRender: ExportSheetId[] =
    options.sheets.length > 0 ? options.sheets : ['original', 'layout'];
  const elevWall =
    options.includeElevation !== false
      ? listElevationWalls(doc, proposal)[0] ?? null
      : null;
  const includeChecklist = options.includeAuditChecklist !== false;
  const totalPages = 1 + sheetsToRender.length + (elevWall ? 1 : 0) + (includeChecklist ? 1 : 0);

  let currentPage = 1;

  // Page 1: Cover & Drawing Index
  drawFrameAndTitleBlock('COVER', '施工图册封面与目录', currentPage, totalPages);
  pdf.setTextColor(15, 23, 42);
  pdf.setFontSize(22);
  pdf.text(fontLoaded ? `${projectName} · 室内装饰施工图册` : 'BIM Architectural Drawing Set (A3 Vector)', margin + 18, margin + 36);

  pdf.setFontSize(12);
  pdf.setTextColor(isMeasured ? 5 : 180, isMeasured ? 150 : 83, isMeasured ? 105 : 9);
  pdf.text(
    fontLoaded ? `交付状态：${modeStamp}` : `Status: ${isMeasured ? '[MEASURED CONSTRUCTION]' : '[ESTIMATED DRAFT - NOT FOR CONSTRUCTION]'}`,
    margin + 18,
    margin + 48
  );

  pdf.setTextColor(51, 65, 85);
  pdf.setFontSize(10);
  let yCursor = margin + 66;
  sheetsToRender.forEach((s, idx) => {
    const meta = SHEET_LABELS[s];
    pdf.text(
      fontLoaded
        ? `${idx + 1}. ${meta.code}  ${meta.title}`
        : `${idx + 1}. ${meta.code}  (${s})`,
      margin + 22,
      yCursor
    );
    yCursor += 8;
  });
  if (elevWall) {
    pdf.text(
      fontLoaded ? `${sheetsToRender.length + 1}. E-01  主要墙面立面展开图 (${elevWall.id})` : `${sheetsToRender.length + 1}. E-01  Wall Elevation (${elevWall.id})`,
      margin + 22,
      yCursor
    );
    yCursor += 8;
  }
  if (includeChecklist) {
    pdf.text(
      fontLoaded ? `${totalPages - 1}. Q-01  施工前避坑体检与现场核验清单` : `${totalPages - 1}. Q-01  Pre-Construction Audit & Site Checklist`,
      margin + 22,
      yCursor
    );
  }

  // Floorplan Pages
  for (const sheet of sheetsToRender) {
    pdf.addPage('a3', 'landscape');
    currentPage += 1;
    const meta = SHEET_LABELS[sheet];
    drawFrameAndTitleBlock(meta.code, meta.title, currentPage, totalPages);

    const activeWalls =
      sheet === 'original'
        ? doc.base_structure.walls.map((w) => ({
            start: w.start,
            end: w.end,
            thickness: w.thickness,
            is_load_bearing: w.is_load_bearing,
            isNew: false,
          }))
        : getActiveWallSegments(doc.base_structure, proposal, {
            includeNewWalls: sheet !== 'demolition',
          }).map((seg) => ({
            start: seg.start,
            end: seg.end,
            thickness: seg.thickness,
            is_load_bearing: seg.is_load_bearing,
            isNew: seg.kind === 'new',
          }));

    // Draw walls (vector lines scaled by wall thickness)
    for (const w of activeWalls) {
      const [x1, y1] = toPdf(w.start);
      const [x2, y2] = toPdf(w.end);
      if (w.isNew) {
        pdf.setDrawColor(37, 99, 235);
      } else if (w.is_load_bearing) {
        pdf.setDrawColor(15, 23, 42);
      } else {
        pdf.setDrawColor(100, 116, 139);
      }
      pdf.setLineWidth(Math.max(0.35, w.thickness * scale));
      pdf.line(x1, y1, x2, y2);
    }

    // Demolished walls on A-02
    if (sheet === 'demolition' && proposal) {
      const demoSegs = getDemolishedWallSegments(doc.base_structure, proposal);
      pdf.setDrawColor(225, 29, 72);
      pdf.setLineWidth(0.5);
      for (const seg of demoSegs) {
        const [x1, y1] = toPdf(seg.start);
        const [x2, y2] = toPdf(seg.end);
        pdf.line(x1, y1, x2, y2);
      }
    }

    // Furniture blocks on A-04 & A-05
    if ((sheet === 'layout' || sheet === 'mep') && proposal) {
      pdf.setDrawColor(71, 85, 105);
      pdf.setLineWidth(0.25);
      for (const fb of proposal.furniture_blocks) {
        const [cx, cy] = toPdf(fb.insert_point);
        const fw = fb.width * scale;
        const fd = fb.depth * scale;
        pdf.rect(cx - fw / 2, cy - fd / 2, fw, fd);
      }
    }

    // MEP points on A-05
    if (sheet === 'mep' && proposal?.mep_points?.length) {
      for (const mp of proposal.mep_points) {
        const [mx, my] = toPdf(mp.position);
        if (mp.system === 'plumbing') {
          pdf.setDrawColor(2, 132, 199);
        } else {
          pdf.setDrawColor(217, 119, 6);
        }
        pdf.setLineWidth(0.35);
        pdf.circle(mx, my, 1.4);
      }
    }
  }

  // Optional Key Wall Elevation Page (E-01)
  if (elevWall) {
    const proj = buildWallElevationProjection(doc, proposal, elevWall.id, 'front');
    if (proj) {
      pdf.addPage('a3', 'landscape');
      currentPage += 1;
      drawFrameAndTitleBlock('E-01', `墙面立面展开图 (${elevWall.id})`, currentPage, totalPages);

      const eScale = Math.min(drawAreaW / Math.max(1000, proj.wall.lengthMm), drawAreaH / proj.slabHeightMm);
      const ex0 = margin + 12 + (drawAreaW - proj.wall.lengthMm * eScale) / 2;
      const ey0 = margin + 11 + (drawAreaH - proj.slabHeightMm * eScale) / 2;
      const eW = proj.wall.lengthMm * eScale;
      const eH = proj.slabHeightMm * eScale;

      pdf.setDrawColor(15, 23, 42);
      pdf.setLineWidth(0.45);
      pdf.rect(ex0, ey0, eW, eH);

      // Floor finish line
      const floorY = ey0 + eH - proj.floorFinishZMm * eScale;
      pdf.setDrawColor(13, 148, 136);
      pdf.setLineWidth(0.3);
      pdf.line(ex0, floorY, ex0 + eW, floorY);

      // Ceiling drop line
      if (proj.ceilingFinishZRawMm !== null) {
        const ceilY = ey0 + eH - proj.ceilingFinishZRawMm * eScale;
        pdf.setDrawColor(37, 99, 235);
        pdf.setLineWidth(0.35);
        pdf.line(ex0, ceilY, ex0 + eW, ceilY);
      }

      // Openings & MEP points
      pdf.setDrawColor(2, 132, 199);
      pdf.setLineWidth(0.3);
      for (const op of proj.openings) {
        const ox = ex0 + op.uStart * eScale;
        const ow = (op.uEnd - op.uStart) * eScale;
        const oy = ey0 + eH - op.zTop * eScale;
        const oh = (op.zTop - op.zBottom) * eScale;
        pdf.rect(ox, oy, ow, oh);
      }

      pdf.setDrawColor(217, 119, 6);
      for (const mp of proj.mepPoints) {
        const mx = ex0 + mp.u * eScale;
        const my = ey0 + eH - (proj.floorFinishZMm + mp.z) * eScale;
        pdf.rect(mx - 1.5, my - 1.5, 3, 3);
      }
    }
  }

  // Final Page: Audit & Site Verification Checklist (Q-01)
  if (includeChecklist) {
    pdf.addPage('a3', 'landscape');
    currentPage += 1;
    drawFrameAndTitleBlock('Q-01', '施工前避坑体检与现场核验清单', currentPage, totalPages);

    let y = margin + 22;
    pdf.setFontSize(12);
    pdf.setTextColor(15, 23, 42);
    pdf.text(
      fontLoaded ? '一、三色避坑体检汇总' : '1. Tri-Color Audit Summary',
      margin + 14,
      y
    );
    y += 8;

    pdf.setFontSize(9);
    const activeIssues = (audit?.issues || []).filter((i) => !i.waived && i.severity !== 'blue').slice(0, 18);
    if (activeIssues.length === 0) {
      pdf.setTextColor(5, 150, 105);
      pdf.text(
        fontLoaded ? '当前方案未检出未处理的红/黄灯冲突。' : 'No active red or yellow clashes detected.',
        margin + 18,
        y
      );
      y += 8;
    } else {
      for (const issue of activeIssues) {
        if (y > pageH - margin - titleBarH - 18) break;
        pdf.setTextColor(issue.severity === 'red' ? 225 : 180, issue.severity === 'red' ? 29 : 83, issue.severity === 'red' ? 72 : 9);
        const line = fontLoaded
          ? `[${issue.severity === 'red' ? '红灯' : '黄灯'}] ${issue.ruleCode} · ${issue.title} — ${issue.detail}`
          : `[${issue.severity.toUpperCase()}] ${issue.ruleCode} (${issue.id})`;
        pdf.text(line.slice(0, 115), margin + 18, y);
        y += 6.2;
      }
    }

    const checklist = (audit?.siteChecklist || []).slice(0, 12);
    if (checklist.length > 0 && y < pageH - margin - titleBarH - 24) {
      y += 6;
      pdf.setFontSize(12);
      pdf.setTextColor(15, 23, 42);
      pdf.text(
        fontLoaded ? '二、工地现场核验清单（蓝灯项）' : '2. On-Site Verification Checklist',
        margin + 14,
        y
      );
      y += 8;
      pdf.setFontSize(9);
      pdf.setTextColor(51, 65, 85);
      for (const item of checklist) {
        if (y > pageH - margin - titleBarH - 12) break;
        const mark = item.checked ? '[x]' : '[ ]';
        const line = fontLoaded ? `${mark} ${item.title} — ${item.instruction}` : `${mark} ${item.id}`;
        pdf.text(line.slice(0, 115), margin + 18, y);
        y += 6.2;
      }
    }
  }

  return {
    pdf,
    pageCount: pdf.getNumberOfPages(),
    modeStamp,
    fontLoaded,
  };
}

export async function downloadVectorConstructionPdf(
  doc: BimDocument,
  proposal: DesignProposal | null,
  audit: UnifiedAuditResult | null,
  options: PdfSheetExportOptions
): Promise<PdfSheetExportResult> {
  const result = await buildVectorConstructionPdf(doc, proposal, audit, options);
  const fileName = `${doc.meta.project_name || 'floorplan'}_${proposal?.proposal_id || 'base'}_施工图册.pdf`;
  result.pdf.save(fileName);
  return result;
}
