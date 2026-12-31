import React, {useEffect, useState} from 'react';
import {Download, Printer, Filter} from 'lucide-react';
import {apiRequest, downloadFileWithProgress} from '../lib/api.ts';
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

interface ReportsViewProps {
  onOpenPerson: (personId: string) => void;
}

export function ReportsView({onOpenPerson}: ReportsViewProps) {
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
  }>({by_nationality: {}, by_entity: {}, by_type: {}});
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<TransferProgressEvent | null>(null);

  const runReport = async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);
    if (entityName) params.set('entity_id', entityName);
    if (nationality) params.set('nationality', nationality);
    if (eventType) params.set('event_type', eventType);
    if (status) params.set('status', status);
    if (tripName) params.set('trip_name', tripName);

    try {
      const res = await apiRequest<{
        rows: ReportRow[];
        breakdown: {by_nationality: Record<string, number>; by_entity: Record<string, number>; by_type: Record<string, number>};
      }>(`/api/reports/query?${params.toString()}`);
      setRows(res.rows);
      setBreakdown(res.breakdown);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    apiRequest<{entities: Entity[]}>('/api/entities')
      .then((res) => setEntities(res.entities))
      .catch(() => undefined);
    void runReport();
  }, []);

  const exportExcel = async () => {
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
      const safeName = `${manifestTitle.replace(/\s+/g, '_')}.xlsx`;
      await downloadFileWithProgress('/api/reports/export-excel', {
        method: 'POST',
        body: {rows, title: manifestTitle},
        filename: safeName,
        label: `تصدير Excel: ${manifestTitle}`,
        kind: 'download',
        onProgress: (ev) => setExportProgress(ev),
      });
    } finally {
      setExporting(false);
    }
  };

  const renderBarChart = (title: string, data: Record<string, number>) => {
    const entries = Object.entries(data).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const maxVal = Math.max(1, ...entries.map(([, v]) => v));
    return (
      <div className="rounded-lg border border-[#E3DDD1] bg-white p-4">
        <div className="text-xs font-semibold text-[#16243E] mb-3">{title}</div>
        {entries.length === 0 ? (
          <div className="text-xs text-[#6F7785]">لا توجد بيانات</div>
        ) : (
          <div className="space-y-2.5">
            {entries.map(([k, v]) => (
              <div key={k} className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#16243E] truncate">{k}</span>
                  <span className="font-mono tabular-nums text-[#525B6B]">{v}</span>
                </div>
                <div className="h-2 rounded-full bg-[#EFEAE0] overflow-hidden">
                  <div className="h-full bg-[#16243E] rounded-full" style={{width: `${(v / maxVal) * 100}%`}} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 print-page">
      {/* Filters */}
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
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting || rows.length === 0}
              onClick={() => void exportExcel()}
              className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-50 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exporting ? 'جارٍ التصدير...' : 'تصدير Excel'}</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة / PDF</span>
            </button>
          </div>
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

        <button type="submit" disabled={loading} className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer">
          {loading ? 'جارٍ التحديث...' : 'تطبيق الفلاتر'}
        </button>

        {exportProgress && (exporting || exportProgress.status === 'done' || exportProgress.status === 'error') && (
          <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/70 px-4 py-3">
            <ProgressBar
              percent={exportProgress.progress}
              label={`تصدير كشف Excel: ${manifestTitle}`}
              detail={exportProgress.detail}
              loaded={exportProgress.loaded}
              total={exportProgress.total}
              tone={exportProgress.status === 'done' ? 'green' : exportProgress.status === 'error' ? 'red' : 'navy'}
            />
          </div>
        )}
      </form>

      {/* Print Header */}
      <div className="print-only border-b-2 border-[#16243E] pb-3 mb-4">
        <div className="text-xl font-bold">{manifestTitle}</div>
        <div className="text-xs text-gray-600 mt-1">
          نظام السجل الموحد · تاريخ الإصدار: {formatDateTimeAr(new Date().toISOString())} · إجمالي السجلات: {rows.length}
        </div>
      </div>

      {/* Breakdown Bars */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 no-print">
        {renderBarChart('التوزيع حسب الجنسية', breakdown.by_nationality)}
        {renderBarChart('التوزيع حسب الجهة', breakdown.by_entity)}
        {renderBarChart('التوزيع حسب نوع الحدث', breakdown.by_type)}
      </div>

      {/* Printable Table */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center justify-between no-print">
          <h3 className="text-sm font-semibold text-[#16243E]">
            {manifestTitle} (<span className="font-mono tabular-nums">{rows.length}</span> سجل)
          </h3>
        </div>
        {rows.length === 0 ? (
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
                  <th className="px-3 py-2.5 font-medium">التاريخ</th>
                  <th className="px-3 py-2.5 font-medium">المرجع / الرحلة</th>
                  <th className="px-3 py-2.5 font-medium">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {rows.map((r, i) => (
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
                    <td className="px-3 py-2.5 font-mono tabular-nums whitespace-nowrap">{r.event_date}</td>
                    <td className="px-3 py-2.5 font-mono ltr-inline text-right">{r.reference_number || r.trip_name || '—'}</td>
                    <td className="px-3 py-2.5">{r.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
