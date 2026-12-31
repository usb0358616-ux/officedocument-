// Local client-side image preprocessing pipeline (working copy only — raw image is never modified!)

export interface PreprocessOptions {
  rotationDeg: number; // 0, 90, 180, 270
  autoCrop: boolean;
  upscale: boolean;
  enhanceContrast: boolean;
  binarize: boolean;
  deskew: boolean;
  zoom: number; // 1 = 100%
}

export interface PreprocessResult {
  dataUrl: string;
  width: number;
  height: number;
  detectedSkewDeg: number;
  qualityScore: number; // 0-100
  qualityWarnings: string[];
  cropped: boolean;
}

export const DEFAULT_PREPROCESS: PreprocessOptions = {
  rotationDeg: 0,
  autoCrop: true,
  upscale: true,
  enhanceContrast: true,
  binarize: false,
  deskew: true,
  zoom: 1,
};

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذر تحميل الصورة للمعالجة'));
    img.src = src;
  });
}

function estimateSharpnessAndContrast(imageData: ImageData): {contrast: number; sharpness: number; meanLuma: number} {
  const {data, width, height} = imageData;
  const step = Math.max(1, Math.floor((width * height) / 40000));
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  let edgeSum = 0;
  let edgeCount = 0;

  for (let i = 0; i < data.length; i += 4 * step) {
    const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += l;
    sumSq += l * l;
    count++;
  }
  const mean = count ? sum / count : 128;
  const variance = count ? Math.max(0, sumSq / count - mean * mean) : 0;
  const contrast = Math.sqrt(variance);

  // Simple horizontal gradient for sharpness estimate
  const stride = Math.max(1, Math.floor(height / 120));
  for (let y = 1; y < height - 1; y += stride) {
    for (let x = 1; x < width - 1; x += 2) {
      const idx = (y * width + x) * 4;
      const idxR = (y * width + (x + 1)) * 4;
      const l1 = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      const l2 = 0.299 * data[idxR] + 0.587 * data[idxR + 1] + 0.114 * data[idxR + 2];
      edgeSum += Math.abs(l1 - l2);
      edgeCount++;
    }
  }
  const sharpness = edgeCount ? edgeSum / edgeCount : 0;
  return {contrast, sharpness, meanLuma: mean};
}

function findAutoCropBounds(canvas: HTMLCanvasElement): {x: number; y: number; w: number; h: number; cropped: boolean} {
  const ctx = canvas.getContext('2d')!;
  const {width, height} = canvas;
  const imgData = ctx.getImageData(0, 0, width, height).data;

  // Estimate border background luma from the 4 edges
  const samples: number[] = [];
  const stepX = Math.max(1, Math.floor(width / 40));
  const stepY = Math.max(1, Math.floor(height / 40));
  for (let x = 0; x < width; x += stepX) {
    const topIdx = x * 4;
    const botIdx = ((height - 1) * width + x) * 4;
    samples.push(0.299 * imgData[topIdx] + 0.587 * imgData[topIdx + 1] + 0.114 * imgData[topIdx + 2]);
    samples.push(0.299 * imgData[botIdx] + 0.587 * imgData[botIdx + 1] + 0.114 * imgData[botIdx + 2]);
  }
  for (let y = 0; y < height; y += stepY) {
    const lIdx = y * width * 4;
    const rIdx = (y * width + (width - 1)) * 4;
    samples.push(0.299 * imgData[lIdx] + 0.587 * imgData[lIdx + 1] + 0.114 * imgData[lIdx + 2]);
    samples.push(0.299 * imgData[rIdx] + 0.587 * imgData[rIdx + 1] + 0.114 * imgData[rIdx + 2]);
  }
  samples.sort((a, b) => a - b);
  const bgLuma = samples[Math.floor(samples.length / 2)] ?? 255;
  const diffThreshold = 28;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  const scanStep = 4;

  for (let y = 0; y < height; y += scanStep) {
    for (let x = 0; x < width; x += scanStep) {
      const idx = (y * width + x) * 4;
      const l = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
      if (Math.abs(l - bgLuma) > diffThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) return {x: 0, y: 0, w: width, h: height, cropped: false};
  const pad = Math.round(Math.min(width, height) * 0.025);
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  const w = Math.min(width - x, maxX - minX + pad * 2);
  const h = Math.min(height - y, maxY - minY + pad * 2);
  // Only crop if removing meaningful margin (>8% area) and keeping at least 35% of image
  const areaRatio = (w * h) / (width * height);
  if (areaRatio < 0.92 && areaRatio > 0.3) {
    return {x, y, w, h, cropped: true};
  }
  return {x: 0, y: 0, w: width, h: height, cropped: false};
}

function estimateSkewAngle(canvas: HTMLCanvasElement): number {
  // Lightweight projection-profile skew estimator between -6 and +6 degrees
  const scale = Math.min(1, 320 / Math.max(canvas.width, canvas.height));
  const sw = Math.max(60, Math.round(canvas.width * scale));
  const sh = Math.max(60, Math.round(canvas.height * scale));
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d')!;
  tctx.drawImage(canvas, 0, 0, sw, sh);
  const data = tctx.getImageData(0, 0, sw, sh).data;

  // Build binary dark pixel map
  const dark = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    const l = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    dark[i] = l < 130 ? 1 : 0;
  }

  let bestAngle = 0;
  let bestScore = -1;
  for (let deg = -5; deg <= 5; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const tan = Math.tan(rad);
    const rowCounts = new Float32Array(sh);
    for (let y = 0; y < sh; y += 2) {
      for (let x = 0; x < sw; x += 2) {
        if (!dark[y * sw + x]) continue;
        const ny = Math.round(y - (x - sw / 2) * tan);
        if (ny >= 0 && ny < sh) rowCounts[ny]++;
      }
    }
    let score = 0;
    for (let y = 0; y < sh; y++) score += rowCounts[y] * rowCounts[y];
    if (score > bestScore) {
      bestScore = score;
      bestAngle = deg;
    }
  }
  return Math.abs(bestAngle) >= 0.5 ? bestAngle : 0;
}

function otsuThreshold(gray: Uint8Array): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let varMax = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > varMax) {
      varMax = between;
      threshold = t;
    }
  }
  return threshold;
}

export async function preprocessImageForOcr(src: string, opts: PreprocessOptions): Promise<PreprocessResult> {
  const img = await loadImage(src);
  const rot = ((opts.rotationDeg % 360) + 360) % 360;
  const swapDims = rot === 90 || rot === 270;

  let baseW = swapDims ? img.naturalHeight : img.naturalWidth;
  let baseH = swapDims ? img.naturalWidth : img.naturalHeight;

  // Step 1: Rotate to working canvas
  const step1 = document.createElement('canvas');
  step1.width = baseW;
  step1.height = baseH;
  const ctx1 = step1.getContext('2d')!;
  ctx1.fillStyle = '#FFFFFF';
  ctx1.fillRect(0, 0, baseW, baseH);
  ctx1.save();
  ctx1.translate(baseW / 2, baseH / 2);
  ctx1.rotate((rot * Math.PI) / 180);
  ctx1.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
  ctx1.restore();

  // Step 2: Auto-crop extra borders/background
  let cropped = false;
  let workCanvas = step1;
  if (opts.autoCrop) {
    const b = findAutoCropBounds(step1);
    if (b.cropped) {
      const c2 = document.createElement('canvas');
      c2.width = b.w;
      c2.height = b.h;
      c2.getContext('2d')!.drawImage(step1, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      workCanvas = c2;
      cropped = true;
    }
  }

  // Step 3: Estimate & correct skew
  let detectedSkewDeg = 0;
  if (opts.deskew) {
    detectedSkewDeg = estimateSkewAngle(workCanvas);
    if (Math.abs(detectedSkewDeg) >= 1) {
      const c3 = document.createElement('canvas');
      c3.width = workCanvas.width;
      c3.height = workCanvas.height;
      const ctx3 = c3.getContext('2d')!;
      ctx3.fillStyle = '#FFFFFF';
      ctx3.fillRect(0, 0, c3.width, c3.height);
      ctx3.save();
      ctx3.translate(c3.width / 2, c3.height / 2);
      ctx3.rotate((-detectedSkewDeg * Math.PI) / 180);
      ctx3.drawImage(workCanvas, -workCanvas.width / 2, -workCanvas.height / 2);
      ctx3.restore();
      workCanvas = c3;
    }
  }

  // Step 4: Smart upscale when image text is small
  let scaleFactor = 1;
  if (opts.upscale && Math.max(workCanvas.width, workCanvas.height) < 1300) {
    scaleFactor = Math.min(2.2, 1600 / Math.max(workCanvas.width, workCanvas.height));
  }
  const finalW = Math.round(workCanvas.width * scaleFactor);
  const finalH = Math.round(workCanvas.height * scaleFactor);
  const out = document.createElement('canvas');
  out.width = finalW;
  out.height = finalH;
  const octx = out.getContext('2d')!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(workCanvas, 0, 0, finalW, finalH);

  // Step 5: Contrast enhancement / Otsu binarization
  const imageData = octx.getImageData(0, 0, finalW, finalH);
  const metrics = estimateSharpnessAndContrast(imageData);

  if (opts.enhanceContrast || opts.binarize) {
    const px = imageData.data;
    const gray = new Uint8Array(finalW * finalH);
    let minL = 255;
    let maxL = 0;
    for (let i = 0; i < gray.length; i++) {
      const l = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
      gray[i] = l;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
    const range = Math.max(1, maxL - minL);
    if (opts.enhanceContrast) {
      for (let i = 0; i < gray.length; i++) {
        gray[i] = Math.min(255, Math.max(0, Math.round(((gray[i] - minL) / range) * 255)));
      }
    }
    if (opts.binarize) {
      const th = otsuThreshold(gray);
      for (let i = 0; i < gray.length; i++) {
        const v = gray[i] < th ? 0 : 255;
        px[i * 4] = v;
        px[i * 4 + 1] = v;
        px[i * 4 + 2] = v;
      }
    } else {
      for (let i = 0; i < gray.length; i++) {
        const v = gray[i];
        px[i * 4] = v;
        px[i * 4 + 1] = v;
        px[i * 4 + 2] = v;
      }
    }
    octx.putImageData(imageData, 0, 0);
  }

  // Quality warnings
  const warnings: string[] = [];
  if (Math.max(img.naturalWidth, img.naturalHeight) < 600) {
    warnings.push('دقة الصورة منخفضة جداً — قد يظهر خطأ في القراءة، يُفضّل إعادة التصوير بدقة أعلى.');
  }
  if (metrics.contrast < 22) {
    warnings.push('تباين الصورة ضعيف جداً أو الإضاءة غير متوازنة.');
  }
  if (metrics.sharpness < 4.5) {
    warnings.push('الصورة تبدو غير واضحة أو مهتزة (تشوش حركي).');
  }
  if (metrics.meanLuma < 55) {
    warnings.push('الصورة مظلمة جداً — حسّن الإضاءة وأعد التصوير.');
  } else if (metrics.meanLuma > 240) {
    warnings.push('الصورة شديدة السطوع أو باهتة.');
  }

  const qualityScore = Math.max(
    10,
    Math.min(
      100,
      Math.round(
        (Math.min(1, metrics.contrast / 55) * 40) +
        (Math.min(1, metrics.sharpness / 14) * 35) +
        (Math.min(1, Math.max(img.naturalWidth, img.naturalHeight) / 1100) * 25)
      )
    )
  );

  return {
    dataUrl: out.toDataURL('image/png'),
    width: finalW,
    height: finalH,
    detectedSkewDeg,
    qualityScore,
    qualityWarnings: warnings,
    cropped,
  };
}
