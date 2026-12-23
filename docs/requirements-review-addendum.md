# 需求二次审查增补（2026-12-22）

此增补用于修订 [`requirements-and-design.md`](requirements-and-design.md)，不替换原需求全文。依据：用户确认的 9292 会话上下文、DSH 0.2.2/0.3.0 本地接口检视、AI-HUB `0.5.207` APK 静态检查，以及 Android Developers 公开文档。

## 最终建议

继续采用 **自有 Cordis Host 插件 + React Native/Expo 安卓优先 App**。AI-HUB 在两个 DSH 实例都能继续使用，不影响新 App；新 App 应把两个 profile 表示成两个独立连接目标和两套配对凭据。不要 fork AI-HUB 原生 App、提取其服务协议或实现细节；可借鉴的是它的产品层次：Host 侧只封装 DSH 会话/命令/终端能力，App 负责原生界面与系统通知。

## 已核实可共享的 DSH 基础能力

对 DSH `0.2.2-rc.3` 和目标 `0.3.0-rc.4` 分别核对本地 Host 服务声明：二者都有 `sessionController.events`/会话控制、`commands.list`/`commands.execute`、`terminalController` 的服务家族；命令必须直接调用 Host 的 `commands.execute`，不能把 `/foo` 包成普通模型消息。两版本的细节仍需契约测试（重点：分页/投影、取消、事件序号、TTY 上下行），不要把 0.3 的类型直接假装成 0.2 的类型。

## 方案必要修订

1. **通知不再以“WebSocket 保活=可靠锁屏推送”为假设。** 第一段使用前台用户明确开启的实时事件连接和本地通知，带 durable cursor、重连补齐、event-id 去重；它只承诺设备/系统允许连接时工作。P1 再为被 Doze、系统杀进程、重启后的可靠通知评估 FCM 或真实可用的 UnifiedPush 分发路径。
2. **不照抄样本的 `dataSync` 保活与开机拉起。** APK 清单将 `TaskKeepAliveService` 声明为 `dataSync` 并声明 Boot Receiver；DEX 还含 `onTimeout` 清理路径。Android 官方说明面向 API 35+ 的 `dataSync` 前台服务每 24 小时最多累计 6 小时、达到上限必须停止，且受限于从 `BOOT_COMPLETED` 启动前台服务；Doze 会暂停普通网络访问。不能以电池白名单或自动拉起承诺永久在线。
3. **App 支持多实例。** 每条连接记录独立 base URL、实例身份和配对令牌；同一 EasyTier IP 上各 DSH profile 配不同可配置 API 端口。通知深链必须同时带实例身份与 Session ID，禁止仅按 Session ID 在两实例间猜测路由。
4. **首版移动 API 聚焦、Host 侧最小权限。** 第一轮先验证配对、实例身份、命令目录/派发和会话读写；审批/提问接入正式 DSH answerer/service；终端独立成测试阶段，因为它是宿主用户级 PTY，不是 Agent sandbox。M0 分小步交付，避免一次实现全部 API 后才开始测。
5. **安全测试升级成阻断项。** 私网地址白名单只是外围减面，不是设备认证；配对码限时、一次使用、失败限速，token 单设备撤销；原始终端/审批流必须鉴权。清单未验证传输层；正式接入终端前需验证 EasyTier 之外的传输保护，避免仅把私网 IP 当信任。令牌仍放系统安全存储，日志不得输出令牌或会话正文。

## 验收改写建议

- **Host M0-A**：两个 DSH 版本分别能配对、读 Session、获取命令目录、经 Host `commands.execute` 执行已知测试命令；未知 `/command` 明确返回未识别，不落到模型消息。
- **Host M0-B**：会话历史分页、事件序号补齐、断线重连、实例隔离；模拟断线时不重复执行用户命令。
- **Host M0-C**：审批/提问事件与回答由 DSH 官方服务/上下文完成，正确关联 `sessionId + callId`。
- **Host M0-D**：PTY 经正式 `terminalController` 打通；附带用户身份提示、配对撤销与会话/终端关闭。
- **Android M1–M2**：无 Android SDK、无连接真机时仅报告可通过的 TypeScript/协议测试，不宣称已完成真机功能验收。
- **通知 M3**：注明设备 Android 版本、厂商、省电状态、电源/联网方式；分别测活动、锁屏 10 分钟、长时间待机、强停、重启。未通过的路径不能称“稳定推送”；FCM/UP 阶段另作实测。

## APK 审查记录

详见 [`apk-static-review.md`](apk-static-review.md)。样本版本是 AI-HUB `0.5.207`，项目分析与源码引用仍为宿主插件 `0.5.209`；两者差异不混同。
