// DSH Web native client integration for DSH Tether (dsh-native-bridge).
// Loaded automatically by DSH Web when installed as a bundle package.
// Zero build step: uses React.createElement directly and DSH design tokens.

window.__ModuleLoader__.load({
  id: 'dsh-native-bridge',
  factory(require) {
    const { createElement: h } = require('react')

    const STYLE_ID = 'dsh-native-bridge/tether-client.css'
    const CSS = `
.dsht_root{display:flex;flex-direction:column;gap:12px;width:100%;max-width:960px;color:var(--dsw-alias-label-primary)}
.dsht_head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dsht_title{margin:0;font-size:18px;font-weight:600}
.dsht_btn{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;font-size:13px;line-height:18px;padding:5px 12px;display:inline-flex;align-items:center;gap:6px;text-decoration:none}
.dsht_btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dsht_frame{width:100%;height:min(78vh,760px);border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-bg-layer-1)}
.dsht_footAction{flex:none;width:28px;height:28px;margin:0 2px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;text-decoration:none}
.dsht_footAction:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsht_root{max-width:1080px;min-width:0}
.dsht_frame{box-sizing:border-box;height:clamp(520px,80vh,900px);border:0;background:transparent}
.dsht_btn,.dsht_footAction{box-sizing:border-box;touch-action:manipulation;justify-content:center}
.dsht_btn{min-height:38px;font-size:14px}
.dsht_footAction{width:36px;height:36px}
.dsht_btn:focus-visible,.dsht_footAction:focus-visible{outline:3px solid var(--dsw-alias-label-primary);outline-offset:2px}
@media(any-pointer:coarse){.dsht_btn{min-height:44px}.dsht_footAction{width:44px;height:44px}}
`
    if (typeof document !== 'undefined' && document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`) === null) {
      const tag = document.createElement('style')
      tag.dataset.pluginCss = STYLE_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    const NS = 'dsh-native-bridge'
    const DICT = {
      'zh-CN': {
        nav: 'Tether 手机端',
        openTab: '在新标签页打开',
        footerTitle: '打开 DSH Tether 配对控制台',
      },
      en: {
        nav: 'Tether Mobile',
        openTab: 'Open in new tab',
        footerTitle: 'Open DSH Tether Pairing Console',
      },
    }

    function getConsoleUrl(embedded = false) {
      const url = new URL('/tether', window.location.origin)
      if (embedded) url.searchParams.set('embedded', '1')
      return url.href
    }

    function TetherSettingsSection({ t }) {
      const consoleUrl = getConsoleUrl()
      return h('div', { className: 'dsht_root' },
        h('div', { className: 'dsht_head' },
          h('h2', { className: 'dsht_title' }, t('nav')),
          h('a', {
            className: 'dsht_btn',
            href: consoleUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
          }, t('openTab')),
        ),
        h('iframe', {
          className: 'dsht_frame',
          src: getConsoleUrl(true),
          title: t('footerTitle'),
        }),
      )
    }

    function TetherFooterAction({ t }) {
      return h('a', {
        className: 'dsht_footAction',
        href: getConsoleUrl(),
        target: '_blank',
        rel: 'noopener noreferrer',
        title: t('footerTitle'),
        'aria-label': t('footerTitle'),
      },
        h('svg', { width: 19, height: 19, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
          h('rect', { x: 6, y: 2.5, width: 12, height: 19, rx: 2.5, stroke: 'currentColor', strokeWidth: 1.8 }),
          h('circle', { cx: 12, cy: 17.5, r: 1, fill: 'currentColor' }),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const off = ctx.locale.register(NS, DICT)
          return () => { if (typeof off === 'function') off() }
        }, 'dsh-native-bridge: locale')
        const t = ctx.locale.bind(NS)

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'tether',
          order: 25,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t }),
        }, TetherSettingsSection))

        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'tether-console',
          order: 15,
          label: () => t('footerTitle'),
          locale: NS,
          inject: () => ({ t }),
        }, TetherFooterAction))
      },
    }
  },
})
