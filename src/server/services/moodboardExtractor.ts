import crypto from 'crypto';
import { Type, type Schema } from '@google/genai';
import { defaultVisionAdapter } from '../providers/visionAdapter';
import type { ResolvedSlotRuntime } from '../providers/types';

const moodboardCache = new Map<string, string>();

const MOODBOARD_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    palette_summary_en: { type: Type.STRING },
  },
  required: ['palette_summary_en'],
};

/**
 * Extracts a concise 50-word English material & color palette description from a user-uploaded
 * moodboard image (cached by SHA-256) so providers without multi-image moodboard support
 * can still faithfully reproduce the desired finishes and colors.
 */
export async function extractMoodboardPaletteText(params: {
  imageBase64: string;
  mimeType: string;
  visionRuntime?: ResolvedSlotRuntime;
}): Promise<string> {
  const hash = crypto.createHash('sha256').update(params.imageBase64).digest('hex');
  const cached = moodboardCache.get(hash);
  if (cached) return cached;

  if (!params.visionRuntime) {
    return '';
  }

  try {
    const res = await defaultVisionAdapter.invokeStructuredJson<{ palette_summary_en?: string }>(
      params.visionRuntime,
      {
        promptText:
          'Analyze this interior design moodboard/reference image and summarize its flooring material, wood tone, wall color, main upholstery color, stone/tile texture, and overall color palette into one dense English phrase under 55 words for a 2D architectural floorplan renderer.',
        images: [
          {
            role: 'moodboard',
            base64: params.imageBase64,
            mimeType: params.mimeType,
          },
        ],
        geminiSchema: MOODBOARD_SCHEMA,
        openaiJsonHint: '{"palette_summary_en": "..."}',
        thinkingMode: 'off',
        progressLabel: '正在提取风格参考色卡',
      }
    );
    const summary = (res.data.palette_summary_en || '').trim();
    if (summary) {
      if (moodboardCache.size > 64) {
        const firstKey = moodboardCache.keys().next().value;
        if (firstKey) moodboardCache.delete(firstKey);
      }
      moodboardCache.set(hash, summary);
    }
    return summary;
  } catch {
    return '';
  }
}
