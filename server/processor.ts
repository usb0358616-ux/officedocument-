import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import {
  getDb,
  newId,
  nowIso,
  RAW_VAULT_DIR,
  WORKING_DIR,
  DEVICE_NAME,
  parseJsonSafe,
  appendUniqueId,
  getSystemSetting,
  writeAuditLog,
} from './db.ts';
import {
  normalizeArabic,
  normalizeEnglish,
  normalizePassport,
  normalizeReference,
  passportsAreLookalike,
  englishNameSearchKey,
  similarityRatio,
  loadNameDictionary,
  suggestArabicOcrAndDictionaryCorrections,
  suggestPassportOcrCorrection,
  suggestEntityUnification,
  parseAndValidateDate,
  parseMrzFromText,
  extractStructuredHighlights,
  cleanArabicOcrLines,
  cleanEnglishOcrLines,
  mergeDualLanguageText,
  type SuggestedCorrection,
  type MrzParseResult,
  type ExtractedEntities,
} from './textEngine.ts';

const execFileAsync = promisify(execFile);

export type ReviewColor = 'new' | 'existing' | 'decision' | 'error';

export interface ReviewRow {
  id: string;
  color: ReviewColor;
  included: boolean;
  action: 'create_person_and_event' | 'add_event_to_existing' | 'link_candidate' | 'skip';
  reason: string;
  confidence: number;
  matched_person_id?: string | null;
  matched_person_name?: string | null;
  matched_entity_id?: string | null;
  entity_suggestion?: {entityId: string; canonicalName: string; confidence: number; reason: string} | null;
  passport_mismatch_alert?: string | null;
  date_warnings: string[];
  errors: string[];
  corrections: SuggestedCorrection[];
  data: {
    full_name_ar: string;
    full_name_ar_original: string;
    full_name_en: string;
    passport_number: string;
    passport_number_original: string;
    nationality: string;
    date_of_birth: string;
    gender: string;
    passport_expiry: string;
    place_of_birth?: string;
    occupation?: string;
    phone?: string;
    entity_name: string;
    event_type: string;
    event_date: string;
    reference_number: string;
    trip_name: string;
    status: string;
    description: string;
  };
}

export interface SuggestedCategory {
  category: string;
  confidence: number;
  matched_keywords: string[];
  alternatives: Array<{category: string; confidence: number; matched_keywords: string[]}>;
}

export interface PdfPageOcrSummary {
  page: number;
  form_type?: string;
  arabic_text: string;
  english_text: string;
  mrz_found?: boolean;
}

export interface ReviewDraft {
  source_kind: 'excel' | 'csv' | 'docx' | 'pdf_text' | 'image_ocr' | 'pdf_scanned' | 'text';
  ocr_engine?: 'tesseract_cli' | 'browser_tesseract' | 'none';
  ocr_mode?: 'dual_sequential' | 'single' | 'none';
  form_type?: string;
  arabic_text?: string;
  english_text?: string;
  pages_info?: PdfPageOcrSummary[];
  pdf_pages_count?: number;
  needs_client_ocr?: boolean;
  suggested_category?: SuggestedCategory;
  summary: {
    new_persons: number;
    events: number;
    existing_links: number;
    suggested_links: number;
    corrections: number;
    errors: number;
    total_rows: number;
  };
  rows: ReviewRow[];
  mrz?: MrzParseResult | null;
  highlights?: ExtractedEntities | null;
  cross_file_notes: string[];
  auto_commit_mode?: 'full' | 'partial' | 'none';
  auto_committed_count?: number;
  remaining_for_review?: number;
}

export const DOCUMENT_CATEGORIES = [
  'طلبات الزواج',
  'اكتساب الجنسية',
  'التأشيرات',
  'تأشيرات اليمنيين',
  'الإقامات',
  'الجوازات والوثائق',
  'التصاريح والمذكرات والخطابات',
  'المخالفات والترحيل والبلاغات',
  'حركة المنافذ والرحلات',
  'مكاتب النقل',
  'مكاتبات ومذكرات عامة',
] as const;

const CATEGORY_RULES: Array<{category: string; arKeywords: string[]; enKeywords: string[]}> = [
  {
    category: 'طلبات الزواج',
    arKeywords: ['زواج', 'موافقة زواج', 'طلب زواج', 'عقد زواج', 'زوجة', 'زوج', 'زيجة', 'مأذون', 'خطوبة', 'نكاح', 'حالة اجتماعية', 'قران', 'مصاهرة'],
    enKeywords: ['marriage', 'spouse', 'wedding', 'wife', 'husband', 'marital'],
  },
  {
    category: 'اكتساب الجنسية',
    arKeywords: ['اكتساب الجنسية', 'طلب جنسية', 'تجنس', 'منح الجنسية', 'تجنيس', 'الجنسية اليمنية', 'إعادة الجنسية', 'اعادة الجنسية', 'استرداد الجنسية', 'شهادة جنسية'],
    enKeywords: ['naturalization', 'citizenship', 'nationality acquisition', 'grant nationality'],
  },
  {
    category: 'تأشيرات اليمنيين',
    arKeywords: [
      'تأشيرات اليمنيين',
      'تاشيرات اليمنيين',
      'تأشيرة يمني',
      'تاشيرة يمني',
      'يمنيين',
      'جنسية يمنية',
      'اليمنيين',
      'موافقة يمني',
      'دخول يمني',
      'زيارة يمني',
      'تأشيرة ليمني',
      'تأشيرة يمنية',
    ],
    enKeywords: ['yemeni visa', 'yemen visa', 'yemeni entry', 'yemeni citizens'],
  },
  {
    category: 'التأشيرات',
    arKeywords: ['تأشيرة', 'تاشيرة', 'تأشيرات', 'تاشيرات', 'مؤشر', 'موشر', 'فيزا', 'سمة دخول', 'تمديد تأشيرة', 'تأشيرة دخول', 'تأشيرة خروج', 'عبور', 'ترانزيت', 'سياحية', 'زيارة', 'تأشيرة عمل'],
    enKeywords: ['visa', 'entry permit', 'exit permit', 'transit', 'tourist visa', 'visit visa'],
  },
  {
    category: 'الإقامات',
    arKeywords: ['إقامة', 'اقامة', 'إقامات', 'اقامات', 'تجديد إقامة', 'تجديد اقامه', 'تجديد اقامات', 'موافقة امنيه للاقامة', 'نقل كفالة', 'كفيل', 'مقيم', 'تصريح إقامة', 'هوية مقيم', 'كرت إقامة', 'إقامة عمل', 'إقامة دراسية', 'مقيمين'],
    enKeywords: ['residency', 'residence', 'resident', 'iqama', 'sponsor', 'stay permit', 'work permit'],
  },
  {
    category: 'مكاتب النقل',
    arKeywords: ['مكتب نقل', 'مكاتب النقل', 'شركة نقل', 'نقل بري', 'نقل جماعي', 'حافلة', 'باص', 'باصات', 'سائق', 'رحلة برية', 'تذكرة باص', 'موقف باصات', 'ركاب باص', 'شركة سفريات', 'مكتب سفريات', 'سفريات', 'للسفريات', 'مباينة', 'نقل ركاب'],
    enKeywords: ['transport office', 'bus', 'coach', 'land transport', 'bus company', 'carrier', 'driver', 'travel agency'],
  },
  {
    category: 'المخالفات والترحيل والبلاغات',
    arKeywords: ['مخالفة', 'مخالفين', 'ترحيل', 'مرحل', 'إبعاد', 'ابعاد', 'بلاغ', 'منع سفر', 'قائمة منع', 'تعميم', 'ضبط', 'محضر', 'تحري', 'توقيف', 'متهم', 'غرامة', 'تسلل', 'مطلوب', 'محتجز', 'محتجزة', 'تزوير', 'مزور'],
    enKeywords: ['violation', 'deport', 'deportation', 'ban', 'watchlist', 'arrest', 'fine', 'alert', 'report', 'blacklist', 'forgery'],
  },
  {
    category: 'حركة المنافذ والرحلات',
    arKeywords: ['رحلة', 'مطار', 'منفذ', 'وصول', 'مغادرة', 'دخول', 'خروج', 'كشف ركاب', 'كشف المسافرين', 'مسافرين', 'ركاب', 'طيران', 'ميناء', 'باخرة', 'عبور منفذ'],
    enKeywords: ['flight', 'airport', 'port', 'arrival', 'departure', 'manifest', 'passenger', 'boarding', 'travel'],
  },
  {
    category: 'الجوازات والوثائق',
    arKeywords: ['جواز سفر', 'جوازات', 'جواز', 'تجديد جواز', 'إصدار جواز', 'اصدار جواز', 'بدل فاقد', 'بدل تالف', 'وثيقة سفر', 'تذكرة مرور', 'صلاحية الجواز', 'صفحة البيانات', 'بطاقه عسكريه', 'بطاقة عسكرية', 'بطاقة هوية'],
    enKeywords: ['passport', 'travel document', 'mrz', 'reissue', 'lost passport', 'renewal', 'id card'],
  },
  {
    category: 'التصاريح والمذكرات والخطابات',
    arKeywords: ['تصريح', 'تصاريح', 'مذكرة صادر', 'مذكرة وارد', 'مذكرة', 'مذكرات', 'خطاب', 'موافقة أمنية', 'موافقة امنية', 'إفادة', 'افادة', 'تسليم المذكرة', 'تم تسليم', 'تم اتسليم', 'صادر', 'استمارة'],
    enKeywords: ['permit', 'clearance', 'official letter', 'memo', 'outgoing', 'incoming letter', 'form'],
  },
  {
    category: 'مكاتبات ومذكرات عامة',
    arKeywords: ['مذكرة', 'خطاب', 'كتاب', 'إحالة', 'احالة', 'توجيه', 'طلب', 'كشف', 'بيان', 'تعليمات', 'موضوع'],
    enKeywords: ['memo', 'letter', 'correspondence', 'notice', 'subject'],
  },
];

export function detectDocumentFormType(filename: string, rawText: string, mrz: MrzParseResult | null): string {
  const hay = normalizeArabic(`${filename || ''} ${rawText || ''}`);
  const hayLow = `${filename || ''} ${rawText || ''}`.toLowerCase();
  if (mrz?.found) return 'صفحة جواز سفر (MRZ)';
  if (hay.includes('اكتساب الجنسيه') || hay.includes('طلب جنسيه') || hay.includes('تجنس') || hayLow.includes('naturalization')) return 'استمارة طلب اكتساب الجنسية';
  if (hay.includes('طلب زواج') || hay.includes('موافقه زواج') || hay.includes('عقد زواج')) return 'استمارة طلب زواج';
  if (hay.includes('تجديد اقام')) return 'استمارة طلب تجديد إقامة';
  if (hay.includes('اقام') && (hay.includes('استماره') || hay.includes('طلب') || hay.includes('موافقه امنيه'))) return 'استمارة طلب إقامة وموافقة أمنية';
  if (hay.includes('طلب تاشير') || (hay.includes('استماره') && hay.includes('تاشير'))) return 'استمارة طلب تأشيرة';
  if (hay.includes('محضر ضبط') || hay.includes('ضبط جواز')) return 'محضر ضبط رسمي';
  if (hay.includes('بطاقه عسكريه') || hay.includes('البطاقه العسكريه')) return 'بطاقة عسكرية / هوية';
  if (hay.includes('تصريح')) return 'طلب تصريح';
  if (hay.includes('تزوير')) return 'مذكرة تزوير / بلاغ';
  if (hay.includes('مذكره صادر') || hay.includes('مذكره') || hay.includes('خطاب') || hay.includes('تم تسليم')) return 'مذكرة / خطاب رسمي';
  if (hay.includes('جواز') || hayLow.includes('passport')) return 'وثيقة جواز سفر';
  return 'مستند عام';
}

export function suggestDocumentCategory(
  rawText: string,
  rows: ReviewRow[],
  mrz: MrzParseResult | null,
  filename = ''
): SuggestedCategory {
  const rowText = rows
    .map((r) => [r.data.event_type, r.data.description, r.data.trip_name, r.data.entity_name, r.data.status].filter(Boolean).join(' '))
    .join(' ');
  const filenameNorm = normalizeArabic(filename);
  const filenameLow = filename.toLowerCase();
  const rowNorm = normalizeArabic(rowText);
  const rowLow = rowText.toLowerCase();
  const bodyNorm = normalizeArabic(rawText || '');
  const bodyLow = (rawText || '').toLowerCase();

  const scored: Array<{category: string; score: number; matched_keywords: string[]}> = [];

  for (const rule of CATEGORY_RULES) {
    let score = 0;
    const matched = new Set<string>();

    for (const kw of rule.arKeywords) {
      const nkw = normalizeArabic(kw);
      if (!nkw) continue;
      if (filenameNorm.includes(nkw)) {
        score += 3;
        matched.add(kw);
      }
      if (rowNorm.includes(nkw)) {
        score += 2;
        matched.add(kw);
      }
      if (bodyNorm.includes(nkw)) {
        score += 1;
        matched.add(kw);
      }
    }
    for (const kw of rule.enKeywords) {
      const lkw = kw.toLowerCase();
      if (filenameLow.includes(lkw)) {
        score += 3;
        matched.add(kw);
      }
      if (rowLow.includes(lkw)) {
        score += 2;
        matched.add(kw);
      }
      if (bodyLow.includes(lkw)) {
        score += 1;
        matched.add(kw);
      }
    }

    if (rule.category === 'الجوازات والوثائق' && mrz) {
      score += 3;
      matched.add('MRZ');
    }

    // Keep general memos lower priority than domain-specific categories when both match
    if (rule.category === 'مكاتبات ومذكرات عامة' && score > 0) {
      score = Math.min(score, 2);
    }

    if (score > 0) {
      scored.push({category: rule.category, score, matched_keywords: Array.from(matched).slice(0, 6)});
    }
  }

  // If records are Yemeni nationality and visa-related, prioritize 'تأشيرات اليمنيين' over general 'التأشيرات'
  const hasYemeniNationality = rows.some((r) => {
    const n = normalizeArabic(r.data.nationality || '');
    const nl = (r.data.nationality || '').toLowerCase();
    return n.includes('يمن') || nl.includes('yem');
  });
  const visaEntry = scored.find((s) => s.category === 'التأشيرات');
  if (hasYemeniNationality && visaEntry) {
    const yemEntry = scored.find((s) => s.category === 'تأشيرات اليمنيين');
    if (yemEntry) {
      yemEntry.score = Math.max(yemEntry.score + 3, visaEntry.score + 2);
      if (!yemEntry.matched_keywords.includes('جنسية يمنية')) {
        yemEntry.matched_keywords = [...yemEntry.matched_keywords, 'جنسية يمنية'].slice(0, 6);
      }
    } else {
      scored.push({
        category: 'تأشيرات اليمنيين',
        score: visaEntry.score + 2,
        matched_keywords: Array.from(new Set([...visaEntry.matched_keywords, 'جنسية يمنية'])).slice(0, 6),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length === 0) {
    return {
      category: 'مكاتبات ومذكرات عامة',
      confidence: 35,
      matched_keywords: [],
      alternatives: [],
    };
  }

  const best = scored[0];
  const confidence = Math.min(98, Math.max(48, 40 + best.score * 12));
  return {
    category: best.category,
    confidence,
    matched_keywords: best.matched_keywords,
    alternatives: scored.slice(1, 4).map((s) => ({
      category: s.category,
      confidence: Math.min(95, Math.max(30, 35 + s.score * 10)),
      matched_keywords: s.matched_keywords,
    })),
  };
}

export async function checkTesseractCli(): Promise<{available: boolean; version?: string; langs: string[]}> {
  try {
    const {stdout} = await execFileAsync('tesseract', ['--version'], {timeout: 5000});
    const version = (stdout || '').split('\n')[0]?.trim() || 'tesseract';
    let langs: string[] = [];
    try {
      const lr = await execFileAsync('tesseract', ['--list-langs'], {timeout: 5000});
      langs = (lr.stdout || '')
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('List of'));
    } catch {
      langs = [];
    }
    return {available: true, version, langs};
  } catch {
    return {available: false, langs: []};
  }
}

async function runSingleLangTesseractTsv(
  imagePath: string,
  lang: string
): Promise<{text: string; words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>}> {
  const {stdout} = await execFileAsync('tesseract', [imagePath, 'stdout', '-l', lang, '--oem', '1', 'tsv'], {
    timeout: 60000,
    maxBuffer: 15 * 1024 * 1024,
  });
  const lines = stdout.split(/\r?\n/);
  const words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}> = [];
  const groupedLines: string[] = [];
  let currentLineKey = '';
  let currentLineWords: string[] = [];

  const flushLine = () => {
    if (currentLineWords.length > 0) {
      groupedLines.push(currentLineWords.join(' '));
      currentLineWords = [];
    }
  };

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols.length < 12) continue;
    const level = Number(cols[0]);
    if (level !== 5) continue;
    const lineKey = `${cols[1]}:${cols[2]}:${cols[3]}:${cols[4]}`;
    const left = Number(cols[6]);
    const top = Number(cols[7]);
    const width = Number(cols[8]);
    const height = Number(cols[9]);
    const conf = Number(cols[10]);
    const word = cols.slice(11).join('\t').trim();
    if (!word) continue;
    if (lineKey !== currentLineKey) {
      flushLine();
      currentLineKey = lineKey;
    }
    words.push({text: word, bbox: {x0: left, y0: top, x1: left + width, y1: top + height}, conf});
    currentLineWords.push(word);
  }
  flushLine();
  return {text: groupedLines.join('\n').trim(), words};
}

export async function runTesseractCli(imagePath: string): Promise<{
  text: string;
  arabicText: string;
  englishText: string;
  mrzText: string;
  words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>;
} | null> {
  const status = await checkTesseractCli();
  if (!status.available) return null;
  const resolved = path.resolve(imagePath);
  try {
    // Sequential dual-pass OCR: run Arabic ONLY first, then English ONLY — avoids garbled mixed ara+eng output!
    let rawArabic = '';
    let rawEnglish = '';
    let mrzText = '';
    let words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}> = [];

    if (status.langs.includes('ara')) {
      const araRes = await runSingleLangTesseractTsv(resolved, 'ara');
      rawArabic = araRes.text;
      words = araRes.words;
    }

    if (status.langs.includes('eng')) {
      const engRes = await runSingleLangTesseractTsv(resolved, 'eng');
      rawEnglish = engRes.text;
      if (words.length === 0) words = engRes.words;
      else if (words.length < 600) words = [...words, ...engRes.words.filter((w) => w.conf >= 55 && /[A-Za-z0-9<]/.test(w.text))].slice(0, 1000);

      // Targeted MRZ whitelist pass on English only when needed
      const initialMrz = parseMrzFromText(rawEnglish);
      if (!initialMrz || !initialMrz.all_checks_valid) {
        try {
          const {stdout: mrzStdout} = await execFileAsync(
            'tesseract',
            [
              resolved,
              'stdout',
              '-l',
              'eng',
              '--oem',
              '1',
              '--psm',
              '6',
              '-c',
              'tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<',
            ],
            {timeout: 40000, maxBuffer: 8 * 1024 * 1024}
          );
          const candidateMrz = (mrzStdout || '').trim();
          if (candidateMrz) {
            const retryMrz = parseMrzFromText(candidateMrz);
            if (retryMrz && (!initialMrz || (retryMrz.all_checks_valid && !initialMrz.all_checks_valid))) {
              mrzText = `${retryMrz.line1}\n${retryMrz.line2}`;
            }
          }
        } catch {
          // non-fatal
        }
      } else if (initialMrz) {
        mrzText = `${initialMrz.line1}\n${initialMrz.line2}`;
      }
    }

    const arabicText = cleanArabicOcrLines(rawArabic);
    const englishText = cleanEnglishOcrLines(rawEnglish);
    const text = mergeDualLanguageText(arabicText, englishText, mrzText);
    return {text, arabicText, englishText, mrzText, words};
  } catch {
    return null;
  }
}

export async function renderPdfPagesToImages(pdfPath: string, outDir: string, maxPages = 10, dpi = 200): Promise<string[]> {
  fs.mkdirSync(outDir, {recursive: true});
  const resolvedPdf = path.resolve(pdfPath);
  // Check cached PNGs first
  const existing = fs
    .readdirSync(outDir)
    .filter((f) => /^page[-_]\d+\.png$/i.test(f))
    .sort()
    .map((f) => path.join(outDir, f));
  if (existing.length > 0) return existing;

  // Engine 1: pdftoppm (poppler-utils)
  try {
    const outPrefix = path.join(outDir, 'page');
    await execFileAsync('pdftoppm', ['-png', '-r', String(dpi), '-f', '1', '-l', String(maxPages), resolvedPdf, outPrefix], {
      timeout: 90000,
    });
    const rendered = fs
      .readdirSync(outDir)
      .filter((f) => /^page[-_]\d+\.png$/i.test(f))
      .sort()
      .map((f) => path.join(outDir, f));
    if (rendered.length > 0) return rendered;
  } catch {
    // Fallback to Ghostscript below
  }

  // Engine 2: Ghostscript (gs) — available on Linux servers even without poppler-utils
  try {
    const outPattern = path.join(outDir, 'page-%03d.png');
    await execFileAsync(
      'gs',
      [
        '-dNOPAUSE',
        '-dBATCH',
        '-dSAFER',
        '-sDEVICE=png16m',
        `-r${dpi}`,
        '-dFirstPage=1',
        `-dLastPage=${maxPages}`,
        `-sOutputFile=${outPattern}`,
        resolvedPdf,
      ],
      {timeout: 120000}
    );
    return fs
      .readdirSync(outDir)
      .filter((f) => /^page[-_]\d+\.png$/i.test(f))
      .sort()
      .map((f) => path.join(outDir, f));
  } catch {
    return [];
  }
}

export async function runScannedPdfOcrCli(pdfPath: string): Promise<{
  text: string;
  arabicText: string;
  englishText: string;
  mrzText: string;
  pagesInfo: PdfPageOcrSummary[];
  words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>;
} | null> {
  const tessStatus = await checkTesseractCli();
  if (!tessStatus.available) return null;
  const tmpDir = fs.mkdtempSync(path.join(WORKING_DIR, 'pdfocr_'));
  try {
    const pageFiles = await renderPdfPagesToImages(pdfPath, tmpDir, 10, 220);
    if (pageFiles.length === 0) return null;

    const arParts: string[] = [];
    const enParts: string[] = [];
    const mrzParts: string[] = [];
    const pagesInfo: PdfPageOcrSummary[] = [];
    const words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}> = [];

    for (let i = 0; i < pageFiles.length; i++) {
      const r = await runTesseractCli(pageFiles[i]);
      if (!r) continue;
      const pMrz = parseMrzFromText(r.mrzText || r.englishText);
      const formType = detectDocumentFormType('', `${r.arabicText}\n${r.englishText}`, pMrz);
      pagesInfo.push({
        page: i + 1,
        form_type: formType,
        arabic_text: r.arabicText,
        english_text: r.englishText,
        mrz_found: Boolean(pMrz?.found),
      });
      if (r.arabicText) arParts.push(`--- صفحة ${i + 1} ---\n${r.arabicText}`);
      if (r.englishText) enParts.push(`--- Page ${i + 1} ---\n${r.englishText}`);
      if (r.mrzText) mrzParts.push(r.mrzText);
      if (words.length < 1000) words.push(...r.words);
    }

    const arabicText = arParts.join('\n\n').trim();
    const englishText = enParts.join('\n\n').trim();
    const mrzText = mrzParts.join('\n').trim();
    const merged = mergeDualLanguageText(arabicText, englishText, mrzText);
    return merged ? {text: merged, arabicText, englishText, mrzText, pagesInfo, words} : null;
  } catch {
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    } catch {
      // ignore cleanup errors
    }
  }
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (Buffer.byteLength(input, 'utf8') <= maxBytes) return input;
  let out = '';
  let bytes = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

export function sanitizeOriginalFilename(name: string): string {
  const base = path.basename(name || 'document');
  // Preserve Arabic & Latin letters, numbers, dots, dashes, underscores
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  const extRaw = path.extname(cleaned).toLowerCase();
  const safeExt = /^\.[a-z0-9]{1,12}$/.test(extRaw) ? extRaw : '';
  const stemRaw = safeExt ? path.basename(cleaned, extRaw) : cleaned;
  // Keep total filename strictly under 160 UTF-8 bytes (well below Linux 255-byte limit even with timestamp tag)
  const stem = truncateUtf8Bytes(stemRaw, 120).replace(/[. ]+$/g, '').trim() || 'file';
  return safeExt ? `${stem}${safeExt}` : stem;
}

export function resolveVaultFile(relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0')) return null;
  const resolved = path.resolve(RAW_VAULT_DIR, relativePath);
  const baseWithSep = RAW_VAULT_DIR.endsWith(path.sep) ? RAW_VAULT_DIR : RAW_VAULT_DIR + path.sep;
  if (!resolved.startsWith(baseWithSep)) return null;
  return resolved;
}

export function saveToRawVault(
  buffer: Buffer,
  originalFilename: string,
  mimeType: string,
  senderName: string,
  senderEntityId: string | null,
  senderEntityName: string,
  isLegacyImport = false
): {
  rawItemId: string;
  duplicateOf: {id: string; original_filename: string; received_at: string; status: string} | null;
  relativePath: string;
  storedFilename: string;
  sha256: string;
} {
  const db = getDb();
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const existing = db
    .prepare('SELECT id, original_filename, received_at, status FROM raw_items WHERE sha256_hash = ? ORDER BY received_at ASC LIMIT 1')
    .get(sha256) as {id: string; original_filename: string; received_at: string; status: string} | undefined;

  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const ms = String(now.getMilliseconds()).padStart(3, '0');

  const safeName = sanitizeOriginalFilename(originalFilename);
  const ext = path.extname(safeName).toLowerCase();
  const stem = truncateUtf8Bytes(path.basename(safeName, ext), 110).replace(/[. ]+$/g, '').trim() || 'file';
  const randTag = crypto.randomBytes(2).toString('hex');
  const timestampTag = `${yyyy}${mm}${dd}_${hh}${min}${ss}_${ms}_${randTag}`;
  const storedFilename = `${stem}_${timestampTag}${ext}`;

  const relDir = path.join(yyyy, mm, dd);
  const absDir = path.join(RAW_VAULT_DIR, relDir);
  fs.mkdirSync(absDir, {recursive: true});

  const absPath = path.join(absDir, storedFilename);
  // Save immutable raw copy immediately before any processing
  fs.writeFileSync(absPath, buffer, {flag: 'wx'});
  try {
    fs.chmodSync(absPath, 0o444); // Read-only inside vault to reinforce immutability
  } catch {
    // ignore on filesystems that disallow chmod
  }

  const relativePath = path.join(relDir, storedFilename);
  const id = newId();
  const ts = nowIso();

  db.prepare(`
    INSERT INTO raw_items (
      id, original_filename, stored_filename, relative_path, mime_type, file_extension,
      file_size, sha256_hash, received_at, sender_name, sender_entity_id, sender_entity_name,
      status, is_legacy_import, duplicate_of_id, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    id,
    safeName,
    storedFilename,
    relativePath,
    mimeType || 'application/octet-stream',
    ext,
    buffer.length,
    sha256,
    ts,
    senderName || '',
    senderEntityId || null,
    senderEntityName || '',
    existing ? 'needs_review' : 'new',
    isLegacyImport ? 1 : 0,
    existing ? existing.id : null,
    ts,
    ts,
    DEVICE_NAME
  );

  return {
    rawItemId: id,
    duplicateOf: existing || null,
    relativePath,
    storedFilename,
    sha256,
  };
}

const NON_PERSON_NAME_KEYS = [
  'file_name',
  'filename',
  'entity_name',
  'agency_name',
  'trip_name',
  'user_name',
  'username',
  'sender_name',
  'sheet_name',
  'document_name',
  'اسم الملف',
  'اسم الجهة',
  'اسم الرحلة',
  'اسم المستخدم',
  'اسم المرسل',
  'اسم المستلم',
  'اسم السائق',
  'اسم الوكالة',
  'اسم الوكيل',
  'اسم الشركة',
  'اسم العميل',
  'السائق',
  'المرسل',
  'المستلم',
];

export const TABULAR_HEADER_ALIASES: Record<string, string[]> = {
  full_name_ar: [
    'الاسم بالعربي',
    'الاسم العربي',
    'الاسم عربي',
    'الإسم عربي',
    'اسم العامل',
    'الاسم الكامل',
    'الأسماء',
    'الاسماء',
    'الاسم',
    'الإسم',
    'اسم الشخص',
    'name_ar',
    'arabic_name',
    'full_name_ar',
  ],
  surname_ar: ['اللقب', 'اسم العائلة', 'الكنية', 'surname', 'last_name'],
  full_name_en: [
    'الاسم بالانجليزية',
    'الاسم بالإنجليزية',
    'الاسم بالإنجليزي',
    'الاسم الانجليزي',
    'الاسم انجليزي',
    'الاسم إنجليزي',
    'الإسم إنجليزي',
    'الإسم انجليزي',
    'english_name',
    'name_en',
    'full_name_en',
    'passenger_name',
    'passenger',
    'full_name',
    'name',
  ],
  passport_number: ['رقم جواز السفر', 'رقم الجواز', 'جواز السفر', 'الجواز', 'passport_number', 'passport_no', 'passport', 'doc_no', 'document_no'],
  nationality: ['الجنسية', 'البلد', 'nationality', 'country'],
  date_of_birth: ['تاريخ الميلاد', 'الميلاد', 'dob', 'date_of_birth', 'birth_date'],
  gender: ['الجنس', 'النوع', 'gender', 'sex'],
  passport_expiry: ['تاريخ انتهاء الجواز', 'تاريخ الانتهاء', 'انتهاء الجواز', 'expiry_date', 'passport_expiry', 'expiry'],
  place_of_birth: ['محل الميلاد', 'مكان الميلاد', 'place_of_birth', 'birth_place'],
  occupation: ['المهنة', 'الوظيفة', 'occupation', 'job', 'profession'],
  phone: ['رقم الموبايل', 'موبايل', 'رقم التلفون', 'تلفون', 'رقم الهاتف', 'الهاتف', 'الجوال', 'رقم الجوال', 'هاتف المرسل', 'هاتف المستلم', 'هاتف السائق', 'phone', 'mobile', 'tel'],
  entity_name: ['جهة العمل', 'اسم الوكالة', 'إسم الوكالة', 'الوكالة', 'الجهة', 'المصدر', 'مصدرها', 'المؤسسة', 'الإدارة', 'جهة الإصدار', 'جهة الاصدار', 'entity_name', 'entity', 'organization', 'agency', 'source', 'issuer'],
  event_type: ['نوع الحدث', 'نوع التاشيرة', 'نوع التأشيرة', 'نوع المعاملة', 'الإجراء', 'الإجراء المتخذ', 'الحدث', 'الموضوع', 'القسم', 'طريقة الارسال', 'طريقة الإرسال', 'event_type', 'action', 'type', 'category'],
  event_date: ['تاريخ الحدث', 'تاريخ الوارد', 'تاريخ الخروج', 'تاريخ المحضر', 'تاريخ الرحلة', 'تاريخ إصدار الجواز', 'تاريخ اصدار الجواز', 'تاريخ الإصدار', 'تاريخ الاصدار', 'تاريخ اصداره', 'التاريخ', 'event_date', 'date', 'trip_date', 'issue_date'],
  reference_number: ['رقم المحضر', 'رقم المرجع', 'المرجع', 'المحضر', 'رقم المذكرة', 'reference_number', 'reference', 'ref', 'memo_no', 'case_no'],
  trip_name: ['اسم الرحلة', 'رقم الرحلة', 'الرحلة', 'النقطة', 'مكان الضبط', 'مكان الحدث', 'مركز التسليم', 'مركز الإستلام', 'مركز الاستلام', 'trip_name', 'trip', 'flight', 'flight_no'],
  status: ['حالة التاشيرة', 'حالة التأشيرة', 'الحالة', 'الرد', 'النتيجة', 'status', 'result'],
  description: ['الوصف', 'التفاصيل', 'الملاحظات', 'ملاحظات', 'سبب الإرتجاع', 'سبب الارتجاع', 'سبب الضبط', 'الوثائق المرفقة', 'notes', 'description', 'remarks'],
};

const SERIAL_HEADER_KEYS = new Set(['م', 'م.', '#', 'no', 'no.', 'sn', 's/n', 'مسلسل', 'الرقم']);

const EXTRA_DESC_LABELS = [
  'سبب الإرتجاع',
  'سبب الارتجاع',
  'سبب الضبط',
  'الوثائق المرفقة',
  'طريقة الارسال',
  'طريقة الإرسال',
  'السائق',
  'هاتف السائق',
  'المرسل',
  'اسم المرسل',
  'هاتف المرسل',
  'المستلم',
  'هاتف المستلم',
  'رقم الجواز القديم',
  'تاريخ اصداره',
  'مكان اصداره',
  'جهة الإصدار',
  'جهة الاصدار',
  'مكان الإصدار',
  'مكان الاصدار',
  'مركز الإستلام',
  'مركز الاستلام',
  'مركز التسليم',
  'مصدرها',
  'الرد',
  'ملاحظة',
  'ملاحظات',
  'الملاحظات',
  'الوسيلة',
  'رقم اللوحة',
  'رقم السائق',
  'رقم المرسل',
  'خط السير',
  'المشروع',
  'مكان العمل',
  'نوع الكشف',
  'رقم الكشف',
  'الفترة المطلوبة',
  'تاريخ الرسالة',
  'نوع الطائرة',
  'رقم الطائرة',
  'خط السير الجوي',
  'دخول / خروج',
  'نوع الخطاب / التصريح',
  'موضوع الخطاب / مسار التصريح',
];

const NORMALIZED_KNOWN_HEADERS = Object.values(TABULAR_HEADER_ALIASES)
  .flat()
  .map((c) => normalizeArabic(c).toLowerCase());

export function isKnownTabularHeader(header: string): boolean {
  const baseHeader = String(header || '').replace(/\s+/g, ' ').trim().replace(/_\d+$/, '').trim();
  const nk = normalizeArabic(baseHeader).toLowerCase().trim();
  if (!nk || nk.startsWith('__empty') || SERIAL_HEADER_KEYS.has(nk)) return true;
  if (NON_PERSON_NAME_KEYS.some((bad) => nk === normalizeArabic(bad).toLowerCase())) return true;
  if (EXTRA_DESC_LABELS.some((l) => nk === normalizeArabic(l).toLowerCase())) return true;
  return NORMALIZED_KNOWN_HEADERS.some((cand) => nk === cand || nk.includes(cand));
}

function scoreHeaderRow(row: unknown[]): number {
  let score = 0;
  let exactOrLabelMatches = 0;
  const nonEmpty = row.map((c) => String(c ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (nonEmpty.length === 0) return 0;
  // Reject rows where most cells are pure digits/sentences (typical data rows)
  const numericCells = nonEmpty.filter((c) => /^\d+$/.test(c)).length;
  if (numericCells > nonEmpty.length / 2) return 0;
  for (const cell of nonEmpty) {
    if (cell.length > 32 || /^\d+$/.test(cell)) continue;
    if (cell.split(/\s+/).length > 4) continue;
    const nk = normalizeArabic(cell).toLowerCase();
    if (SERIAL_HEADER_KEYS.has(nk)) {
      score += 0.5;
      continue;
    }
    if (EXTRA_DESC_LABELS.some((l) => nk === normalizeArabic(l).toLowerCase())) {
      score += 1.5;
      exactOrLabelMatches++;
      continue;
    }
    if (NORMALIZED_KNOWN_HEADERS.some((cand) => nk === cand)) {
      score += 2.5;
      exactOrLabelMatches++;
    } else if (NORMALIZED_KNOWN_HEADERS.some((cand) => cand.length >= 4 && nk.includes(cand))) {
      score += 1.5;
      exactOrLabelMatches++;
    }
  }
  if (exactOrLabelMatches === 0) return 0;
  // Single weak substring match in a headerless multi-column row (e.g. nationality/serial/note) is likely a data row
  if (exactOrLabelMatches === 1 && nonEmpty.length >= 3 && score < 2.5) return 0;
  return score;
}

function pickColumn(row: Record<string, unknown>, candidates: string[], excludeKeys: string[] = []): string {
  const keys = Object.keys(row).filter((k) => !k.startsWith('__'));
  const normExcludes = excludeKeys.map((ex) => normalizeArabic(ex).toLowerCase());
  const isExcluded = (nk: string) => normExcludes.some((ex) => nk === ex || nk.includes(ex));

  // Pass 1: exact matches first (prevents 'name' beating 'full_name_ar' or matching 'file_name')
  for (const cand of candidates) {
    const nc = normalizeArabic(cand).toLowerCase();
    for (const k of keys) {
      const nk = normalizeArabic(k).toLowerCase();
      if (isExcluded(nk)) continue;
      if (nk === nc) {
        const v = row[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
    }
  }
  // Pass 2: substring matches
  for (const cand of candidates) {
    const nc = normalizeArabic(cand).toLowerCase();
    for (const k of keys) {
      const nk = normalizeArabic(k).toLowerCase();
      if (isExcluded(nk)) continue;
      if (nk.includes(nc)) {
        const v = row[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
    }
  }
  return '';
}

function buildExtraDescription(row: Record<string, unknown>, baseDesc: string): string {
  const parts: string[] = [];
  if (baseDesc) parts.push(baseDesc);
  const sheetName = String(row.__sheet_name || '').trim();
  const seenVals = new Set<string>(baseDesc ? [baseDesc] : []);
  for (const key of Object.keys(row)) {
    if (key.startsWith('__')) continue;
    const val = String(row[key] ?? '').trim();
    if (!val || val === '-' || seenVals.has(val)) continue;
    const baseKey = key.replace(/_\d+$/, '').trim();
    const nk = normalizeArabic(baseKey).toLowerCase();
    if (
      key.endsWith('_1') && (nk.includes('تاريخ') || nk.includes('مكان'))
    ) {
      parts.push(`جواز قديم - ${baseKey}: ${val}`);
      seenVals.add(val);
      continue;
    }
    const matched = EXTRA_DESC_LABELS.some((lbl) => nk === normalizeArabic(lbl).toLowerCase());
    if (matched) {
      parts.push(`${baseKey}: ${val}`);
      seenVals.add(val);
    }
  }
  if (sheetName && !['sheet1', 'ورقة1', 'sheet 1', 'ورقة 1'].includes(sheetName.toLowerCase())) {
    parts.push(`ورقة: ${sheetName}`);
  }
  return parts.join(' | ').slice(0, 600);
}

export function extractWorkbookRecords(wb: XLSX.WorkBook, isCsv = false): {records: Array<Record<string, unknown>>; rawText: string; freeformLines: string[]} {
  const records: Array<Record<string, unknown>> = [];
  const rawLines: string[] = [];
  const freeformLines: string[] = [];

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, {header: 1, defval: '', raw: isCsv});
    if (!aoa || aoa.length === 0) continue;

    // Detect real header row within the first 12 rows
    let headerIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < Math.min(12, aoa.length); i++) {
      const r = Array.isArray(aoa[i]) ? aoa[i] : [];
      const sc = scoreHeaderRow(r);
      if (sc > bestScore) {
        bestScore = sc;
        headerIdx = i;
      }
    }

    // Require at least score >= 2 (e.g. 1 clear header or 2+ weak headers) AND avoid treating data rows as headers
    const rawHeaderRow = headerIdx >= 0 && bestScore >= 2 ? (aoa[headerIdx] || []) : [];
    const normalizedHeaders = rawHeaderRow.map((h) => String(h ?? '').trim());
    const distinctNonEmpty = new Set(normalizedHeaders.filter(Boolean));
    const isDuplicateNameOnly =
      distinctNonEmpty.size === 1 &&
      normalizedHeaders.filter(Boolean).length >= 2 &&
      normalizeArabic(Array.from(distinctNonEmpty)[0]) === normalizeArabic('الاسم');

    if (headerIdx >= 0 && bestScore >= 2 && !isDuplicateNameOnly) {
      // Deduplicate repeated header names (e.g., 'تاريخ اصداره' -> 'تاريخ اصداره_1')
      const seenHeaders: Record<string, number> = {};
      const headers = normalizedHeaders.map((h, colIdx) => {
        if (!h) return `__EMPTY_${colIdx}`;
        const count = seenHeaders[h] || 0;
        seenHeaders[h] = count + 1;
        return count === 0 ? h : `${h}_${count}`;
      });

      const firstHeaderNorm = normalizeArabic(headers[0] || '').toLowerCase();
      const firstIsSerial = SERIAL_HEADER_KEYS.has(firstHeaderNorm);

      for (let rIdx = headerIdx + 1; rIdx < aoa.length; rIdx++) {
        const rawRow = Array.isArray(aoa[rIdx]) ? [...aoa[rIdx]] : [];
        if (!rawRow.some((c) => String(c ?? '').trim() !== '')) continue;

        // Detect rows missing leading serial 'م' column and shift right by 1 to re-align columns
        if (firstIsSerial && headers.length >= 4) {
          const c0 = String(rawRow[0] ?? '').trim();
          const lastCell = String(rawRow[headers.length - 1] ?? '').trim();
          const c0LooksLikeName = c0.length >= 4 && !/^\d+$/.test(c0) && /[\u0600-\u06FFa-zA-Z]/.test(c0);
          if (c0LooksLikeName && lastCell === '') {
            rawRow.unshift('');
          }
        }

        const obj: Record<string, unknown> = {__sheet_name: sheetName};
        for (let cIdx = 0; cIdx < headers.length; cIdx++) {
          const key = headers[cIdx];
          if (key.startsWith('__EMPTY') && String(rawRow[cIdx] ?? '').trim() === '') continue;
          obj[key] = rawRow[cIdx] ?? '';
        }
        records.push(obj);
        rawLines.push(
          Object.entries(obj)
            .filter(([k, v]) => !k.startsWith('__') && String(v ?? '').trim() !== '')
            .map(([k, v]) => `${k}: ${v}`)
            .join(' | ')
        );
      }
    } else if (isDuplicateNameOnly) {
      // Handle ["الاسم", "الاسم"] lookup/reply sheets (e.g. نموذج بحث)
      const startRow = headerIdx + 1;
      for (let rIdx = startRow; rIdx < aoa.length; rIdx++) {
        const rawRow = Array.isArray(aoa[rIdx]) ? aoa[rIdx] : [];
        const name = String(rawRow[0] ?? '').trim();
        const reply = String(rawRow[1] ?? '').trim();
        if (!name && !reply) continue;
        records.push({
          __sheet_name: sheetName,
          الاسم: name,
          الرد: reply.length <= 30 ? reply : '',
          الوصف: reply.length > 30 ? reply.replace(/\s+/g, ' ').trim() : '',
        });
        rawLines.push(`${name} | ${reply}`);
      }
    } else {
      // Headerless / freeform Excel sheet (e.g. مباينة.xlsx, الجوازات والمضبوطين.xlsx)
      for (let rIdx = 0; rIdx < aoa.length; rIdx++) {
        const rawRow = Array.isArray(aoa[rIdx]) ? aoa[rIdx] : [];
        const cells = rawRow.map((c) => String(c ?? '').trim()).filter(Boolean);
        if (cells.length === 0) continue;
        rawLines.push(cells.join(' | '));
        const c0 = cells[0];
        const c0WordCount = c0.split(/\s+/).length;
        const c0LooksLikePerson =
          cells.length >= 2 &&
          c0WordCount >= 3 &&
          c0WordCount <= 6 &&
          /^[\u0600-\u06FF\s]+$/.test(c0) &&
          !c0.includes('ضبط') &&
          !c0.includes('تسليم');
        if (c0LooksLikePerson) {
          const reply = cells.slice(1).join(' | ').replace(/\s+/g, ' ').trim();
          records.push({
            __sheet_name: sheetName,
            الاسم: c0,
            الرد: reply.length <= 25 ? reply : '',
            الوصف: reply.length > 25 ? reply : '',
          });
        } else {
          freeformLines.push(cells.join(' '));
        }
      }
    }
  }

  return {records, rawText: rawLines.join('\n'), freeformLines};
}

export function parseTabularRecords(records: Array<Record<string, unknown>>): Array<Partial<ReviewRow['data']>> {
  return records
    .map((r) => {
      let fullNameAr = pickColumn(r, TABULAR_HEADER_ALIASES.full_name_ar, [
        ...NON_PERSON_NAME_KEYS,
        'english',
        'انجليزي',
        'بالانجليزي',
        'إنجليزي',
        'بالإنجليزية',
      ]);
      const surnameAr = pickColumn(r, TABULAR_HEADER_ALIASES.surname_ar);
      if (surnameAr && fullNameAr && !fullNameAr.includes(surnameAr)) {
        fullNameAr = `${fullNameAr} ${surnameAr}`.trim();
      } else if (surnameAr && !fullNameAr) {
        fullNameAr = surnameAr;
      }

      const rawEventType = pickColumn(r, TABULAR_HEADER_ALIASES.event_type);
      const hasSeizureCtx = Boolean(
        pickColumn(r, ['سبب الضبط', 'مكان الضبط', 'النقطة', 'رقم المحضر'])
      );
      const hasVisaCtx = Boolean(
        pickColumn(r, ['نوع التاشيرة', 'نوع التأشيرة', 'حالة التاشيرة', 'حالة التأشيرة', 'سبب الإرتجاع', 'سبب الارتجاع'])
      );
      let eventType = rawEventType;
      if (hasVisaCtx && rawEventType && !normalizeArabic(rawEventType).includes('تاشير') && !normalizeArabic(rawEventType).includes('زواج')) {
        eventType = `تأشيرة (${rawEventType})`;
      } else if (!eventType && hasSeizureCtx) {
        eventType = 'ضبط / حجز جواز';
      } else if (!eventType && hasVisaCtx) {
        eventType = 'التأشيرات';
      }

      const baseDesc = pickColumn(r, TABULAR_HEADER_ALIASES.description);
      const description = buildExtraDescription(r, baseDesc);

      return {
        full_name_ar: fullNameAr,
        full_name_en: pickColumn(r, TABULAR_HEADER_ALIASES.full_name_en, [...NON_PERSON_NAME_KEYS, 'arabic', 'عربي', 'بالعربي']),
        passport_number: pickColumn(r, TABULAR_HEADER_ALIASES.passport_number, ['القديم', 'سابق', 'old', 'انتهاء', 'expiry', 'إصدار', 'اصدار', 'issue']),
        nationality: pickColumn(r, TABULAR_HEADER_ALIASES.nationality),
        date_of_birth: pickColumn(r, TABULAR_HEADER_ALIASES.date_of_birth, ['محل', 'مكان', 'place', 'city', 'country']),
        gender: pickColumn(r, TABULAR_HEADER_ALIASES.gender, ['جنسية', 'الجنسية', 'nationality', 'نوع الحدث', 'نوع التاشيرة', 'نوع التأشيرة', 'نوع المعاملة', 'event_type']),
        passport_expiry: pickColumn(r, TABULAR_HEADER_ALIASES.passport_expiry),
        place_of_birth: pickColumn(r, TABULAR_HEADER_ALIASES.place_of_birth),
        occupation: pickColumn(r, TABULAR_HEADER_ALIASES.occupation),
        phone: pickColumn(r, TABULAR_HEADER_ALIASES.phone),
        entity_name: pickColumn(r, TABULAR_HEADER_ALIASES.entity_name),
        event_type: eventType,
        event_date: pickColumn(r, TABULAR_HEADER_ALIASES.event_date, ['الميلاد', 'انتهاء', 'dob', 'birth', 'expiry']),
        reference_number: pickColumn(r, TABULAR_HEADER_ALIASES.reference_number),
        trip_name: pickColumn(r, TABULAR_HEADER_ALIASES.trip_name),
        status: pickColumn(r, TABULAR_HEADER_ALIASES.status),
        description,
      };
    })
    .filter((d) => d.full_name_ar || d.full_name_en || d.passport_number || d.reference_number);
}

function parseFreeTextIntoCandidates(text: string): Array<Partial<ReviewRow['data']>> {
  const candidates: Array<Partial<ReviewRow['data']>> = [];
  const highlights = extractStructuredHighlights(text, []);
  const mrz = parseMrzFromText(text);

  if (mrz && mrz.found) {
    candidates.push({
      full_name_ar: '',
      full_name_en: mrz.full_name_en,
      passport_number: mrz.passport_number,
      nationality: mrz.nationality,
      date_of_birth: mrz.date_of_birth,
      gender: mrz.sex,
      passport_expiry: mrz.expiry_date,
      event_type: 'مسح جواز سفر (MRZ)',
      event_date: new Date().toISOString().slice(0, 10),
      reference_number: highlights.references[0] || '',
      description: mrz.all_checks_valid ? 'تمت قراءة MRZ والتحقق من جميع أرقام التحقق' : mrz.warnings.join(' · '),
    });
    return candidates;
  }

  // Try parsing line-by-line key:value or structured lines containing passports
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let current: Partial<ReviewRow['data']> = {};
  const sharedRef = highlights.references[0] || '';
  const sharedDate = highlights.dates[0] || '';

  for (const line of lines) {
    const arMatch = line.match(/^(?:\d+[\-\.\)\s]+)?(?:الاسم|المدعو|اسم الشخص|المواطن|الأخ|الاخ|صاحب الجواز|مقدم الطلب|المقيم|الزوج|الزوجة)\s*[:\-]\s*(.+)/);
    const enMatch = line.match(/^(?:\d+[\-\.\)\s]+)?(?:Name|Full Name|English Name|Applicant|Holder)\s*[:\-]\s*(.+)/i);
    const passMatch = line.match(/(?:رقم\s*الجواز|الجواز|Passport(?:\s*No)?)\s*[:\-#]?\s*([A-Z0-9\-]{5,15})/i);
    const natMatch = line.match(/(?:الجنسية|Nationality)\s*[:\-]\s*([^\n,;،]+)/i);
    const dobMatch = line.match(/(?:تاريخ\s*الميلاد|DOB|Birth)\s*[:\-]\s*([0-9٠-٩\/\-.]{6,15})/i);
    const refMatch = line.match(/(?:رقم\s*المحضر|المحضر|رقم\s*المذكرة|مذكرة|مرجع|REF|MEMO)\s*[:\-#]?\s*([A-Z0-9\-\/]{2,24})/i);
    const entityMatch = line.match(/(?:الجهة|المصدر|الإدارة|إلى|Entity)\s*[:\-]\s*([^\n,;،]+)/i);
    const dateMatch = line.match(/(?:التاريخ|تاريخ الحدث|Date)\s*[:\-]\s*([0-9٠-٩\/\-.]{6,15})/i);

    if (arMatch) {
      if (current.full_name_ar || current.passport_number) {
        candidates.push({...current});
        current = {};
      }
      current.full_name_ar = arMatch[1].trim();
    }
    if (enMatch) current.full_name_en = enMatch[1].trim();
    if (passMatch) current.passport_number = passMatch[1].trim();
    if (natMatch) current.nationality = natMatch[1].trim();
    if (dobMatch) current.date_of_birth = dobMatch[1].trim();
    if (refMatch) current.reference_number = refMatch[1].trim();
    if (entityMatch) current.entity_name = entityMatch[1].trim();
    if (dateMatch) current.event_date = dateMatch[1].trim();
  }
  if (current.full_name_ar || current.full_name_en || current.passport_number) {
    candidates.push(current);
  }

  // Fallback: if we extracted passports/names via highlights but no labeled lines matched
  if (candidates.length === 0 && (highlights.names.length > 0 || highlights.passports.length > 0)) {
    const count = Math.max(highlights.names.length, highlights.passports.length);
    for (let i = 0; i < Math.min(count, 25); i++) {
      const nameCandidate = highlights.names[i] || '';
      const isArabic = /[\u0600-\u06FF]/.test(nameCandidate);
      candidates.push({
        full_name_ar: isArabic ? nameCandidate : '',
        full_name_en: !isArabic ? nameCandidate : '',
        passport_number: highlights.passports[i] || '',
        reference_number: sharedRef,
        event_date: sharedDate,
        event_type: 'استخراج من مستند نصي / OCR',
        description: text.slice(0, 200),
      });
    }
  }

  // Apply shared reference/date if absent
  for (const c of candidates) {
    if (!c.reference_number && sharedRef) c.reference_number = sharedRef;
    if (!c.event_date && sharedDate) c.event_date = sharedDate;
  }

  return candidates;
}

export function buildReviewDraft(
  candidates: Array<Partial<ReviewRow['data']>>,
  sourceKind: ReviewDraft['source_kind'],
  defaultEntityName: string,
  mrz: MrzParseResult | null,
  highlights: ExtractedEntities | null,
  ocrEngine: ReviewDraft['ocr_engine'] = 'none',
  needsClientOcr = false,
  rawItemId?: string,
  fullText = ''
): ReviewDraft {
  const db = getDb();
  const dict = loadNameDictionary();
  const existingPersons = db
    .prepare('SELECT id, full_name_ar, normalized_name_ar, full_name_en, normalized_name_en, passport_number, normalized_passport, nationality, date_of_birth FROM persons')
    .all() as Array<{
    id: string;
    full_name_ar: string;
    normalized_name_ar: string;
    full_name_en: string;
    normalized_name_en: string;
    passport_number: string;
    normalized_passport: string;
    nationality: string;
    date_of_birth: string;
  }>;

  const existingEntities = db
    .prepare('SELECT id, name, normalized_name, aliases_json FROM entities')
    .all() as Array<{id: string; name: string; normalized_name: string; aliases_json: string}>;

  const existingRefs = db
    .prepare("SELECT DISTINCT reference_number, normalized_reference, trip_name FROM events WHERE normalized_reference != ''")
    .all() as Array<{reference_number: string; normalized_reference: string; trip_name: string}>;

  const crossFileNotes: string[] = [];
  const rows: ReviewRow[] = [];
  const seenRefsInFile = new Set<string>();
  const seenPassportsInFile = new Map<string, string>();

  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx];
    const errors: string[] = [];
    const dateWarnings: string[] = [];
    const corrections: SuggestedCorrection[] = [];

    const nameArOrig = (c.full_name_ar || '').trim();
    const nameEnOrig = (c.full_name_en || '').trim();
    const passportOrig = (c.passport_number || '').trim();
    const entityNameOrig = (c.entity_name || defaultEntityName || '').trim();
    const refOrig = (c.reference_number || '').trim();

    if (!nameArOrig && !nameEnOrig && !passportOrig) {
      errors.push('صف بدون اسم أو رقم جواز');
    }

    // Corrections: keep typed Arabic names untouched on clean digital tabular files (Excel/CSV);
    // apply OCR/dictionary suggestions only for scanned/OCR/free-text sources.
    const isDigitalTabular = sourceKind === 'excel' || sourceKind === 'csv';
    if (nameArOrig && !isDigitalTabular) {
      corrections.push(...suggestArabicOcrAndDictionaryCorrections(nameArOrig, 'full_name_ar', dict));
    }
    if (passportOrig) {
      const pCorr = suggestPassportOcrCorrection(passportOrig);
      if (pCorr) corrections.push(pCorr);
    }

    const isPlaceholderDate = (raw: string) => {
      const t = raw.trim();
      if (!t) return true;
      if (/^[\-–—_.\/\\]+$/.test(t)) return true;
      if (/^(n\/a|na|none|null|ن\/م|لا\s*يوجد|غير\s*محدد|أخرى\s*:?|اخرى\s*:?)$/i.test(t)) return true;
      // Short Arabic/English label ending with ':' (e.g. "أخرى:")
      if (t.length <= 16 && t.endsWith(':') && !/\d/.test(t)) return true;
      return false;
    };

    // Date validation & silent normalization for unambiguous Excel serials & standard/English date formats
    const isDeterministicDateInput = (raw: string) => {
      const t = raw.trim();
      return (
        /^\d{5}$/.test(t) ||
        /^\d{4}[\/.\-]\d{1,2}[\/.\-]\d{1,2}$/.test(t) ||
        /^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}$/.test(t) ||
        /^\d{1,2}[\-\s\/][A-Za-z]{3,9}[\-\s\/]\d{2,4}$/.test(t) ||
        /^(?:[A-Za-z]+,?\s+)?[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}$/.test(t)
      );
    };

    let dobIso = '';
    if (c.date_of_birth && !isPlaceholderDate(c.date_of_birth)) {
      const dRes = parseAndValidateDate(c.date_of_birth, {allowFuture: false, label: 'تاريخ الميلاد'});
      if (dRes.valid) {
        dobIso = dRes.iso;
        dateWarnings.push(...dRes.warnings);
        if (dRes.iso !== c.date_of_birth.trim() && (dRes.warnings.length > 0 || !isDeterministicDateInput(c.date_of_birth))) {
          corrections.push({
            id: `dob_${idx}`,
            field: 'date_of_birth',
            rule_type: 'date_unification',
            original: c.date_of_birth.trim(),
            suggested: dRes.iso,
            reason: 'توحيد صيغة تاريخ الميلاد',
            confidence: 95,
          });
        }
      } else {
        errors.push(...dRes.warnings);
      }
    }

    let expiryIso = '';
    if (c.passport_expiry && !isPlaceholderDate(c.passport_expiry)) {
      const eRes = parseAndValidateDate(c.passport_expiry, {allowFuture: true, birthDateIso: dobIso || undefined, label: 'تاريخ الانتهاء'});
      if (eRes.valid) {
        expiryIso = eRes.iso;
        dateWarnings.push(...eRes.warnings);
      } else {
        dateWarnings.push(...eRes.warnings);
      }
    }

    let eventDateIso = new Date().toISOString().slice(0, 10);
    if (c.event_date && !isPlaceholderDate(c.event_date)) {
      const evRes = parseAndValidateDate(c.event_date, {allowFuture: false, birthDateIso: dobIso || undefined, label: 'تاريخ الحدث'});
      if (evRes.valid) {
        eventDateIso = evRes.iso;
        dateWarnings.push(...evRes.warnings);
        if (evRes.iso !== c.event_date.trim() && (evRes.warnings.length > 0 || !isDeterministicDateInput(c.event_date))) {
          corrections.push({
            id: `evd_${idx}`,
            field: 'event_date',
            rule_type: 'date_unification',
            original: c.event_date.trim(),
            suggested: evRes.iso,
            reason: 'توحيد صيغة تاريخ الحدث',
            confidence: 95,
          });
        }
      } else {
        errors.push(...evRes.warnings);
      }
    }

    // Entity unification suggestion
    let matchedEntityId: string | null = null;
    let entitySuggestion: ReviewRow['entity_suggestion'] = null;
    if (entityNameOrig) {
      const entMatch = suggestEntityUnification(entityNameOrig, existingEntities);
      if (entMatch) {
        entitySuggestion = entMatch;
        if (entMatch.confidence === 100) {
          matchedEntityId = entMatch.entityId;
        } else {
          corrections.push({
            id: `ent_${idx}`,
            field: 'entity_name',
            rule_type: 'entity_unification',
            original: entityNameOrig,
            suggested: entMatch.canonicalName,
            reason: entMatch.reason,
            confidence: entMatch.confidence,
          });
        }
      }
    }

    // Check cross-file reference link
    if (refOrig) {
      const normRef = normalizeReference(refOrig);
      seenRefsInFile.add(normRef);
      const foundRef = existingRefs.find((er) => er.normalized_reference === normRef);
      if (foundRef) {
        const msg = `تم العثور على ارتباط مرجعي سابق برقم «${foundRef.reference_number}»${foundRef.trip_name ? ` (الرحلة: ${foundRef.trip_name})` : ''}`;
        if (!crossFileNotes.includes(msg)) crossFileNotes.push(msg);
      }
    }

    // Person matching & cross-file passport check
    const normPass = normalizePassport(passportOrig);
    const normAr = normalizeArabic(nameArOrig);
    const normEnKey = englishNameSearchKey(nameEnOrig);

    let color: ReviewColor = 'new';
    let action: ReviewRow['action'] = 'create_person_and_event';
    let reason = 'شخص جديد غير مسجل مسبقاً';
    let confidence = 100;
    let matchedPersonId: string | null = null;
    let matchedPersonName: string | null = null;
    let passportMismatchAlert: string | null = null;

    if (normPass) {
      if (seenPassportsInFile.has(normPass)) {
        crossFileNotes.push(`رقم الجواز ${passportOrig} تكرر أكثر من مرة داخل هذا الملف (سيجمع مع نفس الشخص).`);
      } else {
        seenPassportsInFile.set(normPass, nameArOrig || nameEnOrig);
      }

      const exactPass = existingPersons.find((p) => p.normalized_passport && p.normalized_passport === normPass);
      if (exactPass) {
        color = 'existing';
        action = 'add_event_to_existing';
        matchedPersonId = exactPass.id;
        matchedPersonName = exactPass.full_name_ar || exactPass.full_name_en;
        reason = `تطابق رقم الجواز مع ملف موجود (${matchedPersonName}) — سيُضاف حدث جديد إلى نفس الملف`;
        confidence = 99;
      } else {
        // Lookalike passport check (O/0, I/1, S/5)
        const nearPass = existingPersons.find((p) => p.normalized_passport && passportsAreLookalike(normPass, p.normalized_passport));
        if (nearPass) {
          color = 'decision';
          action = 'link_candidate';
          matchedPersonId = nearPass.id;
          matchedPersonName = nearPass.full_name_ar || nearPass.full_name_en;
          passportMismatchAlert = `اختلاف حرف/رقم متشابه في الجواز: الوارد (${passportOrig}) مقابل المسجل (${nearPass.passport_number}) للشخص ${matchedPersonName}`;
          reason = passportMismatchAlert;
          confidence = 82;
        }
      }
    }

    // Soft matching without passport (or if passport differs from same person name in manifest)
    if (!matchedPersonId && (normAr || normEnKey)) {
      for (const p of existingPersons) {
        const arScore = normAr && p.normalized_name_ar ? similarityRatio(normAr, p.normalized_name_ar) : 0;
        const enMatch = normEnKey && p.full_name_en && englishNameSearchKey(p.full_name_en) === normEnKey;
        const natMatch = !c.nationality || !p.nationality || normalizeArabic(c.nationality) === normalizeArabic(p.nationality);
        let dobClose = false;
        if (dobIso && p.date_of_birth) {
          const d1 = new Date(dobIso).getTime();
          const d2 = new Date(p.date_of_birth).getTime();
          dobClose = Math.abs(d1 - d2) <= 1000 * 60 * 60 * 24 * 366; // within 1 year
        }

        if ((arScore >= 0.88 || enMatch) && natMatch) {
          const conf = Math.round(
            Math.min(
              94,
              (arScore >= 0.88 ? arScore * 65 : 58) + (natMatch && c.nationality ? 15 : 0) + (dobClose ? 15 : 0)
            )
          );
          if (normPass && p.normalized_passport && normPass !== p.normalized_passport) {
            passportMismatchAlert = `تنبيه اختلاف جواز: الاسم مطابق لملف (${p.full_name_ar || p.full_name_en}) لكن رقم الجواز في الملف (${passportOrig}) يختلف عن المسجل (${p.passport_number})`;
            reason = passportMismatchAlert;
          } else {
            reason = `ربط مقترح: تطابق الاسم${c.nationality ? ' والجنسية' : ''}${dobClose ? ' وتقارب تاريخ الميلاد' : ''} — نسبة الثقة ${conf}% (لا ينفذ إلا بموافقتك)`;
          }
          color = 'decision';
          action = 'link_candidate';
          matchedPersonId = p.id;
          matchedPersonName = p.full_name_ar || p.full_name_en;
          confidence = conf;
          break;
        }
      }
    }

    // MRZ check-digit failure escalates row to decision/orange
    if (mrz && !mrz.all_checks_valid && color === 'new') {
      color = 'decision';
      reason = `تنبيه تحقق MRZ: ${mrz.warnings.join(' · ')}`;
      confidence = 65;
    }

    // Unaccepted corrections or warnings escalate green rows to decision
    if (corrections.some((cr) => cr.learned_decision !== 'rejected') && color === 'new') {
      color = 'decision';
      reason = `يتطلب مراجعة ${corrections.length} تصحيح مقترح قبل الحفظ`;
    }

    if (dateWarnings.length > 0 && color === 'new') {
      color = 'decision';
      reason = dateWarnings.join(' · ');
    }

    if (errors.length > 0) {
      color = 'error';
      action = 'skip';
      reason = errors.join(' · ');
      confidence = 0;
    }

    rows.push({
      id: `row_${idx + 1}`,
      color,
      included: color !== 'error',
      action,
      reason,
      confidence,
      matched_person_id: matchedPersonId,
      matched_person_name: matchedPersonName,
      matched_entity_id: matchedEntityId,
      entity_suggestion: entitySuggestion,
      passport_mismatch_alert: passportMismatchAlert,
      date_warnings: dateWarnings,
      errors,
      corrections,
      data: {
        full_name_ar: nameArOrig,
        full_name_ar_original: nameArOrig,
        full_name_en: nameEnOrig,
        passport_number: passportOrig,
        passport_number_original: passportOrig,
        nationality: (c.nationality || '').trim(),
        date_of_birth: dobIso || (c.date_of_birth || '').trim(),
        gender: (c.gender || '').trim(),
        passport_expiry: expiryIso || (c.passport_expiry || '').trim(),
        place_of_birth: (c.place_of_birth || '').trim(),
        occupation: (c.occupation || '').trim(),
        phone: (c.phone || '').trim(),
        entity_name: entityNameOrig,
        event_type: (c.event_type || (rawItemId ? 'وارد مستند' : 'حدث مسجل')).trim(),
        event_date: eventDateIso,
        reference_number: refOrig,
        trip_name: (c.trip_name || '').trim(),
        status: (c.status || 'قيد المتابعة').trim(),
        description: (c.description || '').trim(),
      },
    });
  }

  // Cross-file check: compare against other raw items with same reference number
  if (rawItemId && seenRefsInFile.size > 0) {
    const otherRaws = db
      .prepare('SELECT id, original_filename, extracted_text FROM raw_items WHERE id != ? LIMIT 100')
      .all(rawItemId) as Array<{id: string; original_filename: string; extracted_text: string}>;
    for (const ref of seenRefsInFile) {
      if (ref.length < 3) continue;
      for (const oraw of otherRaws) {
        if (normalizeReference(oraw.extracted_text).includes(ref)) {
          crossFileNotes.push(`يرتبط هذا الملف بالملف الخام «${oraw.original_filename}» عبر نفس المرجع (${ref}).`);
        }
      }
    }
  }

  const summary = {
    new_persons: rows.filter((r) => r.action === 'create_person_and_event' && r.color !== 'error').length,
    events: rows.filter((r) => r.color !== 'error').length,
    existing_links: rows.filter((r) => r.color === 'existing').length,
    suggested_links: rows.filter((r) => r.action === 'link_candidate' || r.corrections.length > 0).length,
    corrections: rows.reduce((acc, r) => acc + r.corrections.length, 0),
    errors: rows.filter((r) => r.color === 'error').length,
    total_rows: rows.length,
  };

  let sourceFilename = '';
  if (rawItemId) {
    const fRow = db.prepare('SELECT original_filename FROM raw_items WHERE id = ?').get(rawItemId) as
      | {original_filename: string}
      | undefined;
    sourceFilename = fRow?.original_filename || '';
  }
  const suggestedCategory = suggestDocumentCategory(fullText, rows, mrz, sourceFilename);
  const formType = detectDocumentFormType(sourceFilename, fullText, mrz);

  return {
    source_kind: sourceKind,
    ocr_engine: ocrEngine,
    form_type: formType,
    needs_client_ocr: needsClientOcr,
    suggested_category: suggestedCategory,
    summary,
    rows,
    mrz,
    highlights,
    cross_file_notes: Array.from(new Set(crossFileNotes)),
  };
}

export function computeDraftSummary(rows: ReviewRow[]): ReviewDraft['summary'] {
  return {
    new_persons: rows.filter((r) => r.action === 'create_person_and_event' && r.color !== 'error').length,
    events: rows.filter((r) => r.color !== 'error').length,
    existing_links: rows.filter((r) => r.color === 'existing').length,
    suggested_links: rows.filter((r) => r.action === 'link_candidate' || r.corrections.length > 0).length,
    corrections: rows.reduce((acc, r) => acc + r.corrections.length, 0),
    errors: rows.filter((r) => r.color === 'error').length,
    total_rows: rows.length,
  };
}

export function isRowCleanForAutoCommit(row: ReviewRow, draft: ReviewDraft): boolean {
  if (draft.needs_client_ocr) return false;
  if (draft.mrz && draft.mrz.found && !draft.mrz.all_checks_valid) return false;
  if (!row.included) return false;
  if (row.color !== 'new' && row.color !== 'existing') return false;
  if (row.action !== 'create_person_and_event' && row.action !== 'add_event_to_existing') return false;
  if ((row.errors || []).length > 0) return false;
  if ((row.date_warnings || []).length > 0) return false;
  if ((row.corrections || []).length > 0) return false;
  if (row.passport_mismatch_alert) return false;

  const d = row.data;
  const hasName = Boolean((d.full_name_ar || '').trim() || (d.full_name_en || '').trim());
  const hasIdentifier = Boolean(
    (d.passport_number || '').trim() ||
      (d.reference_number || '').trim() ||
      ((d.event_date || '').trim() && /^\d{4}-\d{2}-\d{2}$/.test(d.event_date.trim()))
  );
  return hasName && hasIdentifier;
}

export interface CommitReviewResult {
  created_persons: number;
  created_events: number;
  created_entities: number;
  linked_existing: number;
  status: 'processed' | 'needs_review';
}

export function commitReviewRows(
  rawItemId: string,
  rows: ReviewRow[],
  targetCategory: string,
  actorUserId: string | null,
  actorUsername: string,
  deviceName: string,
  options?: {
    remainingRows?: ReviewRow[];
    draft?: ReviewDraft;
    isAutoCommit?: boolean;
  }
): CommitReviewResult {
  const db = getDb();
  const rawItem = db.prepare('SELECT * FROM raw_items WHERE id = ?').get(rawItemId) as Record<string, unknown> | undefined;
  if (!rawItem) throw new Error('الملف الخام غير موجود');

  const includedRows = rows.filter((r) => r && r.included && r.action !== 'skip');
  if (includedRows.length === 0) {
    throw new Error('لا توجد صفوف محددة للاعتماد');
  }

  const ts = nowIso();
  const dev = deviceName || DEVICE_NAME;
  const rawId = String(rawItem.id);
  const remainingRows = options?.remainingRows || [];
  const isPartial = remainingRows.length > 0;
  const isAuto = Boolean(options?.isAutoCommit);

  let createdPersons = 0;
  let createdEvents = 0;
  let createdEntities = 0;
  let linkedExisting = 0;
  const linkedPersonIdsForMemo: string[] = [];
  let memoRef = '';
  let memoEntityId: string | null = null;
  let memoEntityName = '';
  let memoDate = '';

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of includedRows) {
      const d = row.data;
      if (!d) continue;

      // Resolve or create entity
      let entityId: string | null = row.matched_entity_id || null;
      const entityName = (d.entity_name || String(rawItem.sender_entity_name || '')).trim();
      if (!entityId && entityName) {
        const normEnt = normalizeArabic(entityName);
        const foundEnt = db.prepare('SELECT id, raw_source_ids_json FROM entities WHERE normalized_name = ? LIMIT 1').get(normEnt) as
          | {id: string; raw_source_ids_json: string}
          | undefined;
        if (foundEnt) {
          entityId = foundEnt.id;
          db.prepare('UPDATE entities SET raw_source_ids_json = ?, updated_at = ? WHERE id = ?').run(
            appendUniqueId(foundEnt.raw_source_ids_json, rawId),
            ts,
            entityId
          );
        } else {
          entityId = newId();
          db.prepare(`
            INSERT INTO entities (id, name, normalized_name, aliases_json, entity_type, contact_info, notes, raw_source_ids_json, created_at, updated_at, device_name, version)
            VALUES (?, ?, ?, '[]', 'جهة واردة', '', '', ?, ?, ?, ?, 1)
          `).run(entityId, entityName, normEnt, JSON.stringify([rawId]), ts, ts, dev);
          createdEntities++;
        }
      }

      // Resolve or create person
      let personId: string | null = null;
      if ((row.action === 'add_event_to_existing' || row.action === 'link_candidate') && row.matched_person_id) {
        const exP = db.prepare('SELECT id, raw_source_ids_json FROM persons WHERE id = ?').get(row.matched_person_id) as
          | {id: string; raw_source_ids_json: string}
          | undefined;
        if (exP) {
          personId = exP.id;
          db.prepare('UPDATE persons SET raw_source_ids_json = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
            appendUniqueId(exP.raw_source_ids_json, rawId),
            ts,
            personId
          );
          linkedExisting++;
        }
      }

      if (!personId) {
        const normPass = normalizePassport(d.passport_number || '');
        if (normPass) {
          const exByPass = db.prepare('SELECT id, raw_source_ids_json FROM persons WHERE normalized_passport = ? LIMIT 1').get(normPass) as
            | {id: string; raw_source_ids_json: string}
            | undefined;
          if (exByPass) {
            personId = exByPass.id;
            db.prepare('UPDATE persons SET raw_source_ids_json = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
              appendUniqueId(exByPass.raw_source_ids_json, rawId),
              ts,
              personId
            );
            linkedExisting++;
          }
        }
      }

      if (!personId) {
        personId = newId();
        db.prepare(`
          INSERT INTO persons (
            id, full_name_ar, full_name_ar_original, normalized_name_ar, full_name_en, normalized_name_en,
            passport_number, passport_number_original, normalized_passport, nationality, date_of_birth,
            gender, passport_expiry, place_of_birth, occupation, phone, notes, raw_source_ids_json, created_at, updated_at, device_name, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 1)
        `).run(
          personId,
          d.full_name_ar || '',
          d.full_name_ar_original || d.full_name_ar || '',
          normalizeArabic(d.full_name_ar || ''),
          d.full_name_en || '',
          normalizeEnglish(d.full_name_en || ''),
          d.passport_number || '',
          d.passport_number_original || d.passport_number || '',
          normalizePassport(d.passport_number || ''),
          d.nationality || '',
          d.date_of_birth || '',
          d.gender || '',
          d.passport_expiry || '',
          d.place_of_birth || '',
          d.occupation || '',
          d.phone || '',
          JSON.stringify([rawId]),
          ts,
          ts,
          dev
        );
        createdPersons++;
      }

      // Create linked event
      const evId = newId();
      const evDate = d.event_date && /^\d{4}-\d{2}-\d{2}$/.test(d.event_date) ? d.event_date : ts.slice(0, 10);
      db.prepare(`
        INSERT INTO events (
          id, person_id, entity_id, event_type, event_date, reference_number, normalized_reference,
          trip_name, status, description, raw_source_ids_json, created_at, updated_at, device_name, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        evId,
        personId,
        entityId,
        targetCategory && (!d.event_type || d.event_type === 'وارد مستند' || d.event_type === 'حدث مسجل')
          ? targetCategory
          : d.event_type || targetCategory || 'وارد مستند',
        evDate,
        d.reference_number || '',
        normalizeReference(d.reference_number || ''),
        d.trip_name || '',
        d.status || 'قيد المتابعة',
        d.description || '',
        JSON.stringify([rawId]),
        ts,
        ts,
        dev
      );
      createdEvents++;

      // Link attachment to event & raw file
      db.prepare(`
        INSERT INTO attachments (id, title, person_id, event_id, raw_item_id, file_type, notes, created_at, updated_at, device_name, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
      `).run(
        newId(),
        `أصل الوارد: ${rawItem.original_filename}`,
        personId,
        evId,
        rawId,
        String(rawItem.file_extension || 'ملف'),
        isAuto ? 'مربوط تلقائياً (بيانات سليمة بدون ملاحظات)' : 'مربوط تلقائياً من شاشة المراجعة',
        ts,
        ts,
        dev
      );
      // Track person for automatic memo/letter linking
      if (personId && !linkedPersonIdsForMemo.includes(personId)) {
        linkedPersonIdsForMemo.push(personId);
      }
      if (!memoRef && d.reference_number) memoRef = d.reference_number;
      if (!memoEntityId && entityId) {
        memoEntityId = entityId;
        memoEntityName = entityName;
      }
      if (!memoDate && evDate) memoDate = evDate;
    }

    // Auto-create or update linked memo/letter/form record when source is a document/memo/PDF/DOCX/image
    const extLower = String(rawItem.file_extension || '').toLowerCase();
    const origNameStr = String(rawItem.original_filename || '');
    const draftObj = options?.draft || parseJsonSafe<Partial<ReviewDraft>>(String(rawItem.review_draft_json || '{}'), {});
    const isDocLike =
      ['.pdf', '.docx', '.doc', '.txt', '.jpg', '.jpeg', '.png'].includes(extLower) ||
      targetCategory === 'التصاريح والمذكرات والخطابات' ||
      targetCategory === 'اكتساب الجنسية' ||
      targetCategory === 'طلبات الزواج' ||
      /مذكر|مذكرة|خطاب|محضر|استمارة|طلب|تصريح|تزوير/.test(origNameStr);

    if (isDocLike && linkedPersonIdsForMemo.length > 0) {
      const existingMemo = db
        .prepare('SELECT id, linked_person_ids_json FROM memos WHERE raw_item_id = ? AND deleted_at IS NULL LIMIT 1')
        .get(rawId) as {id: string; linked_person_ids_json: string} | undefined;
      const memoType = draftObj.form_type || targetCategory || 'مذكرة';
      const direction = origNameStr.includes('صادر') ? 'صادر' : 'وارد';
      if (existingMemo) {
        const mergedIds = Array.from(
          new Set([...parseJsonSafe<string[]>(existingMemo.linked_person_ids_json, []), ...linkedPersonIdsForMemo])
        );
        db.prepare(`
          UPDATE memos SET linked_person_ids_json = ?, updated_at = ?, version = version + 1 WHERE id = ?
        `).run(JSON.stringify(mergedIds), ts, existingMemo.id);
      } else {
        const rawTextStr = String(rawItem.extracted_text || '');
        db.prepare(`
          INSERT INTO memos (
            id, title, memo_type, reference_number, normalized_reference, memo_date, direction,
            entity_id, entity_name, status, summary, arabic_text, english_text, notes,
            raw_item_id, linked_person_ids_json, created_at, updated_at, device_name, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'قيد المتابعة', ?, ?, ?, '', ?, ?, ?, ?, ?, 1)
        `).run(
          newId(),
          origNameStr.replace(/\.[^.]+$/, '') || origNameStr,
          memoType,
          memoRef,
          normalizeReference(memoRef),
          memoDate || ts.slice(0, 10),
          direction,
          memoEntityId,
          memoEntityName || String(rawItem.sender_entity_name || ''),
          rawTextStr.slice(0, 280),
          draftObj.arabic_text || '',
          draftObj.english_text || '',
          rawId,
          JSON.stringify(linkedPersonIdsForMemo),
          ts,
          ts,
          dev
        );
      }
    }

    const nextStatus: 'processed' | 'needs_review' = isPartial ? 'needs_review' : 'processed';
    const catTag = targetCategory ? ` (${targetCategory})` : '';
    const note = isPartial
      ? `تم اعتماد ${includedRows.length} صف سليم تلقائياً${catTag} وبقي ${remainingRows.length} صف للمراجعة`
      : isAuto
      ? `تم الاعتماد التلقائي بالكامل${catTag}: ${createdPersons} شخص جديد، ${linkedExisting} ربط موجود، ${createdEvents} حدث`
      : `تمت المعالجة والاعتماد${catTag}: ${createdPersons} شخص جديد، ${linkedExisting} ربط موجود، ${createdEvents} حدث`;

    if (options?.draft) {
      const updatedDraft: ReviewDraft = {
        ...options.draft,
        rows: isPartial ? remainingRows : options.draft.rows,
        summary: computeDraftSummary(isPartial ? remainingRows : options.draft.rows),
        auto_commit_mode: isPartial ? 'partial' : 'full',
        auto_committed_count: includedRows.length,
        remaining_for_review: remainingRows.length,
      };
      db.prepare(`
        UPDATE raw_items
        SET status = ?, review_draft_json = ?, processing_notes = ?, updated_at = ?, version = version + 1
        WHERE id = ?
      `).run(nextStatus, JSON.stringify(updatedDraft), note, ts, rawId);
    } else {
      db.prepare(`
        UPDATE raw_items
        SET status = ?, processing_notes = ?, updated_at = ?, version = version + 1
        WHERE id = ?
      `).run(nextStatus, note, ts, rawId);
    }

    db.exec('COMMIT');

    writeAuditLog(
      actorUserId,
      actorUsername,
      isAuto ? 'auto_commit' : 'review_commit',
      'raw_items',
      rawId,
      `${isAuto ? 'اعتماد تلقائي' : 'اعتماد مراجعة'} للملف ${rawItem.original_filename}: ${createdPersons} شخص، ${createdEvents} حدث، ${linkedExisting} ربط${isPartial ? ` (متبقي للمراجعة: ${remainingRows.length})` : ''}`,
      {createdPersons, createdEvents, createdEntities, linkedExisting, remainingForReview: remainingRows.length},
      dev
    );

    return {
      created_persons: createdPersons,
      created_events: createdEvents,
      created_entities: createdEntities,
      linked_existing: linkedExisting,
      status: nextStatus,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function trySelectiveAutoCommit(
  rawItemId: string,
  draft: ReviewDraft,
  duplicateOfId: string | null | undefined,
  deviceName: string
): ReviewDraft {
  const autoEnabled = Boolean(getSystemSetting<boolean>('auto_commit_clean_files', true));
  if (!autoEnabled || duplicateOfId || draft.needs_client_ocr || draft.rows.length === 0) {
    return draft;
  }

  const cleanRows = draft.rows.filter((r) => isRowCleanForAutoCommit(r, draft));
  if (cleanRows.length === 0) {
    return {...draft, auto_commit_mode: 'none', auto_committed_count: 0, remaining_for_review: draft.rows.length};
  }
  const flaggedRows = draft.rows.filter((r) => !isRowCleanForAutoCommit(r, draft));
  const targetCategory = draft.suggested_category?.category || '';

  try {
    commitReviewRows(rawItemId, cleanRows, targetCategory, null, 'الاعتماد التلقائي', deviceName, {
      remainingRows: flaggedRows,
      draft,
      isAutoCommit: true,
    });
    return {
      ...draft,
      rows: flaggedRows.length > 0 ? flaggedRows : draft.rows,
      summary: computeDraftSummary(flaggedRows.length > 0 ? flaggedRows : draft.rows),
      auto_commit_mode: flaggedRows.length > 0 ? 'partial' : 'full',
      auto_committed_count: cleanRows.length,
      remaining_for_review: flaggedRows.length,
    };
  } catch {
    return draft;
  }
}

export async function processRawItem(rawItemId: string): Promise<{draft: ReviewDraft; extractedText: string; status: string}> {
  const db = getDb();
  const item = db.prepare('SELECT * FROM raw_items WHERE id = ?').get(rawItemId) as {
    id: string;
    original_filename: string;
    relative_path: string;
    mime_type: string;
    file_extension: string;
    sender_entity_name: string;
    duplicate_of_id?: string | null;
    device_name?: string;
  } | undefined;

  if (!item) throw new Error('الملف الخام غير موجود');

  db.prepare("UPDATE raw_items SET status = 'processing', updated_at = ? WHERE id = ?").run(nowIso(), rawItemId);

  const absPath = resolveVaultFile(item.relative_path);
  if (!absPath || !fs.existsSync(absPath)) {
    db.prepare("UPDATE raw_items SET status = 'needs_review', processing_notes = ?, updated_at = ? WHERE id = ?").run(
      'تعذر العثور على الملف الأصلي داخل المخزن',
      nowIso(),
      rawItemId
    );
    throw new Error('تعذر العثور على الملف داخل المخزن');
  }

  const ext = (item.file_extension || '').toLowerCase();
  const mime = (item.mime_type || '').toLowerCase();
  let extractedText = '';
  let draft: ReviewDraft;

  try {
    if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
      const buf = fs.readFileSync(absPath);
      const wb =
        ext === '.csv'
          ? XLSX.read(buf.toString('utf8').replace(/^\uFEFF/, ''), {type: 'string', raw: true})
          : XLSX.read(buf, {type: 'buffer', cellDates: false});
      const extracted = extractWorkbookRecords(wb, ext === '.csv');
      extractedText = extracted.rawText;
      const tabularCandidates = parseTabularRecords(extracted.records);
      const freeformCandidates =
        extracted.freeformLines.length > 0
          ? parseFreeTextIntoCandidates(extracted.freeformLines.join('\n'))
          : [];
      const candidates = [...tabularCandidates, ...freeformCandidates];
      draft = buildReviewDraft(
        candidates,
        ext === '.csv' ? 'csv' : 'excel',
        item.sender_entity_name,
        null,
        null,
        'none',
        false,
        rawItemId,
        extractedText
      );
    } else if (ext === '.docx') {
      const result = await mammoth.extractRawText({path: absPath});
      extractedText = result.value || '';
      const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
      const highlights = extractStructuredHighlights(extractedText, existingEntities);
      const mrz = parseMrzFromText(extractedText);
      const candidates = parseFreeTextIntoCandidates(extractedText);
      draft = buildReviewDraft(candidates, 'docx', item.sender_entity_name, mrz, highlights, 'none', false, rawItemId, extractedText);
    } else if (ext === '.txt' || ext === '.md') {
      extractedText = fs.readFileSync(absPath, 'utf8');
      const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
      const highlights = extractStructuredHighlights(extractedText, existingEntities);
      const mrz = parseMrzFromText(extractedText);
      const candidates = parseFreeTextIntoCandidates(extractedText);
      draft = buildReviewDraft(candidates, 'text', item.sender_entity_name, mrz, highlights, 'none', false, rawItemId, extractedText);
    } else if (ext === '.pdf' || mime === 'application/pdf') {
      // Attempt text extraction via pdfjs-dist legacy build
      let pdfText = '';
      try {
        const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const data = new Uint8Array(fs.readFileSync(absPath));
        const loadingTask = pdfjsLib.getDocument({data, useSystemFonts: true, verbosity: 0});
        const pdfDoc = await loadingTask.promise;
        for (let p = 1; p <= Math.min(pdfDoc.numPages, 25); p++) {
          const page = await pdfDoc.getPage(p);
          const content = await page.getTextContent();
          const strings = content.items.map((it) => ('str' in it ? it.str : '')).join(' ');
          pdfText += strings + '\n';
        }
      } catch {
        pdfText = '';
      }

      if (pdfText.trim().length > 25) {
        extractedText = pdfText.trim();
        const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
        const highlights = extractStructuredHighlights(extractedText, existingEntities);
        const mrz = parseMrzFromText(extractedText);
        const candidates = parseFreeTextIntoCandidates(extractedText);
        draft = buildReviewDraft(candidates, 'pdf_text', item.sender_entity_name, mrz, highlights, 'none', false, rawItemId, extractedText);
      } else {
        // Scanned PDF (image-only) -> split into PNG pages & run sequential Arabic-then-English CLI OCR when available
        const pdfOcr = await runScannedPdfOcrCli(absPath);
        if (pdfOcr && pdfOcr.text.trim()) {
          extractedText = pdfOcr.text;
          const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
          const highlights = extractStructuredHighlights(extractedText, existingEntities);
          const mrz = parseMrzFromText(pdfOcr.mrzText || pdfOcr.englishText || extractedText);
          const candidates = parseFreeTextIntoCandidates(`${pdfOcr.arabicText}\n${pdfOcr.englishText}`);
          draft = buildReviewDraft(candidates, 'pdf_scanned', item.sender_entity_name, mrz, highlights, 'tesseract_cli', false, rawItemId, extractedText);
          draft.ocr_mode = 'dual_sequential';
          draft.arabic_text = pdfOcr.arabicText;
          draft.english_text = pdfOcr.englishText;
          draft.pages_info = pdfOcr.pagesInfo;
          draft.pdf_pages_count = pdfOcr.pagesInfo.length;
          db.prepare('UPDATE raw_items SET ocr_words_json = ?, mrz_json = ? WHERE id = ?').run(
            JSON.stringify(pdfOcr.words),
            JSON.stringify(mrz || {}),
            rawItemId
          );
        } else {
          // Pre-render PDF pages to PNGs via Ghostscript / pdftoppm so browser can OCR each page cleanly (Arabic then English)
          const pageDir = path.join(WORKING_DIR, 'pdf_pages', rawItemId);
          const renderedPages = await renderPdfPagesToImages(absPath, pageDir, 10, 180);
          extractedText = '';
          draft = buildReviewDraft([], 'pdf_scanned', item.sender_entity_name, null, null, 'browser_tesseract', true, rawItemId, '');
          draft.ocr_mode = 'dual_sequential';
          draft.pdf_pages_count = renderedPages.length;
        }
      }
    } else if (mime.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
      const cliRes = await runTesseractCli(absPath);
      if (cliRes && cliRes.text.trim()) {
        extractedText = cliRes.text;
        const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
        const highlights = extractStructuredHighlights(extractedText, existingEntities);
        const mrz = parseMrzFromText(cliRes.mrzText || cliRes.englishText || extractedText);
        const candidates = parseFreeTextIntoCandidates(`${cliRes.arabicText}\n${cliRes.englishText}`);
        draft = buildReviewDraft(candidates, 'image_ocr', item.sender_entity_name, mrz, highlights, 'tesseract_cli', false, rawItemId, extractedText);
        draft.ocr_mode = 'dual_sequential';
        draft.arabic_text = cliRes.arabicText;
        draft.english_text = cliRes.englishText;
        db.prepare('UPDATE raw_items SET ocr_words_json = ?, mrz_json = ? WHERE id = ?').run(
          JSON.stringify(cliRes.words),
          JSON.stringify(mrz || {}),
          rawItemId
        );
      } else {
        // Fallback to local in-browser dual-pass Tesseract.js OCR with image preprocessing
        extractedText = '';
        draft = buildReviewDraft([], 'image_ocr', item.sender_entity_name, null, null, 'browser_tesseract', true, rawItemId, '');
        draft.ocr_mode = 'dual_sequential';
      }
    } else {
      draft = buildReviewDraft([], 'text', item.sender_entity_name, null, null, 'none', false, rawItemId, extractedText);
    }

    db.prepare(`
      UPDATE raw_items
      SET status = 'needs_review', extracted_text = ?, review_draft_json = ?, mrz_json = ?, processing_notes = ?, updated_at = ?, version = version + 1
      WHERE id = ?
    `).run(
      extractedText,
      JSON.stringify(draft),
      JSON.stringify(draft.mrz || {}),
      draft.needs_client_ocr ? 'بانتظار إكمال OCR المحلي داخل المتصفح أو تثبيت Tesseract على الخادم' : `تم التحليل: ${draft.summary.total_rows} صف مقترح للمراجعة`,
      nowIso(),
      rawItemId
    );

    const finalDraft = trySelectiveAutoCommit(rawItemId, draft, item.duplicate_of_id, item.device_name || DEVICE_NAME);
    const updatedRow = db.prepare('SELECT status FROM raw_items WHERE id = ?').get(rawItemId) as {status: string} | undefined;
    return {draft: finalDraft, extractedText, status: updatedRow?.status || 'needs_review'};
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'خطأ أثناء المعالجة';
    db.prepare("UPDATE raw_items SET status = 'needs_review', processing_notes = ?, updated_at = ? WHERE id = ?").run(
      `فشلت المعالجة وبقي الأصل محفوظاً: ${msg}`,
      nowIso(),
      rawItemId
    );
    throw err;
  }
}

export function applyClientOcrResult(
  rawItemId: string,
  text: string,
  words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>,
  engine: 'browser_tesseract' | 'tesseract_cli' = 'browser_tesseract',
  mrzOverrideText?: string,
  extra?: {
    arabicText?: string;
    englishText?: string;
    pagesInfo?: PdfPageOcrSummary[];
    ocrMode?: 'dual_sequential' | 'single';
  }
): {draft: ReviewDraft; mrz: MrzParseResult | null; highlights: ExtractedEntities; status: string} {
  const db = getDb();
  const item = db
    .prepare('SELECT id, file_extension, sender_entity_name, duplicate_of_id, device_name FROM raw_items WHERE id = ?')
    .get(rawItemId) as {
    id: string;
    file_extension?: string;
    sender_entity_name: string;
    duplicate_of_id?: string | null;
    device_name?: string;
  } | undefined;
  if (!item) throw new Error('الملف الخام غير موجود');

  const isPdf = (item.file_extension || '').toLowerCase() === '.pdf';
  const arText = extra?.arabicText ? cleanArabicOcrLines(extra.arabicText) : '';
  const enText = extra?.englishText ? cleanEnglishOcrLines(extra.englishText) : '';
  const combinedForParse = [arText, enText, mrzOverrideText || '', text].filter(Boolean).join('\n');
  const displayText = arText || enText ? mergeDualLanguageText(arText, enText, mrzOverrideText) : text;

  const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
  const mrz = parseMrzFromText(mrzOverrideText || enText || text);
  const highlights = extractStructuredHighlights(combinedForParse, existingEntities);
  const candidates = parseFreeTextIntoCandidates(combinedForParse);
  const draft = buildReviewDraft(
    candidates,
    isPdf ? 'pdf_scanned' : 'image_ocr',
    item.sender_entity_name,
    mrz,
    highlights,
    engine,
    false,
    rawItemId,
    displayText
  );
  draft.ocr_mode = extra?.ocrMode || (arText || enText ? 'dual_sequential' : 'single');
  if (arText) draft.arabic_text = arText;
  if (enText) draft.english_text = enText;
  if (extra?.pagesInfo?.length) {
    draft.pages_info = extra.pagesInfo;
    draft.pdf_pages_count = extra.pagesInfo.length;
  }

  db.prepare(`
    UPDATE raw_items
    SET extracted_text = ?, ocr_words_json = ?, mrz_json = ?, review_draft_json = ?, status = 'needs_review',
        processing_notes = ?, updated_at = ?, version = version + 1
    WHERE id = ?
  `).run(
    displayText,
    JSON.stringify(words || []),
    JSON.stringify(mrz || {}),
    JSON.stringify(draft),
    mrz
      ? mrz.all_checks_valid
        ? 'تم استخراج MRZ والتحقق بنجاح'
        : 'تم استخراج MRZ مع تنبيه تحقق'
      : `تمت القراءة الضوئية (${extra?.pagesInfo?.length ? `${extra.pagesInfo.length} صفحة` : `${words?.length || 0} كلمة`})`,
    nowIso(),
    rawItemId
  );

  const finalDraft = trySelectiveAutoCommit(rawItemId, draft, item.duplicate_of_id, item.device_name || DEVICE_NAME);
  const updatedRow = db.prepare('SELECT status FROM raw_items WHERE id = ?').get(rawItemId) as {status: string} | undefined;

  return {draft: finalDraft, mrz, highlights, status: updatedRow?.status || 'needs_review'};
}

export function parseJsonRawItem<T>(val: string | null | undefined, fallback: T): T {
  return parseJsonSafe<T>(val, fallback);
}
