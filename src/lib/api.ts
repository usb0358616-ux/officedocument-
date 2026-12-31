import {enqueueOfflineAction, listOfflineActions, removeOfflineAction} from './offlineQueue.ts';
import {
  completeTransfer,
  failTransfer,
  startTransfer,
  updateTransfer,
  type TransferKind,
  type TransferProgressEvent,
} from './transferManager.ts';

// Session token is kept strictly in JS memory (never written to localStorage/sessionStorage)
let authToken: string | null = null;
let deviceName = detectDefaultDeviceName();

function detectDefaultDeviceName(): string {
  if (typeof navigator === 'undefined') return 'WEB-CLIENT';
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'ANDROID-FIELD';
  if (/Windows/i.test(ua)) return 'WINDOWS-DESK';
  if (/iPhone|iPad/i.test(ua)) return 'MOBILE-WEB';
  return 'WEB-BROWSER';
}

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function getClientDeviceName(): string {
  return deviceName;
}

export function setClientDeviceName(name: string): void {
  const cleaned = name.trim().slice(0, 64);
  if (cleaned) deviceName = cleaned;
}

export function buildAuthedFileUrl(urlPath: string): string {
  if (!authToken) return urlPath;
  const sep = urlPath.includes('?') ? '&' : '?';
  return `${urlPath}${sep}token=${encodeURIComponent(authToken)}`;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiRequest<T = Record<string, unknown>>(
  path: string,
  options: RequestInit = {},
  queueLabel?: string
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  headers.set('X-Device-Name', encodeURIComponent(deviceName));

  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (!isFormData && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(path, {...options, headers});
  } catch {
    // Network unreachable -> enqueue mutation if requested
    if (queueLabel && (options.method === 'POST' || options.method === 'PUT') && !isFormData && typeof options.body === 'string') {
      await enqueueOfflineAction({
        kind: 'json_request',
        method: options.method,
        path,
        payload: JSON.parse(options.body),
        label: queueLabel,
        device_name: deviceName,
      });
      throw new ApiError('الشبكة المحلية غير متصلة حالياً — تم حفظ العملية في طابور الانتظار المحلي وستتم مزامنتها فور عودة الاتصال', 0, {
        queued_offline: true,
      });
    }
    throw new ApiError('تعذر الاتصال بالخادم المحلي؛ تحقق من الشبكة المحلية', 0);
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    let errData: Record<string, unknown> = {};
    if (contentType.includes('application/json')) {
      errData = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    }
    const msg = typeof errData.error === 'string' ? errData.error : `خطأ في الخادم (${res.status})`;
    throw new ApiError(msg, res.status, errData);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export interface UploadProgressOptions {
  label?: string;
  kind?: TransferKind;
  totalBytes?: number;
  processingDetail?: string;
  doneDetail?: string;
  onProgress?: (ev: TransferProgressEvent) => void;
}

export function apiUploadWithProgress<T = Record<string, unknown>>(
  path: string,
  formData: FormData,
  options: UploadProgressOptions = {}
): Promise<T> {
  const transferId = startTransfer({
    label: options.label || 'رفع ملف إلى الخادم',
    kind: options.kind || 'upload',
    total: options.totalBytes || 0,
    progress: options.totalBytes ? 0 : null,
    detail: 'جارٍ بدء الرفع...',
  });

  const emit = (ev: Omit<TransferProgressEvent, 'id'>) => {
    updateTransfer(transferId, {
      progress: ev.progress,
      loaded: ev.loaded,
      total: ev.total,
      status: ev.status,
      detail: ev.detail,
    });
    options.onProgress?.({id: transferId, ...ev});
  };

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path, true);
    if (authToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
    }
    xhr.setRequestHeader('X-Device-Name', encodeURIComponent(deviceName));

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
        if (pct >= 100) {
          emit({
            progress: 100,
            loaded: e.loaded,
            total: e.total,
            status: 'processing',
            detail: options.processingDetail || 'اكتمل الرفع — جارٍ الحفظ والمعالجة على الخادم...',
          });
        } else {
          emit({
            progress: pct,
            loaded: e.loaded,
            total: e.total,
            status: 'active',
            detail: `جارٍ الرفع (${pct}%)...`,
          });
        }
      } else {
        emit({
          progress: null,
          loaded: e.loaded,
          total: options.totalBytes || 0,
          status: 'active',
          detail: 'جارٍ رفع البيانات...',
        });
      }
    };

    xhr.upload.onload = () => {
      emit({
        progress: 100,
        loaded: options.totalBytes || 0,
        total: options.totalBytes || 0,
        status: 'processing',
        detail: options.processingDetail || 'اكتمل الرفع — جارٍ الحفظ والمعالجة على الخادم...',
      });
    };

    xhr.onerror = () => {
      const err = new ApiError('تعذر الاتصال بالخادم المحلي؛ تحقق من الشبكة المحلية', 0);
      failTransfer(transferId, err.message);
      options.onProgress?.({
        id: transferId,
        progress: null,
        loaded: 0,
        total: options.totalBytes || 0,
        status: 'error',
        detail: err.message,
      });
      reject(err);
    };

    xhr.onload = () => {
      const contentType = xhr.getResponseHeader('content-type') || '';
      let data: unknown = xhr.responseText;
      if (contentType.includes('application/json')) {
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = {};
        }
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        const errData = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
        const msg = typeof errData.error === 'string' ? errData.error : `خطأ في الخادم (${xhr.status})`;
        failTransfer(transferId, msg);
        options.onProgress?.({
          id: transferId,
          progress: 0,
          loaded: 0,
          total: options.totalBytes || 0,
          status: 'error',
          detail: msg,
        });
        reject(new ApiError(msg, xhr.status, errData));
        return;
      }

      completeTransfer(transferId, options.doneDetail || 'تم الرفع والحفظ بنجاح');
      options.onProgress?.({
        id: transferId,
        progress: 100,
        loaded: options.totalBytes || 0,
        total: options.totalBytes || 0,
        status: 'done',
        detail: options.doneDetail || 'تم الرفع والحفظ بنجاح',
      });
      resolve(data as T);
    };

    xhr.send(formData);
  });
}

export interface DownloadProgressOptions {
  label: string;
  filename?: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  kind?: TransferKind;
  onProgress?: (ev: TransferProgressEvent) => void;
}

export function downloadFileWithProgress(
  path: string,
  options: DownloadProgressOptions
): Promise<{blob: Blob; filename: string}> {
  const transferId = startTransfer({
    label: options.label,
    kind: options.kind || 'download',
    total: 0,
    progress: null,
    detail: 'جارٍ بدء التنزيل...',
  });

  const emit = (ev: Omit<TransferProgressEvent, 'id'>) => {
    updateTransfer(transferId, {
      progress: ev.progress,
      loaded: ev.loaded,
      total: ev.total,
      status: ev.status,
      detail: ev.detail,
    });
    options.onProgress?.({id: transferId, ...ev});
  };

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(options.method || 'GET', path, true);
    xhr.responseType = 'blob';
    if (authToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
    }
    xhr.setRequestHeader('X-Device-Name', encodeURIComponent(deviceName));
    if (options.body !== undefined) {
      xhr.setRequestHeader('Content-Type', 'application/json');
    }

    xhr.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) {
        const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
        emit({
          progress: pct,
          loaded: e.loaded,
          total: e.total,
          status: 'active',
          detail: `جارٍ التنزيل (${pct}%)...`,
        });
      } else {
        emit({
          progress: null,
          loaded: e.loaded,
          total: 0,
          status: 'active',
          detail: 'جارٍ تنزيل الملف...',
        });
      }
    };

    xhr.onerror = () => {
      const err = new ApiError('تعذر تنزيل الملف من الخادم المحلي', 0);
      failTransfer(transferId, err.message);
      options.onProgress?.({
        id: transferId,
        progress: null,
        loaded: 0,
        total: 0,
        status: 'error',
        detail: err.message,
      });
      reject(err);
    };

    xhr.onload = async () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let msg = `فشل تنزيل الملف (${xhr.status})`;
        try {
          const text = await (xhr.response as Blob).text();
          const parsed = JSON.parse(text) as {error?: string};
          if (parsed.error) msg = parsed.error;
        } catch {
          // ignore parse error
        }
        failTransfer(transferId, msg);
        options.onProgress?.({
          id: transferId,
          progress: 0,
          loaded: 0,
          total: 0,
          status: 'error',
          detail: msg,
        });
        reject(new ApiError(msg, xhr.status));
        return;
      }

      const blob = xhr.response as Blob;
      const disposition = xhr.getResponseHeader('content-disposition') || '';
      let resolvedName = options.filename || 'download';
      const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const plainMatch = disposition.match(/filename="?([^";]+)"?/i);
      if (utf8Match?.[1]) {
        try {
          resolvedName = decodeURIComponent(utf8Match[1]);
        } catch {
          resolvedName = utf8Match[1];
        }
      } else if (plainMatch?.[1]) {
        resolvedName = plainMatch[1];
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = resolvedName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);

      updateTransfer(transferId, {loaded: blob.size, total: blob.size});
      completeTransfer(transferId, 'اكتمل التنزيل بنجاح');
      options.onProgress?.({
        id: transferId,
        progress: 100,
        loaded: blob.size,
        total: blob.size,
        status: 'done',
        detail: 'اكتمل التنزيل بنجاح',
      });
      resolve({blob, filename: resolvedName});
    };

    xhr.send(options.body !== undefined ? JSON.stringify(options.body) : null);
  });
}

export async function uploadRawFiles(
  files: File[],
  meta: {sender_name?: string; sender_entity_id?: string; sender_entity_name?: string; is_legacy_import?: boolean; auto_process?: boolean},
  onProgress?: (ev: TransferProgressEvent) => void
): Promise<{uploaded?: Array<Record<string, unknown>>; queued_offline?: boolean}> {
  const form = new FormData();
  let totalBytes = 0;
  for (const f of files) {
    form.append('files', f);
    totalBytes += f.size;
  }
  if (meta.sender_name) form.append('sender_name', meta.sender_name);
  if (meta.sender_entity_id) form.append('sender_entity_id', meta.sender_entity_id);
  if (meta.sender_entity_name) form.append('sender_entity_name', meta.sender_entity_name);
  if (meta.is_legacy_import) form.append('is_legacy_import', 'true');
  form.append('auto_process', meta.auto_process === false ? 'false' : 'true');

  const label = files.length === 1 ? `رفع ملف: ${files[0].name}` : `رفع دفعة (${files.length} ملفات)`;

  try {
    return await apiUploadWithProgress('/api/raw-items/upload', form, {
      label,
      kind: 'upload',
      totalBytes,
      processingDetail: 'اكتمل الرفع — جارٍ الحفظ في مخزن الخام والتحليل...',
      doneDetail: files.length === 1 ? 'تم الحفظ في مخزن الخام' : `تم حفظ ${files.length} ملفات في مخزن الخام`,
      onProgress,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 0 && files.length === 1) {
      const f = files[0];
      const buf = await f.arrayBuffer();
      await enqueueOfflineAction({
        kind: 'raw_upload',
        method: 'POST',
        path: '/api/raw-items/upload',
        file: {name: f.name, type: f.type, data: buf},
        extraFields: {
          sender_name: meta.sender_name || '',
          sender_entity_name: meta.sender_entity_name || '',
          auto_process: 'true',
        },
        label: `رفع ملف: ${f.name}`,
        device_name: deviceName,
      });
      return {queued_offline: true};
    }
    throw err;
  }
}

export async function flushOfflineQueue(): Promise<{sent: number; conflicts: number; failed: number}> {
  const items = await listOfflineActions();
  let sent = 0;
  let conflicts = 0;
  let failed = 0;

  if (items.length === 0) return {sent, conflicts, failed};

  const transferId = startTransfer({
    label: `مزامنة طابور الانتظار (${items.length} عملية)`,
    kind: 'sync',
    total: items.length,
    progress: 0,
    detail: `جارٍ إرسال العملية 1 من ${items.length}...`,
  });

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    updateTransfer(transferId, {
      progress: Math.round((i / items.length) * 100),
      loaded: i,
      total: items.length,
      detail: `(${i + 1}/${items.length}) ${item.label}`,
    });

    try {
      if (item.kind === 'json_request') {
        await apiRequest(item.path, {
          method: item.method,
          body: JSON.stringify(item.payload || {}),
        });
        await removeOfflineAction(item.id);
        sent++;
      } else if (item.kind === 'raw_upload' && item.file) {
        const blob = new Blob([item.file.data], {type: item.file.type || 'application/octet-stream'});
        const form = new FormData();
        form.append('files', blob, item.file.name);
        for (const [k, v] of Object.entries(item.extraFields || {})) {
          if (v) form.append(k, v);
        }
        await apiUploadWithProgress(item.path, form, {
          label: `مزامنة ملف: ${item.file.name}`,
          kind: 'upload',
          totalBytes: blob.size,
        });
        await removeOfflineAction(item.id);
        sent++;
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Conflict preserved on server -> remove from local queue
        await removeOfflineAction(item.id);
        conflicts++;
      } else if (err instanceof ApiError && err.status === 0) {
        // Still offline -> stop flushing
        failTransfer(transferId, 'انقطع الاتصال — ستُستكمل المزامنة لاحقاً');
        return {sent, conflicts, failed};
      } else {
        failed++;
      }
    }
  }

  if (failed > 0) {
    failTransfer(transferId, `أُرسل ${sent} · تعارض ${conflicts} · فشل ${failed}`);
  } else {
    completeTransfer(transferId, `تمت مزامنة ${sent} عملية${conflicts ? ` · ${conflicts} تعارض` : ''}`);
  }

  return {sent, conflicts, failed};
}
