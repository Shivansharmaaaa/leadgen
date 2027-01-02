#!/usr/bin/env bash
# Smart Turn v3.2 (8 MB, BSD 2-clause): hears whether the caller has finished.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=models/smart-turn/smart-turn-v3.2-cpu.onnx
SHA=2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f
mkdir -p "$(dirname "$OUT")"
ok() { echo "$SHA  $1" | shasum -a 256 -c - >/dev/null 2>&1; }
if ! ok "$OUT"; then
  curl -L --fail --silent --show-error -o "$OUT.part" \
    "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx"
  ok "$OUT.part" || { echo "the download does not match its checksum"; rm -f "$OUT.part"; exit 1; }
  mv "$OUT.part" "$OUT"
fi
echo "Smart Turn is ready. Restart the speech service: npm run stt"
