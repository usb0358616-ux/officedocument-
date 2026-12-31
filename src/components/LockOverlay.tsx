import React, {useState} from 'react';
import {Lock, LogOut, ShieldCheck} from 'lucide-react';
import {apiRequest, setAuthToken} from '../lib/api.ts';
import type {AuthUser} from '../types.ts';

interface LockOverlayProps {
  user: AuthUser;
  reason: 'auto' | 'manual';
  onUnlocked: (user: AuthUser) => void;
  onLogout: () => void;
}

export function LockOverlay({user, reason, onUnlocked, onLogout}: LockOverlayProps) {
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({username: user.username, password}),
      });
      setAuthToken(res.token);
      onUnlocked(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'كلمة المرور غير صحيحة');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] bg-[#16243E]/95 flex items-center justify-center p-4 no-print">
      <div className="w-full max-w-sm rounded-xl border border-[#E3DDD1] bg-white p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#EFEAE0] flex items-center justify-center text-[#16243E]">
            <Lock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#16243E]">تم قفل الجلسة لحماية البيانات</h2>
            <p className="text-xs text-[#6F7785] mt-0.5">
              {reason === 'auto'
                ? 'تم القفل تلقائياً بعد 10 دقائق بدون استخدام'
                : 'تم قفل الشاشة يدوياً'}
            </p>
          </div>
        </div>

        <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE] px-3.5 py-2.5 text-xs">
          <div className="font-semibold text-[#16243E]">{user.full_name}</div>
          <div className="text-[#6F7785] font-mono mt-0.5">{user.username}</div>
        </div>

        <form onSubmit={(e) => void handleUnlock(e)} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[#16243E] mb-1">أدخل كلمة المرور لإعادة الفتح</label>
            <input
              type="password"
              autoFocus
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="كلمة المرور"
              className="w-full rounded-md border border-[#C9C0AF] px-3 py-2 text-sm text-[#16243E] bg-white"
            />
          </div>

          {error && (
            <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-xs text-[#991B1B]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full flex items-center justify-center gap-2 rounded-md bg-[#16243E] py-2.5 text-sm font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-50 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{loading ? 'جارٍ التحقق...' : 'فتح الجلسة'}</span>
          </button>
        </form>

        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-1.5 text-xs text-[#525B6B] hover:text-[#16243E] pt-1 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>تسجيل الخروج والدخول بحساب آخر</span>
        </button>
      </div>
    </div>
  );
}
