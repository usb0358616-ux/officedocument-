import {useEffect, useState} from 'react';
import {
  Camera,
  FolderArchive,
  Search,
  UserPlus,
  AlertTriangle,
  HardDrive,
  ArrowLeft,
} from 'lucide-react';
import {apiRequest} from '../lib/api.ts';
import {formatDualDate} from '../lib/dateHijri.ts';
import {formatDateTimeAr, formatFileSize, formatRawStatus, type AppView, type AuthUser} from '../types.ts';

interface StatsResponse {
  counts: {
    persons: number;
    events: number;
    entities: number;
    attachments: number;
    raw_total: number;
    raw_pending: number;
    raw_processed: number;
    pending_conflicts: number;
    expired_docs?: number;
    expiring_soon_docs?: number;
    pending_held_events?: number;
  };
  last_backup: {filename: string; created_at: string; file_size: number; backup_type: string} | null;
  backup_status?: {
    last_backup_at: string | null;
    days_since_backup: number | null;
    overdue_7_days: boolean;
    total_backups: number;
  };
  recent_raw: Array<{
    id: string;
    original_filename: string;
    status: 'new' | 'processing' | 'processed' | 'needs_review';
    received_at: string;
    sender_entity_name: string;
    file_extension: string;
    duplicate_of_id: string | null;
  }>;
  recent_events: Array<{
    id: string;
    event_type: string;
    event_date: string;
    reference_number: string;
    status: string;
    full_name_ar: string;
    full_name_en: string;
    person_id: string;
    entity_name: string;
  }>;
  tesseract_cli: {available: boolean; version?: string; langs: string[]};
  device_name: string;
}

interface DashboardViewProps {
  user: AuthUser;
  onNavigate: (view: AppView) => void;
  onOpenPerson: (personId: string) => void;
  onOpenRawReview: (rawItemId: string) => void;
  onStatsLoaded?: (pendingReview: number, pendingConflicts: number) => void;
}

export function DashboardView({
  user,
  onNavigate,
  onOpenPerson,
  onOpenRawReview,
  onStatsLoaded,
}: DashboardViewProps) {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiRequest<StatsResponse>('/api/stats')
      .then((res) => {
        if (!active) return;
        setStats(res);
        onStatsLoaded?.(res.counts.raw_pending, res.counts.pending_conflicts);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'تعذر تحميل ملخص النظام');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [onStatsLoaded]);

  const canEdit = user.role === 'admin' || user.role === 'data_entry';

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 rounded-lg border border-[#E3DDD1] bg-white animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-[#E3DDD1] bg-white animate-pulse" />
      </div>
    );
  }

  if (error || !stats) {
    return (
      <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-6 text-sm text-[#991B1B]">
        {error || 'لا توجد بيانات متاحة حالياً'}
      </div>
    );
  }

  const metricCards = [
    {label: 'ملفات الأشخاص', value: stats.counts.persons, sub: `${stats.counts.entities} جهة مسجلة`},
    {label: 'الأحداث الموثقة', value: stats.counts.events, sub: `${stats.counts.attachments} مرفق مرتبط`},
    {label: 'وارد بانتظار المراجعة', value: stats.counts.raw_pending, sub: `${stats.counts.raw_processed} تمت معالجته`},
    {label: 'تعارضات المزامنة', value: stats.counts.pending_conflicts, sub: stats.counts.pending_conflicts > 0 ? 'تتطلب قرارك اليدوي' : 'لا توجد تعارضات معلقة'},
  ];

  return (
    <div className="space-y-6">
      {/* Quick action strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E3DDD1]">
        <div>
          <h1 className="text-xl font-bold text-[#16243E]">مرحباً، {user.full_name}</h1>
          <p className="mt-1 text-xs text-[#525B6B]">
            الجهاز المركزي: <span className="font-mono ltr-inline">{stats.device_name}</span>
            <span className="mx-2" aria-hidden="true">·</span>
            محرك OCR:{' '}
            {stats.tesseract_cli.available
              ? `Tesseract CLI متاح (${stats.tesseract_cli.langs.join(', ') || 'افتراضي'})`
              : 'محرك المتصفح المحلي (احتياطي تلقائي)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('search')}
            className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] transition-colors whitespace-nowrap cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>بحث شامل</span>
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => onNavigate('records')}
                className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] transition-colors whitespace-nowrap cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>إدخال يدوي</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('raw')}
                className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] transition-colors whitespace-nowrap cursor-pointer"
              >
                <FolderArchive className="w-3.5 h-3.5" />
                <span>رفع وارد خام</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('camera')}
                className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>تصوير جواز / مستند</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Conflicts alert if any */}
      {stats.counts.pending_conflicts > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#FED7AA] bg-[#FFF7ED] px-4 py-3 text-sm text-[#9A3412]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              يوجد <strong className="font-mono tabular-nums">{stats.counts.pending_conflicts}</strong> تعارض تعديل بانتظار قرارك اليدوي. لم يُحذف أي سجل.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="text-xs font-semibold underline hover:text-[#7C2D12] whitespace-nowrap cursor-pointer"
          >
            فتح مركز حل التعارضات
          </button>
        </div>
      )}

      {/* Expiry alert (expired or expiring within 30 days) */}
      {((stats.counts.expired_docs || 0) > 0 || (stats.counts.expiring_soon_docs || 0) > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              تنبيه انتهاء الوثائق: <strong className="font-mono tabular-nums">{stats.counts.expired_docs || 0}</strong> منتهية، و{' '}
              <strong className="font-mono tabular-nums">{stats.counts.expiring_soon_docs || 0}</strong> تنتهي خلال 30 يوماً.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="text-xs font-semibold underline hover:text-[#7F1D1D] whitespace-nowrap cursor-pointer"
          >
            فتح كشف المنتهية
          </button>
        </div>
      )}

      {/* Backup overdue alert (>7 days or none) */}
      {user.role === 'admin' && stats.backup_status?.overdue_7_days && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-sm text-[#92400E]">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4 shrink-0" />
            <span>
              {stats.backup_status.days_since_backup === null
                ? 'لم تُنشأ أي نسخة احتياطية لقاعدة البيانات والخزنة الخام حتى الآن.'
                : `مضى ${stats.backup_status.days_since_backup} يوم منذ آخر نسخة احتياطية — يُنصح بإنشاء نسخة جديدة الآن.`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="text-xs font-semibold underline hover:text-[#78350F] whitespace-nowrap cursor-pointer"
          >
            إنشاء نسخة احتياطية
          </button>
        </div>
      )}

      {/* Primary KPI row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {metricCards.map((m) => (
          <div key={m.label} className="rounded-lg border border-[#E3DDD1] bg-white p-5">
            <div className="text-xs font-medium text-[#525B6B]">{m.label}</div>
            <div className="mt-2 text-3xl font-bold text-[#16243E] font-mono tabular-nums">{m.value}</div>
            <div className="mt-1.5 text-xs text-[#6F7785]">{m.sub}</div>
          </div>
        ))}
      </div>

      {/* Two-column archival activity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Recent Raw Intake */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white">
          <div className="px-5 py-4 border-b border-[#E3DDD1] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#16243E]">أحدث الملفات في مخزن الخام</h3>
            <button
              type="button"
              onClick={() => onNavigate('raw')}
              className="flex items-center gap-1 text-xs font-medium text-[#525B6B] hover:text-[#16243E] whitespace-nowrap cursor-pointer"
            >
              <span>عرض الكل</span>
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
          {stats.recent_raw.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-[#6F7785]">
              لم يُستقبل أي ملف خام بعد. ابدأ برفع ملف إكسل أو صورة جواز أو استيراد بيانات قديمة.
            </div>
          ) : (
            <div className="divide-y divide-[#E3DDD1]">
              {stats.recent_raw.map((r) => {
                const st = formatRawStatus(r.status);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onOpenRawReview(r.id)}
                    className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-right hover:bg-[#F7F4EE]/70 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#16243E] truncate">{r.original_filename}</div>
                      <div className="mt-0.5 text-xs text-[#6F7785] truncate">
                        <span>{formatDateTimeAr(r.received_at)}</span>
                        {r.sender_entity_name && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span>{r.sender_entity_name}</span>
                          </>
                        )}
                        {r.duplicate_of_id && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="text-[#9A3412]">بصمة مكررة</span>
                          </>
                        )}
                      </div>
                    </div>
                    <span className={`text-[11px] font-medium border px-2 py-0.5 rounded whitespace-nowrap shrink-0 ${st.cls}`}>
                      {st.label}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Recent Events */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white">
          <div className="px-5 py-4 border-b border-[#E3DDD1] flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#16243E]">أحدث الأحداث المسجلة</h3>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="flex items-center gap-1 text-xs font-medium text-[#525B6B] hover:text-[#16243E] whitespace-nowrap cursor-pointer"
            >
              <span>التقارير</span>
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          </div>
          {stats.recent_events.length === 0 ? (
            <div className="px-5 py-10 text-center text-xs text-[#6F7785]">
              لا توجد أحداث موثقة بعد. أضف شخصاً وحدثاً يدوياً أو اعتمد ملفاً من شاشة المراجعة.
            </div>
          ) : (
            <div className="divide-y divide-[#E3DDD1]">
              {stats.recent_events.map((ev) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onOpenPerson(ev.person_id)}
                  className="w-full px-5 py-3.5 flex items-center justify-between gap-3 text-right hover:bg-[#F7F4EE]/70 transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-[#16243E] truncate">
                      {ev.full_name_ar || ev.full_name_en || 'شخص غير مسمى'}
                    </div>
                    <div className="mt-0.5 text-xs text-[#6F7785] truncate">
                      <span>{ev.event_type}</span>
                      {ev.entity_name && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span>{ev.entity_name}</span>
                        </>
                      )}
                      {ev.reference_number && (
                        <>
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          <span className="font-mono ltr-inline">{ev.reference_number}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="text-left shrink-0 whitespace-nowrap">
                    <div className="text-xs font-mono tabular-nums text-[#525B6B]">{formatDualDate(ev.event_date).gregorian}</div>
                    {formatDualDate(ev.event_date).hijri && (
                      <div className="text-[10px] text-[#6F7785]">{formatDualDate(ev.event_date).hijri}</div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Backup summary footer bar */}
      <div className="rounded-lg border border-[#E3DDD1] bg-white px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-xs text-[#525B6B]">
          <HardDrive className="w-4 h-4 text-[#16243E] shrink-0" />
          <div>
            <span className="font-medium text-[#16243E]">آخر نسخة احتياطية: </span>
            {stats.last_backup ? (
              <span>
                {formatDateTimeAr(stats.last_backup.created_at)}
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="tabular-nums">{formatFileSize(stats.last_backup.file_size)}</span>
              </span>
            ) : (
              <span className="text-[#92400E]">لم تُنشأ نسخة احتياطية بعد — يُنصح بإنشائها الآن.</span>
            )}
          </div>
        </div>
        {user.role === 'admin' && (
          <button
            type="button"
            onClick={() => onNavigate('admin')}
            className="text-xs font-medium text-[#16243E] underline hover:text-[#0F1A2E] whitespace-nowrap cursor-pointer"
          >
            إدارة النسخ والمزامنة
          </button>
        )}
      </div>
    </div>
  );
}
