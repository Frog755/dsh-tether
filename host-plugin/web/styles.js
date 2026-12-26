// Presentation layer shared by standalone and embedded consoles.
export const consoleStyles = `
:root {
  --bg:#f5f7fa; --surface:#fff; --surface-2:#f1f4f8;
  --text:#172033; --text-2:#48566b; --text-3:#59677d;
  --accent:#304fcb; --primary:#3656dd; --accent-hover:#2946c5;
  --success:#14733d; --warning:#985000; --danger:#b91c1c;
  --border:rgba(23,32,51,.12); --radius:18px; --shadow:none;
}
@media(prefers-color-scheme:dark) {
  :root {
    --bg:#0d1117; --surface:#161b22; --surface-2:#202731;
    --text:#f0f3f8; --text-2:#bec8d7; --text-3:#9aa8bc;
    --accent:#a9b9ff; --primary:#4261e0; --accent-hover:#3856ca;
    --success:#66da94; --warning:#facc65; --danger:#ff9292;
    --border:rgba(190,200,215,.16);
  }
}
body { font-size:14px; line-height:1.55 }
.page { max-width:1080px; padding:32px 32px 56px }
.header { margin-bottom:24px }
.brand,.brand>div,.card-head>div,.device-row>div,.grid>div { min-width:0 }
.logo { background:var(--primary); box-shadow:none }
.brand h1 { font-size:22px; font-weight:650 }
.brand p,.device-name,.device-meta,.kv span,.hint { overflow-wrap:anywhere }
.brand p { margin-top:4px; font-size:14px }
.pill { font-size:13px; min-height:32px }
#statusPill::before { content:''; width:7px; height:7px; background:currentColor; border-radius:50% }
.pill.failed { color:var(--danger); background:var(--danger-soft) }
.grid { grid-template-columns:minmax(0,1.12fr) minmax(0,1fr); gap:24px }
.card { padding:24px; box-shadow:none }
.card+.card { margin-top:24px }
.card-title { font-weight:600; line-height:1.4 }
.card-sub { font-size:14px; color:var(--text-2) }
.pairing-card .card-title { font-size:20px; font-weight:650 }
.pairing-card .card-head { margin-bottom:0 }
.qr-wrap { padding:24px 0; gap:12px; background:transparent; border:0 }
.qr-box {
  position:relative; width:min(100%,288px); height:auto; aspect-ratio:1;
  display:grid; place-items:center; padding:8px; border:0; box-shadow:none;
  background:#fff; color:#48566b; border-radius:16px; cursor:zoom-in;
  touch-action:manipulation; flex:none;
}
.qr-box:disabled { cursor:default }
.qr-box.expired svg { visibility:hidden }
.qr-box.expired::after { content:'配对码已失效'; position:absolute; color:#59677d }
.qr-box svg { animation:qr-appear 120ms ease-out }
.qr-wrap .hint { text-align:center }
.code-badge {
  display:inline-flex; gap:12px; align-items:center; justify-content:center;
  font-size:clamp(24px,5vw,32px); font-weight:650; letter-spacing:.06em;
  border-color:transparent; background:transparent; min-height:52px;
  max-width:100%; padding:4px 8px; cursor:pointer; touch-action:manipulation;
  font-variant-numeric:tabular-nums; white-space:nowrap;
}
.code-badge:hover:not(:disabled) { background:var(--surface-2) }
.code-badge:disabled { color:var(--text-3); cursor:default }
#copyIcon { font-size:21px; color:var(--accent); width:24px; letter-spacing:0 }
.code-row { gap:16px; min-height:40px }
.ttl-text { font-size:14px; color:var(--text-2); font-variant-numeric:tabular-nums }
.ttl-text.urgent { color:var(--warning) }
.qr-wrap .actions { width:min(100%,320px); margin-top:4px }
#copyUriBtn { width:100%; min-height:46px }
.btn {
  min-height:42px; justify-content:center; font:inherit; font-weight:600;
  touch-action:manipulation; transition:background-color 120ms,border-color 120ms,transform 140ms;
}
.btn-sm { min-height:36px; min-width:36px; font-size:13px; padding:6px 12px }
.btn-primary { background:var(--primary); color:#fff }
.btn-primary:hover:not(:disabled) { background:var(--accent-hover) }
.btn:active:not(:disabled),.code-badge:active:not(:disabled) { transform:scale(.98); transition-duration:80ms }
.btn[aria-busy=true] { cursor:progress }
#rotateBtn[aria-busy=true] span { animation:spin .8s linear infinite }
.route-head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding-top:20px; border-top:1px solid var(--border) }
.route-head h3 { margin:0; font-size:15px; font-weight:600 }
.routes-list { margin-top:12px; gap:8px }
.route-item { padding:8px 12px; border:0; min-width:0; font-size:13px; border-radius:12px }
.route-label { background:transparent; color:var(--text-2); font-size:13px; padding:0 }
.route-url { white-space:normal; overflow-wrap:anywhere }
.count { display:inline-block; color:var(--accent); background:var(--accent-soft); padding:1px 8px; font-size:13px; border-radius:20px; margin-left:4px }
.device-list { gap:8px }
.device-row { min-height:64px; border:0; padding:12px; gap:12px }
.device-row .btn { flex:none }
.device-name { font-size:15px; font-weight:600 }
.device-meta { font-family:inherit; font-size:13px; margin-top:4px }
.new-device { animation:arrive 200ms ease-out }
.removing { opacity:0; transition:opacity 180ms ease }
.empty { padding:24px 16px; font-size:14px }
fieldset { border:0; padding:0; margin:0; min-width:0 }
.field { margin-bottom:20px; gap:8px }
.field label { color:var(--text); font-size:14px }
.field input,.field select { min-height:42px; font-size:15px; border-radius:10px; min-width:0 }
.field input[aria-invalid=true] { border-color:var(--danger) }
.hint,.agent-box p,.kv { font-size:13px }
.form-actions { justify-content:flex-end; gap:12px }
.advanced { border-top:1px solid var(--border); padding-top:12px; margin-top:24px }
.advanced summary { cursor:pointer; padding:10px 0; color:var(--text-2); font-weight:600; touch-action:manipulation }
.advanced[open] .agent-box { animation:arrive 180ms ease-out }
.agent-box { background:var(--surface-2); border:0; padding:16px; margin-top:8px }
.kv { flex-wrap:wrap }
.kv span:last-child { min-width:0; overflow-wrap:anywhere }
.error-banner,.inline-error { font-size:14px; overflow-wrap:anywhere; color:var(--danger) }
.inline-error:empty { display:none }
.toast { max-width:calc(100vw - 32px); width:max-content; text-align:center; overflow-wrap:anywhere; font-size:14px; padding:12px 20px; bottom:max(24px,env(safe-area-inset-bottom)) }
dialog {
  color:var(--text); background:var(--surface); padding:24px;
  border:1px solid var(--border); border-radius:18px; width:min(440px,calc(100% - 32px));
  max-height:calc(100dvh - 32px); box-shadow:0 24px 80px rgba(0,0,0,.22);
}
dialog[open] { animation:dialog-in 180ms ease-out }
dialog::backdrop { background:rgba(5,10,22,.52) }
dialog .form-actions { margin-top:24px }
#zoomDialog { width:min(468px,calc(100% - 24px)) }
.large-qr { background:white; padding:8px; border-radius:12px; width:100%; aspect-ratio:1 }
.large-qr svg { display:block; width:100%; height:100% }
#manualText { width:100%; min-height:120px; resize:vertical; margin:16px 0; font:14px monospace; padding:12px; border-radius:10px; border:1px solid var(--border); color:var(--text); background:var(--surface-2) }
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,
summary:focus-visible,textarea:focus-visible,.field input:focus-visible,.field select:focus-visible {
  outline:3px solid var(--accent); outline-offset:3px;
}
.embedded { background:transparent }
.embedded .page { padding:12px }
.embedded .logo,.embedded .brand h1 { display:none }
.embedded .brand p { font-size:15px; font-weight:600; color:var(--text) }
.embedded .header { margin-bottom:16px }
.embedded .grid { gap:16px }
.embedded .card { padding:20px }
.embedded .card+.card { margin-top:16px }
@media(max-width:820px) {
  .grid { grid-template-columns:minmax(0,1fr) }
  .page { padding:20px 16px 40px }
  .header { gap:12px; margin-bottom:16px }
  .card { padding:20px }
}
@media(max-width:420px) {
  .card,.embedded .card { padding:16px }
  .grid { gap:16px }
  .card+.card { margin-top:16px }
  .logo { width:38px; height:38px }
  .pills { gap:6px }
  .route-item { padding:8px; flex-wrap:wrap }
  .route-url { flex-basis:100%; order:3 }
  .device-row { flex-wrap:wrap; padding:12px }
  .form-actions .btn { flex:1 1 100px }
  .qr-wrap { padding:20px 0 }
  dialog { padding:16px }
}
@media(any-pointer:coarse) {
  .btn,.btn-sm,#copyUriBtn { min-width:44px; min-height:48px }
  .field input,.field select { min-height:48px; font-size:16px }
  .device-row { min-height:72px }
  .actions,.device-list { gap:12px }
  .advanced summary { min-height:48px }
}
@keyframes qr-appear { from { opacity:.3 } }
@keyframes arrive { from { opacity:0; transform:translateY(6px) } }
@keyframes dialog-in { from { opacity:0; transform:scale(.98) } }
@keyframes spin { to { transform:rotate(360deg) } }
@media(prefers-reduced-motion:reduce) {
  *,*::before,*::after {
    animation-duration:.01ms!important; animation-iteration-count:1!important;
    transition-duration:.01ms!important; scroll-behavior:auto!important;
  }
}
`
