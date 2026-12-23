# 0001. App 框架选型：React Native + Expo（TypeScript）

- **决策标识**: AgDR-0001
- **创建时间**: 2026-12-22T11:58:00Z
- **决策主体**: lead（Agent，经用户授权）
- **决策状态**: accepted

---

## 核心决策断言 (Y-Statement)

> 面对 **用户要自研原生 DSH 手机客户端、当前只做安卓但以后可能要 iOS、且生态里有同类的 MIT 开源 React Native 实现可供借鉴** 的场景，
> 我决定 **采用 React Native + Expo（TypeScript）作为 App 框架**，
> 为了实现 **单代码库覆盖 Android/iOS、与 TypeScript 宿主插件共用一套语言与类型、直接借鉴 ds-harness-remote（MIT）的终端/Markdown/通知实现**，
> 接受 **部分能力（前台服务通知、xterm.js 终端）需要原生模块或 WebView 组件、原生手感略逊于 Kotlin + Compose** 的代价。

---

## 方案选型权衡 (Options Considered)

| 候选方案 | 核心优势 (Pros) | 核心劣势与代价 (Cons / Trade-offs) |
|---|---|---|
| **方案 A: React Native + Expo (TypeScript)（选中）** | 一套代码 Android+iOS；与宿主插件同为 TS；可直接参考 ds-harness-remote（MIT，RN/Expo）的工程结构、xterm.js 终端、markdown-it、通知；原生组件非 WebView 套壳 | 前台服务/通知要原生模块；终端页要 WebView 包 xterm.js；手感不如纯原生 |
| 方案 B: Kotlin + Jetpack Compose | 安卓原生体验最好；系统 API（前台服务、通知动作）最直接 | 仅安卓；以后要 iOS 要全部重写；无可借鉴的 DSH 同类 RN/Kotlin 客户端 |
| 方案 C: Flutter | 一套代码双端，渲染性能好 | 生态里没有可直接借鉴的 DSH 同类客户端（Harness Remote 是 RN）；Dart 与 TS 宿主插件不同语言 |

---

## 决策依据与分析 (Rationale)

- 用户明确表示不懂框架，由我选一个最合适的；目标是尽快拿到一个能长期由 AI 协助维护的 App。
- `ds-harness-remote` 的 Android/iOS App 就是 React Native 0.86.2 + Expo 57，界面在 `packages/app-core`，终端用 `@xterm/xterm` + `react-native-webview`，Markdown 用 `markdown-it`——这几乎就是我们要做的客户端形态，可以合法（MIT）借鉴大量做法。
- 宿主插件用 TypeScript/Node，App 同语言便于共享接口类型定义、协议文档与测试数据。
- RN 使用原生组件渲染，满足"像一个软件而不是套壳网页"的目标；唯一的 WebView 是终端显示页，业界通行。

---

## 影响面与后续动作 (Consequences)

- **积极影响**: 单代码库双端；借鉴开源实现缩短开发周期；与宿主插件同语言。
- **消极影响与补偿机制**: 原生模块（前台服务/通知、可能的 WebView 终端键盘适配）需要额外开发；首版只做 Android，iOS 留待后续（需 Apple 开发者账号与 APNs）。
