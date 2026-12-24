# Tether（原 dsh-native-client）项目级规则

## 1. 正式品牌与内部标识边界
- **对外名称**：手机端 App 正式名称为 **Tether**；电脑端宿主插件正式名称为 **DSH Tether**。不得回退为 `DSH Native` 或 `AI-HUB` 占位文案。
- **内部标识锁定**：严禁随意修改 `dsh-native-bridge`、`dsh-native-client`、`com.frog755.dshnative`、`dshnative://`、`DSH_NATIVE_BRIDGE_PAIRING_PEPPER` 与 `~/.config/dsh-native-bridge/`，以免破坏已配对设备、二维码协议、凭据键或宿主 Profile。
- **品牌图标与底栏**：桌面图标与空会话 Logo 使用蓝鲸图标（`app/assets/icon.png`，主色 `#4D6BFE` 白底）；侧栏抽屉左下角固定展示 `icon.png` + `Tether`，不重复显示设备名与回顶箭头。
- **原生应用名同步**：修改 `app/app.json` 的 `name` 不会自动更新已有 `app/android/` 目录，必须同步修改 `app/android/app/src/main/res/values/strings.xml` 的 `app_name`，打包后用 `aapt dump badging` 校验 `application-label:'Tether'`。

## 2. Git 与打包交付工作流
- **分支策略**：默认直接在 `main` 开发、验证并提交；若在 worktree/分支开发，验证后必须 fast-forward 合并回 `main` 再从 `main` 打包，避免修改滞留在旁支。
- **提交前检查**：修改 `app/` 后运行 `npm run typecheck && npm test`；修改 `host-plugin/` 后运行 `npm test`（及必要的 host/contract 测试）。若在无 `node_modules` 的 worktree 临时软链运行 `tsc`，必须在 `trap` 中使用绝对路径清理，防止 `cd` 后残留软链。
- **禁止提交**：绝不提交 `reverse-apk/`、密钥、token、`.env`、`.key`、`.pem`、`.crt`、`base.apk`、`scripts/__pycache__/`。
- **APK 构建与安装**：除非用户明确要求，**不要通过 QQ 发送 APK**。使用 JDK 17（默认 JDK 11 会导致 AGP 8.6 失败）与本地 Android SDK 打包，并始终用 `adb -s "$TARGET"` 明确指定目标设备：
  ```bash
  export JAVA_HOME="$HOME/.local/share/jdk17"
  export ANDROID_HOME="$HOME/Android/Sdk"
  export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
  cd app/android
  # 仅安装真机 (rothko / 2407FRK8EC) 时加 -PreactNativeArchitectures=arm64-v8a
  # 同时安装真机与 x86_64 模拟器时省略该参数构建通用包
  ./gradlew assembleRelease
  adb -s "$TARGET" install -r app/build/outputs/apk/release/app-release.apk
  ```
- **打包后默认自动装机（无线调试优先）**：每次改完问题并编译好新 APK 后，**不要等待用户再次提醒**，默认立即自动查找无线调试设备（先检查 `adb devices -l` 中 `model:2407FRK8EC|device:rothko`；若未在线则尝试 `adb mdns services` 发现 `_adb-tls-connect._tcp` 并 `adb connect`）。只要检测到真机，直接执行 `adb -s "$TARGET" install -r` 覆盖安装（保留配对数据）并拉起 Tether；若确实未检测到真机在线再告知用户。（注意：破坏性压测/Monkey 仍仅限模拟器，不触碰真机。）
- **ABI 防护**：`arm64-v8a` 单架构包禁止装入 `x86_64` 模拟器（会崩溃）。安装后优先用 `install -r` 覆盖安装以保留配对数据。

## 3. 宿主兼容与网络协议
- **双实例兼容**：`host-plugin/` 须同时兼容 DSH `0.2.2-rc.3`（`dsh-19292`）与 `0.3.0-rc.4`（`dsh-9292`）。模型发现回退顺序：`sessionController.modelCatalog()` → `models/catalog` → `session/modelCatalog` → `llm.listModels()` + `llm.resolveModelInfo()`。
- **插件热重载**：修改 `host-plugin/index.js` 后，重启 **`dsh-web-9292.service` 与 `dsh-web-19292.service` 两个服务**。
- **反向中继与隔离**：优先使用 443 WSS 二进制多路复用中继（`scripts/wss-relay-server.py` + `scripts/wss-relay-client.mjs`），而非 22 端口 `ssh -R`。严禁修改 AI Hub 的 `/opt/dsh-relay` 或 `relay-direct.frog755.cc.cd`，严禁泄露隧道密钥或 token。
- **渠道文案与真实延迟**：用户可见渠道标签保持厂商中立（`局域网` / `虚拟组网` / `服务器中转` / `公网隧道`），不出现 `GCE` 等云厂商名。`client.ping()` 必须先预热 keep-alive TLS 连接再测稳态 RTT，禁止伪造或拿冷握手冒充延迟。
- **DSH 0.3.0 数据约束**：
  - `sessionController.create()` 只接受 `workspaceId` 或 `cwd` **二选一**，禁止同时传入。
  - 工作区「+ 对话」先进入本地草稿，发首条消息再落库；会话列表过滤 `blank: true` 与子代理会话（`origin === 'subagent'` / `parentSessionId`）。
  - `/commands` 按需激活冷会话并合并 `sessionSkillCatalog`；前端 `+` 面板按「添加 / 指令 / 技能 (Skills)」全量展示。
  - 过滤 `data.source.kind !== 'user'` 的注入 `user/message`（仅保留 `compact` / `schedule` 提示）；无标题回退与通知使用中文状态（`已完成` / `执行出错` / `已停止`），不暴露原始 `sessionId`。
  - 推理强度严格跟随模型真实 `reasoningEfforts`（不支持则隐藏）；`/sessions`、`/workspaces` 支持 `?rev=` 条件刷新；`session/send` 随发 `modelSelection`。
- **SSE 与存储**：宿主 `session/follow` 保持 `socket.setNoDelay(true)`、`setTimeout(0)` 与 15s 双心跳；客户端 `sse.ts` 保持 `xhr.timeout = 0`、35s 心跳看门狗、2 MiB XHR 轮换与 `AppState` 回前台恢复。写入 Android `SecureStore` 的缓存按 UTF-8 字节数严格 `<= 1950`。

## 4. App UI、动效与防卡死不变量
- **矢量图标体系**：优先使用 `app/src/components/DshIcon.tsx`（源自 `reverse-apk/recon/icons.json`）；禁止用 Emoji 或纯文字字符冒充界面图标。若用字体图标须确认 `.ttf` 已打入 `assets/fonts/` 并预加载。
- **语义状态唯一来源**：头部、抽屉、最近对话与会话卡片统一使用 `resolveSessionStatus()` 与 `<StatusDot />`。优先级：`needs-input`（黄 `theme.warning`）> `error`（红 `theme.danger`）> `running`（蓝脉冲 `theme.accent`）> `completed`（绿 `theme.success`）> `idle`（无）。禁止用绿点表示 `running`。
- **连接态正交与即时反馈**：SSE、HTTP fallback 或流式输出正常收数时，隐藏 `连接中` / `重连中` 提示。`isDraft` 选模型存本地并在首条发送时下发；`toastBar` 层级高于浮层；`deriveTurnActivity()` 先检查 `streamingToolName` 再检查 `streamingText`；未缓存旧会话加载时展示 `ChatSkeleton`；乐观发送队列在收到 SSE `user/message` 后再移除。
- **侧栏抽屉对称与防锁死（重要）**：
  - `DrawerModal` 中所有设备列表头必须严格对称（`展开箭头 · 状态点 · 设备名 [· 当前] · 延迟 ms + 信号格`），**禁止**仅在当前激活设备延迟后渲染额外操作按钮（如 `FolderPlus`）。
  - 在 `newArchEnabled: true` 下，**禁止**在 `DrawerModal` 的高 `elevation` 覆盖层（`GestureDetector` 内）嵌套透明原生 `<Modal>`（如 `DirectoryPickerModal`），否则在 Android 上会拦截/锁死整页触摸事件。
  - 右上角 `⋯` 菜单使用非原生 `AnchoredMenu`，禁用 `<Modal>` 避免状态栏变暗割裂。
- **流畅度与手势**：侧栏、菜单、滑杆采用常驻挂载 + 原生驱动 / Reanimated worklet。`DrawerModal` 用单个 `SharedValue` + 单个 `Gesture.Pan()` 连续跟手拖拉；`ReasoningEffortSlider` 用纯水平 `translationX` 计算并配触觉反馈。聊天列表用 `inverted` `FlatList`（保持 `removeClippedSubviews={false}`、`maintainVisibleContentPosition={{ minIndexForVisible: 0 }}`、`contentOffset.y > 220` 显示回底按钮），消息行必须 `React.memo`。
- **返回键与全面屏**：`MainActivity.kt` 保持 `WindowCompat.setDecorFitsSystemWindows(window, false)` 透明状态栏/导航栏，对话页顶部安全区遮罩使用不透明 `theme.bg`。维护子页返回栈；**禁止**在 `ChatScreen` 劫持 `hardwareBackPress`（Android 右侧边缘左滑返回手势）来打开左侧抽屉。
- **功能边界**：不保留「收藏」与「本机笔记」；对话页 `⋯` 不放「切换模型」；模型列表隐藏滚动条；默认发送方式（`排队`/`引导`）放设置页。
