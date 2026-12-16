import { HttpTaskError } from '../routes/common';

export type SidecarSourceType = 'cad' | 'marketing_color' | 'photo' | 'sketch';

export interface SidecarClassificationSignals {
  high_sat_ratio: number;
  white_bg_ratio: number;
  dark_bg_ratio: number;
  mid_tone_ratio: number;
  flat_mid_ratio: number;
  lighting_range: number;
  border_white_ratio: number;
  is_dark_background: boolean;
}

export interface SidecarPreprocessResponse {
  normalized_image_base64: string;
  mime_type: string;
  width_px: number;
  height_px: number;
  scale_ratio: number;
  skew_angle_deg: number;
  source_type: SidecarSourceType;
  detected_source_type?: SidecarSourceType | null;
  classification_reason?: string;
  classification_signals?: SidecarClassificationSignals | null;
  dark_bg_inverted?: boolean;
}

export interface SidecarOcrItem {
  text: string;
  confidence: number;
  center_px: [number, number];
  bbox_px: number[][];
  parsed_kind: 'room_name' | 'area_sqm' | 'dimension_mm' | 'room_dims' | 'other';
  numeric_value?: number | null;
  dims_m?: number[] | null;
  room_type?: string | null;
}

export interface SidecarOcrResponse {
  items: SidecarOcrItem[];
  latency_ms: number;
}

export interface SidecarQualityGate {
  passed: boolean;
  structure_ratio: number;
  closed_room_count: number;
  wall_vs_opening_ok: boolean;
  noise_color_ratio: number;
  reasons: string[];
}

export interface SidecarVectorWall {
  id: string;
  start_mm: [number, number];
  end_mm: [number, number];
  thickness_mm: number;
  is_load_bearing: boolean;
  structural_role: 'load_bearing_wall' | 'partition_wall' | 'column' | 'balcony_railing';
  confidence: number;
}

export interface SidecarVectorOpening {
  id: string;
  wall_id: string;
  t_start: number;
  t_end: number;
  width_mm: number;
  category: 'door' | 'window' | 'archway';
  subtype:
    | 'entry_door'
    | 'swing_door'
    | 'sliding_door'
    | 'regular_window'
    | 'bay_window'
    | 'french_window'
    | 'archway';
  sill_height_mm: number;
  opening_height_mm: number;
  swing_dir: 'left_in' | 'right_in' | 'left_out' | 'right_out' | null;
}

export interface SidecarVectorMepNode {
  id: string;
  type: 'flue' | 'sewage_stack';
  center_mm: [number, number];
  radius_mm: number;
  polygon_mm: Array<[number, number]>;
  room_id?: string | null;
  is_suggested_ghost: boolean;
}

export interface SidecarVectorRoom {
  id: string;
  name: string;
  room_type: string;
  polygon_mm: Array<[number, number]>;
  area_sqm: number;
  wall_ids: string[];
}

export interface SidecarVectorizeResponse {
  quality_gate: SidecarQualityGate;
  underlay_align_matrix: [number, number, number, number, number, number];
  plan_origin_offset_mm: [number, number];
  aligned_semantic_preview_base64?: string | null;
  image_size_px: { width: number; height: number };
  calibration?: {
    mm_per_pixel: number;
    source: 'ocr_area' | 'ocr_dimension' | 'arch_prior' | 'user_calibrated';
    confidence: number;
    reference_summary: string;
  } | null;
  walls: SidecarVectorWall[];
  openings: SidecarVectorOpening[];
  mep_nodes: SidecarVectorMepNode[];
  rooms: SidecarVectorRoom[];
  latency_ms: number;
}

export interface CvSidecarClient {
  preprocess(params: {
    imageBase64: string;
    mimeType: string;
    sourceTypeOverride?: SidecarSourceType;
  }): Promise<SidecarPreprocessResponse>;
  ocr(params: { normalizedImageBase64: string }): Promise<SidecarOcrResponse>;
  vectorize(params: {
    normalizedImageBase64: string;
    semanticImageBase64: string;
    ocrItems: SidecarOcrItem[];
    targetTotalWidthMm?: number;
    sourceType?: SidecarSourceType;
  }): Promise<SidecarVectorizeResponse>;
}

function getSidecarBaseUrl(): string {
  return (process.env.CV_SIDECAR_URL || 'http://127.0.0.1:8100').replace(/\/+$/, '');
}

async function postJson<T>(path: string, body: unknown, timeoutMs = 45000): Promise<T> {
  const url = `${getSidecarBaseUrl()}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new HttpTaskError(
        502,
        `几何矢量化引擎响应异常（HTTP ${res.status}）：${detail.slice(0, 180)}`,
        { code: 'CV_SIDECAR_ERROR' }
      );
    }
    return (await res.json()) as T;
  } catch (err) {
    if (err instanceof HttpTaskError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpTaskError(
      503,
      `无法连接本地几何矢量化引擎（${getSidecarBaseUrl()}）。请确认已启动 Python cv-vectorizer 服务（npm run dev:cv）。详情：${msg}`,
      { code: 'CV_SIDECAR_UNAVAILABLE' }
    );
  } finally {
    clearTimeout(timer);
  }
}

export const defaultCvSidecarClient: CvSidecarClient = {
  preprocess({ imageBase64, mimeType, sourceTypeOverride }) {
    return postJson<SidecarPreprocessResponse>('/api/v1/preprocess', {
      image_base64: imageBase64,
      mime_type: mimeType,
      ...(sourceTypeOverride ? { source_type_override: sourceTypeOverride } : {}),
    });
  },
  ocr({ normalizedImageBase64 }) {
    return postJson<SidecarOcrResponse>('/api/v1/ocr', {
      normalized_image_base64: normalizedImageBase64,
    });
  },
  vectorize({ normalizedImageBase64, semanticImageBase64, ocrItems, targetTotalWidthMm, sourceType }) {
    return postJson<SidecarVectorizeResponse>('/api/v1/vectorize', {
      normalized_image_base64: normalizedImageBase64,
      semantic_image_base64: semanticImageBase64,
      ocr_items: ocrItems,
      ...(sourceType ? { source_type: sourceType } : {}),
      ...(targetTotalWidthMm && targetTotalWidthMm >= 3000
        ? { target_total_width_mm: targetTotalWidthMm }
        : {}),
    });
  },
};
