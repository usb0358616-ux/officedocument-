import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {ZipArchive} from 'archiver';
import AdmZip from 'adm-zip';
import {backup as sqliteBackup} from 'node:sqlite';
import {
  getDb,
  reloadDb,
  DATA_DIR,
  DB_PATH,
  RAW_VAULT_DIR,
  BACKUPS_DIR,
  DEVICE_NAME,
  newId,
  nowIso,
  writeAuditLog,
  getSystemSetting,
} from './db.ts';

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

export async function createFullBackup(
  backupType: 'manual' | 'scheduled' | 'pre_restore',
  createdBy: string,
  options?: {includeRawFiles?: boolean}
): Promise<{
  id: string;
  filename: string;
  fileSize: number;
  sha256Hash: string;
  personsCount: number;
  eventsCount: number;
  rawFilesCount: number;
  includeRawFiles: boolean;
}> {
  const db = getDb();
  const includeRawFiles =
    options?.includeRawFiles !== undefined
      ? Boolean(options.includeRawFiles)
      : backupType === 'scheduled'
        ? Boolean(getSystemSetting<boolean>('backup_include_raw_files', false))
        : false;

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const modeTag = includeRawFiles ? 'full_' : 'db_';
  const prefix = backupType === 'pre_restore' ? 'pre_restore_' : backupType === 'scheduled' ? 'auto_' : 'manual_';
  const filename = `registry_backup_${modeTag}${prefix}${stamp}.zip`;
  const zipPath = path.join(BACKUPS_DIR, filename);
  const tempDbCopy = path.join(BACKUPS_DIR, `.snapshot_${stamp}.db`);

  // Safe consistent SQLite snapshot
  await sqliteBackup(db, tempDbCopy);

  const personsCount = (db.prepare('SELECT COUNT(*) as c FROM persons').get() as {c: number}).c;
  const eventsCount = (db.prepare('SELECT COUNT(*) as c FROM events').get() as {c: number}).c;
  const rawFilesCount = (db.prepare('SELECT COUNT(*) as c FROM raw_items').get() as {c: number}).c;

  // Lightweight index of raw vault files (keeps backups small without copying actual files)
  const rawIndex = db
    .prepare('SELECT id, original_filename, relative_path, sha256_hash, file_size, received_at FROM raw_items ORDER BY received_at DESC')
    .all();

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = new ZipArchive({zlib: {level: 6}});
    output.on('close', () => resolve());
    output.on('error', (err: Error) => reject(err));
    archive.on('error', (err: Error) => reject(err));
    archive.pipe(output);

    archive.file(tempDbCopy, {name: 'registry.db'});
    archive.append(JSON.stringify(rawIndex, null, 2), {name: 'raw_vault_index.json'});
    if (includeRawFiles && fs.existsSync(RAW_VAULT_DIR)) {
      archive.directory(RAW_VAULT_DIR, 'raw_vault');
    }
    archive.append(
      JSON.stringify(
        {
          system: 'نظام السجل الموحد',
          backup_type: backupType,
          backup_mode: includeRawFiles ? 'full_with_raw_files' : 'db_only',
          raw_vault_dir: RAW_VAULT_DIR,
          created_at: nowIso(),
          created_by: createdBy,
          device_name: DEVICE_NAME,
          persons_count: personsCount,
          events_count: eventsCount,
          raw_files_count: rawFilesCount,
        },
        null,
        2
      ),
      {name: 'manifest.json'}
    );
    void archive.finalize();
  });

  try {
    fs.unlinkSync(tempDbCopy);
  } catch {
    // ignore cleanup error
  }

  const stat = fs.statSync(zipPath);
  const sha256Hash = await computeFileSha256(zipPath);
  const id = newId();
  const ts = nowIso();
  db.prepare(`
    INSERT INTO backups (id, filename, file_size, sha256_hash, backup_type, persons_count, events_count, raw_files_count, created_by, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(id, filename, stat.size, sha256Hash, backupType, personsCount, eventsCount, rawFilesCount, createdBy, ts, ts, DEVICE_NAME);

  writeAuditLog(
    null,
    createdBy,
    'backup',
    'backups',
    id,
    `إنشاء نسخة احتياطية ${includeRawFiles ? '(كاملة مع الملفات)' : '(قاعدة البيانات والفهرس فقط)'}: ${filename}`,
    {
      file_size: stat.size,
      sha256: sha256Hash,
      persons: personsCount,
      events: eventsCount,
      raw_files: rawFilesCount,
      include_raw_files: includeRawFiles,
    }
  );

  return {id, filename, fileSize: stat.size, sha256Hash, personsCount, eventsCount, rawFilesCount, includeRawFiles};
}

export async function verifyBackupZip(filename: string): Promise<{
  ok: boolean;
  filename: string;
  file_size: number;
  sha256_actual: string;
  sha256_expected: string;
  checksum_match: boolean | null;
  has_database: boolean;
  has_manifest: boolean;
  raw_entries_count: number;
  total_entries: number;
  message: string;
}> {
  const file = resolveBackupFile(filename);
  if (!file || !fs.existsSync(file)) {
    throw new Error('ملف النسخة الاحتياطية غير موجود');
  }
  const stat = fs.statSync(file);
  const actualHash = await computeFileSha256(file);
  const db = getDb();
  const rec = db.prepare('SELECT id, sha256_hash FROM backups WHERE filename = ? LIMIT 1').get(path.basename(file)) as
    | {id: string; sha256_hash?: string}
    | undefined;
  const expectedHash = rec?.sha256_hash || '';

  let checksumMatch: boolean | null = null;
  if (expectedHash) {
    checksumMatch = actualHash === expectedHash;
  } else if (rec?.id) {
    db.prepare('UPDATE backups SET sha256_hash = ? WHERE id = ?').run(actualHash, rec.id);
  }

  const zip = new AdmZip(file);
  const entries = zip.getEntries();
  const hasDb = entries.some((e) => e.entryName === 'registry.db');
  const hasManifest = entries.some((e) => e.entryName === 'manifest.json');
  const rawEntriesCount = entries.filter((e) => !e.isDirectory && e.entryName.startsWith('raw_vault/')).length;
  const modeDesc =
    rawEntriesCount > 0 ? `${rawEntriesCount} ملف خام مرفق` : 'قاعدة البيانات وفهرس الملفات فقط — الملفات محفوظة في مسارها الأصلي';

  const ok = hasDb && checksumMatch !== false;
  const message = !hasDb
    ? 'ملف النسخة غير صالح: يفتقد قاعدة البيانات registry.db'
    : checksumMatch === false
    ? 'تحذير حرج: بصمة SHA-256 لا تطابق النسخة المسجلة — قد يكون الملف تالفاً أو معدلاً'
    : checksumMatch === true
    ? `النسخة سليمة 100% ومطابقة لبصمة SHA-256 (${modeDesc})`
    : `الأرشيف سليم ويحتوي قاعدة البيانات (${modeDesc}) — تم تسجيل بصمة SHA-256 الآن`;

  return {
    ok,
    filename: path.basename(file),
    file_size: stat.size,
    sha256_actual: actualHash,
    sha256_expected: expectedHash || actualHash,
    checksum_match: checksumMatch,
    has_database: hasDb,
    has_manifest: hasManifest,
    raw_entries_count: rawEntriesCount,
    total_entries: entries.length,
    message,
  };
}

export function resolveBackupFile(filename: string): string | null {
  if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..') || !filename.endsWith('.zip')) {
    return null;
  }
  const resolved = path.resolve(BACKUPS_DIR, filename);
  const baseWithSep = BACKUPS_DIR.endsWith(path.sep) ? BACKUPS_DIR : BACKUPS_DIR + path.sep;
  if (!resolved.startsWith(baseWithSep)) return null;
  return resolved;
}

export async function restoreFromBackupZip(zipPath: string, actorUsername: string): Promise<{safetyBackupFilename: string}> {
  if (!fs.existsSync(zipPath)) {
    throw new Error('ملف النسخة الاحتياطية غير موجود');
  }

  // Archive current state first so no raw file is ever permanently lost
  const safety = await createFullBackup('pre_restore', actorUsername);

  const zip = new AdmZip(zipPath);
  const entries = zip.getEntries();
  const hasDb = entries.some((e) => e.entryName === 'registry.db');
  if (!hasDb) {
    throw new Error('الأرشيف لا يحتوي على ملف قاعدة البيانات registry.db');
  }

  const stageDir = path.join(DATA_DIR, `.restore_stage_${Date.now()}`);
  fs.mkdirSync(stageDir, {recursive: true});

  try {
    // Extract safely with strict Zip-Slip boundary checks
    const stageBase = stageDir.endsWith(path.sep) ? stageDir : stageDir + path.sep;
    for (const entry of entries) {
      if (entry.isDirectory) continue;
      const cleanName = entry.entryName.replace(/^\/+/, '');
      if (cleanName !== 'registry.db' && !cleanName.startsWith('raw_vault/') && cleanName !== 'manifest.json') {
        continue;
      }
      const target = path.resolve(stageDir, cleanName);
      if (!target.startsWith(stageBase)) {
        throw new Error('تم اكتشاف مسار غير آمن داخل ملف النسخة الاحتياطية');
      }
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, entry.getData());
    }

    const stagedDb = path.join(stageDir, 'registry.db');
    if (!fs.existsSync(stagedDb)) throw new Error('فشل استخراج قاعدة البيانات من الأرشيف');

    // Close active DB before replacing
    const currentDb = getDb();
    try {
      currentDb.close();
    } catch {
      // ignore
    }

    // Remove WAL/SHM stale files if present
    for (const suffix of ['-wal', '-shm']) {
      const f = DB_PATH + suffix;
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // ignore
        }
      }
    }

    fs.copyFileSync(stagedDb, DB_PATH);

    // Merge raw_vault files (preserving any raw file already on disk that isn't overwritten)
    const stagedVault = path.join(stageDir, 'raw_vault');
    if (fs.existsSync(stagedVault)) {
      copyRecursiveSafe(stagedVault, RAW_VAULT_DIR);
    }

    reloadDb();
    writeAuditLog(null, actorUsername, 'restore', 'backups', safety.id, `تمت استعادة النسخة الاحتياطية مع حفظ نسخة أمان مسبقة: ${safety.filename}`);
    return {safetyBackupFilename: safety.filename};
  } finally {
    fs.rmSync(stageDir, {recursive: true, force: true});
  }
}

function copyRecursiveSafe(src: string, dest: string): void {
  fs.mkdirSync(dest, {recursive: true});
  for (const item of fs.readdirSync(src, {withFileTypes: true})) {
    const s = path.join(src, item.name);
    const d = path.join(dest, item.name);
    if (item.isDirectory()) {
      copyRecursiveSafe(s, d);
    } else if (!fs.existsSync(d)) {
      fs.copyFileSync(s, d);
    }
  }
}

let schedulerTimer: NodeJS.Timeout | null = null;

export function startBackupScheduler(): void {
  if (schedulerTimer) clearInterval(schedulerTimer);
  const hoursRaw = Number(process.env.BACKUP_INTERVAL_HOURS ?? 24);
  if (!Number.isFinite(hoursRaw) || hoursRaw <= 0) return;

  const intervalMs = Math.max(1, hoursRaw) * 60 * 60 * 1000;
  schedulerTimer = setInterval(() => {
    void createFullBackup('scheduled', 'الجدولة التلقائية').catch(() => {
      // silent background failure logged if db available
    });
  }, intervalMs);
}
