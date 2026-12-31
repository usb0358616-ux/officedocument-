import {useEffect, useState} from 'react';
import {Download, Printer, Filter, AlertTriangle, Clock, TrendingUp, TrendingDown, X} from 'lucide-react';
import {apiRequest, downloadFileWithProgress} from '../lib/api.ts';
import {formatDualDate} from '../lib/dateHijri.ts';
import type {TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {formatDateTimeAr, type Entity} from '../types.ts';

interface ReportRow {
  id: string;
  event_type: string;
  event_date: string;
  reference_number: string;
  trip_name: string;
  status: string;
  description: string;
  person_id: string;
  full_name_ar: string;
  full_name_en: string;
  passport_number: string;
  nationality: string;
  date_of_birth: string;
  gender: string;
  entity_name: string;
}

interface ExpiringDocRow {
  person_id: string;
  full_name_ar: string;
  full_name_en: string;
  passport_number: string;
  doc_type?: string;
  nationality: string;
  passport_expiry: string;
  days_left: number;
  expiry_state: 'expired' | 'expiring_soon';
}

interface ReportsViewProps {
  onOpenPerson: (personId: string) => void;
}

type ReportTab = 'general' | 'expiring' | 'pending';

export function ReportsView({onOpenPerson}: ReportsViewProps) {
  const [activeTab, setActiveTab] = useState<ReportTab>('general');
  const [entities, setEntities] = useState<Entity[]>([]);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [entityName, setEntityName] = useState('');
  const [nationality, setNationality] = useState('');
  const [eventType, setEventType] = useState('');
  const [status, setStatus] = useState('');
  const [tripName, setTripName] = useState('');
  const [manifestTitle, setManifestTitle] = useState('كشف الأسماء والأحداث');

  const [rows, setRows] = useState<ReportRow[]>([]);
  const [breakdown, setBreakdown] = useState<{
    by_nationality: Record<string, number>;
    by_entity: Record<string, number>;
    by_type: Record<string, number>;
    by_status: Record<string, number>;
  }>({by_nationality: {}, by_entity: {}, by_type: {}, by_status: {}});
  const [comparison, setComparison] = useState<{
    current_count: number;
    previous_count: number;
    diff: number;
    pct_change: number | null;
    prev_from: string;
    prev_to: string;
  } | null>(null);
  const [drillFilter, setDrillFilter] = useState<{
    field: 'nationality' | 'entity_name' | 'event_type' | 'status';
    value: string;
    label: string;
  } | null>(null);
  const [quickMonth, setQuickMonth] = useState('');

  const [expiringDocs, setExpiringDocs] = useState<ExpiringDocRow[]>([]);
  const [pendingEvents, setPendingEvents] = useState<ReportRow[]>([]);
  const [warnDays, setWarnDays] = useState(30);

  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TransferProgressEvent | null>(null);

  const runReport = async (overrideFrom?: string, overrideTo?: string) => {
    setLoading(true);
    setDrillFilter(null);
    const params = new URLSearchParams();
    const df = overrideFrom !== undefined ? overrideFrom : dateFrom;
    const dt = overrideTo !== undefined ? overrideTo : dateTo;
    if (df) params.set('date_from', df);
    if (dt) params.set('date_to', dt);
    if (entityName) params.set('entity_id', entityName);
    if (nationality) params.set('nationality', nationality);
    if (eventType) params.set('event_type', eventType);
    if (status) params.set('status', status);
    if (tripName) params.set('trip_name', tripName);

    try {
      const res = await apiRequest<{
        rows: ReportRow[];
        breakdown: {
          by_nationality: Record<string, number>;
          by_entity: Record<string, number>;
          by_type: Record<string, number>;
          by_status?: Record<string, number>;
        };
        comparison?: typeof comparison;
      }>(`/api/reports/query?${params.toString()}`);
      setRows(res.rows);
      setBreakdown({
        by_nationality: res.breakdown.by_nationality || {},
        by_entity: res.breakdown.by_entity || {},
        by_type: res.breakdown.by_type || {},
        by_status: res.breakdown.by_status || {},
      });
      setComparison(res.comparison || null);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickMonth = (ym: string) => {
    setQuickMonth(ym);
    if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return;
    const [yStr, mStr] = ym.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const first = `${ym}-01`;
    const lastDay = new Date(y, m, 0).getDate();
    const last = `${ym}-${String(lastDay).padStart(2, '0')}`;
    setDateFrom(first);
    setDateTo(last);
    void runReport(first, last);
  };

  const loadAlerts = async (days = warnDays) => {
    try {
      const res = await apiRequest<{
        expiring_documents: ExpiringDocRow[];
        pending_events: ReportRow[];
      }>(`/api/reports/alerts?days=${days}`);
      setExpiringDocs(res.expiring_documents || []);
      setPendingEvents(res.pending_events || []);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    apiRequest<{entities: Entity[]}>('/api/entities')
      .then((res) => setEntities(res.entities))
      .catch(() => undefined);
    void runReport();
    void loadAlerts(30);
  }, []);

  const exportExcel = async (mode: 'events' | 'expiring', exportRows: unknown[], title: string) => {
    setExporting(true);
    setExportProgress({
      id: 'xlsx_init',
      progress: null,
      loaded: 0,
      total: 0,
      status: 'active',
      detail: 'جارٍ تجهيز ملف Excel على الخادم...',
    });
    try {
      const safeName = `${title.replace(/\s+/g, '_')}.xlsx`;
      await downloadFileWithProgress('/api/reports/export-excel', {
        method: 'POST',
        body: {rows: exportRows, title, mode},
        filename: safeName,
        label: `تصدير Excel: ${title}`,
        kind: 'download',
        onProgress: (ev) => setExportProgress(ev),
      });
    } finally {
      setExporting(false);
    }
  };

  const displayedRows = drillFilter
    ? rows.filter((r) => {
        const raw =
          drillFilter.field === 'nationality'
            ? r.nationality || 'غير محدد'
            : drillFilter.field === 'entity_name'
              ? r.entity_name || 'بدون جهة'
              : drillFilter.field === 'event_type'
                ? r.event_type || 'أخرى'
                : r.status || 'غير محدد';
        return raw === drillFilter.value;
      })
    : rows;

  const renderBarChart = (
    title: string,
    data: Record<string, number>,
    field: 'nationality' | 'entity_name' | 'event_type' | 'status',
    fieldLabel: string
  ) => {
    const entries = Object.entries(data).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxVal = Math.max(1, ...entries.map(([, v]) => v));
    return (
      <div className="rounded-lg border border-[#E3DDD1] bg-white p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="text-xs font-semibold text-[#16243E]">{title}</div>
          <span className="text-[10px] text-[#6F7785]">اضغط للتصفية</span>
        </div>
        {entries.length === 0 ? (
          <div className="text-xs text-[#6F7785]">لا توجد بيانات</div>
        ) : (
          <div className="space-y-2">
            {entries.map(([k, v]) => {
              const active = drillFilter?.field === field && drillFilter.value === k;
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() =>
                    setDrillFilter(active ? null : {field, value: k, label: `${fieldLabel}: ${k}`})
                  }
                  className={`w-full text-right space-y-1 rounded p-1 -mx-1 transition-colors cursor-pointer ${
                    active ? 'bg-[#EFEAE0] ring-1 ring-[#16243E]' : 'hover:bg-[#F7F4EE]'
                  }`}
                >
                  <div className="flex justify-between text-xs gap-2">
                    <span className="text-[#16243E] truncate font-medium">{k}</span>
                    <span className="font-mono tabular-nums text-[#525B6B]">{v}</span>
                  </div>
                  <div className="h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${active ? 'bg-[#9A3412]' : 'bg-[#16243E]'}`}
                      style={{width: `${(v / maxVal) * 100}%`}}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const periodLabel =
    dateFrom || dateTo
      ? `الفترة: ${dateFrom ? `${formatDualDate(dateFrom).gregorian} (${formatDualDate(dateFrom).hijri})` : 'البداية'} ← ${dateTo ? `${formatDualDate(dateTo).gregorian} (${formatDualDate(dateTo).hijri})` : 'اليوم'}`
      : `تاريخ اليوم: ${formatDualDate(new Date().toISOString().slice(0, 10)).gregorian} (${formatDualDate(new Date().toISOString().slice(0, 10)).hijri})`;

  return (
    <div className="space-y-5 print-page">
      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EFEAE0] rounded-lg text-xs">
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`px-3.5 py-2 rounded-md font-medium cursor-pointer ${
              activeTab === 'general' ? 'bg-white text-[#16243E]' : 'text-[#525B6B]'
            }`}
          >
            التقرير العام والكشوفات ({rows.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('expiring')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md font-medium cursor-pointer ${
              activeTab === 'expiring' ? 'bg-white text-[#991B1B]' : 'text-[#525B6B]'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>الوثائق المنتهية ({expiringDocs.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('pending')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md font-medium cursor-pointer ${
              activeTab === 'pending' ? 'bg-white text-[#9A3412]' : 'text-[#525B6B]'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>المحتجزة وقيد المتابعة ({pendingEvents.length})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => window.print()}
          className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
        >
          <Printer className="w-3.5 h-3.5" />
          <span>طباعة / PDF</span>
        </button>
      </div>

      {exportProgress && (exporting || exportProgress.status === 'done' || exportProgress.status === 'error') && (
        <div className="rounded-md border border-[#E3DDD1] bg-white px-4 py-3 no-print">
          <ProgressBar
            percent={exportProgress.progress}
            label="تصدير ملف Excel"
            detail={exportProgress.detail}
            loaded={exportProgress.loaded}
            total={exportProgress.total}
            tone={exportProgress.status === 'done' ? 'green' : exportProgress.status === 'error' ? 'red' : 'navy'}
          />
        </div>
      )}

      {/* TAB 1: GENERAL */}
      {activeTab === 'general' && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runReport();
            }}
            className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4 no-print"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold text-[#16243E]">
                <Filter className="w-4 h-4" />
                <span>تخصيص التقرير أو كشف الرحلة والأسماء</span>
              </div>
              <button
                type="button"
                disabled={exporting || displayedRows.length === 0}
                onClick={() => void exportExcel('events', displayedRows, manifestTitle)}
                className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{exporting ? 'جارٍ التصدير...' : 'تصدير Excel'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <input type="text" value={manifestTitle} onChange={(e) => setManifestTitle(e.target.value)} placeholder="عنوان الكشف أو التقرير" className="rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white" />
              <input type="text" value={tripName} onChange={(e) => setTripName(e.target.value)} placeholder="رقم/اسم الرحلة أو المحضر" className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
              <select value={entityName} onChange={(e) => setEntityName(e.target.value)} className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white">
                <option value="">كل الجهات</option>
                {entities.map((en) => <option key={en.id} value={en.name}>{en.name}</option>)}
              </select>
              <input type="text" value={nationality} onChange={(e) => setNationality(e.target.value)} placeholder="الجنسية" className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
              <input type="text" value={eventType} onChange={(e) => setEventType(e.target.value)} placeholder="نوع الحدث" className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
              <input type="text" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="الحالة" className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
              <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
              <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs bg-white" />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button type="submit" disabled={loading} className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer">
                  {loading ? 'جارٍ التحديث...' : 'تطبيق الفلاتر'}
                </button>
                <label className="flex items-center gap-1.5 text-[11px] text-[#525B6B] bg-[#F7F4EE] border border-[#E3DDD1] rounded-md px-2.5 py-1.5">
                  <span>تقرير شهري سريع:</span>
                  <input
                    type="month"
                    value={quickMonth}
                    onChange={(e) => handleQuickMonth(e.target.value)}
                    className="bg-transparent text-xs font-mono text-[#16243E]"
                  />
                </label>
              </div>
              <div className="text-[11px] text-[#525B6B]">{periodLabel}</div>
            </div>
          </form>

          {comparison && (
            <div className="rounded-lg border border-[#E3DDD1] bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs no-print">
              <div className="flex items-center gap-2 font-medium text-[#16243E]">
                {comparison.diff >= 0 ? (
                  <TrendingUp className="w-4 h-4 text-[#166534]" />
                ) : (
                  <TrendingDown className="w-4 h-4 text-[#991B1B]" />
                )}
                <span>
                  مقارنة بالفترة السابقة ({comparison.prev_from} ← {comparison.prev_to}):
                  {' '}<strong>{comparison.current_count}</strong> سجل مقابل <strong>{comparison.previous_count}</strong> سجل سابقاً
                </span>
              </div>
              <div className={`font-mono font-bold tabular-nums ${comparison.diff >= 0 ? 'text-[#166534]' : 'text-[#991B1B]'}`}>
                {comparison.diff > 0 ? `+${comparison.diff}` : comparison.diff}
                {comparison.pct_change !== null ? ` (${comparison.pct_change > 0 ? '+' : ''}${comparison.pct_change}%)` : ''}
              </div>
            </div>
          )}

          <div className="print-only border-b-2 border-[#16243E] pb-3 mb-4">
            <div className="text-xl font-bold">{manifestTitle}</div>
            <div className="text-xs text-gray-600 mt-1">
              نظام السجل الموحد · {periodLabel} · تاريخ الإصدار: {formatDateTimeAr(new Date().toISOString())} · إجمالي السجلات: {displayedRows.length}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 no-print">
            {renderBarChart('التوزيع حسب الجنسية', breakdown.by_nationality, 'nationality', 'الجنسية')}
            {renderBarChart('التوزيع حسب الجهة', breakdown.by_entity, 'entity_name', 'الجهة')}
            {renderBarChart('التوزيع حسب نوع الحدث', breakdown.by_type, 'event_type', 'نوع الحدث')}
            {renderBarChart('التوزيع حسب الحالة / النتيجة', breakdown.by_status, 'status', 'الحالة')}
          </div>

          <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-2 no-print">
              <h3 className="text-sm font-semibold text-[#16243E]">
                {manifestTitle} (<span className="font-mono tabular-nums">{displayedRows.length}</span> سجل)
              </h3>
              {drillFilter && (
                <button
                  type="button"
                  onClick={() => setDrillFilter(null)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#9A3412] bg-[#FFF7ED] px-3 py-1 text-xs font-medium text-[#9A3412] hover:bg-[#FFEDD5] cursor-pointer"
                >
                  <span>تصفية نشطة: {drillFilter.label}</span>
                  <X className="w-3.5 h-3.5" />
                  <span>إلغاء التصفية</span>
                </button>
              )}
            </div>
            {displayedRows.length === 0 ? (
              <div className="py-12 text-center text-sm text-[#6F7785]">لا توجد سجلات تطابق معايير التقرير.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                    <tr>
                      <th className="px-3 py-2.5 font-medium">م</th>
                      <th className="px-3 py-2.5 font-medium">الاسم العربي</th>
                      <th className="px-3 py-2.5 font-medium">الاسم الإنجليزي</th>
                      <th className="px-3 py-2.5 font-medium">رقم الجواز</th>
                      <th className="px-3 py-2.5 font-medium">الجنسية</th>
                      <th className="px-3 py-2.5 font-medium">الجهة</th>
                      <th className="px-3 py-2.5 font-medium">الحدث</th>
                      <th className="px-3 py-2.5 font-medium">التاريخ (ميلادي / هجري)</th>
                      <th className="px-3 py-2.5 font-medium">المرجع / الرحلة</th>
                      <th className="px-3 py-2.5 font-medium">الحالة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3DDD1]">
                    {displayedRows.map((r, i) => {
                      const dd = formatDualDate(r.event_date);
                      return (
                        <tr key={r.id}>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-[#6F7785]">{i + 1}</td>
                          <td className="px-3 py-2.5 font-medium text-[#16243E]">
                            <button type="button" onClick={() => onOpenPerson(r.person_id)} className="hover:underline text-right cursor-pointer">
                              {r.full_name_ar || '—'}
                            </button>
                          </td>
                          <td className="px-3 py-2.5 ltr-inline text-right text-[#525B6B]">{r.full_name_en || '—'}</td>
                          <td className="px-3 py-2.5 font-mono ltr-inline text-right">{r.passport_number || '—'}</td>
                          <td className="px-3 py-2.5">{r.nationality || '—'}</td>
                          <td className="px-3 py-2.5">{r.entity_name || '—'}</td>
                          <td className="px-3 py-2.5">{r.event_type}</td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <div className="font-mono tabular-nums">{dd.gregorian}</div>
                            {dd.hijri && <div className="text-[10px] text-[#6F7785]">{dd.hijri}</div>}
                          </td>
                          <td className="px-3 py-2.5 font-mono ltr-inline text-right">{r.reference_number || r.trip_name || '—'}</td>
                          <td className="px-3 py-2.5">{r.status}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* TAB 2: EXPIRING DOCUMENTS */}
      {activeTab === 'expiring' && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#16243E]">كشف الجوازات والوثائق المنتهية وقريبة الانتهاء</h3>
              <p className="text-xs text-[#6F7785] mt-0.5">مرتب من الأقرب انتهاءً — يشمل المنتهي فعلياً وما ينتهي خلال {warnDays} يوماً.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 no-print">
              <select
                value={warnDays}
                onChange={(e) => {
                  const d = Number(e.target.value);
                  setWarnDays(d);
                  void loadAlerts(d);
                }}
                className="rounded-md border border-[#C9C0AF] bg-white px-2.5 py-1.5 text-xs"
              >
                <option value={30}>خلال 30 يوماً</option>
                <option value={60}>خلال 60 يوماً</option>
                <option value={90}>خلال 90 يوماً</option>
              </select>
              <button
                type="button"
                disabled={exporting || expiringDocs.length === 0}
                onClick={() => void exportExcel('expiring', expiringDocs, `الوثائق_المنتهية_خلال_${warnDays}_يوم`)}
                className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-50 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تصدير Excel</span>
              </button>
            </div>
          </div>

          <div className="print-only px-5 py-3 border-b border-[#16243E] text-xs text-gray-600">
            كشف الوثائق المنتهية والتي تنتهي خلال {warnDays} يوماً · {periodLabel}
          </div>

          {expiringDocs.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#166534]">ممتاز — لا توجد وثائق منتهية أو تنتهي خلال {warnDays} يوماً.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">م</th>
                    <th className="px-4 py-2.5 font-medium">الاسم</th>
                    <th className="px-4 py-2.5 font-medium">نوع الوثيقة</th>
                    <th className="px-4 py-2.5 font-medium">رقم الوثيقة / الجواز</th>
                    <th className="px-4 py-2.5 font-medium">الجنسية</th>
                    <th className="px-4 py-2.5 font-medium">تاريخ الانتهاء (ميلادي / هجري)</th>
                    <th className="px-4 py-2.5 font-medium">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {expiringDocs.map((doc, idx) => {
                    const dd = formatDualDate(doc.passport_expiry);
                    const isExp = doc.expiry_state === 'expired';
                    return (
                      <tr key={`${doc.person_id}-${doc.passport_number}-${idx}`} className={isExp ? 'bg-[#FEF2F2]/50' : 'bg-[#FFF7ED]/40'}>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[#6F7785]">{idx + 1}</td>
                        <td className="px-4 py-2.5 font-semibold text-[#16243E]">
                          <button type="button" onClick={() => onOpenPerson(doc.person_id)} className="hover:underline cursor-pointer">
                            {doc.full_name_ar || doc.full_name_en || '—'}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 text-[#525B6B]">{doc.doc_type || 'جواز'}</td>
                        <td className="px-4 py-2.5 font-mono ltr-inline text-right">{doc.passport_number || '—'}</td>
                        <td className="px-4 py-2.5">{doc.nationality || '—'}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <div className="font-mono tabular-nums">{dd.gregorian}</div>
                          {dd.hijri && <div className="text-[10px] text-[#6F7785]">{dd.hijri}</div>}
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${isExp ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]' : 'border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]'}`}>
                            {doc.days_left < 0
                              ? `منتهية منذ ${Math.abs(doc.days_left)} يوم`
                              : doc.days_left === 0
                                ? 'تنتهي اليوم'
                                : `تنتهي خلال ${doc.days_left} يوم`}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: HELD & IN-PROGRESS EVENTS */}
      {activeTab === 'pending' && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#16243E]">كشف الأحداث المحتجزة وقيد المتابعة</h3>
              <p className="text-xs text-[#6F7785] mt-0.5">يُظهر أولاً الحالات المحتجزة ثم المعاملات الجارية أو قيد المتابعة.</p>
            </div>
            <button
              type="button"
              disabled={exporting || pendingEvents.length === 0}
              onClick={() => void exportExcel('events', pendingEvents, 'كشف_المحتجزة_وقيد_المتابعة')}
              className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-50 cursor-pointer no-print"
            >
              <Download className="w-3.5 h-3.5" />
              <span>تصدير Excel</span>
            </button>
          </div>

          <div className="print-only px-5 py-3 border-b border-[#16243E] text-xs text-gray-600">
            كشف الأحداث المحتجزة وقيد المتابعة · {periodLabel}
          </div>

          {pendingEvents.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#166534]">لا توجد أحداث محتجزة أو قيد المتابعة حالياً.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-3 py-2.5 font-medium">م</th>
                    <th className="px-3 py-2.5 font-medium">الاسم</th>
                    <th className="px-3 py-2.5 font-medium">رقم الجواز</th>
                    <th className="px-3 py-2.5 font-medium">نوع الحدث</th>
                    <th className="px-3 py-2.5 font-medium">الجهة</th>
                    <th className="px-3 py-2.5 font-medium">التاريخ (ميلادي / هجري)</th>
                    <th className="px-3 py-2.5 font-medium">المرجع</th>
                    <th className="px-3 py-2.5 font-medium">الحالة</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {pendingEvents.map((r, i) => {
                    const dd = formatDualDate(r.event_date);
                    const isHeld = r.status === 'محتجز' || r.status === 'محتجزة';
                    return (
                      <tr key={r.id} className={isHeld ? 'bg-[#FEF2F2]/50' : ''}>
                        <td className="px-3 py-2.5 font-mono tabular-nums text-[#6F7785]">{i + 1}</td>
                        <td className="px-3 py-2.5 font-semibold text-[#16243E]">
                          <button type="button" onClick={() => onOpenPerson(r.person_id)} className="hover:underline cursor-pointer">
                            {r.full_name_ar || r.full_name_en || '—'}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 font-mono ltr-inline text-right">{r.passport_number || '—'}</td>
                        <td className="px-3 py-2.5">{r.event_type}</td>
                        <td className="px-3 py-2.5">{r.entity_name || '—'}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <div className="font-mono tabular-nums">{dd.gregorian}</div>
                          {dd.hijri && <div className="text-[10px] text-[#6F7785]">{dd.hijri}</div>}
                        </td>
                        <td className="px-3 py-2.5 font-mono ltr-inline text-right">{r.reference_number || '—'}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex rounded border px-2 py-0.5 text-[11px] font-semibold ${isHeld ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]' : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'}`}>
                            {r.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
