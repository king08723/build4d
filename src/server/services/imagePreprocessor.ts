export type FloorplanSourceType = 'cad' | 'photo' | 'sketch';

export interface PreprocessedFloorplanResult {
  rectifiedImageBase64: string;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  aspectRatio: number;
  sourceType: FloorplanSourceType;
  autoRectified: boolean;
  skewAngleDeg: number;
  perspectiveCorrected: boolean;
  deshadowApplied: boolean;
  solidBlackRatio: number;
  lineEdgeRatio: number;
  detectedVerticalAxesNorm: number[];
  detectedHorizontalAxesNorm: number[];
  boundingBoxNorm: { minX: number; minY: number; maxX: number; maxY: number };
}

interface IntegralStats {
  sum: Float64Array;
  sumSq: Float64Array;
  w: number;
  h: number;
}

function buildIntegralImages(gray: Uint8Array, w: number, h: number): IntegralStats {
  const stride = w + 1;
  const sum = new Float64Array((h + 1) * stride);
  const sumSq = new Float64Array((h + 1) * stride);

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    let rowSumSq = 0;
    const rowOff = y * w;
    const prevRow = y * stride;
    const curRow = (y + 1) * stride;
    for (let x = 0; x < w; x++) {
      const v = gray[rowOff + x];
      rowSum += v;
      rowSumSq += v * v;
      sum[curRow + x + 1] = sum[prevRow + x + 1] + rowSum;
      sumSq[curRow + x + 1] = sumSq[prevRow + x + 1] + rowSumSq;
    }
  }
  return { sum, sumSq, w, h };
}

function boxStats(
  integral: IntegralStats,
  x: number,
  y: number,
  radius: number
): { mean: number; std: number } {
  const { sum, sumSq, w, h } = integral;
  const stride = w + 1;
  const x0 = Math.max(0, x - radius);
  const y0 = Math.max(0, y - radius);
  const x1 = Math.min(w - 1, x + radius);
  const y1 = Math.min(h - 1, y + radius);
  const area = Math.max(1, (x1 - x0 + 1) * (y1 - y0 + 1));

  const a = y0 * stride + x0;
  const b = y0 * stride + (x1 + 1);
  const c = (y1 + 1) * stride + x0;
  const d = (y1 + 1) * stride + (x1 + 1);

  const s = sum[d] - sum[b] - sum[c] + sum[a];
  const sq = sumSq[d] - sumSq[b] - sumSq[c] + sumSq[a];
  const mean = s / area;
  const variance = Math.max(0, sq / area - mean * mean);
  return { mean, std: Math.sqrt(variance) };
}

/**
 * Classifies input bitmap into clean CAD drawing, smartphone photo, or hand-drawn sketch.
 */
function classifySourceType(
  rgb: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number
): FloorplanSourceType {
  const total = Math.max(1, w * h);
  let whiteBgCount = 0;
  let midToneCount = 0;
  let highSatCount = 0;

  // 4-quadrant mean brightness to detect uneven lighting / shadows typical of photos
  const quadSum = [0, 0, 0, 0];
  const quadCnt = [0, 0, 0, 0];
  const halfW = w >> 1;
  const halfH = h >> 1;

  for (let y = 0; y < h; y++) {
    const qy = y < halfH ? 0 : 2;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const g = gray[idx];
      if (g >= 235) whiteBgCount++;
      else if (g >= 90 && g <= 215) midToneCount++;

      const r = rgb[idx * 3];
      const gg = rgb[idx * 3 + 1];
      const b = rgb[idx * 3 + 2];
      const maxC = Math.max(r, gg, b);
      const minC = Math.min(r, gg, b);
      if (maxC > 40 && (maxC - minC) / maxC > 0.18) {
        highSatCount++;
      }

      const qi = qy + (x < halfW ? 0 : 1);
      quadSum[qi] += g;
      quadCnt[qi]++;
    }
  }

  const quadMeans = quadSum.map((s, i) => s / Math.max(1, quadCnt[i]));
  const lightingRange = Math.max(...quadMeans) - Math.min(...quadMeans);
  const whiteRatio = whiteBgCount / total;
  const midRatio = midToneCount / total;
  const satRatio = highSatCount / total;

  // Smartphone photo: uneven illumination or warm/colored background / shadow gradient
  if (lightingRange > 16 || (whiteRatio < 0.52 && midRatio > 0.25) || (satRatio > 0.16 && whiteRatio < 0.72)) {
    return 'photo';
  }
  // Clean CAD export: high crisp white background, low mid-gray haze
  if (whiteRatio >= 0.76 && midRatio < 0.14 && lightingRange <= 10) {
    return 'cad';
  }
  // Pencil/pen hand-drawn sketch on paper
  return 'sketch';
}

/**
 * Detects dark-mode CAD screenshots (e.g. AutoCAD black/charcoal viewport with bright lines)
 * and inverts them to crisp white-background CAD so downstream ink/axis analysis works identically.
 */
function detectAndInvertDarkCad(
  rgb: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number
): { rgb: Uint8Array; gray: Uint8Array; inverted: boolean } {
  const total = Math.max(1, w * h);
  let veryDarkCount = 0;
  let brightLineCount = 0;
  const quadSum = [0, 0, 0, 0];
  const quadCnt = [0, 0, 0, 0];
  const halfW = w >> 1;
  const halfH = h >> 1;

  for (let y = 0; y < h; y++) {
    const qy = y < halfH ? 0 : 2;
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const g = gray[idx];
      if (g <= 48) veryDarkCount++;
      else if (g >= 150) brightLineCount++;
      const qi = qy + (x < halfW ? 0 : 1);
      quadSum[qi] += g;
      quadCnt[qi]++;
    }
  }

  const quadMeans = quadSum.map((s, i) => s / Math.max(1, quadCnt[i]));
  const lightingRange = Math.max(...quadMeans) - Math.min(...quadMeans);
  const darkRatio = veryDarkCount / total;
  const brightRatio = brightLineCount / total;

  if (darkRatio >= 0.68 && brightRatio >= 0.004 && brightRatio <= 0.28 && lightingRange <= 16) {
    const invRgb = new Uint8Array(rgb.length);
    for (let i = 0; i < rgb.length; i++) {
      invRgb[i] = 255 - rgb[i];
    }
    const invGray = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) {
      invGray[i] = 255 - gray[i];
    }
    return { rgb: invRgb, gray: invGray, inverted: true };
  }

  return { rgb, gray, inverted: false };
}

/**
 * Estimates dominant skew angle in degrees (-14..+14) using projection energy maximization
 * on an adaptive ink mask (lightweight Radon / Hough axis alignment).
 */
function estimateSkewAngleDeg(ink: Uint8Array, w: number, h: number): number {
  const step = Math.max(1, Math.floor(Math.max(w, h) / 220));
  const points: Array<[number, number]> = [];
  const cx = w / 2;
  const cy = h / 2;

  for (let y = 2; y < h - 2; y += step) {
    for (let x = 2; x < w - 2; x += step) {
      if (ink[y * w + x] === 1) {
        points.push([x - cx, y - cy]);
      }
    }
  }
  if (points.length < 40) return 0;

  const diag = Math.ceil(Math.hypot(w, h));
  const binCount = Math.max(32, Math.ceil(diag / Math.max(2, step * 2)));
  const invBin = binCount / (diag + 1);

  const scoreAngle = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hBins = new Int32Array(binCount);
    const vBins = new Int32Array(binCount);
    const halfDiag = diag / 2;

    for (let i = 0; i < points.length; i++) {
      const [px, py] = points[i];
      const rx = px * cos - py * sin + halfDiag;
      const ry = px * sin + py * cos + halfDiag;
      const bx = Math.max(0, Math.min(binCount - 1, Math.floor(rx * invBin)));
      const by = Math.max(0, Math.min(binCount - 1, Math.floor(ry * invBin)));
      vBins[bx]++;
      hBins[by]++;
    }

    let energy = 0;
    for (let i = 0; i < binCount; i++) {
      energy += hBins[i] * hBins[i] + vBins[i] * vBins[i];
    }
    return energy;
  };

  let bestDeg = 0;
  let bestEnergy = scoreAngle(0);

  // Coarse search (-12° to +12° step 1°)
  for (let deg = -12; deg <= 12; deg += 1) {
    if (deg === 0) continue;
    const e = scoreAngle(deg);
    if (e > bestEnergy * 1.015) {
      bestEnergy = e;
      bestDeg = deg;
    }
  }

  // Fine search around bestDeg (-1° to +1° step 0.25°)
  const centerDeg = bestDeg;
  for (let delta = -1; delta <= 1; delta += 0.25) {
    const deg = centerDeg + delta;
    if (Math.abs(deg) > 14) continue;
    const e = scoreAngle(deg);
    if (e > bestEnergy) {
      bestEnergy = e;
      bestDeg = deg;
    }
  }

  return Math.abs(bestDeg) >= 0.5 ? Number(bestDeg.toFixed(2)) : 0;
}

/**
 * Solves 8x8 linear system for planar homography H mapping dst(u,v) -> src(x,y).
 */
function solveHomography(
  dst: [number, number][],
  src: [number, number][]
): number[] | null {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const [x, y] = src[i];
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    b.push(y);
  }

  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) {
        pivot = row;
      }
    }
    if (Math.abs(A[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      [A[col], A[pivot]] = [A[pivot], A[col]];
      [b[col], b[pivot]] = [b[pivot], b[col]];
    }
    const diag = A[col][col];
    for (let j = col; j < n; j++) A[col][j] /= diag;
    b[col] /= diag;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = A[row][col];
      for (let j = col; j < n; j++) A[row][j] -= factor * A[col][j];
      b[row] -= factor * b[col];
    }
  }
  return [...b, 1];
}

/**
 * Detects bright paper sheet quadrilateral against a noticeably darker photo background.
 * Returns [TL, TR, BR, BL] corners if a tilted document sheet is clearly present.
 */
function detectDocumentQuad(
  gray: Uint8Array,
  w: number,
  h: number
): [number, number][] | null {
  // Sample border ring mean brightness vs center brightness
  let borderSum = 0;
  let borderCnt = 0;
  const margin = Math.max(4, Math.round(Math.min(w, h) * 0.04));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x < margin || x >= w - margin || y < margin || y >= h - margin) {
        borderSum += gray[y * w + x];
        borderCnt++;
      }
    }
  }
  let centerSum = 0;
  let centerCnt = 0;
  const x0 = Math.round(w * 0.25);
  const x1 = Math.round(w * 0.75);
  const y0 = Math.round(h * 0.25);
  const y1 = Math.round(h * 0.75);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      centerSum += gray[y * w + x];
      centerCnt++;
    }
  }

  const borderMean = borderSum / Math.max(1, borderCnt);
  const centerMean = centerSum / Math.max(1, centerCnt);
  // Only attempt document quad extraction if paper center is significantly brighter than outer border (desk/table)
  if (centerMean - borderMean < 32) return null;

  const thresh = borderMean + (centerMean - borderMean) * 0.45;

  // Build coarse binary mask:
  // 1) Flood-fill dark background (`gray < thresh`) starting from the image border so dark walls
  //    drawn INSIDE the bright paper sheet are hole-filled and don't split the paper into pieces.
  // 2) Run connected-component BFS on the hole-filled foreground (`!isBg`) and pick the largest
  //    component touching the center, rejecting isolated bright glare spots on the dark desk.
  const step = Math.max(1, Math.floor(Math.max(w, h) / 240));
  const gw = Math.ceil(w / step);
  const gh = Math.ceil(h / step);
  const isBright = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y = Math.min(h - 1, gy * step);
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(w - 1, gx * step);
      if (gray[y * w + x] >= thresh) {
        isBright[gy * gw + gx] = 1;
      }
    }
  }

  const isBg = new Uint8Array(gw * gh);
  const queue = new Int32Array(gw * gh);
  let qHead = 0;
  let qTail = 0;
  const enqueueBg = (idx: number) => {
    if (!isBright[idx] && !isBg[idx]) {
      isBg[idx] = 1;
      queue[qTail++] = idx;
    }
  };
  for (let gx = 0; gx < gw; gx++) {
    enqueueBg(gx);
    enqueueBg((gh - 1) * gw + gx);
  }
  for (let gy = 1; gy < gh - 1; gy++) {
    enqueueBg(gy * gw);
    enqueueBg(gy * gw + (gw - 1));
  }
  while (qHead < qTail) {
    const cur = queue[qHead++];
    const gx = cur % gw;
    const gy = (cur - gx) / gw;
    if (gx > 0) enqueueBg(cur - 1);
    if (gx + 1 < gw) enqueueBg(cur + 1);
    if (gy > 0) enqueueBg(cur - gw);
    if (gy + 1 < gh) enqueueBg(cur + gw);
  }

  const visited = new Uint8Array(gw * gh);
  let bestComp: number[] = [];
  let bestTouchesCenter = false;
  const centerGxMin = Math.floor(gw * 0.35);
  const centerGxMax = Math.ceil(gw * 0.65);
  const centerGyMin = Math.floor(gh * 0.35);
  const centerGyMax = Math.ceil(gh * 0.65);

  for (let start = 0; start < gw * gh; start++) {
    if (isBg[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    const comp: number[] = [];
    let touchesCenter = false;

    while (head < tail) {
      const cur = queue[head++];
      comp.push(cur);
      const gx = cur % gw;
      const gy = (cur - gx) / gw;
      if (gx >= centerGxMin && gx <= centerGxMax && gy >= centerGyMin && gy <= centerGyMax) {
        touchesCenter = true;
      }
      if (gx > 0 && !isBg[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (gx + 1 < gw && !isBg[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (gy > 0 && !isBg[cur - gw] && !visited[cur - gw]) {
        visited[cur - gw] = 1;
        queue[tail++] = cur - gw;
      }
      if (gy + 1 < gh && !isBg[cur + gw] && !visited[cur + gw]) {
        visited[cur + gw] = 1;
        queue[tail++] = cur + gw;
      }
    }

    if (
      (touchesCenter && !bestTouchesCenter) ||
      (touchesCenter === bestTouchesCenter && comp.length > bestComp.length)
    ) {
      bestComp = comp;
      bestTouchesCenter = touchesCenter;
    }
  }

  const sampledTotal = Math.max(1, gw * gh);
  const brightRatio = bestComp.length / sampledTotal;
  if (!bestTouchesCenter || brightRatio < 0.25 || brightRatio > 0.92) return null;

  // Find extreme corners (min x+y = TL, max x-y = TR, max x+y = BR, min x-y = BL) ONLY on the paper sheet component
  let tl: [number, number] = [w, h];
  let tr: [number, number] = [0, h];
  let br: [number, number] = [0, 0];
  let bl: [number, number] = [w, 0];
  let minSum = Infinity;
  let maxDiff = -Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;

  for (let i = 0; i < bestComp.length; i++) {
    const idx = bestComp[i];
    const gx = idx % gw;
    const gy = (idx - gx) / gw;
    const x = Math.min(w - 1, gx * step);
    const y = Math.min(h - 1, gy * step);
    const s = x + y;
    const d = x - y;
    if (s < minSum) {
      minSum = s;
      tl = [x, y];
    }
    if (d > maxDiff) {
      maxDiff = d;
      tr = [x, y];
    }
    if (s > maxSum) {
      maxSum = s;
      br = [x, y];
    }
    if (d < minDiff) {
      minDiff = d;
      bl = [x, y];
    }
  }

  // Verify convexity of [tl, tr, br, bl] (all cross products same sign in y-down coords)
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  if (
    cross(tl, tr, br) <= 0 ||
    cross(tr, br, bl) <= 0 ||
    cross(br, bl, tl) <= 0 ||
    cross(bl, tl, tr) <= 0
  ) {
    return null;
  }

  // Validate quad area and check if corners actually indicate trapezoid/tilt
  const topW = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]);
  const botW = Math.hypot(br[0] - bl[0], br[1] - bl[1]);
  const leftH = Math.hypot(bl[0] - tl[0], bl[1] - tl[1]);
  const rightH = Math.hypot(br[0] - tr[0], br[1] - tr[1]);
  if (Math.min(topW, botW) < w * 0.35 || Math.min(leftH, rightH) < h * 0.35) return null;

  // Check if perspective distortion is meaningful (corner inset or side length difference)
  const wRatio = Math.abs(topW - botW) / Math.max(topW, botW);
  const hRatio = Math.abs(leftH - rightH) / Math.max(leftH, rightH);
  const inset =
    Math.abs(tl[0]) +
    Math.abs(tl[1]) +
    Math.abs(w - 1 - tr[0]) +
    Math.abs(tr[1]) +
    Math.abs(w - 1 - br[0]) +
    Math.abs(h - 1 - br[1]) +
    Math.abs(bl[0]) +
    Math.abs(h - 1 - bl[1]);

  if (wRatio < 0.03 && hRatio < 0.03 && inset < (w + h) * 0.12) {
    return null;
  }

  return [tl, tr, br, bl];
}

function warpPerspectiveRgb(
  srcRgb: Uint8Array,
  srcW: number,
  srcH: number,
  quad: [number, number][]
): { rgb: Uint8Array; w: number; h: number } | null {
  const [tl, tr, br, bl] = quad;
  const outW = Math.max(
    128,
    Math.min(1600, Math.round(Math.max(Math.hypot(tr[0] - tl[0], tr[1] - tl[1]), Math.hypot(br[0] - bl[0], br[1] - bl[1]))))
  );
  const outH = Math.max(
    128,
    Math.min(1600, Math.round(Math.max(Math.hypot(bl[0] - tl[0], bl[1] - tl[1]), Math.hypot(br[0] - tr[0], br[1] - tr[1]))))
  );

  const dstCorners: [number, number][] = [
    [0, 0],
    [outW - 1, 0],
    [outW - 1, outH - 1],
    [0, outH - 1],
  ];
  const H = solveHomography(dstCorners, quad);
  if (!H) return null;

  const out = new Uint8Array(outW * outH * 3);
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const dstIdx = (y * outW + x) * 3;
      const denom = H[6] * x + H[7] * y + H[8];
      if (Math.abs(denom) < 1e-8) {
        out[dstIdx] = 255;
        out[dstIdx + 1] = 255;
        out[dstIdx + 2] = 255;
        continue;
      }
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= srcW - 1 || y0 >= srcH - 1) {
        out[dstIdx] = 255;
        out[dstIdx + 1] = 255;
        out[dstIdx + 2] = 255;
        continue;
      }

      const fx = sx - x0;
      const fy = sy - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const i00 = (y0 * srcW + x0) * 3;
      const i10 = i00 + 3;
      const i01 = i00 + srcW * 3;
      const i11 = i01 + 3;

      for (let c = 0; c < 3; c++) {
        out[dstIdx + c] = Math.round(
          srcRgb[i00 + c] * w00 +
            srcRgb[i10 + c] * w10 +
            srcRgb[i01 + c] * w01 +
            srcRgb[i11 + c] * w11
        );
      }
    }
  }
  return { rgb: out, w: outW, h: outH };
}

/**
 * Local adaptive illumination normalization + Sauvola-inspired de-shadowing.
 * Preserves thin CAD labels while flattening uneven smartphone shadows.
 */
function normalizeIlluminationAndDeshadow(
  rgb: Uint8Array,
  gray: Uint8Array,
  w: number,
  h: number,
  sourceType: FloorplanSourceType
): { enhancedRgb: Uint8Array; normalizedGray: Uint8Array; applied: boolean } {
  const integral = buildIntegralImages(gray, w, h);
  const bgRadius = Math.max(16, Math.min(56, Math.round(Math.min(w, h) * 0.045)));
  const normalizedGray = new Uint8Array(w * h);

  if (sourceType === 'cad') {
    normalizedGray.set(gray);
    return { enhancedRgb: rgb, normalizedGray, applied: false };
  }

  const enhancedRgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const { mean, std } = boxStats(integral, x, y, bgRadius);
      // Estimate local paper background slightly above local mean so dark ink pulls down less
      const localBg = Math.max(70, Math.min(255, mean + std * 0.45));
      const scale = 250 / localBg;
      const gNorm = Math.max(0, Math.min(255, Math.round(gray[idx] * scale)));
      // Gentle S-curve contrast boost: snap near-white background (> 228) toward 255
      const cleanG =
        gNorm >= 228
          ? 255
          : gNorm <= 45
            ? Math.max(0, Math.round(gNorm * 0.85))
            : Math.round(((gNorm - 45) / (228 - 45)) * 225 + 20);
      normalizedGray[idx] = cleanG;

      const rgbIdx = idx * 3;
      for (let c = 0; c < 3; c++) {
        const vNorm = Math.max(0, Math.min(255, Math.round(rgb[rgbIdx + c] * scale)));
        enhancedRgb[rgbIdx + c] = vNorm >= 230 ? 255 : vNorm;
      }
    }
  }

  return { enhancedRgb, normalizedGray, applied: true };
}

/**
 * Computes Sauvola adaptive ink mask, solid black shear-wall ratio, and Manhattan grid axes.
 */
function extractStructuralClues(gray: Uint8Array, w: number, h: number) {
  const integral = buildIntegralImages(gray, w, h);
  const winRadius = Math.max(8, Math.min(24, Math.round(Math.min(w, h) * 0.02)));
  const ink = new Uint8Array(w * h);

  let darkCount = 0;
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const g = gray[idx];
      const { mean, std } = boxStats(integral, x, y, winRadius);
      // Sauvola local adaptive threshold (k = 0.22, R = 128) with absolute safety floor/ceiling
      const sauvolaT = mean * (1 + 0.22 * (std / 128 - 1));
      const threshold = Math.max(70, Math.min(210, sauvolaT));
      if (g < threshold && (mean - g > 14 || g < 110)) {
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

  const detectedVerticalAxesNorm = findPeaks(colHist, w, h * 0.13);
  const detectedHorizontalAxesNorm = findPeaks(rowHist, h, w * 0.13);

  const hasInk = darkCount > 0 && minX < maxX && minY < maxY;
  return {
    ink,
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
  };
}

function rgbToGray(rgb: Uint8Array, w: number, h: number): Uint8Array {
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = Math.round(0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2]);
  }
  return gray;
}

function stripDataUrlPrefix(raw: string): { base64: string; detectedMime?: string } {
  const trimmed = raw.trim();
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(trimmed);
  if (match) {
    return { base64: match[2].trim(), detectedMime: match[1].trim().toLowerCase() };
  }
  return { base64: trimmed };
}

/**
 * Zero-manual-intervention server-side floorplan preprocessor:
 * - EXIF auto-orient & resolution normalization
 * - Input source type classification (`cad | photo | sketch`)
 * - Document sheet quad detection + planar perspective warp (for skewed photos)
 * - Radon/Hough dominant axis deskew
 * - Local adaptive illumination normalization & Sauvola de-shadowing
 * - Structural clues & Manhattan grid axes extraction
 *
 * Uses `sharp` when available, with resilient pass-through fallback on decode errors.
 */
export async function preprocessFloorplanImage(input: {
  imageBase64: string;
  mimeType: string;
  fallbackDims?: { widthPx?: number; heightPx?: number };
}): Promise<PreprocessedFloorplanResult> {
  const { base64, detectedMime } = stripDataUrlPrefix(input.imageBase64);
  const effectiveMime = detectedMime || input.mimeType || 'image/jpeg';

  const fallback = (): PreprocessedFloorplanResult => {
    const w = Math.max(1, input.fallbackDims?.widthPx || 1024);
    const h = Math.max(1, input.fallbackDims?.heightPx || 768);
    return {
      rectifiedImageBase64: base64,
      mimeType: effectiveMime,
      widthPx: w,
      heightPx: h,
      aspectRatio: Number((w / h).toFixed(3)),
      sourceType: 'cad',
      autoRectified: false,
      skewAngleDeg: 0,
      perspectiveCorrected: false,
      deshadowApplied: false,
      solidBlackRatio: 0,
      lineEdgeRatio: 0,
      detectedVerticalAxesNorm: [],
      detectedHorizontalAxesNorm: [],
      boundingBoxNorm: { minX: 0, minY: 0, maxX: 1, maxY: 1 },
    };
  };

  if (!base64) return fallback();

  let sharpFn: (typeof import('sharp'))['default'] | null = null;
  try {
    const loaded = await import('sharp');
    sharpFn = loaded.default;
  } catch {
    return fallback();
  }
  if (typeof sharpFn !== 'function') {
    return fallback();
  }

  try {
    const buf = Buffer.from(base64, 'base64');
    // 1. Decode, apply EXIF orientation, flatten alpha onto white, cap working dimension to 1400px
    const decoded = await sharpFn(buf)
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    let w = decoded.info.width;
    let h = decoded.info.height;
    if (w < 32 || h < 32) {
      return fallback();
    }

    let rgb: Uint8Array = new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, w * h * 3);
    let gray: Uint8Array = rgbToGray(rgb, w, h);

    // 2. Detect & normalize dark-mode CAD screenshots before input classification
    const darkCadCheck = detectAndInvertDarkCad(rgb, gray, w, h);
    rgb = darkCadCheck.rgb;
    gray = darkCadCheck.gray;
    const darkCadInverted = darkCadCheck.inverted;

    // 3. Auto-detect input type
    const sourceType: FloorplanSourceType = darkCadInverted
      ? 'cad'
      : classifySourceType(rgb, gray, w, h);

    // 4. Auto perspective rectification for tilted photos on darker background
    let perspectiveCorrected = false;
    if (sourceType === 'photo') {
      const quad = detectDocumentQuad(gray, w, h);
      if (quad) {
        const warped = warpPerspectiveRgb(rgb, w, h, quad);
        if (warped) {
          rgb = warped.rgb;
          w = warped.w;
          h = warped.h;
          gray = rgbToGray(rgb, w, h);
          perspectiveCorrected = true;
        }
      }
    }

    // 5. Illumination normalization & adaptive de-shadowing
    const { enhancedRgb, normalizedGray, applied: deshadowApplied } = normalizeIlluminationAndDeshadow(
      rgb,
      gray,
      w,
      h,
      sourceType
    );
    rgb = enhancedRgb;
    gray = normalizedGray;

    // 6. Initial ink clues & dominant angle deskew
    // NOTE: In y-down image coords, (x cos θ - y sin θ, x sin θ + y cos θ) is CLOCKWISE by θ,
    // matching sharp.rotate(+θ) (also clockwise). So correctionAngleDeg is passed directly!
    let clues = extractStructuralClues(gray, w, h);
    const correctionAngleDeg = estimateSkewAngleDeg(clues.ink, w, h);

    let finalSharp = sharpFn(Buffer.from(rgb), { raw: { width: w, height: h, channels: 3 } });
    let autoRectified = darkCadInverted || perspectiveCorrected || deshadowApplied;

    if (Math.abs(correctionAngleDeg) >= 0.5) {
      const rotated = await finalSharp
        .rotate(correctionAngleDeg, { background: '#ffffff' })
        .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      w = rotated.info.width;
      h = rotated.info.height;
      rgb = new Uint8Array(rotated.data.buffer, rotated.data.byteOffset, w * h * 3);
      gray = rgbToGray(rgb, w, h);
      clues = extractStructuralClues(gray, w, h);
      finalSharp = sharpFn(Buffer.from(rgb), { raw: { width: w, height: h, channels: 3 } });
      autoRectified = true;
    }

    const skewAngleDeg = Number((-correctionAngleDeg).toFixed(2));

    // 6. Encode crisp rectified JPEG for VLM + frontend proportional overlay
    const outBuf = await finalSharp.jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();

    return {
      rectifiedImageBase64: outBuf.toString('base64'),
      mimeType: 'image/jpeg',
      widthPx: w,
      heightPx: h,
      aspectRatio: Number((w / Math.max(1, h)).toFixed(3)),
      sourceType,
      autoRectified,
      skewAngleDeg,
      perspectiveCorrected,
      deshadowApplied,
      solidBlackRatio: clues.solidBlackRatio,
      lineEdgeRatio: clues.lineEdgeRatio,
      detectedVerticalAxesNorm: clues.detectedVerticalAxesNorm,
      detectedHorizontalAxesNorm: clues.detectedHorizontalAxesNorm,
      boundingBoxNorm: clues.boundingBoxNorm,
    };
  } catch {
    return fallback();
  }
}
