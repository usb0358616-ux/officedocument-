import React, {useEffect, useState} from 'react';
import {
  X,
  Pencil,
  Save,
  Trash2,
  Printer,
  FileText,
  User,
  ExternalLink,
  Link2,
} from 'lucide-react';
import {apiRequest} from '../lib/api.ts';
import {formatDualDate} from '../lib/dateHijri.ts';
import type {AuthUser, Entity, MemoRecord, Person, RegistryEvent} from '../types.ts';

export type DetailModalTarget =
  | {kind: 'person'; id: string; record?: Partial<Person>}
  | {kind: 'event'; id: string; record?: Partial<RegistryEvent>}
  | {kind: 'memo'; id: string; record?: Partial<MemoRecord>};

interface RecordDetailModalProps {
  target: DetailModalTarget | null;
  user?: AuthUser;
  onClose: () => void;
  onChanged?: () => void;
  onOpenPerson?: (personId: string) => void;
  onOpenRawReview?: (rawItemId: string) => void;
}

export function RecordDetailModal({
  target,
  user,
  onClose,
  onChanged,
  onOpenPerson,
  onOpenRawReview,
}: RecordDetailModalProps) {
  const canEdit = user?.role === 'admin' || user?.role === 'data_entry';
  const isAdmin = user?.role === 'admin';

  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [msg, setMsg] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  const [entities, setEntities] = useState<Entity[]>([]);
  const [allPersons, setAllPersons] = useState<Person[]>([]);

  // Loaded data
  const [personData, setPersonData] = useState<Record<string, unknown>>({});
  const [eventData, setEventData] = useState<Record<string, unknown>>({});
  const [memoData, setMemoData] = useState<Record<string, unknown>>({});
  const [linkedPersons, setLinkedPersons] = useState<
    Array<{id: string; full_name_ar: string; full_name_en: string; passport_number: string; nationality: string}>
  >([]);
  const [linkedRawId, setLinkedRawId] = useState<string | null>(null);
  const [selectedLinkPersonIds, setSelectedLinkPersonIds] = useState<string[]>([]);

  useEffect(() => {
    if (!target) return;
    setEditing(false);
    setConfirmDelete(false);
    setMsg(null);
    setLoading(true);
    setLinkedRawId(null);
    setLinkedPersons([]);
    setSelectedLinkPersonIds([]);

    void apiRequest<{entities: Entity[]}>('/api/entities')
      .then((r) => setEntities(r.entities))
      .catch(() => undefined);

    if (target.kind === 'memo') {
      void apiRequest<{persons: Person[]}>('/api/persons')
        .then((r) => setAllPersons(r.persons))
        .catch(() => undefined);

      apiRequest<{memo: MemoRecord; raw_item?: {id: string} | null}>(`/api/memos/${target.id}`)
        .then((res) => {
          setMemoData(res.memo as unknown as Record<string, unknown>);
          setLinkedPersons(res.memo.linked_persons || []);
          setSelectedLinkPersonIds((res.memo.linked_persons || []).map((p) => p.id));
          setLinkedRawId(res.memo.raw_item_id || res.raw_item?.id || null);
        })
        .catch(() => {
          if (target.record) setMemoData(target.record as Record<string, unknown>);
        })
        .finally(() => setLoading(false));
    } else if (target.kind === 'person') {
      apiRequest<{person: Person}>(`/api/persons/${target.id}`)
        .then((res) => {
          setPersonData(res.person as unknown as Record<string, unknown>);
        })
        .catch(() => {
          if (target.record) setPersonData(target.record as Record<string, unknown>);
        })
        .finally(() => setLoading(false));
    } else {
      // event
      if (target.record) {
        setEventData(target.record as Record<string, unknown>);
        const rawJson = String(target.record.raw_source_ids_json || '[]');
        try {
          const arr = JSON.parse(rawJson);
          if (Array.isArray(arr) && arr[0]) setLinkedRawId(String(arr[0]));
        } catch {
          // ignore
        }
        setLoading(false);
      } else {
        apiRequest<{events: RegistryEvent[]}>('/api/events')
          .then((res) => {
            const found = res.events.find((e) => e.id === target.id);
            if (found) setEventData(found as unknown as Record<string, unknown>);
          })
          .finally(() => setLoading(false));
      }
    }
  }, [target]);

  if (!target) return null;

  const handleSave = async () => {
    setSaving(true);
    setMsg(null);
    try {
      if (target.kind === 'person') {
        const res = await apiRequest<{person: Person}>(`/api/persons/${target.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            full_name_ar: personData.full_name_ar || '',
            full_name_en: personData.full_name_en || '',
            passport_number: personData.passport_number || '',
            nationality: personData.nationality || '',
            date_of_birth: personData.date_of_birth || '',
            gender: personData.gender || '',
            passport_expiry: personData.passport_expiry || '',
            place_of_birth: personData.place_of_birth || '',
            occupation: personData.occupation || '',
            phone: personData.phone || '',
            notes: personData.notes || '',
          }),
        });
        setPersonData(res.person as unknown as Record<string, unknown>);
      } else if (target.kind === 'event') {
        const res = await apiRequest<{event: RegistryEvent}>(`/api/events/${target.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            event_type: eventData.event_type || '',
            event_date: eventData.event_date || '',
            entity_id: eventData.entity_id || null,
            reference_number: eventData.reference_number || '',
            trip_name: eventData.trip_name || '',
            status: eventData.status || 'قيد المتابعة',
            description: eventData.description || '',
          }),
        });
        setEventData({...eventData, ...(res.event as unknown as Record<string, unknown>)});
      } else {
        const res = await apiRequest<{memo: MemoRecord}>(`/api/memos/${target.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            title: memoData.title || '',
            memo_type: memoData.memo_type || 'مذكرة',
            reference_number: memoData.reference_number || '',
            memo_date: memoData.memo_date || '',
            direction: memoData.direction || 'وارد',
            entity_id: memoData.entity_id || null,
            entity_name: memoData.entity_name || '',
            status: memoData.status || 'قيد المتابعة',
            summary: memoData.summary || '',
            arabic_text: memoData.arabic_text || '',
            english_text: memoData.english_text || '',
            notes: memoData.notes || '',
            linked_person_ids: selectedLinkPersonIds,
          }),
        });
        setMemoData(res.memo as unknown as Record<string, unknown>);
        setLinkedPersons(res.memo.linked_persons || []);
      }
      setEditing(false);
      setMsg({type: 'ok', text: 'تم حفظ التعديلات بنجاح.'});
      onChanged?.();
    } catch (err) {
      setMsg({type: 'err', text: err instanceof Error ? err.message : 'تعذر حفظ التعديلات'});
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const url =
        target.kind === 'person'
          ? `/api/persons/${target.id}`
          : target.kind === 'event'
          ? `/api/events/${target.id}`
          : `/api/memos/${target.id}`;
      await apiRequest(url, {method: 'DELETE'});
      onChanged?.();
      onClose();
    } catch (err) {
      setMsg({type: 'err', text: err instanceof Error ? err.message : 'تعذر الحذف'});
      setSaving(false);
    }
  };

  const handleCancel = () => {
    if (editing) {
      setEditing(false);
      setMsg(null);
    } else {
      onClose();
    }
  };

  const toggleLinkedPerson = (pid: string) => {
    setSelectedLinkPersonIds((prev) =>
      prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]
    );
  };

  const modalTitle =
    target.kind === 'person'
      ? `بطاقة شخص: ${String(personData.full_name_ar || personData.full_name_en || '...')}`
      : target.kind === 'event'
      ? `تفاصيل المعاملة / الحدث: ${String(eventData.event_type || '...')}`
      : `${String(memoData.memo_type || 'مذكرة')}: ${String(memoData.title || '...')}`;

  const inputCls = 'w-full rounded-md border border-[#C9C0AF] bg-white px-2.5 py-1.5 text-xs text-[#16243E]';
  const labelCls = 'block text-[11px] font-medium text-[#6F7785] mb-0.5';

  return (
    <div className="fixed inset-0 z-50 bg-[#16243E]/45 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-lg border border-[#E3DDD1] bg-white shadow-xl flex flex-col max-h-[92vh] print-page">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E3DDD1] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2">
            {target.kind === 'person' ? (
              <User className="w-5 h-5 text-[#16243E] shrink-0" />
            ) : (
              <FileText className="w-5 h-5 text-[#16243E] shrink-0" />
            )}
            <h2 className="text-sm sm:text-base font-bold text-[#16243E] truncate">{modalTitle}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#525B6B] hover:bg-[#F7F4EE] cursor-pointer no-print"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {msg && (
            <div
              className={`rounded-md border px-3.5 py-2 font-medium no-print ${
                msg.type === 'ok'
                  ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]'
                  : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
              }`}
            >
              {msg.text}
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-[#6F7785]">جارٍ تحميل التفاصيل...</div>
          ) : target.kind === 'person' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>الاسم العربي</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(personData.full_name_ar || '')}
                      onChange={(e) => setPersonData({...personData, full_name_ar: e.target.value})}
                    />
                  ) : (
                    <div className="font-semibold text-[#16243E]">{String(personData.full_name_ar || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الاسم الإنجليزي</label>
                  {editing ? (
                    <input
                      dir="ltr"
                      className={`${inputCls} text-left`}
                      value={String(personData.full_name_en || '')}
                      onChange={(e) => setPersonData({...personData, full_name_en: e.target.value})}
                    />
                  ) : (
                    <div className="font-medium text-[#16243E] ltr-inline text-right">{String(personData.full_name_en || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>رقم الجواز</label>
                  {editing ? (
                    <input
                      dir="ltr"
                      className={`${inputCls} font-mono text-left`}
                      value={String(personData.passport_number || '')}
                      onChange={(e) => setPersonData({...personData, passport_number: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono font-semibold text-[#16243E] ltr-inline text-right">
                      {String(personData.passport_number || '—')}
                    </div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الجنسية</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(personData.nationality || '')}
                      onChange={(e) => setPersonData({...personData, nationality: e.target.value})}
                    />
                  ) : (
                    <div>{String(personData.nationality || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>تاريخ الميلاد</label>
                  {editing ? (
                    <input
                      type="date"
                      className={`${inputCls} font-mono`}
                      value={String(personData.date_of_birth || '')}
                      onChange={(e) => setPersonData({...personData, date_of_birth: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono">{formatDualDate(String(personData.date_of_birth || '')).gregorian}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>انتهاء الجواز</label>
                  {editing ? (
                    <input
                      type="date"
                      className={`${inputCls} font-mono`}
                      value={String(personData.passport_expiry || '')}
                      onChange={(e) => setPersonData({...personData, passport_expiry: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono">{formatDualDate(String(personData.passport_expiry || '')).gregorian}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>محل الميلاد</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(personData.place_of_birth || '')}
                      onChange={(e) => setPersonData({...personData, place_of_birth: e.target.value})}
                    />
                  ) : (
                    <div>{String(personData.place_of_birth || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>المهنة</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(personData.occupation || '')}
                      onChange={(e) => setPersonData({...personData, occupation: e.target.value})}
                    />
                  ) : (
                    <div>{String(personData.occupation || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>رقم الهاتف</label>
                  {editing ? (
                    <input
                      dir="ltr"
                      className={`${inputCls} font-mono text-left`}
                      value={String(personData.phone || '')}
                      onChange={(e) => setPersonData({...personData, phone: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono ltr-inline text-right">{String(personData.phone || '—')}</div>
                  )}
                </div>
              </div>
              <div>
                <label className={labelCls}>ملاحظات</label>
                {editing ? (
                  <textarea
                    rows={3}
                    className={inputCls}
                    value={String(personData.notes || '')}
                    onChange={(e) => setPersonData({...personData, notes: e.target.value})}
                  />
                ) : (
                  <div className="rounded border border-[#E3DDD1] bg-[#FAF8F4] p-2.5 text-[#525B6B] whitespace-pre-wrap">
                    {String(personData.notes || 'لا توجد ملاحظات.')}
                  </div>
                )}
              </div>
              {onOpenPerson && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenPerson(target.id);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#16243E] underline cursor-pointer no-print"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>فتح ملف الشخص الكامل (جميع الأحداث والمذكرات والوثائق)</span>
                </button>
              )}
            </div>
          ) : target.kind === 'event' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>نوع الحدث / الطلب</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(eventData.event_type || '')}
                      onChange={(e) => setEventData({...eventData, event_type: e.target.value})}
                    />
                  ) : (
                    <div className="font-semibold text-[#16243E]">{String(eventData.event_type || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>تاريخ الحدث</label>
                  {editing ? (
                    <input
                      type="date"
                      className={`${inputCls} font-mono`}
                      value={String(eventData.event_date || '')}
                      onChange={(e) => setEventData({...eventData, event_date: e.target.value})}
                    />
                  ) : (
                    <div>
                      <div className="font-mono">{formatDualDate(String(eventData.event_date || '')).gregorian}</div>
                      {formatDualDate(String(eventData.event_date || '')).hijri && (
                        <div className="text-[10px] text-[#6F7785]">{formatDualDate(String(eventData.event_date || '')).hijri}</div>
                      )}
                    </div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الحالة</label>
                  {editing ? (
                    <select
                      className={inputCls}
                      value={String(eventData.status || 'قيد المتابعة')}
                      onChange={(e) => setEventData({...eventData, status: e.target.value})}
                    >
                      <option value="قيد المتابعة">قيد المتابعة</option>
                      <option value="معتمد">معتمد</option>
                      <option value="مكتمل">مكتمل</option>
                      <option value="محتجز">محتجز</option>
                      <option value="موقوف">موقوف</option>
                      <option value="مرفوض">مرفوض</option>
                    </select>
                  ) : (
                    <span className="inline-flex px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#F7F4EE] font-medium">
                      {String(eventData.status || 'قيد المتابعة')}
                    </span>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الجهة</label>
                  {editing ? (
                    <select
                      className={inputCls}
                      value={String(eventData.entity_id || '')}
                      onChange={(e) => setEventData({...eventData, entity_id: e.target.value || null})}
                    >
                      <option value="">بدون جهة محددة</option>
                      {entities.map((en) => (
                        <option key={en.id} value={en.id}>{en.name}</option>
                      ))}
                    </select>
                  ) : (
                    <div>{String(eventData.entity_name || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>رقم المرجع / المحضر</label>
                  {editing ? (
                    <input
                      className={`${inputCls} font-mono`}
                      value={String(eventData.reference_number || '')}
                      onChange={(e) => setEventData({...eventData, reference_number: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono">{String(eventData.reference_number || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الرحلة / الكشف</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(eventData.trip_name || '')}
                      onChange={(e) => setEventData({...eventData, trip_name: e.target.value})}
                    />
                  ) : (
                    <div>{String(eventData.trip_name || '—')}</div>
                  )}
                </div>
              </div>

              <div>
                <label className={labelCls}>التفاصيل / الوصف</label>
                {editing ? (
                  <textarea
                    rows={4}
                    className={inputCls}
                    value={String(eventData.description || '')}
                    onChange={(e) => setEventData({...eventData, description: e.target.value})}
                  />
                ) : (
                  <div className="rounded border border-[#E3DDD1] bg-[#FAF8F4] p-3 text-[#525B6B] whitespace-pre-wrap">
                    {String(eventData.description || 'لا توجد تفاصيل إضافية.')}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1 no-print">
                {Boolean(eventData.person_id) && onOpenPerson && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenPerson(String(eventData.person_id));
                    }}
                    className="inline-flex items-center gap-1.5 font-semibold text-[#16243E] hover:underline cursor-pointer"
                  >
                    <User className="w-3.5 h-3.5" />
                    <span>
                      فتح ملف الشخص: {String(eventData.full_name_ar || eventData.person_name_ar || eventData.full_name_en || eventData.person_name_en || 'عرض الملف')}
                    </span>
                  </button>
                )}
                {linkedRawId && onOpenRawReview && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenRawReview(linkedRawId);
                    }}
                    className="inline-flex items-center gap-1.5 font-medium text-[#525B6B] hover:text-[#16243E] underline cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>عرض الملف الخام المصدر</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            /* Memo / Letter / Request */
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className={labelCls}>عنوان المذكرة / الخطاب / الطلب</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(memoData.title || '')}
                      onChange={(e) => setMemoData({...memoData, title: e.target.value})}
                    />
                  ) : (
                    <div className="font-bold text-[#16243E]">{String(memoData.title || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>النوع</label>
                  {editing ? (
                    <select
                      className={inputCls}
                      value={String(memoData.memo_type || 'مذكرة')}
                      onChange={(e) => setMemoData({...memoData, memo_type: e.target.value})}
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
                  ) : (
                    <div>{String(memoData.memo_type || 'مذكرة')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>رقم الصادر / الوارد / المرجع</label>
                  {editing ? (
                    <input
                      className={`${inputCls} font-mono`}
                      value={String(memoData.reference_number || '')}
                      onChange={(e) => setMemoData({...memoData, reference_number: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono">{String(memoData.reference_number || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>التاريخ</label>
                  {editing ? (
                    <input
                      type="date"
                      className={`${inputCls} font-mono`}
                      value={String(memoData.memo_date || '')}
                      onChange={(e) => setMemoData({...memoData, memo_date: e.target.value})}
                    />
                  ) : (
                    <div className="font-mono">{formatDualDate(String(memoData.memo_date || '')).gregorian}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الاتجاه</label>
                  {editing ? (
                    <select
                      className={inputCls}
                      value={String(memoData.direction || 'وارد')}
                      onChange={(e) => setMemoData({...memoData, direction: e.target.value})}
                    >
                      <option value="وارد">وارد</option>
                      <option value="صادر">صادر</option>
                      <option value="داخلي">داخلي</option>
                    </select>
                  ) : (
                    <div>{String(memoData.direction || 'وارد')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الجهة</label>
                  {editing ? (
                    <input
                      className={inputCls}
                      value={String(memoData.entity_name || '')}
                      onChange={(e) => setMemoData({...memoData, entity_name: e.target.value})}
                    />
                  ) : (
                    <div>{String(memoData.entity_name || '—')}</div>
                  )}
                </div>
                <div>
                  <label className={labelCls}>الحالة</label>
                  {editing ? (
                    <select
                      className={inputCls}
                      value={String(memoData.status || 'قيد المتابعة')}
                      onChange={(e) => setMemoData({...memoData, status: e.target.value})}
                    >
                      <option value="قيد المتابعة">قيد المتابعة</option>
                      <option value="تم الرد">تم الرد</option>
                      <option value="معتمد">معتمد</option>
                      <option value="مكتمل">مكتمل</option>
                      <option value="معلق">معلق</option>
                      <option value="مرفوض">مرفوض</option>
                    </select>
                  ) : (
                    <span className="inline-flex px-2 py-0.5 rounded border border-[#E3DDD1] bg-[#F7F4EE] font-medium">
                      {String(memoData.status || 'قيد المتابعة')}
                    </span>
                  )}
                </div>
              </div>

              <div>
                <label className={labelCls}>الملخص</label>
                {editing ? (
                  <textarea
                    rows={2}
                    className={inputCls}
                    value={String(memoData.summary || '')}
                    onChange={(e) => setMemoData({...memoData, summary: e.target.value})}
                  />
                ) : (
                  <div className="rounded border border-[#E3DDD1] bg-[#FAF8F4] p-2.5 text-[#16243E] whitespace-pre-wrap">
                    {String(memoData.summary || '—')}
                  </div>
                )}
              </div>

              {/* Linked Persons */}
              <div className="rounded-md border border-[#E3DDD1] bg-[#FAF8F4] p-3 space-y-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#16243E]">
                  <Link2 className="w-3.5 h-3.5" />
                  <span>الأشخاص المرتبطون بهذه المذكرة ({editing ? selectedLinkPersonIds.length : linkedPersons.length})</span>
                </div>
                {editing ? (
                  <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                    {allPersons.map((p) => (
                      <label key={p.id} className="flex items-center gap-2 bg-white border border-[#E3DDD1] rounded px-2 py-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedLinkPersonIds.includes(p.id)}
                          onChange={() => toggleLinkedPerson(p.id)}
                        />
                        <span className="truncate">
                          {p.full_name_ar || p.full_name_en} {p.passport_number ? `(${p.passport_number})` : ''}
                        </span>
                      </label>
                    ))}
                  </div>
                ) : linkedPersons.length === 0 ? (
                  <div className="text-[#6F7785]">لا يوجد أشخاص مرتبطون بعد.</div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {linkedPersons.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          if (onOpenPerson) {
                            onClose();
                            onOpenPerson(p.id);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded border border-[#C9C0AF] bg-white px-2.5 py-1 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                      >
                        <User className="w-3 h-3" />
                        <span>{p.full_name_ar || p.full_name_en}</span>
                        {p.passport_number && <span className="font-mono text-[10px] text-[#6F7785]">{p.passport_number}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {(editing || Boolean(memoData.arabic_text)) && (
                <div>
                  <label className={labelCls}>النص العربي المستخرج</label>
                  {editing ? (
                    <textarea
                      rows={4}
                      className={inputCls}
                      value={String(memoData.arabic_text || '')}
                      onChange={(e) => setMemoData({...memoData, arabic_text: e.target.value})}
                    />
                  ) : (
                    <pre className="rounded border border-[#E3DDD1] bg-white p-2.5 text-[11px] font-sans whitespace-pre-wrap max-h-40 overflow-y-auto">
                      {String(memoData.arabic_text || '')}
                    </pre>
                  )}
                </div>
              )}

              {(editing || Boolean(memoData.english_text)) && (
                <div>
                  <label className={labelCls}>النص الإنجليزي / الأرقام المستخرجة</label>
                  {editing ? (
                    <textarea
                      rows={3}
                      dir="ltr"
                      className={`${inputCls} text-left font-mono`}
                      value={String(memoData.english_text || '')}
                      onChange={(e) => setMemoData({...memoData, english_text: e.target.value})}
                    />
                  ) : (
                    <pre dir="ltr" className="rounded border border-[#E3DDD1] bg-white p-2.5 text-[11px] font-mono text-left whitespace-pre-wrap max-h-36 overflow-y-auto">
                      {String(memoData.english_text || '')}
                    </pre>
                  )}
                </div>
              )}

              <div>
                <label className={labelCls}>ملاحظات</label>
                {editing ? (
                  <textarea
                    rows={2}
                    className={inputCls}
                    value={String(memoData.notes || '')}
                    onChange={(e) => setMemoData({...memoData, notes: e.target.value})}
                  />
                ) : (
                  <div className="text-[#525B6B] whitespace-pre-wrap">{String(memoData.notes || '—')}</div>
                )}
              </div>

              {linkedRawId && onOpenRawReview && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenRawReview(linkedRawId);
                  }}
                  className="inline-flex items-center gap-1.5 font-medium text-[#16243E] underline cursor-pointer no-print"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>فتح الملف الخام المصدر للمعاينة</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Action Bar: تعديل / حفظ / حذف / طباعة / إلغاء */}
        <div className="px-5 py-3.5 border-t border-[#E3DDD1] bg-[#FAF8F4] flex flex-wrap items-center justify-between gap-2 shrink-0 no-print">
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              confirmDelete ? (
                <div className="flex items-center gap-1.5 rounded border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-xs">
                  <span className="text-[#991B1B] font-medium">نقل لسلة المحذوفات؟</span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="rounded bg-[#991B1B] px-2 py-0.5 text-white font-semibold cursor-pointer"
                  >
                    تأكيد الحذف
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded border border-[#C9C0AF] bg-white px-2 py-0.5 text-[#525B6B] cursor-pointer"
                  >
                    تراجع
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#FECACA] bg-white px-3 py-1.5 text-xs font-medium text-[#991B1B] hover:bg-[#FEF2F2] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>حذف</span>
                </button>
              )
            )}
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>طباعة</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex items-center gap-1 rounded-md border border-[#C9C0AF] bg-white px-3.5 py-1.5 text-xs font-medium text-[#525B6B] hover:bg-[#EFEAE0] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>إلغاء</span>
            </button>
            {canEdit && !editing && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1A2E] cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>تعديل</span>
              </button>
            )}
            {canEdit && editing && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#166534] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D] disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span>{saving ? 'جارٍ الحفظ...' : 'حفظ'}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
