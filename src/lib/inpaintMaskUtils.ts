export interface EncodedImagePayload {
  base64: string;
  mimeType: string;
}

export interface InpaintPayloads {
  source: EncodedImagePayload;
  maskGuide: EncodedImagePayload;
}

export interface CompositeInpaintOptions {
  /** Base dilation radius in px at 1920px width (gives room for contact shadows). */
  dilatePx?: number;
  /** Base Gaussian feather radius in px at 1920px width (smooth alpha transition). */
  featherPx?: number;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图像解码失败'));
    img.src = src;
  });
}

function parseDataUrl(dataUrl: string): EncodedImagePayload | null {
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(dataUrl);
  if (!match || !match[2]) return null;
  return { mimeType: match[1], base64: match[2] };
}

/**
 * Checks whether the offscreen binary mask canvas contains at least one painted pixel.
 */
export function hasPaintedMask(maskCanvas: HTMLCanvasElement | null): boolean {
  if (!maskCanvas || maskCanvas.width === 0 || maskCanvas.height === 0) return false;
  const ctx = maskCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  const data = ctx.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 16) return true;
  }
  return false;
}

/**
 * Prepares the two-image multimodal payload sent to Gemini for localized inpainting:
 * 1) `source`: clean downscaled (<=1536px) base render.
 * 2) `maskGuide`: base render overlaid with high-contrast translucent magenta region
 *    and crisp outline so the model unambiguously locates the exact editable region.
 */
export async function prepareInpaintPayloads(
  baseImageDataUrl: string,
  maskCanvas: HTMLCanvasElement
): Promise<InpaintPayloads> {
  const baseImg = await loadImageElement(baseImageDataUrl);
  const natW = baseImg.naturalWidth || baseImg.width;
  const natH = baseImg.naturalHeight || baseImg.height;

  const maxSide = 1536;
  let w = natW;
  let h = natH;
  if (w > maxSide || h > maxSide) {
    const scale = maxSide / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }

  // 1. Clean source image
  const srcCanvas = window.document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const srcCtx = srcCanvas.getContext('2d');
  if (!srcCtx) throw new Error('无法初始化图像画布');
  srcCtx.drawImage(baseImg, 0, 0, w, h);

  const sourcePayload = parseDataUrl(srcCanvas.toDataURL('image/jpeg', 0.92));
  if (!sourcePayload) throw new Error('原图编码失败');

  // 2. High-contrast magenta mask overlay guide
  const overlayMask = window.document.createElement('canvas');
  overlayMask.width = w;
  overlayMask.height = h;
  const oCtx = overlayMask.getContext('2d');
  if (!oCtx) throw new Error('无法初始化蒙版画布');
  oCtx.drawImage(maskCanvas, 0, 0, w, h);
  oCtx.globalCompositeOperation = 'source-in';
  oCtx.fillStyle = 'rgba(255, 0, 128, 0.56)';
  oCtx.fillRect(0, 0, w, h);

  // Subtle magenta rim to make mask contour unmistakable
  const rimMask = window.document.createElement('canvas');
  rimMask.width = w;
  rimMask.height = h;
  const rCtx = rimMask.getContext('2d');
  if (rCtx) {
    const offsets: Array<[number, number]> = [
      [-2, 0],
      [2, 0],
      [0, -2],
      [0, 2],
    ];
    for (const [dx, dy] of offsets) {
      rCtx.drawImage(maskCanvas, dx, dy, w, h);
    }
    rCtx.globalCompositeOperation = 'destination-out';
    rCtx.drawImage(maskCanvas, 0, 0, w, h);
    rCtx.globalCompositeOperation = 'source-in';
    rCtx.fillStyle = 'rgba(255, 0, 128, 0.92)';
    rCtx.fillRect(0, 0, w, h);
  }

  const guideCanvas = window.document.createElement('canvas');
  guideCanvas.width = w;
  guideCanvas.height = h;
  const gCtx = guideCanvas.getContext('2d');
  if (!gCtx) throw new Error('无法初始化标注画布');
  gCtx.drawImage(baseImg, 0, 0, w, h);
  gCtx.drawImage(overlayMask, 0, 0);
  gCtx.drawImage(rimMask, 0, 0);

  const maskGuidePayload = parseDataUrl(guideCanvas.toDataURL('image/jpeg', 0.92));
  if (!maskGuidePayload) throw new Error('蒙版标注图编码失败');

  return {
    source: sourcePayload,
    maskGuide: maskGuidePayload,
  };
}

/**
 * Composites the AI-generated inpainted image back onto the original 2K render
 * using a dilated + Gaussian-feathered alpha mask so unmasked pixels remain
 * 100% locked with zero color drift or generation loss.
 */
export async function compositeInpaintedImage(
  baseImageDataUrl: string,
  generatedImageDataUrl: string,
  maskCanvas: HTMLCanvasElement,
  options: CompositeInpaintOptions = {}
): Promise<string> {
  const [baseImg, genImg] = await Promise.all([
    loadImageElement(baseImageDataUrl),
    loadImageElement(generatedImageDataUrl),
  ]);

  const width = baseImg.naturalWidth || baseImg.width;
  const height = baseImg.naturalHeight || baseImg.height;
  const scaleFactor = width / 1920;

  const dilateRadius = Math.max(2, Math.round((options.dilatePx ?? 10) * scaleFactor));
  const featherRadius = Math.max(2, Math.round((options.featherPx ?? 12) * scaleFactor));

  // Step 1: Dilate binary mask using a 12-direction circular stamp (fast & artifact-free)
  const dilatedCanvas = window.document.createElement('canvas');
  dilatedCanvas.width = width;
  dilatedCanvas.height = height;
  const dCtx = dilatedCanvas.getContext('2d');
  if (!dCtx) return generatedImageDataUrl;

  dCtx.drawImage(maskCanvas, 0, 0, width, height);
  const ringSteps = 12;
  for (let i = 0; i < ringSteps; i++) {
    const angle = (i / ringSteps) * Math.PI * 2;
    const dx = Math.cos(angle) * dilateRadius;
    const dy = Math.sin(angle) * dilateRadius;
    dCtx.drawImage(maskCanvas, dx, dy, width, height);
  }

  // Step 2: Apply Gaussian feathering to the dilated mask
  const softMaskCanvas = window.document.createElement('canvas');
  softMaskCanvas.width = width;
  softMaskCanvas.height = height;
  const sCtx = softMaskCanvas.getContext('2d');
  if (!sCtx) return generatedImageDataUrl;

  if ('filter' in sCtx) {
    sCtx.filter = `blur(${featherRadius}px)`;
  }
  sCtx.drawImage(dilatedCanvas, 0, 0);
  if ('filter' in sCtx) {
    sCtx.filter = 'none';
  }

  // Step 3: Cut the newly generated pixels using the soft alpha mask
  const patchCanvas = window.document.createElement('canvas');
  patchCanvas.width = width;
  patchCanvas.height = height;
  const pCtx = patchCanvas.getContext('2d');
  if (!pCtx) return generatedImageDataUrl;

  pCtx.drawImage(genImg, 0, 0, width, height);
  pCtx.globalCompositeOperation = 'destination-in';
  pCtx.drawImage(softMaskCanvas, 0, 0);

  // Step 4: Lock original 2K pixels underneath and overlay only the feathered patch
  const outCanvas = window.document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return generatedImageDataUrl;

  outCtx.drawImage(baseImg, 0, 0, width, height);
  outCtx.globalCompositeOperation = 'source-over';
  outCtx.drawImage(patchCanvas, 0, 0);

  return outCanvas.toDataURL('image/png');
}
