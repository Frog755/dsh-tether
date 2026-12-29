// Self-contained DSH Tether Web Console UI (no bundler required).
// Served on loopback by the DSH webServer at /tether and <routePrefix>/ui.

import { consoleStyles } from './web/styles.js'

export function renderTetherWebUiHtml({ apiPrefix = '/api/companion/v1' } = {}) {
  const safePrefix = String(apiPrefix || '/api/companion/v1').replace(/\/$/, '')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DSH Tether 控制台</title>
  <style>
    [hidden] { display: none !important; }
    :root {
      color-scheme: light dark;
      --bg: #f6f8fc;
      --surface: #ffffff;
      --surface-2: #f1f4fa;
      --border: rgba(15, 23, 42, 0.10);
      --text: #0f172a;
      --text-2: #475569;
      --text-3: #64748b;
      --accent: #4d6bfe;
      --accent-hover: #3b58ec;
      --accent-soft: rgba(77, 107, 254, 0.12);
      --success: #16a34a;
      --success-soft: rgba(22, 163, 74, 0.12);
      --warning: #d97706;
      --warning-soft: rgba(217, 119, 6, 0.12);
      --danger: #dc2626;
      --danger-soft: rgba(220, 38, 38, 0.10);
      --shadow: 0 8px 28px rgba(15, 23, 42, 0.06);
      --radius: 16px;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b1020;
        --surface: #121a2f;
        --surface-2: #18233d;
        --border: rgba(226, 232, 240, 0.10);
        --text: #f1f5f9;
        --text-2: #cbd5e1;
        --text-3: #94a3b8;
        --accent: #6382ff;
        --accent-hover: #7b96ff;
        --accent-soft: rgba(99, 130, 255, 0.16);
        --success: #4ade80;
        --success-soft: rgba(74, 222, 128, 0.14);
        --warning: #fbbf24;
        --warning-soft: rgba(251, 191, 36, 0.14);
        --danger: #f87171;
        --danger-soft: rgba(248, 113, 113, 0.14);
        --shadow: 0 10px 32px rgba(0, 0, 0, 0.35);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    .page {
      max-width: 1020px;
      margin: 0 auto;
      padding: 24px 20px 56px;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 20px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .logo {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: linear-gradient(135deg, #4d6bfe 0%, #3753e8 100%);
      display: grid;
      place-items: center;
      color: #fff;
      box-shadow: 0 6px 18px rgba(77, 107, 254, 0.32);
      flex: none;
    }
    .brand h1 {
      margin: 0;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .brand p {
      margin: 2px 0 0;
      font-size: 13px;
      color: var(--text-3);
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text-2);
    }
    .pill.ok { background: var(--success-soft); color: var(--success); border-color: transparent; }
    .pill.warn { background: var(--warning-soft); color: var(--warning); border-color: transparent; }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
    }
    .grid {
      display: grid;
      grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
      gap: 18px;
      align-items: start;
    }
    @media (max-width: 820px) {
      .grid { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 20px;
      box-shadow: var(--shadow);
    }
    .card + .card { margin-top: 18px; }
    .card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .card-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
    }
    .card-sub {
      margin: 4px 0 0;
      font-size: 12.5px;
      color: var(--text-3);
    }
    .qr-wrap {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 14px;
      padding: 18px 14px;
      border-radius: 14px;
      background: var(--surface-2);
      border: 1px solid var(--border);
    }
    .qr-box {
      width: 224px;
      height: 224px;
      padding: 10px;
      border-radius: 14px;
      background: #ffffff;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.08);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .qr-box svg {
      width: 100%;
      height: 100%;
      display: block;
    }
    .code-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      justify-content: center;
    }
    .code-badge {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 24px;
      font-weight: 700;
      letter-spacing: 0.14em;
      padding: 6px 14px;
      border-radius: 10px;
      background: var(--surface);
      border: 1px solid var(--border);
      color: var(--text);
    }
    .ttl-text {
      font-size: 12.5px;
      color: var(--text-3);
      font-variant-numeric: tabular-nums;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: center;
    }
    .btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      border-radius: 10px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
    }
    .btn:hover:not(:disabled) { background: var(--surface-2); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary {
      background: var(--accent);
      border-color: transparent;
      color: #ffffff;
    }
    .btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
    .btn-danger {
      color: var(--danger);
      border-color: rgba(220, 38, 38, 0.25);
      background: transparent;
    }
    .btn-danger:hover:not(:disabled) { background: var(--danger-soft); }
    .btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 8px; }
    .routes-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 14px;
    }
    .route-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-radius: 10px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      font-size: 12.5px;
    }
    .route-label {
      flex: none;
      font-weight: 600;
      color: var(--accent);
      background: var(--accent-soft);
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 11.5px;
    }
    .route-url {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--text-2);
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-bottom: 14px;
    }
    .field label {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-2);
    }
    .field input, .field select {
      width: 100%;
      padding: 9px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--surface-2);
      color: var(--text);
      font-size: 13.5px;
      font-family: inherit;
      outline: none;
    }
    .field input:focus, .field select:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-soft);
    }
    .hint {
      font-size: 12px;
      color: var(--text-3);
      margin: 0;
    }
    .agent-box {
      margin-top: 14px;
      padding: 13px 14px;
      border-radius: 12px;
      background: var(--accent-soft);
      border: 1px solid rgba(77, 107, 254, 0.22);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .agent-box p {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-2);
    }
    .kv-list {
      margin-top: 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .kv {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      font-size: 12px;
    }
    .kv span:first-child { color: var(--text-3); flex: none; }
    .kv span:last-child {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      color: var(--text-2);
      text-align: right;
      word-break: break-all;
    }
    .device-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .device-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 13px;
      border-radius: 12px;
      background: var(--surface-2);
      border: 1px solid var(--border);
    }
    .device-name {
      font-size: 14px;
      font-weight: 600;
    }
    .device-meta {
      font-size: 12px;
      color: var(--text-3);
      margin-top: 2px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    .empty {
      text-align: center;
      padding: 20px 12px;
      font-size: 13px;
      color: var(--text-3);
      border-radius: 12px;
      background: var(--surface-2);
      border: 1px dashed var(--border);
    }
    .toast {
      position: fixed;
      left: 50%;
      bottom: 24px;
      transform: translateX(-50%) translateY(16px);
      background: #0f172a;
      color: #ffffff;
      padding: 9px 16px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 500;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease, transform 0.18s ease;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
      z-index: 9999;
    }
    .toast.show {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
    .error-banner {
      display: none;
      margin-bottom: 16px;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--danger-soft);
      color: var(--danger);
      font-size: 13px;
      font-weight: 500;
    }
    ${consoleStyles}
  </style>
</head>
<body>
  <div class="page">
    <header class="header">
      <div class="brand">
        <div class="logo" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
            <path d="M4.5 14.5C4.5 10.2 8 7 12.5 7c4.1 0 7 2.5 7 6.2 0 3.2-2.6 5.3-6.4 5.3H9.2c-2.6 0-4.7-1.6-4.7-4z" fill="currentColor" opacity="0.95"/>
            <circle cx="15" cy="11.5" r="1.2" fill="#3753e8"/>
            <path d="M5.2 13.6c-1.4-.4-2.4-1.5-2.7-2.9 1.2.2 2.2.7 3 1.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </div>
        <div>
          <h1 id="hostTitle">DSH Tether</h1>
          <p id="instancePill">正在读取实例信息…</p>
        </div>
      </div>
      <div class="pills">
        <span class="pill" id="statusPill" role="status">正在连接</span>
        <span class="pill" id="tlsPill">TLS 检测中</span>
        <button class="btn btn-sm" id="refreshBtn" type="button" aria-label="同步控制台状态">同步</button>
      </div>
    </header>

    <div class="error-banner" id="errorBanner" role="alert"></div>

    <div class="grid">
      <div>
        <section class="card pairing-card">
          <div class="card-head">
            <div>
              <h2 class="card-title">添加手机</h2>
              <p class="card-sub" id="pairGuide">正在检查可用连接方式…</p>
            </div>
          </div>

          <div class="qr-wrap">
            <button class="qr-box" id="qrBox" type="button" disabled aria-label="放大手机配对二维码">加载中…</button>
            <p class="hint" id="qrHint">也可以复制配对链接，或手动输入配对码。</p>
            <button class="code-badge" id="copyCodeBtn" type="button" disabled aria-label="复制八位配对码">
              <span id="pairingCode">---- ----</span>
              <span id="copyIcon" aria-hidden="true">⧉</span>
            </button>
            <div class="code-row">
              <span class="ttl-text" id="ttlText" aria-live="off">正在获取有效期…</span>
              <button class="btn btn-sm" id="rotateBtn" type="button" disabled>
                <span aria-hidden="true">↻</span> 换码
              </button>
            </div>
            <div class="actions">
              <button class="btn btn-primary" id="copyUriBtn" type="button" disabled>复制配对链接</button>
            </div>
          </div>

          <div class="route-head"><h3>连接路线</h3><span class="hint" id="routeHint">已配置 · 未测试连通性</span></div>
          <div class="routes-list" id="routesList"></div>
        </section>
      </div>

      <div>
        <section class="card" id="remoteConnection">
          <div class="card-head"><div>
            <h2 class="card-title">DSH Remote</h2>
            <p class="card-sub">已内置于 Tether，无需安装其他插件。</p>
          </div><span class="pill" id="remoteStatus" role="status">未启用</span></div>
          <p class="hint">在这里选择平台登录，手机 Tether 使用同一账号，选择本机后输入左侧 8 位配对码即可。此电脑占用一个 Remote 设备名额。</p>
          <p class="hint" id="legacyRemote" hidden>检测到已有 Remote 插件，可继续使用原连接与授权。如改用下面的内置连接，首次会另登记一台电脑；确认手机已改用新连接后，再停用旧插件并在 Remote 官网移除旧登记。</p>
              <form id="remoteForm">
              <div class="field">
                <div class="actions" id="providers">
                  <button id="showProviders" class="btn btn-primary" type="button">选择登录平台</button>
                </div>
                <div id="authorization" hidden>
                  <a id="authorize" target="_blank" rel="noopener noreferrer" class="btn btn-primary">前往浏览器授权</a>
                  <button class="btn" id="cancelAuth" type="button">返回</button>
                  <p class="hint">完成授权后本页会自动连接。</p>
                </div>
              </div>
              <details id="remoteCodeField">
                <summary>使用官网一次性主机匹配码</summary>
              <div class="field">
                <label for="remoteCode">官网一次性主机匹配码</label>
                <input id="remoteCode" placeholder="XXXX-XXXX" maxlength="9" autocomplete="off" />
              </div></details>
              <details>
                <summary>使用邮箱登录或续期</summary>
                <div class="field"><label for="remoteEmail">DSH Remote 邮箱</label>
                  <input id="remoteEmail" type="email" autocomplete="username" /></div>
                <div class="field"><label for="remotePassword">密码</label>
                  <input id="remotePassword" type="password" autocomplete="current-password" /></div>
              </details>
              <p id="remoteError" class="inline-error" role="alert"></p>
              <div class="actions form-actions">
                <button id="remoteToggle" class="btn" type="button" hidden>暂停</button>
                <button id="remoteLogin" class="btn btn-primary" type="submit">连接中继</button>
              </div>
              </form>
        </section>
        <section class="card">
          <div class="card-head">
            <div>
              <h2 class="card-title">已配对设备 <span class="count" id="deviceCount">—</span></h2>
              <p class="card-sub">手机配对成功后会自动显示在这里。</p>
            </div>
          </div>
          <div class="device-list" id="deviceList">
            <div class="empty">正在加载已配对设备…</div>
          </div>
        </section>
        <section class="card">
          <div class="card-head">
            <div>
              <h2 class="card-title">连接配置</h2>
              <p class="card-sub" id="draftStatus" role="status">配置已同步</p>
            </div>
          </div>

          <form id="configForm">
            <fieldset id="configFields" disabled>
            <div class="field">
              <label for="displayNameInput">主机显示名称</label>
              <input id="displayNameInput" type="text" maxlength="64" placeholder="例如：家里的开发机 / Mac Studio" />
              <p class="hint">仅用于本控制台和识别区分，留空则显示实例 ID。</p>
            </div>

            <div class="field">
              <label for="ttlSelect">配对码有效期</label>
              <select id="ttlSelect">
                <option value="30000">30 秒</option>
                <option value="60000">1 分钟</option>
                <option value="120000">2 分钟</option>
                <option value="180000">3 分钟</option>
                <option value="300000">5 分钟（默认）</option>
                <option value="600000">10 分钟</option>
              </select>
              <p class="hint">仅对新配对码生效。当前配对码到期或使用后自动失效。</p>
            </div>

            <div class="field">
              <label for="relayUrlInput">公网中转地址（可选，HTTPS）</label>
              <input id="relayUrlInput" type="url" inputmode="url" autocomplete="off" spellcheck="false"
                aria-describedby="relayHint configError" placeholder="https://bridge.example.com" />
              <p class="hint" id="relayHint">留空沿用宿主配置。仅填写 HTTPS 地址，不含路径。</p>
            </div>

            <p class="inline-error" id="configError" role="alert"></p>
            <div class="actions form-actions">
              <button class="btn" id="discardBtn" type="button" disabled>放弃更改</button>
              <button class="btn btn-primary" id="saveConfigBtn" type="submit" disabled>保存更改</button>
            </div>
            </fieldset>
          </form>

          <details class="advanced">
            <summary>高级网络配置</summary>
          <div class="agent-box">
            <p>证书、虚拟组网与中转服务由宿主配置。可复制说明交给 Agent 协助设置。</p>
            <div>
              <button class="btn btn-sm" id="copyAgentPromptBtn" type="button">复制给 Agent 的配置提示词</button>
            </div>
          </div>

          <div class="kv-list" id="networkSummary"></div>
          </details>
        </section>
      </div>
    </div>
  </div>

  <dialog id="zoomDialog" aria-labelledby="zoomTitle">
    <div class="card-head">
      <h2 class="card-title" id="zoomTitle">扫描配对二维码</h2>
      <button type="button" class="btn btn-sm" id="closeZoomBtn" autofocus>关闭</button>
    </div>
    <div class="large-qr" id="largeQr"></div>
  </dialog>
  <dialog id="revokeDialog" aria-labelledby="revokeTitle" aria-describedby="revokeDescription">
    <h2 class="card-title" id="revokeTitle">撤销这台设备的访问权限？</h2>
    <p class="device-name" id="revokeName"></p>
    <p class="hint" id="revokeMeta"></p>
    <p id="revokeDescription">撤销后，当前连接会断开。再次连接需要重新配对。</p>
    <p class="inline-error" id="revokeError" role="alert"></p>
    <div class="actions form-actions">
      <button type="button" class="btn" id="cancelRevokeBtn" autofocus>取消</button>
      <button type="button" class="btn btn-danger" id="confirmRevokeBtn">撤销访问</button>
    </div>
  </dialog>
  <dialog id="manualDialog" aria-labelledby="manualTitle">
    <h2 id="manualTitle" class="card-title">复制失败，请手动选择内容</h2>
    <textarea readonly id="manualText" aria-label="待复制内容"></textarea>
    <button type="button" class="btn" id="closeManualBtn">关闭</button>
  </dialog>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>

  <script>
    (() => {
      const API_PREFIX = ${JSON.stringify(safePrefix)};
      const ROUTE_LABELS = {
        loopback: '仅本机',
        direct: '直连',
        lan: '局域网',
        easytier: '虚拟组网',
        relay: '服务器中转',
        tunnel: '公网隧道',
      };

      let state = null;
      let countdownTimer = null;
      let toastTimer = null;
      let copiedTimer = null;
      let polling = false;
      let mutating = false;
      let generation = 0;
      let nextPoll = 0;
      let failures = 0;
      let clockOffset = 0;
      let selectedDevice = null;
      let previousFocus = null;
      const dirty = new Set();

      const $ = (id) => document.getElementById(id);
      if (new URLSearchParams(location.search).get('embedded') === '1') {
        document.body.classList.add('embedded');
      }

      function setStatus(text, kind = '') {
        const pill = $('statusPill');
        pill.className = 'pill ' + kind;
        if (pill.textContent !== text) pill.textContent = text;
      }

      function showToast(msg, duration = 1800) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), duration);
      }

      function showError(msg) {
        const el = $('errorBanner');
        if (!msg) {
          el.style.display = 'none';
          el.textContent = '';
          return;
        }
        el.style.display = 'block';
        el.textContent = msg;
      }

      async function copyText(text, label) {
        if (!text) return false;
        let copied = false;
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          const ta = document.createElement('textarea');
          const focused = document.activeElement;
          try {
            ta.value = text;
            ta.readOnly = true;
            ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand('copy') === true;
          } catch {
            copied = false;
          } finally {
            ta.remove();
            focused?.focus({ preventScroll: true });
          }
        }
        if (!copied) {
          $('manualText').value = text;
          if (!$('manualDialog').open) $('manualDialog').showModal();
          $('manualText').focus();
          $('manualText').select();
          return false;
        }
        showToast('已复制' + label);
        return true;
      }

      function formatCode(code) {
        if (!code || code.length !== 8) return '---- ----';
        return code.slice(0, 4) + ' ' + code.slice(4);
      }

      function formatTime(ts) {
        if (!ts) return '--';
        try {
          return new Date(ts).toLocaleString('zh-CN', { hour12: false });
        } catch {
          return String(ts);
        }
      }

      function remainingMs() {
        return state ? state.expiresAt - (Date.now() + clockOffset) : 0;
      }

      function updateCountdown() {
        if (!state) return;
        const remaining = remainingMs();
        const expired = remaining <= 0;
        $('copyUriBtn').disabled = expired || mutating || !state.pairUri;
        $('copyCodeBtn').disabled = expired || mutating || !state.pairingCode;
        $('qrBox').disabled = expired || mutating || !state.qrSvg;
        $('qrBox').classList.toggle('expired', expired);
        if (expired) {
          $('ttlText').textContent = failures ? '已失效，等待重新连接' : '已失效，正在更新…';
          $('pairingCode').textContent = '---- ----';
          if ($('zoomDialog').open) $('zoomDialog').close();
          return;
        }
        const remainSec = Math.ceil(remaining / 1000);
        const m = String(Math.floor(remainSec / 60)).padStart(2, '0');
        const s = String(remainSec % 60).padStart(2, '0');
        $('ttlText').textContent = m + ':' + s + ' 后失效';
        $('ttlText').classList.toggle('urgent', remainSec <= 30);
      }

      function syncForm() {
        if (!state) return;
        const cfg = state.basicConfig;
        const ttl = String(cfg.pairingCodeTtlMs);
        const select = $('ttlSelect');
        if (![...select.options].some(option => option.value === ttl)) {
          select.add(new Option((Number(ttl) / 1000) + ' 秒（自定义）', ttl));
        }
        if (!dirty.has('displayName')) $('displayNameInput').value = cfg.displayName || '';
        if (!dirty.has('pairingCodeTtlMs')) select.value = ttl;
        if (!dirty.has('relayUrl')) $('relayUrlInput').value = cfg.relayUrl || '';
        updateDraftStatus();
      }

      function updateDraftStatus() {
        $('draftStatus').textContent = dirty.size ? '有未保存的更改' : '配置已同步';
        $('configFields').disabled = !state || mutating;
        $('discardBtn').disabled = !dirty.size;
        $('saveConfigBtn').disabled = !dirty.size;
      }

      function renderState(data) {
        const previous = state;
        state = data;
        const remote = data.remote;
        $('legacyRemote').hidden = !remote.pluginStream;
        $('remoteForm').inert = remote.supported === false;
        $('remoteStatus').textContent = [remote.status, remote.name].filter(Boolean).join(' · ');
        $('remoteToggle').hidden = !remote.registered;
        $('remoteToggle').textContent = remote.enabled ? '暂停中继' : '恢复中继';
        $('remoteCodeField').hidden = remote.registered;
        $('remoteLogin').textContent = remote.registered ? '重新登录' : '连接中继';
        failures = 0;
        if (Number.isFinite(data.serverTime)) clockOffset = data.serverTime - Date.now();
        nextPoll = Date.now() + Math.min(5000, Math.max(1000, remainingMs()));
        showError('');
        setStatus('桥接运行中', 'ok');
        $('hostTitle').textContent = 'DSH Tether';
        $('instancePill').textContent = [data.basicConfig.displayName, data.instanceId].filter(Boolean).join(' · ');
        $('rotateBtn').disabled = mutating;
        syncForm();

        const tlsPill = $('tlsPill');
        if (data.tlsEnabled) {
          tlsPill.className = 'pill ok';
          tlsPill.innerHTML = '<span class="dot"></span>TLS 已启用';
        } else {
          tlsPill.className = 'pill warn';
          tlsPill.innerHTML = '<span class="dot"></span>仅本机 HTTP';
        }

        if (previous?.pairUri !== data.pairUri) {
          if ($('zoomDialog').open) $('zoomDialog').close();
          if ($('manualDialog').open) $('manualDialog').close();
          $('qrBox').innerHTML = data.qrSvg || '';
          if (!data.qrSvg) $('qrBox').textContent = '二维码不可用';
          $('qrHint').textContent = data.qrSvg
            ? '点击二维码放大，或点击下方配对码复制。'
            : data.qrError === 'payload-too-large'
              ? '连接信息过长。请复制配对链接，或减少可选连接路线。'
              : '二维码生成失败，请复制配对链接或手动输入配对码。';
          $('copyIcon').textContent = '⧉';
        }
        $('pairingCode').textContent = formatCode(data.pairingCode);
        updateCountdown();

        // Routes
        const routesEl = $('routesList');
        const entries = Array.isArray(data.routeEntries)
          ? data.routeEntries.filter(entry => entry.kind !== 'loopback').map(entry => [entry.kind, entry.url])
          : Object.entries(data.routes || {});
        const canScan = entries.length > 0;
        $('qrBox').hidden = $('qrHint').hidden = $('copyUriBtn').hidden = $('routeHint').hidden = !canScan;
        $('pairGuide').textContent = canScan
          ? '打开 Tether 扫码，或通过 DSH Remote 登录并输入下方配对码。'
          : remote.enabled || remote.pluginStream
            ? '在手机选择「通过 DSH Remote 登录」，选择在线电脑并输入下方配对码。'
            : '先在本页 DSH Remote 登录，再用手机登录同一账号并输入下方配对码。';
        routesEl.replaceChildren();
        if (!canScan) {
          const label = document.createElement('div');
          label.className = 'empty';
          label.textContent = remote.registered ? '内置 DSH Remote · ' + (remote.enabled ? remote.status : '已暂停')
            : remote.pluginStream ? '已接入外部 Remote 插件' : '未配置直连地址，可使用内置 DSH Remote。';
          routesEl.appendChild(label);
        } else {
          for (const [key, url] of entries) {
            const row = document.createElement('div');
            row.className = 'route-item';
            const badge = document.createElement('span');
            badge.className = 'route-label';
            badge.textContent = ROUTE_LABELS[key] || key;
            const text = document.createElement('span');
            text.className = 'route-url';
            text.title = url;
            text.textContent = url;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-sm';
            btn.textContent = '复制';
            btn.setAttribute('aria-label', '复制' + (ROUTE_LABELS[key] || key) + '地址 ' + url);
            btn.addEventListener('click', () => copyText(url, (ROUTE_LABELS[key] || key) + '地址'));
            row.append(badge, text, btn);
            routesEl.appendChild(row);
          }
        }

        // Network summary
        const summaryEl = $('networkSummary');
        summaryEl.innerHTML = '';
        const hosts = [data.listenHost, ...(data.extraListenHosts || [])].filter(Boolean).join(', ');
        const rows = [
          ['监听地址', (hosts || '--') + ':' + (data.listenPort || '--')],
          ['API 前缀', API_PREFIX],
          ['TLS 证书指纹', data.certificatePin ? data.certificatePin.slice(0, 24) + '…' : '未启用 TLS'],
        ];
        for (const [k, v] of rows) {
          const item = document.createElement('div');
          item.className = 'kv';
          const kEl = document.createElement('span');
          kEl.textContent = k;
          const vEl = document.createElement('span');
          vEl.textContent = v;
          item.append(kEl, vEl);
          summaryEl.appendChild(item);
        }

        // Paired devices
        const listEl = $('deviceList');
        const devices = Array.isArray(data.devices) ? data.devices : [];
        $('deviceCount').textContent = String(devices.length);
        if (previous && JSON.stringify(previous.devices) === JSON.stringify(devices)) return;
        const known = new Set((previous?.devices || []).map(device => device.deviceId));
        const added = previous ? devices.filter(device => !known.has(device.deviceId)) : [];
        if (added.length) showToast('已配对 ' + added.map(device => device.name).join('、'), 3500);
        const focusedDevice = document.activeElement?.dataset?.deviceId;
        listEl.innerHTML = '';
        if (devices.length === 0) {
          listEl.innerHTML = '<div class="empty">暂无已配对手机。</div>';
        } else {
          for (const dev of [...devices].sort((a, b) => b.createdAt - a.createdAt)) {
            const row = document.createElement('div');
            row.className = 'device-row';
            if (previous && !known.has(dev.deviceId)) row.classList.add('new-device');
            row.dataset.deviceId = dev.deviceId;
            const left = document.createElement('div');
            const name = document.createElement('div');
            name.className = 'device-name';
            name.textContent = dev.name || 'Tether 设备';
            const meta = document.createElement('div');
            meta.className = 'device-meta';
            meta.textContent = '配对于 ' + formatTime(dev.createdAt);
            meta.title = dev.deviceId;
            left.append(name, meta);

            const revokeBtn = document.createElement('button');
            revokeBtn.type = 'button';
            revokeBtn.className = 'btn btn-sm btn-danger';
            revokeBtn.textContent = '撤销访问';
            revokeBtn.dataset.deviceId = dev.deviceId;
            revokeBtn.setAttribute('aria-label', '撤销设备 ' + dev.name + ' 的访问权限');
            revokeBtn.addEventListener('click', () => revokeDevice(dev));

            row.append(left, revokeBtn);
            listEl.appendChild(row);
            if (focusedDevice === dev.deviceId) revokeBtn.focus({ preventScroll: true });
          }
        }
      }

      async function api(path, options) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          const res = await fetch(API_PREFIX + path, {
            cache: 'no-store',
            headers: { 'content-type': 'application/json' },
            ...options,
            signal: controller.signal,
          });
          const data = await res.json();
          if (!res.ok || data?.ok !== true) {
            throw new Error(data?.error?.message || ('请求失败 (' + res.status + ')'));
          }
          return data;
        } catch (error) {
          if (controller.signal.aborted) throw new Error('请求超时，请检查桥接服务。');
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }

      async function loadStatus(manual = false) {
        if (polling || mutating || document.hidden) return;
        polling = true;
        const version = generation;
        $('refreshBtn').disabled = true;
        $('refreshBtn').setAttribute('aria-busy', 'true');
        if (manual) setStatus('正在同步');
        else if (failures) setStatus('正在重试');
        try {
          const data = await api('/web/status', {
            method: 'GET',
            headers: state?.revision ? { 'x-tether-revision': state.revision } : {},
          });
          if (version !== generation) return;
          failures = 0;
          if (data.unchanged && state) {
            if (Number.isFinite(data.serverTime)) clockOffset = data.serverTime - Date.now();
            nextPoll = Date.now() + Math.min(5000, Math.max(1000, remainingMs()));
            setStatus('桥接运行中', 'ok');
            showError('');
            updateCountdown();
          } else {
            if (!data.basicConfig || !data.pairUri || !Number.isFinite(data.expiresAt)) {
              throw new Error('宿主返回的状态不完整。');
            }
            renderState(data);
          }
        } catch (err) {
          if (version !== generation) return;
          failures++;
          nextPoll = Date.now() + Math.min(30000, 2000 * 2 ** Math.min(4, failures - 1));
          setStatus(state ? '状态可能已过期' : '无法连接', state ? 'warn' : 'failed');
          showError('无法加载 DSH Tether 状态：' + err.message);
        } finally {
          polling = false;
          $('refreshBtn').disabled = mutating;
          $('refreshBtn').setAttribute('aria-busy', 'false');
        }
      }

      function tick() {
        if (document.hidden) return;
        updateCountdown();
        if (Date.now() >= nextPoll) void loadStatus();
      }

      function resumePolling() {
        clearInterval(countdownTimer);
        countdownTimer = null;
        if (document.hidden) return;
        nextPoll = 0;
        tick();
        countdownTimer = setInterval(tick, 500);
      }

      function setMutating(value) {
        mutating = value;
        if (value) generation++;
        $('rotateBtn').disabled = value || !state;
        $('refreshBtn').disabled = value || polling;
        updateDraftStatus();
        updateCountdown();
      }

      async function rotateCode() {
        if (mutating) return;
        setMutating(true);
        $('rotateBtn').setAttribute('aria-busy', 'true');
        try {
          const data = await api('/web/pairing-code/rotate', { method: 'POST', body: '{}' });
          renderState(data);
          showToast('已生成新配对码');
        } catch (err) {
          showError('刷新配对码失败：' + err.message);
          nextPoll = Date.now() + 2000;
        } finally {
          $('rotateBtn').setAttribute('aria-busy', 'false');
          setMutating(false);
        }
      }

      function revokeDevice(dev) {
        if (mutating) return;
        selectedDevice = dev;
        previousFocus = document.activeElement;
        $('revokeName').textContent = dev.name;
        $('revokeMeta').textContent = '配对于 ' + formatTime(dev.createdAt);
        $('revokeError').textContent = '';
        $('revokeDialog').showModal();
        $('cancelRevokeBtn').focus();
      }

      async function confirmRevoke() {
        if (mutating || !selectedDevice) return;
        const dev = selectedDevice;
        setMutating(true);
        const btn = $('confirmRevokeBtn');
        btn.disabled = $('cancelRevokeBtn').disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.textContent = '正在撤销…';
        $('revokeError').textContent = '';
        try {
          const data = await api('/web/devices/revoke', {
            method: 'POST',
            body: JSON.stringify({ deviceId: dev.deviceId }),
          });
          const row = [...$('deviceList').children].find(item => item.dataset.deviceId === dev.deviceId);
          if (row && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            row.classList.add('removing');
            await new Promise(resolve => setTimeout(resolve, 180));
          }
          renderState(data);
          $('revokeDialog').close();
          showToast('已撤销 ' + dev.name + ' 的访问权限', 2500);
        } catch (err) {
          $('revokeError').textContent = '撤销失败：' + err.message;
        } finally {
          btn.disabled = $('cancelRevokeBtn').disabled = false;
          btn.textContent = '撤销访问';
          btn.setAttribute('aria-busy', 'false');
          setMutating(false);
        }
      }

      async function saveConfig(ev) {
        ev.preventDefault();
        if (mutating || !dirty.size) return;
        const values = {
          displayName: $('displayNameInput').value.trim(),
          pairingCodeTtlMs: Number($('ttlSelect').value),
          relayUrl: $('relayUrlInput').value.trim().replace(/\\/+$/, ''),
        };
        if (values.relayUrl && !/^https:\\/\\/[a-zA-Z0-9.-]+(?::\\d+)?$/.test(values.relayUrl)) {
          $('configError').textContent = '请输入不含路径的 HTTPS 地址，例如 https://bridge.example.com。';
          $('relayUrlInput').setAttribute('aria-invalid', 'true');
          $('relayUrlInput').focus();
          return;
        }
        const payload = Object.fromEntries([...dirty].map(key => [key, values[key]]));
        const btn = $('saveConfigBtn');
        setMutating(true);
        btn.setAttribute('aria-busy', 'true');
        btn.textContent = '正在保存…';
        $('configError').textContent = '';
        try {
          const data = await api('/web/config', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          dirty.clear();
          renderState(data);
          showToast('配置已保存', 2500);
        } catch (err) {
          $('configError').textContent = '保存失败：' + err.message;
        } finally {
          btn.textContent = '保存更改';
          btn.setAttribute('aria-busy', 'false');
          setMutating(false);
        }
      }

      const remoteAction = (action, values = {}) => api('/web/remote', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-tether-action': 'remote' },
        body: JSON.stringify({ action, ...values }),
      });
      let loginRun = 0, loginAttempt;
      function cancelLogin() {
        const attempt = loginAttempt;
        loginAttempt = undefined;
        resetLogin();
        if (attempt) void remoteAction('cancel', { attempt }).catch(() => {});
      }
      function resetLogin() {
        loginRun++;
        $('authorization').hidden = true;
        $('authorize').removeAttribute('href');
        $('providers').hidden = false;
      }
      $('cancelAuth').onclick = cancelLogin;
      async function authorize(provider) {
        const run = ++loginRun;
        $('remoteError').textContent = '';
        $('providers').hidden = true;
        try {
          const { attempt, scanUrl } = await remoteAction('start', { provider: provider.id });
          if (run !== loginRun) return;
          loginAttempt = attempt;
          $('authorize').href = scanUrl;
          $('authorize').textContent = '使用 ' + provider.displayName + ' 授权';
          $('authorization').hidden = false;
          while (run === loginRun) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            if (run !== loginRun) return;
            const result = await remoteAction('poll', { attempt });
            if (run !== loginRun) return;
            if (!result.pending) {
              renderState(result);
              resetLogin();
              return;
            }
          }
        } catch (err) {
          if (run !== loginRun) return;
          resetLogin();
          $('remoteError').textContent = err.message;
        }
      }
      $('showProviders').onclick = loadProviders;
      async function loadProviders() {
        $('providers').textContent = '正在加载平台…';
        try {
          const { items } = await remoteAction('providers');
          if (!items.length) throw new Error('暂无登录平台');
          $('providers').replaceChildren(...items.map(provider => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn';
            btn.textContent = provider.displayName;
            btn.onclick = () => authorize(provider);
            return btn;
          }));
        } catch {
          const retry = document.createElement('button');
          retry.type = 'button'; retry.className = 'btn';
          retry.textContent = '重新获取登录平台'; retry.onclick = loadProviders;
          $('providers').replaceChildren(retry);
        }
      }

      async function configureRemote(action) {
        if (mutating || !state) return;
        setMutating(true);
        $('remoteError').textContent = '';
        const values = action === 'login' ? {
          code: $('remoteCode').value.trim().toUpperCase(),
          email: $('remoteEmail').value.trim(),
          password: $('remotePassword').value,
        } : {};
        $('remotePassword').value = $('remoteCode').value = '';
        try {
          if (action === 'login' && !values.code && (!values.email || !values.password)) {
            throw new Error('请选择平台授权、填写主机匹配码，或输入邮箱和密码。');
          }
          cancelLogin();
          renderState(await remoteAction(action, values));
        } catch (err) {
          $('remoteError').textContent = err.message;
        } finally { setMutating(false); }
      }
      $('remoteForm').addEventListener('submit', ev => {
        ev.preventDefault();
        void configureRemote('login');
      });
      $('remoteToggle').addEventListener('click', () => configureRemote(state.remote.enabled ? 'disable' : 'enable'));
      $('rotateBtn').addEventListener('click', rotateCode);
      $('refreshBtn').addEventListener('click', () => loadStatus(true));
      $('configForm').addEventListener('submit', saveConfig);
      const fields = { displayNameInput: 'displayName', ttlSelect: 'pairingCodeTtlMs', relayUrlInput: 'relayUrl' };
      $('configForm').addEventListener('input', event => {
        if (!fields[event.target.id]) return;
        dirty.add(fields[event.target.id]);
        $('configError').textContent = '';
        $('relayUrlInput').removeAttribute('aria-invalid');
        updateDraftStatus();
      });
      $('discardBtn').addEventListener('click', () => {
        dirty.clear();
        $('configError').textContent = '';
        $('relayUrlInput').removeAttribute('aria-invalid');
        syncForm();
      });
      $('copyUriBtn').addEventListener('click', () => {
        if (remainingMs() > 0) void copyText(state.pairUri, '配对链接');
      });
      $('copyCodeBtn').addEventListener('click', async () => {
        if (remainingMs() <= 0) return;
        const code = state.pairingCode;
        if (await copyText(code, '配对码') && code === state.pairingCode) {
          clearTimeout(copiedTimer);
          $('copyIcon').textContent = '✓';
          copiedTimer = setTimeout(() => { $('copyIcon').textContent = '⧉'; }, 1500);
        }
      });
      $('copyAgentPromptBtn').addEventListener('click', () => {
        const prompt = [
          '请帮我完成 DSH Tether (dsh-native-bridge) 插件的进阶网络配置：',
          '1. 检查并生成/配置当前主机的自签名 TLS 证书（覆盖局域网 IP 和虚拟组网 IP）与 DSH_NATIVE_BRIDGE_PAIRING_PEPPER；',
          '2. 根据本机网络环境配置 listenHost、extraListenHosts（如 EasyTier）以及可选的 443 WSS 中转或 Cloudflare 隧道；',
          '3. 重启 DSH 服务并验证 /tether 控制台与配对二维码可正常访问。',
        ].join('\\n');
        copyText(prompt, '给 Agent 的配置提示词');
      });

      $('qrBox').addEventListener('click', () => {
        if (remainingMs() <= 0 || !state?.qrSvg) return;
        $('largeQr').innerHTML = state.qrSvg;
        $('zoomDialog').showModal();
      });
      $('closeZoomBtn').addEventListener('click', () => $('zoomDialog').close());
      $('zoomDialog').addEventListener('close', () => $('largeQr').replaceChildren());
      $('closeManualBtn').addEventListener('click', () => $('manualDialog').close());
      $('manualDialog').addEventListener('close', () => { $('manualText').value = ''; });
      $('cancelRevokeBtn').addEventListener('click', () => $('revokeDialog').close());
      $('confirmRevokeBtn').addEventListener('click', confirmRevoke);
      $('revokeDialog').addEventListener('cancel', event => {
        if (mutating) event.preventDefault();
      });
      $('revokeDialog').addEventListener('close', () => {
        selectedDevice = null;
        const target = previousFocus?.isConnected ? previousFocus : $('refreshBtn');
        requestAnimationFrame(() => target.focus({ preventScroll: true }));
      });
      window.addEventListener('beforeunload', event => {
        if (!dirty.size) return;
        event.preventDefault();
        event.returnValue = '';
      });
      document.addEventListener('visibilitychange', resumePolling);
      window.addEventListener('pagehide', () => {
        clearInterval(countdownTimer);
        clearTimeout(toastTimer);
        clearTimeout(copiedTimer);
      });
      window.addEventListener('pageshow', event => {
        if (event.persisted) resumePolling();
      });
      resumePolling();
    })();
  </script>
</body>
</html>`
}
