export type UserRole = 'admin' | 'data_entry' | 'viewer';

export interface AuthUser {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
  is_active: number;
  created_at?: string;
}

export interface Person {
  id: string;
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
  notes: string;
  raw_source_ids_json: string;
  events_count?: number;
  last_event_date?: string;
  deleted_at?: string | null;
  created_at: string;
  updated_at: string;
  device_name: string;
  version: number;
}

export interface PersonDocument {
  id: string;
  person_id: string;
  doc_type: string;
  doc_number: string;
  issuing_authority: string;
  issue_date: string;
  expiry_date: string;
  notes: string;
  raw_item_id?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface Entity {
  id: string;
  name: string;
  normalized_name: string;
  aliases_json: string;
  entity_type: string;
  contact_info: string;
  notes: string;
  events_count?: number;
  created_at: string;
  updated_at: string;
  device_name: string;
  version: number;
}

export interface RegistryEvent {
  id: string;
  person_id: string;
  entity_id: string | null;
  event_type: string;
  event_date: string;
  reference_number: string;
  trip_name: string;
  status: string;
  description: string;
  raw_source_ids_json: string;
  full_name_ar?: string;
  full_name_en?: string;
  passport_number?: string;
  nationality?: string;
  entity_name?: string;
  created_at: string;
  updated_at: string;
  device_name: string;
  version: number;
}

export interface Attachment {
  id: string;
  title: string;
  person_id: string | null;
  event_id: string | null;
  raw_item_id: string | null;
  file_type: string;
  notes: string;
  full_name_ar?: string;
  full_name_en?: string;
  event_type?: string;
  event_date?: string;
  original_filename?: string;
  file_extension?: string;
  mime_type?: string;
  received_at?: string;
  created_at: string;
}

export interface RawItem {
  id: string;
  original_filename: string;
  stored_filename: string;
  relative_path: string;
  mime_type: string;
  file_extension: string;
  file_size: number;
  sha256_hash: string;
  received_at: string;
  sender_name: string;
  sender_entity_id: string | null;
  sender_entity_name: string;
  status: 'new' | 'processing' | 'processed' | 'needs_review';
  is_legacy_import: number;
  duplicate_of_id: string | null;
  processing_notes: string;
  extracted_text?: string;
  review_draft?: ReviewDraft | null;
  ocr_words?: OcrWord[];
  mrz?: MrzParseResult | null;
  duplicate_info?: {id: string; original_filename: string; received_at: string; status: string} | null;
  created_at: string;
  updated_at: string;
  device_name: string;
}

export interface OcrWord {
  text: string;
  bbox: {x0: number; y0: number; x1: number; y1: number};
  conf: number;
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

export interface ExtractedHighlights {
  names: string[];
  passports: string[];
  dates: string[];
  references: string[];
  entities: string[];
}

export interface ReviewRow {
  id: string;
  color: 'new' | 'existing' | 'decision' | 'error';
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

export interface MemoRecord {
  id: string;
  title: string;
  memo_type: string;
  reference_number: string;
  memo_date: string;
  direction: string;
  entity_id: string | null;
  entity_name: string;
  status: string;
  summary: string;
  arabic_text: string;
  english_text: string;
  notes: string;
  raw_item_id: string | null;
  linked_person_ids_json: string;
  linked_persons?: Array<{id: string; full_name_ar: string; full_name_en: string; passport_number: string; nationality: string}>;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
}

export interface PdfPageOcrSummary {
  page: number;
  form_type?: string;
  arabic_text: string;
  english_text: string;
  mrz_found?: boolean;
}

export interface SectionDef {
  id:
    | 'sec_marriage'
    | 'sec_naturalization'
    | 'sec_visas'
    | 'sec_yemeni_visas'
    | 'sec_residencies'
    | 'sec_passports'
    | 'sec_permits_memos'
    | 'sec_violations'
    | 'sec_ports'
    | 'sec_transport';
  label: string;
  category: string;
  description: string;
  matchKeywords: string[];
}

export const SECTION_DEFS: SectionDef[] = [
  {
    id: 'sec_marriage',
    label: 'طلبات الزواج',
    category: 'طلبات الزواج',
    description: 'كل السجلات والطلبات والموافقات المصنّفة ضمن طلبات وعقود الزواج.',
    matchKeywords: ['زواج', 'زوج', 'marriage', 'spouse', 'wedding'],
  },
  {
    id: 'sec_naturalization',
    label: 'اكتساب الجنسية',
    category: 'اكتساب الجنسية',
    description: 'استمارات وطلبات اكتساب وإعادة ومنح الجنسية المرتبطة بالأشخاص والمذكرات.',
    matchKeywords: ['اكتساب الجنسيه', 'طلب جنسيه', 'تجنس', 'منح الجنسيه', 'naturalization', 'citizenship'],
  },
  {
    id: 'sec_visas',
    label: 'التأشيرات',
    category: 'التأشيرات',
    description: 'تأشيرات الدخول والخروج والعبور والزيارة والعمل المستوردة أو المدخلة يدوياً.',
    matchKeywords: ['تاشيره', 'تأشيرة', 'فيزا', 'سمة دخول', 'visa'],
  },
  {
    id: 'sec_yemeni_visas',
    label: 'تأشيرات اليمنيين',
    category: 'تأشيرات اليمنيين',
    description: 'القسم المخصص لطلبات وموافقات وتأشيرات المواطنين اليمنيين.',
    matchKeywords: ['تاشيرات اليمنيين', 'تاشيره يمني', 'يمنيين', 'يمني', 'yemeni visa', 'yemen visa'],
  },
  {
    id: 'sec_residencies',
    label: 'الإقامات',
    category: 'الإقامات',
    description: 'تجديد الإقامات، نقل الكفالة، تصاريح الإقامة وملفات المقيمين.',
    matchKeywords: ['اقامه', 'إقامة', 'مقيم', 'كفيل', 'residency', 'residence', 'iqama'],
  },
  {
    id: 'sec_passports',
    label: 'الجوازات',
    category: 'الجوازات والوثائق',
    description: 'إصدار وتجديد الجوازات، بدل الفاقد والتالف، وقراءات MRZ المعتمدة.',
    matchKeywords: ['جواز', 'وثيقه سفر', 'مستند سفر', 'passport', 'mrz'],
  },
  {
    id: 'sec_permits_memos',
    label: 'التصاريح والمذكرات',
    category: 'التصاريح والمذكرات والخطابات',
    description: 'المذكرات الصادرة والواردة والخطابات الرسمية وطلبات التصاريح المرتبطة بالأشخاص.',
    matchKeywords: ['تصريح', 'مذكره', 'خطاب', 'صادر', 'افاده', 'موافقه امنيه', 'permit', 'memo', 'letter'],
  },
  {
    id: 'sec_violations',
    label: 'المخالفات والترحيل',
    category: 'المخالفات والترحيل والبلاغات',
    description: 'المخالفات، أوامر الترحيل والإبعاد، البلاغات، وقوائم المنع والمحاضر.',
    matchKeywords: ['مخالفه', 'ترحيل', 'ابعاد', 'بلاغ', 'منع', 'تعميم', 'ضبط', 'محضر', 'تزوير', 'deport', 'violation'],
  },
  {
    id: 'sec_ports',
    label: 'حركة المنافذ',
    category: 'حركة المنافذ والرحلات',
    description: 'كشوفات الوصول والمغادرة والرحلات الجوية والبحرية والمنافذ.',
    matchKeywords: ['رحله', 'مطار', 'منفذ', 'وصول', 'مغادره', 'ركاب', 'مسافر', 'flight', 'airport', 'port'],
  },
  {
    id: 'sec_transport',
    label: 'مكاتب النقل',
    category: 'مكاتب النقل',
    description: 'مكاتب وشركات النقل البري والباصات والسفريات والرحلات البرية.',
    matchKeywords: ['مكتب نقل', 'مكاتب النقل', 'شركه نقل', 'نقل بري', 'باص', 'حافله', 'سفريات', 'transport', 'bus'],
  },
];

export interface ReviewDraft {
  source_kind: string;
  ocr_engine?: string;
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
  highlights?: ExtractedHighlights | null;
  cross_file_notes: string[];
}

export interface SyncConflict {
  id: string;
  table_name: string;
  record_id: string;
  server_record: Record<string, unknown>;
  incoming_record: Record<string, unknown>;
  server_device: string;
  incoming_device: string;
  server_updated_at: string;
  incoming_updated_at: string;
  status: 'pending' | 'resolved';
  resolution_note: string;
  resolved_by: string;
  created_at: string;
}

export interface BackupEntry {
  id: string;
  filename: string;
  file_size: number;
  sha256_hash?: string;
  backup_type: 'manual' | 'scheduled' | 'pre_restore';
  persons_count: number;
  events_count: number;
  raw_files_count: number;
  created_by: string;
  created_at: string;
  device_name: string;
}

export interface AuditLog {
  id: string;
  user_id: string | null;
  username: string;
  action: string;
  table_name: string;
  record_id: string;
  summary: string;
  details_json: string;
  device_name: string;
  created_at: string;
}

export type AppView =
  | 'dashboard'
  | 'search'
  | 'dossier'
  | 'records'
  | 'raw'
  | 'review'
  | 'camera'
  | 'reports'
  | 'admin'
  | 'guide'
  | 'sec_marriage'
  | 'sec_naturalization'
  | 'sec_visas'
  | 'sec_yemeni_visas'
  | 'sec_residencies'
  | 'sec_passports'
  | 'sec_permits_memos'
  | 'sec_violations'
  | 'sec_ports'
  | 'sec_transport';

export function formatRoleLabel(role: UserRole): string {
  if (role === 'admin') return 'مدير';
  if (role === 'data_entry') return 'مدخل بيانات';
  return 'للاطلاع فقط';
}

export function formatRawStatus(status: RawItem['status']): {label: string; cls: string} {
  switch (status) {
    case 'new':
      return {label: 'جديد', cls: 'text-[#166534] bg-[#ECFDF3] border-[#BBF7D0]'};
    case 'processing':
      return {label: 'قيد المعالجة', cls: 'text-[#92400E] bg-[#FFFBEB] border-[#FDE68A]'};
    case 'processed':
      return {label: 'تمت معالجته', cls: 'text-[#16243E] bg-[#EFEAE0] border-[#C9C0AF]'};
    case 'needs_review':
      return {label: 'يحتاج مراجعة', cls: 'text-[#9A3412] bg-[#FFF7ED] border-[#FED7AA]'};
  }
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} م.ب`;
}

export function formatDateTimeAr(iso: string | undefined | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
