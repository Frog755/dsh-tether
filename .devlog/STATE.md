# Tether 0.2.6

- 修复内置 DSH Remote 大图片/文件发送超限与共享通道断开问题：按直连（12 MiB）与 Remote（4 MiB 加密帧）分设传输预算，在选图、失败草稿合并、发前与请求层校验最终序列化字节数；`streamChannel` 与 `Channel` 拒收单条超限消息时不再关闭共享通道。
- 修复滚动状态机边界条件：以真实 `onTouchStart` / `onTouchEnd` / `onTouchCancel` 生命周期持续暂停长按选词时的自动滚动并在长按结束后自动脱离跟随；修复键盘收起反向偏移的过期事件过滤方向；修复回底动画被触摸打断或超时后的状态卡死。
- 修复 `SelectableContainer` 嵌套层级：由普通 `View` 负责用户气泡圆角、边框与背景，内部 `SelectableContainer` 专职阻断倒置列表焦点跳屏。
- 正式包版本码为 10（v0.2.6），提供通用 APK、`arm64-v8a` APK 与宿主插件 ZIP 及各自 SHA-256 校验文件。
