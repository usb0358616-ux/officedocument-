import React, {useCallback, useEffect, useState} from 'react';
import {Search, Plus, RefreshCw, FileText, User, X, Save, FileSignature} from 'lucide-react';
import {apiRequest} from '../lib/api.ts';
import {formatDualDate} from '../lib/dateHijri.ts';
import {PaginationBar} from './PaginationBar.tsx';
import {RecordDetailModal, type DetailModalTarget} from './RecordDetailModal.tsx';
import type {AuthUser, Entity, MemoRecord, Person, SectionDef} from '../types.ts';

interface SectionEventRow {
  id: string;
  person_id: string;
  entity_id: string | null;
  event_type: string;
  event_date: string;
  reference_number: string;
  trip_name: string;
  status: string;
  description: string;
  person_name_ar: string;
  person_name_en: string;
  passport_number: string;
  nationality: string;
  entity_name: string | null;
  raw_source_ids: string[];
}

interface SectionViewProps {
  section: SectionDef;
  user: AuthUser;
  onOpenPerson: (personId: string) => void;
  onOpenRawReview: (rawItemId: string) => void;
  onDataChanged: () => void;
}

const PAGE_SIZE = 20;

export function SectionView({section, user, onOpenPerson, onOpenRawReview, onDataChanged}: SectionViewProps) {
  const [items, setItems] = useState<SectionEventRow[]>([]);
  const [memos, setMemos] = useState<MemoRecord[]>([]);
  const [detailTarget, setDetailTarget] = useState<DetailModalTarget | null>(null);
  const [showAddMemo, setShowAddMemo] = useState(false);
  const [memoForm, setMemoForm] = useState({
    title: '',
    memo_type: 'مذكرة',
    reference_number: '',
    memo_date: new Date().toISOString().slice(0, 10),
    direction: 'وارد',
    entity_name: '',
    status: 'قيد المتابعة',
    summary: '',
  });
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Quick-add modal
  const [showAdd, setShowAdd] = useState(false);
  const [persons, setPersons] = useState<Person[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [saving, setSaving] = useState(false);
  const [personId, setPersonId] = useState('');
  const [entityId, setEntityId] = useState('');
  const [eventDate, setEventDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [referenceNumber, setReferenceNumber] = useState('');
  const [tripName, setTripName] = useState('');
  const [eventStatus, setEventStatus] = useState('قيد المتابعة');
  const [description, setDescription] = useState('');

  const canAdd = user.role === 'admin' || user.role === 'data_entry';

  const loadSection = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (statusFilter) params.set('status', statusFilter);
      const res = await apiRequest<{items: SectionEventRow[]; memos?: MemoRecord[]}>(
        `/api/sections/${section.id}${params.toString() ? `?${params.toString()}` : ''}`
      );
      setItems(res.items || []);
      setMemos(res.memos || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل بيانات القسم');
    } finally {
      setLoading(false);
    }
  }, [section.id, query, statusFilter]);

  useEffect(() => {
    setPage(1);
    setNotice('');
    void loadSection();
  }, [section.id, statusFilter, loadSection]);

  const openAddModal = async () => {
    setShowAdd(true);
    setError('');
    try {
      const [pRes, eRes] = await Promise.all([
        apiRequest<{persons: Person[]}>('/api/persons'),
        apiRequest<{entities: Entity[]}>('/api/entities'),
      ]);
      setPersons(pRes.persons);
      setEntities(eRes.entities);
    } catch {
      // ignore lookup error
    }
  };

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!personId) {
      setError('يرجى اختيار الشخص المرتبط بهذا السجل.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiRequest('/api/events', {
        method: 'POST',
        body: JSON.stringify({
          person_id: personId,
          entity_id: entityId || null,
          event_type: section.category,
          event_date: eventDate,
          reference_number: referenceNumber.trim(),
          trip_name: tripName.trim(),
          status: eventStatus,
          description: description.trim(),
        }),
      });
      setShowAdd(false);
      setPersonId('');
      setReferenceNumber('');
      setTripName('');
      setDescription('');
      setNotice(`تمت إضافة السجل بنجاح داخل قسم «${section.label}».`);
      await loadSection();
      onDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ السجل');
    } finally {
      setSaving(false);
    }
  };

  const paged = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="rounded-lg border border-[#E3DDD1] bg-white p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold text-[#16243E]">{section.label}</h1>
            <span className="text-xs font-mono tabular-nums px-2 py-0.5 rounded bg-[#EFEAE0] text-[#16243E]">
              {items.length} سجل
            </span>
          </div>
          <p className="text-xs text-[#525B6B] mt-1">{section.description}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadSection()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs font-medium text-[#16243E] hover:bg-[#F7F4EE] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          {canAdd && section.id === 'sec_permits_memos' && (
            <button
              type="button"
              onClick={() => setShowAddMemo(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#16243E] bg-white px-3 py-2 text-xs font-semibold text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
            >
              <FileSignature className="w-4 h-4" />
              <span>إضافة مذكرة / خطاب</span>
            </button>
          )}
          {canAdd && (
            <button
              type="button"
              onClick={() => void openAddModal()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#0F1A2E] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة سجل في القسم</span>
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="rounded-md border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-2.5 text-xs font-medium text-[#166534]">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs text-[#991B1B]">
          {error}
        </div>
      )}

      {/* Search & Status filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-[#6F7785] absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder={`بحث في ${section.label} (اسم، جواز، مرجع، جهة)...`}
            className="w-full rounded-md border border-[#C9C0AF] bg-white pr-9 pl-3 py-2 text-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-md border border-[#C9C0AF] bg-white px-3 py-2 text-xs"
        >
          <option value="">كل الحالات</option>
          <option value="قيد المتابعة">قيد المتابعة</option>
          <option value="مكتمل">مكتمل</option>
          <option value="معتمد">معتمد</option>
          <option value="موقوف">موقوف</option>
          <option value="مرفوض">مرفوض</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="bg-[#FAF8F4] text-[#525B6B] border-b border-[#E3DDD1]">
              <tr>
                <th className="px-4 py-3 font-medium">الشخص</th>
                <th className="px-4 py-3 font-medium">الجواز / الجنسية</th>
                <th className="px-4 py-3 font-medium">الجهة</th>
                <th className="px-4 py-3 font-medium">التاريخ / المرجع</th>
                <th className="px-4 py-3 font-medium">الحالة</th>
                <th className="px-4 py-3 font-medium">التفاصيل</th>
                <th className="px-4 py-3 font-medium">المصدر</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3DDD1]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#6F7785]">
                    جارٍ تحميل سجلات القسم...
                  </td>
                </tr>
              ) : paged.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-[#6F7785]">
                    لا توجد سجلات محفوظة في قسم «{section.label}» بعد. عند اعتماد أي ملف من شاشة المراجعة بهذا التصنيف ستظهر بياناته هنا تلقائياً.
                  </td>
                </tr>
              ) : (
                paged.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() =>
                      setDetailTarget({
                        kind: 'event',
                        id: row.id,
                        record: {
                          ...row,
                          full_name_ar: row.person_name_ar,
                          full_name_en: row.person_name_en,
                          entity_name: row.entity_name || undefined,
                          raw_source_ids_json: JSON.stringify(row.raw_source_ids || []),
                        },
                      })
                    }
                    className="hover:bg-[#FAF8F4] cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenPerson(row.person_id);
                        }}
                        className="inline-flex items-center gap-1.5 font-semibold text-[#16243E] hover:underline cursor-pointer"
                      >
                        <User className="w-3.5 h-3.5 text-[#525B6B]" />
                        <span>{row.person_name_ar || row.person_name_en || 'بدون اسم'}</span>
                      </button>
                    </td>
                    <td className="px-4 py-3 text-[#525B6B] whitespace-nowrap">
                      <div className="font-mono ltr-inline text-right">{row.passport_number || '—'}</div>
                      <div className="text-[11px] text-[#6F7785]">{row.nationality || '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-[#525B6B]">{row.entity_name || '—'}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono tabular-nums text-[#16243E]">{formatDualDate(row.event_date).gregorian}</div>
                      {formatDualDate(row.event_date).hijri && (
                        <div className="text-[11px] text-[#6F7785]">{formatDualDate(row.event_date).hijri}</div>
                      )}
                      {row.reference_number && (
                        <div className="text-[10px] font-mono text-[#6F7785]">{row.reference_number}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="inline-flex px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#F7F4EE] text-[#16243E] text-[11px] font-medium">
                        {row.status || 'قيد المتابعة'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[#525B6B] max-w-xs">
                      <div className="truncate" title={row.description || row.trip_name}>
                        {row.description || row.trip_name || row.event_type}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {row.raw_source_ids && row.raw_source_ids.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => onOpenRawReview(row.raw_source_ids[0])}
                          className="inline-flex items-center gap-1 text-[#16243E] hover:underline font-medium cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>الملف الخام</span>
                        </button>
                      ) : (
                        <span className="text-[#9CA3AF]">إدخال يدوي</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={page}
          pageSize={PAGE_SIZE}
          totalItems={items.length}
          onPageChange={setPage}
        />
      </div>

      {/* Linked Memos & Letters (in permits/memos or naturalization) */}
      {(section.id === 'sec_permits_memos' || memos.length > 0) && (
        <div className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileSignature className="w-4 h-4 text-[#16243E]" />
              <h2 className="text-sm font-bold text-[#16243E]">
                المذكرات والخطابات والطلبات ({memos.length})
              </h2>
            </div>
            <span className="text-[11px] text-[#6F7785]">اضغط على أي مذكرة للتعديل أو الطباعة أو الحذف أو ربط الأشخاص</span>
          </div>
          {memos.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-[#6F7785]">
              لا توجد مذكرات أو خطابات محفوظة بعد. تُنشأ المذكرات تلقائياً عند اعتماد ملفات PDF/Word المرفوعة أو يدوياً من زر «إضافة مذكرة / خطاب».
            </div>
          ) : (
            <div className="divide-y divide-[#E3DDD1]">
              {memos.map((m) => (
                <div
                  key={m.id}
                  onClick={() => setDetailTarget({kind: 'memo', id: m.id, record: m})}
                  className="px-5 py-3.5 hover:bg-[#FAF8F4] cursor-pointer flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#16243E]">{m.title}</div>
                    <div className="text-xs text-[#6F7785] mt-0.5">
                      {m.memo_type} · {m.direction} {m.reference_number ? `· رقم ${m.reference_number}` : ''} {m.entity_name ? `· ${m.entity_name}` : ''} {m.memo_date ? `· ${m.memo_date}` : ''}
                    </div>
                    {m.linked_persons && m.linked_persons.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {m.linked_persons.map((lp) => (
                          <button
                            key={lp.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenPerson(lp.id);
                            }}
                            className="text-[11px] bg-[#EFEAE0] text-[#16243E] px-2 py-0.5 rounded hover:underline cursor-pointer"
                          >
                            {lp.full_name_ar || lp.full_name_en}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <span className="text-xs px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#F7F4EE] text-[#16243E]">
                    {m.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Add Record Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 bg-[#16243E]/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleSaveRecord(e)}
            className="w-full max-w-lg rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#E3DDD1]">
              <h3 className="text-sm font-bold text-[#16243E]">إضافة سجل جديد — {section.label}</h3>
              <button type="button" onClick={() => setShowAdd(false)} className="text-[#525B6B] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#16243E] mb-1">الشخص *</label>
                <select
                  required
                  value={personId}
                  onChange={(e) => setPersonId(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="">اختر شخصاً من السجل...</option>
                  {persons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name_ar || p.full_name_en} {p.passport_number ? `(${p.passport_number})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">الجهة</label>
                <select
                  value={entityId}
                  onChange={(e) => setEntityId(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="">بدون جهة محددة</option>
                  {entities.map((en) => (
                    <option key={en.id} value={en.id}>{en.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">التاريخ *</label>
                <input
                  type="date"
                  required
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">رقم المرجع / المحضر</label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">الحالة</label>
                <select
                  value={eventStatus}
                  onChange={(e) => setEventStatus(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="قيد المتابعة">قيد المتابعة</option>
                  <option value="معتمد">معتمد</option>
                  <option value="مكتمل">مكتمل</option>
                  <option value="موقوف">موقوف</option>
                  <option value="مرفوض">مرفوض</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#16243E] mb-1">الرحلة / المكتب (اختياري)</label>
                <input
                  type="text"
                  value={tripName}
                  onChange={(e) => setTripName(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#16243E] mb-1">الوصف / الملاحظات</label>
                <textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E3DDD1]">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-md border border-[#C9C0AF] px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'جارٍ الحفظ...' : 'حفظ السجل'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Memo Modal */}
      {showAddMemo && (
        <div className="fixed inset-0 z-50 bg-[#16243E]/40 flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!memoForm.title.trim()) return;
              setSaving(true);
              setError('');
              try {
                await apiRequest('/api/memos', {method: 'POST', body: JSON.stringify(memoForm)});
                setShowAddMemo(false);
                setMemoForm({
                  title: '',
                  memo_type: 'مذكرة',
                  reference_number: '',
                  memo_date: new Date().toISOString().slice(0, 10),
                  direction: 'وارد',
                  entity_name: '',
                  status: 'قيد المتابعة',
                  summary: '',
                });
                setNotice('تمت إضافة المذكرة/الخطاب بنجاح.');
                await loadSection();
                onDataChanged();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'تعذر حفظ المذكرة');
              } finally {
                setSaving(false);
              }
            }}
            className="w-full max-w-lg rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#E3DDD1]">
              <h3 className="text-sm font-bold text-[#16243E]">إضافة مذكرة / خطاب / طلب جديد</h3>
              <button type="button" onClick={() => setShowAddMemo(false)} className="text-[#525B6B] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#16243E] mb-1">العنوان / الموضوع *</label>
                <input
                  required
                  value={memoForm.title}
                  onChange={(e) => setMemoForm({...memoForm, title: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">النوع</label>
                <select
                  value={memoForm.memo_type}
                  onChange={(e) => setMemoForm({...memoForm, memo_type: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="مذكرة">مذكرة</option>
                  <option value="خطاب رسمي">خطاب رسمي</option>
                  <option value="طلب تصريح">طلب تصريح</option>
                  <option value="طلب إقامة">طلب إقامة</option>
                  <option value="طلب زواج">طلب زواج</option>
                  <option value="طلب اكتساب جنسية">طلب اكتساب جنسية</option>
                  <option value="طلب تأشيرة">طلب تأشيرة</option>
                  <option value="محضر ضبط">محضر ضبط</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">الاتجاه</label>
                <select
                  value={memoForm.direction}
                  onChange={(e) => setMemoForm({...memoForm, direction: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="وارد">وارد</option>
                  <option value="صادر">صادر</option>
                  <option value="داخلي">داخلي</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">رقم المرجع / الصادر</label>
                <input
                  value={memoForm.reference_number}
                  onChange={(e) => setMemoForm({...memoForm, reference_number: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">التاريخ</label>
                <input
                  type="date"
                  value={memoForm.memo_date}
                  onChange={(e) => setMemoForm({...memoForm, memo_date: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">الجهة</label>
                <input
                  value={memoForm.entity_name}
                  onChange={(e) => setMemoForm({...memoForm, entity_name: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-[#16243E] mb-1">الحالة</label>
                <select
                  value={memoForm.status}
                  onChange={(e) => setMemoForm({...memoForm, status: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 bg-white"
                >
                  <option value="قيد المتابعة">قيد المتابعة</option>
                  <option value="تم الرد">تم الرد</option>
                  <option value="معتمد">معتمد</option>
                  <option value="مكتمل">مكتمل</option>
                  <option value="معلق">معلق</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-medium text-[#16243E] mb-1">الملخص</label>
                <textarea
                  rows={3}
                  value={memoForm.summary}
                  onChange={(e) => setMemoForm({...memoForm, summary: e.target.value})}
                  className="w-full rounded-md border border-[#C9C0AF] px-3 py-2"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-[#E3DDD1]">
              <button
                type="button"
                onClick={() => setShowAddMemo(false)}
                className="rounded-md border border-[#C9C0AF] px-3 py-1.5 text-xs text-[#525B6B] cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'جارٍ الحفظ...' : 'حفظ المذكرة'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      <RecordDetailModal
        target={detailTarget}
        user={user}
        onClose={() => setDetailTarget(null)}
        onChanged={() => {
          void loadSection();
          onDataChanged();
        }}
        onOpenPerson={onOpenPerson}
        onOpenRawReview={onOpenRawReview}
      />
    </div>
  );
}
