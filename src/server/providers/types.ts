import type { Schema } from '@google/genai';
import type { ModelProtocol, ModelSlotId, RenderEndpointMode } from '../../shared/modelConfig';
import type {
  ImageProviderCapabilities,
  ImageTaskKind,
  VisionProviderCapabilities,
} from '../../shared/providerCapabilities';

export interface ResolvedSlotRuntime {
  slot: ModelSlotId;
  protocol: ModelProtocol;
  baseUrl: string;
  model: string;
  apiKey: string;
  imageEndpointMode: RenderEndpointMode;
  capabilityOverrides?: Partial<ImageProviderCapabilities>;
  /** Populated when an advanced slot fell back to a core slot */
  resolvedFromFallback?: ModelSlotId;
}

export type ImageInputRole =
  | 'source'
  | 'structure_base'
  | 'structure_mask'
  | 'zoning_guide'
  | 'moodboard'
  | 'clay'
  | 'style_anchor'
  | 'inpaint_mask';

export interface TaggedImageInput {
  role: ImageInputRole;
  base64: string;
  mimeType: string;
}

export interface ImageGenRequest {
  taskKind: ImageTaskKind;
  promptText: string;
  negativePrompt?: string;
  images: TaggedImageInput[];
  aspectRatio: '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16';
  targetResolution: '1K' | '2K' | '4K';
  editMode?: 'generate' | 'inpaint';
  seed?: number;
  strength?: number;
  overrideCapabilities?: Partial<ImageProviderCapabilities>;
}

export interface PackagedImageGenRequest {
  images: TaggedImageInput[];
  promptText: string;
  negativePrompt?: string;
  targetResolution: '1K' | '2K' | '4K';
  capabilities: ImageProviderCapabilities;
  degradationApplied: string[];
  /** Extracted binary mask image if supportsInpaintMask === true and mask provided */
  inpaintMaskImage?: { base64: string; mimeType: string };
}

export interface ImageGenResponse {
  imageBase64: string;
  mimeType: string;
  actualResolutionLabel: string;
  degradationApplied: string[];
  modelNotes?: string;
  latencyMs: number;
}

export interface ImageGenAdapter {
  readonly id: string;
  resolveCapabilities(runtime: ResolvedSlotRuntime, override?: Partial<ImageProviderCapabilities>): ImageProviderCapabilities;
  generate(runtime: ResolvedSlotRuntime, req: ImageGenRequest): Promise<ImageGenResponse>;
}

export interface VisionJsonRequest {
  systemPrompt?: string;
  promptText: string;
  images?: TaggedImageInput[];
  geminiSchema?: Schema;
  openaiJsonHint: string;
  thinkingMode?: 'off' | 'low' | 'medium' | 'high';
  maxTokens?: number;
  /** Hard upper bound (ms) for a single upstream LLM attempt */
  timeoutMs?: number;
  /** Max idle gap (ms) between consecutive SSE stream chunks before aborting */
  streamIdleTimeoutMs?: number;
  progressLabel: string;
  onProgress?: (msg: string) => void;
}

export interface VisionAdapter {
  readonly id: string;
  resolveCapabilities(runtime: ResolvedSlotRuntime): VisionProviderCapabilities;
  invokeStructuredJson<T>(
    runtime: ResolvedSlotRuntime,
    req: VisionJsonRequest
  ): Promise<{ data: T; rawText: string; latencyMs: number }>;
}
