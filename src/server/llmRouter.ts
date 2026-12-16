import type { Schema } from '@google/genai';
import {
  ADVANCED_SLOT_FALLBACK,
  ADVANCED_SLOT_META,
  type AdvancedModelSlotId,
  type CoreModelSlotId,
  MODEL_SLOT_META,
  type ModelProtocol,
  type ModelSlotId,
  type RenderEndpointMode,
  type TestModelConnectionResult,
  defaultModelForSlot,
} from '../shared/modelConfig';
import type { ImageTaskKind } from '../shared/providerCapabilities';
import type { AppDatabase } from './db';
import {
  ProviderLlmError,
  buildOpenAiImagesGenerationBody,
  createGeminiClient,
  defaultImageGenAdapter,
  extractOpenAiImageResultItem,
  isVolcengineArkEndpoint,
  isVolcenginePlanEndpoint,
  normalizeGeminiBaseUrl,
  normalizeOpenAiEndpointBase,
} from './providers/imageGenAdapter';
import type { ResolvedSlotRuntime } from './providers/types';
import {
  defaultVisionAdapter,
  extractJsonFromModelText,
} from './providers/visionAdapter';

export type { ResolvedSlotRuntime } from './providers/types';
export {
  normalizeGeminiBaseUrl,
  normalizeOpenAiEndpointBase,
  isVolcengineArkEndpoint,
  isVolcenginePlanEndpoint,
  extractJsonFromModelText,
  buildOpenAiImagesGenerationBody,
  extractOpenAiImageResultItem,
};

export class LlmError extends ProviderLlmError {}

function getSlotLabel(slot: ModelSlotId): string {
  return (
    MODEL_SLOT_META.find((s) => s.id === slot)?.title ||
    ADVANCED_SLOT_META.find((s) => s.id === slot)?.title ||
    slot
  );
}

function isCoreSlot(slot: ModelSlotId): slot is CoreModelSlotId {
  return slot === 'vision' || slot === 'planning' || slot === 'render';
}

export function resolveSlotRuntimeConfig(
  db: AppDatabase,
  userId: string,
  slot: ModelSlotId
): ResolvedSlotRuntime {
  const cfg = db.getDecryptedUserModelConfig(userId);
  const shared = cfg.shared;

  let effectiveSlot: ModelSlotId = slot;
  let slotCfg:
    | {
        useShared: boolean;
        protocol: ModelProtocol;
        baseUrl: string;
        model: string;
        apiKey: string;
        imageEndpointMode?: RenderEndpointMode;
        capabilityOverrides?: ResolvedSlotRuntime['capabilityOverrides'];
      }
    | undefined;
  let resolvedFromFallback: ModelSlotId | undefined;

  if (isCoreSlot(slot)) {
    slotCfg = cfg.slots[slot];
  } else {
    const adv = cfg.advancedSlots?.[slot as AdvancedModelSlotId];
    if (adv && adv.enabled) {
      slotCfg = adv;
    } else {
      const fallbackSlot = ADVANCED_SLOT_FALLBACK[slot as AdvancedModelSlotId];
      effectiveSlot = fallbackSlot;
      slotCfg = cfg.slots[fallbackSlot];
      resolvedFromFallback = fallbackSlot;
    }
  }

  let protocol: ModelProtocol;
  let baseUrl: string;
  let apiKey: string;

  if (slotCfg.useShared) {
    protocol = shared.protocol;
    baseUrl = shared.baseUrl;
    apiKey = shared.apiKey;
  } else {
    protocol = slotCfg.protocol;
    baseUrl = slotCfg.baseUrl || (slotCfg.protocol === shared.protocol ? shared.baseUrl : '');
    apiKey = slotCfg.apiKey || (slotCfg.protocol === shared.protocol ? shared.apiKey : '');
  }

  const model = slotCfg.model?.trim() || defaultModelForSlot(protocol, effectiveSlot);
  const isRenderFamily =
    effectiveSlot === 'render' ||
    effectiveSlot === 'purifier' ||
    effectiveSlot === 'floorplan_render';
  const imageEndpointMode = isRenderFamily ? slotCfg.imageEndpointMode || 'auto' : 'auto';

  if (!apiKey) {
    const allowFallback = process.env.ALLOW_FALLBACK_ENV_KEY === 'true';
    const semanticKey = process.env.SEMANTIC_TRANSLATOR_API_KEY?.trim();
    if (allowFallback && (slot === 'purifier' || effectiveSlot === 'render') && semanticKey) {
      const semanticProto =
        process.env.SEMANTIC_TRANSLATOR_PROTOCOL === 'gemini' ? 'gemini' : 'openai';
      return {
        slot,
        protocol: semanticProto,
        baseUrl:
          process.env.SEMANTIC_TRANSLATOR_BASE_URL?.trim() ||
          (semanticProto === 'openai' ? 'https://ark.cn-beijing.volces.com/api/v3' : ''),
        model:
          process.env.SEMANTIC_TRANSLATOR_MODEL?.trim() ||
          (semanticProto === 'openai' ? 'doubao-seedream-5-0-260128' : 'gemini-2.5-flash-image'),
        apiKey: semanticKey,
        imageEndpointMode: 'auto',
        ...(resolvedFromFallback ? { resolvedFromFallback } : {}),
      };
    }

    const envKey = process.env.GEMINI_API_KEY?.trim();
    if (allowFallback && envKey && envKey !== 'MY_GEMINI_API_KEY') {
      return {
        slot,
        protocol: 'gemini',
        baseUrl: '',
        model: isRenderFamily ? 'gemini-nano-banana-2.1' : 'gemini-4-hydrogen',
        apiKey: envKey,
        imageEndpointMode: 'auto',
        ...(resolvedFromFallback ? { resolvedFromFallback } : {}),
      };
    }

    throw new LlmError(
      400,
      `尚未配置「${getSlotLabel(slot)}」的 API Key，请先点击右上角「模型设置」填写并保存您的密钥。`,
      { code: 'MODEL_CONFIG_REQUIRED', slot: isCoreSlot(effectiveSlot) ? effectiveSlot : slot }
    );
  }

  return {
    slot,
    protocol,
    baseUrl,
    model,
    apiKey,
    imageEndpointMode,
    ...(slotCfg.capabilityOverrides ? { capabilityOverrides: slotCfg.capabilityOverrides } : {}),
    ...(resolvedFromFallback ? { resolvedFromFallback } : {}),
  };
}

export function formatLlmError(
  err: unknown
): { status: number; message: string; code?: string; slot?: ModelSlotId } {
  if (err instanceof LlmError || err instanceof ProviderLlmError) {
    return {
      status: err.status,
      message: err.message,
      code: err.code,
      slot: err.slot,
    };
  }
  const raw = err instanceof Error ? err.message : String(err);
  const statusCode =
    typeof (err as { statusCode?: unknown; status?: unknown })?.statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : undefined;

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    raw.includes('API_KEY_INVALID') ||
    raw.includes('Incorrect API key') ||
    raw.includes('401') ||
    raw.includes('403')
  ) {
    return {
      status: 403,
      message: '模型 API Key 无效或无权访问该模型，请打开右上角「模型设置」检查密钥与 Base URL。',
    };
  }
  if (statusCode === 404 || raw.includes('404') || raw.includes('NOT_FOUND')) {
    return {
      status: 404,
      message: `上游模型或接口地址不存在（404），请检查「模型设置」中的 Model ID 与 Base URL：${raw.slice(0, 140)}`,
    };
  }
  if (statusCode === 429 || raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('rate limit')) {
    return {
      status: 429,
      message: '模型接口请求频率或配额已达上限（429），请稍后重试或更换 API Key。',
    };
  }
  if (
    statusCode === 503 ||
    raw.includes('503') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('high demand')
  ) {
    return {
      status: 503,
      message: '上游 AI 模型服务当前高负载（503），系统已自动重试但仍繁忙，请稍后再试。',
    };
  }
  if (statusCode === 400) {
    return {
      status: 400,
      message: `AI 请求参数或图像输入被上游拒绝：${raw.slice(0, 200)}`,
    };
  }
  return { status: 500, message: `AI 推理服务调用失败：${raw.slice(0, 240)}` };
}

export async function invokeGeminiStructuredJson(params: {
  runtime: ResolvedSlotRuntime;
  promptText: string;
  image?: { base64: string; mimeType: string };
  images?: Array<{ base64: string; mimeType: string }>;
  geminiSchema: Schema;
  progressLabel: string;
  onProgress?: (msg: string) => void;
}): Promise<string> {
  const allImages = params.images?.length
    ? params.images
    : params.image
      ? [params.image]
      : [];
  const res = await defaultVisionAdapter.invokeRawStructuredJson(params.runtime, {
    promptText: params.promptText,
    images: allImages.map((img) => ({ role: 'source', base64: img.base64, mimeType: img.mimeType })),
    geminiSchema: params.geminiSchema,
    openaiJsonHint: '',
    progressLabel: params.progressLabel,
    onProgress: params.onProgress,
  });
  return res.rawText;
}

export async function invokeOpenAiStructuredJson(params: {
  runtime: ResolvedSlotRuntime;
  promptText: string;
  image?: { base64: string; mimeType: string };
  images?: Array<{ base64: string; mimeType: string }>;
  openaiJsonHint: string;
  progressLabel: string;
  onProgress?: (msg: string) => void;
}): Promise<string> {
  const allImages = params.images?.length
    ? params.images
    : params.image
      ? [params.image]
      : [];
  const res = await defaultVisionAdapter.invokeRawStructuredJson(params.runtime, {
    promptText: params.promptText,
    images: allImages.map((img) => ({ role: 'source', base64: img.base64, mimeType: img.mimeType })),
    openaiJsonHint: params.openaiJsonHint,
    progressLabel: params.progressLabel,
    onProgress: params.onProgress,
  });
  return res.rawText;
}

export async function invokeImageRender(params: {
  runtime: ResolvedSlotRuntime;
  promptText: string;
  images: Array<{ base64: string; mimeType: string }>;
  aspectRatio: string;
  imageSize: string;
  editMode?: 'generate' | 'inpaint';
  taskKind?: ImageTaskKind;
}): Promise<{
  imageBase64: string;
  mimeType: string;
  modelNotes?: string;
  degradationApplied?: string[];
}> {
  const { runtime, promptText, images, aspectRatio, imageSize, editMode = 'generate' } = params;
  const taskKind: ImageTaskKind =
    params.taskKind || (editMode === 'inpaint' ? 'interior_inpaint' : 'interior_3d');

  const taggedImages = images.map((img, idx) => ({
    role: (editMode === 'inpaint' && idx === 1
      ? 'inpaint_mask'
      : idx === 0
        ? 'clay'
        : 'style_anchor') as 'inpaint_mask' | 'clay' | 'style_anchor',
    base64: img.base64,
    mimeType: img.mimeType,
  }));

  const validRatio = (['16:9', '4:3', '3:2', '1:1', '3:4', '9:16'].includes(aspectRatio)
    ? aspectRatio
    : '16:9') as '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16';
  const validSize = (['1K', '2K', '4K'].includes(imageSize) ? imageSize : '2K') as
    | '1K'
    | '2K'
    | '4K';

  const res = await defaultImageGenAdapter.generate(runtime, {
    taskKind,
    promptText,
    images: taggedImages,
    aspectRatio: validRatio,
    targetResolution: validSize,
    editMode,
  });

  return {
    imageBase64: res.imageBase64,
    mimeType: res.mimeType,
    modelNotes: res.modelNotes,
    degradationApplied: res.degradationApplied,
  };
}

export async function testModelConnection(
  runtime: ResolvedSlotRuntime
): Promise<TestModelConnectionResult> {
  const startedAt = Date.now();
  const isImageGenSlot =
    runtime.slot === 'render' ||
    runtime.slot === 'purifier' ||
    runtime.slot === 'floorplan_render';

  try {
    if (runtime.protocol === 'gemini') {
      const ai = createGeminiClient(runtime);
      if (isImageGenSlot) {
        await ai.models.get({ model: runtime.model });
        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          message: `Gemini 生图模型 ${runtime.model} 鉴权与节点连通正常`,
        };
      }
      const resp = await ai.models.generateContent({
        model: runtime.model,
        contents: 'Reply with OK only.',
      });
      const text = (resp.text || '').trim();
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        message: `Gemini 模型 ${runtime.model} 响应正常（${text.slice(0, 24) || 'OK'}）`,
      };
    }

    const endpointBase = normalizeOpenAiEndpointBase(runtime.baseUrl);
    if (isImageGenSlot) {
      if (isVolcenginePlanEndpoint(endpointBase)) {
        const probe = await fetch(`${endpointBase}/images/generations`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${runtime.apiKey}`,
          },
          body: JSON.stringify({ model: runtime.model, prompt: '' }),
        });
        const probeErr = probe.ok ? '' : await probe.text().catch(() => '');
        if (probe.status === 401 || probe.status === 403) {
          throw new LlmError(
            probe.status,
            `火山方舟 Agent Plan 鉴权/权限失败（HTTP ${probe.status}）：${probeErr.slice(0, 180)}。请确认填写的是 Agent Plan 专属 API Key，且当前套餐档位包含视觉生图权限。`
          );
        }
        if (probe.status === 404) {
          throw new LlmError(
            404,
            `火山方舟 Agent Plan 未找到模型「${runtime.model}」（HTTP 404）：${probeErr.slice(0, 180)}。可尝试切换为 doubao-seedream-5.0-pro / doubao-seedream-5.0-lite，或核对控制台套餐视觉模型名称。`
          );
        }
        if (probe.status === 400) {
          if (
            /model|endpoint|not\s*found|permission|entitle|plan|unsupported/i.test(probeErr) &&
            !/prompt/i.test(probeErr)
          ) {
            throw new LlmError(
              400,
              `火山方舟 Agent Plan 拒绝模型「${runtime.model}」（HTTP 400）：${probeErr.slice(0, 180)}`
            );
          }
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            message: `火山方舟 Agent Plan 生图端点鉴权通过（未消耗生图额度；待调用模型 ${runtime.model}）`,
          };
        }
        if (probe.ok) {
          return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            message: `火山方舟 Agent Plan 生图模型 ${runtime.model} 连通正常`,
          };
        }
        throw new LlmError(probe.status, `HTTP ${probe.status}: ${probeErr.slice(0, 180)}`);
      }

      const res = await fetch(`${endpointBase}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${runtime.apiKey}` },
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new LlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 160)}`);
      }
      const body = (await res.json().catch(() => ({}))) as { data?: Array<{ id?: string }> };
      const found = Array.isArray(body.data)
        ? body.data.some((m) => m.id === runtime.model)
        : true;
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        message: found
          ? `网关鉴权正常，已匹配到模型 ${runtime.model}`
          : `网关鉴权正常，但 /models 未列出 ${runtime.model}（部分中转站仍可直接调用）`,
      };
    }

    const res = await fetch(`${endpointBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${runtime.apiKey}`,
      },
      body: JSON.stringify({
        model: runtime.model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply with OK only.' }],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 404 && isVolcengineArkEndpoint(endpointBase)) {
        const hint = isVolcenginePlanEndpoint(endpointBase)
          ? `Agent Plan (/api/plan/v3) 请确认使用套餐内支持的模型 ID（如 doubao-seed-2.1-pro / ark-code-latest）与 Agent Plan 专属 Key`
          : `若你使用 Agent Plan 订阅，请切换 Base URL 至 https://ark.cn-beijing.volces.com/api/plan/v3`;
        throw new LlmError(404, `HTTP 404（${hint}）：${errText.slice(0, 140)}`);
      }
      throw new LlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 160)}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const reply = (data.choices?.[0]?.message?.content || 'OK').trim();
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      message: `模型 ${runtime.model} 连通正常（${reply.slice(0, 24)}）`,
    };
  } catch (err) {
    const formatted = formatLlmError(err);
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      message: formatted.message,
    };
  }
}
