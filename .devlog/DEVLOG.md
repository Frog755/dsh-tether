# Project DevLog (Milestones & Changes)

> 规则：
> 1. 按“任务/里程碑”聚合记录，禁止记单条 shell 命令或碎片尝试。
> 2. 每个条目必须包含：时间、动机、核心动作、最终影响与关联文件。

---

## [2026-12-22] 需求调研与方案设计定稿

- **背景/动机**: 用户想要自研原生手机 App，替代 AI-HUB（网页端对话模式无终端；原生对话在 DSH 0.3.0-rc.4 有兼容问题），要求 EasyTier 直连、斜杠命令、终端、锁屏通知，且可长期自己修改。
- **核心操作**:
  1. 调研 AI-HUB（宿主插件 MIT、App 闭源）、dsh-zen-remote（MIT/PWA/Web Push 需 HTTPS）、dsh-pocket（GPL/无通知）、ds-harness-remote（MIT/RN App/无 DSH 斜杠命令）、dsh-notifier、dsh-mobile-push-notify、dsh-mobile-link。
  2. 确认 EasyTier 默认 10.126.126.0/24 可被 zen-remote 私网墙放行；确认 AI-HUB 用原生 APNs 推送（独立于 EasyTier 数据面）。
  3. 选定 React Native + Expo（TypeScript）客户端 + 自研宿主插件；终端用 xterm.js 组件；通知首版 Android 前台服务 + 本地通知。
  4. 写出 `docs/requirements-and-design.md`；初始化 devlog 与两篇 AgDR（框架选型、架构路线）。
- **影响/结果**: 方案设计完成，尚未写代码；待用户确认待确认项后进入 M0。
- **关联文件**:
  - `docs/requirements-and-design.md`
  - `.devlog/decisions/0001-app-framework-react-native-expo.md`
  - `.devlog/decisions/0002-architecture-self-built-host-plugin-and-native-app.md`

---

## [2026-12-23] M0-A Host 配对、会话与命令桥完成

- **背景/动机**: 实现首个可验证 Host 里程碑，并修正配对凭据、命令分派、请求断连与双版本兼容边界。
- **核心操作**:
  1. 建成独立 HTTP(S) listener；按精确 loopback/私网地址绑定；TLS 证书 pin、配对码 loopback bootstrap、一次性设备令牌哈希与撤销均已覆盖。`webServer` 明确为 bootstrap 路由硬依赖，AI-HUB profile 未改动。
  2. 配对/撤销写入通过 credential snapshot 比较与串行队列保护；失败回滚内存态；配对码过期时间持久化哈希元数据，消费码历史无固定 4096 条截断。
  3. 补齐 Session 创建参数、Host/设备命名空间 requestId、命令 `definitionId`/`commandId`、RemoteError 稳定 HTTP code、断连 abort、卸载时等待 credential 写入。
  4. 以故障注入和 loopback/私网 TLS 路径验证，分别在 DSH `0.2.2-rc.3`、`0.3.0-rc.4` 运行 Host 集成与契约测试。
- **影响/结果**: M0-A 基础接口已通过；后续回归扩为核心 8/8、Host 集成两版各 25/25、DSH 契约 2/2。M0-B Host stream/answerer 基础随下一条记录；App、真机 TLS pin、M0-C PTY 尚未完成。
- **关联文件**:
  - `host-plugin/index.js`
  - `host-plugin/core.js`
  - `host-plugin/test/core.test.mjs`
  - `host-plugin/test/host-routes.test.mjs`
  - `docs/requirements-and-design.md`
  - `host-plugin/README.md`

---

## [2026-12-23] M0-B Host live stream and interaction foundation

- **背景/动机**: 让原生客户端可消费连续 Session 更新，并在手机在线期间参与 DSH 审批与用户提问；配对与长连接必须可撤销、可取消并能跨 DSH 两个目标版本。
- **核心操作**:
  1. 新增 SSE `session/follow`：以 DSH opening snapshot/cursor 起步，输出 durable event 和 assistant stream；客户端断线会中止 follow，单 frame 2 MiB 上限，背压 drain 5 秒超时关闭。
  2. `/session/messages` 增加 `throughSeq` fixed cut；应用层后续按 `(instanceId, sessionId, seq)` 倒查 backfill、检查 gap、去重。
  3. 加入 `approval/request` 与 `user-questions/request` waterfall answerer；在线 stream 时公开短期 `/interactions` 请求，首个有效回答认领；最后一个手机 stream 断开/插件卸载会委托给 DSH 后续 answerer。continued timed question 使用官方 `userQuestions.answer(agent, callId, answer)`。
  4. `/devices/revoke` 现在终止该设备所有活动 stream / 请求；配对 nonce 支持响应丢失后确定性恢复同一 token。
  5. pairing code hash 改为 HMAC；pepper 来自稳定、独立于 pairing record 的 Host 进程环境 ref；record v2 固化 pepper fingerprint，v1 旧 SHA-256 denylist 与到期时间在迁移中保留，pepper 改变时 fail closed。
- **影响/结果**: 最新回归核心 8/8、DSH `0.2.2-rc.3` Host 25/25、`0.3.0-rc.4` Host 25/25、契约 2/2。App cursor catch-up、真实 DSH 实例外部交互流、SSE 背压超限直接测试、Android UI/通知仍待实现或验证。
- **关联文件**:
  - `host-plugin/index.js`
  - `host-plugin/core.js`
  - `host-plugin/test/core.test.mjs`
  - `host-plugin/test/host-routes.test.mjs`
  - `host-plugin/test/dsh-version-contract.test.mjs`
  - `host-plugin/README.md`
  - `docs/requirements-and-design.md`

---

## [2026-12-23] Git 初始化、M0-C PTY 终端桥与 Expo 客户端骨架完成

- **背景/动机**: 建立版本管理并按设计文档连续推进至「宿主远控插件 + 安卓移动端 App 代码完整就绪」状态，便于后续构建 APK 并真机验收。
- **核心操作**:
  1. 初始化 Git 仓库（`main` 分支）与 `.gitignore`（排除 `base.apk`、`node_modules`、证书私钥等）。
  2. 核实 DSH `0.2.2-rc.3` 与 `0.3.0-rc.4` 的 `dsh-api-terminal-controller` 契约，发现 `attach()` 需通过 `ctx.extend({ invocation }).get('terminalController')` 注入 `uplink`。
  3. 在 `host-plugin/core.js` 抽取共享 `writeSseEvent`（2 MiB 单帧上限 + 5s 背压 drain 超时）、`safeTerminalId` 与有界异步 `createInputQueue`；在 `host-plugin/index.js` 实现 `/terminals`、`/terminal/env`、`/terminal/new`、`/terminal/rename`、`/terminal/close`、`/terminal/follow`、`/terminal/input`（按设备归属校验、撤销清理、输入序列号提交成功后递增），并在 SSE 路由加上 `res.flushHeaders()`。
  4. 补齐 `host-plugin` 直接测试：core 10/10、contracts 2/2（含 `terminalController`）、DSH `0.2.2-rc.3` 与 `0.3.0-rc.4` Host 集成各 27/27。
  5. 搭建 `app/`（React Native + Expo TypeScript，`com.frog755.dshnative`）：实现 `src/core/`（SSE 解析、M0-B cursor backfill/去重/gap 检测状态机、全接口 `DshBridgeClient`、5s 通知去重与脱敏、安全存储 schema）及 5 个页面（配对、会话列表、流式对话+斜杠命令+审批/提问卡、离线 ANSI WebView 终端+扩展键栏、设置）。`app/test/core.test.ts` 通过 6/6。
  6. 编写 `docs/install-and-test.md`（插件安装、EAS/本地 APK 打包与真机测试清单）。
- **影响/结果**: 宿主插件 M0-A/B/C 与客户端首版完整代码已就绪；受限于当前机器无 JDK 17 / Android SDK，APK 打包需通过 EAS 或补齐本地 SDK 后执行。
- **关联文件**:
  - `.gitignore`
  - `host-plugin/core.js`
  - `host-plugin/index.js`
  - `host-plugin/test/core.test.mjs`
  - `host-plugin/test/host-routes.test.mjs`
  - `host-plugin/test/dsh-version-contract.test.mjs`
  - `host-plugin/README.md`
  - `app/`
  - `docs/install-and-test.md`

---

## [2026-12-23] 本地构建首版 APK、启动真实 DSH 0.3.0 桥接并无线安装到手机

- **背景/动机**: 用户要求直接完成 JDK/SDK 配置、宿主插件启动、APK 编译与无线 ADB 安装，准备真机测试。
- **核心操作**:
  1. 免 sudo 安装 Temurin JDK 17 与 Android SDK 35 / Build Tools 35.0.0 / CMake 3.22.1 / NDK 26.1.10909125 到用户目录。
  2. 修正 `scripts/setup-host-bridge.sh` 入口路径为 `host-plugin/index.js` 并支持多 IP SAN，生成 `192.168.110.75` + `10.91.91.91` 证书与独立 pepper。
  3. 新增 `scripts/run-test-dsh.sh` 启动隔离的 DSH `0.3.0-rc.4` 实例（`127.0.0.1:9293` / `https://192.168.110.75:39841`），不打断现有 `9292`/`19292`/`9191`；通过真实 `/api/companion/v1/pairing-code` 与 TLS `401` 验证。
  4. `expo prebuild --platform android` 后内嵌测试公钥 `dsh_bridge_ca.crt` 与 `network_security_config.xml`，切换腾讯 Gradle 与阿里云 Maven 镜像，对齐 Kotlin `1.9.24`（匹配 `react-native@0.76.5`），成功编译 `app-release.apk`（`arm64-v8a`，24 MB）。
  5. 经 `adb mdns services` 发现并连接手机 `192.168.110.9:44321`（`2407FRK8EC`, Android 17），执行 `adb install -r` 成功安装 `com.frog755.dshnative`。
- **影响/结果**: 手机端 App 与宿主端真实 DSH `0.3.0-rc.4` 远控插件均已就绪，可直接进入真机验收。
- **关联文件**:
  - `scripts/setup-host-bridge.sh`
  - `scripts/run-test-dsh.sh`
  - `.devlog/STATE.md`
  - `.devlog/DEVLOG.md`
