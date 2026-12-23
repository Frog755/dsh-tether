# Current Project State

- **Active Goal**: 自研 Android 优先 DSH 原生客户端 + Host bridge，支持双实例、EasyTier、斜杠命令、终端和通知。
- **Current Phase**: M0-A Host foundation 与 M0-B Host SSE / interaction foundation 已实现；App 的 cursor backfill/去重状态机尚未实现，M0-C PTY 接口待复核。
- **Recent Completed**:
  - [2026-12-22] 完成需求设计、APK 静态复核和通知/多实例决策。
  - [2026-12-23] 当前回归：核心 8/8、DSH 0.2.2-rc.3 / 0.3.0-rc.4 Host 各 25/25、双版本契约 2/2。
  - HMAC pairing pepper 由 32-byte process-env secret 提供；record v1→v2 保留 legacy consumed-code hash 与有效期。
- **Next Priorities**:
  - [ ] 审视 Host bridge 最新改动与 SSE 背压分支；补齐必要测试。
  - [ ] 实现 App 断线重连 backfill：follow cursor + throughSeq/beforeSeq + seq 去重/gap 检测。
  - [ ] 核实 M0-C terminalController 两版契约，再实现 PTY bridge；之后启动 React Native/Expo App scaffold。
- **Blockers / Known Risks**:
  - Android SDK 与连接真机不可用；移动 UI、真实 TLS pin 与通知体验未验证。
  - 首次启动前需为每个 DSH Host service manager 提供稳定 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`（64 hex）；两份 pairing store 的密钥各自稳定，轮换会 fail closed。
  - Android Doze / OEM 策略限制长期后台连接；可靠后台推送仍需 FCM/UnifiedPush 实测。
  - 两个现有 AI-HUB profile 未安装或修改。
