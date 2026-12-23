#!/usr/bin/env bash
set -euo pipefail

# Helper to generate a standalone config bundle (pepper + EC TLS cert + patch YAML)
# for a single DSH profile WITHOUT modifying any existing AI-HUB profile.
#
# Usage:
#   ./scripts/setup-host-bridge.sh [instance-id] [listen-ip] [listen-port] [extra-san-ips]
# Example:
#   ./scripts/setup-host-bridge.sh dsh-030-test 10.91.91.91 39841 192.168.110.75

INSTANCE_ID="${1:-dsh-native-test}"
LISTEN_IP="${2:-10.91.91.91}"
LISTEN_PORT="${3:-39841}"
EXTRA_SAN_IPS="${4:-}"

if [[ ! "$INSTANCE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]]; then
  echo "Invalid instanceId: $INSTANCE_ID" >&2
  exit 1
fi
if [[ ! "$LISTEN_PORT" =~ ^[0-9]+$ ]] || (( LISTEN_PORT < 1 || LISTEN_PORT > 65535 )); then
  echo "Invalid listenPort: $LISTEN_PORT" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="${HOME}/.config/dsh-native-bridge/${INSTANCE_ID}"
mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"

ENV_FILE="${OUT_DIR}/bridge.env"
KEY_FILE="${OUT_DIR}/bridge.key"
CERT_FILE="${OUT_DIR}/bridge.crt"
PATCH_FILE="${OUT_DIR}/cordis.patch.yml"

if [[ ! -f "$ENV_FILE" ]]; then
  PEPPER="$(openssl rand -hex 32)"
  umask 077
  printf 'DSH_NATIVE_BRIDGE_PAIRING_PEPPER=%s\n' "$PEPPER" > "$ENV_FILE"
  echo "Created new pairing pepper: $ENV_FILE"
else
  echo "Reusing existing pairing pepper: $ENV_FILE"
fi

if [[ ! -f "$KEY_FILE" || ! -f "$CERT_FILE" ]]; then
  umask 077
  SAN_EXT="IP:${LISTEN_IP}"
  if [[ -n "$EXTRA_SAN_IPS" ]]; then
    IFS=',' read -ra EXTRA_LIST <<< "$EXTRA_SAN_IPS"
    for ip in "${EXTRA_LIST[@]}"; do
      [[ -n "$ip" ]] && SAN_EXT="${SAN_EXT},IP:${ip}"
    done
  fi
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -days 365 -nodes \
    -keyout "$KEY_FILE" -out "$CERT_FILE" \
    -subj "/CN=${INSTANCE_ID}" \
    -addext "subjectAltName=${SAN_EXT}" >/dev/null 2>&1
  echo "Created TLS cert/key for SAN ${SAN_EXT}: $CERT_FILE"
else
  echo "Reusing existing TLS cert/key: $CERT_FILE"
fi

PIN="$(openssl x509 -in "$CERT_FILE" -noout -fingerprint -sha256 | sed 's/.*=//;s/://g' | tr 'A-F' 'a-f')"

cat > "$PATCH_FILE" <<EOF
- insert:
    - id: dsh-native-bridge
      name: ${REPO_ROOT}/host-plugin/index.js
      config:
        instanceId: ${INSTANCE_ID}
        listenHost: ${LISTEN_IP}
        listenPort: ${LISTEN_PORT}
        tlsCertFile: ${CERT_FILE}
        tlsKeyFile: ${KEY_FILE}
EOF

cat <<EOF

=== dsh-native-bridge bundle ready (no existing DSH profile was modified) ===
Instance ID : ${INSTANCE_ID}
Bridge URL  : https://${LISTEN_IP}:${LISTEN_PORT}
TLS Pin     : ${PIN}
Env File    : ${ENV_FILE}
Patch File  : ${PATCH_FILE}

Next steps:
1. Source the env file in your target DSH profile's startup script/service:
     set -a && source "${ENV_FILE}" && set +a
2. Include "${PATCH_FILE}" in that profile's bundle patch stack and restart DSH.
3. Read the one-use 8-digit pairing code on localhost:
     curl --fail --silent --show-error 'http://127.0.0.1:<DSH_WEB_PORT>/api/companion/v1/pairing-code'
4. Enter Bridge URL, 8-digit pairing code, and TLS Pin in the Android app.
EOF
