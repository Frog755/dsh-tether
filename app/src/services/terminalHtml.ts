import type { ThemeMode } from '../core/types.ts';
import { XTERM_CSS, XTERM_FIT_JS, XTERM_JS } from './xtermVendor.ts';

export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground?: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const TERMINAL_DARK_PALETTE: TerminalPalette = {
  background: '#121316',
  foreground: '#E6EDF3',
  cursor: '#679EFE',
  cursorAccent: '#121316',
  selectionBackground: 'rgba(103, 158, 254, 0.32)',
  black: '#484F58',
  red: '#FF7B72',
  green: '#3FB950',
  yellow: '#D29922',
  blue: '#58A6FF',
  magenta: '#BC8CFF',
  cyan: '#39C5CF',
  white: '#B1BAC4',
  brightBlack: '#6E7681',
  brightRed: '#FFA198',
  brightGreen: '#56D364',
  brightYellow: '#E3B341',
  brightBlue: '#79C0FF',
  brightMagenta: '#D2A8FF',
  brightCyan: '#56D4DD',
  brightWhite: '#F0F6FC',
};

export const TERMINAL_LIGHT_PALETTE: TerminalPalette = {
  background: '#FAFAFB',
  foreground: '#1F2328',
  cursor: '#4D6BFE',
  cursorAccent: '#FAFAFB',
  selectionBackground: 'rgba(77, 107, 254, 0.22)',
  black: '#24292F',
  red: '#CF222E',
  green: '#1A7F37',
  yellow: '#9A6700',
  blue: '#0969DA',
  magenta: '#8250DF',
  cyan: '#1B7C83',
  white: '#6E7781',
  brightBlack: '#57606A',
  brightRed: '#A40E26',
  brightGreen: '#116329',
  brightYellow: '#7D4E00',
  brightBlue: '#0550AE',
  brightMagenta: '#6639BA',
  brightCyan: '#136066',
  brightWhite: '#1F2328',
};

export function getTerminalPalette(mode: ThemeMode): TerminalPalette {
  return mode === 'light' ? TERMINAL_LIGHT_PALETTE : TERMINAL_DARK_PALETTE;
}

/**
 * Self-contained 100% offline VT100/xterm.js terminal WebView HTML.
 * Embeds @xterm/xterm + @xterm/addon-fit locally (zero CDN requests) so it works
 * seamlessly across LAN, EasyTier private meshes, and 443 WSS relays.
 */
export function buildTerminalHtml(initialFontSize = 13, initialMode: ThemeMode = 'dark'): string {
  const initialPalette = getTerminalPalette(initialMode);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover" />
<style>
${XTERM_CSS}
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: ${initialPalette.background};
    color: ${initialPalette.foreground};
  }
  #terminal-root {
    width: 100%;
    height: 100%;
    padding: 6px 8px 4px 8px;
    overflow: hidden;
  }
  .xterm {
    width: 100%;
    height: 100%;
  }
  .xterm-viewport {
    -webkit-overflow-scrolling: touch;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  .xterm-viewport::-webkit-scrollbar {
    width: 4px;
  }
  .xterm-viewport::-webkit-scrollbar-thumb {
    background: rgba(128, 128, 128, 0.35);
    border-radius: 4px;
  }
</style>
</head>
<body>
<div id="terminal-root"></div>
<script>
${XTERM_JS}
</script>
<script>
${XTERM_FIT_JS}
</script>
<script>
(function() {
  const PALETTES = {
    dark: ${JSON.stringify(TERMINAL_DARK_PALETTE)},
    light: ${JSON.stringify(TERMINAL_LIGHT_PALETTE)},
  };

  function send(msg) {
    if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  }

  const root = document.getElementById('terminal-root');
  const TerminalCtor = window.Terminal;
  const FitAddonCtor = window.FitAddon && (window.FitAddon.FitAddon || window.FitAddon);

  let currentFontSize = ${Math.max(10, Math.min(22, initialFontSize))};
  let currentMode = ${JSON.stringify(initialMode)};
  let lastSizeKey = '';
  let lastScrollKey = '';
  let fitTimer = null;

  const term = new TerminalCtor({
    fontSize: currentFontSize,
    fontFamily: "ui-monospace, 'JetBrains Mono', 'SFMono-Regular', Menlo, Monaco, Consolas, monospace",
    lineHeight: 1.28,
    letterSpacing: 0,
    cursorBlink: true,
    cursorStyle: 'bar',
    scrollback: 5000,
    convertEol: false,
    macOptionIsMeta: true,
    allowProposedApi: false,
    theme: PALETTES[currentMode] || PALETTES.dark,
  });

  const fitAddon = new FitAddonCtor();
  term.loadAddon(fitAddon);
  term.open(root);

  function reportScrollState() {
    try {
      const buf = term.buffer && term.buffer.active;
      if (!buf) return;
      const isAlternate = buf.type === 'alternate';
      const atBottom = isAlternate || buf.viewportY >= buf.baseY;
      const key = (atBottom ? '1' : '0') + ':' + (isAlternate ? '1' : '0');
      if (key !== lastScrollKey) {
        lastScrollKey = key;
        send({ type: 'scroll', atBottom: atBottom, isAlternate: isAlternate });
      }
    } catch (_) {}
  }

  function runFit(forceReport) {
    try {
      if (root.clientWidth < 30 || root.clientHeight < 30) return;
      fitAddon.fit();
      const cols = Math.max(20, Math.min(240, term.cols || 80));
      const rows = Math.max(4, Math.min(120, term.rows || 24));
      const key = cols + 'x' + rows;
      if (forceReport || key !== lastSizeKey) {
        lastSizeKey = key;
        send({ type: 'resize', cols: cols, rows: rows });
      }
      reportScrollState();
    } catch (_) {}
  }

  function scheduleFit(delayMs, forceReport) {
    if (fitTimer) clearTimeout(fitTimer);
    fitTimer = setTimeout(function() {
      fitTimer = null;
      requestAnimationFrame(function() { runFit(Boolean(forceReport)); });
    }, typeof delayMs === 'number' ? delayMs : 48);
  }

  term.onData(function(data) {
    if (data) send({ type: 'input', data: data });
  });

  term.onScroll(reportScrollState);
  term.onWriteParsed(reportScrollState);
  if (term.buffer && typeof term.buffer.onBufferChange === 'function') {
    term.buffer.onBufferChange(reportScrollState);
  }

  // Smooth pinch-to-zoom font scaling inside the terminal viewport.
  let pinchStartDist = 0;
  let pinchStartFont = currentFontSize;
  function touchDist(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  root.addEventListener('touchstart', function(e) {
    if (e.touches && e.touches.length === 2) {
      pinchStartDist = touchDist(e.touches);
      pinchStartFont = currentFontSize;
    }
  }, { passive: true });

  root.addEventListener('touchmove', function(e) {
    if (e.touches && e.touches.length === 2 && pinchStartDist > 0) {
      const dist = touchDist(e.touches);
      const ratio = dist / pinchStartDist;
      const next = Math.max(10, Math.min(22, Math.round(pinchStartFont * ratio)));
      if (next !== currentFontSize) {
        currentFontSize = next;
        term.options.fontSize = next;
        scheduleFit(30, false);
        send({ type: 'fontSize', fontSize: next });
      }
    }
  }, { passive: true });

  root.addEventListener('touchend', function(e) {
    if (!e.touches || e.touches.length < 2) pinchStartDist = 0;
  }, { passive: true });

  // Tap to focus keyboard unless user has an active selection.
  root.addEventListener('click', function() {
    if (!term.hasSelection()) {
      term.focus();
    }
  });

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(function() { scheduleFit(45, false); });
    ro.observe(root);
  }
  window.addEventListener('resize', function() { scheduleFit(45, false); });

  function getVisibleBufferText() {
    try {
      const buf = term.buffer.active;
      const start = Math.max(0, buf.viewportY);
      const end = Math.min(buf.length, start + term.rows);
      const lines = [];
      for (let i = start; i < end; i++) {
        const line = buf.getLine(i);
        if (line) lines.push(line.translateToString(true));
      }
      return lines.join('\\n').trimEnd();
    } catch (_) {
      return '';
    }
  }

  window.__dshTerm = {
    reset: function(screenText) {
      term.reset();
      if (screenText) {
        const normalized =
          screenText.indexOf('\\r') === -1 && screenText.indexOf('\\x1b') === -1
            ? screenText.replace(/\\n/g, '\\r\\n')
            : screenText;
        term.write(normalized, function() {
          term.scrollToBottom();
          reportScrollState();
        });
      } else {
        reportScrollState();
      }
      scheduleFit(40, true);
    },
    append: function(chunk) {
      if (!chunk) return;
      term.write(chunk, reportScrollState);
    },
    setFontSize: function(px) {
      const next = Math.max(10, Math.min(22, Math.round(px)));
      if (next === currentFontSize) return;
      currentFontSize = next;
      term.options.fontSize = next;
      scheduleFit(30, false);
    },
    setTheme: function(mode) {
      currentMode = mode === 'light' ? 'light' : 'dark';
      const pal = PALETTES[currentMode];
      document.documentElement.style.background = pal.background;
      document.body.style.background = pal.background;
      document.body.style.color = pal.foreground;
      term.options.theme = pal;
    },
    fit: function(force) {
      scheduleFit(35, Boolean(force));
    },
    scrollToBottom: function() {
      term.scrollToBottom();
      reportScrollState();
    },
    clear: function() {
      term.clear();
      reportScrollState();
    },
    getSelection: function() {
      const sel = term.getSelection();
      if (sel && sel.length > 0) {
        send({ type: 'selection', text: sel, source: 'selection' });
      } else {
        const visible = getVisibleBufferText();
        send({ type: 'selection', text: visible, source: 'screen' });
      }
    },
    focus: function() { term.focus(); },
    blur: function() { term.blur(); },
  };

  setTimeout(function() {
    runFit(true);
    send({ type: 'ready' });
  }, 60);
})();
</script>
</body>
</html>`;
}
