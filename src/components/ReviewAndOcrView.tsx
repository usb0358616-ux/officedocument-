import {useEffect, useState} from 'react';
import {
  RotateCw,
  ZoomIn,
  ZoomOut,
  Check,
  X,
  ScanText,
  AlertTriangle,
  CheckCircle2,
  FileCheck2,
  ArrowRight,
  Sliders,
  Table2,
} from 'lucide-react';
import {apiRequest, buildAuthedFileUrl} from '../lib/api.ts';
import {
  completeTransfer,
  failTransfer,
  startTransfer,
  updateTransfer,
} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import {
  DEFAULT_PREPROCESS,
  preprocessImageForOcr,
  type PreprocessOptions,
  type PreprocessResult,
} from '../lib/imagePreprocess.ts';
import {
  renderPdfPagesInBrowser,
  runDualPassOcrOnImage,
  type LocalTessAssets,
} from '../lib/pdfOcrClient.ts';
import type {PdfPageOcrSummary} from '../types.ts';
import {
  DOCUMENT_CATEGORIES,
  formatRawStatus,
  type AuthUser,
  type OcrWord,
  type RawItem,
  type ReviewDraft,
  type ReviewRow,
  type SuggestedCorrection,
} from '../types.ts';

interface ReviewAndOcrViewProps {
  user: AuthUser;
  rawItemId: string | null;
  onSelectRawItem: (id: string | null) => void;
  onCommitted: () => void;
}

const COLOR_STYLES: Record<ReviewRow['color'], {bg: string; border: string; text: string; label: string}> = {
  new: {bg: 'bg-[#ECFDF3]', border: 'border-[#BBF7D0]', text: 'text-[#166534]', label: 'جديد'},
  existing: {bg: 'bg-[#FFFBEB]', border: 'border-[#FDE68A]', text: 'text-[#92400E]', label: 'موجود — إضافة حدث'},
  decision: {bg: 'bg-[#FFF7ED]', border: 'border-[#FED7AA]', text: 'text-[#9A3412]', label: 'يحتاج قرارك'},
  error: {bg: 'bg-[#FEF2F2]', border: 'border-[#FECACA]', text: 'text-[#991B1B]', label: 'خطأ'},
};

export function ReviewAndOcrView({
  user,
  rawItemId,
  onSelectRawItem,
  onCommitted,
}: ReviewAndOcrViewProps) {
  const [rawList, setRawList] = useState<RawItem[]>([]);
  const [item, setItem] = useState<RawItem | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [extractedText, setExtractedText] = useState('');
  const [ocrWords, setOcrWords] = useState<OcrWord[]>([]);
  const [selectedWordIdx, setSelectedWordIdx] = useState<number | null>(null);

  const [loading, setLoading] = useState(false);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrProgress, setOcrProgress] = useState('');
  const [ocrPercent, setOcrPercent] = useState<number | null>(null);
  const [committing, setCommitting] = useState(false);
  const [notice, setNotice] = useState<{type: 'ok' | 'err'; text: string} | null>(null);

  // Image preprocessing working copy state (raw image stays immutable!)
  const [prepOpts, setPrepOpts] = useState<PreprocessOptions>(DEFAULT_PREPROCESS);
  const [prepResult, setPrepResult] = useState<PreprocessResult | null>(null);
  const [manualMrz, setManualMrz] = useState('');
  const [targetCategory, setTargetCategory] = useState('');
  const [showProcessedInList, setShowProcessedInList] = useState(false);

  // Dual-pass Arabic/English text state & PDF page splitting previews
  const [arabicText, setArabicText] = useState('');
  const [englishText, setEnglishText] = useState('');
  const [textTab, setTextTab] = useState<'merged' | 'arabic' | 'english'>('merged');
  const [pdfPages, setPdfPages] = useState<Array<{page: number; url?: string; dataUrl?: string}>>([]);
  const [pdfPagesLoading, setPdfPagesLoading] = useState(false);
  const [pagesInfo, setPagesInfo] = useState<PdfPageOcrSummary[]>([]);

  // Manual spreadsheet column mapping state
  const [showColMap, setShowColMap] = useState(false);
  const [colLoading, setColLoading] = useState(false);
  const [colApplying, setColApplying] = useState(false);
  const [sheetColumns, setSheetColumns] = useState<string[]>([]);
  const [sheetSamples, setSheetSamples] = useState<Array<Record<string, string>>>([]);
  const [colMapping, setColMapping] = useState<Record<string, string>>({});

  const canEdit = user.role === 'admin' || user.role === 'data_entry';

  const loadList = async () => {
    try {
      const res = await apiRequest<{raw_items: RawItem[]}>('/api/raw-items');
      setRawList(res.raw_items);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    if (!rawItemId) {
      setItem(null);
      setRows([]);
      setDraft(null);
      setPrepResult(null);
      return;
    }
    setLoading(true);
    setNotice(null);
    setSelectedWordIdx(null);
    setPrepOpts(DEFAULT_PREPROCESS);
    setShowColMap(false);
    setSheetColumns([]);
    setSheetSamples([]);
    setColMapping({});
    setPdfPages([]);
    setPagesInfo([]);
    setTextTab('merged');
    apiRequest<{item: RawItem}>(`/api/raw-items/${rawItemId}`)
      .then((res) => {
        setItem(res.item);
        const d = res.item.review_draft || null;
        setDraft(d);
        setRows(d?.rows || []);
        setTargetCategory(d?.suggested_category?.category || 'مكاتبات ومذكرات عامة');
        setExtractedText(res.item.extracted_text || '');
        setArabicText(d?.arabic_text || '');
        setEnglishText(d?.english_text || '');
        setPagesInfo(d?.pages_info || []);
        setOcrWords(res.item.ocr_words || []);
        if (d?.mrz?.line1 && d?.mrz?.line2) {
          setManualMrz(`${d.mrz.line1}\n${d.mrz.line2}`);
        } else {
          setManualMrz('');
        }
      })
      .catch((err) => setNotice({type: 'err', text: err instanceof Error ? err.message : 'تعذر فتح الملف للمراجعة'}))
      .finally(() => setLoading(false));
  }, [rawItemId]);

  const isImageItem = Boolean(
    item &&
      (item.mime_type?.startsWith('image/') ||
        ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff'].includes((item.file_extension || '').toLowerCase()))
  );

  // Re-run working copy preprocessing whenever controls change
  useEffect(() => {
    if (!item || !isImageItem) {
      setPrepResult(null);
      return;
    }
    let cancelled = false;
    const rawUrl = buildAuthedFileUrl(`/api/raw-items/${item.id}/file`);
    preprocessImageForOcr(rawUrl, prepOpts)
      .then((res) => {
        if (!cancelled) setPrepResult(res);
      })
      .catch(() => {
        if (!cancelled) setPrepResult(null);
      });
    return () => {
      cancelled = true;
    };
  }, [item, isImageItem, prepOpts]);

  const fetchLocalAssets = async (): Promise<LocalTessAssets> => {
    try {
      const net = await apiRequest<{local_tesseract_js?: LocalTessAssets}>('/api/system/network');
      if (net.local_tesseract_js) return net.local_tesseract_js;
    } catch {
      // ignore
    }
    return {core_ready: false, langs: []};
  };

  const runBrowserOcr = async () => {
    if (!item) return;
    setOcrRunning(true);
    setOcrPercent(5);
    setOcrProgress('جارٍ تهيئة الصورة محلياً...');
    setNotice(null);
    const trId = startTransfer({
      label: `OCR مزدوج متسلسل (عربي ثم إنجليزي): ${item.original_filename}`,
      kind: 'ocr',
      progress: 5,
      detail: 'جارٍ تهيئة الصورة محلياً...',
    });
    try {
      const rawUrl = buildAuthedFileUrl(`/api/raw-items/${item.id}/file`);
      const prepped = await preprocessImageForOcr(rawUrl, prepOpts);
      setPrepResult(prepped);

      const localAssets = await fetchLocalAssets();
      const dual = await runDualPassOcrOnImage(prepped.dataUrl, localAssets, (detail, pct) => {
        const mapped = Math.min(92, Math.max(8, pct));
        setOcrPercent(mapped);
        setOcrProgress(detail);
        updateTransfer(trId, {progress: mapped, detail});
      });

      setExtractedText(dual.mergedText);
      setArabicText(dual.arabicText);
      setEnglishText(dual.englishText);
      setOcrWords(dual.words);
      if (dual.mrzText && !manualMrz.trim()) setManualMrz(dual.mrzText);

      setOcrPercent(95);
      setOcrProgress('جارٍ حفظ النتائج وتحديث مقترحات المراجعة...');
      updateTransfer(trId, {progress: 95, status: 'processing', detail: 'جارٍ حفظ النتائج على الخادم...'});

      const saved = await apiRequest<{draft: ReviewDraft}>(`/api/raw-items/${item.id}/ocr-result`, {
        method: 'POST',
        body: JSON.stringify({
          text: dual.mergedText,
          arabic_text: dual.arabicText,
          english_text: dual.englishText,
          ocr_mode: 'dual_sequential',
          words: dual.words,
          engine: 'browser_tesseract',
          mrz_text: (manualMrz.trim() || dual.mrzText) || undefined,
        }),
      });
      setDraft(saved.draft);
      setRows(saved.draft.rows || []);
      if (saved.draft.suggested_category?.category) {
        setTargetCategory(saved.draft.suggested_category.category);
      }
      setOcrPercent(100);
      completeTransfer(trId, `اكتملت القراءة المزدوجة (${dual.words.length} كلمة)`);
      setNotice({
        type: 'ok',
        text: prepped.qualityWarnings.length
          ? `اكتملت القراءة المتسلسلة (عربي ثم إنجليزي) مع تنبيه جودة: ${prepped.qualityWarnings.join(' · ')}`
          : `اكتملت القراءة المزدوجة المتسلسلة بنجاح (عربي ثم إنجليزي ثم MRZ) وتم تحديث شاشة المراجعة.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      failTransfer(trId, 'تعذر تشغيل OCR المحلي');
      setNotice({
        type: 'err',
        text: `تعذر تشغيل OCR المحلي في المتصفح (تأكد من وجود حزم ara وeng محلياً). يمكنك لصق النص أو أسطر MRZ يدوياً أدناه. ${msg}`,
      });
    } finally {
      setOcrRunning(false);
      setOcrProgress('');
      setOcrPercent(null);
    }
  };

  const loadPdfPagePreviews = async (): Promise<Array<{page: number; url?: string; dataUrl?: string}>> => {
    if (!item) return [];
    setPdfPagesLoading(true);
    try {
      const res = await apiRequest<{pages_count: number; pages: Array<{page: number; url: string}>}>(
        `/api/raw-items/${item.id}/pdf-pages`
      );
      if (res.pages && res.pages.length > 0) {
        const list = res.pages.map((p) => ({page: p.page, url: buildAuthedFileUrl(p.url)}));
        setPdfPages(list);
        return list;
      }
    } catch {
      // Fallback to browser pdfjs-dist canvas rendering
    }
    try {
      const pdfUrl = buildAuthedFileUrl(`/api/raw-items/${item.id}/file`);
      const rendered = await renderPdfPagesInBrowser(pdfUrl, 10, 1.8);
      setPdfPages(rendered);
      return rendered;
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر تقسيم صفحات PDF إلى صور.',
      });
      return [];
    } finally {
      setPdfPagesLoading(false);
    }
  };

  const runPdfSplitAndDualOcr = async () => {
    if (!item) return;
    setOcrRunning(true);
    setOcrPercent(3);
    setOcrProgress('جارٍ تقسيم ملف PDF إلى صور منفصلة لكل صفحة...');
    setNotice(null);
    const trId = startTransfer({
      label: `تقسيم PDF وOCR مزدوج: ${item.original_filename}`,
      kind: 'ocr',
      progress: 3,
      detail: 'تقسيم الصفحات إلى صور...',
    });
    try {
      const pages = pdfPages.length > 0 ? pdfPages : await loadPdfPagePreviews();
      if (pages.length === 0) {
        throw new Error('لم يتم العثور على صفحات قابلة للقراءة داخل ملف PDF.');
      }

      const localAssets = await fetchLocalAssets();
      const collectedAr: string[] = [];
      const collectedEn: string[] = [];
      const collectedMerged: string[] = [];
      const collectedMrz: string[] = [];
      const collectedWords: OcrWord[] = [];
      const collectedInfo: PdfPageOcrSummary[] = [];

      for (let i = 0; i < pages.length; i++) {
        const pg = pages[i];
        const basePct = 10 + Math.round((i / pages.length) * 80);
        const spanPct = Math.round(80 / pages.length);
        setOcrPercent(basePct);
        setOcrProgress(`الصفحة ${pg.page}/${pages.length}: تجهيز الصورة...`);
        const src = pg.dataUrl || pg.url || '';
        const prepped = await preprocessImageForOcr(src, {...DEFAULT_PREPROCESS, upscale: true});
        const dual = await runDualPassOcrOnImage(prepped.dataUrl, localAssets, (detail, pct) => {
          const cur = basePct + Math.round((pct / 100) * spanPct);
          setOcrPercent(Math.min(92, cur));
          const msg = `الصفحة ${pg.page}/${pages.length} — ${detail}`;
          setOcrProgress(msg);
          updateTransfer(trId, {progress: Math.min(92, cur), detail: msg});
        });

        if (dual.arabicText.trim()) collectedAr.push(`=== صفحة ${pg.page} ===\n${dual.arabicText}`);
        if (dual.englishText.trim()) collectedEn.push(`=== Page ${pg.page} ===\n${dual.englishText}`);
        collectedMerged.push(`=== صفحة ${pg.page} ===\n${dual.mergedText}`);
        if (dual.mrzText.trim()) collectedMrz.push(dual.mrzText.trim());
        collectedWords.push(...dual.words);
        collectedInfo.push({
          page: pg.page,
          arabic_text: dual.arabicText,
          english_text: dual.englishText,
          mrz_found: Boolean(dual.mrzText.trim()),
        });
      }

      const finalAr = collectedAr.join('\n\n');
      const finalEn = collectedEn.join('\n\n');
      const finalMerged = collectedMerged.join('\n\n');
      const finalMrz = collectedMrz[0] || manualMrz.trim();

      setArabicText(finalAr);
      setEnglishText(finalEn);
      setExtractedText(finalMerged);
      setPagesInfo(collectedInfo);
      setOcrWords(collectedWords);
      if (finalMrz && !manualMrz.trim()) setManualMrz(finalMrz);

      setOcrPercent(95);
      setOcrProgress('جارٍ حفظ نتائج الصفحات واكتشاف نوع المستند...');
      const saved = await apiRequest<{draft: ReviewDraft}>(`/api/raw-items/${item.id}/ocr-result`, {
        method: 'POST',
        body: JSON.stringify({
          text: finalMerged,
          arabic_text: finalAr,
          english_text: finalEn,
          pages_info: collectedInfo,
          ocr_mode: 'dual_sequential',
          words: collectedWords.slice(0, 600),
          engine: 'browser_tesseract',
          mrz_text: finalMrz || undefined,
        }),
      });
      setDraft(saved.draft);
      setRows(saved.draft.rows || []);
      if (saved.draft.suggested_category?.category) {
        setTargetCategory(saved.draft.suggested_category.category);
      }
      setOcrPercent(100);
      completeTransfer(trId, `تمت قراءة ${pages.length} صفحة بنجاح`);
      setNotice({
        type: 'ok',
        text: `تم تقسيم وقراءة ${pages.length} صفحة بنجاح (عربي ثم إنجليزي ثم MRZ لكل صفحة).${saved.draft.form_type ? ` نوع المستند: ${saved.draft.form_type}.` : ''}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تقسيم وقراءة PDF';
      failTransfer(trId, msg);
      setNotice({type: 'err', text: msg});
    } finally {
      setOcrRunning(false);
      setOcrProgress('');
      setOcrPercent(null);
    }
  };

  const applyManualOcrOrMrz = async () => {
    if (!item) return;
    try {
      const saved = await apiRequest<{draft: ReviewDraft}>(`/api/raw-items/${item.id}/ocr-result`, {
        method: 'POST',
        body: JSON.stringify({
          text: extractedText,
          words: ocrWords,
          engine: 'browser_tesseract',
          mrz_text: manualMrz.trim() || undefined,
        }),
      });
      setDraft(saved.draft);
      setRows(saved.draft.rows || []);
      if (saved.draft.suggested_category?.category) {
        setTargetCategory(saved.draft.suggested_category.category);
      }
      setNotice({type: 'ok', text: 'تم تحليل النص / MRZ وتحديث مقترحات المراجعة.'});
    } catch (err) {
      setNotice({type: 'err', text: err instanceof Error ? err.message : 'فشل التحليل'});
    }
  };

  const rerunServerPdfOcr = async () => {
    if (!item) return;
    setOcrRunning(true);
    setOcrPercent(null);
    setOcrProgress('جارٍ تشغيل OCR على صفحات PDF الممسوحة (Tesseract + pdftoppm)...');
    setNotice(null);
    const trId = startTransfer({
      label: `OCR لملف PDF: ${item.original_filename}`,
      kind: 'ocr',
      progress: null,
      detail: 'جارٍ تحويل الصفحات وتشغيل Tesseract...',
    });
    try {
      const res = await apiRequest<{draft: ReviewDraft; extracted_text: string}>(
        `/api/raw-items/${item.id}/process`,
        {method: 'POST'}
      );
      setDraft(res.draft);
      setRows(res.draft.rows || []);
      setExtractedText(res.extracted_text || '');
      if (res.draft.suggested_category?.category) {
        setTargetCategory(res.draft.suggested_category.category);
      }
      if (res.extracted_text?.trim()) {
        completeTransfer(trId, 'اكتمل OCR لملف PDF الممسوح');
        setNotice({type: 'ok', text: 'اكتملت قراءة صفحات PDF الممسوحة ضوئياً وتحديث مقترحات المراجعة.'});
      } else {
        completeTransfer(trId, 'يلزم تثبيت poppler أو إدخال النص');
        setNotice({
          type: 'err',
          text: 'لم يتمكن الخادم من تحويل صفحات PDF إلى صور تلقائياً. في Termux نفّذ الأمر (pkg install poppler) مرة واحدة ثم أعد المحاولة، أو الصق النص المستخرج يدوياً أدناه.',
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تشغيل OCR على PDF';
      failTransfer(trId, msg);
      setNotice({type: 'err', text: msg});
    } finally {
      setOcrRunning(false);
      setOcrProgress('');
      setOcrPercent(null);
    }
  };

  const toggleColumnMapping = async () => {
    if (!item) return;
    const next = !showColMap;
    setShowColMap(next);
    if (next && sheetColumns.length === 0) {
      setColLoading(true);
      try {
        const res = await apiRequest<{columns: string[]; sample_rows: Array<Record<string, string>>}>(
          `/api/raw-items/${item.id}/columns`
        );
        setSheetColumns(res.columns || []);
        setSheetSamples(res.sample_rows || []);
      } catch (err) {
        setNotice({type: 'err', text: err instanceof Error ? err.message : 'تعذر قراءة أعمدة الملف'});
      } finally {
        setColLoading(false);
      }
    }
  };

  const applyManualColumnMapping = async () => {
    if (!item) return;
    const hasAny = Object.values(colMapping).some((v) => Boolean(v));
    if (!hasAny) {
      setNotice({type: 'err', text: 'اختر عموداً واحداً على الأقل قبل إعادة المطابقة.'});
      return;
    }
    setColApplying(true);
    setNotice(null);
    try {
      const res = await apiRequest<{draft: ReviewDraft}>(`/api/raw-items/${item.id}/reprocess-with-mapping`, {
        method: 'POST',
        body: JSON.stringify({mapping: colMapping}),
      });
      setDraft(res.draft);
      setRows(res.draft.rows || []);
      if (res.draft.suggested_category?.category) {
        setTargetCategory(res.draft.suggested_category.category);
      }
      setNotice({
        type: 'ok',
        text: `تمت إعادة مطابقة الأعمدة يدوياً واستخراج ${res.draft.rows?.length || 0} صف بنجاح.`,
      });
    } catch (err) {
      setNotice({type: 'err', text: err instanceof Error ? err.message : 'فشلت إعادة مطابقة الأعمدة'});
    } finally {
      setColApplying(false);
    }
  };

  const handleCorrectionDecision = async (rowIdx: number, corr: SuggestedCorrection, decision: 'accepted' | 'rejected') => {
    // Save learning memory on server
    void apiRequest('/api/corrections/decision', {
      method: 'POST',
      body: JSON.stringify({
        rule_type: corr.rule_type,
        original_value: corr.original,
        corrected_value: corr.suggested,
        decision,
      }),
    }).catch(() => undefined);

    setRows((prev) =>
      prev.map((r, i) => {
        if (i !== rowIdx) return r;
        const nextData = {...r.data};
        if (decision === 'accepted') {
          if (corr.field === 'full_name_ar') nextData.full_name_ar = corr.suggested;
          if (corr.field === 'passport_number') nextData.passport_number = corr.suggested;
          if (corr.field === 'date_of_birth') nextData.date_of_birth = corr.suggested;
          if (corr.field === 'event_date') nextData.event_date = corr.suggested;
          if (corr.field === 'entity_name') nextData.entity_name = corr.suggested;
        }
        const nextCorrs = r.corrections.filter((c) => c.id !== corr.id);
        return {
          ...r,
          data: nextData,
          corrections: nextCorrs,
          color: r.color === 'decision' && nextCorrs.length === 0 && !r.matched_person_id ? 'new' : r.color,
        };
      })
    );
  };

  const applyCorrectionToData = (data: ReviewRow['data'], corr: SuggestedCorrection): ReviewRow['data'] => {
    const nextData = {...data};
    if (corr.field === 'full_name_ar') nextData.full_name_ar = corr.suggested;
    if (corr.field === 'passport_number') nextData.passport_number = corr.suggested;
    if (corr.field === 'date_of_birth') nextData.date_of_birth = corr.suggested;
    if (corr.field === 'event_date') nextData.event_date = corr.suggested;
    if (corr.field === 'entity_name') nextData.entity_name = corr.suggested;
    return nextData;
  };

  const makeCorrectionGroupKey = (corr: SuggestedCorrection) =>
    `${corr.rule_type}|${corr.field}|${corr.original}|${corr.suggested}`;

  const handleBulkCorrectionGroup = (groupKey: string, decision: 'accepted' | 'rejected') => {
    // Save learning rule once per unique correction group
    let savedRule = false;
    setRows((prev) =>
      prev.map((r) => {
        const matching = r.corrections.filter((c) => makeCorrectionGroupKey(c) === groupKey);
        if (matching.length === 0) return r;
        if (!savedRule) {
          savedRule = true;
          const sample = matching[0];
          void apiRequest('/api/corrections/decision', {
            method: 'POST',
            body: JSON.stringify({
              rule_type: sample.rule_type,
              original_value: sample.original,
              corrected_value: sample.suggested,
              decision,
            }),
          }).catch(() => undefined);
        }
        let nextData = r.data;
        if (decision === 'accepted') {
          for (const corr of matching) {
            nextData = applyCorrectionToData(nextData, corr);
          }
        }
        const nextCorrs = r.corrections.filter((c) => makeCorrectionGroupKey(c) !== groupKey);
        return {
          ...r,
          data: nextData,
          corrections: nextCorrs,
          color: r.color === 'decision' && nextCorrs.length === 0 && !r.matched_person_id && r.date_warnings.length === 0 ? 'new' : r.color,
        };
      })
    );
    setNotice({
      type: 'ok',
      text: decision === 'accepted' ? 'تم اعتماد التصحيح المقترح لجميع الصفوف المتشابهة.' : 'تم رفض التصحيح واعتماد القيمة الأصلية لجميع الصفوف المتشابهة.',
    });
  };

  const handleBulkAllCorrections = (decision: 'accepted' | 'rejected') => {
    const seen = new Set<string>();
    setRows((prev) =>
      prev.map((r) => {
        if (r.corrections.length === 0) return r;
        let nextData = r.data;
        for (const corr of r.corrections) {
          const key = makeCorrectionGroupKey(corr);
          if (!seen.has(key)) {
            seen.add(key);
            void apiRequest('/api/corrections/decision', {
              method: 'POST',
              body: JSON.stringify({
                rule_type: corr.rule_type,
                original_value: corr.original,
                corrected_value: corr.suggested,
                decision,
              }),
            }).catch(() => undefined);
          }
          if (decision === 'accepted') {
            nextData = applyCorrectionToData(nextData, corr);
          }
        }
        return {
          ...r,
          data: nextData,
          corrections: [],
          color: r.color === 'decision' && !r.matched_person_id && r.date_warnings.length === 0 ? 'new' : r.color,
        };
      })
    );
    setNotice({
      type: 'ok',
      text:
        decision === 'accepted'
          ? `تم اعتماد جميع التصحيحات المقترحة (${seen.size} مجموعة).`
          : `تم رفض جميع التصحيحات واعتماد القيم الأصلية (${seen.size} مجموعة).`,
    });
  };

  const handleBulkSoftLinks = (mode: 'link' | 'new') => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.action !== 'link_candidate' || !r.matched_person_id) return r;
        if (mode === 'link') {
          return {...r, action: 'add_event_to_existing', color: 'existing', included: true};
        }
        return {...r, action: 'create_person_and_event', matched_person_id: null, color: 'new', included: true};
      })
    );
  };

  const handleAcceptAllValid = () => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.color === 'error') return r;
        return {...r, included: true, action: r.action === 'skip' ? 'create_person_and_event' : r.action};
      })
    );
  };

  const handleCommit = async () => {
    if (!item) return;
    setCommitting(true);
    setNotice(null);
    const includedRows = rows.filter((r) => r.included && r.action !== 'skip').length;
    const committedId = item.id;
    const committedName = item.original_filename;
    const trId = startTransfer({
      label: `اعتماد مراجعة: ${committedName}`,
      kind: 'process',
      progress: null,
      detail: `جارٍ حفظ ${includedRows} سجل في الجداول الرئيسية...`,
    });
    try {
      const res = await apiRequest<{created_persons: number; created_events: number; linked_existing: number}>(
        `/api/raw-items/${committedId}/commit-review`,
        {method: 'POST', body: JSON.stringify({rows, target_category: targetCategory})}
      );
      completeTransfer(trId, `تم الحفظ: ${res.created_persons} جديد، ${res.created_events} حدث`);
      // Remove committed item from pending list immediately and return to the remaining review queue
      setRawList((prev) => prev.map((r) => (r.id === committedId ? {...r, status: 'processed'} : r)));
      onCommitted();
      await loadList();
      onSelectRawItem(null);
      setNotice({
        type: 'ok',
        text: `تم اعتماد الملف «${committedName}» وإزالته من قائمة المراجعة (القسم: ${targetCategory || 'عام'}): ${res.created_persons} شخص جديد، ${res.linked_existing} ربط موجود، ${res.created_events} حدث.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر اعتماد المراجعة';
      failTransfer(trId, msg);
      setNotice({type: 'err', text: msg});
    } finally {
      setCommitting(false);
    }
  };

  // Picker when no raw item is selected
  if (!rawItemId) {
    const pendingList = rawList.filter((r) => r.status !== 'processed');
    const processedList = rawList.filter((r) => r.status === 'processed');
    const displayedList = showProcessedInList ? processedList : pendingList;

    return (
      <div className="space-y-4">
        <div className="rounded-lg border border-[#E3DDD1] bg-white p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-[#16243E]">
              {showProcessedInList ? 'الملفات المعتمدة سابقاً' : 'ملفات بانتظار المراجعة والاعتماد'}
            </h3>
            <p className="text-xs text-[#525B6B] mt-1">
              لا يُحفظ أي سجل مستخرج في الجداول الرئيسية إلا بعد مراجعته وتأكيده هنا، وبمجرد الاعتماد يُزال الملف تلقائياً من قائمة الانتظار.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#EFEAE0] rounded-md text-xs">
            <button
              type="button"
              onClick={() => setShowProcessedInList(false)}
              className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                !showProcessedInList ? 'bg-white text-[#16243E]' : 'text-[#525B6B]'
              }`}
            >
              تحتاج مراجعة ({pendingList.length})
            </button>
            <button
              type="button"
              onClick={() => setShowProcessedInList(true)}
              className={`px-3 py-1.5 rounded font-medium cursor-pointer ${
                showProcessedInList ? 'bg-white text-[#16243E]' : 'text-[#525B6B]'
              }`}
            >
              المعتمدة ({processedList.length})
            </button>
          </div>
        </div>

        {notice && (
          <div
            className={`rounded-md border px-4 py-3 text-xs font-medium ${
              notice.type === 'ok'
                ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]'
                : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
            }`}
          >
            {notice.text}
          </div>
        )}

        <div className="rounded-lg border border-[#E3DDD1] bg-white divide-y divide-[#E3DDD1]">
          {displayedList.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#6F7785]">
              {showProcessedInList
                ? 'لا توجد ملفات معتمدة سابقاً.'
                : 'ممتاز — لا توجد ملفات بانتظار المراجعة حالياً.'}
            </div>
          ) : (
            displayedList.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onSelectRawItem(r.id)}
                className="w-full px-5 py-4 flex items-center justify-between gap-3 text-right hover:bg-[#F7F4EE]/60 cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="font-medium text-sm text-[#16243E] truncate">{r.original_filename}</div>
                  <div className="text-xs text-[#6F7785] mt-0.5">
                    {formatRawStatus(r.status).label} · {r.processing_notes || r.relative_path}
                  </div>
                </div>
                <span className="text-xs font-medium text-[#16243E] underline whitespace-nowrap">
                  {showProcessedInList ? 'عرض' : 'فتح المراجعة'}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    );
  }

  if (loading || !item) {
    return <div className="py-16 text-center text-sm text-[#525B6B]">جارٍ تجهيز شاشة المراجعة...</div>;
  }

  const activeWord = selectedWordIdx !== null ? ocrWords[selectedWordIdx] : null;
  const includedCount = rows.filter((r) => r.included && r.action !== 'skip').length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#E3DDD1]">
        <div className="min-w-0">
          <button
            type="button"
            onClick={() => onSelectRawItem(null)}
            className="flex items-center gap-1 text-xs text-[#525B6B] hover:text-[#16243E] mb-1 cursor-pointer"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>قائمة الملفات الخام</span>
          </button>
          <h1 className="text-lg font-bold text-[#16243E] truncate">{item.original_filename}</h1>
          <div className="text-xs text-[#6F7785] font-mono ltr-inline text-right mt-0.5">
            {item.relative_path} · SHA-256: {item.sha256_hash.slice(0, 16)}...
          </div>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleAcceptAllValid}
              className="rounded-md border border-[#C9C0AF] bg-white px-3.5 py-2 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
            >
              تحديد الكل الصالح
            </button>
            <button
              type="button"
              disabled={committing || includedCount === 0}
              onClick={() => void handleCommit()}
              className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0F1A2E] disabled:opacity-50 cursor-pointer"
            >
              <FileCheck2 className="w-4 h-4" />
              <span>{committing ? 'جارٍ الاعتماد...' : `اعتماد وحفظ (${includedCount})`}</span>
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div
          className={`rounded-md border px-4 py-3 text-xs font-medium ${
            notice.type === 'ok'
              ? 'border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]'
              : 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Duplicate Alert */}
      {item.duplicate_info && (
        <div className="rounded-lg border border-[#FED7AA] bg-[#FFF7ED] p-4 flex items-start gap-2.5 text-xs text-[#9A3412]">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>تنبيه بصمة رقمية مكررة:</strong> هذا الملف مستلم من قبل باسم «{item.duplicate_info.original_filename}» بتاريخ{' '}
            {new Date(item.duplicate_info.received_at).toLocaleString('ar-EG')}. لن يعالجه النظام مرة أخرى إلا بأمرك المباشر.
          </div>
        </div>
      )}

      {/* Summary Bar */}
      {draft && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            ['أشخاص جدد', rows.filter((r) => r.color === 'new').length, 'text-[#166534]'],
            ['موجود (إضافة حدث)', rows.filter((r) => r.color === 'existing').length, 'text-[#92400E]'],
            ['يحتاج قرارك', rows.filter((r) => r.color === 'decision').length, 'text-[#9A3412]'],
            ['تصحيحات مقترحة', rows.reduce((a, r) => a + r.corrections.length, 0), 'text-[#9A3412]'],
            ['صفوف بها خطأ', rows.filter((r) => r.color === 'error').length, 'text-[#991B1B]'],
            ['إجمالي الصفوف', rows.length, 'text-[#16243E]'],
          ].map(([label, val, cls]) => (
            <div key={label as string} className="rounded-md border border-[#E3DDD1] bg-white px-4 py-3">
              <div className="text-[11px] text-[#6F7785]">{label}</div>
              <div className={`mt-1 text-xl font-bold font-mono tabular-nums ${cls}`}>{val}</div>
            </div>
          ))}
        </div>
      )}

      {/* Suggested Destination Section / Routing Card */}
      {draft && (
        <section className="rounded-lg border border-[#C9C0AF] bg-[#FAF8F4] p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-[#16243E]">القسم المقترح لحفظ البيانات تلقائياً:</span>
              <span className="rounded border border-[#BBF7D0] bg-[#ECFDF3] px-2.5 py-0.5 text-xs font-bold text-[#166534]">
                {draft.suggested_category?.category || targetCategory || 'مكاتبات ومذكرات عامة'}
              </span>
              {draft.form_type && (
                <span className="rounded border border-[#C9C0AF] bg-white px-2.5 py-0.5 text-xs font-semibold text-[#16243E]">
                  نوع المستند: {draft.form_type}
                </span>
              )}
              {draft.ocr_mode === 'dual_sequential' && (
                <span className="rounded border border-[#BBF7D0] bg-white px-2 py-0.5 text-[11px] font-medium text-[#166534]">
                  مسح متسلسل (عربي ثم إنجليزي)
                </span>
              )}
              {draft.suggested_category && (
                <span className="text-[11px] font-mono text-[#525B6B] tabular-nums">
                  (ثقة {draft.suggested_category.confidence}%)
                </span>
              )}
            </div>
            {draft.suggested_category && draft.suggested_category.matched_keywords.length > 0 ? (
              <div className="text-[11px] text-[#525B6B]">
                بناءً على كلمات مرصودة في الملف: <strong>{draft.suggested_category.matched_keywords.join('، ')}</strong>
              </div>
            ) : (
              <div className="text-[11px] text-[#6F7785]">
                لم تُرصد كلمات تخصصية حاسمة؛ يمكنك اختيار القسم المناسب يدوياً قبل الاعتماد.
              </div>
            )}
          </div>
          {canEdit && (
            <div className="flex items-center gap-2 flex-wrap">
              <label className="text-xs font-medium text-[#16243E]">حفظ في قسم:</label>
              <select
                value={targetCategory}
                onChange={(e) => setTargetCategory(e.target.value)}
                className="rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E]"
              >
                {DOCUMENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
          )}
        </section>
      )}

      {/* Cross-file linking notes */}
      {draft && draft.cross_file_notes.length > 0 && (
        <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-4 space-y-1 text-xs text-[#92400E]">
          <div className="font-semibold">ملاحظات الربط الذكي بين الملفات:</div>
          {draft.cross_file_notes.map((n, i) => (
            <div key={i}>• {n}</div>
          ))}
        </div>
      )}

      {/* MRZ Card (when detected) */}
      {draft?.mrz && (
        <section className={`rounded-lg border p-5 space-y-3 ${draft.mrz.all_checks_valid ? 'border-[#BBF7D0] bg-[#ECFDF3]' : 'border-[#FED7AA] bg-[#FFF7ED]'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#16243E]">نتيجة قراءة منطقة الجواز (MRZ TD3)</h3>
            <span className={`text-xs font-semibold flex items-center gap-1 ${draft.mrz.all_checks_valid ? 'text-[#166534]' : 'text-[#9A3412]'}`}>
              {draft.mrz.all_checks_valid ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
              <span>{draft.mrz.all_checks_valid ? 'جميع أرقام التحقق صحيحة' : 'فشل في أحد أرقام التحقق — يرجى المراجعة'}</span>
            </span>
          </div>
          <div className="mrz-text bg-white/80 border border-[#E3DDD1] rounded p-3 text-xs leading-relaxed overflow-x-auto">
            <div>{draft.mrz.line1}</div>
            <div>{draft.mrz.line2}</div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div><span className="text-[#525B6B]">الاسم: </span><strong className="ltr-inline">{draft.mrz.full_name_en}</strong></div>
            <div><span className="text-[#525B6B]">الجواز: </span><strong className="font-mono ltr-inline">{draft.mrz.passport_number}</strong></div>
            <div><span className="text-[#525B6B]">الجنسية: </span><strong>{draft.mrz.nationality}</strong></div>
            <div><span className="text-[#525B6B]">الميلاد: </span><strong className="font-mono">{draft.mrz.date_of_birth}</strong></div>
            <div><span className="text-[#525B6B]">الجنس: </span><strong>{draft.mrz.sex}</strong></div>
            <div><span className="text-[#525B6B]">الانتهاء: </span><strong className="font-mono">{draft.mrz.expiry_date}</strong></div>
          </div>
          {draft.mrz.warnings.length > 0 && (
            <div className="text-xs text-[#991B1B] space-y-0.5">
              {draft.mrz.warnings.map((w, i) => <div key={i}>• {w}</div>)}
            </div>
          )}
        </section>
      )}

      {/* Extraction Mode Banner: Direct Structured/Text vs Scanned PDF OCR */}
      {draft && ['excel', 'csv', 'docx', 'text', 'pdf_text'].includes(draft.source_kind) && (
        <section className="rounded-lg border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[#166534]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              <strong>تم استخراج البيانات والنصوص تلقائياً مباشرة من الملف (لا يحتاج OCR أو Tesseract)</strong>
              {' · '}
              النوع:{' '}
              {draft.source_kind === 'excel'
                ? 'Excel'
                : draft.source_kind === 'csv'
                  ? 'CSV'
                  : draft.source_kind === 'docx'
                    ? 'Word (DOCX)'
                    : draft.source_kind === 'pdf_text'
                      ? 'PDF نصي'
                      : 'ملف نصي'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {canEdit && (draft.source_kind === 'excel' || draft.source_kind === 'csv') && (
              <button
                type="button"
                onClick={() => void toggleColumnMapping()}
                className="inline-flex items-center gap-1.5 rounded border border-[#166534] bg-white px-2.5 py-1 text-[11px] font-medium text-[#166534] hover:bg-[#DCFCE7] cursor-pointer"
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>{showColMap ? 'إخفاء مطابقة الأعمدة' : 'مطابقة الأعمدة يدوياً'}</span>
              </button>
            )}
            <span className="font-mono text-[11px] bg-white/80 border border-[#BBF7D0] rounded px-2 py-0.5">
              OCR: غير مطلوب
            </span>
          </div>
        </section>
      )}

      {/* Manual Column Mapping Panel (Excel / CSV only) */}
      {showColMap && draft && (draft.source_kind === 'excel' || draft.source_kind === 'csv') && (
        <section className="rounded-lg border border-[#C9C0AF] bg-[#FAF8F4] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#16243E]">مطابقة أعمدة الملف يدوياً</h3>
              <p className="text-[11px] text-[#525B6B] mt-0.5">
                اختر العمود المقابل لكل حقل في حال كانت عناوين الجدول غير قياسية، ثم اضغط «إعادة الاستخراج بالمطابقة اليدوية».
              </p>
            </div>
            <button
              type="button"
              disabled={colApplying || colLoading}
              onClick={() => void applyManualColumnMapping()}
              className="rounded-md bg-[#16243E] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
            >
              {colApplying ? 'جارٍ إعادة الاستخراج...' : 'إعادة الاستخراج بالمطابقة اليدوية'}
            </button>
          </div>
          {colLoading ? (
            <div className="py-4 text-center text-xs text-[#525B6B]">جارٍ قراءة أعمدة الجدول...</div>
          ) : sheetColumns.length === 0 ? (
            <div className="py-4 text-center text-xs text-[#6F7785]">لم يتم العثور على أعمدة واضحة في الورقة الأولى.</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {([
                ['full_name_ar', 'الاسم العربي'],
                ['full_name_en', 'الاسم الإنجليزي'],
                ['passport_number', 'رقم الجواز'],
                ['nationality', 'الجنسية'],
                ['date_of_birth', 'تاريخ الميلاد'],
                ['gender', 'الجنس'],
                ['passport_expiry', 'انتهاء الجواز'],
                ['entity_name', 'الجهة'],
                ['event_type', 'نوع الحدث'],
                ['event_date', 'تاريخ الحدث'],
                ['reference_number', 'المرجع / المحضر'],
                ['trip_name', 'الرحلة / الكشف'],
                ['status', 'الحالة / النتيجة'],
                ['description', 'الوصف / ملاحظات'],
              ] as Array<[string, string]>).map(([fieldKey, label]) => {
                const chosen = colMapping[fieldKey] || '';
                const sampleVal = chosen && sheetSamples[0] ? sheetSamples[0][chosen] : '';
                return (
                  <div key={fieldKey} className="rounded border border-[#E3DDD1] bg-white p-2.5 space-y-1">
                    <label className="block text-[11px] font-semibold text-[#16243E]">{label}</label>
                    <select
                      value={chosen}
                      onChange={(e) => setColMapping((prev) => ({...prev, [fieldKey]: e.target.value}))}
                      className="w-full rounded border border-[#C9C0AF] px-2 py-1 text-xs bg-white"
                    >
                      <option value="">— تجاهل —</option>
                      {sheetColumns.map((col) => (
                        <option key={col} value={col}>{col}</option>
                      ))}
                    </select>
                    {sampleVal && (
                      <div className="text-[10px] text-[#6F7785] truncate">مثال: {sampleVal}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {draft?.source_kind === 'pdf_scanned' && (
        <section className="rounded-lg border border-[#FED7AA] bg-[#FFF7ED] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2 text-xs text-[#9A3412]">
              <ScanText className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>
                  {draft.needs_client_ocr
                    ? 'ملف PDF مصوّر بالماسح الضوئي (بدون طبقة نص) — سيتم تقسيمه إلى صور وقراءة كل صفحة'
                    : 'ملف PDF مصوّر بالماسح الضوئي — تم استخراج النص بمسح متسلسل (عربي ثم إنجليزي)'}
                </strong>
                <div className="mt-0.5 text-[#9A3412]/85">
                  يُشغَّل المسح الضوئي على مرحلتين منفصلتين: أولاً العربي فقط (ara)، ثم الإنجليزي والأرقام فقط (eng)، ثم فحص MRZ لتجنب تداخل الحروف.
                </div>
              </div>
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={ocrRunning || pdfPagesLoading}
                  onClick={() => void loadPdfPagePreviews()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#16243E] bg-white px-3 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] disabled:opacity-60 cursor-pointer"
                >
                  <span>{pdfPagesLoading ? 'جارٍ التقسيم...' : 'معاينة الصفحات كصور'}</span>
                </button>
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => void runPdfSplitAndDualOcr()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
                >
                  <ScanText className="w-3.5 h-3.5" />
                  <span>{ocrRunning ? 'جارٍ القراءة...' : 'تقسيم PDF وقراءة (عربي ثم إنجليزي)'}</span>
                </button>
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => void rerunServerPdfOcr()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#C9C0AF] bg-white px-3 py-1.5 text-xs font-medium text-[#525B6B] hover:bg-[#F7F4EE] disabled:opacity-60 cursor-pointer"
                >
                  <span>إعادة فحص الخادم</span>
                </button>
              </div>
            )}
          </div>

          {ocrRunning && (
            <ProgressBar
              percent={ocrPercent}
              label="تقدم التقسيم والقراءة المزدوجة (عربي ← إنجليزي ← MRZ)"
              detail={ocrProgress || 'جارٍ تحويل الصفحات وقراءة النصوص...'}
              showBytes={false}
              tone="navy"
            />
          )}

          {/* Rendered PDF Page Thumbnails */}
          {pdfPages.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-[#16243E]">
                صفحات الملف المُحوّلة إلى صور ({pdfPages.length} صفحة):
              </div>
              <div className="flex gap-3 overflow-x-auto pb-2">
                {pdfPages.map((pg) => (
                  <div key={pg.page} className="shrink-0 w-32 rounded border border-[#C9C0AF] bg-white p-1.5 text-center">
                    <img
                      src={pg.dataUrl || pg.url}
                      alt={`صفحة ${pg.page}`}
                      className="w-full h-40 object-contain bg-[#FAF8F4] rounded"
                    />
                    <div className="mt-1 text-[10px] font-medium text-[#525B6B]">
                      صفحة {pg.page}
                      {pagesInfo.some((x) => x.page === pg.page && x.mrz_found) ? ' · MRZ' : ''}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Dual Language Tabs */}
          <div className="flex items-center gap-1 bg-white/80 p-1 rounded-md border border-[#FED7AA] w-fit text-xs">
            <button
              type="button"
              onClick={() => setTextTab('merged')}
              className={`px-3 py-1 rounded font-medium cursor-pointer ${textTab === 'merged' ? 'bg-[#16243E] text-white' : 'text-[#525B6B]'}`}
            >
              النص المدمج
            </button>
            <button
              type="button"
              onClick={() => setTextTab('arabic')}
              className={`px-3 py-1 rounded font-medium cursor-pointer ${textTab === 'arabic' ? 'bg-[#16243E] text-white' : 'text-[#525B6B]'}`}
            >
              النص العربي فقط
            </button>
            <button
              type="button"
              onClick={() => setTextTab('english')}
              className={`px-3 py-1 rounded font-medium cursor-pointer ${textTab === 'english' ? 'bg-[#16243E] text-white' : 'text-[#525B6B]'}`}
            >
              النص الإنجليزي والأرقام
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block text-[11px] font-medium text-[#525B6B] mb-1">
                {textTab === 'arabic'
                  ? 'النص العربي المستخرج (من مرحلة ara فقط)'
                  : textTab === 'english'
                  ? 'النص الإنجليزي والأرقام المستخرجة (من مرحلة eng فقط)'
                  : 'النص المستخرج المدمج من صفحات PDF'}
              </label>
              <textarea
                rows={5}
                dir={textTab === 'english' ? 'ltr' : 'rtl'}
                value={textTab === 'arabic' ? arabicText : textTab === 'english' ? englishText : extractedText}
                onChange={(e) => {
                  if (textTab === 'arabic') setArabicText(e.target.value);
                  else if (textTab === 'english') setEnglishText(e.target.value);
                  else setExtractedText(e.target.value);
                }}
                placeholder="اضغط «تقسيم PDF وقراءة (عربي ثم إنجليزي)» أعلاه أو الصق النص يدوياً..."
                className={`w-full rounded-md border border-[#C9C0AF] bg-white p-2.5 text-xs text-[#16243E] ${
                  textTab === 'english' ? 'font-mono text-left' : ''
                }`}
              />
            </div>
            <div className="space-y-2">
              <label className="block text-[11px] font-medium text-[#525B6B] mb-1">أسطر MRZ (اختياري للتحقق الفوري)</label>
              <textarea
                rows={3}
                dir="ltr"
                value={manualMrz}
                onChange={(e) => setManualMrz(e.target.value)}
                placeholder={'P<EGYDOE<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<\nA123456789EGY9001015M3001015<<<<<<<<<<<<<<02'}
                className="w-full mrz-text rounded-md border border-[#C9C0AF] bg-white p-2 text-xs"
              />
              {canEdit && (
                <button
                  type="button"
                  onClick={() => void applyManualOcrOrMrz()}
                  className="rounded-md border border-[#16243E] bg-white px-3.5 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                >
                  تحليل النص / MRZ وتحديث المقترحات
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Side-by-Side Image Preprocessing & OCR Studio */}
      {isImageItem && (
        <section className="rounded-lg border border-[#E3DDD1] bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-3 bg-[#F7F4EE]/60">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#16243E]">
              <Sliders className="w-4 h-4" />
              <span>استوديو تهيئة الصورة وOCR (النسخة المهيأة نسخة عمل فقط — الأصل محفوظ)</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => setPrepOpts((o) => ({...o, rotationDeg: (o.rotationDeg + 90) % 360}))} className="flex items-center gap-1 rounded border border-[#C9C0AF] bg-white px-2.5 py-1.5 text-xs hover:bg-[#EFEAE0] cursor-pointer">
                <RotateCw className="w-3.5 h-3.5" />
                <span>تدوير 90°</span>
              </button>
              <button type="button" onClick={() => setPrepOpts((o) => ({...o, zoom: Math.min(2.5, o.zoom + 0.25)}))} className="p-1.5 rounded border border-[#C9C0AF] bg-white hover:bg-[#EFEAE0] cursor-pointer" title="تكبير">
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button type="button" onClick={() => setPrepOpts((o) => ({...o, zoom: Math.max(0.75, o.zoom - 0.25)}))} className="p-1.5 rounded border border-[#C9C0AF] bg-white hover:bg-[#EFEAE0] cursor-pointer" title="تصغير">
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              {canEdit && (
                <button
                  type="button"
                  disabled={ocrRunning}
                  onClick={() => void runBrowserOcr()}
                  className="flex items-center gap-1.5 rounded-md bg-[#16243E] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0F1A2E] disabled:opacity-60 cursor-pointer"
                >
                  <ScanText className="w-3.5 h-3.5" />
                  <span>{ocrRunning ? `جارٍ القراءة...${ocrPercent !== null ? ` (${ocrPercent}%)` : ''}` : 'إعادة القراءة الضوئية OCR'}</span>
                </button>
              )}
            </div>
          </div>

          {ocrRunning && (
            <div className="px-5 py-3 border-b border-[#E3DDD1] bg-[#F7F4EE]">
              <ProgressBar
                percent={ocrPercent}
                label="تقدم التعرف الضوئي OCR"
                detail={ocrProgress || 'جارٍ التحليل...'}
                showBytes={false}
                tone="navy"
              />
            </div>
          )}

          {/* Preprocess Toggles & Quality */}
          <div className="px-5 py-2.5 border-b border-[#E3DDD1] flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              {(
                [
                  ['autoCrop', 'قص الحواف'],
                  ['upscale', 'تكبير تلقائي'],
                  ['enhanceContrast', 'تحسين التباين'],
                  ['binarize', 'أبيض وأسود'],
                  ['deskew', 'إزالة الميلان'],
                ] as Array<[keyof PreprocessOptions, string]>
              ).map(([key, label]) => (
                <label key={key} className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(prepOpts[key])}
                    onChange={(e) => setPrepOpts((o) => ({...o, [key]: e.target.checked}))}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            {prepResult && (
              <div className="text-[#525B6B] tabular-nums">
                الجودة المقدرة: <strong className={prepResult.qualityScore >= 60 ? 'text-[#166534]' : 'text-[#9A3412]'}>{prepResult.qualityScore}%</strong>
                {prepResult.detectedSkewDeg !== 0 && ` · ميلان مصحح: ${prepResult.detectedSkewDeg}°`}
                {prepResult.cropped && ' · تم قص الخلفية'}
              </div>
            )}
          </div>

          {prepResult && prepResult.qualityWarnings.length > 0 && (
            <div className="px-5 py-2.5 bg-[#FFF7ED] border-b border-[#FED7AA] text-xs text-[#9A3412]">
              {prepResult.qualityWarnings.join(' · ')}
            </div>
          )}

          {/* Side-by-Side Image + Extracted Text */}
          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[#E3DDD1]">
            <div className="p-4 bg-[#EFEAE0]/50 overflow-auto max-h-[460px] flex items-center justify-center">
              <div className="relative inline-block" style={{transform: `scale(${prepOpts.zoom})`, transformOrigin: 'center center'}}>
                <img
                  src={prepResult?.dataUrl || buildAuthedFileUrl(`/api/raw-items/${item.id}/file`)}
                  alt={item.original_filename}
                  className="max-w-full rounded border border-[#C9C0AF]"
                />
                {activeWord && prepResult && (
                  <div
                    className="absolute border-2 border-[#9A3412] bg-[#FFF7ED]/30 pointer-events-none"
                    style={{
                      left: `${(activeWord.bbox.x0 / prepResult.width) * 100}%`,
                      top: `${(activeWord.bbox.y0 / prepResult.height) * 100}%`,
                      width: `${((activeWord.bbox.x1 - activeWord.bbox.x0) / prepResult.width) * 100}%`,
                      height: `${((activeWord.bbox.y1 - activeWord.bbox.y0) / prepResult.height) * 100}%`,
                    }}
                  />
                )}
              </div>
            </div>

            <div className="p-4 space-y-3">
              <div className="text-xs font-semibold text-[#16243E]">النص المستخرج (اضغط على أي كلمة لإبراز مكانها في الصورة)</div>
              {ocrWords.length > 0 ? (
                <div className="max-h-40 overflow-y-auto rounded border border-[#E3DDD1] bg-[#F7F4EE]/50 p-3 flex flex-wrap gap-1.5 text-xs">
                  {ocrWords.slice(0, 220).map((w, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setSelectedWordIdx(i)}
                      className={`px-1.5 py-0.5 rounded cursor-pointer ${
                        selectedWordIdx === i ? 'bg-[#9A3412] text-white' : 'hover:bg-[#E3DDD1] text-[#16243E]'
                      }`}
                    >
                      {w.text}
                    </button>
                  ))}
                </div>
              ) : null}

              <textarea
                rows={4}
                value={extractedText}
                onChange={(e) => setExtractedText(e.target.value)}
                placeholder="النص المستخرج أو أدخل النص يدوياً ثم اضغط تحليل..."
                className="w-full rounded-md border border-[#C9C0AF] p-2.5 text-xs text-[#16243E]"
              />
              <div>
                <label className="block text-[11px] font-medium text-[#525B6B] mb-1">أسطر MRZ (اختياري للتحقق الفوري)</label>
                <textarea
                  rows={2}
                  dir="ltr"
                  value={manualMrz}
                  onChange={(e) => setManualMrz(e.target.value)}
                  placeholder={'P<EGYDOE<<JOHN<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<\nA123456789EGY9001015M3001015<<<<<<<<<<<<<<02'}
                  className="w-full mrz-text rounded-md border border-[#C9C0AF] p-2 text-xs"
                />
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={() => void applyManualOcrOrMrz()}
                  className="rounded-md border border-[#16243E] px-3.5 py-1.5 text-xs font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                >
                  تحديث مقترحات المراجعة من النص / MRZ
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Grouped Bulk Approval Panel for Similar Corrections & Soft Links */}
      {(() => {
        const groupMap = new Map<string, {key: string; sample: SuggestedCorrection; count: number}>();
        for (const r of rows) {
          for (const c of r.corrections) {
            const key = makeCorrectionGroupKey(c);
            const existing = groupMap.get(key);
            if (existing) existing.count += 1;
            else groupMap.set(key, {key, sample: c, count: 1});
          }
        }
        const groups = Array.from(groupMap.values()).sort((a, b) => b.count - a.count);
        const softLinkCount = rows.filter((r) => r.action === 'link_candidate' && r.matched_person_id).length;

        if (groups.length === 0 && softLinkCount <= 1) return null;

        return (
          <section className="rounded-lg border border-[#FED7AA] bg-[#FFF7ED] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#9A3412]">
                  تجميع التعديلات والاقتراحات المتشابهة ({groups.reduce((a, g) => a + g.count, 0)} تعديل في {groups.length} مجموعة)
                </h3>
                <p className="text-xs text-[#9A3412]/80 mt-0.5">
                  بدلاً من الموافقة على كل صف يدوياً، اعتمد المقترح للجميع أو ارفضه واعتمد القيمة الأصلية للجميع بضغطة واحدة.
                </p>
              </div>
              {canEdit && groups.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleBulkAllCorrections('accepted')}
                    className="inline-flex items-center gap-1 rounded-md bg-[#166534] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14532D] cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>اعتماد جميع الاقتراحات</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkAllCorrections('rejected')}
                    className="inline-flex items-center gap-1 rounded-md border border-[#9A3412]/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#9A3412] hover:bg-[#FEF2F2] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>رفض الكل واعتماد الأصلية</span>
                  </button>
                </div>
              )}
            </div>

            {groups.length > 0 && (
              <div className="divide-y divide-[#FED7AA] rounded-md border border-[#FED7AA] bg-white">
                {groups.map((g) => (
                  <div key={g.key} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-semibold text-[#9A3412]">× {g.count} صف</span>
                      <span className="text-[#525B6B] mx-1.5">·</span>
                      <span className="text-[#525B6B]">{g.sample.reason}: </span>
                      <span className="line-through text-[#6F7785] mx-1">{g.sample.original}</span>
                      <span>←</span>
                      <strong className="text-[#166534] mx-1">{g.sample.suggested}</strong>
                    </div>
                    {canEdit && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleBulkCorrectionGroup(g.key, 'accepted')}
                          className="inline-flex items-center gap-1 rounded bg-[#166534] px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                        >
                          <Check className="w-3 h-3" />
                          <span>اعتماد للجميع ({g.count})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleBulkCorrectionGroup(g.key, 'rejected')}
                          className="inline-flex items-center gap-1 rounded border border-[#C9C0AF] bg-white px-2.5 py-1 text-[11px] font-medium text-[#525B6B] hover:bg-[#F7F4EE] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          <span>الأصلية للجميع ({g.count})</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canEdit && softLinkCount > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#FED7AA] text-xs">
                <span className="font-medium text-[#9A3412]">
                  يوجد {softLinkCount} صفوف بانتظار قرار الربط مع سجلات موجودة:
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleBulkSoftLinks('link')}
                    className="rounded border border-[#16243E] bg-white px-2.5 py-1 font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer"
                  >
                    ربط الكل بالملفات الموجودة
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBulkSoftLinks('new')}
                    className="rounded border border-[#C9C0AF] bg-white px-2.5 py-1 font-medium text-[#525B6B] hover:bg-[#EFEAE0] cursor-pointer"
                  >
                    إنشاء الكل كأشخاص جدد
                  </button>
                </div>
              </div>
            )}
          </section>
        );
      })()}

      {/* Color-Coded Review Rows */}
      <section className="space-y-3">
        <h3 className="text-sm font-bold text-[#16243E]">مراجعة السجلات المقترحة قبل الحفظ في الجداول الرئيسية</h3>
        {rows.length === 0 ? (
          <div className="rounded-lg border border-[#E3DDD1] bg-white p-8 text-center text-sm text-[#6F7785]">
            {isImageItem
              ? 'اضغط على «إعادة القراءة الضوئية OCR» أعلاه أو أدخل أسطر MRZ / النص لاستخراج السجلات المقترحة.'
              : 'لم تُستخرج صفوف تلقائية من هذا الملف. يمكنك إضافة البيانات يدوياً من شاشة الجداول.'}
          </div>
        ) : (
          rows.map((row, idx) => {
            const st = COLOR_STYLES[row.color];
            return (
              <div key={row.id} className={`rounded-lg border p-4 space-y-3 ${st.border} ${st.bg}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3">
                    {canEdit && row.color !== 'error' && (
                      <input
                        type="checkbox"
                        checked={row.included}
                        onChange={(e) =>
                          setRows((prev) => prev.map((r, i) => (i === idx ? {...r, included: e.target.checked} : r)))
                        }
                        className="w-4 h-4"
                      />
                    )}
                    <span className={`text-xs font-bold ${st.text}`}>{st.label}</span>
                    <span className="text-xs text-[#525B6B]">{row.reason}</span>
                  </div>
                  <div className="text-[11px] font-mono text-[#525B6B] tabular-nums">
                    ثقة المطابقة: {row.confidence}%
                  </div>
                </div>

                {/* Editable Row Fields */}
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 bg-white/80 rounded border border-[#E3DDD1] p-3 text-xs">
                  <div>
                    <div className="text-[10px] text-[#6F7785]">الاسم العربي</div>
                    <input
                      value={row.data.full_name_ar}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, full_name_ar: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs bg-white"
                    />
                  </div>
                  <div>
                    <div className="text-[10px] text-[#6F7785]">الاسم الإنجليزي</div>
                    <input
                      dir="ltr"
                      value={row.data.full_name_en}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, full_name_en: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs bg-white text-left"
                    />
                  </div>
                  <div>
                    <div className="text-[10px] text-[#6F7785]">رقم الجواز</div>
                    <input
                      dir="ltr"
                      value={row.data.passport_number}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, passport_number: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs font-mono bg-white text-left"
                    />
                  </div>
                  <div>
                    <div className="text-[10px] text-[#6F7785]">الجنسية</div>
                    <input
                      value={row.data.nationality}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, nationality: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs bg-white"
                    />
                  </div>
                  <div>
                    <div className="text-[10px] text-[#6F7785]">الجهة</div>
                    <input
                      value={row.data.entity_name}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, entity_name: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs bg-white"
                    />
                  </div>
                  <div>
                    <div className="text-[10px] text-[#6F7785]">التاريخ / المرجع</div>
                    <input
                      value={row.data.event_date}
                      onChange={(e) =>
                        setRows((prev) => prev.map((r, i) => (i === idx ? {...r, data: {...r.data, event_date: e.target.value}} : r)))
                      }
                      className="w-full mt-0.5 rounded border border-[#E3DDD1] px-2 py-1 text-xs font-mono bg-white"
                    />
                  </div>
                </div>

                {/* Before/After Suggested Corrections */}
                {row.corrections.length > 0 && (
                  <div className="space-y-1.5">
                    {row.corrections.map((corr) => (
                      <div key={corr.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#FED7AA] bg-white px-3 py-2 text-xs">
                        <div>
                          <span className="font-medium text-[#9A3412]">تصحيح مقترح ({corr.reason}): </span>
                          <span className="line-through text-[#6F7785] mx-1">{corr.original}</span>
                          <span>←</span>
                          <strong className="text-[#166534] mx-1">{corr.suggested}</strong>
                        </div>
                        {canEdit && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCorrectionDecision(idx, corr, 'accepted')}
                              className="flex items-center gap-1 rounded bg-[#166534] px-2.5 py-1 text-[11px] font-medium text-white cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>قبول</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCorrectionDecision(idx, corr, 'rejected')}
                              className="flex items-center gap-1 rounded border border-[#C9C0AF] px-2.5 py-1 text-[11px] font-medium text-[#525B6B] cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                              <span>رفض</span>
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Link Decision Controls for Soft Matches */}
                {canEdit && row.action === 'link_candidate' && row.matched_person_id && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-medium text-[#9A3412]">قرار الربط مع «{row.matched_person_name}»:</span>
                    <button
                      type="button"
                      onClick={() =>
                        setRows((prev) =>
                          prev.map((r, i) => (i === idx ? {...r, action: 'add_event_to_existing', color: 'existing', included: true} : r))
                        )
                      }
                      className="rounded border border-[#16243E] bg-white px-2.5 py-1 font-medium hover:bg-[#EFEAE0] cursor-pointer"
                    >
                      ربط بالملف الموجود
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setRows((prev) =>
                          prev.map((r, i) => (i === idx ? {...r, action: 'create_person_and_event', matched_person_id: null, color: 'new', included: true} : r))
                        )
                      }
                      className="rounded border border-[#C9C0AF] bg-white px-2.5 py-1 hover:bg-[#EFEAE0] cursor-pointer"
                    >
                      إنشاء كشخص جديد منفصل
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}
