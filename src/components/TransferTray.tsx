import {
  Upload,
  Download,
  RefreshCw,
  ScanText,
  HardDrive,
  ChevronDown,
  ChevronUp,
  X,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Trash2,
} from 'lucide-react';
import {
  clearCompletedTransfers,
  dismissTransfer,
  toggleTransferTray,
  useTransfers,
  type TransferItem,
} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';

function getKindIcon(kind: TransferItem['kind']) {
  switch (kind) {
    case 'upload':
      return Upload;
    case 'download':
      return Download;
    case 'ocr':
      return ScanText;
    case 'sync':
      return RefreshCw;
    case 'backup':
      return HardDrive;
    default:
      return RefreshCw;
  }
}

function getTone(status: TransferItem['status']): 'navy' | 'green' | 'amber' | 'orange' | 'red' {
  switch (status) {
    case 'done':
      return 'green';
    case 'error':
      return 'red';
    case 'queued':
      return 'amber';
    case 'processing':
      return 'orange';
    default:
      return 'navy';
  }
}

export function TransferTray() {
  const {items, trayOpen, activeCount, overallProgress} = useTransfers();

  if (items.length === 0) return null;

  const doneOrErrorCount = items.filter((t) => t.status !== 'active' && t.status !== 'processing').length;

  return (
    <aside
      aria-label="عمليات التحميل ونسب الإنجاز"
      className="fixed bottom-16 lg:bottom-5 left-3 right-3 sm:right-auto sm:w-[24rem] z-40 rounded-lg border border-[#C9C0AF] bg-white shadow-lg overflow-hidden no-print"
    >
      {/* Header Bar */}
      <div className="px-3.5 py-2.5 bg-[#16243E] text-white flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={toggleTransferTray}
          className="flex-1 flex items-center gap-2 min-w-0 text-right cursor-pointer"
        >
          {activeCount > 0 ? (
            <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
          ) : items.some((i) => i.status === 'error') ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#FDE68A]" />
          ) : (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[#86EFAC]" />
          )}
          <span className="text-xs font-semibold truncate">
            {activeCount > 0
              ? `عمليات التحميل الجارية (${activeCount})`
              : `عمليات التحميل (${items.length})`}
          </span>
          {activeCount > 0 && overallProgress !== null && (
            <span className="font-mono tabular-nums text-[11px] bg-white/15 px-1.5 py-0.5 rounded shrink-0">
              {overallProgress}%
            </span>
          )}
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {doneOrErrorCount > 0 && (
            <button
              type="button"
              onClick={clearCompletedTransfers}
              className="p-1 rounded hover:bg-white/15 text-white/80 hover:text-white cursor-pointer"
              title="مسح المكتملة"
              aria-label="مسح العمليات المكتملة"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleTransferTray}
            className="p-1 rounded hover:bg-white/15 text-white/80 hover:text-white cursor-pointer"
            aria-label={trayOpen ? 'تصغير نافذة التحميل' : 'توسيع نافذة التحميل'}
          >
            {trayOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Collapsed overall strip */}
      {!trayOpen && activeCount > 0 && (
        <div className="px-3.5 py-2 bg-[#F7F4EE]">
          <ProgressBar
            percent={overallProgress}
            size="sm"
            showBytes={false}
            tone="navy"
          />
        </div>
      )}

      {/* Expanded Items List */}
      {trayOpen && (
        <div className="max-h-72 overflow-y-auto divide-y divide-[#E3DDD1] bg-white">
          {items.map((t) => {
            const Icon = getKindIcon(t.kind);
            const tone = getTone(t.status);
            return (
              <div key={t.id} className="px-3.5 py-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {t.status === 'done' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-[#166534]" />
                    ) : t.status === 'error' ? (
                      <AlertTriangle className="w-4 h-4 shrink-0 text-[#991B1B]" />
                    ) : t.status === 'queued' ? (
                      <Clock className="w-4 h-4 shrink-0 text-[#92400E]" />
                    ) : (
                      <Icon className="w-4 h-4 shrink-0 text-[#16243E]" />
                    )}
                    <span className="text-xs font-semibold text-[#16243E] truncate" title={t.label}>
                      {t.label}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span
                      className={`font-mono tabular-nums text-[11px] font-bold ${
                        tone === 'green'
                          ? 'text-[#166534]'
                          : tone === 'red'
                          ? 'text-[#991B1B]'
                          : tone === 'amber'
                          ? 'text-[#92400E]'
                          : tone === 'orange'
                          ? 'text-[#9A3412]'
                          : 'text-[#16243E]'
                      }`}
                    >
                      {t.progress !== null ? `${Math.round(t.progress)}%` : 'جارٍ'}
                    </span>
                    {t.status !== 'active' && t.status !== 'processing' && (
                      <button
                        type="button"
                        onClick={() => dismissTransfer(t.id)}
                        className="p-0.5 text-[#6F7785] hover:text-[#16243E] cursor-pointer"
                        aria-label="إغلاق"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <ProgressBar
                  percent={t.progress}
                  detail={t.detail}
                  loaded={t.loaded}
                  total={t.total}
                  tone={tone}
                  size="sm"
                  showBytes={t.kind === 'upload' || t.kind === 'download'}
                />
              </div>
            );
          })}
        </div>
      )}
    </aside>
  );
}
