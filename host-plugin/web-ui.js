// Self-contained DSH Tether Web Console UI (no bundler required).
// Served on loopback by the DSH webServer at /tether and <routePrefix>/ui.

export function renderTetherWebUiHtml({ apiPrefix = '/api/companion/v1' } = {}) {
  const safePrefix = String(apiPrefix || '/api/companion/v1').replace(/\/$/, '')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>DSH Tether 控制台</title>
  <style>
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
          <h1 id="hostTitle">DSH Tether 控制台</h1>
          <p>手机端扫码配对、基础连接配置与已配对设备管理</p>
        </div>
      </div>
      <div class="pills">
        <span class="pill ok" id="statusPill"><span class="dot"></span>桥接运行中</span>
        <span class="pill" id="tlsPill">TLS 检测中</span>
        <span class="pill" id="instancePill">实例: --</span>
      </div>
    </header>

    <div class="error-banner" id="errorBanner"></div>

    <div class="grid">
      <div>
        <section class="card">
          <div class="card-head">
            <div>
              <h2 class="card-title">扫码配对手机</h2>
              <p class="card-sub">打开手机上的 Tether App，点击「扫码配对」对准下方二维码</p>
            </div>
            <button class="btn btn-sm" id="rotateBtn" type="button">刷新配对码</button>
          </div>

          <div class="qr-wrap">
            <div class="qr-box" id="qrBox">加载中…</div>
            <div class="code-row">
              <div class="code-badge" id="pairingCode">---- ----</div>
              <span class="ttl-text" id="ttlText">有效期计算中…</span>
            </div>
            <div class="actions">
              <button class="btn btn-primary" id="copyUriBtn" type="button">复制配对链接</button>
              <button class="btn" id="copyCodeBtn" type="button">复制 8 位配对码</button>
            </div>
          </div>

          <div class="routes-list" id="routesList"></div>
        </section>

        <section class="card">
          <div class="card-head">
            <div>
              <h2 class="card-title">已配对设备</h2>
              <p class="card-sub">撤销后该手机将立即失去对当前 DSH 实例的访问权限</p>
            </div>
            <button class="btn btn-sm" id="refreshBtn" type="button">刷新</button>
          </div>
          <div class="device-list" id="deviceList">
            <div class="empty">正在加载已配对设备…</div>
          </div>
        </section>
      </div>

      <div>
        <section class="card">
          <div class="card-head">
            <div>
              <h2 class="card-title">基础配置</h2>
              <p class="card-sub">仅保留常用轻量选项，保存后立即生效</p>
            </div>
          </div>

          <form id="configForm">
            <div class="field">
              <label for="displayNameInput">设备显示名称（可选）</label>
              <input id="displayNameInput" type="text" maxlength="64" placeholder="例如：家里的开发机 / Mac Studio" />
              <p class="hint">仅用于本控制台和识别区分，留空则显示实例 ID。</p>
            </div>

            <div class="field">
              <label for="ttlSelect">配对码有效期</label>
              <select id="ttlSelect">
                <option value="60000">1 分钟</option>
                <option value="180000">3 分钟</option>
                <option value="300000">5 分钟（默认）</option>
                <option value="600000">10 分钟</option>
              </select>
              <p class="hint">配对码仅可使用一次，到期或使用后自动失效。</p>
            </div>

            <div class="field">
              <label for="relayUrlInput">公网中转地址（可选，HTTPS）</label>
              <input id="relayUrlInput" type="url" placeholder="https://bridge.example.com（留空则沿用配置文件）" />
              <p class="hint">填写后会自动写入配对二维码，方便手机在蜂窝网络下无缝切换。</p>
            </div>

            <div style="display:flex;gap:8px;justify-content:flex-end;">
              <button class="btn btn-primary" id="saveConfigBtn" type="submit">保存基础配置</button>
            </div>
          </form>

          <div class="agent-box">
            <p><strong>进阶网络配置建议交给 Agent：</strong>自签名 TLS 证书、EasyTier 虚拟组网、443 WSS 中转、Cloudflare 隧道与 systemd 托管等细节配置，直接把提示词发给 DSH / AI Agent 即可自动完成。</p>
            <div>
              <button class="btn btn-sm" id="copyAgentPromptBtn" type="button">复制给 Agent 的配置提示词</button>
            </div>
          </div>

          <div class="kv-list" id="networkSummary"></div>
        </section>
      </div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    (() => {
      const API_PREFIX = ${JSON.stringify(safePrefix)};
      const ROUTE_LABELS = {
        lan: '局域网',
        easytier: '虚拟组网',
        relay: '服务器中转',
        tunnel: '公网隧道',
      };

      let state = null;
      let countdownTimer = null;
      let toastTimer = null;

      const $ = (id) => document.getElementById(id);

      function showToast(msg) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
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
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          showToast('已复制' + label);
        } catch {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          showToast('已复制' + label);
        }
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

      function updateCountdown() {
        if (!state || !state.expiresAt) return;
        const remainSec = Math.max(0, Math.floor((state.expiresAt - Date.now()) / 1000));
        if (remainSec <= 0) {
          $('ttlText').textContent = '已过期，正在自动刷新…';
          clearInterval(countdownTimer);
          countdownTimer = null;
          loadStatus();
          return;
        }
        const m = String(Math.floor(remainSec / 60)).padStart(2, '0');
        const s = String(remainSec % 60).padStart(2, '0');
        $('ttlText').textContent = '剩余 ' + m + ':' + s;
      }

      function renderState(data) {
        state = data;
        showError('');
        const title = data.basicConfig && data.basicConfig.displayName
          ? 'DSH Tether · ' + data.basicConfig.displayName
          : 'DSH Tether 控制台';
        $('hostTitle').textContent = title;
        $('instancePill').textContent = '实例: ' + (data.instanceId || '--');

        const tlsPill = $('tlsPill');
        if (data.tlsEnabled) {
          tlsPill.className = 'pill ok';
          tlsPill.innerHTML = '<span class="dot"></span>TLS 已启用';
        } else {
          tlsPill.className = 'pill warn';
          tlsPill.innerHTML = '<span class="dot"></span>仅本机 HTTP';
        }

        $('qrBox').innerHTML = data.qrSvg || '无法生成二维码';
        $('pairingCode').textContent = formatCode(data.pairingCode);

        clearInterval(countdownTimer);
        updateCountdown();
        countdownTimer = setInterval(updateCountdown, 1000);

        // Routes
        const routesEl = $('routesList');
        const entries = Object.entries(data.routes || {});
        routesEl.innerHTML = '';
        if (entries.length === 0) {
          routesEl.innerHTML = '<div class="empty">当前仅监听本机地址，暂无可用连接路线</div>';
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
            btn.addEventListener('click', () => copyText(url, (ROUTE_LABELS[key] || key) + '地址'));
            row.append(badge, text, btn);
            routesEl.appendChild(row);
          }
        }

        // Basic config form
        const cfg = data.basicConfig || {};
        $('displayNameInput').value = cfg.displayName || '';
        const ttlVal = String(cfg.pairingCodeTtlMs || 300000);
        const ttlSel = $('ttlSelect');
        if ([...ttlSel.options].some(o => o.value === ttlVal)) {
          ttlSel.value = ttlVal;
        } else {
          ttlSel.value = '300000';
        }
        $('relayUrlInput').value = cfg.relayUrl || '';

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
        listEl.innerHTML = '';
        if (devices.length === 0) {
          listEl.innerHTML = '<div class="empty">还没有已配对的手机设备，使用上方二维码扫码即可连接。</div>';
        } else {
          for (const dev of devices) {
            const row = document.createElement('div');
            row.className = 'device-row';
            const left = document.createElement('div');
            const name = document.createElement('div');
            name.className = 'device-name';
            name.textContent = dev.name || 'Tether 设备';
            const meta = document.createElement('div');
            meta.className = 'device-meta';
            meta.textContent = dev.deviceId + ' · 配对于 ' + formatTime(dev.createdAt);
            left.append(name, meta);

            const revokeBtn = document.createElement('button');
            revokeBtn.type = 'button';
            revokeBtn.className = 'btn btn-sm btn-danger';
            revokeBtn.textContent = '撤销访问';
            revokeBtn.addEventListener('click', () => revokeDevice(dev));

            row.append(left, revokeBtn);
            listEl.appendChild(row);
          }
        }
      }

      async function api(path, options) {
        const res = await fetch(API_PREFIX + path, {
          headers: { 'content-type': 'application/json' },
          ...options,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          throw new Error((data.error && data.error.message) || ('请求失败 (' + res.status + ')'));
        }
        return data;
      }

      async function loadStatus() {
        try {
          const data = await api('/web/status', { method: 'GET' });
          renderState(data);
        } catch (err) {
          showError('无法加载 DSH Tether 状态：' + err.message);
        }
      }

      async function rotateCode() {
        const btn = $('rotateBtn');
        btn.disabled = true;
        try {
          const data = await api('/web/pairing-code/rotate', { method: 'POST', body: '{}' });
          renderState(data);
          showToast('已生成新的配对码与二维码');
        } catch (err) {
          showError('刷新配对码失败：' + err.message);
        } finally {
          btn.disabled = false;
        }
      }

      async function revokeDevice(dev) {
        if (!window.confirm('确认撤销设备「' + (dev.name || dev.deviceId) + '」的访问权限？')) return;
        try {
          const data = await api('/web/devices/revoke', {
            method: 'POST',
            body: JSON.stringify({ deviceId: dev.deviceId }),
          });
          renderState(data);
          showToast('已撤销设备访问权限');
        } catch (err) {
          showError('撤销设备失败：' + err.message);
        }
      }

      async function saveConfig(ev) {
        ev.preventDefault();
        const btn = $('saveConfigBtn');
        btn.disabled = true;
        try {
          const payload = {
            displayName: $('displayNameInput').value.trim(),
            pairingCodeTtlMs: Number($('ttlSelect').value),
            relayUrl: $('relayUrlInput').value.trim(),
          };
          const data = await api('/web/config', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          renderState(data);
          showToast('基础配置已保存并生效');
        } catch (err) {
          showError('保存配置失败：' + err.message);
        } finally {
          btn.disabled = false;
        }
      }

      $('rotateBtn').addEventListener('click', rotateCode);
      $('refreshBtn').addEventListener('click', loadStatus);
      $('configForm').addEventListener('submit', saveConfig);
      $('copyUriBtn').addEventListener('click', () => copyText(state && state.pairUri, '配对链接'));
      $('copyCodeBtn').addEventListener('click', () => copyText(state && state.pairingCode, '配对码'));
      $('copyAgentPromptBtn').addEventListener('click', () => {
        const prompt = [
          '请帮我完成 DSH Tether (dsh-native-bridge) 插件的进阶网络配置：',
          '1. 检查并生成/配置当前主机的自签名 TLS 证书（覆盖局域网 IP 和虚拟组网 IP）与 DSH_NATIVE_BRIDGE_PAIRING_PEPPER；',
          '2. 根据本机网络环境配置 listenHost、extraListenHosts（如 EasyTier）以及可选的 443 WSS 中转或 Cloudflare 隧道；',
          '3. 重启 DSH 服务并验证 /tether 控制台与配对二维码可正常访问。',
        ].join('\\n');
        copyText(prompt, '给 Agent 的配置提示词');
      });

      loadStatus();
    })();
  </script>
</body>
</html>`
}
