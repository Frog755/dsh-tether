# DSH Tether (`dsh-native-bridge`) — Host Plugin

DSH Tether 是为 **Tether** 手机端 App 提供安全通信能力的 DSH 宿主桥接插件。它在独立端口监听手机端请求，不影响 DSH 原有 Web 服务，并在 DSH Web 上提供本机专用的前端控制台界面。

- **无需额外安装 npm 依赖**：内置二维码 SVG 生成器、前端控制台和中继所用的 Noise 依赖，克隆后即可直接加载。
- **多路线自动协同**：原生整合局域网（LAN）、EasyTier 虚拟组网、443 WSS 反向中转与 Cloudflare 隧道，二维码一次配对即可多网络无缝切换。
- **安全隔离**：非本机监听要求 TLS，手机端需信任宿主证书链、一次性 Pepper HMAC 配对码、SHA-256 Token 哈希与 loopback 专用控制面。
- **双版本兼容**：同时兼容 DSH `0.2.2+` 与 `0.3.0+`。

![DSH Tether Web Console](https://raw.githubusercontent.com/Frog755/dsh-tether/main/host-plugin/screenshots/web-console.png)

---

## 1. Web 前端控制台（给用户日常简单操作）

插件启动后，在宿主电脑浏览器打开：

```text
http://127.0.0.1:<DSH_WEB_PORT>/tether
```

（若作为 DSH Profile Bundle 安装，`client.js` 还会自动在 DSH Web 的 **设置 → Tether 手机端** 与侧边栏底部挂载快捷入口。）

Web 控制台只保留用户最常使用的基础操作（全部接口严格限制 loopback 访问）：
- **扫码配对**：直接展示可扫码的 SVG 二维码（内含多路线与 TLS 指纹）、8 位配对码倒计时、一键刷新配对码与复制配对链接。
- **基础配置**：设置设备显示名称、配对码有效期（1 / 3 / 5 / 10 分钟）、可选的公网中转 HTTPS 地址，保存后立即生效并持久化。
- **内置 DSH Remote**：只安装本插件即可。使用 Node.js 22.13+，在本机 `/tether` 的 **DSH Remote** 区域选择平台并在浏览器授权，或使用官网主机匹配码、邮箱密码。显示「在线」后，手机登录同一账号，选择电脑并输入 8 位配对码。无需另装 `ds-harness-remote` 或配置第三方插件授权。手机已有电脑可点「添加连接线路 → DSH Remote」。已有独立 Remote 插件的连接保持兼容；迁移步骤见[项目说明](https://github.com/Frog755/dsh-tether#使用-dsh-remote-中继可选)。
- **已配对设备管理**：查看已配对手机列表，随时一键撤销设备权限。

---

## 2. 进阶网络与证书配置（直接交给 Agent）

TLS 证书生成、IP SAN 绑定、多网卡监听（如局域网 + EasyTier）、443 WSS 反向中转、Cloudflare Quick Tunnel、systemd 服务环境变量管理等细节配置，**不需要用户手动逐项编写**——直接让 DSH / AI Agent 读取本文档和 `../scripts/` 脚本代为完成即可。

可直接发给 Agent 的提示词示例：

> 请帮我配置 DSH Tether (`host-plugin/`) 插件：
> 1. 使用 `scripts/setup-host-bridge.sh` 为当前 DSH 实例生成 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`、自签名 TLS 证书（包含当前局域网 IP 和可选的 EasyTier IP）以及 `cordis.patch.yml`；
> 2. 如需公网访问，按需配置 `scripts/wss-relay-client.mjs`（443 WSS 中转）或 `scripts/run-cf-tunnel.sh`（Cloudflare Tunnel）；
> 3. 重启 DSH 服务并检查 `http://127.0.0.1:<DSH_WEB_PORT>/tether` 与 `/api/companion/v1/web/status` 正常返回。

---

## 3. 配置项参考（供 Agent 与高级用户查阅）

在 `cordis.patch.yml` 中配置插件参数：

```yaml
- insert:
    - id: dsh-native-bridge
      name: /absolute/path/to/host-plugin/index.js
      config:
        instanceId: dsh-main
        listenHost: 192.168.1.100
        extraListenHosts:
          - 10.91.91.10
        listenPort: 39841
        tlsCertFile: /home/user/.config/dsh-native-bridge/dsh-main/bridge.crt
        tlsKeyFile: /home/user/.config/dsh-native-bridge/dsh-main/bridge.key
        relayUrl: https://bridge.example.com
        tunnelUrlFile: /home/user/.config/dsh-native-bridge/dsh-main/tunnel.url
```

- `instanceId`: 每个 DSH Profile 唯一且稳定的实例标识；留空会在首次启动时自动生成并持久化。
- `listenHost`: 主监听 IPv4/IPv6 地址（如局域网 IP 或 EasyTier 虚拟 IP）。非 loopback 监听强制要求 TLS。
- `extraListenHosts`: 可选的额外内网/虚拟组网监听 IP 列表（同端口监听）。
- `listenPort`: 独立手机桥接端口（默认 `39841`）；同一台机器的多个 DSH 实例须使用不同端口。
- `tlsCertFile` / `tlsKeyFile`: PEM 证书链与私钥路径；非 loopback 监听必填。私钥不会离开宿主，仅向手机端公开 SHA-256 指纹。
- `relayUrl` / `relayUrlFile`: 可选的静态或文件动态公网中转 HTTPS 地址（亦可在 Web 控制台的基础配置中直接覆盖）。
- `tunnelUrlFile`: 可选的公网隧道地址文件（如 Cloudflare Quick Tunnel 输出的 `tunnel.url`）。
- `pairingCode`: 可选的初始 8 位配对码；留空自动生成。
- `pairingPepperRef` 指定进程环境变量名，默认 `DSH_NATIVE_BRIDGE_PAIRING_PEPPER`。全新实例仅监听本机且未配置默认密钥时，自动生成 32 字节随机密钥，独立保存在 `~/.config/dsh-native-bridge/peppers/<指纹>.key`。请限制文件访问权限，备份并妥善保管。丢失或更换密钥会阻止启动。
- 自定义引用、原环境变量部署和非本机监听仍须在进程环境提供 64 位十六进制密钥。若从自动管理改为直连部署，请先把该实例原密钥文件的内容作为环境变量提供，保持实例 ID 不变。请勿为已有实例重新生成密钥。
- `pairingCodeTtlMs`: 一次性配对码有效期（30,000–600,000 ms，默认 300,000）。
- `routePrefix`: HTTP API 前缀（默认 `/api/companion/v1`）。

---

## 4. 路由总览

### DSH Web 本机专用路由（仅 loopback 可访问）
- `GET /tether` / `GET <routePrefix>/ui`: DSH Tether Web 控制台页面
- `GET <routePrefix>/pairing-code`: 获取当前配对码、多路线与 `pairUri`
- `GET <routePrefix>/web/status`: 获取控制台状态、二维码 SVG、路线、设备列表与基础配置
- `POST <routePrefix>/web/pairing-code/rotate`: 立即轮换新的 8 位配对码
- `POST <routePrefix>/web/remote` 管理内置中继的登录、暂停和恢复
- `POST <routePrefix>/web/config`: 更新基础配置（`displayName` / `pairingCodeTtlMs` / `relayUrl`）
- `POST <routePrefix>/web/devices/revoke`: 撤销指定 `deviceId` 的访问权限

### 手机端独立桥接路由（`listenHost:listenPort`，除 `/pair` 与本机 `/health` 外均需 Bearer Token）
- `GET /health`（仅 loopback）、`POST /pair`、`GET /instance`、`POST /pairing-code/rotate`、`POST /devices/revoke`
- `GET /sessions`、`POST /session/new`、`GET /commands`、`POST /session/send`、`GET /session/follow`（SSE）、`GET /session/messages`、`POST /session/stop`
- `GET /workspaces`、`POST /workspaces`、`PATCH /workspaces`、`DELETE /workspaces`、`GET /models`、`GET /files`、`GET /file`、`GET /git/status`、`GET /git/diff`
- `GET /interactions`、`POST /interactions/respond`、`POST /question/answer`
- `GET /terminals`、`GET /terminal/env`、`POST /terminal/new`、`POST /terminal/rename`、`POST /terminal/close`、`GET /terminal/follow`（SSE）、`POST /terminal/input`

---

## 5. 本地测试

```bash
npm test
npm run test:host
DSH_022_STAGE=/path/to/dsh-0.2.2-stage DSH_030_STAGE=/path/to/dsh-0.3.0-stage npm run test:contracts
```
