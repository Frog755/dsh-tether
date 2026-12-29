# DSH 原生手机客户端（暂名）— 需求与方案设计

- 文档版本：v0.2（二次审查增补）
- 日期：2026-12-22
- 状态：技术路线已复核；Host M0 分段开始，通知与安全边界按 Android 实机限制修订
- 项目目录：`/home/frog/ai_workspace/deepseek_workspace/dsh-native-client`

---

## 1. 目标一句话

做一个**自己的原生手机 App**，连接家里 Ubuntu 上的 DeepSeek Harness（DSH），通过 EasyTier 直连，原生支持斜杠命令、终端、锁屏通知，代码和协议完全由自己掌控，后续可以任意修改。

---

## 2. 背景与现状

### 2.1 使用环境

| 项 | 值 |
| --- | --- |
| DSH 版本 | 并行使用 `0.2.2-rc.3` 与 `0.3.0-rc.4`；9292 目标实例是 `0.3.0-rc.4` |
| DSH Web GUI | `http://127.0.0.1:9292`（另一个实例也有独立地址/端口） |
| 宿主系统 | Ubuntu（用户 `frog`） |
| 当前手机端 | AI-HUB App + `dsh-mobile-plugin` 0.5.209（宿主插件 MIT 开源；App 原生源码不公开） |
| 提供的 APK 样本 | AI-HUB `0.5.207` / `com.dsh.mobile`；仅作静态参考，详见 `docs/apk-static-review.md` |
| 组网 | EasyTier，默认虚拟网段 `10.126.126.0/24`（RFC1918，属于 `10.0.0.0/8`） |

### 2.2 为什么用 AI-HUB

- 输入框里能直接敲 `/` 斜杠命令，调用电脑上自定义的 DSH 命令。
- 通知做得好：锁屏原生推送（完成、审批、提问），点击可回到会话。
- 走 EasyTier 时连接很快；手机与电脑经 EasyTier 虚拟网直连。

### 2.3 痛点

- **AI-HUB 的「网页端对话」模式**（内嵌 DSH Web 聊天）：只显示对话窗口，右侧栏/侧边栏按钮打不开，DSH 的终端在右侧栏里，所以用不了终端。
- **AI-HUB 原生对话**：在 DSH 0.3.0-rc.4 上有已知兼容问题（上游 issue #150、#153：`session/page` 改为 `session/events` 等），当前不可用或不可靠。
- **AI-HUB 原生 API 不暴露 shell**：README 明确写"移动 API 只开手机需要的口子（`/api/mobile/v1/*`）—— 不暴露 shell、系统设置与任意文件写入"；原生对话页也没有终端。
- 已向项目提交功能请求 issue：[WNLUO/dsh-mobile-plugin#162](https://github.com/WNLUO/dsh-mobile-plugin/issues/162)（请求终端入口），但不想等待。

### 2.4 之前的尝试与结论

| 尝试 | 结论 |
| --- | --- |
| `ds-harness-remote`（Harness Remote） | MIT 开源；Android/iOS/鸿蒙是 React Native + Expo 原生 App，另有自己的浏览器客户端和协议栈。终端可用（`@xterm/xterm` + `react-native-webview`）。**但它的客户端走自己的会话协议，没有把输入的斜杠命令交给 DSH 的 `commands.execute` 路径，所以 DSH 自定义斜杠命令用不了**，因此放弃。 |
| `dsh-zen-remote` | MIT 开源；PWA（官方 DSH Web 加手机适配）加宿主网关。EasyTier 直连可用（私网源 IP 放行，`10/8` 在放行范围内；见 `lan-gate-server.cjs:647`）；终端可通过右侧栏/面板打开；锁屏通知是 Web Push，**要求页面来自 HTTPS 安全上下文**，走 EasyTier 的 `http://10.126.126.x:3088` 时注册不上。不是原生 App。 |
| `dsh-pocket` | GPL-2.0；官方 DSH Web 适配加 Cloudflare 隧道；支持可选右侧栏（终端可开）；**没有通知**。 |
| `dsh-mobile-push-notify` | MIT 但只有 npm 包、无公开源码仓库；官方 Web PWA + Web Push；只覆盖完成/错误等，审批/提问推送未见说明。不采用。 |
| `dsh-notifier` | MIT；28 个通知通道，可远程审批/回答；但兼容矩阵只到 DSH 0.1.7 系列，与 0.3.0-rc.4 兼容性存疑。不采用。 |

**结论**：采用 AI-HUB 已验证的架构路线 —— **自研宿主插件（TypeScript，TS/JS，可借用 MIT 开源实现）+ 自研原生 App**；不复用 AI-HUB 的闭源 App，不依赖它的总控服务，协议由我们自己定义。

### 2.5 用户提供 APK 的二次复核结果

- APK `0.5.207` 是 RN 原生包，不是简单网页套壳；包内有独立前台服务、监控和通知相关组件。它与项目对照的宿主插件 `0.5.209` 不是同一个版本，报告只把观察限定在此样本。
- 该 APK 把监控服务声明成 Android `dataSync` FGS，并有系统额度到期清理处理；它说明 native 服务可以整理监控/队列/通知职责，但不能推导出“永不掉线的后台推送”。
- Android 官方对 target API 35+ 的 `dataSync` 前台服务有每 24 小时 6 小时限制和开机启动限制；Doze 暂停普通网络。首版连接因此标成 best effort，重要后台通知另行选择 FCM/UnifiedPush。
- 方案仍成立，并增加双实例的独立目标/端口/令牌隔离以及 P0 传输保护要求。详细证据见 [`apk-static-review.md`](apk-static-review.md) 与 [`requirements-review-addendum.md`](requirements-review-addendum.md)。

---

## 3. 需求

### 3.1 功能需求

**P0（首版必须有）**

| 编号 | 需求 | 说明 |
| --- | --- | --- |
| R1 | 多实例 EasyTier 直连与配对 | 每套 DSH profile 是单独 Host 目标；手机按 `instanceId + 地址/端口` 区分，首次一次性配对码换独立设备令牌，可单实例撤销；同一 EasyTier IP 上两个 profile 使用不同端口 |
| R2 | 会话与聊天 | 会话列表、搜索、新建/继续、流式输出、工具调用卡片；Markdown 与代码块渲染；模型切换；发送/停止 |
| R3 | 斜杠命令 | 输入 `/` 弹出命令目录（含电脑自定义命令）；发送 `/xxx` 在宿主执行 `commands.execute`，不发给模型；行为对齐 AI-HUB（`/api/mobile/v1/commands` + 发送以 `/` 开头判定） |
| R4 | 审批与提问 | 审批卡（允许/拒绝）；`ask_user_question`（选项/自定义回答）；状态实时更新 |
| R5 | 终端 | App 内打开宿主终端（会话/工作区级）：新建、输入、输出流、resize、复制粘贴、关闭、多终端；以宿主用户身份运行；说明中标注权限边界 |
| R6 | 锁屏通知 | 任务完成、出错、审批、提问 → 本地系统通知；活动时使用实时连接；点击跳转 `(instanceId, sessionId)`；持续待机、Doze、强停/重启后的可靠唤醒须以真实 Android 验收，缺少系统推送时明确为 best effort |
| R7 | 安全边界 | 非配对请求拒绝；独立 Host 实例端口+令牌，TLS/密钥指纹保护，私网来源校验仅作纵深防御；令牌存系统安全存储；日志脱敏 |
| R8 | 可自维护 | 宿主插件和 App 全部源码自持（MIT 或自定许可），不依赖第三方总控；DSH 升级时只改适配层 |

**P1（后续迭代）**

- 通知栏快捷操作：审批「允许/拒绝」、提问直接回答；带摘要的通知。
- 会话「排队插话 / steer」、附件（图片/文件）上传与会话内查看、产物下载。
- 多工作区、日程/子代理、Git 页面、主题/字体/语言设置、离线缓存。
- HTTPS 传输（域名/证书或自签），终端多终端标签页。
- 推送升级：Android FCM / UnifiedPush（ntfy 自托管），iOS 支持（APNs）。

**P2（远期）**

- 桌面小组件、快捷方式、语音输入、只读/分享给他人、Windows/macOS 版客户端。

### 3.2 非功能需求

- **原生体验**：界面用原生组件（不是 WebView 套壳）；只有终端渲染页面允许嵌 xterm.js 组件（业界通用做法）。
- **快**：走 EasyTier P2P，流式输出延迟低；启动快。
- **可控、可改**：源码与协议在自己手里；MIT 许可，想改就改。
- **平台**：先 Android（当前手机是安卓）；代码结构保留 iOS 可能（同一 RN 代码库）。
- **兼容**：先通过两套实际 Host 契约测试覆盖 DSH 0.2.2-rc.3 与 0.3.0-rc.4；差异收敛在宿主适配层。
- **数据边界**：不把会话内容/凭据交给我们之外的服务；推送走自有的通道。

---

## 4. 方案设计

### 4.1 总体架构

```
┌──────────────────────────┐         EasyTier         ┌──────────────────────────────┐
│ 手机 App（React Native） │◄────────────────────────►│ Ubuntu 主机（DSH 多实例）     │
│ ├ 会话 / 命令 / 审批      │                           │ ├ dsh-native-bridge（每实例）│
│ ├ 终端页（xterm.js）      │                           │ ├ 独立地址与 API 端口         │
│ └ 前台通知与事件补齐      │                           │ └ DSH Session / command / PTY│
└──────────────────────────┘                           └─────────────┬────────────────┘
                                                                    │
                                                         DSH 核心服务与 Credential 存储
```

- 数据面：每个 DSH profile 在 EasyTier 网卡地址上提供独立端口；手机可保存多个实例。私网源地址校验只是外围防护，最终权限由独立配对令牌和传输保护决定。
- 控制面：不依赖第三方总控；配对与鉴权由各 Host 插件自己做。不同实例令牌、事件序号与撤销状态绝不共用。
- 通知：前台运行/用户明确开启监控时，事件流提供低延迟本地通知；断线用事件游标补齐。Doze/长期待机与强制停止后的高可靠后台唤醒独立选型，首版不把 FGS 或 WebSocket 当成永久推送保证。

### 4.2 技术选型决定

**App 框架：React Native + Expo（TypeScript）**，Android 优先，iOS 同代码库后续。

理由（面向"不懂框架"的表述）：

1. **一套代码管安卓和苹果**：不用写两遍。当前只做安卓也成立，以后想上 iPhone 时不用重写。
2. **同类项目已在用且开源**：Harness Remote 的手机 App 就是 React Native + Expo（MIT，仓库里 `apps/android`、`apps/ios`、共享界面在 `packages/app-core`），能直接借鉴它的终端（xterm.js）、Markdown 渲染、连接与通知写法。
3. **和宿主插件同一种语言（TypeScript/JavaScript）**：前后端接口与数据结构可以共用一份类型定义，AI 协作和维护都更顺。
4. **是"原生软件"的观感**：RN 用系统原生组件和原生手势，不像 WebView 套壳。
5. **不选 Kotlin + Compose**：安卓原生体验最好，但只能做安卓，以后要 iOS 得全部重写。
6. **不选 Flutter**：同样能双端，但生态里没有可直接借鉴的 DSH 同类客户端代码（Harness Remote 是 RN），要多走弯路。

**宿主插件**：自研轻量 Cordis 插件（TypeScript），结构参考 AI-HUB 的 `lib/mobile/`（MIT）与 `dsh-zen-remote` 的网关/白名单写法（MIT），**不直接 fork AI-HUB 插件**（体量大、耦合多）。只做我们需要的接口，兼容 DSH 升级时只改这一层。

**终端**：宿主侧通过 DSH 的 `terminal` controller 建立 PTY，经 WebSocket 转发输入输出；App 端用 `@xterm/xterm` + `react-native-webview` 渲染终端页（与 Harness Remote 同款，业界常见）。其余界面全部原生组件。

**Markdown**：`markdown-it` 在 RN 里渲染（Harness Remote 即用此方案）。

**本地存储/令牌**：`expo-secure-store`（系统 Keychain/Keystore）。

**通知分层**：
- Android 首版：页面活跃时连接 Host 事件流、立即显示本地通知；可选的用户主动“监控中”模式使用合规 FGS，优雅断线重连。不得用 `dataSync` 常驻/开机广播承诺无限后台在线。
- 确保移动 OS 长期待机/杀进程后仍能唤醒的 P1：选型并实测 FCM 或 UnifiedPush。自托管 ntfy 仅是送达路径的一部分；还要验证手机侧 distributor/系统休眠行为。iOS 后续走 APNs。
- 通知状态以 Host 的事件序号/未决审批状态为准；重连先补齐再接实时事件，同事件只展示一次。

### 4.3 宿主插件 API（v0.1 已实现与后续计划）

前缀 `/api/companion/v1`。手机端请求使用独立 Host listener；非 loopback 监听要求 TLS，且只接受私网/overlay 源地址。`webServer` 是插件硬依赖，只承载 loopback 配对码路由；手机 API 除 loopback health 外均用 `Authorization: Bearer <设备令牌>`。`pairingPepperRef` 必须解析到由 Host 进程环境提供的稳定 32-byte hex secret，默认 ref 为 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`；密钥不写入 pairing record。`POST /pair` 要求客户端生成 32-byte 随机 `pairingNonce`；设备 token 由 Host ID、一次性配对码、nonce 和 pepper 确定性派生，Host 只保存 token 哈希与带 pepper 的 code hash。响应丢失时以原 code + nonce + deviceName 重试，恢复相同 token；其它 nonce 仍受一次性限制。配对 record v1→v2 迁移保留旧 SHA-256 consumed-code denylist 与旧有效期，避免升级重开已消费 code。

**M0-A 已实现**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | DSH Web `/pairing-code` | 仅 loopback；返回配对码、有效期、实例 ID、手机 listener 证书 SHA-256 指纹 |
| GET | 手机 API `/health` | 仅 loopback listener 提供 |
| POST | 手机 API `/pair` | 兑换一次性配对码 + 客户端随机 32-byte `pairingNonce`；同一 code/nonce/deviceName 可幂等重试并恢复同一 token |
| GET | `/instance` | 实例 ID、已配对设备摘要 |
| POST | `/pairing-code/rotate` | 已配对设备换发新配对码 |
| POST | `/devices/revoke` | 撤销当前设备 |
| GET | `/sessions` | DSH Session 摘要 |
| POST | `/session/new` | 创建 Session；可传 `sessionId`（客户端重试身份）、`cwd`、`agentPreset` |
| GET | `/commands?sessionId=` | 读取该 Session 的命令目录 |
| POST | `/session/send` | 单文本块输入；斜杠命令走 `commands.execute` 并返回 `commandId`，未知命令返回 404；普通文本走 `sessionController.prompt`。可传 UUID `requestId` 供重试去重，Host 按设备命名空间化 |
| GET | `/session/messages?sessionId=&throughSeq=&beforeSeq=&maxMessages=` | 固定 throughSeq cut 的有界倒序分页 |
| POST | `/session/stop` | 请求取消当前轮次 |

**M0-B 正在实现**

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET (SSE) | `/session/follow?sessionId=&maxMessages=` | DSH follow 快照 + cursor + 后续 durable event / assistant-stream；断开连接即取消 Host stream |
| GET | `/interactions?sessionId=` | 当前连接会话的手机审批/提问 waterfall 待答项 |
| POST | `/interactions/respond` | first-response-wins，回答一个 live approval 或 open question；没有手机在线时委托 DSH 后续 answerer |
| POST | `/question/answer` | 调 `userQuestions.answer(agent, callId, answer)` 回答已变为 `continued` 的 timed question |

配对码路径默认完整地址为 `http://127.0.0.1:<DSH Web 端口>/api/companion/v1/pairing-code`；DSH Web 自身若启用 TLS，则使用其配置的 HTTPS 地址。手机侧需先从 loopback 配对页面/二维码取得手机 listener 的指纹，再校验实际 TLS peer；只信任 `/pair` 响应里的指纹不足以防首次连接被中间人替换。

**M0-B 已完成的 Host 基础与待完成点**

- Host SSE route 调用 DSH `sessionController.follow({address, maxMessages, assistantStream:true}, signal)`；连接断开/插件关闭会 abort stream。快照携带 cut `cursor`，后续 durable event 带 `seq`；`session/messages` 支持 `throughSeq` 固定 cut 和 `beforeSeq` 倒查。
- 断线补齐由 App 完成：先重开 follow 得到快照 cut `C` 并缓存 `seq > C` 的 live events；以 `throughSeq=C` 倒分页直到覆盖本地已确认 cursor `A`，保留 `A < seq <= C` 的记录升序应用，再合并缓存 live events；按 `(instanceId, sessionId, seq)` 去重并检查 gap。`follow` 本身没有 `afterSeq` 参数。
- Host 已注册 `approval/request` 与 `user-questions/request` waterfall answerer：无活跃手机 Session stream 时直接 `next()`；有连接时将当前请求暴露在 `/interactions`，多个已配对设备由第一条有效回复认领；断开最后一条 Session stream 时待答项交回下一个 DSH answerer。
- 已挂起的 open question 由 `user-questions/request` waterfall 返回结构化答案；只有 projection 标记为 `continued` 的 timed question 才能经 `/question/answer` 调 `userQuestions.answer(agent, callId, answer)`。审批 audit event 不作为 HTTP 回答凭据。
- 待完成：移动端重连补页/去重状态机、两版真实 DSH runtime 端到端 waterfall 测试、Host 停止期间 answerer settle 验证；M0-C 再通过 `terminalController` 创建、列出、附件连接和关闭 PTY。
- 后续会话管理：rename、fork、model 选择、附件上传/下载需分别检视 DSH 对应接口，不进入当前 v0.1 API。

**内部依赖与参考**

- Session 与事件：`sessionController.events`、后续实时接入评估 `sessionController.follow`；历史事件带 `seq`，便于补齐与去重。
- 斜杠命令：DSH `commands.list` 与 `commands.execute`，未知命令不可降级为普通 prompt。
- 提问：DSH `userQuestions.answer(agent, callId, answer)` 回答仍挂起的问题，答案需按 question ID 完整提交；M0-B 需以 Session projection/`callId` 作为权威待答状态，并保留服务的 `REPLY_QUEUED` / `BAD_ANSWER` 行为。
- 审批：DSH `approval.request({ agent, toolName, callId?, reason?, signal? })` 先应用 Session policy，再运行 `approval/request` waterfall answerer，记录 `approval/asked` 与 `approval/decided`；只有 `allowed-once` 才授权，断连/取消结果需要保留 DSH 的 fail-closed 语义。
- 终端：DSH `terminalController`；不要把终端当作 Agent sandbox 权限。

### 4.4 App 页面与交互（首版）

1. **配对/连接页**：填 `http://<EasyTier IP>:<端口>` + 8 位配对码（或扫码），测试连接成功即保存。
2. **会话列表**：搜索、新建、点击进入；显示最近更新时间与运行状态。
3. **会话页**：
   - 消息区：用户/助手气泡、流式文本、工具调用卡片、思考折叠、代码块高亮、Markdown。
   - 审批/提问卡：按钮直接交互（允许/拒绝；选项/自定义回答）。
   - 输入栏：文本输入，输入 `/` 弹命令菜单（模糊过滤）；`+` 附件；模型选择；发送/停止/插话。
4. **终端页**：全屏或从会话页右上角打开；黑底 xterm 终端；工具栏：新建、断开、复制、粘贴、字号、关闭；多终端切换。
5. **设置页**：连接地址与配对管理、通知开关（完成/审批/提问）、主题、关于。
6. **通知**：点击通知回到对应会话；P1 在通知上直接「批准/拒绝/回答」。

交互风格参考 AI-HUB 的深/浅主题、消息卡片与底部输入行（用户喜欢 AI-HUB 的样子）。

### 4.5 通知设计细节

- **触发事件**：`turn/end`（completed / error / aborted）、`goal/change`（complete）、`approval/asked`、`question/asked`。去重：同一会话 5 秒内不重复（参考 AI-HUB 的去重思路）。
- **Android 首版**：
  - 前台优先订阅带 cursor 的 Host 事件流；运行时显示连接状态、本地通知权限和最后同步时间。
  - 若用户显式开启后台监控，使用与用途吻合的 Android FGS 类型和持续通知；断线有有界指数退避、网络变化重连。退出/强停、Doze 和系统 FGS 超时不能依赖这条连接兜底。
  - 高优先级审批/提问通知渠道；点击打开对应 Host 与 Session，再从 DSH 拉权威卡片。P1 推送需要的快捷回答仍只能调用 Host 官方 answer API。
  - 通知权限被关或 FGS 被系统收回时显示明确状态；不把“加入电池白名单”写成送达保证，也不绕过系统限制。
- **事件幂等/补齐**：Host 事件有 `(instanceId, sessionId, eventSeq)` 或稳定 event ID；App 重连时先取未读/未决列表，客户端按 ID 去重。凭据与会话原文不放到推送 payload。
- **P1 后台唤醒**：比较 FCM 与 UnifiedPush 的 Distributor 实际可用性；iOS 后续另接 APNs。服务端推送仅发匿名化的事件引用/分类，App 唤醒后再经配对 Host 取详情。

### 4.6 安全边界

- 默认只绑定配置指定的 EasyTier 网卡/地址；不把 `0.0.0.0` + 私网 IP 白名单当作认证。若出于兼容需绑定全网卡，必须再做严谨来源校验且保持设备令牌认证。
- 配对码一次性、短时有效、失败限速；有效码 HMAC 依赖独立于 pairing record 的稳定 pepper（默认仅回环的新安装可由宿主管理独立密钥文件，其他部署使用进程环境），设备 token 用同一 pepper 派生；环境 pepper 改变时 fail closed，避免轮换导致旧 consumed-code / token 状态失配。记录文件与进程环境/备份同时泄露时，8 位码仍可被离线枚举，HMAC 不构成整机凭据失陷防护。
- 二维码同时绑定 Host 实例 ID 与 TLS 证书/公钥指纹；不同 DSH profile 生成相互独立的令牌。
- **传输保护前移到 P0**：终端等效用户权限接口不可明文裸露在 overlay 上。使用 HTTPS/TLS 并通过配对指纹/固定信任验证，或在 Host/App 先完成有审查的等效应用层加密；P0 端到端测试确认错误指纹会拒绝。
- 终端以宿主 OS 用户身份运行，不受 Agent sandbox 限制 —— 手机配对等同授予主机用户级操作能力。首次打开须二次提示；撤销设备后拒绝后续 HTTP/WS，并清理该设备的开放连接。
- 不向手机提供任意系统设置/文件写入接口；附件上传/下载另列受限功能，不与基础配对混在一起。

### 4.7 里程碑（建议）

| 里程碑 | 内容 | 验收标准 |
| --- | --- | --- |
| M0-A Host 会话/命令桥 | 插件包骨架、实例身份/端口、受保护配对、commands.list/execute、会话列表/消息/发送；标准库 CLI 冒烟 | DSH 0.2.2 与 0.3.0 各自跑测试；同一个 slash 通过 `commands.execute` 执行，未识别命令不发送到模型 |
| M0-B Host 事件/交互 | durable cursor、重连补齐、取消、审批与 user-question 服务桥接 | 故障重连不漏/重复、approval/question 始终作用于正确实例与 Session |
| M0-C Host 终端 | 正式 terminalController、PTY 创建/附件、resize/close、吊销清理 | 在测试 Host 能运行普通 shell 命令；端到端 token、跨实例和撤销测试通过 |
| M1 原生 App 骨架 | Expo development build、连接多个 Host、配对页、会话列表/流式聊天、Markdown/工具卡、`/` 命令 | Android 真机可与两个 Host 实例分别对话并运行自定义命令 |
| M2 原生终端/交互 | xterm 页、复制/粘贴、多 PTY、审批/提问卡、停止/steer | 手机上的 PTY 输出/输入/resize 通过；撤销设备后后续访问被 Host 拒绝 |
| M3 通知 | Android notification channels、前台交互通知、事件恢复/去重、点击深链；分别测 Doze 和厂商后台策略 | 活跃/锁屏路径逐项记录真机结果；后台未可靠到达时明确标注为 best effort，不把 10 分钟结果泛化到长期待机 |
| M4 可靠推送与打磨 | 若 M3 验收证明有需要，接入 FCM 或可运行的 UnifiedPush；再做附件/主题/发布包/文档 | 在明确 Android/Distributor 条件下测真实到达；无推送服务也能正确恢复未读事件 |

### 4.8 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| DSH 0.3.0-rc.4 内部接口变动（AI-HUB 已因此踩坑 issue #150/#153） | 所有 DSH 调用集中在宿主插件；契约测试；升级 DSH 时只改插件 |
| React Native 前台服务/通知需原生模块 | 用 Expo prebuild + 社区成熟模块/自写 config plugin；先做 Android |
| xterm.js 在 RN WebView 内的键盘/输入法/滚动兼容 | 参考 Harness Remote 的实现；退路是 Termux 的 `terminal-emulator` 原生 view |
| 通知可靠性（无系统推送时依赖前台服务） | 引导电池白名单 + 重连；P1 增加 UnifiedPush/FCM/APNs |
| iOS 成本 | 先 Android；iOS 用同代码库 + APNs（需 $99/年账号与服务器） |
| 借鉴开源代码的许可 | AI-HUB 插件、zen-remote、Harness Remote 均为 MIT（保留声明），可参考；`dsh-pocket` 是 GPL-2.0，不直接拷贝其代码 |
| 安全暴露 | 仅 EasyTier 私网监听 + 私网源 IP 白名单 + 配对令牌 + 可撤销 |

---

## 5. 参考资源

**本地路径**

- AI-HUB 宿主插件仓库（克隆）：`/home/frog/ai_workspace/deepseek_workspace/aihub-source-check/repo`
  - 移动 API 契约：`docs/mobile-api-contract.md`
  - 斜杠命令执行：`lib/mobile/session-send.js:82`
  - 推送：`lib/mobile/push-notify.js`
- dsh-zen-remote（克隆）：`/home/frog/ai_workspace/deepseek_workspace/aihub-source-check/zen-remote`
  - 私网源 IP 放行：`lan-gate-server.cjs:647`
  - 终端白名单：`src/relay-access.ts:180`
  - 移动端面板入口：`src/client/sidebar-panels.ts`
- Harness Remote（克隆）：`/home/frog/ai_workspace/deepseek_workspace/aihub-source-check/remote-repo`
  - Android App 依赖：`apps/android/package.json`（React Native 0.86.2、Expo 57、@xterm/xterm 6.0.0、react-native-webview）
  - 共享界面：`packages/app-core/App.tsx`
- 已安装的 AI-HUB 插件：`/home/frog/.dsh-9292/profiles/dsh-9292/node_modules/dsh-mobile-plugin`
- DSH 实现 checkout：`/home/frog/ai_workspace/deepseek_workspace/dsh-030-rc4-9292/stage/`

**链接**

- issue #162（终端入口请求）：https://github.com/WNLUO/dsh-mobile-plugin/issues/162
- 相关兼容 issue：#150、#153
- EasyTier 快速组网（默认 `10.126.126.0/24`）：https://easytier.cn/guide/network/quick-networking.html
- zen-remote：https://github.com/KyoMio/dsh-zen-remote （MIT）
- Harness Remote：https://github.com/liguobao/ds-harness-remote （MIT）
- dsh-pocket：https://github.com/shaobeichen/dsh-pocket （GPL-2.0）

---

## 6. 待确认项

1. App / 项目的正式名字与包名（暂用 `dsh-native-client`）。
2. 手机平台：确认是否仅 Android（截图看是安卓）；iOS 是否列入后续。
3. 首版通知方案是否接受「Android 前台服务 + 本地通知」（无需 Google/推送服务器）；还是首版就要 FCM/UnifiedPush。
4. 是否接受 EasyTier 常驻（手机端需开启 EasyTier 才能连宿主）。
5. P0 清单是否遗漏（如多工作区、附件、Git）或需要砍掉哪些以加快首版。
