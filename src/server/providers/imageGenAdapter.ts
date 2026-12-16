import { GoogleGenAI } from '@google/genai';
import net from 'net';
import {
  type ImageProviderCapabilities,
  type ImageTaskKind,
  getNegativePromptForTask,
  resolveImageCapabilities,
} from '../../shared/providerCapabilities';
import { packageImageGenRequest } from './assetPackager';
import type {
  ImageGenAdapter,
  ImageGenRequest,
  ImageGenResponse,
  ResolvedSlotRuntime,
} from './types';

export class ProviderLlmError extends Error {
  status: number;
  code?: string;
  slot?: ResolvedSlotRuntime['slot'];
  constructor(
    status: number,
    message: string,
    opts?: { code?: string; slot?: ResolvedSlotRuntime['slot'] }
  ) {
    super(message);
    this.status = status;
    this.code = opts?.code;
    this.slot = opts?.slot;
  }
}

export function normalizeGeminiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed === 'https://generativelanguage.googleapis.com') return '';
  return trimmed.replace(/\/v1beta$/i, '');
}

export function isVolcengineArkEndpoint(raw: string): boolean {
  return /volces\.com|bytepluses\.com/i.test(raw);
}

export function isVolcenginePlanEndpoint(raw: string): boolean {
  return isVolcengineArkEndpoint(raw) && /\/api\/(plan|coding)(\/|$)/i.test(raw);
}

export function normalizeOpenAiEndpointBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.openai.com/v1';
  if (/\/(v\d+|compatible-mode\/v1|openai\/v1|api\/v\d+\/compatible)$/i.test(trimmed)) {
    return trimmed;
  }
  if (/\/api\/(plan|coding)$/i.test(trimmed)) {
    return `${trimmed}/v3`;
  }
  if (isVolcengineArkEndpoint(trimmed) && /^https?:\/\/[^/]+$/i.test(trimmed)) {
    return `${trimmed}/api/v3`;
  }
  return `${trimmed}/v1`;
}

export function createGeminiClient(runtime: Pick<ResolvedSlotRuntime, 'apiKey' | 'baseUrl'>): GoogleGenAI {
  const cleanBase = normalizeGeminiBaseUrl(runtime.baseUrl || '');
  return new GoogleGenAI({
    apiKey: runtime.apiKey,
    httpOptions: cleanBase ? { baseUrl: cleanBase } : undefined,
  });
}

export async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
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

export async function fetchExternalImageAsBase64(
  urlStr: string
): Promise<{ imageBase64: string; mimeType: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new ProviderLlmError(502, '生图模型返回了无效的图片链接');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ProviderLlmError(502, '生图模型返回的图片链接协议不受支持');
  }
  if (isBlockedPrivateHost(parsed.hostname)) {
    throw new ProviderLlmError(502, '拒绝拉取内网地址的图片输出');
  }

  const res = await fetch(parsed.toString());
  if (!res.ok) {
    throw new ProviderLlmError(502, `下载模型生成的图片失败（HTTP ${res.status}）`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > 20 * 1024 * 1024) {
    throw new ProviderLlmError(502, '生成的图片体积异常或超过 20MB 限制');
  }
  const mimeType = sniffImageMimeFromBuffer(buf, res.headers.get('content-type') || undefined);
  return { imageBase64: buf.toString('base64'), mimeType };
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

export function mapAspectRatioToOpenAiSize(aspectRatio: string): string {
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

export function buildOpenAiImagesGenerationBody(params: {
  endpointBase: string;
  model: string;
  promptText: string;
  images: Array<{ base64: string; mimeType: string }>;
  aspectRatio: string;
  editMode?: 'generate' | 'inpaint';
  includeCfg?: boolean;
  includeSeedreamExtras?: boolean;
  taskKind?: ImageTaskKind;
  negativePrompt?: string;
}): Record<string, unknown> {
  const {
    endpointBase,
    model,
    promptText,
    images,
    aspectRatio,
    editMode = 'generate',
    includeCfg = true,
    includeSeedreamExtras = true,
    taskKind = editMode === 'inpaint' ? 'interior_inpaint' : 'interior_3d',
    negativePrompt,
  } = params;
  const lowerEndpoint = endpointBase.toLowerCase();
  const lowerModel = model.toLowerCase();
  const isSiliconFlow = lowerEndpoint.includes('siliconflow');
  const isQwenImageEdit = lowerModel.includes('qwen-image-edit');
  const isSeedream =
    lowerModel.includes('seedream') ||
    lowerModel.includes('doubao') ||
    isVolcengineArkEndpoint(lowerEndpoint);

  const body: Record<string, unknown> = {
    model,
    prompt: promptText,
  };

  if (images.length > 0) {
    if (isSeedream) {
      body.image =
        images.length === 1
          ? `data:${images[0].mimeType};base64,${images[0].base64}`
          : images.map((img) => `data:${img.mimeType};base64,${img.base64}`);
    } else {
      body.image = `data:${images[0].mimeType};base64,${images[0].base64}`;
      // In 3D generate mode, avoid sending living-room anchor image2 to Qwen-Image-Edit so rooms don't bleed
      if (images[1] && (!isQwenImageEdit || editMode === 'inpaint' || taskKind === 'floorplan_colored')) {
        body.image2 = `data:${images[1].mimeType};base64,${images[1].base64}`;
      }
      if (images[2] && (!isQwenImageEdit || editMode === 'inpaint' || taskKind === 'floorplan_colored')) {
        body.image3 = `data:${images[2].mimeType};base64,${images[2].base64}`;
      }
    }
  }

  if (isSeedream) {
    const isSeedream55 =
      lowerModel.includes('seedream-5.5') || lowerModel.includes('seedream-5-5');
    body.size = '2K';
    body.watermark = false;
    body.response_format = 'b64_json';
    if (includeSeedreamExtras) {
      if (!isSeedream55) {
        body.sequential_image_generation = 'disabled';
      }
      if (taskKind === 'floorplan_semantic_map') {
        body.output_format = 'png';
        if (isSeedream55) {
          body.background = 'opaque';
        }
      }
    }
  } else if (isSiliconFlow || isQwenImageEdit) {
    body.negative_prompt = negativePrompt || getNegativePromptForTask(taskKind);
    body.num_inference_steps = 40;
    if (includeCfg && isQwenImageEdit) {
      body.cfg = editMode === 'inpaint' ? 4.5 : taskKind === 'floorplan_purify' ? 4.0 : 5.5;
    }
    if (!isQwenImageEdit) {
      body.image_size = aspectRatio === '1:1' ? '1024x1024' : '1024x576';
    }
  } else {
    body.size = mapAspectRatioToOpenAiSize(aspectRatio);
    body.response_format = 'b64_json';
    if (negativePrompt) {
      body.negative_prompt = negativePrompt;
    }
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

async function runGeminiGenerate(
  runtime: ResolvedSlotRuntime,
  promptText: string,
  images: Array<{ base64: string; mimeType: string }>,
  aspectRatio: string,
  imageSize: string,
  preferredEndpoint: ImageProviderCapabilities['preferredEndpoint']
): Promise<{ imageBase64: string; mimeType: string; modelNotes?: string }> {
  const ai = createGeminiClient(runtime);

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
      throw new ProviderLlmError(
        502,
        notes.length > 0
          ? `生图模型未返回图像数据（返回说明：${notes.join(' ').slice(0, 180)}）`
          : '生图模型未返回图像数据，请检查模型是否为支持图像生成的 Gemini 模型。'
      );
    }
    return { imageBase64, mimeType, modelNotes: notes.join('\n').trim() || undefined };
  };

  if (preferredEndpoint !== 'gemini_interactions') {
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

async function runOpenAiGenerate(params: {
  runtime: ResolvedSlotRuntime;
  promptText: string;
  negativePrompt?: string;
  images: Array<{ base64: string; mimeType: string }>;
  aspectRatio: string;
  editMode: 'generate' | 'inpaint';
  taskKind: ImageTaskKind;
  preferredEndpoint: ImageProviderCapabilities['preferredEndpoint'];
  inpaintMaskImage?: { base64: string; mimeType: string };
}): Promise<{ imageBase64: string; mimeType: string; modelNotes?: string }> {
  const {
    runtime,
    promptText,
    negativePrompt,
    images,
    aspectRatio,
    editMode,
    taskKind,
    preferredEndpoint,
    inpaintMaskImage,
  } = params;

  const endpointBase = normalizeOpenAiEndpointBase(runtime.baseUrl);
  const lowerModel = runtime.model.toLowerCase();

  if (preferredEndpoint === 'openai_chat') {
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
        throw new ProviderLlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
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
      const imgUrlCandidate = msg?.images?.[0]?.image_url?.url || msg?.images?.[0]?.url;
      if (msg?.images?.[0]?.b64_json) {
        return { imageBase64: msg.images[0].b64_json, mimeType: 'image/png' };
      }
      if (imgUrlCandidate) {
        return resolveImageUriOrDataUrl(imgUrlCandidate);
      }
      const rawContent =
        typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content || '');
      const dataUrlMatch = /data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/.exec(rawContent);
      if (dataUrlMatch) {
        return { imageBase64: dataUrlMatch[2], mimeType: dataUrlMatch[1].toLowerCase() };
      }
      const mdUrlMatch =
        /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(rawContent) ||
        /(https?:\/\/[^\s"'<>]+)/.exec(rawContent);
      if (mdUrlMatch?.[1]) {
        return fetchExternalImageAsBase64(mdUrlMatch[1]);
      }
      throw new ProviderLlmError(
        502,
        `当前 OpenAI 兼容模型未返回图片内容（文本回复：${rawContent.slice(0, 140)}）。可在「模型设置」切换接口模式或更换支持生图的模型。`
      );
    });
  }

  return callWithRetry(async () => {
    const size = mapAspectRatioToOpenAiSize(aspectRatio);
    const isArk = isVolcengineArkEndpoint(endpointBase);
    const isArkPlan = isVolcenginePlanEndpoint(endpointBase);
    const preferJsonGenerations =
      preferredEndpoint === 'openai_images_gen' ||
      endpointBase.toLowerCase().includes('siliconflow') ||
      isArk ||
      lowerModel.includes('seedream') ||
      lowerModel.includes('doubao') ||
      lowerModel.includes('qwen-image-edit');

    const postJsonGenerations = (includeCfg = true, includeSeedreamExtras = true) =>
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
            includeSeedreamExtras,
            taskKind,
            negativePrompt,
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
      if (inpaintMaskImage) {
        const maskBytes = Buffer.from(inpaintMaskImage.base64, 'base64');
        form.append(
          'mask',
          new Blob([maskBytes], { type: inpaintMaskImage.mimeType }),
          'structure_mask.png'
        );
      }
      res = await fetch(`${endpointBase}/images/edits`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${runtime.apiKey}` },
        body: form,
      });

      if (res.status === 404 || res.status === 405) {
        res = await postJsonGenerations(true, true);
      }
    } else {
      res = await postJsonGenerations(true, true);
    }

    if (!res.ok && res.status === 400 && preferJsonGenerations) {
      const firstErr = await res.text().catch(() => '');
      if (firstErr.toLowerCase().includes('cfg')) {
        res = await postJsonGenerations(false, true);
      } else if (
        (isArk || lowerModel.includes('seedream') || lowerModel.includes('doubao')) &&
        /output_format|background|sequential_image_generation|invalidparameter|unknown|unsupported/i.test(firstErr)
      ) {
        res = await postJsonGenerations(false, false);
      } else {
        throw new ProviderLlmError(res.status, `HTTP ${res.status}: ${firstErr.slice(0, 220)}`);
      }
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 404 && isArk && errText.includes('InvalidEndpointOrModel.NotFound')) {
        if (isArkPlan) {
          throw new ProviderLlmError(
            404,
            `火山方舟 Agent Plan 未找到模型「${runtime.model}」（InvalidEndpointOrModel.NotFound）。Agent Plan (/api/plan/v3) 视觉模型请使用带小数点的套餐别名（如 doubao-seedream-5.5、doubao-seedream-5.0-pro、doubao-seedream-5.0-lite），而非连字符（doubao-seedream-5-5）或按量日期后缀 ID，并确认所购套餐档位包含生图权益。`
          );
        }
        throw new ProviderLlmError(
          404,
          `火山方舟未找到模型「${runtime.model}」（InvalidEndpointOrModel.NotFound）。若你订阅的是 Agent Plan，请改选「火山方舟 Agent Plan」预设（Base URL: https://ark.cn-beijing.volces.com/api/plan/v3 + Agent Plan 专属 Key + 点号别名如 doubao-seedream-5.5 / doubao-seedream-5.0-pro）；若为按量付费 (/api/v3)，请使用完整日期后缀 ID（如 doubao-seedream-5-5-261028 / doubao-seedream-5-0-260128）或 ep-* 接入点。`
        );
      }
      throw new ProviderLlmError(res.status, `HTTP ${res.status}: ${errText.slice(0, 220)}`);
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
    throw new ProviderLlmError(502, '生图接口响应中未包含 b64_json 或图片 url');
  });
}

export class UnifiedImageGenAdapter implements ImageGenAdapter {
  readonly id = 'unified_image_gen';

  resolveCapabilities(
    runtime: ResolvedSlotRuntime,
    override?: Partial<ImageProviderCapabilities>
  ): ImageProviderCapabilities {
    return resolveImageCapabilities({
      protocol: runtime.protocol,
      model: runtime.model,
      baseUrl: runtime.baseUrl,
      imageEndpointMode: runtime.imageEndpointMode,
      overrides: { ...runtime.capabilityOverrides, ...override },
    });
  }

  async generate(runtime: ResolvedSlotRuntime, req: ImageGenRequest): Promise<ImageGenResponse> {
    const startedAt = Date.now();
    const capabilities = this.resolveCapabilities(runtime, req.overrideCapabilities);
    const packaged = await packageImageGenRequest(req, capabilities);

    const rawImages = packaged.images.map((img) => ({
      base64: img.base64,
      mimeType: img.mimeType,
    }));

    const out =
      runtime.protocol === 'gemini'
        ? await runGeminiGenerate(
            runtime,
            packaged.promptText,
            rawImages,
            req.aspectRatio,
            packaged.targetResolution,
            capabilities.preferredEndpoint
          )
        : await runOpenAiGenerate({
            runtime,
            promptText: packaged.promptText,
            negativePrompt: packaged.negativePrompt,
            images: rawImages,
            aspectRatio: req.aspectRatio,
            editMode: req.editMode || (req.taskKind === 'interior_inpaint' ? 'inpaint' : 'generate'),
            taskKind: req.taskKind,
            preferredEndpoint: capabilities.preferredEndpoint,
            inpaintMaskImage: packaged.inpaintMaskImage,
          });

    return {
      imageBase64: out.imageBase64,
      mimeType: out.mimeType,
      actualResolutionLabel: packaged.targetResolution,
      degradationApplied: packaged.degradationApplied,
      modelNotes: out.modelNotes,
      latencyMs: Date.now() - startedAt,
    };
  }
}

export const defaultImageGenAdapter = new UnifiedImageGenAdapter();
