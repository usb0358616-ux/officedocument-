import React, {useEffect, useState} from 'react';
import {Search, Printer, ArrowRight, FileText, Paperclip, FolderArchive, AlertTriangle, Calendar, Download, Upload} from 'lucide-react';
import {apiRequest, apiUploadWithProgress, buildAuthedFileUrl, downloadFileWithProgress} from '../lib/api.ts';
import type {TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {formatDateTimeAr, formatFileSize, formatRawStatus, type Entity, type Person, type RegistryEvent, type Attachment, type RawItem} from '../types.ts';

interface SearchResultPerson {
  person: Person;
  match_type: string;
  match_warning: string | null;
  score: number;
}

interface SearchAndDossierViewProps {
  selectedPersonId: string | null;
  onSelectPerson: (id: string | null) => void;
  onOpenRawReview: (rawItemId: string) => void;
}

export function SearchAndDossierView({
  selectedPersonId,
  onSelectPerson,
  onOpenRawReview,
}: SearchAndDossierViewProps) {
  const [query, setQuery] = useState('');
  const [nationality, setNationality] = useState('');
  const [entityId, setEntityId] = useState('');
  const [reference, setReference] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [entities, setEntities] = useState<Entity[]>([]);

  const [searching, setSearching] = useState(false);
  const [persons, setPersons] = useState<SearchResultPerson[]>([]);
  const [events, setEvents] = useState<RegistryEvent[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const [dossier, setDossier] = useState<{
    person: Person;
    events: RegistryEvent[];
    attachments: Attachment[];
    raw_sources: RawItem[];
  } | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [attUploading, setAttUploading] = useState(false);
  const [attProgress, setAttProgress] = useState<TransferProgressEvent | null>(null);
  const [attMsg, setAttMsg] = useState('');

  const reloadDossier = () => {
    if (!selectedPersonId) return;
    apiRequest<{
      person: Person;
      events: RegistryEvent[];
      attachments: Attachment[];
      raw_sources: RawItem[];
    }>(`/api/persons/${selectedPersonId}`)
      .then((res) => setDossier(res))
      .catch(() => setDossier(null));
  };

  const handleDossierFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedPersonId) return;
    setAttUploading(true);
    setAttMsg('');
    const form = new FormData();
    form.append('files', file);
    form.append('person_id', selectedPersonId);
    form.append('attachment_title', file.name);
    form.append('sender_entity_name', 'مرفق ملف شخص');
    form.append('auto_process', 'false');
    try {
      await apiUploadWithProgress('/api/raw-items/upload', form, {
        label: `رفع مرفق: ${file.name}`,
        kind: 'upload',
        totalBytes: file.size,
        processingDetail: 'جارٍ حفظ الملف في مخزن الخام وربطه بالشخص...',
        doneDetail: 'تم حفظ المرفق وربطه بالملف',
        onProgress: (ev) => setAttProgress(ev),
      });
      setAttMsg(`تم حفظ «${file.name}» في مخزن الخام وربطه بهذا الملف بنجاح.`);
      reloadDossier();
    } catch (err) {
      setAttMsg(err instanceof Error ? err.message : 'فشل رفع المرفق');
    } finally {
      setAttUploading(false);
      e.target.value = '';
    }
  };

  useEffect(() => {
    apiRequest<{entities: Entity[]}>('/api/entities')
      .then((res) => setEntities(res.entities))
      .catch(() => undefined);
    void runSearch('');
  }, []);

  useEffect(() => {
    if (!selectedPersonId) {
      setDossier(null);
      return;
    }
    setDossierLoading(true);
    apiRequest<{
      person: Person;
      events: RegistryEvent[];
      attachments: Attachment[];
      raw_sources: RawItem[];
    }>(`/api/persons/${selectedPersonId}`)
      .then((res) => setDossier(res))
      .catch(() => setDossier(null))
      .finally(() => setDossierLoading(false));
  }, [selectedPersonId]);

  const runSearch = async (overrideQ?: string) => {
    setSearching(true);
    const params = new URLSearchParams();
    const qVal = overrideQ !== undefined ? overrideQ : query;
    if (qVal.trim()) params.set('q', qVal.trim());
    if (nationality.trim()) params.set('nationality', nationality.trim());
    if (entityId) params.set('entity_id', entityId);
    if (reference.trim()) params.set('reference', reference.trim());
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);

    try {
      const res = await apiRequest<{persons: SearchResultPerson[]; events: RegistryEvent[]}>(
        `/api/search?${params.toString()}`
      );
      setPersons(res.persons);
      setEvents(res.events);
      setHasSearched(true);
    } finally {
      setSearching(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch();
  };

  const matchTypeLabel = (t: string): string => {
    switch (t) {
      case 'passport_exact': return 'تطابق رقم جواز';
      case 'passport_partial': return 'جزء من رقم جواز';
      case 'passport_lookalike': return 'تشابه حرف/رقم جواز';
      case 'name_ar': return 'الاسم العربي';
      case 'name_en_exact': return 'الاسم الإنجليزي';
      case 'name_en_variant': return 'تنويعة اسم إنجليزي';
      case 'nationality': return 'الجنسية';
      case 'event_link': return 'مرجع أو جهة حدث';
      default: return 'سجل';
    }
  };

  // ---------- Person Dossier View ----------
  if (selectedPersonId) {
    if (dossierLoading) {
      return <div className="py-16 text-center text-sm text-[#525B6B]">جارٍ تحميل ملف الشخص...</div>;
    }
    if (!dossier) {
      return (
        <div className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] p-6 text-sm text-[#991B1B]">
          تعذر العثور على ملف الشخص المطلوب.
          <button type="button" onClick={() => onSelectPerson(null)} className="mr-3 underline cursor-pointer">
            العودة إلى البحث
          </button>
        </div>
      );
    }

    const {person, events: pEvents, attachments, raw_sources} = dossier;
    return (
      <div className="space-y-6 print-page">
        <div className="flex flex-wrap items-center justify-between gap-3 no-print">
          <button
            type="button"
            onClick={() => onSelectPerson(null)}
            className="flex items-center gap-1.5 text-sm font-medium text-[#525B6B] hover:text-[#16243E] cursor-pointer"
          >
            <ArrowRight className="w-4 h-4" />
            <span>العودة إلى نتائج البحث</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="flex items-center gap-2 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة ملف الشخص كاملاً</span>
          </button>
        </div>

        {/* Print Header */}
        <div className="print-only border-b-2 border-[#16243E] pb-3 mb-4">
          <div className="text-lg font-bold">نظام السجل الموحد — بطاقة ملف شخص كامل</div>
          <div className="text-xs text-gray-600">تاريخ الطباعة: {formatDateTimeAr(new Date().toISOString())}</div>
        </div>

        {/* Profile Card */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#E3DDD1]">
            <div>
              <h1 className="text-2xl font-bold text-[#16243E]">{person.full_name_ar || person.full_name_en}</h1>
              {person.full_name_en && (
                <div className="mt-1 text-sm text-[#525B6B] ltr-inline text-right">{person.full_name_en}</div>
              )}
              {person.full_name_ar_original && person.full_name_ar_original !== person.full_name_ar && (
                <div className="mt-1 text-xs text-[#6F7785]">
                  الصيغة الأصلية كما وردت في الخام: {person.full_name_ar_original}
                </div>
              )}
            </div>
            <div className="text-xs text-[#6F7785] space-y-1 text-left">
              <div className="font-mono ltr-inline">ID: {person.id.slice(0, 8)}...</div>
              <div>أُنشئ بواسطة جهاز: {person.device_name}</div>
              <div className="tabular-nums">آخر تعديل: {formatDateTimeAr(person.updated_at)}</div>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-5">
            <div>
              <div className="text-xs text-[#6F7785]">رقم الجواز</div>
              <div className="mt-1 text-sm font-semibold font-mono ltr-inline text-right text-[#16243E]">
                {person.passport_number || '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">الجنسية</div>
              <div className="mt-1 text-sm font-medium text-[#16243E]">{person.nationality || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">تاريخ الميلاد</div>
              <div className="mt-1 text-sm font-mono tabular-nums text-[#16243E]">{person.date_of_birth || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">الجنس</div>
              <div className="mt-1 text-sm text-[#16243E]">{person.gender || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">انتهاء الجواز</div>
              <div className="mt-1 text-sm font-mono tabular-nums text-[#16243E]">{person.passport_expiry || '—'}</div>
            </div>
          </div>

          {person.notes && (
            <div className="mt-5 pt-4 border-t border-[#E3DDD1] text-sm text-[#525B6B]">
              <span className="font-medium text-[#16243E]">ملاحظات: </span>
              {person.notes}
            </div>
          )}
        </section>

        {/* Events Timeline */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white">
          <div className="px-6 py-4 border-b border-[#E3DDD1] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#16243E] flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              <span>سجل الأحداث المرتبة بالتاريخ ({pEvents.length})</span>
            </h2>
          </div>
          {pEvents.length === 0 ? (
            <div className="px-6 py-8 text-xs text-[#6F7785] text-center">لا توجد أحداث مسجلة لهذا الشخص.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-5 py-3 font-medium">التاريخ</th>
                    <th className="px-5 py-3 font-medium">نوع الحدث</th>
                    <th className="px-5 py-3 font-medium">الجهة</th>
                    <th className="px-5 py-3 font-medium">المرجع / المحضر</th>
                    <th className="px-5 py-3 font-medium">الحالة</th>
                    <th className="px-5 py-3 font-medium">التفاصيل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {pEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#F7F4EE]/50">
                      <td className="px-5 py-3 font-mono tabular-nums whitespace-nowrap">{ev.event_date}</td>
                      <td className="px-5 py-3 font-medium text-[#16243E]">{ev.event_type}</td>
                      <td className="px-5 py-3 text-[#525B6B]">{ev.entity_name || '—'}</td>
                      <td className="px-5 py-3 font-mono ltr-inline text-right text-[#525B6B]">{ev.reference_number || '—'}</td>
                      <td className="px-5 py-3 text-xs text-[#16243E]">{ev.status}</td>
                      <td className="px-5 py-3 text-xs text-[#525B6B] max-w-xs">{ev.description || ev.trip_name || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Attachments & Raw Source Files */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-lg border border-[#E3DDD1] bg-white">
            <div className="px-5 py-4 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#16243E] flex items-center gap-2">
                <Paperclip className="w-4 h-4" />
                <span>المرفقات المرتبطة ({attachments.length})</span>
              </h2>
              <label className="flex items-center gap-1.5 rounded border border-[#16243E] px-2.5 py-1 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer no-print">
                <Upload className="w-3.5 h-3.5" />
                <span>{attUploading ? 'جارٍ الرفع...' : 'رفع مرفق جديد'}</span>
                <input
                  type="file"
                  disabled={attUploading}
                  onChange={(e) => void handleDossierFileUpload(e)}
                  className="hidden"
                />
              </label>
            </div>
            {(attProgress && (attUploading || attProgress.status === 'done' || attProgress.status === 'error')) && (
              <div className="px-5 py-3 border-b border-[#E3DDD1] bg-[#F7F4EE]/70 no-print">
                <ProgressBar
                  percent={attProgress.progress}
                  label="رفع مرفق للملف"
                  detail={attProgress.detail}
                  loaded={attProgress.loaded}
                  total={attProgress.total}
                  tone={attProgress.status === 'done' ? 'green' : attProgress.status === 'error' ? 'red' : 'navy'}
                  size="sm"
                />
              </div>
            )}
            {attMsg && (
              <div className="px-5 py-2 border-b border-[#E3DDD1] text-xs text-[#166534] bg-[#ECFDF3] no-print">
                {attMsg}
              </div>
            )}
            {attachments.length === 0 ? (
              <div className="px-5 py-8 text-xs text-[#6F7785] text-center">لا توجد مرفقات.</div>
            ) : (
              <div className="divide-y divide-[#E3DDD1]">
                {attachments.map((att) => (
                  <div key={att.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#16243E] truncate">{att.title}</div>
                      <div className="text-xs text-[#6F7785] mt-0.5">
                        {att.file_type}
                        {att.received_at && ` · ${formatDateTimeAr(att.received_at)}`}
                      </div>
                    </div>
                    {att.raw_item_id && (
                      <div className="flex items-center gap-3 no-print">
                        <button
                          type="button"
                          onClick={() =>
                            void downloadFileWithProgress(`/api/raw-items/${att.raw_item_id}/file`, {
                              label: `تنزيل المرفق: ${att.title}`,
                              filename: att.original_filename || att.title,
                              kind: 'download',
                            })
                          }
                          className="flex items-center gap-1 text-xs font-medium text-[#16243E] hover:underline whitespace-nowrap cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>تنزيل</span>
                        </button>
                        <a
                          href={buildAuthedFileUrl(`/api/raw-items/${att.raw_item_id}/file`)}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-medium text-[#525B6B] underline whitespace-nowrap"
                        >
                          عرض الأصل
                        </a>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-lg border border-[#E3DDD1] bg-white">
            <div className="px-5 py-4 border-b border-[#E3DDD1]">
              <h2 className="text-sm font-semibold text-[#16243E] flex items-center gap-2">
                <FolderArchive className="w-4 h-4" />
                <span>الملفات الخام المصدر ({raw_sources.length})</span>
              </h2>
            </div>
            {raw_sources.length === 0 ? (
              <div className="px-5 py-8 text-xs text-[#6F7785] text-center">تم إدخال هذا الملف يدوياً بدون ملف خام مصدر.</div>
            ) : (
              <div className="divide-y divide-[#E3DDD1]">
                {raw_sources.map((rf) => {
                  const st = formatRawStatus(rf.status);
                  return (
                    <div key={rf.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[#16243E] truncate">{rf.original_filename}</div>
                        <div className="text-xs text-[#6F7785] mt-0.5 font-mono ltr-inline text-right">
                          {rf.relative_path} · {formatFileSize(rf.file_size)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenRawReview(rf.id)}
                        className={`text-[11px] border px-2 py-0.5 rounded whitespace-nowrap cursor-pointer no-print ${st.cls}`}
                      >
                        {st.label}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }

  // ---------- Search View ----------
  return (
    <div className="space-y-6">
      <form onSubmit={handleSubmit} className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6F7785] absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ابحث بالاسم العربي أو الإنجليزي، رقم الجواز، الجنسية، الجهة، أو رقم المحضر..."
              className="w-full rounded-md border border-[#C9C0AF] bg-[#F7F4EE]/50 pr-10 pl-3 py-2.5 text-sm text-[#16243E] placeholder:text-[#6F7785] focus:bg-white focus:border-[#16243E]"
            />
          </div>
          <button
            type="submit"
            disabled={searching}
            className="rounded-md bg-[#16243E] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#0F1A2E] transition-colors whitespace-nowrap cursor-pointer"
          >
            {searching ? 'جارٍ البحث...' : 'بحث'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-1">
          <input
            type="text"
            value={nationality}
            onChange={(e) => setNationality(e.target.value)}
            placeholder="تصفية بالجنسية"
            className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs text-[#16243E] bg-white"
          />
          <select
            value={entityId}
            onChange={(e) => setEntityId(e.target.value)}
            className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs text-[#16243E] bg-white"
          >
            <option value="">كل الجهات</option>
            {entities.map((en) => (
              <option key={en.id} value={en.id}>
                {en.name}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="رقم المرجع أو المحضر"
            className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs text-[#16243E] bg-white"
          />
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs text-[#16243E] bg-white"
            aria-label="من تاريخ"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-md border border-[#E3DDD1] px-3 py-2 text-xs text-[#16243E] bg-white"
            aria-label="إلى تاريخ"
          />
        </div>

        <p className="text-[11px] text-[#6F7785]">
          يتجاهل البحث الهمزات والتاء المربوطة والألف المقصورة والمسافات الزائدة والشرطات في رقم الجواز. يعرض اختلافات الاسم الإنجليزي (مثل Mohamed / Mohammed / Muhammad) وتشابه O/0 وI/1 مع تنبيه واضح دون دمج السجلات أبداً.
        </p>
      </form>

      {/* Person Results */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#16243E]">
            نتائج ملفات الأشخاص (<span className="font-mono tabular-nums">{persons.length}</span>)
          </h3>
        </div>
        {!hasSearched ? (
          <div className="px-5 py-10 text-center text-xs text-[#6F7785]">جارٍ تحميل السجلات...</div>
        ) : persons.length === 0 ? (
          <div className="px-5 py-12 text-center text-sm text-[#6F7785]">
            لا توجد ملفات مطابقة لمعايير البحث الحالية.
          </div>
        ) : (
          <div className="divide-y divide-[#E3DDD1]">
            {persons.map(({person: p, match_type, match_warning}) => (
              <div key={p.id} className="px-5 py-4 hover:bg-[#F7F4EE]/60 transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectPerson(p.id)}
                      className="text-base font-semibold text-[#16243E] hover:underline text-right cursor-pointer"
                    >
                      {p.full_name_ar || p.full_name_en}
                    </button>
                    {p.full_name_en && p.full_name_ar && (
                      <span className="mr-3 text-xs text-[#525B6B] ltr-inline">{p.full_name_en}</span>
                    )}
                    <div className="mt-1 text-xs text-[#525B6B] flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-mono ltr-inline">{p.passport_number || 'بدون جواز'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{p.nationality || 'جنسية غير محددة'}</span>
                      {p.date_of_birth && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">ميلاد {p.date_of_birth}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{p.events_count || 0} حدث</span>
                      {query && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#16243E]">{matchTypeLabel(match_type)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectPerson(p.id)}
                    className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] whitespace-nowrap cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>فتح الملف</span>
                  </button>
                </div>

                {match_warning && (
                  <div className="mt-2.5 flex items-center gap-2 rounded-md border border-[#FED7AA] bg-[#FFF7ED] px-3 py-2 text-xs text-[#9A3412]">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{match_warning}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Matching Events */}
      {events.length > 0 && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1]">
            <h3 className="text-sm font-semibold text-[#16243E]">
              الأحداث المطابقة (<span className="font-mono tabular-nums">{events.length}</span>)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">التاريخ</th>
                  <th className="px-4 py-2.5 font-medium">الشخص</th>
                  <th className="px-4 py-2.5 font-medium">الحدث</th>
                  <th className="px-4 py-2.5 font-medium">الجهة</th>
                  <th className="px-4 py-2.5 font-medium">المرجع / المحضر</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {events.slice(0, 20).map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#F7F4EE]/50">
                    <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{ev.event_date}</td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={() => onSelectPerson(ev.person_id)}
                        className="font-medium text-[#16243E] hover:underline cursor-pointer"
                      >
                        {ev.full_name_ar || ev.full_name_en}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-[#525B6B]">{ev.event_type}</td>
                    <td className="px-4 py-2.5 text-[#525B6B]">{ev.entity_name || '—'}</td>
                    <td className="px-4 py-2.5 font-mono ltr-inline text-right text-[#525B6B]">{ev.reference_number || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
