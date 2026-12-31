// Offline Hijri (Umm al-Qura) + Gregorian date utilities and 30-day document expiry helpers.

function parseIsoDateLocal(value?: string | null): Date | null {
  if (!value) return null;
  const s = String(value).trim();
  if (!s) return null;
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]) - 1;
    const d = Number(isoMatch[3]);
    const dt = new Date(y, m, d, 12, 0, 0);
    if (!Number.isNaN(dt.getTime()) && dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d) {
      return dt;
    }
    return null;
  }
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

let hijriFormatter: Intl.DateTimeFormat | null = null;

function getHijriFormatter(): Intl.DateTimeFormat {
  if (hijriFormatter) return hijriFormatter;
  try {
    hijriFormatter = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    try {
      hijriFormatter = new Intl.DateTimeFormat('ar-u-ca-islamic-nu-latn', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    } catch {
      hijriFormatter = new Intl.DateTimeFormat('ar-EG', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    }
  }
  return hijriFormatter;
}

export function formatHijriDate(value?: string | null): string {
  const dt = parseIsoDateLocal(value);
  if (!dt) return '';
  try {
    const formatted = getHijriFormatter().format(dt);
    return formatted.includes('هـ') ? formatted : `${formatted} هـ`;
  } catch {
    return '';
  }
}

export function formatDualDate(value?: string | null): {gregorian: string; hijri: string} {
  if (!value) return {gregorian: '—', hijri: ''};
  const s = String(value).trim();
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  const gregorian = isoMatch ? isoMatch[1] : s;
  const hijri = formatHijriDate(s);
  return {gregorian, hijri};
}

export function formatDualDateInline(value?: string | null): string {
  const {gregorian, hijri} = formatDualDate(value);
  if (gregorian === '—') return '—';
  return hijri ? `${gregorian} (${hijri})` : gregorian;
}

export interface ExpiryStatus {
  state: 'expired' | 'expiring_soon' | 'valid' | 'none';
  daysLeft: number | null;
  label: string;
  badgeCls: string;
}

export function getExpiryStatus(expiryDate?: string | null, warnDays = 30): ExpiryStatus {
  const dt = parseIsoDateLocal(expiryDate);
  if (!dt) {
    return {state: 'none', daysLeft: null, label: '', badgeCls: ''};
  }
  const today = new Date();
  const todayNoon = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0, 0);
  const diffDays = Math.round((dt.getTime() - todayNoon.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays < 0) {
    return {
      state: 'expired',
      daysLeft: diffDays,
      label: `منتهية منذ ${Math.abs(diffDays)} يوم`,
      badgeCls: 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]',
    };
  }
  if (diffDays === 0) {
    return {
      state: 'expiring_soon',
      daysLeft: 0,
      label: 'تنتهي اليوم',
      badgeCls: 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]',
    };
  }
  if (diffDays <= warnDays) {
    return {
      state: 'expiring_soon',
      daysLeft: diffDays,
      label: `تنتهي خلال ${diffDays} يوم`,
      badgeCls: 'border-[#FED7AA] bg-[#FFF7ED] text-[#9A3412]',
    };
  }
  return {
    state: 'valid',
    daysLeft: diffDays,
    label: 'سارية',
    badgeCls: 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]',
  };
}
