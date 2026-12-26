import type { SessionStatusKind } from './sync.ts';
import type { TerminalInfo } from './types.ts';

export type ModifierMode = 'off' | 'oneshot' | 'locked';
export type ModifierKey = 'ctrl' | 'alt';

export interface ModifierState {
  ctrl: ModifierMode;
  alt: ModifierMode;
}

export const IDLE_MODIFIER_STATE: Readonly<ModifierState> = Object.freeze({
  ctrl: 'off',
  alt: 'off',
});

export interface ActiveModifierEntry {
  modifier: ModifierKey;
  label: string;
  mode: Exclude<ModifierMode, 'off'>;
  modeLabel: string;
  visibleOnPage: boolean;
}

export interface ModifierVisualSpec {
  mode: ModifierMode;
  showLockOutline: boolean;
  showOneShotIndicator: boolean;
  invertedFill: boolean;
  borderWidth: number;
  fontWeight: '600' | '700' | '800';
  stateBadgeText: string;
}

export interface TerminalModifierLifecycleSnapshot {
  sessionId: string;
  terminalId: string | null;
  attachmentId: string | null;
  phase: TerminalConnectionPhase;
  terminalState?: TerminalInfo['state'] | null;
  writable: boolean;
}

export type ModifierReleaseReason = 'terminal-switch' | 'disconnected' | 'unavailable';

export interface ExtraKeySpec {
  id: string;
  label: string;
  data?: string;
  modifier?: 'ctrl' | 'alt';
  danger?: boolean;
  /** Only directional / navigation keys should repeat when held. Never ^C / ^D. */
  repeatable?: boolean;
  accessibilityLabel?: string;
}

export const DEFAULT_TERMINAL_FONT_SIZE = 14;
export const MIN_TERMINAL_FONT_SIZE = 10;
export const MAX_TERMINAL_FONT_SIZE = 24;

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.max(MIN_TERMINAL_FONT_SIZE, Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size)));
}

/**
 * Core key catalog shared across responsive 2-row and compact 1-row layouts.
 * Notice: arrows are explicitly repeatable; destructive control keys (^C, ^D) never repeat.
 */
const KEY_MAP = {
  esc: { id: 'esc', label: 'ESC', data: '\x1b', accessibilityLabel: 'Escape 键' },
  tab: { id: 'tab', label: 'TAB', data: '\t', accessibilityLabel: 'Tab 键' },
  ctrl: { id: 'ctrl', label: 'CTRL', modifier: 'ctrl', accessibilityLabel: 'Control 修饰键' },
  alt: { id: 'alt', label: 'ALT', modifier: 'alt', accessibilityLabel: 'Alt 修饰键' },
  up: { id: 'up', label: '↑', data: '\x1b[A', repeatable: true, accessibilityLabel: '上方向键' },
  ctrlC: { id: 'ctrl-c', label: '^C', data: '\x03', danger: true, repeatable: false, accessibilityLabel: '中断 Ctrl+C' },
  slash: { id: 'slash', label: '/', data: '/', accessibilityLabel: '斜杠' },
  dash: { id: 'dash', label: '-', data: '-', accessibilityLabel: '连字符' },
  pipe: { id: 'pipe', label: '|', data: '|', accessibilityLabel: '管道符' },
  left: { id: 'left', label: '←', data: '\x1b[D', repeatable: true, accessibilityLabel: '左方向键' },
  down: { id: 'down', label: '↓', data: '\x1b[B', repeatable: true, accessibilityLabel: '下方向键' },
  right: { id: 'right', label: '→', data: '\x1b[C', repeatable: true, accessibilityLabel: '右方向键' },
  home: { id: 'home', label: 'HOME', data: '\x1b[H', accessibilityLabel: '行首 Home' },
  end: { id: 'end', label: 'END', data: '\x1b[F', accessibilityLabel: '行尾 End' },
  pgup: { id: 'pgup', label: 'PGUP', data: '\x1b[5~', accessibilityLabel: '上一页 PageUp' },
  pgdn: { id: 'pgdn', label: 'PGDN', data: '\x1b[6~', accessibilityLabel: '下一页 PageDown' },
  ctrlL: { id: 'ctrl-l', label: '^L', data: '\x0c', repeatable: false, accessibilityLabel: '清屏 Ctrl+L' },
  ctrlD: { id: 'ctrl-d', label: '^D', data: '\x04', danger: true, repeatable: false, accessibilityLabel: '结束输入 Ctrl+D' },
  tilde: { id: 'tilde', label: '~', data: '~', accessibilityLabel: '波浪号' },
  backslash: { id: 'backslash', label: '\\', data: '\\', accessibilityLabel: '反斜杠' },
  underscore: { id: 'underscore', label: '_', data: '_', accessibilityLabel: '下划线' },
  colon: { id: 'colon', label: ':', data: ':', accessibilityLabel: '冒号' },
  semicolon: { id: 'semicolon', label: ';', data: ';', accessibilityLabel: '分号' },
  dollar: { id: 'dollar', label: '$', data: '$', accessibilityLabel: '美元符号' },
} as const satisfies Record<string, ExtraKeySpec>;

/**
 * Default 2-page key roster (backward-compatible export).
 * Each page has 12 keys arranged as 2 rows x 6 keys on wide screens.
 */
export const EXTRA_KEY_PAGES: ReadonlyArray<ReadonlyArray<ExtraKeySpec>> = [
  [
    KEY_MAP.esc,
    KEY_MAP.tab,
    KEY_MAP.ctrl,
    KEY_MAP.alt,
    KEY_MAP.up,
    KEY_MAP.ctrlC,
    KEY_MAP.slash,
    KEY_MAP.dash,
    KEY_MAP.pipe,
    KEY_MAP.left,
    KEY_MAP.down,
    KEY_MAP.right,
  ],
  [
    KEY_MAP.home,
    KEY_MAP.end,
    KEY_MAP.pgup,
    KEY_MAP.pgdn,
    KEY_MAP.ctrlL,
    KEY_MAP.ctrlD,
    KEY_MAP.tilde,
    KEY_MAP.backslash,
    KEY_MAP.underscore,
    KEY_MAP.colon,
    KEY_MAP.semicolon,
    KEY_MAP.dollar,
  ],
];

export interface ExtraKeyGridPage {
  id: string;
  label: string;
  rows: ReadonlyArray<ReadonlyArray<ExtraKeySpec>>;
}

const COMPACT_KEY_ORDER: ReadonlyArray<ExtraKeySpec> = [
  KEY_MAP.esc,
  KEY_MAP.tab,
  KEY_MAP.ctrl,
  KEY_MAP.alt,
  KEY_MAP.ctrlC,
  KEY_MAP.left,
  KEY_MAP.down,
  KEY_MAP.up,
  KEY_MAP.right,
  KEY_MAP.slash,
  KEY_MAP.dash,
  KEY_MAP.pipe,
  KEY_MAP.tilde,
  KEY_MAP.backslash,
  KEY_MAP.underscore,
  KEY_MAP.colon,
  KEY_MAP.semicolon,
  KEY_MAP.dollar,
  KEY_MAP.home,
  KEY_MAP.end,
  KEY_MAP.pgup,
  KEY_MAP.pgdn,
  KEY_MAP.ctrlL,
  KEY_MAP.ctrlD,
];

/**
 * Computes responsive pages for the extra-keys toolbar so every key maintains
 * >= 48dp width x 48dp height across 320dp, 360dp, 393dp, 412dp, and tablets.
 * Reserves 1 rightmost column for page-switch (row 1) and fold/expand (row 2)
 * in 2-row mode, or 2 utility slots in compact 1-row mode.
 */
export function buildResponsiveKeyPages(
  windowWidth: number,
  compact: boolean,
): ReadonlyArray<ExtraKeyGridPage> {
  const safeWidth = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 360;
  // Horizontal padding 8dp * 2 = 16dp, gap 4dp between cells, min 48dp per cell.
  const totalCols = Math.max(4, Math.min(8, Math.floor((safeWidth - 16 + 4) / (48 + 4))));

  if (compact) {
    const keySlots = Math.max(2, totalCols - 2);
    const pages: ExtraKeyGridPage[] = [];
    for (let i = 0; i < COMPACT_KEY_ORDER.length; i += keySlots) {
      const idx = pages.length + 1;
      pages.push({
        id: `compact-${idx}`,
        label: `单排 ${idx}`,
        rows: [COMPACT_KEY_ORDER.slice(i, i + keySlots)],
      });
    }
    return pages;
  }

  // Wide screens (>= 392dp => totalCols >= 7): 6 key columns + 1 utility column.
  // Exact §7.7 2-row inverted-T layout.
  if (totalCols >= 7) {
    return [
      {
        id: 'nav',
        label: '常用',
        rows: [
          [KEY_MAP.esc, KEY_MAP.tab, KEY_MAP.ctrl, KEY_MAP.alt, KEY_MAP.up, KEY_MAP.ctrlC],
          [KEY_MAP.slash, KEY_MAP.dash, KEY_MAP.pipe, KEY_MAP.left, KEY_MAP.down, KEY_MAP.right],
        ],
      },
      {
        id: 'sym',
        label: '符号',
        rows: [
          [KEY_MAP.home, KEY_MAP.end, KEY_MAP.pgup, KEY_MAP.pgdn, KEY_MAP.ctrlL, KEY_MAP.ctrlD],
          [KEY_MAP.tilde, KEY_MAP.backslash, KEY_MAP.underscore, KEY_MAP.colon, KEY_MAP.semicolon, KEY_MAP.dollar],
        ],
      },
    ];
  }

  // Standard compact phone (~360dp => totalCols === 6): 5 key columns + 1 utility column.
  // Preserves true inverted-T arrows (↑ above ↓, flanked by ← and →) with >= 54dp cells.
  if (totalCols === 6) {
    return [
      {
        id: 'nav',
        label: '常用',
        rows: [
          [KEY_MAP.esc, KEY_MAP.tab, KEY_MAP.ctrl, KEY_MAP.up, KEY_MAP.ctrlC],
          [KEY_MAP.alt, KEY_MAP.slash, KEY_MAP.left, KEY_MAP.down, KEY_MAP.right],
        ],
      },
      {
        id: 'sym',
        label: '符号',
        rows: [
          [KEY_MAP.dash, KEY_MAP.pipe, KEY_MAP.tilde, KEY_MAP.backslash, KEY_MAP.ctrlL],
          [KEY_MAP.underscore, KEY_MAP.colon, KEY_MAP.semicolon, KEY_MAP.dollar, KEY_MAP.ctrlD],
        ],
      },
      {
        id: 'page',
        label: '翻页',
        rows: [
          [KEY_MAP.home, KEY_MAP.end, KEY_MAP.pgup, KEY_MAP.pgdn, KEY_MAP.esc],
          [KEY_MAP.tab, KEY_MAP.ctrl, KEY_MAP.alt, KEY_MAP.slash, KEY_MAP.dash],
        ],
      },
    ];
  }

  // Narrow screens (<= 320dp => totalCols <= 5): 4 key columns + 1 utility column (>= 57dp cells).
  // Still preserves true inverted-T arrows on Page 1.
  return [
    {
      id: 'nav',
      label: '常用',
      rows: [
        [KEY_MAP.esc, KEY_MAP.tab, KEY_MAP.up, KEY_MAP.ctrlC],
        [KEY_MAP.ctrl, KEY_MAP.left, KEY_MAP.down, KEY_MAP.right],
      ],
    },
    {
      id: 'sym',
      label: '符号',
      rows: [
        [KEY_MAP.alt, KEY_MAP.slash, KEY_MAP.dash, KEY_MAP.pipe],
        [KEY_MAP.tilde, KEY_MAP.backslash, KEY_MAP.underscore, KEY_MAP.ctrlL],
      ],
    },
    {
      id: 'page',
      label: '翻页',
      rows: [
        [KEY_MAP.home, KEY_MAP.end, KEY_MAP.pgup, KEY_MAP.pgdn],
        [KEY_MAP.colon, KEY_MAP.semicolon, KEY_MAP.dollar, KEY_MAP.ctrlD],
      ],
    },
  ];
}

export function nextModifierOnTap(current: ModifierMode): ModifierMode {
  if (current === 'off') return 'oneshot';
  return 'off';
}

export function nextModifierOnLongPress(current: ModifierMode): ModifierMode {
  return current === 'locked' ? 'off' : 'locked';
}

export function hasActiveModifiers(ctrl: ModifierMode, alt: ModifierMode): boolean {
  return ctrl !== 'off' || alt !== 'off';
}

export function getModifierLabel(modifier: ModifierKey): string {
  return modifier === 'ctrl' ? 'CTRL' : 'ALT';
}

export function getModifierModeLabel(mode: ModifierMode): string {
  if (mode === 'locked') return '已锁定';
  if (mode === 'oneshot') return '单次';
  return '空闲';
}

export function getModifierVisualSpec(mode: ModifierMode): ModifierVisualSpec {
  if (mode === 'locked') {
    return {
      mode: 'locked',
      showLockOutline: true,
      showOneShotIndicator: false,
      invertedFill: true,
      borderWidth: 1.5,
      fontWeight: '800',
      stateBadgeText: '已锁定',
    };
  }
  if (mode === 'oneshot') {
    return {
      mode: 'oneshot',
      showLockOutline: false,
      showOneShotIndicator: true,
      invertedFill: false,
      borderWidth: 1.5,
      fontWeight: '700',
      stateBadgeText: '单次',
    };
  }
  return {
    mode: 'off',
    showLockOutline: false,
    showOneShotIndicator: false,
    invertedFill: false,
    borderWidth: 0.5,
    fontWeight: '600',
    stateBadgeText: '',
  };
}

export function getPageVisibleModifiers(
  page: ExtraKeyGridPage | null | undefined,
): ReadonlySet<ModifierKey> {
  const visible = new Set<ModifierKey>();
  if (!page) return visible;
  for (const row of page.rows) {
    for (const spec of row) {
      if (spec.modifier) visible.add(spec.modifier);
    }
  }
  return visible;
}

export function getActiveModifiers(
  ctrlMode: ModifierMode,
  altMode: ModifierMode,
  activePage?: ExtraKeyGridPage | null,
): ActiveModifierEntry[] {
  const visible = getPageVisibleModifiers(activePage);
  const entries: ActiveModifierEntry[] = [];
  if (ctrlMode !== 'off') {
    entries.push({
      modifier: 'ctrl',
      label: getModifierLabel('ctrl'),
      mode: ctrlMode,
      modeLabel: getModifierModeLabel(ctrlMode),
      visibleOnPage: visible.has('ctrl'),
    });
  }
  if (altMode !== 'off') {
    entries.push({
      modifier: 'alt',
      label: getModifierLabel('alt'),
      mode: altMode,
      modeLabel: getModifierModeLabel(altMode),
      visibleOnPage: visible.has('alt'),
    });
  }
  return entries;
}

export function shouldShowActiveModifierStrip(
  ctrlMode: ModifierMode,
  altMode: ModifierMode,
  activePage?: ExtraKeyGridPage | null,
): boolean {
  const active = getActiveModifiers(ctrlMode, altMode, activePage);
  return active.some(entry => !entry.visibleOnPage);
}

export function formatModifierAccessibilityLabel(
  label: string,
  mode: ModifierMode,
): string {
  if (mode === 'locked') {
    return `${label}，已锁定，轻点解除`;
  }
  if (mode === 'oneshot') {
    return `${label}，单次生效，轻点解除，长按锁定`;
  }
  return `${label}，空闲，轻点单次生效，长按锁定`;
}

export function resolveModifierReleaseReason(
  prev: TerminalModifierLifecycleSnapshot | null,
  next: TerminalModifierLifecycleSnapshot,
): ModifierReleaseReason | null {
  if (prev) {
    if (prev.sessionId !== next.sessionId || prev.terminalId !== next.terminalId) {
      return 'terminal-switch';
    }
    if (prev.attachmentId && prev.attachmentId !== next.attachmentId) {
      return 'disconnected';
    }
  }
  if (next.phase === 'disconnected' || next.phase === 'error') {
    return 'disconnected';
  }
  const inputReady = isTerminalInputReady(
    next.phase,
    next.terminalState ? ({ state: next.terminalState } as TerminalInfo) : null,
    next.attachmentId,
    next.writable,
  );
  if (!inputReady) {
    return 'unavailable';
  }
  return null;
}

export function getModifierReleaseToast(reason: ModifierReleaseReason): string {
  switch (reason) {
    case 'terminal-switch':
      return '已切换终端，修饰键已释放';
    case 'disconnected':
      return '连接已断开，修饰键已释放';
    case 'unavailable':
      return '终端暂不可输入，修饰键已释放';
  }
}

export function applyTerminalModifiers(
  raw: string,
  ctrl: ModifierMode,
  alt: ModifierMode,
): { data: string; nextCtrl: ModifierMode; nextAlt: ModifierMode } {
  let data = raw;
  let consumedCtrl = false;
  let consumedAlt = false;

  if (ctrl !== 'off' && raw.length === 1) {
    const ch = raw;
    if (ch === ' ') {
      data = '\x00';
      consumedCtrl = true;
    } else if (ch === '?') {
      data = '\x7f';
      consumedCtrl = true;
    } else {
      const upper = ch.toUpperCase().charCodeAt(0);
      if (upper >= 64 && upper <= 95) {
        data = String.fromCharCode(upper - 64);
        consumedCtrl = true;
      }
    }
  }

  if (alt !== 'off' && data.length > 0) {
    if (!data.startsWith('\x1b')) {
      data = `\x1b${data}`;
    }
    consumedAlt = true;
  }

  return {
    data,
    nextCtrl: consumedCtrl && ctrl === 'oneshot' ? 'off' : ctrl,
    nextAlt: consumedAlt && alt === 'oneshot' ? 'off' : alt,
  };
}

export type TerminalConnectionPhase =
  | 'connecting'
  | 'attaching'
  | 'connected'
  | 'disconnected'
  | 'error'
  | 'empty';

/**
 * Decoupled visual tone for terminal status semantics (§7.5) so terminal state
 * is not semantically conflated with chat task completion.
 */
export type TerminalStatusTone = 'neutral' | 'processing' | 'success' | 'warning' | 'danger';

export function resolveTerminalStatusTone(
  phase: TerminalConnectionPhase,
  activeTerminal?: TerminalInfo | null,
  writable = true,
): TerminalStatusTone {
  if (phase === 'error' || activeTerminal?.state === 'failed') return 'danger';
  if (phase === 'connecting' || phase === 'attaching') return 'processing';
  if (phase === 'disconnected' || activeTerminal?.state === 'exited' || !writable) return 'warning';
  if (phase === 'connected') return 'success';
  return 'neutral';
}

/**
 * Maps terminal connection & process state onto Tether's unified StatusDot semantics:
 * - connected & running -> completed (green dot)
 * - connecting / attaching -> running (blue pulsing dot)
 * - disconnected / exited -> needs-input (amber dot)
 * - error / failed -> error (red dot)
 * - empty -> idle (no dot)
 */
export function resolveTerminalStatusDot(
  phase: TerminalConnectionPhase,
  activeTerminal?: TerminalInfo | null,
): SessionStatusKind {
  if (phase === 'error' || activeTerminal?.state === 'failed') return 'error';
  if (phase === 'connecting' || phase === 'attaching') return 'running';
  if (phase === 'disconnected' || activeTerminal?.state === 'exited') return 'needs-input';
  if (phase === 'connected') return 'completed';
  return 'idle';
}

export function getTerminalStatusLabel(
  phase: TerminalConnectionPhase,
  activeTerminal?: TerminalInfo | null,
  writable = true,
): string {
  if (phase === 'error') return '连接失败';
  if (activeTerminal?.state === 'failed') return '进程异常';
  if (activeTerminal?.state === 'exited') {
    return activeTerminal.exitCode !== null ? `已退出 (${activeTerminal.exitCode})` : '已退出';
  }
  switch (phase) {
    case 'connecting':
      return '连接中';
    case 'attaching':
      return '附着中';
    case 'connected':
      return writable ? '已连接' : '只读连接';
    case 'disconnected':
      return '已断开';
    case 'empty':
      return '无活动终端';
  }
}

export function isTerminalInputReady(
  phase: TerminalConnectionPhase,
  activeTerminal: TerminalInfo | null | undefined,
  attachmentId: string | null | undefined,
  writable = true,
): boolean {
  if (phase !== 'connected') return false;
  if (!attachmentId) return false;
  if (!writable) return false;
  if (activeTerminal && activeTerminal.state !== 'running') return false;
  return true;
}

/**
 * Strict bridge message union for WebView <-> React Native terminal communication.
 */
export type TerminalBridgeMessage =
  | { type: 'ready' }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'scroll'; atBottom: boolean; isAlternate: boolean }
  | { type: 'fontSize'; fontSize: number; source?: 'pinch' | 'api' }
  | { type: 'selectionState'; hasSelection: boolean }
  | { type: 'copy'; text: string; source: 'selection' | 'screen'; lineCount: number }
  | { type: 'selection'; text: string; source: 'selection' | 'screen' };

export function parseTerminalBridgeMessage(raw: string): TerminalBridgeMessage | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  switch (obj.type) {
    case 'ready':
      return { type: 'ready' };
    case 'input':
      if (typeof obj.data !== 'string' || obj.data.length === 0) return null;
      return { type: 'input', data: obj.data };
    case 'resize': {
      const cols = typeof obj.cols === 'number' ? Math.round(obj.cols) : NaN;
      const rows = typeof obj.rows === 'number' ? Math.round(obj.rows) : NaN;
      if (!Number.isFinite(cols) || !Number.isFinite(rows)) return null;
      if (cols < 10 || cols > 400 || rows < 2 || rows > 200) return null;
      return { type: 'resize', cols, rows };
    }
    case 'scroll':
      return {
        type: 'scroll',
        atBottom: Boolean(obj.atBottom),
        isAlternate: Boolean(obj.isAlternate),
      };
    case 'fontSize': {
      if (typeof obj.fontSize !== 'number' || !Number.isFinite(obj.fontSize)) return null;
      const source = obj.source === 'pinch' || obj.source === 'api' ? obj.source : undefined;
      return {
        type: 'fontSize',
        fontSize: clampTerminalFontSize(obj.fontSize),
        ...(source ? { source } : {}),
      };
    }
    case 'selectionState':
      return { type: 'selectionState', hasSelection: Boolean(obj.hasSelection) };
    case 'copy': {
      if (typeof obj.text !== 'string') return null;
      const source = obj.source === 'selection' ? 'selection' : obj.source === 'screen' ? 'screen' : null;
      if (!source) return null;
      const lineCount =
        typeof obj.lineCount === 'number' && Number.isFinite(obj.lineCount) && obj.lineCount >= 0
          ? Math.round(obj.lineCount)
          : countTextLines(obj.text);
      return { type: 'copy', text: obj.text, source, lineCount };
    }
    case 'selection': {
      if (typeof obj.text !== 'string') return null;
      const source = obj.source === 'selection' ? 'selection' : 'screen';
      return { type: 'selection', text: obj.text, source };
    }
    default:
      return null;
  }
}

export function countTextLines(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (!trimmedTrailing) return 1;
  return trimmedTrailing.split('\n').length;
}

export interface PasteAnalysis {
  isMultiline: boolean;
  lineCount: number;
  charCount: number;
  needsConfirmation: boolean;
  preview: string;
}

const PASTE_PREVIEW_MAX_CHARS = 800;
const PASTE_PREVIEW_MAX_LINES = 14;
const PASTE_LARGE_SINGLE_LINE_CHARS = 240;

export function analyzePasteText(text: string): PasteAnalysis {
  const charCount = text.length;
  const hasNewline = text.includes('\n') || text.includes('\r');
  const lineCount = countTextLines(text);
  const isMultiline = hasNewline;
  const needsConfirmation = isMultiline || charCount > PASTE_LARGE_SINGLE_LINE_CHARS;

  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let preview = lines.slice(0, PASTE_PREVIEW_MAX_LINES).join('\n');
  if (preview.length > PASTE_PREVIEW_MAX_CHARS) {
    preview = `${preview.slice(0, PASTE_PREVIEW_MAX_CHARS)}…`;
  } else if (lines.length > PASTE_PREVIEW_MAX_LINES) {
    preview = `${preview}\n…（共 ${lineCount} 行）`;
  }

  return {
    isMultiline,
    lineCount,
    charCount,
    needsConfirmation,
    preview,
  };
}

/**
 * Splits large input payloads into UTF-8 byte-bounded chunks without breaking surrogate pairs.
 */
export function splitInputIntoChunks(data: string, maxBytes = 4096): string[] {
  if (!data) return [];
  const limit = Math.max(64, Math.floor(maxBytes));
  const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const byteLen = (s: string) => (encoder ? encoder.encode(s).length : s.length * 3);
  if (byteLen(data) <= limit) return [data];

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of data) {
    const chBytes = byteLen(ch);
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export interface TerminalWriteResult {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
}

interface QueuedWriteEntry {
  scopeKey: string;
  task: () => Promise<void>;
  resolve: (result: TerminalWriteResult) => void;
}

/**
 * Per-terminal FIFO ordered write queue.
 * Guarantees keystrokes and chunked pastes are transmitted in strict order and
 * cleanly cancels stale queued items on terminal switch, detach, or close.
 */
export class TerminalWriteQueue {
  private queues = new Map<string, QueuedWriteEntry[]>();
  private running = new Set<string>();

  enqueue(
    terminalId: string,
    scopeKey: string,
    task: () => Promise<void>,
  ): Promise<TerminalWriteResult> {
    return new Promise<TerminalWriteResult>(resolve => {
      const list = this.queues.get(terminalId) ?? [];
      list.push({ scopeKey, task, resolve });
      this.queues.set(terminalId, list);
      if (!this.running.has(terminalId)) {
        void this.drain(terminalId);
      }
    });
  }

  clearTerminal(terminalId: string, reason = '终端连接状态已变更'): void {
    const list = this.queues.get(terminalId);
    if (!list) return;
    this.queues.delete(terminalId);
    for (const item of list) {
      item.resolve({ ok: false, cancelled: true, error: reason });
    }
  }

  clearAll(reason = '终端会话已重置'): void {
    const ids = Array.from(this.queues.keys());
    for (const id of ids) {
      this.clearTerminal(id, reason);
    }
  }

  pendingCount(terminalId: string): number {
    return this.queues.get(terminalId)?.length ?? 0;
  }

  private async drain(terminalId: string): Promise<void> {
    if (this.running.has(terminalId)) return;
    this.running.add(terminalId);
    try {
      while (true) {
        const list = this.queues.get(terminalId);
        if (!list || list.length === 0) {
          this.queues.delete(terminalId);
          break;
        }
        const entry = list.shift()!;
        try {
          await entry.task();
          entry.resolve({ ok: true });
        } catch (err) {
          entry.resolve({
            ok: false,
            error: err instanceof Error ? err.message : '输入发送失败',
          });
        }
      }
    } finally {
      this.running.delete(terminalId);
    }
  }
}

export interface TerminalPrefs {
  fontSize: number;
  keyPage: number;
  compactKeys: boolean;
  hapticsEnabled: boolean;
}

export const DEFAULT_TERMINAL_PREFS: TerminalPrefs = {
  fontSize: DEFAULT_TERMINAL_FONT_SIZE,
  keyPage: 0,
  compactKeys: false,
  hapticsEnabled: true,
};

export function sanitizeTerminalPrefs(raw: unknown): TerminalPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_TERMINAL_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    fontSize:
      typeof obj.fontSize === 'number'
        ? clampTerminalFontSize(obj.fontSize)
        : DEFAULT_TERMINAL_PREFS.fontSize,
    keyPage:
      typeof obj.keyPage === 'number' && Number.isInteger(obj.keyPage) && obj.keyPage >= 0 && obj.keyPage < 12
        ? obj.keyPage
        : DEFAULT_TERMINAL_PREFS.keyPage,
    compactKeys: typeof obj.compactKeys === 'boolean' ? obj.compactKeys : DEFAULT_TERMINAL_PREFS.compactKeys,
    hapticsEnabled:
      typeof obj.hapticsEnabled === 'boolean' ? obj.hapticsEnabled : DEFAULT_TERMINAL_PREFS.hapticsEnabled,
  };
}
