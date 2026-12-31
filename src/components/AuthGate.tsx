import React, {useEffect, useState} from 'react';
import {BookOpen, Lock, ShieldCheck} from 'lucide-react';
import {apiRequest, setAuthToken, ApiError} from '../lib/api.ts';
import type {AuthUser} from '../types.ts';

interface AuthGateProps {
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({onAuthenticated}: AuthGateProps) {
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [deviceName, setDeviceName] = useState('');

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('مدير النظام');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    apiRequest<{needs_setup: boolean; device_name: string}>('/api/auth/status')
      .then((res) => {
        if (!active) return;
        setNeedsSetup(res.needs_setup);
        setDeviceName(res.device_name);
        if (res.needs_setup) setUsername('admin');
      })
      .catch(() => {
        if (active) setError('تعذر الاتصال بالخادم المحلي. تأكد من تشغيل النظام.');
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (needsSetup) {
      if (password.length < 6) {
        setError('كلمة المرور يجب أن تكون 6 أحرف على الأقل');
        return;
      }
      if (password !== confirmPassword) {
        setError('كلمتا المرور غير متطابقتين');
        return;
      }
      setSubmitting(true);
      try {
        const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/bootstrap', {
          method: 'POST',
          body: JSON.stringify({username, full_name: fullName, password}),
        });
        setAuthToken(res.token);
        onAuthenticated(res.user);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'فشل إعداد حساب المدير');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{token: string; user: AuthUser}>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({username, password}),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'اسم المستخدم أو كلمة المرور غير صحيحة');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F4EE] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#E3DDD1] rounded-lg p-8">
        <div className="flex items-center gap-3 pb-6 border-b border-[#E3DDD1]">
          <div className="w-11 h-11 rounded-md bg-[#16243E] flex items-center justify-center shrink-0">
            <BookOpen className="w-5 h-5 text-[#F7F4EE]" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-[#16243E] leading-snug">نظام السجل الموحد</h1>
            <p className="text-xs text-[#525B6B]">إدارة الأشخاص والأحداث والوثائق</p>
          </div>
        </div>

        {loadingStatus ? (
          <div className="py-12 text-center text-sm text-[#525B6B]">جارٍ التحقق من الخادم المحلي...</div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
            <div className="flex items-start gap-2.5 text-xs text-[#525B6B] bg-[#F7F4EE] border border-[#E3DDD1] rounded-md p-3">
              {needsSetup ? (
                <ShieldCheck className="w-4 h-4 text-[#166534] shrink-0 mt-0.5" />
              ) : (
                <Lock className="w-4 h-4 text-[#16243E] shrink-0 mt-0.5" />
              )}
              <p className="leading-relaxed">
                {needsSetup
                  ? 'التشغيل الأول للنظام: أنشئ حساب المدير الرئيسي لتأمين قاعدة البيانات المحلية ومخزن البيانات الخام.'
                  : `تسجيل الدخول إلى القاعدة المركزية المحلية (${deviceName || 'المكتب'}). يعمل النظام بالكامل بدون إنترنت.`}
              </p>
            </div>

            {error && (
              <div className="rounded-md border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5 text-xs text-[#991B1B]">
                {error}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#16243E] mb-1.5">اسم المستخدم</label>
              <input
                type="text"
                required
                dir="ltr"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2.5 text-sm text-[#16243E] text-right placeholder:text-[#6F7785] focus:border-[#16243E]"
              />
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1.5">الاسم الكامل للمدير</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2.5 text-sm text-[#16243E] focus:border-[#16243E]"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#16243E] mb-1.5">كلمة المرور</label>
              <input
                type="password"
                required
                minLength={needsSetup ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? '6 أحرف على الأقل' : 'أدخل كلمة المرور'}
                className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2.5 text-sm text-[#16243E] placeholder:text-[#6F7785] focus:border-[#16243E]"
              />
            </div>

            {needsSetup && (
              <div>
                <label className="block text-xs font-medium text-[#16243E] mb-1.5">تأكيد كلمة المرور</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="أعد إدخال كلمة المرور"
                  className="w-full rounded-md border border-[#C9C0AF] bg-white px-3 py-2.5 text-sm text-[#16243E] placeholder:text-[#6F7785] focus:border-[#16243E]"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-[#16243E] py-2.5 text-sm font-semibold text-white hover:bg-[#0F1A2E] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting ? 'جارٍ التنفيذ...' : needsSetup ? 'إنشاء حساب المدير والدخول' : 'دخول إلى السجل'}
            </button>
          </form>
        )}
      </div>
      <p className="mt-5 text-xs text-[#6F7785]">
        تخزين محلي بالكامل · لا توجد سحابة خارجية · متوافق مع ويندوز وأندرويد وويب
      </p>
    </div>
  );
}
