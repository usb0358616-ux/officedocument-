import {useState} from 'react';
import {Download, Monitor, Smartphone, Globe, HardDrive, ScanText} from 'lucide-react';
import {downloadFileWithProgress} from '../lib/api.ts';
import type {TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';

export function UserGuideView() {
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<TransferProgressEvent | null>(null);

  const handleDownloadGuide = async () => {
    setDownloading(true);
    try {
      await downloadFileWithProgress('/api/guide/download', {
        label: 'تنزيل دليل التشغيل (Markdown)',
        filename: 'دليل_نظام_السجل_الموحد.md',
        kind: 'download',
        onProgress: (ev) => setDownloadProgress(ev),
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-[#16243E]">دليل تشغيل نظام السجل الموحد</h1>
            <p className="text-xs text-[#525B6B] mt-1">
              شرح عملي مبسط لمنصات ويندوز وأندرويد وويب، تثبيت Tesseract بالعربية والإنجليزية، المزامنة، ونقل النظام بالكامل.
            </p>
          </div>
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownloadGuide()}
            className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-2 text-xs font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            <span>{downloading ? 'جارٍ التنزيل...' : 'تنزيل الدليل (Markdown)'}</span>
          </button>
        </div>

        {downloadProgress && (downloading || downloadProgress.status === 'done' || downloadProgress.status === 'error') && (
          <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/70 px-4 py-3">
            <ProgressBar
              percent={downloadProgress.progress}
              label="تنزيل دليل التشغيل"
              detail={downloadProgress.detail}
              loaded={downloadProgress.loaded}
              total={downloadProgress.total}
              tone={downloadProgress.status === 'done' ? 'green' : downloadProgress.status === 'error' ? 'red' : 'navy'}
            />
          </div>
        )}
      </div>

      {/* Database & LAN fundamentals */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-4">
        <h2 className="text-base font-bold text-[#16243E] flex items-center gap-2">
          <HardDrive className="w-4 h-4" />
          <span>1. أين تعيش قاعدة البيانات وكيف تتصل الأجهزة بها؟</span>
        </h2>
        <div className="text-sm leading-relaxed text-[#525B6B] space-y-2.5">
          <p>
            • <strong className="text-[#16243E]">مكان قاعدة البيانات:</strong> جميع السجلات تعيش في ملف واحد فقط داخل مجلد <span className="font-mono ltr-inline">data/registry.db</span> على جهاز ويندوز الرئيسي بالمكتب، وبجانبه مباشرة مجلد <span className="font-mono ltr-inline">data/raw_vault/YYYY/MM/DD/</span> لحفظ الملفات الخام الأصلية دون تعديل أو حذف، ومجلد <span className="font-mono ltr-inline">data/backups/</span> للنسخ الاحتياطية.
          </p>
          <p>
            • <strong className="text-[#16243E]">اتصال الويب والأندرويد:</strong> يعمل الخادم المحلي على منفذ <span className="font-mono">3000</span> داخل الشبكة المحلية (مثال: <span className="font-mono ltr-inline">http://192.168.1.10:3000</span>). لا توجد أي سحابة خارجية ولا يحتاج النظام إلى إنترنت.
          </p>
          <p>
            • <strong className="text-[#16243E]">ماذا يحدث عند انقطاع الشبكة المحلية؟</strong> جهاز ويندوز الرئيسي يواصل العمل 100% بشكل طبيعي. أما هاتف الأندرويد أو المتصفحات الأخرى فتحفظ الإدخالات والصور الملتقطة في طابور انتظار محلي (IndexedDB) وتُرسل تلقائياً فور عودة الشبكة. وإذا عدّل جهازان نفس السجل، يحتفظ النظام بالنسختين في <strong>مركز حل التعارضات</strong> ولا يحذف أياً منهما.
          </p>
        </div>
      </section>

      {/* Platforms */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 font-bold text-sm text-[#16243E]">
            <Monitor className="w-4 h-4" />
            <span>تشغيل ويندوز (المكتب)</span>
          </div>
          <ol className="text-xs leading-relaxed text-[#525B6B] space-y-1.5 list-decimal list-inside">
            <li>ثبّت Node.js 22 LTS على جهاز المكتب.</li>
            <li>انقر مرتين على <span className="font-mono ltr-inline">scripts/setup-windows.bat</span> مرة واحدة لتجهيز الاعتماديات وفتح منفذ الجدار الناري الداخلي 3000.</li>
            <li>انقر مرتين على <span className="font-mono ltr-inline">scripts/start-windows.bat</span> لتشغيل النظام وفتح الواجهة تلقائياً.</li>
          </ol>
        </section>

        <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 font-bold text-sm text-[#16243E]">
            <Smartphone className="w-4 h-4" />
            <span>إضافة جهاز أندرويد جديد</span>
          </div>
          <ol className="text-xs leading-relaxed text-[#525B6B] space-y-1.5 list-decimal list-inside">
            <li>تأكد أن هاتف الأندرويد متصل بنفس شبكة الواي فاي المحلية للمكتب.</li>
            <li>من شاشة «الأمان والمزامنة ← المزامنة والأجهزة» امسح رمز QR بكاميرا الهاتف.</li>
            <li>اضغط «تثبيت التطبيق» من الشريط العلوي أو من قائمة متصفح Chrome لإضافته كتطبيق مستقل على الشاشة الرئيسية.</li>
            <li>عيّن اسماً واضحاً للهاتف في تبويب «المزامنة والأجهزة» لتتبّع مصدر كل سجل وتعارض.</li>
          </ol>
        </section>

        <section className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 font-bold text-sm text-[#16243E]">
            <Globe className="w-4 h-4" />
            <span>واجهة الويب (الشبكة المحلية)</span>
          </div>
          <ol className="text-xs leading-relaxed text-[#525B6B] space-y-1.5 list-decimal list-inside">
            <li>افتح متصفح Edge أو Chrome على أي حاسوب في الشبكة الداخلية.</li>
            <li>اكتب عنوان جهاز المكتب الظاهر في شاشة «المزامنة والأجهزة».</li>
            <li>سجّل الدخول بحسابك وفق الصلاحية الممنوحة لك (مدير / مدخل بيانات / للاطلاع فقط).</li>
          </ol>
        </section>
      </div>

      {/* Step-by-step Tesseract Windows */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-3">
        <h2 className="text-base font-bold text-[#16243E] flex items-center gap-2">
          <ScanText className="w-4 h-4" />
          <span>2. تثبيت Tesseract OCR وحزمتي العربية والإنجليزية على ويندوز خطوة بخطوة</span>
        </h2>
        <ol className="text-sm leading-relaxed text-[#525B6B] space-y-2 list-decimal list-inside">
          <li>نزّل مثبت Tesseract OCR لويندوز (UB-Mannheim) وانقله إلى جهاز المكتب إذا لم يتوفر إنترنت فيه.</li>
          <li>أثناء التثبيت، افتح خيار <strong>Additional language data (download)</strong> وحدّد حزمتَي <strong>Arabic (ara)</strong> و<strong>English (eng)</strong> (أو انسخ ملفي <span className="font-mono ltr-inline">ara.traineddata</span> و<span className="font-mono ltr-inline">eng.traineddata</span> لاحقاً إلى المجلد <span className="font-mono ltr-inline">C:\Program Files\Tesseract-OCR\tessdata</span>).</li>
          <li>أضف المسار <span className="font-mono ltr-inline">C:\Program Files\Tesseract-OCR</span> إلى متغير البيئة <strong>PATH</strong> في ويندوز.</li>
          <li>أعد تشغيل النظام، ثم افتح «موجّه الأوامر CMD» واكتب <span className="font-mono ltr-inline">tesseract --list-langs</span> للتأكد من ظهور <span className="font-mono ltr-inline">ara</span> و<span className="font-mono ltr-inline">eng</span>.</li>
          <li>سيكتشف الخادم المحلي Tesseract CLI تلقائياً ويعرضه كمتاح في لوحة المتابعة. وحتى قبل تثبيته، يعمل محرك القراءة داخل المتصفح كبديل تلقائي.</li>
        </ol>
      </section>

      {/* Migration & Restore */}
      <section className="rounded-lg border border-[#E3DDD1] bg-white p-6 space-y-3">
        <h2 className="text-base font-bold text-[#16243E]">3. نقل النظام كاملاً إلى جهاز آخر واستعادة نسخة احتياطية</h2>
        <ol className="text-sm leading-relaxed text-[#525B6B] space-y-2 list-decimal list-inside">
          <li>من شاشة «الأمان والمزامنة ← النسخ الاحتياطي» اضغط <strong>إنشاء نسخة احتياطية الآن</strong> ثم نزّل ملف <span className="font-mono">.zip</span> (يشمل قاعدة البيانات ومخزن الخام كاملاً).</li>
          <li>على الجهاز الجديد، ثبّت Node.js 22 وTesseract OCR، ثم انقل مجلد النظام كاملاً وشغّل <span className="font-mono ltr-inline">scripts/setup-windows.bat</span> ثم <span className="font-mono ltr-inline">scripts/start-windows.bat</span>.</li>
          <li>للاستعادة: افتح شاشة «النسخ الاحتياطي» واختر <strong>استعادة من ملف ZIP</strong>. يقوم النظام تلقائياً بحفظ نسخة أمان من الحالة الحالية قبل الاستعادة حتى لا يُفقد أي ملف خام أبداً.</li>
          <li>إذا كان عنوان IP المحلي للجهاز الجديد مختلفاً، وجّه هواتف الأندرويد لمسح رمز QR الجديد من شاشة المزامنة.</li>
        </ol>
      </section>
    </div>
  );
}
