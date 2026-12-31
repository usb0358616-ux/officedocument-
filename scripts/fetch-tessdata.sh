#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_DIR="$ROOT_DIR/public/tessdata"
mkdir -p "$TARGET_DIR"

echo "تنزيل حزم Tesseract.js المحلية (ara + eng) إلى $TARGET_DIR ..."
curl -L --fail -o "$TARGET_DIR/ara.traineddata.gz" \
  "https://github.com/tesseract-ocr/tessdata_fast/raw/main/ara.traineddata.gz"
curl -L --fail -o "$TARGET_DIR/eng.traineddata.gz" \
  "https://github.com/tesseract-ocr/tessdata_fast/raw/main/eng.traineddata.gz"

if [ -d "$ROOT_DIR/dist" ]; then
  mkdir -p "$ROOT_DIR/dist/tessdata"
  cp -f "$TARGET_DIR/"*.traineddata.gz "$ROOT_DIR/dist/tessdata/"
fi

echo "تم تنزيل الحزم المحلية بنجاح."
