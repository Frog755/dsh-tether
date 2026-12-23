#!/usr/bin/env bash
set -euo pipefail

# Standalone isolated DSH 0.3.0-rc.4 instance for phone testing of dsh-native-bridge.
# Does NOT touch ~/.dsh, ~/.dsh-9292, 9191, 9292, or 19292.

NODE_BIN="/home/frog/.nvm/versions/node/v24.22.3/bin/node"
DSH_BIN="/home/frog/ai_workspace/deepseek_workspace/dsh-030-rc4-9292/stage/node_modules/@deepseek-ai/dsh/lib/bin.js"
STAGE_NODE_MODULES="/home/frog/ai_workspace/deepseek_workspace/dsh-030-rc4-9292/stage/node_modules"
ENV_FILE="$HOME/.config/dsh-native-bridge/dsh-9292/bridge.env"
PATCH_FILE="$HOME/.config/dsh-native-bridge/dsh-9292/cordis.patch.yml"

export DSH_HOME="$HOME/.dsh-native-test"
export NODE_PATH="$STAGE_NODE_MODULES${NODE_PATH:+:$NODE_PATH}"
mkdir -p "$DSH_HOME"
set -a && source "$ENV_FILE" && set +a
unset DSH_WEB_URL DSH_SESSION_ID DSH_SHELL DSH_PROFILE DSH_PROFILE_DIR

cd "$DSH_HOME"
exec "$NODE_BIN" "$DSH_BIN" --profile native-test \
  --patch "$PATCH_FILE" \
  --host 127.0.0.1 --port 9293 --no-open "$@"
