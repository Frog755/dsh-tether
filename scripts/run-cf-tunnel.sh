#!/usr/bin/env bash
set -euo pipefail

# Start a Cloudflare Quick Tunnel exposing the local dsh-native-bridge HTTPS listener
# and persist the live https://<random>.trycloudflare.com URL to tunnel.url so the
# Host plugin automatically publishes it in /pairing-code and /instance.
#
# Usage: ./scripts/run-cf-tunnel.sh [instance-id] [origin-url]

INSTANCE_ID="${1:-dsh-9292}"
ORIGIN_URL="${2:-https://192.168.110.75:39841}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-$HOME/.local/bin/cloudflared}"
OUT_DIR="$HOME/.config/dsh-native-bridge/${INSTANCE_ID}"
URL_FILE="${OUT_DIR}/tunnel.url"

mkdir -p "$OUT_DIR"
rm -f "$URL_FILE"

if [[ ! -x "$CLOUDFLARED_BIN" ]]; then
  echo "cloudflared not found at $CLOUDFLARED_BIN" >&2
  exit 1
fi

echo "[cf-tunnel] Starting Cloudflare Quick Tunnel -> ${ORIGIN_URL}"
"$CLOUDFLARED_BIN" tunnel --config /dev/null --metrics 127.0.0.1:0 --protocol http2 --no-autoupdate --url "$ORIGIN_URL" --no-tls-verify 2>&1 | while IFS= read -r line; do
  echo "$line"
  if [[ "$line" =~ (https://[a-z0-9-]+\.trycloudflare\.com) ]]; then
    URL="${BASH_REMATCH[1]}"
    printf '%s\n' "$URL" > "${URL_FILE}.tmp"
    mv "${URL_FILE}.tmp" "$URL_FILE"
    echo "[cf-tunnel] Published live tunnel URL -> ${URL} (${URL_FILE})"
  fi
done
