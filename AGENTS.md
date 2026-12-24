# dsh-native-client Project Rules

## Git & Delivery Workflow (Shift Left)
- Always develop, verify, and commit directly on `main`. Do not leave verified work stranded in sibling worktrees or build APKs from unmerged branches.
- Run `npm run typecheck && npm test` in `app/` (and relevant `host-plugin/` tests when modifying `host-plugin/`) before every commit.
- Never commit `reverse-apk/`, secrets, tokens, `.env`, `.key`, `.pem`, `.crt`, or `scripts/__pycache__/`.
- **APK delivery**: Do **not** send APKs via QQ unless the user explicitly asks again. Build and install directly to the physical `arm64-v8a` phone via WiFi `adb`:
  ```bash
  export JAVA_HOME="$HOME/.local/share/jdk17"
  export ANDROID_HOME="$HOME/Android/Sdk"
  export ANDROID_SDK_ROOT="$HOME/Android/Sdk"
  export PATH="$ANDROID_HOME/platform-tools:$PATH"
  cd app/android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
  TARGET="$(adb devices -l | awk '/model:2407FRK8EC|device:rothko/{print $1; exit}')"
  adb -s "$TARGET" install -r app/build/outputs/apk/release/app-release.apk
  adb -s "$TARGET" shell monkey -p com.frog755.dshnative -c android.intent.category.LAUNCHER 1
  ```
- Always pass `-s "$TARGET"` when installing via `adb` (an `x86_64` emulator may also be attached, and `arm64-v8a` APKs crash on `x86_64`).

## Host Compatibility & Protocol
- Maintain compatibility with both DSH `0.2.2-rc.3` (`dsh-19292`) and `0.3.0-rc.4` (`dsh-9292`). For model discovery (`models`), keep fallback order: `sessionController.modelCatalog()` → `models/catalog` → `session/modelCatalog` → `llm.listModels()` + `llm.resolveModelInfo()`.
- Restart both `dsh-web-9292.service` and `dsh-web-19292.service` after editing `host-plugin/index.js`.
- Use the 443 WSS binary-multiplexed reverse relay (`scripts/wss-relay-server.py` + `scripts/wss-relay-client.mjs`) rather than port-22 `ssh -R`. Never modify AI Hub's `/opt/dsh-relay` or `relay-direct.frog755.cc.cd`, and never expose tunnel secrets or tokens.
- Keep user-facing channel labels vendor-neutral (`局域网` / `虚拟组网` / `服务器中转` / `公网隧道`); avoid cloud vendor names like `GCE` in UI copy.
- Measure honest steady-state RTT: in `client.ping()`, warm the keep-alive TLS socket before reporting WAN latency rather than presenting a cold handshake as channel latency. Never fabricate latency.

## App UX & State Invariants
- **Single semantic status source**: Always use `resolveSessionStatus()` (`app/src/core/sync.ts`) and `<StatusDot />` (`app/src/components/StatusIndicator.tsx`) across header, drawer, recent chats, and session cards. Priority: `needs-input` (`theme.warning` yellow) > `error` (`theme.danger` red) > `running` (`theme.accent` blue pulsing) > `completed` (`theme.success` green) > `idle` (none). Never show a green dot for `running`.
- **Orthogonal connection state**: Never conflate link health (`connState`) with task status. Suppress `连接中` / `重连中` chips while SSE, HTTP fallback sync, or active streaming is delivering data.
- **Immediate feedback**: Handle `isDraft` model selection locally (apply via `sendMessage({ modelSelection })` on first send) and keep `toastBar` above overlay `zIndex`/`elevation`. In `deriveTurnActivity()`, always check `streamingToolName` before `streamingText` so mid-turn tool calls keep the activity pill and timer visible. Show `ChatSkeleton` when loading uncached past sessions.
- **Scroll anchoring & drawer gesture**: On Android `inverted` `FlatList`, keep `removeClippedSubviews={false}` and `maintainVisibleContentPosition={{ minIndexForVisible: 0 }}`, with a threshold-guarded scroll-to-bottom button (`contentOffset.y > 220`). Drive the drawer with a single Reanimated `SharedValue` + single `Gesture.Pan()` so users can scrub continuously back and forth; never hijack `hardwareBackPress` (Android right-edge swipe-left) to open the drawer.
