export type ClientFloorplanSourceType = 'cad' | 'marketing_color' | 'photo' | 'sketch';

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
  /** High-resolution upload payload (up to 2400px) so server preprocessing preserves thin lines & labels */
  originalBase64Payload: string;
  originalMimeType: string;
  originalWidthPx: number;
  originalHeightPx: number;
  sourceType?: ClientFloorplanSourceType;
}

function computeLocalIntegral(gray: Uint8Array, w: number, h: number) {
  const stride = w + 1;
  const sum = new Float64Array((h + 1) * stride);
  const sumSq = new Float64Array((h + 1) * stride);
  for (let y = 0; y < h; y++) {
    let rs = 0;
    let rsq = 0;
    const prev = y * stride;
    const cur = (y + 1) * stride;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const v = gray[rowOff + x];
      rs += v;
      rsq += v * v;
      sum[cur + x + 1] = sum[prev + x + 1] + rs;
      sumSq[cur + x + 1] = sumSq[prev + x + 1] + rsq;
    }
  }
  return { sum, sumSq, stride };
}

/**
 * Runs deterministic client-side computer vision pre-analysis on an uploaded floorplan bitmap:
 * - Preserves a high-res payload (up to 2400px) for server-side preprocessing & purification
 * - Classifies input into cad / marketing_color / photo / sketch
 * - Runs local Sauvola thresholding & Manhattan grid axis projection on a 1024px working copy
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

  // 1. Prepare high-resolution upload payload (cap longest edge at 2400px, preserve crisp lines)
  const origMaxDim = 2400;
  const origScale = Math.min(1, origMaxDim / Math.max(img.width, img.height));
  const origW = Math.max(64, Math.round(img.width * origScale));
  const origH = Math.max(64, Math.round(img.height * origScale));
  let originalBase64Payload = '';
  let originalMimeType = file.type || 'image/jpeg';

  if (origScale >= 1 && (originalMimeType === 'image/png' || originalMimeType === 'image/jpeg' || originalMimeType === 'image/webp')) {
    const m = /^data:([^;,]+);base64,(.*)$/i.exec(dataUrl);
    if (m?.[2]) {
      originalMimeType = m[1].toLowerCase();
      originalBase64Payload = m[2];
    }
  }
  if (!originalBase64Payload) {
    const hiCanvas = document.createElement('canvas');
    hiCanvas.width = origW;
    hiCanvas.height = origH;
    const hiCtx = hiCanvas.getContext('2d');
    if (hiCtx) {
      hiCtx.fillStyle = '#FFFFFF';
      hiCtx.fillRect(0, 0, origW, origH);
      hiCtx.drawImage(img, 0, 0, origW, origH);
      const hiDataUrl = hiCanvas.toDataURL('image/jpeg', 0.94);
      originalBase64Payload = hiDataUrl.split(',')[1] || '';
      originalMimeType = 'image/jpeg';
    }
  }

  // 2. Downsample working analysis copy (max 1024px) for fast client stats & preview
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

  const gray = new Uint8Array(w * h);
  let whiteBgCount = 0;
  let midToneCount = 0;
  let highSatCount = 0;
  const quadSum = [0, 0, 0, 0];
  const quadCnt = [0, 0, 0, 0];
  const halfW = w >> 1;
  const halfH = h >> 1;

  for (let y = 0; y < h; y++) {
    const qy = y < halfH ? 0 : 2;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const off = idx * 4;
      const r = data[off];
      const gg = data[off + 1];
      const b = data[off + 2];
      const lum = Math.round(0.299 * r + 0.587 * gg + 0.114 * b);
      gray[idx] = lum;
      if (lum >= 235) whiteBgCount++;
      else if (lum >= 90 && lum <= 215) midToneCount++;

      const maxC = Math.max(r, gg, b);
      const minC = Math.min(r, gg, b);
      if (maxC > 40 && (maxC - minC) / maxC > 0.18) {
        highSatCount++;
      }

      const qi = qy + (x < halfW ? 0 : 1);
      quadSum[qi] += lum;
      quadCnt[qi]++;
    }
  }

  const quadMeans = quadSum.map((s, i) => s / Math.max(1, quadCnt[i]));
  const lightingRange = Math.max(...quadMeans) - Math.min(...quadMeans);
  const totalPx = Math.max(1, w * h);
  const whiteRatio = whiteBgCount / totalPx;
  const midRatio = midToneCount / totalPx;
  const satRatio = highSatCount / totalPx;

  let sourceType: ClientFloorplanSourceType;
  if (lightingRange <= 14 && (satRatio >= 0.08 || (midRatio >= 0.18 && whiteRatio < 0.78))) {
    sourceType = 'marketing_color';
  } else if (lightingRange > 16 || (whiteRatio < 0.52 && midRatio > 0.25) || (satRatio > 0.16 && whiteRatio < 0.72)) {
    sourceType = 'photo';
  } else if (whiteRatio >= 0.76 && midRatio < 0.14 && lightingRange <= 10) {
    sourceType = 'cad';
  } else {
    sourceType = 'sketch';
  }

  const { sum, sumSq, stride } = computeLocalIntegral(gray, w, h);
  const winRadius = Math.max(10, Math.min(28, Math.round(Math.min(w, h) * 0.028)));
  const ink = new Uint8Array(w * h);
  let darkCount = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - winRadius);
    const y1 = Math.min(h - 1, y + winRadius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - winRadius);
      const x1 = Math.min(w - 1, x + winRadius);
      const area = Math.max(1, (x1 - x0 + 1) * (y1 - y0 + 1));
      const s = sum[r1 + x1 + 1] - sum[r0 + x1 + 1] - sum[r1 + x0] + sum[r0 + x0];
      const sq = sumSq[r1 + x1 + 1] - sumSq[r0 + x1 + 1] - sumSq[r1 + x0] + sumSq[r0 + x0];
      const mean = s / area;
      const std = Math.sqrt(Math.max(0, sq / area - mean * mean));

      const idx = y * w + x;
      const lum = gray[idx];
      const localBg = Math.max(70, Math.min(255, mean + std * 0.4));
      const normLum = Math.min(255, (lum * 250) / localBg);
      const sauvolaT = mean * (1 + 0.22 * (std / 128 - 1));
      const threshold = Math.max(75, Math.min(205, sauvolaT));

      if ((lum < threshold && mean - lum > 12) || normLum < 125) {
        ink[idx] = 1;
        darkCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  let solidInteriorCount = 0;
  const colHist = new Float32Array(w);
  const rowHist = new Float32Array(h);

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (ink[y * w + x] === 1) {
        colHist[x] += 1;
        rowHist[y] += 1;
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
  if (!originalBase64Payload) {
    originalBase64Payload = base64Payload;
    originalMimeType = 'image/jpeg';
  }

  const hasInk = darkCount > 0 && minX < maxX && minY < maxY;
  return {
    widthPx: w,
    heightPx: h,
    aspectRatio: Number((w / Math.max(1, h)).toFixed(3)),
    solidBlackRatio: Number((solidInteriorCount / Math.max(1, w * h)).toFixed(4)),
    lineEdgeRatio: Number(((darkCount - solidInteriorCount) / Math.max(1, w * h)).toFixed(4)),
    detectedVerticalAxesNorm,
    detectedHorizontalAxesNorm,
    boundingBoxNorm: hasInk
      ? {
          minX: Number((minX / w).toFixed(3)),
          minY: Number((minY / h).toFixed(3)),
          maxX: Number((maxX / w).toFixed(3)),
          maxY: Number((maxY / h).toFixed(3)),
        }
      : { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    previewDataUrl: normalizedDataUrl,
    base64Payload,
    mimeType: 'image/jpeg',
    originalBase64Payload,
    originalMimeType,
    originalWidthPx: origW,
    originalHeightPx: origH,
    sourceType,
  };
}
