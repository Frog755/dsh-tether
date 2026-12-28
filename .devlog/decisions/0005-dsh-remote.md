# 0005. DSH Remote 作为可选加密中继

- 决策状态为 accepted，日期为 2026-12-28。

## 核心决策断言 (Y-Statement)

> 面对 **没有公网地址且希望继续使用 Tether 的用户**，
> 我决定 **让插件和 App 共享 DSH Remote v1 的设备身份、Control Relay 和 Noise IK 实现**，
> 为了实现 **无需公开监听端口即可沿用 Tether 配对、鉴权和流式接口**，
> 接受 **两端必须运行 Tether、服务商可见流量元数据且单条消息受协议长度限制**。

原有自建 HTTP(S) 路线保持独立。中继将请求交给手机路由表，无法访问本机控制台或转发任意网址。普通二维码不触发账号登记。仅按 URL 配置反向代理无法完成上游协议的密钥验证与握手。完全迁移到上游 Typert 业务接口则会失去现有的 DSH 版本兼容和 Tether 专属接口。

依据为 ds-harness-remote 92d6850 的 docs/protocol.md 第 8 至 16 节、packages/protocol 互操作向量和 apps/server 实测。
