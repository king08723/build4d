import assert from 'node:assert/strict';
import type { BimDocument } from '../../shared/bimSchema';
import { CAD_BLOCK_LIBRARY } from '../../shared/cadBlocks';
import { resolveVisionCapabilities } from '../../shared/providerCapabilities';
import {
  PROPOSAL_ITEM_GEMINI_SCHEMA,
  SPATIAL_PLANNER_SYSTEM_PROMPT,
  buildBaseContextSummary,
  buildMainProposalPrompt,
  buildSingleProposalOpenAiJsonHint,
} from '../../server/services/spatialPlanner';
import { renderPlanningGridPng } from '../../server/services/planGridRenderer';
import { readOpenAiSseStream } from '../../server/providers/visionAdapter';

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const sampleDoc: BimDocument = {
  meta: {
    project_name: '测试住宅户型',
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 88,
    slab_height_mm: 2800,
    baseline_locked: true,
    scale_mm_per_px: 10,
  },
  base_structure: {
    walls: [
      { id: 'W1', start: [0, 0], end: [4200, 0], thickness: 200, is_load_bearing: true, demolishable: false },
      { id: 'W2', start: [4200, 0], end: [4200, 3800], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'W3', start: [0, 3800], end: [4200, 3800], thickness: 120, is_load_bearing: false, demolishable: true },
      { id: 'W4', start: [0, 0], end: [0, 3800], thickness: 200, is_load_bearing: true, demolishable: false },
    ],
    rooms: [
      {
        id: 'R1',
        original_label: '主卧',
        room_type: 'bedroom',
        elevation_mm: 0,
        polygon: [
          [0, 0],
          [4200, 0],
          [4200, 3800],
          [0, 3800],
        ],
        adjacent_room_ids: ['R2'],
      },
    ],
    openings: [
      {
        id: 'WIN1',
        wall_id: 'W1',
        type: 'window',
        offset_from_start: 1000,
        width: 1800,
        height: 1500,
        sill_height_ld: 900,
        swing_dir: null,
      },
      {
        id: 'D1',
        wall_id: 'W3',
        type: 'door',
        offset_from_start: 2800,
        width: 900,
        height: 2100,
        sill_height_ld: 0,
        swing_dir: 'left_in',
      },
    ],
    mep_nodes: [
      { id: 'MEP1', type: 'sewage_stack', center: [3900, 300], radius: 120, movable: false },
      { id: 'MEP2', type: 'flue', center: [400, 3400], radius: 180, movable: false },
    ],
    beams: [],
  },
  design_proposals: [],
};

async function main() {
  console.log('\nRunning Spatial Planner & Plan Grid Renderer Tests...\n');

  await test('PROPOSAL_ITEM_GEMINI_SCHEMA sets propertyOrdering with planning_notes before geometry arrays', () => {
    const ordering = PROPOSAL_ITEM_GEMINI_SCHEMA.propertyOrdering;
    assert.ok(Array.isArray(ordering), 'propertyOrdering must be defined');
    const notesIdx = ordering.indexOf('planning_notes');
    const demoIdx = ordering.indexOf('demolished_walls');
    const furnIdx = ordering.indexOf('furniture_blocks');
    assert.ok(notesIdx >= 0, 'planning_notes must be in propertyOrdering');
    assert.ok(notesIdx < demoIdx && notesIdx < furnIdx, 'planning_notes must precede geometry fields');
  });

  await test('buildSingleProposalOpenAiJsonHint injects dynamic proposal_id and proposal_name without prop_a hardcode', () => {
    const hint = buildSingleProposalOpenAiJsonHint({
      id: 'prop_dyn_999',
      name: '自定义方案名称',
    });
    assert.ok(hint.includes('"proposal_id": "prop_dyn_999"'));
    assert.ok(hint.includes('"proposal_name": "自定义方案名称"'));
    assert.ok(!hint.includes('"prop_a"'));
  });

  await test('buildBaseContextSummary groups CAD blocks and computes door NO-GO AABBs & wall innerCoords', () => {
    const ctx = buildBaseContextSummary(sampleDoc);

    assert.ok(ctx.availableBlocks.includes('[Living Room]'));
    assert.ok(ctx.availableBlocks.includes('[Bedroom]'));
    assert.ok(ctx.availableBlocks.includes('[Bathroom & Laundry]'));
    for (const blockName of Object.keys(CAD_BLOCK_LIBRARY)) {
      assert.ok(ctx.availableBlocks.includes(blockName), `Missing block ${blockName}`);
    }

    const lines = ctx.openingSummary.split('\n');
    const d1Line = lines.find((l) => l.includes('D1 (door)'));
    const win1Line = lines.find((l) => l.includes('WIN1 (window)'));
    assert.ok(d1Line && d1Line.includes('NO-GO AABB (FORBIDDEN for furniture):'), 'D1 must include NO-GO AABB');
    assert.ok(win1Line && !win1Line.includes('NO-GO AABB'), 'WIN1 window should not emit door NO-GO AABB');

    assert.ok(ctx.roomClearSummary.includes('innerY='));
    assert.ok(ctx.roomClearSummary.includes('innerX='));
    assert.ok(ctx.roomClearSummary.includes('solid-windowless'));
    assert.ok(ctx.loadBearingWallIds.includes('W1'));
    assert.ok(ctx.demolishableWallIds.includes('W2'));
  });

  await test('buildMainProposalPrompt includes P1-P4 hierarchy, flush-wall formulas, Chinese rationale rule & visual legend', () => {
    const ctx = buildBaseContextSummary(sampleDoc);
    const prompt = buildMainProposalPrompt({
      ctx,
      direction: { id: 'prop_test_1', name: '测试方案', brief: '测试方向' },
      clientBrief: '需要独立书房',
      hasVisualGrid: true,
    });
    assert.ok(SPATIAL_PLANNER_SYSTEM_PROMPT.includes('+X points East'));
    assert.ok(prompt.includes('DECISION PRIORITY HIERARCHY'));
    assert.ok(prompt.includes('VISUAL REFERENCE GRID (ATTACHED PNG)'));
    assert.ok(prompt.includes('cy = innerY + g + depth/2'));
    assert.ok(prompt.includes('Simplified Chinese'));
    assert.ok(prompt.includes('Whole-Home Completeness Mandate'));
    assert.ok(prompt.includes('需要独立书房'));
  });

  await test('resolveVisionCapabilities accurately distinguishes multimodal vs text-only models', () => {
    const dsv4 = resolveVisionCapabilities({ protocol: 'openai', model: 'deepseek-v4.1-flash-1214' });
    assert.equal(dsv4.supportsVision, true);
    assert.equal(dsv4.supportsThinking, true);

    const gem = resolveVisionCapabilities({ protocol: 'gemini', model: 'gemini-2.5-pro' });
    assert.equal(gem.supportsVision, true);
    assert.equal(gem.supportsThinking, true);

    const gpt4o = resolveVisionCapabilities({ protocol: 'openai', model: 'gpt-4o' });
    assert.equal(gpt4o.supportsVision, true);

    const dsChat = resolveVisionCapabilities({ protocol: 'openai', model: 'deepseek-chat' });
    assert.equal(dsChat.supportsVision, false);

    const dsR1 = resolveVisionCapabilities({ protocol: 'openai', model: 'deepseek-r1-250528' });
    assert.equal(dsR1.supportsVision, false);
    assert.equal(dsR1.supportsThinking, true);

    const qwenMax = resolveVisionCapabilities({ protocol: 'openai', model: 'qwen-max' });
    assert.equal(qwenMax.supportsVision, false);
  });

  await test('renderPlanningGridPng outputs valid PNG buffer', async () => {
    const baseImg = await renderPlanningGridPng(sampleDoc.base_structure, { maxEdgePx: 1024 });
    assert.equal(baseImg.mimeType, 'image/png');
    assert.ok(baseImg.width > 0 && baseImg.width <= 1024);
    assert.ok(baseImg.height > 0 && baseImg.height <= 1024);
    const baseBuf = Buffer.from(baseImg.base64, 'base64');
    assert.equal(baseBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Valid PNG signature');
    assert.ok(baseBuf.length > 500, 'Rendered PNG should be non-trivial');
  });

  await test('readOpenAiSseStream aborts with 504 when stream stalls past idleTimeoutMs', async () => {
    const stalledStream = new ReadableStream<Uint8Array>({
      start() {
        // Never enqueue or close — simulates hung upstream SSE stream
      },
    });
    const fakeRes = new Response(stalledStream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const ac = new AbortController();
    let caught: unknown = null;
    try {
      await readOpenAiSseStream(fakeRes, '测试', undefined, {
        idleTimeoutMs: 60,
        abortController: ac,
      });
    } catch (err) {
      caught = err;
    }
    assert.ok(ac.signal.aborted, 'AbortController must be triggered on idle timeout');
    assert.ok(caught instanceof Error, 'Should throw timeout error');
    assert.equal((caught as { status?: number }).status, 504);
  });

  await test('readOpenAiSseStream recognizes delta.reasoning alias and parses JSON content', async () => {
    const encoder = new TextEncoder();
    const sseText = [
      'data: {"choices":[{"delta":{"reasoning":"checking room bounds"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"},"finish_reason":"stop"}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sseText));
        controller.close();
      },
    });
    const fakeRes = new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
    const progressMessages: string[] = [];
    const result = await readOpenAiSseStream(
      fakeRes,
      '测试推理',
      (msg) => progressMessages.push(msg),
      { idleTimeoutMs: 2000 }
    );
    assert.equal(result.text, '{"ok":true}');
    assert.equal(result.finishReason, 'stop');
    assert.ok(result.reasoningChars > 0, 'Should count delta.reasoning characters');
    assert.ok(progressMessages.length > 0, 'Should emit progress updates');
  });

  console.log('\nAll Spatial Planner & Grid Renderer tests passed.\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
