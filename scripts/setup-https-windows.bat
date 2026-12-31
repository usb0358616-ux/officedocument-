@echo off
chcp 65001 > nul
title إعداد HTTPS محلي اختياري للشبكة الداخلية
cd /d "%~dp0\.."

echo ==========================================================
echo   إعداد شهادة HTTPS محلية اختيارية (نظام السجل الموحد)
echo   الفائدة: تفعيل الكاميرا الحية داخل المتصفح على هواتف أندرويد
echo ==========================================================
echo.

if not exist "data\certs" mkdir "data\certs"

set /p LAN_IP="أدخل عنوان IP الخاص بهذا الجهاز على الشبكة المحلية (مثال 192.168.1.10): "
if "%LAN_IP%"=="" set LAN_IP=127.0.0.1

where mkcert > nul 2>&1
if not errorlevel 1 (
  echo [1/2] تم العثور على mkcert. جارٍ إنشاء الشهادة المحلية...
  mkcert -install
  mkcert -cert-file "data\certs\server-cert.pem" -key-file "data\certs\server-key.pem" localhost 127.0.0.1 %LAN_IP%
  if errorlevel 1 (
    echo [خطأ] فشل إنشاء الشهادة باستخدام mkcert.
    pause
    exit /b 1
  )
  echo.
  echo [تم] تم حفظ الشهادة في:
  echo   data\certs\server-cert.pem
  echo   data\certs\server-key.pem
  echo سيعمل الخادم تلقائيا عبر HTTPS عند تشغيل scripts\start-windows.bat.
  echo لتثبيت شهادة الجذر على أندرويد، انسخ الملف الناتج من أمر (mkcert -CAROOT) وهو rootCA.pem إلى الهاتف وثبته كشهادة CA.
  pause
  exit /b 0
)

where openssl > nul 2>&1
if not errorlevel 1 (
  echo [1/2] تم العثور على openssl. جارٍ إنشاء شهادة ذاتية التوقيع...
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 ^
    -keyout "data\certs\server-key.pem" ^
    -out "data\certs\server-cert.pem" ^
    -subj "/CN=%LAN_IP%" ^
    -addext "subjectAltName=IP:%LAN_IP%,IP:127.0.0.1,DNS:localhost"
  if errorlevel 1 (
    echo [خطأ] فشل إنشاء الشهادة باستخدام openssl.
    pause
    exit /b 1
  )
  echo.
  echo [تم] تم حفظ الشهادة في data\certs\.
  echo سيعمل الخادم تلقائيا عبر HTTPS عند تشغيل scripts\start-windows.bat.
  echo ملاحظة: قد يعرض المتصفح تحذيرا مرة واحدة لشهادة ذاتية التوقيع، اختر متابعة للوصول الآمن المحلي.
  pause
  exit /b 0
)

echo [تنبيه] لم يتم العثور على mkcert أو openssl على هذا الجهاز.
echo يمكنك تثبيت mkcert ثم إعادة تشغيل هذا الملف، أو وضع ملفَي الشهادة يدويا في:
echo   data\certs\server-cert.pem
echo   data\certs\server-key.pem
echo أو ضبط المتغيرين TLS_CERT_PATH و TLS_KEY_PATH في ملف .env.
pause
