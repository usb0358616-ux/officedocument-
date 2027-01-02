import React, {useEffect, useState} from 'react';
import {Upload, FolderArchive, RefreshCw, AlertTriangle, CheckCircle2, Eye, Database, Download, Search} from 'lucide-react';
import {apiRequest, buildAuthedFileUrl, downloadFileWithProgress, uploadRawFiles} from '../lib/api.ts';
import {completeTransfer, failTransfer, startTransfer, type TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {PaginationBar} from './PaginationBar.tsx';
import {WatchFolderPanel} from './WatchFolderPanel.tsx';
import {formatDateTimeAr, formatFileSize, formatRawStatus, type AuthUser, type Entity, type RawItem} from '../types.ts';

interface RawVaultViewProps {
  user: AuthUser;
  onOpenReview: (rawItemId: string) => void;
}

export function RawVaultView({user, onOpenReview}: RawVaultViewProps) {
  const [items, setItems] = useState<RawItem[]>([]);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [tableQuery, setTableQuery] = useState('');
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 20;
  const [loading, setLoading] = useState(true);

  const [senderName, setSenderName] = useState(user.full_name || '');
  const [senderEntityId, setSenderEntityId] = useState('');
  const [senderEntityName, setSenderEntityName] = useState('');
  const [isLegacyImport, setIsLegacyImport] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<TransferProgressEvent | null>(null);
  const [uploadBatchLabel, setUploadBatchLabel] = useState('');
  const [uploadReport, setUploadReport] = useState<Array<{
    id?: string;
    original_filename: string;
    duplicate_of?: {id: string; original_filename: string; received_at: string} | null;
    queued?: boolean;
    status?: string;
    processing_notes?: string;
  }>>([]);
  const [error, setError] = useState('');

  const canUpload = user.role === 'admin' || user.role === 'data_entry';

  const loadData = async () => {
    setLoading(true);
    try {
      const [rRes, eRes] = await Promise.all([
        apiRequest<{raw_items: RawItem[]}>(`/api/raw-items${statusFilter ? `?status=${statusFilter}` : ''}`),
        apiRequest<{entities: Entity[]}>('/api/entities'),
      ]);
      setItems(rRes.raw_items);
      setEntities(eRes.entities);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل مخزن البيانات الخام');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setPage(1);
    void loadData();
  }, [statusFilter]);

  const filteredItems = tableQuery.trim()
    ? items.filter((it) => {
        const q = tableQuery.trim().toLowerCase();
        return (
          it.original_filename.toLowerCase().includes(q) ||
          (it.sender_name || '').toLowerCase().includes(q) ||
          (it.sender_entity_name || '').toLowerCase().includes(q) ||
          (it.relative_path || '').toLowerCase().includes(q) ||
          (it.sha256_hash || '').toLowerCase().includes(q)
        );
      })
    : items;
  const pagedItems = filteredItems.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    setUploading(true);
    setError('');
    setUploadReport([]);
    const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
    setUploadBatchLabel(files.length === 1 ? `جارٍ رفع: ${files[0].name}` : `جارٍ رفع ${files.length} ملفات`);
    setUploadProgress({
      id: 'init',
      progress: totalBytes > 0 ? 0 : null,
      loaded: 0,
      total: totalBytes,
      status: 'active',
      detail: 'جارٍ بدء الرفع...',
    });

    const selectedEnt = entities.find((en) => en.id === senderEntityId);
    try {
      const res = await uploadRawFiles(
        files,
        {
          sender_name: senderName,
          sender_entity_id: senderEntityId,
          sender_entity_name: selectedEnt ? selectedEnt.name : senderEntityName,
          is_legacy_import: isLegacyImport,
          auto_process: true,
        },
        (ev) => setUploadProgress(ev)
      );
      if (res.queued_offline) {
        setUploadReport([{original_filename: files[0].name, queued: true}]);
        setUploadProgress(null);
      } else if (res.uploaded) {
        setUploadReport(
          res.uploaded.map((u) => ({
            id: String(u.id || ''),
            original_filename: String(u.original_filename || ''),
            duplicate_of: (u.duplicate_of as {id: string; original_filename: string; received_at: string} | null) || null,
            status: u.status ? String(u.status) : undefined,
            processing_notes: u.processing_notes ? String(u.processing_notes) : undefined,
          }))
        );
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل رفع الملفات');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleReprocess = async (item: RawItem) => {
    const trId = startTransfer({
      label: `إعادة معالجة: ${item.original_filename}`,
      kind: 'process',
      progress: null,
      detail: 'جارٍ استخراج البيانات وتحليلها...',
    });
    try {
      await apiRequest(`/api/raw-items/${item.id}/process`, {method: 'POST'});
      completeTransfer(trId, 'جاهز في شاشة المراجعة');
      onOpenReview(item.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذرت إعادة المعالجة';
      failTransfer(trId, msg);
      setError(msg);
    }
  };

  const handleDownloadOriginal = async (item: RawItem) => {
    try {
      await downloadFileWithProgress(`/api/raw-items/${item.id}/file`, {
        label: `تنزيل الأصل: ${item.original_filename}`,
        filename: item.original_filename,
        kind: 'download',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنزيل الملف الأصلي');
    }
  };

  return (
    <div className="space-y-6">
      {/* Local Watch / Hot Folder Automation */}
      <WatchFolderPanel
        user={user}
        entities={entities}
        onOpenReview={onOpenReview}
        onImported={() => void loadData()}
      />

      {/* Upload & Legacy Batch Import Zone */}
      {canUpload && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E3DDD1]">
            <div>
              <h3 className="text-sm font-bold text-[#16243E]">استقبال الوارد الخام ونقل البيانات القديمة</h3>
              <p className="text-xs text-[#525B6B] mt-0.5">
                يُحفظ كل ملف أولاً كما هو داخل مجلد <span className="font-mono ltr-inline">YYYY/MM/DD</span> ببصمة SHA-256 غير قابلة للتعديل أو الحذف قبل بدء أي معالجة.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() =>
                  void downloadFileWithProgress('/api/import/template.xlsx', {
                    label: 'تحميل قالب Excel الموحد',
                    filename: 'قالب_الاستيراد_الموحد.xlsx',
                    kind: 'download',
                  }).catch((err) => setError(err instanceof Error ? err.message : 'تعذر تحميل القالب'))
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-[#16243E] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تحميل قالب Excel موحد</span>
              </button>
              <label className="flex items-center gap-2 text-xs font-medium text-[#16243E] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isLegacyImport}
                  onChange={(e) => setIsLegacyImport(e.target.checked)}
                  className="rounded border-[#C9C0AF]"
                />
                <Database className="w-3.5 h-3.5 text-[#525B6B]" />
                <span>دفعة نقل بيانات قديمة</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#16243E] mb-1">اسم المرسل</label>
              <input
                type="text"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#16243E] mb-1">الجهة المرسلة (مسجلة)</label>
              <select
                value={senderEntityId}
                onChange={(e) => setSenderEntityId(e.target.value)}
                className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white"
              >
                <option value="">أو اكتب اسم جهة جديدة...</option>
                {entities.map((en) => (
                  <option key={en.id} value={en.id}>{en.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#16243E] mb-1">اسم جهة جديدة (اختياري)</label>
              <input
                type="text"
                disabled={Boolean(senderEntityId)}
                value={senderEntityName}
                onChange={(e) => setSenderEntityName(e.target.value)}
                placeholder="مثال: إدارة الجوازات"
                className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-xs bg-white disabled:bg-[#F7F4EE]"
              />
            </div>
          </div>

          <label className="flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-[#C9C0AF] bg-[#F7F4EE]/60 px-6 py-7 hover:bg-[#EFEAE0]/70 transition-colors cursor-pointer">
            <Upload className="w-6 h-6 text-[#16243E]" />
            <div className="text-sm font-medium text-[#16243E]">
              {uploading
                ? `جارٍ الرفع والحفظ في مخزن الخام...${uploadProgress?.progress !== null && uploadProgress?.progress !== undefined ? ` (${uploadProgress.progress}%)` : ''}`
                : 'اختر ملفاً أو عدة ملفات (Excel، CSV، Word، PDF، أو صور جوازات ومستندات)'}
            </div>
            <div className="text-xs text-[#6F7785]">يمكن رفع دفعة كاملة من البيانات القديمة دفعة واحدة</div>
            <input
              type="file"
              multiple
              disabled={uploading}
              accept=".xlsx,.xls,.csv,.docx,.pdf,.txt,.jpg,.jpeg,.png,.webp,.bmp,.tif,.tiff"
              onChange={(e) => void handleFilesSelected(e)}
              className="hidden"
            />
          </label>

          {uploadProgress && (uploading || uploadProgress.status === 'done' || uploadProgress.status === 'error') && (
            <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/60 px-4 py-3">
              <ProgressBar
                percent={uploadProgress.progress}
                label={uploadBatchLabel}
                detail={uploadProgress.detail}
                loaded={uploadProgress.loaded}
                total={uploadProgress.total}
                tone={
                  uploadProgress.status === 'done'
                    ? 'green'
                    : uploadProgress.status === 'error'
                    ? 'red'
                    : uploadProgress.status === 'processing'
                    ? 'orange'
                    : 'navy'
                }
              />
            </div>
          )}

          {error && (
            <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">{error}</div>
          )}

          {uploadReport.length > 0 && (
            <div className="space-y-2">
              {uploadReport.map((u, idx) => (
                <div
                  key={idx}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-xs ${
                    u.duplicate_of
                      ? 'border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]'
                      : u.queued
                      ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                      : 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {u.duplicate_of ? (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>
                      <strong>{u.original_filename}</strong> —{' '}
                      {u.queued
                        ? 'حُفظ محلياً في طابور الانتظار وسيُرفع عند عودة الشبكة'
                        : u.duplicate_of
                        ? `هذا الملف مستلم من قبل بتاريخ ${formatDateTimeAr(u.duplicate_of.received_at)} ولم يُعالج تلقائياً`
                        : u.status === 'processed'
                        ? u.processing_notes || 'تم الاعتماد التلقائي بالكامل وحفظ البيانات السليمة مباشرة في السجل'
                        : u.processing_notes
                        ? u.processing_notes
                        : 'تم الحفظ في مخزن الخام وتجهيزه لشاشة المراجعة'}
                    </span>
                  </div>
                  {u.id && !u.queued && u.status !== 'processed' && (
                    <button
                      type="button"
                      onClick={() => {
                        if (u.duplicate_of) {
                          const found = items.find((it) => it.id === u.id);
                          if (found) void handleReprocess(found);
                          else onOpenReview(u.id!);
                        } else {
                          onOpenReview(u.id!);
                        }
                      }}
                      className="font-semibold underline whitespace-nowrap cursor-pointer"
                    >
                      {u.duplicate_of ? 'إعادة المعالجة بأمري' : 'فتح شاشة المراجعة'}
                    </button>
                  )}
                  {u.id && !u.queued && u.status === 'processed' && (
                    <span className="font-semibold whitespace-nowrap">معتمد تلقائياً</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Filter strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#EFEAE0] rounded-md overflow-x-auto">
          {[
            ['', 'الكل'],
            ['new', 'جديد'],
            ['processing', 'قيد المعالجة'],
            ['needs_review', 'يحتاج مراجعة'],
            ['processed', 'تمت معالجته'],
          ].map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setStatusFilter(val)}
              className={`px-3 py-1.5 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                statusFilter === val ? 'bg-white text-[#16243E]' : 'text-[#525B6B] hover:text-[#16243E]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#6F7785] absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={tableQuery}
              onChange={(e) => {
                setTableQuery(e.target.value);
                setPage(1);
              }}
              placeholder="بحث في الملفات الخام..."
              className="rounded-md border border-[#C9C0AF] bg-white pr-8 pl-3 py-1.5 text-xs w-56"
            />
          </div>
          <div className="text-xs text-[#6F7785] tabular-nums">
            إجمالي الملفات: {filteredItems.length}
          </div>
        </div>
      </div>

      {/* Immutable Raw Items Table */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
        {loading ? (
          <div className="py-12 text-center text-sm text-[#525B6B]">جارٍ تحميل مخزن الخام...</div>
        ) : filteredItems.length === 0 ? (
          <div className="py-12 text-center text-sm text-[#6F7785] flex flex-col items-center gap-2">
            <FolderArchive className="w-8 h-8 text-[#C9C0AF]" />
            <span>{tableQuery ? 'لا توجد ملفات مطابقة للبحث.' : 'مخزن البيانات الخام فارغ حالياً.'}</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#F7F4EE] text-xs text-[#525B6B] border-b border-[#E3DDD1]">
                <tr>
                  <th className="px-4 py-3 font-medium">الملف الأصلي</th>
                  <th className="px-4 py-3 font-medium">المسار (سنة/شهر/يوم)</th>
                  <th className="px-4 py-3 font-medium">الحجم</th>
                  <th className="px-4 py-3 font-medium">المرسل / الجهة</th>
                  <th className="px-4 py-3 font-medium">الاستقبال</th>
                  <th className="px-4 py-3 font-medium">الحالة</th>
                  <th className="px-4 py-3 font-medium">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3DDD1]">
                {pagedItems.map((item) => {
                  const st = formatRawStatus(item.status);
                  return (
                    <tr key={item.id} className="hover:bg-[#F7F4EE]/50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-[#16243E]">{item.original_filename}</div>
                        <div className="text-[11px] text-[#6F7785] mt-0.5 font-mono ltr-inline text-right">
                          SHA-256: {item.sha256_hash.slice(0, 14)}...
                          {item.is_legacy_import ? ' · استيراد قديم' : ''}
                          {item.duplicate_of_id ? ' · مكرر' : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[11px] text-[#525B6B] ltr-inline text-right whitespace-nowrap">
                        {item.relative_path}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">{formatFileSize(item.file_size)}</td>
                      <td className="px-4 py-3 text-xs text-[#525B6B]">
                        {item.sender_name || '—'}
                        {item.sender_entity_name ? ` · ${item.sender_entity_name}` : ''}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">{formatDateTimeAr(item.received_at)}</td>
                      <td className="px-4 py-3">
                        <span className={`text-[11px] font-medium border px-2 py-0.5 rounded whitespace-nowrap ${st.cls}`}>
                          {st.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => onOpenReview(item.id)}
                            className="flex items-center gap-1 text-xs font-medium text-[#16243E] hover:underline cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>مراجعة</span>
                          </button>
                          {canUpload && (
                            <button
                              type="button"
                              onClick={() => void handleReprocess(item)}
                              className="flex items-center gap-1 text-xs text-[#525B6B] hover:text-[#16243E] cursor-pointer"
                              title="إعادة المعالجة"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDownloadOriginal(item)}
                            className="flex items-center gap-1 text-xs text-[#525B6B] hover:text-[#16243E] cursor-pointer"
                            title="تنزيل الأصل مع نسبة التحميل"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>تنزيل</span>
                          </button>
                          <a
                            href={buildAuthedFileUrl(`/api/raw-items/${item.id}/file`)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-[#525B6B] underline hover:text-[#16243E]"
                          >
                            عرض
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <PaginationBar page={page} pageSize={PAGE_SIZE} totalItems={filteredItems.length} onPageChange={setPage} />
          </div>
        )}
      </section>
    </div>
  );
}
