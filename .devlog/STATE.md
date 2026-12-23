# Current Project State

- **Active Goal**: 自研 Android 优先 DSH 原生客户端 + Host bridge，支持双实例、EasyTier、斜杠命令、终端和通知。
- **Current Phase**: 原生客户端交互打磨完成，Release APK 已用 Temurin 17 重建并通过无线 ADB 覆盖安装，等待用户真机复测模型选择页和推理等级动画。
- **Recent Completed**:
  - [2026-12-23] 免 sudo 本地安装 Temurin JDK 17（`~/.local/share/jdk17`）与 Android SDK 35 / Build Tools 35.0.0 / CMake 3.22.1 / NDK 26.1.10909125（`~/Android/Sdk`）。
  - [2026-12-23] 修正 `scripts/setup-host-bridge.sh` 入口为 `host-plugin/index.js` 并支持多 IP SAN；为 `dsh-9292` 生成独立 pepper + 自签 EC 证书（SAN `192.168.110.75, 10.91.91.91`）。
  - [2026-12-23] 启动独立测试 DSH `0.3.0-rc.4` 实例（`scripts/run-test-dsh.sh`，Web `127.0.0.1:9293` / 手机桥接 `https://192.168.110.75:39841`），未改动正在运行的 `9292`/`19292`/`9191`；真机 TLS 与配对码接口验证通过。
  - [2026-12-23] `expo prebuild --platform android` 生成原生工程，嵌入公钥证书 `dsh_bridge_ca.crt` + `network_security_config.xml`，切换腾讯 Gradle / 阿里云 Maven 镜像并对齐 Kotlin `1.9.24` 后，`assembleRelease`（`arm64-v8a`）542/542 任务成功产出 `app-release.apk`（24 MB）。
  - [2026-12-23] 通过无线 ADB（`192.168.110.9:44321`，`2407FRK8EC`，Android 17）完成 `adb install -r` 安装。
  - [2026-12-23] 优化推理等级滑杆的点击档位、吸附拖动、星点流动、扫光与能量光晕，并为模型选择页加入厂商图标与未知厂商首字母回退。
- **Next Priorities**:
  - [ ] 用户真机测试配对、流式对话、斜杠命令、重连补齐、审批/提问、PTY 终端与通知表现，并收集自定义修改建议。
  - [ ] 根据实测结果决定是否将 `dsh-native-bridge` 正式挂入 `dsh-9292` 与 `0.2.2` 主实例，以及是否在原生层补充 OkHttp `CertificatePinner`。
- **Blockers / Known Risks**:
  - 当前测试实例使用的是独立 `~/.dsh-native-test` home（避免打断正在运行的 `dsh-9292`），若需要查看原有历史会话，后续需把相同 patch/env 挂入 `dsh-9292` 并重启。
  - `app/android/` 目录已在 `.gitignore` 中忽略（本地改动包含 `network_security_config.xml`、`dsh_bridge_ca.crt`、`gradle-wrapper.properties` 与 Kotlin `1.9.24`），后续若重新运行 `expo prebuild --clean` 需保留相应 config plugin。
