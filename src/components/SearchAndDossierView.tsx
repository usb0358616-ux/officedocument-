import React, {useEffect, useState} from 'react';
import {Search, Printer, ArrowRight, FileText, Paperclip, FolderArchive, AlertTriangle, Calendar, Download, Upload, Plus, Trash2, CreditCard, Building2, FileSignature, Pencil} from 'lucide-react';
import {apiRequest, apiUploadWithProgress, buildAuthedFileUrl, downloadFileWithProgress} from '../lib/api.ts';
import type {TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {RecordDetailModal, type DetailModalTarget} from './RecordDetailModal.tsx';
import {formatDateTimeAr, formatFileSize, formatRawStatus, type AuthUser, type Entity, type MemoRecord, type Person, type PersonDocument, type RegistryEvent, type Attachment, type RawItem} from '../types.ts';
import {formatDualDate, getExpiryStatus} from '../lib/dateHijri.ts';

interface SearchResultPerson {
  person: Person;
  match_type: string;
  match_warning: string | null;
  score: number;
}

interface SearchAndDossierViewProps {
  user?: AuthUser;
  selectedPersonId: string | null;
  initialSearch?: {q: string; nonce: number} | null;
  onSelectPerson: (id: string | null) => void;
  onOpenRawReview: (rawItemId: string) => void;
  onDataChanged?: () => void;
}

export function SearchAndDossierView({
  user,
  selectedPersonId,
  initialSearch,
  onSelectPerson,
  onOpenRawReview,
  onDataChanged,
}: SearchAndDossierViewProps) {
  const canWrite = user?.role === 'admin' || user?.role === 'data_entry';
  const isAdmin = user?.role === 'admin';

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
  const [memos, setMemos] = useState<MemoRecord[]>([]);
  const [matchedEntities, setMatchedEntities] = useState<Entity[]>([]);
  const [matchedRaw, setMatchedRaw] = useState<RawItem[]>([]);
  const [matchedAttachments, setMatchedAttachments] = useState<Attachment[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [detailTarget, setDetailTarget] = useState<DetailModalTarget | null>(null);

  const [dossier, setDossier] = useState<{
    person: Person;
    events: RegistryEvent[];
    documents?: PersonDocument[];
    attachments: Attachment[];
    raw_sources: RawItem[];
    memos?: MemoRecord[];
  } | null>(null);
  const [dossierLoading, setDossierLoading] = useState(false);
  const [attUploading, setAttUploading] = useState(false);
  const [attProgress, setAttProgress] = useState<TransferProgressEvent | null>(null);
  const [attMsg, setAttMsg] = useState('');

  const [showAddDoc, setShowAddDoc] = useState(false);
  const [docForm, setDocForm] = useState({
    doc_type: 'جواز سفر',
    doc_number: '',
    issuing_authority: '',
    issue_date: '',
    expiry_date: '',
    notes: '',
  });
  const [docMsg, setDocMsg] = useState<{type: 'ok' | 'err'; text: string} | null>(null);
  const [docSaving, setDocSaving] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);

  const reloadDossier = () => {
    if (!selectedPersonId) return;
    apiRequest<{
      person: Person;
      events: RegistryEvent[];
      documents?: PersonDocument[];
      attachments: Attachment[];
      raw_sources: RawItem[];
      memos?: MemoRecord[];
    }>(`/api/persons/${selectedPersonId}`)
      .then((res) => setDossier(res))
      .catch(() => setDossier(null));
  };

  const handleAddDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPersonId || !docForm.doc_number.trim()) return;
    setDocSaving(true);
    setDocMsg(null);
    try {
      await apiRequest(`/api/persons/${selectedPersonId}/documents`, {
        method: 'POST',
        body: JSON.stringify(docForm),
      });
      setDocForm({doc_type: 'جواز سفر', doc_number: '', issuing_authority: '', issue_date: '', expiry_date: '', notes: ''});
      setShowAddDoc(false);
      setDocMsg({type: 'ok', text: 'تمت إضافة الوثيقة إلى ملف الشخص بنجاح.'});
      reloadDossier();
    } catch (err) {
      setDocMsg({type: 'err', text: err instanceof Error ? err.message : 'تعذر إضافة الوثيقة'});
    } finally {
      setDocSaving(false);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    setDocMsg(null);
    try {
      await apiRequest(`/api/documents/${docId}`, {method: 'DELETE'});
      setDocMsg({type: 'ok', text: 'تم حذف الوثيقة من ملف الشخص.'});
      reloadDossier();
    } catch (err) {
      setDocMsg({type: 'err', text: err instanceof Error ? err.message : 'تعذر حذف الوثيقة'});
    }
  };

  const handleMovePersonToTrash = async () => {
    if (!selectedPersonId) return;
    try {
      await apiRequest(`/api/persons/${selectedPersonId}`, {method: 'DELETE'});
      setConfirmTrash(false);
      onSelectPerson(null);
      void runSearch();
    } catch (err) {
      setDocMsg({type: 'err', text: err instanceof Error ? err.message : 'تعذر نقل الملف إلى سلة المحذوفات'});
    }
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
    if (initialSearch) {
      setQuery(initialSearch.q);
      void runSearch(initialSearch.q);
    } else {
      void runSearch('');
    }
  }, []);

  useEffect(() => {
    if (!initialSearch) return;
    setQuery(initialSearch.q);
    void runSearch(initialSearch.q);
  }, [initialSearch?.nonce]);

  useEffect(() => {
    if (!selectedPersonId) {
      setDossier(null);
      return;
    }
    setDossierLoading(true);
    setConfirmTrash(false);
    setDocMsg(null);
    setShowAddDoc(false);
    apiRequest<{
      person: Person;
      events: RegistryEvent[];
      documents?: PersonDocument[];
      attachments: Attachment[];
      raw_sources: RawItem[];
      memos?: MemoRecord[];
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
      const res = await apiRequest<{
        persons: SearchResultPerson[];
        events: RegistryEvent[];
        memos?: MemoRecord[];
        entities?: Entity[];
        raw_items?: RawItem[];
        attachments?: Attachment[];
      }>(`/api/search?${params.toString()}`);
      setPersons(res.persons || []);
      setEvents(res.events || []);
      setMemos(res.memos || []);
      setMatchedEntities(res.entities || []);
      setMatchedRaw(res.raw_items || []);
      setMatchedAttachments(res.attachments || []);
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

    const {person, events: pEvents, documents = [], attachments, raw_sources, memos: pMemos = []} = dossier;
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
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <button
                type="button"
                onClick={() => setDetailTarget({kind: 'person', id: person.id, record: person})}
                className="flex items-center gap-1.5 rounded-md border border-[#16243E] bg-white px-3 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>تعديل بيانات الشخص</span>
              </button>
            )}
            {isAdmin && (
              confirmTrash ? (
                <div className="flex items-center gap-2 rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-1.5 text-xs">
                  <span className="text-[#991B1B] font-medium">نقل الملف إلى سلة المحذوفات؟</span>
                  <button
                    type="button"
                    onClick={() => void handleMovePersonToTrash()}
                    className="rounded bg-[#991B1B] px-2.5 py-1 text-white font-medium cursor-pointer"
                  >
                    تأكيد النقل
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmTrash(false)}
                    className="rounded border border-[#C9C0AF] bg-white px-2.5 py-1 text-[#525B6B] cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmTrash(true)}
                  className="flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-white px-3 py-2 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>نقل إلى سلة المحذوفات</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="flex items-center gap-2 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة ملف الشخص كاملاً</span>
            </button>
          </div>
        </div>

        {/* Print Header */}
        <div className="print-only border-b-2 border-[#16243E] pb-3 mb-4">
          <div className="text-lg font-bold">نظام السجل الموحد — بطاقة ملف شخص كامل</div>
          <div className="text-xs text-gray-600">تاريخ الطباعة: {formatDateTimeAr(new Date().toISOString())}</div>
        </div>

        {/* Passport Expiry Alert Banner */}
        {(() => {
          const exp = getExpiryStatus(person.passport_expiry, 30);
          if (exp.state !== 'expired' && exp.state !== 'expiring_soon') return null;
          return (
            <div className={`rounded-lg border px-4 py-3 text-sm font-medium flex flex-wrap items-center justify-between gap-2 ${exp.badgeCls}`}>
              <span>
                تنبيه وثيقة: جواز السفر ({person.passport_number || 'بدون رقم'}) — <strong>{exp.label}</strong>
              </span>
              <span className="font-mono text-xs tabular-nums">
                {formatDualDate(person.passport_expiry).gregorian} · {formatDualDate(person.passport_expiry).hijri}
              </span>
            </div>
          );
        })()}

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
              <div className="mt-1 text-sm font-mono tabular-nums text-[#16243E]">{formatDualDate(person.date_of_birth).gregorian}</div>
              {formatDualDate(person.date_of_birth).hijri && (
                <div className="text-[11px] text-[#6F7785] mt-0.5">{formatDualDate(person.date_of_birth).hijri}</div>
              )}
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">الجنس</div>
              <div className="mt-1 text-sm text-[#16243E]">{person.gender || '—'}</div>
            </div>
            <div>
              <div className="text-xs text-[#6F7785]">انتهاء الجواز</div>
              <div className="mt-1 text-sm font-mono tabular-nums text-[#16243E]">{formatDualDate(person.passport_expiry).gregorian}</div>
              {formatDualDate(person.passport_expiry).hijri && (
                <div className="text-[11px] text-[#6F7785] mt-0.5">{formatDualDate(person.passport_expiry).hijri}</div>
              )}
              {(() => {
                const exp = getExpiryStatus(person.passport_expiry, 30);
                if (exp.state === 'none' || exp.state === 'valid') return null;
                return (
                  <span className={`inline-block mt-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${exp.badgeCls}`}>
                    {exp.label}
                  </span>
                );
              })()}
            </div>
          </div>

          {(person.place_of_birth || person.occupation || person.phone) && (
            <div className="mt-5 pt-4 border-t border-[#E3DDD1] grid grid-cols-1 sm:grid-cols-3 gap-5">
              <div>
                <div className="text-xs text-[#6F7785]">محل الميلاد</div>
                <div className="mt-1 text-sm text-[#16243E]">{person.place_of_birth || '—'}</div>
              </div>
              <div>
                <div className="text-xs text-[#6F7785]">المهنة</div>
                <div className="mt-1 text-sm text-[#16243E]">{person.occupation || '—'}</div>
              </div>
              <div>
                <div className="text-xs text-[#6F7785]">رقم الهاتف</div>
                <div className="mt-1 text-sm font-mono ltr-inline text-right text-[#16243E]">{person.phone || '—'}</div>
              </div>
            </div>
          )}

          {person.notes && (
            <div className="mt-5 pt-4 border-t border-[#E3DDD1] text-sm text-[#525B6B]">
              <span className="font-medium text-[#16243E]">ملاحظات: </span>
              {person.notes}
            </div>
          )}
        </section>

        {/* Multiple Documents Section */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white">
          <div className="px-6 py-4 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#16243E] flex items-center gap-2">
              <CreditCard className="w-4 h-4" />
              <span>الوثائق المسجلة للشخص ({documents.length})</span>
            </h2>
            {canWrite && (
              <button
                type="button"
                onClick={() => setShowAddDoc((v) => !v)}
                className="flex items-center gap-1 rounded border border-[#16243E] px-2.5 py-1 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer no-print"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{showAddDoc ? 'إغلاق النموذج' : 'إضافة وثيقة'}</span>
              </button>
            )}
          </div>

          {docMsg && (
            <div
              className={`px-6 py-2.5 border-b border-[#E3DDD1] text-xs font-medium no-print ${
                docMsg.type === 'ok' ? 'bg-[#ECFDF3] text-[#166534]' : 'bg-[#FEF2F2] text-[#991B1B]'
              }`}
            >
              {docMsg.text}
            </div>
          )}

          {showAddDoc && canWrite && (
            <form onSubmit={(e) => void handleAddDocument(e)} className="px-6 py-4 border-b border-[#E3DDD1] bg-[#FAF8F4] space-y-3 no-print">
              <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-[#525B6B] mb-1">نوع الوثيقة</label>
                  <select
                    value={docForm.doc_type}
                    onChange={(e) => setDocForm({...docForm, doc_type: e.target.value})}
                    className="w-full rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="جواز سفر">جواز سفر</option>
                    <option value="بطاقة إقامة">بطاقة إقامة</option>
                    <option value="تأشيرة">تأشيرة</option>
                    <option value="بطاقة هوية">بطاقة هوية</option>
                    <option value="وثيقة سفر">وثيقة سفر</option>
                    <option value="أخرى">أخرى</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#525B6B] mb-1">رقم الوثيقة *</label>
                  <input
                    required
                    dir="ltr"
                    value={docForm.doc_number}
                    onChange={(e) => setDocForm({...docForm, doc_number: e.target.value})}
                    className="w-full rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs font-mono bg-white text-left"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#525B6B] mb-1">جهة الإصدار</label>
                  <input
                    value={docForm.issuing_authority}
                    onChange={(e) => setDocForm({...docForm, issuing_authority: e.target.value})}
                    className="w-full rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#525B6B] mb-1">تاريخ الإصدار</label>
                  <input
                    type="date"
                    value={docForm.issue_date}
                    onChange={(e) => setDocForm({...docForm, issue_date: e.target.value})}
                    className="w-full rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs bg-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-[#525B6B] mb-1">تاريخ الانتهاء</label>
                  <input
                    type="date"
                    value={docForm.expiry_date}
                    onChange={(e) => setDocForm({...docForm, expiry_date: e.target.value})}
                    className="w-full rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs bg-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={docForm.notes}
                  onChange={(e) => setDocForm({...docForm, notes: e.target.value})}
                  placeholder="ملاحظات على الوثيقة (اختياري)"
                  className="flex-1 min-w-[200px] rounded border border-[#C9C0AF] px-2.5 py-1.5 text-xs bg-white"
                />
                <button
                  type="submit"
                  disabled={docSaving}
                  className="rounded bg-[#16243E] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
                >
                  {docSaving ? 'جارٍ الحفظ...' : 'حفظ الوثيقة'}
                </button>
              </div>
            </form>
          )}

          {documents.length === 0 ? (
            <div className="px-6 py-6 text-xs text-[#6F7785] text-center">
              لا توجد وثائق إضافية مسجلة (جواز السفر الأساسي معروض أعلاه).
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right">
                <thead className="bg-[#F7F4EE] text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-5 py-2.5 font-medium">نوع الوثيقة</th>
                    <th className="px-5 py-2.5 font-medium">رقم الوثيقة</th>
                    <th className="px-5 py-2.5 font-medium">جهة الإصدار</th>
                    <th className="px-5 py-2.5 font-medium">تاريخ الإصدار</th>
                    <th className="px-5 py-2.5 font-medium">تاريخ الانتهاء</th>
                    <th className="px-5 py-2.5 font-medium">ملاحظات</th>
                    {canWrite && <th className="px-5 py-2.5 font-medium no-print">حذف</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {documents.map((doc) => {
                    const issueDd = formatDualDate(doc.issue_date);
                    const expDd = formatDualDate(doc.expiry_date);
                    const expSt = getExpiryStatus(doc.expiry_date, 30);
                    return (
                      <tr key={doc.id} className="hover:bg-[#F7F4EE]/50">
                        <td className="px-5 py-3 font-medium text-[#16243E]">{doc.doc_type}</td>
                        <td className="px-5 py-3 font-mono ltr-inline text-right">{doc.doc_number}</td>
                        <td className="px-5 py-3 text-[#525B6B]">{doc.issuing_authority || '—'}</td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          <div className="font-mono tabular-nums">{issueDd.gregorian}</div>
                          {issueDd.hijri && <div className="text-[10px] text-[#6F7785]">{issueDd.hijri}</div>}
                        </td>
                        <td className="px-5 py-3 whitespace-nowrap">
                          <div className="font-mono tabular-nums">{expDd.gregorian}</div>
                          {expDd.hijri && <div className="text-[10px] text-[#6F7785]">{expDd.hijri}</div>}
                          {(expSt.state === 'expired' || expSt.state === 'expiring_soon') && (
                            <span className={`inline-block mt-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold ${expSt.badgeCls}`}>
                              {expSt.label}
                            </span>
                          )}
                        </td>
                        <td className="px-5 py-3 text-[#525B6B]">{doc.notes || '—'}</td>
                        {canWrite && (
                          <td className="px-5 py-3 no-print">
                            <button
                              type="button"
                              onClick={() => void handleDeleteDocument(doc.id)}
                              className="p-1 text-[#991B1B] hover:text-[#7F1D1D] cursor-pointer"
                              title="حذف الوثيقة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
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
                  {pEvents.map((ev) => {
                    const dd = formatDualDate(ev.event_date);
                    return (
                      <tr
                        key={ev.id}
                        onClick={() => setDetailTarget({kind: 'event', id: ev.id, record: ev})}
                        className="hover:bg-[#F7F4EE]/70 cursor-pointer"
                      >
                        <td className="px-5 py-3 whitespace-nowrap">
                          <div className="font-mono tabular-nums text-[#16243E]">{dd.gregorian}</div>
                          {dd.hijri && <div className="text-[11px] text-[#6F7785]">{dd.hijri}</div>}
                        </td>
                        <td className="px-5 py-3 font-medium text-[#16243E] underline-offset-2 hover:underline">{ev.event_type}</td>
                        <td className="px-5 py-3 text-[#525B6B]">{ev.entity_name || '—'}</td>
                        <td className="px-5 py-3 font-mono ltr-inline text-right text-[#525B6B]">{ev.reference_number || '—'}</td>
                        <td className="px-5 py-3 text-xs text-[#16243E]">{ev.status}</td>
                        <td className="px-5 py-3 text-xs text-[#525B6B] max-w-xs">{ev.description || ev.trip_name || '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Linked Memos & Letters */}
        <section className="rounded-lg border border-[#E3DDD1] bg-white">
          <div className="px-6 py-4 border-b border-[#E3DDD1] flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#16243E] flex items-center gap-2">
              <FileSignature className="w-4 h-4" />
              <span>المذكرات والخطابات والطلبات المرتبطة ({pMemos.length})</span>
            </h2>
          </div>
          {pMemos.length === 0 ? (
            <div className="px-6 py-6 text-xs text-[#6F7785] text-center">لا توجد مذكرات أو خطابات مرتبطة بهذا الشخص بعد.</div>
          ) : (
            <div className="divide-y divide-[#E3DDD1]">
              {pMemos.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setDetailTarget({kind: 'memo', id: m.id, record: m})}
                  className="w-full px-6 py-3.5 flex flex-wrap items-center justify-between gap-2 text-right hover:bg-[#F7F4EE]/60 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#16243E]">{m.title}</div>
                    <div className="text-xs text-[#6F7785] mt-0.5">
                      {m.memo_type} · {m.direction} {m.reference_number ? `· رقم ${m.reference_number}` : ''} {m.memo_date ? `· ${m.memo_date}` : ''}
                    </div>
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#FAF8F4] text-[#16243E]">
                    {m.status}
                  </span>
                </button>
              ))}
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

        <RecordDetailModal
          target={detailTarget}
          user={user}
          onClose={() => setDetailTarget(null)}
          onChanged={() => {
            reloadDossier();
            onDataChanged?.();
          }}
          onOpenPerson={(pid) => onSelectPerson(pid)}
          onOpenRawReview={onOpenRawReview}
        />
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
                {events.slice(0, 25).map((ev) => (
                  <tr
                    key={ev.id}
                    onClick={() => setDetailTarget({kind: 'event', id: ev.id, record: ev})}
                    className="hover:bg-[#F7F4EE]/70 cursor-pointer"
                  >
                    <td className="px-4 py-2.5 font-mono tabular-nums whitespace-nowrap">{ev.event_date}</td>
                    <td className="px-4 py-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectPerson(ev.person_id);
                        }}
                        className="font-medium text-[#16243E] hover:underline cursor-pointer"
                      >
                        {ev.full_name_ar || ev.full_name_en}
                      </button>
                    </td>
                    <td className="px-4 py-2.5 text-[#525B6B] font-medium">{ev.event_type}</td>
                    <td className="px-4 py-2.5 text-[#525B6B]">{ev.entity_name || '—'}</td>
                    <td className="px-4 py-2.5 font-mono ltr-inline text-right text-[#525B6B]">{ev.reference_number || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Matching Memos / Letters / Requests */}
      {memos.length > 0 && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center gap-2">
            <FileSignature className="w-4 h-4 text-[#16243E]" />
            <h3 className="text-sm font-semibold text-[#16243E]">
              المذكرات والخطابات والطلبات (<span className="font-mono tabular-nums">{memos.length}</span>)
            </h3>
          </div>
          <div className="divide-y divide-[#E3DDD1]">
            {memos.map((m) => (
              <div
                key={m.id}
                onClick={() => setDetailTarget({kind: 'memo', id: m.id, record: m})}
                className="px-5 py-3.5 hover:bg-[#F7F4EE]/70 cursor-pointer flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#16243E]">{m.title}</div>
                  <div className="text-xs text-[#6F7785] mt-0.5">
                    {m.memo_type} · {m.direction} {m.reference_number ? `· رقم ${m.reference_number}` : ''} {m.entity_name ? `· ${m.entity_name}` : ''} {m.memo_date ? `· ${m.memo_date}` : ''}
                  </div>
                  {m.linked_persons && m.linked_persons.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {m.linked_persons.slice(0, 5).map((lp) => (
                        <button
                          key={lp.id}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectPerson(lp.id);
                          }}
                          className="text-[11px] bg-[#EFEAE0] text-[#16243E] px-2 py-0.5 rounded hover:underline cursor-pointer"
                        >
                          {lp.full_name_ar || lp.full_name_en}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <span className="text-xs px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#FAF8F4] text-[#16243E]">
                  {m.status}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Matching Entities */}
      {matchedEntities.length > 0 && query.trim() && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[#16243E]" />
            <h3 className="text-sm font-semibold text-[#16243E]">
              الجهات المطابقة (<span className="font-mono tabular-nums">{matchedEntities.length}</span>)
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-4">
            {matchedEntities.map((en) => (
              <div key={en.id} className="rounded border border-[#E3DDD1] bg-[#FAF8F4] p-3 text-xs">
                <div className="font-bold text-[#16243E]">{en.name}</div>
                <div className="text-[#6F7785] mt-0.5">{en.entity_type} · {en.events_count || 0} حدث</div>
                {en.contact_info && <div className="text-[#525B6B] mt-1">{en.contact_info}</div>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Matching Raw Items */}
      {matchedRaw.length > 0 && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center gap-2">
            <FolderArchive className="w-4 h-4 text-[#16243E]" />
            <h3 className="text-sm font-semibold text-[#16243E]">
              الملفات الخام والنصوص المستخرجة (<span className="font-mono tabular-nums">{matchedRaw.length}</span>)
            </h3>
          </div>
          <div className="divide-y divide-[#E3DDD1]">
            {matchedRaw.map((rf) => (
              <button
                key={rf.id}
                type="button"
                onClick={() => onOpenRawReview(rf.id)}
                className="w-full px-5 py-3 flex items-center justify-between gap-2 text-right hover:bg-[#F7F4EE]/60 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#16243E] truncate">{rf.original_filename}</div>
                  <div className="text-[11px] text-[#6F7785] mt-0.5">
                    {formatRawStatus(rf.status).label} · {rf.sender_entity_name || rf.relative_path}
                  </div>
                </div>
                <span className="text-xs text-[#16243E] underline shrink-0">فتح</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Matching Attachments */}
      {matchedAttachments.length > 0 && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center gap-2">
            <Paperclip className="w-4 h-4 text-[#16243E]" />
            <h3 className="text-sm font-semibold text-[#16243E]">
              المرفقات المطابقة (<span className="font-mono tabular-nums">{matchedAttachments.length}</span>)
            </h3>
          </div>
          <div className="divide-y divide-[#E3DDD1]">
            {matchedAttachments.map((att) => (
              <div key={att.id} className="px-5 py-3 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-[#16243E] truncate">{att.title}</div>
                  <div className="text-[#6F7785] mt-0.5">
                    {att.file_type} {att.full_name_ar ? `· ${att.full_name_ar}` : ''}
                  </div>
                </div>
                {att.raw_item_id && (
                  <button
                    type="button"
                    onClick={() => onOpenRawReview(att.raw_item_id!)}
                    className="text-[#16243E] underline cursor-pointer shrink-0"
                  >
                    معاينة
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <RecordDetailModal
        target={detailTarget}
        user={user}
        onClose={() => setDetailTarget(null)}
        onChanged={() => {
          void runSearch();
          onDataChanged?.();
        }}
        onOpenPerson={(pid) => onSelectPerson(pid)}
        onOpenRawReview={onOpenRawReview}
      />
    </div>
  );
}
