# Tether 0.2.7

- 加固 Remote 队列拥塞与异常恢复：`streamChannel` 为 `tether.cancel` 与控制错误帧预留 256 KiB 独立配额并支持 `ondrain` 高水位背压；`RemoteClient` 遇到临时 `remote/queue-full` 不关闭共享通道，并发 SSE 不受影响；宿主 `serveChannel` 全面捕获回复与 `res.destroy()` 抛错，杜绝满队列 `unhandledRejection`。
- 失败消息附件恢复改为原子化合并：点击「追加到当前内容末尾」先用 `planAtomicAttachmentMerge` 完整校验预算与数量，超限时保留原失败消息与草稿不变并提示原因，不再丢失照片。
- 收口滚动状态机最后三处边界：`shouldAutoScrollOnContentSizeChange` 保持纯查询并通过 `evaluateContentSizeChange` 统一派发超时恢复副作用；触摸按下同步清理 `isMomentum` 防 Android 惯性中断卡死；长按选词激活 `selectionHold` 防被动 `offsetY=0` 滚动事件提前恢复自动跟随。
- 正式包版本码为 11（v0.2.7），提供通用 APK、`arm64-v8a` APK 与宿主插件 ZIP 及各自 SHA-256 校验文件。
