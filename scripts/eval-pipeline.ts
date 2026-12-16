import fs from 'node:fs';
import path from 'node:path';
import type { BimDocument, Wall } from '../src/shared/bimSchema';

/**
 * Offline quantitative evaluation script for Build4D's semantic_cv_v2 floorplan pipeline.
 * Requires the Python cv-vectorizer sidecar running locally (default http://127.0.0.1:8100).
 *
 * Usage:
 *   npx tsx scripts/eval-pipeline.ts --dir=benchmarks/floorplan-eval
 */

interface GroundTruthSample {
  id: string;
  imageFile: string;
  semanticMapFile?: string;
  expectedSourceType: 'cad' | 'marketing_color' | 'photo' | 'sketch';
  totalWidthMm?: number;
  walls: Wall[];
  rooms: Array<{ id: string; original_label: string }>;
  openingsCount: number;
}

const SIDECAR_URL = (process.env.CV_SIDECAR_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');

async function postSidecar<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${SIDECAR_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Sidecar ${endpoint} failed with HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

async function rasterizeWallsMask(walls: Array<{ start: [number, number]; end: [number, number]; thickness: number }>, widthPx = 512, heightPx = 512): Promise<Uint8Array> {
  const sharpMod = await import('sharp');
  const sharp = sharpMod.default;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const w of walls) {
    minX = Math.min(minX, w.start[0], w.end[0]);
    minY = Math.min(minY, w.start[1], w.end[1]);
    maxX = Math.max(maxX, w.start[0], w.end[0]);
    maxY = Math.max(maxY, w.start[1], w.end[1]);
  }
  const spanW = Math.max(1000, maxX - minX);
  const spanH = Math.max(1000, maxY - minY);
  const pad = 24;
  const scale = (Math.min(widthPx, heightPx) - pad * 2) / Math.max(spanW, spanH);

  const lines = walls
    .map((w) => {
      const x1 = ((w.start[0] - minX) * scale + pad).toFixed(1);
      const y1 = ((w.start[1] - minY) * scale + pad).toFixed(1);
      const x2 = ((w.end[0] - minX) * scale + pad).toFixed(1);
      const y2 = ((w.end[1] - minY) * scale + pad).toFixed(1);
      const sw = Math.max(4, w.thickness * scale + 6).toFixed(1);
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#FFFFFF" stroke-width="${sw}" stroke-linecap="square"/>`;
    })
    .join('\n');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}"><rect width="100%" height="100%" fill="#000000"/>${lines}</svg>`;
  const buf = await sharp(Buffer.from(svg)).grayscale().raw().toBuffer();
  const mask = new Uint8Array(widthPx * heightPx);
  for (let i = 0; i < buf.length; i++) {
    mask[i] = buf[i] > 128 ? 1 : 0;
  }
  return mask;
}

function computeMaskIoU(a: Uint8Array, b: Uint8Array): { iou: number; recall: number; precision: number } {
  let inter = 0, union = 0, aCnt = 0, bCnt = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i]) aCnt++;
    if (b[i]) bCnt++;
    if (a[i] && b[i]) inter++;
    if (a[i] || b[i]) union++;
  }
  return {
    iou: union > 0 ? Number((inter / union).toFixed(3)) : 0,
    recall: aCnt > 0 ? Number((inter / aCnt).toFixed(3)) : 0,
    precision: bCnt > 0 ? Number((inter / bCnt).toFixed(3)) : 0,
  };
}

async function runEval() {
  const dirArg = process.argv.find((a) => a.startsWith('--dir='));
  const evalDir = path.resolve(dirArg ? dirArg.slice(6) : 'benchmarks/floorplan-eval');
  const manifestPath = path.join(evalDir, 'manifest.json');

  if (!fs.existsSync(manifestPath)) {
    console.log(`No benchmark manifest found at ${manifestPath}.`);
    console.log('See benchmarks/floorplan-eval/README.md for sample setup instructions.');
    return;
  }

  const samples = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as GroundTruthSample[];
  const rows: string[] = [
    '| 样本 ID | 预期类型 | 检测类型 | 质检门禁 | Wall IoU | 闭合房间数 | 定尺来源 | 耗时 (ms) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const s of samples) {
    const imgPath = path.join(evalDir, s.imageFile);
    if (!fs.existsSync(imgPath)) continue;
    const t0 = Date.now();
    const buf = fs.readFileSync(imgPath);
    const ext = path.extname(imgPath).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';

    const pre = await postSidecar<{
      normalized_image_base64: string;
      source_type: string;
    }>('/api/v1/preprocess', {
      image_base64: buf.toString('base64'),
      mime_type: mimeType,
    });

    const semPath = s.semanticMapFile ? path.join(evalDir, s.semanticMapFile) : '';
    let gateText = 'NO_SEMANTIC_FILE';
    let wallIou = 'N/A';
    let closedRooms = 'N/A';
    let calSource = 'N/A';

    if (semPath && fs.existsSync(semPath)) {
      const semB64 = fs.readFileSync(semPath).toString('base64');
      const ocr = await postSidecar<{ items: unknown[] }>('/api/v1/ocr', {
        normalized_image_base64: pre.normalized_image_base64,
      });
      const vec = await postSidecar<{
        quality_gate: { passed: boolean };
        calibration?: { source: string };
        walls: Array<{ start_mm: [number, number]; end_mm: [number, number]; thickness_mm: number }>;
        rooms: Array<unknown>;
      }>('/api/v1/vectorize', {
        normalized_image_base64: pre.normalized_image_base64,
        semantic_image_base64: semB64,
        ocr_items: ocr.items,
        target_total_width_mm: s.totalWidthMm ?? null,
      });

      gateText = vec.quality_gate.passed ? 'PASS' : 'FAIL';
      closedRooms = String(vec.rooms.length);
      calSource = vec.calibration?.source || 'N/A';
      if (vec.walls.length > 0 && s.walls.length > 0) {
        const gtMask = await rasterizeWallsMask(s.walls);
        const predMask = await rasterizeWallsMask(
          vec.walls.map((w) => ({ start: w.start_mm, end: w.end_mm, thickness: w.thickness_mm }))
        );
        wallIou = String(computeMaskIoU(gtMask, predMask).iou);
      }
    }

    const elapsed = Date.now() - t0;
    rows.push(
      `| ${s.id} | ${s.expectedSourceType} | ${pre.source_type} | ${gateText} | ${wallIou} | ${closedRooms} | ${calSource} | ${elapsed} |`
    );
  }

  console.log(rows.join('\n'));
}

runEval().catch((err) => {
  console.error(err);
  process.exit(1);
});

export type { BimDocument };
