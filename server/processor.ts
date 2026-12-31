import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import {getDb, newId, nowIso, RAW_VAULT_DIR, WORKING_DIR, DEVICE_NAME, parseJsonSafe} from './db.ts';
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

export interface ReviewDraft {
  source_kind: 'excel' | 'csv' | 'docx' | 'pdf_text' | 'image_ocr' | 'pdf_scanned' | 'text';
  ocr_engine?: 'tesseract_cli' | 'browser_tesseract' | 'none';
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
}

export const DOCUMENT_CATEGORIES = [
  'طلبات الزواج',
  'التأشيرات',
  'تأشيرات اليمنيين',
  'الإقامات',
  'الجوازات والوثائق',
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
    arKeywords: ['إقامة', 'اقامة', 'تجديد إقامة', 'تجديد اقامه', 'نقل كفالة', 'كفيل', 'مقيم', 'تصريح إقامة', 'هوية مقيم', 'كرت إقامة', 'إقامة عمل', 'إقامة دراسية', 'مقيمين'],
    enKeywords: ['residency', 'residence', 'resident', 'iqama', 'sponsor', 'stay permit', 'work permit'],
  },
  {
    category: 'مكاتب النقل',
    arKeywords: ['مكتب نقل', 'مكاتب النقل', 'شركة نقل', 'نقل بري', 'نقل جماعي', 'حافلة', 'باص', 'باصات', 'سائق', 'رحلة برية', 'تذكرة باص', 'موقف باصات', 'ركاب باص', 'شركة سفريات', 'مكتب سفريات', 'سفريات', 'للسفريات', 'مباينة', 'نقل ركاب'],
    enKeywords: ['transport office', 'bus', 'coach', 'land transport', 'bus company', 'carrier', 'driver', 'travel agency'],
  },
  {
    category: 'المخالفات والترحيل والبلاغات',
    arKeywords: ['مخالفة', 'مخالفين', 'ترحيل', 'مرحل', 'إبعاد', 'ابعاد', 'بلاغ', 'منع سفر', 'قائمة منع', 'تعميم', 'ضبط', 'محضر', 'تحري', 'توقيف', 'متهم', 'غرامة', 'تسلل', 'مطلوب', 'محتجز', 'محتجزة'],
    enKeywords: ['violation', 'deport', 'deportation', 'ban', 'watchlist', 'arrest', 'fine', 'alert', 'report', 'blacklist'],
  },
  {
    category: 'حركة المنافذ والرحلات',
    arKeywords: ['رحلة', 'مطار', 'منفذ', 'وصول', 'مغادرة', 'دخول', 'خروج', 'كشف ركاب', 'كشف المسافرين', 'مسافرين', 'ركاب', 'طيران', 'ميناء', 'باخرة', 'عبور منفذ'],
    enKeywords: ['flight', 'airport', 'port', 'arrival', 'departure', 'manifest', 'passenger', 'boarding', 'travel'],
  },
  {
    category: 'الجوازات والوثائق',
    arKeywords: ['جواز سفر', 'جوازات', 'جواز', 'تجديد جواز', 'إصدار جواز', 'اصدار جواز', 'بدل فاقد', 'بدل تالف', 'وثيقة سفر', 'تذكرة مرور', 'صلاحية الجواز', 'صفحة البيانات'],
    enKeywords: ['passport', 'travel document', 'mrz', 'reissue', 'lost passport', 'renewal'],
  },
  {
    category: 'مكاتبات ومذكرات عامة',
    arKeywords: ['مذكرة', 'خطاب', 'كتاب', 'إحالة', 'احالة', 'توجيه', 'طلب', 'كشف', 'بيان', 'تعليمات', 'موضوع'],
    enKeywords: ['memo', 'letter', 'correspondence', 'notice', 'subject'],
  },
];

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

export async function runTesseractCli(imagePath: string): Promise<{text: string; words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>} | null> {
  const status = await checkTesseractCli();
  if (!status.available) return null;
  const resolved = path.resolve(imagePath);
  const langArg = status.langs.includes('ara') && status.langs.includes('eng') ? 'ara+eng' : status.langs.includes('ara') ? 'ara' : status.langs.includes('eng') ? 'eng' : 'eng';
  try {
    const {stdout} = await execFileAsync('tesseract', [resolved, 'stdout', '-l', langArg, 'tsv'], {
      timeout: 60000,
      maxBuffer: 15 * 1024 * 1024,
    });
    const lines = stdout.split(/\r?\n/);
    const words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}> = [];
    const textParts: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split('\t');
      if (cols.length < 12) continue;
      const level = Number(cols[0]);
      if (level !== 5) continue;
      const left = Number(cols[6]);
      const top = Number(cols[7]);
      const width = Number(cols[8]);
      const height = Number(cols[9]);
      const conf = Number(cols[10]);
      const word = cols.slice(11).join('\t').trim();
      if (!word) continue;
      words.push({text: word, bbox: {x0: left, y0: top, x1: left + width, y1: top + height}, conf});
      textParts.push(word);
    }
    // Also grab plain text preserving line breaks
    const {stdout: plainText} = await execFileAsync('tesseract', [resolved, 'stdout', '-l', langArg], {
      timeout: 60000,
      maxBuffer: 15 * 1024 * 1024,
    });
    return {text: plainText || textParts.join(' '), words};
  } catch {
    return null;
  }
}

export async function runScannedPdfOcrCli(pdfPath: string): Promise<{text: string; words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}>} | null> {
  const tessStatus = await checkTesseractCli();
  if (!tessStatus.available) return null;
  const tmpDir = fs.mkdtempSync(path.join(WORKING_DIR, 'pdfocr_'));
  try {
    const outPrefix = path.join(tmpDir, 'page');
    // Render up to first 5 pages at 250 DPI using pdftoppm (poppler-utils)
    await execFileAsync('pdftoppm', ['-png', '-r', '250', '-f', '1', '-l', '5', path.resolve(pdfPath), outPrefix], {
      timeout: 90000,
    });
    const pageFiles = fs
      .readdirSync(tmpDir)
      .filter((f) => f.endsWith('.png'))
      .sort()
      .map((f) => path.join(tmpDir, f));
    if (pageFiles.length === 0) return null;

    const texts: string[] = [];
    const words: Array<{text: string; bbox: {x0: number; y0: number; x1: number; y1: number}; conf: number}> = [];
    for (const pf of pageFiles) {
      const r = await runTesseractCli(pf);
      if (r) {
        if (r.text.trim()) texts.push(r.text.trim());
        if (words.length < 1000) words.push(...r.words);
      }
    }
    const merged = texts.join('\n\n').trim();
    return merged ? {text: merged, words} : null;
  } catch {
    // pdftoppm not installed or failed -> caller falls back to needs_client_ocr cleanly
    return null;
  } finally {
    try {
      fs.rmSync(tmpDir, {recursive: true, force: true});
    } catch {
      // ignore cleanup errors
    }
  }
}

export function sanitizeOriginalFilename(name: string): string {
  const base = path.basename(name || 'document');
  // Preserve Arabic & Latin letters, numbers, dots, dashes, underscores
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 140) || 'file.bin';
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
  const stem = path.basename(safeName, ext);
  const timestampTag = `${yyyy}${mm}${dd}_${hh}${min}${ss}_${ms}`;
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

function pickColumn(row: Record<string, unknown>, candidates: string[]): string {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const nc = normalizeArabic(cand).toLowerCase();
    for (const k of keys) {
      const nk = normalizeArabic(k).toLowerCase();
      if (nk === nc || nk.includes(nc)) {
        const v = row[k];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          return String(v).trim();
        }
      }
    }
  }
  return '';
}

function parseTabularRecords(records: Array<Record<string, unknown>>): Array<Partial<ReviewRow['data']>> {
  return records
    .map((r) => ({
      full_name_ar: pickColumn(r, ['الاسم العربي', 'الاسم الكامل', 'الاسم', 'اسم الشخص', 'name_ar', 'arabic_name', 'full_name_ar']),
      full_name_en: pickColumn(r, ['الاسم الانجليزي', 'الاسم بالانجليزية', 'english_name', 'name_en', 'full_name_en', 'name', 'passenger']),
      passport_number: pickColumn(r, ['رقم الجواز', 'الجواز', 'جواز السفر', 'passport', 'passport_number', 'passport_no', 'doc_no']),
      nationality: pickColumn(r, ['الجنسية', 'البلد', 'nationality', 'country']),
      date_of_birth: pickColumn(r, ['تاريخ الميلاد', 'الميلاد', 'dob', 'date_of_birth', 'birth_date']),
      gender: pickColumn(r, ['الجنس', 'النوع', 'gender', 'sex']),
      passport_expiry: pickColumn(r, ['تاريخ الانتهاء', 'انتهاء الجواز', 'expiry', 'expiry_date']),
      entity_name: pickColumn(r, ['الجهة', 'المصدر', 'المؤسسة', 'الإدارة', 'entity', 'organization', 'agency', 'source']),
      event_type: pickColumn(r, ['نوع الحدث', 'الإجراء', 'الحدث', 'الموضوع', 'event_type', 'action', 'type']),
      event_date: pickColumn(r, ['تاريخ الحدث', 'التاريخ', 'تاريخ الرحلة', 'event_date', 'date', 'trip_date']),
      reference_number: pickColumn(r, ['رقم المرجع', 'رقم المحضر', 'المرجع', 'المحضر', 'رقم المذكرة', 'reference', 'ref', 'memo_no', 'case_no']),
      trip_name: pickColumn(r, ['الرحلة', 'اسم الرحلة', 'رقم الرحلة', 'trip', 'flight']),
      status: pickColumn(r, ['الحالة', 'status']),
      description: pickColumn(r, ['الوصف', 'التفاصيل', 'الملاحظات', 'ملاحظات', 'notes', 'description']),
    }))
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
    const arMatch = line.match(/^(?:الاسم|المدعو|اسم الشخص|المواطن)\s*[:\-]\s*(.+)/);
    const enMatch = line.match(/^(?:Name|Full Name|English Name)\s*[:\-]\s*(.+)/i);
    const passMatch = line.match(/(?:رقم\s*الجواز|الجواز|Passport(?:\s*No)?)\s*[:\-#]?\s*([A-Z0-9\-]{5,15})/i);
    const natMatch = line.match(/(?:الجنسية|Nationality)\s*[:\-]\s*([^\n,;،]+)/i);
    const dobMatch = line.match(/(?:تاريخ\s*الميلاد|DOB|Birth)\s*[:\-]\s*([0-9٠-٩\/\-.]{6,15})/i);
    const refMatch = line.match(/(?:رقم\s*المحضر|المحضر|مذكرة|مرجع|REF|MEMO)\s*[:\-#]?\s*([A-Z0-9\-\/]{2,24})/i);
    const entityMatch = line.match(/(?:الجهة|المصدر|الإدارة|Entity)\s*[:\-]\s*([^\n,;،]+)/i);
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

    // Corrections (Arabic & dictionary & passport OCR)
    if (nameArOrig) {
      corrections.push(...suggestArabicOcrAndDictionaryCorrections(nameArOrig, 'full_name_ar', dict));
    }
    if (passportOrig) {
      const pCorr = suggestPassportOcrCorrection(passportOrig);
      if (pCorr) corrections.push(pCorr);
    }

    // Date validation & normalization
    let dobIso = '';
    if (c.date_of_birth) {
      const dRes = parseAndValidateDate(c.date_of_birth, {allowFuture: false, label: 'تاريخ الميلاد'});
      if (dRes.valid) {
        dobIso = dRes.iso;
        dateWarnings.push(...dRes.warnings);
        if (dRes.iso !== c.date_of_birth.trim()) {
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
    if (c.passport_expiry) {
      const eRes = parseAndValidateDate(c.passport_expiry, {allowFuture: true, birthDateIso: dobIso || undefined, label: 'تاريخ الانتهاء'});
      if (eRes.valid) {
        expiryIso = eRes.iso;
        dateWarnings.push(...eRes.warnings);
      } else {
        dateWarnings.push(...eRes.warnings);
      }
    }

    let eventDateIso = new Date().toISOString().slice(0, 10);
    if (c.event_date) {
      const evRes = parseAndValidateDate(c.event_date, {allowFuture: false, birthDateIso: dobIso || undefined, label: 'تاريخ الحدث'});
      if (evRes.valid) {
        eventDateIso = evRes.iso;
        dateWarnings.push(...evRes.warnings);
        if (evRes.iso !== c.event_date.trim()) {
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

  return {
    source_kind: sourceKind,
    ocr_engine: ocrEngine,
    needs_client_ocr: needsClientOcr,
    suggested_category: suggestedCategory,
    summary,
    rows,
    mrz,
    highlights,
    cross_file_notes: Array.from(new Set(crossFileNotes)),
  };
}

export async function processRawItem(rawItemId: string): Promise<{draft: ReviewDraft; extractedText: string}> {
  const db = getDb();
  const item = db.prepare('SELECT * FROM raw_items WHERE id = ?').get(rawItemId) as {
    id: string;
    original_filename: string;
    relative_path: string;
    mime_type: string;
    file_extension: string;
    sender_entity_name: string;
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
          ? XLSX.read(buf.toString('utf8').replace(/^\uFEFF/, ''), {type: 'string', cellDates: false})
          : XLSX.read(buf, {type: 'buffer', cellDates: false});
      const firstSheet = wb.SheetNames[0];
      const records = firstSheet ? (XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], {defval: ''}) as Array<Record<string, unknown>>) : [];
      extractedText = records.map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(' | ')).join('\n');
      const candidates = parseTabularRecords(records);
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
        // Scanned PDF (image-only) -> run OCR via pdftoppm + Tesseract CLI when available
        const pdfOcr = await runScannedPdfOcrCli(absPath);
        if (pdfOcr && pdfOcr.text.trim()) {
          extractedText = pdfOcr.text;
          const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
          const highlights = extractStructuredHighlights(extractedText, existingEntities);
          const mrz = parseMrzFromText(extractedText);
          const candidates = parseFreeTextIntoCandidates(extractedText);
          draft = buildReviewDraft(candidates, 'pdf_scanned', item.sender_entity_name, mrz, highlights, 'tesseract_cli', false, rawItemId, extractedText);
          db.prepare('UPDATE raw_items SET ocr_words_json = ?, mrz_json = ? WHERE id = ?').run(
            JSON.stringify(pdfOcr.words),
            JSON.stringify(mrz || {}),
            rawItemId
          );
        } else {
          extractedText = '';
          draft = buildReviewDraft([], 'pdf_scanned', item.sender_entity_name, null, null, 'none', true, rawItemId, '');
        }
      }
    } else if (mime.startsWith('image/') || ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)) {
      const cliRes = await runTesseractCli(absPath);
      if (cliRes && cliRes.text.trim()) {
        extractedText = cliRes.text;
        const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
        const highlights = extractStructuredHighlights(extractedText, existingEntities);
        const mrz = parseMrzFromText(extractedText);
        const candidates = parseFreeTextIntoCandidates(extractedText);
        draft = buildReviewDraft(candidates, 'image_ocr', item.sender_entity_name, mrz, highlights, 'tesseract_cli', false, rawItemId, extractedText);
        db.prepare('UPDATE raw_items SET ocr_words_json = ?, mrz_json = ? WHERE id = ?').run(
          JSON.stringify(cliRes.words),
          JSON.stringify(mrz || {}),
          rawItemId
        );
      } else {
        // Fallback to local in-browser Tesseract.js OCR with image preprocessing
        extractedText = '';
        draft = buildReviewDraft([], 'image_ocr', item.sender_entity_name, null, null, 'browser_tesseract', true, rawItemId, '');
      }
    } else {
      draft = buildReviewDraft([], 'text', item.sender_entity_name, null, null, 'none', false, rawItemId, extractedText);
    }

    const nextStatus = 'needs_review';
    db.prepare(`
      UPDATE raw_items
      SET status = ?, extracted_text = ?, review_draft_json = ?, mrz_json = ?, processing_notes = ?, updated_at = ?, version = version + 1
      WHERE id = ?
    `).run(
      nextStatus,
      extractedText,
      JSON.stringify(draft),
      JSON.stringify(draft.mrz || {}),
      draft.needs_client_ocr ? 'بانتظار إكمال OCR المحلي داخل المتصفح أو تثبيت Tesseract على الخادم' : `تم التحليل: ${draft.summary.total_rows} صف مقترح للمراجعة`,
      nowIso(),
      rawItemId
    );

    return {draft, extractedText};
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
  mrzOverrideText?: string
): {draft: ReviewDraft; mrz: MrzParseResult | null; highlights: ExtractedEntities} {
  const db = getDb();
  const item = db.prepare('SELECT id, sender_entity_name FROM raw_items WHERE id = ?').get(rawItemId) as {
    id: string;
    sender_entity_name: string;
  } | undefined;
  if (!item) throw new Error('الملف الخام غير موجود');

  const existingEntities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
  const mrz = parseMrzFromText(mrzOverrideText || text);
  const highlights = extractStructuredHighlights(text, existingEntities);
  const candidates = parseFreeTextIntoCandidates(mrzOverrideText ? `${text}\n${mrzOverrideText}` : text);
  const draft = buildReviewDraft(
    candidates,
    'image_ocr',
    item.sender_entity_name,
    mrz,
    highlights,
    engine,
    false,
    rawItemId,
    mrzOverrideText ? `${text}\n${mrzOverrideText}` : text
  );

  db.prepare(`
    UPDATE raw_items
    SET extracted_text = ?, ocr_words_json = ?, mrz_json = ?, review_draft_json = ?, status = 'needs_review',
        processing_notes = ?, updated_at = ?, version = version + 1
    WHERE id = ?
  `).run(
    text,
    JSON.stringify(words || []),
    JSON.stringify(mrz || {}),
    JSON.stringify(draft),
    mrz ? (mrz.all_checks_valid ? 'تم استخراج MRZ والتحقق بنجاح' : 'تم استخراج MRZ مع تنبيه تحقق') : `تمت القراءة الضوئية (${words?.length || 0} كلمة)`,
    nowIso(),
    rawItemId
  );

  return {draft, mrz, highlights};
}

export function parseJsonRawItem<T>(val: string | null | undefined, fallback: T): T {
  return parseJsonSafe<T>(val, fallback);
}
