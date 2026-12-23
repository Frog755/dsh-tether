# 0002. 架构路线：自研宿主插件 + 自研原生 App（AI-HUB 的路线 3）

- **决策标识**: AgDR-0002
- **创建时间**: 2026-12-22T11:58:00Z
- **决策主体**: lead（Agent，经用户授权）
- **决策状态**: accepted

---

## 核心决策断言 (Y-Statement)

> 面对 **AI-HUB 的移动 API 刻意不暴露 shell、其 App 闭源、而 zen-remote 等 Web 方案无法给原生推送与完全自控** 的现状，
> 我决定 **自研一个 DSH 宿主插件（仿 AI-HUB `/api/mobile/v1` 契约并补终端/事件接口）+ 自研原生 App**，
> 为了实现 **斜杠命令、终端、锁屏通知、EasyTier 直连全部可控，代码与协议自有且任意修改**，
> 接受 **开发与维护成本高于直接用现成方案、需自行适配 DSH 版本变化** 的代价。

---

## 方案选型权衡 (Options Considered)

| 候选方案 | 核心优势 (Pros) | 核心劣势与代价 (Cons / Trade-offs) |
|---|---|---|
| **方案 A: 自研宿主插件 + 自研原生 App（选中）** | 斜杠命令/终端/通知/连接全自控；AI-HUB 路线已验证；可借鉴 MIT 代码；不依赖第三方总控 | 工作量最大；要自己维护 DSH 适配层与推送 |
| 方案 B: 直接 fork / 扩展 AI-HUB 宿主插件，并等的它的 App 加终端 | 宿主侧几乎现成；原生推送现成 | App 闭源改不了；AI-HUB 插件体量大耦合高；终端需求已提 issue #162 但无排期 |
| 方案 C: 用 dsh-zen-remote 的 PWA（EasyTier 直连 + HTTPS 域名解决 Web Push） | 立刻可用；无需写 App | 不是原生 App；Web Push 需 HTTPS + 域名 + Caddy，稳定性不如原生推送；扩展受制于其架构 |
| 方案 D: fork ds-harness-remote（RN App）并加 DSH 斜杠命令 | 原生 App 工程现成；终端现成 | 需理解其自有协议栈；它已放弃 DSH 原生命令路径；与 AI-HUB 方案差异较大 |

---

## 决策依据与分析 (Rationale)

- 用户明确要求：要一个"像软件一样"的原生 App，且希望后续能任意修改；AI-HUB 的架构（宿主插件 + 原生 App）被验证能同时做好斜杠命令与原生推送。
- AI-HUB 宿主插件的移动 API 契约与斜杠命令派发（`commands.execute`）在 MIT 仓库中公开，可作为契约与实现参考；其 App 源码没有公开，无法直接改。
- 既有方案没有同时覆盖「EasyTier 直连 + 斜杠命令 + 终端 + 原生通知 + 可自改」：zen-remote 缺原生 App 且通知需 HTTPS；Harness Remote 缺 DSH 斜杠命令；AI-HUB 缺终端。
- 自研只做必要接口，DSH 升级时集中在宿主插件适配，长期成本可控。

---

## 影响面与后续动作 (Consequences)

- **积极影响**: 完全掌控客户端与协议；可在同一宿主插件上为 Android/iOS 两端供能。
- **消极影响与补偿机制**: 需要自己实现配对、流式、审批/提问、终端、通知；通过借鉴 MIT 开源实现与分阶段里程碑（M0–M4）降低风险；首版通知用 Android 前台服务 + 本地通知，后续再评估 FCM/UnifiedPush/APNs。
