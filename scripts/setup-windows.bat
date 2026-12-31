@echo off
chcp 65001 > nul
echo ==========================================================
echo   إعداد نظام السجل الموحد على ويندوز (لمرة واحدة)
echo ==========================================================
cd /d "%~dp0\.."

where node > nul 2>&1
if errorlevel 1 (
  echo [خطأ] لم يتم العثور على Node.js. يرجى تثبيت Node.js 22 LTS أولا.
  pause
  exit /b 1
)

echo [1/3] تثبيت الحزم والاعتماديات...
call npm install
if errorlevel 1 (
  echo [خطأ] تعذر تثبيت الحزم. تأكد من توفر الحزم محليا أو من الاتصال مرة واحدة للتثبيت.
  pause
  exit /b 1
)

echo [2/3] بناء واجهة النظام...
call npm run build
if errorlevel 1 (
  echo [خطأ] فشل بناء الواجهة.
  pause
  exit /b 1
)

echo [3/3] التحقق من Tesseract OCR...
where tesseract > nul 2>&1
if errorlevel 1 (
  echo [تنبيه] لم يتم العثور على Tesseract CLI في PATH.
  echo         سيعمل محرك المتصفح الاحتياطي تلقائيا، ويمكنك تثبيت Tesseract لاحقا حسب الدليل.
) else (
  tesseract --list-langs
)

echo.
echo [تم] النظام جاهز للتشغيل عبر ملف scripts\start-windows.bat
echo لفتح المنفذ 3000 للشبكة المحلية (شغّل كمسؤول مرة واحدة):
echo   netsh advfirewall firewall add rule name="Unified Registry 3000" dir=in action=allow protocol=TCP localport=3000
pause
