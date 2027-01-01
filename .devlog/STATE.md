# Tether 0.2.8

- 收口 Remote 并发与请求生命周期边界：
  - `serveChannel` 分发前检查 `channel.closed || res.destroyed || res.writableEnded`，合包到达的已取消请求不再进入处理函数；`index.js` 的 `requestController` 创建时同步检查 `req.aborted / res.destroyed` 作为第二层保护。
  - `RemoteClient` 新增有界 `pendingCancels` 集合，并在 `streamChannel` 触发 `ondrain`（高水位回落或退出控制区饱和）时补发被拥塞延后的 `tether.cancel`，确保宿主订阅及时释放。
  - 宿主 SSE 流因队列溢出/超限被销毁时通过控制预留区立即向客户端发送 503/413 终止响应（客户端主动取消仍使用 `destroy(false)` 不重复回复），避免客户端空等 35s 看门狗。
- 正式包版本码为 12（v0.2.8），提供通用 APK、`arm64-v8a` APK 与宿主插件 ZIP 及各自 SHA-256 校验文件。
