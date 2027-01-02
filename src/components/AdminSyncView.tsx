import React, {useEffect, useState} from 'react';
import {
  Shield,
  HardDrive,
  RefreshCw,
  AlertTriangle,
  Download,
  Upload,
  UserPlus,
  QrCode,
  BookOpen,
  CheckCircle2,
  ShieldCheck,
  Trash2,
  RotateCcw,
  Edit2,
  X,
  Package,
  Copy,
  FileJson,
  Check,
} from 'lucide-react';
import {
  apiRequest,
  apiUploadWithProgress,
  downloadFileWithProgress,
  getClientDeviceName,
  setClientDeviceName,
} from '../lib/api.ts';
import {
  completeTransfer,
  failTransfer,
  startTransfer,
  type TransferProgressEvent,
} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {
  formatDateTimeAr,
  formatFileSize,
  formatRoleLabel,
  type AuditLog,
  type AuthUser,
  type BackupEntry,
  type SyncConflict,
  type UserRole,
} from '../types.ts';

interface AdminSyncViewProps {
  user: AuthUser;
  onConflictsUpdated: () => void;
}

type AdminTab = 'conflicts' | 'sync' | 'backups' | 'diagnostics' | 'users' | 'audit' | 'dictionary' | 'trash';

const FIELD_LABELS: Record<string, string> = {
  full_name_ar: 'الاسم العربي',
  full_name_en: 'الاسم الإنجليزي',
  passport_number: 'رقم الجواز',
  nationality: 'الجنسية',
  date_of_birth: 'تاريخ الميلاد',
  gender: 'الجنس',
  passport_expiry: 'انتهاء الجواز',
  notes: 'ملاحظات',
  event_type: 'نوع الحدث',
  event_date: 'تاريخ الحدث',
  reference_number: 'رقم المرجع',
  trip_name: 'الرحلة / الكشف',
  status: 'الحالة',
  description: 'الوصف',
  name: 'اسم الجهة',
  entity_type: 'نوع الجهة',
  contact_info: 'التواصل',
  title: 'العنوان',
  file_type: 'النوع',
};

const IGNORED_DIFF_FIELDS = new Set([
  'id',
  'created_at',
  'updated_at',
  'device_name',
  'version',
  'normalized_name_ar',
  'normalized_name_en',
  'normalized_passport',
  'normalized_name',
  'normalized_reference',
  'full_name_ar_original',
  'passport_number_original',
  'raw_source_ids_json',
  'aliases_json',
]);

export function AdminSyncView({user, onConflictsUpdated}: AdminSyncViewProps) {
  const isAdmin = user.role === 'admin';
  const [tab, setTab] = useState<AdminTab>('conflicts');
  const [notice, setNotice] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  // Per-conflict field merge picks: conflictId -> field -> 'server' | 'incoming'
  const [mergeSelections, setMergeSelections] = useState<Record<string, Record<string, 'server' | 'incoming'>>>({});
  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [verifyResults, setVerifyResults] = useState<Record<string, {ok: boolean; message: string}>>({});
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [editingUser, setEditingUser] = useState<AuthUser | null>(null);
  const [editUserForm, setEditUserForm] = useState({full_name: '', role: 'data_entry' as UserRole, is_active: true, password: ''});

  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [trashPersons, setTrashPersons] = useState<Array<{id: string; full_name_ar: string; full_name_en: string; passport_number: string; nationality: string; deleted_at: string; deleted_by: string}>>([]);
  const [trashEvents, setTrashEvents] = useState<Array<{id: string; event_type: string; event_date: string; reference_number: string; status: string; full_name_ar: string; full_name_en: string; deleted_at: string; deleted_by: string}>>([]);
  const [netInfo, setNetInfo] = useState<{
    preferred_url: string;
    https_enabled?: boolean;
    lan_urls: string[];
    qr_data_url: string;
    device_name: string;
    data_dir: string;
    db_path: string;
    raw_vault_dir: string;
    backups_dir: string;
    tesseract_cli: {available: boolean; langs: string[]};
    local_tesseract_js?: {core_ready: boolean; langs: string[]};
    backup_interval_hours: number;
  } | null>(null);
  const [dictEntries, setDictEntries] = useState<Array<{id: string; arabic_canonical: string; english_canonical: string; arabic_variants_json: string; english_variants_json: string}>>([]);
  const [learnedRules, setLearnedRules] = useState<Array<{id: string; rule_type: string; original_value: string; corrected_value: string; decision: string; usage_count: number}>>([]);

  const [localDeviceName, setLocalDeviceName] = useState(getClientDeviceName());
  const [newUser, setNewUser] = useState({username: '', full_name: '', password: '', role: 'data_entry' as UserRole});
  const [newDict, setNewDict] = useState({arCan: '', arVars: '', enCan: '', enVars: ''});
  const [busy, setBusy] = useState(false);
  const [backupProgress, setBackupProgress] = useState<{label: string; ev: TransferProgressEvent} | null>(null);
  const [syncProgress, setSyncProgress] = useState<{label: string; ev: TransferProgressEvent} | null>(null);
  const [includeRawInBackup, setIncludeRawInBackup] = useState(false);
  const [autoCommitCleanFiles, setAutoCommitCleanFiles] = useState(true);
  const [scheduledIncludeRaw, setScheduledIncludeRaw] = useState(false);
  const [diagReport, setDiagReport] = useState('');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);

  const flash = (type: 'ok' | 'err', text: string) => {
    setNotice({type, text});
    setTimeout(() => setNotice(null), 6500);
  };

  const loadData = async () => {
    try {
      const [cRes, nRes, dRes] = await Promise.all([
        apiRequest<{conflicts: SyncConflict[]}>('/api/sync/conflicts'),
        apiRequest<typeof netInfo>('/api/system/network'),
        apiRequest<{entries: typeof dictEntries; rules: typeof learnedRules}>('/api/dictionary'),
      ]);
      setConflicts(cRes.conflicts);
      setNetInfo(nRes);
      setDictEntries(dRes.entries);
      setLearnedRules(dRes.rules);

      if (isAdmin) {
        const [bRes, uRes, aRes, tRes, sRes] = await Promise.all([
          apiRequest<{backups: BackupEntry[]}>('/api/backups'),
          apiRequest<{users: AuthUser[]}>('/api/users'),
          apiRequest<{logs: AuditLog[]}>('/api/audit-logs'),
          apiRequest<{persons: typeof trashPersons; events: typeof trashEvents}>('/api/trash'),
          apiRequest<{auto_commit_clean_files: boolean; backup_include_raw_files: boolean}>('/api/system/settings'),
        ]);
        setBackups(bRes.backups);
        setUsers(uRes.users);
        setAuditLogs(aRes.logs);
        setTrashPersons(tRes.persons || []);
        setTrashEvents(tRes.events || []);
        setAutoCommitCleanFiles(Boolean(sRes.auto_commit_clean_files));
        setScheduledIncludeRaw(Boolean(sRes.backup_include_raw_files));
      }
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر تحميل إعدادات النظام');
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const getDiffFields = (c: SyncConflict): Array<{key: string; label: string; serverVal: string; incomingVal: string}> => {
    const keys = new Set([...Object.keys(c.server_record || {}), ...Object.keys(c.incoming_record || {})]);
    const diffs: Array<{key: string; label: string; serverVal: string; incomingVal: string}> = [];
    for (const k of keys) {
      if (IGNORED_DIFF_FIELDS.has(k)) continue;
      const sv = String(c.server_record?.[k] ?? '');
      const iv = String(c.incoming_record?.[k] ?? '');
      if (sv !== iv) {
        diffs.push({key: k, label: FIELD_LABELS[k] || k, serverVal: sv, incomingVal: iv});
      }
    }
    return diffs;
  };

  const setFieldPick = (conflictId: string, fieldKey: string, side: 'server' | 'incoming') => {
    setMergeSelections((prev) => ({
      ...prev,
      [conflictId]: {...(prev[conflictId] || {}), [fieldKey]: side},
    }));
  };

  const handleResolveConflict = async (
    c: SyncConflict,
    choice: 'keep_server' | 'accept_incoming' | 'custom_merge'
  ) => {
    try {
      let mergedRecord: Record<string, unknown> | undefined;
      if (choice === 'custom_merge') {
        const picks = mergeSelections[c.id] || {};
        mergedRecord = {...c.server_record};
        for (const d of getDiffFields(c)) {
          if (picks[d.key] === 'incoming') {
            mergedRecord[d.key] = c.incoming_record[d.key];
          }
        }
      }
      await apiRequest(`/api/sync/conflicts/${c.id}/resolve`, {
        method: 'POST',
        body: JSON.stringify({choice, merged_record: mergedRecord}),
      });
      flash(
        'ok',
        choice === 'keep_server'
          ? 'تم اعتماد نسخة الخادم المركزي'
          : choice === 'accept_incoming'
          ? 'تم اعتماد النسخة الواردة'
          : 'تم دمج الحقول المختارة وحفظ السجل بنجاح'
      );
      await loadData();
      onConflictsUpdated();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشل حل التعارض');
    }
  };

  const handleSaveSystemSettings = async (nextAutoCommit: boolean, nextScheduledRaw: boolean) => {
    try {
      const updated = await apiRequest<{auto_commit_clean_files: boolean; backup_include_raw_files: boolean}>(
        '/api/system/settings',
        {
          method: 'PUT',
          body: JSON.stringify({
            auto_commit_clean_files: nextAutoCommit,
            backup_include_raw_files: nextScheduledRaw,
          }),
        }
      );
      setAutoCommitCleanFiles(Boolean(updated.auto_commit_clean_files));
      setScheduledIncludeRaw(Boolean(updated.backup_include_raw_files));
      flash('ok', 'تم حفظ إعدادات النظام بنجاح.');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر حفظ الإعدادات');
    }
  };

  const handleGenerateDiagnostics = async () => {
    setDiagLoading(true);
    setDiagCopied(false);
    try {
      const report = await apiRequest<Record<string, unknown>>('/api/system/diagnostics-report');
      setDiagReport(JSON.stringify(report, null, 2));
      flash('ok', 'تم توليد التقرير التقني المجهول بنجاح (بدون أي أسماء أو أرقام جوازات).');
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر توليد تقرير التشخيص');
    } finally {
      setDiagLoading(false);
    }
  };

  const handleCopyDiagnostics = async () => {
    if (!diagReport) return;
    try {
      await navigator.clipboard.writeText(diagReport);
      setDiagCopied(true);
      flash('ok', 'تم نسخ التقرير المجهول إلى الحافظة.');
      setTimeout(() => setDiagCopied(false), 3000);
    } catch {
      flash('err', 'تعذر النسخ التلقائي — يمكنك التحديد والنسخ من المربع مباشرة.');
    }
  };

  const handleDownloadDiagnostics = () => {
    if (!diagReport) return;
    const blob = new Blob([diagReport], {type: 'application/json;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagnostics-report-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCreateBackup = async () => {
    setBusy(true);
    const label = includeRawInBackup
      ? 'إنشاء نسخة احتياطية كاملة (قاعدة + ملفات خام)'
      : 'إنشاء نسخة احتياطية لقاعدة البيانات وفهرس الملفات';
    const trId = startTransfer({
      label,
      kind: 'backup',
      progress: null,
      detail: includeRawInBackup
        ? 'جارٍ ضغط قاعدة البيانات ومخزن الخام وحساب SHA-256...'
        : 'جارٍ حفظ قاعدة البيانات وفهرس المسارات وحساب SHA-256...',
    });
    setBackupProgress({
      label,
      ev: {
        id: trId,
        progress: null,
        loaded: 0,
        total: 0,
        status: 'processing',
        detail: includeRawInBackup ? 'جارٍ ضغط قاعدة البيانات ومخزن الخام...' : 'جارٍ حفظ قاعدة البيانات وفهرس المسارات...',
      },
    });
    try {
      await apiRequest('/api/backups/create', {
        method: 'POST',
        body: JSON.stringify({include_raw_files: includeRawInBackup}),
      });
      completeTransfer(trId, 'تم إنشاء النسخة الاحتياطية بنجاح');
      setBackupProgress({label, ev: {id: trId, progress: 100, loaded: 0, total: 0, status: 'done', detail: 'تم إنشاء النسخة الاحتياطية وحساب بصمة SHA-256'}});
      flash(
        'ok',
        includeRawInBackup
          ? 'تم إنشاء نسخة احتياطية كاملة تشمل قاعدة البيانات ومخزن البيانات الخام وبصمة SHA-256.'
          : 'تم إنشاء نسخة احتياطية خفيفة لقاعدة البيانات وفهرس الملفات فقط (الملفات الخام بقيت في مسارها الأصلي).'
      );
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل إنشاء النسخة';
      failTransfer(trId, msg);
      setBackupProgress({label, ev: {id: trId, progress: 0, loaded: 0, total: 0, status: 'error', detail: msg}});
      flash('err', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyBackup = async (filename: string) => {
    setBusy(true);
    const label = `فحص سلامة: ${filename}`;
    const trId = startTransfer({label, kind: 'backup', progress: null, detail: 'جارٍ فحص بصمة SHA-256 وبنية الأرشيف...'});
    try {
      const res = await apiRequest<{report: {ok: boolean; message: string}}>(`/api/backups/${encodeURIComponent(filename)}/verify`, {method: 'POST'});
      setVerifyResults((prev) => ({...prev, [filename]: {ok: res.report.ok, message: res.report.message}}));
      if (res.report.ok) {
        completeTransfer(trId, res.report.message);
        flash('ok', res.report.message);
      } else {
        failTransfer(trId, res.report.message);
        flash('err', res.report.message);
      }
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشل فحص النسخة';
      failTransfer(trId, msg);
      flash('err', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBackup = async (filename: string) => {
    const label = `تنزيل نسخة احتياطية: ${filename}`;
    try {
      await downloadFileWithProgress(`/api/backups/${encodeURIComponent(filename)}/download`, {
        label,
        filename,
        kind: 'backup',
        onProgress: (ev) => setBackupProgress({label, ev}),
      });
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر تنزيل النسخة الاحتياطية');
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    setBusy(true);
    const label = `استعادة نسخة: ${filename}`;
    const trId = startTransfer({label, kind: 'backup', progress: null, detail: 'جارٍ حفظ نسخة أمان مسبقة ثم الاستعادة...'});
    setBackupProgress({label, ev: {id: trId, progress: null, loaded: 0, total: 0, status: 'processing', detail: 'جارٍ حفظ نسخة أمان مسبقة ثم الاستعادة...'}});
    try {
      const res = await apiRequest<{safety_backup: string}>(`/api/backups/${encodeURIComponent(filename)}/restore`, {method: 'POST'});
      completeTransfer(trId, 'اكتملت الاستعادة بنجاح');
      setBackupProgress({label, ev: {id: trId, progress: 100, loaded: 0, total: 0, status: 'done', detail: `تمت الاستعادة مع حفظ نسخة أمان: ${res.safety_backup}`}});
      flash('ok', `تمت الاستعادة بنجاح. تم حفظ نسخة أمان مسبقة تلقائياً باسم: ${res.safety_backup}`);
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'فشلت الاستعادة';
      failTransfer(trId, msg);
      setBackupProgress({label, ev: {id: trId, progress: 0, loaded: 0, total: 0, status: 'error', detail: msg}});
      flash('err', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadRestore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    const label = `رفع واستعادة: ${file.name}`;
    const form = new FormData();
    form.append('backup', file);
    try {
      const res = await apiUploadWithProgress<{safety_backup: string}>('/api/backups/upload-restore', form, {
        label,
        kind: 'backup',
        totalBytes: file.size,
        processingDetail: 'اكتمل الرفع — جارٍ حفظ نسخة أمان مسبقة والاستعادة...',
        doneDetail: 'تمت الاستعادة بنجاح',
        onProgress: (ev) => setBackupProgress({label, ev}),
      });
      flash('ok', `تمت الاستعادة من الملف المرفوع مع حفظ نسخة أمان مسبقة: ${res.safety_backup}`);
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشلت الاستعادة');
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handleExportSyncFile = async (fullZip: boolean) => {
    const label = fullZip ? 'تصدير مزامنة كاملة مع ملفات الخام (.sync.zip)' : 'تصدير ملف مزامنة للسجلات (.sync.json)';
    const endpoint = fullZip ? '/api/sync/export-full' : '/api/sync/export';
    try {
      await downloadFileWithProgress(endpoint, {
        label,
        kind: 'sync',
        onProgress: (ev) => setSyncProgress({label, ev}),
      });
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر تصدير ملف المزامنة');
    }
  };

  const handleImportSyncFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const isZip = file.name.toLowerCase().endsWith('.zip');
    const label = `استيراد ملف مزامنة: ${file.name}`;

    if (isZip) {
      const form = new FormData();
      form.append('sync_zip', file);
      try {
        const res = await apiUploadWithProgress<{
          result: {inserted: number; updated: number; conflicts_created: number; raw_files_copied: number};
        }>('/api/sync/import-full', form, {
          label,
          kind: 'sync',
          totalBytes: file.size,
          processingDetail: 'جارٍ فحص التعارضات واستخراج ملفات الخام الناقصة...',
          doneDetail: 'اكتملت المزامنة الكاملة',
          onProgress: (ev) => setSyncProgress({label, ev}),
        });
        flash(
          'ok',
          `اكتملت المزامنة الكاملة: ${res.result.inserted} جديد، ${res.result.updated} محدث، ${res.result.conflicts_created} تعارض، ${res.result.raw_files_copied} ملف خام مضاف`
        );
        await loadData();
        onConflictsUpdated();
      } catch (err) {
        flash('err', err instanceof Error ? err.message : 'ملف المزامنة الكامل غير صالح');
      } finally {
        e.target.value = '';
      }
      return;
    }

    const trId = startTransfer({label, kind: 'sync', total: file.size, progress: 10, detail: 'جارٍ قراءة ملف المزامنة...'});
    setSyncProgress({label, ev: {id: trId, progress: 10, loaded: 0, total: file.size, status: 'active', detail: 'جارٍ قراءة ملف المزامنة...'}});
    try {
      const txt = await file.text();
      const json = JSON.parse(txt);
      setSyncProgress({label, ev: {id: trId, progress: 65, loaded: file.size, total: file.size, status: 'processing', detail: 'جارٍ فحص التعارضات ودمج السجلات...'}});
      const res = await apiRequest<{result: {inserted: number; updated: number; conflicts_created: number}}>('/api/sync/import', {
        method: 'POST',
        body: JSON.stringify(json),
      });
      const summary = `اكتملت المزامنة: ${res.result.inserted} جديد، ${res.result.updated} محدث، ${res.result.conflicts_created} تعارض`;
      completeTransfer(trId, summary);
      setSyncProgress({label, ev: {id: trId, progress: 100, loaded: file.size, total: file.size, status: 'done', detail: summary}});
      flash('ok', summary);
      await loadData();
      onConflictsUpdated();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ملف مزامنة غير صالح';
      failTransfer(trId, msg);
      setSyncProgress({label, ev: {id: trId, progress: 0, loaded: 0, total: file.size, status: 'error', detail: msg}});
      flash('err', msg);
    } finally {
      e.target.value = '';
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/users', {method: 'POST', body: JSON.stringify(newUser)});
      setNewUser({username: '', full_name: '', password: '', role: 'data_entry'});
      flash('ok', 'تم إنشاء المستخدم بنجاح');
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشل إنشاء المستخدم');
    }
  };

  const openEditUser = (u: AuthUser) => {
    setEditingUser(u);
    setEditUserForm({full_name: u.full_name, role: u.role, is_active: Boolean(u.is_active), password: ''});
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    try {
      await apiRequest(`/api/users/${editingUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          full_name: editUserForm.full_name,
          role: editUserForm.role,
          is_active: editUserForm.is_active,
          ...(editUserForm.password ? {password: editUserForm.password} : {}),
        }),
      });
      setEditingUser(null);
      flash('ok', `تم تحديث حساب المستخدم: ${editingUser.username}`);
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر تحديث المستخدم');
    }
  };

  const handleAddDictionary = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/dictionary', {
        method: 'POST',
        body: JSON.stringify({
          arabic_canonical: newDict.arCan,
          arabic_variants: newDict.arVars.split(/[,،]/).map((s) => s.trim()).filter(Boolean),
          english_canonical: newDict.enCan,
          english_variants: newDict.enVars.split(/[,،]/).map((s) => s.trim()).filter(Boolean),
        }),
      });
      setNewDict({arCan: '', arVars: '', enCan: '', enVars: ''});
      flash('ok', 'تمت إضافة الاسم إلى قاموس التصحيح والبحث');
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر الحفظ');
    }
  };

  const handleDeleteDict = async (id: string) => {
    try {
      await apiRequest(`/api/dictionary/${id}`, {method: 'DELETE'});
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر الحذف');
    }
  };

  const handleToggleRule = async (id: string, current: string) => {
    const next = current === 'accepted' ? 'rejected' : 'accepted';
    try {
      await apiRequest(`/api/corrections/${id}`, {method: 'PUT', body: JSON.stringify({decision: next})});
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر التحديث');
    }
  };

  const handleDeleteRule = async (id: string) => {
    try {
      await apiRequest(`/api/corrections/${id}`, {method: 'DELETE'});
      await loadData();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر الحذف');
    }
  };

  const handleRestoreTrash = async (table: 'persons' | 'events', id: string) => {
    try {
      await apiRequest('/api/trash/restore', {
        method: 'POST',
        body: JSON.stringify({table, id}),
      });
      flash('ok', table === 'persons' ? 'تم استرجاع ملف الشخص بنجاح.' : 'تم استرجاع الحدث بنجاح.');
      await loadData();
      onConflictsUpdated();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر استرجاع السجل');
    }
  };

  const pendingConflicts = conflicts.filter((c) => c.status === 'pending');

  return (
    <div className="space-y-5">
      {notice && (
        <div
          className={`rounded-md border px-4 py-3 text-xs font-medium ${
            notice.type === 'ok'
              ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]'
              : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 p-1 bg-[#EFEAE0] rounded-md overflow-x-auto">
        {(
          [
            ['conflicts', `التعارضات (${pendingConflicts.length})`, AlertTriangle],
            ['sync', 'المزامنة والأجهزة', RefreshCw],
            ['dictionary', 'قاموس الأسماء والتعلم', BookOpen],
            ...(isAdmin
              ? [
                  ['backups', 'النسخ الاحتياطي', HardDrive],
                  ['diagnostics', 'التشخيص المجهول', FileJson],
                  ['users', 'المستخدمون', Shield],
                  ['audit', 'سجل التدقيق', Shield],
                  ['trash', `سلة المحذوفات (${trashPersons.length + trashEvents.length})`, Trash2],
                ]
              : []),
          ] as Array<[AdminTab, string, React.ComponentType<{className?: string}>]>
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
              tab === id ? 'bg-white text-[#16243E]' : 'text-[#525B6B] hover:text-[#16243E]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Conflicts Tab with Field-by-Field Diff & Custom Merge */}
      {tab === 'conflicts' && (
        <div className="space-y-4">
          {conflicts.length === 0 ? (
            <div className="rounded-lg border border-[#E3DDD1] bg-white p-10 text-center text-sm text-[#6F7785]">
              لا توجد تعارضات تعديل بين الأجهزة حالياً.
            </div>
          ) : (
            conflicts.map((c) => {
              const diffs = getDiffFields(c);
              const picks = mergeSelections[c.id] || {};
              return (
                <div
                  key={c.id}
                  className={`rounded-lg border p-5 space-y-4 ${
                    c.status === 'pending' ? 'border-[#FED7AA] bg-[#FFF7ED]' : 'border-[#E3DDD1] bg-white'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-bold text-[#16243E]">
                      تعارض في جدول ({c.table_name}) — السجل <span className="font-mono ltr-inline">{c.record_id.slice(0, 8)}</span>
                    </div>
                    <span className={`text-xs font-medium ${c.status === 'pending' ? 'text-[#9A3412]' : 'text-[#166534]'}`}>
                      {c.status === 'pending' ? 'بانتظار قرارك' : `تم الحل (${c.resolved_by})`}
                    </span>
                  </div>

                  {/* Field-by-Field Visual Diff Table */}
                  {diffs.length > 0 && (
                    <div className="overflow-x-auto rounded border border-[#E3DDD1] bg-white">
                      <table className="w-full text-xs text-right">
                        <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                          <tr>
                            <th className="px-3 py-2 font-medium">الحقل المختلف</th>
                            <th className="px-3 py-2 font-medium">نسخة الخادم ({c.server_device})</th>
                            <th className="px-3 py-2 font-medium">النسخة الواردة ({c.incoming_device})</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E3DDD1]">
                          {diffs.map((d) => {
                            const selectedSide = picks[d.key] || 'server';
                            return (
                              <tr key={d.key}>
                                <td className="px-3 py-2.5 font-semibold text-[#16243E] whitespace-nowrap">{d.label}</td>
                                <td className={`px-3 py-2.5 ${selectedSide === 'server' && c.status === 'pending' ? 'bg-[#ECFDF3]' : ''}`}>
                                  {c.status === 'pending' ? (
                                    <label className="flex items-center gap-2 cursor-pointer">
                                      <input
                                        type="radio"
                                        name={`diff_${c.id}_${d.key}`}
                                        checked={selectedSide === 'server'}
                                        onChange={() => setFieldPick(c.id, d.key, 'server')}
                                      />
                                      <span className="text-[#16243E]">{d.serverVal || '—'}</span>
                                    </label>
                                  ) : (
                                    <span>{d.serverVal || '—'}</span>
                                  )}
                                </td>
                                <td className={`px-3 py-2.5 ${selectedSide === 'incoming' && c.status === 'pending' ? 'bg-[#ECFDF3]' : ''}`}>
                                  {c.status === 'pending' ? (
                                    <label className="flex items-center gap-2 cursor-pointer">
                                      <input
                                        type="radio"
                                        name={`diff_${c.id}_${d.key}`}
                                        checked={selectedSide === 'incoming'}
                                        onChange={() => setFieldPick(c.id, d.key, 'incoming')}
                                      />
                                      <span className="text-[#16243E]">{d.incomingVal || '—'}</span>
                                    </label>
                                  ) : (
                                    <span>{d.incomingVal || '—'}</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {c.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleResolveConflict(c, 'keep_server')}
                        className="rounded-md border border-[#16243E] bg-white px-4 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                      >
                        اعتماد نسخة الخادم كاملة
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveConflict(c, 'accept_incoming')}
                        className="rounded-md border border-[#9A3412] bg-white px-4 py-2 text-xs font-medium text-[#9A3412] hover:bg-[#FFEDD5] cursor-pointer"
                      >
                        اعتماد النسخة الواردة كاملة
                      </button>
                      {diffs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleResolveConflict(c, 'custom_merge')}
                          className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0F1A2E] cursor-pointer"
                        >
                          حفظ الدمج المخصص (الحقول المحددة أعلاه)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Sync & Android Pairing Tab */}
      {tab === 'sync' && netInfo && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
            <h3 className="text-sm font-bold text-[#16243E] flex items-center gap-2">
              <QrCode className="w-4 h-4" />
              <span>ربط جهاز أندرويد جديد أو متصفح على الشبكة المحلية</span>
            </h3>
            {netInfo.qr_data_url && (
              <div className="flex flex-col items-center gap-2 p-4 bg-[#F7F4EE] rounded-md border border-[#E3DDD1]">
                <img src={netInfo.qr_data_url} alt="QR Code LAN Pairing" className="w-44 h-44 rounded bg-white p-1" />
                <div className="font-mono text-xs ltr-inline text-[#16243E]">{netInfo.preferred_url}</div>
              </div>
            )}
            <div className="space-y-2 text-xs text-[#525B6B]">
              <div><strong>مكان قاعدة البيانات:</strong> <span className="font-mono ltr-inline">{netInfo.db_path}</span></div>
              <div><strong>مخزن البيانات الخام:</strong> <span className="font-mono ltr-inline">{netInfo.raw_vault_dir}</span></div>
              <div><strong>وضع التشفير المحلي:</strong> {netInfo.https_enabled ? 'HTTPS محلي مفعّل (البث المباشر للكاميرا جاهز)' : 'HTTP محلي (يمكن تفعيل HTTPS via scripts/setup-https-windows.bat)'}</div>
              <div><strong>محرك Tesseract على الخادم:</strong> {netInfo.tesseract_cli.available ? `متاح (${netInfo.tesseract_cli.langs.join(', ')})` : 'غير مثبت — يعمل المحرك الاحتياطي داخل المتصفح'}</div>
              <div>
                <strong>حزم Tesseract.js المحلية (أوفلاين):</strong>{' '}
                {netInfo.local_tesseract_js?.core_ready ? 'النواة مدمجة محلياً' : 'غير مدمجة'}
                {netInfo.local_tesseract_js?.langs?.length
                  ? ` · اللغات: ${netInfo.local_tesseract_js.langs.join(', ')}`
                  : ' · اللغات غير مضافة بعد (شغّل scripts/fetch-tessdata.bat مرة واحدة)'}
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
            <h3 className="text-sm font-bold text-[#16243E]">اسم الجهاز والمزامنة عبر ملف (.sync.json / .sync.zip)</h3>
            <div className="flex gap-2">
              <input
                type="text"
                value={localDeviceName}
                onChange={(e) => setLocalDeviceName(e.target.value)}
                className="flex-1 rounded-md border border-[#C9C0AF] px-3 py-2 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() => {
                  setClientDeviceName(localDeviceName);
                  flash('ok', `تم تحديث اسم هذا الجهاز إلى: ${localDeviceName}`);
                }}
                className="rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white cursor-pointer"
              >
                حفظ الاسم
              </button>
            </div>

            <div className="pt-4 border-t border-[#E3DDD1] space-y-3">
              <p className="text-xs text-[#525B6B]">
                استخدم حزمة <strong>المزامنة الكاملة (.sync.zip)</strong> لنقل السجلات <strong>وملفات مخزن الخام</strong> معاً بين موقعين منفصلين بدون إنترنت، أو ملف <strong>.sync.json</strong> للسجلات النصية فقط.
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleExportSyncFile(true)}
                  className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
                >
                  <Package className="w-3.5 h-3.5" />
                  <span>تصدير مزامنة كاملة (.sync.zip)</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportSyncFile(false)}
                  className="flex items-center gap-1.5 rounded-md border border-[#16243E] px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>سجلات فقط (.sync.json)</span>
                </button>
                <label className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>استيراد مزامنة (.zip أو .json)</span>
                  <input type="file" accept=".json,.zip" onChange={(e) => void handleImportSyncFile(e)} className="hidden" />
                </label>
              </div>
              {syncProgress && (
                <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/70 px-4 py-3">
                  <ProgressBar
                    percent={syncProgress.ev.progress}
                    label={syncProgress.label}
                    detail={syncProgress.ev.detail}
                    loaded={syncProgress.ev.loaded}
                    total={syncProgress.ev.total}
                    tone={
                      syncProgress.ev.status === 'done'
                        ? 'green'
                        : syncProgress.ev.status === 'error'
                        ? 'red'
                        : syncProgress.ev.status === 'processing'
                        ? 'orange'
                        : 'navy'
                    }
                  />
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Backups & Safe Restore Tab */}
      {tab === 'backups' && isAdmin && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#16243E]">النسخ الاحتياطي (قاعدة البيانات + فهرس الملفات + SHA-256)</h3>
                <p className="text-xs text-[#525B6B] mt-0.5">
                  الوضع الافتراضي يحفظ <strong>قاعدة البيانات وفهرس مسارات الملفات فقط</strong> دون تكرار الملفات الخام · النسخ التلقائي كل{' '}
                  <span className="font-mono">{netInfo?.backup_interval_hours || 24}</span> ساعة.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleCreateBackup()}
                  className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>{busy ? 'جارٍ التنفيذ...' : includeRawInBackup ? 'إنشاء نسخة كاملة (مع الملفات)' : 'إنشاء نسخة قاعدة البيانات فقط'}</span>
                </button>
                <label className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>استعادة من ملف ZIP</span>
                  <input type="file" accept=".zip" onChange={(e) => void handleUploadRestore(e)} className="hidden" />
                </label>
              </div>
            </div>

            {netInfo && (
              <div className="rounded-md bg-[#F7F4EE] border border-[#E3DDD1] px-3.5 py-2.5 text-[11px] text-[#525B6B] space-y-1">
                <div>
                  <strong className="text-[#16243E]">مسار حفظ الملفات الخام (يبقى في مكانه):</strong>{' '}
                  <span className="font-mono ltr-inline">{netInfo.raw_vault_dir}</span>
                </div>
                <div>
                  <strong className="text-[#16243E]">مسار النسخ الاحتياطية:</strong>{' '}
                  <span className="font-mono ltr-inline">{netInfo.backups_dir}</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
              <label className="flex items-start gap-2.5 rounded-md border border-[#E3DDD1] px-3 py-2.5 text-xs cursor-pointer hover:bg-[#F7F4EE]/60">
                <input
                  type="checkbox"
                  checked={includeRawInBackup}
                  onChange={(e) => setIncludeRawInBackup(e.target.checked)}
                  className="mt-0.5 rounded border-[#C9C0AF]"
                />
                <span>
                  <strong className="text-[#16243E]">تضمين ملفات مخزن الخام في النسخة اليدوية الحالية</strong>
                  <span className="block text-[11px] text-[#6F7785]">غير مستحسن عند كبر حجم الملفات — الملفات محفوظة أصلاً في مسارها المحدد.</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 rounded-md border border-[#E3DDD1] px-3 py-2.5 text-xs cursor-pointer hover:bg-[#F7F4EE]/60">
                <input
                  type="checkbox"
                  checked={scheduledIncludeRaw}
                  onChange={(e) => void handleSaveSystemSettings(autoCommitCleanFiles, e.target.checked)}
                  className="mt-0.5 rounded border-[#C9C0AF]"
                />
                <span>
                  <strong className="text-[#16243E]">تضمين الملفات الخام في النسخ التلقائي المجدول</strong>
                  <span className="block text-[11px] text-[#6F7785]">الافتراضي: مغلق (قاعدة البيانات فقط لتوفير مساحة الهاتف/القرص).</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 rounded-md border border-[#E3DDD1] px-3 py-2.5 text-xs cursor-pointer hover:bg-[#F7F4EE]/60 md:col-span-2">
                <input
                  type="checkbox"
                  checked={autoCommitCleanFiles}
                  onChange={(e) => void handleSaveSystemSettings(e.target.checked, scheduledIncludeRaw)}
                  className="mt-0.5 rounded border-[#C9C0AF]"
                />
                <span>
                  <strong className="text-[#16243E]">الاعتماد التلقائي للملفات والصفوف السليمة فقط</strong>
                  <span className="block text-[11px] text-[#6F7785]">
                    عند التفعيل: تُضاف البيانات السليمة الخالية من التنبيهات والأخطاء تلقائياً إلى السجل، ولا يبقى في قائمة المراجعة إلا الصفوف أو الملفات التي تحتاج توجيهاً أو مراجعة.
                  </span>
                </span>
              </label>
            </div>
          </div>

          {backupProgress && (
            <div className="rounded-md border border-[#E3DDD1] bg-white px-5 py-3.5">
              <ProgressBar
                percent={backupProgress.ev.progress}
                label={backupProgress.label}
                detail={backupProgress.ev.detail}
                loaded={backupProgress.ev.loaded}
                total={backupProgress.ev.total}
                showBytes={backupProgress.ev.total > 0 || backupProgress.ev.loaded > 0}
                tone={
                  backupProgress.ev.status === 'done'
                    ? 'green'
                    : backupProgress.ev.status === 'error'
                    ? 'red'
                    : backupProgress.ev.status === 'processing'
                    ? 'orange'
                    : 'navy'
                }
              />
            </div>
          )}

          <div className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
            {backups.length === 0 ? (
              <div className="py-10 text-center text-sm text-[#6F7785]">لا توجد نسخ احتياطية محفوظة بعد.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                    <tr>
                      <th className="px-4 py-3 font-medium">ملف النسخة</th>
                      <th className="px-4 py-3 font-medium">النوع</th>
                      <th className="px-4 py-3 font-medium">الحجم</th>
                      <th className="px-4 py-3 font-medium">المحتوى</th>
                      <th className="px-4 py-3 font-medium">البصمة / السلامة</th>
                      <th className="px-4 py-3 font-medium">التاريخ</th>
                      <th className="px-4 py-3 font-medium">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3DDD1]">
                    {backups.map((b) => {
                      const vr = verifyResults[b.filename];
                      return (
                        <tr key={b.id}>
                          <td className="px-4 py-3 font-mono ltr-inline text-right">{b.filename}</td>
                          <td className="px-4 py-3">
                            {b.backup_type === 'manual' ? 'يدوي' : b.backup_type === 'scheduled' ? 'مجدول' : 'أمان قبل استعادة'}
                          </td>
                          <td className="px-4 py-3 tabular-nums">{formatFileSize(b.file_size)}</td>
                          <td className="px-4 py-3 tabular-nums">
                            {b.persons_count} شخص · {b.events_count} حدث · {b.raw_files_count} خام
                          </td>
                          <td className="px-4 py-3">
                            {vr ? (
                              <span className={`flex items-center gap-1 font-medium ${vr.ok ? 'text-[#166534]' : 'text-[#991B1B]'}`}>
                                {vr.ok ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                                <span>{vr.ok ? 'سليمة' : 'تحذير'}</span>
                              </span>
                            ) : (
                              <span className="font-mono text-[10px] text-[#6F7785] ltr-inline">
                                {b.sha256_hash ? `${b.sha256_hash.slice(0, 12)}...` : 'غير مفحوصة'}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 tabular-nums">{formatDateTimeAr(b.created_at)}</td>
                          <td className="px-4 py-3 whitespace-nowrap space-x-2 space-x-reverse">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleVerifyBackup(b.filename)}
                              className="inline-flex items-center gap-1 text-[#166534] underline cursor-pointer"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>فحص</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDownloadBackup(b.filename)}
                              className="text-[#16243E] underline cursor-pointer"
                            >
                              تنزيل
                            </button>
                            <button type="button" disabled={busy} onClick={() => void handleRestoreBackup(b.filename)} className="text-[#9A3412] underline cursor-pointer">
                              استعادة
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Anonymous Technical Diagnostics Report Tab */}
      {tab === 'diagnostics' && isAdmin && (
        <div className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-bold text-[#16243E] flex items-center gap-2">
                <FileJson className="w-4 h-4" />
                <span>تقرير التشخيص التقني المجهول (لتحسين الحقول وOCR وMRZ)</span>
              </h3>
              <p className="text-xs text-[#525B6B]">
                بما أن النظام يعمل بدون إنترنت على جهازك، يمكنك توليد هذا التقرير المجهول ونسخه أو تنزيله لإرساله عند تطوير النظام.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={diagLoading}
                onClick={() => void handleGenerateDiagnostics()}
                className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
              >
                <FileJson className="w-3.5 h-3.5" />
                <span>{diagLoading ? 'جارٍ التوليد...' : 'توليد التقرير المجهول'}</span>
              </button>
              {diagReport && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyDiagnostics()}
                    className="flex items-center gap-1.5 rounded-md border border-[#16243E] px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                  >
                    {diagCopied ? <Check className="w-3.5 h-3.5 text-[#166534]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{diagCopied ? 'تم النسخ' : 'نسخ التقرير'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadDiagnostics}
                    className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تنزيل JSON</span>
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="rounded-md border border-[#BBF7D0] bg-[#ECFDF3] px-3.5 py-2.5 text-xs text-[#166534] flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              <strong>آمن للنسخ والمشاركة:</strong> لا يحتوي هذا التقرير على أي أسماء أو أرقام جوازات أو نصوص ملفات أو قيم خلايا أو أسماء ملفات — فقط إحصاءات تقنية وأسماء رؤوس الأعمدة غير المتعرَّف عليها.
            </span>
          </div>

          {diagReport ? (
            <textarea
              readOnly
              value={diagReport}
              rows={18}
              dir="ltr"
              className="w-full rounded-md border border-[#C9C0AF] bg-[#F7F4EE]/70 p-3 font-mono text-[11px] text-[#16243E]"
            />
          ) : (
            <div className="rounded-md border border-dashed border-[#C9C0AF] bg-[#F7F4EE]/50 py-10 text-center text-xs text-[#6F7785]">
              اضغط «توليد التقرير المجهول» لعرض إحصاءات Tesseract وMRZ والأقسام وأسماء الأعمدة غير المتعرَّف عليها.
            </div>
          )}
        </div>
      )}

      {/* Users Management Tab (Create + Edit + Toggle Active + Password Reset) */}
      {tab === 'users' && isAdmin && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form onSubmit={(e) => void handleCreateUser(e)} className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#16243E] flex items-center gap-1.5">
              <UserPlus className="w-4 h-4" />
              <span>إضافة مستخدم جديد</span>
            </h3>
            <input type="text" required dir="ltr" placeholder="username" value={newUser.username} onChange={(e) => setNewUser({...newUser, username: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs text-right" />
            <input type="text" required placeholder="الاسم الكامل" value={newUser.full_name} onChange={(e) => setNewUser({...newUser, full_name: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs" />
            <input type="password" required minLength={6} placeholder="كلمة المرور (6 أحرف+)" value={newUser.password} onChange={(e) => setNewUser({...newUser, password: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs" />
            <select value={newUser.role} onChange={(e) => setNewUser({...newUser, role: e.target.value as UserRole})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white">
              <option value="admin">مدير</option>
              <option value="data_entry">مدخل بيانات</option>
              <option value="viewer">للاطلاع فقط</option>
            </select>
            <button type="submit" className="w-full rounded-md bg-[#16243E] py-2 text-xs font-medium text-white cursor-pointer">
              إنشاء الحساب
            </button>
          </form>

          <div className="lg:col-span-2 rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                <tr>
                  <th className="px-4 py-3 font-medium">المستخدم</th>
                  <th className="px-4 py-3 font-medium">الاسم الكامل</th>
                  <th className="px-4 py-3 font-medium">الصلاحية</th>
                  <th className="px-4 py-3 font-medium">الحالة</th>
                  <th className="px-4 py-3 font-medium">إدارة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="px-4 py-3 font-mono ltr-inline text-right">{u.username}</td>
                    <td className="px-4 py-3 font-medium text-[#16243E]">{u.full_name}</td>
                    <td className="px-4 py-3">{formatRoleLabel(u.role)}</td>
                    <td className="px-4 py-3">
                      <span className={u.is_active ? 'text-[#166534] font-medium' : 'text-[#991B1B] font-medium'}>
                        {u.is_active ? 'فعّال' : 'معطّل'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => openEditUser(u)}
                        className="inline-flex items-center gap-1 text-[#16243E] hover:underline cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>تعديل / كلمة المرور</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Edit User */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E]">تعديل حساب: {editingUser.username}</h3>
              <button type="button" onClick={() => setEditingUser(null)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => void handleSaveEditUser(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الاسم الكامل</label>
                <input required value={editUserForm.full_name} onChange={(e) => setEditUserForm({...editUserForm, full_name: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الصلاحية</label>
                <select value={editUserForm.role} onChange={(e) => setEditUserForm({...editUserForm, role: e.target.value as UserRole})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white">
                  <option value="admin">مدير</option>
                  <option value="data_entry">مدخل بيانات</option>
                  <option value="viewer">للاطلاع فقط</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">تعيين كلمة مرور جديدة (اتركه فارغاً لعدم التغيير)</label>
                <input type="password" minLength={6} value={editUserForm.password} onChange={(e) => setEditUserForm({...editUserForm, password: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs" />
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-[#16243E] cursor-pointer">
                <input type="checkbox" checked={editUserForm.is_active} onChange={(e) => setEditUserForm({...editUserForm, is_active: e.target.checked})} />
                <span>الحساب فعّال (إلغاء التفعيل يمنع الدخول فوراً دون حذف سجل التدقيق)</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditingUser(null)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white cursor-pointer">حفظ التغييرات</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Log Tab */}
      {tab === 'audit' && isAdmin && (
        <div className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                <tr>
                  <th className="px-4 py-3 font-medium">الوقت</th>
                  <th className="px-4 py-3 font-medium">المستخدم</th>
                  <th className="px-4 py-3 font-medium">الجهاز</th>
                  <th className="px-4 py-3 font-medium">الإجراء</th>
                  <th className="px-4 py-3 font-medium">التفاصيل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{formatDateTimeAr(l.created_at)}</td>
                    <td className="px-4 py-2.5 font-medium">{l.username}</td>
                    <td className="px-4 py-2.5 text-[#6F7785]">{l.device_name}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">{l.action}</td>
                    <td className="px-4 py-2.5 text-[#525B6B]">{l.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Dictionary & Learned Corrections Tab (with Toggle + Delete) */}
      {tab === 'dictionary' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
            <h3 className="text-sm font-bold text-[#16243E]">قاموس الأسماء الشائعة (عربي / إنجليزي)</h3>
            <form onSubmit={(e) => void handleAddDictionary(e)} className="grid grid-cols-2 gap-2">
              <input required placeholder="الاسم العربي المعتمد" value={newDict.arCan} onChange={(e) => setNewDict({...newDict, arCan: e.target.value})} className="rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs" />
              <input required dir="ltr" placeholder="Canonical English" value={newDict.enCan} onChange={(e) => setNewDict({...newDict, enCan: e.target.value})} className="rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs text-left" />
              <input placeholder="صيغ عربية (مفصولة بفاصلة)" value={newDict.arVars} onChange={(e) => setNewDict({...newDict, arVars: e.target.value})} className="rounded border border-[#E3DDD1] px-2.5 py-1.5 text-xs" />
              <input dir="ltr" placeholder="English variants (comma)" value={newDict.enVars} onChange={(e) => setNewDict({...newDict, enVars: e.target.value})} className="rounded border border-[#E3DDD1] px-2.5 py-1.5 text-xs text-left" />
              <button type="submit" className="col-span-2 rounded bg-[#16243E] py-1.5 text-xs font-medium text-white cursor-pointer">
                إضافة إلى القاموس
              </button>
            </form>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#E3DDD1] text-xs">
              {dictEntries.map((d) => (
                <div key={d.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="font-medium text-[#16243E]">{d.arabic_canonical}</span>
                    <span className="font-mono text-[#525B6B] ltr-inline">{d.english_canonical}</span>
                  </div>
                  {(user.role === 'admin' || user.role === 'data_entry') && (
                    <button type="button" onClick={() => void handleDeleteDict(d.id)} className="text-[#991B1B] p-1 cursor-pointer" title="حذف">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#16243E]">ذاكرة التصحيحات المتعلمة من قراراتك</h3>
            {learnedRules.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6F7785]">
                لم تُسجل قرارات تعلم بعد. عند قبولك أو رفضك لأي تصحيح في شاشة المراجعة سيُحفظ هنا تلقائياً.
              </div>
            ) : (
              <div className="divide-y divide-[#E3DDD1] text-xs max-h-80 overflow-y-auto">
                {learnedRules.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="line-through text-[#6F7785]">{r.original_value}</span>
                      <span className="mx-1.5">←</span>
                      <strong className="text-[#16243E]">{r.corrected_value}</strong>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleRule(r.id, r.decision)}
                        className={`px-2 py-0.5 rounded border text-[11px] font-medium cursor-pointer ${
                          r.decision === 'accepted' ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]' : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                        }`}
                      >
                        {r.decision === 'accepted' ? 'معتمد' : 'مرفوض'} ({r.usage_count})
                      </button>
                      <button type="button" onClick={() => void handleDeleteRule(r.id)} className="text-[#991B1B] p-1 cursor-pointer" title="حذف القاعدة">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
      {/* Trash / Recycle Bin Tab */}
      {tab === 'trash' && isAdmin && (
        <div className="space-y-6">
          <div className="rounded-lg border border-[#E3DDD1] bg-white p-5">
            <h3 className="text-sm font-bold text-[#16243E] flex items-center gap-2">
              <Trash2 className="w-4 h-4 text-[#991B1B]" />
              <span>سلة المحذوفات (الحذف الآمن مع إمكانية الاسترجاع الكامل)</span>
            </h3>
            <p className="text-xs text-[#525B6B] mt-1">
              السجلات المنقولة إلى هنا مخفية من البحث والتقارير والأقسام، ويمكن للمدير استرجاعها بالكامل في أي وقت.
            </p>
          </div>

          <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E3DDD1]">
              <h4 className="text-xs font-bold text-[#16243E]">ملفات الأشخاص المحذوفة ({trashPersons.length})</h4>
            </div>
            {trashPersons.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6F7785]">لا توجد ملفات أشخاص في سلة المحذوفات.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">الاسم</th>
                      <th className="px-4 py-2.5 font-medium">رقم الجواز</th>
                      <th className="px-4 py-2.5 font-medium">الجنسية</th>
                      <th className="px-4 py-2.5 font-medium">بواسطة</th>
                      <th className="px-4 py-2.5 font-medium">تاريخ الحذف</th>
                      <th className="px-4 py-2.5 font-medium">استرجاع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3DDD1]">
                    {trashPersons.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-medium text-[#16243E]">{p.full_name_ar || p.full_name_en || '—'}</td>
                        <td className="px-4 py-3 font-mono ltr-inline text-right">{p.passport_number || '—'}</td>
                        <td className="px-4 py-3">{p.nationality || '—'}</td>
                        <td className="px-4 py-3 text-[#525B6B]">{p.deleted_by || '—'}</td>
                        <td className="px-4 py-3 tabular-nums">{formatDateTimeAr(p.deleted_at)}</td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleRestoreTrash('persons', p.id)}
                            className="inline-flex items-center gap-1 rounded border border-[#166534] bg-[#ECFDF3] px-2.5 py-1 text-[11px] font-medium text-[#166534] hover:bg-[#DCFCE7] cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>استرجاع</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E3DDD1]">
              <h4 className="text-xs font-bold text-[#16243E]">الأحداث المحذوفة ({trashEvents.length})</h4>
            </div>
            {trashEvents.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#6F7785]">لا توجد أحداث في سلة المحذوفات.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">الشخص</th>
                      <th className="px-4 py-2.5 font-medium">نوع الحدث</th>
                      <th className="px-4 py-2.5 font-medium">تاريخ الحدث</th>
                      <th className="px-4 py-2.5 font-medium">المرجع</th>
                      <th className="px-4 py-2.5 font-medium">بواسطة</th>
                      <th className="px-4 py-2.5 font-medium">تاريخ الحذف</th>
                      <th className="px-4 py-2.5 font-medium">استرجاع</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3DDD1]">
                    {trashEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="px-4 py-3 font-medium text-[#16243E]">{ev.full_name_ar || ev.full_name_en || '—'}</td>
                        <td className="px-4 py-3">{ev.event_type}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">{ev.event_date}</td>
                        <td className="px-4 py-3 font-mono ltr-inline text-right">{ev.reference_number || '—'}</td>
                        <td className="px-4 py-3 text-[#525B6B]">{ev.deleted_by || '—'}</td>
                        <td className="px-4 py-3 tabular-nums">{formatDateTimeAr(ev.deleted_at)}</td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleRestoreTrash('events', ev.id)}
                            className="inline-flex items-center gap-1 rounded border border-[#166534] bg-[#ECFDF3] px-2.5 py-1 text-[11px] font-medium text-[#166534] hover:bg-[#DCFCE7] cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>استرجاع</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
