import {formatBytesAr} from '../lib/transferManager.ts';

interface ProgressBarProps {
  /** 0..100 or null for indeterminate */
  percent: number | null;
  label?: string;
  detail?: string;
  loaded?: number;
  total?: number;
  tone?: 'navy' | 'green' | 'amber' | 'orange' | 'red';
  size?: 'sm' | 'md';
  showBytes?: boolean;
  className?: string;
}

const FILL_COLORS: Record<NonNullable<ProgressBarProps['tone']>, string> = {
  navy: 'bg-[#16243E]',
  green: 'bg-[#166534]',
  amber: 'bg-[#92400E]',
  orange: 'bg-[#9A3412]',
  red: 'bg-[#991B1B]',
};

const TEXT_COLORS: Record<NonNullable<ProgressBarProps['tone']>, string> = {
  navy: 'text-[#16243E]',
  green: 'text-[#166534]',
  amber: 'text-[#92400E]',
  orange: 'text-[#9A3412]',
  red: 'text-[#991B1B]',
};

export function ProgressBar({
  percent,
  label,
  detail,
  loaded = 0,
  total = 0,
  tone = 'navy',
  size = 'md',
  showBytes = true,
  className = '',
}: ProgressBarProps) {
  const clamped = percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
  const heightCls = size === 'sm' ? 'h-1.5' : 'h-2.5';
  const showByteLine = showBytes && (total > 0 || loaded > 0);

  return (
    <div className={`space-y-1.5 ${className}`}>
      {(label || clamped !== null) && (
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className={`font-medium truncate ${TEXT_COLORS[tone]}`}>{label || ''}</span>
          <span className={`font-mono tabular-nums font-bold shrink-0 ${TEXT_COLORS[tone]}`}>
            {clamped !== null ? `${clamped}%` : 'جارٍ...'}
          </span>
        </div>
      )}

      <div
        className={`w-full ${heightCls} rounded-full bg-[#EFEAE0] overflow-hidden relative`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped ?? undefined}
      >
        {clamped === null ? (
          <div
            className={`absolute inset-y-0 right-0 w-2/5 rounded-full ${FILL_COLORS[tone]} animate-[progress-indeterminate_1.3s_ease-in-out_infinite]`}
          />
        ) : (
          <div
            className={`h-full rounded-full ${FILL_COLORS[tone]} transition-[width] duration-200 ease-out`}
            style={{width: `${clamped}%`}}
          />
        )}
      </div>

      {(detail || showByteLine) && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#6F7785]">
          <span className="truncate">{detail || ''}</span>
          {showByteLine && (
            <span className="font-mono tabular-nums shrink-0 ltr-inline">
              {total > 0 ? `${formatBytesAr(loaded)} / ${formatBytesAr(total)}` : formatBytesAr(loaded)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
