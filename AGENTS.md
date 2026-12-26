# Tether（dsh-native-client）项目级规则

## 1. 不可变边界（Always-On）
- **对外品牌**：手机端为 **Tether**，电脑端宿主插件为 **DSH Tether**；禁止回退为 `DSH Native` / `AI-HUB`。
- **内部标识锁定**：严禁改动 `dsh-native-bridge`、`dsh-native-client`、`com.frog755.dshnative`、`dshnative://`、`DSH_NATIVE_BRIDGE_PAIRING_PEPPER`、`~/.config/dsh-native-bridge/`。
- **禁止提交**：绝不提交 `reverse-apk/`、`base.apk`、`scripts/__pycache__/`、密钥、token、`.env` / `.key` / `.pem` / `.crt`。
- **禁止发 QQ**：除非用户明确要求，不要通过 QQ 发送 APK。
- **隔离边界**：严禁修改 AI Hub 的 `/opt/dsh-relay` 或 `relay-direct.frog755.cc.cd`。

## 2. 开发与交付不变量
- **分支策略**：默认在 `main` 开发、验证并提交；若在 worktree/分支开工，动代码前必须先检查主目录 `main` 的未提交改动与最新分支提交，发现 `main` 有更新或未提交功能时先与用户对齐基线；严禁基于落后于 `main` 的 worktree 直接打包并覆盖装机。
- **提交前检查**：改 `app/` 跑 `npm --prefix app run typecheck && npm --prefix app test`；改 `host-plugin/` 跑 `npm --prefix host-plugin test`。
- **默认自动装机**：编译出新 APK 后无需等用户提醒，自动查找无线调试真机（`model:2407FRK8EC|device:rothko`）执行 `adb -s "$TARGET" install -r` 覆盖安装并拉起；压测/Monkey 仅限模拟器。
- **ABI 防护**：`arm64-v8a` 单架构包禁止装入 `x86_64` 模拟器。
- **防原始日志轰炸**：查 `logcat`、`dumpsys gfxinfo`、`uiautomator` XML 或长构建日志时，先用脚本/管道过滤摘要（错误行、percentile 汇总、精简节点），禁止整段原始日志直接灌入上下文。

## 3. 按阶段按需加载 Skills（`.agents/skills/`）

> 涉及对应模块或阶段时，先读取对应 `SKILL.md` 再动手，勿凭记忆猜细节。

| 触发场景 | Skill 路径 |
|---|---|
| 打包 APK、JDK17/SDK、重加载宿主服务、模拟器 E2E/QA、无线 ADB 装机、网络连通性验证 | `.agents/skills/tether-android-verify-deploy/SKILL.md` |
| 修改 `host-plugin/`、DSH 0.2.2/0.3.0 协议兼容、443 WSS 中继、SSE/SecureStore 约束 | `.agents/skills/tether-host-protocol/SKILL.md` |
| 修改 `app/` UI、图标/状态点、DrawerModal 防锁死、Reanimated 手势、FlatList、返回键与全面屏 | `.agents/skills/tether-app-ui/SKILL.md` |
