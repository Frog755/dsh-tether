# Current Project State

- **Active Goal**: 自研 Android 优先 DSH 原生客户端 + Host bridge，支持双实例、EasyTier、斜杠命令、终端和通知。
- **Current Phase**: Host 插件 M0-A/B/C 与 `app/` Expo 客户端均已通过完整测试、TypeScript 类型检查与 Android Hermes Bundle 导出预检；已提供独立配置脚本 `scripts/setup-host-bridge.sh`，待构建 APK 与真机联调。
- **Recent Completed**:
  - [2026-12-22] 完成需求设计、APK 静态复核和通知/多实例决策。
  - [2026-12-23] 初始化 Git 仓库（`main` 分支）并完成 M0-C PTY 终端桥与 SSE 保护回归：核心 10/10、双版本 DSH 契约 2/2、两版 Host 集成各 27/27。
  - [2026-12-23] 搭建 `app/` Expo 客户端骨架与 5 个页面；补装 `expo-asset@~11.0.5`；通过 `tsc --noEmit` 零报错、`app` 核心单测 6/6、`npx expo export --platform android`（Hermes bytecode `1.91 MB`，721 modules）。
  - [2026-12-23] 新增 `scripts/setup-host-bridge.sh`（自动生成独立 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`、EC P-256 自签 TLS 证书、SHA-256 pin 与 patch YAML），已在临时 `HOME` 冒烟验证。
- **Next Priorities**:
  - [ ] 使用 EAS Build（`cd app && npx eas-cli build -p android --profile preview`）或安装 OpenJDK 17 + Android SDK 本地出 `.apk`。
  - [ ] 运行 `./scripts/setup-host-bridge.sh <instanceId> 10.91.91.91 <port>` 为测试 DSH profile 生成独立配置，启动并获取配对码进行真机联调。
  - [ ] 根据手机实测结果迭代自定义 UI/交互修改及评估原生 OkHttp `CertificatePinner` TLS 指纹固定校验。
- **Blockers / Known Risks**:
  - 当前开发机仅安装 OpenJDK 11（apt 可安装 `openjdk-17-jdk-headless`），尚无 Android SDK，暂无法本地直接产出 `.apk`。
  - 真机自签 TLS pin 校验、Android Doze/OEM 通知行为待实测。
  - 两个现有 AI-HUB profile 未安装或修改。
