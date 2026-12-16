import {
  type ImageProviderCapabilities,
  getNegativePromptForTask,
} from '../../shared/providerCapabilities';
import type { ImageGenRequest, PackagedImageGenRequest, TaggedImageInput } from './types';

function resolutionRank(res: '1K' | '2K' | '4K'): number {
  return res === '4K' ? 3 : res === '2K' ? 2 : 1;
}

/**
 * Composites `structure_base` + translucent `zoning_guide` (45% alpha) into a single
 * reference image using `sharp` when the selected provider only supports single-image reference.
 */
export async function compositeStructureAndZoning(
  baseImg: TaggedImageInput,
  zoningImg: TaggedImageInput
): Promise<TaggedImageInput> {
  try {
    const sharpMod = await import('sharp');
    const sharp = sharpMod.default;
    const baseBuf = Buffer.from(baseImg.base64, 'base64');
    const zoningBuf = Buffer.from(zoningImg.base64, 'base64');
    const baseMeta = await sharp(baseBuf).metadata();
    const w = baseMeta.width || 1024;
    const h = baseMeta.height || 1024;

    // Make zoning guide semi-transparent (blend over base) via PNG raw alpha scaling
    const zoningResized = await sharp(zoningBuf)
      .resize(w, h, { fit: 'fill' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const data = zoningResized.data;
    // Attenuate alpha where zoning is pure white background so crisp black walls stay dominant
    for (let i = 0; i < w * h; i++) {
      const off = i * 4;
      const r = data[off];
      const g = data[off + 1];
      const b = data[off + 2];
      const isNearWhite = r >= 242 && g >= 242 && b >= 242;
      data[off + 3] = isNearWhite ? 0 : Math.round(data[off + 3] * 0.55);
    }

    const translucentOverlay = await sharp(data, {
      raw: { width: w, height: h, channels: 4 },
    })
      .png()
      .toBuffer();

    const outBuf = await sharp(baseBuf)
      .composite([{ input: translucentOverlay, blend: 'over' }])
      .png()
      .toBuffer();

    return {
      role: 'structure_base',
      base64: outBuf.toString('base64'),
      mimeType: 'image/png',
    };
  } catch {
    // Fallback to structure_base if sharp compositing fails
    return baseImg;
  }
}

/**
 * Packs tagged inputs, resolution, negative prompts, and fallback notices according to
 * the target model's capability matrix (model-agnostic graceful degradation).
 */
export async function packageImageGenRequest(
  req: ImageGenRequest,
  capabilities: ImageProviderCapabilities
): Promise<PackagedImageGenRequest> {
  const degradationApplied: string[] = [];

  // 1. Clamp resolution to provider maximum
  let targetResolution = req.targetResolution;
  if (resolutionRank(targetResolution) > resolutionRank(capabilities.maxResolution)) {
    degradationApplied.push(`resolution_clamped_${targetResolution}_to_${capabilities.maxResolution}`);
    targetResolution = capabilities.maxResolution;
  }

  // 2. Task-isolated negative prompt (never leak 3D terms into 2D floorplan tasks)
  const negativePrompt = capabilities.supportsNegativePrompt
    ? req.negativePrompt || getNegativePromptForTask(req.taskKind)
    : undefined;

  // 3. Separate optional mask if provider natively supports inpaint/control mask
  let workingImages = [...req.images];
  let inpaintMaskImage: { base64: string; mimeType: string } | undefined;

  if (req.taskKind === 'floorplan_colored') {
    const maskInput = workingImages.find((img) => img.role === 'structure_mask');
    if (maskInput) {
      if (capabilities.supportsInpaintMask) {
        try {
          const sharpMod = await import('sharp');
          const sharp = sharpMod.default;
          const grayMask = await sharp(Buffer.from(maskInput.base64, 'base64'))
            .grayscale()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const mw = grayMask.info.width;
          const mh = grayMask.info.height;
          const rgba = Buffer.alloc(mw * mh * 4);
          for (let i = 0; i < mw * mh; i++) {
            const isLocked = grayMask.data[i] >= 128;
            const off = i * 4;
            rgba[off] = 0;
            rgba[off + 1] = 0;
            rgba[off + 2] = 0;
            // OpenAI /images/edits treats alpha=0 as editable, alpha=255 as preserved/locked
            rgba[off + 3] = isLocked ? 255 : 0;
          }
          const rgbaPng = await sharp(rgba, { raw: { width: mw, height: mh, channels: 4 } })
            .png()
            .toBuffer();
          inpaintMaskImage = { base64: rgbaPng.toString('base64'), mimeType: 'image/png' };
        } catch {
          inpaintMaskImage = { base64: maskInput.base64, mimeType: maskInput.mimeType };
        }
      } else {
        degradationApplied.push('mask_prompt_lock_fallback');
      }
      workingImages = workingImages.filter((img) => img.role !== 'structure_mask');
    }
  }

  // 4. Moodboard handling
  const moodboardIdx = workingImages.findIndex((img) => img.role === 'moodboard');
  if (moodboardIdx >= 0 && !capabilities.supportsStyleMoodboard) {
    workingImages.splice(moodboardIdx, 1);
    degradationApplied.push('moodboard_text_fallback');
  }

  // 5. Multi-ref vs single-ref packaging for 2D colored floorplan
  let promptText = req.promptText;
  if (req.taskKind === 'floorplan_colored') {
    const baseImg = workingImages.find((img) => img.role === 'structure_base');
    const zoningImg = workingImages.find((img) => img.role === 'zoning_guide');
    const moodImg = workingImages.find((img) => img.role === 'moodboard');

    if (baseImg && zoningImg && (!capabilities.supportsMultiRef || capabilities.maxReferenceImages < 2)) {
      const composite = await compositeStructureAndZoning(baseImg, zoningImg);
      workingImages = [composite];
      degradationApplied.push('single_ref_composite_guide');
      if (moodImg) {
        degradationApplied.push('moodboard_dropped_single_ref');
      }
      promptText = `${promptText}\n\n[SINGLE-IMAGE COMPOSITE INPUT NOTICE]: Image 1 combines the charcoal structural walls/doors/windows with translucent furniture zoning color blocks and English labels. Strictly preserve all black walls/windows/doors and replace every colored zone with realistic top-down furniture, completely erasing all colored blocks and text labels.`;
    }
  }

  // 6. Enforce maxReferenceImages cap (and legacy 3D inpaint vs generate compatibility)
  const capLimit = Math.max(0, capabilities.maxReferenceImages);
  if (!capabilities.supportsMultiRef && workingImages.length > 1) {
    // Keep primary structural image; exception: explicit interior_inpaint needs source + mask_guide when chat/edits supports it
    if (!(req.editMode === 'inpaint' && capabilities.preferredEndpoint !== 'openai_images_gen')) {
      workingImages = workingImages.slice(0, 1);
      if (!degradationApplied.includes('single_ref_composite_guide')) {
        degradationApplied.push('trimmed_extra_references');
      }
    }
  } else if (capLimit > 0 && workingImages.length > capLimit) {
    workingImages = workingImages.slice(0, capLimit);
    degradationApplied.push(`trimmed_references_to_${capLimit}`);
  }

  return {
    images: workingImages,
    promptText,
    negativePrompt,
    targetResolution,
    capabilities,
    degradationApplied,
    inpaintMaskImage,
  };
}
