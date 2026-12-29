# 安装宿主插件与构建安卓测试包指南

本文档说明如何：
1. 将 `host-plugin/`（`dsh-native-bridge`）接入你的 DSH 实例（支持 `0.2.2-rc.3` 和 `0.3.0-rc.4`）。
2. 将 `app/`（`com.frog755.dshnative`）打包为可安装的 Android APK。
3. 在手机上完成首轮验收并记录后续自定义修改需求。

---

## 一、宿主插件部署（DSH Host）

> 默认不会改动你现有的 AI-HUB profile。建议先在测试 profile 验证，确认无误后再接入主 profile。

全新安装如只需 DSH Remote 中继，安装 DSH Tether 一个插件并保持默认配置即可。在本机 `/tether` 的「DSH Remote」区域登录。以下步骤仅用于手动配置私网直连。已有实例请保留原配对密钥，详见[配置项参考](../host-plugin/README.md)。

### 1. 生成稳定的配对 pepper（每个 DSH profile 独立一份）

```bash
openssl rand -hex 32
```

把输出写入对应 DSH profile 的启动环境（例如 systemd `Environment=` 或启动脚本）：

```bash
export DSH_NATIVE_BRIDGE_PAIRING_PEPPER="<64位hex密钥>"
```

> 注意：不要把该密钥放进 pairing record 文件；运行期间更换 pepper 会导致桥接插件 fail closed，需保持长期稳定。

### 2. 为 EasyTier 私网地址准备 TLS 证书与私钥

非 loopback 监听强制要求 `tlsCertFile` 与 `tlsKeyFile`（TLSv1.2+），可用自签证书（包含 EasyTier IP 的 SAN），并将 SHA-256 指纹用于 App 配对时校验：

```bash
# 示例：为 EasyTier IP 10.126.126.8 生成 365 天自签证书
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
  -days 365 -nodes \
  -keyout bridge.key -out bridge.crt \
  -subj "/CN=dsh-native-bridge" \
  -addext "subjectAltName=IP:10.126.126.8"
```

### 3. 配置插件到 DSH profile

在目标 DSH profile 的 bundle patch 栈中加入 `host-plugin/`，并配置独立端口（双实例各用一个端口，如 `39841` 与 `39842`）：

```yaml
- insert:
    - id: dsh-native-bridge
      name: dsh-native-bridge
      config:
        instanceId: dsh-030-test
        listenHost: 10.126.126.8
        listenPort: 39841
        tlsCertFile: /path/to/bridge.crt
        tlsKeyFile: /path/to/bridge.key
```

### 4. 获取一次性 8 位配对码与 TLS 指纹

在 Ubuntu 宿主本机执行（替换为该实例实际的 DSH Web 端口）：

```bash
curl --fail --silent --show-error \
  'http://127.0.0.1:<DSH_WEB_PORT>/api/companion/v1/pairing-code'
```

返回值包含 `pairingCode`、`expiresAt`、`instanceId` 和 `certificatePin`。

---

## 二、构建 Android APK

当前开发机仅安装 OpenJDK 11，未安装 JDK 17 与 Android SDK。打包 APK 有两种方式：

### 方式 A：EAS 云端打包（最省事，无需本地 Android SDK）

```bash
cd app
npm install
npx eas-cli login
npx eas-cli build -p android --profile preview
```

完成后会生成一个直接下载安装的 `.apk` 链接（`eas.json` 中 `preview` 已配置 `buildType: "apk"`）。

### 方式 B：本地构建 Release/Debug APK

1. 安装 OpenJDK 17 与 Android SDK（`cmdline-tools`、`platforms;android-35`、`build-tools;35.0.0`），并设置 `JAVA_HOME`、`ANDROID_HOME`。
2. 执行：

```bash
cd app
npm install
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
```

产物位于：`app/android/app/build/outputs/apk/release/app-release.apk`。

> 注：如果使用自签 TLS 证书，Android 系统默认不信任自签 CA。首轮真机联调建议通过 Android「安装 CA 证书」导入或后续在 App 原生层接入 OkHttp `CertificatePinner` 校验 `certificatePin`。

---

## 三、手机测试验收清单

1. **配对与多实例**：通过 EasyTier IP + 端口 + 8 位配对码成功配对；再添加第二个 DSH 实例验证切换互不串扰。
2. **会话与流式聊天**：新建会话、发送消息、流式输出、展开思考过程、查看工具调用卡片、停止当前轮次。
3. **斜杠命令**：输入 `/` 弹出模糊匹配菜单，执行 `/compact` 等命令，验证未识别命令返回 404 不被当成普通消息发给模型。
4. **断线重连补齐**：对话中开关飞行模式，恢复后确认无消息丢失、无重复渲染。
5. **审批与提问**：触发工具审批与 user-question，验证按钮可响应且多设备首个回复生效。
6. **PTY 终端**：首次打开弹出宿主权限提示；新建多标签、执行命令、复制粘贴、调整字号、`CTRL`/`ESC`/`TAB`/方向键、关闭终端；撤销设备后确认后续请求被 401 拒绝。
7. **通知与锁屏**：授权通知权限后，测试前台/锁屏下完成、审批、提问通知与点击深链；观察并记录实际机型 Doze/后台表现。
