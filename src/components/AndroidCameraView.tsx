import React, {useEffect, useRef, useState} from 'react';
import {Camera, Upload, StopCircle, CheckCircle2, AlertTriangle} from 'lucide-react';
import {uploadRawFiles} from '../lib/api.ts';
import type {TransferProgressEvent} from '../lib/transferManager.ts';
import {ProgressBar} from './ProgressBar.tsx';
import type {AuthUser} from '../types.ts';

interface AndroidCameraViewProps {
  user: AuthUser;
  onCapturedForReview: (rawItemId: string) => void;
}

export function AndroidCameraView({user, onCapturedForReview}: AndroidCameraViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [frameMode, setFrameMode] = useState<'passport' | 'document'>('passport');
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<TransferProgressEvent | null>(null);
  const [uploadFileName, setUploadFileName] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const startLiveCamera = async () => {
    setError('');
    setStatusMsg('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('الكاميرا المباشرة غير متاحة عبر اتصال غير مشفّر (HTTP). استخدم زر «التقاط بكاميرا الهاتف» أدناه للعمل فوراً.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}},
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);
    } catch {
      setError('تعذر فتح الكاميرا المباشرة. امنح إذن الكاميرا أو استخدم زر «التقاط بكاميرا الهاتف» أدناه.');
    }
  };

  const sendFileToVault = async (file: File) => {
    setUploading(true);
    setError('');
    setUploadFileName(file.name);
    setUploadProgress({
      id: 'cam_init',
      progress: file.size > 0 ? 0 : null,
      loaded: 0,
      total: file.size,
      status: 'active',
      detail: 'جارٍ رفع الصورة إلى مخزن الخام...',
    });
    setStatusMsg('جارٍ رفع الصورة وحفظها في مخزن البيانات الخام...');
    try {
      const res = await uploadRawFiles(
        [file],
        {
          sender_name: user.full_name,
          sender_entity_name: 'التصوير الميداني',
          auto_process: true,
        },
        (ev) => setUploadProgress(ev)
      );
      stopCamera();
      if (res.queued_offline) {
        setUploadProgress(null);
        setStatusMsg('تم حفظ الصورة في طابور الانتظار المحلي وسيتم إرسالها تلقائياً عند عودة الشبكة المحلية.');
      } else if (res.uploaded && res.uploaded[0]?.id) {
        const id = String(res.uploaded[0].id);
        setStatusMsg('تم الحفظ في مخزن الخام بنجاح. جارٍ فتح شاشة المراجعة وOCR...');
        setTimeout(() => onCapturedForReview(id), 400);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل رفع الصورة');
    } finally {
      setUploading(false);
    }
  };

  const captureFromVideo = () => {
    const v = videoRef.current;
    const c = canvasRef.current;
    if (!v || !c) return;
    c.width = v.videoWidth || 1280;
    c.height = v.videoHeight || 720;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(v, 0, 0, c.width, c.height);
    c.toBlob(
      (blob) => {
        if (!blob) return;
        const name = `${frameMode}_${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
        const file = new File([blob], name, {type: 'image/jpeg'});
        void sendFileToVault(file);
      },
      'image/jpeg',
      0.92
    );
  };

  const handleNativeCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void sendFileToVault(file);
    e.target.value = '';
  };

  const canCapture = user.role === 'admin' || user.role === 'data_entry';

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="rounded-lg border border-[#E3DDD1] bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#16243E]">التصوير الميداني للجوازات والمستندات</h2>
            <p className="text-xs text-[#525B6B] mt-0.5">
              تُرسل الصورة مباشرة إلى مخزن البيانات الخام وتُفتح تلقائياً في شاشة المراجعة وOCR/MRZ.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#EFEAE0] rounded-md">
            <button
              type="button"
              onClick={() => setFrameMode('passport')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                frameMode === 'passport' ? 'bg-white text-[#16243E]' : 'text-[#525B6B]'
              }`}
            >
              إطار جواز سفر
            </button>
            <button
              type="button"
              onClick={() => setFrameMode('document')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer ${
                frameMode === 'document' ? 'bg-white text-[#16243E]' : 'text-[#525B6B]'
              }`}
            >
              إطار مستند A4
            </button>
          </div>
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-md border border-[#FED7AA] bg-[#FFF7ED] px-3 py-2.5 text-xs text-[#9A3412]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {statusMsg && (
          <div className="flex items-center gap-2 rounded-md border border-[#BBF7D0] bg-[#ECFDF3] px-3 py-2.5 text-xs text-[#166534]">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {uploadProgress && (uploading || uploadProgress.status === 'done' || uploadProgress.status === 'error') && (
          <div className="rounded-md border border-[#E3DDD1] bg-[#F7F4EE]/70 px-4 py-3">
            <ProgressBar
              percent={uploadProgress.progress}
              label={`رفع الصورة: ${uploadFileName}`}
              detail={uploadProgress.detail}
              loaded={uploadProgress.loaded}
              total={uploadProgress.total}
              tone={
                uploadProgress.status === 'done'
                  ? 'green'
                  : uploadProgress.status === 'error'
                  ? 'red'
                  : uploadProgress.status === 'processing'
                  ? 'orange'
                  : 'navy'
              }
            />
          </div>
        )}

        {/* Viewfinder with Alignment Guide Frame */}
        <div className="relative rounded-lg bg-[#16243E] aspect-[4/3] overflow-hidden flex items-center justify-center">
          <video
            ref={videoRef}
            playsInline
            muted
            className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
          />
          {!cameraActive && (
            <div className="text-center text-[#F7F4EE]/80 px-6 space-y-2">
              <Camera className="w-10 h-10 mx-auto opacity-75" />
              <div className="text-sm font-medium">اضبط {frameMode === 'passport' ? 'صفحة الجواز بما فيها سطر MRZ' : 'المستند الكامل'} داخل الإطار الإرشادي</div>
            </div>
          )}

          {/* Guiding Overlay Frame */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div
              className={`border-2 border-dashed border-[#F7F4EE] rounded-md relative ${
                frameMode === 'passport' ? 'w-[86%] h-[62%]' : 'w-[68%] h-[88%]'
              }`}
            >
              {frameMode === 'passport' && (
                <div className="absolute bottom-2 inset-x-3 h-[18%] border border-[#FDE68A]/90 rounded-sm bg-[#FDE68A]/10 flex items-center justify-center">
                  <span className="text-[10px] font-mono text-[#FDE68A]">MRZ ZONE</span>
                </div>
              )}
            </div>
          </div>
        </div>

        <canvas ref={canvasRef} className="hidden" />

        {canCapture && (
          <div className="flex flex-wrap items-center gap-3">
            {!cameraActive ? (
              <button
                type="button"
                onClick={() => void startLiveCamera()}
                className="flex-1 flex items-center justify-center gap-2 rounded-md bg-[#16243E] py-3 text-sm font-medium text-white hover:bg-[#0F1A2E] cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>فتح الكاميرا المباشرة</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={uploading}
                  onClick={captureFromVideo}
                  className="flex-1 flex items-center justify-center gap-2 rounded-md bg-[#166534] py-3 text-sm font-semibold text-white hover:bg-[#14532D] cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>{uploading ? 'جارٍ الإرسال...' : 'التقاط وإرسال لمخزن الخام'}</span>
                </button>
                <button
                  type="button"
                  onClick={stopCamera}
                  className="flex items-center justify-center gap-1.5 rounded-md border border-[#C9C0AF] px-4 py-3 text-sm font-medium text-[#16243E] cursor-pointer"
                >
                  <StopCircle className="w-4 h-4" />
                  <span>إيقاف</span>
                </button>
              </>
            )}

            <label className="flex items-center justify-center gap-2 rounded-md border border-[#16243E] bg-white px-4 py-3 text-sm font-medium text-[#16243E] hover:bg-[#EFEAE0] cursor-pointer">
              <Upload className="w-4 h-4" />
              <span>التقاط بكاميرا الهاتف / اختيار صورة</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={uploading}
                onChange={handleNativeCapture}
                className="hidden"
              />
            </label>
          </div>
        )}
      </div>
    </div>
  );
}
