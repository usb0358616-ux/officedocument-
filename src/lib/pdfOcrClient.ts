import type {OcrWord} from '../types.ts';

export interface LocalTessAssets {
  core_ready: boolean;
  langs: string[];
}

export interface DualPassOcrResult {
  arabicText: string;
  englishText: string;
  mrzText: string;
  mergedText: string;
  words: OcrWord[];
}

function cleanArabicLines(raw: string): string {
  return (raw || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/[\u200E\u200F\u202A-\u202E]/g, '').replace(/\s+/g, ' ').trim())
    .filter((line) => {
      if (!line) return false;
      const arChars = (line.match(/[\u0600-\u06FF]/g) || []).length;
      const digits = (line.match(/[0-9\u0660-\u0669]/g) || []).length;
      if (arChars >= 2) return true;
      if (arChars >= 1 && digits >= 1) return true;
      return false;
    })
    .join('\n');
}

function cleanEnglishLines(raw: string): string {
  return (raw || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => {
      if (!line) return false;
      const latinChars = (line.match(/[A-Za-z]/g) || []).length;
      const digits = (line.match(/[0-9]/g) || []).length;
      const chevrons = (line.match(/</g) || []).length;
      if (chevrons >= 4) return true; // MRZ line
      if (latinChars >= 3) return true;
      if (digits >= 4 && latinChars >= 0 && line.replace(/[^0-9A-Za-z/\-:.]/g, '').length >= 4) return true;
      return false;
    })
    .join('\n');
}

function extractPotentialMrz(text: string): string {
  const lines = (text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, '').toUpperCase())
    .filter((l) => l.length >= 25 && (l.includes('<<') || /^P<[A-Z]{3}/.test(l) || (l.match(/</g) || []).length >= 5));
  return lines.slice(0, 2).join('\n');
}

function mergeDualText(arabicText: string, englishText: string, mrzText: string): string {
  const parts: string[] = [];
  if (arabicText.trim()) {
    parts.push('--- النص العربي ---');
    parts.push(arabicText.trim());
  }
  if (englishText.trim()) {
    parts.push('--- النص الإنجليزي والأرقام ---');
    parts.push(englishText.trim());
  }
  if (mrzText.trim() && !englishText.includes(mrzText.split('\n')[0])) {
    parts.push('--- منطقة الجواز MRZ ---');
    parts.push(mrzText.trim());
  }
  return parts.join('\n').trim();
}

function buildWorkerOptions(
  lang: 'ara' | 'eng',
  localAssets: LocalTessAssets,
  onStatus?: (msg: string, ratio: number) => void
): Record<string, unknown> {
  const opts: Record<string, unknown> = {
    logger: (m: {status?: string; progress?: number}) => {
      if (!onStatus) return;
      const p = typeof m.progress === 'number' ? Math.max(0, Math.min(1, m.progress)) : 0;
      if (m.status === 'loading tesseract core' || m.status === 'initializing tesseract') {
        onStatus(`تجهيز نواة القراءة (${lang === 'ara' ? 'عربي' : 'إنجليزي'})...`, p);
      } else if (m.status === 'loading language traineddata') {
        onStatus(`تحميل حزمة اللغة (${lang === 'ara' ? 'العربية' : 'الإنجليزية'})...`, p);
      } else if (m.status === 'recognizing text') {
        onStatus(`قراءة النص (${lang === 'ara' ? 'عربي' : 'إنجليزي'}) ${Math.round(p * 100)}%`, p);
      }
    },
  };
  if (localAssets.core_ready) {
    opts.workerPath = `${window.location.origin}/tesseract/worker.min.js`;
    opts.corePath = `${window.location.origin}/tesseract/tesseract-core-simd-lstm.wasm.js`;
  }
  if (localAssets.langs.includes(lang)) {
    opts.langPath = `${window.location.origin}/tessdata`;
  }
  return opts;
}

/**
 * Crops the bottom strip of a document image (where passport MRZ TD3 lines usually reside)
 * so we can run a dedicated ASCII MRZ whitelist pass.
 */
async function cropBottomStripForMrz(dataUrl: string, fraction = 0.28): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const h = Math.max(80, Math.round(img.naturalHeight * fraction));
      const y = Math.max(0, img.naturalHeight - h);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, y, img.naturalWidth, h, 0, 0, canvas.width, h);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/**
 * Runs sequential dual-pass OCR on a single image:
 *  1) Arabic ONLY ('ara') -> cleans out non-Arabic noise
 *  2) English ONLY ('eng') -> cleans out garbled Arabic noise, preserves Latin/digits/dates
 *  3) Optional targeted MRZ whitelist pass ('eng' on bottom strip) when MRZ isn't cleanly detected yet
 * Never runs mixed 'ara+eng' in a single pass.
 */
export async function runDualPassOcrOnImage(
  dataUrl: string,
  localAssets: LocalTessAssets,
  onProgress?: (detail: string, percent: number) => void
): Promise<DualPassOcrResult> {
  const Tesseract = await import('tesseract.js');

  // Pass 1: Arabic ONLY
  onProgress?.('المرحلة 1/3: قراءة النص العربي فقط...', 5);
  let araRaw = '';
  let araWords: OcrWord[] = [];
  const araWorker = await Tesseract.createWorker(
    'ara',
    1,
    buildWorkerOptions('ara', localAssets, (msg, r) => onProgress?.(msg, 5 + Math.round(r * 40)))
  );
  try {
    const araRes = await araWorker.recognize(dataUrl);
    araRaw = araRes.data.text || '';
    const rw =
      (
        araRes.data as unknown as {
          words?: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; confidence: number}>;
        }
      ).words || [];
    araWords = rw.map((w) => ({text: w.text, bbox: w.bbox, conf: w.confidence || 0}));
  } finally {
    await araWorker.terminate();
  }

  // Pass 2: English & Digits ONLY
  onProgress?.('المرحلة 2/3: قراءة النص الإنجليزي والأرقام والتواريخ فقط...', 48);
  let engRaw = '';
  let engWords: OcrWord[] = [];
  let mrzText = '';
  const engWorker = await Tesseract.createWorker(
    'eng',
    1,
    buildWorkerOptions('eng', localAssets, (msg, r) => onProgress?.(msg, 48 + Math.round(r * 38)))
  );
  try {
    const engRes = await engWorker.recognize(dataUrl);
    engRaw = engRes.data.text || '';
    const rw =
      (
        engRes.data as unknown as {
          words?: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; confidence: number}>;
        }
      ).words || [];
    engWords = rw.map((w) => ({text: w.text, bbox: w.bbox, conf: w.confidence || 0}));

    mrzText = extractPotentialMrz(engRaw);

    // Pass 3: Dedicated MRZ whitelist pass on bottom strip when likely passport or no clean MRZ found
    if (!mrzText) {
      onProgress?.('المرحلة 3/3: فحص شريط MRZ السفلي...', 88);
      const bottomStrip = await cropBottomStripForMrz(dataUrl, 0.28);
      if (bottomStrip) {
        await engWorker.setParameters({
          tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<',
        });
        const mrzRes = await engWorker.recognize(bottomStrip);
        mrzText = extractPotentialMrz(mrzRes.data.text || '');
      }
    }
  } finally {
    await engWorker.terminate();
  }

  const arabicText = cleanArabicLines(araRaw);
  const englishText = cleanEnglishLines(engRaw);
  const mergedText = mergeDualText(arabicText, englishText, mrzText);

  onProgress?.('اكتملت القراءة المزدوجة المتسلسلة', 100);
  return {
    arabicText,
    englishText,
    mrzText,
    mergedText,
    words: [...araWords, ...engWords],
  };
}

/**
 * Browser fallback: renders PDF pages to PNG dataUrls using pdfjs-dist canvas rendering
 * when the server lacks pdftoppm / Ghostscript.
 */
export async function renderPdfPagesInBrowser(
  pdfUrl: string,
  maxPages = 10,
  scale = 1.8
): Promise<Array<{page: number; dataUrl: string}>> {
  const pdfjsLib = await import('pdfjs-dist');
  // Disable external CDN worker fetch in offline mode if no workerSrc configured
  try {
    if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
      const workerMod = await import('pdfjs-dist/build/pdf.worker.mjs?url');
      if (workerMod && typeof workerMod.default === 'string') {
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
      }
    }
  } catch {
    // Fallback to fake worker if bundler does not expose ?url worker
  }

  const resp = await fetch(pdfUrl);
  if (!resp.ok) throw new Error('تعذر تحميل ملف PDF لتقسيم صفحاته');
  const buf = await resp.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({data: new Uint8Array(buf)});
  const doc = await loadingTask.promise;
  const total = Math.min(doc.numPages, maxPages);
  const out: Array<{page: number; dataUrl: string}> = [];

  for (let p = 1; p <= total; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({scale});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({canvasContext: ctx, viewport, canvas} as unknown as Parameters<typeof page.render>[0]).promise;
    out.push({page: p, dataUrl: canvas.toDataURL('image/png')});
  }

  await loadingTask.destroy();
  return out;
}
