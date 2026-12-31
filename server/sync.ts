import fs from 'node:fs';
import path from 'node:path';
import {ZipArchive} from 'archiver';
import AdmZip from 'adm-zip';
import type {SQLInputValue} from 'node:sqlite';
import {getDb, newId, nowIso, DATA_DIR, RAW_VAULT_DIR, DEVICE_NAME, writeAuditLog} from './db.ts';

export interface SyncBundle {
  format: 'unified-registry-sync-v1';
  exported_at: string;
  device_name: string;
  entities: Array<Record<string, unknown>>;
  persons: Array<Record<string, unknown>>;
  events: Array<Record<string, unknown>>;
  attachments: Array<Record<string, unknown>>;
  raw_items?: Array<Record<string, unknown>>;
}

export interface SyncResult {
  inserted: number;
  updated: number;
  skipped_same: number;
  conflicts_created: number;
  raw_files_copied: number;
  raw_files_skipped: number;
  details: string[];
}

type SyncTableName = 'entities' | 'persons' | 'events' | 'attachments' | 'raw_items';

const SYNC_TABLE_COLS: Record<SyncTableName, string[]> = {
  entities: ['id', 'name', 'normalized_name', 'aliases_json', 'entity_type', 'contact_info', 'notes', 'raw_source_ids_json', 'created_at', 'updated_at', 'device_name', 'version'],
  persons: ['id', 'full_name_ar', 'full_name_ar_original', 'normalized_name_ar', 'full_name_en', 'normalized_name_en', 'passport_number', 'passport_number_original', 'normalized_passport', 'nationality', 'date_of_birth', 'gender', 'passport_expiry', 'notes', 'raw_source_ids_json', 'created_at', 'updated_at', 'device_name', 'version'],
  events: ['id', 'person_id', 'entity_id', 'event_type', 'event_date', 'reference_number', 'normalized_reference', 'trip_name', 'status', 'description', 'raw_source_ids_json', 'created_at', 'updated_at', 'device_name', 'version'],
  attachments: ['id', 'title', 'person_id', 'event_id', 'raw_item_id', 'file_type', 'notes', 'created_at', 'updated_at', 'device_name', 'version'],
  raw_items: [
    'id', 'original_filename', 'stored_filename', 'relative_path', 'mime_type', 'file_extension', 'file_size',
    'sha256_hash', 'received_at', 'sender_name', 'sender_entity_id', 'sender_entity_name', 'status',
    'is_legacy_import', 'duplicate_of_id', 'extracted_text', 'extracted_json', 'review_draft_json',
    'ocr_words_json', 'mrz_json', 'processing_notes', 'working_image_path', 'created_at', 'updated_at',
    'device_name', 'version',
  ],
};

function toSqlValue(v: unknown): SQLInputValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return String(v);
}

export function exportSyncBundle(since?: string, includeRawItems = false): SyncBundle {
  const db = getDb();
  const filter = since && since.trim() ? 'WHERE updated_at >= ?' : '';
  const args = since && since.trim() ? [since.trim()] : [];

  const bundle: SyncBundle = {
    format: 'unified-registry-sync-v1',
    exported_at: nowIso(),
    device_name: DEVICE_NAME,
    entities: db.prepare(`SELECT * FROM entities ${filter}`).all(...args) as Array<Record<string, unknown>>,
    persons: db.prepare(`SELECT * FROM persons ${filter}`).all(...args) as Array<Record<string, unknown>>,
    events: db.prepare(`SELECT * FROM events ${filter}`).all(...args) as Array<Record<string, unknown>>,
    attachments: db.prepare(`SELECT * FROM attachments ${filter}`).all(...args) as Array<Record<string, unknown>>,
  };

  if (includeRawItems) {
    bundle.raw_items = db.prepare(`SELECT * FROM raw_items ${filter}`).all(...args) as Array<Record<string, unknown>>;
  }

  return bundle;
}

export async function exportFullSyncZip(since?: string): Promise<{zipPath: string; filename: string; rawCount: number}> {
  const bundle = exportSyncBundle(since, true);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `registry_full_sync_${stamp}.sync.zip`;
  const tempDir = path.join(DATA_DIR, '.tmp_exports');
  fs.mkdirSync(tempDir, {recursive: true});
  const zipPath = path.join(tempDir, filename);

  const rawItems = bundle.raw_items || [];
  let rawCount = 0;

  await new Promise<void>((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = new ZipArchive({zlib: {level: 6}});
    output.on('close', () => resolve());
    output.on('error', (err: Error) => reject(err));
    archive.on('error', (err: Error) => reject(err));
    archive.pipe(output);

    archive.append(JSON.stringify(bundle, null, 2), {name: 'sync.json'});

    const vaultBase = RAW_VAULT_DIR.endsWith(path.sep) ? RAW_VAULT_DIR : RAW_VAULT_DIR + path.sep;
    for (const r of rawItems) {
      const rel = String(r.relative_path || '').replace(/^\/+/, '');
      if (!rel || rel.includes('..')) continue;
      const abs = path.resolve(RAW_VAULT_DIR, rel);
      if (!abs.startsWith(vaultBase) || !fs.existsSync(abs)) continue;
      archive.file(abs, {name: `raw_vault/${rel.replace(/\\/g, '/')}`});
      rawCount++;
    }

    void archive.finalize();
  });

  return {zipPath, filename, rawCount};
}

function recordsSubstantivelyEqual(a: Record<string, unknown>, b: Record<string, unknown>, cols: string[]): boolean {
  const ignore = new Set(['updated_at', 'version', 'device_name']);
  for (const col of cols) {
    if (ignore.has(col)) continue;
    if (String(a[col] ?? '') !== String(b[col] ?? '')) return false;
  }
  return true;
}

export function importSyncBundle(bundle: Partial<SyncBundle>, actorUsername: string): SyncResult {
  const db = getDb();
  const result: SyncResult = {
    inserted: 0,
    updated: 0,
    skipped_same: 0,
    conflicts_created: 0,
    raw_files_copied: 0,
    raw_files_skipped: 0,
    details: [],
  };
  const incomingDevice = String(bundle.device_name || 'UNKNOWN-DEVICE').slice(0, 64);

  // Import raw_items metadata first so attachments FK resolves cleanly
  const tables: SyncTableName[] = ['raw_items', 'entities', 'persons', 'events', 'attachments'];
  for (const table of tables) {
    const rows = (bundle[table] || []) as Array<Record<string, unknown>>;
    const cols = SYNC_TABLE_COLS[table];
    if (!Array.isArray(rows) || rows.length === 0) continue;

    for (const incoming of rows) {
      const id = String(incoming.id || '').trim();
      if (!id) continue;

      const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) {
        const placeholders = cols.map(() => '?').join(', ');
        const values: SQLInputValue[] = cols.map((c) => {
          if (c === 'created_at' || c === 'updated_at') return String(incoming[c] || nowIso());
          if (c === 'device_name') return String(incoming[c] || incomingDevice);
          if (c === 'version') return Number(incoming[c] || 1);
          return toSqlValue(incoming[c]);
        });
        try {
          db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...values);
          result.inserted++;
        } catch (err) {
          result.details.push(`تعذر إدراج سجل ${table}/${id}: ${err instanceof Error ? err.message : 'خطأ'}`);
        }
        continue;
      }

      // Raw vault originals are immutable: never create conflict or overwrite existing raw_items metadata
      if (table === 'raw_items') {
        result.skipped_same++;
        continue;
      }

      if (recordsSubstantivelyEqual(existing, incoming, cols)) {
        result.skipped_same++;
        continue;
      }

      const existingVer = Number(existing.version || 1);
      const incomingVer = Number(incoming.version || 1);
      const sameDevice = String(existing.device_name || '') === String(incoming.device_name || incomingDevice);

      // If strictly newer sequential update from same lineage and no divergence, apply update
      if (sameDevice && incomingVer > existingVer) {
        const setCols = cols.filter((c) => c !== 'id');
        const setClause = setCols.map((c) => `${c} = ?`).join(', ');
        const vals: SQLInputValue[] = setCols.map((c) => toSqlValue(incoming[c] ?? existing[c]));
        db.prepare(`UPDATE ${table} SET ${setClause} WHERE id = ?`).run(...vals, id);
        result.updated++;
        continue;
      }

      // Divergent edit across two devices -> NEVER silently delete either version! Log conflict for user review.
      const existingConflict = db
        .prepare("SELECT id FROM sync_conflicts WHERE table_name = ? AND record_id = ? AND status = 'pending' LIMIT 1")
        .get(table, id) as {id: string} | undefined;

      if (!existingConflict) {
        const cid = newId();
        const ts = nowIso();
        db.prepare(`
          INSERT INTO sync_conflicts (
            id, table_name, record_id, server_record_json, incoming_record_json,
            server_device, incoming_device, server_updated_at, incoming_updated_at,
            status, created_at, updated_at, device_name, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, 1)
        `).run(
          cid,
          table,
          id,
          JSON.stringify(existing),
          JSON.stringify(incoming),
          String(existing.device_name || DEVICE_NAME),
          String(incoming.device_name || incomingDevice),
          String(existing.updated_at || ts),
          String(incoming.updated_at || ts),
          ts,
          ts,
          DEVICE_NAME
        );
        result.conflicts_created++;
        result.details.push(`تعارض تعديل في جدول ${table} للسجل ${id} بين ${existing.device_name} و${incoming.device_name || incomingDevice}`);
      }
    }
  }

  writeAuditLog(
    null,
    actorUsername,
    'sync_import',
    'sync',
    incomingDevice,
    `مزامنة من الجهاز ${incomingDevice}: ${result.inserted} جديد، ${result.updated} محدث، ${result.conflicts_created} تعارض`,
    {...result}
  );

  return result;
}

export function importFullSyncZip(zipPath: string, actorUsername: string): SyncResult {
  const zip = new AdmZip(zipPath);
  const syncEntry = zip.getEntry('sync.json');
  if (!syncEntry) {
    throw new Error('ملف المزامنة الكامل غير صالح: يفتقد sync.json');
  }

  const bundle = JSON.parse(syncEntry.getData().toString('utf8')) as Partial<SyncBundle>;
  if (!bundle || bundle.format !== 'unified-registry-sync-v1') {
    throw new Error('صيغة sync.json داخل الأرشيف غير صالحة');
  }

  const result = importSyncBundle(bundle, actorUsername);

  // Copy missing raw_vault files safely (never overwrite existing immutable raw files!)
  const vaultBase = RAW_VAULT_DIR.endsWith(path.sep) ? RAW_VAULT_DIR : RAW_VAULT_DIR + path.sep;
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory || !entry.entryName.startsWith('raw_vault/')) continue;
    const rel = entry.entryName.slice('raw_vault/'.length).replace(/^\/+/, '');
    if (!rel || rel.includes('..')) continue;
    const target = path.resolve(RAW_VAULT_DIR, rel);
    if (!target.startsWith(vaultBase)) {
      throw new Error('تم اكتشاف مسار غير آمن داخل ملف المزامنة');
    }
    if (fs.existsSync(target)) {
      result.raw_files_skipped++;
      continue;
    }
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, entry.getData(), {mode: 0o444});
    result.raw_files_copied++;
  }

  writeAuditLog(
    null,
    actorUsername,
    'sync_import_full',
    'sync',
    String(bundle.device_name || 'UNKNOWN'),
    `استيراد مزامنة كاملة (ZIP): ${result.inserted} جديد، ${result.conflicts_created} تعارض، ${result.raw_files_copied} ملف خام مضاف`,
    {...result}
  );

  return result;
}
