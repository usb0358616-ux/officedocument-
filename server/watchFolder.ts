import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BACKUPS_DIR,
  DATA_DIR,
  INBOX_WATCH_DIR,
  RAW_VAULT_DIR,
  TEMP_UPLOADS_DIR,
  WORKING_DIR,
  getDb,
  newId,
  nowIso,
} from './db.ts';
import {processRawItem, saveToRawVault} from './processor.ts';

const SETTINGS_KEY = 'watch_folder_config';

const SUPPORTED_EXTS = new Set([
  '.pdf',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.bmp',
  '.tif',
  '.tiff',
  '.xlsx',
  '.xls',
  '.csv',
  '.docx',
  '.txt',
  '.md',
]);

const IGNORED_EXTS = new Set(['.tmp', '.part', '.crdownload', '.download', '.swp', '.lock']);

const MAX_WATCH_FILE_BYTES = 100 * 1024 * 1024; // 100 MB per document

export interface WatchFolderConfig {
  enabled: boolean;
  folder_path: string;
  poll_interval_sec: number;
  auto_process: boolean;
  default_sender_name: string;
  default_entity_id: string | null;
  default_entity_name: string;
  is_legacy_import: boolean;
}

export interface WatchFolderHistoryEntry {
  id: string;
  source_path: string;
  filename: string;
  file_size: number;
  mtime_ms: number;
  sha256_hash: string;
  raw_item_id: string | null;
  status: 'processed' | 'needs_review' | 'saved_only' | 'skipped_duplicate' | 'error';
  error_message: string;
  created_at: string;
  updated_at: string;
}

interface WatchRuntimeState {
  scanning: boolean;
  paused: boolean;
  current_file: string;
  current_index: number;
  queue_total: number;
  processed_in_run: number;
  skipped_in_run: number;
  failed_in_run: number;
  last_scan_at: string | null;
  last_error: string;
}

const DEFAULT_CONFIG: WatchFolderConfig = {
  enabled: false,
  folder_path: INBOX_WATCH_DIR,
  poll_interval_sec: 15,
  auto_process: true,
  default_sender_name: 'مجلد المراقبة التلقائي',
  default_entity_id: null,
  default_entity_name: '',
  is_legacy_import: false,
};

const runtime: WatchRuntimeState = {
  scanning: false,
  paused: false,
  current_file: '',
  current_index: 0,
  queue_total: 0,
  processed_in_run: 0,
  skipped_in_run: 0,
  failed_in_run: 0,
  last_scan_at: null,
  last_error: '',
};

let timer: ReturnType<typeof setInterval> | null = null;
let currentIntervalSec = 0;

function mimeFromExt(ext: string): string {
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.bmp':
      return 'image/bmp';
    case '.tif':
    case '.tiff':
      return 'image/tiff';
    case '.xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case '.xls':
      return 'application/vnd.ms-excel';
    case '.csv':
      return 'text/csv';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.txt':
    case '.md':
      return 'text/plain';
    default:
      return 'application/octet-stream';
  }
}

function isInsideOrEqual(candidate: string, protectedDir: string): boolean {
  const c = path.resolve(candidate);
  const p = path.resolve(protectedDir);
  return c === p || c.startsWith(p + path.sep);
}

export function validateWatchFolderPath(rawPath: string): {ok: true; resolved: string} | {ok: false; error: string} {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) {
    return {ok: false, error: 'يرجى تحديد مسار مجلد المراقبة'};
  }
  if (trimmed.includes('\0')) {
    return {ok: false, error: 'المسار يحتوي على أحرف غير صالحة'};
  }
  const resolved = path.resolve(trimmed);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    return {ok: false, error: 'لا يُسمح بمراقبة القرص الجذر بالكامل، اختر مجلداً فرعياً مخصصاً للوارد'};
  }

  // Prevent infinite loop by rejecting internal immutable/backup/temp directories
  const forbidden = [
    {dir: RAW_VAULT_DIR, label: 'مخزن البيانات الخام (raw_vault)'},
    {dir: BACKUPS_DIR, label: 'مجلد النسخ الاحتياطي (backups)'},
    {dir: WORKING_DIR, label: 'مجلد المعالجة المؤقتة (working)'},
    {dir: TEMP_UPLOADS_DIR, label: 'مجلد الرفع المؤقت (.tmp_uploads)'},
  ];
  for (const item of forbidden) {
    if (isInsideOrEqual(resolved, item.dir) || isInsideOrEqual(item.dir, resolved)) {
      return {ok: false, error: `لا يمكن مراقبة ${item.label} أو مجلد يحتوي عليه لتجنب تكرار الملفات`};
    }
  }
  if (resolved === path.resolve(DATA_DIR)) {
    return {ok: false, error: 'اختر مجلداً فرعياً مثل data/inbox_watch بدلاً من مجلد data الرئيسي'};
  }

  if (resolved === path.resolve(INBOX_WATCH_DIR)) {
    fs.mkdirSync(resolved, {recursive: true});
    return {ok: true, resolved};
  }

  if (!fs.existsSync(resolved)) {
    return {ok: false, error: 'المسار غير موجود على هذا الجهاز. أنشئ المجلد أولاً أو تأكد من كتابته بشكل صحيح'};
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    return {ok: false, error: 'المسار المحدد يشير إلى ملف وليس مجلداً'};
  }
  try {
    fs.accessSync(resolved, fs.constants.R_OK);
  } catch {
    return {ok: false, error: 'لا توجد صلاحية قراءة لهذا المجلد (في Termux نفّذ termux-setup-storage أولاً)'};
  }
  return {ok: true, resolved};
}

export function getWatchFolderConfig(): WatchFolderConfig {
  const db = getDb();
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(SETTINGS_KEY) as {value: string} | undefined;
  if (!row) return {...DEFAULT_CONFIG};
  try {
    const parsed = JSON.parse(row.value) as Partial<WatchFolderConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      folder_path: typeof parsed.folder_path === 'string' && parsed.folder_path.trim() ? parsed.folder_path.trim() : INBOX_WATCH_DIR,
      poll_interval_sec: Math.min(3600, Math.max(5, Number(parsed.poll_interval_sec) || 15)),
      auto_process: parsed.auto_process !== false,
      default_sender_name: typeof parsed.default_sender_name === 'string' ? parsed.default_sender_name.trim() : DEFAULT_CONFIG.default_sender_name,
      default_entity_id: typeof parsed.default_entity_id === 'string' && parsed.default_entity_id.trim() ? parsed.default_entity_id.trim() : null,
      default_entity_name: typeof parsed.default_entity_name === 'string' ? parsed.default_entity_name.trim() : '',
      is_legacy_import: Boolean(parsed.is_legacy_import),
    };
  } catch {
    return {...DEFAULT_CONFIG};
  }
}

export function updateWatchFolderConfig(patch: Partial<WatchFolderConfig>): WatchFolderConfig {
  const current = getWatchFolderConfig();
  const targetPathRaw = patch.folder_path !== undefined ? String(patch.folder_path) : current.folder_path;
  const check = validateWatchFolderPath(targetPathRaw);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const next: WatchFolderConfig = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : current.enabled,
    folder_path: check.resolved,
    poll_interval_sec:
      patch.poll_interval_sec !== undefined
        ? Math.min(3600, Math.max(5, Math.round(Number(patch.poll_interval_sec) || 15)))
        : current.poll_interval_sec,
    auto_process: patch.auto_process !== undefined ? Boolean(patch.auto_process) : current.auto_process,
    default_sender_name:
      patch.default_sender_name !== undefined ? String(patch.default_sender_name).trim().slice(0, 120) : current.default_sender_name,
    default_entity_id:
      patch.default_entity_id !== undefined ? (String(patch.default_entity_id || '').trim() || null) : current.default_entity_id,
    default_entity_name:
      patch.default_entity_name !== undefined ? String(patch.default_entity_name).trim().slice(0, 160) : current.default_entity_name,
    is_legacy_import: patch.is_legacy_import !== undefined ? Boolean(patch.is_legacy_import) : current.is_legacy_import,
  };

  const db = getDb();
  const ts = nowIso();
  db.prepare(`
    INSERT INTO system_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `).run(SETTINGS_KEY, JSON.stringify(next), ts);

  runtime.last_error = '';
  restartSchedulerIfNeeded(next);
  return next;
}

function collectCandidateFiles(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 3) return out;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, {withFileTypes: true});
  } catch {
    return out;
  }
  for (const entry of entries) {
    const name = entry.name;
    if (!name || name.startsWith('.') || name.startsWith('~$')) continue;
    const full = path.join(dir, name);
    if (entry.isDirectory()) {
      collectCandidateFiles(full, depth + 1, out);
    } else if (entry.isFile()) {
      const ext = path.extname(name).toLowerCase();
      if (IGNORED_EXTS.has(ext) || !SUPPORTED_EXTS.has(ext)) continue;
      out.push(full);
    }
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isFileStable(filePath: string, initialStat: fs.Stats, waitMs: number): Promise<fs.Stats | null> {
  if (waitMs > 0) {
    await sleep(waitMs);
  }
  try {
    const secondStat = fs.statSync(filePath);
    if (!secondStat.isFile()) return null;
    if (secondStat.size !== initialStat.size || Math.round(secondStat.mtimeMs) !== Math.round(initialStat.mtimeMs)) {
      return null; // Still being copied/written
    }
    return secondStat;
  } catch {
    return null;
  }
}

export function listWatchFolderHistory(limit = 50): WatchFolderHistoryEntry[] {
  const db = getDb();
  return db
    .prepare('SELECT * FROM watch_folder_files ORDER BY updated_at DESC LIMIT ?')
    .all(Math.max(1, Math.min(200, limit))) as unknown as WatchFolderHistoryEntry[];
}

export function getWatchFolderStatus() {
  const db = getDb();
  const config = getWatchFolderConfig();
  const countsRows = db
    .prepare('SELECT status, COUNT(*) as c FROM watch_folder_files GROUP BY status')
    .all() as Array<{status: string; c: number}>;
  const counts: Record<string, number> = {
    processed: 0,
    needs_review: 0,
    saved_only: 0,
    skipped_duplicate: 0,
    error: 0,
  };
  for (const r of countsRows) {
    counts[r.status] = r.c;
  }
  const pathCheck = validateWatchFolderPath(config.folder_path);
  return {
    config,
    default_folder_path: INBOX_WATCH_DIR,
    path_valid: pathCheck.ok,
    path_error: pathCheck.ok ? '' : pathCheck.error,
    runtime: {...runtime},
    counts,
    history: listWatchFolderHistory(40),
  };
}

export function pauseWatchFolder(): void {
  runtime.paused = true;
}

export function resumeWatchFolder(): void {
  runtime.paused = false;
  void scanWatchFolderNow();
}

export function retryFailedWatchItems(): number {
  const db = getDb();
  const res = db.prepare("DELETE FROM watch_folder_files WHERE status = 'error'").run();
  return Number(res.changes || 0);
}

/**
 * Scans the configured watch folder and processes new/changed files strictly sequentially.
 * Never modifies or deletes source files in the watched folder.
 */
export async function scanWatchFolderNow(options?: {stabilityWaitMs?: number}): Promise<{
  started: boolean;
  processed: number;
  skipped: number;
  failed: number;
  reason?: string;
}> {
  if (runtime.scanning) {
    return {started: false, processed: 0, skipped: 0, failed: 0, reason: 'already_scanning'};
  }
  if (runtime.paused) {
    return {started: false, processed: 0, skipped: 0, failed: 0, reason: 'paused'};
  }

  const config = getWatchFolderConfig();
  const check = validateWatchFolderPath(config.folder_path);
  if (!check.ok) {
    runtime.last_error = check.error;
    runtime.last_scan_at = nowIso();
    return {started: false, processed: 0, skipped: 0, failed: 0, reason: check.error};
  }

  const db = getDb();
  const candidates = collectCandidateFiles(check.resolved).sort();

  // Filter to files not yet recorded with the same size + mtime
  const pending: Array<{fullPath: string; stat: fs.Stats}> = [];
  const lookupStmt = db.prepare('SELECT file_size, mtime_ms, status FROM watch_folder_files WHERE source_path = ?');

  for (const fullPath of candidates) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stat.size <= 0 || stat.size > MAX_WATCH_FILE_BYTES) continue;
    const mtimeRounded = Math.round(stat.mtimeMs);
    const seen = lookupStmt.get(fullPath) as {file_size: number; mtime_ms: number; status: string} | undefined;
    if (seen && seen.file_size === stat.size && seen.mtime_ms === mtimeRounded) {
      continue;
    }
    pending.push({fullPath, stat});
  }

  runtime.scanning = true;
  runtime.last_scan_at = nowIso();
  runtime.last_error = '';
  runtime.queue_total = pending.length;
  runtime.current_index = 0;
  runtime.current_file = '';
  runtime.processed_in_run = 0;
  runtime.skipped_in_run = 0;
  runtime.failed_in_run = 0;

  const waitMs = options?.stabilityWaitMs ?? 800;

  const upsertWatchRecord = db.prepare(`
    INSERT INTO watch_folder_files (
      id, source_path, filename, file_size, mtime_ms, sha256_hash, raw_item_id, status, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(source_path) DO UPDATE SET
      filename = excluded.filename,
      file_size = excluded.file_size,
      mtime_ms = excluded.mtime_ms,
      sha256_hash = excluded.sha256_hash,
      raw_item_id = excluded.raw_item_id,
      status = excluded.status,
      error_message = excluded.error_message,
      updated_at = excluded.updated_at
  `);

  try {
    for (let i = 0; i < pending.length; i++) {
      if (runtime.paused) {
        break;
      }
      const {fullPath, stat} = pending[i];
      const filename = path.basename(fullPath);
      runtime.current_index = i + 1;
      runtime.current_file = filename;

      const stableStat = await isFileStable(fullPath, stat, waitMs);
      if (!stableStat) {
        // File still being written or removed; skip for next poll
        runtime.skipped_in_run += 1;
        continue;
      }

      try {
        const buffer = fs.readFileSync(fullPath);
        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
        const ts = nowIso();

        // Check existing raw vault record by SHA-256 to prevent duplicate ingestion
        const existingRaw = db
          .prepare('SELECT id FROM raw_items WHERE sha256_hash = ? ORDER BY received_at ASC LIMIT 1')
          .get(sha256) as {id: string} | undefined;

        if (existingRaw) {
          upsertWatchRecord.run(
            newId(),
            fullPath,
            filename,
            stableStat.size,
            Math.round(stableStat.mtimeMs),
            sha256,
            existingRaw.id,
            'skipped_duplicate',
            'هذا الملف محفوظ مسبقاً في مخزن الخام بنفس البصمة الرقمية',
            ts,
            ts
          );
          runtime.skipped_in_run += 1;
          continue;
        }

        const ext = path.extname(filename).toLowerCase();
        const saved = saveToRawVault(
          buffer,
          filename,
          mimeFromExt(ext),
          config.default_sender_name || 'مجلد المراقبة التلقائي',
          config.default_entity_id,
          config.default_entity_name,
          config.is_legacy_import
        );

        let watchStatus: WatchFolderHistoryEntry['status'] = 'saved_only';
        if (config.auto_process) {
          await processRawItem(saved.rawItemId);
          const updatedRow = db.prepare('SELECT status FROM raw_items WHERE id = ?').get(saved.rawItemId) as
            | {status: string}
            | undefined;
          watchStatus = updatedRow?.status === 'processed' ? 'processed' : 'needs_review';
        }

        upsertWatchRecord.run(
          newId(),
          fullPath,
          filename,
          stableStat.size,
          Math.round(stableStat.mtimeMs),
          sha256,
          saved.rawItemId,
          watchStatus,
          '',
          ts,
          nowIso()
        );
        runtime.processed_in_run += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'خطأ أثناء استيراد أو معالجة الملف';
        const ts = nowIso();
        upsertWatchRecord.run(
          newId(),
          fullPath,
          filename,
          stableStat.size,
          Math.round(stableStat.mtimeMs),
          '',
          null,
          'error',
          msg.slice(0, 400),
          ts,
          ts
        );
        runtime.failed_in_run += 1;
      }
    }
  } finally {
    runtime.scanning = false;
    runtime.current_file = '';
    runtime.last_scan_at = nowIso();
  }

  return {
    started: true,
    processed: runtime.processed_in_run,
    skipped: runtime.skipped_in_run,
    failed: runtime.failed_in_run,
  };
}

function restartSchedulerIfNeeded(config: WatchFolderConfig): void {
  if (timer && currentIntervalSec !== config.poll_interval_sec) {
    clearInterval(timer);
    timer = null;
  }
  if (!config.enabled) {
    if (timer) {
      clearInterval(timer);
      timer = null;
      currentIntervalSec = 0;
    }
    return;
  }
  if (!timer) {
    currentIntervalSec = config.poll_interval_sec;
    timer = setInterval(() => {
      const latest = getWatchFolderConfig();
      if (!latest.enabled || runtime.paused || runtime.scanning) return;
      void scanWatchFolderNow();
    }, currentIntervalSec * 1000);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }
}

export function startWatchFolderScheduler(): void {
  const config = getWatchFolderConfig();
  restartSchedulerIfNeeded(config);
  if (config.enabled) {
    const startupTimer = setTimeout(() => {
      if (!runtime.paused && !runtime.scanning) {
        void scanWatchFolderNow();
      }
    }, 3000);
    if (typeof startupTimer.unref === 'function') {
      startupTimer.unref();
    }
  }
}
