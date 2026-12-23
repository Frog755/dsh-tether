# AI-HUB APK 静态复核与自研取舍

- **对象**：用户提供的 `base.apk`；只读静态检查，未安装或执行 APK。
- **SHA-256**：`22279971de9f0c9c9f7cb265dbbe5629265e589b5e28e21781e32e9084294872`
- **清单身份**：`com.dsh.mobile`，versionName `0.5.207` / versionCode `628`；minSdk `24`，targetSdk `37`。
- **签名格式**：存在 APK v1/v2/v3 签名块。该事实只描述封装状态，不等于对签名主体作任何认证结论。
- **分析边界**：读取 Android Manifest 与 DEX 结构/少量生命周期方法，不还原、发布整包源码；不运行 APK，不把包内地址、凭据或用户数据写入报告。AI-HUB 宿主插件源码可见，而 App 源码不随 APK 提供。APK 与当前已安装的 `dsh-mobile-plugin` `0.5.209` 也不是同一个版本配对，因此下面关于 App 的观察只针对这个 `0.5.207` 样本。

## 观察到的事实

1. **它确实是 RN 原生 App，而非简单 PWA 外壳**：主 Activity 是 `MainActivity`；包内有 45.9 MB 的 `assets/index.android.bundle`、两份 DEX 和 Android 原生库。Manifest 还声明相机、媒体、文件选择、播放等集成。
2. **App 有独立的 Android 服务层**：`TaskKeepAliveService` 与 `DSHUploadService` 注册成 `dataSync` 前台服务；`MediaPlaybackService` 单独注册为 `mediaPlayback`。服务本身未导出。桌面清单还声明一个响应启动/更新广播的 Boot Receiver。
3. **监控并非“永久 WebSocket 就能发通知”这么简单**：保活服务包含通知管理、网络变化回调、请求/外发队列等 native 代码；所检查的 `TaskKeepAliveService` 请求路径使用 `HttpURLConnection`。这说明服务隔离、事件去重、离线队列/重试等才是可参考的职责拆分；不能据此推断 AI-HUB 的所有会话实时流都使用 HTTP 轮询。
4. **服务按平台回调处理额度用尽**：该样本包含 `onTimeout(int,int)`；其路径停止监控并清理监控配置。`onTaskRemoved` 有按现存配置再启动服务的分支，但这不构成系统一定会允许重新启动的证明。
5. **当前用户的两个 DSH 实例应作为两个 Host 目标处理**：App 端以连接条目保存实例地址和独立配对身份；不要把某个全局地址、session ID 或令牌当成跨实例唯一值。两实例在同一 EasyTier IP 上运行时需要各自不同、明确配置的端口。

## 对本项目的实质修订

- **保留** React Native + Expo、其余页面用原生控件、自研轻量 Host 插件、通过 DSH `commands.execute` 派发 `/command` 的总体路线。样本确认 RN 路线有现实依据；命令、审批、Session、终端仍应调用 DSH 服务，不复制闭源 App 的内部协议或 native 源码。
- **通知采用分层保证**：活动时的 App 连接/本地通知是实时便利路径；高可靠后台唤醒需要单独评估系统推送（FCM 或 UnifiedPush）。单靠常驻服务、加电池白名单或 WebSocket，均不能作为跨设备/Doze/进程退出的强保证。审批和提问可以在通知只承载最少元信息，点开 App 后再重新向 Host 取权威状态。
- **保活不无条件随开机启动**：样本中的 boot receiver 与 `dataSync` FGS 提醒我们不能照搬早期 Android 方案。新版系统会收紧数据同步服务的后台时限/启动条件，M3 必须以实际目标 Android 版本真机验收；首版不承诺被系统停止、强停或重启后仍能通知。
- **终端能力单独开权限边界**：App 调用宿主 PTY controller，权限等同当前 DSH 主机用户，不等同于 Agent sandbox；配对吊销应阻断后续请求并清理对应连接。点击通知的“批准/回答”也只能调用 DSH 的正式 approval/question 接口，不能由 App 自行捏造状态。
- **缩减可维护面**：本 APK 约 57 MB 压缩体积，含 45.9 MB JS bundle 与多组原生库。它是复杂成品，不是最小模板；新 App 仅引入首版要用的依赖与原生模块，不照搬其打包规模。

## Android 平台交叉验证

- [前台服务类型和变更限制](https://developer.android.com/develop/background-work/services/fgs/changes)：target API 35+ 时，`dataSync` FGS 有后台运行时限，并且从 `BOOT_COMPLETED` 启动服务受限制。
- [前台服务超时行为](https://developer.android.com/develop/background-work/services/fgs/timeout)：`dataSync`（以及 Android 15 起的 `mediaProcessing`）每 24 小时最多运行 6 小时；达到期限时系统调用 `Service.onTimeout(int,int)`。
- [Doze 与 App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)：Doze 会暂停普通网络访问；Google 文档建议有持续消息需求时优先考虑 FCM。

## 仍未验证

- 没有在真机/模拟器上运行样本，也没有抓取运行时网络；Manifest 和 DEX 静态迹象不能证明具体线上行为或不同 Android OEM 的成功率。
- 未检查服务端 APNs/FCM/ntfy 的运营配置、分发可靠性或后台 SLA。
- 未对 App source map/完整 bundle 做复原；没有必要为本项目复制闭源 App。
