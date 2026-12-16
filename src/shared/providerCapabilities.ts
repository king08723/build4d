import type { ModelProtocol, RenderEndpointMode } from './modelConfig';

export type ImageTaskKind =
  | 'floorplan_purify'
  | 'floorplan_semantic_map'
  | 'floorplan_colored'
  | 'interior_3d'
  | 'interior_inpaint';

export type ImageEndpointKind =
  | 'gemini_interactions'
  | 'gemini_generate'
  | 'openai_images_edits'
  | 'openai_images_gen'
  | 'openai_chat';

export interface ImageProviderCapabilities {
  maxResolution: '1K' | '2K' | '4K';
  maxReferenceImages: number;
  supportsMultiRef: boolean;
  supportsInpaintMask: boolean;
  supportsStyleMoodboard: boolean;
  supportsLayerDecompose: boolean;
  supportsNegativePrompt: boolean;
  supportsAspectRatioParam: boolean;
  preferredEndpoint: ImageEndpointKind;
}

export interface VisionProviderCapabilities {
  supportsStrictJsonSchema: boolean;
  supportsVision: boolean;
  supportsMultiImage: boolean;
  supportsThinking: boolean;
  maxImageEdgePx: number;
}

export const NEGATIVE_PROMPT_2D_FLOORPLAN =
  '3d perspective, isometric, oblique view, axonometric, bird eye tilt, angled walls, tilted camera, 2.5D projection, blurry walls, broken walls, shifted load-bearing walls, distorted doors, missing windows, gibberish text, garbled Chinese characters, dimension lines, arrows, scale numbers, colored overlay boxes, bounding boxes, label tags, watermark, logo, sketchy lines, hand-drawn noise';

export const NEGATIVE_PROMPT_3D_INTERIOR =
  '3D白模, 灰模, 素模, 白模贴材质感, 线框, 网格线, CAD图纸, 施工图, 建筑模型截面, 剖切断面, 几何方块电视, 单色块屏幕, 光秃平板天花板, 无吊顶, 无顶灯, 积木家具, 毛坯墙面, 塑料感, 廉价CG, 卡通, 3D游戏画面, 低画质, 模糊, 噪点, 过曝, 透视畸变, 弯曲墙体, 悬浮家具, 文字, 水印, Logo, 边框, clay render, untextured 3d blockout, gray model, wireframe, grid lines, plain geometric block TV, blank box screen, flat bare ceiling without lights, blocky primitive furniture, plastic cgi, cartoon, lowres, blurry, distorted perspective, watermark, text';

export function getNegativePromptForTask(taskKind: ImageTaskKind): string {
  return taskKind === 'floorplan_purify' ||
    taskKind === 'floorplan_semantic_map' ||
    taskKind === 'floorplan_colored'
    ? NEGATIVE_PROMPT_2D_FLOORPLAN
    : NEGATIVE_PROMPT_3D_INTERIOR;
}

/**
 * Infers capability matrix from protocol, model ID, endpoint URL, and user mode override.
 * Never hardcodes a single model as mandatory; unknown models degrade safely to conservative defaults.
 */
export function resolveImageCapabilities(params: {
  protocol: ModelProtocol;
  model: string;
  baseUrl?: string;
  imageEndpointMode?: RenderEndpointMode;
  overrides?: Partial<ImageProviderCapabilities>;
}): ImageProviderCapabilities {
  const lowerModel = (params.model || '').toLowerCase();
  const lowerUrl = (params.baseUrl || '').toLowerCase();
  const mode = params.imageEndpointMode || 'auto';

  let base: ImageProviderCapabilities;

  if (params.protocol === 'gemini') {
    const isNanoBanana = lowerModel.includes('nano-banana');
    const supports4k = isNanoBanana || lowerModel.includes('pro') || lowerModel.includes('imagen-4');
    base = {
      maxResolution: supports4k ? '4K' : '2K',
      maxReferenceImages: 4,
      supportsMultiRef: true,
      supportsInpaintMask: false,
      supportsStyleMoodboard: true,
      supportsLayerDecompose: false,
      supportsNegativePrompt: false,
      supportsAspectRatioParam: true,
      preferredEndpoint: isNanoBanana ? 'gemini_interactions' : 'gemini_generate',
    };
  } else {
    const isSiliconFlow = lowerUrl.includes('siliconflow');
    const isQwenImageEdit = lowerModel.includes('qwen-image-edit');
    const isSeedream =
      lowerModel.includes('seedream') ||
      lowerModel.includes('doubao') ||
      lowerUrl.includes('volces.com') ||
      lowerUrl.includes('bytepluses.com');
    const isFlux = lowerModel.includes('flux');
    const isGptImage = lowerModel.includes('gpt-image') || lowerModel.includes('dall-e');
    const isChatImageProxy =
      mode === 'chat_completions' ||
      (mode === 'auto' &&
        (lowerModel.includes('gemini') ||
          lowerModel.includes('nano-banana') ||
          lowerModel.includes('gpt-4o-image') ||
          lowerModel.includes('image-preview')));

    if (isChatImageProxy) {
      base = {
        maxResolution: '2K',
        maxReferenceImages: 4,
        supportsMultiRef: true,
        supportsInpaintMask: false,
        supportsStyleMoodboard: true,
        supportsLayerDecompose: false,
        supportsNegativePrompt: false,
        supportsAspectRatioParam: false,
        preferredEndpoint: 'openai_chat',
      };
    } else if (isQwenImageEdit || isSiliconFlow) {
      base = {
        maxResolution: '1K',
        maxReferenceImages: isQwenImageEdit ? 2 : 1,
        supportsMultiRef: false,
        supportsInpaintMask: false,
        supportsStyleMoodboard: false,
        supportsLayerDecompose: false,
        supportsNegativePrompt: true,
        supportsAspectRatioParam: !isQwenImageEdit,
        preferredEndpoint: 'openai_images_gen',
      };
    } else if (isSeedream) {
      base = {
        maxResolution: '2K',
        maxReferenceImages: 2,
        supportsMultiRef: true,
        supportsInpaintMask: false,
        supportsStyleMoodboard: false,
        supportsLayerDecompose: false,
        supportsNegativePrompt: false,
        supportsAspectRatioParam: true,
        preferredEndpoint: 'openai_images_gen',
      };
    } else if (isFlux) {
      base = {
        maxResolution: '2K',
        maxReferenceImages: 2,
        supportsMultiRef: lowerModel.includes('kontext') || lowerModel.includes('control'),
        supportsInpaintMask: lowerModel.includes('fill') || lowerModel.includes('inpaint') || lowerModel.includes('control'),
        supportsStyleMoodboard: false,
        supportsLayerDecompose: false,
        supportsNegativePrompt: true,
        supportsAspectRatioParam: true,
        preferredEndpoint: mode === 'images_api' ? 'openai_images_edits' : 'openai_images_gen',
      };
    } else if (isGptImage) {
      base = {
        maxResolution: '2K',
        maxReferenceImages: 4,
        supportsMultiRef: true,
        supportsInpaintMask: lowerModel.includes('gpt-image'),
        supportsStyleMoodboard: true,
        supportsLayerDecompose: false,
        supportsNegativePrompt: false,
        supportsAspectRatioParam: true,
        preferredEndpoint: 'openai_images_edits',
      };
    } else {
      // Conservative OpenAI-compatible default
      base = {
        maxResolution: '2K',
        maxReferenceImages: 2,
        supportsMultiRef: mode === 'images_api',
        supportsInpaintMask: false,
        supportsStyleMoodboard: false,
        supportsLayerDecompose: false,
        supportsNegativePrompt: false,
        supportsAspectRatioParam: true,
        preferredEndpoint: mode === 'images_api' ? 'openai_images_edits' : 'openai_images_gen',
      };
    }
  }

  if (!params.overrides) {
    return base;
  }

  const merged: ImageProviderCapabilities = {
    ...base,
    ...Object.fromEntries(
      Object.entries(params.overrides).filter(([, v]) => v !== undefined)
    ),
  };
  if (!merged.supportsMultiRef) {
    merged.maxReferenceImages = Math.min(merged.maxReferenceImages, 1);
  }
  return merged;
}

export function resolveVisionCapabilities(params: {
  protocol: ModelProtocol;
  model: string;
}): VisionProviderCapabilities {
  const lower = (params.model || '').toLowerCase();
  if (params.protocol === 'gemini') {
    const supportsThinking =
      lower.includes('gemini-2.5') ||
      lower.includes('gemini-3') ||
      lower.includes('gemini-4');
    return {
      supportsStrictJsonSchema: true,
      supportsVision: true,
      supportsMultiImage: true,
      supportsThinking,
      maxImageEdgePx: 2048,
    };
  }
  const isSingleImageLegacy = lower.includes('deepseek-vl') || lower.includes('llava');
  const supportsVision =
    isSingleImageLegacy ||
    lower.includes('gpt-4o') ||
    lower.includes('gpt-4.1') ||
    lower.includes('gpt-5') ||
    lower.includes('claude-3') ||
    lower.includes('claude-4') ||
    lower.includes('gemini') ||
    lower.includes('deepseek-v4') ||
    lower.includes('-vl') ||
    lower.includes('vision') ||
    lower.includes('glm-4v') ||
    lower.includes('glm-5') ||
    lower.includes('qwen2.5-vl') ||
    lower.includes('qwen3-vl') ||
    lower.includes('doubao-1-5-vision') ||
    lower.includes('doubao-seed-1-6') ||
    lower.includes('kimi-k2.5') ||
    lower.includes('pixtral');
  const supportsThinking =
    lower.includes('reasoner') ||
    lower.includes('deepseek-r1') ||
    lower.includes('deepseek-v4') ||
    lower.includes('qwq') ||
    lower.includes('thinking') ||
    /\bo1\b/.test(lower) ||
    /\bo3\b/.test(lower) ||
    /\bo4\b/.test(lower) ||
    lower.startsWith('o1-') ||
    lower.startsWith('o3-') ||
    lower.startsWith('o4-');
  return {
    supportsStrictJsonSchema: false,
    supportsVision,
    supportsMultiImage: supportsVision && !isSingleImageLegacy,
    supportsThinking,
    maxImageEdgePx: 2048,
  };
}
