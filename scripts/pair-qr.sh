#!/usr/bin/env bash
set -euo pipefail

# Fetch the live pairing URI from a local DSH Web port and display a scannable QR code.
# Usage: ./scripts/pair-qr.sh [dsh-web-port] [output-png-path]

WEB_PORT="${1:-9293}"
OUT_PNG="${2:-}"

JSON="$(curl --fail --silent --show-error "http://127.0.0.1:${WEB_PORT}/api/companion/v1/pairing-code")"
PAIR_URI="$(node -e 'const d = JSON.parse(process.argv[1]); if (!d.pairUri) process.exit(1); console.log(d.pairUri)' "$JSON")"

echo "Pair URI: $PAIR_URI"

if [[ -n "$OUT_PNG" ]]; then
  npx --yes --registry=https://registry.npmmirror.com qrcode -w 420 -o "$OUT_PNG" "$PAIR_URI"
  echo "Saved QR PNG: $OUT_PNG"
else
  npx --yes --registry=https://registry.npmmirror.com qrcode -t utf8 "$PAIR_URI"
fi
