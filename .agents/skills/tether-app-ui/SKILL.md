---
name: tether-app-ui
description: >-
  React Native / Android UI invariants for Tether (dsh-native-client): brand
  icons, semantic status dots, DrawerModal symmetry and touch-lock prevention,
  Reanimated gestures, inverted FlatList performance, edge-to-edge/back-press,
  and feature boundaries. Use whenever modifying app/src/ screens, components,
  navigation, styles, or Android MainActivity/resources.
---

# Tether App UI, Animation & Anti-Freeze Invariants

## 1. 品牌图标、底栏与原生名同步
- 桌面图标与空会话 Logo 使用蓝鲸图标（`app/assets/icon.png`，主色 `#4D6BFE` 白底）。
- 侧栏抽屉左下角固定展示 `icon.png` + `Tether`，不重复显示设备名与回顶箭头。
- 修改 `app/app.json` 的 `name` 不会自动更新已有 `app/android/`，必须同步修改 `app/android/app/src/main/res/values/strings.xml` 的 `app_name`，打包后用 `aapt dump badging` 校验 `application-label:'Tether'`。

## 2. 矢量图标与语义状态唯一来源
- 优先使用 `app/src/components/DshIcon.tsx`（源自 `reverse-apk/recon/icons.json`）；禁止用 Emoji 或纯文字字符冒充界面图标。若用字体图标须确认 `.ttf` 已打入 `assets/fonts/` 并预加载。
- 头部、抽屉、最近对话与会话卡片统一使用 `resolveSessionStatus()` 与 `<StatusDot />`。
- 优先级：`needs-input`（黄 `theme.warning`）> `error`（红 `theme.danger`）> `running`（蓝脉冲 `theme.accent`）> `completed`（绿 `theme.success`）> `idle`（无）。禁止用绿点表示 `running`。

## 3. 连接态正交与即时反馈
- SSE、HTTP fallback 或流式输出正常收数时，隐藏 `连接中` / `重连中` 提示。
- `isDraft` 选模型存本地并在首条发送时下发；`toastBar` 层级高于浮层。
- `deriveTurnActivity()` 先检查 `streamingToolName` 再检查 `streamingText`。
- 未缓存旧会话加载时展示 `ChatSkeleton`；乐观发送队列在收到 SSE `user/message` 后再移除。

## 4. 侧栏抽屉对称与防锁死（重要）
- `DrawerModal` 中所有设备列表头必须严格对称（`展开箭头 · 状态点 · 设备名 [· 当前] · 延迟 ms + 信号格`），**禁止**仅在当前激活设备延迟后渲染额外操作按钮（如 `FolderPlus`）。
- 在 `newArchEnabled: true` 下，**禁止**在 `DrawerModal` 的高 `elevation` 覆盖层（`GestureDetector` 内）嵌套透明原生 `<Modal>`（如 `DirectoryPickerModal`），否则在 Android 上会拦截/锁死整页触摸事件。
- 右上角 `⋯` 菜单使用非原生 `AnchoredMenu`，禁用 `<Modal>` 避免状态栏变暗割裂。

## 5. 流畅度、手势、返回键与功能边界
- 侧栏、菜单、滑杆采用常驻挂载 + 原生驱动 / Reanimated worklet。`DrawerModal` 用单个 `SharedValue` + 单个 `Gesture.Pan()` 连续跟手拖拉；`ReasoningEffortSlider` 用纯水平 `translationX` 计算并配触觉反馈。
- 聊天列表用 `inverted` `FlatList`（保持 `removeClippedSubviews={false}`、`maintainVisibleContentPosition={{ minIndexForVisible: 0 }}`、`contentOffset.y > 220` 显示回底按钮），消息行必须 `React.memo`。
- `MainActivity.kt` 保持 `WindowCompat.setDecorFitsSystemWindows(window, false)` 透明状态栏/导航栏，对话页顶部安全区遮罩使用不透明 `theme.bg`。
- 维护子页返回栈；**禁止**在 `ChatScreen` 劫持 `hardwareBackPress`（Android 右侧边缘左滑返回手势）来打开左侧抽屉。
- 不保留「收藏」与「本机笔记」；对话页 `⋯` 不放「切换模型」；模型列表隐藏滚动条；默认发送方式（`排队`/`引导`）放设置页。
