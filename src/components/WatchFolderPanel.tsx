import React, {useCallback, useEffect, useState} from 'react';
import {
  FolderSync,
  Play,
  Pause,
  RefreshCw,
  Settings2,
  CheckCircle2,
  AlertTriangle,
  Eye,
  RotateCcw,
  Save,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import {apiRequest} from '../lib/api.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {formatDateTimeAr, formatFileSize, type AuthUser, type Entity} from '../types.ts';

interface WatchFolderConfig {
  enabled: boolean;
  folder_path: string;
  poll_interval_sec: number;
  auto_process: boolean;
  default_sender_name: string;
  default_entity_id: string | null;
  default_entity_name: string;
  is_legacy_import: boolean;
}

interface WatchFolderHistoryEntry {
  id: string;
  source_path: string;
  filename: string;
  file_size: number;
  sha256_hash: string;
  raw_item_id: string | null;
  status: 'processed' | 'needs_review' | 'saved_only' | 'skipped_duplicate' | 'error';
  error_message: string;
  updated_at: string;
}

interface WatchFolderStatusResponse {
  config: WatchFolderConfig;
  default_folder_path: string;
  path_valid: boolean;
  path_error: string;
  runtime: {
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
  };
  counts: Record<string, number>;
  history: WatchFolderHistoryEntry[];
}

interface WatchFolderPanelProps {
  user: AuthUser;
  entities: Entity[];
  onOpenReview: (rawItemId: string) => void;
  onImported: () => void;
}

function statusBadge(status: WatchFolderHistoryEntry['status']) {
  switch (status) {
    case 'processed':
      return {label: 'مستخرج وجاهز', cls: 'bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]'};
    case 'needs_review':
      return {label: 'يحتاج مراجعة / OCR', cls: 'bg-[#FFF7ED] text-[#9A3412] border-[#FED7AA]'};
    case 'saved_only':
      return {label: 'محفوظ بالخام', cls: 'bg-[#EEF2FF] text-[#3730A3] border-[#C7D2FE]'};
    case 'skipped_duplicate':
      return {label: 'مكرر (تخطي)', cls: 'bg-[#F3F4F6] text-[#4B5563] border-[#E5E7EB]'};
    case 'error':
      return {label: 'فشل', cls: 'bg-[#FEF2F2] text-[#991B1B] border-[#FECACA]'};
  }
}

export function WatchFolderPanel({user, entities, onOpenReview, onImported}: WatchFolderPanelProps) {
  const [status, setStatus] = useState<WatchFolderStatusResponse | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [showConfig, setShowConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Editable config fields (admin only)
  const [folderPath, setFolderPath] = useState('');
  const [pollSec, setPollSec] = useState(15);
  const [autoProcess, setAutoProcess] = useState(true);
  const [enabled, setEnabled] = useState(false);
  const [senderName, setSenderName] = useState('مجلد المراقبة التلقائي');
  const [entityId, setEntityId] = useState('');
  const [lastProcessedCount, setLastProcessedCount] = useState(0);

  const isAdmin = user.role === 'admin';
  const canControl = user.role === 'admin' || user.role === 'data_entry';

  const loadStatus = useCallback(async (syncForm = false) => {
    try {
      const data = await apiRequest<WatchFolderStatusResponse>('/api/watch-folder/status');
      setStatus(data);
      const totalDone = (data.counts.processed || 0) + (data.counts.needs_review || 0) + (data.counts.saved_only || 0);
      if (lastProcessedCount > 0 && totalDone > lastProcessedCount) {
        onImported();
      }
      setLastProcessedCount(totalDone);
      if (syncForm) {
        setFolderPath(data.config.folder_path);
        setPollSec(data.config.poll_interval_sec);
        setAutoProcess(data.config.auto_process);
        setEnabled(data.config.enabled);
        setSenderName(data.config.default_sender_name);
        setEntityId(data.config.default_entity_id || '');
      }
    } catch {
      // ignore transient polling error
    }
  }, [lastProcessedCount, onImported]);

  useEffect(() => {
    void loadStatus(true);
  }, []);

  useEffect(() => {
    if (!status) return;
    const intervalMs = status.runtime.scanning ? 2000 : status.config.enabled ? 8000 : 0;
    if (!intervalMs) return;
    const t = setInterval(() => {
      void loadStatus(false);
    }, intervalMs);
    return () => clearInterval(t);
  }, [status?.runtime.scanning, status?.config.enabled, loadStatus]);

  const handleSaveConfig = async (overrideEnabled?: boolean) => {
    if (!isAdmin) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const selectedEnt = entities.find((en) => en.id === entityId);
      const data = await apiRequest<WatchFolderStatusResponse>('/api/watch-folder/config', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: overrideEnabled !== undefined ? overrideEnabled : enabled,
          folder_path: folderPath.trim(),
          poll_interval_sec: Number(pollSec) || 15,
          auto_process: autoProcess,
          default_sender_name: senderName.trim(),
          default_entity_id: entityId || null,
          default_entity_name: selectedEnt ? selectedEnt.name : '',
        }),
      });
      setStatus(data);
      setEnabled(data.config.enabled);
      setFolderPath(data.config.folder_path);
      setNotice(data.config.enabled ? 'تم حفظ الإعدادات وتفعيل مراقبة المجلد تلقائياً.' : 'تم حفظ الإعدادات (المراقبة متوقفة حالياً).');
      if (data.config.enabled) {
        setShowConfig(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ إعدادات مجلد المراقبة');
    } finally {
      setSaving(false);
    }
  };

  const handleScanNow = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiRequest('/api/watch-folder/scan', {method: 'POST'});
      setNotice('بدأ فحص مجلد المراقبة ومعالجة الملفات الجديدة بالتسلسل...');
      setTimeout(() => void loadStatus(false), 350);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر بدء الفحص');
    } finally {
      setBusy(false);
    }
  };

  const handlePauseToggle = async () => {
    if (!status) return;
    setBusy(true);
    setError('');
    try {
      const ep = status.runtime.paused ? '/api/watch-folder/resume' : '/api/watch-folder/pause';
      const data = await apiRequest<WatchFolderStatusResponse>(ep, {method: 'POST'});
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تغيير حالة الطابور');
    } finally {
      setBusy(false);
    }
  };

  const handleRetryFailed = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await apiRequest<{cleared: number; status: WatchFolderStatusResponse}>('/api/watch-folder/retry-failed', {
        method: 'POST',
      });
      setStatus(res.status);
      setNotice(`تمت إعادة جدولة ${res.cleared} ملف/ملفات فاشلة للمحاولة من جديد.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذرت إعادة المحاولة');
    } finally {
      setBusy(false);
    }
  };

  if (!status) return null;

  const rt = status.runtime;
  const pct =
    rt.scanning && rt.queue_total > 0
      ? Math.round((Math.min(rt.current_index, rt.queue_total) / rt.queue_total) * 100)
      : null;

  return (
    <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 bg-[#FAF8F4] border-b border-[#E3DDD1]">
        <div className="flex items-center gap-2.5 min-w-0">
          <FolderSync className={`w-5 h-5 shrink-0 ${rt.scanning ? 'text-[#B45309] animate-spin' : status.config.enabled ? 'text-[#166534]' : 'text-[#525B6B]'}`} />
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-bold text-[#16243E]">مجلد المراقبة التلقائي (Hot Folder)</h3>
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                  rt.paused
                    ? 'bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]'
                    : status.config.enabled
                    ? 'bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]'
                    : 'bg-[#F3F4F6] text-[#4B5563] border-[#E5E7EB]'
                }`}
              >
                {rt.paused ? 'متوقف مؤقتاً' : status.config.enabled ? 'مفعّل' : 'متوقف'}
              </span>
            </div>
            <p className="text-[11px] text-[#525B6B] truncate mt-0.5" title={status.config.folder_path}>
              المسار المراقب: <span className="font-mono ltr-inline text-[#16243E]">{status.config.folder_path}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {canControl && (
            <>
              <button
                type="button"
                disabled={busy || rt.scanning || rt.paused}
                onClick={() => void handleScanNow()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E3152] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rt.scanning ? 'animate-spin' : ''}`} />
                <span>فحص الآن</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePauseToggle()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-2.5 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#F7F4EE] cursor-pointer"
              >
                {rt.paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{rt.paused ? 'متابعة' : 'إيقاف مؤقت'}</span>
              </button>
            </>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-2.5 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#F7F4EE] cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>الإعدادات</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-md border border-[#E3DDD1] bg-white p-1.5 text-[#525B6B] hover:text-[#16243E] cursor-pointer"
            title={expanded ? 'طي اللوحة' : 'توسيع اللوحة'}
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="p-5 space-y-4">
          <div className="text-xs text-[#525B6B] leading-relaxed">
            انسخ أي ملفات جديدة (صور، PDF، Excel، CSV، Word، نص) إلى المجلد المراقب أعلاه. يحفظ النظام أولاً نسخة غير قابلة للتعديل داخل <span className="font-mono ltr-inline">raw_vault/</span> دون حذف ملفاتك الأصلية، ثم يعالجها <strong>ملفاً تلو الآخر</strong> وتُجهز في شاشة المراجعة قبل الحفظ النهائي.
          </div>

          {!status.path_valid && status.path_error && (
            <div className="flex items-start gap-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{status.path_error}</span>
            </div>
          )}

          {error && (
            <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">{error}</div>
          )}
          {notice && (
            <div className="flex items-center gap-2 rounded-md border border-[#BBF7D0] bg-[#ECFDF3] px-3 py-2 text-xs text-[#166534]">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {rt.scanning && (
            <div className="rounded-md border border-[#FED7AA] bg-[#FFF7ED] px-4 py-3">
              <ProgressBar
                percent={pct}
                label={
                  rt.queue_total > 0
                    ? `معالجة متسلسلة (${rt.current_index} من ${rt.queue_total})`
                    : 'جارٍ فحص المجلد...'
                }
                detail={rt.current_file ? `الملف الحالي: ${rt.current_file}` : 'جارٍ مقارنة الملفات مع البصمات المحفوظة'}
                tone="orange"
              />
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] px-3 py-2">
              <div className="text-[11px] text-[#6F7785]">جاهز / مستخرج</div>
              <div className="text-base font-bold text-[#166534] tabular-nums">{status.counts.processed || 0}</div>
            </div>
            <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] px-3 py-2">
              <div className="text-[11px] text-[#6F7785]">بانتظار مراجعة / OCR</div>
              <div className="text-base font-bold text-[#9A3412] tabular-nums">{status.counts.needs_review || 0}</div>
            </div>
            <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] px-3 py-2">
              <div className="text-[11px] text-[#6F7785]">محفوظ فقط</div>
              <div className="text-base font-bold text-[#3730A3] tabular-nums">{status.counts.saved_only || 0}</div>
            </div>
            <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] px-3 py-2">
              <div className="text-[11px] text-[#6F7785]">مكرر (تخطي)</div>
              <div className="text-base font-bold text-[#525B6B] tabular-nums">{status.counts.skipped_duplicate || 0}</div>
            </div>
            <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] px-3 py-2 flex items-center justify-between gap-2">
              <div>
                <div className="text-[11px] text-[#6F7785]">أخطاء</div>
                <div className="text-base font-bold text-[#991B1B] tabular-nums">{status.counts.error || 0}</div>
              </div>
              {canControl && (status.counts.error || 0) > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRetryFailed()}
                  className="rounded border border-[#FECACA] bg-white px-2 py-1 text-[11px] font-medium text-[#991B1B] hover:bg-[#FEF2F2] cursor-pointer"
                  title="إعادة محاولة الملفات الفاشلة"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {rt.last_scan_at && (
            <div className="text-[11px] text-[#6F7785]">
              آخر فحص: {formatDateTimeAr(rt.last_scan_at)}
              {rt.last_error ? <span className="text-[#991B1B] mr-2">— {rt.last_error}</span> : null}
            </div>
          )}

          {/* Admin configuration drawer */}
          {isAdmin && showConfig && (
            <div className="rounded-md border border-[#C9C0AF] bg-[#F7F4EE]/70 p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="md:col-span-2">
                  <label className="block text-xs font-semibold text-[#16243E] mb-1">مسار مجلد المراقبة على هذا الجهاز</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={folderPath}
                      onChange={(e) => setFolderPath(e.target.value)}
                      dir="ltr"
                      placeholder={status.default_folder_path}
                      className="flex-1 rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setFolderPath(status.default_folder_path)}
                      className="rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs text-[#16243E] hover:bg-[#EFEAE0] whitespace-nowrap cursor-pointer"
                    >
                      المسار الافتراضي
                    </button>
                  </div>
                  <p className="text-[11px] text-[#6F7785] mt-1">
                    أمثلة: ويندوز <span className="font-mono ltr-inline">D:\الوارد_الجديد</span> — أندرويد Termux{' '}
                    <span className="font-mono ltr-inline">/data/data/com.termux/files/home/storage/shared/Download/الوارد</span>
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#16243E] mb-1">اسم المرسل الافتراضي</label>
                  <input
                    type="text"
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#16243E] mb-1">الجهة الافتراضية (اختياري)</label>
                  <select
                    value={entityId}
                    onChange={(e) => setEntityId(e.target.value)}
                    className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs"
                  >
                    <option value="">بدون جهة محددة</option>
                    {entities.map((en) => (
                      <option key={en.id} value={en.id}>{en.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#16243E] mb-1">الفحص التلقائي كل (ثانية)</label>
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    value={pollSec}
                    onChange={(e) => setPollSec(Number(e.target.value))}
                    className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs tabular-nums"
                  />
                </div>
                <div className="flex flex-col justify-center gap-2 pt-4">
                  <label className="flex items-center gap-2 text-xs text-[#16243E] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                      className="rounded border-[#C9C0AF]"
                    />
                    <span>تفعيل الفحص التلقائي الدوري في الخلفية</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#16243E] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoProcess}
                      onChange={(e) => setAutoProcess(e.target.checked)}
                      className="rounded border-[#C9C0AF]"
                    />
                    <span>استخراج النصوص تلقائياً بعد الحفظ بالخام (يتوقف عند المراجعة)</span>
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E3DDD1]">
                <button
                  type="button"
                  onClick={() => setShowConfig(false)}
                  className="rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveConfig()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#1E3152] disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'جارٍ الحفظ...' : 'حفظ الإعدادات'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Recent watch folder history */}
          {status.history.length > 0 && (
            <div className="border border-[#E3DDD1] rounded-md overflow-hidden">
              <div className="px-3 py-2 bg-[#FAF8F4] border-b border-[#E3DDD1] text-xs font-bold text-[#16243E]">
                آخر الملفات المعالجة عبر مجلد المراقبة ({status.history.length})
              </div>
              <div className="overflow-x-auto max-h-60 overflow-y-auto">
                <table className="w-full text-right text-xs">
                  <thead className="bg-[#F7F4EE] text-[#525B6B] sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-medium">الملف</th>
                      <th className="px-3 py-2 font-medium">الحجم</th>
                      <th className="px-3 py-2 font-medium">الحالة</th>
                      <th className="px-3 py-2 font-medium">الوقت</th>
                      <th className="px-3 py-2 font-medium">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3DDD1]">
                    {status.history.slice(0, 12).map((h) => {
                      const b = statusBadge(h.status);
                      return (
                        <tr key={h.id} className="hover:bg-[#FAF8F4]">
                          <td className="px-3 py-2 font-medium text-[#16243E]">
                            <div>{h.filename}</div>
                            {h.error_message && (
                              <div className="text-[10px] text-[#991B1B] mt-0.5">{h.error_message}</div>
                            )}
                          </td>
                          <td className="px-3 py-2 text-[#525B6B] tabular-nums whitespace-nowrap">{formatFileSize(h.file_size)}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <span className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-medium ${b.cls}`}>
                              {b.label}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-[#6F7785] whitespace-nowrap">{formatDateTimeAr(h.updated_at)}</td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {h.raw_item_id ? (
                              <button
                                type="button"
                                onClick={() => onOpenReview(h.raw_item_id!)}
                                className="inline-flex items-center gap-1 text-[#16243E] hover:underline font-medium cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>مراجعة</span>
                              </button>
                            ) : (
                              <span className="text-[#9CA3AF]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
