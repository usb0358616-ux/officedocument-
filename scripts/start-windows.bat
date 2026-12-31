@echo off
chcp 65001 > nul
title نظام السجل الموحد - الخادم المحلي المركزي
cd /d "%~dp0\.."

set PORT=3000
set NODE_ENV=production
set DATA_DIR=%~dp0\..\data
if "%DEVICE_NAME%"=="" set DEVICE_NAME=%COMPUTERNAME%

if not exist "dist\index.html" (
  echo [إعداد] لم يتم العثور على نسخة الإنتاج dist\ بعد. جارٍ البناء الآن...
  call npm run build
  if errorlevel 1 (
    echo [خطأ] فشل بناء الواجهة. تحقق من الأخطاء أعلاه.
    pause
    exit /b 1
  )
)

set PROTO=http
if "%TLS_CERT_PATH%"=="" if exist "data\certs\server-cert.pem" if exist "data\certs\server-key.pem" (
  set TLS_CERT_PATH=%~dp0\..\data\certs\server-cert.pem
  set TLS_KEY_PATH=%~dp0\..\data\certs\server-key.pem
)
if not "%TLS_CERT_PATH%"=="" if not "%TLS_KEY_PATH%"=="" set PROTO=https

echo ==========================================================
echo   نظام السجل الموحد (إدارة الأشخاص والأحداث والوثائق)
echo   الوضع: إنتاج (Production)  |  البروتوكول: %PROTO%
echo   المنفذ المحلي: %PORT%  |  مجلد البيانات: %DATA_DIR%
echo ==========================================================
echo لا تغلق هذه النافذة أثناء عمل أجهزة الأندرويد والويب على الشبكة المحلية.
echo.

start "" "%PROTO%://localhost:%PORT%"
call npm run start
pause
