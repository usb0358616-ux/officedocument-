import {useSyncExternalStore} from 'react';

export type TransferKind = 'upload' | 'download' | 'process' | 'ocr' | 'sync' | 'backup';
export type TransferStatus = 'active' | 'processing' | 'done' | 'error' | 'queued';

export interface TransferItem {
  id: string;
  label: string;
  kind: TransferKind;
  status: TransferStatus;
  /** 0..100 when computable, null when indeterminate */
  progress: number | null;
  loaded: number;
  total: number;
  detail: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TransferProgressEvent {
  id: string;
  progress: number | null;
  loaded: number;
  total: number;
  status: TransferStatus;
  detail: string;
}

let items: TransferItem[] = [];
let trayOpen = true;
const listeners = new Set<() => void>();
let seq = 0;

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeTransfers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTransferSnapshot(): {items: TransferItem[]; trayOpen: boolean} {
  return snapshot;
}

let snapshot: {items: TransferItem[]; trayOpen: boolean} = {items, trayOpen};

function commit(nextItems: TransferItem[], nextOpen = trayOpen) {
  items = nextItems;
  trayOpen = nextOpen;
  snapshot = {items, trayOpen};
  emit();
}

export function setTransferTrayOpen(open: boolean): void {
  if (trayOpen === open) return;
  commit(items, open);
}

export function toggleTransferTray(): void {
  commit(items, !trayOpen);
}

export function startTransfer(params: {
  label: string;
  kind: TransferKind;
  total?: number;
  detail?: string;
  progress?: number | null;
}): string {
  const id = `tr_${Date.now()}_${++seq}`;
  const now = Date.now();
  const entry: TransferItem = {
    id,
    label: params.label,
    kind: params.kind,
    status: 'active',
    progress: params.progress !== undefined ? params.progress : params.total ? 0 : null,
    loaded: 0,
    total: params.total || 0,
    detail: params.detail || '',
    createdAt: now,
    updatedAt: now,
  };
  // Keep latest 25 transfers so the tray stays clean
  const trimmed = items.length >= 25 ? items.slice(0, 24) : items;
  commit([entry, ...trimmed], true);
  return id;
}

export function updateTransfer(id: string, patch: Partial<Omit<TransferItem, 'id' | 'createdAt'>>): void {
  let changed = false;
  const next = items.map((t) => {
    if (t.id !== id) return t;
    changed = true;
    return {...t, ...patch, updatedAt: Date.now()};
  });
  if (changed) commit(next);
}

export function completeTransfer(id: string, detail = 'مكتمل', autoDismissMs = 12000): void {
  const current = items.find((t) => t.id === id);
  if (!current) return;
  updateTransfer(id, {
    status: 'done',
    progress: 100,
    loaded: current.total > 0 ? current.total : current.loaded,
    detail,
  });
  if (autoDismissMs > 0) {
    setTimeout(() => {
      const target = items.find((t) => t.id === id);
      if (target && target.status === 'done') {
        dismissTransfer(id);
      }
    }, autoDismissMs);
  }
}

export function failTransfer(id: string, error: string): void {
  updateTransfer(id, {
    status: 'error',
    detail: error,
    error,
  });
}

export function dismissTransfer(id: string): void {
  const next = items.filter((t) => t.id !== id);
  if (next.length !== items.length) commit(next);
}

export function clearCompletedTransfers(): void {
  const next = items.filter((t) => t.status === 'active' || t.status === 'processing');
  if (next.length !== items.length) commit(next);
}

export function useTransfers(): {
  items: TransferItem[];
  trayOpen: boolean;
  activeCount: number;
  overallProgress: number | null;
} {
  const snap = useSyncExternalStore(subscribeTransfers, getTransferSnapshot, getTransferSnapshot);
  const activeItems = snap.items.filter((t) => t.status === 'active' || t.status === 'processing');
  let overallProgress: number | null = null;
  if (activeItems.length > 0) {
    const withPercent = activeItems.filter((t) => typeof t.progress === 'number') as Array<TransferItem & {progress: number}>;
    if (withPercent.length > 0) {
      const totalBytes = withPercent.reduce((acc, t) => acc + (t.total > 0 ? t.total : 0), 0);
      if (totalBytes > 0 && withPercent.every((t) => t.total > 0)) {
        const loadedBytes = withPercent.reduce((acc, t) => acc + Math.min(t.loaded, t.total), 0);
        overallProgress = Math.min(100, Math.round((loadedBytes / totalBytes) * 100));
      } else {
        const sum = withPercent.reduce((acc, t) => acc + t.progress, 0);
        overallProgress = Math.min(100, Math.round(sum / withPercent.length));
      }
    }
  }
  return {
    items: snap.items,
    trayOpen: snap.trayOpen,
    activeCount: activeItems.length,
    overallProgress,
  };
}

export function formatBytesAr(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 بايت';
  if (bytes < 1024) return `${Math.round(bytes)} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ك.ب`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} م.ب`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} ج.ب`;
}
