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

## [2026-12-23] 补齐设备/笔记/统计/浏览器页面

- **背景**: 参照 AI-HUB 逆向结果，补齐与同类 App 的功能差距。
- **核心操作**:
  1. 新增 `DevicesScreen`（逐台测速/切换/备注/撤销/复制地址）、`NotesScreen`（本机笔记 CRUD）、`StatsScreen`（会话/活跃窗口/工作区分布/7 日柱状）、`BrowserScreen`（WebView 浏览器）。
  2. 新增 `core/sessionStats.ts` 纯函数与 `NoteItem` 类型、笔记存储（`dsh.notes.v1`）。
  3. `App.tsx` 增加 `devices/notes/stats/browser` 路由；`SettingsScreen` 增加「工具」分组入口。
  4. `test/core.test.ts` 增加 `computeSessionStats` 测试。
- **影响**: `tsc --noEmit` 通过，`npm test` 7/7。逆向补全文档见 `reverse-apk/report/07..10`。
- **关联文件**: `app/src/screens/{Devices,Notes,Stats,Browser}Screen.tsx`, `app/src/core/sessionStats.ts`, `app/App.tsx`, `app/src/screens/SettingsScreen.tsx`, `app/test/core.test.ts`。

## [2026-12-23] 优化模型选择与推理等级交互

- **背景**: 模型选择页缺少厂商辨识元素，推理等级滑杆只有拖动路径，档位点击反馈与能量流动不够明显。
- **核心操作**:
  1. 参考 `reverse-apk/report/17-effort-slider-reference-and-recording.md` 与其中记录的 Codex/DSH 开源实现，保留 22 颗确定性星点、按能量调速、分离星云层与星点层，并把星点横向流动扩展到完整轨道裁剪区。
  2. 为滑杆加入 Tap 与 Pan 的 Race 手势、标签 Pressable 命中区、磁性吸附、旋钮光晕、轨道阴影和透明-白色-透明的斜向扫光，点击标签或轨道位置都会切换档位。
  3. 新增 `ProviderIcon`，为 DeepSeek、OpenAI、Google Vertex、Cloudflare、NVIDIA、Cohere、Upstage、TypeSafe、Voyage、Venice、Xiaomi、Z.ai 等厂商提供本地矢量/字标，未识别时使用模型首字母回退。
  4. 在模型行与提供方分组标题前放置图标，保留搜索、选中态、默认模型和推理参数行为。
- **影响/结果**: `tsc --noEmit` 通过，Android Metro bundle 导出成功，Temurin 17 环境下 `assembleRelease` 成功，产出 `app/android/app/build/outputs/apk/release/app-release.apk`（约 101 MB）；已通过无线 ADB 覆盖安装并启动 `com.frog755.dshnative`，进程日志未出现崩溃，现有 9 项核心测试全部通过。
- **关联文件**: `app/src/components/ReasoningEffortSlider.tsx`, `app/src/components/ModelPickerModal.tsx`, `app/src/components/ProviderIcon.tsx`。

## 2026-12-26 · Tether 0.1.1

- **背景**　手机端、宿主和 Web 控制台需要同步交付。早期 Android 构建依赖工作区内的定制原生工程。
- **核心操作**　整合多宿主同步、消息恢复、抽屉与输入面板、分档推理滑杆、审批、阅读器、Git 和终端改动。补齐原生模块和插件包，移除旧收藏与笔记入口。公开构建使用 Android 信任链，手机工具默认关闭，首次启用默认询问。
- **结果**　类型检查及 69 项 App、24 项插件、28 项路由和 2 项 DSH 合同测试通过。四架构 APK 在 Android 15 模拟器从版本码 1 覆盖安装到 2 并启动。沿用 Android Debug 签名，供测试使用。
- **关联文件**　`app/android/`、`app/src/`、`host-plugin/`、`README.md`。

## 2026-12-27 · r6 聊天表格与显示缩放

- **背景**　宽表横滑无法读到末列，表头与内容错位。复测还发现系统字体和密度恢复后文字会被裁切。
- **核心操作**　三处表格共用列宽估算和横向滚动，支持单元格换行、Markdown 对齐和位置指示。调整正文行宽、标题间距与数字排版。Android 重建 Activity 时在初始化 React 界面前刷新显示参数。
- **结果**　类型检查和 74 项 App 测试通过。Android 15 模拟器验证表格横滑、长按、纵向滚动和显示参数热切换。540 dpi、1.3 倍字下可上下滑动避开悬浮按钮。无示例的 x86_64 包覆盖安装后启动通过。arm64-v8a 包与其 JS 一致，未验证真机。
- **关联文件**　`app/src/components/ChatTable.tsx`、`app/src/utils/tableLayout.ts`、`app/test/chatTable.test.ts`、`app/android/app/src/main/java/com/frog755/dshnative/MainActivity.kt`。

## 2026-12-27 · r7 安卓聊天手势

- **背景**　真机反馈 11 列宽表滑动停滞，按住任意文字或表格时整条回复变色。侧栏起滑范围偏窄。
- **核心操作**　把长按菜单限定在正文、标题、列表与引用。宽表固定手势接收区域，在 UI 线程按每次移动量更新表格与位置条，横拖优先于侧栏，竖向滑动交给消息列表。Android 侧栏接受左侧三分之一内起滑，最宽 144 dp。
- **结果**　类型检查、76 项 App 测试和 Android 15 模拟器复测通过。原 11 列消息可连续斜拖到末列并反向回退，触摸表格或文字未再整块变色。正文长按、纵向阅读、侧栏开关正常。两个架构的 JS、DEX 一致。待真机确认。
- **关联文件**　`ChatTable.tsx`、`MessageRow.tsx`、`MarkdownText.tsx`、`ChatScreen.tsx`、`DrawerPanContext.ts`、`drawerGesture.ts`、`tableLayout.ts`、`chatTable.test.ts`、`drawer.test.ts`。

## 2026-12-27 · Tether 0.1.2

- **背景**　用户在 Android 真机确认 r7 后，批准把表格、排版与会话手势修复并入主线。
- **核心操作**　合入 r6、r7，Android 版本升至 0.1.2，版本码 3。同步 Expo、Gradle 与 npm 包元数据，修正下载校验说明。宿主插件仍为 0.1.1。
- **结果**　应用类型检查、76 项应用测试、24 项插件测试、28 项宿主路由测试和 2 项合同测试通过。四架构通用包通过校验，在 Android 15 模拟器从 r7 覆盖升级并启动。沿用 v0.1.1 调试签名，供测试使用。
- **关联文件**　`app/app.json`、`app/android/app/build.gradle`、`app/package.json`、`app/package-lock.json`、`README.md`。

## [2026-12-28] 可选 DSH Remote 中继

- **背景** 用户希望在没有公网地址时也能从手机连接电脑，并保留自建方式。
- **主要操作** 增加独立的账号设备登记、网关发现、Noise IK、RPC 和事件传输。在电脑控制台提供暂停与恢复，在 App 添加设备页提供账号登录、主机选择和 Tether 配对。
- **影响结果** 默认不连接托管服务。上游单账号服务联调、协议向量、双版本契约和本机控制台切换均已验证。
- **关联文件** `host-plugin/remote/`、`host-plugin/index.js`、`app/src/core/remote.ts`、`app/src/components/RemotePairing.tsx`、`README.md`。

## [2026-12-29] Tether 0.2.0 Android 升级与中继验证

- **背景** 模拟器联调和分发使用不同的服务地址，Gradle 默认只跟踪应用内的脚本。
- **主要操作** 把共享的 `host-plugin/remote` 加入打包任务输入，重建通用包与 ARM64 包，核对内嵌服务地址、架构和签名。
- **影响结果** 类型检查、78 项应用测试、28 项插件测试、28 项宿主路由测试和两个版本的契约测试通过。Android 15 模拟器在独立测试服务上通过第二台主机配对、实时消息、重启和中继恢复验证。通用包从 0.1.2 覆盖升级后保留设备，扫码和中继入口均可用。
- **关联文件** `app/android/app/build.gradle`、`app/metro.config.js`、`app/test/remote.test.ts`、`host-plugin/test/remote.test.mjs`。

## [2026-12-29] Tether 0.2.1 平台登录与插件授权

- **背景** 已登录 Remote 的电脑可以复用设备登记。手机需要支持服务端提供的登录平台。
- **主要操作** 手机和独立中继支持浏览器授权。DSH Tether 向 Remote 注册 `tether/companion`，电脑只需授予该流权限。手机仍须通过 Tether 配对和设备鉴权。
- **验证** 类型检查及 139 项测试通过。上游本地环境验证了授权前拒绝、配对、会话列表、多帧事件、取消与撤权。Android 15 模拟器从 0.2.0 升级后保留设备，从手机界面进入 GitHub 的 DeepSeek Harness Remote 登录页并取消。未使用个人账号登录。
- **关联文件** `host-plugin/remote/stream.js`、`host-plugin/remote/account.js`、`app/src/components/RemotePairing.tsx`、`host-plugin/test/remote.test.mjs`。

## [2026-12-29] Tether 0.2.2 为已有电脑添加 Remote 与故障恢复

- **背景** 添加 Remote 原来需要进入新设备配对页。自动测速可能把正常的 Remote 换成其他线路。
- **主要操作** 设备卡片新增线路入口。首次添加 Remote 先用临时配对核对电脑与原配对，撤销验证设备后复用手机原有凭据。自动模式优先使用已启用的 Remote，重连失败才切换备用线路。前台定期检查恢复，记录切换原因。保留延迟优先和手动排序选项。
- **验证** 类型检查及 148 项测试通过。使用 0.2.1 宿主插件验证添加线路后只保留原手机配对、双路会话和流式事件。Android 15 模拟器用通用包从 0.2.1 覆盖升级，原设备保留。原设备与新设备均可加载线上登录平台列表。隔离环境通过浏览器授权、同机加线路、重启、断线切换和前台自动恢复验证。修复了恢复后设备卡片仍显示离线的问题。
- **关联文件** `app/src/screens/DevicesScreen.tsx`、`app/src/components/RemoteRouteModal.tsx`、`app/src/core/remoteRoute.ts`、`app/src/core/client.ts`、`app/src/runtime/channelManager.ts`、`app/test/remoteRoute.test.ts`。


## [2026-12-29] Tether 0.2.3：单插件 Remote 安装

- **背景/动机**：电脑和手机的引导使用户以为必须分别安装 DSH Tether 与 ds-harness-remote。内置连接虽已提供，但被折叠为“独立中继”，没有单独的宿主下载包。
- **核心操作**：将内置 Remote 平台登录提升为控制台独立卡片，点击后才加载登录平台，补充重试和服务器端取消授权、运行时版本提示；手机同步为只安装 Tether 的引导。默认本机新安装可自动生成独立配对密钥，仅回环时隐藏手机无法使用的扫码链接。提供完整宿主 ZIP 生成脚本，保留旧独立插件连接。
- **影响/结果**：Chrome 一次性账号授权与仅加载 Tether 的配对、会话、中文 SSE、取消、鉴权、控制台隔离、暂停恢复、重启复用原身份和配对、撤销测试通过；桌面和 390px 控制台无脚本错误或横向溢出。默认密钥、环境变量部署及密钥丢失回归验证通过。类型检查和 154 项测试通过，包含 DSH 0.2.2-rc.3 与 0.3.0-rc.4 契约。
- **关联文件**：`host-plugin/web-ui.js`、`host-plugin/remote/host.js`、`host-plugin/test/builtin-remote.test.mjs`、`app/src/components/RemotePairing.tsx`、`scripts/package-host.py`、`README.md`。

## [2026-12-29] Tether 手机恢复 Remote 登录与线路验证

- **背景** 手机有登录记录，但刷新凭据返回 401。GitHub 授权成功后，恢复原设备授权返回 404。原版只提示请求失败，重复登录会回到同一步。现场响应未能区分服务端缺少接口和缺少原记录。
- **主要操作** 对只读请求限制一次刷新重试，显示失败阶段。恢复 404 后允许用户明确确认并重新登录登记，复用本机身份及固定公钥。测速超时回收无其他请求的失效通道。更新登录、设备与设置的深浅色主题和系绳图标，增加本地构建后缀。
- **验证** 类型检查和 164 项测试通过，包含两版 DSH 契约。ARM64 同签名覆盖原 0.2.3 后完成 GitHub 登录和登记，两套内置 Remote 均通过原设备鉴权。冷启动后再次测速，两套仍以 DSH Remote 为当前线路。配对集合未变，临时验证记录均已撤销。未推送、合并或发布。
- **关联文件** `host-plugin/remote/account.js`、`host-plugin/remote/client.js`、`app/src/components/RemotePairing.tsx`、`app/src/screens/DevicesScreen.tsx`、`app/src/theme.ts`、`app/assets/`、`app/android/app/`。

## [2026-12-29] Tether 0.2.4 发布准备

- **背景** 真机已验证恢复登录和两套内置 Remote 线路，需要支持原版本覆盖升级。
- **主要操作** 合入登录、通道、界面和系绳图标改动。同步应用、宿主与共享协议客户端版本，Android 版本码升至 8。补充旧设备恢复说明。
- **验证** 发布前复查手机类型、应用及插件测试、宿主路由和两版 DSH 契约。正式包使用原签名，按架构提供下载。
- **关联文件** `README.md`、`app/app.json`、`app/android/app/build.gradle`、`app/package.json`、`host-plugin/remote/account.js`、`host-plugin/package.json`。

## [2027-01-01] Tether 0.2.5 修复滚动抽搐、文字局部选区复制与图片上传失败

- **背景/动机** v0.2.4 在 Android 实测中存在三个高频问题：流式回复期间上翻历史消息抽搐回弹、无法直接选中部分文字复制、以及选择/上传图片失败（同时存在 `expo-file-system` 未自动链接导致 `AppDirectories` 缺失崩溃与压缩 PNG 的 `IMAGE_TYPE_MISMATCH` 协议错误）。
- **核心操作**
  1. 新增 `app/src/core/chatScroll.ts` 统一滚动跟随状态机并在 `ChatScreen.tsx` 接入：触摸/拖动/惯性期间立即取消自动回底并禁止 JS 强制拉扯，以 `ListHeaderComponent` + 流式消息边界区分原生 MVCP 与流式补偿，并防过期 `onScroll` 回调倒退偏移。
  2. 恢复 `MessageRow.tsx`、`MarkdownText.tsx`、`MarkdownLite.tsx`、`ChatTable.tsx`、`DshUiBlock.tsx` 的 Android 原生 `selectable`，移除正文外层长按抢占并保留底部全文复制/分支/更多操作；新增 `TetherSelectableContainer` 原生视图防止倒置 `FlatList` 在长消息内点击/选词触发 `requestChildFocus` 跳屏。
  3. 在 `app/package.json` 显式声明 `expo-file-system` 修复 Android 自动链接；新增 `app/src/core/imageAttachment.ts` 基于 Base64 魔数识别 JPEG/PNG/WebP/GIF、规范扩展名并限制多图 Base64 总负载（≤10.5 MiB），在 `useAttachments.ts` 统一拍照与相册路径。
  4. 同步升级版本至 v0.2.5（Android `versionCode` 9），打包通用 APK、`arm64-v8a` APK 与宿主插件 ZIP 及 `.sha256`。
- **验证** `tsc --noEmit`、App 100 项与宿主 43 项单测全部通过；Android API 35 KVM 模拟器隔离宿主实测确认：240 段流式输出上翻 0px 漂移、助手与用户消息原生选词/拖动扩选/复制栏正常且无焦点跳屏、压缩模式 PNG 自动识别为 `image/jpeg` 与原图多张 PNG 均通过真实 DSH `validateImageFile`。测试结束后已清理模拟器临时 CA 证书并恢复 `adb unroot`。
- **关联文件** `app/src/core/chatScroll.ts`、`app/src/core/imageAttachment.ts`、`app/src/screens/ChatScreen.tsx`、`app/src/features/chat/hooks/useAttachments.ts`、`app/src/components/MessageRow.tsx`、`app/src/components/MarkdownText.tsx`、`app/src/components/MarkdownLite.tsx`、`app/src/components/ChatTable.tsx`、`app/src/components/DshUiBlock.tsx`、`app/src/components/SelectableContainer.tsx`、`app/android/app/src/main/java/com/frog755/dshnative/TetherSelectableContainer.kt`、`app/package.json`。

## [2027-01-01] Tether 0.2.6 收尾修复 Remote 大图通道保护、滚动边界与气泡圆角

- **背景/动机** 代码复查发现 v0.2.5 存在 5 处边界问题：Remote 通道 4 MiB 上限未纳入图片发送预算且超限时直接关闭共享通道、长按超过 250ms 自动跟随可能恢复、键盘收起反向补偿会被过期 `onScroll` 覆盖、回底 RAF 被触摸打断后 `jumpingToBottom` 可能滞留、自定义原生容器直接承载用户气泡样式导致圆角丢失，以及失败草稿合并附件未校验总字节预算。
- **核心操作**
  1. 在 `host-plugin/remote/stream.js` 与 `channel.js` 中对单条超限消息抛出 `DSH Remote 消息过大` 且保持共享通道存活；在 `app/src/core/imageAttachment.ts`、`client.ts`、`useAttachments.ts`、`ChatScreen.tsx` 中区分直连（12 MiB）与 Remote（4 MiB 含 RPC 封装）传输预算，覆盖选图、失败草稿合并、发前（不清空草稿）与传输层四重校验。
  2. 在 `app/src/core/chatScroll.ts` 与 `ChatScreen.tsx` 中接入 `onTouchEnd`/`onTouchCancel` 真实触摸态与长按自动脱离、方向感知的 `pendingAnchorFrom`/`pendingAnchorTarget` 过期事件过滤、触摸中断即时退出 `jumpingToBottom` 以及超时主动收敛。
  3. 调整 `MessageRow.tsx`，由原生 `View` 保留全部气泡圆角与边框样式，内嵌无样式 `SelectableContainer` 处理倒置列表焦点保护。
  4. 升级版本至 v0.2.6（Android `versionCode` 10）并打包通用 APK、`arm64-v8a` APK 与宿主 ZIP。
- **验证** `tsc --noEmit`、App 105 项与宿主 44 项单测通过；端到端 Noise IK Remote 加密通道实测确认小图通过且 3 MiB 超限拒收不中断共享通道；Android 15 KVM 模拟器实测确认用户气泡圆角恢复且选词无跳屏。
- **关联文件** `host-plugin/remote/stream.js`、`host-plugin/remote/channel.js`、`app/src/core/imageAttachment.ts`、`app/src/core/client.ts`、`app/src/features/chat/hooks/useAttachments.ts`、`app/src/core/chatScroll.ts`、`app/src/screens/ChatScreen.tsx`、`app/src/components/MessageRow.tsx`、`app/test/chatScroll.test.ts`、`app/test/imageAttachment.test.ts`、`host-plugin/test/remote.test.mjs`。

## [2027-01-01] Tether 0.2.7 收口 Remote 队列拥塞、原子附件合并与滚动边界

- **背景/动机** 二轮复查发现 v0.2.6 仍有 5 处并发与边界隐患：Remote 满队列时取消请求会关闭共享通道、宿主 `serveChannel` 在满队列 `res.destroy()` 路径会泄漏 `unhandledRejection`、失败消息追加合并前即删除失败记录可能导致照片丢失、`shouldAutoScrollOnContentSizeChange` 吞掉跳转超时副作用、以及长按选区激活与惯性中断存在状态边界。
- **核心操作**
  1. 在 `host-plugin/remote/stream.js` 增加 256 KiB 控制帧预留配额、结构化 `remote/queue-full`/`remote/message-too-large` 错误码与 `ondrain` 高水位背压；`client.js` 遇到临时拥塞不再关闭共享通道；`host.js` 中 `serveChannel` 全面接管 `reply`/`write`/`end`/`destroy` 错误，满队列绝不抛 `unhandledRejection`。
  2. 在 `app/src/core/imageAttachment.ts`、`useAttachments.ts` 与 `ChatScreen.tsx` 实现 `planAtomicAttachmentMerge` / `tryMergeAttachmentsAtomic`，仅在所有附件均可安全合并时再移除失败消息，否则保留原失败记录。
  3. 在 `app/src/core/chatScroll.ts` 与 `ChatScreen.tsx` 将 `shouldAutoScrollOnContentSizeChange` 改为纯函数并引入 `evaluateContentSizeChange` 统一执行 `ScrollEffect`；`onListTouchStart` 清理 `isMomentum` 防惯性中断卡住；长按选词设置 `selectionHold` 阻止被动 `offsetY=0` 事件重启自动滚动。
  4. 升级版本至 v0.2.7（Android `versionCode` 11），打包发布全套产物。
- **验证** `tsc --noEmit`、App 106 项与宿主 46 项单测全部通过（覆盖满队列取消保活并发 SSE、满队列零 `unhandledRejection`、原子合并失败保留原记录、超时副作用派发、600ms 长按后 `offsetY=0` 拦截及惯性中断恢复）。
- **关联文件** `host-plugin/remote/stream.js`、`host-plugin/remote/channel.js`、`host-plugin/remote/client.js`、`host-plugin/remote/host.js`、`host-plugin/test/remote.test.mjs`、`app/src/core/imageAttachment.ts`、`app/src/features/chat/hooks/useAttachments.ts`、`app/src/core/chatScroll.ts`、`app/src/screens/ChatScreen.tsx`、`app/test/chatScroll.test.ts`、`app/test/imageAttachment.test.ts`。

## [2027-01-01] Tether 0.2.8 收口 Remote 请求取消竞态、延迟取消补发与 SSE 溢出通知

- **背景/动机** 三轮复查确认聊天滚动与附件合并已通过审查，同时发现 Remote 拥塞路径的最后三处生命周期边界：请求与取消消息合包到达时已取消请求仍会进入宿主 `dispatch`、数据与控制队列全满时丢弃的取消消息在队列恢复后未补发导致宿主订阅残留、以及宿主因队列溢出销毁 SSE 时未向客户端发送终止响应导致等待 35s 看门狗。
- **核心操作**
  1. 在 `host-plugin/remote/host.js` 的异步分发前检查 `channel.closed || res.destroyed || res.writableEnded`，并在 `host-plugin/index.js` 的 `requestController` 创建时同步检测已销毁/已中止状态。
  2. 在 `host-plugin/remote/client.js` 新增有界 `pendingCancels` 集合，配合 `stream.js` 在脱离控制区饱和/高水位时触发 `ondrain` 自动补发 `tether.cancel`，通道关闭或收到响应时自动清理。
  3. 区分客户端主动取消（`destroy(false)`）与宿主队列溢出终止 SSE（`destroy(true, 503/413)`），通过控制预留区及时通知客户端重连续传。
  4. 补充 3 项双端客户端+宿主集成测试，升级版本至 v0.2.8（Android `versionCode` 12）并构建发布。
- **验证** `tsc --noEmit`、App 106 项与宿主 49 项单测全部通过（含合包取消不进 `dispatch`、双端满队列恢复补发取消释放宿主 SSE、双端宿主 SSE 溢出立即收到 503 通知）。
- **关联文件** `host-plugin/remote/stream.js`、`host-plugin/remote/client.js`、`host-plugin/remote/host.js`、`host-plugin/index.js`、`host-plugin/test/remote.test.mjs`。
