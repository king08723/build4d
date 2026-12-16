import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import type { BimDocument, DesignProposal } from '../shared/bimSchema';
import { getBlock3DSpec } from '../lib/bim3dCatalog';
import { buildBim3dScene } from '../lib/bim3dBuilder';
import { generateCeilingAndLightingPlan } from '../lib/ceilingSolver';
import { mapFixedRenderSlots } from '../lib/renderCameraSolver';
import { buildSlotRenderPrompt } from '../lib/renderPromptBuilder';
import { reconstructPostRenovationRooms } from '../lib/roomTopology';
import {
  AppDatabase,
  StorageError,
  hashPassword,
  maskApiKey,
  verifyPassword,
} from './db';
import {
  LlmError,
  buildOpenAiImagesGenerationBody,
  extractJsonFromModelText,
  extractOpenAiImageResultItem,
  resolveSlotRuntimeConfig,
} from './llmRouter';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

const SAMPLE_DOC: BimDocument = {
  meta: {
    unit: 'mm',
    north_angle_deg: 0,
    usable_area_m2: 88.5,
    scale_mm_per_px: 12,
    project_name: '测试住宅户型',
    baseline_locked: false,
    slab_height_mm: 2850,
    floor_buildup_mm: 50,
  },
  base_structure: {
    walls: [
      {
        id: 'W1',
        start: [0, 0],
        end: [4000, 0],
        thickness: 240,
        is_load_bearing: true,
        demolishable: false,
      },
    ],
    openings: [],
    beams: [],
    mep_nodes: [],
    rooms: [],
  },
  design_proposals: [],
};

function runSelfCheck() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'build4d-check-'));
  const prevEnvEnc = process.env.APP_ENCRYPTION_KEY;
  const prevEnvSes = process.env.SESSION_SECRET;
  const prevFallback = process.env.ALLOW_FALLBACK_ENV_KEY;
  const prevQuota = process.env.USER_STORAGE_QUOTA_MB;

  try {
    process.env.APP_ENCRYPTION_KEY = 'self-check-encryption-key-material';
    process.env.SESSION_SECRET = 'self-check-session-secret-material';
    process.env.ALLOW_FALLBACK_ENV_KEY = 'false';

    // 1. Password hash & verification
    const pwHash = hashPassword('SecretPass123!');
    assert.equal(verifyPassword('SecretPass123!', pwHash), true);
    assert.equal(verifyPassword('WrongPass', pwHash), false);

    // 2. Masking
    assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-1****cdef');
    assert.equal(maskApiKey('short'), '****');

    const db = new AppDatabase(tmpDir);

    // 3. Encryption roundtrip & tamper protection
    const cipher = db.encryptSecret('AIzaSyTestSecretKey98765');
    assert.ok(cipher.startsWith('v1:'));
    assert.ok(!cipher.includes('AIzaSyTestSecretKey98765'));
    assert.equal(db.decryptSecret(cipher), 'AIzaSyTestSecretKey98765');

    // 4. Session signing & tamper detection
    const userA = db.createUser('a@example.com', 'pass1234', 'User A');
    const userB = db.createUser('b@example.com', 'pass1234', 'User B');
    const token = db.signSessionToken(userA.id);
    assert.equal(db.verifySessionToken(token), userA.id);
    assert.equal(db.verifySessionToken(`${token}tampered`), null);

    // 5. Strict BYOK enforcement before saving keys
    assert.throws(
      () => resolveSlotRuntimeConfig(db, userA.id, 'vision'),
      (err: unknown) => err instanceof LlmError && err.code === 'MODEL_CONFIG_REQUIRED'
    );

    // 6. Model config persistence without returning plaintext keys
    const pub = db.saveUserModelConfig(userA.id, {
      shared: {
        protocol: 'openai',
        baseUrl: 'https://relay.example.com/v1',
        apiKey: 'sk-shared-secret-key-9999',
      },
      slots: {
        vision: {
          useShared: true,
          protocol: 'openai',
          baseUrl: '',
          model: 'gpt-4o',
        },
        planning: {
          useShared: false,
          protocol: 'openai',
          baseUrl: 'https://api.deepseek.com/v1',
          model: 'deepseek-chat',
          apiKey: 'sk-deepseek-only-1111',
        },
        render: {
          useShared: true,
          protocol: 'openai',
          baseUrl: '',
          model: 'gpt-image-1',
          imageEndpointMode: 'images_api',
        },
      },
    });
    assert.equal(pub.hasAnyConfiguredKey, true);
    assert.equal(pub.shared.apiKeyHint, 'sk-s****9999');
    assert.ok(!JSON.stringify(pub).includes('sk-shared-secret-key-9999'));
    assert.ok(!JSON.stringify(pub).includes('sk-deepseek-only-1111'));

    const visionRt = resolveSlotRuntimeConfig(db, userA.id, 'vision');
    assert.equal(visionRt.apiKey, 'sk-shared-secret-key-9999');
    const planRt = resolveSlotRuntimeConfig(db, userA.id, 'planning');
    assert.equal(planRt.apiKey, 'sk-deepseek-only-1111');
    assert.equal(planRt.baseUrl, 'https://api.deepseek.com/v1');

    // 7. Project CRUD + disk render persistence + cross-user isolation
    const createdProj = db.createProject(userA.id, { name: '88平项目', doc: SAMPLE_DOC });
    const savedRender = db.saveProjectRender(userA.id, createdProj.project.id, {
      proposalId: 'prop_a',
      proposalName: '方案A',
      slotId: 'living_main',
      slotLabel: '客厅',
      roomId: 'R1',
      roomLabel: '客厅',
      styleId: 'modern_minimal',
      styleLabel: '现代极简',
      lightingLabel: '自然采光',
      aspectRatio: '16:9',
      resolution: '2K',
      isStyleAnchor: true,
      usedStyleAnchor: false,
      usedHiddenWall: false,
      imageDataUrl: TINY_PNG_DATA_URL,
      clayDataUrl: TINY_PNG_DATA_URL,
    });
    assert.ok(savedRender.imageDataUrl.startsWith(`/api/projects/${createdProj.project.id}/renders/`));
    assert.ok(savedRender.clayDataUrl?.includes('kind=clay'));

    const fileInfo = db.getRenderFilePath(userA.id, createdProj.project.id, savedRender.id, 'image');
    assert.ok(fs.existsSync(fileInfo.filePath));

    // 7b. Fixed 5-slot overwrite: re-saving same slotId replaces old record, cleans old image, preserves clay when URL passed
    const overwrittenRender = db.saveProjectRender(userA.id, createdProj.project.id, {
      proposalId: 'prop_a',
      proposalName: '方案A',
      slotId: 'living_main',
      slotLabel: '客厅',
      roomId: 'R1',
      roomLabel: '客厅',
      styleId: 'modern_minimal',
      styleLabel: '现代极简',
      lightingLabel: '自然采光',
      aspectRatio: '16:9',
      resolution: '2K',
      isStyleAnchor: true,
      usedStyleAnchor: false,
      usedHiddenWall: false,
      imageDataUrl: TINY_PNG_DATA_URL,
      clayDataUrl: savedRender.clayDataUrl,
      isInpaintEdit: true,
      editInstruction: '更换沙发材质',
    });
    assert.notEqual(overwrittenRender.id, savedRender.id);
    assert.equal(fs.existsSync(fileInfo.filePath), false);
    assert.ok(overwrittenRender.clayDataUrl?.includes('kind=clay'));
    const reloadedAfterOverwrite = db.getProjectWithRenders(userA.id, createdProj.project.id);
    assert.equal(reloadedAfterOverwrite.renders.length, 1);
    assert.equal(reloadedAfterOverwrite.renders[0].id, overwrittenRender.id);
    const activeFileInfo = db.getRenderFilePath(userA.id, createdProj.project.id, overwrittenRender.id, 'image');
    assert.ok(fs.existsSync(activeFileInfo.filePath));

    assert.throws(
      () => db.getProjectWithRenders(userB.id, createdProj.project.id),
      (err: unknown) => err instanceof StorageError && err.status === 404
    );

    // 8. Quota guard (tiny quota -> 413)
    process.env.USER_STORAGE_QUOTA_MB = '0.00001';
    assert.throws(
      () =>
        db.saveProjectRender(userA.id, createdProj.project.id, {
          proposalId: 'prop_a',
          proposalName: '方案A',
          slotId: 'master_bedroom',
          slotLabel: '主卧',
          roomId: 'R2',
          roomLabel: '主卧',
          styleId: 'modern_minimal',
          styleLabel: '现代极简',
          lightingLabel: '自然采光',
          aspectRatio: '16:9',
          resolution: '2K',
          imageDataUrl: TINY_PNG_DATA_URL,
        }),
      (err: unknown) => err instanceof StorageError && err.status === 413
    );

    // 9. Delete render & project cleans files
    db.deleteProjectRender(userA.id, createdProj.project.id, overwrittenRender.id);
    assert.equal(fs.existsSync(activeFileInfo.filePath), false);
    db.deleteProject(userA.id, createdProj.project.id);
    assert.equal(db.listUserProjects(userA.id).length, 0);

    // 10. JSON extraction tolerance (<think> + markdown fence + trailing commentary)
    const messyModelReply = `<think>分析中 { "ignore": true }</think>\n\`\`\`json\n{"meta":{"unit":"mm"},"note":"braces {inside} string"}\n\`\`\`\n希望这有帮助！`;
    const extracted = extractJsonFromModelText(messyModelReply);
    const parsedJson = JSON.parse(extracted) as { meta: { unit: string }; note: string };
    assert.equal(parsedJson.meta.unit, 'mm');
    assert.equal(parsedJson.note, 'braces {inside} string');

    // 11. SiliconFlow Qwen-Image-Edit request & response compatibility
    const sfBodyGen = buildOpenAiImagesGenerationBody({
      endpointBase: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen-Image-Edit-2509',
      promptText: 'render living room',
      images: [
        { base64: TINY_PNG_BASE64, mimeType: 'image/png' },
        { base64: TINY_PNG_BASE64, mimeType: 'image/jpeg' },
      ],
      aspectRatio: '16:9',
      editMode: 'generate',
    });
    assert.equal(sfBodyGen.image, `data:image/png;base64,${TINY_PNG_BASE64}`);
    assert.equal('image2' in sfBodyGen, false);
    assert.equal(sfBodyGen.num_inference_steps, 40);
    assert.equal(sfBodyGen.cfg, 5.5);
    assert.equal(typeof sfBodyGen.negative_prompt, 'string');
    assert.ok(String(sfBodyGen.negative_prompt).includes('几何方块电视'));
    assert.ok(String(sfBodyGen.negative_prompt).includes('无顶灯'));
    assert.equal('size' in sfBodyGen, false);
    assert.equal('image_size' in sfBodyGen, false);

    const sfBodyInpaint = buildOpenAiImagesGenerationBody({
      endpointBase: 'https://api.siliconflow.cn/v1',
      model: 'Qwen/Qwen-Image-Edit-2509',
      promptText: 'inpaint sofa',
      images: [
        { base64: TINY_PNG_BASE64, mimeType: 'image/png' },
        { base64: TINY_PNG_BASE64, mimeType: 'image/jpeg' },
      ],
      aspectRatio: '16:9',
      editMode: 'inpaint',
    });
    assert.equal(sfBodyInpaint.image2, `data:image/jpeg;base64,${TINY_PNG_BASE64}`);
    assert.equal(sfBodyInpaint.cfg, 4.5);

    const sfItem = extractOpenAiImageResultItem({
      images: [{ url: 'https://api.siliconflow.cn/v1/image/download?id=1' }],
    });
    assert.equal(sfItem?.url, 'https://api.siliconflow.cn/v1/image/download?id=1');

    // 12. Stage 5 commercial render clay geometry & prompt quality invariants
    const tvSpec = getBlock3DSpec('TV_CONSOLE_2200');
    const tvScreenPart = tvSpec.parts.find((p) => p.role === 'screen');
    assert.ok(tvScreenPart, 'TV_CONSOLE_2200 must define a dedicated dark screen part');
    assert.ok(tvScreenPart.depthRatio <= 0.08, 'TV screen part must be slim, not a thick block');

    const livingDoc: BimDocument = {
      ...SAMPLE_DOC,
      base_structure: {
        ...SAMPLE_DOC.base_structure,
        walls: [
          { id: 'W1', start: [0, 0], end: [4800, 0], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W2', start: [4800, 0], end: [4800, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W3', start: [4800, 4000], end: [0, 4000], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W4', start: [0, 4000], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
        ],
        openings: [
          { id: 'O1', wall_id: 'W1', type: 'window', offset_from_start: 1200, width: 2200, height: 1600, sill_height_ld: 800, swing_dir: null },
        ],
        rooms: [
          {
            id: 'R_LIV',
            original_label: '客厅',
            polygon: [[0, 0], [4800, 0], [4800, 4000], [0, 4000]],
            elevation_mm: 0,
            adjacent_room_ids: [],
          },
        ],
      },
    };
    const livingProposal: DesignProposal = {
      proposal_id: 'P_TEST',
      proposal_name: '测试方案',
      design_rationale: '测试',
      demolished_walls: [],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        { block_name: 'TV_CONSOLE_2200', room_id: 'R_LIV', insert_point: [2400, 3600], rotation_deg: 180, width: 2200, depth: 450 },
        { block_name: 'SOFA_3SEAT_2400', room_id: 'R_LIV', insert_point: [2400, 900], rotation_deg: 0, width: 2400, depth: 950 },
      ],
      ceiling_plan: {
        slab_height_mm: 2850,
        floor_buildup_mm: 50,
        zones: [
          {
            id: 'cz_01',
            room_id: 'R_LIV',
            room_label: '客厅',
            kind: 'flat_main',
            polygon: [[0, 0], [4800, 0], [4800, 4000], [0, 4000]],
            drop_mm: 120,
            finish_elevation_mm: 2680,
            material_label: '轻钢龙骨双层石膏板平顶',
          },
          {
            id: 'cz_02',
            room_id: 'R_LIV',
            room_label: '客厅',
            kind: 'perimeter_hvac',
            polygon: [[120, 120], [4680, 120], [4680, 740], [120, 740]],
            drop_mm: 320,
            finish_elevation_mm: 2480,
            material_label: '中央空调边吊',
          },
        ],
        curtain_boxes: [],
        hvac_vents: [
          { id: 'hv_01', room_id: 'R_LIV', kind: 'supply_return', center: [2400, 600], width_mm: 1200, depth_mm: 160, rotation_deg: 0, label: '空调出风口' },
        ],
        luminaires: [
          { id: 'lt_01', room_id: 'R_LIV', kind: 'spotlight', position: [2400, 3300], circuit_id: 'C1', watt_spec: '7W 3500K', label: '电视墙射灯', source: 'auto' },
          { id: 'lt_02', room_id: 'R_LIV', kind: 'linear_strip', position: [1500, 2000], end_position: [3300, 2000], circuit_id: 'C1', watt_spec: '36W 3500K', label: '磁吸轨道灯', source: 'auto' },
        ],
        circuits: [],
      },
    };

    const builtClay = buildBim3dScene(livingDoc, livingProposal, [], {
      mode: 'proposal',
      wardrobeHeightMm: 2400,
      clippingPlanes: [],
      preset: 'clay',
      claySemanticDetail: false,
      showEdges: false,
    });
    let visibleEdgeCount = 0;
    let ceilingFixtureMeshCount = 0;
    let perimeterCoveCount = 0;
    let mainCeilingDepthWrite: boolean | null = null;
    let mainCeilingCastShadow: boolean | null = null;
    builtClay.root.traverse((obj) => {
      if (obj instanceof THREE.LineSegments && obj.userData.isEdgeLine && obj.visible) {
        visibleEdgeCount += 1;
      }
      if (obj instanceof THREE.Mesh && obj.name.startsWith('12_CEILING_FIX_')) {
        ceilingFixtureMeshCount += 1;
      }
      if (obj instanceof THREE.Mesh && obj.name.startsWith('12_CEILING_COVE_SOFFIT_')) {
        perimeterCoveCount += 1;
      }
      if (obj instanceof THREE.Mesh && obj.name === '12_CEILING_GEO_cz_01') {
        mainCeilingDepthWrite = (obj.material as THREE.MeshStandardMaterial).depthWrite;
        mainCeilingCastShadow = obj.castShadow;
      }
    });
    assert.equal(visibleEdgeCount, 0, 'ClayViewfinder showEdges=false must hide wireframe ink lines');
    assert.equal(mainCeilingDepthWrite, true, 'Clay ceiling must be opaque with depthWrite=true');
    assert.equal(mainCeilingCastShadow, false, 'Clay ceiling must not block overhead daylight shadows');
    assert.ok(perimeterCoveCount >= 4, 'Stage 5 clay must generate perimeter stepped soffit around dry flat_main rooms');
    assert.ok(ceilingFixtureMeshCount >= 9, 'Ceiling luminaires, perimeter cove glow, and HVAC grille must be rendered in 3D');
    builtClay.dispose();

    const slots = mapFixedRenderSlots(livingDoc, livingProposal, 2400);
    const livingSlot = slots.find((s) => s.slotId === 'living');
    assert.ok(livingSlot, 'Living slot must resolve');
    const renderPrompt = buildSlotRenderPrompt({
      document: livingDoc,
      proposal: livingProposal,
      slot: livingSlot,
      styleId: 'modern_minimal',
      hasClayBase: true,
      hasLivingStyleAnchor: false,
    });
    assert.ok(renderPrompt.includes('75 寸 4K OLED'), 'Living prompt must explicitly specify OLED TV');
    assert.ok(renderPrompt.includes('显性商业级吊顶与点亮的顶面照明'), 'Prompt must include explicit commercial ceiling & lighting section');
    assert.ok(renderPrompt.includes('结构与细节分工'), 'Prompt must separate structure preservation from detail synthesis');
    assert.ok(!/白模|单色几何块|几何方块|简模/.test(renderPrompt), 'Positive prompt must not leak banned clay/blockout concepts');
    assert.ok(renderPrompt.length < 850, `Prompt must stay concise within Qwen-Image-Edit attention window, got ${renderPrompt.length}`);

    // 13. Room topology & ceiling luminaire coverage when doorway gaps would otherwise over-merge living + bedroom
    const aptDoc: BimDocument = {
      ...SAMPLE_DOC,
      base_structure: {
        ...SAMPLE_DOC.base_structure,
        walls: [
          { id: 'W1', start: [0, 0], end: [8400, 0], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W2', start: [8400, 0], end: [8400, 4200], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W3', start: [8400, 4200], end: [0, 4200], thickness: 240, is_load_bearing: true, demolishable: false },
          { id: 'W4', start: [0, 4200], end: [0, 0], thickness: 240, is_load_bearing: true, demolishable: false },
          // Partial partition wall leaving a wide doorway gap between Living and Master Bedroom
          { id: 'W5', start: [4600, 0], end: [4600, 1800], thickness: 120, is_load_bearing: false, demolishable: true },
        ],
        openings: [
          { id: 'O1', wall_id: 'W1', type: 'window', offset_from_start: 1000, width: 2200, height: 1600, sill_height_ld: 800, swing_dir: null },
        ],
        rooms: [
          { id: 'R_LIV', original_label: '客厅', polygon: [[0, 0], [4600, 0], [4600, 4200], [0, 4200]], elevation_mm: 0, adjacent_room_ids: ['R_MBR'] },
          { id: 'R_MBR', original_label: '主卧', polygon: [[4600, 0], [8400, 0], [8400, 4200], [4600, 4200]], elevation_mm: 0, adjacent_room_ids: ['R_LIV'] },
        ],
      },
    };
    const aptPropBase: DesignProposal = {
      proposal_id: 'P_APT',
      proposal_name: '两室联通测试',
      design_rationale: '测试',
      demolished_walls: [],
      new_walls: [],
      new_openings: [],
      furniture_blocks: [
        { block_name: 'TV_CONSOLE_2200', room_id: 'R_LIV', insert_point: [2200, 3800], rotation_deg: 180, width: 2200, depth: 450 },
        { block_name: 'SOFA_3SEAT_2400', room_id: 'R_LIV', insert_point: [2200, 800], rotation_deg: 0, width: 2400, depth: 950 },
        { block_name: 'BED_1800x2000', room_id: 'R_MBR', insert_point: [6500, 2100], rotation_deg: 0, width: 1800, depth: 2000 },
      ],
    };
    const resolvedRooms = reconstructPostRenovationRooms(aptDoc.base_structure, aptPropBase);
    assert.equal(resolvedRooms.length, 2, 'Over-merged living+bedroom cluster must expand back into 2 distinct rooms');
    const solvedCeiling = generateCeilingAndLightingPlan(aptDoc.meta, aptDoc.base_structure, aptPropBase, resolvedRooms);
    const aptProp: DesignProposal = { ...aptPropBase, post_rooms: resolvedRooms, ceiling_plan: solvedCeiling };
    const aptSlots = mapFixedRenderSlots(aptDoc, aptProp, 2400);
    assert.equal(aptSlots.length, 2);
    for (const s of aptSlots) {
      assert.ok(s.bimContext.luminaires.length > 0, `Slot ${s.slotId} must have auto-generated luminaires`);
    }

    // 14. Advanced slot fallback resolution & independent override
    const fallbackPurifier = resolveSlotRuntimeConfig(db, userA.id, 'purifier');
    assert.equal(fallbackPurifier.resolvedFromFallback, 'render', 'Disabled purifier must fall back to render');
    assert.equal(fallbackPurifier.model, 'gpt-image-1');
    const fallbackQa = resolveSlotRuntimeConfig(db, userA.id, 'qa_vision');
    assert.equal(fallbackQa.resolvedFromFallback, 'vision', 'Disabled qa_vision must fall back to vision');
    assert.equal(fallbackQa.model, 'gpt-4o');

    db.saveUserModelConfig(userA.id, {
      shared: { protocol: 'openai', baseUrl: 'https://relay.example.com/v1' },
      slots: {
        vision: { useShared: true, protocol: 'openai', baseUrl: '', model: 'gpt-4o' },
        planning: { useShared: false, protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        render: { useShared: true, protocol: 'openai', baseUrl: '', model: 'gpt-image-1', imageEndpointMode: 'images_api' },
      },
      advancedSlots: {
        floorplan_render: {
          enabled: true,
          useShared: true,
          protocol: 'openai',
          baseUrl: '',
          model: 'flux-kontext-pro',
          capabilityOverrides: { supportsMultiRef: false, maxResolution: '2K' },
        },
        purifier: {
          enabled: true,
          useShared: true,
          protocol: 'openai',
          baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
          model: 'doubao-seedream-5-0-260128',
        },
      },
    });
    const activeFpRender = resolveSlotRuntimeConfig(db, userA.id, 'floorplan_render');
    assert.equal(activeFpRender.resolvedFromFallback, undefined);
    assert.equal(activeFpRender.model, 'flux-kontext-pro');
    assert.equal(activeFpRender.capabilityOverrides?.supportsMultiRef, false);
    const activePurifier = resolveSlotRuntimeConfig(db, userA.id, 'purifier');
    assert.equal(activePurifier.resolvedFromFallback, undefined);
    assert.equal(activePurifier.model, 'doubao-seedream-5-0-260128');

    // 15. AI Pipeline observability metrics persistence
    const metricId = db.recordPipelineMetric(userA.id, {
      jobKind: 'generate-design-plans',
      sourceType: 'marketing_color',
      model: 'flux-kontext-pro',
      purifierApplied: true,
      wallRecall: 0.89,
      outlineDrift: 0.04,
      qaScore: 91,
      qaPassed: true,
      retryCount: 1,
      degradationApplied: ['single_ref_composite_guide'],
      durationMs: 18500,
    });
    assert.ok(metricId);
    const metrics = db.listPipelineMetrics(userA.id, 10);
    assert.equal(metrics.length, 1);
    assert.equal(metrics[0].qaScore, 91);
    assert.equal(metrics[0].qaPassed, true);
    assert.deepEqual(metrics[0].degradationApplied, ['single_ref_composite_guide']);

    db.close();
    console.log('ALL SELF-CHECKS PASSED (15/15)');
  } finally {
    process.env.APP_ENCRYPTION_KEY = prevEnvEnc;
    process.env.SESSION_SECRET = prevEnvSes;
    process.env.ALLOW_FALLBACK_ENV_KEY = prevFallback;
    process.env.USER_STORAGE_QUOTA_MB = prevQuota;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runSelfCheck();
