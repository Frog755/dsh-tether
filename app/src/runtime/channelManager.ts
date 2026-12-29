import { isRemote } from '../core/remote.ts';
import {
  DshBridgeClient,
  endpointsFromHostRoutes,
  getProfileEndpoints,
  inferRouteKind,
  mergeDiscoveredEndpoints,
  normalizeRouteMode,
  pickBestEndpoint,
  prefersRemote,
  routeChangeReason,
  probeAllEndpoints,
  suggestEndpointLabel,
} from '../core/client.ts';
import {
  HOME_RANK_MIN_INTERVAL_MS,
  OUTDOOR_RANK_MIN_INTERVAL_MS,
  type ChannelHealthLedger,
  type NetworkStress,
} from '../core/channelHealth.ts';
import type { HostEndpoint, HostProfile } from '../core/types.ts';
import type {
  ChannelManagerSnapshot,
  ChannelRankReason,
  ChannelSwitchNotice,
  HostNetworkPatch,
} from './types.ts';

const REASON_PRIORITY: Record<ChannelRankReason, number> = {
  user: 5,
  unavailable: 4,
  'network-change': 3,
  foreground: 2,
  discovery: 1,
  periodic: 0,
};

const ALL_FAILED_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 300_000] as const;
const UNHEALTHY_RERANK_MIN_MS = 3_000;

export function computeProfileNetworkVersion(profile: HostProfile): string {
  const endpoints = getProfileEndpoints(profile);
  const epSig = endpoints.map(e => `${e.id}:${e.url}:${e.enabled ? '1' : '0'}`).join('|');
  return `${profile.baseUrl}|${profile.activeEndpointId ?? ''}|${profile.routeMode ?? 'auto'}|${epSig}`;
}

/**
 * Improved foreground channel rerank policy (fixes P1-12):
 * - When current route is degraded (`shaky`/`dead`) and alternative candidates exist,
 *   re-rank promptly instead of stretching LAN wait up to 27 minutes.
 * - When ALL routes are unreachable (`allFailedStreak > 0`), apply bounded exponential
 *   backoff to conserve battery until network changes or user manually probes.
 * - When healthy, follow standard LAN (180s) vs non-LAN (20s) cadence.
 */
export function shouldRerankOnForeground(opts: {
  enabledEndpointCount: number;
  onLan: boolean;
  stress: NetworkStress;
  lastRankAt: number;
  allFailedStreak: number;
  lastAllFailedAt: number;
  now?: number;
}): boolean {
  if (opts.enabledEndpointCount < 2) return false;
  const now = opts.now ?? Date.now();

  if (opts.allFailedStreak > 0 && opts.lastAllFailedAt > 0) {
    const idx = Math.min(opts.allFailedStreak - 1, ALL_FAILED_BACKOFF_MS.length - 1);
    return now - opts.lastAllFailedAt >= ALL_FAILED_BACKOFF_MS[idx];
  }

  if (opts.stress === 'dead' || opts.stress === 'shaky') {
    if (opts.lastRankAt <= 0) return true;
    return now - opts.lastRankAt >= UNHEALTHY_RERANK_MIN_MS;
  }

  if (opts.lastRankAt <= 0) return true;
  const minInterval = opts.onLan ? HOME_RANK_MIN_INTERVAL_MS : OUTDOOR_RANK_MIN_INTERVAL_MS;
  return now - opts.lastRankAt >= minInterval;
}

export interface ChannelManagerContext {
  getProfile: () => HostProfile | null;
  getToken: () => Promise<string> | string;
  getClient?: () => DshBridgeClient | null;
  onApplyPatch: (instanceId: string, patch: HostNetworkPatch) => void;
  onSwitch?: (notice: ChannelSwitchNotice) => void;
}

function resolveEndpointLabel(endpoints: HostEndpoint[], url: string, endpointId?: string): string {
  const match =
    (endpointId ? endpoints.find(e => e.id === endpointId) : undefined) ??
    endpoints.find(e => e.url === url);
  if (match?.label?.trim()) return match.label.trim();
  return suggestEndpointLabel(url);
}

/**
 * Unified per-host channel scheduler & arbitrator (P1-11, P1-12).
 *
 * Ensures discovery, foreground re-ranking, failure failover, and manual selection
 * never race concurrently or commit stale probes over newer user edits.
 */
export class HostChannelManager {
  readonly instanceId: string;
  private readonly ledger: ChannelHealthLedger;
  private activeTask: {
    generation: number;
    reason: ChannelRankReason;
    priority: number;
    controller: AbortController;
  } | null = null;
  private generation = 0;
  private allFailedStreak = 0;
  private lastAllFailedAt = 0;
  private lastSwitch: ChannelSwitchNotice | null = null;
  private disposed = false;

  constructor(instanceId: string, ledger: ChannelHealthLedger) {
    this.instanceId = instanceId;
    this.ledger = ledger;
  }

  getSnapshot(): ChannelManagerSnapshot {
    return Object.freeze({
      probing: this.activeTask !== null,
      activeReason: this.activeTask?.reason ?? null,
      lastRankedAt: this.ledger.getLastRankAt(),
      allFailedStreak: this.allFailedStreak,
      lastAllFailedAt: this.lastAllFailedAt,
      lastSwitch: this.lastSwitch ? Object.freeze({ ...this.lastSwitch }) : null,
    });
  }

  resetBackoff(): void {
    this.allFailedStreak = 0;
    this.lastAllFailedAt = 0;
    this.ledger.resetSuspension();
  }

  cancel(): void {
    if (this.activeTask) {
      this.activeTask.controller.abort();
      this.activeTask = null;
    }
    this.generation += 1;
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }

  private tryAcquire(reason: ChannelRankReason): { generation: number; signal: AbortSignal } | null {
    if (this.disposed) return null;
    const priority = REASON_PRIORITY[reason];
    if (this.activeTask) {
      if (priority <= this.activeTask.priority) {
        return null;
      }
      this.activeTask.controller.abort();
    }
    this.generation += 1;
    const controller = new AbortController();
    this.activeTask = {
      generation: this.generation,
      reason,
      priority,
      controller,
    };
    return { generation: this.generation, signal: controller.signal };
  }

  private release(generation: number): void {
    if (this.activeTask?.generation === generation) {
      this.activeTask = null;
    }
  }

  private isCurrent(generation: number, signal: AbortSignal): boolean {
    return !this.disposed && !signal.aborted && this.activeTask?.generation === generation;
  }

  async discover(ctx: ChannelManagerContext): Promise<void> {
    const slot = this.tryAcquire('discovery');
    if (!slot) return;
    const { generation, signal } = slot;
    try {
      const initialProfile = ctx.getProfile();
      if (!initialProfile || initialProfile.instanceId !== this.instanceId) return;
      const token = await ctx.getToken();
      if (!token || !this.isCurrent(generation, signal)) return;

      const configVersionBefore = computeProfileNetworkVersion(initialProfile);
      let workingEndpoints = getProfileEndpoints(initialProfile);
      const mode = normalizeRouteMode(initialProfile.routeMode);

      const client =
        ctx.getClient?.() ??
        DshBridgeClient.fromProfile(initialProfile, token);

      let reachableCurrent = false;
      try {
        const info = await client.instance(signal);
        reachableCurrent = true;
        if (!this.isCurrent(generation, signal)) return;
        if (info.routes) {
          const discovered = endpointsFromHostRoutes(info.routes);
          const merged = mergeDiscoveredEndpoints(workingEndpoints, discovered);
          if (merged.changed) {
            const latestProfile = ctx.getProfile();
            if (
              latestProfile &&
              computeProfileNetworkVersion(latestProfile) === configVersionBefore
            ) {
              workingEndpoints = merged.endpoints;
              ctx.onApplyPatch(this.instanceId, {
                endpoints: workingEndpoints,
                routes: info.routes,
              });
            }
          }
        }
      } catch {
        reachableCurrent = false;
      }

      if (!this.isCurrent(generation, signal)) return;
      if (reachableCurrent && (mode === 'manual' || (prefersRemote(initialProfile) && isRemote(initialProfile.baseUrl)))) {
        this.allFailedStreak = 0;
        this.lastAllFailedAt = 0;
        return;
      }

      const latestProfile = ctx.getProfile();
      if (!latestProfile || latestProfile.instanceId !== this.instanceId) return;
      const configVersionForProbe = computeProfileNetworkVersion(latestProfile);
      workingEndpoints = getProfileEndpoints(latestProfile);

      const results = await probeAllEndpoints(
        { ...latestProfile, endpoints: workingEndpoints },
        token,
        6000,
        { ledger: this.ledger, respectSuspend: reachableCurrent },
      );
      if (!this.isCurrent(generation, signal)) return;
      this.ledger.markRanked();

      const anyOk = results.some(r => r.ok);
      if (!anyOk) {
        this.allFailedStreak += 1;
        this.lastAllFailedAt = Date.now();
        return;
      }
      this.allFailedStreak = 0;
      this.lastAllFailedAt = 0;

      // Verify profile config wasn't modified by user while probing.
      const commitProfile = ctx.getProfile();
      if (
        !commitProfile ||
        commitProfile.instanceId !== this.instanceId ||
        computeProfileNetworkVersion(commitProfile) !== configVersionForProbe
      ) {
        return;
      }

      const best = pickBestEndpoint(workingEndpoints, results, mode, commitProfile.baseUrl, this.ledger);
      if (best && (best.url !== commitProfile.baseUrl || best.endpointId !== commitProfile.activeEndpointId)) {
        const reasonText = routeChangeReason(commitProfile, best.url,
          reachableCurrent ? '另一条线路延迟更低' : '原线路不可达，已切换备用线路');
        this.ledger.recordSwitch(commitProfile.baseUrl, best.url, reasonText, Date.now(), results);
        ctx.onApplyPatch(this.instanceId, {
          lastRouteReason: reasonText,
          baseUrl: best.url,
          activeEndpointId: best.endpointId,
          endpoints: workingEndpoints,
        });
        const notice: ChannelSwitchNotice = {
          instanceId: this.instanceId,
          fromUrl: commitProfile.baseUrl,
          toUrl: best.url,
          label: resolveEndpointLabel(workingEndpoints, best.url, best.endpointId),
          latencyMs: Number.isFinite(best.latencyMs) && best.latencyMs > 0 ? Math.round(best.latencyMs) : null,
          reason: reasonText,
          at: Date.now(),
        };
        this.lastSwitch = notice;
        ctx.onSwitch?.(notice);
      }
    } finally {
      this.release(generation);
    }
  }

  async rerank(
    reason: ChannelRankReason,
    ctx: ChannelManagerContext,
    opts?: { respectSuspend?: boolean; detailReason?: string },
  ): Promise<void> {
    if (reason === 'network-change' || reason === 'user') {
      this.resetBackoff();
    }

    const profile = ctx.getProfile();
    if (!profile || profile.instanceId !== this.instanceId) return;

    const endpoints = getProfileEndpoints(profile);
    const enabledCount = endpoints.filter(e => e.enabled).length;
    if (enabledCount === 0) return;

    if (reason === 'foreground') {
      const onLan = inferRouteKind(profile.baseUrl) === 'lan';
      if (
        !shouldRerankOnForeground({
          enabledEndpointCount: enabledCount,
          onLan,
          stress: this.ledger.getStress(),
          lastRankAt: this.ledger.getLastRankAt(),
          allFailedStreak: this.allFailedStreak,
          lastAllFailedAt: this.lastAllFailedAt,
        })
      ) {
        return;
      }
    }

    const slot = this.tryAcquire(reason);
    if (!slot) return;
    const { generation, signal } = slot;

    try {
      const token = await ctx.getToken();
      if (!token || !this.isCurrent(generation, signal)) return;

      const latestProfile = ctx.getProfile();
      if (!latestProfile || latestProfile.instanceId !== this.instanceId) return;
      const configVersion = computeProfileNetworkVersion(latestProfile);
      const latestEndpoints = getProfileEndpoints(latestProfile);
      const mode = normalizeRouteMode(latestProfile.routeMode);

      // When current route is degraded or unavailable, probe all enabled candidates
      // without being blocked by stale suspensions.
      const respectSuspend =
        opts?.respectSuspend ??
        (reason !== 'user' &&
          reason !== 'unavailable' &&
          reason !== 'network-change' &&
          this.ledger.getStress() === 'good');

      const results = await probeAllEndpoints(
        { ...latestProfile, endpoints: latestEndpoints },
        token,
        6000,
        { ledger: this.ledger, respectSuspend },
      );
      if (!this.isCurrent(generation, signal)) return;
      this.ledger.markRanked();

      const anyOk = results.some(r => r.ok);
      if (!anyOk) {
        this.allFailedStreak += 1;
        this.lastAllFailedAt = Date.now();
        return;
      }
      this.allFailedStreak = 0;
      this.lastAllFailedAt = 0;

      const commitProfile = ctx.getProfile();
      if (
        !commitProfile ||
        commitProfile.instanceId !== this.instanceId ||
        computeProfileNetworkVersion(commitProfile) !== configVersion
      ) {
        return;
      }

      const best = pickBestEndpoint(latestEndpoints, results, mode, commitProfile.baseUrl, this.ledger);
      if (best && (best.url !== commitProfile.baseUrl || best.endpointId !== commitProfile.activeEndpointId)) {
        const reasonText = routeChangeReason(commitProfile, best.url,
          reason === 'unavailable' ? '原线路不可达，已切换备用线路' :
            mode === 'manual' ? '按手动优先级选择可用线路' : opts?.detailReason ?? '另一条线路延迟更低');
        this.ledger.recordSwitch(commitProfile.baseUrl, best.url, reasonText, Date.now(), results);
        ctx.onApplyPatch(this.instanceId, {
          lastRouteReason: reasonText,
          baseUrl: best.url,
          activeEndpointId: best.endpointId,
          endpoints: latestEndpoints,
        });
        const notice: ChannelSwitchNotice = {
          instanceId: this.instanceId,
          fromUrl: commitProfile.baseUrl,
          toUrl: best.url,
          label: resolveEndpointLabel(latestEndpoints, best.url, best.endpointId),
          latencyMs: Number.isFinite(best.latencyMs) && best.latencyMs > 0 ? Math.round(best.latencyMs) : null,
          reason: reasonText,
          at: Date.now(),
        };
        this.lastSwitch = notice;
        ctx.onSwitch?.(notice);
      }
    } finally {
      this.release(generation);
    }
  }

  select(endpointId: string, ctx: ChannelManagerContext): void {
    const slot = this.tryAcquire('user');
    if (!slot) return;
    try {
      const profile = ctx.getProfile();
      if (!profile || profile.instanceId !== this.instanceId) return;
      const endpoints = getProfileEndpoints(profile);
      const target = endpoints.find(e => e.id === endpointId && e.enabled);
      if (!target) return;
      this.resetBackoff();
      if (target.url !== profile.baseUrl || target.id !== profile.activeEndpointId) {
        this.ledger.recordSwitch(profile.baseUrl, target.url, '用户手动切换通道');
        ctx.onApplyPatch(this.instanceId, {
          lastRouteReason: '手动选择线路',
          baseUrl: target.url,
          activeEndpointId: target.id,
          endpoints,
        });
      }
    } finally {
      this.release(slot.generation);
    }
  }
}
