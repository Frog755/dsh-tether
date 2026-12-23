# Current Project State

- **Active Goal**: 自研 Android 优先 DSH 原生客户端 + Host bridge，支持双实例、EasyTier、斜杠命令、终端和通知。
- **Current Phase**: Git 版本管理已建立；Host 插件已完成 M0-A / M0-B / M0-C（含 SSE 背压与大帧保护验证）；`app/`（React Native + Expo TypeScript）已完成核心同步状态机、API 客户端、5 个主页面、离线 ANSI 终端 WebView 与通知/安全存储适配，等待 APK 打包与真机测试。
- **Recent Completed**:
  - [2026-12-22] 完成需求设计、APK 静态复核和通知/多实例决策。
  - [2026-12-23] 初始化 Git 仓库（`main` 分支）并提交基线。
  - [2026-12-23] 完成 Host 插件 M0-C PTY 终端桥（`/terminals`、`/terminal/env`、`/terminal/new`、`/terminal/rename`、`/terminal/close`、`/terminal/follow`、`/terminal/input`），抽取共享 `writeSseEvent` 并修复输入序列号递增顺序问题。
  - [2026-12-23] Host 回归：核心 10/10、DSH `0.2.2-rc.3` / `0.3.0-rc.4` 契约 2/2、两版 Host 集成各 27/27。
  - [2026-12-23] 搭建 `app/` Expo 客户端骨架与 5 个页面；`app` 纯 TS 核心单测 6/6。
- **Next Priorities**:
  - [ ] 在安装 `app/node_modules` 的环境下运行 `tsc --noEmit` 复核（若当前环境未完成依赖安装）。
  - [ ] 通过 EAS Build（或本地安装 JDK 17 + Android SDK）构建首版测试 APK。
  - [ ] 按 `docs/install-and-test.md` 在测试 DSH profile 部署 `host-plugin/`，完成真机联调（含自签 TLS 证书固定校验原生模块评估）并收集自定义修改建议。
- **Blockers / Known Risks**:
  - 当前开发机仅安装 OpenJDK 11，无 JDK 17 / Android SDK，暂无法本地直接产出 `.apk`。
  - 原生 TLS 证书 pin 校验（OkHttp `CertificatePinner`）与真机 Doze/OEM 通知行为尚未实机验证。
  - 两个现有 AI-HUB profile 未安装或修改。
