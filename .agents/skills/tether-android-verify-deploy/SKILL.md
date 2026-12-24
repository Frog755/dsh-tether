---
name: tether-android-verify-deploy
description: >-
  Build, verify, and install the Tether (dsh-native-client) Android release APK
  using JDK 17, reload the DSH Tether host bridges (9292 and 19292) when
  host-plugin changes, run headless KVM emulator E2E/visual QA, verify the
  Tether launcher label and network routes (LAN, EasyTier, 443 WSS relay,
  Cloudflare tunnel), and install onto connected Android devices. Use whenever
  the user asks to build, package, test, verify, pair, or install Tether.
---

# Tether Android Build, QA & Deploy Runbook

## Environment
```bash
export JAVA_HOME="$HOME/.local/share/jdk17"
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"
```
> System default Java is JDK 11, which fails AGP 8.6. Always export `JAVA_HOME="$HOME/.local/share/jdk17"`.

## 1. Host Plugin Reload (Only if `host-plugin/` changed)
1. Run unit tests: `npm --prefix host-plugin test` (and host/contract tests as needed).
2. Restart **both** DSH Tether services and verify they are active:
   ```bash
   systemctl --user restart dsh-web-9292.service dsh-web-19292.service
   systemctl --user is-active dsh-web-9292.service dsh-web-19292.service
   ss -tlnp | grep 39841
   ```

## 2. Pre-Build Checks & App Name Sync
1. Ensure verified changes are merged to `main` before building.
2. Run typecheck and unit tests:
   ```bash
   npm --prefix app run typecheck && npm --prefix app test
   ```
   (In a worktree without `node_modules`, symlink temporarily and clean up with an absolute path in `trap` before `cd`.)
3. Confirm `app/app.json` `"name"` and `app/android/app/src/main/res/values/strings.xml` `app_name` are both **`Tether`**.

## 3. Build Release APK
Choose the ABI flag based on target devices:
- **Both physical phone (`arm64-v8a`) and emulator (`x86_64`)**: build universal APK (omit `-PreactNativeArchitectures`):
  ```bash
  cd /home/frog/ai_workspace/deepseek_workspace/dsh-native-client/app/android
  ./gradlew assembleRelease --no-daemon
  ```
- **Physical phone only (`arm64-v8a`, smaller APK)**: add `-PreactNativeArchitectures=arm64-v8a`.
- **Emulator only (`x86_64`)**: add `-PreactNativeArchitectures=x86_64`.

Verify the output APK label & package:
```bash
APK=app/build/outputs/apk/release/app-release.apk
"$ANDROID_HOME/build-tools/35.0.0/aapt" dump badging "$APK" | grep -E "package:|application-label:"
# Expect: package: name='com.frog755.dshnative' ... and application-label:'Tether'
```

## 4. Emulator E2E, Auto-Pair & Visual QA
1. Ensure `emulator-5554` is online; otherwise boot headless KVM AVD `dsh_dev_api35`:
   ```bash
   adb devices | grep -q emulator-5554 || \
     "$ANDROID_HOME/emulator/emulator" -avd dsh_dev_api35 \
       -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save
   ```
2. Install onto emulator (`-s emulator-5554`, never install an `arm64-v8a`-only APK here), clear logcat, and launch:
   ```bash
   adb -s emulator-5554 install -r "$APK"
   adb -s emulator-5554 logcat -c
   adb -s emulator-5554 shell monkey -p com.frog755.dshnative -c android.intent.category.LAUNCHER 1
   ```
3. Optional auto-pair with `dsh-9292` (single-quote URI inside `adb shell` so `&` is not split):
   ```bash
   PAIR_URI=$(curl --fail --silent "http://127.0.0.1:9292/api/companion/v1/pairing-code" \
     | node -e 'const d = JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(d.pairUri)')
   adb -s emulator-5554 shell "am start -a android.intent.action.VIEW -d '${PAIR_URI}' com.frog755.dshnative"
   ```
4. Inspect runtime health & UI (**filter/summarize first — never dump raw logcat/XML/gfxinfo into context**):
   - Logs (errors & key warnings only, capped):
     ```bash
     adb -s emulator-5554 logcat -d -s ReactNativeJS:W AndroidRuntime:E \
       | grep -E "Error|Exception|Warn|VirtualizedList|SecureStore" | tail -n 40
     ```
   - UI tree (dump to `/data/local/tmp/`, extract compact visible text/desc/clickable nodes via Python instead of reading raw XML):
     ```bash
     adb -s emulator-5554 shell uiautomator dump /data/local/tmp/emu_ui.xml >/dev/null
     adb -s emulator-5554 shell cat /data/local/tmp/emu_ui.xml | python3 -c '
     import sys, xml.etree.ElementTree as ET
     root = ET.fromstring(sys.stdin.read())
     for n in root.iter("node"):
       t, d, c, b = n.attrib.get("text",""), n.attrib.get("content-desc",""), n.attrib.get("clickable",""), n.attrib.get("bounds","")
       if t or d or c == "true":
         print(f"{b} click={c} text={t!r} desc={d!r}")
     ' | head -n 80
     ```
   - Frame timing (summary metrics only):
     ```bash
     adb -s emulator-5554 shell dumpsys gfxinfo com.frog755.dshnative \
       | grep -E "Total frames|Janky frames|percentile|90th|95th|99th"
     ```
   - Screenshots: capture via `adb -s emulator-5554 exec-out screencap -p > <scratch>/shot.png` and delegate multi-screenshot inspection to a read-only `research` subagent (text-only report).

## 5. Auto-Install to Physical Phone via Wireless ADB (Default After Build, No QQ)
After fixing issues and building a new APK, **automatically** check for the user's wireless-ADB phone and install without waiting for a follow-up prompt (do **not** send APKs via QQ unless explicitly requested):
```bash
TARGET="$(adb devices -l | awk '/model:2407FRK8EC|device:rothko/{print $1; exit}')"
if [ -z "$TARGET" ]; then
  ADDR="$(adb mdns services 2>/dev/null | awk '/_adb-tls-connect\._tcp/{print $NF; exit}')"
  [ -n "$ADDR" ] && adb connect "$ADDR" >/dev/null 2>&1 || true
  TARGET="$(adb devices -l | awk '/model:2407FRK8EC|device:rothko/{print $1; exit}')"
fi
if [ -n "$TARGET" ]; then
  adb -s "$TARGET" install -r "$APK"
  adb -s "$TARGET" shell monkey -p com.frog755.dshnative -c android.intent.category.LAUNCHER 1
fi
```
Use `install -r` to preserve paired hosts and local state.

## 6. Network Routes Verification
- Primary reverse relay: 443 WSS binary-multiplexed relay (`scripts/wss-relay-server.py` + `scripts/wss-relay-client.mjs`). Never modify AI Hub's `/opt/dsh-relay` or `relay-direct.frog755.cc.cd`.
- Optional isolated Cloudflare Quick Tunnel fallback:
  `scripts/run-cf-tunnel.sh dsh-9292 https://192.168.110.75:39841`
- Check routes return HTTP `401` (auth active, listener healthy):
  - LAN: `https://192.168.110.75:39841/api/companion/v1/sessions`
  - EasyTier: `https://10.91.91.91:39841/api/companion/v1/sessions`
  - Cloudflare (when running): `"$(cat ~/.config/dsh-native-bridge/dsh-9292/tunnel.url)/api/companion/v1/sessions"`
