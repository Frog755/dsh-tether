import type { SessionSummary, WorkspaceView } from './types.ts';

export interface WorkspaceCount {
  workspaceId: string;
  title: string;
  count: number;
}

export interface DayCount {
  /** Local calendar day key, YYYY-MM-DD. */
  day: string;
  count: number;
}

export interface SessionStatsOverview {
  total: number;
  active24h: number;
  active7d: number;
  running: number;
  archived: number;
  withWorkspace: number;
  perWorkspace: WorkspaceCount[];
  byDay: DayCount[];
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * Pure aggregation over the session list the host already returns.
 * Mirrors the "stats" screen of AI-HUB at a coarse level: totals, activity
 * windows, running/archived counts and a 7-day activity histogram.
 */
export function computeSessionStats(
  sessions: SessionSummary[],
  workspaces: WorkspaceView[],
  archivedIds: string[] = [],
  now: number = Date.now(),
): SessionStatsOverview {
  const archived = new Set(archivedIds);
  const workspaceOf = new Map<string, string>();
  for (const ws of workspaces) {
    for (const id of ws.sessionIds || []) workspaceOf.set(id, ws.workspaceId);
  }

  const byWorkspace = new Map<string, number>();
  const dayCounts = new Map<string, number>();
  const last7: string[] = [];
  for (let i = 6; i >= 0; i--) {
    last7.push(dayKey(now - i * 86_400_000));
  }
  for (const key of last7) dayCounts.set(key, 0);

  let active24h = 0;
  let active7d = 0;
  let running = 0;
  let archivedCount = 0;
  let withWorkspace = 0;

  for (const s of sessions) {
    const ts = typeof s.updatedAt === 'number' ? s.updatedAt : 0;
    if (s.running) running += 1;
    if (archived.has(s.sessionId)) archivedCount += 1;
    const wsId = workspaceOf.get(s.sessionId);
    if (wsId) {
      withWorkspace += 1;
      byWorkspace.set(wsId, (byWorkspace.get(wsId) ?? 0) + 1);
    }
    if (ts > 0) {
      const age = now - ts;
      if (age >= 0 && age <= 86_400_000) active24h += 1;
      if (age >= 0 && age <= 7 * 86_400_000) active7d += 1;
      const key = dayKey(ts);
      if (dayCounts.has(key)) dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
    }
  }

  const perWorkspace: WorkspaceCount[] = workspaces
    .map(ws => ({
      workspaceId: ws.workspaceId,
      title: ws.title || ws.path || ws.workspaceId,
      count: byWorkspace.get(ws.workspaceId) ?? 0,
    }))
    .sort((a, b) => b.count - a.count);

  return {
    total: sessions.length,
    active24h,
    active7d,
    running,
    archived: archivedCount,
    withWorkspace,
    perWorkspace,
    byDay: last7.map(day => ({ day, count: dayCounts.get(day) ?? 0 })),
  };
}
