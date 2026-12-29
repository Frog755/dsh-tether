import type { EndpointProbeResult, HostEndpoint, RouteKind } from './types.ts';

export const TIMEBASE_SAMPLES = 7;
export const TIMEBASE_FLOOR_MS = 2;
export const TIMEBASE_CEIL_MS = 3_000;
export const TIMEBASE_DEFAULT_MS = 80;

export const MAX_FAILURES = 64;
export const DEFAULT_SUSPEND_TTL_MS = 45_000;
export const RESUME_GRACE_MS = 8_000;

export const OUTDOOR_RANK_MIN_INTERVAL_MS = 20_000;
export const HOME_RANK_MIN_INTERVAL_MS = 180_000;

export type NetworkStress = 'good' | 'shaky' | 'dead';

export interface ChannelHealthEntry {
  url: string;
  failures: number;
  suspendUntil: number;
  provenAt: number;
  resumeGraceUntil: number;
  lastLatencyMs: number | null;
  lastError?: string;
  samples: number[];
}

export interface ChannelBudgets {
  timebaseMs: number;
  probeMs: number;
  requestMs: number;
  writeGraceMs: number;
  sseConnectMs: number;
  sseSilentMs: number;
}

export interface SwitchRecord {
  fromUrl: string;
  toUrl: string;
  reason: string;
  at: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function backoffThresholdForKind(kind: RouteKind): number {
  // Ephemeral public tunnels are more fragile than direct/LAN/relay endpoints.
  return kind === 'tunnel' ? 1 : 2;
}

export function computeTimebase(samples: readonly number[]): number {
  const valid = samples.filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (valid.length === 0) return TIMEBASE_DEFAULT_MS;
  const mid = Math.floor(valid.length / 2);
  const median = valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
  return clamp(Math.round(median), TIMEBASE_FLOOR_MS, TIMEBASE_CEIL_MS);
}

export function candidateProbeBudgetMs(lastLatencyMs?: number | null): number {
  if (typeof lastLatencyMs !== 'number' || !Number.isFinite(lastLatencyMs) || lastLatencyMs <= 0) {
    return 4_000;
  }
  return clamp(Math.round(lastLatencyMs * 25), 800, 10_000);
}

export function getChannelBudgets(
  timebaseMs = TIMEBASE_DEFAULT_MS,
  lastLatencyMs?: number | null,
  stress: NetworkStress = 'good',
): ChannelBudgets {
  const base = clamp(Math.round(timebaseMs || TIMEBASE_DEFAULT_MS), TIMEBASE_FLOOR_MS, TIMEBASE_CEIL_MS);
  const factor = stress === 'dead' ? 2.5 : stress === 'shaky' ? 1.5 : 1;
  return {
    timebaseMs: base,
    probeMs: clamp(Math.round(candidateProbeBudgetMs(lastLatencyMs ?? base) * factor), 800, 10_000),
    requestMs: clamp(Math.round(base * 100 * factor), 4_000, 30_000),
    writeGraceMs: clamp(Math.round(base * 190 * factor), 5_000, 60_000),
    sseConnectMs: clamp(Math.round(8_000 * factor), 5_000, 15_000),
    sseSilentMs: 35_000,
  };
}

export function stressFromFailures(consecutiveFailures: number): NetworkStress {
  if (consecutiveFailures >= 3) return 'dead';
  if (consecutiveFailures >= 1) return 'shaky';
  return 'good';
}

export function shouldRerankChannels(opts: {
  endpointCount: number;
  onLan: boolean;
  stress: NetworkStress;
  now?: number;
  lastRankAt: number;
}): boolean {
  if (opts.endpointCount < 2) return false;
  const now = opts.now ?? Date.now();
  if (opts.lastRankAt <= 0) return true;
  const baseInterval = opts.onLan ? HOME_RANK_MIN_INTERVAL_MS : OUTDOOR_RANK_MIN_INTERVAL_MS;
  const interval = opts.stress === 'dead' ? 5_000 : opts.stress === 'shaky' ? 12_000 : baseInterval;
  return now - opts.lastRankAt >= interval;
}

export function formatRelativeTime(epochMs: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.round((now - epochMs) / 1000));
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec}秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}小时前`;
  return `${Math.floor(diffHr / 24)}天前`;
}

export function formatHealthSummary(entry: ChannelHealthEntry | undefined, now = Date.now()): string {
  if (!entry) return '';
  const parts: string[] = [];
  if (entry.provenAt > 0) parts.push(`成功 ${formatRelativeTime(entry.provenAt, now)}`);
  if (entry.failures > 0) parts.push(`失败 ${entry.failures} 次`);
  if (entry.suspendUntil > now) {
    const remainSec = Math.max(1, Math.ceil((entry.suspendUntil - now) / 1000));
    const remainText = remainSec >= 60 ? `${Math.ceil(remainSec / 60)}分` : `${remainSec}秒`;
    parts.push(`冷却 ${remainText}`);
  }
  return parts.join(' · ');
}

/**
 * Lightweight per-instance health ledger for adaptive timeouts, failure suspension,
 * resume grace windows, write-avoidance, and concise diagnostics.
 */
export class ChannelHealthLedger {
  private readonly entries = new Map<string, ChannelHealthEntry>();
  private consecutiveActiveFailures = 0;
  private lastRankAt = 0;
  private lastSwitch: SwitchRecord | null = null;
  private switchProbes: EndpointProbeResult[] = [];
  private version = 0;

  private getOrCreate(url: string): ChannelHealthEntry {
    let entry = this.entries.get(url);
    if (!entry) {
      entry = {
        url,
        failures: 0,
        suspendUntil: 0,
        provenAt: 0,
        resumeGraceUntil: 0,
        lastLatencyMs: null,
        samples: [],
      };
      this.entries.set(url, entry);
    }
    return entry;
  }

  get(url: string): ChannelHealthEntry | undefined {
    const entry = this.entries.get(url);
    return entry && { ...entry, samples: [...entry.samples] };
  }

  getSnapshot(): {
    entries: Record<string, ChannelHealthEntry>;
    consecutiveActiveFailures: number;
    lastSwitch: SwitchRecord | null;
    version: number;
  } {
    const out: Record<string, ChannelHealthEntry> = {};
    for (const [k, v] of this.entries) out[k] = { ...v, samples: [...v.samples] };
    return {
      entries: out,
      consecutiveActiveFailures: this.consecutiveActiveFailures,
      lastSwitch: this.lastSwitch ? { ...this.lastSwitch } : null,
      version: this.version,
    };
  }

  getLastRankAt(): number {
    return this.lastRankAt;
  }

  markRanked(now = Date.now()): void {
    this.lastRankAt = now;
  }

  getStress(): NetworkStress {
    return stressFromFailures(this.consecutiveActiveFailures);
  }

  getBudgets(url?: string): ChannelBudgets {
    const entry = url ? this.entries.get(url) : undefined;
    const samples = entry?.samples ?? [];
    const timebase = computeTimebase(samples);
    return getChannelBudgets(timebase, entry?.lastLatencyMs ?? null, this.getStress());
  }

  isSuspended(url: string, now = Date.now()): boolean {
    const entry = this.entries.get(url);
    return Boolean(entry && now < entry.suspendUntil);
  }

  inResumeGrace(url: string, now = Date.now()): boolean {
    const entry = this.entries.get(url);
    return Boolean(entry && now < entry.resumeGraceUntil);
  }

  noteSuccess(url: string, latencyMs?: number, isActive = false, now = Date.now()): void {
    const entry = this.getOrCreate(url);
    const wasSuspended = entry.suspendUntil > 0 || entry.failures > 0;
    entry.failures = 0;
    entry.suspendUntil = 0;
    entry.provenAt = now;
    entry.lastError = undefined;
    if (wasSuspended) {
      // Give a freshly recovered channel a short grace window to avoid rapid flapping.
      entry.resumeGraceUntil = now + RESUME_GRACE_MS;
    }
    if (typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs > 0) {
      const rounded = Math.round(latencyMs);
      entry.lastLatencyMs = rounded;
      entry.samples.push(rounded);
      if (entry.samples.length > TIMEBASE_SAMPLES) {
        entry.samples.splice(0, entry.samples.length - TIMEBASE_SAMPLES);
      }
    }
    if (isActive) this.consecutiveActiveFailures = 0;
    this.version += 1;
  }

  /**
   * Record a channel failure. Returns `{ suspended, shouldRerace }`.
   */
  noteFailure(
    url: string,
    opts: {
      kind?: RouteKind;
      error?: string;
      isActive?: boolean;
      suspendTtlMs?: number;
      now?: number;
    } = {},
  ): { suspended: boolean; shouldRerace: boolean } {
    const now = opts.now ?? Date.now();
    const entry = this.getOrCreate(url);
    entry.failures = Math.min(entry.failures + 1, MAX_FAILURES);
    if (opts.error) entry.lastError = opts.error;

    const threshold = backoffThresholdForKind(opts.kind ?? 'relay');
    const inGrace = now < entry.resumeGraceUntil;
    let suspended = false;
    if (!inGrace && entry.failures >= threshold) {
      entry.suspendUntil = now + (opts.suspendTtlMs ?? DEFAULT_SUSPEND_TTL_MS);
      suspended = true;
    }

    let shouldRerace = false;
    if (opts.isActive) {
      this.consecutiveActiveFailures += 1;
      shouldRerace = this.consecutiveActiveFailures >= 2 || suspended;
    }
    this.version += 1;
    return { suspended, shouldRerace };
  }

  recordSwitch(fromUrl: string, toUrl: string, reason: string, now = Date.now(), probes: EndpointProbeResult[] = []): void {
    if (fromUrl === toUrl) return;
    this.lastSwitch = { fromUrl, toUrl, reason, at: now };
    this.switchProbes = probes.filter(p => !p.skipped).map(p => ({ ...p }));
    this.consecutiveActiveFailures = 0;
    const nextEntry = this.getOrCreate(toUrl);
    nextEntry.resumeGraceUntil = now + RESUME_GRACE_MS;
    this.version += 1;
  }

  // A background recovery can supersede the failed speed test still on screen.
  switchProbesSince(url: string, endpoints: HostEndpoint[], since: number | null) {
    const change = this.lastSwitch;
    if (!change || change.toUrl !== url || change.at <= (since ?? 0)) return;
    const results = this.switchProbes.filter(r =>
      endpoints.some(ep => ep.enabled && ep.id === r.endpointId && ep.url === r.url));
    if (results.some(r => r.url === url && r.ok)) return { results, updatedAt: change.at };
  }

  /** Clear suspension on manual user probe so every channel gets a fresh test. */
  resetSuspension(url?: string): void {
    if (url) {
      const entry = this.entries.get(url);
      if (entry) entry.suspendUntil = 0;
    } else {
      for (const entry of this.entries.values()) entry.suspendUntil = 0;
    }
    this.version += 1;
  }

  filterActiveCandidates(
    endpoints: HostEndpoint[],
    respectSuspend = true,
    now = Date.now(),
  ): HostEndpoint[] {
    const enabled = endpoints.filter(ep => ep.enabled);
    if (!respectSuspend) return enabled;
    const healthy = enabled.filter(ep => !this.isSuspended(ep.url, now));
    // Never leave the caller with zero candidates: fall back to all enabled if all are suspended.
    return healthy.length > 0 ? healthy : enabled;
  }
}
