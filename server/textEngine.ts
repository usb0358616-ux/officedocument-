import {getDb, parseJsonSafe} from './db.ts';

export interface NameDictionaryEntry {
  id: string;
  arabic_canonical: string;
  arabic_variants: string[];
  english_canonical: string;
  english_variants: string[];
}

export function normalizeDigits(input: string): string {
  const eastern = '٠١٢٣٤٥٦٧٨٩';
  const persian = '۰۱۲۳۴۵۶۷۸۹';
  let out = '';
  for (const ch of input) {
    const ei = eastern.indexOf(ch);
    const pi = persian.indexOf(ch);
    if (ei >= 0) out += String(ei);
    else if (pi >= 0) out += String(pi);
    else out += ch;
  }
  return out;
}

export function normalizeArabic(input: string): string {
  if (!input) return '';
  let s = normalizeDigits(input);
  // Remove diacritics (tashkeel) and tatweel
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  // Unify hamzas & alef variants
  s = s.replace(/[أإآٱ]/g, 'ا');
  // Unify taa marbuta & haa at word end
  s = s.replace(/ة/g, 'ه');
  // Unify alif maqsura & yaa
  s = s.replace(/ى/g, 'ي');
  // Unify Persian/Urdu variants often produced by OCR
  s = s.replace(/ك/g, 'ك').replace(/گ/g, 'ك').replace(/ک/g, 'ك').replace(/ی/g, 'ي').replace(/ھ/g, 'ه');
  // Normalize whitespace & punctuation
  s = s.replace(/[.,،؛:;!?(){}\[\]"'«»_\-/\\]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

export function normalizeEnglish(input: string): string {
  if (!input) return '';
  return normalizeDigits(input)
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizePassport(input: string): string {
  if (!input) return '';
  return normalizeDigits(input)
    .toUpperCase()
    .replace(/[\s\-_./\\]/g, '')
    .trim();
}

export function passportLookalikeSkeleton(input: string): string {
  return normalizePassport(input)
    .replace(/O/g, '0')
    .replace(/Q/g, '0')
    .replace(/I/g, '1')
    .replace(/L/g, '1')
    .replace(/S/g, '5')
    .replace(/B/g, '8')
    .replace(/Z/g, '2');
}

export function passportsAreLookalike(a: string, b: string): boolean {
  const na = normalizePassport(a);
  const nb = normalizePassport(b);
  if (!na || !nb || na === nb) return false;
  if (na.length !== nb.length) return false;
  return passportLookalikeSkeleton(na) === passportLookalikeSkeleton(nb);
}

export function normalizeReference(input: string): string {
  if (!input) return '';
  return normalizeArabic(input)
    .toUpperCase()
    .replace(/[\s\-_./\\]+/g, '')
    .trim();
}

/**
 * Generates canonical phonetic keys for English names strictly for SEARCH matching.
 * Never used to auto-merge records.
 */
export function englishNameSearchKey(name: string): string {
  const s = normalizeEnglish(name);
  if (!s) return '';
  return s
    .split(' ')
    .map((word) => {
      if (/^M[OU]H+A?M+E?A?D+$/.test(word) || word === 'MOHD') return 'MOHAMMED';
      if (/^AHM[AE]D$|^AHMET$/.test(word)) return 'AHMED';
      if (/^[EI]BRAH[IE]+M$|^BRAHIM$/.test(word)) return 'IBRAHIM';
      if (/^KHAL[EI]D$/.test(word)) return 'KHALED';
      if (/^[OU]M[AE]R$/.test(word)) return 'OMAR';
      if (/^Y[OU]+S+E?U?F$|^JOSEPH$/.test(word)) return 'YOUSSEF';
      if (/^ABD[EAU]L?R[AO]HMA+N$/.test(word)) return 'ABDULRAHMAN';
      if (/^ABD[EAU]L+AH$/.test(word)) return 'ABDULLAH';
      if (/^HAS+AN$/.test(word)) return 'HASSAN';
      if (/^H[UO]S+E?A?IN$/.test(word)) return 'HUSSEIN';
      if (/^M[OU]+STAFA$/.test(word)) return 'MOSTAFA';
      if (/^TAR[EI][QK]$/.test(word)) return 'TAREK';
      if (/^FAT[EI]MAH?$/.test(word)) return 'FATIMA';
      if (/^A[IY]E?SHA$|^AICHA$/.test(word)) return 'AISHA';
      if (/^M[AE]R[IY]+AM$|^MERIEM$/.test(word)) return 'MARYAM';
      if (/^SARAH?$/.test(word)) return 'SARA';
      if (/^N[OU]+R$/.test(word)) return 'NOOR';
      if (/^SA[IY]?E?D$/.test(word)) return 'SAEED';
      if (/^[GD]?[AJ]MAL$/.test(word)) return 'GAMAL';
      if (/^KAR[EI]+M$/.test(word)) return 'KARIM';
      if (/^WAL[EI]+D$/.test(word)) return 'WALID';
      if (/^YAS+E?I?R$/.test(word)) return 'YASSER';
      if (/^MAJ[EI]D$/.test(word)) return 'MAJED';
      if (/^NAS+E?I?R$/.test(word)) return 'NASSER';
      if (/^F[AE][IY]SAL$/.test(word)) return 'FAISAL';
      if (/^S[UO]L[AE]?[IY]?MAN$/.test(word)) return 'SULAIMAN';
      if (/^[OU][ST]H?MAN$/.test(word)) return 'OTHMAN';
      if (/^Z[EI]Y?AD$/.test(word)) return 'ZIAD';
      if (/^RAM[IY]$/.test(word)) return 'RAMI';
      return word.replace(/(.)\1+/g, '$1').replace(/PH/g, 'F').replace(/Y/g, 'I').replace(/W/g, 'U');
    })
    .join(' ');
}

export function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({length: n + 1}, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return dp[n];
}

export function similarityRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / Math.max(a.length, b.length));
}

export function loadNameDictionary(): NameDictionaryEntry[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, arabic_canonical, arabic_variants_json, english_canonical, english_variants_json FROM name_dictionary')
    .all() as Array<{
    id: string;
    arabic_canonical: string;
    arabic_variants_json: string;
    english_canonical: string;
    english_variants_json: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    arabic_canonical: r.arabic_canonical,
    arabic_variants: parseJsonSafe<string[]>(r.arabic_variants_json, []),
    english_canonical: r.english_canonical,
    english_variants: parseJsonSafe<string[]>(r.english_variants_json, []),
  }));
}

export interface SuggestedCorrection {
  id: string;
  field: string;
  rule_type: string;
  original: string;
  suggested: string;
  reason: string;
  confidence: number;
  learned_decision?: 'accepted' | 'rejected' | null;
}

export function lookupLearnedDecision(ruleType: string, original: string, corrected: string): 'accepted' | 'rejected' | null {
  const db = getDb();
  const row = db
    .prepare('SELECT decision FROM correction_rules WHERE rule_type = ? AND original_value = ? AND corrected_value = ? ORDER BY updated_at DESC LIMIT 1')
    .get(ruleType, original, corrected) as {decision: 'accepted' | 'rejected'} | undefined;
  return row ? row.decision : null;
}

export function suggestArabicOcrAndDictionaryCorrections(
  text: string,
  field: string,
  dict: NameDictionaryEntry[]
): SuggestedCorrection[] {
  const suggestions: SuggestedCorrection[] = [];
  if (!text || !text.trim()) return suggestions;

  const trimmed = text.trim();
  const normalizedSpace = trimmed.replace(/\s+/g, ' ');
  const normalized = normalizeArabic(trimmed);

  // Suggest Arabic normalization when visibly different (hamzas / taa marbuta / alif maqsura / extra spaces)
  const cleanDisplay = normalizeDigits(trimmed)
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleanDisplay !== trimmed) {
    suggestions.push({
      id: `${field}_clean_${trimmed.slice(0, 12)}`,
      field,
      rule_type: 'arabic_spacing',
      original: trimmed,
      suggested: cleanDisplay,
      reason: 'إزالة التشكيل أو المسافات الزائدة وتوحيد الأرقام',
      confidence: 96,
      learned_decision: lookupLearnedDecision('arabic_spacing', trimmed, cleanDisplay),
    });
  }

  // Check each token against dictionary (exact variant or 1-character distance)
  const tokens = normalizedSpace.split(' ').filter(Boolean);
  const replacedTokens = [...tokens];
  let changed = false;
  const reasons: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const normTok = normalizeArabic(tok);
    if (normTok.length < 2) continue;

    // Check common OCR Arabic letter confusions
    let foundExact = false;
    for (const entry of dict) {
      const canNorm = normalizeArabic(entry.arabic_canonical);
      if (normTok === canNorm) {
        if (tok !== entry.arabic_canonical) {
          replacedTokens[i] = entry.arabic_canonical;
          changed = true;
          reasons.push(`توحيد «${tok}» إلى «${entry.arabic_canonical}»`);
        }
        foundExact = true;
        break;
      }
      if (entry.arabic_variants.some((v) => normalizeArabic(v) === normTok)) {
        replacedTokens[i] = entry.arabic_canonical;
        changed = true;
        reasons.push(`صيغة معروفة: «${tok}» → «${entry.arabic_canonical}»`);
        foundExact = true;
        break;
      }
    }

    // Keep exact canonical and known OCR-variant matches only; do NOT replace distinct Arabic names by 1-edit distance
    // (e.g. محمود≠محمد، محسن≠حسن، عمار≠عمر، سعد≠سعيد، جميل≠جمال).
  }

  if (changed) {
    const suggested = replacedTokens.join(' ');
    suggestions.push({
      id: `${field}_dict_${normalized.slice(0, 12)}`,
      field,
      rule_type: 'arabic_dictionary',
      original: trimmed,
      suggested,
      reason: reasons.join(' · '),
      confidence: 84,
      learned_decision: lookupLearnedDecision('arabic_dictionary', trimmed, suggested),
    });
  }

  return suggestions;
}

export function suggestPassportOcrCorrection(rawPassport: string): SuggestedCorrection | null {
  if (!rawPassport || !rawPassport.trim()) return null;
  const cleaned = normalizePassport(rawPassport);
  if (cleaned.length < 5) return null;

  // Common passport pattern: 1-2 letters followed by digits (or all digits)
  let suggested = cleaned;
  if (/^[A-Z0-9]{2}[A-Z0-9]{4,8}$/.test(cleaned)) {
    const prefix = cleaned.slice(0, 2);
    const body = cleaned.slice(2);
    const fixedBody = body
      .replace(/O/g, '0')
      .replace(/Q/g, '0')
      .replace(/I/g, '1')
      .replace(/L/g, '1')
      .replace(/S/g, '5');
    if (fixedBody !== body) {
      suggested = prefix + fixedBody;
    }
  }
  if (suggested !== cleaned) {
    return {
      id: `passport_ocr_${cleaned}`,
      field: 'passport_number',
      rule_type: 'passport_ocr',
      original: rawPassport,
      suggested,
      reason: 'احتمال خلط OCR في رقم الجواز بين O/0 أو I/1 أو S/5',
      confidence: 88,
      learned_decision: lookupLearnedDecision('passport_ocr', rawPassport, suggested),
    };
  }
  return null;
}

export function suggestEntityUnification(
  rawEntityName: string,
  existingEntities: Array<{id: string; name: string; normalized_name: string; aliases_json: string}>
): {entityId: string; canonicalName: string; confidence: number; reason: string} | null {
  const norm = normalizeArabic(rawEntityName);
  if (!norm) return null;

  for (const e of existingEntities) {
    if (e.normalized_name === norm) {
      return {entityId: e.id, canonicalName: e.name, confidence: 100, reason: 'تطابق تام مع جهة مسجلة'};
    }
    const aliases = parseJsonSafe<string[]>(e.aliases_json, []);
    if (aliases.some((a) => normalizeArabic(a) === norm)) {
      return {entityId: e.id, canonicalName: e.name, confidence: 95, reason: 'تطابق مع اسم بديل معتمد للجهة'};
    }
  }

  let best: {entityId: string; canonicalName: string; confidence: number; reason: string} | null = null;
  for (const e of existingEntities) {
    const ratio = similarityRatio(norm, e.normalized_name);
    const contains = norm.length >= 4 && (e.normalized_name.includes(norm) || norm.includes(e.normalized_name));
    const score = contains ? Math.max(ratio, 0.8) : ratio;
    if (score >= 0.72 && (!best || score * 100 > best.confidence)) {
      best = {
        entityId: e.id,
        canonicalName: e.name,
        confidence: Math.round(score * 100),
        reason: `جهة قريبة من «${e.name}» بنسبة تشابه ${Math.round(score * 100)}%`,
      };
    }
  }
  return best;
}

const ARABIC_MONTHS: Record<string, number> = {
  يناير: 1,
  جانفي: 1,
  'كانون الثاني': 1,
  فبراير: 2,
  فيفري: 2,
  شباط: 2,
  مارس: 3,
  اذار: 3,
  آذار: 3,
  أبريل: 4,
  ابريل: 4,
  أفريل: 4,
  نيسان: 4,
  مايو: 5,
  ماي: 5,
  ايار: 5,
  أيار: 5,
  يونيو: 6,
  جوان: 6,
  حزيران: 6,
  يوليو: 7,
  جويلية: 7,
  تموز: 7,
  أغسطس: 8,
  اغسطس: 8,
  اوت: 8,
  آب: 8,
  سبتمبر: 9,
  أيلول: 9,
  ايلول: 9,
  أكتوبر: 10,
  اكتوبر: 10,
  'تشرين الأول': 10,
  نوفمبر: 11,
  'تشرين الثاني': 11,
  ديسمبر: 12,
  'كانون الأول': 12,
};

const ENGLISH_MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

export interface ParsedDateResult {
  iso: string;
  valid: boolean;
  warnings: string[];
  original: string;
}

export function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 1880 || y > 2150 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseAndValidateDate(
  raw: string,
  options: {allowFuture?: boolean; birthDateIso?: string; label?: string} = {}
): ParsedDateResult {
  const original = String(raw ?? '').trim();
  const warnings: string[] = [];
  if (!original) return {iso: '', valid: false, warnings: ['تاريخ فارغ'], original};

  const s = normalizeDigits(original).trim();
  let y = 0;
  let m = 0;
  let d = 0;

  // YYYY-MM-DD or YYYY/MM/DD
  let match = s.match(/^(\d{4})[\-\/.](\d{1,2})[\-\/.](\d{1,2})(?:[T\s].*)?$/);
  if (match) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  }

  // DD/MM/YYYY or DD-MM-YYYY
  if (!y) {
    match = s.match(/^(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{4})$/);
    if (match) {
      d = Number(match[1]);
      m = Number(match[2]);
      y = Number(match[3]);
      if (m > 12 && d <= 12) {
        // Auto-swap obvious MM/DD/YYYY
        const tmp = m;
        m = d;
        d = tmp;
        warnings.push('تم تفسير التاريخ بصيغة شهر/يوم/سنة وتوحيده');
      }
    }
  }

  // Excel serial number (e.g. 45231)
  if (!y && /^\d{5}$/.test(s)) {
    const serial = Number(s);
    if (serial > 20000 && serial < 70000) {
      const epoch = new Date(Date.UTC(1899, 11, 30 + serial));
      y = epoch.getUTCFullYear();
      m = epoch.getUTCMonth() + 1;
      d = epoch.getUTCDate();
    }
  }

  // Arabic month name: e.g. "15 مارس 2025"
  if (!y) {
    const normAr = normalizeArabic(s);
    for (const [mName, mNum] of Object.entries(ARABIC_MONTHS)) {
      const normM = normalizeArabic(mName);
      if (normAr.includes(normM)) {
        const nums = normAr.match(/\d+/g);
        if (nums && nums.length >= 2) {
          const a = Number(nums[0]);
          const b = Number(nums[1]);
          if (b >= 1900) {
            d = a;
            y = b;
            m = mNum;
          } else if (a >= 1900) {
            y = a;
            d = b;
            m = mNum;
          }
          break;
        }
      }
    }
  }

  // DD-MMM-YY or DD-MMM-YYYY or DD MMM YYYY (e.g. 05-Oct-26, 26 Oct 2026)
  if (!y) {
    match = s.match(/^(\d{1,2})[\-\s\/]([A-Za-z]{3,9})[\-\s\/](\d{2,4})$/);
    if (match) {
      const mNum = ENGLISH_MONTHS[match[2].toLowerCase()];
      if (mNum) {
        d = Number(match[1]);
        m = mNum;
        const yr = Number(match[3]);
        y = yr < 100 ? (yr >= 40 ? 1900 + yr : 2000 + yr) : yr;
      }
    }
  }

  // Weekday, Month DD, YYYY or Month DD, YYYY (e.g. Tuesday, January 01, 2002)
  if (!y) {
    match = s.match(/^(?:[A-Za-z]+,?\s+)?([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})$/);
    if (match) {
      const mNum = ENGLISH_MONTHS[match[1].toLowerCase()];
      if (mNum) {
        m = mNum;
        d = Number(match[2]);
        y = Number(match[3]);
      }
    }
  }

  // 2-digit year DD/MM/YY (or unambiguous MM/DD/YY when 2nd number > 12)
  if (!y) {
    match = s.match(/^(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{2})$/);
    if (match) {
      const a = Number(match[1]);
      const b = Number(match[2]);
      const yy = Number(match[3]);
      y = yy >= 40 ? 1900 + yy : 2000 + yy;
      if (b > 12 && a <= 12) {
        m = a;
        d = b;
      } else {
        d = a;
        m = b;
      }
    }
  }

  if (!y || !isValidCalendarDate(y, m, d)) {
    return {
      iso: '',
      valid: false,
      warnings: [`تاريخ غير صالح أو مستحيل: ${original}`],
      original,
    };
  }

  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const todayIso = new Date().toISOString().slice(0, 10);

  if (!options.allowFuture && iso > todayIso) {
    warnings.push(`${options.label || 'التاريخ'} في المستقبل (${iso})`);
  }
  if (options.birthDateIso && iso < options.birthDateIso) {
    warnings.push(`${options.label || 'التاريخ'} (${iso}) يسبق تاريخ الميلاد (${options.birthDateIso})`);
  }

  return {iso, valid: true, warnings, original};
}

// ---------- MRZ TD3 Parser & ICAO 9303 Check-Digit Verification ----------

const MRZ_WEIGHTS = [7, 3, 1];

function mrzCharValue(ch: string): number {
  if (ch === '<') return 0;
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48; // 0-9
  if (code >= 65 && code <= 90) return code - 55; // A=10..Z=35
  return 0;
}

export function computeMrzCheckDigit(field: string): number {
  let sum = 0;
  for (let i = 0; i < field.length; i++) {
    sum += mrzCharValue(field[i]) * MRZ_WEIGHTS[i % 3];
  }
  return sum % 10;
}

function fixMrzDigits(raw: string): string {
  return raw
    .replace(/O/g, '0')
    .replace(/Q/g, '0')
    .replace(/D/g, '0')
    .replace(/I/g, '1')
    .replace(/L/g, '1')
    .replace(/Z/g, '2')
    .replace(/S/g, '5')
    .replace(/B/g, '8');
}

function fixMrzAlpha(raw: string): string {
  return raw
    .replace(/0/g, 'O')
    .replace(/1/g, 'I')
    .replace(/5/g, 'S')
    .replace(/8/g, 'B')
    .replace(/2/g, 'Z');
}

export interface MrzParseResult {
  found: boolean;
  format: 'TD3' | 'UNKNOWN';
  line1: string;
  line2: string;
  document_type: string;
  issuing_country: string;
  surname: string;
  given_names: string;
  full_name_en: string;
  passport_number: string;
  nationality: string;
  date_of_birth: string;
  sex: string;
  expiry_date: string;
  personal_number: string;
  checks: {
    passport_check: {expected: number; actual: string; valid: boolean};
    dob_check: {expected: number; actual: string; valid: boolean};
    expiry_check: {expected: number; actual: string; valid: boolean};
    composite_check: {expected: number; actual: string; valid: boolean};
  };
  all_checks_valid: boolean;
  warnings: string[];
}

function mrzDateToIso(yymmdd: string, isExpiry: boolean): string {
  const digits = fixMrzDigits(yymmdd);
  if (!/^\d{6}$/.test(digits)) return '';
  const yy = Number(digits.slice(0, 2));
  const mm = Number(digits.slice(2, 4));
  const dd = Number(digits.slice(4, 6));
  const currentYearTwo = new Date().getUTCFullYear() % 100;
  let fullYear: number;
  if (isExpiry) {
    fullYear = yy > currentYearTwo + 30 ? 1900 + yy : 2000 + yy;
  } else {
    fullYear = yy > currentYearTwo ? 1900 + yy : 2000 + yy;
  }
  if (!isValidCalendarDate(fullYear, mm, dd)) return '';
  return `${String(fullYear).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

export function parseMrzFromText(text: string): MrzParseResult | null {
  if (!text) return null;
  const rawLines = text
    .toUpperCase()
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/[«»‹›《》〈〉]/g, '<')
        .replace(/\s+/g, '')
        .replace(/[^A-Z0-9<]/g, '')
        .trim()
    )
    .filter((l) => l.length >= 28);

  const alignLine1 = (raw: string): string => {
    const m = raw.match(/(P<|P[A-Z]|V<|V[A-Z]|I<|A<|C<)[A-Z0-9<]{25,}/);
    const aligned = m ? m[0] : raw;
    return aligned.padEnd(44, '<').slice(0, 44);
  };

  // Locate pair of consecutive TD3/MRV-A lines (44 chars)
  let line1 = '';
  let line2 = '';
  for (let i = 0; i < rawLines.length - 1; i++) {
    const a = rawLines[i];
    const b = rawLines[i + 1];
    if ((a.includes('<<') || a.includes('<')) && /^[A-Z0-9<]*[PVIAC][A-Z<]/.test(a) && a.length >= 34 && b.length >= 34) {
      line1 = alignLine1(a);
      // Strip leading OCR border garbage on line 2 if it exceeded 44 chars
      const bClean = b.length > 44 ? b.slice(b.length - 44) : b;
      line2 = bClean.padEnd(44, '<').slice(0, 44);
      break;
    }
  }
  if (!line1) {
    const pIdx = rawLines.findIndex((l) => (l.includes('P<') || l.includes('V<')) && l.includes('<') && l.length >= 32);
    if (pIdx >= 0 && rawLines[pIdx + 1]) {
      line1 = alignLine1(rawLines[pIdx]);
      const b = rawLines[pIdx + 1];
      line2 = (b.length > 44 ? b.slice(b.length - 44) : b).padEnd(44, '<').slice(0, 44);
    }
  }
  if (!line1 || !line2) return null;

  const warnings: string[] = [];
  const docType = line1.slice(0, 2).replace(/</g, '');
  const issuingCountry = fixMrzAlpha(line1.slice(2, 5)).replace(/</g, '');
  const namesPart = line1.slice(5, 44);
  const nameSegments = namesPart.split('<<');
  const surname = fixMrzAlpha((nameSegments[0] || '').replace(/</g, ' ')).replace(/\s+/g, ' ').trim();
  const givenNames = fixMrzAlpha((nameSegments.slice(1).join(' ') || '').replace(/</g, ' ')).replace(/\s+/g, ' ').trim();
  const fullNameEn = [givenNames, surname].filter(Boolean).join(' ').trim();

  const passportField = line2.slice(0, 9);
  const passportCheckChar = line2[9] || '<';
  const nationality = fixMrzAlpha(line2.slice(10, 13)).replace(/</g, '');
  const dobField = fixMrzDigits(line2.slice(13, 19));
  const dobCheckChar = line2[19] || '<';
  const rawSex = line2[20] || '<';
  const sex = rawSex === 'M' ? 'ذكر' : rawSex === 'F' ? 'أنثى' : 'غير محدد';
  const expiryField = fixMrzDigits(line2.slice(21, 27));
  const expiryCheckChar = line2[27] || '<';
  const personalField = line2.slice(28, 42);
  const personalCheckChar = line2[42] || '<';
  const compositeCheckChar = line2[43] || '<';

  const passportExpected = computeMrzCheckDigit(passportField);
  const dobExpected = computeMrzCheckDigit(dobField);
  const expiryExpected = computeMrzCheckDigit(expiryField);
  const compositeStr = line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 43);
  const compositeExpected = computeMrzCheckDigit(compositeStr);

  const passportValid = String(passportExpected) === fixMrzDigits(passportCheckChar);
  const dobValid = String(dobExpected) === fixMrzDigits(dobCheckChar);
  const expiryValid = String(expiryExpected) === fixMrzDigits(expiryCheckChar);
  const compositeValid = String(compositeExpected) === fixMrzDigits(compositeCheckChar);

  if (!passportValid) warnings.push(`فشل رقم التحقق لرقم الجواز (متوقع ${passportExpected} وورد ${passportCheckChar})`);
  if (!dobValid) warnings.push(`فشل رقم التحقق لتاريخ الميلاد (متوقع ${dobExpected} وورد ${dobCheckChar})`);
  if (!expiryValid) warnings.push(`فشل رقم التحقق لتاريخ الانتهاء (متوقع ${expiryExpected} وورد ${expiryCheckChar})`);
  if (!compositeValid) warnings.push(`فشل رقم التحقق الإجمالي لسطر MRZ (متوقع ${compositeExpected} وورد ${compositeCheckChar})`);
  if (personalCheckChar !== '<' && personalCheckChar !== '0') {
    const pExp = computeMrzCheckDigit(personalField);
    if (String(pExp) !== fixMrzDigits(personalCheckChar)) {
      warnings.push('فشل رقم التحقق للرقم الشخصي الاختياري');
    }
  }

  const dobIso = mrzDateToIso(dobField, false);
  const expiryIso = mrzDateToIso(expiryField, true);
  if (!dobIso) warnings.push('تعذر تفسير تاريخ الميلاد من سطر MRZ');
  if (!expiryIso) warnings.push('تعذر تفسير تاريخ الانتهاء من سطر MRZ');
  const todayIso = new Date().toISOString().slice(0, 10);
  if (expiryIso && expiryIso < todayIso) {
    warnings.push(`تنبيه: جواز السفر منتهي الصلاحية (${expiryIso})`);
  }

  return {
    found: true,
    format: 'TD3',
    line1,
    line2,
    document_type: docType,
    issuing_country: issuingCountry,
    surname,
    given_names: givenNames,
    full_name_en: fullNameEn,
    passport_number: passportField.replace(/</g, ''),
    nationality,
    date_of_birth: dobIso,
    sex,
    expiry_date: expiryIso,
    personal_number: personalField.replace(/</g, ''),
    checks: {
      passport_check: {expected: passportExpected, actual: passportCheckChar, valid: passportValid},
      dob_check: {expected: dobExpected, actual: dobCheckChar, valid: dobValid},
      expiry_check: {expected: expiryExpected, actual: expiryCheckChar, valid: expiryValid},
      composite_check: {expected: compositeExpected, actual: compositeCheckChar, valid: compositeValid},
    },
    all_checks_valid: passportValid && dobValid && expiryValid && compositeValid,
    warnings,
  };
}

export interface ExtractedEntities {
  names: string[];
  passports: string[];
  dates: string[];
  references: string[];
  entities: string[];
}

export function extractStructuredHighlights(
  text: string,
  existingEntities: Array<{name: string}>
): ExtractedEntities {
  const normalized = normalizeDigits(text || '');
  const passports = Array.from(
    new Set(
      (normalized.match(/\b[A-Z]{1,2}\d{6,9}\b|\b\d{8,9}\b/g) || []).filter((p) => !/^20\d{6}$/.test(p) && !/^19\d{6}$/.test(p))
    )
  ).slice(0, 20);

  const dates = Array.from(
    new Set(normalized.match(/\b(?:\d{4}[\-\/.]\d{1,2}[\-\/.]\d{1,2}|\d{1,2}[\-\/.]\d{1,2}[\-\/.]\d{2,4})\b/g) || [])
  ).slice(0, 25);

  const references = Array.from(
    new Set(
      (
        normalized.match(
          /(?:محضر|مذكرة|مرجع|كتاب|رقم\s+القيد|ملف|رحلة|REF|MEMO|NO|CASE)[\s:#\-]*([A-Z0-9\-\/]{2,24})/gi
        ) || []
      ).map((m) => m.trim())
    )
  ).slice(0, 20);

  const nameMatches: string[] = [];
  const nameLineRegex = /(?:الاسم|المدعو|المواطن|السيد|السيدة|Name|Full Name|Passenger)[\s:#\-]*([^\n\r,;،؛]{3,55})/gi;
  let nm: RegExpExecArray | null;
  while ((nm = nameLineRegex.exec(normalized)) !== null) {
    const val = nm[1].trim();
    if (val.length >= 3) nameMatches.push(val);
  }

  const matchedEntities: string[] = [];
  const normText = normalizeArabic(normalized);
  for (const e of existingEntities) {
    const ne = normalizeArabic(e.name);
    if (ne.length >= 3 && normText.includes(ne)) {
      matchedEntities.push(e.name);
    }
  }

  return {
    names: Array.from(new Set(nameMatches)).slice(0, 20),
    passports,
    dates,
    references,
    entities: Array.from(new Set(matchedEntities)).slice(0, 15),
  };
}

export function cleanArabicOcrLines(rawArabic: string): string {
  const lines = (rawArabic || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const line of lines) {
    const arCount = (line.match(/[\u0600-\u06FF]/g) || []).length;
    const digitCount = (line.match(/[0-9٠-٩]/g) || []).length;
    const totalAlphaNum = arCount + digitCount + (line.match(/[A-Za-z]/g) || []).length;
    if (totalAlphaNum === 0) continue;
    // Keep lines with meaningful Arabic or structured dates/references
    if (arCount >= 2 || (arCount >= 1 && arCount / totalAlphaNum >= 0.4) || /\d{2,4}[\/\-]\d{1,2}[\/\-]\d{1,4}/.test(line)) {
      kept.push(line);
    }
  }
  return kept.join('\n').trim();
}

export function cleanEnglishOcrLines(rawEnglish: string): string {
  const lines = (rawEnglish || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const kept: string[] = [];
  for (const line of lines) {
    const enChars = (line.match(/[A-Za-z]/g) || []).length;
    const digits = (line.match(/\d/g) || []).length;
    const symNoise = (line.match(/[^A-Za-z0-9\s<.,:\-\/()_@+]/g) || []).length;
    // Drop pure symbol garbage generated when English OCR tries to read Arabic cursive script
    if (symNoise > Math.max(2, (enChars + digits) * 0.5)) continue;
    const hasMrz = line.includes('<<') || /^(P<|V<|I<|A<|C<)[A-Z0-9<]{10,}/i.test(line.replace(/\s+/g, ''));
    const hasPassportOrCode = /\b[A-Z]{1,2}\d{5,9}\b|\b\d{6,12}\b/i.test(line);
    const hasDate = /\b(?:\d{4}[\-\/.]\d{1,2}[\-\/.]\d{1,2}|\d{1,2}[\-\/.]\d{1,2}[\-\/.]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\b/.test(line);
    const hasRealWord = /\b[A-Za-z]{3,}\b/.test(line);
    if (hasMrz || hasPassportOrCode || hasDate || (hasRealWord && enChars >= 4)) {
      kept.push(line);
    }
  }
  return kept.join('\n').trim();
}

export function mergeDualLanguageText(rawArabic: string, rawEnglish: string, mrzLines?: string): string {
  const arClean = cleanArabicOcrLines(rawArabic);
  const enClean = cleanEnglishOcrLines(rawEnglish);
  const parts: string[] = [];
  if (arClean) {
    parts.push(`=== النص العربي ===\n${arClean}`);
  }
  if (enClean) {
    parts.push(`=== النص الإنجليزي والأرقام ===\n${enClean}`);
  }
  if (mrzLines && mrzLines.trim()) {
    parts.push(`=== سطر MRZ ===\n${mrzLines.trim()}`);
  }
  return parts.join('\n\n').trim();
}

