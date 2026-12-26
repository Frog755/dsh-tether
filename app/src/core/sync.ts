import type {
  ChatDisplayMessage,
  CommandEntry,
  MessagesPage,
  SessionEventRecord,
  SessionFollowFrame,
  SessionSummary,
  TraceStep,
} from './types.ts';

export interface SequenceGap {
  expectedFrom: number;
  actualNext: number;
}

export interface SessionSyncState {
  phase: 'initializing' | 'backfilling' | 'live' | 'incomplete';
  readonly instanceId: string;
  readonly sessionId: string;
  /** Highest contiguous confirmed durable event sequence number (-1 before first event). */
  confirmedCursor: number;
  /** Lowest durable seq loaded locally (used to page older history). */
  oldestSeq: number | null;
  /** Whether the host indicated older history exists before `oldestSeq`. */
  hasMoreHistory: boolean;
  /** Snapshot cut C currently being backfilled, or null when live. */
  snapshotCut: number | null;
  /** Seen dedup keys: `${instanceId}:${sessionId}:${seq}`. */
  seenKeys: Set<string>;
  /** Ordered durable records by ascending seq. */
  records: SessionEventRecord[];
  /** Buffered live events arriving with seq > C while backfill is in flight. */
  liveBuffer: SessionEventRecord[];
  bufferedSeqs: Set<number>;
  /** Latest assistant streaming delta text not yet committed as a durable event. */
  streamingText: string;
  /** Latest assistant streaming reasoning delta text. */
  streamingThinking: string;
  /** True while an assistant-stream turn has started but not yet ended/committed. */
  streamingActive?: boolean;
  /** Active tool call name currently being streamed/executed, if known. */
  streamingToolName?: string;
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
    phase: 'initializing',
    instanceId,
    sessionId,
    confirmedCursor,
    oldestSeq: null,
    hasMoreHistory: false,
    snapshotCut: null,
    seenKeys: new Set(),
    records: [],
    liveBuffer: [],
    bufferedSeqs: new Set(),
    streamingText: '',
    streamingThinking: '',
    streamingActive: false,
    streamingToolName: '',
    gaps: [],
  };
}

/**
 * Append a durable record if not already seen, preserving ascending seq order
 * and tracking any gap relative to the previous confirmed cursor.
 */
function insertRecord(state: SessionSyncState, record: SessionEventRecord, isBackfill = false): boolean {
  const seq = recordSeq(record);
  if (seq === null) return false;
  const key = eventDedupKey(state.instanceId, state.sessionId, seq);
  if (state.seenKeys.has(key)) return false;
  state.seenKeys.add(key);

  if (!isBackfill && state.confirmedCursor >= 0 && seq > state.confirmedCursor + 1) {
    state.gaps.push({ expectedFrom: state.confirmedCursor + 1, actualNext: seq });
  }
  const records = state.records;
  if (!records.length || recordSeq(records[records.length - 1])! < seq) records.push(record);
  else {
    let lo = 0, hi = records.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (recordSeq(records[mid])! < seq) lo = mid + 1;
      else hi = mid;
    }
    records.splice(lo, 0, record);
    displayCache.delete(state);
  }
  if (state.confirmedCursor < 0) {
    state.confirmedCursor = seq;
  } else if (seq === state.confirmedCursor + 1) {
    state.confirmedCursor = seq;
  }
  while (state.seenKeys.has(eventDedupKey(state.instanceId, state.sessionId, state.confirmedCursor + 1))) {
    state.confirmedCursor++;
  }
  if (state.gaps.length) {
    state.gaps = state.gaps.filter(gap => gap.actualNext > state.confirmedCursor);
    for (const gap of state.gaps) gap.expectedFrom = state.confirmedCursor + 1;
  }
  if (state.oldestSeq === null || seq < state.oldestSeq) state.oldestSeq = seq;
  return true;
}

function clearStreaming(state: SessionSyncState) {
  state.streamingText = '';
  state.streamingThinking = '';
  state.streamingActive = false;
  state.streamingToolName = '';
}

function commitLive(state: SessionSyncState, record: SessionEventRecord) {
  if (!insertRecord(state, record)) return false;
  if (record.event?.type === 'assistant/message' || record.event?.type === 'turn/end') clearStreaming(state);
  if (state.snapshotCut === null) state.phase = state.gaps.length ? 'incomplete' : 'live';
  return true;
}

function replay(state: SessionSyncState, notify?: (record: SessionEventRecord) => void) {
  state.snapshotCut = null;
  state.phase = state.gaps.length ? 'incomplete' : 'live';
  let count = 0;
  state.bufferedSeqs.clear();
  const pending = state.liveBuffer.splice(0).sort((a,b) => recordSeq(a)! - recordSeq(b)!);
  for (const record of pending) {
    if (commitLive(state, record)) {
      count++;
      notify?.(record);
    }
  }
  return count;
}

type Recovery = { cut: number; after: number; before?: number; records: Map<number, SessionEventRecord>; generation: number };
const recovery = new WeakMap<SessionSyncState, Recovery>();

/**
 * Handle an incoming follow SSE frame.
 * Supports both real DSH 0.2.2/0.3.0 nested `assistant-stream.frame` chunks
 * and flat `{ delta, text }` shapes.
 */
export function ingestFollowFrame(
  state: SessionSyncState,
  frame: SessionFollowFrame,
): { needsBackfill: boolean; throughSeq: number; afterSeq: number; inserted: boolean } {
  if (frame.type === 'snapshot') {
    const prior = recovery.get(state);
    if (prior) prior.generation++;
    const cursor = typeof frame.cursor === 'number' && Number.isSafeInteger(frame.cursor) ? frame.cursor : -1;
    const cut = Math.max(cursor, state.snapshotCut ?? -1);
    const afterSeq = state.confirmedCursor;
    clearStreaming(state);
    if (typeof frame.hasMore === 'boolean') state.hasMoreHistory = frame.hasMore;
    if (Array.isArray(frame.records) && frame.records.length > 0 && afterSeq < 0) {
      const sorted = [...frame.records].sort((a, b) => (recordSeq(a) ?? 0) - (recordSeq(b) ?? 0));
      for (const rec of sorted) insertRecord(state, rec, true);
      const maxLoaded = state.confirmedCursor;
      const needsBackfill = cut > maxLoaded;
      state.snapshotCut = needsBackfill ? cut : null;
      if (needsBackfill) state.phase = 'backfilling';
      else replay(state);
      return { needsBackfill, throughSeq: cut, afterSeq: maxLoaded, inserted: true };
    }
    const needsBackfill = cut > afterSeq;
    state.snapshotCut = needsBackfill ? cut : null;
    if (needsBackfill) state.phase = 'backfilling';
    else replay(state);
    return { needsBackfill, throughSeq: cut, afterSeq, inserted: false };
  }

  if (frame.type === 'event' && frame.event) {
    const record: SessionEventRecord = { type: 'event', event: frame.event };
    const seq = recordSeq(record);
    if (state.snapshotCut !== null && seq !== null && seq > state.snapshotCut) {
      if (!state.bufferedSeqs.has(seq)) {
        state.bufferedSeqs.add(seq);
        state.liveBuffer.push(record);
      }
      return { needsBackfill: false, throughSeq: state.snapshotCut, afterSeq: state.confirmedCursor, inserted: false };
    }
    const inserted = commitLive(state, record);
    return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted };
  }

  if (frame.type === 'assistant-stream') {
    // DSH 0.2.2 / 0.3.0 real wire shape: { type: 'assistant-stream', frame: { type, chunk } }
    if (frame.frame && typeof frame.frame === 'object') {
      const inner = frame.frame;
      if (inner.type === 'start') {
        clearStreaming(state);
        state.streamingActive = true;
      } else if (inner.type === 'chunk' && inner.chunk && typeof inner.chunk === 'object') {
        const chunk = inner.chunk;
        state.streamingActive = true;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          state.streamingText += chunk.text;
          state.streamingToolName = '';
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          state.streamingThinking += chunk.text;
        } else if ((chunk.type === 'tool-call-start' || chunk.type === 'tool-call') && typeof chunk.name === 'string' && chunk.name.trim()) {
          state.streamingToolName = chunk.name.trim();
        }
      } else if (inner.type === 'end') {
        if (inner.outcome?.kind === 'abandoned') {
          clearStreaming(state);
        } else {
          state.streamingActive = false;
          state.streamingToolName = '';
        }
      }
      return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted: false };
    }
    // Flat fallback shape (tests / simple bridges)
    if (typeof frame.delta === 'string') state.streamingText += frame.delta;
    else if (typeof frame.text === 'string') state.streamingText = frame.text;
    return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted: false };
  }

  return { needsBackfill: false, throughSeq: state.snapshotCut ?? state.confirmedCursor, afterSeq: state.confirmedCursor, inserted: false };
}

/**
 * Load one page of older durable history before `state.oldestSeq`.
 */
export async function prependOlderPage(
  state: SessionSyncState,
  fetchPage: (params: { beforeSeq: number; maxMessages: number }) => Promise<MessagesPage>,
  pageSize = 40,
): Promise<{ applied: number; hasMore: boolean }> {
  if (state.oldestSeq === null || state.oldestSeq <= 0) {
    state.hasMoreHistory = false;
    return { applied: 0, hasMore: false };
  }
  const oldest = state.oldestSeq;
  const page = await fetchPage({ beforeSeq: oldest, maxMessages: pageSize });
  let applied = 0;
  for (const record of page.records || []) {
    if (insertRecord(state, record, true)) applied++;
  }
  state.hasMoreHistory = Boolean(page.hasMore && state.oldestSeq < oldest);
  return { applied, hasMore: state.hasMoreHistory };
}

/**
 * Complete cursor catch-up for cut C by paging backwards via `session/messages?throughSeq=C&beforeSeq=...`
 * until covering local confirmed cursor `afterSeq`, applying `afterSeq < seq <= C` in ascending order,
 * and then replaying any buffered live events (`seq > C`).
 */
export async function backfillFromCut(
  state: SessionSyncState,
  fetchPage: (params: { throughSeq: number; beforeSeq?: number; maxMessages: number }) => Promise<MessagesPage>,
  {
    throughSeq,
    afterSeq,
    pageSize = 50,
    maxPages = 20,
    onInserted,
  }: {
    throughSeq: number;
    afterSeq: number;
    pageSize?: number;
    maxPages?: number;
    onInserted?: (record: SessionEventRecord) => void;
  },
): Promise<{ applied: number; replayed: number; truncated: boolean }> {
  let job = recovery.get(state);
  if (!job || job.cut !== throughSeq || job.after !== afterSeq) {
    job = { cut: throughSeq, after: afterSeq, records: new Map(), generation: 0 };
    recovery.set(state, job);
  }
  const generation = ++job.generation;
  const current = () => recovery.get(state) === job && generation === job.generation;
  state.snapshotCut = throughSeq;
  state.phase = 'backfilling';
  const incomplete = { applied: 0, replayed: 0, truncated: true };
  try {
    for (let i = 0; i < maxPages; i++) {
      const beforeSeq = job.before;
      const page = await fetchPage({ throughSeq, ...(beforeSeq === undefined ? {} : { beforeSeq }), maxMessages: pageSize });
      if (!current()) return incomplete;
      let min = Infinity;
      for (const record of page.records ?? []) {
        const seq = recordSeq(record);
        if (seq === null || seq > throughSeq) continue;
        min = Math.min(min, seq);
        if (seq > afterSeq) job.records.set(seq, record);
      }
      if (min <= afterSeq + 1 || !page.hasMore || !Number.isFinite(min) || (beforeSeq !== undefined && beforeSeq <= min)) {
        // Verify coverage before mutating the visible history. A first snapshot
        // may start above zero when the server has already trimmed old events.
        const sorted = [...job.records.keys()].sort((a, b) => a - b);
        let next = afterSeq < 0 ? sorted[0] ?? 0 : afterSeq + 1;
        while (next <= throughSeq && (job.records.has(next) ||
          state.seenKeys.has(eventDedupKey(state.instanceId, state.sessionId, next)))) next++;
        if (next <= throughSeq) {
          job.before = undefined;
          state.phase = 'incomplete';
          return incomplete;
        }
        let applied = 0;
        for (const seq of sorted) {
          const record = job.records.get(seq)!;
          if (insertRecord(state, record, true)) {
            applied++;
            onInserted?.(record);
          }
        }
        recovery.delete(state);
        return { applied, replayed: replay(state, onInserted), truncated: false };
      }
      job.before = min;
    }
    state.phase = 'incomplete';
    return incomplete;
  } catch (error) {
    if (current()) state.phase = 'incomplete';
    throw error;
  }
}

function readBlocks(raw: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
}

function extractBlocksText(blocks: Array<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'image') {
      parts.push('[图片]');
    } else if (block.type === 'file') {
      const att = block.attachment as { name?: string } | undefined;
      parts.push(`[文件: ${att?.name || '附件'}]`);
    } else if (!block.type && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function extractText(data: Record<string, unknown> | undefined): string {
  if (!data) return '';
  if (typeof data.text === 'string' && data.text.length > 0) return data.text;
  if (typeof data.message === 'string' && data.message.length > 0) return data.message;
  const msgObj = data.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
  const msgContent = readBlocks(msgObj?.content);
  if (msgContent.length > 0) {
    const text = extractBlocksText(msgContent);
    if (text) return text;
  }
  const directContent = readBlocks(data.content);
  if (directContent.length > 0) {
    return extractBlocksText(directContent);
  }
  return '';
}

function extractThinking(data: Record<string, unknown> | undefined): string | undefined {
  if (!data) return undefined;
  if (typeof data.thinking === 'string' && data.thinking.trim()) return data.thinking;
  const msgObj = data.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
  const blocks = readBlocks(msgObj?.content ?? data.content);
  const parts: string[] = [];
  for (const block of blocks) {
    if ((block.type === 'reasoning' || block.type === 'thinking') && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text);
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined;
}

function formatJsonPreview(raw: unknown, maxLen = 600): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(parsed, null, 2).slice(0, maxLen);
    } catch {
      return trimmed.slice(0, maxLen);
    }
  }
  try {
    return JSON.stringify(raw, null, 2).slice(0, maxLen);
  } catch {
    return String(raw).slice(0, maxLen);
  }
}

function extractUsageTokens(data: Record<string, unknown> | undefined): number | undefined {
  if (!data) return undefined;
  const u = (data.usage && typeof data.usage === 'object' ? data.usage : null) as Record<string, unknown> | null;
  if (!u) return undefined;
  const pick = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const directTotal = pick(u.totalTokens);
  if (directTotal > 0) return Math.round(directTotal);
  const sum =
    pick(u.inputTokens) +
    pick(u.outputTokens) +
    pick(u.cacheReadTokens) +
    pick(u.cacheWriteTokens) +
    pick(u.uncachedInputTokens);
  return sum > 0 ? Math.round(sum) : undefined;
}

export function formatTokenCount(tokens?: number): string {
  if (!tokens || tokens <= 0) return '';
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tok`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${(k >= 100 ? Math.round(k).toString() : k.toFixed(1).replace(/\.0$/, ''))}K tok`;
  }
  return `${Math.round(tokens)} tok`;
}

export function formatMessageTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`;
}

// Cache complete turns only. A late insertion invalidates the prefix in insertRecord.
const displayCache = new WeakMap<SessionSyncState, { end: number; messages: ChatDisplayMessage[] }>();

export function buildDisplayMessages(state: SessionSyncState): ChatDisplayMessage[] {
  const prefix = displayCache.get(state);
  const messages: ChatDisplayMessage[] = prefix?.messages.slice() ?? [];
  let end = prefix?.end ?? 0;
  let complete = messages.length;
  const callNames = new Map<string, string>();
  let turnTokensAccum = 0;

  // Accumulate consecutive thinking + tool calls + tool results into ONE compact trace pill
  // so small phone screens stay focused on the assistant's actual answer.
  let pendingTrace: {
    id: string;
    seq?: number;
    timestamp?: number;
    steps: TraceStep[];
    toolCount: number;
    errorCount: number;
    hasThinking: boolean;
  } | null = null;

  const ensureTrace = (id: string, seq?: number, timestamp?: number) => {
    if (!pendingTrace) {
      pendingTrace = { id, seq, timestamp, steps: [], toolCount: 0, errorCount: 0, hasThinking: false };
    }
    return pendingTrace;
  };

  const flushTrace = (streaming = false) => {
    if (!pendingTrace || pendingTrace.steps.length === 0) {
      pendingTrace = null;
      return;
    }
    const { id, seq, timestamp, steps, toolCount, errorCount, hasThinking } = pendingTrace;
    const parts: string[] = [];
    if (hasThinking) parts.push(streaming ? '思考中' : '已思考');
    if (toolCount > 0) parts.push(streaming ? `已调用 ${toolCount} 次工具…` : `调用 ${toolCount} 次工具`);
    if (errorCount > 0) parts.push(`${errorCount} 项出错`);
    messages.push({
      id,
      role: 'trace',
      text: parts.join(' · ') || '过程记录',
      traceSteps: steps,
      traceToolCount: toolCount,
      traceErrorCount: errorCount,
      traceHasThinking: hasThinking,
      isError: errorCount > 0,
      seq,
      timestamp,
      streaming,
    });
    pendingTrace = null;
  };

  for (let i = end; i < state.records.length; i++) {
    const record = state.records[i];
    const ev = record.event;
    if (!ev) continue;
    const data = ev.data;
    const baseId = `${state.instanceId}:${state.sessionId}:${ev.seq}`;
    const timestamp = typeof ev.time === 'number' ? ev.time : ev.timestamp;

    if (ev.type === 'user/message') {
      const src = data?.source && typeof data.source === 'object' ? (data.source as Record<string, unknown>) : null;
      if (src && src.kind !== 'user') {
        flushTrace();
        if (src.kind === 'plugin' && src.plugin === 'compact') {
          messages.push({ id: baseId, role: 'system', text: '已压缩上下文', seq: ev.seq, timestamp });
        } else if (src.kind === 'schedule') {
          messages.push({ id: baseId, role: 'system', text: '定时任务触发', seq: ev.seq, timestamp });
        }
        continue;
      }
      const text = extractText(data);
      if (!text) continue;
      flushTrace();
      turnTokensAccum = 0;
      messages.push({ id: baseId, role: 'user', text, seq: ev.seq, timestamp });
    } else if (ev.type === 'assistant/message') {
      const thinking = extractThinking(data);
      const text = extractText(data);
      const stepTokens = extractUsageTokens(data) ?? 0;
      if (stepTokens > 0) turnTokensAccum += stepTokens;
      const msgObj = data?.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
      const blocks = readBlocks(msgObj?.content ?? data?.content);
      const hasToolCalls = blocks.some(b => b.type === 'tool-call');

      if (thinking) {
        const trace = ensureTrace(`${baseId}:trace`, ev.seq, timestamp);
        trace.hasThinking = true;
        trace.steps.push({ kind: 'thinking', title: '思考过程', detail: thinking });
      }
      if (text) {
        // Flush any accumulated thinking/tool chain as one compact line right above the answer.
        flushTrace();
        messages.push({
          id: baseId,
          role: 'assistant',
          text,
          seq: ev.seq,
          timestamp,
          ...(turnTokensAccum > 0 ? { totalTokens: turnTokensAccum } : {}),
        });
      } else if (!thinking && !hasToolCalls) {
        flushTrace();
      }
    } else if (ev.type === 'tool/call') {
      const callId = typeof data?.callId === 'string' ? data.callId : undefined;
      const toolName =
        typeof data?.name === 'string'
          ? data.name
          : typeof data?.toolName === 'string'
            ? data.toolName
            : 'tool';
      if (callId) callNames.set(callId, toolName);
      const argsText = formatJsonPreview(data?.arguments ?? data, 600);
      const trace = ensureTrace(`${baseId}:trace`, ev.seq, timestamp);
      trace.toolCount += 1;
      trace.steps.push({ kind: 'call', title: toolName, detail: argsText || undefined });
    } else if (ev.type === 'tool/result') {
      const msgObj = data?.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
      const callId = typeof msgObj?.callId === 'string' ? msgObj.callId : typeof data?.callId === 'string' ? data.callId : undefined;
      const toolName =
        (callId ? callNames.get(callId) : undefined) ||
        (typeof data?.toolName === 'string' ? data.toolName : typeof data?.name === 'string' ? data.name : '结果');
      const isError = Boolean(msgObj?.isError || data?.error);
      const body = extractText(data) || formatJsonPreview(data?.error ?? data, 800);
      const trace = ensureTrace(`${baseId}:trace`, ev.seq, timestamp);
      if (isError) trace.errorCount += 1;
      trace.steps.push({ kind: 'result', title: isError ? `${toolName} · 出错` : `${toolName} · 完成`, detail: body || undefined, isError });
    } else if (ev.type === 'turn/end') {
      flushTrace();
      const reasonObj = data?.reason && typeof data.reason === 'object' ? (data.reason as Record<string, unknown>) : undefined;
      const status = typeof data?.status === 'string' ? data.status : typeof reasonObj?.kind === 'string' ? reasonObj.kind : undefined;
      if (status && status !== 'completed') {
        const label =
          status === 'cancelled' || status === 'aborted'
            ? '已停止'
            : status === 'max-tokens'
              ? '已达最大输出长度'
              : status === 'error'
                ? '本轮出错'
                : `轮次结束: ${status}`;
        messages.push({ id: baseId, role: 'system', text: label, seq: ev.seq, timestamp });
      }
      callNames.clear();
      turnTokensAccum = 0;
      end = i + 1;
      complete = messages.length;
    }
  }
  if (end > (prefix?.end ?? 0)) displayCache.set(state, { end, messages: messages.slice(0, complete) });

  if (state.streamingThinking) {
    const trace = ensureTrace(`${state.instanceId}:${state.sessionId}:streaming:trace`);
    trace.hasThinking = true;
    trace.steps.push({ kind: 'thinking', title: '思考中', detail: state.streamingThinking });
  }
  if (state.streamingText) {
    flushTrace(false);
    messages.push({
      id: `${state.instanceId}:${state.sessionId}:streaming`,
      role: 'assistant',
      text: state.streamingText,
      streaming: true,
    });
  } else {
    flushTrace(true);
  }
  return messages;
}

export interface TurnActivityState {
  active: boolean;
  phase: 'sending' | 'thinking' | 'tool';
  label: string;
  toolName?: string;
}

export type SessionStatusKind = 'needs-input' | 'error' | 'running' | 'completed' | 'idle';

/**
 * Resolve one canonical conversation status across all surfaces (header, drawer, session list).
 * Priority: needs-input (yellow) > error (red) > running (blue pulsing) > completed (green) > idle.
 */
export function resolveSessionStatus(opts: {
  running?: boolean;
  hasPendingInput?: boolean;
  hasError?: boolean;
  completedRecently?: boolean;
}): SessionStatusKind {
  if (opts.hasPendingInput) return 'needs-input';
  if (opts.hasError) return 'error';
  if (opts.running) return 'running';
  if (opts.completedRecently) return 'completed';
  return 'idle';
}

/**
 * Derive the real-time turn indicator shown beneath the latest user message
 * so users always see immediate feedback (sending / thinking / active tool call).
 */
export function deriveTurnActivity(
  state: SessionSyncState,
  opts: { sending?: boolean; hasPendingOptimistic?: boolean; sessionRunning?: boolean } = {},
): TurnActivityState {
  if (opts.sending) {
    return { active: true, phase: 'sending', label: '正在发送…' };
  }
  // Always surface active tool calls even if the same turn already streamed preceding text.
  if (state.streamingToolName) {
    return {
      active: true,
      phase: 'tool',
      label: `正在调用 ${state.streamingToolName}…`,
      toolName: state.streamingToolName,
    };
  }
  // Once assistant text is actively streaming on screen (with no active tool call), the cursor takes over.
  if (state.streamingText) {
    return { active: false, phase: 'thinking', label: '' };
  }
  if (state.streamingThinking || state.streamingActive) {
    return { active: true, phase: 'thinking', label: '思考中' };
  }

  // Inspect trailing durable events for an unfinished turn or pending tool call.
  const openTools = new Map<string, string>();
  let awaitingModel = Boolean(opts.hasPendingOptimistic);
  let lastTurnStart = false;
  let start = state.records.length;
  while (start && state.records[start - 1].event?.type !== 'turn/end') start--;
  if (start) awaitingModel = false;
  for (let i = start; i < state.records.length; i++) {
    const rec = state.records[i];
    const ev = rec.event;
    if (!ev) continue;
    const data = ev.data;
    if (ev.type === 'user/message') {
      const src = data?.source && typeof data.source === 'object' ? (data.source as Record<string, unknown>) : null;
      if (!src || src.kind === 'user') {
        openTools.clear();
        awaitingModel = true;
        lastTurnStart = true;
      }
    } else if (ev.type === 'tool/call') {
      const callId = typeof data?.callId === 'string' ? data.callId : String(ev.seq);
      const name = typeof data?.name === 'string' ? data.name : typeof data?.toolName === 'string' ? data.toolName : '工具';
      openTools.set(callId, name);
      awaitingModel = true;
    } else if (ev.type === 'tool/result') {
      const msgObj = data?.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
      const callId = typeof msgObj?.callId === 'string' ? msgObj.callId : typeof data?.callId === 'string' ? data.callId : '';
      if (callId) openTools.delete(callId);
      awaitingModel = true;
    } else if (ev.type === 'assistant/message') {
      const text = extractText(data);
      const msgObj = data?.message && typeof data.message === 'object' ? (data.message as Record<string, unknown>) : undefined;
      const blocks = readBlocks(msgObj?.content ?? data?.content);
      const hasToolCalls = blocks.some(b => b.type === 'tool-call');
      if (text && !hasToolCalls && openTools.size === 0) {
        awaitingModel = false;
        lastTurnStart = false;
      }
    } else if (ev.type === 'turn/end') {
      openTools.clear();
      awaitingModel = false;
      lastTurnStart = false;
    }
  }

  if (openTools.size > 0) {
    const activeTool = [...openTools.values()][openTools.size - 1];
    return {
      active: true,
      phase: 'tool',
      label: `正在调用 ${activeTool}…`,
      toolName: activeTool,
    };
  }
  if (awaitingModel || lastTurnStart || opts.sessionRunning) {
    return { active: true, phase: 'thinking', label: '思考中' };
  }
  return { active: false, phase: 'thinking', label: '' };
}

export interface SlashTriggerMatch {
  start: number;
  end: number;
  query: string;
}

/**
 * Extract an active `/` slash trigger immediately preceding the cursor.
 * Triggers when `/` is at index 0 or immediately after whitespace, and closes as soon as whitespace appears.
 */
export function extractSlashTrigger(rawInput: string, cursorPos?: number): SlashTriggerMatch | null {
  const pos = Math.max(0, Math.min(cursorPos ?? rawInput.length, rawInput.length));
  let start = pos;
  while (start > 0 && !/\s/.test(rawInput[start - 1])) {
    start -= 1;
  }
  if (start >= pos || rawInput[start] !== '/') return null;
  // Require start of input or whitespace immediately before `/` (avoid triggering on URLs like https://)
  if (start > 0 && !/\s/.test(rawInput[start - 1])) return null;
  const token = rawInput.slice(start + 1, pos);
  if (token.includes('/')) return null;
  return { start, end: pos, query: token.toLowerCase() };
}

/**
 * Non-destructive range replacement / cursor insertion when selecting a slash command or skill.
 * Never wipes unrelated text before or after the cursor.
 */
export function applySlashSelection(
  rawInput: string,
  name: string,
  cursorPos?: number,
): { text: string; cursor: number } {
  const pos = Math.max(0, Math.min(cursorPos ?? rawInput.length, rawInput.length));
  const trigger = extractSlashTrigger(rawInput, pos);
  if (trigger) {
    const before = rawInput.slice(0, trigger.start);
    const after = rawInput.slice(trigger.end);
    const needsTrailSpace = after.length === 0 || !/^\s/.test(after);
    const inserted = `/${name}${needsTrailSpace ? ' ' : ''}`;
    return {
      text: `${before}${inserted}${after}`,
      cursor: before.length + inserted.length,
    };
  }
  const before = rawInput.slice(0, pos);
  const after = rawInput.slice(pos);
  const needsLeadSpace = before.length > 0 && !/\s$/.test(before);
  const needsTrailSpace = after.length === 0 || !/^\s/.test(after);
  const inserted = `${needsLeadSpace ? ' ' : ''}/${name}${needsTrailSpace ? ' ' : ''}`;
  return {
    text: `${before}${inserted}${after}`,
    cursor: before.length + inserted.length,
  };
}

/** Format token count cleanly for UI badges (1:1 with Web dsh-context-limit). */
export const CONTEXT_LIMIT_PRESETS: ReadonlyArray<{ value: number | null; label: string }> = [
  { value: null, label: '默认（模型声明值）' },
  { value: 32768, label: '32K' },
  { value: 65536, label: '64K' },
  { value: 131072, label: '128K' },
  { value: 262144, label: '256K' },
  { value: 524288, label: '512K' },
  { value: 1048576, label: '1M' },
];

export function formatContextLimit(n: number | null | undefined): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return '';
  const M = 1048576;
  const K = 1024;
  if (n >= M) {
    const m = n / M;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (n >= K) {
    const k = n / K;
    return `${Number.isInteger(k) ? k : Math.round(k)}K`;
  }
  return String(n);
}

/** Parse custom context limit input (131072 / 128k / 1M / 1.5M / 1,048,576) — 1:1 with Web UI. */
export function parseContextLimitInput(
  text: string,
  declared?: number | null,
): { value?: number; error?: string } {
  const raw = String(text || '').replace(/[\s,_]/g, '').toLowerCase();
  if (!raw) return { error: '请输入数字' };
  const m = /^(\d+(?:\.\d+)?)(k|m)?$/.exec(raw);
  if (!m) return { error: '格式：131072 或 128K / 1.5M' };
  if (m[2] === undefined && m[1].includes('.')) return { error: '格式：131072 或 128K / 1.5M' };
  const unit = m[2] === 'm' ? 1048576 : m[2] === 'k' ? 1024 : 1;
  const n = Math.round(parseFloat(m[1]) * unit);
  if (!Number.isFinite(n) || n <= 0) return { error: '必须大于 0' };
  if (!Number.isSafeInteger(n)) return { error: '数值过大' };
  if (typeof declared === 'number' && declared > 0 && n >= declared) {
    return { error: `须小于模型声明值 (${formatContextLimit(declared)})` };
  }
  return { value: n };
}

/** Fuzzy filter slash commands by active cursor-aware trigger token. */
export function filterSlashCommands(
  commands: CommandEntry[],
  rawInput: string,
  cursorPos?: number,
): CommandEntry[] {
  const trigger = extractSlashTrigger(rawInput, cursorPos);
  if (!trigger) return [];
  const query = trigger.query;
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

/** Resolve the best human-readable title for a DSH SessionSummary. */
export function getSessionTitle(session: SessionSummary): string {
  if (typeof session.title === 'string' && session.title.trim()) return session.title.trim();
  const projTitle = session.projections?.values?.title;
  if (typeof projTitle === 'string' && projTitle.trim()) return projTitle.trim();
  if (session.blank) return '新对话';
  const folder = pathBasename(session.cwd);
  if (folder) return folder;
  return '新对话';
}

/** Resolve the preset ID/label associated with a session summary if available. */
export function getSessionPreset(session: SessionSummary): string | undefined {
  if (typeof session.agentPreset === 'string' && session.agentPreset.trim()) return session.agentPreset.trim();
  const p = session.projections?.values?.agentPreset;
  if (typeof p === 'string' && p.trim()) return p.trim();
  return undefined;
}

/** Extract the leaf folder name from an absolute path. */
export function pathBasename(path?: string): string {
  if (!path) return '';
  const cleaned = path.replace(/[\\/]+$/, '');
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  return idx >= 0 ? cleaned.slice(idx + 1) || cleaned : cleaned;
}

/** Format epoch ms into concise Chinese relative time. */
export function formatRelativeTime(timestamp?: number, now = Date.now()): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return '';
  const diff = Math.max(0, now - timestamp);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  const d = new Date(timestamp);
  const n = new Date(now);
  const sameDay =
    d.getFullYear() === n.getFullYear() &&
    d.getMonth() === n.getMonth() &&
    d.getDate() === n.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  const y = new Date(now - 86_400_000);
  const isYesterday =
    d.getFullYear() === y.getFullYear() &&
    d.getMonth() === y.getMonth() &&
    d.getDate() === y.getDate();
  if (isYesterday) return `昨天 ${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
