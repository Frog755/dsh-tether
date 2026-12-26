import type { SessionSummary, WorkspaceView } from '../core/types.ts';
import type { TurnOutcome } from './types.ts';

const OFFLINE_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000] as const;

/**
 * Compute a deterministic semantic signature for drawer cache content.
 * Intentionally excludes transient `pingMs` and `online` flags so latency jitter
 * does not trigger redundant persistence writes or unnecessary list churn.
 */
export function computeDrawerSemanticSignature(data: {
  sessions: readonly SessionSummary[];
  workspaces: readonly WorkspaceView[];
  archivedIds: readonly string[];
  pinnedIds: readonly string[];
}): string {
  const sPart = data.sessions
    .map(s => {
      const projTitle =
        s.projections && typeof s.projections === 'object' && s.projections.values?.title
          ? String(s.projections.values.title)
          : '';
      return [
        s.sessionId,
        s.title ?? '',
        projTitle,
        s.cwd ?? '',
        s.workspaceId ?? '',
        typeof s.updatedAt === 'number' ? String(s.updatedAt) : '',
        s.running ? '1' : '0',
        s.hasPendingInput ? '1' : '0',
        s.hasError ? '1' : '0',
        s.blank ? '1' : '0',
        typeof s.origin === 'string' ? s.origin : '',
        typeof s.parentSessionId === 'string' ? s.parentSessionId : '',
      ].join('\u001f');
    })
    .join('\u001e');

  const wPart = data.workspaces
    .map(w => [w.workspaceId, w.path, w.title, (w.sessionIds ?? []).join(',')].join('\u001f'))
    .join('\u001e');

  const aPart = data.archivedIds.join(',');
  const pPart = data.pinnedIds.join(',');
  return `${sPart}\u001d${wPart}\u001d${aPart}\u001d${pPart}`;
}

export interface HostPollIntervalInput {
  isActiveHost: boolean;
  activeHasLiveSse: boolean;
  hasRunningSession: boolean;
  hasOtherRunningSession: boolean;
  consecutiveFailures: number;
  isForeground: boolean;
  backgroundMonitor: boolean;
}

/**
 * Adaptive per-host poll interval (P1-03).
 * Returns `null` when polling should pause completely (e.g., backgrounded without monitor).
 */
export function computeHostPollIntervalMs(input: HostPollIntervalInput): number | null {
  if (!input.isForeground && !input.backgroundMonitor) {
    return null;
  }

  if (input.consecutiveFailures > 0) {
    const idx = Math.min(input.consecutiveFailures - 1, OFFLINE_BACKOFF_MS.length - 1);
    return OFFLINE_BACKOFF_MS[idx];
  }

  if (input.isActiveHost) {
    if (input.activeHasLiveSse) {
      // Current session is already streamed via SSE; poll lightly as fallback,
      // or moderately faster if another session on the active host is running.
      return input.hasOtherRunningSession ? 12_000 : 45_000;
    }
    return input.hasRunningSession ? 6_000 : 25_000;
  }

  // Secondary hosts: moderate when a task is running, slow when idle.
  return input.hasRunningSession ? 12_000 : 75_000;
}

/**
 * Classify a session's end outcome from available SessionSummary metadata (P1-08).
 * Never assumes `running: false` means successful completion when no explicit status exists.
 */
export function inferTurnOutcomeFromSession(session: SessionSummary): TurnOutcome {
  const raw = session as Record<string, unknown>;
  const statusStr =
    typeof raw.status === 'string'
      ? raw.status.toLowerCase()
      : typeof raw.lastTurnStatus === 'string'
        ? raw.lastTurnStatus.toLowerCase()
        : typeof raw.turnStatus === 'string'
          ? raw.turnStatus.toLowerCase()
          : '';

  if (
    raw.needsInput === true ||
    raw.waitingInput === true ||
    raw.hasPendingInteraction === true ||
    statusStr === 'waiting-input' ||
    statusStr === 'needs-input' ||
    statusStr === 'blocked'
  ) {
    return 'waiting-input';
  }

  if (
    statusStr === 'error' ||
    statusStr === 'failed' ||
    (typeof raw.error === 'string' && raw.error.trim().length > 0) ||
    (typeof raw.lastError === 'string' && raw.lastError.trim().length > 0)
  ) {
    return 'failed';
  }

  if (
    statusStr === 'stopped' ||
    statusStr === 'aborted' ||
    statusStr === 'cancelled' ||
    statusStr === 'canceled'
  ) {
    return 'stopped';
  }

  if (statusStr === 'interrupted') {
    return 'interrupted';
  }

  if (
    statusStr === 'completed' ||
    statusStr === 'complete' ||
    statusStr === 'done' ||
    statusStr === 'ok' ||
    statusStr === 'success'
  ) {
    return 'completed';
  }

  return 'unknown';
}

export function formatTransitionCopyForOutcome(
  outcome: TurnOutcome,
  sessionLabel: string,
  hostLabel?: string,
): { title: string; body: string } | null {
  if (outcome === 'waiting-input') return null;
  const hostSuffix = hostLabel?.trim() ? `（${hostLabel.trim()}）` : '';
  switch (outcome) {
    case 'completed':
      return { title: '任务已完成', body: `「${sessionLabel}」${hostSuffix}已完成` };
    case 'failed':
      return { title: '任务执行出错', body: `「${sessionLabel}」${hostSuffix}执行出错` };
    case 'stopped':
      return { title: '任务已停止', body: `「${sessionLabel}」${hostSuffix}已停止` };
    case 'interrupted':
      return { title: '任务已中断', body: `「${sessionLabel}」${hostSuffix}已中断` };
    case 'unknown':
    default:
      return { title: '任务已结束', body: `「${sessionLabel}」${hostSuffix}已结束` };
  }
}

/**
 * Bounded TTL + capacity cache for deduplicating notification taps without unbounded growth (P1-07).
 */
export class BoundedTimestampSet {
  private readonly entries = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(ttlMs = 10 * 60_000, maxEntries = 200) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  private prune(now: number): void {
    for (const [key, ts] of this.entries) {
      if (now - ts >= this.ttlMs) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  has(key: string, now = Date.now()): boolean {
    const ts = this.entries.get(key);
    if (ts === undefined) return false;
    if (now - ts >= this.ttlMs) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  add(key: string, now = Date.now()): void {
    this.prune(now);
    this.entries.delete(key);
    this.entries.set(key, now);
    if (this.entries.size > this.maxEntries) {
      this.prune(now);
    }
  }

  size(): number {
    return this.entries.size;
  }
}
