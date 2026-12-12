import { GoogleGenAI, ThinkingLevel, type Schema } from '@google/genai';
import net from 'net';
import {
  MODEL_SLOT_META,
  type ModelProtocol,
  type ModelSlotId,
  type RenderEndpointMode,
  type TestModelConnectionResult,
  defaultModelForSlot,
} from '../shared/modelConfig';
import type { AppDatabase } from './db';

export interface ResolvedSlotRuntime {
  slot: ModelSlotId;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  imageEndpointMode: RenderEndpointMode;
}

export class LlmError extends Error {
  status: number;
  code?: string;
  slot?: ModelSlotId;
  constructor(status: number, message: string, opts?: { code?: string; slot?: ModelSlotId }) {
    super(message);
    this.status = status;
    this.code = opts?.code;
    this.slot = opts?.slot;
  }
}

function getSlotLabel(slot: ModelSlotId): string {
  return MODEL_SLOT_META.find((s) => s.id === slot)?.title || slot;
}

export function normalizeGeminiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed === 'https://generativelanguage.googleapis.com') return '';
  return trimmed.replace(/\/v1beta$/i, '');
}

export function normalizeOpenAiEndpointBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.openai.com/v1';
  if (/\/(v\d+|compatible-mode\/v1|openai\/v1)$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}/v1`;
}

export function resolveSlotRuntimeConfig(
  db: AppDatabase,
  userId: string,
  slot: ModelSlotId
): ResolvedSlotRuntime {
  const cfg = db.getDecryptedUserModelConfig(userId);
  const slotCfg = cfg.slots[slot];
  const shared = cfg.shared;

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

  const model = slotCfg.model?.trim() || defaultModelForSlot(protocol, slot);
  const imageEndpointMode = slot === 'render' ? slotCfg.imageEndpointMode || 'auto' : 'auto';

  if (!apiKey) {
    const allowFallback = process.env.ALLOW_FALLBACK_ENV_KEY === 'true';
    const envKey = process.env.GEMINI_API_KEY?.trim();
    if (allowFallback && envKey && envKey !== 'MY_GEMINI_API_KEY') {
      return {
        slot,
        protocol: 'gemini',
        baseUrl: '',
        model: slot === 'render' ? 'gemini-nano-banana-2.1' : 'gemini-4-hydrogen',
        apiKey: envKey,
        imageEndpointMode: 'auto',
      };
    }

    throw new LlmError(
      400,
      `尚未配置「${getSlotLabel(slot)}」的 API Key，请先点击右上角「模型设置」填写并保存您的密钥。`,
      { code: 'MODEL_CONFIG_REQUIRED', slot }
    );
  }

  return {
    slot,
    protocol,
    baseUrl,
    model,
    apiKey,
    imageEndpointMode,
  };
}

export function extractJsonFromModelText(raw: string): string {
  let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenceMatch && fenceMatch[1]?.trim()) {
    const candidate = fenceMatch[1].trim();
    if (candidate.startsWith('{') || candidate.startsWith('[')) {
      text = candidate;
    }
  }

  const firstBrace = text.indexOf('{');
  if (firstBrace < 0) return text;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = firstBrace; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return text.slice(firstBrace, i + 1);
      }
    }
  }

  return text.slice(firstBrace);
}

export function formatLlmError(err: unknown): { status: number; message: string; code?: string; slot?: ModelSlotId } {
  if (err instanceof LlmError) {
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

async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const statusCode =
        typeof (err as { statusCode?: unknown; status?: unknown })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : undefined;
      const isTransient =
        statusCode === 500 ||
        statusCode === 503 ||
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('high demand') ||
        msg.includes('DEADLINE_EXCEEDED') ||
        msg.includes('ECONNRESET') ||
        msg.includes('fetch failed');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
  throw lastErr;
}

function createGeminiClient(runtime: Pick<ResolvedSlotRuntime, 'apiKey' | 'baseUrl'>): GoogleGenAI {
  const cleanBase = normalizeGeminiBaseUrl(runtime.baseUrl || '');
  return new GoogleGenAI({
    apiKey: runtime.apiKey,
    httpOptions: cleanBase ? { baseUrl: cleanBase } : undefined,
  });
}

function supportsThinkingConfig(modelName: string): boolean {
  const lower = modelName.toLowerCase();
  return (
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3') ||
    lower.includes('gemini-4')
  );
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
  const ai = createGeminiClient(params.runtime);
  const allImages = params.images?.length
    ? params.images
    : params.image
      ? [params.image]
      : [];
  const contents =
    allImages.length > 0
      ? {
          parts: [
            ...allImages.map((img) => ({
              inlineData: { mimeType: img.mimeType, data: img.base64 },
            })),
            { text: params.promptText },
          ],
        }
      : params.promptText;

  const runStream = async (withThinking: boolean): Promise<string> => {
    const stream = await ai.models.generateContentStream({
      model: params.runtime.model,
      contents,
      config: {
        ...(withThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } } : {}),
        responseMimeType: 'application/json',
        responseSchema: params.geminiSchema,
      },
    });

    let acc = '';
    for await (const chunk of stream) {
      if (chunk.text) {
        acc += chunk.text;
        params.onProgress?.(`${params.progressLabel}（${(acc.length / 1024).toFixed(1)} KB）...`);
      }
    }
    return extractJsonFromModelText(acc);
  };

  return callWithRetry(async () => {
    const wantThinking = supportsThinkingConfig(params.runtime.model);
    try {
      return await runStream(wantThinking);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (wantThinking && (msg.includes('thinking') || msg.includes('400'))) {
        return await runStream(false);
      }
      throw err;
    }
  });
}

async function readOpenAiSseStream(
  res: Response,
  progressLabel: string,
  onProgress?: (msg: string) => void
): Promise<string> {
  if (!res.body) {
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return extractJsonFromModelText(json.choices?.[0]?.message?.content || '');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let acc = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{
            delta?: { content?: string };
            message?: { content?: string };
          }>;
        };
        const piece =
          parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content ?? '';
        if (piece) {
          acc += piece;
          onProgress?.(`${progressLabel}（${(acc.length / 1024).toFixed(1)} KB）...`);
        }
      } catch {
        // Ignore partial non-JSON SSE comments
      }
    }
  }

  return extractJsonFromModelText(acc);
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
  const endpoint = `${normalizeOpenAiEndpointBase(params.runtime.baseUrl)}/chat/completions`;
  const allImages = params.images?.length
    ? params.images
    : params.image
      ? [params.image]
      : [];
  const userContent =
    allImages.length > 0
      ? [
          ...allImages.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
          })),
          { type: 'text', text: `${params.promptText}\n\n${params.openaiJsonHint}` },
        ]
      : `${params.promptText}\n\n${params.openaiJsonHint}`;

  const doRequest = async (withResponseFormat: boolean): Promise<string> => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.runtime.apiKey}`,
      },
      body: JSON.stringify({
        model: params.runtime.model,
        stream: true,
        ...(withResponseFormat ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          {
            role: 'system',
            content: '你是住宅建筑 BIM 与室内空间规划专家。请严格只输出合法的单个 JSON 对象，不要包含额外解释文本。',
          },
          { role: 'user', content: userContent },
        ],
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const e = new LlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
      throw e;
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return extractJsonFromModelText(json.choices?.[0]?.message?.content || '');
    }

    return readOpenAiSseStream(res, params.progressLabel, params.onProgress);
  };

  return callWithRetry(async () => {
    try {
      return await doRequest(true);
    } catch (err) {
      if (err instanceof LlmError && err.status === 400) {
        return await doRequest(false);
      }
      throw err;
    }
  });
}

// ---- Image Rendering (Gemini Native + OpenAI Compatible) ----

function isBlockedPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower === '::1') return true;
  if (!net.isIP(lower)) return false;
  if (lower.startsWith('127.') || lower.startsWith('10.') || lower.startsWith('169.254.')) return true;
  if (lower.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(lower)) return true;
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true;
  return false;
}

function sniffImageMimeFromBuffer(buf: Buffer, headerMime?: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  const cleanHeader = (headerMime || '').split(';')[0].trim().toLowerCase();
  if (cleanHeader === 'image/png' || cleanHeader === 'image/jpeg' || cleanHeader === 'image/webp') {
    return cleanHeader;
  }
  return 'image/png';
}

async function fetchExternalImageAsBase64(urlStr: string): Promise<{ imageBase64: string; mimeType: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new LlmError(502, '生图模型返回了无效的图片链接');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new LlmError(502, '生图模型返回的图片链接协议不受支持');
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    throw new LlmError(502, '拒绝拉取内网地址的图片输出');
  }

  const res = await fetch(parsed.toString());
  if (!res.ok) {
    throw new LlmError(502, `下载模型生成的图片失败（HTTP ${res.status}）`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > 20 * 1024 * 1024) {
    throw new LlmError(502, '生成的图片体积异常或超过 20MB 限制');
  }
  const mimeType = sniffImageMimeFromBuffer(buf, res.headers.get('content-type') || undefined);
  return { imageBase64: buf.toString('base64'), mimeType };
}

function mapAspectRatioToOpenAiSize(aspectRatio: string): string {
  switch (aspectRatio) {
    case '16:9':
    case '3:2':
    case '4:3':
      return '1536x1024';
    case '3:4':
    case '9:16':
      return '1024x1536';
    default:
      return '1024x1024';
  }
}

export async function invokeImageRender(params: {
  runtime: ResolvedSlotRuntime;
  promptText: string;
  images: Array<{ base64: string; mimeType: string }>;
  aspectRatio: string;
  imageSize: string;
  editMode?: 'generate' | 'inpaint';
}): Promise<{ imageBase64: string; mimeType: string; modelNotes?: string }> {
  const { runtime, promptText, images, aspectRatio, imageSize, editMode = 'generate' } = params;

  if (runtime.protocol === 'gemini') {
    return invokeGeminiImageRender(runtime, promptText, images, aspectRatio, imageSize);
  }
  return invokeOpenAiImageRender(runtime, promptText, images, aspectRatio, editMode);
}

async function invokeGeminiImageRender(
  runtime: ResolvedSlotRuntime,
  promptText: string,
  images: Array<{ base64: string; mimeType: string }>,
  aspectRatio: string,
  imageSize: string
): Promise<{ imageBase64: string; mimeType: string; modelNotes?: string }> {
  const ai = createGeminiClient(runtime);
  const isNanoBanana = runtime.model.toLowerCase().includes('nano-banana');

  const runViaGenerateContent = async () => {
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
      { text: promptText },
      ...images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })),
    ];
    const resp = await ai.models.generateContent({
      model: runtime.model,
      contents: { parts },
      config: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: {
          aspectRatio,
          imageSize,
        },
      },
    });

    let imageBase64: string | null = null;
    let mimeType = 'image/png';
    const notes: string[] = [];
    for (const cand of resp.candidates || []) {
      for (const part of cand.content?.parts || []) {
        if (part.inlineData?.data && !imageBase64) {
          imageBase64 = part.inlineData.data;
          mimeType = part.inlineData.mimeType || 'image/png';
        } else if (part.text?.trim()) {
          notes.push(part.text.trim());
        }
      }
    }
    if (!imageBase64) {
      throw new LlmError(
        502,
        notes.length > 0
          ? `生图模型未返回图像数据（返回说明：${notes.join(' ').slice(0, 180)}）`
          : '生图模型未返回图像数据，请检查模型是否为支持图像生成的 Gemini 模型。'
      );
    }
    return { imageBase64, mimeType, modelNotes: notes.join('\n').trim() || undefined };
  };

  if (!isNanoBanana) {
    return callWithRetry(runViaGenerateContent);
  }

  return callWithRetry(async () => {
    try {
      const inputItems: Array<
        { type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }
      > = [
        { type: 'text', text: promptText },
        ...images.map((img) => ({
          type: 'image' as const,
          mime_type: img.mimeType,
          data: img.base64,
        })),
      ];
      const interaction = await ai.interactions.create({
        model: runtime.model,
        input: inputItems,
        response_format: {
          type: 'image',
          aspect_ratio: aspectRatio as '16:9',
          image_size: imageSize as '2K',
          delivery: 'inline',
        },
      });

      let imageBase64: string | null = interaction.output_image?.data || null;
      let mimeType = interaction.output_image?.mime_type || 'image/png';
      const notes: string[] = [];
      if (interaction.output_text?.trim()) notes.push(interaction.output_text.trim());
      for (const step of interaction.steps || []) {
        if (step.type !== 'model_output') continue;
        for (const content of step.content || []) {
          if (content.type === 'image' && content.data && !imageBase64) {
            imageBase64 = content.data;
            mimeType = content.mime_type || 'image/png';
          } else if (content.type === 'text' && content.text?.trim()) {
            notes.push(content.text.trim());
          }
        }
      }
      if (!imageBase64) {
        return await runViaGenerateContent();
      }
      return { imageBase64, mimeType, modelNotes: notes.join('\n').trim() || undefined };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('404') || msg.includes('interactions') || msg.includes('not supported')) {
        return await runViaGenerateContent();
      }
      throw err;
    }
  });
}

const INTERIOR_RENDER_NEGATIVE_PROMPT =
  '3D白模, 灰模, 素模, 白模贴材质感, 线框, 网格线, CAD图纸, 施工图, 建筑模型截面, 剖切断面, 几何方块电视, 单色块屏幕, 光秃平板天花板, 无吊顶, 无顶灯, 积木家具, 毛坯墙面, 塑料感, 廉价CG, 卡通, 3D游戏画面, 低画质, 模糊, 噪点, 过曝, 透视畸变, 弯曲墙体, 悬浮家具, 文字, 水印, Logo, 边框, clay render, untextured 3d blockout, gray model, wireframe, grid lines, plain geometric block TV, blank box screen, flat bare ceiling without lights, blocky primitive furniture, plastic cgi, cartoon, lowres, blurry, distorted perspective, watermark, text';

export function buildOpenAiImagesGenerationBody(params: {
  endpointBase: string;
  model: string;
  promptText: string;
  images: Array<{ base64: string; mimeType: string }>;
  aspectRatio: string;
  editMode?: 'generate' | 'inpaint';
  includeCfg?: boolean;
}): Record<string, unknown> {
  const {
    endpointBase,
    model,
    promptText,
    images,
    aspectRatio,
    editMode = 'generate',
    includeCfg = true,
  } = params;
  const lowerEndpoint = endpointBase.toLowerCase();
  const lowerModel = model.toLowerCase();
  const isSiliconFlow = lowerEndpoint.includes('siliconflow');
  const isQwenImageEdit = lowerModel.includes('qwen-image-edit');

  const body: Record<string, unknown> = {
    model,
    prompt: promptText,
  };

  if (images.length > 0) {
    body.image = `data:${images[0].mimeType};base64,${images[0].base64}`;
    // ponytail: in generate mode, avoid sending living-room image2 to Qwen-Image-Edit so rooms don't bleed into each other
    if (images[1] && (!isQwenImageEdit || editMode === 'inpaint')) {
      body.image2 = `data:${images[1].mimeType};base64,${images[1].base64}`;
    }
    if (images[2] && (!isQwenImageEdit || editMode === 'inpaint')) {
      body.image3 = `data:${images[2].mimeType};base64,${images[2].base64}`;
    }
  }

  if (isSiliconFlow || isQwenImageEdit) {
    body.negative_prompt = INTERIOR_RENDER_NEGATIVE_PROMPT;
    body.num_inference_steps = 40;
    if (includeCfg && isQwenImageEdit) {
      // Higher CFG in generate mode encourages full commercial detail synthesis (ceiling, lights, TV, decor) over raw clay blocks
      body.cfg = editMode === 'inpaint' ? 4.5 : 5.5;
    }
    // SiliconFlow Qwen-Image-Edit derives output size from input image and rejects size/image_size
    if (!isQwenImageEdit) {
      body.image_size = aspectRatio === '1:1' ? '1024x1024' : '1024x576';
    }
  } else {
    body.size = mapAspectRatioToOpenAiSize(aspectRatio);
    body.response_format = 'b64_json';
  }

  return body;
}

export function extractOpenAiImageResultItem(json: unknown): {
  b64_json?: string;
  url?: string;
  revised_prompt?: string;
} | null {
  if (!json || typeof json !== 'object') return null;
  const obj = json as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    images?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
  };
  return obj.data?.[0] || obj.images?.[0] || null;
}

async function invokeOpenAiImageRender(
  runtime: ResolvedSlotRuntime,
  promptText: string,
  images: Array<{ base64: string; mimeType: string }>,
  aspectRatio: string,
  editMode: 'generate' | 'inpaint' = 'generate'
): Promise<{ imageBase64: string; mimeType: string; modelNotes?: string }> {
  const endpointBase = normalizeOpenAiEndpointBase(runtime.baseUrl);
  const lowerModel = runtime.model.toLowerCase();
  const mode: 'images_api' | 'chat_completions' =
    runtime.imageEndpointMode === 'auto'
      ? lowerModel.includes('gemini') ||
        lowerModel.includes('nano-banana') ||
        lowerModel.includes('gpt-4o-image') ||
        lowerModel.includes('image-preview')
        ? 'chat_completions'
        : 'images_api'
      : runtime.imageEndpointMode;

  if (mode === 'chat_completions') {
    return callWithRetry(async () => {
      const content = [
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
        })),
        { type: 'text', text: promptText },
      ];
      const res = await fetch(`${endpointBase}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.apiKey}`,
        },
        body: JSON.stringify({
          model: runtime.model,
          messages: [{ role: 'user', content }],
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new LlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{
          message?: {
            content?: unknown;
            images?: Array<{ image_url?: { url?: string }; url?: string; b64_json?: string }>;
          };
        }>;
      };
      const msg = data.choices?.[0]?.message;
      const imgUrlCandidate =
        msg?.images?.[0]?.image_url?.url || msg?.images?.[0]?.url;
      if (msg?.images?.[0]?.b64_json) {
        return { imageBase64: msg.images[0].b64_json, mimeType: 'image/png' };
      }
      if (imgUrlCandidate) {
        return resolveImageUriOrDataUrl(imgUrlCandidate);
      }

      const rawContent = typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content || '');
      const dataUrlMatch = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/.exec(rawContent);
      if (dataUrlMatch) {
        return { imageBase64: dataUrlMatch[2], mimeType: dataUrlMatch[1].toLowerCase() };
      }
      const mdUrlMatch = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(rawContent) || /(https?:\/\/[^\s"'<>]+)/.exec(rawContent);
      if (mdUrlMatch?.[1]) {
        return fetchExternalImageAsBase64(mdUrlMatch[1]);
      }

      throw new LlmError(
        502,
        `当前 OpenAI 兼容模型未返回图片内容（文本回复：${rawContent.slice(0, 140)}）。可在「模型设置」切换接口模式或更换支持生图的模型。`
      );
    });
  }

  // images_api mode (/images/edits with fallback to /images/generations; SiliconFlow & Qwen-Image-Edit go directly to JSON /images/generations)
  return callWithRetry(async () => {
    const size = mapAspectRatioToOpenAiSize(aspectRatio);
    const preferJsonGenerations =
      endpointBase.toLowerCase().includes('siliconflow') ||
      lowerModel.includes('qwen-image-edit');

    const postJsonGenerations = (includeCfg = true) =>
      fetch(`${endpointBase}/images/generations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${runtime.apiKey}`,
        },
        body: JSON.stringify(
          buildOpenAiImagesGenerationBody({
            endpointBase,
            model: runtime.model,
            promptText,
            images,
            aspectRatio,
            editMode,
            includeCfg,
          })
        ),
      });

    let res: Response;
    if (images.length > 0 && !preferJsonGenerations) {
      const form = new FormData();
      form.append('model', runtime.model);
      form.append('prompt', promptText);
      form.append('size', size);
      images.forEach((img, idx) => {
        const bytes = Buffer.from(img.base64, 'base64');
        const ext = img.mimeType.includes('png') ? 'png' : 'jpg';
        form.append(
          images.length === 1 ? 'image' : 'image[]',
          new Blob([bytes], { type: img.mimeType }),
          `ref_${idx}.${ext}`
        );
      });
      res = await fetch(`${endpointBase}/images/edits`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runtime.apiKey}` },
        body: form,
      });

      if (res.status === 404 || res.status === 405) {
        res = await postJsonGenerations(true);
      }
    } else {
      res = await postJsonGenerations(true);
    }

    if (!res.ok && res.status === 400 && preferJsonGenerations) {
      const firstErr = await res.text().catch(() => '');
      if (firstErr.toLowerCase().includes('cfg')) {
        res = await postJsonGenerations(false);
      } else {
        throw new LlmError(res.status, `HTTP ${res.status}: ${firstErr.slice(0, 220)}`);
      }
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new LlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
    }

    const json = await res.json();
    const item = extractOpenAiImageResultItem(json);
    if (item?.b64_json) {
      return {
        imageBase64: item.b64_json,
        mimeType: 'image/png',
        modelNotes: item.revised_prompt || undefined,
      };
    }
    if (item?.url) {
      const fetched = await fetchExternalImageAsBase64(item.url);
      return { ...fetched, modelNotes: item.revised_prompt || undefined };
    }
    throw new LlmError(502, '生图接口响应中未包含 b64_json 或图片 url');
  });
}

async function resolveImageUriOrDataUrl(
  uri: string
): Promise<{ imageBase64: string; mimeType: string }> {
  const match = /^data:(image\/[^;,]+);base64,(.*)$/i.exec(uri.trim());
  if (match) {
    return { mimeType: match[1].toLowerCase(), imageBase64: match[2].trim() };
  }
  return fetchExternalImageAsBase64(uri);
}

// ---- Connection Test ----

export async function testModelConnection(
  runtime: ResolvedSlotRuntime
): Promise<TestModelConnectionResult> {
  const startedAt = Date.now();
  try {
    if (runtime.protocol === 'gemini') {
      const ai = createGeminiClient(runtime);
      if (runtime.slot === 'render') {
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

    // OpenAI compatible
    const endpointBase = normalizeOpenAiEndpointBase(runtime.baseUrl);
    if (runtime.slot === 'render') {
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
