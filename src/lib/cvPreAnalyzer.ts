
export interface CvPreAnalysisResult {
  widthPx: number;
  heightPx: number;
  aspectRatio: number;
  solidBlackRatio: number;
  lineEdgeRatio: number;
  detectedVerticalAxesNorm: number[];
  detectedHorizontalAxesNorm: number[];
  boundingBoxNorm: { minX: number; minY: number; maxX: number; maxY: number };
  previewDataUrl: string;
  base64Payload: string;
  mimeType: string;
}

/**
 * Runs deterministic client-side computer vision pre-analysis on an uploaded CAD floorplan bitmap:
 * 1. Grayscale thresholding to separate solid black load-bearing wall pixels vs thin partition lines;
 * 2. Morphological 3x3 erosion approximation to isolate solid filled shear walls;
 * 3. Horizontal & vertical ink projection histograms to detect dominant Manhattan grid axes.
 */
export async function analyzeFloorplanBitmap(file: File): Promise<CvPreAnalysisResult> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('无法读取上传的户型图文件'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片解码失败，请上传 PNG / JPG / WebP 格式'));
    image.src = dataUrl;
  });

  // Downsample to working analysis resolution (max 960px) while keeping crisp detail for Gemini
  const maxDim = 1024;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(64, Math.round(img.width * scale));
  const h = Math.max(64, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器 Canvas 上下文不可用');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;

  // Binary ink mask (1 = dark line/fill, 0 = background)
  const ink = new Uint8Array(w * h);
  let darkCount = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      if (lum < 145) {
        ink[y * w + x] = 1;
        darkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Approximate 5x5 morphological erosion to identify solid-filled load-bearing wall interiors
  let solidInteriorCount = 0;
  const colHist = new Float32Array(w);
  const rowHist = new Float32Array(h);

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (ink[y * w + x] === 1) {
        colHist[x] += 1;
        rowHist[y] += 1;
        // Check 5-pixel cross neighborhood for solid fill
        if (
          ink[(y - 2) * w + x] &&
          ink[(y + 2) * w + x] &&
          ink[y * w + (x - 2)] &&
          ink[y * w + (x + 2)] &&
          ink[(y - 1) * w + (x - 1)] &&
          ink[(y + 1) * w + (x + 1)]
        ) {
          solidInteriorCount++;
        }
      }
    }
  }

  const findPeaks = (hist: Float32Array, length: number, minThreshold: number): number[] => {
    const peaks: number[] = [];
    const windowRadius = Math.max(4, Math.round(length * 0.025));
    for (let i = windowRadius; i < length - windowRadius; i++) {
      if (hist[i] < minThreshold) continue;
      let isPeak = true;
      for (let j = i - windowRadius; j <= i + windowRadius; j++) {
        if (hist[j] > hist[i]) {
          isPeak = false;
          break;
        }
      }
      if (isPeak) {
        peaks.push(Number((i / length).toFixed(3)));
        i += windowRadius;
      }
    }
    return peaks.slice(0, 12);
  };

  const detectedVerticalAxesNorm = findPeaks(colHist, w, h * 0.14);
  const detectedHorizontalAxesNorm = findPeaks(rowHist, h, w * 0.14);

  const normalizedDataUrl = canvas.toDataURL('image/jpeg', 0.88);
  const base64Payload = normalizedDataUrl.split(',')[1] || '';

  return {
    widthPx: img.width,
    heightPx: img.height,
    aspectRatio: Number((img.width / Math.max(1, img.height)).toFixed(3)),
    solidBlackRatio: Number((solidInteriorCount / Math.max(1, w * h)).toFixed(4)),
    lineEdgeRatio: Number(((darkCount - solidInteriorCount) / Math.max(1, w * h)).toFixed(4)),
    detectedVerticalAxesNorm,
    detectedHorizontalAxesNorm,
    boundingBoxNorm: {
      minX: Number((Math.min(minX, w) / w).toFixed(3)),
      minY: Number((Math.min(minY, h) / h).toFixed(3)),
      maxX: Number((Math.max(maxX, 0) / w).toFixed(3)),
      maxY: Number((Math.max(maxY, 0) / h).toFixed(3)),
    },
    previewDataUrl: normalizedDataUrl,
    base64Payload,
    mimeType: 'image/jpeg',
  };
}
