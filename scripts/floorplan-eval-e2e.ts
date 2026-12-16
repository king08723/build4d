import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { AppDatabase } from '../src/server/db';
import { resolveSlotRuntimeConfig } from '../src/server/llmRouter';
import type { ResolvedSlotRuntime } from '../src/server/providers/types';
import {
  type SidecarSourceType,
  defaultCvSidecarClient,
} from '../src/server/services/cvSidecarClient';
import { adaptSidecarOutputToBimDocument } from '../src/server/services/cvToBimAdapter';
import { translateTo5ColorSemanticMap } from '../src/server/services/semanticFloorplanTranslator';
import type { GoldenManifest } from './floorplan-eval-cv';

/**
 * Selective E2E runner & golden-cache recorder for parse-floorplan.
 * Calls real Stage 1 (preprocess) + Stage 2A (5-color semantic map) + Stage 2B (OCR) + Stage 3-4 (vectorize).
 * Saves intermediate artifacts to debug_outputs/eval-runs/<timestamp>/<id>/ for root-cause inspection.
 * When --record is passed, writes cached_semantic.png + cached_ocr.json into benchmarks/floorplan-eval/cache/<id>/.
 *
 * Usage:
 *   npm run test:floorplan:e2e -- --case=beike_jt1 --record
 *   npm run test:floorplan:e2e -- --category=marketing_color --limit=2
 *   npm run test:floorplan:e2e -- --case=photo_ps3 --override-type=photo
 */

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

function resolveEvalTranslatorRuntime(userEmail?: string): ResolvedSlotRuntime {
  const semanticKey = process.env.SEMANTIC_TRANSLATOR_API_KEY?.trim();
  if (semanticKey) {
    const protocol = process.env.SEMANTIC_TRANSLATOR_PROTOCOL === 'gemini' ? 'gemini' : 'openai';
    const baseUrl =
      process.env.SEMANTIC_TRANSLATOR_BASE_URL?.trim() ||
      (protocol === 'gemini' ? '' : 'https://ark.cn-beijing.volces.com/api/v3');
    const model =
      process.env.SEMANTIC_TRANSLATOR_MODEL?.trim() ||
      (protocol === 'gemini' ? 'gemini-2.5-flash-image' : 'doubao-seedream-5-0-260128');
    return {
      slot: 'purifier',
      protocol,
      baseUrl,
      apiKey: semanticKey,
      model,
      imageEndpointMode: 'auto',
    };
  }

  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    return {
      slot: 'purifier',
      protocol: 'gemini',
      baseUrl: process.env.GEMINI_BASE_URL?.trim() || '',
      apiKey: geminiKey,
      model: process.env.GEMINI_RENDER_MODEL?.trim() || 'gemini-2.5-flash-image',
      imageEndpointMode: 'auto',
    };
  }

  // Fallback to local BYOK config stored in data/build4d.db (same as web server)
  try {
    const appDb = new AppDatabase();
    const rows = userEmail
      ? (appDb.db
          .prepare('SELECT id AS user_id FROM users WHERE email = ? LIMIT 1')
          .all(userEmail) as Array<{ user_id: string }>)
      : (appDb.db
          .prepare('SELECT user_id FROM user_model_configs ORDER BY updated_at DESC')
          .all() as Array<{ user_id: string }>);

    for (const row of rows) {
      try {
        return resolveSlotRuntimeConfig(appDb, row.user_id, 'purifier');
      } catch {
        // Try next configured user
      }
    }
  } catch {
    // Fall through to helpful error below
  }

  throw new Error(
    '未检测到生图翻译 API Key。请在前端「模型设置」中保存生图/语义底图模型 Key，或在 .env 中配置 SEMANTIC_TRANSLATOR_API_KEY（或 GEMINI_API_KEY）后再运行 test:floorplan:e2e。'
  );
}

async function main() {
  const filterCategory = getArgValue('--category=');
  const filterCase = getArgValue('--case=');
  const overrideType = getArgValue('--override-type=') as SidecarSourceType | undefined;
  const userEmail = getArgValue('--user-email=');
  const limitStr = getArgValue('--limit=');
  const limit = limitStr ? Math.max(1, Number(limitStr)) : undefined;
  const record = hasFlag('--record');

  if (!filterCategory && !filterCase && !limit) {
    console.error(
      '为防止误触发全量 API 调用，请至少指定 --case=<id>、--category=<name> 或 --limit=<n>。'
    );
    process.exit(1);
  }

  const runtime = resolveEvalTranslatorRuntime(userEmail);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as GoldenManifest;
  let cases = manifest.cases.filter((c) => {
    if (c.excluded && !filterCase) return false;
    if (filterCategory && c.category !== filterCategory) return false;
    if (filterCase && c.id !== filterCase) return false;
    return true;
  });
  if (limit) {
    cases = cases.slice(0, limit);
  }
  if (cases.length === 0) {
    console.log('没有匹配的 E2E 样本。');
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDir = path.resolve(ROOT_DIR, 'debug_outputs', 'eval-runs', stamp);
  fs.mkdirSync(runDir, { recursive: true });

  console.log(
    `[test:floorplan:e2e] 模型=${runtime.model} | 样本数=${cases.length} | record=${record} | 诊断目录=${path.relative(ROOT_DIR, runDir)}\n`
  );

  const rows: string[] = [
    '| 样本 ID | 分组 | 分类(预期/实际) | 门禁 | 重试 | 房间数 | 面积(㎡) | OCR | 已录制缓存 | 耗时(ms) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const c of cases) {
    const t0 = Date.now();
    const imgAbs = path.resolve(ROOT_DIR, c.imagePath);
    const caseOutDir = path.join(runDir, c.id);
    fs.mkdirSync(caseOutDir, { recursive: true });

    const imgBuf = fs.readFileSync(imgAbs);
    const pre = await defaultCvSidecarClient.preprocess({
      imageBase64: imgBuf.toString('base64'),
      mimeType: guessMimeType(imgAbs),
      sourceTypeOverride: overrideType,
    });
    fs.writeFileSync(
      path.join(caseOutDir, 'normalized.png'),
      Buffer.from(pre.normalized_image_base64, 'base64')
    );

    const [semFirst, ocrRes] = await Promise.all([
      translateTo5ColorSemanticMap({
        runtime,
        normalizedImageBase64: pre.normalized_image_base64,
        mimeType: pre.mime_type,
        widthPx: pre.width_px,
        heightPx: pre.height_px,
        sourceType: pre.source_type,
        strictRetry: false,
      }),
      defaultCvSidecarClient.ocr({ normalizedImageBase64: pre.normalized_image_base64 }),
    ]);

    let semRes = semFirst;
    let retries = 0;
    let vec = await defaultCvSidecarClient.vectorize({
      normalizedImageBase64: pre.normalized_image_base64,
      semanticImageBase64: semRes.semanticImageBase64,
      ocrItems: ocrRes.items,
      sourceType: pre.source_type,
      targetTotalWidthMm: c.targetTotalWidthMm,
    });

    if (!vec.quality_gate.passed) {
      retries = 1;
      semRes = await translateTo5ColorSemanticMap({
        runtime,
        normalizedImageBase64: pre.normalized_image_base64,
        mimeType: pre.mime_type,
        widthPx: pre.width_px,
        heightPx: pre.height_px,
        sourceType: pre.source_type,
        strictRetry: true,
      });
      vec = await defaultCvSidecarClient.vectorize({
        normalizedImageBase64: pre.normalized_image_base64,
        semanticImageBase64: semRes.semanticImageBase64,
        ocrItems: ocrRes.items,
        sourceType: pre.source_type,
        targetTotalWidthMm: c.targetTotalWidthMm,
      });
    }

    fs.writeFileSync(
      path.join(caseOutDir, 'semantic.png'),
      Buffer.from(semRes.semanticImageBase64, 'base64')
    );
    fs.writeFileSync(path.join(caseOutDir, 'ocr.json'), JSON.stringify(ocrRes.items, null, 2));
    fs.writeFileSync(path.join(caseOutDir, 'vectorize.json'), JSON.stringify(vec, null, 2));
    fs.writeFileSync(
      path.join(caseOutDir, 'meta.json'),
      JSON.stringify(
        {
          id: c.id,
          expectedSourceType: c.expectedSourceType,
          sourceType: pre.source_type,
          detectedSourceType: pre.detected_source_type,
          classificationReason: pre.classification_reason,
          darkBgInverted: pre.dark_bg_inverted,
          model: semRes.usedModel,
          retries,
          qualityGate: vec.quality_gate,
        },
        null,
        2
      )
    );

    let areaText = '-';
    if (vec.quality_gate.passed) {
      const { doc } = adaptSidecarOutputToBimDocument({
        preprocess: pre,
        vectorize: vec,
        projectName: c.id,
      });
      areaText = String(doc.meta.usable_area_m2);
    }

    let recorded = 'NO';
    if (record) {
      const cacheDir = path.join(CACHE_ROOT, c.id);
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(cacheDir, 'cached_semantic.png'),
        Buffer.from(semRes.semanticImageBase64, 'base64')
      );
      fs.writeFileSync(
        path.join(cacheDir, 'cached_ocr.json'),
        JSON.stringify(ocrRes.items, null, 2)
      );
      fs.writeFileSync(
        path.join(cacheDir, 'meta.json'),
        JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            model: semRes.usedModel,
            sourceType: pre.source_type,
            classificationReason: pre.classification_reason,
            gatePassed: vec.quality_gate.passed,
          },
          null,
          2
        )
      );
      recorded = 'YES';
    }

    const elapsed = Date.now() - t0;
    rows.push(
      `| ${c.id} | ${c.category} | ${c.expectedSourceType}/${pre.source_type} | ${vec.quality_gate.passed ? 'PASS' : 'FAIL'} | ${retries} | ${vec.rooms.length} | ${areaText} | ${ocrRes.items.length} | ${recorded} | ${elapsed} |`
    );
  }

  console.log(rows.join('\n'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
