@echo off
chcp 65001 > nul
title تنزيل حزم لغات OCR للعمل بدون إنترنت
cd /d "%~dp0\.."

echo ==========================================================
echo   تنزيل حزم Tesseract.js المحلية (العربية + الإنجليزية)
echo   المجلد المستهدف: public\tessdata\
echo ==========================================================
echo يتطلب هذا السكربت اتصالا بالإنترنت لمرة واحدة فقط.
echo.

if not exist "public\tessdata" mkdir "public\tessdata"

echo [1/2] تنزيل ara.traineddata.gz (اللغة العربية)...
curl -L --fail -o "public\tessdata\ara.traineddata.gz" "https://github.com/tesseract-ocr/tessdata_fast/raw/main/ara.traineddata.gz"
if errorlevel 1 (
  echo [خطأ] تعذر تنزيل الحزمة العربية. تأكد من الاتصال بالإنترنت أو ضع ara.traineddata.gz يدويا في public\tessdata\
  pause
  exit /b 1
)

echo [2/2] تنزيل eng.traineddata.gz (اللغة الإنجليزية)...
curl -L --fail -o "public\tessdata\eng.traineddata.gz" "https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata.gz"
if errorlevel 1 (
  echo [خطأ] تعذر تنزيل الحزمة الإنجليزية. تأكد من الاتصال بالإنترنت أو ضع eng.traineddata.gz يدويا في public\tessdata\
  pause
  exit /b 1
)

if exist "dist" (
  echo.
  echo نسخ الحزم إلى مجلد dist\tessdata\ للاستخدام الفوري...
  if not exist "dist\tessdata" mkdir "dist\tessdata"
  copy /y "public\tessdata\*.traineddata.gz" "dist\tessdata\" > nul
)

echo.
echo [تم] أصبحت حزم العربية والإنجليزية متوفرة محليا بدون إنترنت.
echo أعد تشغيل scripts\start-windows.bat لتفعيلها تلقائيا.
pause
