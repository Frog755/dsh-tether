import type {
  ChatDisplayMessage,
  CommandEntry,
  MessagesPage,
  SessionEventRecord,
  SessionFollowFrame,
} from './types.ts';

export interface SequenceGap {
  expectedFrom: number;
  actualNext: number;
}

export interface SessionSyncState {
  readonly instanceId: string;
  readonly sessionId: string;
  /** Highest contiguous confirmed durable event sequence number (-1 before first event). */
  confirmedCursor: number;
  /** Snapshot cut C currently being backfilled, or null when live. */
  snapshotCut: number | null;
  /** Seen dedup keys: `${instanceId}:${sessionId}:${seq}`. */
  seenKeys: Set<string>;
  /** Ordered durable records by ascending seq. */
  records: SessionEventRecord[];
  /** Buffered live events arriving with seq > C while backfill is in flight. */
  liveBuffer: SessionEventRecord[];
  /** Latest assistant streaming delta text not yet committed as a durable event. */
  streamingText: string;
  /** Detected gaps where durable seq jumped without backfill covering them. */
  gaps: SequenceGap[];
}

export function eventDedupKey(instanceId: string, sessionId: string, seq: number): string {
  return `${instanceId}:${sessionId}:${seq}`;
}

export function recordSeq(record: SessionEventRecord): number | null {
  const seq = record?.event?.seq;
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
}

export function createSessionSyncState(instanceId: string, sessionId: string, confirmedCursor = -1): SessionSyncState {
  return {
    instanceId,
    sessionId,
    confirmedCursor,
    snapshotCut: null,
    seenKeys: new Set(),
    records: [],
    liveBuffer: [],
    streamingText: '',
    gaps: [],
  };
}

/**
 * Append a durable record if not already seen, preserving ascending seq order
 * and tracking any gap relative to the previous confirmed cursor.
 */
function insertRecord(state: SessionSyncState, record: SessionEventRecord): boolean {
  const seq = recordSeq(record);
  if (seq === null) return false;
  const key = eventDedupKey(state.instanceId, state.sessionId, seq);
  if (state.seenKeys.has(key)) return false;
  state.seenKeys.add(key);

  if (state.confirmedCursor >= 0 && seq > state.confirmedCursor + 1) {
    state.gaps.push({ expectedFrom: state.confirmedCursor + 1, actualNext: seq });
  }
  state.records.push(record);
  state.records.sort((a, b) => (recordSeq(a) ?? 0) - (recordSeq(b) ?? 0));
  if (seq > state.confirmedCursor) state.confirmedCursor = seq;
  return true;
}

/**
 * Handle an incoming follow SSE frame.
 * - On `snapshot`: record cut C and return `{ needsBackfill: true, cut: C, fromCursor: A }`
 *   whenever C > confirmedCursor (or when local records are empty).
 * - On `event`: buffer if backfill is active and `seq > snapshotCut`, else apply directly.
 * - On `assistant-stream`: accumulate ephemeral streaming text.
 */
export function ingestFollowFrame(
  state: SessionSyncState,
  frame: SessionFollowFrame,
): { needsBackfill: boolean; throughSeq: number; afterSeq: number; inserted: boolean } {
  if (frame.type === 'snapshot') {
    const cut = typeof frame.cursor === 'number' && Number.isSafeInteger(frame.cursor) ? frame.cursor : -1;
    const afterSeq = state.confirmedCursor;
    state.streamingText = '';
    if (Array.isArray(frame.records) && frame.records.length > 0 && afterSeq < 0) {
      // Initial cold open: seed with snapshot records, still allow backfill if caller wants more.
      const sorted = [...frame.records].sort((a, b) => (recordSeq(a) ?? 0) - (recordSeq(b) ?? 0));
      for (const rec of sorted) insertRecord(state, rec);
      state.snapshotCut = null;
      return { needsBackfill: false, throughSeq: cut, afterSeq, inserted: true };
    }
    const needsBackfill = cut > afterSeq;
    state.snapshotCut = needsBackfill ? cut : null;
    if (!needsBackfill) state.liveBuffer = [];
    return { needsBackfill, throughSeq: cut, afterSeq, inserted: false };
  }

  if (frame.type === 'event' && frame.event) {
    const record: SessionEventRecord = { type: 'event', event: frame.event };
    const seq = recordSeq(record);
    if (state.snapshotCut !== null && seq !== null && seq > state.snapshotCut) {
      state.liveBuffer.push(record);
      return { needsBackfill: false, throughSeq: state.snapshotCut, afterSeq: state.confirmedCursor, inserted: false };
    }
    if (frame.event.type === 'assistant/message' || frame.event.type === 'turn/end') {
      state.streamingText = '';
    }
    const inserted = insertRecord(state, record);
    return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted };
  }

  if (frame.type === 'assistant-stream') {
    if (typeof frame.delta === 'string') state.streamingText += frame.delta;
    else if (typeof frame.text === 'string') state.streamingText = frame.text;
    return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted: false };
  }

  return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted: false };
}

/**
 * Complete cursor catch-up for cut C by paging backwards via `session/messages?throughSeq=C&beforeSeq=...`
 * until covering local confirmed cursor `afterSeq`, applying `afterSeq < seq <= C` in ascending order,
 * and then replaying any buffered live events (`seq > C`).
 */
export async function backfillFromCut(
  state: SessionSyncState,
  fetchPage: (params: { throughSeq: number; beforeSeq?: number; maxMessages: number }) => Promise<MessagesPage>,
  { throughSeq, afterSeq, pageSize = 50, maxPages = 20 }: { throughSeq: number; afterSeq: number; pageSize?: number; maxPages?: number },
): Promise<{ applied: number; replayed: number; truncated: boolean }> {
  const collected: SessionEventRecord[] = [];
  let beforeSeq: number | undefined;
  let truncated = false;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex++) {
    const page = await fetchPage({ throughSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }), maxMessages: pageSize });
    if (!page.records || page.records.length === 0) break;

    let minSeq = Number.POSITIVE_INFINITY;
    for (const record of page.records) {
      const seq = recordSeq(record);
      if (seq === null) continue;
      if (seq < minSeq) minSeq = seq;
      if (seq > afterSeq && seq <= throughSeq) collected.push(record);
    }

    if (!page.hasMore || !Number.isFinite(minSeq) || minSeq <= afterSeq + 1) break;
    if (beforeSeq !== undefined && minSeq >= beforeSeq) break;
    beforeSeq = minSeq;
    if (pageIndex === maxPages - 1) truncated = true;
  }

  collected.sort((a, b) => (recordSeq(a) ?? 0) - (recordSeq(b) ?? 0));
  let applied = 0;
  for (const record of collected) {
    if (insertRecord(state, record)) applied++;
  }

  state.snapshotCut = null;
  const pending = state.liveBuffer.splice(0);
  pending.sort((a, b) => (recordSeq(a) ?? 0) - (recordSeq(b) ?? 0));
  let replayed = 0;
  for (const record of pending) {
    if (insertRecord(state, record)) replayed++;
  }
  return { applied, replayed, truncated };
}

function extractText(data: Record<string, unknown> | undefined): string {
  if (!data) return '';
  if (typeof data.text === 'string') return data.text;
  if (typeof data.message === 'string') return data.message;
  const content = data.content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (block && typeof block === 'object' && 'text' in block && typeof (block as { text?: unknown }).text === 'string') {
        parts.push((block as { text: string }).text);
      }
    }
    return parts.join('\n');
  }
  return '';
}

export function buildDisplayMessages(state: SessionSyncState): ChatDisplayMessage[] {
  const messages: ChatDisplayMessage[] = [];
  for (const record of state.records) {
    const ev = record.event;
    if (!ev) continue;
    const data = ev.data;
    const baseId = `${state.instanceId}:${state.sessionId}:${ev.seq}`;
    if (ev.type === 'user/message') {
      messages.push({ id: baseId, role: 'user', text: extractText(data) || '[消息]', seq: ev.seq, timestamp: ev.timestamp });
    } else if (ev.type === 'assistant/message') {
      const thinking = typeof data?.thinking === 'string' ? data.thinking : undefined;
      messages.push({ id: baseId, role: 'assistant', text: extractText(data) || '', thinking, seq: ev.seq, timestamp: ev.timestamp });
    } else if (ev.type === 'tool/call' || ev.type === 'tool/result') {
      const toolName = typeof data?.toolName === 'string' ? data.toolName : typeof data?.name === 'string' ? data.name : ev.type;
      const body = extractText(data) || (data ? JSON.stringify(data, null, 2).slice(0, 600) : '');
      messages.push({ id: baseId, role: 'tool', toolName, text: body, seq: ev.seq, timestamp: ev.timestamp });
    } else if (ev.type === 'turn/end' && typeof data?.status === 'string' && data.status !== 'completed') {
      messages.push({ id: baseId, role: 'system', text: `轮次结束: ${data.status}`, seq: ev.seq, timestamp: ev.timestamp });
    }
  }
  if (state.streamingText) {
    messages.push({
      id: `${state.instanceId}:${state.sessionId}:streaming`,
      role: 'assistant',
      text: state.streamingText,
      streaming: true,
    });
  }
  return messages;
}

/** Fuzzy filter slash commands by query (without leading '/'). */
export function filterSlashCommands(commands: CommandEntry[], rawInput: string): CommandEntry[] {
  if (!rawInput.startsWith('/')) return [];
  const query = rawInput.slice(1).split(/\s+/)[0].toLowerCase();
  if (!query) return commands;
  return commands
    .map(cmd => {
      const name = cmd.name.toLowerCase();
      if (name.startsWith(query)) return { cmd, score: 0 };
      if (name.includes(query)) return { cmd, score: 1 };
      let qi = 0;
      for (const ch of name) {
        if (ch === query[qi]) qi++;
        if (qi === query.length) return { cmd, score: 2 };
      }
      return null;
    })
    .filter((item): item is { cmd: CommandEntry; score: number } => item !== null)
    .sort((a, b) => a.score - b.score || a.cmd.name.localeCompare(b.cmd.name))
    .map(item => item.cmd);
}
