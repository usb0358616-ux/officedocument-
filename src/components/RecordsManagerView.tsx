import React, {useEffect, useState} from 'react';
import {Plus, Trash2, Edit2, X, AlertTriangle, GitMerge, Search} from 'lucide-react';
import {apiRequest, ApiError} from '../lib/api.ts';
import {PaginationBar} from './PaginationBar.tsx';
import type {Attachment, AuthUser, Entity, Person, RawItem, RegistryEvent} from '../types.ts';

interface RecordsManagerViewProps {
  user: AuthUser;
  onOpenPerson: (personId: string) => void;
}

type RecordTab = 'persons' | 'events' | 'entities' | 'attachments';
const PAGE_SIZE = 20;

export function RecordsManagerView({user, onOpenPerson}: RecordsManagerViewProps) {
  const [tab, setTab] = useState<RecordTab>('persons');
  const [persons, setPersons] = useState<Person[]>([]);
  const [events, setEvents] = useState<RegistryEvent[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [rawItems, setRawItems] = useState<RawItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  const [tableQuery, setTableQuery] = useState('');
  const [page, setPage] = useState(1);

  const [editingPerson, setEditingPerson] = useState<Person | null>(null);
  const [showPersonForm, setShowPersonForm] = useState(false);
  const [personForm, setPersonForm] = useState({
    full_name_ar: '',
    full_name_en: '',
    passport_number: '',
    nationality: '',
    date_of_birth: '',
    gender: '',
    passport_expiry: '',
    place_of_birth: '',
    occupation: '',
    phone: '',
    notes: '',
  });
  const [duplicateAlert, setDuplicateAlert] = useState<{msg: string; isLookalike?: boolean} | null>(null);

  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');

  const [editingEvent, setEditingEvent] = useState<RegistryEvent | null>(null);
  const [showEventForm, setShowEventForm] = useState(false);
  const [eventForm, setEventForm] = useState({
    person_id: '',
    entity_id: '',
    event_type: '',
    event_date: new Date().toISOString().slice(0, 10),
    reference_number: '',
    trip_name: '',
    status: 'مكتمل',
    description: '',
  });

  const [editingEntity, setEditingEntity] = useState<Entity | null>(null);
  const [showEntityForm, setShowEntityForm] = useState(false);
  const [entityForm, setEntityForm] = useState({name: '', entity_type: 'جهة رسمية', contact_info: '', notes: '', aliases: ''});

  const [editingAttachment, setEditingAttachment] = useState<Attachment | null>(null);
  const [showAttachForm, setShowAttachForm] = useState(false);
  const [attachForm, setAttachForm] = useState({title: '', person_id: '', event_id: '', raw_item_id: '', file_type: 'مستند', notes: ''});

  const canWrite = user.role === 'admin' || user.role === 'data_entry';
  const canDelete = user.role === 'admin';

  const loadAll = async () => {
    setLoading(true);
    try {
      const [pRes, evRes, enRes, atRes, rRes] = await Promise.all([
        apiRequest<{persons: Person[]}>('/api/persons'),
        apiRequest<{events: RegistryEvent[]}>('/api/events'),
        apiRequest<{entities: Entity[]}>('/api/entities'),
        apiRequest<{attachments: Attachment[]}>('/api/attachments'),
        apiRequest<{raw_items: RawItem[]}>('/api/raw-items'),
      ]);
      setPersons(pRes.persons);
      setEvents(evRes.events);
      setEntities(enRes.entities);
      setAttachments(atRes.attachments);
      setRawItems(rRes.raw_items);
    } catch (err) {
      setNotice({type: 'err', text: err instanceof Error ? err.message : 'تعذر تحميل الجداول'});
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const flash = (type: 'ok' | 'err', text: string) => {
    setNotice({type, text});
    setTimeout(() => setNotice(null), 5000);
  };

  const openNewPerson = () => {
    setEditingPerson(null);
    setDuplicateAlert(null);
    setPersonForm({full_name_ar: '', full_name_en: '', passport_number: '', nationality: '', date_of_birth: '', gender: '', passport_expiry: '', place_of_birth: '', occupation: '', phone: '', notes: ''});
    setShowPersonForm(true);
  };

  const openEditPerson = (p: Person) => {
    setEditingPerson(p);
    setDuplicateAlert(null);
    setPersonForm({
      full_name_ar: p.full_name_ar,
      full_name_en: p.full_name_en,
      passport_number: p.passport_number,
      nationality: p.nationality,
      date_of_birth: p.date_of_birth,
      gender: p.gender,
      passport_expiry: p.passport_expiry,
      place_of_birth: p.place_of_birth || '',
      occupation: p.occupation || '',
      phone: p.phone || '',
      notes: p.notes,
    });
    setShowPersonForm(true);
  };

  const openNewEvent = () => {
    setEditingEvent(null);
    setEventForm({
      person_id: '',
      entity_id: '',
      event_type: '',
      event_date: new Date().toISOString().slice(0, 10),
      reference_number: '',
      trip_name: '',
      status: 'مكتمل',
      description: '',
    });
    setShowEventForm(true);
  };

  const openEditEvent = (ev: RegistryEvent) => {
    setEditingEvent(ev);
    setEventForm({
      person_id: ev.person_id,
      entity_id: ev.entity_id || '',
      event_type: ev.event_type,
      event_date: ev.event_date,
      reference_number: ev.reference_number || '',
      trip_name: ev.trip_name || '',
      status: ev.status || 'مكتمل',
      description: ev.description || '',
    });
    setShowEventForm(true);
  };

  const openNewEntity = () => {
    setEditingEntity(null);
    setEntityForm({name: '', entity_type: 'جهة رسمية', contact_info: '', notes: '', aliases: ''});
    setShowEntityForm(true);
  };

  const openEditEntity = (en: Entity) => {
    setEditingEntity(en);
    let aliasText = '';
    try {
      const parsed = JSON.parse(en.aliases_json || '[]');
      if (Array.isArray(parsed)) aliasText = parsed.join('، ');
    } catch {
      aliasText = '';
    }
    setEntityForm({
      name: en.name,
      entity_type: en.entity_type || 'جهة رسمية',
      contact_info: en.contact_info || '',
      notes: en.notes || '',
      aliases: aliasText,
    });
    setShowEntityForm(true);
  };

  const openNewAttachment = () => {
    setEditingAttachment(null);
    setAttachForm({title: '', person_id: '', event_id: '', raw_item_id: '', file_type: 'مستند', notes: ''});
    setShowAttachForm(true);
  };

  const openEditAttachment = (att: Attachment) => {
    setEditingAttachment(att);
    setAttachForm({
      title: att.title,
      person_id: att.person_id || '',
      event_id: att.event_id || '',
      raw_item_id: att.raw_item_id || '',
      file_type: att.file_type || 'مستند',
      notes: att.notes || '',
    });
    setShowAttachForm(true);
  };

  const savePerson = async (e: React.FormEvent, allowDuplicate = false) => {
    e.preventDefault();
    setDuplicateAlert(null);
    try {
      const payload = {
        ...personForm,
        allow_duplicate_passport: allowDuplicate,
        ...(editingPerson ? {expected_version: editingPerson.version} : {}),
      };
      if (editingPerson) {
        await apiRequest(`/api/persons/${editingPerson.id}`, {method: 'PUT', body: JSON.stringify(payload)}, `تعديل شخص: ${personForm.full_name_ar || personForm.full_name_en}`);
        flash('ok', 'تم تحديث ملف الشخص بنجاح');
      } else {
        await apiRequest('/api/persons', {method: 'POST', body: JSON.stringify(payload)}, `إضافة شخص: ${personForm.full_name_ar || personForm.full_name_en}`);
        flash('ok', 'تم إنشاء ملف الشخص بنجاح');
      }
      setShowPersonForm(false);
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.data.duplicate_person) {
        setDuplicateAlert({msg: err.message, isLookalike: Boolean(err.data.is_lookalike)});
        return;
      }
      if (err instanceof ApiError && err.data.queued_offline) {
        setShowPersonForm(false);
        flash('ok', err.message);
        return;
      }
      flash('err', err instanceof Error ? err.message : 'تعذر حفظ ملف الشخص');
    }
  };

  const handleMergePersons = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeSourceId || !mergeTargetId || mergeSourceId === mergeTargetId) {
      flash('err', 'يرجى اختيار ملفين مختلفين للدمج');
      return;
    }
    try {
      const res = await apiRequest<{events_moved: number; attachments_moved: number}>('/api/persons/merge', {
        method: 'POST',
        body: JSON.stringify({source_person_id: mergeSourceId, target_person_id: mergeTargetId}),
      });
      setShowMergeModal(false);
      setMergeSourceId('');
      setMergeTargetId('');
      flash('ok', `تم الدمج بنجاح ونقل ${res.events_moved} حدث و${res.attachments_moved} مرفق إلى الملف المعتمد.`);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشلت عملية الدمج');
    }
  };

  const saveEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingEvent) {
        await apiRequest(
          `/api/events/${editingEvent.id}`,
          {method: 'PUT', body: JSON.stringify({...eventForm, expected_version: editingEvent.version})},
          `تعديل حدث: ${eventForm.event_type}`
        );
        flash('ok', 'تم تحديث الحدث بنجاح');
      } else {
        const res = await apiRequest<{warnings?: string[]}>('/api/events', {method: 'POST', body: JSON.stringify(eventForm)}, `إضافة حدث: ${eventForm.event_type}`);
        flash('ok', res.warnings?.length ? `تم الحفظ مع تنبيه: ${res.warnings.join(' · ')}` : 'تم تسجيل الحدث بنجاح');
      }
      setShowEventForm(false);
      setEditingEvent(null);
      await loadAll();
    } catch (err) {
      if (err instanceof ApiError && err.data.queued_offline) {
        setShowEventForm(false);
        flash('ok', err.message);
        return;
      }
      flash('err', err instanceof Error ? err.message : 'فشل حفظ الحدث');
    }
  };

  const saveEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const aliases = entityForm.aliases.split(/[,،]/).map((s) => s.trim()).filter(Boolean);
      if (editingEntity) {
        await apiRequest(
          `/api/entities/${editingEntity.id}`,
          {method: 'PUT', body: JSON.stringify({...entityForm, aliases, expected_version: editingEntity.version})},
          `تعديل جهة: ${entityForm.name}`
        );
        flash('ok', 'تم تحديث الجهة بنجاح');
      } else {
        await apiRequest('/api/entities', {method: 'POST', body: JSON.stringify({...entityForm, aliases})}, `إضافة جهة: ${entityForm.name}`);
        flash('ok', 'تمت إضافة الجهة بنجاح');
      }
      setShowEntityForm(false);
      setEditingEntity(null);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشل حفظ الجهة');
    }
  };

  const saveAttachment = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingAttachment) {
        await apiRequest(`/api/attachments/${editingAttachment.id}`, {method: 'PUT', body: JSON.stringify(attachForm)});
        flash('ok', 'تم تحديث بيانات المرفق بنجاح');
      } else {
        await apiRequest('/api/attachments', {method: 'POST', body: JSON.stringify(attachForm)});
        flash('ok', 'تم ربط المرفق بنجاح');
      }
      setShowAttachForm(false);
      setEditingAttachment(null);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'فشل حفظ المرفق');
    }
  };

  const handleDelete = async (endpoint: string, label: string) => {
    try {
      await apiRequest(endpoint, {method: 'DELETE'});
      flash('ok', `تم حذف ${label}`);
      await loadAll();
    } catch (err) {
      flash('err', err instanceof Error ? err.message : 'تعذر الحذف');
    }
  };

  // Filtered + paginated views
  const q = tableQuery.trim().toLowerCase();
  const filteredPersons = q
    ? persons.filter(
        (p) =>
          (p.full_name_ar || '').toLowerCase().includes(q) ||
          (p.full_name_en || '').toLowerCase().includes(q) ||
          (p.passport_number || '').toLowerCase().includes(q) ||
          (p.nationality || '').toLowerCase().includes(q)
      )
    : persons;
  const filteredEvents = q
    ? events.filter(
        (ev) =>
          (ev.event_type || '').toLowerCase().includes(q) ||
          (ev.full_name_ar || '').toLowerCase().includes(q) ||
          (ev.full_name_en || '').toLowerCase().includes(q) ||
          (ev.entity_name || '').toLowerCase().includes(q) ||
          (ev.reference_number || '').toLowerCase().includes(q) ||
          (ev.trip_name || '').toLowerCase().includes(q)
      )
    : events;
  const filteredEntities = q
    ? entities.filter(
        (en) =>
          (en.name || '').toLowerCase().includes(q) ||
          (en.entity_type || '').toLowerCase().includes(q) ||
          (en.contact_info || '').toLowerCase().includes(q)
      )
    : entities;
  const filteredAttachments = q
    ? attachments.filter(
        (a) =>
          (a.title || '').toLowerCase().includes(q) ||
          (a.full_name_ar || '').toLowerCase().includes(q) ||
          (a.original_filename || '').toLowerCase().includes(q)
      )
    : attachments;

  const pagedPersons = filteredPersons.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedEvents = filteredEvents.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedEntities = filteredEntities.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedAttachments = filteredAttachments.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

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

      {/* Segmented tabs + search + primary add button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#EFEAE0] rounded-md overflow-x-auto">
          {(
            [
              ['persons', `الأشخاص (${persons.length})`],
              ['events', `الأحداث (${events.length})`],
              ['entities', `الجهات (${entities.length})`],
              ['attachments', `المرفقات (${attachments.length})`],
            ] as Array<[RecordTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setTab(id);
                setPage(1);
                setTableQuery('');
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                tab === id ? 'bg-white text-[#16243E]' : 'text-[#525B6B] hover:text-[#16243E]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#6F7785] absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableQuery}
              onChange={(e) => {
                setTableQuery(e.target.value);
                setPage(1);
              }}
              placeholder="بحث سريع في الجدول..."
              className="rounded-md border border-[#C9C0AF] bg-white pr-8 pl-3 py-1.5 text-xs w-52"
            />
          </div>

          {canWrite && tab === 'persons' && persons.length >= 2 && (
            <button
              type="button"
              onClick={() => setShowMergeModal(true)}
              className="flex items-center gap-1.5 rounded-md border border-[#9A3412] bg-[#FFF7ED] px-3.5 py-2 text-xs font-medium text-[#9A3412] hover:bg-[#FFEDD5] whitespace-nowrap cursor-pointer"
            >
              <GitMerge className="w-3.5 h-3.5" />
              <span>دمج ملفين</span>
            </button>
          )}

          {canWrite && (
            <button
              type="button"
              onClick={() => {
                if (tab === 'persons') openNewPerson();
                if (tab === 'events') openNewEvent();
                if (tab === 'entities') openNewEntity();
                if (tab === 'attachments') openNewAttachment();
              }}
              className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {tab === 'persons' ? 'إضافة شخص' : tab === 'events' ? 'إضافة حدث' : tab === 'entities' ? 'إضافة جهة' : 'إضافة مرفق'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Data Table Area */}
      <div className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
        {loading ? (
          <div className="py-12 text-center text-sm text-[#525B6B]">جارٍ تحميل السجلات...</div>
        ) : tab === 'persons' ? (
          filteredPersons.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#6F7785]">لا يوجد أشخاص مطابقون.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-4 py-3 font-medium">الاسم العربي</th>
                    <th className="px-4 py-3 font-medium">الاسم الإنجليزي</th>
                    <th className="px-4 py-3 font-medium">رقم الجواز</th>
                    <th className="px-4 py-3 font-medium">الجنسية</th>
                    <th className="px-4 py-3 font-medium">الميلاد</th>
                    <th className="px-4 py-3 font-medium">الأحداث</th>
                    <th className="px-4 py-3 font-medium">الجهاز</th>
                    <th className="px-4 py-3 font-medium">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {pagedPersons.map((p) => (
                    <tr key={p.id} className="hover:bg-[#F7F4EE]/50">
                      <td className="px-4 py-3 font-medium text-[#16243E]">
                        <button type="button" onClick={() => onOpenPerson(p.id)} className="hover:underline text-right cursor-pointer">
                          {p.full_name_ar || '—'}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-xs text-[#525B6B] ltr-inline text-right">{p.full_name_en || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs ltr-inline text-right">{p.passport_number || '—'}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">{p.nationality || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">{p.date_of_birth || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">{p.events_count || 0}</td>
                      <td className="px-4 py-3 text-[11px] text-[#6F7785]">{p.device_name}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          {canWrite && (
                            <button type="button" onClick={() => openEditPerson(p)} className="p-1 text-[#525B6B] hover:text-[#16243E] cursor-pointer" title="تعديل">
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button type="button" onClick={() => void handleDelete(`/api/persons/${p.id}`, 'الملف')} className="p-1 text-[#991B1B] hover:text-[#7F1D1D] cursor-pointer" title="حذف">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <PaginationBar page={page} pageSize={PAGE_SIZE} totalItems={filteredPersons.length} onPageChange={setPage} />
            </div>
          )
        ) : tab === 'events' ? (
          filteredEvents.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#6F7785]">لا توجد أحداث مطابقة.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-4 py-3 font-medium">التاريخ</th>
                    <th className="px-4 py-3 font-medium">الشخص</th>
                    <th className="px-4 py-3 font-medium">نوع الحدث</th>
                    <th className="px-4 py-3 font-medium">الجهة</th>
                    <th className="px-4 py-3 font-medium">المرجع / المحضر</th>
                    <th className="px-4 py-3 font-medium">الرحلة / الكشف</th>
                    <th className="px-4 py-3 font-medium">الحالة</th>
                    {(canWrite || canDelete) && <th className="px-4 py-3 font-medium">إجراءات</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {pagedEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-[#F7F4EE]/50">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">{ev.event_date}</td>
                      <td className="px-4 py-3 font-medium text-[#16243E]">
                        <button type="button" onClick={() => onOpenPerson(ev.person_id)} className="hover:underline cursor-pointer">
                          {ev.full_name_ar || ev.full_name_en}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-xs">{ev.event_type}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">{ev.entity_name || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs ltr-inline text-right">{ev.reference_number || '—'}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">{ev.trip_name || '—'}</td>
                      <td className="px-4 py-3 text-xs">{ev.status}</td>
                      {(canWrite || canDelete) && (
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {canWrite && (
                              <button type="button" onClick={() => openEditEvent(ev)} className="p-1 text-[#525B6B] hover:text-[#16243E] cursor-pointer" title="تعديل الحدث">
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDelete && (
                              <button type="button" onClick={() => void handleDelete(`/api/events/${ev.id}`, 'الحدث')} className="p-1 text-[#991B1B] cursor-pointer" title="حذف">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              <PaginationBar page={page} pageSize={PAGE_SIZE} totalItems={filteredEvents.length} onPageChange={setPage} />
            </div>
          )
        ) : tab === 'entities' ? (
          filteredEntities.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#6F7785]">لا توجد جهات مطابقة.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-right">
                <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                  <tr>
                    <th className="px-4 py-3 font-medium">اسم الجهة الموحد</th>
                    <th className="px-4 py-3 font-medium">النوع</th>
                    <th className="px-4 py-3 font-medium">التواصل</th>
                    <th className="px-4 py-3 font-medium">الأحداث</th>
                    <th className="px-4 py-3 font-medium">الجهاز</th>
                    {(canWrite || canDelete) && <th className="px-4 py-3 font-medium">إجراءات</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E3DDD1]">
                  {pagedEntities.map((en) => (
                    <tr key={en.id} className="hover:bg-[#F7F4EE]/50">
                      <td className="px-4 py-3 font-medium text-[#16243E]">{en.name}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">{en.entity_type}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">{en.contact_info || '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums">{en.events_count || 0}</td>
                      <td className="px-4 py-3 text-[11px] text-[#6F7785]">{en.device_name}</td>
                      {(canWrite || canDelete) && (
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            {canWrite && (
                              <button type="button" onClick={() => openEditEntity(en)} className="p-1 text-[#525B6B] hover:text-[#16243E] cursor-pointer" title="تعديل الجهة">
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {canDelete && (
                              <button type="button" onClick={() => void handleDelete(`/api/entities/${en.id}`, 'الجهة')} className="p-1 text-[#991B1B] cursor-pointer" title="حذف">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              <PaginationBar page={page} pageSize={PAGE_SIZE} totalItems={filteredEntities.length} onPageChange={setPage} />
            </div>
          )
        ) : filteredAttachments.length === 0 ? (
          <div className="py-12 text-center text-sm text-[#6F7785]">لا توجد مرفقات مطابقة.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                <tr>
                  <th className="px-4 py-3 font-medium">العنوان</th>
                  <th className="px-4 py-3 font-medium">النوع</th>
                  <th className="px-4 py-3 font-medium">الشخص</th>
                  <th className="px-4 py-3 font-medium">الملف الخام</th>
                  {(canWrite || canDelete) && <th className="px-4 py-3 font-medium">إجراءات</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {pagedAttachments.map((att) => (
                  <tr key={att.id} className="hover:bg-[#F7F4EE]/50">
                    <td className="px-4 py-3 font-medium text-[#16243E]">{att.title}</td>
                    <td className="px-4 py-3 text-xs text-[#525B6B]">{att.file_type}</td>
                    <td className="px-4 py-3 text-xs">{att.full_name_ar || att.full_name_en || '—'}</td>
                    <td className="px-4 py-3 text-xs text-[#525B6B]">{att.original_filename || '—'}</td>
                    {(canWrite || canDelete) && (
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          {canWrite && (
                            <button type="button" onClick={() => openEditAttachment(att)} className="p-1 text-[#525B6B] hover:text-[#16243E] cursor-pointer" title="تعديل المرفق">
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button type="button" onClick={() => void handleDelete(`/api/attachments/${att.id}`, 'ربط المرفق')} className="p-1 text-[#991B1B] cursor-pointer" title="حذف">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <PaginationBar page={page} pageSize={PAGE_SIZE} totalItems={filteredAttachments.length} onPageChange={setPage} />
          </div>
        )}
      </div>

      {/* Modal: Merge Two Persons */}
      {showMergeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4">
          <div className="w-full max-w-lg rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E] flex items-center gap-2">
                <GitMerge className="w-4 h-4 text-[#9A3412]" />
                <span>دمج ملف شخص مكرر يدوياً</span>
              </h3>
              <button type="button" onClick={() => setShowMergeModal(false)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <div className="rounded-md border border-[#FED7AA] bg-[#FFF7ED] p-3 text-xs text-[#9A3412]">
              ينقل الدمج كافة الأحداث والمرفقات ومصادر الملفات الخام من «الملف المكرر» إلى «الملف المعتمد» مع الاحتفاظ بملاحظة توثيقية في سجل التدقيق. لا ينفذ النظام أي دمج تلقائي أبداً.
            </div>
            <form onSubmit={(e) => void handleMergePersons(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الملف المكرر (سيُدمج ويُزال بعد نقل كل روابطه) *</label>
                <select required value={mergeSourceId} onChange={(e) => setMergeSourceId(e.target.value)} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white">
                  <option value="">اختر الملف المكرر...</option>
                  {persons.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name_ar || p.full_name_en} {p.passport_number ? `(${p.passport_number})` : ''} — {p.events_count || 0} حدث
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الملف المعتمد (سيبقى وتُجمع فيه كافة الأحداث والمرفقات) *</label>
                <select required value={mergeTargetId} onChange={(e) => setMergeTargetId(e.target.value)} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white">
                  <option value="">اختر الملف المعتمد...</option>
                  {persons.filter((p) => p.id !== mergeSourceId).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name_ar || p.full_name_en} {p.passport_number ? `(${p.passport_number})` : ''} — {p.events_count || 0} حدث
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowMergeModal(false)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs font-medium cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#9A3412] px-5 py-2 text-xs font-medium text-white hover:bg-[#7C2D12] cursor-pointer">تنفيذ الدمج بأمري</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Person Form */}
      {showPersonForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-lg border border-[#E3DDD1] bg-white p-6">
            <div className="flex items-center justify-between pb-4 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E]">{editingPerson ? 'تعديل ملف شخص' : 'إضافة ملف شخص جديد'}</h3>
              <button type="button" onClick={() => setShowPersonForm(false)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => void savePerson(e, false)} className="mt-4 space-y-4">
              {duplicateAlert && (
                <div className="rounded-md border border-[#FED7AA] bg-[#FFF7ED] p-3 text-xs text-[#9A3412] space-y-2">
                  <div className="flex items-center gap-2 font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{duplicateAlert.msg}</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => void savePerson(e, true)}
                    className="rounded border border-[#9A3412] px-3 py-1 text-xs font-medium hover:bg-[#FFEDD5] cursor-pointer"
                  >
                    حفظ كسجل منفصل على مسؤوليتي
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الاسم العربي *</label>
                  <input type="text" value={personForm.full_name_ar} onChange={(e) => setPersonForm({...personForm, full_name_ar: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الاسم الإنجليزي</label>
                  <input type="text" dir="ltr" value={personForm.full_name_en} onChange={(e) => setPersonForm({...personForm, full_name_en: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm text-left" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">رقم الجواز</label>
                  <input type="text" dir="ltr" value={personForm.passport_number} onChange={(e) => setPersonForm({...personForm, passport_number: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm font-mono text-left" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الجنسية</label>
                  <input type="text" value={personForm.nationality} onChange={(e) => setPersonForm({...personForm, nationality: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">تاريخ الميلاد</label>
                  <input type="date" value={personForm.date_of_birth} onChange={(e) => setPersonForm({...personForm, date_of_birth: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">تاريخ انتهاء الجواز</label>
                  <input type="date" value={personForm.passport_expiry} onChange={(e) => setPersonForm({...personForm, passport_expiry: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الجنس</label>
                  <select value={personForm.gender} onChange={(e) => setPersonForm({...personForm, gender: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                    <option value="">غير محدد</option>
                    <option value="ذكر">ذكر</option>
                    <option value="أنثى">أنثى</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">محل الميلاد</label>
                  <input type="text" value={personForm.place_of_birth} onChange={(e) => setPersonForm({...personForm, place_of_birth: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">المهنة</label>
                  <input type="text" value={personForm.occupation} onChange={(e) => setPersonForm({...personForm, occupation: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">رقم الهاتف</label>
                  <input type="text" dir="ltr" value={personForm.phone} onChange={(e) => setPersonForm({...personForm, phone: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm font-mono text-left" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">ملاحظات</label>
                <textarea rows={2} value={personForm.notes} onChange={(e) => setPersonForm({...personForm, notes: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowPersonForm(false)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs font-medium cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] cursor-pointer">حفظ</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Event Form (Create + Edit) */}
      {showEventForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-lg border border-[#E3DDD1] bg-white p-6">
            <div className="flex items-center justify-between pb-4 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E]">{editingEvent ? 'تعديل حدث' : 'إضافة حدث جديد'}</h3>
              <button type="button" onClick={() => setShowEventForm(false)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => void saveEvent(e)} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الشخص *</label>
                <select required value={eventForm.person_id} onChange={(e) => setEventForm({...eventForm, person_id: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                  <option value="">اختر الشخص...</option>
                  {persons.map((p) => (
                    <option key={p.id} value={p.id}>{p.full_name_ar || p.full_name_en} {p.passport_number ? `(${p.passport_number})` : ''}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">نوع الحدث *</label>
                  <input type="text" required value={eventForm.event_type} onChange={(e) => setEventForm({...eventForm, event_type: e.target.value})} placeholder="مثال: رحلة / محضر / مراجعة" className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">تاريخ الحدث *</label>
                  <input type="date" required value={eventForm.event_date} onChange={(e) => setEventForm({...eventForm, event_date: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الجهة</label>
                  <select value={eventForm.entity_id} onChange={(e) => setEventForm({...eventForm, entity_id: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                    <option value="">بدون جهة</option>
                    {entities.map((en) => <option key={en.id} value={en.id}>{en.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">رقم المرجع / المحضر</label>
                  <input type="text" value={eventForm.reference_number} onChange={(e) => setEventForm({...eventForm, reference_number: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الرحلة / الكشف</label>
                  <input type="text" value={eventForm.trip_name} onChange={(e) => setEventForm({...eventForm, trip_name: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#16243E] mb-1">الحالة</label>
                  <select value={eventForm.status} onChange={(e) => setEventForm({...eventForm, status: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                    <option value="مكتمل">مكتمل</option>
                    <option value="قيد المتابعة">قيد المتابعة</option>
                    <option value="معلق">معلق</option>
                    <option value="مغلق">مغلق</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الوصف والتفاصيل</label>
                <textarea rows={2} value={eventForm.description} onChange={(e) => setEventForm({...eventForm, description: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowEventForm(false)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs font-medium cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white cursor-pointer">{editingEvent ? 'تحديث الحدث' : 'حفظ الحدث'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Entity Form (Create + Edit) */}
      {showEntityForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#E3DDD1] bg-white p-6">
            <div className="flex items-center justify-between pb-4 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E]">{editingEntity ? 'تعديل جهة' : 'إضافة جهة جديدة'}</h3>
              <button type="button" onClick={() => setShowEntityForm(false)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => void saveEntity(e)} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">اسم الجهة الموحد *</label>
                <input type="text" required value={entityForm.name} onChange={(e) => setEntityForm({...entityForm, name: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">أسماء بديلة (مفصولة بفاصلة)</label>
                <input type="text" value={entityForm.aliases} onChange={(e) => setEntityForm({...entityForm, aliases: e.target.value})} placeholder="تساعد على توحيد الجهات في الوارد" className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">النوع</label>
                <input type="text" value={entityForm.entity_type} onChange={(e) => setEntityForm({...entityForm, entity_type: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">بيانات التواصل</label>
                <input type="text" value={entityForm.contact_info} onChange={(e) => setEntityForm({...entityForm, contact_info: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">ملاحظات</label>
                <textarea rows={2} value={entityForm.notes} onChange={(e) => setEntityForm({...entityForm, notes: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowEntityForm(false)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs font-medium cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white cursor-pointer">{editingEntity ? 'تحديث الجهة' : 'حفظ الجهة'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Attachment Form (Create + Edit) */}
      {showAttachForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4">
          <div className="w-full max-w-md rounded-lg border border-[#E3DDD1] bg-white p-6">
            <div className="flex items-center justify-between pb-4 border-b border-[#E3DDD1]">
              <h3 className="text-base font-bold text-[#16243E]">{editingAttachment ? 'تعديل بيانات المرفق' : 'ربط مرفق جديد'}</h3>
              <button type="button" onClick={() => setShowAttachForm(false)} className="p-1 text-[#525B6B] cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={(e) => void saveAttachment(e)} className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">عنوان المرفق *</label>
                <input type="text" required value={attachForm.title} onChange={(e) => setAttachForm({...attachForm, title: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">النوع</label>
                <input type="text" value={attachForm.file_type} onChange={(e) => setAttachForm({...attachForm, file_type: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الشخص</label>
                <select value={attachForm.person_id} onChange={(e) => setAttachForm({...attachForm, person_id: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                  <option value="">—</option>
                  {persons.map((p) => <option key={p.id} value={p.id}>{p.full_name_ar || p.full_name_en}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">الملف الخام المرتبط</label>
                <select value={attachForm.raw_item_id} onChange={(e) => setAttachForm({...attachForm, raw_item_id: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm bg-white">
                  <option value="">—</option>
                  {rawItems.map((r) => <option key={r.id} value={r.id}>{r.original_filename}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1">ملاحظات</label>
                <textarea rows={2} value={attachForm.notes} onChange={(e) => setAttachForm({...attachForm, notes: e.target.value})} className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowAttachForm(false)} className="rounded-md border border-[#C9C0AF] px-4 py-2 text-xs font-medium cursor-pointer">إلغاء</button>
                <button type="submit" className="rounded-md bg-[#16243E] px-5 py-2 text-xs font-medium text-white cursor-pointer">{editingAttachment ? 'تحديث المرفق' : 'حفظ الربط'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
