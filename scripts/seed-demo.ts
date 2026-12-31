import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as XLSX from 'xlsx';
import {getDb, newId, nowIso, DEVICE_NAME, writeAuditLog} from '../server/db.ts';
import {
  normalizeArabic,
  normalizeEnglish,
  normalizePassport,
  normalizeReference,
} from '../server/textEngine.ts';
import {saveToRawVault, processRawItem, applyClientOcrResult} from '../server/processor.ts';
import {createFullBackup} from '../server/backup.ts';

function createSamplePassportPng(): Buffer {
  // Pure Node PNG generator producing a clean, high-contrast passport-style visual card
  const w = 900;
  const h = 600;
  const raw = Buffer.alloc((w * 4 + 1) * h);

  const bg: [number, number, number, number] = [245, 242, 234, 255];
  const navy: [number, number, number, number] = [22, 36, 62, 255];
  const border: [number, number, number, number] = [190, 180, 162, 255];
  const mrzBg: [number, number, number, number] = [255, 255, 255, 255];
  const photoBg: [number, number, number, number] = [214, 209, 198, 255];
  const lineCol: [number, number, number, number] = [74, 85, 104, 255];
  const accent: [number, number, number, number] = [22, 101, 52, 255];

  for (let y = 0; y < h; y++) {
    const rowStart = y * (w * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < w; x++) {
      let col = bg;
      // Outer border
      if (x < 16 || x >= w - 16 || y < 16 || y >= h - 16) col = border;
      // Top header band
      if (x >= 16 && x < w - 16 && y >= 16 && y < 104) col = navy;
      // Photo silhouette box
      if (x >= 56 && x < 268 && y >= 140 && y < 400) {
        col = photoBg;
        const cx = 162, cy = 225;
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < 42 * 42) col = lineCol;
        const dx = (x - cx) / 72, dy = (y - 355) / 68;
        if (dx * dx + dy * dy < 1 && y >= 290 && y < 395) col = lineCol;
      }
      // Text placeholder bars representing passport fields
      if (x >= 310 && x < 640 && y >= 160 && y < 180) col = navy;
      if (x >= 310 && x < 540 && y >= 205 && y < 220) col = lineCol;
      if (x >= 310 && x < 720 && y >= 250 && y < 268) col = navy;
      if (x >= 310 && x < 480 && y >= 295 && y < 310) col = lineCol;
      if (x >= 540 && x < 710 && y >= 295 && y < 310) col = lineCol;
      if (x >= 310 && x < 600 && y >= 340 && y < 358) col = navy;
      // Verification seal circle
      const sdx = x - 790, sdy = y - 200;
      if (sdx * sdx + sdy * sdy < 36 * 36 && sdx * sdx + sdy * sdy > 26 * 26) col = accent;

      // Bottom MRZ white strip
      if (x >= 28 && x < w - 28 && y >= 435 && y < 568) {
        col = mrzBg;
        if (y === 435 || y === 567 || x === 28 || x === w - 29) col = border;
        // Two stylized monospace MRZ bar lines
        if (y >= 468 && y <= 490 && x >= 56 && x < w - 56 && (x % 14) < 9) col = navy;
        if (y >= 512 && y <= 534 && x >= 56 && x < w - 56 && ((x + 5) % 14) < 9) col = navy;
      }

      const p = rowStart + 1 + x * 4;
      raw[p] = col[0];
      raw[p + 1] = col[1];
      raw[p + 2] = col[2];
      raw[p + 3] = col[3];
    }
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type: string, data: Buffer): Buffer {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function seedDemoData() {
  const db = getDb();
  const existingPersons = (db.prepare('SELECT COUNT(*) as c FROM persons').get() as {c: number}).c;
  if (existingPersons > 0) {
    console.log(`توجد بيانات مسجلة مسبقاً (${existingPersons} شخص). تم تخطي إضافة البيانات التجريبية لمنع التكرار.`);
    return;
  }

  const ts = nowIso();
  const seedActor = 'بيانات تجريبية';

  // 1. Entities
  const entitiesData = [
    {id: newId(), name: 'إدارة الجوازات والهجرة', type: 'جهة رسمية', aliases: ['جوازات المطار', 'قسم الجوازات', 'الجوازات'], contact: 'تحويلة 102'},
    {id: newId(), name: 'مكتب الشؤون القنصلية', type: 'جهة رسمية', aliases: ['القنصلية', 'شؤون القنصلية'], contact: 'تحويلة 205'},
    {id: newId(), name: 'مركز العمليات الميدانية', type: 'فريق ميداني', aliases: ['الميدان', 'العمليات'], contact: 'تحويلة 311'},
    {id: newId(), name: 'أرشيف الرحلات الداخلية', type: 'إدارة أرشيف', aliases: ['الرحلات', 'كشوفات الرحلات'], contact: 'تحويلة 408'},
  ];

  const entStmt = db.prepare(`
    INSERT INTO entities (id, name, normalized_name, aliases_json, entity_type, contact_info, notes, raw_source_ids_json, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, ?, 'جهة تجريبية مضافة لاختبار النظام', '[]', ?, ?, ?, 1)
  `);
  for (const en of entitiesData) {
    entStmt.run(en.id, en.name, normalizeArabic(en.name), JSON.stringify(en.aliases), en.type, en.contact, ts, ts, DEVICE_NAME);
  }

  // 2. Real Raw Legacy CSV File (linked to seeded persons/events)
  const legacyCsv = '\uFEFF' + [
    'الاسم العربي,الاسم الانجليزي,رقم الجواز,الجنسية,تاريخ الميلاد,الجهة,نوع الحدث,تاريخ الحدث,رقم المحضر',
    'أحمد محمد سالم,Ahmed Mohamed Salem,A1045128,مصري,1990-05-14,إدارة الجوازات والهجرة,تدقيق جواز,2025-11-12,REF-2025-401',
    'محمد علي حسن,Muhammad Ali Hassan,B2039411,سعودي,1985-11-02,مكتب الشؤون القنصلية,مراجعة معاملة,2025-12-03,MEMO-2026-104',
    'فاطمة عبدالله العلي,Fatima Abdullah Al-Ali,E4410982,أردنية,1994-03-22,أرشيف الرحلات الداخلية,تسجيل رحلة,2026-01-19,CASE-2026-088',
  ].join('\n');
  const legacySaved = saveToRawVault(
    Buffer.from(legacyCsv, 'utf8'),
    'كشف_بيانات_قديمة_2025.csv',
    'text/csv',
    'أمين الأرشيف',
    entitiesData[3].id,
    entitiesData[3].name,
    true
  );
  await processRawItem(legacySaved.rawItemId);
  db.prepare("UPDATE raw_items SET status = 'processed', processing_notes = 'تم استيراد وربط البيانات القديمة بنجاح (تجريبي)', updated_at = ? WHERE id = ?").run(ts, legacySaved.rawItemId);

  // 3. Persons (7 diverse records)
  const personsData = [
    {id: newId(), ar: 'أحمد محمد سالم', arOrig: 'أحمد  محمد سالم', en: 'Ahmed Mohamed Salem', pass: 'A1045128', nat: 'مصري', dob: '1990-05-14', gender: 'ذكر', exp: '2030-05-13', dev: 'OFFICE-WIN-HOST', rawIds: [legacySaved.rawItemId], notes: 'ملف تجريبي لاختبار البحث بالهمزات وتنويعات الاسم الإنجليزي'},
    {id: newId(), ar: 'محمد علي حسن', arOrig: 'محمد على حسن', en: 'Muhammad Ali Hassan', pass: 'B2039411', nat: 'سعودي', dob: '1985-11-02', gender: 'ذكر', exp: '2029-11-01', dev: 'OFFICE-WIN-HOST', rawIds: [legacySaved.rawItemId], notes: 'جرب البحث بـ Mohamed أو Mohammed لإظهار التنبيه دون دمج'},
    {id: newId(), ar: 'فاطمة عبدالله العلي', arOrig: 'فاطمه عبدالله العلي', en: 'Fatima Abdullah Al-Ali', pass: 'E4410982', nat: 'أردنية', dob: '1994-03-22', gender: 'أنثى', exp: '2031-03-21', dev: 'ANDROID-FIELD-1', rawIds: [legacySaved.rawItemId], notes: 'تجربة التاء المربوطة والألف المقصورة في البحث'},
    {id: newId(), ar: 'خالد عمر المنصور', arOrig: 'خالد عمر المنصور', en: 'Khaled Omar Al-Mansour', pass: 'C7781024', nat: 'إماراتي', dob: '1988-08-19', gender: 'ذكر', exp: '2028-08-18', dev: 'OFFICE-WIN-HOST', rawIds: [], notes: 'سجل مُدخل يدوياً بالمكتب'},
    {id: newId(), ar: 'يوسف إبراهيم كريم', arOrig: 'يوسف ابراهيم كريم', en: 'Youssef Ibrahim Karim', pass: 'D5512090', nat: 'سوداني', dob: '1991-01-30', gender: 'ذكر', exp: '2027-01-29', dev: 'ANDROID-FIELD-1', rawIds: [], notes: 'جرب البحث برقم الجواز D5512O90 (بحرف O) لإظهار تنبيه التشابه'},
    {id: newId(), ar: 'مريم سعيد ناصر', arOrig: 'مريم سعيد ناصر', en: 'Maryam Saeed Nasser', pass: 'F6630115', nat: 'عمانية', dob: '1996-07-12', gender: 'أنثى', exp: '2032-07-11', dev: 'WEB-CLIENT-2', rawIds: [], notes: 'مرتبطة بكشف رحلة SV-214'},
    {id: newId(), ar: 'طارق مصطفى جمال', arOrig: 'طارق مصطفي جمال', en: 'Tariq Mostafa Gamal', pass: 'G8820419', nat: 'مغربي', dob: '1983-09-08', gender: 'ذكر', exp: '2026-09-07', dev: 'OFFICE-WIN-HOST', rawIds: [], notes: 'جواز قريب الانتهاء'},
  ];

  const pStmt = db.prepare(`
    INSERT INTO persons (
      id, full_name_ar, full_name_ar_original, normalized_name_ar, full_name_en, normalized_name_en,
      passport_number, passport_number_original, normalized_passport, nationality, date_of_birth,
      gender, passport_expiry, notes, raw_source_ids_json, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const p of personsData) {
    pStmt.run(
      p.id, p.ar, p.arOrig, normalizeArabic(p.ar), p.en, normalizeEnglish(p.en),
      p.pass, p.pass, normalizePassport(p.pass), p.nat, p.dob, p.gender, p.exp, p.notes,
      JSON.stringify(p.rawIds), ts, ts, p.dev
    );
  }

  // 4. Events (12 chronological records across entities & trips)
  const eventsData = [
    {pIdx: 0, eIdx: 0, type: 'تدقيق جواز', date: '2025-11-12', ref: 'REF-2025-401', trip: '', status: 'مكتمل', desc: 'مطابقة بيانات الجواز مع الكشف القديم'},
    {pIdx: 0, eIdx: 3, type: 'وصول رحلة', date: '2026-02-18', ref: 'CASE-2026-088', trip: 'SV-214', status: 'مكتمل', desc: 'وصول ضمن رحلة SV-214 وتثبيت المرجع'},
    {pIdx: 1, eIdx: 1, type: 'مراجعة معاملة', date: '2025-12-03', ref: 'MEMO-2026-104', trip: '', status: 'قيد المتابعة', desc: 'مذكرة متابعة قنصلية'},
    {pIdx: 1, eIdx: 2, type: 'توثيق ميداني', date: '2026-03-04', ref: 'MEMO-2026-104', trip: 'MS-902', status: 'مكتمل', desc: 'تم التحقق ميدانياً وإرفاق الصورة'},
    {pIdx: 2, eIdx: 3, type: 'تسجيل رحلة', date: '2026-01-19', ref: 'CASE-2026-088', trip: 'SV-214', status: 'مكتمل', desc: 'مسافرة مسجلة في كشف الرحلة'},
    {pIdx: 2, eIdx: 0, type: 'تجديد بيان', date: '2026-03-11', ref: 'REF-2026-501', trip: '', status: 'مكتمل', desc: 'تحديث بيانات المرفق'},
    {pIdx: 3, eIdx: 2, type: 'معاينة ميدانية', date: '2026-02-02', ref: 'REF-2026-501', trip: '', status: 'معلق', desc: 'بانتظار مذكرة الاستكمال'},
    {pIdx: 4, eIdx: 0, type: 'دخول منفذ', date: '2026-01-25', ref: 'CASE-2026-088', trip: 'MS-902', status: 'مكتمل', desc: 'عبور موثق برقم الجواز'},
    {pIdx: 4, eIdx: 2, type: 'متابعة ملف', date: '2026-03-15', ref: 'MEMO-2026-104', trip: '', status: 'قيد المتابعة', desc: 'طلب مراجعة إضافية'},
    {pIdx: 5, eIdx: 3, type: 'تسجيل رحلة', date: '2026-02-18', ref: 'CASE-2026-088', trip: 'SV-214', status: 'مكتمل', desc: 'ضمن نفس كشف رحلة SV-214'},
    {pIdx: 6, eIdx: 1, type: 'مذكرة تنبيه', date: '2026-03-09', ref: 'REF-2026-501', trip: '', status: 'قيد المتابعة', desc: 'قرب انتهاء صلاحية الجواز'},
    {pIdx: 3, eIdx: 0, type: 'أرشفة محضر', date: '2026-03-20', ref: 'REF-2026-501', trip: '', status: 'مغلق', desc: 'تمت أرشفة المحضر النهائي'},
  ];

  const evStmt = db.prepare(`
    INSERT INTO events (
      id, person_id, entity_id, event_type, event_date, reference_number, normalized_reference,
      trip_name, status, description, raw_source_ids_json, created_at, updated_at, device_name, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const createdEventIds: string[] = [];
  for (const ev of eventsData) {
    const eid = newId();
    createdEventIds.push(eid);
    const isFromLegacy = ev.date.startsWith('2025-') || ev.date === '2026-01-19';
    evStmt.run(
      eid, personsData[ev.pIdx].id, entitiesData[ev.eIdx].id, ev.type, ev.date, ev.ref,
      normalizeReference(ev.ref), ev.trip, ev.status, ev.desc,
      JSON.stringify(isFromLegacy ? [legacySaved.rawItemId] : []), ts, ts, DEVICE_NAME
    );
  }

  // Link attachment for legacy file
  db.prepare(`
    INSERT INTO attachments (id, title, person_id, event_id, raw_item_id, file_type, notes, created_at, updated_at, device_name, version)
    VALUES (?, ?, ?, ?, ?, '.csv', 'مربوط بالبيانات القديمة المستوردة', ?, ?, ?, 1)
  `).run(newId(), 'أصل كشف البيانات القديمة 2025', personsData[0].id, createdEventIds[0], legacySaved.rawItemId, ts, ts, DEVICE_NAME);

  // 5. Real Excel file ready for Color-Coded Review Screen (green/yellow/orange/red)
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.json_to_sheet([
    {
      'الاسم العربي': 'أحمد محمد سالم',
      'الاسم الانجليزي': 'Ahmed Mohamed Salem',
      'رقم الجواز': 'A1045128',
      'الجنسية': 'مصري',
      'تاريخ الميلاد': '1990-05-14',
      'الجهة': 'إدارة الجوازات والهجرة',
      'نوع الحدث': 'وصول جديد',
      'تاريخ الحدث': '2026-03-22',
      'رقم المحضر': 'CASE-2026-088',
      'الرحلة': 'SV-214',
    },
    {
      'الاسم العربي': 'وليد  سليمان  الدوسري',
      'الاسم الانجليزي': 'Walid Sulaiman',
      'رقم الجواز': 'H9012345',
      'الجنسية': 'سعودي',
      'تاريخ الميلاد': '1993-04-12',
      'الجهة': 'اداره الجوازات والهجره',
      'نوع الحدث': 'تسجيل وصول',
      'تاريخ الحدث': '22/03/2026',
      'رقم المحضر': 'MEMO-2026-104',
      'الرحلة': 'SV-214',
    },
    {
      'الاسم العربي': 'يوسف إبراهيم كريم',
      'الاسم الانجليزي': 'Youssef Ibrahim Karim',
      'رقم الجواز': 'D5512O90',
      'الجنسية': 'سوداني',
      'تاريخ الميلاد': '1991-01-30',
      'الجهة': 'مركز العمليات الميدانية',
      'نوع الحدث': 'تدقيق جواز',
      'تاريخ الحدث': '2026-03-23',
      'رقم المحضر': 'REF-2026-501',
      'الرحلة': 'SV-214',
    },
    {
      'الاسم العربي': 'سجل تجريبي بتاريخ خاطئ',
      'الاسم الانجليزي': 'Invalid Date Test',
      'رقم الجواز': 'Z112233',
      'الجنسية': 'مصري',
      'تاريخ الميلاد': '1995-01-01',
      'الجهة': 'مكتب الشؤون القنصلية',
      'نوع الحدث': 'اختبار خطأ',
      'تاريخ الحدث': '31/02/2026',
      'رقم المحضر': 'ERR-TEST',
      'الرحلة': 'SV-214',
    },
  ]);
  XLSX.utils.book_append_sheet(wb, sheet, 'كشف SV-214');
  const xlsxBuf = XLSX.write(wb, {type: 'buffer', bookType: 'xlsx'});

  const rawXlsx = saveToRawVault(
    xlsxBuf,
    'كشف_رحلة_SV214_تجريبي.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'مشرف الرحلات',
    entitiesData[3].id,
    entitiesData[3].name,
    false
  );
  await processRawItem(rawXlsx.rawItemId);

  // Duplicate upload copy to demonstrate SHA-256 duplicate alert!
  saveToRawVault(
    xlsxBuf,
    'نسخة_مكررة_كشف_رحلة_SV214.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'قسم المتابعة',
    entitiesData[0].id,
    entitiesData[0].name,
    false
  );

  // 6. Arabic Text Memo demonstrating cross-file reference linking
  const memoText = [
    'مذكرة متابعة رسمية',
    'الجهة: مكتب الشؤون القنصلية',
    'رقم المحضر: MEMO-2026-104',
    'التاريخ: 2026-03-21',
    'الاسم: كريم حسن العبدالله',
    'رقم الجواز: K4401928',
    'الجنسية: مصري',
    'الموضوع: متابعة ربط البيانات الواردة مع نفس رقم المحضر في الكشوفات السابقة.',
  ].join('\n');
  const rawMemo = saveToRawVault(
    Buffer.from(memoText, 'utf8'),
    'مذكرة_متابعة_MEMO-2026-104.txt',
    'text/plain',
    'مكتب الشؤون القنصلية',
    entitiesData[1].id,
    entitiesData[1].name,
    false
  );
  await processRawItem(rawMemo.rawItemId);

  // 7. Sample Passport Scan PNG with verified MRZ TD3 result in OCR Studio
  const passportPng = createSamplePassportPng();
  const rawImg = saveToRawVault(
    passportPng,
    'جواز_سفر_تجريبي_MRZ.png',
    'image/png',
    'فريق التصوير الميداني',
    entitiesData[2].id,
    entitiesData[2].name,
    false
  );
  const sampleMrzText = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
  applyClientOcrResult(
    rawImg.rawItemId,
    `PASSPORT / جواز سفر\nName: ANNA MARIA ERIKSSON\nPassport No: L898902C3\nNationality: UTO\n${sampleMrzText}`,
    [
      {text: 'PASSPORT', bbox: {x0: 310, y0: 158, x1: 470, y1: 184}, conf: 98},
      {text: 'ERIKSSON', bbox: {x0: 310, y0: 248, x1: 500, y1: 270}, conf: 96},
      {text: 'ANNA MARIA', bbox: {x0: 515, y0: 248, x1: 710, y1: 270}, conf: 95},
      {text: 'L898902C3', bbox: {x0: 310, y0: 338, x1: 520, y1: 360}, conf: 99},
      {text: 'MRZ-LINE-1', bbox: {x0: 56, y0: 466, x1: 840, y1: 492}, conf: 97},
      {text: 'MRZ-LINE-2', bbox: {x0: 56, y0: 510, x1: 840, y1: 536}, conf: 96},
    ],
    'browser_tesseract',
    sampleMrzText
  );

  // 8. One Pending Sync Conflict (to test Conflict Resolution Center immediately)
  const targetP = personsData[3];
  db.prepare(`
    INSERT INTO sync_conflicts (
      id, table_name, record_id, server_record_json, incoming_record_json,
      server_device, incoming_device, server_updated_at, incoming_updated_at,
      status, created_at, updated_at, device_name, version
    ) VALUES (?, 'persons', ?, ?, ?, 'OFFICE-WIN-HOST', 'ANDROID-FIELD-1', ?, ?, 'pending', ?, ?, ?, 1)
  `).run(
    newId(),
    targetP.id,
    JSON.stringify({
      id: targetP.id,
      full_name_ar: targetP.ar,
      full_name_en: targetP.en,
      passport_number: targetP.pass,
      nationality: targetP.nat,
      date_of_birth: targetP.dob,
      gender: targetP.gender,
      passport_expiry: targetP.exp,
      notes: 'تحديث المكتب: بانتظار إرفاق نسخة الجواز الجديدة',
    }),
    JSON.stringify({
      id: targetP.id,
      full_name_ar: 'خالد عمر راشد المنصور',
      full_name_en: targetP.en,
      passport_number: targetP.pass,
      nationality: targetP.nat,
      date_of_birth: targetP.dob,
      gender: targetP.gender,
      passport_expiry: '2030-08-18',
      notes: 'تحديث الميدان: تم تجديد الجواز وتوثيق الاسم الرباعي',
    }),
    ts,
    ts,
    ts,
    ts,
    DEVICE_NAME
  );

  // 9. Sample Audit Log entries
  writeAuditLog(null, seedActor, 'seed_demo', 'persons', 'batch', 'إضافة 7 ملفات أشخاص تجريبية لاختبار البحث والملف الشخصي');
  writeAuditLog(null, seedActor, 'seed_demo', 'events', 'batch', 'إضافة 12 حدثاً مرتبطاً بالجهات والمراجع والرحلات');
  writeAuditLog(null, seedActor, 'seed_demo', 'raw_items', rawXlsx.rawItemId, 'إضافة ملف إكسل تجريبي، CSV قديم، مذكرة نصية، صورة جواز MRZ، ونسخة مكررة SHA-256');

  // 10. Create 1 real ZIP Backup Archive containing DB + Raw Vault
  await createFullBackup('manual', seedActor);

  console.log('DEMO_SEED_OK: تمت إضافة البيانات والملفات التجريبية بنجاح!');
}

seedDemoData()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('فشل إضافة البيانات التجريبية:', err);
    process.exit(1);
  });
