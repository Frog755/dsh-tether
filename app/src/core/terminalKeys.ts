import type { SessionStatusKind } from './sync.ts';
import type { TerminalInfo } from './types.ts';

export type ModifierMode = 'off' | 'oneshot' | 'locked';

export interface ExtraKeySpec {
  id: string;
  label: string;
  data?: string;
  modifier?: 'ctrl' | 'alt';
  danger?: boolean;
  accessibilityLabel?: string;
}

export const EXTRA_KEY_PAGES: ReadonlyArray<ReadonlyArray<ExtraKeySpec>> = [
  [
    { id: 'esc', label: 'ESC', data: '\x1b', accessibilityLabel: 'Escape' },
    { id: 'tab', label: 'TAB', data: '\t', accessibilityLabel: 'Tab' },
    { id: 'ctrl', label: 'CTRL', modifier: 'ctrl', accessibilityLabel: 'Control 修饰键' },
    { id: 'alt', label: 'ALT', modifier: 'alt', accessibilityLabel: 'Alt 修饰键' },
    { id: 'ctrl-c', label: '^C', data: '\x03', danger: true, accessibilityLabel: '中断 Ctrl+C' },
    { id: 'left', label: '←', data: '\x1b[D', accessibilityLabel: '左方向键' },
    { id: 'down', label: '↓', data: '\x1b[B', accessibilityLabel: '下方向键' },
    { id: 'up', label: '↑', data: '\x1b[A', accessibilityLabel: '上方向键' },
    { id: 'right', label: '→', data: '\x1b[C', accessibilityLabel: '右方向键' },
  ],
  [
    { id: 'slash', label: '/', data: '/', accessibilityLabel: '斜杠' },
    { id: 'dash', label: '-', data: '-', accessibilityLabel: '连字符' },
    { id: 'pipe', label: '|', data: '|', accessibilityLabel: '管道符' },
    { id: 'tilde', label: '~', data: '~', accessibilityLabel: '波浪号' },
    { id: 'ctrl-d', label: '^D', data: '\x04', accessibilityLabel: 'EOF Ctrl+D' },
    { id: 'ctrl-l', label: '^L', data: '\x0c', accessibilityLabel: '清屏 Ctrl+L' },
    { id: 'home', label: 'HOME', data: '\x1b[H', accessibilityLabel: '行首 Home' },
    { id: 'end', label: 'END', data: '\x1b[F', accessibilityLabel: '行尾 End' },
    { id: 'pgdn', label: 'PGDN', data: '\x1b[6~', accessibilityLabel: '下一页 PageDown' },
  ],
];

export function nextModifierOnTap(current: ModifierMode): ModifierMode {
  if (current === 'off') return 'oneshot';
  return 'off';
}

export function nextModifierOnLongPress(current: ModifierMode): ModifierMode {
  return current === 'locked' ? 'off' : 'locked';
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
      return '已连接';
    case 'disconnected':
      return '已断开';
    case 'empty':
      return '无活动终端';
  }
}
