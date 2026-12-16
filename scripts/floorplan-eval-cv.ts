import fs from 'node:fs';
import path from 'node:path';
import { computeFilteredDimensionAxes } from '../src/shared/bimSchema';
import type {
  SidecarOcrItem,
  SidecarPreprocessResponse,
  SidecarSourceType,
  SidecarVectorizeResponse,
} from '../src/server/services/cvSidecarClient';
import { adaptSidecarOutputToBimDocument } from '../src/server/services/cvToBimAdapter';

/**
 * 0-API-cost, fast deterministic CV regression suite for parse-floorplan.
 * Uses cached_semantic.png + cached_ocr.json under benchmarks/floorplan-eval/cache/<id>/
 * and validates Stage 1 classification + Stage 3-4 structural invariants.
 *
 * Usage:
 *   npm run test:floorplan:cv
 *   npm run test:floorplan:cv -- --category=贝壳链家截图
 *   npm run test:floorplan:cv -- --case=beike_jt1 --strict-cache
 */

export interface GoldenExpect {
  requireGatePass: boolean;
  minRooms: number;
  maxRooms: number;
  minAreaSqm: number;
  maxAreaSqm: number;
  maxFloatingOpenings: number;
  expectedTotalWidthMm?: number;
  dimSumTolerancePct?: number;
}

export interface GoldenCase {
  id: string;
  category: string;
  imagePath: string;
  expectedSourceType: SidecarSourceType;
  tier: 'gate' | 'watchlist';
  excluded?: boolean;
  excludeReason?: string;
  targetTotalWidthMm?: number;
  expect: GoldenExpect;
}

export interface GoldenManifest {
  version: number;
  description: string;
  cases: GoldenCase[];
}

const SIDECAR_URL = (process.env.CV_SIDECAR_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');
const ROOT_DIR = process.cwd();
const MANIFEST_PATH = path.resolve(ROOT_DIR, 'benchmarks/floorplan-eval/manifest.json');
const CACHE_ROOT = path.resolve(ROOT_DIR, 'benchmarks/floorplan-eval/cache');

function getArgValue(prefix: string): string | undefined {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

async function checkSidecarHealth(): Promise<void> {
  try {
    const res = await fetch(`${SIDECAR_URL}/health`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(
      `[test:floorplan:cv] 无法连接本地 CV Sidecar (${SIDECAR_URL}): ${msg}\n请先在另一个终端运行: npm run dev:cv`
    );
    process.exit(2);
  }
}

async function postSidecar<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${SIDECAR_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Sidecar ${endpoint} failed (HTTP ${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as T;
}

function countFloatingOpenings(vec: SidecarVectorizeResponse): number {
  const wallMap = new Map(vec.walls.map((w) => [w.id, w]));
  let floating = 0;
  for (const op of vec.openings) {
    const host = wallMap.get(op.wall_id);
    if (!host) {
      floating++;
      continue;
    }
    if (
      !Number.isFinite(op.t_start) ||
      !Number.isFinite(op.t_end) ||
      op.t_start < -0.02 ||
      op.t_end > 1.02 ||
      op.t_end <= op.t_start
    ) {
      floating++;
    }
  }
  return floating;
}

function checkDimSumInvariant(doc: ReturnType<typeof adaptSidecarOutputToBimDocument>['doc']): boolean {
  const { bounds, xAxes, yAxes } = computeFilteredDimensionAxes(
    doc.base_structure.walls,
    doc.base_structure.openings,
    300
  );
  let sumX = 0;
  for (let i = 0; i < xAxes.length - 1; i++) sumX += xAxes[i + 1] - xAxes[i];
  let sumY = 0;
  for (let i = 0; i < yAxes.length - 1; i++) sumY += yAxes[i + 1] - yAxes[i];
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  return Math.abs(sumX - spanX) <= 2 && Math.abs(sumY - spanY) <= 2;
}

async function main() {
  const filterCategory = getArgValue('--category=');
  const filterCase = getArgValue('--case=');
  const filterTier = getArgValue('--tier=');
  const strictCache = hasFlag('--strict-cache');

  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`Manifest not found: ${MANIFEST_PATH}`);
    process.exit(1);
  }

  await checkSidecarHealth();

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as GoldenManifest;
  const cases = manifest.cases.filter((c) => {
    if (c.excluded) return false;
    if (filterCategory && c.category !== filterCategory) return false;
    if (filterCase && c.id !== filterCase) return false;
    if (filterTier && filterTier !== 'all' && c.tier !== filterTier) return false;
    return true;
  });

  if (cases.length === 0) {
    console.log('没有匹配的回归样本。');
    return;
  }

  const tStartAll = Date.now();
  const rows: string[] = [
    '| 样本 ID | 分组 | 层级 | 分类(预期/实际) | 门禁 | 房间数 | 面积(㎡) | 悬浮门窗 | 尺寸链 | 状态 | 耗时(ms) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  let gatePassed = 0;
  let gateFailed = 0;
  let gateNoCache = 0;
  let watchlistPassed = 0;
  let watchlistWarn = 0;
  let classifyHits = 0;
  const failureDetails: string[] = [];

  for (const c of cases) {
    const t0 = Date.now();
    const imgAbs = path.resolve(ROOT_DIR, c.imagePath);
    if (!fs.existsSync(imgAbs)) {
      const msg = `${c.id}: 原图不存在 (${c.imagePath})`;
      failureDetails.push(msg);
      if (c.tier === 'gate') gateFailed++;
      else watchlistWarn++;
      rows.push(`| ${c.id} | ${c.category} | ${c.tier} | MISSING | - | - | - | - | - | FAIL | 0 |`);
      continue;
    }

    const imgBuf = fs.readFileSync(imgAbs);
    const pre = await postSidecar<SidecarPreprocessResponse>('/api/v1/preprocess', {
      image_base64: imgBuf.toString('base64'),
      mime_type: guessMimeType(imgAbs),
    });

    const classifyOk = pre.source_type === c.expectedSourceType;
    if (classifyOk) classifyHits++;

    const cacheDir = path.join(CACHE_ROOT, c.id);
    const semCachePath = path.join(cacheDir, 'cached_semantic.png');
    const ocrCachePath = path.join(cacheDir, 'cached_ocr.json');
    const hasCache = fs.existsSync(semCachePath) && fs.existsSync(ocrCachePath);

    const caseErrors: string[] = [];
    if (!classifyOk) {
      caseErrors.push(
        `分类不符: expected=${c.expectedSourceType}, got=${pre.source_type} (${pre.classification_reason || ''})`
      );
    }

    let gateText = 'NO_CACHE';
    let roomsText = '-';
    let areaText = '-';
    let floatText = '-';
    let dimSumText = '-';

    if (hasCache) {
      const semB64 = fs.readFileSync(semCachePath).toString('base64');
      const ocrItems = JSON.parse(fs.readFileSync(ocrCachePath, 'utf8')) as SidecarOcrItem[];
      const vec = await postSidecar<SidecarVectorizeResponse>('/api/v1/vectorize', {
        normalized_image_base64: pre.normalized_image_base64,
        semantic_image_base64: semB64,
        ocr_items: ocrItems,
        source_type: pre.source_type,
        ...(c.targetTotalWidthMm ? { target_total_width_mm: c.targetTotalWidthMm } : {}),
      });

      gateText = vec.quality_gate.passed ? 'PASS' : 'FAIL';
      if (c.expect.requireGatePass && !vec.quality_gate.passed) {
        caseErrors.push(`质检门禁未通过: ${vec.quality_gate.reasons.join('; ')}`);
      }

      if (vec.quality_gate.passed) {
        const { doc } = adaptSidecarOutputToBimDocument({
          preprocess: pre,
          vectorize: vec,
          projectName: c.id,
        });
        const roomCount = vec.rooms.length;
        const areaSqm = doc.meta.usable_area_m2;
        const floating = countFloatingOpenings(vec);
        const dimSumOk = checkDimSumInvariant(doc);

        roomsText = String(roomCount);
        areaText = String(areaSqm);
        floatText = String(floating);
        dimSumText = dimSumOk ? 'OK' : 'FAIL';

        if (roomCount < c.expect.minRooms || roomCount > c.expect.maxRooms) {
          caseErrors.push(`房间数越界: ${roomCount} 不在 [${c.expect.minRooms}, ${c.expect.maxRooms}]`);
        }
        if (areaSqm < c.expect.minAreaSqm || areaSqm > c.expect.maxAreaSqm) {
          caseErrors.push(`面积越界: ${areaSqm}㎡ 不在 [${c.expect.minAreaSqm}, ${c.expect.maxAreaSqm}]`);
        }
        if (floating > c.expect.maxFloatingOpenings) {
          caseErrors.push(`存在悬浮门窗: ${floating} > ${c.expect.maxFloatingOpenings}`);
        }
        if (!dimSumOk) {
          caseErrors.push('尺寸链 sum(segments) !== total_span');
        }
      }
    } else if (strictCache && c.tier === 'gate') {
      caseErrors.push(`缺少黄金缓存，请运行: npm run test:floorplan:e2e -- --case=${c.id} --record`);
    }

    const elapsed = Date.now() - t0;
    let statusLabel = 'PASS';
    if (caseErrors.length > 0) {
      statusLabel = c.tier === 'gate' ? 'FAIL' : 'WARN';
      failureDetails.push(`[${c.tier.toUpperCase()}] ${c.id}: ${caseErrors.join(' | ')}`);
      if (c.tier === 'gate') gateFailed++;
      else watchlistWarn++;
    } else if (!hasCache) {
      statusLabel = 'CLS_ONLY';
      if (c.tier === 'gate') gateNoCache++;
      else watchlistPassed++;
    } else {
      if (c.tier === 'gate') gatePassed++;
      else watchlistPassed++;
    }

    const clsCell = `${c.expectedSourceType}/${pre.source_type}${classifyOk ? '' : '!'}`;
    rows.push(
      `| ${c.id} | ${c.category} | ${c.tier} | ${clsCell} | ${gateText} | ${roomsText} | ${areaText} | ${floatText} | ${dimSumText} | ${statusLabel} | ${elapsed} |`
    );
  }

  console.log(rows.join('\n'));
  console.log('');
  console.log(
    `总计 ${cases.length} 样本 | Stage 1 分类命中: ${classifyHits}/${cases.length} | Gate: ${gatePassed} PASS / ${gateNoCache} CLS_ONLY / ${gateFailed} FAIL | Watchlist: ${watchlistPassed} OK / ${watchlistWarn} WARN | 总耗时: ${Date.now() - tStartAll}ms`
  );

  if (gateNoCache > 0) {
    console.log(
      `\n提示：有 ${gateNoCache} 个 gate 样本尚未录制黄金缓存，可执行:\n  npm run test:floorplan:e2e -- --category=贝壳链家截图 --record`
    );
  }

  if (failureDetails.length > 0) {
    console.log('\n详细问题列表:');
    for (const d of failureDetails) {
      console.log(`  - ${d}`);
    }
  }

  if (gateFailed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
