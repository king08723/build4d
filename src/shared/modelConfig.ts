export type ModelSlotId = 'vision' | 'planning' | 'render';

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
}

export interface PublicUserModelConfig {
  shared: PublicSharedModelConfig;
  slots: Record<ModelSlotId, PublicSlotModelConfig>;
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
}

export interface UpdateUserModelConfigPayload {
  shared: UpdateSharedModelConfigInput;
  slots: Record<ModelSlotId, UpdateSlotModelConfigInput>;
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
  id: ModelSlotId;
  title: string;
  subtitle: string;
}

export const MODEL_SLOT_META: ModelSlotMeta[] = [
  {
    id: 'vision',
    title: '1. 户型图视觉识别',
    subtitle: '读取原始户型平面图，提取墙体、门窗、梁柱与房间多边形（需视觉多模态 + JSON 输出）',
  },
  {
    id: 'planning',
    title: '2. 拆改方案推理',
    subtitle: '基于户型基准与居住需求推理 3 套平面拆改与家具排布方案（长上下文结构化推理）',
  },
  {
    id: 'render',
    title: '3. 装修效果图与局部重绘',
    subtitle: '结合 3D 白模底图与风格锚定生成 2K 写实效果图，并支持原地局部重绘',
  },
];

export interface ModelVendorPreset {
  id: string;
  label: string;
  badge: string;
  protocol: ModelProtocol;
  baseUrl: string;
  models: Record<ModelSlotId, string>;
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
    note: 'DeepSeek 擅长 2 号「拆改方案推理」，1 号识图与 3 号生图建议单独覆盖为支持视觉/生图的模型',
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
    note: '同一 Key 可同时覆盖通义千问视觉、DeepSeek 推理与 FLUX 生图',
  },
];

export function defaultModelForSlot(protocol: ModelProtocol, slot: ModelSlotId): string {
  if (protocol === 'gemini') {
    return slot === 'render' ? 'gemini-2.5-flash-image' : 'gemini-2.5-pro';
  }
  return slot === 'render' ? 'gpt-image-1' : 'gpt-4o';
}

export function createDefaultPublicUserModelConfig(): PublicUserModelConfig {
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
    hasAnyConfiguredKey: false,
  };
}
