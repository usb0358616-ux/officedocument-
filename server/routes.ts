import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import express from 'express';
import multer from 'multer';
import * as XLSX from 'xlsx';
import QRCode from 'qrcode';
import {
  getDb,
  newId,
  nowIso,
  DEVICE_NAME,
  DATA_DIR,
  DB_PATH,
  RAW_VAULT_DIR,
  BACKUPS_DIR,
  TEMP_UPLOADS_DIR,
  WORKING_DIR,
  writeAuditLog,
  parseJsonSafe,
  appendUniqueId,
  getSystemSetting,
  setSystemSetting,
} from './db.ts';

const execFileAsync = promisify(execFile);
import {
  hashPassword,
  verifyPassword,
  createToken,
  needsInitialSetup,
  verifyEnvAdminPasscode,
  requireAuth,
  requireRole,
  type AuthedRequest,
  type AuthUser,
  type UserRole,
} from './auth.ts';
import {
  normalizeArabic,
  normalizeEnglish,
  normalizePassport,
  normalizeReference,
  passportsAreLookalike,
  englishNameSearchKey,
  parseAndValidateDate,
  parseMrzFromText,
  extractStructuredHighlights,
} from './textEngine.ts';
import {
  getWatchFolderStatus,
  pauseWatchFolder,
  resumeWatchFolder,
  retryFailedWatchItems,
  scanWatchFolderNow,
  updateWatchFolderConfig,
} from './watchFolder.ts';
import {
  saveToRawVault,
  processRawItem,
  resolveVaultFile,
  checkTesseractCli,
  applyClientOcrResult,
  buildReviewDraft,
  commitReviewRows,
  isKnownTabularHeader,
  renderPdfPagesToImages,
  type PdfPageOcrSummary,
  type ReviewDraft,
  type ReviewRow,
} from './processor.ts';
import {createFullBackup, resolveBackupFile, restoreFromBackupZip, verifyBackupZip} from './backup.ts';
import {exportSyncBundle, exportFullSyncZip, importSyncBundle, importFullSyncZip, type SyncBundle} from './sync.ts';

function safeUnlink(filePath?: string): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup error
  }
}

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(TEMP_UPLOADS_DIR, {recursive: true});
    cb(null, TEMP_UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
    cb(null, `up_${Date.now()}_${newId().slice(0, 8)}${ext}`);
  },
});

const uploadRawDisk = multer({
  storage: diskStorage,
  limits: {fileSize: 100 * 1024 * 1024}, // 100MB max per raw file
});

const uploadArchiveDisk = multer({
  storage: diskStorage,
  limits: {fileSize: 2 * 1024 * 1024 * 1024}, // up to 2GB for full backup/sync ZIPs on disk
});

function checkLocalTesseractJsAssets(): {core_ready: boolean; langs: string[]} {
  const pubDir = path.resolve(process.cwd(), 'public');
  const distDir = path.resolve(process.cwd(), 'dist');
  const checkDir = fs.existsSync(path.join(pubDir, 'tesseract')) ? pubDir : distDir;
  const coreReady = fs.existsSync(path.join(checkDir, 'tesseract', 'worker.min.js'));
  const tessdataDir = path.join(checkDir, 'tessdata');
  const langs: string[] = [];
  if (fs.existsSync(tessdataDir)) {
    for (const f of fs.readdirSync(tessdataDir)) {
      const m = f.match(/^([a-z]{3})\.traineddata(\.gz)?$/i);
      if (m && !langs.includes(m[1].toLowerCase())) {
        langs.push(m[1].toLowerCase());
      }
    }
  }
  return {core_ready: coreReady, langs};
}

function isTlsEnabled(): boolean {
  const c = (process.env.TLS_CERT_PATH || '').trim();
  const k = (process.env.TLS_KEY_PATH || '').trim();
  return Boolean(c && k && fs.existsSync(c) && fs.existsSync(k));
}

export const apiRouter = express.Router();

// ---------- Helper Functions ----------

function getLocalLanUrls(port: number): string[] {
  const proto = isTlsEnabled() ? 'https' : 'http';
  const urls: string[] = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const net of ifaces[name] || []) {
        if (net.family === 'IPv4' && !net.internal) {
          urls.push(`${proto}://${net.address}:${port}`);
        }
      }
    }
  } catch {
    // Some Android/Termux builds restrict os.networkInterfaces() without root
  }
  if (urls.length === 0) {
    urls.push(`${proto}://127.0.0.1:${port}`);
  }
  return urls;
}

function getDeviceNameFromReq(req: AuthedRequest): string {
  const header = req.headers['x-device-name'];
  if (typeof header === 'string' && header.trim()) {
    try {
      return decodeURIComponent(header.trim()).slice(0, 64);
    } catch {
      return header.trim().slice(0, 64);
    }
  }
  return DEVICE_NAME;
}

function handleExpectedVersion(
  req: AuthedRequest,
  table: 'persons' | 'events' | 'entities' | 'attachments',
  existing: Record<string, unknown>,
  incomingPayload: Record<string, unknown>
): string | null {
  const expectedVer = Number(req.body?.expected_version);
  const currentVer = Number(existing.version || 1);
  if (Number.isFinite(expectedVer) && expectedVer > 0 && expectedVer !== currentVer) {
    const db = getDb();
    const cid = newId();
    const ts = nowIso();
    const incomingDevice = getDeviceNameFromReq(req);
    db.prepare(`
      INSERT INTO sync_conflicts (
        id, table_name, record_id, server_record_json, incoming_record_json,
        server_device, incoming_device, server_updated_at, incoming_updated_at,
        status, created_at, updated_at, device_name, version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, 1)
    `).run(
      cid,
      table,
      String(existing.id),
      JSON.stringify(existing),
      JSON.stringify({...existing, ...incomingPayload, device_name: incomingDevice, updated_at: ts}),
      String(existing.device_name || DEVICE_NAME),
      incomingDevice,
      String(existing.updated_at || ts),
      ts,
      ts,
      ts,
      DEVICE_NAME
    );
    return cid;
  }
  return null;
}

// ---------- Health & Public Auth Status ----------

apiRouter.get('/health', async (_req, res) => {
  const tess = await checkTesseractCli();
  res.json({
    ok: true,
    device_name: DEVICE_NAME,
    needs_setup: needsInitialSetup(),
    tesseract_cli: tess,
    time: nowIso(),
  });
});

apiRouter.get('/auth/status', (_req, res) => {
  const hasEnvPass = Boolean((process.env.ADMIN_PASSCODE || '').trim());
  res.json({
    needs_setup: needsInitialSetup(),
    has_env_override: hasEnvPass,
    device_name: DEVICE_NAME,
  });
});

// One-time first-run admin bootstrap (locks automatically once any user exists or ADMIN_PASSCODE is set)
apiRouter.post('/auth/bootstrap', (req, res) => {
  if (!needsInitialSetup()) {
    res.status(409).json({error: 'تمت تهيئة حساب المدير مسبقاً'});
    return;
  }
  const username = String(req.body?.username || 'admin').trim().toLowerCase();
  const fullName = String(req.body?.full_name || 'مدير النظام').trim();
  const password = String(req.body?.password || '');
  if (!username || username.length < 3) {
    res.status(400).json({error: 'اسم المستخدم يجب أن يكون 3 أحرف على الأقل'});
    return;
  }
  if (password.length < 6) {
    res.status(400).json({error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل'});
    return;
  }

  const db = getDb();
  const id = newId();
  const ts = nowIso();
  const hash = hashPassword(password);
  db.prepare(`
    INSERT INTO users (id, username, full_name, password_hash, role, is_active, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, 'admin', 1, ?, ?, ?, 1)
  `).run(id, username, fullName, hash, ts, ts, getDeviceNameFromReq(req));

  const user: AuthUser = {id, username, full_name: fullName, role: 'admin', is_active: 1};
  const token = createToken(user);
  writeAuditLog(id, username, 'setup', 'users', id, 'تهيئة حساب المدير الأول للنظام', {}, getDeviceNameFromReq(req));
  res.status(201).json({token, user});
});

apiRouter.post('/auth/login', (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!username || !password) {
    res.status(400).json({error: 'يرجى إدخال اسم المستخدم وكلمة المرور'});
    return;
  }

  // Env ADMIN_PASSCODE override for admin account
  if (username === 'admin') {
    const envUser = verifyEnvAdminPasscode(password);
    if (envUser) {
      const token = createToken(envUser);
      writeAuditLog(envUser.id, envUser.username, 'login', 'users', envUser.id, 'تسجيل دخول المدير', {}, getDeviceNameFromReq(req));
      res.json({token, user: envUser});
      return;
    }
  }

  const db = getDb();
  const row = db
    .prepare('SELECT id, username, full_name, password_hash, role, is_active FROM users WHERE LOWER(username) = ?')
    .get(username) as (AuthUser & {password_hash: string}) | undefined;

  if (!row || !row.is_active || !verifyPassword(password, row.password_hash)) {
    res.status(401).json({error: 'اسم المستخدم أو كلمة المرور غير صحيحة'});
    return;
  }

  const user: AuthUser = {id: row.id, username: row.username, full_name: row.full_name, role: row.role, is_active: row.is_active};
  const token = createToken(user);
  writeAuditLog(user.id, user.username, 'login', 'users', user.id, 'تسجيل دخول إلى النظام', {}, getDeviceNameFromReq(req));
  res.json({token, user});
});

apiRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({user: req.user, device_name: DEVICE_NAME});
});

// ---------- All routes below require authentication ----------
apiRouter.use(requireAuth);

// ---------- System Info & Stats ----------

apiRouter.get('/stats', async (_req, res) => {
  const db = getDb();
  const personsCount = (db.prepare('SELECT COUNT(*) as c FROM persons WHERE deleted_at IS NULL').get() as {c: number}).c;
  const eventsCount = (db.prepare('SELECT COUNT(*) as c FROM events WHERE deleted_at IS NULL').get() as {c: number}).c;
  const memosCount = (db.prepare('SELECT COUNT(*) as c FROM memos WHERE deleted_at IS NULL').get() as {c: number}).c;
  const entitiesCount = (db.prepare('SELECT COUNT(*) as c FROM entities').get() as {c: number}).c;
  const attachmentsCount = (db.prepare('SELECT COUNT(*) as c FROM attachments').get() as {c: number}).c;
  const trashCount =
    (db.prepare('SELECT COUNT(*) as c FROM persons WHERE deleted_at IS NOT NULL').get() as {c: number}).c +
    (db.prepare('SELECT COUNT(*) as c FROM events WHERE deleted_at IS NOT NULL').get() as {c: number}).c +
    (db.prepare('SELECT COUNT(*) as c FROM memos WHERE deleted_at IS NOT NULL').get() as {c: number}).c;
  const rawTotal = (db.prepare('SELECT COUNT(*) as c FROM raw_items').get() as {c: number}).c;
  const rawPending = (db.prepare("SELECT COUNT(*) as c FROM raw_items WHERE status IN ('new', 'processing', 'needs_review')").get() as {c: number}).c;
  const rawProcessed = (db.prepare("SELECT COUNT(*) as c FROM raw_items WHERE status = 'processed'").get() as {c: number}).c;
  const pendingConflicts = (db.prepare("SELECT COUNT(*) as c FROM sync_conflicts WHERE status = 'pending'").get() as {c: number}).c;
  const lastBackup = db.prepare('SELECT filename, created_at, file_size, backup_type FROM backups ORDER BY created_at DESC LIMIT 1').get() as
    | {filename: string; created_at: string; file_size: number; backup_type: string}
    | undefined;
  const totalBackups = (db.prepare('SELECT COUNT(*) as c FROM backups').get() as {c: number}).c;
  const daysSinceBackup = lastBackup
    ? Math.floor((Date.now() - new Date(lastBackup.created_at).getTime()) / (1000 * 60 * 60 * 24))
    : null;
  const backupOverdue7 = !lastBackup || (daysSinceBackup !== null && daysSinceBackup >= 7);

  // Expiry counts across BOTH persons.passport_expiry AND documents.expiry_date (deduped)
  const seenExpiry = new Set<string>();
  const expCandidates: string[] = [];
  const pExpRows = db
    .prepare("SELECT id, normalized_passport, passport_expiry FROM persons WHERE deleted_at IS NULL AND TRIM(COALESCE(passport_expiry, '')) != ''")
    .all() as Array<{id: string; normalized_passport: string; passport_expiry: string}>;
  for (const r of pExpRows) {
    seenExpiry.add(`${r.id}|${r.normalized_passport}`);
    expCandidates.push(r.passport_expiry);
  }
  const dExpRows = db
    .prepare("SELECT d.person_id, d.normalized_doc_number, d.expiry_date FROM documents d JOIN persons p ON p.id = d.person_id WHERE d.deleted_at IS NULL AND p.deleted_at IS NULL AND TRIM(COALESCE(d.expiry_date, '')) != ''")
    .all() as Array<{person_id: string; normalized_doc_number: string; expiry_date: string}>;
  for (const r of dExpRows) {
    const key = `${r.person_id}|${r.normalized_doc_number}`;
    if (seenExpiry.has(key)) continue;
    seenExpiry.add(key);
    expCandidates.push(r.expiry_date);
  }
  const todayNoon = new Date();
  todayNoon.setHours(12, 0, 0, 0);
  let expiredDocs = 0;
  let expiringSoonDocs = 0;
  for (const expStr of expCandidates) {
    const m = expStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) continue;
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    const diff = Math.round((dt.getTime() - todayNoon.getTime()) / (1000 * 60 * 60 * 24));
    if (diff < 0) expiredDocs++;
    else if (diff <= 30) expiringSoonDocs++;
  }
  const pendingHeldEvents = (
    db.prepare(`
      SELECT COUNT(*) as c FROM events
      WHERE deleted_at IS NULL AND status IN ('محتجز', 'محتجزة', 'قيد المتابعة', 'جاري', 'معلق')
    `).get() as {c: number}
  ).c;

  const recentRaw = db
    .prepare('SELECT id, original_filename, status, received_at, sender_entity_name, file_extension, duplicate_of_id FROM raw_items ORDER BY received_at DESC LIMIT 6')
    .all();
  const recentEvents = db
    .prepare(`
      SELECT e.id, e.event_type, e.event_date, e.reference_number, e.status,
             p.full_name_ar, p.full_name_en, p.id as person_id, en.name as entity_name
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      LEFT JOIN entities en ON en.id = e.entity_id
      ORDER BY e.event_date DESC, e.created_at DESC
      LIMIT 6
    `)
    .all();
  const tess = await checkTesseractCli();

  res.json({
    counts: {
      persons: personsCount,
      events: eventsCount,
      memos: memosCount,
      entities: entitiesCount,
      attachments: attachmentsCount,
      raw_total: rawTotal,
      raw_pending: rawPending,
      raw_processed: rawProcessed,
      pending_conflicts: pendingConflicts,
      expired_docs: expiredDocs,
      expiring_soon_docs: expiringSoonDocs,
      pending_held_events: pendingHeldEvents,
      trash_count: trashCount,
    },
    last_backup: lastBackup || null,
    backup_status: {
      last_backup_at: lastBackup?.created_at || null,
      days_since_backup: daysSinceBackup,
      overdue_7_days: backupOverdue7,
      total_backups: totalBackups,
    },
    recent_raw: recentRaw,
    recent_events: recentEvents,
    tesseract_cli: tess,
    device_name: DEVICE_NAME,
    paths: {data_dir: DATA_DIR, db_path: DB_PATH, raw_vault_dir: RAW_VAULT_DIR, backups_dir: BACKUPS_DIR},
  });
});

apiRouter.get('/system/network', async (req, res) => {
  const port = Number(process.env.PORT || 3000);
  const lanUrls = getLocalLanUrls(port);
  const reqOrigin = `${req.protocol}://${req.get('host')}`;
  const preferredUrl = lanUrls[0] || reqOrigin;
  let qrDataUrl = '';
  try {
    qrDataUrl = await QRCode.toDataURL(preferredUrl, {width: 240, margin: 2, color: {dark: '#16243E', light: '#FFFFFF'}});
  } catch {
    qrDataUrl = '';
  }
  const tess = await checkTesseractCli();
  res.json({
    port,
    https_enabled: isTlsEnabled(),
    lan_urls: lanUrls,
    current_origin: reqOrigin,
    preferred_url: preferredUrl,
    qr_data_url: qrDataUrl,
    device_name: DEVICE_NAME,
    data_dir: DATA_DIR,
    db_path: DB_PATH,
    raw_vault_dir: RAW_VAULT_DIR,
    backups_dir: BACKUPS_DIR,
    tesseract_cli: tess,
    local_tesseract_js: checkLocalTesseractJsAssets(),
    backup_interval_hours: Number(process.env.BACKUP_INTERVAL_HOURS ?? 24),
  });
});

// ---------- System Settings (Auto-Commit & Backup Mode) ----------

apiRouter.get('/system/settings', (_req, res) => {
  res.json({
    auto_commit_clean_files: Boolean(getSystemSetting<boolean>('auto_commit_clean_files', true)),
    backup_include_raw_files: Boolean(getSystemSetting<boolean>('backup_include_raw_files', false)),
    raw_vault_dir: RAW_VAULT_DIR,
    backups_dir: BACKUPS_DIR,
  });
});

apiRouter.put('/system/settings', requireRole('admin'), (req: AuthedRequest, res) => {
  const autoCommit =
    req.body?.auto_commit_clean_files !== undefined
      ? Boolean(req.body.auto_commit_clean_files)
      : Boolean(getSystemSetting<boolean>('auto_commit_clean_files', true));
  const includeRaw =
    req.body?.backup_include_raw_files !== undefined
      ? Boolean(req.body.backup_include_raw_files)
      : Boolean(getSystemSetting<boolean>('backup_include_raw_files', false));

  setSystemSetting('auto_commit_clean_files', autoCommit);
  setSystemSetting('backup_include_raw_files', includeRaw);
  writeAuditLog(
    req.user!.id,
    req.user!.username,
    'update',
    'system_settings',
    'automation',
    `تحديث إعدادات النظام: الاعتماد التلقائي=${autoCommit ? 'مفعل' : 'متوقف'}، تضمين الملفات الخام بالنسخ المجدول=${includeRaw ? 'نعم' : 'لا'}`,
    {auto_commit_clean_files: autoCommit, backup_include_raw_files: includeRaw},
    getDeviceNameFromReq(req)
  );
  res.json({
    auto_commit_clean_files: autoCommit,
    backup_include_raw_files: includeRaw,
    raw_vault_dir: RAW_VAULT_DIR,
    backups_dir: BACKUPS_DIR,
  });
});

// ---------- Strictly Anonymized Technical Diagnostics Report ----------

function looksLikeDataNotHeader(header: string): boolean {
  const h = header.trim();
  if (!h || h.length < 2 || h.length > 42) return true;
  if (h.startsWith('__EMPTY')) return true;
  if (/\d{5,}/.test(h)) return true; // passport/phone/id number
  if (/^[A-Z]{1,2}\d{4,}$/i.test(h)) return true; // passport format
  if (h.split(/\s+/).length > 4) return true; // sentence or full person name
  if (/[@\/\\:]/.test(h)) return true; // dates, emails, paths
  return false;
}

function classifyMrzWarning(w: string): string {
  const t = w || '';
  if (t.includes('الجواز')) return 'passport_check_digit_failed';
  if (t.includes('الميلاد')) return 'dob_check_digit_failed';
  if (t.includes('الانتهاء')) return 'expiry_check_digit_failed';
  if (t.includes('الشخصي') || t.includes('الإجمالي') || t.includes('الكلي')) return 'composite_check_digit_failed';
  return 'other_mrz_warning';
}

function classifyErrorReason(err: string): string {
  const t = err || '';
  if (t.includes('بدون اسم')) return 'missing_name_and_passport';
  if (t.includes('تاريخ')) return 'invalid_date';
  if (t.includes('جواز')) return 'passport_error';
  return 'other_row_error';
}

apiRouter.get('/system/diagnostics-report', requireRole('admin'), async (_req, res) => {
  const db = getDb();
  const tess = await checkTesseractCli();
  let pdftoppmAvailable = false;
  try {
    await execFileAsync('pdftoppm', ['-v'], {timeout: 3000});
    pdftoppmAvailable = true;
  } catch {
    pdftoppmAvailable = false;
  }

  let dbSizeBytes = 0;
  try {
    if (fs.existsSync(DB_PATH)) dbSizeBytes = fs.statSync(DB_PATH).size;
  } catch {
    dbSizeBytes = 0;
  }

  const inc = (map: Record<string, number>, key: string) => {
    const k = key || 'unknown';
    map[k] = (map[k] || 0) + 1;
  };

  const rawRows = db
    .prepare('SELECT file_extension, status, extracted_text, review_draft_json, mrz_json, duplicate_of_id, relative_path FROM raw_items')
    .all() as Array<{
    file_extension: string;
    status: string;
    extracted_text: string;
    review_draft_json: string;
    mrz_json: string;
    duplicate_of_id: string | null;
    relative_path: string;
  }>;

  const byExt: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const bySourceKind: Record<string, number> = {};
  const byOcrEngine: Record<string, number> = {};
  let emptyExtractedTextCount = 0;
  let needsClientOcrCount = 0;
  let duplicatesCount = 0;
  let autoCommittedFullCount = 0;
  let autoCommittedPartialCount = 0;

  let mrzFoundCount = 0;
  let mrzAllValidCount = 0;
  let mrzFailedCount = 0;
  const mrzWarningBuckets: Record<string, number> = {};

  const rowColors: Record<string, number> = {};
  const errorReasonBuckets: Record<string, number> = {};
  const correctionRuleTypes: Record<string, number> = {};
  const unrecognizedHeaders: Record<string, number> = {};

  let tabularInspected = 0;
  for (const r of rawRows) {
    const ext = (r.file_extension || '').toLowerCase() || 'no_ext';
    inc(byExt, ext);
    inc(byStatus, r.status);
    if (r.duplicate_of_id) duplicatesCount++;
    if (!String(r.extracted_text || '').trim()) emptyExtractedTextCount++;

    const draft = parseJsonSafe<Partial<ReviewDraft>>(r.review_draft_json, {});
    if (draft.source_kind) inc(bySourceKind, draft.source_kind);
    if (draft.ocr_engine) inc(byOcrEngine, draft.ocr_engine);
    if (draft.needs_client_ocr) needsClientOcrCount++;
    if (draft.auto_commit_mode === 'full') autoCommittedFullCount++;
    if (draft.auto_commit_mode === 'partial') autoCommittedPartialCount++;

    if (Array.isArray(draft.rows)) {
      for (const row of draft.rows) {
        if (row?.color) inc(rowColors, row.color);
        if (Array.isArray(row?.errors)) {
          for (const e of row.errors) inc(errorReasonBuckets, classifyErrorReason(e));
        }
        if (Array.isArray(row?.corrections)) {
          for (const cr of row.corrections) inc(correctionRuleTypes, cr?.rule_type || 'unknown');
        }
      }
    }

    const mrz = parseJsonSafe<{found?: boolean; all_checks_valid?: boolean; warnings?: string[]}>(r.mrz_json, {});
    if (mrz?.found) {
      mrzFoundCount++;
      if (mrz.all_checks_valid) {
        mrzAllValidCount++;
      } else {
        mrzFailedCount++;
        for (const w of mrz.warnings || []) inc(mrzWarningBuckets, classifyMrzWarning(w));
      }
    }

    // Inspect ONLY header column names (never cell values!) on up to 60 spreadsheets
    if (tabularInspected < 60 && ['.xlsx', '.xls', '.csv'].includes(ext)) {
      const absPath = resolveVaultFile(r.relative_path);
      if (absPath && fs.existsSync(absPath)) {
        tabularInspected++;
        try {
          const wb =
            ext === '.csv'
              ? XLSX.read(fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, ''), {type: 'string', raw: true, sheetRows: 2})
              : XLSX.read(fs.readFileSync(absPath), {type: 'buffer', sheetRows: 2});
          const firstSheet = wb.SheetNames[0];
          if (firstSheet) {
            const aoa = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[firstSheet], {header: 1, range: 0});
            const headerRow = Array.isArray(aoa[0]) ? aoa[0] : [];
            for (const cell of headerRow) {
              const h = String(cell ?? '').trim();
              if (looksLikeDataNotHeader(h)) continue;
              if (!isKnownTabularHeader(h)) {
                inc(unrecognizedHeaders, h);
              }
            }
          }
        } catch {
          // skip unreadable spreadsheet
        }
      }
    }
  }

  const ruleRows = db
    .prepare('SELECT rule_type, decision, COUNT(*) as c, SUM(usage_count) as uses FROM correction_rules GROUP BY rule_type, decision')
    .all() as Array<{rule_type: string; decision: string; c: number; uses: number}>;

  const topCategories = db
    .prepare('SELECT event_type, COUNT(*) as count FROM events WHERE deleted_at IS NULL GROUP BY event_type ORDER BY count DESC LIMIT 20')
    .all() as Array<{event_type: string; count: number}>;

  const topStatuses = db
    .prepare('SELECT status, COUNT(*) as count FROM events WHERE deleted_at IS NULL GROUP BY status ORDER BY count DESC LIMIT 20')
    .all() as Array<{status: string; count: number}>;

  const countTable = (sql: string) => (db.prepare(sql).get() as {c: number}).c;

  const topUnrecognizedHeaders = Object.entries(unrecognizedHeaders)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 50)
    .map(([header, count]) => ({header, count}));

  res.json({
    schema_version: 'diagnostics-v1',
    generated_at: nowIso(),
    privacy_notice: 'تقرير تقني مجهول تماماً: لا يحتوي على أي أسماء أشخاص أو أرقام جوازات أو نصوص ملفات أو قيم خلايا أو أسماء ملفات.',
    environment: {
      node_version: process.version,
      platform: process.platform,
      arch: process.arch,
      db_size_bytes: dbSizeBytes,
      tesseract_cli: {available: tess.available, version: tess.version || null, langs: tess.langs},
      pdftoppm_available: pdftoppmAvailable,
      local_tesseract_js: checkLocalTesseractJsAssets(),
    },
    settings: {
      auto_commit_clean_files: Boolean(getSystemSetting<boolean>('auto_commit_clean_files', true)),
      backup_include_raw_files: Boolean(getSystemSetting<boolean>('backup_include_raw_files', false)),
    },
    counts: {
      persons: countTable('SELECT COUNT(*) as c FROM persons WHERE deleted_at IS NULL'),
      events: countTable('SELECT COUNT(*) as c FROM events WHERE deleted_at IS NULL'),
      entities: countTable('SELECT COUNT(*) as c FROM entities'),
      raw_items: rawRows.length,
      attachments: countTable('SELECT COUNT(*) as c FROM attachments'),
      documents: countTable('SELECT COUNT(*) as c FROM documents'),
      backups: countTable('SELECT COUNT(*) as c FROM backups'),
      pending_conflicts: countTable("SELECT COUNT(*) as c FROM sync_conflicts WHERE status = 'pending'"),
    },
    raw_items_breakdown: {
      by_extension: byExt,
      by_status: byStatus,
      by_source_kind: bySourceKind,
      by_ocr_engine: byOcrEngine,
      empty_extracted_text_count: emptyExtractedTextCount,
      needs_client_ocr_count: needsClientOcrCount,
      duplicates_count: duplicatesCount,
      auto_committed_full_count: autoCommittedFullCount,
      auto_committed_partial_count: autoCommittedPartialCount,
    },
    mrz_stats: {
      total_found: mrzFoundCount,
      all_checks_valid_count: mrzAllValidCount,
      failed_checks_count: mrzFailedCount,
      failure_warning_buckets: mrzWarningBuckets,
    },
    review_quality: {
      row_colors: rowColors,
      error_reason_buckets: errorReasonBuckets,
      correction_rule_types: correctionRuleTypes,
      learned_rules: ruleRows,
    },
    unrecognized_tabular_headers: topUnrecognizedHeaders,
    tabular_files_inspected: tabularInspected,
    top_categories: topCategories,
    top_statuses: topStatuses,
  });
});

// ---------- Smart Search ----------

apiRouter.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  const nationalityFilter = normalizeArabic(String(req.query.nationality || ''));
  const entityFilter = String(req.query.entity_id || '').trim();
  const dateFrom = String(req.query.date_from || '').trim();
  const dateTo = String(req.query.date_to || '').trim();
  const refFilter = normalizeReference(String(req.query.reference || ''));

  const db = getDb();
  const allPersons = db.prepare('SELECT * FROM persons WHERE deleted_at IS NULL ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  const allEvents = db
    .prepare(`
      SELECT e.*, en.name as entity_name, p.full_name_ar, p.full_name_en, p.passport_number
      FROM events e
      LEFT JOIN entities en ON en.id = e.entity_id
      LEFT JOIN persons p ON p.id = e.person_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
      ORDER BY e.event_date DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const normQAr = normalizeArabic(q);
  const normQEnKey = englishNameSearchKey(q);
  const normQPass = normalizePassport(q);
  const normQRef = normalizeReference(q);

  const matchedPersons: Array<{person: Record<string, unknown>; match_type: string; match_warning: string | null; score: number}> = [];
  const matchedEvents: Array<Record<string, unknown>> = [];

  for (const p of allPersons) {
    if (nationalityFilter && !normalizeArabic(String(p.nationality || '')).includes(nationalityFilter)) continue;

    const pEvents = allEvents.filter((e) => e.person_id === p.id);
    if (entityFilter && !pEvents.some((e) => e.entity_id === entityFilter)) continue;
    if (dateFrom && !pEvents.some((e) => String(e.event_date || '') >= dateFrom)) continue;
    if (dateTo && !pEvents.some((e) => String(e.event_date || '') <= dateTo)) continue;
    if (refFilter && !pEvents.some((e) => String(e.normalized_reference || '').includes(refFilter))) continue;

    if (!q) {
      matchedPersons.push({person: {...p, events_count: pEvents.length}, match_type: 'all', match_warning: null, score: 50});
      continue;
    }

    let matchType = '';
    let matchWarning: string | null = null;
    let score = 0;

    const pNormPass = String(p.normalized_passport || '');
    const pNormAr = String(p.normalized_name_ar || '');
    const pFullEn = String(p.full_name_en || '');
    const pNormNat = normalizeArabic(String(p.nationality || ''));
    const pEnKey = englishNameSearchKey(pFullEn);

    if (normQPass && pNormPass && pNormPass === normQPass) {
      matchType = 'passport_exact';
      score = 100;
    } else if (normQPass && pNormPass && pNormPass.includes(normQPass) && normQPass.length >= 3) {
      matchType = 'passport_partial';
      score = 92;
    } else if (normQPass && pNormPass && passportsAreLookalike(normQPass, pNormPass)) {
      matchType = 'passport_lookalike';
      matchWarning = `تطابق قريب مع تنبيه تشابه الحرف/الرقم (O/0 أو I/1): جواز مسجل «${p.passport_number}»`;
      score = 86;
    } else if (normQAr && pNormAr && pNormAr.includes(normQAr)) {
      matchType = 'name_ar';
      score = 95;
    } else if (normQEnKey && pEnKey && (pEnKey === normQEnKey || pEnKey.includes(normQEnKey))) {
      const rawEn = normalizeEnglish(q);
      const exactEn = normalizeEnglish(pFullEn).includes(rawEn);
      matchType = exactEn ? 'name_en_exact' : 'name_en_variant';
      if (!exactEn) {
        matchWarning = `نتيجة محتملة لاختلاف كتابة الاسم الإنجليزي («${pFullEn}») — لا تُدمج السجلات تلقائياً`;
      }
      score = exactEn ? 94 : 80;
    } else if (normQAr && pNormNat && pNormNat.includes(normQAr)) {
      matchType = 'nationality';
      score = 72;
    } else if (
      pEvents.some(
        (e) =>
          (normQRef && String(e.normalized_reference || '').includes(normQRef)) ||
          (normQAr && normalizeArabic(String(e.entity_name || '')).includes(normQAr)) ||
          (normQAr && String(e.event_date || '').includes(q)) ||
          (normQAr && normalizeArabic(String(e.trip_name || '')).includes(normQAr))
      )
    ) {
      matchType = 'event_link';
      score = 78;
    }

    if (matchType) {
      matchedPersons.push({
        person: {...p, events_count: pEvents.length},
        match_type: matchType,
        match_warning: matchWarning,
        score,
      });
    }
  }

  for (const e of allEvents) {
    if (entityFilter && e.entity_id !== entityFilter) continue;
    if (dateFrom && String(e.event_date || '') < dateFrom) continue;
    if (dateTo && String(e.event_date || '') > dateTo) continue;
    if (refFilter && !String(e.normalized_reference || '').includes(refFilter)) continue;

    if (q) {
      const hitRef = normQRef && String(e.normalized_reference || '').includes(normQRef);
      const hitEntity = normQAr && normalizeArabic(String(e.entity_name || '')).includes(normQAr);
      const hitType = normQAr && normalizeArabic(String(e.event_type || '')).includes(normQAr);
      const hitDesc = normQAr && normalizeArabic(String(e.description || '')).includes(normQAr);
      const hitTrip = normQAr && normalizeArabic(String(e.trip_name || '')).includes(normQAr);
      const hitDate = String(e.event_date || '').includes(q);
      if (!hitRef && !hitEntity && !hitType && !hitDesc && !hitTrip && !hitDate) continue;
    }
    matchedEvents.push(e);
  }

  matchedPersons.sort((a, b) => b.score - a.score);

  const qLow = q.toLowerCase();

  // Search memos/letters/requests
  const allMemos = db
    .prepare('SELECT * FROM memos WHERE deleted_at IS NULL ORDER BY memo_date DESC, updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  const personById = new Map<string, Record<string, unknown>>(allPersons.map((p) => [String(p.id), p]));
  const matchedMemos = allMemos
    .filter((m) => {
      if (entityFilter && m.entity_id !== entityFilter) return false;
      if (dateFrom && String(m.memo_date || '') && String(m.memo_date || '') < dateFrom) return false;
      if (dateTo && String(m.memo_date || '') && String(m.memo_date || '') > dateTo) return false;
      if (refFilter && !String(m.normalized_reference || '').includes(refFilter)) return false;
      if (!q) return true;
      const hay = `${m.title || ''} ${m.memo_type || ''} ${m.reference_number || ''} ${m.entity_name || ''} ${m.summary || ''} ${m.arabic_text || ''} ${m.english_text || ''} ${m.notes || ''}`;
      return (
        (normQAr && normalizeArabic(hay).includes(normQAr)) ||
        (normQRef && String(m.normalized_reference || '').includes(normQRef)) ||
        hay.toLowerCase().includes(qLow)
      );
    })
    .slice(0, 60)
    .map((m) => {
      const pids = parseJsonSafe<string[]>(String(m.linked_person_ids_json || '[]'), []);
      const linked_persons = pids
        .map((id) => personById.get(id))
        .filter((p): p is Record<string, unknown> => Boolean(p))
        .map((p) => ({
          id: String(p.id),
          full_name_ar: String(p.full_name_ar || ''),
          full_name_en: String(p.full_name_en || ''),
          passport_number: String(p.passport_number || ''),
          nationality: String(p.nationality || ''),
        }));
      return {...m, linked_persons};
    });

  // Search entities
  const allEntities = db
    .prepare(`
      SELECT en.*, (SELECT COUNT(*) FROM events e WHERE e.entity_id = en.id AND e.deleted_at IS NULL) as events_count
      FROM entities en
      ORDER BY en.name ASC
    `)
    .all() as Array<Record<string, unknown>>;
  const matchedEntities = allEntities
    .filter((en) => {
      if (entityFilter && en.id !== entityFilter) return false;
      if (!q) return true;
      const hay = `${en.name || ''} ${en.entity_type || ''} ${en.contact_info || ''} ${en.notes || ''} ${en.aliases_json || ''}`;
      return (normQAr && normalizeArabic(hay).includes(normQAr)) || hay.toLowerCase().includes(qLow);
    })
    .slice(0, 40);

  // Search raw items (filename, sender, extracted_text)
  const allRaw = db
    .prepare(`
      SELECT id, original_filename, relative_path, file_extension, file_size, status, received_at,
             sender_name, sender_entity_name, processing_notes, extracted_text
      FROM raw_items
      ORDER BY received_at DESC
      LIMIT 400
    `)
    .all() as Array<Record<string, unknown>>;
  const matchedRaw = allRaw
    .filter((r) => {
      if (!q) return false;
      const hay = `${r.original_filename || ''} ${r.sender_name || ''} ${r.sender_entity_name || ''} ${r.processing_notes || ''} ${r.extracted_text || ''}`;
      return (
        (normQAr && normalizeArabic(hay).includes(normQAr)) ||
        (normQPass && normalizePassport(hay).includes(normQPass) && normQPass.length >= 4) ||
        hay.toLowerCase().includes(qLow)
      );
    })
    .slice(0, 40)
    .map(({extracted_text: _unused, ...rest}) => rest);

  // Search attachments
  const allAttachments = db
    .prepare(`
      SELECT a.*, p.full_name_ar, p.full_name_en, e.event_type, e.event_date,
             r.original_filename, r.file_extension, r.mime_type, r.received_at
      FROM attachments a
      LEFT JOIN persons p ON p.id = a.person_id
      LEFT JOIN events e ON e.id = a.event_id
      LEFT JOIN raw_items r ON r.id = a.raw_item_id
      ORDER BY a.created_at DESC
      LIMIT 300
    `)
    .all() as Array<Record<string, unknown>>;
  const matchedAttachments = allAttachments
    .filter((a) => {
      if (!q) return false;
      const hay = `${a.title || ''} ${a.file_type || ''} ${a.notes || ''} ${a.full_name_ar || ''} ${a.full_name_en || ''} ${a.original_filename || ''}`;
      return (normQAr && normalizeArabic(hay).includes(normQAr)) || hay.toLowerCase().includes(qLow);
    })
    .slice(0, 40);

  res.json({
    persons: matchedPersons,
    events: matchedEvents.slice(0, 100),
    memos: matchedMemos,
    entities: matchedEntities,
    raw_items: matchedRaw,
    attachments: matchedAttachments,
  });
});

// ---------- Persons CRUD & Full Dossier ----------

apiRouter.get('/persons', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT p.*, (SELECT COUNT(*) FROM events e WHERE e.person_id = p.id AND e.deleted_at IS NULL) as events_count,
             (SELECT MAX(e.event_date) FROM events e WHERE e.person_id = p.id AND e.deleted_at IS NULL) as last_event_date
      FROM persons p
      WHERE p.deleted_at IS NULL
      ORDER BY p.updated_at DESC
    `)
    .all();
  res.json({persons: rows});
});

apiRouter.get('/persons/:id', (req, res) => {
  const db = getDb();
  const person = db.prepare('SELECT * FROM persons WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!person) {
    res.status(404).json({error: 'ملف الشخص غير موجود'});
    return;
  }
  const events = db
    .prepare(`
      SELECT e.*, en.name as entity_name
      FROM events e
      LEFT JOIN entities en ON en.id = e.entity_id
      WHERE e.person_id = ? AND e.deleted_at IS NULL
      ORDER BY e.event_date DESC, e.created_at DESC
    `)
    .all(req.params.id) as Array<Record<string, unknown>>;

  const documents = db
    .prepare('SELECT * FROM documents WHERE person_id = ? AND deleted_at IS NULL ORDER BY expiry_date ASC, created_at DESC')
    .all(req.params.id);

  const eventIds = events.map((e) => String(e.id));
  const attachments = db
    .prepare(`
      SELECT a.*, r.original_filename, r.file_extension, r.mime_type, r.received_at
      FROM attachments a
      LEFT JOIN raw_items r ON r.id = a.raw_item_id
      WHERE a.person_id = ? OR (${eventIds.length ? `a.event_id IN (${eventIds.map(() => '?').join(',')})` : '0'})
      ORDER BY a.created_at DESC
    `)
    .all(req.params.id, ...eventIds);

  const sourceIds = new Set<string>(parseJsonSafe<string[]>(String(person.raw_source_ids_json || '[]'), []));
  for (const ev of events) {
    for (const rid of parseJsonSafe<string[]>(String(ev.raw_source_ids_json || '[]'), [])) {
      sourceIds.add(rid);
    }
  }
  const idsArr = Array.from(sourceIds);
  const rawSources = idsArr.length
    ? db
        .prepare(`SELECT id, original_filename, relative_path, file_extension, file_size, received_at, sender_name, sender_entity_name, status, sha256_hash FROM raw_items WHERE id IN (${idsArr.map(() => '?').join(',')}) ORDER BY received_at DESC`)
        .all(...idsArr)
    : [];

  const allMemosForPerson = db
    .prepare('SELECT * FROM memos WHERE deleted_at IS NULL ORDER BY memo_date DESC, updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  const linkedMemos = allMemosForPerson.filter((m) => {
    const ids = parseJsonSafe<string[]>(String(m.linked_person_ids_json || '[]'), []);
    if (ids.includes(String(req.params.id))) return true;
    const rid = m.raw_item_id ? String(m.raw_item_id) : '';
    return Boolean(rid && sourceIds.has(rid));
  });

  res.json({person, events, documents, attachments, raw_sources: rawSources, memos: linkedMemos});
});

apiRouter.post('/persons', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const fullNameAr = String(req.body?.full_name_ar || '').trim();
  const fullNameEn = String(req.body?.full_name_en || '').trim();
  const passport = String(req.body?.passport_number || '').trim();
  const nationality = String(req.body?.nationality || '').trim();
  const dobRaw = String(req.body?.date_of_birth || '').trim();
  const expiryRaw = String(req.body?.passport_expiry || '').trim();
  const gender = String(req.body?.gender || '').trim();
  const placeOfBirth = String(req.body?.place_of_birth || '').trim();
  const occupation = String(req.body?.occupation || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const notes = String(req.body?.notes || '').trim();
  const forceDuplicate = Boolean(req.body?.allow_duplicate_passport);

  if (!fullNameAr && !fullNameEn) {
    res.status(400).json({error: 'يجب إدخال الاسم العربي أو الاسم الإنجليزي على الأقل'});
    return;
  }

  const db = getDb();
  const normPass = normalizePassport(passport);
  if (normPass && !forceDuplicate) {
    const dup = db
      .prepare('SELECT id, full_name_ar, full_name_en, passport_number FROM persons WHERE normalized_passport = ? LIMIT 1')
      .get(normPass) as {id: string; full_name_ar: string; full_name_en: string; passport_number: string} | undefined;
    if (dup) {
      res.status(409).json({
        error: `رقم الجواز مكرر وموجود مسبقاً للملف: ${dup.full_name_ar || dup.full_name_en} (${dup.passport_number})`,
        duplicate_person: dup,
      });
      return;
    }
    const allWithPass = db.prepare("SELECT id, full_name_ar, full_name_en, passport_number, normalized_passport FROM persons WHERE normalized_passport != ''").all() as Array<{id: string; full_name_ar: string; full_name_en: string; passport_number: string; normalized_passport: string}>;
    const near = allWithPass.find((p) => passportsAreLookalike(normPass, p.normalized_passport));
    if (near) {
      res.status(409).json({
        error: `تنبيه تشابه رقم جواز (O/0 أو I/1) مع الملف: ${near.full_name_ar || near.full_name_en} (${near.passport_number})`,
        duplicate_person: near,
        is_lookalike: true,
      });
      return;
    }
  }

  let dob = dobRaw;
  if (dobRaw) {
    const dRes = parseAndValidateDate(dobRaw, {allowFuture: false, label: 'تاريخ الميلاد'});
    if (!dRes.valid) {
      res.status(400).json({error: dRes.warnings.join(' · ')});
      return;
    }
    dob = dRes.iso;
  }

  let expiry = expiryRaw;
  if (expiryRaw) {
    const eRes = parseAndValidateDate(expiryRaw, {allowFuture: true, birthDateIso: dob || undefined, label: 'تاريخ الانتهاء'});
    if (!eRes.valid) {
      res.status(400).json({error: eRes.warnings.join(' · ')});
      return;
    }
    expiry = eRes.iso;
  }

  const id = String(req.body?.id || '').trim() || newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    INSERT INTO persons (
      id, full_name_ar, full_name_ar_original, normalized_name_ar, full_name_en, normalized_name_en,
      passport_number, passport_number_original, normalized_passport, nationality, date_of_birth,
      gender, passport_expiry, place_of_birth, occupation, phone, notes, raw_source_ids_json, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 1)
  `).run(
    id,
    fullNameAr,
    fullNameAr,
    normalizeArabic(fullNameAr),
    fullNameEn,
    normalizeEnglish(fullNameEn),
    passport,
    passport,
    normPass,
    nationality,
    dob,
    gender,
    expiry,
    placeOfBirth,
    occupation,
    phone,
    notes,
    ts,
    ts,
    dev
  );

  writeAuditLog(req.user!.id, req.user!.username, 'create', 'persons', id, `إضافة ملف شخص: ${fullNameAr || fullNameEn}`, {passport}, dev);
  const created = db.prepare('SELECT * FROM persons WHERE id = ?').get(id);
  res.status(201).json({person: created});
});

apiRouter.put('/persons/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM persons WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'ملف الشخص غير موجود'});
    return;
  }

  const conflictId = handleExpectedVersion(req, 'persons', existing, req.body || {});
  if (conflictId) {
    res.status(409).json({
      error: 'تم اكتشاف تعارض تعديل مع جهاز آخر؛ تم حفظ النسختين في مركز حل التعارضات ولم يُحذف أي منهما',
      conflict_id: conflictId,
    });
    return;
  }

  const fullNameAr = req.body?.full_name_ar !== undefined ? String(req.body.full_name_ar).trim() : String(existing.full_name_ar);
  const fullNameEn = req.body?.full_name_en !== undefined ? String(req.body.full_name_en).trim() : String(existing.full_name_en);
  const passport = req.body?.passport_number !== undefined ? String(req.body.passport_number).trim() : String(existing.passport_number);
  const nationality = req.body?.nationality !== undefined ? String(req.body.nationality).trim() : String(existing.nationality);
  const dob = req.body?.date_of_birth !== undefined ? String(req.body.date_of_birth).trim() : String(existing.date_of_birth);
  const gender = req.body?.gender !== undefined ? String(req.body.gender).trim() : String(existing.gender);
  const expiry = req.body?.passport_expiry !== undefined ? String(req.body.passport_expiry).trim() : String(existing.passport_expiry);
  const placeOfBirth = req.body?.place_of_birth !== undefined ? String(req.body.place_of_birth).trim() : String(existing.place_of_birth || '');
  const occupation = req.body?.occupation !== undefined ? String(req.body.occupation).trim() : String(existing.occupation || '');
  const phone = req.body?.phone !== undefined ? String(req.body.phone).trim() : String(existing.phone || '');
  const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);

  if (!fullNameAr && !fullNameEn) {
    res.status(400).json({error: 'يجب إدخال الاسم العربي أو الإنجليزي'});
    return;
  }

  const normPass = normalizePassport(passport);
  if (normPass && !req.body?.allow_duplicate_passport) {
    const dup = db
      .prepare('SELECT id, full_name_ar, full_name_en, passport_number FROM persons WHERE normalized_passport = ? AND id != ? AND deleted_at IS NULL LIMIT 1')
      .get(normPass, req.params.id) as {id: string; full_name_ar: string; full_name_en: string; passport_number: string} | undefined;
    if (dup) {
      res.status(409).json({error: `رقم الجواز مستخدم في ملف آخر: ${dup.full_name_ar || dup.full_name_en}`});
      return;
    }
  }

  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  db.prepare(`
    UPDATE persons
    SET full_name_ar = ?, normalized_name_ar = ?, full_name_en = ?, normalized_name_en = ?,
        passport_number = ?, normalized_passport = ?, nationality = ?, date_of_birth = ?,
        gender = ?, passport_expiry = ?, place_of_birth = ?, occupation = ?, phone = ?, notes = ?,
        updated_at = ?, device_name = ?, version = version + 1
    WHERE id = ?
  `).run(
    fullNameAr,
    normalizeArabic(fullNameAr),
    fullNameEn,
    normalizeEnglish(fullNameEn),
    passport,
    normPass,
    nationality,
    dob,
    gender,
    expiry,
    placeOfBirth,
    occupation,
    phone,
    notes,
    ts,
    dev,
    req.params.id
  );

  writeAuditLog(
    req.user!.id,
    req.user!.username,
    'update',
    'persons',
    String(req.params.id),
    `تعديل ملف شخص: ${fullNameAr || fullNameEn}`,
    {
      before: {
        full_name_ar: existing.full_name_ar,
        full_name_en: existing.full_name_en,
        passport_number: existing.passport_number,
        nationality: existing.nationality,
        passport_expiry: existing.passport_expiry,
        place_of_birth: existing.place_of_birth,
        occupation: existing.occupation,
        phone: existing.phone,
      },
      after: {
        full_name_ar: fullNameAr,
        full_name_en: fullNameEn,
        passport_number: passport,
        nationality,
        passport_expiry: expiry,
        place_of_birth: placeOfBirth,
        occupation,
        phone,
      },
    },
    dev
  );
  const updated = db.prepare('SELECT * FROM persons WHERE id = ?').get(req.params.id);
  res.json({person: updated});
});

// Soft delete person (moves to recycle bin instead of permanent deletion)
apiRouter.delete('/persons/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM persons WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الملف غير موجود'});
    return;
  }
  const ts = nowIso();
  db.prepare('UPDATE persons SET deleted_at = ?, deleted_by = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
    ts,
    req.user!.username,
    ts,
    req.params.id
  );
  writeAuditLog(req.user!.id, req.user!.username, 'soft_delete', 'persons', String(req.params.id), `نقل ملف شخص إلى سلة المحذوفات: ${existing.full_name_ar || existing.full_name_en}`, {}, getDeviceNameFromReq(req));
  res.json({ok: true, moved_to_trash: true});
});

// Multiple documents per person CRUD
apiRouter.post('/persons/:id/documents', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const person = db.prepare('SELECT id, full_name_ar, full_name_en FROM persons WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as
    | {id: string; full_name_ar: string; full_name_en: string}
    | undefined;
  if (!person) {
    res.status(404).json({error: 'ملف الشخص غير موجود'});
    return;
  }
  const docType = String(req.body?.doc_type || 'جواز').trim() || 'جواز';
  const docNumber = String(req.body?.doc_number || '').trim();
  const issuingAuthority = String(req.body?.issuing_authority || '').trim();
  const issueDate = String(req.body?.issue_date || '').trim();
  const expiryDate = String(req.body?.expiry_date || '').trim();
  const notes = String(req.body?.notes || '').trim();
  if (!docNumber) {
    res.status(400).json({error: 'رقم الوثيقة إلزامي'});
    return;
  }
  const normDoc = normalizePassport(docNumber);
  const dup = db
    .prepare('SELECT id, person_id, doc_number FROM documents WHERE normalized_doc_number = ? AND deleted_at IS NULL LIMIT 1')
    .get(normDoc) as {id: string; person_id: string; doc_number: string} | undefined;
  if (dup) {
    res.status(409).json({error: `رقم الوثيقة (${dup.doc_number}) مسجل بالفعل`, duplicate_doc: dup});
    return;
  }
  const id = newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  db.prepare(`
    INSERT INTO documents (id, person_id, doc_type, doc_number, normalized_doc_number, issuing_authority, issue_date, expiry_date, notes, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(id, person.id, docType, docNumber, normDoc, issuingAuthority, issueDate, expiryDate, notes, ts, ts, dev);
  writeAuditLog(req.user!.id, req.user!.username, 'create', 'documents', id, `إضافة وثيقة (${docType}: ${docNumber}) لملف: ${person.full_name_ar || person.full_name_en}`, {}, dev);
  res.status(201).json({document: db.prepare('SELECT * FROM documents WHERE id = ?').get(id)});
});

apiRouter.delete('/documents/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الوثيقة غير موجودة'});
    return;
  }
  const ts = nowIso();
  db.prepare('UPDATE documents SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(ts, ts, req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'soft_delete', 'documents', String(req.params.id), `حذف وثيقة: ${existing.doc_number}`, {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

// Recycle Bin (Trash) API — Admin Only
apiRouter.get('/trash', requireRole('admin'), (_req, res) => {
  const db = getDb();
  const persons = db
    .prepare('SELECT id, full_name_ar, full_name_en, passport_number, nationality, deleted_at, deleted_by FROM persons WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')
    .all();
  const events = db
    .prepare(`
      SELECT e.id, e.event_type, e.event_date, e.reference_number, e.status, e.deleted_at, e.deleted_by,
             p.full_name_ar, p.full_name_en
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      WHERE e.deleted_at IS NOT NULL
      ORDER BY e.deleted_at DESC
    `)
    .all();
  const memos = db
    .prepare('SELECT id, title, memo_type, reference_number, memo_date, status, deleted_at, deleted_by FROM memos WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')
    .all();
  res.json({persons, events, memos});
});

apiRouter.post('/trash/restore', requireRole('admin'), (req: AuthedRequest, res) => {
  const table = String(req.body?.table || '');
  const id = String(req.body?.id || '').trim();
  if ((table !== 'persons' && table !== 'events' && table !== 'memos') || !id) {
    res.status(400).json({error: 'معرّف السجل أو الجدول غير صالح'});
    return;
  }
  const db = getDb();
  const existing = db.prepare(`SELECT id FROM ${table} WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
  if (!existing) {
    res.status(404).json({error: 'السجل غير موجود في سلة المحذوفات'});
    return;
  }
  db.prepare(`UPDATE ${table} SET deleted_at = NULL, deleted_by = '', updated_at = ?, version = version + 1 WHERE id = ?`).run(nowIso(), id);
  writeAuditLog(req.user!.id, req.user!.username, 'restore', table, id, `استرجاع سجل من سلة المحذوفات (${table})`, {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

// ---------- Memos, Letters & Requests CRUD ----------

function hydrateMemoRow(db: ReturnType<typeof getDb>, row: Record<string, unknown>) {
  const pids = parseJsonSafe<string[]>(String(row.linked_person_ids_json || '[]'), []);
  const linked_persons = pids.length
    ? db
        .prepare(
          `SELECT id, full_name_ar, full_name_en, passport_number, nationality FROM persons WHERE deleted_at IS NULL AND id IN (${pids.map(() => '?').join(',')})`
        )
        .all(...pids)
    : [];
  return {...row, linked_persons};
}

apiRouter.get('/memos', (req, res) => {
  const db = getDb();
  const qNorm = normalizeArabic(String(req.query.q || ''));
  const qLow = String(req.query.q || '').trim().toLowerCase();
  const memoType = String(req.query.memo_type || '').trim();
  const statusFilter = String(req.query.status || '').trim();
  const rows = db
    .prepare('SELECT * FROM memos WHERE deleted_at IS NULL ORDER BY memo_date DESC, updated_at DESC')
    .all() as Array<Record<string, unknown>>;

  const filtered = rows.filter((m) => {
    if (memoType && String(m.memo_type || '') !== memoType) return false;
    if (statusFilter && String(m.status || '') !== statusFilter) return false;
    if (qNorm || qLow) {
      const hay = `${m.title || ''} ${m.memo_type || ''} ${m.reference_number || ''} ${m.entity_name || ''} ${m.summary || ''} ${m.arabic_text || ''} ${m.english_text || ''} ${m.notes || ''}`;
      if (!normalizeArabic(hay).includes(qNorm) && !hay.toLowerCase().includes(qLow)) return false;
    }
    return true;
  });

  res.json({memos: filtered.map((r) => hydrateMemoRow(db, r))});
});

apiRouter.get('/memos/:id', (req, res) => {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM memos WHERE id = ? AND deleted_at IS NULL')
    .get(req.params.id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({error: 'المذكرة أو الخطاب غير موجود'});
    return;
  }
  const rawItem = row.raw_item_id
    ? db
        .prepare('SELECT id, original_filename, relative_path, file_extension, file_size, status, received_at FROM raw_items WHERE id = ?')
        .get(String(row.raw_item_id)) || null
    : null;
  res.json({memo: hydrateMemoRow(db, row), raw_item: rawItem});
});

apiRouter.post('/memos', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const title = String(req.body?.title || '').trim();
  if (!title) {
    res.status(400).json({error: 'عنوان المذكرة أو الخطاب مطلوب'});
    return;
  }
  const memoType = String(req.body?.memo_type || 'مذكرة').trim();
  const referenceNumber = String(req.body?.reference_number || '').trim();
  const memoDate = String(req.body?.memo_date || '').trim() || new Date().toISOString().slice(0, 10);
  const direction = String(req.body?.direction || 'وارد').trim();
  const entityId = String(req.body?.entity_id || '').trim() || null;
  const entityName = String(req.body?.entity_name || '').trim();
  const status = String(req.body?.status || 'قيد المتابعة').trim();
  const summary = String(req.body?.summary || '').trim();
  const arabicText = String(req.body?.arabic_text || '').trim();
  const englishText = String(req.body?.english_text || '').trim();
  const notes = String(req.body?.notes || '').trim();
  const rawItemId = String(req.body?.raw_item_id || '').trim() || null;
  const linkedPersonIds = Array.isArray(req.body?.linked_person_ids)
    ? Array.from(new Set(req.body.linked_person_ids.map((x: unknown) => String(x || '').trim()).filter(Boolean)))
    : [];

  const db = getDb();
  const id = newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    INSERT INTO memos (
      id, title, memo_type, reference_number, normalized_reference, memo_date, direction,
      entity_id, entity_name, status, summary, arabic_text, english_text, notes,
      raw_item_id, linked_person_ids_json, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    id,
    title,
    memoType,
    referenceNumber,
    normalizeReference(referenceNumber),
    memoDate,
    direction,
    entityId,
    entityName,
    status,
    summary,
    arabicText,
    englishText,
    notes,
    rawItemId,
    JSON.stringify(linkedPersonIds),
    ts,
    ts,
    dev
  );

  writeAuditLog(req.user!.id, req.user!.username, 'create', 'memos', id, `إنشاء مذكرة/خطاب: ${title}`, {memoType, referenceNumber}, dev);
  const created = db.prepare('SELECT * FROM memos WHERE id = ?').get(id) as Record<string, unknown>;
  res.status(201).json({memo: hydrateMemoRow(db, created)});
});

apiRouter.put('/memos/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM memos WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'المذكرة أو الخطاب غير موجود'});
    return;
  }

  const title = req.body?.title !== undefined ? String(req.body.title).trim() : String(existing.title);
  if (!title) {
    res.status(400).json({error: 'عنوان المذكرة أو الخطاب مطلوب'});
    return;
  }
  const memoType = req.body?.memo_type !== undefined ? String(req.body.memo_type).trim() : String(existing.memo_type);
  const referenceNumber = req.body?.reference_number !== undefined ? String(req.body.reference_number).trim() : String(existing.reference_number);
  const memoDate = req.body?.memo_date !== undefined ? String(req.body.memo_date).trim() : String(existing.memo_date);
  const direction = req.body?.direction !== undefined ? String(req.body.direction).trim() : String(existing.direction);
  const entityId = req.body?.entity_id !== undefined ? (String(req.body.entity_id).trim() || null) : (existing.entity_id as string | null);
  const entityName = req.body?.entity_name !== undefined ? String(req.body.entity_name).trim() : String(existing.entity_name);
  const status = req.body?.status !== undefined ? String(req.body.status).trim() : String(existing.status);
  const summary = req.body?.summary !== undefined ? String(req.body.summary).trim() : String(existing.summary);
  const arabicText = req.body?.arabic_text !== undefined ? String(req.body.arabic_text).trim() : String(existing.arabic_text);
  const englishText = req.body?.english_text !== undefined ? String(req.body.english_text).trim() : String(existing.english_text);
  const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);
  const linkedJson = Array.isArray(req.body?.linked_person_ids)
    ? JSON.stringify(Array.from(new Set(req.body.linked_person_ids.map((x: unknown) => String(x || '').trim()).filter(Boolean))))
    : String(existing.linked_person_ids_json || '[]');

  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    UPDATE memos
    SET title = ?, memo_type = ?, reference_number = ?, normalized_reference = ?, memo_date = ?,
        direction = ?, entity_id = ?, entity_name = ?, status = ?, summary = ?,
        arabic_text = ?, english_text = ?, notes = ?, linked_person_ids_json = ?,
        updated_at = ?, device_name = ?, version = version + 1
    WHERE id = ?
  `).run(
    title,
    memoType,
    referenceNumber,
    normalizeReference(referenceNumber),
    memoDate,
    direction,
    entityId,
    entityName,
    status,
    summary,
    arabicText,
    englishText,
    notes,
    linkedJson,
    ts,
    dev,
    req.params.id
  );

  writeAuditLog(req.user!.id, req.user!.username, 'update', 'memos', String(req.params.id), `تعديل مذكرة/خطاب: ${title}`, {}, dev);
  const updated = db.prepare('SELECT * FROM memos WHERE id = ?').get(req.params.id) as Record<string, unknown>;
  res.json({memo: hydrateMemoRow(db, updated)});
});

apiRouter.delete('/memos/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM memos WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'المذكرة أو الخطاب غير موجود'});
    return;
  }
  const ts = nowIso();
  db.prepare('UPDATE memos SET deleted_at = ?, deleted_by = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
    ts,
    req.user!.username,
    ts,
    req.params.id
  );
  writeAuditLog(req.user!.id, req.user!.username, 'soft_delete', 'memos', String(req.params.id), `نقل مذكرة إلى سلة المحذوفات: ${existing.title}`, {}, getDeviceNameFromReq(req));
  res.json({ok: true, moved_to_trash: true});
});

// Safe Manual Merge of Two Person Records (explicit user decision only!)
apiRouter.post('/persons/merge', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const sourceId = String(req.body?.source_person_id || '').trim();
  const targetId = String(req.body?.target_person_id || '').trim();
  if (!sourceId || !targetId || sourceId === targetId) {
    res.status(400).json({error: 'يرجى اختيار سجلَّين مختلفين للدمج'});
    return;
  }

  const db = getDb();
  const source = db.prepare('SELECT * FROM persons WHERE id = ?').get(sourceId) as Record<string, unknown> | undefined;
  const target = db.prepare('SELECT * FROM persons WHERE id = ?').get(targetId) as Record<string, unknown> | undefined;
  if (!source || !target) {
    res.status(404).json({error: 'تعذر العثور على أحد السجلَّين'});
    return;
  }

  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  const srcRaw = parseJsonSafe<string[]>(String(source.raw_source_ids_json || '[]'), []);
  const tgtRaw = parseJsonSafe<string[]>(String(target.raw_source_ids_json || '[]'), []);
  const mergedRaw = JSON.stringify(Array.from(new Set([...tgtRaw, ...srcRaw])));

  const fillOrKeep = (tVal: unknown, sVal: unknown) => {
    const t = String(tVal || '').trim();
    return t || String(sVal || '').trim();
  };

  const mergedNotesParts = [String(target.notes || '').trim()];
  if (String(source.notes || '').trim()) mergedNotesParts.push(String(source.notes || '').trim());
  mergedNotesParts.push(
    `[دمج يدوي ${ts.slice(0, 10)}] دُمج من السجل (${String(source.full_name_ar || source.full_name_en)} / ${String(source.passport_number || 'بدون جواز')})`
  );
  const mergedNotes = mergedNotesParts.filter(Boolean).join('\n');

  const eventsMoved = (db.prepare('SELECT COUNT(*) as c FROM events WHERE person_id = ?').get(sourceId) as {c: number}).c;
  const attachmentsMoved = (db.prepare('SELECT COUNT(*) as c FROM attachments WHERE person_id = ?').get(sourceId) as {c: number}).c;

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE events SET person_id = ?, updated_at = ?, device_name = ?, version = version + 1 WHERE person_id = ?').run(targetId, ts, dev, sourceId);
    db.prepare('UPDATE attachments SET person_id = ?, updated_at = ?, device_name = ?, version = version + 1 WHERE person_id = ?').run(targetId, ts, dev, sourceId);

    const newAr = fillOrKeep(target.full_name_ar, source.full_name_ar);
    const newEn = fillOrKeep(target.full_name_en, source.full_name_en);
    const newPass = fillOrKeep(target.passport_number, source.passport_number);

    db.prepare(`
      UPDATE persons
      SET full_name_ar = ?, normalized_name_ar = ?, full_name_en = ?, normalized_name_en = ?,
          passport_number = ?, normalized_passport = ?, nationality = ?, date_of_birth = ?,
          gender = ?, passport_expiry = ?, notes = ?, raw_source_ids_json = ?,
          updated_at = ?, device_name = ?, version = version + 1
      WHERE id = ?
    `).run(
      newAr,
      normalizeArabic(newAr),
      newEn,
      normalizeEnglish(newEn),
      newPass,
      normalizePassport(newPass),
      fillOrKeep(target.nationality, source.nationality),
      fillOrKeep(target.date_of_birth, source.date_of_birth),
      fillOrKeep(target.gender, source.gender),
      fillOrKeep(target.passport_expiry, source.passport_expiry),
      mergedNotes,
      mergedRaw,
      ts,
      dev,
      targetId
    );

    db.prepare('DELETE FROM persons WHERE id = ?').run(sourceId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({error: err instanceof Error ? err.message : 'فشلت عملية الدمج'});
    return;
  }

  writeAuditLog(
    req.user!.id,
    req.user!.username,
    'merge',
    'persons',
    targetId,
    `دمج ملف (${source.full_name_ar || source.full_name_en}) داخل (${target.full_name_ar || target.full_name_en})`,
    {source_id: sourceId, events_moved: eventsMoved, attachments_moved: attachmentsMoved},
    dev
  );

  res.json({
    ok: true,
    person: db.prepare('SELECT * FROM persons WHERE id = ?').get(targetId),
    events_moved: eventsMoved,
    attachments_moved: attachmentsMoved,
  });
});

// ---------- Entities CRUD ----------

apiRouter.get('/entities', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT en.*, (SELECT COUNT(*) FROM events e WHERE e.entity_id = en.id) as events_count
      FROM entities en
      ORDER BY en.name ASC
    `)
    .all();
  res.json({entities: rows});
});

apiRouter.post('/entities', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({error: 'اسم الجهة مطلوب'});
    return;
  }
  const entityType = String(req.body?.entity_type || 'جهة رسمية').trim();
  const contactInfo = String(req.body?.contact_info || '').trim();
  const notes = String(req.body?.notes || '').trim();
  const aliases = Array.isArray(req.body?.aliases) ? req.body.aliases.map(String).filter(Boolean) : [];

  const db = getDb();
  const normName = normalizeArabic(name);
  const dup = db.prepare('SELECT id, name FROM entities WHERE normalized_name = ? LIMIT 1').get(normName) as {id: string; name: string} | undefined;
  if (dup) {
    res.status(409).json({error: `الجهة مسجلة مسبقاً باسم: ${dup.name}`});
    return;
  }

  const id = String(req.body?.id || '').trim() || newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  db.prepare(`
    INSERT INTO entities (id, name, normalized_name, aliases_json, entity_type, contact_info, notes, raw_source_ids_json, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 1)
  `).run(id, name, normName, JSON.stringify(aliases), entityType, contactInfo, notes, ts, ts, dev);

  writeAuditLog(req.user!.id, req.user!.username, 'create', 'entities', id, `إضافة جهة: ${name}`, {}, dev);
  res.status(201).json({entity: db.prepare('SELECT * FROM entities WHERE id = ?').get(id)});
});

apiRouter.put('/entities/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM entities WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الجهة غير موجودة'});
    return;
  }
  const conflictId = handleExpectedVersion(req, 'entities', existing, req.body || {});
  if (conflictId) {
    res.status(409).json({error: 'تعارض تعديل تم حفظه في مركز التعارضات', conflict_id: conflictId});
    return;
  }

  const name = req.body?.name !== undefined ? String(req.body.name).trim() : String(existing.name);
  if (!name) {
    res.status(400).json({error: 'اسم الجهة مطلوب'});
    return;
  }
  const entityType = req.body?.entity_type !== undefined ? String(req.body.entity_type).trim() : String(existing.entity_type);
  const contactInfo = req.body?.contact_info !== undefined ? String(req.body.contact_info).trim() : String(existing.contact_info);
  const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);
  const aliasesJson = Array.isArray(req.body?.aliases) ? JSON.stringify(req.body.aliases.map(String).filter(Boolean)) : String(existing.aliases_json || '[]');
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    UPDATE entities SET name = ?, normalized_name = ?, aliases_json = ?, entity_type = ?, contact_info = ?, notes = ?, updated_at = ?, device_name = ?, version = version + 1
    WHERE id = ?
  `).run(name, normalizeArabic(name), aliasesJson, entityType, contactInfo, notes, ts, dev, req.params.id);

  writeAuditLog(req.user!.id, req.user!.username, 'update', 'entities', String(req.params.id), `تعديل جهة: ${name}`, {}, dev);
  res.json({entity: db.prepare('SELECT * FROM entities WHERE id = ?').get(req.params.id)});
});

apiRouter.delete('/entities/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM entities WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الجهة غير موجودة'});
    return;
  }
  db.prepare('DELETE FROM entities WHERE id = ?').run(req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'delete', 'entities', String(req.params.id), `حذف جهة: ${existing.name}`, {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

// ---------- Events CRUD ----------

apiRouter.get('/events', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT e.*, p.full_name_ar, p.full_name_en, p.passport_number, p.nationality, en.name as entity_name
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      LEFT JOIN entities en ON en.id = e.entity_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
      ORDER BY e.event_date DESC, e.created_at DESC
    `)
    .all();
  res.json({events: rows});
});

apiRouter.post('/events', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const personId = String(req.body?.person_id || '').trim();
  const entityId = String(req.body?.entity_id || '').trim() || null;
  const eventType = String(req.body?.event_type || '').trim();
  const eventDateRaw = String(req.body?.event_date || '').trim();
  const referenceNumber = String(req.body?.reference_number || '').trim();
  const tripName = String(req.body?.trip_name || '').trim();
  const status = String(req.body?.status || 'مكتمل').trim();
  const description = String(req.body?.description || '').trim();

  if (!personId || !eventType || !eventDateRaw) {
    res.status(400).json({error: 'الشخص ونوع الحدث والتاريخ حقول إلزامية'});
    return;
  }

  const db = getDb();
  const person = db.prepare('SELECT id, date_of_birth, full_name_ar, full_name_en FROM persons WHERE id = ?').get(personId) as
    | {id: string; date_of_birth: string; full_name_ar: string; full_name_en: string}
    | undefined;
  if (!person) {
    res.status(400).json({error: 'ملف الشخص المحدد غير موجود'});
    return;
  }

  const dRes = parseAndValidateDate(eventDateRaw, {allowFuture: false, birthDateIso: person.date_of_birth || undefined, label: 'تاريخ الحدث'});
  if (!dRes.valid) {
    res.status(400).json({error: dRes.warnings.join(' · ')});
    return;
  }

  const id = String(req.body?.id || '').trim() || newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    INSERT INTO events (
      id, person_id, entity_id, event_type, event_date, reference_number, normalized_reference,
      trip_name, status, description, raw_source_ids_json, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 1)
  `).run(
    id,
    personId,
    entityId,
    eventType,
    dRes.iso,
    referenceNumber,
    normalizeReference(referenceNumber),
    tripName,
    status,
    description,
    ts,
    ts,
    dev
  );

  writeAuditLog(req.user!.id, req.user!.username, 'create', 'events', id, `إضافة حدث (${eventType}) لملف: ${person.full_name_ar || person.full_name_en}`, {warnings: dRes.warnings}, dev);
  const created = db
    .prepare(`SELECT e.*, p.full_name_ar, p.full_name_en, en.name as entity_name FROM events e LEFT JOIN persons p ON p.id = e.person_id LEFT JOIN entities en ON en.id = e.entity_id WHERE e.id = ?`)
    .get(id);
  res.status(201).json({event: created, warnings: dRes.warnings});
});

apiRouter.put('/events/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الحدث غير موجود'});
    return;
  }
  const conflictId = handleExpectedVersion(req, 'events', existing, req.body || {});
  if (conflictId) {
    res.status(409).json({error: 'تعارض تعديل تم حفظه في مركز التعارضات', conflict_id: conflictId});
    return;
  }

  const personId = req.body?.person_id !== undefined ? String(req.body.person_id).trim() : String(existing.person_id);
  const entityId = req.body?.entity_id !== undefined ? (String(req.body.entity_id).trim() || null) : (existing.entity_id as string | null);
  const eventType = req.body?.event_type !== undefined ? String(req.body.event_type).trim() : String(existing.event_type);
  const eventDate = req.body?.event_date !== undefined ? String(req.body.event_date).trim() : String(existing.event_date);
  const referenceNumber = req.body?.reference_number !== undefined ? String(req.body.reference_number).trim() : String(existing.reference_number);
  const tripName = req.body?.trip_name !== undefined ? String(req.body.trip_name).trim() : String(existing.trip_name);
  const status = req.body?.status !== undefined ? String(req.body.status).trim() : String(existing.status);
  const description = req.body?.description !== undefined ? String(req.body.description).trim() : String(existing.description);

  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  db.prepare(`
    UPDATE events SET person_id = ?, entity_id = ?, event_type = ?, event_date = ?, reference_number = ?, normalized_reference = ?,
      trip_name = ?, status = ?, description = ?, updated_at = ?, device_name = ?, version = version + 1
    WHERE id = ?
  `).run(personId, entityId, eventType, eventDate, referenceNumber, normalizeReference(referenceNumber), tripName, status, description, ts, dev, req.params.id);

  writeAuditLog(req.user!.id, req.user!.username, 'update', 'events', String(req.params.id), `تعديل حدث: ${eventType}`, {}, dev);
  res.json({event: db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id)});
});

apiRouter.delete('/events/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'الحدث غير موجود'});
    return;
  }
  const ts = nowIso();
  db.prepare('UPDATE events SET deleted_at = ?, deleted_by = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
    ts,
    req.user!.username,
    ts,
    req.params.id
  );
  writeAuditLog(req.user!.id, req.user!.username, 'soft_delete', 'events', String(req.params.id), `نقل حدث إلى سلة المحذوفات: ${existing.event_type}`, {}, getDeviceNameFromReq(req));
  res.json({ok: true, moved_to_trash: true});
});

// ---------- Attachments CRUD ----------

apiRouter.get('/attachments', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT a.*, p.full_name_ar, p.full_name_en, e.event_type, e.event_date,
             r.original_filename, r.file_extension, r.mime_type, r.received_at
      FROM attachments a
      LEFT JOIN persons p ON p.id = a.person_id
      LEFT JOIN events e ON e.id = a.event_id
      LEFT JOIN raw_items r ON r.id = a.raw_item_id
      ORDER BY a.created_at DESC
    `)
    .all();
  res.json({attachments: rows});
});

apiRouter.post('/attachments', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const title = String(req.body?.title || '').trim();
  if (!title) {
    res.status(400).json({error: 'عنوان المرفق مطلوب'});
    return;
  }
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  db.prepare(`
    INSERT INTO attachments (id, title, person_id, event_id, raw_item_id, file_type, notes, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    id,
    title,
    req.body?.person_id || null,
    req.body?.event_id || null,
    req.body?.raw_item_id || null,
    String(req.body?.file_type || 'مستند').trim(),
    String(req.body?.notes || '').trim(),
    ts,
    ts,
    dev
  );
  writeAuditLog(req.user!.id, req.user!.username, 'create', 'attachments', id, `إضافة مرفق: ${title}`, {}, dev);
  res.status(201).json({attachment: db.prepare('SELECT * FROM attachments WHERE id = ?').get(id)});
});

apiRouter.put('/attachments/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({error: 'المرفق غير موجود'});
    return;
  }
  const title = req.body?.title !== undefined ? String(req.body.title).trim() : String(existing.title);
  if (!title) {
    res.status(400).json({error: 'عنوان المرفق مطلوب'});
    return;
  }
  const personId = req.body?.person_id !== undefined ? (String(req.body.person_id).trim() || null) : (existing.person_id as string | null);
  const eventId = req.body?.event_id !== undefined ? (String(req.body.event_id).trim() || null) : (existing.event_id as string | null);
  const rawItemId = req.body?.raw_item_id !== undefined ? (String(req.body.raw_item_id).trim() || null) : (existing.raw_item_id as string | null);
  const fileType = req.body?.file_type !== undefined ? String(req.body.file_type).trim() : String(existing.file_type);
  const notes = req.body?.notes !== undefined ? String(req.body.notes).trim() : String(existing.notes);
  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);

  db.prepare(`
    UPDATE attachments SET title = ?, person_id = ?, event_id = ?, raw_item_id = ?, file_type = ?, notes = ?, updated_at = ?, device_name = ?, version = version + 1
    WHERE id = ?
  `).run(title, personId, eventId, rawItemId, fileType, notes, ts, dev, req.params.id);

  writeAuditLog(req.user!.id, req.user!.username, 'update', 'attachments', String(req.params.id), `تعديل مرفق: ${title}`, {}, dev);
  res.json({attachment: db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id)});
});

apiRouter.delete('/attachments/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('DELETE FROM attachments WHERE id = ?').run(req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'delete', 'attachments', String(req.params.id), 'حذف ربط مرفق (يبقى الملف الخام محفوظاً)', {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

// ---------- Raw Vault (IMMUTABLE — NO EDIT OR DELETE ENDPOINTS!) ----------

apiRouter.get('/raw-items', (req, res) => {
  const statusFilter = String(req.query.status || '').trim();
  const db = getDb();
  const sql = statusFilter
    ? 'SELECT id, original_filename, stored_filename, relative_path, mime_type, file_extension, file_size, sha256_hash, received_at, sender_name, sender_entity_id, sender_entity_name, status, is_legacy_import, duplicate_of_id, processing_notes, created_at, updated_at, device_name FROM raw_items WHERE status = ? ORDER BY received_at DESC'
    : 'SELECT id, original_filename, stored_filename, relative_path, mime_type, file_extension, file_size, sha256_hash, received_at, sender_name, sender_entity_id, sender_entity_name, status, is_legacy_import, duplicate_of_id, processing_notes, created_at, updated_at, device_name FROM raw_items ORDER BY received_at DESC';
  const rows = statusFilter ? db.prepare(sql).all(statusFilter) : db.prepare(sql).all();
  res.json({raw_items: rows});
});

apiRouter.get('/raw-items/:id', (req, res) => {
  const db = getDb();
  const item = db.prepare('SELECT * FROM raw_items WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!item) {
    res.status(404).json({error: 'الملف الخام غير موجود'});
    return;
  }
  const dupInfo = item.duplicate_of_id
    ? db.prepare('SELECT id, original_filename, received_at, status FROM raw_items WHERE id = ?').get(String(item.duplicate_of_id))
    : null;
  res.json({
    item: {
      ...item,
      review_draft: parseJsonSafe<ReviewDraft | null>(String(item.review_draft_json || 'null'), null),
      ocr_words: parseJsonSafe(String(item.ocr_words_json || '[]'), []),
      mrz: parseJsonSafe(String(item.mrz_json || 'null'), null),
      duplicate_info: dupInfo,
    },
  });
});

// Stream immutable raw file safely (strictly read-only, confined inside RAW_VAULT_DIR)
apiRouter.get('/raw-items/:id/file', (req, res) => {
  const db = getDb();
  const item = db.prepare('SELECT original_filename, relative_path, mime_type FROM raw_items WHERE id = ?').get(req.params.id) as
    | {original_filename: string; relative_path: string; mime_type: string}
    | undefined;
  if (!item) {
    res.status(404).json({error: 'الملف غير موجود'});
    return;
  }
  const absPath = resolveVaultFile(item.relative_path);
  if (!absPath || !fs.existsSync(absPath)) {
    res.status(404).json({error: 'تعذر العثور على الملف الأصلي'});
    return;
  }
  const stat = fs.statSync(absPath);
  res.setHeader('Content-Type', item.mime_type || 'application/octet-stream');
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(item.original_filename)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(absPath).pipe(res);
});

// Upload single or batch files using disk temp storage (always saved to raw vault FIRST before processing!)
apiRouter.post('/raw-items/upload', requireRole('admin', 'data_entry'), uploadRawDisk.array('files', 100), async (req: AuthedRequest, res) => {
  const files = (req.files as Express.Multer.File[]) || [];
  if (files.length === 0) {
    res.status(400).json({error: 'يرجى اختيار ملف واحد على الأقل'});
    return;
  }

  const senderName = String(req.body?.sender_name || req.user!.full_name || '').trim();
  const senderEntityId = String(req.body?.sender_entity_id || '').trim() || null;
  const senderEntityName = String(req.body?.sender_entity_name || '').trim();
  const isLegacy = req.body?.is_legacy_import === 'true' || req.body?.is_legacy_import === '1';
  const autoProcess = req.body?.auto_process !== 'false';
  const linkPersonId = String(req.body?.person_id || '').trim() || null;
  const linkEventId = String(req.body?.event_id || '').trim() || null;
  const attachmentTitle = String(req.body?.attachment_title || '').trim();

  const results = [];
  try {
    for (const file of files) {
      // Fix UTF-8 filenames from multipart headers
      let originalName = file.originalname;
      try {
        const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
        if (/[\u0600-\u06FF]/.test(decoded)) originalName = decoded;
      } catch {
        // keep original
      }

      const fileBuf = fs.readFileSync(file.path);
      const saved = saveToRawVault(fileBuf, originalName, file.mimetype, senderName, senderEntityId, senderEntityName, isLegacy);
      writeAuditLog(
        req.user!.id,
        req.user!.username,
        'raw_upload',
        'raw_items',
        saved.rawItemId,
        `استقبال ملف خام: ${originalName}${saved.duplicateOf ? ' (مكرر)' : ''}`,
        {sha256: saved.sha256, path: saved.relativePath},
        getDeviceNameFromReq(req)
      );

      // Optional direct link to a Person Dossier as an Attachment
      let attachmentId: string | null = null;
      if (linkPersonId) {
        const db = getDb();
        const ts = nowIso();
        const dev = getDeviceNameFromReq(req);
        attachmentId = newId();
        db.prepare(`
          INSERT INTO attachments (id, title, person_id, event_id, raw_item_id, file_type, notes, created_at, updated_at, device_name, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `).run(
          attachmentId,
          attachmentTitle || originalName,
          linkPersonId,
          linkEventId,
          saved.rawItemId,
          file.mimetype.startsWith('image/') ? 'صورة / وثيقة' : 'مستند',
          'رُفع مباشرة من ملف الشخص',
          ts,
          ts,
          dev
        );
        const pRow = db.prepare('SELECT raw_source_ids_json FROM persons WHERE id = ?').get(linkPersonId) as {raw_source_ids_json?: string} | undefined;
        if (pRow) {
          db.prepare('UPDATE persons SET raw_source_ids_json = ?, updated_at = ?, device_name = ?, version = version + 1 WHERE id = ?').run(
            appendUniqueId(pRow.raw_source_ids_json, saved.rawItemId),
            ts,
            dev,
            linkPersonId
          );
        }
      }

      let draft: ReviewDraft | null = null;
      let itemStatus: string = saved.duplicateOf ? 'needs_review' : 'new';
      let processingNotes = '';
      // Never auto-process duplicates unless user explicitly orders reprocessing
      if (autoProcess && !saved.duplicateOf) {
        try {
          const proc = await processRawItem(saved.rawItemId);
          draft = proc.draft;
          itemStatus = proc.status;
          const rowInfo = getDb()
            .prepare('SELECT processing_notes FROM raw_items WHERE id = ?')
            .get(saved.rawItemId) as {processing_notes?: string} | undefined;
          processingNotes = rowInfo?.processing_notes || '';
        } catch (procErr) {
          console.error('[upload] auto-process error:', procErr);
          // Raw file remains safely stored even if processing failed
          itemStatus = 'needs_review';
        }
      }

      results.push({
        id: saved.rawItemId,
        attachment_id: attachmentId,
        original_filename: originalName,
        relative_path: saved.relativePath,
        sha256: saved.sha256,
        duplicate_of: saved.duplicateOf,
        status: itemStatus,
        processing_notes: processingNotes,
        draft,
      });
    }
  } catch (err) {
    console.error('[upload] failed:', err);
    const code = (err as NodeJS.ErrnoException)?.code;
    const msg =
      code === 'ENAMETOOLONG'
        ? 'اسم الملف طويل جداً بالنسبة لنظام الملفات.'
        : code === 'ENOSPC'
        ? 'لا توجد مساحة تخزين كافية على الخادم.'
        : code === 'EACCES' || code === 'EPERM'
        ? 'تعذرت الكتابة في مجلد مخزن الخام بسبب صلاحيات المجلد.'
        : err instanceof Error
        ? `فشل حفظ الملف: ${err.message}`
        : 'فشل رفع وحفظ الملف في مخزن الخام';
    res.status(500).json({error: msg});
    return;
  } finally {
    for (const file of files) safeUnlink(file.path);
  }

  res.status(201).json({uploaded: results});
});

// Explicitly process or reprocess a raw item (including duplicates when commanded by user)
apiRouter.post('/raw-items/:id/process', requireRole('admin', 'data_entry'), async (req: AuthedRequest, res) => {
  try {
    const proc = await processRawItem(req.params.id);
    writeAuditLog(req.user!.id, req.user!.username, 'raw_process', 'raw_items', String(req.params.id), 'تشغيل / إعادة معالجة ملف خام', {}, getDeviceNameFromReq(req));
    res.json({draft: proc.draft, extracted_text: proc.extractedText});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'فشل معالجة الملف'});
  }
});

// Render and list PNG page images for a PDF raw item (uses pdftoppm or Ghostscript gs)
apiRouter.get('/raw-items/:id/pdf-pages', async (req, res) => {
  const db = getDb();
  const item = db
    .prepare('SELECT id, original_filename, relative_path, file_extension FROM raw_items WHERE id = ?')
    .get(req.params.id) as {id: string; original_filename: string; relative_path: string; file_extension: string} | undefined;
  if (!item) {
    res.status(404).json({error: 'الملف غير موجود'});
    return;
  }
  if ((item.file_extension || '').toLowerCase() !== '.pdf') {
    res.status(400).json({error: 'تقسيم الصفحات متاح لملفات PDF فقط'});
    return;
  }
  const absPath = resolveVaultFile(item.relative_path);
  if (!absPath || !fs.existsSync(absPath)) {
    res.status(404).json({error: 'ملف الأصل غير متاح'});
    return;
  }
  try {
    const outDir = path.join(WORKING_DIR, 'pdf_pages', path.basename(item.id));
    const pngs = await renderPdfPagesToImages(absPath, outDir, 10, 180);
    const pages = pngs.map((p, idx) => ({
      page: idx + 1,
      filename: path.basename(p),
      url: `/api/raw-items/${item.id}/pdf-pages/${idx + 1}`,
    }));
    res.json({pages_count: pages.length, pages});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'تعذر تقسيم صفحات PDF'});
  }
});

// Serve a rendered PDF page PNG safely (strictly confined inside WORKING_DIR/pdf_pages/<id>)
apiRouter.get('/raw-items/:id/pdf-pages/:page', (req, res) => {
  const safeId = path.basename(String(req.params.id || ''));
  const pageNum = Number(req.params.page);
  if (!safeId || !Number.isInteger(pageNum) || pageNum < 1 || pageNum > 100) {
    res.status(400).json({error: 'رقم صفحة غير صالح'});
    return;
  }
  const baseDir = path.resolve(WORKING_DIR, 'pdf_pages', safeId);
  if (!fs.existsSync(baseDir)) {
    res.status(404).json({error: 'الصفحات غير مهيأة بعد'});
    return;
  }
  const pngs = fs
    .readdirSync(baseDir)
    .filter((f) => /^page[-_]\d+\.png$/i.test(f))
    .sort();
  const targetName = pngs[pageNum - 1];
  if (!targetName) {
    res.status(404).json({error: 'الصفحة غير موجودة'});
    return;
  }
  const resolved = path.resolve(baseDir, targetName);
  if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({error: 'الصفحة غير متاحة'});
    return;
  }
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(resolved).pipe(res);
});

// Submit client-side offline Tesseract.js sequential dual-pass OCR + bounding boxes + MRZ
apiRouter.post('/raw-items/:id/ocr-result', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  try {
    const text = String(req.body?.text || '');
    const words = Array.isArray(req.body?.words) ? req.body.words : [];
    const mrzOverride = req.body?.mrz_text ? String(req.body.mrz_text) : undefined;
    const engine = req.body?.engine === 'tesseract_cli' ? 'tesseract_cli' : 'browser_tesseract';
    const extra = {
      arabicText: typeof req.body?.arabic_text === 'string' ? req.body.arabic_text : undefined,
      englishText: typeof req.body?.english_text === 'string' ? req.body.english_text : undefined,
      pagesInfo: Array.isArray(req.body?.pages_info) ? (req.body.pages_info as PdfPageOcrSummary[]) : undefined,
      ocrMode: (req.body?.ocr_mode === 'dual_sequential' ? 'dual_sequential' : 'single') as 'dual_sequential' | 'single',
    };
    const out = applyClientOcrResult(req.params.id, text, words, engine, mrzOverride, extra);
    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'ocr_complete',
      'raw_items',
      String(req.params.id),
      `تحديث نتيجة OCR (${extra.ocrMode}) وMRZ في شاشة المراجعة`,
      {engine, ocr_mode: extra.ocrMode, pages: extra.pagesInfo?.length || 0},
      getDeviceNameFromReq(req)
    );
    res.json(out);
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'خطأ في حفظ نتيجة OCR'});
  }
});

// Parse MRZ directly from text (used by OCR studio & Android camera preview)
apiRouter.post('/ocr/parse-mrz', (req, res) => {
  const text = String(req.body?.text || '');
  const mrz = parseMrzFromText(text);
  const db = getDb();
  const entities = db.prepare('SELECT name FROM entities').all() as Array<{name: string}>;
  const highlights = extractStructuredHighlights(text, entities);
  let matchedPerson = null;
  if (mrz?.passport_number) {
    const np = normalizePassport(mrz.passport_number);
    matchedPerson = db.prepare('SELECT id, full_name_ar, full_name_en, passport_number, nationality FROM persons WHERE normalized_passport = ? LIMIT 1').get(np) || null;
  }
  res.json({mrz, highlights, matched_person: matchedPerson});
});

// Record correction learning decision (accepted / rejected)
apiRouter.post('/corrections/decision', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const ruleType = String(req.body?.rule_type || 'general').trim();
  const original = String(req.body?.original_value || '').trim();
  const corrected = String(req.body?.corrected_value || '').trim();
  const decision = req.body?.decision === 'rejected' ? 'rejected' : 'accepted';
  if (!original || !corrected) {
    res.status(400).json({error: 'القيمة الأصلية والمقترحة مطلوبتان'});
    return;
  }
  const db = getDb();
  const existing = db
    .prepare('SELECT id, usage_count FROM correction_rules WHERE rule_type = ? AND original_value = ? AND corrected_value = ? LIMIT 1')
    .get(ruleType, original, corrected) as {id: string; usage_count: number} | undefined;
  const ts = nowIso();
  if (existing) {
    db.prepare('UPDATE correction_rules SET decision = ?, usage_count = usage_count + 1, updated_at = ?, version = version + 1 WHERE id = ?').run(
      decision,
      ts,
      existing.id
    );
  } else {
    db.prepare(`
      INSERT INTO correction_rules (id, rule_type, original_value, corrected_value, decision, usage_count, created_at, updated_at, device_name, version)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1)
    `).run(newId(), ruleType, original, corrected, decision, ts, ts, getDeviceNameFromReq(req));
  }
  res.json({ok: true});
});

// Confirm Review Screen -> Commit approved rows into main tables & link every record back to raw item
apiRouter.post('/raw-items/:id/commit-review', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const rows = (req.body?.rows as ReviewRow[]) || [];
  const targetCategory = String(req.body?.target_category || '').trim().slice(0, 120);
  try {
    const result = commitReviewRows(
      String(req.params.id),
      rows,
      targetCategory,
      req.user!.id,
      req.user!.username,
      getDeviceNameFromReq(req)
    );
    res.json({ok: true, ...result});
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'فشل حفظ السجلات المعتمدة';
    const status = msg.includes('غير موجود') ? 404 : msg.includes('لا توجد صفوف') ? 400 : 500;
    res.status(status).json({error: msg});
  }
});

// ---------- Name Dictionary & Learned Corrections ----------

apiRouter.get('/dictionary', (_req, res) => {
  const db = getDb();
  const entries = db.prepare('SELECT * FROM name_dictionary ORDER BY arabic_canonical ASC').all();
  const rules = db.prepare('SELECT * FROM correction_rules ORDER BY updated_at DESC LIMIT 100').all();
  res.json({entries, rules});
});

apiRouter.post('/dictionary', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const arCan = String(req.body?.arabic_canonical || '').trim();
  const enCan = String(req.body?.english_canonical || '').trim();
  const arVars = Array.isArray(req.body?.arabic_variants) ? req.body.arabic_variants.map(String).filter(Boolean) : [];
  const enVars = Array.isArray(req.body?.english_variants) ? req.body.english_variants.map(String).filter(Boolean) : [];
  if (!arCan || !enCan) {
    res.status(400).json({error: 'الاسم العربي والإنجليزي المعتمدان مطلوبان'});
    return;
  }
  const db = getDb();
  const id = newId();
  const ts = nowIso();
  db.prepare(`
    INSERT INTO name_dictionary (id, arabic_canonical, arabic_variants_json, english_canonical, english_variants_json, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(id, arCan, JSON.stringify(arVars), enCan, JSON.stringify(enVars), ts, ts, getDeviceNameFromReq(req));
  res.status(201).json({entry: db.prepare('SELECT * FROM name_dictionary WHERE id = ?').get(id)});
});

apiRouter.delete('/dictionary/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('DELETE FROM name_dictionary WHERE id = ?').run(req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'delete', 'name_dictionary', String(req.params.id), 'حذف مدخل من قاموس الأسماء', {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

apiRouter.put('/corrections/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const decision = req.body?.decision === 'rejected' ? 'rejected' : 'accepted';
  db.prepare('UPDATE correction_rules SET decision = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(decision, nowIso(), req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'update', 'correction_rules', String(req.params.id), `تحديث حالة قاعدة تعلم إلى: ${decision}`, {}, getDeviceNameFromReq(req));
  res.json({rule: db.prepare('SELECT * FROM correction_rules WHERE id = ?').get(req.params.id)});
});

apiRouter.delete('/corrections/:id', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  db.prepare('DELETE FROM correction_rules WHERE id = ?').run(req.params.id);
  writeAuditLog(req.user!.id, req.user!.username, 'delete', 'correction_rules', String(req.params.id), 'حذف قاعدة تصحيح متعلمة', {}, getDeviceNameFromReq(req));
  res.json({ok: true});
});

// ---------- Reports & Excel Export ----------

apiRouter.get('/reports/query', (req, res) => {
  const db = getDb();
  const dateFrom = String(req.query.date_from || '').trim();
  const dateTo = String(req.query.date_to || '').trim();
  const entityId = String(req.query.entity_id || '').trim();
  const nationality = normalizeArabic(String(req.query.nationality || ''));
  const eventType = normalizeArabic(String(req.query.event_type || ''));
  const status = normalizeArabic(String(req.query.status || ''));
  const tripName = normalizeArabic(String(req.query.trip_name || ''));

  const rows = db
    .prepare(`
      SELECT e.id, e.entity_id, e.event_type, e.event_date, e.reference_number, e.trip_name, e.status, e.description,
             p.id as person_id, p.full_name_ar, p.full_name_en, p.passport_number, p.nationality, p.date_of_birth, p.gender,
             en.name as entity_name, e.device_name, e.created_at
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      LEFT JOIN entities en ON en.id = e.entity_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
      ORDER BY e.event_date DESC, p.full_name_ar ASC
    `)
    .all() as Array<Record<string, unknown>>;

  const matchesNonDateFilters = (r: Record<string, unknown>) => {
    if (entityId && String(r.entity_name || '') !== entityId && String(r.entity_id || '') !== entityId) {
      return false;
    }
    if (nationality && !normalizeArabic(String(r.nationality || '')).includes(nationality)) return false;
    if (eventType && !normalizeArabic(String(r.event_type || '')).includes(eventType)) return false;
    if (status && !normalizeArabic(String(r.status || '')).includes(status)) return false;
    if (tripName && !normalizeArabic(String(r.trip_name || '')).includes(tripName) && !normalizeArabic(String(r.reference_number || '')).includes(tripName)) return false;
    return true;
  };

  const filtered = rows.filter((r) => {
    if (dateFrom && String(r.event_date || '') < dateFrom) return false;
    if (dateTo && String(r.event_date || '') > dateTo) return false;
    return matchesNonDateFilters(r);
  });

  // Breakdown counts (including by_status)
  const byNationality: Record<string, number> = {};
  const byEntity: Record<string, number> = {};
  const byType: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const r of filtered) {
    const nat = String(r.nationality || 'غير محدد');
    const ent = String(r.entity_name || 'بدون جهة');
    const typ = String(r.event_type || 'أخرى');
    const st = String(r.status || 'غير محدد');
    byNationality[nat] = (byNationality[nat] || 0) + 1;
    byEntity[ent] = (byEntity[ent] || 0) + 1;
    byType[typ] = (byType[typ] || 0) + 1;
    byStatus[st] = (byStatus[st] || 0) + 1;
  }

  // Optional period-over-period comparison when both date_from and date_to are provided
  let comparison: {
    current_count: number;
    previous_count: number;
    diff: number;
    pct_change: number | null;
    prev_from: string;
    prev_to: string;
  } | null = null;
  if (dateFrom && dateTo && dateFrom <= dateTo) {
    const d1 = new Date(`${dateFrom}T12:00:00`);
    const d2 = new Date(`${dateTo}T12:00:00`);
    const spanDays = Math.max(1, Math.round((d2.getTime() - d1.getTime()) / 86400_000) + 1);
    const prevToDt = new Date(d1.getTime() - 86400_000);
    const prevFromDt = new Date(prevToDt.getTime() - (spanDays - 1) * 86400_000);
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const prevFrom = fmt(prevFromDt);
    const prevTo = fmt(prevToDt);
    const prevCount = rows.filter((r) => {
      const ed = String(r.event_date || '');
      return ed >= prevFrom && ed <= prevTo && matchesNonDateFilters(r);
    }).length;
    const diff = filtered.length - prevCount;
    const pctChange = prevCount > 0 ? Math.round((diff / prevCount) * 100) : null;
    comparison = {current_count: filtered.length, previous_count: prevCount, diff, pct_change: pctChange, prev_from: prevFrom, prev_to: prevTo};
  }

  res.json({
    rows: filtered,
    breakdown: {by_nationality: byNationality, by_entity: byEntity, by_type: byType, by_status: byStatus},
    comparison,
  });
});

apiRouter.get('/reports/alerts', (req, res) => {
  const db = getDb();
  const warnDays = Math.min(365, Math.max(1, Number(req.query.days || 30)));
  const todayNoon = new Date();
  todayNoon.setHours(12, 0, 0, 0);

  const personsWithExpiry = db
    .prepare(`
      SELECT id, full_name_ar, full_name_en, passport_number, normalized_passport, nationality, passport_expiry, updated_at
      FROM persons
      WHERE deleted_at IS NULL AND TRIM(COALESCE(passport_expiry, '')) != ''
      ORDER BY passport_expiry ASC
    `)
    .all() as Array<{
    id: string;
    full_name_ar: string;
    full_name_en: string;
    passport_number: string;
    normalized_passport: string;
    nationality: string;
    passport_expiry: string;
    updated_at: string;
  }>;

  const expiringDocuments: Array<{
    person_id: string;
    full_name_ar: string;
    full_name_en: string;
    passport_number: string;
    doc_type?: string;
    nationality: string;
    passport_expiry: string;
    days_left: number;
    expiry_state: 'expired' | 'expiring_soon';
  }> = [];
  const seenDocKey = new Set<string>();

  for (const p of personsWithExpiry) {
    const m = p.passport_expiry.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) continue;
    seenDocKey.add(`${p.id}|${p.normalized_passport}`);
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    const diff = Math.round((dt.getTime() - todayNoon.getTime()) / (1000 * 60 * 60 * 24));
    if (diff <= warnDays) {
      expiringDocuments.push({
        person_id: p.id,
        full_name_ar: p.full_name_ar,
        full_name_en: p.full_name_en,
        passport_number: p.passport_number,
        doc_type: 'جواز',
        nationality: p.nationality,
        passport_expiry: p.passport_expiry,
        days_left: diff,
        expiry_state: diff < 0 ? 'expired' : 'expiring_soon',
      });
    }
  }

  const extraDocs = db
    .prepare(`
      SELECT d.person_id, d.doc_type, d.doc_number, d.normalized_doc_number, d.expiry_date,
             p.full_name_ar, p.full_name_en, p.nationality
      FROM documents d
      JOIN persons p ON p.id = d.person_id
      WHERE d.deleted_at IS NULL AND p.deleted_at IS NULL AND TRIM(COALESCE(d.expiry_date, '')) != ''
    `)
    .all() as Array<{
    person_id: string;
    doc_type: string;
    doc_number: string;
    normalized_doc_number: string;
    expiry_date: string;
    full_name_ar: string;
    full_name_en: string;
    nationality: string;
  }>;
  for (const d of extraDocs) {
    const key = `${d.person_id}|${d.normalized_doc_number}`;
    if (seenDocKey.has(key)) continue;
    const m = d.expiry_date.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) continue;
    seenDocKey.add(key);
    const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    const diff = Math.round((dt.getTime() - todayNoon.getTime()) / (1000 * 60 * 60 * 24));
    if (diff <= warnDays) {
      expiringDocuments.push({
        person_id: d.person_id,
        full_name_ar: d.full_name_ar,
        full_name_en: d.full_name_en,
        passport_number: d.doc_number,
        doc_type: d.doc_type || 'وثيقة',
        nationality: d.nationality,
        passport_expiry: d.expiry_date,
        days_left: diff,
        expiry_state: diff < 0 ? 'expired' : 'expiring_soon',
      });
    }
  }
  expiringDocuments.sort((a, b) => a.days_left - b.days_left);

  const pendingEvents = db
    .prepare(`
      SELECT e.id, e.event_type, e.event_date, e.reference_number, e.trip_name, e.status, e.description,
             p.id as person_id, p.full_name_ar, p.full_name_en, p.passport_number, p.nationality,
             en.name as entity_name
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      LEFT JOIN entities en ON en.id = e.entity_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
        AND e.status IN ('محتجز', 'محتجزة', 'قيد المتابعة', 'جاري', 'معلق')
      ORDER BY
        CASE WHEN e.status IN ('محتجز', 'محتجزة') THEN 0 ELSE 1 END,
        e.event_date DESC
    `)
    .all();

  const lastBackup = db
    .prepare('SELECT filename, created_at, file_size, backup_type FROM backups ORDER BY created_at DESC LIMIT 1')
    .get() as {filename: string; created_at: string; file_size: number; backup_type: string} | undefined;
  const totalBackups = (db.prepare('SELECT COUNT(*) as c FROM backups').get() as {c: number}).c;
  const daysSinceBackup = lastBackup
    ? Math.floor((Date.now() - new Date(lastBackup.created_at).getTime()) / (1000 * 60 * 60 * 24))
    : null;

  res.json({
    warn_days: warnDays,
    expiring_documents: expiringDocuments,
    pending_events: pendingEvents,
    backup_status: {
      last_backup_at: lastBackup?.created_at || null,
      days_since_backup: daysSinceBackup,
      overdue_7_days: !lastBackup || (daysSinceBackup !== null && daysSinceBackup >= 7),
      total_backups: totalBackups,
    },
  });
});

function formatHijriServer(iso?: string): string {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return '';
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
  if (Number.isNaN(dt.getTime())) return '';
  try {
    const out = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(dt);
    return out.includes('هـ') ? out : `${out} هـ`;
  } catch {
    return '';
  }
}

apiRouter.post('/reports/export-excel', (req: AuthedRequest, res) => {
  const rows = (req.body?.rows as Array<Record<string, unknown>>) || [];
  const mode = String(req.body?.mode || 'events');
  const title = String(req.body?.title || 'تقرير_السجل_الموحد').replace(/[<>:"/\\|?*]/g, '_');

  const sheetData =
    mode === 'expiring'
      ? rows.map((r, i) => ({
          'م': i + 1,
          'الاسم العربي': r.full_name_ar || '',
          'الاسم الإنجليزي': r.full_name_en || '',
          'رقم الجواز': r.passport_number || '',
          'الجنسية': r.nationality || '',
          'تاريخ الانتهاء (ميلادي)': r.passport_expiry || '',
          'تاريخ الانتهاء (هجري)': formatHijriServer(String(r.passport_expiry || '')),
          'الأيام المتبقية': r.days_left ?? '',
          'الحالة': r.expiry_state === 'expired' ? 'منتهية' : 'تنتهي خلال 30 يوماً',
        }))
      : rows.map((r, i) => ({
          'م': i + 1,
          'الاسم العربي': r.full_name_ar || '',
          'الاسم الإنجليزي': r.full_name_en || '',
          'رقم الجواز': r.passport_number || '',
          'الجنسية': r.nationality || '',
          'تاريخ الميلاد': r.date_of_birth || '',
          'الجهة': r.entity_name || '',
          'نوع الحدث': r.event_type || '',
          'تاريخ الحدث (ميلادي)': r.event_date || '',
          'تاريخ الحدث (هجري)': formatHijriServer(String(r.event_date || '')),
          'المرجع / المحضر': r.reference_number || '',
          'الرحلة / الكشف': r.trip_name || '',
          'الحالة': r.status || '',
          'الوصف': r.description || '',
        }));

  const ws = XLSX.utils.json_to_sheet(sheetData);
  const wb = XLSX.utils.book_new();
  wb.Workbook = {Views: [{RTL: true}]};
  XLSX.utils.book_append_sheet(wb, ws, mode === 'expiring' ? 'الوثائق المنتهية' : 'التقرير');
  const buf = XLSX.write(wb, {type: 'buffer', bookType: 'xlsx'}) as Buffer;

  writeAuditLog(req.user!.id, req.user!.username, 'export_excel', 'reports', title, `تصدير تقرير إكسل (${rows.length} صف)`, {mode}, getDeviceNameFromReq(req));
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(title)}.xlsx`);
  res.send(buf);
});

// ---------- Users Management (Admin Only) ----------

apiRouter.get('/users', requireRole('admin'), (_req, res) => {
  const db = getDb();
  const users = db
    .prepare('SELECT id, username, full_name, role, is_active, created_at, updated_at, device_name FROM users ORDER BY created_at ASC')
    .all();
  res.json({users});
});

apiRouter.post('/users', requireRole('admin'), (req: AuthedRequest, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const fullName = String(req.body?.full_name || '').trim();
  const password = String(req.body?.password || '');
  const role = String(req.body?.role || 'data_entry') as UserRole;
  if (!username || !fullName || password.length < 6) {
    res.status(400).json({error: 'اسم المستخدم والاسم الكامل وكلمة المرور (6 أحرف على الأقل) مطلوبة'});
    return;
  }
  if (!['admin', 'data_entry', 'viewer'].includes(role)) {
    res.status(400).json({error: 'صلاحية غير صالحة'});
    return;
  }
  const db = getDb();
  const exists = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(username);
  if (exists) {
    res.status(409).json({error: 'اسم المستخدم مسجل مسبقاً'});
    return;
  }
  const id = newId();
  const ts = nowIso();
  db.prepare(`
    INSERT INTO users (id, username, full_name, password_hash, role, is_active, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 1)
  `).run(id, username, fullName, hashPassword(password), role, ts, ts, getDeviceNameFromReq(req));
  writeAuditLog(req.user!.id, req.user!.username, 'create', 'users', id, `إنشاء مستخدم جديد: ${username} (${role})`, {}, getDeviceNameFromReq(req));
  res.status(201).json({user: db.prepare('SELECT id, username, full_name, role, is_active, created_at FROM users WHERE id = ?').get(id)});
});

apiRouter.put('/users/:id', requireRole('admin'), (req: AuthedRequest, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT id, username, full_name, role, is_active FROM users WHERE id = ?').get(req.params.id) as AuthUser | undefined;
  if (!existing) {
    res.status(404).json({error: 'المستخدم غير موجود'});
    return;
  }
  const fullName = req.body?.full_name !== undefined ? String(req.body.full_name).trim() : existing.full_name;
  const role = (req.body?.role !== undefined ? String(req.body.role) : existing.role) as UserRole;
  const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : existing.is_active;
  const newPassword = req.body?.password ? String(req.body.password) : '';

  if (newPassword && newPassword.length < 6) {
    res.status(400).json({error: 'كلمة المرور يجب أن تكون 6 أحرف على الأقل'});
    return;
  }

  // Prevent locking the system out by disabling or demoting the last active admin
  if (existing.role === 'admin' && existing.is_active === 1 && (role !== 'admin' || isActive === 0)) {
    const otherAdmins = (
      db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?").get(req.params.id) as {c: number}
    ).c;
    if (otherAdmins === 0) {
      res.status(400).json({error: 'لا يمكن تعطيل أو خفض صلاحية آخر مدير فعّال في النظام'});
      return;
    }
  }

  if (newPassword) {
    db.prepare('UPDATE users SET full_name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
      fullName,
      role,
      isActive,
      hashPassword(newPassword),
      nowIso(),
      req.params.id
    );
  } else {
    db.prepare('UPDATE users SET full_name = ?, role = ?, is_active = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(
      fullName,
      role,
      isActive,
      nowIso(),
      req.params.id
    );
  }
  writeAuditLog(req.user!.id, req.user!.username, 'update', 'users', String(req.params.id), `تحديث صلاحيات المستخدم: ${existing.username}`, {role, isActive, password_changed: Boolean(newPassword)}, getDeviceNameFromReq(req));
  res.json({user: db.prepare('SELECT id, username, full_name, role, is_active FROM users WHERE id = ?').get(req.params.id)});
});

// ---------- Audit Log ----------

apiRouter.get('/audit-logs', requireRole('admin'), (req, res) => {
  const limit = Math.min(500, Number(req.query.limit || 200));
  const db = getDb();
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?').all(limit);
  res.json({logs});
});

// ---------- Backups & Safe Restore ----------

apiRouter.get('/backups', requireRole('admin'), (_req, res) => {
  const db = getDb();
  const backups = db.prepare('SELECT * FROM backups ORDER BY created_at DESC').all();
  res.json({
    backups,
    backups_dir: BACKUPS_DIR,
    raw_vault_dir: RAW_VAULT_DIR,
    backup_include_raw_files: Boolean(getSystemSetting<boolean>('backup_include_raw_files', false)),
  });
});

apiRouter.post('/backups/create', requireRole('admin'), async (req: AuthedRequest, res) => {
  try {
    const includeRawFiles = Boolean(req.body?.include_raw_files);
    const b = await createFullBackup('manual', req.user!.username, {includeRawFiles});
    res.status(201).json({backup: b});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'فشل إنشاء النسخة الاحتياطية'});
  }
});

apiRouter.get('/backups/:filename/download', requireRole('admin'), (req, res) => {
  const file = resolveBackupFile(String(req.params.filename));
  if (!file || !fs.existsSync(file)) {
    res.status(404).json({error: 'ملف النسخة الاحتياطية غير موجود'});
    return;
  }
  res.download(file, path.basename(file));
});

apiRouter.post('/backups/:filename/restore', requireRole('admin'), async (req: AuthedRequest, res) => {
  const file = resolveBackupFile(String(req.params.filename));
  if (!file || !fs.existsSync(file)) {
    res.status(404).json({error: 'ملف النسخة الاحتياطية غير موجود'});
    return;
  }
  try {
    const result = await restoreFromBackupZip(file, req.user!.username);
    res.json({ok: true, safety_backup: result.safetyBackupFilename});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'فشلت عملية الاستعادة'});
  }
});

apiRouter.post('/backups/:filename/verify', requireRole('admin'), async (req, res) => {
  try {
    const report = await verifyBackupZip(String(req.params.filename));
    res.json({report});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'فشل فحص سلامة النسخة'});
  }
});

apiRouter.post('/backups/upload-restore', requireRole('admin'), uploadArchiveDisk.single('backup'), async (req: AuthedRequest, res) => {
  if (!req.file) {
    res.status(400).json({error: 'يرجى اختيار ملف النسخة الاحتياطية (.zip)'});
    return;
  }
  try {
    const result = await restoreFromBackupZip(req.file.path, req.user!.username);
    res.json({ok: true, safety_backup: result.safetyBackupFilename});
  } catch (err) {
    res.status(500).json({error: err instanceof Error ? err.message : 'فشلت الاستعادة من الملف المرفوع'});
  } finally {
    safeUnlink(req.file.path);
  }
});

// ---------- LAN Sync & Conflict Resolution ----------

apiRouter.get('/sync/export', requireRole('admin', 'data_entry'), (req, res) => {
  const since = typeof req.query.since === 'string' ? req.query.since : undefined;
  const bundle = exportSyncBundle(since);
  const stamp = new Date().toISOString().slice(0, 10);
  const payload = JSON.stringify(bundle, null, 2);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', String(Buffer.byteLength(payload, 'utf8')));
  res.setHeader('Content-Disposition', `attachment; filename="registry_${stamp}.sync.json"`);
  res.send(payload);
});

apiRouter.get('/sync/export-full', requireRole('admin', 'data_entry'), async (req, res) => {
  const since = typeof req.query.since === 'string' ? req.query.since : undefined;
  let zipPath = '';
  try {
    const exported = await exportFullSyncZip(since);
    zipPath = exported.zipPath;
    const stat = fs.statSync(zipPath);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    const stream = fs.createReadStream(zipPath);
    stream.on('close', () => safeUnlink(zipPath));
    stream.on('error', () => safeUnlink(zipPath));
    stream.pipe(res);
  } catch (err) {
    safeUnlink(zipPath);
    res.status(500).json({error: err instanceof Error ? err.message : 'فشل إنشاء حزمة المزامنة الكاملة'});
  }
});

apiRouter.post('/sync/import', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const bundle = req.body as Partial<SyncBundle>;
  if (!bundle || bundle.format !== 'unified-registry-sync-v1') {
    res.status(400).json({error: 'صيغة ملف المزامنة غير صالحة'});
    return;
  }
  const result = importSyncBundle(bundle, req.user!.username);
  res.json({result});
});

apiRouter.post('/sync/import-full', requireRole('admin', 'data_entry'), uploadArchiveDisk.single('sync_zip'), (req: AuthedRequest, res) => {
  if (!req.file) {
    res.status(400).json({error: 'يرجى اختيار ملف المزامنة الكامل (.sync.zip)'});
    return;
  }
  try {
    const result = importFullSyncZip(req.file.path, req.user!.username);
    res.json({result});
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'ملف المزامنة الكامل غير صالح'});
  } finally {
    safeUnlink(req.file.path);
  }
});

apiRouter.get('/sync/conflicts', (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM sync_conflicts ORDER BY status ASC, created_at DESC').all() as Array<Record<string, unknown>>;
  res.json({
    conflicts: rows.map((r) => ({
      ...r,
      server_record: parseJsonSafe(String(r.server_record_json || '{}'), {}),
      incoming_record: parseJsonSafe(String(r.incoming_record_json || '{}'), {}),
    })),
  });
});

apiRouter.post('/sync/conflicts/:id/resolve', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const conflict = db.prepare('SELECT * FROM sync_conflicts WHERE id = ?').get(req.params.id) as Record<string, unknown> | undefined;
  if (!conflict) {
    res.status(404).json({error: 'التعارض غير موجود'});
    return;
  }
  const choice = String(req.body?.choice || ''); // 'keep_server' | 'accept_incoming' | 'custom_merge'
  const mergedData = req.body?.merged_record as Record<string, unknown> | undefined;
  const note = String(req.body?.note || '').trim();
  const table = String(conflict.table_name);
  const recordId = String(conflict.record_id);

  if (!['persons', 'events', 'entities', 'attachments'].includes(table)) {
    res.status(400).json({error: 'جدول غير صالح'});
    return;
  }

  let winning: Record<string, unknown>;
  if (choice === 'keep_server') {
    winning = parseJsonSafe<Record<string, unknown>>(String(conflict.server_record_json), {});
  } else if (choice === 'accept_incoming') {
    winning = parseJsonSafe<Record<string, unknown>>(String(conflict.incoming_record_json), {});
  } else if (choice === 'custom_merge' && mergedData) {
    winning = mergedData;
  } else {
    res.status(400).json({error: 'يرجى اختيار إجراء حل التعارض'});
    return;
  }

  const ts = nowIso();
  const dev = getDeviceNameFromReq(req);
  const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(recordId) as Record<string, unknown> | undefined;
  const nextVer = (Number(existing?.version || 1)) + 1;

  if (table === 'persons') {
    db.prepare(`
      UPDATE persons
      SET full_name_ar = ?, normalized_name_ar = ?, full_name_en = ?, normalized_name_en = ?,
          passport_number = ?, normalized_passport = ?, nationality = ?, date_of_birth = ?,
          gender = ?, passport_expiry = ?, notes = ?, updated_at = ?, device_name = ?, version = ?
      WHERE id = ?
    `).run(
      String(winning.full_name_ar || ''),
      normalizeArabic(String(winning.full_name_ar || '')),
      String(winning.full_name_en || ''),
      normalizeEnglish(String(winning.full_name_en || '')),
      String(winning.passport_number || ''),
      normalizePassport(String(winning.passport_number || '')),
      String(winning.nationality || ''),
      String(winning.date_of_birth || ''),
      String(winning.gender || ''),
      String(winning.passport_expiry || ''),
      String(winning.notes || ''),
      ts,
      dev,
      nextVer,
      recordId
    );
  } else if (table === 'events') {
    db.prepare(`
      UPDATE events
      SET event_type = ?, event_date = ?, reference_number = ?, normalized_reference = ?,
          trip_name = ?, status = ?, description = ?, updated_at = ?, device_name = ?, version = ?
      WHERE id = ?
    `).run(
      String(winning.event_type || ''),
      String(winning.event_date || ''),
      String(winning.reference_number || ''),
      normalizeReference(String(winning.reference_number || '')),
      String(winning.trip_name || ''),
      String(winning.status || ''),
      String(winning.description || ''),
      ts,
      dev,
      nextVer,
      recordId
    );
  } else if (table === 'entities') {
    db.prepare(`
      UPDATE entities SET name = ?, normalized_name = ?, entity_type = ?, contact_info = ?, notes = ?, updated_at = ?, device_name = ?, version = ?
      WHERE id = ?
    `).run(
      String(winning.name || ''),
      normalizeArabic(String(winning.name || '')),
      String(winning.entity_type || ''),
      String(winning.contact_info || ''),
      String(winning.notes || ''),
      ts,
      dev,
      nextVer,
      recordId
    );
  }

  db.prepare("UPDATE sync_conflicts SET status = 'resolved', resolution_note = ?, resolved_by = ?, updated_at = ? WHERE id = ?").run(
    note || choice,
    req.user!.username,
    ts,
    req.params.id
  );

  writeAuditLog(req.user!.id, req.user!.username, 'resolve_conflict', table, recordId, `حل تعارض تعديل باختيار: ${choice}`, {conflict_id: req.params.id, note}, dev);
  res.json({ok: true});
});

// Download Arabic User Guide Markdown
apiRouter.get('/guide/download', (_req, res) => {
  const guidePath = path.resolve(process.cwd(), 'docs/USER_GUIDE_AR.md');
  if (!fs.existsSync(guidePath)) {
    res.status(404).json({error: 'ملف الدليل غير متاح'});
    return;
  }
  res.download(guidePath, 'دليل_نظام_السجل_الموحد.md');
});

// ---------- Watch / Hot Folder Automation ----------

apiRouter.get('/watch-folder/status', (_req, res) => {
  res.json(getWatchFolderStatus());
});

apiRouter.put('/watch-folder/config', requireRole('admin'), (req: AuthedRequest, res) => {
  try {
    const updated = updateWatchFolderConfig({
      enabled: req.body?.enabled,
      folder_path: req.body?.folder_path,
      poll_interval_sec: req.body?.poll_interval_sec,
      auto_process: req.body?.auto_process,
      default_sender_name: req.body?.default_sender_name,
      default_entity_id: req.body?.default_entity_id,
      default_entity_name: req.body?.default_entity_name,
      is_legacy_import: req.body?.is_legacy_import,
    });
    writeAuditLog(
      req.user!.id,
      req.user!.username,
      'update',
      'system_settings',
      'watch_folder_config',
      `تحديث إعدادات مجلد المراقبة: ${updated.folder_path} (${updated.enabled ? 'مفعّل' : 'متوقف'})`,
      {enabled: updated.enabled, poll_interval_sec: updated.poll_interval_sec, auto_process: updated.auto_process},
      getDeviceNameFromReq(req)
    );
    res.json(getWatchFolderStatus());
  } catch (err) {
    res.status(400).json({error: err instanceof Error ? err.message : 'تعذر حفظ إعدادات مجلد المراقبة'});
  }
});

apiRouter.post('/watch-folder/scan', requireRole('admin', 'data_entry'), (_req, res) => {
  // Start background sequential scan immediately so HTTP returns without waiting on OCR
  const before = getWatchFolderStatus();
  if (!before.runtime.scanning && !before.runtime.paused) {
    void scanWatchFolderNow();
  }
  res.json({
    ok: true,
    already_scanning: before.runtime.scanning,
    paused: before.runtime.paused,
    status: getWatchFolderStatus(),
  });
});

apiRouter.post('/watch-folder/pause', requireRole('admin', 'data_entry'), (_req, res) => {
  pauseWatchFolder();
  res.json(getWatchFolderStatus());
});

apiRouter.post('/watch-folder/resume', requireRole('admin', 'data_entry'), (_req, res) => {
  resumeWatchFolder();
  res.json(getWatchFolderStatus());
});

apiRouter.post('/watch-folder/retry-failed', requireRole('admin', 'data_entry'), (_req, res) => {
  const cleared = retryFailedWatchItems();
  void scanWatchFolderNow();
  res.json({ok: true, cleared, status: getWatchFolderStatus()});
});

// ---------- Operational Sections (Auto-routed views over central events) ----------

const SECTION_DEFINITIONS: Array<{
  id: string;
  category: string;
  keywords: string[];
}> = [
  {id: 'sec_marriage', category: 'طلبات الزواج', keywords: ['زواج', 'زوج', 'marriage', 'spouse', 'wedding']},
  {id: 'sec_naturalization', category: 'اكتساب الجنسية', keywords: ['اكتساب الجنسيه', 'طلب جنسيه', 'تجنس', 'منح الجنسيه', 'naturalization', 'citizenship']},
  {id: 'sec_yemeni_visas', category: 'تأشيرات اليمنيين', keywords: ['تاشيرات اليمنيين', 'تاشيره يمني', 'يمنيين', 'يمني', 'yemeni visa', 'yemen visa']},
  {id: 'sec_visas', category: 'التأشيرات', keywords: ['تاشيره', 'تأشيرة', 'فيزا', 'سمه دخول', 'visa']},
  {id: 'sec_residencies', category: 'الإقامات', keywords: ['اقامه', 'إقامة', 'مقيم', 'كفيل', 'residency', 'residence', 'iqama']},
  {id: 'sec_passports', category: 'الجوازات والوثائق', keywords: ['جواز', 'وثيقه سفر', 'مستند سفر', 'بطاقه عسكريه', 'passport', 'mrz']},
  {id: 'sec_permits_memos', category: 'التصاريح والمذكرات والخطابات', keywords: ['تصريح', 'مذكره', 'خطاب', 'صادر', 'افاده', 'موافقه امنيه', 'permit', 'memo', 'letter']},
  {id: 'sec_violations', category: 'المخالفات والترحيل والبلاغات', keywords: ['مخالفه', 'ترحيل', 'ابعاد', 'بلاغ', 'منع', 'تعميم', 'ضبط', 'محضر', 'تزوير', 'تحري', 'محتجز', 'deport', 'violation']},
  {id: 'sec_transport', category: 'مكاتب النقل', keywords: ['مكتب نقل', 'مكاتب النقل', 'شركه نقل', 'نقل بري', 'باص', 'حافله', 'سفريات', 'مباينه', 'transport', 'bus']},
  {id: 'sec_ports', category: 'حركة المنافذ والرحلات', keywords: ['رحله', 'مطار', 'منفذ', 'وصول', 'مغادره', 'ركاب', 'مسافر', 'flight', 'airport', 'port']},
];

function matchEventToSectionId(ev: {event_type: string; description: string; trip_name: string; nationality: string}): string | null {
  const exactType = (ev.event_type || '').trim();
  const haystackNorm = normalizeArabic(`${ev.event_type || ''} ${ev.description || ''} ${ev.trip_name || ''}`);
  const haystackLow = `${ev.event_type || ''} ${ev.description || ''} ${ev.trip_name || ''}`.toLowerCase();
  const natNorm = normalizeArabic(ev.nationality || '');
  const natLow = (ev.nationality || '').toLowerCase();

  // Check exact naturalization / marriage before broader keywords
  if (exactType === 'اكتساب الجنسية' || haystackNorm.includes('اكتساب الجنسيه') || haystackLow.includes('naturalization') || haystackLow.includes('citizenship')) {
    return 'sec_naturalization';
  }

  // Check Yemeni visas specifically before generic visas (including exact 'التأشيرات' category)
  const isVisa =
    exactType === 'التأشيرات' ||
    exactType === 'تأشيرات اليمنيين' ||
    haystackNorm.includes('تاشير') ||
    haystackNorm.includes('فيزا') ||
    haystackNorm.includes('موشر') ||
    haystackLow.includes('visa');
  const isYemeni =
    exactType === 'تأشيرات اليمنيين' ||
    natNorm.includes('يمن') ||
    natLow.includes('yem') ||
    haystackNorm.includes('يمن') ||
    haystackLow.includes('yemen');
  if (isVisa && isYemeni) return 'sec_yemeni_visas';

  const exactMatch = SECTION_DEFINITIONS.find((s) => s.category === exactType);
  if (exactMatch) return exactMatch.id;

  for (const sec of SECTION_DEFINITIONS) {
    if (sec.id === 'sec_yemeni_visas') continue;
    for (const kw of sec.keywords) {
      if (haystackNorm.includes(normalizeArabic(kw)) || haystackLow.includes(kw.toLowerCase())) {
        return sec.id;
      }
    }
  }
  return null;
}

apiRouter.get('/sections/counts', (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT e.event_type, e.description, e.trip_name, COALESCE(p.nationality, '') as nationality
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
    `)
    .all() as Array<{event_type: string; description: string; trip_name: string; nationality: string}>;

  const counts: Record<string, number> = {};
  for (const s of SECTION_DEFINITIONS) counts[s.id] = 0;
  for (const r of rows) {
    const matched = matchEventToSectionId(r);
    if (matched) counts[matched] = (counts[matched] || 0) + 1;
  }
  const memosCount = (db.prepare('SELECT COUNT(*) as c FROM memos WHERE deleted_at IS NULL').get() as {c: number}).c;
  counts.sec_permits_memos = (counts.sec_permits_memos || 0) + memosCount;
  res.json({counts});
});

apiRouter.get('/sections/:key', (req, res) => {
  const secKey = String(req.params.key || '').trim();
  const def = SECTION_DEFINITIONS.find((s) => s.id === secKey);
  if (!def) {
    res.status(404).json({error: 'القسم غير موجود'});
    return;
  }
  const db = getDb();
  const qNorm = normalizeArabic(String(req.query.q || ''));
  const qLow = String(req.query.q || '').trim().toLowerCase();
  const statusFilter = String(req.query.status || '').trim();

  const allRows = db
    .prepare(`
      SELECT e.*,
        p.full_name_ar as person_name_ar,
        p.full_name_en as person_name_en,
        p.passport_number as passport_number,
        COALESCE(p.nationality, '') as nationality,
        en.name as entity_name
      FROM events e
      LEFT JOIN persons p ON p.id = e.person_id
      LEFT JOIN entities en ON en.id = e.entity_id
      WHERE e.deleted_at IS NULL AND (p.deleted_at IS NULL OR p.id IS NULL)
      ORDER BY e.event_date DESC, e.created_at DESC
    `)
    .all() as Array<Record<string, unknown>>;

  const filtered = allRows.filter((row) => {
    const secId = matchEventToSectionId({
      event_type: String(row.event_type || ''),
      description: String(row.description || ''),
      trip_name: String(row.trip_name || ''),
      nationality: String(row.nationality || ''),
    });
    if (secId !== def.id) return false;
    if (statusFilter && String(row.status || '') !== statusFilter) return false;
    if (qNorm || qLow) {
      const hay = `${row.person_name_ar || ''} ${row.person_name_en || ''} ${row.passport_number || ''} ${row.nationality || ''} ${row.entity_name || ''} ${row.reference_number || ''} ${row.description || ''} ${row.trip_name || ''}`;
      if (!normalizeArabic(hay).includes(qNorm) && !hay.toLowerCase().includes(qLow)) return false;
    }
    return true;
  });

  // Also include linked memos for permits/memos section (and matching memos for naturalization)
  let memos: Array<Record<string, unknown>> = [];
  if (def.id === 'sec_permits_memos' || def.id === 'sec_naturalization') {
    const allMemos = db
      .prepare('SELECT * FROM memos WHERE deleted_at IS NULL ORDER BY memo_date DESC, updated_at DESC')
      .all() as Array<Record<string, unknown>>;
    memos = allMemos
      .filter((m) => {
        if (def.id === 'sec_naturalization') {
          const hay = normalizeArabic(`${m.title || ''} ${m.memo_type || ''} ${m.summary || ''}`);
          if (!hay.includes('جنسيه') && !hay.includes('تجنس')) return false;
        }
        if (statusFilter && String(m.status || '') !== statusFilter) return false;
        if (qNorm || qLow) {
          const hay = `${m.title || ''} ${m.memo_type || ''} ${m.reference_number || ''} ${m.entity_name || ''} ${m.summary || ''}`;
          if (!normalizeArabic(hay).includes(qNorm) && !hay.toLowerCase().includes(qLow)) return false;
        }
        return true;
      })
      .map((m) => hydrateMemoRow(db, m));
  }

  res.json({
    section: def,
    items: filtered.map((r) => ({
      ...r,
      raw_source_ids: parseJsonSafe<string[]>(String(r.raw_source_ids_json || '[]'), []),
    })),
    memos,
  });
});

// ---------- Batch 3: Unified Excel Template & Manual Column Mapping ----------

apiRouter.get('/import/template.xlsx', (_req, res) => {
  const sampleRow = [
    {
      'الاسم بالعربي': 'أحمد محمد علي',
      'الاسم بالإنجليزي': 'AHMED MOHAMED ALI',
      'الجنسية': 'مصري',
      'الجنس': 'ذكر',
      'تاريخ الميلاد': '1990-05-15',
      'محل الميلاد': 'القاهرة',
      'المهنة': 'مهندس',
      'رقم الهاتف': '770000000',
      'رقم الجواز': 'X1234567',
      'جهة إصدار الجواز': 'القاهرة',
      'تاريخ إصدار الجواز': '2022-01-01',
      'تاريخ انتهاء الجواز': '2028-01-01',
      'نوع الحدث': 'التأشيرات',
      'تاريخ الحدث': '2026-12-30',
      'مكان الحدث': 'مطار العاصمة',
      'المرجع': '100',
      'الجهة': 'منظمة الإغاثة الدولية',
      'الإجراء المتخذ': 'إدخال معاملة',
      'النتيجة': 'منجز',
      'ملاحظات': 'سطر توضيحي وهمي — احذفه قبل رفع ملفك الفعلي',
    },
  ];
  const guideRows = [
    {'العمود': 'الاسم بالعربي', 'الحالة': 'إلزامي (أو الإنجليزي)', 'الوصف': 'الاسم الكامل كما في الوثيقة'},
    {'العمود': 'الاسم بالإنجليزي', 'الحالة': 'اختياري', 'الوصف': 'الاسم بالحروف الإنجليزية إن وجد'},
    {'العمود': 'رقم الجواز', 'الحالة': 'مستحسن جداً', 'الوصف': 'لمطابقة الشخص وعدم تكراره'},
    {'العمود': 'تاريخ الميلاد / الانتهاء / الحدث', 'الحالة': 'اختياري', 'الوصف': 'يقبل الصيغ: 2026-12-30 أو 30/12/2026'},
    {'العمود': 'نوع الحدث', 'الحالة': 'مستحسن', 'الوصف': 'طلبات الزواج، التأشيرات، تأشيرات اليمنيين، الإقامات، الجوازات والوثائق، المخالفات والترحيل والبلاغات، مكاتب النقل، حركة المنافذ والرحلات'},
    {'العمود': 'النتيجة', 'الحالة': 'اختياري', 'الوصف': 'منجز / قيد المتابعة / محتجزة / مرفوض'},
  ];
  const wb = XLSX.utils.book_new();
  wb.Workbook = {Views: [{RTL: true}]};
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sampleRow), 'البيانات');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(guideRows), 'تعليمات الأعمدة');
  const buf = XLSX.write(wb, {type: 'buffer', bookType: 'xlsx'}) as Buffer;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Length', String(buf.length));
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('قالب_الاستيراد_الموحد.xlsx')}`);
  res.send(buf);
});

apiRouter.get('/raw-items/:id/columns', (req, res) => {
  const db = getDb();
  const item = db.prepare('SELECT id, relative_path, file_extension FROM raw_items WHERE id = ?').get(req.params.id) as
    | {id: string; relative_path: string; file_extension: string}
    | undefined;
  if (!item) {
    res.status(404).json({error: 'الملف غير موجود'});
    return;
  }
  const ext = (item.file_extension || '').toLowerCase();
  if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
    res.status(400).json({error: 'مطابقة الأعمدة متاحة لملفات Excel وCSV فقط'});
    return;
  }
  const absPath = resolveVaultFile(item.relative_path);
  if (!absPath || !fs.existsSync(absPath)) {
    res.status(404).json({error: 'ملف الأصل غير متاح على القرص'});
    return;
  }
  const wb = ext === '.csv'
    ? XLSX.read(fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, ''), {type: 'string', cellDates: true})
    : XLSX.read(fs.readFileSync(absPath), {type: 'buffer', cellDates: true});
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) {
    res.json({columns: [], sample_rows: []});
    return;
  }
  const ws = wb.Sheets[firstSheet];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {defval: ''});
  const colSet = new Set<string>();
  for (const r of rows.slice(0, 20)) {
    for (const k of Object.keys(r)) {
      if (k && !k.startsWith('__EMPTY')) colSet.add(k);
    }
  }
  const columns = Array.from(colSet);
  const sampleRows = rows.slice(0, 3).map((r) => {
    const clean: Record<string, string> = {};
    for (const c of columns) {
      const v = r[c];
      clean[c] = v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').trim();
    }
    return clean;
  });
  res.json({columns, sample_rows: sampleRows, sheet_name: firstSheet, total_rows: rows.length});
});

apiRouter.post('/raw-items/:id/reprocess-with-mapping', requireRole('admin', 'data_entry'), (req: AuthedRequest, res) => {
  const db = getDb();
  const item = db.prepare('SELECT id, relative_path, file_extension, sender_entity_name, original_filename FROM raw_items WHERE id = ?').get(req.params.id) as
    | {id: string; relative_path: string; file_extension: string; sender_entity_name: string; original_filename: string}
    | undefined;
  if (!item) {
    res.status(404).json({error: 'الملف غير موجود'});
    return;
  }
  const mapping = (req.body?.mapping || {}) as Record<string, string>;
  const absPath = resolveVaultFile(item.relative_path);
  if (!absPath || !fs.existsSync(absPath)) {
    res.status(404).json({error: 'ملف الأصل غير متاح'});
    return;
  }
  const ext = (item.file_extension || '').toLowerCase();
  const wb = ext === '.csv'
    ? XLSX.read(fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, ''), {type: 'string', cellDates: true})
    : XLSX.read(fs.readFileSync(absPath), {type: 'buffer', cellDates: true});
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) {
    res.status(400).json({error: 'الملف لا يحتوي على صفحات بيانات'});
    return;
  }
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[firstSheet], {defval: ''});
  const pick = (r: Record<string, unknown>, field: string): string => {
    const srcCol = mapping[field];
    if (!srcCol) return '';
    const v = r[srcCol];
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v ?? '').trim();
  };

  const candidates = rawRows
    .map((r) => ({
      full_name_ar: pick(r, 'full_name_ar'),
      full_name_en: pick(r, 'full_name_en'),
      passport_number: pick(r, 'passport_number'),
      nationality: pick(r, 'nationality'),
      date_of_birth: pick(r, 'date_of_birth'),
      gender: pick(r, 'gender'),
      passport_expiry: pick(r, 'passport_expiry'),
      entity_name: pick(r, 'entity_name') || item.sender_entity_name,
      event_type: pick(r, 'event_type'),
      event_date: pick(r, 'event_date'),
      reference_number: pick(r, 'reference_number'),
      trip_name: pick(r, 'trip_name'),
      status: pick(r, 'status') || 'قيد المتابعة',
      description: pick(r, 'description'),
    }))
    .filter((c) => c.full_name_ar || c.full_name_en || c.passport_number || c.reference_number);

  const sourceKind = ext === '.csv' ? 'csv' : 'excel';
  const summaryText = candidates.map((c) => `${c.full_name_ar} ${c.event_type} ${c.description}`).join('\n');
  const draft = buildReviewDraft(
    candidates,
    sourceKind,
    item.sender_entity_name,
    null,
    null,
    'none',
    false,
    item.id,
    `${item.original_filename}\n${summaryText}`
  );
  db.prepare(`
    UPDATE raw_items
    SET review_draft_json = ?, status = 'needs_review', processing_notes = ?, updated_at = ?, version = version + 1
    WHERE id = ?
  `).run(JSON.stringify(draft), `تمت إعادة المطابقة اليدوية للأعمدة (${candidates.length} صف)`, nowIso(), item.id);

  writeAuditLog(req.user!.id, req.user!.username, 'column_remap', 'raw_items', item.id, `إعادة مطابقة أعمدة ملف: ${item.original_filename}`, {rows: candidates.length}, getDeviceNameFromReq(req));
  res.json({draft});
});

// Unified JSON error handler for Multer & unexpected API errors
apiRouter.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[api] unhandled error:', err);
  if (err instanceof multer.MulterError) {
    const msg =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'حجم الملف يتجاوز الحد المسموح به (100 ميجابايت للملف الواحد).'
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
        ? 'تم تجاوز عدد الملفات المسموح رفعه دفعة واحدة (الحد الأقصى 100 ملف).'
        : `خطأ أثناء استقبال الملف: ${err.message}`;
    res.status(400).json({error: msg});
    return;
  }
  const message = err instanceof Error ? err.message : 'حدث خطأ غير متوقع في الخادم';
  res.status(500).json({error: message});
});
