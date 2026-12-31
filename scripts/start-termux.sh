#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

export PORT="${PORT:-3000}"
export NODE_ENV="production"
export DATA_DIR="${DATA_DIR:-$ROOT_DIR/data}"
export DEVICE_NAME="${DEVICE_NAME:-ANDROID-TERMUX}"

if ! command -v node >/dev/null 2>&1; then
  echo "[خطأ] Node.js غير مثبت. نفّذ داخل Termux:"
  echo "  pkg update && pkg install nodejs-lts"
  exit 1
fi

echo "=========================================================="
echo "  نظام السجل الموحد - تشغيل محلي داخل Termux"
echo "  المنفذ: $PORT  |  مجلد البيانات: $DATA_DIR"
echo "=========================================================="

if command -v tesseract >/dev/null 2>&1; then
  echo "[OCR] تم العثور على Tesseract:"
  tesseract --list-langs || true
  if ! tesseract --list-langs 2>/dev/null | grep -qx "ara"; then
    echo "[تنبيه] الحزمة العربية (ara) غير موجودة في Termux tessdata."
    echo "لتثبيتها مرة واحدة:"
    echo "  curl -L -o \"\$PREFIX/share/tessdata/ara.traineddata\" https://github.com/tesseract-ocr/tessdata_fast/raw/main/ara.traineddata"
  fi
else
  echo "[تنبيه] Tesseract غير موجود في PATH. يمكنك تثبيته عبر: pkg install tesseract"
fi

if [ ! -f "$ROOT_DIR/dist/index.html" ]; then
  echo "[إعداد] جارٍ بناء واجهة النظام (dist/)..."
  npm run build
fi

if [ -z "${TLS_CERT_PATH:-}" ] && [ -f "$ROOT_DIR/data/certs/server-cert.pem" ] && [ -f "$ROOT_DIR/data/certs/server-key.pem" ]; then
  export TLS_CERT_PATH="$ROOT_DIR/data/certs/server-cert.pem"
  export TLS_KEY_PATH="$ROOT_DIR/data/certs/server-key.pem"
fi

echo ""
echo "افتح المتصفح على الهاتف وانتقل إلى:"
echo "  http://127.0.0.1:$PORT"
echo "لإيقاف الخادم اضغط Ctrl+C"
echo ""

npm run start
