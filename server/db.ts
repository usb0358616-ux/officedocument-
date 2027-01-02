import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
export const DB_PATH = path.join(DATA_DIR, 'registry.db');
export const RAW_VAULT_DIR = path.join(DATA_DIR, 'raw_vault');
export const WORKING_DIR = path.join(DATA_DIR, 'working');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const TEMP_UPLOADS_DIR = path.join(DATA_DIR, '.tmp_uploads');
export const INBOX_WATCH_DIR = path.join(DATA_DIR, 'inbox_watch');
export const DEVICE_NAME = (process.env.DEVICE_NAME || os.hostname() || 'OFFICE-HOST').slice(0, 64);

fs.mkdirSync(DATA_DIR, {recursive: true});
fs.mkdirSync(RAW_VAULT_DIR, {recursive: true});
fs.mkdirSync(WORKING_DIR, {recursive: true});
fs.mkdirSync(BACKUPS_DIR, {recursive: true});
fs.mkdirSync(TEMP_UPLOADS_DIR, {recursive: true});
fs.mkdirSync(INBOX_WATCH_DIR, {recursive: true});

let _db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (!_db) {
    _db = new DatabaseSync(DB_PATH);
    _db.exec('PRAGMA journal_mode = WAL;');
    _db.exec('PRAGMA foreign_keys = ON;');
    _db.exec('PRAGMA busy_timeout = 5000;');
    initSchema(_db);
    seedNameDictionary(_db);
  }
  return _db;
}

export function reloadDb(): DatabaseSync {
  if (_db) {
    try {
      _db.close();
    } catch {
      // ignore close errors on swap
    }
    _db = null;
  }
  return getDb();
}

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'data_entry', 'viewer')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      entity_type TEXT NOT NULL DEFAULT 'جهة رسمية',
      contact_info TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      raw_source_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS persons (
      id TEXT PRIMARY KEY,
      full_name_ar TEXT NOT NULL DEFAULT '',
      full_name_ar_original TEXT NOT NULL DEFAULT '',
      normalized_name_ar TEXT NOT NULL DEFAULT '',
      full_name_en TEXT NOT NULL DEFAULT '',
      normalized_name_en TEXT NOT NULL DEFAULT '',
      passport_number TEXT NOT NULL DEFAULT '',
      passport_number_original TEXT NOT NULL DEFAULT '',
      normalized_passport TEXT NOT NULL DEFAULT '',
      nationality TEXT NOT NULL DEFAULT '',
      date_of_birth TEXT NOT NULL DEFAULT '',
      gender TEXT NOT NULL DEFAULT '',
      passport_expiry TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      raw_source_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_persons_passport ON persons(normalized_passport);
    CREATE INDEX IF NOT EXISTS idx_persons_name_ar ON persons(normalized_name_ar);
    CREATE INDEX IF NOT EXISTS idx_persons_name_en ON persons(normalized_name_en);

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      entity_id TEXT,
      event_type TEXT NOT NULL,
      event_date TEXT NOT NULL,
      reference_number TEXT NOT NULL DEFAULT '',
      normalized_reference TEXT NOT NULL DEFAULT '',
      trip_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'مكتمل',
      description TEXT NOT NULL DEFAULT '',
      raw_source_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE RESTRICT,
      FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_person ON events(person_id);
    CREATE INDEX IF NOT EXISTS idx_events_date ON events(event_date);
    CREATE INDEX IF NOT EXISTS idx_events_ref ON events(normalized_reference);

    CREATE TABLE IF NOT EXISTS raw_items (
      id TEXT PRIMARY KEY,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_extension TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      received_at TEXT NOT NULL,
      sender_name TEXT NOT NULL DEFAULT '',
      sender_entity_id TEXT,
      sender_entity_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('new', 'processing', 'processed', 'needs_review')) DEFAULT 'new',
      is_legacy_import INTEGER NOT NULL DEFAULT 0,
      duplicate_of_id TEXT,
      extracted_text TEXT NOT NULL DEFAULT '',
      extracted_json TEXT NOT NULL DEFAULT '{}',
      review_draft_json TEXT NOT NULL DEFAULT '{}',
      ocr_words_json TEXT NOT NULL DEFAULT '[]',
      mrz_json TEXT NOT NULL DEFAULT '{}',
      processing_notes TEXT NOT NULL DEFAULT '',
      working_image_path TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE INDEX IF NOT EXISTS idx_raw_sha256 ON raw_items(sha256_hash);
    CREATE INDEX IF NOT EXISTS idx_raw_status ON raw_items(status);

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      person_id TEXT,
      event_id TEXT,
      raw_item_id TEXT,
      file_type TEXT NOT NULL DEFAULT 'مستند',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE SET NULL,
      FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
      FOREIGN KEY (raw_item_id) REFERENCES raw_items(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      table_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      device_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS sync_conflicts (
      id TEXT PRIMARY KEY,
      table_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      server_record_json TEXT NOT NULL,
      incoming_record_json TEXT NOT NULL,
      server_device TEXT NOT NULL,
      incoming_device TEXT NOT NULL,
      server_updated_at TEXT NOT NULL,
      incoming_updated_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'resolved')) DEFAULT 'pending',
      resolution_note TEXT NOT NULL DEFAULT '',
      resolved_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS name_dictionary (
      id TEXT PRIMARY KEY,
      arabic_canonical TEXT NOT NULL,
      arabic_variants_json TEXT NOT NULL DEFAULT '[]',
      english_canonical TEXT NOT NULL,
      english_variants_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS correction_rules (
      id TEXT PRIMARY KEY,
      rule_type TEXT NOT NULL,
      original_value TEXT NOT NULL,
      corrected_value TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('accepted', 'rejected')),
      usage_count INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL DEFAULT '',
      backup_type TEXT NOT NULL CHECK(backup_type IN ('manual', 'scheduled', 'pre_restore')),
      persons_count INTEGER NOT NULL DEFAULT 0,
      events_count INTEGER NOT NULL DEFAULT 0,
      raw_files_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS watch_folder_files (
      id TEXT PRIMARY KEY,
      source_path TEXT NOT NULL UNIQUE,
      filename TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL DEFAULT '',
      raw_item_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('processed', 'needs_review', 'saved_only', 'skipped_duplicate', 'error')) DEFAULT 'saved_only',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_watch_sha256 ON watch_folder_files(sha256_hash);
    CREATE INDEX IF NOT EXISTS idx_watch_status ON watch_folder_files(status);

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL,
      doc_type TEXT NOT NULL DEFAULT 'جواز',
      doc_number TEXT NOT NULL DEFAULT '',
      normalized_doc_number TEXT NOT NULL DEFAULT '',
      issuing_authority TEXT NOT NULL DEFAULT '',
      issue_date TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      raw_item_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT DEFAULT NULL,
      FOREIGN KEY (person_id) REFERENCES persons(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_documents_person ON documents(person_id);
    CREATE INDEX IF NOT EXISTS idx_documents_number ON documents(normalized_doc_number);

    CREATE TABLE IF NOT EXISTS memos (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      memo_type TEXT NOT NULL DEFAULT 'مذكرة',
      reference_number TEXT NOT NULL DEFAULT '',
      normalized_reference TEXT NOT NULL DEFAULT '',
      memo_date TEXT NOT NULL DEFAULT '',
      direction TEXT NOT NULL DEFAULT 'وارد',
      entity_id TEXT,
      entity_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'قيد المتابعة',
      summary TEXT NOT NULL DEFAULT '',
      arabic_text TEXT NOT NULL DEFAULT '',
      english_text TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      raw_item_id TEXT,
      linked_person_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      device_name TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT DEFAULT NULL,
      deleted_by TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL,
      FOREIGN KEY (raw_item_id) REFERENCES raw_items(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_memos_ref ON memos(normalized_reference);
    CREATE INDEX IF NOT EXISTS idx_memos_date ON memos(memo_date);
    CREATE INDEX IF NOT EXISTS idx_memos_type ON memos(memo_type);
  `);

  // Safe forward migration for existing DBs created before sha256_hash column
  const backupCols = db.prepare('PRAGMA table_info(backups)').all() as Array<{name: string}>;
  if (!backupCols.some((c) => c.name === 'sha256_hash')) {
    db.exec("ALTER TABLE backups ADD COLUMN sha256_hash TEXT NOT NULL DEFAULT ''");
  }

  // Safe forward migrations for Batch 2: extra person fields + soft-delete recycle bin
  const personCols = db.prepare('PRAGMA table_info(persons)').all() as Array<{name: string}>;
  const pNames = new Set(personCols.map((c) => c.name));
  if (!pNames.has('place_of_birth')) db.exec("ALTER TABLE persons ADD COLUMN place_of_birth TEXT NOT NULL DEFAULT ''");
  if (!pNames.has('occupation')) db.exec("ALTER TABLE persons ADD COLUMN occupation TEXT NOT NULL DEFAULT ''");
  if (!pNames.has('phone')) db.exec("ALTER TABLE persons ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
  if (!pNames.has('deleted_at')) db.exec('ALTER TABLE persons ADD COLUMN deleted_at TEXT DEFAULT NULL');
  if (!pNames.has('deleted_by')) db.exec("ALTER TABLE persons ADD COLUMN deleted_by TEXT NOT NULL DEFAULT ''");

  const eventCols = db.prepare('PRAGMA table_info(events)').all() as Array<{name: string}>;
  const eNames = new Set(eventCols.map((c) => c.name));
  if (!eNames.has('deleted_at')) db.exec('ALTER TABLE events ADD COLUMN deleted_at TEXT DEFAULT NULL');
  if (!eNames.has('deleted_by')) db.exec("ALTER TABLE events ADD COLUMN deleted_by TEXT NOT NULL DEFAULT ''");
}

function seedNameDictionary(db: DatabaseSync): void {
  const row = db.prepare('SELECT COUNT(*) as c FROM name_dictionary').get() as {c: number};
  if (row && row.c > 0) return;

  const entries: Array<[string, string[], string, string[]]> = [
    ['محمد', ['محمّد', 'محممد', 'محد'], 'Mohammed', ['Mohamed', 'Muhammad', 'Mohammad', 'Muhamad', 'Mohd']],
    ['أحمد', ['احمد', 'أحمّد', 'آحمد'], 'Ahmed', ['Ahmad', 'Ahmet']],
    ['علي', ['على', 'عليّ'], 'Ali', ['Aly']],
    ['إبراهيم', ['ابراهيم', 'إبراھيم', 'ابرهم'], 'Ibrahim', ['Ebrahim', 'Ibraheem', 'Brahim']],
    ['خالد', ['خالـد', 'خالدٌ'], 'Khaled', ['Khalid']],
    ['عمر', ['عمـر', 'عُمر'], 'Omar', ['Omer', 'Umar']],
    ['يوسف', ['يوسُف', 'يوسـف'], 'Youssef', ['Yousef', 'Yusuf', 'Yosef', 'Joseph']],
    ['عبدالله', ['عبد الله', 'عبداللة', 'عبد اللة'], 'Abdullah', ['Abdallah', 'Abdellah', 'Abdoolah']],
    ['عبدالرحمن', ['عبد الرحمن', 'عبدالرحمان', 'عبد الرحمان'], 'Abdulrahman', ['Abdelrahman', 'Abdurrahman', 'Abdul Rahman']],
    ['سالم', ['سالـم', 'سآلم'], 'Salem', ['Salim']],
    ['حسن', ['حسـن', 'حسّن'], 'Hassan', ['Hasan']],
    ['حسين', ['حسيـن', 'حُسَين'], 'Hussein', ['Hussain', 'Husein', 'Hossein']],
    ['مصطفى', ['مصطفي', 'مُصطفى'], 'Mostafa', ['Mustafa', 'Moustafa']],
    ['طارق', ['طارقٌ', 'تارق'], 'Tarek', ['Tariq', 'Tarik']],
    ['فاطمة', ['فاطمه', 'فاطـمة'], 'Fatima', ['Fatma', 'Fatemah', 'Fatema']],
    ['عائشة', ['عائشه', 'عايشة', 'عايشه'], 'Aisha', ['Ayesha', 'Aicha', 'Aysha']],
    ['مريم', ['مريـم', 'مريّم'], 'Maryam', ['Mariam', 'Meriem', 'Miriam']],
    ['سارة', ['ساره', 'سارّة'], 'Sara', ['Sarah']],
    ['نور', ['نورٌ', 'نـور'], 'Noor', ['Nour', 'Nur']],
    ['سعيد', ['سعيـد', 'سَعِيد'], 'Saeed', ['Said', 'Sayed']],
    ['صلاح', ['صلآح', 'صـلاح'], 'Salah', ['Salaah']],
    ['جمال', ['جمـال', 'جَمال'], 'Gamal', ['Jamal', 'Djamal']],
    ['كريم', ['كريـم', 'كَرِيم'], 'Karim', ['Kareem']],
    ['وليد', ['وليـد', 'وَلِيد'], 'Walid', ['Waleed']],
    ['ياسر', ['ياسـر', 'ياسِر'], 'Yasser', ['Yaser', 'Yasir']],
    ['ماجد', ['ماجـد', 'ماجِد'], 'Majed', ['Majid']],
    ['ناصر', ['ناصـر', 'ناصِر'], 'Nasser', ['Naser', 'Nasir']],
    ['فيصل', ['فيصـل', 'فَيصَل'], 'Faisal', ['Faysal', 'Feisal']],
    ['سليمان', ['سليمآن', 'سُليمان'], 'Sulaiman', ['Suleiman', 'Soliman', 'Salomon']],
    ['عثمان', ['عثمآن', 'عُثمان'], 'Othman', ['Osman', 'Usman', 'Uthman']],
    ['زياد', ['زيـاد', 'زِياد'], 'Ziad', ['Zeyad', 'Ziyad']],
    ['رامي', ['رامى', 'رامـي'], 'Rami', ['Ramy']],
  ];

  const ts = nowIso();
  const stmt = db.prepare(`
    INSERT INTO name_dictionary (id, arabic_canonical, arabic_variants_json, english_canonical, english_variants_json, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const [arCan, arVars, enCan, enVars] of entries) {
    stmt.run(newId(), arCan, JSON.stringify(arVars), enCan, JSON.stringify(enVars), ts, ts, DEVICE_NAME);
  }
}

export function writeAuditLog(
  userId: string | null,
  username: string,
  action: string,
  tableName: string,
  recordId: string,
  summary: string,
  details: Record<string, unknown> = {},
  deviceName = DEVICE_NAME
): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO audit_logs (id, user_id, username, action, table_name, record_id, summary, details_json, device_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(newId(), userId, username, action, tableName, recordId, summary, JSON.stringify(details), deviceName, nowIso());
}

export function parseJsonSafe<T>(val: string | null | undefined, fallback: T): T {
  if (!val) return fallback;
  try {
    return JSON.parse(val) as T;
  } catch {
    return fallback;
  }
}

export function appendUniqueId(jsonStr: string | null | undefined, id: string): string {
  const arr = parseJsonSafe<string[]>(jsonStr, []);
  if (id && !arr.includes(id)) arr.push(id);
  return JSON.stringify(arr);
}

export function getSystemSetting<T>(key: string, fallback: T): T {
  const db = getDb();
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as {value: string} | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}

export function setSystemSetting(key: string, value: unknown): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(key, JSON.stringify(value), nowIso());
}
