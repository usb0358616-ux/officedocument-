import {ChevronRight, ChevronLeft} from 'lucide-react';

interface PaginationBarProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
}

export function PaginationBar({page, pageSize, totalItems, onPageChange}: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (totalItems <= pageSize) return null;

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(totalItems, page * pageSize);

  return (
    <div className="px-4 py-3 border-t border-[#E3DDD1] bg-[#F7F4EE]/50 flex flex-wrap items-center justify-between gap-2 text-xs text-[#525B6B]">
      <div className="tabular-nums">
        عرض <strong className="text-[#16243E]">{start}–{end}</strong> من أصل{' '}
        <strong className="text-[#16243E]">{totalItems}</strong> سجل
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="flex items-center gap-1 rounded border border-[#C9C0AF] bg-white px-2.5 py-1 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-40 cursor-pointer"
        >
          <ChevronRight className="w-3.5 h-3.5" />
          <span>السابق</span>
        </button>
        <span className="font-mono tabular-nums px-2 text-[#16243E]">
          {page} / {totalPages}
        </span>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="flex items-center gap-1 rounded border border-[#C9C0AF] bg-white px-2.5 py-1 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-40 cursor-pointer"
        >
          <span>التالي</span>
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
