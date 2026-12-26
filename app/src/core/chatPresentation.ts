import type { ChatDisplayMessage, SessionSummary } from './types.ts';

export function workspacePreview<T extends Pick<SessionSummary, 'sessionId' | 'hasPendingInput'>>(
  sessions: readonly T[], currentId?: string, anchorId?: string,
): T[] {
  return sessions.filter((session, index) =>
    index < 6 || session.hasPendingInput || session.sessionId === currentId || session.sessionId === anchorId);
}

export function compactModelName(label: string): string {
  // Host routes are appended after a middle dot. Full labels stay in the picker.
  const model = label.split(/\s+·\s+/)[0].trim();
  const name = model.split('/').pop() || model || label;
  // Retain model size/version and variant rather than a repeated family prefix.
  if (name.length <= 12 && !/^deepseek[ _-]+v/i.test(name)) return name;
  const compact = name.replace(/^(?:openai|anthropic|deepseek|google|meta)[ _-]+/i, '')
    .replace(/^(?:claude|gemini)[ _-]+(?=sonnet|opus|haiku|\d)/i, '');
  return compact.replace(/[_-]+/g, ' ');
}

// Keep the same toolbar order while reserving full targets for add, context,
// stop and send. The effort icon replaces its label only when space is tight.
export function composerLayout(width: number, scale: number, dualActions: boolean) {
  const remaining = width - 40 - 48 * (dualActions ? 4 : 3);
  return {
    shortEffort: remaining < 166 * scale,
    shortContext: remaining < 138 * scale,
  };
}

// Native Android already resizes the root for the IME. Use that measured
// viewport so a tall draft or a second keyboard cannot push a sheet upwards.
export function sheetBounds(height: number, top: number, bottom: number) {
  const offset = Math.max(8, bottom);
  const available = Math.max(0, height - top - offset - 8);
  return { bottom: offset, maxHeight: Math.min(640, Math.round(height * 0.76), available) };
}

export function latestSequence(messages: readonly ChatDisplayMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const seq = messages[i].seq;
    if (seq != null) return seq;
  }
  return -1;
}

// A user's prompt and its tool/assistant fragments form one turn. Ignore
// prepended history and the live placeholder that has no durable sequence.
export function newTurns(messages: readonly ChatDisplayMessage[], since: number): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    if (item.seq == null) continue;
    if (item.seq <= since) break;
    if (item.role === 'user' || (item.role === 'system' && item.text === '定时任务触发')) count++;
  }
  return count;
}

// In an inverted list, follow the same line from the top as the viewport
// shrinks or a single long answer grows below it. RN anchors other rows.
export function readingOffset(offset: number, oldHeight: number, height: number, growth = 0): number {
  if (oldHeight <= 0 || height <= 0) return offset;
  return Math.max(0, offset + oldHeight - height + growth);
}

export function isCurrentChoice(epoch: number, seq: number, latestEpoch: number, latestSeq: number): boolean {
  return epoch === latestEpoch && seq === latestSeq;
}

export function queueArchive<T extends { host: string; id: string; expires: number }>(
  items: readonly T[], next: T, now: number,
): T[] {
  return [...items.filter(item => item.host === next.host && item.id !== next.id && item.expires > now), next];
}
