import {useState} from 'react';
import {Download} from 'lucide-react';
import {usePWAInstall} from '../lib/usePWAInstall.ts';

export function PWAInstallButton() {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-[#EFEAE0] px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#E3DDD1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
      >
        <Download className="w-3.5 h-3.5" />
        <span>تثبيت التطبيق</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-[#EFEAE0] px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#E3DDD1] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>تثبيت على الهاتف</span>
        </button>
        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#16243E]/40 p-4">
            <div className="w-full max-w-sm rounded-lg border border-[#E3DDD1] bg-white p-6">
              <h3 className="text-base font-semibold text-[#16243E]">تثبيت السجل الموحد</h3>
              <p className="mt-2 text-sm leading-relaxed text-[#525B6B]">
                1. اضغط على زر المشاركة في المتصفح.
                <br />
                2. اختر «إضافة إلى الشاشة الرئيسية».
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full rounded-md bg-[#16243E] py-2 text-sm font-medium text-white hover:bg-[#0F1A2E] transition-colors cursor-pointer"
              >
                حسناً
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
