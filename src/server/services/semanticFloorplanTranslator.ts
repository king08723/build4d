import fs from 'node:fs/promises';
import path from 'node:path';
import { defaultImageGenAdapter } from '../providers/imageGenAdapter';
import type { ResolvedSlotRuntime } from '../providers/types';
import type { SidecarSourceType } from './cvSidecarClient';
import { getFloorplanPromptProfile } from './floorplanProfiles';

export interface SemanticTranslateResult {
  semanticImageBase64: string;
  mimeType: string;
  previewDataUrl: string;
  latencyMs: number;
  degradationApplied: string[];
  usedModel: string;
}

/**
 * Frozen core 5-color semantic contract shared across ALL input categories.
 * Per-category visual guidance lives in floorplanProfiles.ts (promptDelta).
 */
export const CORE_5COLOR_CONTRACT = `Role: Precision Architectural Floorplan Semantic Translator.
Task: Redraw the input floorplan into a strictly pixel-aligned, flat 2D semantic color-coded structural map on a pure white (#FFFFFF) background.

Strict Geometric Alignment Rules:
1. Preserve the EXACT canvas aspect ratio, scale, wall angles (including non-orthogonal/angled walls), and pixel positions of every wall, opening, and shaft from the original image. Zero cropping, zero zooming, zero shifting.
2. Remove ALL furniture, appliances, floor tiles/wood textures, shadows, gradients, lighting effects, dimension lines, arrows, compasses, watermarks, and ALL text/numbers.

Strict 5-Color Semantic Encoding (flat solid fills only, NO outlines, NO gradients, NO anti-aliased shadows):
- Load-bearing walls & structural columns: Pure Black (#000000).
- Non-load-bearing partition walls: Pure Blue (#0000FF).
- Doors (entry doors, swing doors, sliding doors, balcony doors, and interior doorways): Pure Red (#FF0000) solid rectangular blocks filling ONLY the wall opening gap with the exact same thickness as the adjacent wall. CRITICAL: Bridge ANY doorway opening/gap between interior wall segments with a solid Pure Red (#FF0000) block matching the wall thickness, EXCEPT open balcony/living-room archways wider than 2.0m. DO NOT draw door swing arcs, door leaves, or thresholds.
- Windows & bay windows: Pure Green (#00FF00) solid blocks filling the window opening (for bay windows, fill the protruding sill footprint in pure green).
- Kitchen/bathroom ventilation flues & plumbing shafts/risers (if visibly marked with X-boxes or pipe circles): Pure Yellow (#FFFF00) solid shapes. Fill ventilation flue X-boxes (☒) as SOLID Pure Yellow (#FFFF00) filled rectangles—never draw hollow yellow outlines or X lines. Do NOT invent shafts that are not in the original drawing.

Output ONLY the clean, razor-sharp, flat vector-style 5-color map on a pure white background.`;

const STRICT_RETRY_ADDENDUM = `

CRITICAL CORRECTION FOR RETRY:
- Your previous output failed geometric/color quality checks.
- Do NOT leave any floor wood/tile texture, room shading, gradients, gray halos, watermarks, or text labels. Background MUST be pure solid #FFFFFF.
- Keep ALL exterior perimeter walls and interior room boundaries completely closed: bridge ANY interior doorway opening/gap between wall segments (even without a door swing arc) with a solid Pure Red (#FF0000) block matching wall thickness (except open archways > 2.0m).
- Fill ventilation flue X-boxes (☒) as SOLID Pure Yellow (#FFFF00) rectangles—never hollow yellow outlines or X lines.
- NEVER draw door swing quarter-circle arcs. Only draw flat solid #FF0000 rectangles inside the wall gap.
- Strictly match the input canvas scale and framing 1:1 with zero cropping or zooming.`;

export function buildSemantic5ColorPrompt(params: {
  sourceType?: SidecarSourceType;
  strictRetry?: boolean;
}): string {
  const profile = getFloorplanPromptProfile(params.sourceType);
  const base = `${CORE_5COLOR_CONTRACT}\n\n${profile.promptDelta}`;
  return params.strictRetry ? `${base}${STRICT_RETRY_ADDENDUM}` : base;
}

export function mapAspectRatio(w: number, h: number): '16:9' | '4:3' | '3:2' | '1:1' | '3:4' | '9:16' {
  const r = w / Math.max(1, h);
  if (r >= 1.55) return '16:9';
  if (r >= 1.38) return '3:2';
  if (r >= 1.15) return '4:3';
  if (r >= 0.85) return '1:1';
  if (r >= 0.65) return '3:4';
  return '9:16';
}

export async function buildPreviewDataUrl(imageBase64: string, maxEdge = 640): Promise<string> {
  try {
    const sharpMod = await import('sharp');
    const buf = await sharpMod
      .default(Buffer.from(imageBase64, 'base64'))
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .png({ compressionLevel: 6 })
      .toBuffer();
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch {
    return `data:image/png;base64,${imageBase64}`;
  }
}

export async function translateTo5ColorSemanticMap(params: {
  runtime: ResolvedSlotRuntime;
  normalizedImageBase64: string;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  sourceType?: SidecarSourceType;
  strictRetry?: boolean;
  customGenerate?: typeof defaultImageGenAdapter.generate;
}): Promise<SemanticTranslateResult> {
  const {
    runtime,
    normalizedImageBase64,
    mimeType,
    widthPx,
    heightPx,
    sourceType,
    strictRetry = false,
    customGenerate,
  } = params;

  const promptText = buildSemantic5ColorPrompt({ sourceType, strictRetry });
  const invoke = customGenerate || ((rt, req) => defaultImageGenAdapter.generate(rt, req));

  const res = await invoke(runtime, {
    taskKind: 'floorplan_semantic_map',
    promptText,
    images: [
      {
        role: 'source',
        base64: normalizedImageBase64,
        mimeType,
      },
    ],
    aspectRatio: mapAspectRatio(widthPx, heightPx),
    targetResolution: '2K',
    editMode: 'generate',
    strength: 0.65,
  });

  const mimeTypeOut = res.mimeType || 'image/png';
  try {
    const outDir = path.resolve(process.cwd(), 'debug_outputs', 'stage2-seedream');
    await fs.mkdir(outDir, { recursive: true });
    const existing = await fs.readdir(outDir);
    await Promise.all(
      existing
        .filter((f) => f.startsWith('last-semantic-map.'))
        .map((f) => fs.unlink(path.join(outDir, f)).catch(() => undefined))
    );
    const ext = mimeTypeOut.includes('jpeg') || mimeTypeOut.includes('jpg')
      ? 'jpg'
      : mimeTypeOut.includes('webp')
        ? 'webp'
        : 'png';
    const outPath = path.join(outDir, `last-semantic-map.${ext}`);
    await fs.writeFile(outPath, Buffer.from(res.imageBase64, 'base64'));
    console.info(`[Stage 2 Seedream] Saved last 5-color semantic map to ${outPath}`);
  } catch (err) {
    console.warn('[Stage 2 Seedream] Failed to save temporary semantic map:', err);
  }

  const previewDataUrl = await buildPreviewDataUrl(res.imageBase64, 640);
  return {
    semanticImageBase64: res.imageBase64,
    mimeType: mimeTypeOut,
    previewDataUrl,
    latencyMs: res.latencyMs,
    degradationApplied: res.degradationApplied,
    usedModel: runtime.model,
  };
}
