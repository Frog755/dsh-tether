---
name: tether-host-protocol
description: >-
  Host-plugin compatibility, DSH 0.2.2/0.3.0 protocol constraints, 443 WSS
  reverse relay, channel latency measurement, SSE streaming, and Android
  SecureStore limits for Tether (dsh-native-client). Use whenever modifying
  host-plugin/, scripts/wss-relay-*, app/src/api/, sse.ts, or storage code.
---

# Tether Host Protocol, Relay & Streaming Rules

## 1. 双实例兼容与插件热重载
- `host-plugin/` 须同时兼容 DSH `0.2.2-rc.3`（`dsh-19292`）与 `0.3.0-rc.4`（`dsh-9292`）。
- 模型发现回退顺序：`sessionController.modelCatalog()` → `models/catalog` → `session/modelCatalog` → `llm.listModels()` + `llm.resolveModelInfo()`。
- 修改 `host-plugin/index.js` 后，重启**两个**服务：
  `systemctl --user restart dsh-web-9292.service dsh-web-19292.service`

## 2. 反向中继与渠道延迟
- 优先使用 443 WSS 二进制多路复用中继（`scripts/wss-relay-server.py` + `scripts/wss-relay-client.mjs`），而非 22 端口 `ssh -R`。
- 严禁修改 AI Hub 的 `/opt/dsh-relay` 或 `relay-direct.frog755.cc.cd`，严禁泄露隧道密钥或 token。
- 用户可见渠道标签保持厂商中立（`局域网` / `虚拟组网` / `服务器中转` / `公网隧道`），不出现 `GCE` 等云厂商名。
- `client.ping()` 必须先预热 keep-alive TLS 连接再测稳态 RTT，禁止伪造或拿冷握手冒充延迟。

## 3. DSH 0.3.0 数据与接口约束
- `sessionController.create()` 只接受 `workspaceId` 或 `cwd` **二选一**，禁止同时传入。
- 工作区「+ 对话」先进入本地草稿，发首条消息再落库；会话列表过滤 `blank: true` 与子代理会话（`origin === 'subagent'` / `parentSessionId`）。
- `/commands` 按需激活冷会话并合并 `sessionSkillCatalog`；前端 `+` 面板按「添加 / 指令 / 技能 (Skills)」全量展示。
- 过滤 `data.source.kind !== 'user'` 的注入 `user/message`（仅保留 `compact` / `schedule` 提示）；无标题回退与通知使用中文状态（`已完成` / `执行出错` / `已停止`），不暴露原始 `sessionId`。
- 推理强度严格跟随模型真实 `reasoningEfforts`（不支持则隐藏）；`/sessions`、`/workspaces` 支持 `?rev=` 条件刷新；`session/send` 随发 `modelSelection`。

## 4. SSE 与本地存储不变量
- 宿主 `session/follow` 保持 `socket.setNoDelay(true)`、`setTimeout(0)` 与 15s 双心跳。
- 客户端 `sse.ts` 保持 `xhr.timeout = 0`、35s 心跳看门狗、2 MiB XHR 轮换与 `AppState` 回前台恢复。
- 写入 Android `SecureStore` 的缓存按 UTF-8 字节数严格 `<= 1950`。
