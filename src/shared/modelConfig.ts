import type { ImageProviderCapabilities } from './providerCapabilities';

export type CoreModelSlotId = 'vision' | 'planning' | 'render';
export type AdvancedModelSlotId = 'purifier' | 'floorplan_render' | 'qa_vision' | 'vision_fast';
export type ModelSlotId = CoreModelSlotId | AdvancedModelSlotId;

export const ADVANCED_SLOT_FALLBACK: Record<AdvancedModelSlotId, CoreModelSlotId> = {
  purifier: 'render',
  floorplan_render: 'render',
  qa_vision: 'vision',
  vision_fast: 'vision',
};

export type ModelProtocol = 'gemini' | 'openai';

export type RenderEndpointMode = 'auto' | 'images_api' | 'chat_completions';

export interface PublicSharedModelConfig {
  protocol: ModelProtocol;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
}

export interface PublicSlotModelConfig {
  useShared: boolean;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  imageEndpointMode?: RenderEndpointMode;
  capabilityOverrides?: Partial<ImageProviderCapabilities>;
}

export interface PublicAdvancedSlotConfig extends PublicSlotModelConfig {
  enabled: boolean;
}

export interface PublicUserModelConfig {
  shared: PublicSharedModelConfig;
  slots: Record<CoreModelSlotId, PublicSlotModelConfig>;
  advancedSlots?: Record<AdvancedModelSlotId, PublicAdvancedSlotConfig>;
  hasAnyConfiguredKey: boolean;
}

export interface UpdateSharedModelConfigInput {
  protocol: ModelProtocol;
  baseUrl: string;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface UpdateSlotModelConfigInput {
  useShared: boolean;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
  clearApiKey?: boolean;
  imageEndpointMode?: RenderEndpointMode;
  capabilityOverrides?: Partial<ImageProviderCapabilities>;
}

export interface UpdateAdvancedSlotConfigInput extends UpdateSlotModelConfigInput {
  enabled: boolean;
}

export interface UpdateUserModelConfigPayload {
  shared: UpdateSharedModelConfigInput;
  slots: Record<CoreModelSlotId, UpdateSlotModelConfigInput>;
  advancedSlots?: Partial<Record<AdvancedModelSlotId, UpdateAdvancedSlotConfigInput>>;
}

export interface TestModelConnectionPayload {
  slot: ModelSlotId;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  apiKey?: string;
  useSavedKey?: boolean;
  useSavedSharedKey?: boolean;
  imageEndpointMode?: RenderEndpointMode;
}

export interface TestModelConnectionResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  createdAt: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  usableAreaM2: number;
  wallCount: number;
  proposalCount: number;
  renderCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ModelSlotMeta {
  id: CoreModelSlotId;
  title: string;
  subtitle: string;
}

export const MODEL_SLOT_META: ModelSlotMeta[] = [
  {
    id: 'vision',
    title: '1. 视觉理解与质检',
    subtitle: '彩平图质检、色板提取与外部彩平解析',
  },
  {
    id: 'planning',
    title: '2. AI 拆改方案推理',
    subtitle: '生成 3 套平面拆改与家具排布方案',
  },
  {
    id: 'render',
    title: '3. 视觉生图与语义翻译',
    subtitle: '户型 5 色语义底图、2D 彩平与 3D 效果图',
  },
];

export const ADVANCED_SLOT_META: Array<{
  id: AdvancedModelSlotId;
  fallback: CoreModelSlotId;
  title: string;
  subtitle: string;
  isImageGen: boolean;
}> = [
  {
    id: 'purifier',
    fallback: 'render',
    title: '户型 5 色语义底图（阶段 1）',
    subtitle: '默认复用「3. 视觉生图与语义翻译」',
    isImageGen: true,
  },
  {
    id: 'floorplan_render',
    fallback: 'render',
    title: '2D 彩平图渲染（阶段 2）',
    subtitle: '默认复用「3. 视觉生图与语义翻译」',
    isImageGen: true,
  },
  {
    id: 'qa_vision',
    fallback: 'vision',
    title: '出图质检裁判（Vision QA）',
    subtitle: '默认复用「1. 视觉理解与质检」',
    isImageGen: false,
  },
];

export interface ModelVendorPreset {
  id: string;
  label: string;
  badge: string;
  protocol: ModelProtocol;
  baseUrl: string;
  models: Record<CoreModelSlotId, string>;
  fastVisionModel?: string;
  note: string;
}

export const MODEL_VENDOR_PRESETS: ModelVendorPreset[] = [
  {
    id: 'gemini_official',
    label: 'Google Gemini 官方',
    badge: '原生推荐',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    models: {
      vision: 'gemini-2.5-pro',
      planning: 'gemini-2.5-pro',
      render: 'gemini-2.5-flash-image',
    },
    fastVisionModel: 'gemini-2.5-flash',
    note: '原生支持严格 JSON Schema、视觉识图与多图参考生图',
  },
  {
    id: 'gemini_relay',
    label: 'Gemini 兼容中转站',
    badge: '国内常用',
    protocol: 'gemini',
    baseUrl: '',
    models: {
      vision: 'gemini-2.5-pro',
      planning: 'gemini-2.5-pro',
      render: 'gemini-2.5-flash-image',
    },
    fastVisionModel: 'gemini-2.5-flash',
    note: '填写中转站提供的 Gemini 协议根地址（通常不含 /v1beta，或按服务商说明填写）',
  },
  {
    id: 'openai_relay',
    label: 'OpenAI / 聚合中转',
    badge: 'OneAPI / NewAPI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: {
      vision: 'gpt-4o',
      planning: 'gpt-4o',
      render: 'gpt-image-1',
    },
    fastVisionModel: 'gpt-4o-mini',
    note: '支持 OpenAI 官方及 OneAPI / NewAPI 等兼容 /v1/chat/completions 的中转网关',
  },
  {
    id: 'dashscope',
    label: '阿里云百炼（通义千问）',
    badge: '国内直连',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: {
      vision: 'qwen-vl-max',
      planning: 'qwen-max',
      render: 'wanx2.1-t2i-turbo',
    },
    fastVisionModel: 'qwen-vl-plus',
    note: '国内低延迟直连；若使用万相文生图建议切到「Images API」或按服务商文档调整生图模型',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    badge: '高性价比推理',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: {
      vision: 'deepseek-chat',
      planning: 'deepseek-chat',
      render: 'gpt-image-1',
    },
    fastVisionModel: 'deepseek-chat',
    note: 'DeepSeek 擅长 2 号「拆改方案推理」，1 号识图与 3 号生图建议单独覆盖为支持视觉/生图的模型',
  },
  {
    id: 'volcengine_agent_plan',
    label: '火山方舟 Agent Plan',
    badge: '套餐订阅',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    models: {
      vision: 'glm-5.4',
      planning: 'deepseek-v4-pro',
      render: 'doubao-seedream-5.5',
    },
    note: 'Agent Plan 专属 Key + /api/plan/v3',
  },
  {
    id: 'volcengine_seedream',
    label: '火山方舟（按量 API）',
    badge: '按量 / 接入点',
    protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: {
      vision: 'doubao-1-5-vision-pro-32k-250115',
      planning: 'deepseek-r1-250528',
      render: 'doubao-seedream-5-0-260128',
    },
    note: '按量付费走 /api/v3，需带日期后缀 Model ID（doubao-seedream-5-5-261028 / 5-0-260128）或 ep-* 接入点',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    badge: '国内聚合',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: {
      vision: 'Qwen/Qwen2.5-VL-72B-Instruct',
      planning: 'deepseek-ai/DeepSeek-V3',
      render: 'black-forest-labs/FLUX.1-schnell',
    },
    fastVisionModel: 'Qwen/Qwen2.5-VL-32B-Instruct',
    note: '同一 Key 可同时覆盖通义千问视觉、DeepSeek 推理与 FLUX 生图',
  },
];

export function defaultModelForSlot(protocol: ModelProtocol, slot: ModelSlotId): string {
  if (slot === 'vision_fast') {
    return protocol === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini';
  }
  const effectiveSlot: CoreModelSlotId =
    slot === 'purifier' || slot === 'floorplan_render'
      ? 'render'
      : slot === 'qa_vision'
        ? 'vision'
        : slot;
  if (protocol === 'gemini') {
    return effectiveSlot === 'render' ? 'gemini-2.5-flash-image' : 'gemini-2.5-pro';
  }
  return effectiveSlot === 'render' ? 'gpt-image-1' : 'gpt-4o';
}

export function createDefaultPublicUserModelConfig(): PublicUserModelConfig {
  const mkAdv = (slot: AdvancedModelSlotId, protocol: ModelProtocol): PublicAdvancedSlotConfig => {
    const fallback = ADVANCED_SLOT_FALLBACK[slot];
    return {
      enabled: false,
      useShared: true,
      protocol,
      baseUrl: 'https://generativelanguage.googleapis.com',
      model: defaultModelForSlot(protocol, slot),
      hasApiKey: false,
      apiKeyHint: '',
      ...(fallback === 'render' ? { imageEndpointMode: 'auto' as RenderEndpointMode } : {}),
    };
  };
  return {
    shared: {
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      hasApiKey: false,
      apiKeyHint: '',
    },
    slots: {
      vision: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-pro',
        hasApiKey: false,
        apiKeyHint: '',
      },
      planning: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-pro',
        hasApiKey: false,
        apiKeyHint: '',
      },
      render: {
        useShared: true,
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-2.5-flash-image',
        hasApiKey: false,
        apiKeyHint: '',
        imageEndpointMode: 'auto',
      },
    },
    advancedSlots: {
      purifier: mkAdv('purifier', 'gemini'),
      floorplan_render: mkAdv('floorplan_render', 'gemini'),
      qa_vision: mkAdv('qa_vision', 'gemini'),
      vision_fast: mkAdv('vision_fast', 'gemini'),
    },
    hasAnyConfiguredKey: false,
  };
}
