# Current Project State

- **Active Goal**: 自研 Android 优先 DSH 原生客户端 + Host bridge，支持双实例、EasyTier、斜杠命令、终端和通知。
- **Current Phase**: 首版 Android Release APK（`24 MB`, `arm64-v8a`）已本地编译并通过无线 ADB 安装到用户手机（`com.frog755.dshnative`）；独立测试 DSH `0.3.0-rc.4` 实例已挂载 `dsh-native-bridge` 运行在 `127.0.0.1:9293` / `https://192.168.110.75:39841`，等待用户真机打开测试并反馈自定义修改建议。
- **Recent Completed**:
  - [2026-12-23] 免 sudo 本地安装 Temurin JDK 17（`~/.local/share/jdk17`）与 Android SDK 35 / Build Tools 35.0.0 / CMake 3.22.1 / NDK 26.1.10909125（`~/Android/Sdk`）。
  - [2026-12-23] 修正 `scripts/setup-host-bridge.sh` 入口为 `host-plugin/index.js` 并支持多 IP SAN；为 `dsh-9292` 生成独立 pepper + 自签 EC 证书（SAN `192.168.110.75, 10.91.91.91`）。
  - [2026-12-23] 启动独立测试 DSH `0.3.0-rc.4` 实例（`scripts/run-test-dsh.sh`，Web `127.0.0.1:9293` / 手机桥接 `https://192.168.110.75:39841`），未改动正在运行的 `9292`/`19292`/`9191`；真机 TLS 与配对码接口验证通过。
  - [2026-12-23] `expo prebuild --platform android` 生成原生工程，嵌入公钥证书 `dsh_bridge_ca.crt` + `network_security_config.xml`，切换腾讯 Gradle / 阿里云 Maven 镜像并对齐 Kotlin `1.9.24` 后，`assembleRelease`（`arm64-v8a`）542/542 任务成功产出 `app-release.apk`（24 MB）。
  - [2026-12-23] 通过无线 ADB（`192.168.110.9:44321`，`2407FRK8EC`，Android 17）完成 `adb install -r` 安装。
- **Next Priorities**:
  - [ ] 用户真机测试配对、流式对话、斜杠命令、重连补齐、审批/提问、PTY 终端与通知表现，并收集自定义修改建议。
  - [ ] 根据实测结果决定是否将 `dsh-native-bridge` 正式挂入 `dsh-9292` 与 `0.2.2` 主实例，以及是否在原生层补充 OkHttp `CertificatePinner`。
- **Blockers / Known Risks**:
  - 当前测试实例使用的是独立 `~/.dsh-native-test` home（避免打断正在运行的 `dsh-9292`），若需要查看原有历史会话，后续需把相同 patch/env 挂入 `dsh-9292` 并重启。
  - `app/android/` 目录已在 `.gitignore` 中忽略（本地改动包含 `network_security_config.xml`、`dsh_bridge_ca.crt`、`gradle-wrapper.properties` 与 Kotlin `1.9.24`），后续若重新运行 `expo prebuild --clean` 需保留相应 config plugin。
