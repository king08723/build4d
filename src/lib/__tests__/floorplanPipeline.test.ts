import assert from 'node:assert/strict';
import sharp from 'sharp';
import type { BimDocument, DesignProposal, Wall } from '../../shared/bimSchema';
import { resolveImageCapabilities } from '../../shared/providerCapabilities';
import { applyScaleCalibrationToDoc } from '../constructionSync';
import { mergeCollinearWalls, splitTJunctions } from '../floorplanRectifier';
import { packageImageGenRequest } from '../../server/providers/assetPackager';
import {
  buildOpenAiImagesGenerationBody,
  isVolcengineArkEndpoint,
  isVolcenginePlanEndpoint,
  normalizeOpenAiEndpointBase,
} from '../../server/providers/imageGenAdapter';
import { readOpenAiSseStream } from '../../server/providers/visionAdapter';
import { HttpTaskError } from '../../server/routes/common';
import { runParseFloorplanTask } from '../../server/routes/aiTasks';
import { renderConstraintAssetsFromBim } from '../../server/services/constraintAssetRenderer';
import type { CvSidecarClient, SidecarVectorizeResponse } from '../../server/services/cvSidecarClient';
import { adaptSidecarOutputToBimDocument } from '../../server/services/cvToBimAdapter';
import { compileFloorplanRenderPrompt } from '../../server/services/floorplanPromptCompiler';
import { runDeterministicStructureCheck } from '../../server/services/floorplanQaEngine';

let passedTests = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passedTests++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function makeSampleDocAndProposal(): { doc: BimDocument; proposal: DesignProposal } {
  const doc: BimDocument = {
    meta: {
      unit: 'mm',
      north_angle_deg: 0,
      usable_area_m2: 65,
      scale_mm_per_px: 10,
      project_name: '单测标准两居',
      baseline_locked: true,
      slab_height_mm: 2800,
      floor_buildup_mm: 50,
    },
    base_structure: {
      walls: [
        { id: 'W1', start: [0, 0], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
        { id: 'W2', start: [8000, 0], end: [8000, 6000], thickness: 240, is_load_bearing: true, demolishable: false },
        { id: 'W3', start: [8000, 6000], end: [0, 6000], thickness: 240, is_load_bearing: true, demolishable: false },
        { id: 'W4', start: [0, 6000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
        { id: 'W5', start: [4200, 0], end: [4200, 6000], thickness: 120, is_load_bearing: false, demolishable: true },
      ],
      openings: [
        { id: 'O1', wall_id: 'W1', type: 'window', offset_from_start: 1200, width: 1800, height: 1500, sill_height_ld: 900, swing_dir: null },
        { id: 'O2', wall_id: 'W4', type: 'entry_door', offset_from_start: 800, width: 950, height: 2100, sill_height_ld: 0, swing_dir: 'left_in' },
        { id: 'O3', wall_id: 'W5', type: 'door', offset_from_start: 2600, width: 850, height: 2100, sill_height_ld: 0, swing_dir: 'right_in' },
      ],
      beams: [],
      mep_nodes: [
        { id: 'M1', type: 'flue', center: [3800, 400], radius: 180, movable: false },
      ],
      rooms: [
        { id: 'R1', original_label: '客厅', polygon: [[0, 0], [4200, 0], [4200, 6000], [0, 6000]], elevation_mm: 0, adjacent_room_ids: ['R2'] },
        { id: 'R2', original_label: '主卧', polygon: [[4200, 0], [8000, 0], [8000, 6000], [4200, 6000]], elevation_mm: 0, adjacent_room_ids: ['R1'] },
      ],
    },
    design_proposals: [],
  };

  const proposal: DesignProposal = {
    proposal_id: 'prop_test_1',
    proposal_name: '标准测试方案',
    design_rationale: '测试方案 B 约束渲染与 QA',
    demolished_walls: [],
    new_walls: [],
    new_openings: [],
    furniture_blocks: [
      { block_name: 'SOFA_3SEAT_2400', room_id: 'R1', insert_point: [2100, 1400], rotation_deg: 0, width: 2400, depth: 950 },
      { block_name: 'TV_CONSOLE_2200', room_id: 'R1', insert_point: [2100, 4200], rotation_deg: 180, width: 2200, depth: 420 },
      { block_name: 'BED_1800x2000', room_id: 'R2', insert_point: [6100, 2400], rotation_deg: 0, width: 1800, depth: 2000 },
      { block_name: 'WARDROBE_2400', room_id: 'R2', insert_point: [6100, 5400], rotation_deg: 180, width: 2400, depth: 600 },
    ],
  };

  return { doc, proposal };
}

function makeSampleVectorizeResponse(passed = true): SidecarVectorizeResponse {
  return {
    quality_gate: {
      passed,
      structure_ratio: passed ? 0.09 : 0.005,
      closed_room_count: passed ? 2 : 0,
      wall_vs_opening_ok: passed,
      noise_color_ratio: passed ? 0.01 : 0.25,
      reasons: passed ? [] : ['有效结构像素过少（占比 0.5% < 2%）'],
    },
    underlay_align_matrix: [1, 0, 0, 0, 1, 0],
    plan_origin_offset_mm: [-1200, -1200],
    aligned_semantic_preview_base64: 'AAAA',
    image_size_px: { width: 800, height: 600 },
    calibration: {
      mm_per_pixel: 15.0,
      source: 'ocr_area',
      confidence: 0.88,
      reference_summary: '已依据 主卧(14.2㎡) 自动定尺',
    },
    walls: [
      { id: 'W1', start_mm: [0, 0], end_mm: [8000, 0], thickness_mm: 240, is_load_bearing: true, structural_role: 'load_bearing_wall', confidence: 0.96 },
      { id: 'W2', start_mm: [8000, 0], end_mm: [8000, 5000], thickness_mm: 240, is_load_bearing: true, structural_role: 'load_bearing_wall', confidence: 0.95 },
      { id: 'W3', start_mm: [8000, 5000], end_mm: [0, 5000], thickness_mm: 240, is_load_bearing: true, structural_role: 'load_bearing_wall', confidence: 0.96 },
      { id: 'W4', start_mm: [0, 5000], end_mm: [0, 0], thickness_mm: 240, is_load_bearing: true, structural_role: 'load_bearing_wall', confidence: 0.94 },
      { id: 'W5', start_mm: [4200, 0], end_mm: [4200, 5000], thickness_mm: 120, is_load_bearing: false, structural_role: 'partition_wall', confidence: 0.91 },
    ],
    openings: [
      { id: 'WIN1', wall_id: 'W1', t_start: 0.2, t_end: 0.45, width_mm: 2000, category: 'window', subtype: 'french_window', sill_height_mm: 100, opening_height_mm: 2100, swing_dir: null },
      { id: 'D1', wall_id: 'W5', t_start: 0.4, t_end: 0.58, width_mm: 900, category: 'door', subtype: 'swing_door', sill_height_mm: 0, opening_height_mm: 2100, swing_dir: 'left_in' },
    ],
    mep_nodes: [
      { id: 'MEP_GHOST_1', type: 'flue', center_mm: [3600, 420], radius_mm: 180, polygon_mm: [[3420, 240], [3780, 240], [3780, 600], [3420, 600]], room_id: 'R1', is_suggested_ghost: true },
    ],
    rooms: [
      { id: 'R1', name: '厨房', room_type: 'kitchen', polygon_mm: [[0, 0], [4200, 0], [4200, 5000], [0, 5000]], area_sqm: 21.0, wall_ids: ['W1', 'W4', 'W5'] },
      { id: 'R2', name: '主卧', room_type: 'bedroom', polygon_mm: [[4200, 0], [8000, 0], [8000, 5000], [4200, 5000]], area_sqm: 19.0, wall_ids: ['W1', 'W2', 'W3', 'W5'] },
    ],
    latency_ms: 410,
  };
}

async function main() {
  console.log('Running Floorplan Pipeline v2 & Scheme B Tests...');

  await test('1. Seedream 5.0 capability resolution and native 2K single-image edit body', () => {
    const caps = resolveImageCapabilities({
      protocol: 'openai',
      model: 'doubao-seedream-5-0-260128',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    });
    assert.equal(caps.preferredEndpoint, 'openai_images_gen');
    assert.equal(caps.maxResolution, '2K');
    assert.equal(caps.supportsNegativePrompt, false);

    const body = buildOpenAiImagesGenerationBody({
      endpointBase: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seedream-5-0-260128',
      promptText: 'Translate to 5-color map',
      images: [{ base64: 'AAA', mimeType: 'image/png' }],
      aspectRatio: '4:3',
      taskKind: 'floorplan_semantic_map',
    });
    assert.equal(body.size, '2K');
    assert.equal(body.sequential_image_generation, 'disabled');
    assert.equal(body.watermark, false);
    assert.equal(body.response_format, 'b64_json');
    assert.equal(body.output_format, 'png');
    assert.equal(body.image, 'data:image/png;base64,AAA');

    assert.equal(
      normalizeOpenAiEndpointBase('https://ark.cn-beijing.volces.com/api/plan'),
      'https://ark.cn-beijing.volces.com/api/plan/v3'
    );
    assert.equal(
      normalizeOpenAiEndpointBase('https://ark.cn-beijing.volces.com/api/plan/v3/'),
      'https://ark.cn-beijing.volces.com/api/plan/v3'
    );
    assert.equal(
      normalizeOpenAiEndpointBase('https://ark.ap-southeast.bytepluses.com/api/coding'),
      'https://ark.ap-southeast.bytepluses.com/api/coding/v3'
    );
    assert.equal(
      normalizeOpenAiEndpointBase('https://ark.cn-beijing.volces.com/api/v3/compatible'),
      'https://ark.cn-beijing.volces.com/api/v3/compatible'
    );
    assert.equal(
      normalizeOpenAiEndpointBase('https://ark.cn-beijing.volces.com'),
      'https://ark.cn-beijing.volces.com/api/v3'
    );
    assert.equal(isVolcengineArkEndpoint('https://ark.cn-beijing.volces.com/api/plan/v3'), true);
    assert.equal(isVolcenginePlanEndpoint('https://ark.cn-beijing.volces.com/api/plan/v3'), true);
    assert.equal(isVolcenginePlanEndpoint('https://ark.cn-beijing.volces.com/api/v3'), false);

    const planCaps = resolveImageCapabilities({
      protocol: 'openai',
      model: 'doubao-seedream-5.5',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    });
    assert.equal(planCaps.preferredEndpoint, 'openai_images_gen');
    assert.equal(planCaps.maxResolution, '2K');

    const epCaps = resolveImageCapabilities({
      protocol: 'openai',
      model: 'ep-20260416234150-zsd4v',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    });
    assert.equal(epCaps.preferredEndpoint, 'openai_images_gen');

    const seedream55PlanBody = buildOpenAiImagesGenerationBody({
      endpointBase: 'https://ark.cn-beijing.volces.com/api/plan/v3',
      model: 'doubao-seedream-5.5',
      promptText: 'Translate to 5-color map',
      images: [{ base64: 'AAA', mimeType: 'image/png' }],
      aspectRatio: '4:3',
      taskKind: 'floorplan_semantic_map',
    });
    assert.equal(seedream55PlanBody.size, '2K');
    assert.equal(seedream55PlanBody.output_format, 'png');
    assert.equal(seedream55PlanBody.background, 'opaque');
    assert.equal(seedream55PlanBody.sequential_image_generation, undefined);

    const minimalPlanBody = buildOpenAiImagesGenerationBody({
      endpointBase: 'https://ark.cn-beijing.volces.com/api/plan/v3',
      model: 'doubao-seedream-5.5',
      promptText: 'Translate to 5-color map',
      images: [
        { base64: 'AAA', mimeType: 'image/png' },
        { base64: 'BBB', mimeType: 'image/png' },
      ],
      aspectRatio: '16:9',
      includeSeedreamExtras: false,
      taskKind: 'floorplan_semantic_map',
    });
    assert.equal(minimalPlanBody.size, '2K');
    assert.equal(minimalPlanBody.watermark, false);
    assert.equal(minimalPlanBody.sequential_image_generation, undefined);
    assert.equal(minimalPlanBody.output_format, undefined);
    assert.equal(minimalPlanBody.background, undefined);
    assert.deepEqual(minimalPlanBody.image, [
      'data:image/png;base64,AAA',
      'data:image/png;base64,BBB',
    ]);
  });

  await test('2. floorplanRectifier geometric helpers handle T-junctions and collinear merging', () => {
    const walls: Wall[] = [
      { id: 'W1', start: [0, 0], end: [4000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W1b', start: [3950, 10], end: [8000, 0], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [2200, 90], end: [2200, 4000], thickness: 120, is_load_bearing: false, demolishable: true },
    ];
    const tSnapped = splitTJunctions(walls, 140);
    assert.equal(tSnapped[2].start[1], 0);
    const merged = mergeCollinearWalls(tSnapped, 60, 120);
    assert.equal(merged.walls.length, 2);
  });

  await test('3. adaptSidecarOutputToBimDocument maps 5-color CV output with affine underlay matrix and ghost MEP', () => {
    const { doc, stats } = adaptSidecarOutputToBimDocument({
      preprocess: {
        normalized_image_base64: 'AAA',
        mime_type: 'image/png',
        width_px: 800,
        height_px: 600,
        scale_ratio: 1,
        skew_angle_deg: 0,
        source_type: 'marketing_color',
      },
      vectorize: makeSampleVectorizeResponse(true),
      projectName: '测试项目',
    });

    assert.equal(doc.meta.pipeline_used, 'semantic_cv_v2');
    assert.equal(doc.meta.calibration?.source, 'ocr_area');
    assert.deepEqual(doc.meta.registration?.underlayAlignMatrix, [15, 0, -1200, 0, 15, -1200]);
    assert.equal(doc.base_structure.walls[0].user_verified, false);
    assert.equal(doc.base_structure.walls[0].structural_role, 'load_bearing_wall');
    assert.equal(doc.base_structure.openings[0].type, 'french_window');
    assert.equal(doc.base_structure.mep_nodes[0].is_suggested_ghost, true);
    assert.equal(stats.orthogonalizedWalls, 5);
  });

  await test('4. applyScaleCalibrationToDoc scales coordinates, underlayAlignMatrix, and marks user_calibrated', () => {
    const { doc } = adaptSidecarOutputToBimDocument({
      preprocess: {
        normalized_image_base64: 'AAA',
        mime_type: 'image/png',
        width_px: 800,
        height_px: 600,
        scale_ratio: 1,
        skew_angle_deg: 0,
        source_type: 'cad',
      },
      vectorize: makeSampleVectorizeResponse(true),
    });

    const scaled = applyScaleCalibrationToDoc(doc, 1.25);
    assert.equal(scaled.base_structure.walls[0].end[0], 10000);
    assert.equal(scaled.meta.calibration?.source, 'user_calibrated');
    assert.equal(scaled.meta.calibration?.confidence, 1);
    assert.deepEqual(scaled.meta.registration?.underlayAlignMatrix, [18.75, 0, -1500, 0, 18.75, -1500]);
  });

  await test('5. runParseFloorplanTask runs Stage 2A+2B in parallel and retries once on gate failure', async () => {
    let translateCalls = 0;
    let ocrCalls = 0;
    let vectorizeCalls = 0;
    const strictFlags: boolean[] = [];

    const mockSidecar: CvSidecarClient = {
      async preprocess() {
        return {
          normalized_image_base64: 'NORM',
          mime_type: 'image/png',
          width_px: 800,
          height_px: 600,
          scale_ratio: 1,
          skew_angle_deg: 0,
          source_type: 'marketing_color',
        };
      },
      async ocr() {
        ocrCalls++;
        return {
          items: [
            {
              text: '14.2㎡',
              confidence: 0.95,
              center_px: [200, 200],
              bbox_px: [[180, 190], [220, 190], [220, 210], [180, 210]],
              parsed_kind: 'area_sqm',
              numeric_value: 14.2,
            },
          ],
          latency_ms: 42,
        };
      },
      async vectorize() {
        vectorizeCalls++;
        return makeSampleVectorizeResponse(vectorizeCalls >= 2);
      },
    };

    const res = await runParseFloorplanTask(
      { imageBase64: 'RAW', mimeType: 'image/png' },
      {
        slot: 'purifier',
        protocol: 'openai',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-5-0-260128',
        apiKey: 'test-key',
        imageEndpointMode: 'auto',
      },
      {
        sidecarClient: mockSidecar,
        customTranslate: async (p) => {
          translateCalls++;
          strictFlags.push(Boolean(p.strictRetry));
          return {
            semanticImageBase64: 'SEM',
            mimeType: 'image/png',
            previewDataUrl: 'data:image/png;base64,SEM',
            latencyMs: 120,
            degradationApplied: [],
            usedModel: p.runtime.model,
          };
        },
      }
    );

    assert.equal(ocrCalls, 1);
    assert.equal(translateCalls, 2);
    assert.equal(vectorizeCalls, 2);
    assert.deepEqual(strictFlags, [false, true]);
    assert.equal(res.extractionMeta.pipelineTrack, 'semantic_cv_v2');
    assert.equal(res.extractionMeta.retryCount, 1);
    assert.equal(res.document.base_structure.walls.length, 5);
  });

  await test('6. runParseFloorplanTask throws QUALITY_GATE_FAILED with comparison previews after retry fails', async () => {
    const failingSidecar: CvSidecarClient = {
      async preprocess() {
        return {
          normalized_image_base64: 'NORM',
          mime_type: 'image/png',
          width_px: 800,
          height_px: 600,
          scale_ratio: 1,
          skew_angle_deg: 0,
          source_type: 'photo',
        };
      },
      async ocr() {
        return { items: [], latency_ms: 10 };
      },
      async vectorize() {
        return makeSampleVectorizeResponse(false);
      },
    };

    let caught: unknown = null;
    try {
      await runParseFloorplanTask(
        { imageBase64: 'RAW', mimeType: 'image/png' },
        {
          slot: 'purifier',
          protocol: 'openai',
          baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
          model: 'doubao-seedream-5-0-260128',
          apiKey: 'test-key',
          imageEndpointMode: 'auto',
        },
        {
          sidecarClient: failingSidecar,
          customTranslate: async () => ({
            semanticImageBase64: 'BAD_SEM',
            mimeType: 'image/png',
            previewDataUrl: 'data:image/png;base64,BAD_SEM',
            latencyMs: 90,
            degradationApplied: [],
            usedModel: 'doubao-seedream-5-0-260128',
          }),
        }
      );
    } catch (err) {
      caught = err;
    }

    assert.ok(caught instanceof HttpTaskError);
    assert.equal(caught.code, 'QUALITY_GATE_FAILED');
    assert.ok(Array.isArray(caught.details?.reasons));
    assert.ok(typeof caught.details?.failedSemanticPreviewDataUrl === 'string');
  });

  await test('7. Scheme B constraintAssetRenderer, assetPackager, promptCompiler, and QA Gate 1 remain intact', async () => {
    const { doc, proposal } = makeSampleDocAndProposal();
    const assets = await renderConstraintAssetsFromBim({
      document: doc,
      proposal,
      targetLongEdgePx: 1024,
    });
    const mBase = await sharp(Buffer.from(assets.structureBaseBase64, 'base64')).metadata();
    assert.equal(mBase.width, assets.widthPx);

    const sfCaps = resolveImageCapabilities({
      protocol: 'openai',
      model: 'Qwen/Qwen-Image-Edit-2509',
      baseUrl: 'https://api.siliconflow.cn/v1',
    });
    const packagedSf = await packageImageGenRequest(
      {
        taskKind: 'floorplan_colored',
        promptText: 'Render 2D plan',
        images: [
          { role: 'structure_base', base64: assets.structureBaseBase64, mimeType: 'image/png' },
          { role: 'zoning_guide', base64: assets.zoningGuideBase64, mimeType: 'image/png' },
        ],
        aspectRatio: assets.aspectRatio,
        targetResolution: '2K',
      },
      sfCaps
    );
    assert.equal(packagedSf.images.length, 1);
    assert.ok(packagedSf.degradationApplied.includes('single_ref_composite_guide'));

    const prompt = compileFloorplanRenderPrompt({
      document: doc,
      proposal,
      styleId: 'modern_minimal',
      capabilities: resolveImageCapabilities({ protocol: 'gemini', model: 'gemini-2.5-flash-image' }),
      hasMoodboardImage: false,
    });
    assert.ok(prompt.includes('Strict 90-degree top-down orthographic 2D architectural floor plan'));

    const alignedCheck = await runDeterministicStructureCheck({
      structureBaseBase64: assets.structureBaseBase64,
      structureMaskBase64: assets.structureMaskBase64,
      generatedBase64: assets.structureBaseBase64,
    });
    assert.equal(alignedCheck.passed, true);
  });

  await test('8. computeFilteredDimensionAxes enforces sum(segments)===total_dim and polygonLabelAnchor stays inside concave rooms', async () => {
    const { computeFilteredDimensionAxes, polygonLabelAnchor } = await import('../../shared/bimSchema');
    // Plan smaller than legacy hardcoded 10800x8200 with dense <300mm wall clutter
    const walls = [
      { id: 'W1', start: [0, 0] as [number, number], end: [6400, 0] as [number, number], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [6400, 0] as [number, number], end: [6400, 5200] as [number, number], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W3', start: [0, 5200] as [number, number], end: [6400, 5200] as [number, number], thickness: 240, is_load_bearing: true, demolishable: false },
      { id: 'W4', start: [0, 0] as [number, number], end: [0, 5200] as [number, number], thickness: 240, is_load_bearing: true, demolishable: false },
      // Dense adjacent ticks 120mm apart (should be filtered out)
      { id: 'W5', start: [3000, 0] as [number, number], end: [3000, 2600] as [number, number], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'W6', start: [3120, 2600] as [number, number], end: [3120, 5200] as [number, number], thickness: 120, is_load_bearing: false, demolishable: true },
    ];
    const { bounds, xAxes, yAxes } = computeFilteredDimensionAxes(walls, [], 300);
    // Must match wall bbox span exactly (not floored to 10800x8200)
    assert.equal(bounds.minX, 0);
    assert.equal(bounds.maxX, 6400);
    assert.equal(bounds.minY, 0);
    assert.equal(bounds.maxY, 5200);
    // Automated invariant: sum(segment_dims) === total_dim === wall_bbox_span
    let sumX = 0;
    for (let i = 0; i < xAxes.length - 1; i++) {
      const seg = xAxes[i + 1] - xAxes[i];
      assert.ok(seg >= 300, `Expected filtered X segment >= 300mm, got ${seg}`);
      sumX += seg;
    }
    assert.equal(sumX, bounds.maxX - bounds.minX);
    let sumY = 0;
    for (let i = 0; i < yAxes.length - 1; i++) {
      const seg = yAxes[i + 1] - yAxes[i];
      assert.ok(seg >= 300, `Expected filtered Y segment >= 300mm, got ${seg}`);
      sumY += seg;
    }
    assert.equal(sumY, bounds.maxY - bounds.minY);

    // Concave L-shaped room whose naive centroid lies outside the polygon
    const lShape: [number, number][] = [
      [0, 0],
      [4000, 0],
      [4000, 1000],
      [1000, 1000],
      [1000, 4000],
      [0, 4000],
    ];
    const anchor = polygonLabelAnchor(lShape);
    // Anchor must be inside either the top bar (y in 0..1000) or left bar (x in 0..1000)
    const insideTop = anchor[0] > 0 && anchor[0] < 4000 && anchor[1] > 0 && anchor[1] < 1000;
    const insideLeft = anchor[0] > 0 && anchor[0] < 1000 && anchor[1] > 0 && anchor[1] < 4000;
    assert.ok(insideTop || insideLeft, `Expected Polylabel anchor inside L-shape, got ${JSON.stringify(anchor)}`);
  });

  await test('9. Profile prompt deltas isolate categories and runParseFloorplanTask forwards sourceType + sourceTypeOverride', async () => {
    const { buildSemantic5ColorPrompt, CORE_5COLOR_CONTRACT } = await import(
      '../../server/services/semanticFloorplanTranslator'
    );
    const cadPrompt = buildSemantic5ColorPrompt({ sourceType: 'cad' });
    const marketingPrompt = buildSemantic5ColorPrompt({ sourceType: 'marketing_color' });
    const photoPrompt = buildSemantic5ColorPrompt({ sourceType: 'photo' });
    const sketchPrompt = buildSemantic5ColorPrompt({ sourceType: 'sketch' });

    for (const p of [cadPrompt, marketingPrompt, photoPrompt, sketchPrompt]) {
      assert.ok(p.includes(CORE_5COLOR_CONTRACT));
    }
    assert.ok(cadPrompt.includes('CAD / Digital Line Drawing'));
    assert.ok(marketingPrompt.includes('Colored / Shaded Marketing Floorplan'));
    assert.ok(photoPrompt.includes('Photographed Printed Floorplan'));
    assert.ok(sketchPrompt.includes('Hand-Drawn Sketch'));
    assert.ok(!marketingPrompt.includes('LK/LG'));

    let capturedOverride: string | undefined;
    let capturedTranslateSourceType: string | undefined;
    let capturedVectorizeSourceType: string | undefined;

    const mockSidecar: CvSidecarClient = {
      async preprocess(params) {
        capturedOverride = params.sourceTypeOverride;
        return {
          normalized_image_base64: 'AAAA',
          mime_type: 'image/png',
          width_px: 800,
          height_px: 600,
          scale_ratio: 1,
          skew_angle_deg: 0,
          source_type: params.sourceTypeOverride || 'marketing_color',
          detected_source_type: 'cad',
          classification_reason: 'manual_override(marketing_color)',
          dark_bg_inverted: false,
        };
      },
      async ocr() {
        return { items: [], latency_ms: 10 };
      },
      async vectorize(params) {
        capturedVectorizeSourceType = params.sourceType;
        return makeSampleVectorizeResponse(true);
      },
    };

    const res = await runParseFloorplanTask(
      {
        imageBase64: 'AAAA',
        mimeType: 'image/png',
        sourceTypeOverride: 'marketing_color',
      },
      {
        slot: 'render',
        protocol: 'openai',
        apiKey: 'test-key',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-5-0-260128',
        imageEndpointMode: 'auto',
      },
      {
        sidecarClient: mockSidecar,
        customTranslate: async (params) => {
          capturedTranslateSourceType = params.sourceType;
          return {
            semanticImageBase64: 'BBBB',
            mimeType: 'image/png',
            previewDataUrl: 'data:image/png;base64,BBBB',
            latencyMs: 50,
            degradationApplied: [],
            usedModel: params.runtime.model,
          };
        },
      }
    );

    assert.equal(capturedOverride, 'marketing_color');
    assert.equal(capturedTranslateSourceType, 'marketing_color');
    assert.equal(capturedVectorizeSourceType, 'marketing_color');
    assert.equal(res.preprocessMeta.sourceType, 'marketing_color');
    assert.equal(res.preprocessMeta.detectedSourceType, 'cad');
    assert.equal(res.preprocessMeta.classificationReason, 'manual_override(marketing_color)');
  });

  await test('10. readOpenAiSseStream reports reasoning_content progress and captures finish_reason', async () => {
    const encoder = new TextEncoder();
    const sseText = [
      'data: {"choices":[{"delta":{"reasoning_content":"step 1 checking rooms"}}]}',
      'data: {"choices":[{"delta":{"content":"{\\"proposal\\":{\\"proposal_id\\":\\"prop_a\\"}}"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      'data: [DONE]',
      '',
    ].join('\n\n');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sseText));
        controller.close();
      },
    });
    const fakeRes = new Response(stream, {
      headers: { 'content-type': 'text/event-stream' },
    });

    const progressMsgs: string[] = [];
    const out = await readOpenAiSseStream(fakeRes, '正在生成方案A', (msg) => {
      progressMsgs.push(msg);
    });

    assert.equal(out.finishReason, 'length');
    assert.deepEqual(JSON.parse(out.text), { proposal: { proposal_id: 'prop_a' } });
    assert.ok(progressMsgs.some((m) => m.includes('深度思考中')));
  });

  console.log(`\nALL FLOORPLAN PIPELINE TESTS PASSED (${passedTests}/${passedTests})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
