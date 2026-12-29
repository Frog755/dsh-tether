# Tether & DSH Tether

**Tether** 是面向 **DSH (DeepSeek Harness)** 的开源原生手机伴侣客户端（Android / React Native）与配套宿主桥接插件（**DSH Tether**）。

无需把 DSH Web 直接暴露到公网：通过独立桥接监听、TLS 证书验证与一次性 8 位配对码，你可以用手机在 **局域网 / 虚拟组网（EasyTier）/ 服务器中转（443 WSS）/ 公网隧道（Cloudflare Tunnel）** 下随时连接电脑上的多个 DSH 实例，流畅对话、审批工具调用、查看文件与 Git Diff，以及直接操作远程 PTY 终端。

---

## 使用 DSH Remote 中继（可选）

如果没有公网地址，可以让电脑和手机主动连接 [DSH Remote](https://dsh.r2049.cn)。该功能默认关闭。继续使用原来的扫码配对、局域网、虚拟组网、自建 HTTPS 中转或公网隧道时，无需 DSH Remote 账号。

### 电脑端：只安装 DSH Tether

DSH Remote 的账号登录、设备登记和加密中继已内置在 **DSH Tether**，无需再安装 `ds-harness-remote`，也无需第三方插件授权。

1. 从 [Releases](https://github.com/Frog755/dsh-tether/releases/latest) 下载 `tether-v*-host-plugin.zip`，解压后安装其中的 `host-plugin/`（也可使用本仓库的同名目录）。完整依赖已随包提供，无需 `npm install`。
2. 在 DSH Web 打开「设置 → Tether 手机端」，或本机 `http://127.0.0.1:<DSH_WEB_PORT>/tether`。
3. 在直接显示的 **DSH Remote** 区域选择平台，点击授权链接在浏览器完成登录。页面显示「在线」后，即可在手机上连接。也支持官网一次性主机匹配码和邮箱密码。

全新实例使用默认本机监听时会自动生成配对密钥，无需手动设置环境变量。请单独备份[配对密钥文件](host-plugin/README.md)。既有实例升级时保留原配置和密钥。

Remote 需要电脑运行 Node.js **22.13+**。此电脑占用一个 Remote 设备名额；暂停后保留设备身份，恢复或重启无需重新配对。

**已安装两个插件的用户**：原 Remote 插件连接仍兼容，可继续使用原账号和 `stream tether/companion` 授权。改用 Tether 内置 Remote 时，首次会另外登记一台电脑，先确认账号有空余名额；手机给原电脑添加这条新线路并验证可用后，可停用旧 Remote 插件，并在官网移除旧登记。只用于 Tether 的新安装直接使用内置连接即可。

### 在手机上连接电脑

- **已有电脑**　打开「设置 → 设备 → 设备与网络线路」，在这台电脑下点「添加连接线路 → DSH Remote」。也可以选「手动输入地址」添加其他线路。
- **首次添加电脑**　在配对页点「通过 DSH Remote 登录」。扫码和粘贴链接仍然可用。

手机和电脑使用同一账号。选择登录平台，在浏览器中完成授权并返回 Tether，也可以使用邮箱和密码。选择在线电脑，输入电脑 `/tether` 显示的 **8 位数字配对码**。给已有电脑添加新线路时，Tether 会核对实例、原手机配对和已有证书指纹，随后撤销「Tether · 线路验证」这条临时配对。如果验证中途断网，请在电脑上检查并移除残留的临时配对。再次使用已保存的同一条 Remote 线路只需验证连通性。

### 选择线路

- **Remote 优先**　启用了 DSH Remote 的自动模式默认优先用它，包括从 0.2.1 升级的设备。重连仍失败时使用可用的备用线路。使用备用线路期间，前台每隔 30 秒至 5 分钟检查恢复情况。点「测速」可以立即再试。
- **延迟优先**　按手机实测响应时间选择，在相差 15 毫秒以内时保留当前线路。
- **手动优先级**　按自己排列的顺序连接。升级保留手动模式。主动添加或重新选用 Remote 会切到「Remote 优先」，可以随时改回。

设备卡片显示当前线路和最近一次切换原因。仅测试一条线路时不会改变当前选择。停用线路后它不再参与测速和切换。

### 协议与隐私

采用 [ds-harness-remote v1](https://github.com/liguobao/ds-harness-remote/blob/92d6850/docs/protocol.md) 的设备注册、账号授权、网关发现、Control WebSocket 中继和 Noise IK。首次连接依赖服务端提供的设备公钥，随后在两端固定公钥。服务商可见账号、设备信息、在线状态及流量元数据。Tether 配对码、请求、响应与事件均在加密通道内传输。登录密码和网页登录令牌不写入 Tether 存储，设备凭据和私钥保存在 DSH 凭据库及 Android SecureStore 中。

手机直接连接 Tether 内置 Remote；已有独立 Remote 插件的电脑仍可通过 `plugin.stream.v1` 访问已授权的 DSH Tether 端点。由 Tether 校验配对码和设备凭据，处理 `tether.request`、`tether.cancel` 和 `tether.data`。当前使用兼容的 Control Relay 路径，每条加密消息上限 4 MiB。手机工具的原生后台 MCP 连接仍需原有 HTTP(S) 通道。上游协议与依赖授权见 `host-plugin/remote/`。重建随包依赖可在 `scripts/remote-deps` 中执行 `npm ci && npm run build`。

## 核心优势

- **原生级移动交互体验**：基于 React Native + Reanimated 打造，支持流式 SSE 实时输出、模型切换、按模型能力动态显示的推理强度滑杆、工作区文件与 Git Diff 语法高亮，以及内置离线 xterm.js 的远程 PTY 终端。
- **多路线自动测速与无缝切换**：同一宿主同时支持 **局域网（LAN）**、**虚拟组网（EasyTier）**、**443 WSS 二进制多路复用中转** 与 **Cloudflare 隧道**，Wi-Fi 与蜂窝网络切换时按所选策略检查可用线路，无需重复配对。
- **宿主插件开箱即用**：`host-plugin/` 内置二维码生成器、控制台和中继所用的 Noise 依赖，免 `allowBuilds` 构建授权，同时兼容 DSH `0.2.2+` 与 `0.3.0+`。
- **日常极简操作，进阶交给 Agent**：本机 Web 控制台（`/tether`）只保留扫码配对、基础配置与设备撤销等高频操作；TLS 证书签发、虚拟组网、443 中转与 systemd 托管等细节配置，直接把内置提示词发给 DSH / AI Agent 即可全自动完成。
- **端到端安全设计**：非本机监听要求 TLS，8 位一次性配对码使用加盐 HMAC 校验，设备 Token 仅存 SHA-256 哈希，Web 控制台严格限定本机 loopback 访问，不暴露 DSH Web 原生入口。

---

## 界面预览

### DSH Tether Web 控制台（支持自动跟随浅色 / 深色模式）

| 浅色模式 | 深色模式 |
| :---: | :---: |
| ![DSH Tether Web Console Light](./docs/screenshots/web-console.png) | ![DSH Tether Web Console Dark](./docs/screenshots/web-console-dark.png) |

### Tether 手机端扫码配对

<p align="center">
  <img src="./docs/screenshots/app-pairing.png" alt="Tether Android Pairing Screen" width="280" />
</p>

---

## 仓库结构

```text
.
├── app/            # 手机端 App 源码（Tether，React Native + Expo + TypeScript）
├── host-plugin/    # DSH Web 端宿主桥接插件源码（DSH Tether / dsh-native-bridge，依赖随包提供）
├── scripts/        # 辅助部署脚本（证书初始化、二维码输出、443 WSS 中转、Cloudflare 隧道）
└── docs/           # 设计说明与安装验证文档
```

---

## 一、DSH Web 端插件（DSH Tether）安装与使用

### 1. 环境要求
- Node.js `>= 20`
- DSH `0.2.2+` 或 `0.3.0+`（插件同时兼容 DSH 0.2.x 与 0.3.x）
- 宿主插件 `host-plugin/` **无需额外安装 npm 依赖**，克隆即可直接加载。

### 2. 安装与挂载插件

推荐下载 Release 的 `tether-v*-host-plugin.zip` 并解压，内含 `host-plugin/`、初始化脚本与说明。只安装 **DSH Tether** 即包含 Remote 登录和连接能力。

也可克隆仓库到本机（或单独拷贝 `host-plugin/` 目录）：

```bash
git clone https://github.com/Frog755/dsh-tether.git
cd dsh-tether
```

#### 方式 A：快速初始化（推荐）
直接使用仓库自带的初始化脚本，一键生成配对 Pepper、自签名 TLS 证书与 `cordis.patch.yml`：

```bash
# 用法: ./scripts/setup-host-bridge.sh <实例ID> <局域网或虚拟组网IP> <桥接端口> [额外监听IP]
./scripts/setup-host-bridge.sh dsh-main 192.168.1.100 39841
```

脚本会在 `~/.config/dsh-native-bridge/<实例ID>/` 下生成：
- `bridge.env`（包含 32 字节随机 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`）
- `bridge.crt` / `bridge.key`（绑定 IP SAN 的自签名 TLS 证书）
- `cordis.patch.yml`（Cordis 插件叠加层配置）

公开 APK 不内置任何开发机的证书。使用自签名证书的旧连接可能需要重新配置信任。请为桥接地址配置与域名或 IP 匹配的有效证书链，或在手机上核实并安装自己管理的签发 CA。

然后加载环境变量并以 `--patch` 启动 DSH Web：

```bash
set -a && source ~/.config/dsh-native-bridge/dsh-main/bridge.env && set +a
dsh --patch ~/.config/dsh-native-bridge/dsh-main/cordis.patch.yml --host 127.0.0.1 --port 9292
```

#### 方式 B：直接交给 Agent 自动配置（最省心）
如果你不想手动处理证书、端口、EasyTier 虚拟组网、443 WSS 中转、Cloudflare 隧道或 systemd 托管，**直接把本仓库路径或下方提示词发给你的 DSH / AI Agent**，让 Agent 按 [`host-plugin/README.md`](./host-plugin/README.md) 完成全部细节配置即可：

> 请帮我安装并配置本机 DSH Tether（`host-plugin/`）插件：
> 1. 生成 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER` 与覆盖当前局域网/虚拟组网 IP 的自签名 TLS 证书；
> 2. 生成 `cordis.patch.yml` 并挂载到当前 DSH 服务，必要时配置 443 WSS 中转或 Cloudflare 隧道；
> 3. 重启 DSH 服务并验证 `http://127.0.0.1:<DSH端口>/tether` 可正常打开。

### 3. 使用 Web 端前端控制台（日常简单操作）

插件启动后，在电脑浏览器打开：

```text
http://127.0.0.1:<DSH_WEB_PORT>/tether
```

> 若插件作为 DSH Profile Bundle 安装，也会自动出现在 DSH Web 的 **设置 → Tether 手机端** 以及侧边栏底部快捷图标中。

Web 控制台专为日常简单操作设计（仅限本机 loopback 访问）：
- **扫码配对**：实时展示包含多路线与 TLS 证书指纹的配对二维码，支持一键复制配对链接、8 位配对码以及手动刷新配对码。
- **基础配置**：可按需设置设备显示名称、配对码有效期（1–10 分钟）和可选的公网中转 HTTPS 地址，保存后立即生效。
- **已配对设备管理**：查看所有已配对手机，支持一键撤销单个设备的访问权限。
- **进阶配置入口**：内置「复制给 Agent 的配置提示词」，复杂网络拓扑直接交给 Agent 处理。

---

## 二、手机端 App（Tether）下载、安装与使用

### 1. 下载与安装
1. 前往本仓库的 **[GitHub Releases](https://github.com/Frog755/dsh-tether/releases/latest)** 页面。
2. 下载最新的 Android 安装包 `tether-v*-android.apk`（通用包）。仅用于 ARM64 真机时，可下载较小的 `tether-v*-arm64-v8a.apk`。
3. 下载同名的 `.apk.sha256` 文件校验安装包。例如，在两个文件所在的目录运行 `sha256sum -c tether-v0.2.4-android.apk.sha256`。v0.2.4 沿用 v0.2.3 的 Android Debug 签名，供测试使用。仅从本仓库下载。签名相同可覆盖安装，签名冲突时请先备份数据。

**已有电脑重新登录 Remote**。在「设置 → 设备 → 设备与网络线路」打开原电脑的「添加连接线路 → DSH Remote」。若凭据刷新失败，用电脑上的同一账号登录。浏览器完成授权后切回 Tether。若提示「恢复设备授权 (404)」，确认账号一致后点「重新登记本机 → 继续登记」，再授权一次。选择对应电脑并完成线路验证，看到「当前线路：DSH Remote」和延迟即表示连通。无需卸载或解绑。

### 2. 扫码配对与开始使用
1. 确保电脑端 DSH 与 **DSH Tether** 插件已启动，并在电脑浏览器打开 `http://127.0.0.1:<DSH_WEB_PORT>/tether`。
2. 打开手机上的 **Tether** App：
   - 点击 **「扫码配对」**，扫描电脑屏幕上的二维码即可自动完成地址、TLS 证书指纹、多路线与一次性配对码交换；
   - 或者在电脑端点击「复制配对链接」，在 App 中粘贴配对链接 / 手动输入主机地址与 8 位配对码。
3. 配对成功后即可使用：
   - **多宿主与多路线自动切换**：支持绑定多个 DSH 实例，在局域网、虚拟组网、服务器中转、公网隧道之间测速与自动切换。
   - **完整对话与推理控制**：实时 SSE 流式输出、模型切换、按模型能力动态显示推理强度滑杆、斜杠指令与 Skills 面板、图片/文件附件。
   - **工具审批与交互提问**：实时接收并响应 DSH 工具审批请求与多选/自由输入问题。
   - **工作区、文件与终端**：浏览工作区文件与 Git Diff，直接开启与操作远程 PTY 终端。

手机工具访问默认关闭。如需让已配对的宿主操作手机，请在「设置 → 高级 → 手机远程访问」中手动开启，按需授予通知与文件权限。新配置默认逐次确认，已有明确设置会保留。

### 3. 从源码自行构建 APK（可选）

使用 Node.js 22.13+、JDK 17、Android SDK 35 和 NDK 26.1.10909125。仓库已包含定制的 Android 工程，直接运行 Gradle。重新生成原生工程会覆盖窗口、通知和手机工具模块。

```bash
cd app
npm ci

export JAVA_HOME="/path/to/jdk17"
export ANDROID_HOME="$HOME/Android/Sdk"
cd android
./gradlew assembleRelease
# 同时生成通用包与各 ABI 安装包可使用 ./gradlew assembleRelease -PtetherSplitApks
# 输出路径: app/android/app/build/outputs/apk/release/app-release.apk
```

---

## 三、安全机制

- **TLS 证书验证**：非本机监听强制要求 TLS，配对二维码内嵌证书 SHA-256 指纹，Android 使用系统及用户信任的证书颁发机构验证连接。二维码中的指纹不能替代系统信任，也不提供原生证书固定。
- **一次性配对码与 Pepper HMAC**：8 位配对码仅可使用一次并带过期时间，宿主仅持久化加盐 HMAC 摘要，不落盘明文配对码。
- **Token 哈希存储**：设备 Bearer Token 在宿主侧仅保存 SHA-256 哈希，支持按设备随时撤销。
- **控制面仅限本机**：`/tether` 控制台、配对码读取与设备撤销接口均严格校验 loopback 来源，不对外网暴露。

---

## 四、开发与测试

```bash
# 插件单元测试
npm --prefix host-plugin test

# App 类型检查与单元测试
npm --prefix app run typecheck
npm --prefix app test
```

## License

[MIT](./LICENSE)
