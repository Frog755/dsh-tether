/**
 * Self-contained offline dark ANSI terminal WebView HTML.
 * Uses zero external CDN requests so it works cleanly inside EasyTier private networks.
 */
export function buildTerminalHtml(initialFontSize = 13): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    background: #0b0e14; color: #e6edf3;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    overflow: hidden;
  }
  #screen {
    width: 100%; height: 100%;
    padding: 8px 10px 18px 10px;
    overflow-y: auto; overflow-x: auto;
    white-space: pre-wrap; word-break: break-all;
    font-size: ${initialFontSize}px; line-height: 1.38;
    -webkit-user-select: text; user-select: text;
  }
  #capture {
    position: fixed; left: -9999px; top: 0; width: 1px; height: 1px; opacity: 0;
  }
</style>
</head>
<body>
<pre id="screen"></pre>
<textarea id="capture" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false"></textarea>
<script>
(function() {
  const screen = document.getElementById('screen');
  const capture = document.getElementById('capture');
  let raw = '';
  let lastSize = '';

  const ANSI_COLORS = {
    30: '#484f58', 31: '#ff7b72', 32: '#7ee787', 33: '#d29922',
    34: '#79c0ff', 35: '#d2a8ff', 36: '#56d4dd', 37: '#e6edf3',
    90: '#6e7681', 91: '#ffa198', 92: '#56d364', 93: '#e3b341',
    94: '#a5d6ff', 95: '#e2c5ff', 96: '#76e3ea', 97: '#ffffff',
  };

  function escapeHtml(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function renderAnsi(input) {
    // Strip OSC sequences and normalize CR overwrites simply.
    const cleaned = input.replace(/\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)/g, '')
                         .replace(/\\x1b\\[[0-9;?]*[A-LN-Za-z]/g, '')
                         .replace(/\\r\\n/g, '\\n');
    const lines = cleaned.split('\\n').map(function(line) {
      const idx = line.lastIndexOf('\\r');
      return idx >= 0 ? line.slice(idx + 1) : line;
    });
    const text = lines.join('\\n');
    let out = '';
    let openSpan = false;
    const regex = /\\x1b\\[([0-9;]*)m/g;
    let last = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      out += escapeHtml(text.slice(last, match.index));
      const codes = (match[1] || '0').split(';').map(Number);
      for (const code of codes) {
        if (code === 0) {
          if (openSpan) { out += '</span>'; openSpan = false; }
        } else if (ANSI_COLORS[code]) {
          if (openSpan) out += '</span>';
          out += '<span style="color:' + ANSI_COLORS[code] + '">';
          openSpan = true;
        } else if (code === 1) {
          if (openSpan) out += '</span>';
          out += '<span style="font-weight:700">';
          openSpan = true;
        }
      }
      last = regex.lastIndex;
    }
    out += escapeHtml(text.slice(last));
    if (openSpan) out += '</span>';
    return out;
  }

  function repaint() {
    if (raw.length > 200000) raw = raw.slice(raw.length - 160000);
    screen.innerHTML = renderAnsi(raw);
    screen.scrollTop = screen.scrollHeight;
  }

  function send(msg) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  }

  function reportSize() {
    const fs = parseFloat(getComputedStyle(screen).fontSize) || 13;
    const charW = fs * 0.62;
    const lineH = fs * 1.38;
    const cols = Math.max(20, Math.min(200, Math.floor((screen.clientWidth - 20) / charW)));
    const rows = Math.max(8, Math.min(100, Math.floor((screen.clientHeight - 26) / lineH)));
    const key = cols + 'x' + rows;
    if (key !== lastSize) {
      lastSize = key;
      send({ type: 'resize', cols: cols, rows: rows });
    }
  }

  window.__dshTerm = {
    reset: function(text) { raw = text || ''; repaint(); reportSize(); },
    append: function(text) { raw += text || ''; repaint(); },
    setFontSize: function(px) { screen.style.fontSize = px + 'px'; reportSize(); },
    getSelection: function() {
      const sel = String(window.getSelection() || '');
      send({ type: 'selection', text: sel || raw.slice(-4000) });
    },
    focus: function() { capture.focus(); }
  };

  screen.addEventListener('click', function() {
    if (!String(window.getSelection() || '')) capture.focus();
  });

  capture.addEventListener('input', function() {
    if (capture.value) {
      send({ type: 'input', data: capture.value });
      capture.value = '';
    }
  });

  capture.addEventListener('keydown', function(e) {
    if (e.key === 'Enter') { e.preventDefault(); send({ type: 'input', data: '\\r' }); }
    else if (e.key === 'Backspace') { e.preventDefault(); send({ type: 'input', data: '\\x7f' }); }
    else if (e.key === 'Tab') { e.preventDefault(); send({ type: 'input', data: '\\t' }); }
    else if (e.key === 'Escape') { e.preventDefault(); send({ type: 'input', data: '\\x1b' }); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); send({ type: 'input', data: '\\x1b[A' }); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); send({ type: 'input', data: '\\x1b[B' }); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); send({ type: 'input', data: '\\x1b[C' }); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); send({ type: 'input', data: '\\x1b[D' }); }
  });

  window.addEventListener('resize', reportSize);
  setTimeout(reportSize, 120);
  send({ type: 'ready' });
})();
</script>
</body>
</html>`;
}
