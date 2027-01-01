import { isRemote, remoteFetch } from './remote.ts';
import {
  buildSendMessageBody,
  validateSerializedRequestSize,
} from './imageAttachment.ts';
import { SseParser, consumeSseStream, consumeSseWithXhr } from './sse.ts';
import type { ChannelHealthLedger } from './channelHealth.ts';
import { DEFAULT_ROUTE_PREFIX } from './types.ts';
import type {
  AgentPresetsResponse,
  CommandEntry,
  DirectoryListing,
  EndpointProbeResult,
  GitBranchInfo,
  GitCommitInfo,
  GitOverviewResponse,
  HostEndpoint,
  HostProfile,
  HostRoutes,
  MessagesPage,
  ModelSelection,
  ModelsResponse,
  ParsedPairingInvite,
  PendingInteraction,
  QuestionAnswerEntry,
  RouteKind,
  RouteMode,
  RouteProbeResult,
  SessionFollowFrame,
  SessionSummary,
  SkillEntry,
  TerminalEnvironment,
  TerminalFrame,
  TerminalInfo,
  TerminalShell,
  WorkspaceFileReadResponse,
  WorkspaceFilesListResponse,
  WorkspaceView,
  WorkspacesResponse,
} from './types.ts';

export class BridgeApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'BridgeApiError';
    this.status = status;
    this.code = code;
  }
}

export function normalizeBaseUrl(raw: string): string {
  let trimmed = raw.trim().replace(/\/+$/, '');
  if (isRemote(trimmed)) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  if (!/^https?:\/\/[^/\s]+$/i.test(trimmed)) {
    throw new Error('请输入有效的 Host 地址，例如 https://10.126.126.8:39841');
  }
  if (!sanitizeInviteUrl(trimmed)) throw new Error('请使用 HTTPS 或本机地址');
  return trimmed;
}

export function buildEndpoint(baseUrl: string, routePrefix: string, suffix: string): string {
  const prefix = (routePrefix || DEFAULT_ROUTE_PREFIX).replace(/\/+$/, '');
  const tail = suffix.replace(/^\/+/, '');
  return `${normalizeBaseUrl(baseUrl)}${prefix}/${tail}`;
}

/**
 * Parse a pasted pairing URI (`dshnative://pair?...`), JSON response from
 * `/api/companion/v1/pairing-code`, or plain 8-digit pairing code.
 */
export function sanitizeInviteUrl(raw: string | null | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // RN 0.76's URL shim throws for hostname, username and protocol. The bridge
  // accepts origins only. Paths and credentials never belong in an endpoint.
  const trimmed = raw.trim().replace(/\/+$/, '');
  const match = /^(https?):\/\/(\[[a-f0-9:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(trimmed);
  if (!match || (match[3] && (+match[3] < 1 || +match[3] > 65535))) return undefined;
  if (match[1].toLowerCase() === 'http' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(match[2].toLowerCase())) return undefined;
  return trimmed;
}

export function parsePairingInvite(raw: string): ParsedPairingInvite | null {
  const text = raw.trim();
  if (!text) return null;

  // 1. Deep-link URI: dshnative://pair?v=1&url=...&code=...&id=...&pin=...
  // Also supports extracting an embedded pairing URI copied inside a longer chat/terminal snippet.
  const uriCandidate = /^dshnative:\/\/pair\b/i.test(text)
    ? text
    : text.match(/dshnative:\/\/pair\?[^\s"'<>]+/i)?.[0];
  if (uriCandidate) {
    try {
      const qIndex = uriCandidate.indexOf('?');
      if (qIndex === -1) return null;
      const params = new URLSearchParams(uriCandidate.slice(qIndex + 1));
      const url = sanitizeInviteUrl(params.get('url'));
      const code = params.get('code') || undefined;
      const id = params.get('id') || undefined;
      const pin = params.get('pin') || undefined;
      const label = params.get('label') || undefined;
      const lan = sanitizeInviteUrl(params.get('lan'));
      const et = sanitizeInviteUrl(params.get('et'));
      const relay = sanitizeInviteUrl(params.get('relay'));
      const cf = sanitizeInviteUrl(params.get('cf'));
      const routes: HostRoutes = {
        ...(lan ? { lan } : {}),
        ...(et ? { easytier: et } : {}),
        ...(relay ? { relay } : {}),
        ...(cf ? { tunnel: cf } : {}),
      };
      const hasRoutes = Object.keys(routes).length > 0;
      if (!url && !hasRoutes) return null;
      return {
        ...(url ? { baseUrl: url } : {}),
        ...(hasRoutes ? { routes } : {}),
        ...(code && /^\d{8}$/.test(code) ? { pairingCode: code } : {}),
        ...(id ? { instanceId: id } : {}),
        ...(pin ? { certificatePin: pin.replaceAll(':', '').toLowerCase() } : {}),
        ...(label ? { label } : {}),
      };
    } catch {
      return null;
    }
  }

  // 2. JSON object pasted directly from curl .../pairing-code
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      const rawUrl = typeof obj.hostUrl === 'string' ? obj.hostUrl : typeof obj.url === 'string' ? obj.url : undefined;
      const url = sanitizeInviteUrl(rawUrl);
      if (rawUrl && !url) return null;
      const code = typeof obj.pairingCode === 'string' ? obj.pairingCode : typeof obj.code === 'string' ? obj.code : undefined;
      const id = typeof obj.instanceId === 'string' ? obj.instanceId : undefined;
      const pin = typeof obj.certificatePin === 'string' ? obj.certificatePin : undefined;
      const pairUri = typeof obj.pairUri === 'string' ? parsePairingInvite(obj.pairUri) : null;
      if (pairUri) {
        return {
          ...pairUri,
          ...(url ? { baseUrl: url } : {}),
          ...(code && /^\d{8}$/.test(code) ? { pairingCode: code } : {}),
          ...(id ? { instanceId: id } : {}),
          ...(pin ? { certificatePin: pin.replaceAll(':', '').toLowerCase() } : {}),
        };
      }
      if (!url && !code && !pin) return null;
      return {
        ...(url ? { baseUrl: url } : {}),
        ...(code && /^\d{8}$/.test(code) ? { pairingCode: code } : {}),
        ...(id ? { instanceId: id } : {}),
        ...(pin ? { certificatePin: pin.replaceAll(':', '').toLowerCase() } : {}),
      };
    } catch {
      return null;
    }
  }

  // 3. Plain 8-digit pairing code
  if (/^\d{8}$/.test(text)) {
    return { pairingCode: text };
  }

  return null;
}

export interface PairRaceResult {
  result: {
    ok: true;
    instanceId: string;
    deviceId: string;
    deviceToken: string;
    certificatePin: string | null;
  };
  winningUrl: string;
  triedUrls: string[];
}

export function collectPairingCandidateUrls(
  primaryUrl?: string | null,
  routes?: HostRoutes | null,
): string[] {
  const ordered: Array<{ url: string; priority: number }> = [];
  const push = (raw: string | undefined | null, priority: number) => {
    if (!raw) return;
    try {
      const normalized = normalizeBaseUrl(raw);
      ordered.push({ url: normalized, priority });
    } catch {
      // Skip invalid candidate URLs.
    }
  };
  if (routes) {
    push(routes.lan, 0);
    push(routes.easytier, 1);
    push(routes.relay, 2);
    push(routes.tunnel, 3);
  }
  if (primaryUrl) {
    const kind = inferRouteKind(primaryUrl);
    const prio = kind === 'lan' ? 0 : kind === 'easytier' ? 1 : kind === 'relay' ? 2 : 3;
    push(primaryUrl, prio);
  }
  ordered.sort((a, b) => a.priority - b.priority);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of ordered) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item.url);
  }
  return out;
}

export async function racePairAcrossRoutes(opts: {
  primaryUrl?: string | null;
  routes?: HostRoutes | null;
  routePrefix?: string;
  pairingCode: string;
  pairingNonce: string;
  deviceName: string;
  timeoutMs?: number;
  staggerMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<PairRaceResult> {
  const candidates = collectPairingCandidateUrls(opts.primaryUrl, opts.routes);
  if (candidates.length === 0) {
    throw new Error('未找到可用的 Host 地址');
  }
  const routePrefix = opts.routePrefix || DEFAULT_ROUTE_PREFIX;
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const staggerMs = opts.staggerMs ?? 180;
  const controllers = candidates.map(() => new AbortController());
  const errors: Array<{ url: string; err: unknown }> = [];

  const hasLocal = candidates.some(u => {
    const k = inferRouteKind(u);
    return k === 'lan' || k === 'easytier';
  });

  const abortAllExcept = (winnerIdx: number) => {
    controllers.forEach((ctrl, idx) => {
      if (idx !== winnerIdx && !ctrl.signal.aborted) {
        ctrl.abort();
      }
    });
  };

  return await new Promise<PairRaceResult>((resolve, reject) => {
    let settled = false;
    let remaining = candidates.length;
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const clearTimers = () => {
      for (const t of timers) clearTimeout(t);
    };

    const onAttemptFail = (url: string, err: unknown) => {
      errors.push({ url, err });
      remaining -= 1;
      if (remaining > 0 || settled) return;
      settled = true;
      clearTimers();
      const authErr = errors.find(
        e => e.err instanceof BridgeApiError && e.err.status >= 400 && e.err.status < 500,
      );
      if (authErr && authErr.err instanceof Error) {
        reject(authErr.err);
        return;
      }
      if (candidates.length === 1 && errors[0]?.err instanceof Error) {
        reject(errors[0].err);
        return;
      }
      const nonTimeoutErr = errors.find(
        e => e.err instanceof BridgeApiError && e.err.code !== 'timeout',
      );
      if (nonTimeoutErr && nonTimeoutErr.err instanceof BridgeApiError) {
        reject(nonTimeoutErr.err);
        return;
      }
      reject(
        new BridgeApiError(
          0,
          'timeout',
          `已并发尝试 ${candidates.length} 条连接通道均超时或不可达，请确认电脑端 DSH Tether 服务与中继在线`,
        ),
      );
    };

    candidates.forEach((url, idx) => {
      const kind = inferRouteKind(url);
      const isRemote = kind === 'relay' || kind === 'tunnel';
      const delay = hasLocal && isRemote ? staggerMs : 0;

      const launch = () => {
        if (settled || controllers[idx].signal.aborted) {
          remaining -= 1;
          return;
        }
        const client = new DshBridgeClient({
          baseUrl: url,
          routePrefix,
          ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
        });
        void client
          .pair({
            pairingCode: opts.pairingCode,
            pairingNonce: opts.pairingNonce,
            deviceName: opts.deviceName,
            signal: controllers[idx].signal,
            timeoutMs,
          })
          .then(result => {
            if (settled) return;
            settled = true;
            clearTimers();
            abortAllExcept(idx);
            resolve({ result, winningUrl: url, triedUrls: candidates });
          })
          .catch(err => {
            onAttemptFail(url, err);
          });
      };

      if (delay > 0) {
        timers.push(setTimeout(launch, delay));
      } else {
        launch();
      }
    });
  });
}

export function normalizeRouteMode(mode: unknown): RouteMode {
  if (mode === 'latency') return mode;
  if (mode === 'auto' || mode === undefined || mode === null || mode === '') return 'auto';
  return 'manual';
}

export function makeEndpointId(seed = ''): string {
  const clean = seed
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const rand = Math.random().toString(36).slice(2, 8);
  return clean ? `ep-${clean}-${rand}` : `ep-${rand}`;
}

export function isQuickTunnelUrl(url: string): boolean {
  try {
    return /\.trycloudflare\.com$/i.test(new URL(normalizeBaseUrl(url)).hostname);
  } catch {
    return false;
  }
}

/** Suggest a clean, vendor-neutral category label when auto-importing or when left blank. */
export function suggestEndpointLabel(url: string): string {
  if (isRemote(url)) return 'DSH Remote';
  try {
    const normalized = normalizeBaseUrl(url);
    const parsed = new URL(normalized);
    const host = parsed.hostname;
    if (/^10\./.test(host)) return '虚拟组网';
    if (/^(192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(host)) return '局域网';
    if (/\.trycloudflare\.com$/i.test(host)) return '公网隧道';
    if (/^bridge-|^relay/i.test(host)) return '服务器中转';
    return host;
  } catch {
    return '自定义通道';
  }
}

const LEGACY_AUTO_LABELS: Record<string, string> = {
  EasyTier: '虚拟组网',
  'GCE 中转': '服务器中转',
  Cloudflare: '公网隧道',
};

export function endpointsFromHostRoutes(
  routes?: HostRoutes | null,
  fallbackUrl?: string,
  preferredUrl?: string,
): HostEndpoint[] {
  const rawList: Array<{ url: string; label?: string; source: 'auto' }> = [];
  if (routes) {
    if (routes.lan) rawList.push({ url: routes.lan, label: '局域网', source: 'auto' });
    if (routes.easytier) rawList.push({ url: routes.easytier, label: '虚拟组网', source: 'auto' });
    if (routes.relay) rawList.push({ url: routes.relay, label: isRemote(routes.relay) ? 'DSH Remote' : '服务器中转', source: 'auto' });
    if (routes.tunnel) rawList.push({ url: routes.tunnel, label: '公网隧道', source: 'auto' });
  }
  if (fallbackUrl) {
    rawList.push({ url: fallbackUrl, label: suggestEndpointLabel(fallbackUrl), source: 'auto' });
  }
  const seen = new Set<string>();
  const out: HostEndpoint[] = [];
  for (const item of rawList) {
    let url: string;
    try {
      url = normalizeBaseUrl(item.url);
    } catch {
      continue;
    }
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({
      id: makeEndpointId(url),
      label: item.label || suggestEndpointLabel(url),
      url,
      enabled: true,
      source: item.source,
    });
  }
  if (preferredUrl) {
    try {
      const normalizedPreferred = normalizeBaseUrl(preferredUrl);
      const idx = out.findIndex(e => e.url === normalizedPreferred);
      if (idx > 0) {
        const [picked] = out.splice(idx, 1);
        out.unshift(picked);
      }
    } catch {
      // ignore invalid preferredUrl
    }
  }
  return out;
}

export function getProfileEndpoints(profile: HostProfile): HostEndpoint[] {
  if (Array.isArray(profile.endpoints) && profile.endpoints.length > 0) {
    const seen = new Set<string>();
    const normalized: HostEndpoint[] = [];
    for (const ep of profile.endpoints) {
      if (!ep || typeof ep.url !== 'string') continue;
      let url: string;
      try {
        url = normalizeBaseUrl(ep.url);
      } catch {
        continue;
      }
      if (seen.has(url)) continue;
      seen.add(url);
      normalized.push({
        id: typeof ep.id === 'string' && ep.id.trim() ? ep.id : makeEndpointId(url),
        label: typeof ep.label === 'string' && ep.label.trim() ? ep.label.trim() : suggestEndpointLabel(url),
        url,
        enabled: typeof ep.enabled === 'boolean' ? ep.enabled : true,
        ...(ep.source === 'manual' || ep.source === 'auto' ? { source: ep.source } : {}),
      });
    }
    if (normalized.length > 0) return normalized;
  }
  const legacyMode = profile.routeMode as unknown as string | undefined;
  const legacyPreferred =
    legacyMode && legacyMode !== 'auto' && legacyMode !== 'latency' && legacyMode !== 'manual' && profile.routes
      ? profile.routes[legacyMode as RouteKind]
      : undefined;
  return endpointsFromHostRoutes(profile.routes, profile.baseUrl, legacyPreferred);
}

/**
 * Merge newly discovered host endpoints into the user's list WITHOUT overwriting
 * custom labels, enabled states, or priority order. Rotated auto trycloudflare
 * quick tunnels replace the previous auto quick-tunnel entry in place.
 */
export function mergeDiscoveredEndpoints(
  existing: HostEndpoint[],
  discovered: HostEndpoint[],
): { endpoints: HostEndpoint[]; changed: boolean } {
  const next = existing.map(ep => ({ ...ep }));
  let changed = false;

  for (const incoming of discovered) {
    let url: string;
    try {
      url = normalizeBaseUrl(incoming.url);
    } catch {
      continue;
    }
    const existingIdx = next.findIndex(ep => ep.url === url);
    if (existingIdx >= 0) {
      const cur = next[existingIdx];
      // Upgrade old vendor-specific auto labels to clean category names without touching user-edited names.
      if (cur.source !== 'manual' && LEGACY_AUTO_LABELS[cur.label]) {
        next[existingIdx] = { ...cur, label: LEGACY_AUTO_LABELS[cur.label] };
        changed = true;
      }
      continue;
    }

    if (isQuickTunnelUrl(url)) {
      const staleAutoIdx = next.findIndex(ep => ep.source !== 'manual' && isQuickTunnelUrl(ep.url));
      if (staleAutoIdx >= 0) {
        const cur = next[staleAutoIdx];
        const nextLabel = LEGACY_AUTO_LABELS[cur.label] || (cur.source === 'manual' ? cur.label : '公网隧道');
        next[staleAutoIdx] = { ...cur, url, label: nextLabel };
        changed = true;
        continue;
      }
    }

    next.push({
      id: incoming.id || makeEndpointId(url),
      label: incoming.label?.trim() || suggestEndpointLabel(url),
      url,
      enabled: true,
      source: 'auto',
    });
    changed = true;
  }

  return { endpoints: next, changed };
}

export function moveEndpoint(
  endpoints: HostEndpoint[],
  index: number,
  direction: 'up' | 'down' | 'top',
): HostEndpoint[] {
  if (index < 0 || index >= endpoints.length) return endpoints;
  const next = [...endpoints];
  if (direction === 'top') {
    if (index === 0) return endpoints;
    const [item] = next.splice(index, 1);
    next.unshift(item);
    return next;
  }
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= next.length) return endpoints;
  const tmp = next[target];
  next[target] = next[index];
  next[index] = tmp;
  return next;
}

export function prefersRemote(profile: HostProfile): boolean {
  return normalizeRouteMode(profile.routeMode) === 'auto' &&
    getProfileEndpoints(profile).some(ep => ep.enabled && isRemote(ep.url));
}

export function routeChangeReason(profile: HostProfile, nextUrl: string, fallback: string): string {
  if (!prefersRemote(profile)) return fallback;
  if (isRemote(nextUrl)) return 'DSH Remote 已恢复，切回首选线路';
  if (isRemote(profile.baseUrl)) return 'DSH Remote 重连失败，暂用备用线路';
  return fallback;
}

/**
 * - 'auto': prefer an enabled, responsive Remote. Otherwise use latency.
 * - 'latency': rank all routes by warm RTT with 15ms hysteresis.
 * - 'manual': strictly walks user-defined priority order and picks the first enabled reachable endpoint.
 */
export function pickBestEndpoint(
  endpoints: HostEndpoint[],
  results: EndpointProbeResult[],
  mode: RouteMode = 'auto',
  currentUrl?: string,
  ledger?: ChannelHealthLedger,
): EndpointProbeResult | null {
  const enabled = endpoints.filter(ep => ep.enabled);
  const resultMap = new Map(results
    .filter(r => !r.skipped && enabled.some(ep => ep.id === r.endpointId && ep.url === r.url))
    .map(r => [r.endpointId, r]));

  if (mode === 'auto') {
    const remotes = enabled.filter(ep => isRemote(ep.url));
    const current = remotes.find(ep => ep.url === currentUrl);
    // A skipped, missing or stale sample is not evidence that the active route failed.
    if (current) {
      const sample = resultMap.get(current.id);
      if (!sample || sample.ok) return sample ?? null;
    }
    for (const ep of remotes) {
      const sample = resultMap.get(ep.id);
      if (sample?.ok) return sample;
    }
  }

  if (mode === 'manual') {
    for (const ep of enabled) {
      const r = resultMap.get(ep.id);
      if (r && r.ok) return r;
    }
    return null;
  }

  const reachable = enabled
    .map(ep => resultMap.get(ep.id))
    .filter((r): r is EndpointProbeResult => Boolean(r && r.ok));
  if (reachable.length === 0) return null;

  const healthy = ledger ? reachable.filter(r => !ledger.isSuspended(r.url)) : reachable;
  const pool = healthy.length > 0 ? healthy : reachable;

  pool.sort((a, b) => a.latencyMs - b.latencyMs);
  const fastest = pool[0];
  if (currentUrl) {
    let normalizedCurrent = currentUrl;
    try {
      normalizedCurrent = normalizeBaseUrl(currentUrl);
    } catch {
      // ignore
    }
    const currentResult = pool.find(r => r.url === normalizedCurrent);
    if (currentResult && currentResult.latencyMs - fastest.latencyMs <= 15) {
      return currentResult;
    }
  }
  return fastest;
}

export async function probeSingleEndpoint(
  routePrefix: string,
  endpoint: HostEndpoint,
  token: string,
  timeoutMs = 6000,
): Promise<EndpointProbeResult> {
  if (!endpoint.enabled) {
    return { endpointId: endpoint.id, url: endpoint.url, ok: false, skipped: true, latencyMs: 0 };
  }
  const client = new DshBridgeClient({
    baseUrl: endpoint.url,
    routePrefix,
    deviceToken: token,
  });
  const res = await client.ping(timeoutMs);
  return {
    endpointId: endpoint.id,
    url: endpoint.url,
    ok: res.ok,
    latencyMs: res.latencyMs,
    ...(res.error ? { error: res.error } : {}),
  };
}

export async function probeAllEndpoints(
  profile: HostProfile,
  token: string,
  timeoutMs = 6000,
  opts?: { ledger?: ChannelHealthLedger; respectSuspend?: boolean },
): Promise<EndpointProbeResult[]> {
  const endpoints = getProfileEndpoints(profile);
  const candidates = opts?.ledger
    ? opts.ledger.filterActiveCandidates(endpoints, opts.respectSuspend ?? true)
    : endpoints.filter(ep => ep.enabled);
  const candidateIds = new Set(candidates.map(ep => ep.id));
  const preferRemote = prefersRemote(profile);

  return Promise.all(
    endpoints.map(async ep => {
      const preferred = preferRemote && isRemote(ep.url);
      if (!ep.enabled || (!candidateIds.has(ep.id) && !(preferred && ep.url === profile.baseUrl))) {
        return { endpointId: ep.id, url: ep.url, ok: false, skipped: true, latencyMs: 0 };
      }
      // Reopening a closed Remote needs directory lookup and a handshake. A budget
      // derived from a warm request can expire before that handshake completes.
      const perTimeout = !preferred && opts?.ledger ? Math.min(timeoutMs, opts.ledger.getBudgets(ep.url).probeMs) : timeoutMs;
      let result = await probeSingleEndpoint(profile.routePrefix, ep, token, perTimeout);
      if (!result.ok && preferred && ep.url === profile.baseUrl) {
        // Confirm a failure with read-only instance requests. Never replay a write.
        result = await probeSingleEndpoint(profile.routePrefix, ep, token, perTimeout);
      }
      if (opts?.ledger) {
        if (result.ok) {
          opts.ledger.noteSuccess(ep.url, result.latencyMs, ep.url === profile.baseUrl);
        } else {
          opts.ledger.noteFailure(ep.url, {
            kind: inferRouteKind(ep.url),
            error: result.error,
            isActive: false,
          });
        }
      }
      return result;
    }),
  );
}

export function inferRouteKind(url: string): RouteKind {
  if (isRemote(url)) return 'relay';
  try {
    const host = new URL(normalizeBaseUrl(url)).hostname;
    if (/^10\./.test(host)) return 'easytier';
    if (/^(192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(host)) return 'lan';
    if (/\.trycloudflare\.com$/i.test(host)) return 'tunnel';
    return 'relay';
  } catch {
    return 'lan';
  }
}

export function getProfileRoutes(profile: HostProfile): HostRoutes {
  const routes: HostRoutes = { ...(profile.routes || {}) };
  if (profile.baseUrl) {
    const kind = inferRouteKind(profile.baseUrl);
    if (!routes[kind]) routes[kind] = profile.baseUrl;
  }
  return routes;
}

const ROUTE_PRIORITY: Record<RouteKind, number> = { lan: 0, easytier: 1, relay: 2, tunnel: 3 };

/** Legacy helper kept for compatibility; prefer `pickBestEndpoint`. */
export function pickBestRoute(
  results: RouteProbeResult[],
  mode: RouteMode | RouteKind = 'auto',
): RouteProbeResult | null {
  if (mode !== 'auto' && mode !== 'manual') {
    const pinned = results.find(r => r.kind === mode && r.ok);
    if (pinned) return pinned;
  }
  const okList = results.filter(r => r.ok);
  if (okList.length === 0) return null;
  if (mode === 'manual') return okList[0];
  return [...okList].sort((a, b) => {
    const scoreA = a.latencyMs + ROUTE_PRIORITY[a.kind] * 35;
    const scoreB = b.latencyMs + ROUTE_PRIORITY[b.kind] * 35;
    return scoreA - scoreB;
  })[0];
}

export async function probeAllRoutes(
  profile: HostProfile,
  token: string,
  timeoutMs = 3000,
): Promise<RouteProbeResult[]> {
  const routes = getProfileRoutes(profile);
  const entries = (['lan', 'easytier', 'relay', 'tunnel'] as RouteKind[])
    .map(kind => ({ kind, url: routes[kind] }))
    .filter((e): e is { kind: RouteKind; url: string } => Boolean(e.url && e.url.trim()));

  return Promise.all(
    entries.map(async ({ kind, url }) => {
      const client = new DshBridgeClient({
        baseUrl: url,
        routePrefix: profile.routePrefix,
        deviceToken: token,
      });
      const res = await client.ping(timeoutMs);
      return {
        kind,
        url,
        ok: res.ok,
        latencyMs: res.latencyMs,
        ...(res.error ? { error: res.error } : {}),
      };
    }),
  );
}

export interface NetworkResultEvent {
  baseUrl: string;
  ok: boolean;
  latencyMs: number;
  isWrite: boolean;
  error?: string;
}

export class DshBridgeClient {
  private readonly baseUrl: string;
  private readonly routePrefix: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetch: boolean;
  private readonly onNetworkResult?: (event: NetworkResultEvent) => void;
  private readonly getBudgets?: (url: string) => { requestMs: number; writeGraceMs: number; sseConnectMs: number; sseSilentMs: number };

  constructor(options: {
    baseUrl: string;
    routePrefix?: string;
    deviceToken?: string;
    fetchImpl?: typeof fetch;
    onNetworkResult?: (event: NetworkResultEvent) => void;
    getBudgets?: (url: string) => { requestMs: number; writeGraceMs: number; sseConnectMs: number; sseSilentMs: number };
  }) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.routePrefix = options.routePrefix || DEFAULT_ROUTE_PREFIX;
    this.token = options.deviceToken || '';
    this.hasCustomFetch = Boolean(options.fetchImpl);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onNetworkResult = options.onNetworkResult;
    this.getBudgets = options.getBudgets;
  }

  isRemoteTransport(): boolean {
    return isRemote(this.baseUrl);
  }

  validateSendMessagePayload(
    params: {
      sessionId: string;
      text: string;
      images?: Array<{
        mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
        data: string;
        name?: string;
      }>;
      mode?: 'queue' | 'steer';
      requestId?: string;
      clientTimeZone?: string;
      modelSelection?: ModelSelection | null;
    },
    originalImage = false,
  ) {
    const body = buildSendMessageBody(params);
    const bodyJson = JSON.stringify(body);
    return validateSerializedRequestSize({
      bodyJson,
      isRemote: isRemote(this.baseUrl),
      path: `${this.routePrefix}/session/send`,
      method: 'POST',
      authorization: this.token ? `Bearer ${this.token}` : undefined,
      hasImages: Boolean(params.images && params.images.length > 0),
      originalImage,
    });
  }

  static fromProfile(
    profile: HostProfile,
    deviceToken: string,
    fetchImpl?: typeof fetch,
    hooks?: {
      onNetworkResult?: (event: NetworkResultEvent) => void;
      getBudgets?: (url: string) => { requestMs: number; writeGraceMs: number; sseConnectMs: number; sseSilentMs: number };
    },
  ): DshBridgeClient {
    return new DshBridgeClient({
      baseUrl: profile.baseUrl,
      routePrefix: profile.routePrefix,
      deviceToken,
      fetchImpl,
      onNetworkResult: hooks?.onNetworkResult,
      getBudgets: hooks?.getBudgets,
    });
  }

  private async request<T>(
    suffix: string,
    {
      method = 'GET',
      query,
      body,
      authenticated = true,
      probe = false,
      signal,
      timeoutMs,
    }: {
      method?: 'GET' | 'POST';
      query?: Record<string, string | number | undefined>;
      body?: Record<string, unknown>;
      authenticated?: boolean;
      probe?: boolean;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ): Promise<T> {
    const params = new URLSearchParams();
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) params.set(key, String(value));
      }
    }
    const qs = params.toString();
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, suffix)}${qs ? `?${qs}` : ''}`;
    const headers: Record<string, string> = {};
    if (authenticated && this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const isWrite = method === 'POST' && suffix !== 'pair';
    const bodyJson = body === undefined ? undefined : JSON.stringify(body);
    if (bodyJson !== undefined) {
      const sizeCheck = validateSerializedRequestSize({
        bodyJson,
        isRemote: isRemote(this.baseUrl),
        path: `${this.routePrefix}/${suffix}${qs ? `?${qs}` : ''}`,
        method,
        authorization: headers.authorization,
        hasImages: suffix === 'session/send' && Array.isArray(body?.content) &&
          (body.content as Array<{ type?: string }>).some(block => block?.type === 'image'),
      });
      if (!sizeCheck.ok) {
        throw new BridgeApiError(413, 'payload-too-large', sizeCheck.message);
      }
    }
    const budgets = this.getBudgets?.(this.baseUrl);
    const effectiveTimeoutMs = timeoutMs ?? (isWrite ? (budgets?.writeGraceMs ?? 30_000) : (budgets?.requestMs ?? 15_000));
    const maxAttempts = !isWrite && suffix !== 'instance' && suffix !== 'pair' ? 2 : 1;

    let response!: Pick<Response, 'status' | 'ok' | 'text'>;
    let text = '';
    let latencyMs = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const ctrl = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => ctrl.abort();
      if (signal) {
        if (signal.aborted) ctrl.abort();
        else signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const timer = effectiveTimeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            ctrl.abort();
          }, effectiveTimeoutMs)
        : null;

      const startedAt = Date.now();
      try {
        const options = {
          method,
          headers,
          ...(bodyJson === undefined ? {} : { body: bodyJson }),
          signal: ctrl.signal,
        };
        response = isRemote(this.baseUrl)
          ? await remoteFetch(this.baseUrl, url, options, undefined, probe)
          : await this.fetchImpl(url, options);
        text = await response.text();
        if (ctrl.signal.aborted) throw new Error('请求已取消');
        latencyMs = Date.now() - startedAt;
        if (response.status >= 502 && response.status <= 504 && attempt + 1 < maxAttempts && !signal?.aborted) {
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        break;
      } catch (err) {
        latencyMs = Date.now() - startedAt;
        const canRetry = attempt + 1 < maxAttempts && !signal?.aborted;
        if (canRetry) {
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        if (timedOut) {
          this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: false, latencyMs, isWrite, error: '连接超时' });
          throw new BridgeApiError(0, 'timeout', '请求超时，请检查网络连接');
        }
        if (!signal?.aborted) {
          const message = err instanceof Error ? err.message : '网络请求失败';
          this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: false, latencyMs, isWrite, error: message });
        }
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onExternalAbort);
      }
    }

    if (response.status >= 500) {
      this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: false, latencyMs, isWrite, error: `HTTP ${response.status}` });
    }

    let json: Record<string, unknown> = {};
    if (text || response.ok) {
      try {
        json = JSON.parse(text) as Record<string, unknown>;
        if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('invalid response');
      } catch {
        if (response.ok) this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: false, latencyMs, isWrite, error: 'invalid-response' });
        throw new BridgeApiError(response.status, 'invalid-response', `服务器返回非 JSON 响应 (${response.status})`);
      }
    }
    if (!response.ok || json.ok === false) {
      const error = (json.error ?? {}) as { code?: string; message?: string };
      throw new BridgeApiError(
        response.status,
        error.code || `http-${response.status}`,
        error.message || `请求失败 (${response.status})`,
      );
    }
    this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: true, latencyMs, isWrite });
    return json as T;
  }

  pair(params: {
    pairingCode: string;
    pairingNonce: string;
    deviceName: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  }) {
    return this.request<{
      ok: true;
      instanceId: string;
      deviceId: string;
      deviceToken: string;
      certificatePin: string | null;
    }>('pair', {
      method: 'POST',
      authenticated: false,
      body: {
        pairingCode: params.pairingCode.trim(),
        pairingNonce: params.pairingNonce,
        deviceName: params.deviceName.trim() || 'android-client',
      },
      signal: params.signal,
      timeoutMs: params.timeoutMs,
    });
  }

  instance(signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      protocolVersion: string;
      pairedDevices: Array<{ deviceId: string; name: string; createdAt: number }>;
      routes?: HostRoutes;
    }>('instance', { signal });
  }

  async ping(timeoutMs = 6000): Promise<{ ok: boolean; latencyMs: number; coldMs?: number; error?: string }> {
    const start = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const sample = () => this.request('instance', { signal: ctrl.signal, probe: true });
    let firstMs: number | undefined;
    try {
      await sample();
      firstMs = Date.now() - start;
      // On high-RTT WAN/relay links, the first call includes cold TCP + TLS 1.3 handshake (~2 RTT extra).
      // Run one immediate follow-up on the pooled keep-alive socket to report true steady-state RTT.
      if (!ctrl.signal.aborted) {
        const warmStart = Date.now();
        await sample();
        const warmMs = Date.now() - warmStart;
        return { ok: true, latencyMs: warmMs, coldMs: firstMs };
      }
      return { ok: false, latencyMs: firstMs, coldMs: firstMs, error: '连接超时' };
    } catch (err) {
      const isAbort = ctrl.signal.aborted || (err instanceof Error && err.name === 'AbortError');
      const error = isAbort
        ? '连接超时'
        : err instanceof BridgeApiError && err.status === 401
          ? '需重新配对'
          : firstMs !== undefined && !isRemote(this.baseUrl)
            ? '稳态测速失败'
            : err instanceof Error ? err.message : '无法连接宿主';
      return {
        ok: false,
        latencyMs: Date.now() - start,
        ...(firstMs === undefined ? {} : { coldMs: firstMs }),
        error,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  rotatePairingCode(signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      pairingCode: string;
      expiresAt: number;
      certificatePin?: string | null;
      hostUrl?: string;
      pairUri?: string;
    }>('pairing-code/rotate', { method: 'POST', body: {}, signal });
  }

  revokeDevice(deviceId: string, signal?: AbortSignal) {
    return this.request<{ ok: true }>('devices/revoke', { method: 'POST', body: { deviceId }, signal });
  }

  sessions(signal?: AbortSignal, rev?: string) {
    return this.request<{ ok: true; instanceId: string; items?: SessionSummary[]; unchanged?: boolean; revision?: string }>(
      'sessions',
      { query: rev ? { rev } : undefined, signal },
    );
  }

  workspaces(signal?: AbortSignal, rev?: string) {
    return this.request<WorkspacesResponse & { unchanged?: boolean; revision?: string }>('workspaces', {
      query: rev ? { rev } : undefined,
      signal,
    });
  }

  createWorkspace(params: { path: string; title?: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; workspace: WorkspaceView; created: boolean }>(
      'workspace/create',
      { method: 'POST', body: params, signal },
    );
  }

  renameWorkspace(params: { workspaceId: string; title: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; workspace: WorkspaceView }>(
      'workspace/rename',
      { method: 'POST', body: params, signal },
    );
  }

  deleteWorkspace(workspaceId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; deleted: true }>(
      'workspace/delete',
      { method: 'POST', body: { workspaceId }, signal },
    );
  }

  archiveSession(sessionId: string, stopActivity = false, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; archivedSessionIds: string[] }>(
      'workspace/archive-session',
      { method: 'POST', body: { sessionId, ...(stopActivity ? { stopActivity: true } : {}) }, signal },
    );
  }

  unarchiveSession(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; archivedSessionIds: string[] }>(
      'workspace/unarchive-session',
      { method: 'POST', body: { sessionId }, signal },
    );
  }

  pinSession(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; pinnedSessionIds: string[] }>(
      'workspace/pin-session',
      { method: 'POST', body: { sessionId }, signal },
    );
  }

  unpinSession(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; pinnedSessionIds: string[] }>(
      'workspace/unpin-session',
      { method: 'POST', body: { sessionId }, signal },
    );
  }

  directories(params: { path?: string; hidden?: boolean } = {}, signal?: AbortSignal) {
    return this.request<DirectoryListing>('directories', {
      query: {
        ...(params.path ? { path: params.path } : {}),
        ...(params.hidden ? { hidden: '1' } : {}),
      },
      signal,
    });
  }

  createDirectory(params: { path: string; name: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; path: string }>('directory/create', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  agentPresets(signal?: AbortSignal) {
    return this.request<AgentPresetsResponse>('agent-presets', { signal });
  }

  models(signal?: AbortSignal) {
    return this.request<ModelsResponse>('models', { signal });
  }

  filesList(params: { cwd: string; subpath?: string; hidden?: boolean }, signal?: AbortSignal) {
    return this.request<WorkspaceFilesListResponse>('files/list', {
      query: {
        cwd: params.cwd,
        ...(params.subpath ? { subpath: params.subpath } : {}),
        ...(params.hidden ? { hidden: '1' } : {}),
      },
      signal,
    });
  }

  fileRead(params: { cwd: string; path: string }, signal?: AbortSignal) {
    return this.request<WorkspaceFileReadResponse>('files/read', {
      query: { cwd: params.cwd, path: params.path },
      signal,
    });
  }

  gitOverview(cwd: string, signal?: AbortSignal) {
    return this.request<GitOverviewResponse>('git/overview', { query: { cwd }, signal });
  }

  gitDiff(params: { cwd: string; path?: string; staged?: boolean }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; diff: string; truncated: boolean }>('git/diff', {
      query: {
        cwd: params.cwd,
        ...(params.path ? { path: params.path } : {}),
        ...(params.staged ? { staged: '1' } : {}),
      },
      signal,
    });
  }

  gitLog(params: { cwd: string; limit?: number }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; commits: GitCommitInfo[] }>('git/log', {
      query: { cwd: params.cwd, limit: params.limit ?? 30 },
      signal,
    });
  }

  gitBranches(cwd: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; current: string; branches: GitBranchInfo[] }>('git/branches', {
      query: { cwd },
      signal,
    });
  }

  gitStage(params: { cwd: string; paths?: string[]; all?: boolean }, signal?: AbortSignal) {
    return this.request<{ ok: true }>('git/stage', { method: 'POST', body: params, signal });
  }

  gitUnstage(params: { cwd: string; paths?: string[]; all?: boolean }, signal?: AbortSignal) {
    return this.request<{ ok: true }>('git/unstage', { method: 'POST', body: params, signal });
  }

  gitCommit(params: { cwd: string; message: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; output: string }>('git/commit', { method: 'POST', body: params, signal });
  }

  gitCheckout(params: { cwd: string; branch: string; create?: boolean }, signal?: AbortSignal) {
    return this.request<{ ok: true; branch: string }>('git/checkout', { method: 'POST', body: params, signal });
  }

  createSession(
    params: { sessionId?: string; cwd?: string; workspaceId?: string; agentPreset?: string } = {},
    signal?: AbortSignal,
  ) {
    // DSH session.create accepts workspaceId OR cwd, never both.
    const body: Record<string, unknown> = {
      ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      ...(params.workspaceId
        ? { workspaceId: params.workspaceId }
        : params.cwd
          ? { cwd: params.cwd }
          : {}),
      ...(params.agentPreset ? { agentPreset: params.agentPreset } : {}),
    };
    return this.request<{ ok: true; instanceId: string; sessionId: string; cwd?: string; agentPreset?: string }>(
      'session/new',
      {
        method: 'POST',
        body,
        signal,
      },
    );
  }

  renameSession(params: { sessionId: string; title: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; title: string }>('session/rename', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  forkSession(params: { sessionId: string; atSeq?: number }, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string }>('session/fork', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  selectModel(params: { sessionId: string } & ModelSelection, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; selected: ModelSelection }>(
      'session/select-model',
      {
        method: 'POST',
        body: {
          sessionId: params.sessionId,
          provider: params.provider,
          model: params.model,
          ...(params.reasoningEffort ? { reasoningEffort: params.reasoningEffort } : {}),
        },
        signal,
      },
    );
  }

  commands(sessionId: string, signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      sessionId: string;
      items: CommandEntry[];
      skills?: SkillEntry[];
    }>('commands', {
      query: { sessionId },
      signal,
    });
  }

  uploadFile(params: { cwd: string; name: string; dataBase64: string }, signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      path: string;
      relativePath: string;
      size: number;
    }>('files/upload', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  sendMessage(params: {
    sessionId: string;
    text: string;
    images?: Array<{
      mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
      data: string;
      name?: string;
    }>;
    mode?: 'queue' | 'steer';
    requestId?: string;
    clientTimeZone?: string;
    modelSelection?: ModelSelection | null;
    signal?: AbortSignal;
  }) {
    return this.request<{
      ok: true;
      instanceId: string;
      kind: 'command' | 'prompt';
      commandId?: string;
      requestId?: string;
      result?: unknown;
    }>('session/send', {
      method: 'POST',
      body: buildSendMessageBody(params),
      signal: params.signal,
    });
  }

  messages(
    params: { sessionId: string; throughSeq?: number; beforeSeq?: number; maxMessages?: number },
    signal?: AbortSignal,
  ): Promise<MessagesPage> {
    return this.request<MessagesPage>('session/messages', {
      query: {
        sessionId: params.sessionId,
        throughSeq: params.throughSeq,
        beforeSeq: params.beforeSeq,
        maxMessages: params.maxMessages ?? 50,
      },
      signal,
    });
  }

  stopSession(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; accepted?: boolean }>('session/stop', {
      method: 'POST',
      body: { sessionId },
      signal,
    });
  }

  interactions(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; items: PendingInteraction[] }>(
      'interactions',
      { query: { sessionId }, signal },
    );
  }

  respondApproval(params: {
    sessionId: string;
    interactionId: string;
    outcome: 'allowed-once' | 'rejected' | 'cancelled';
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; outcome: string }>('interactions/respond', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        interactionId: params.interactionId,
        outcome: params.outcome,
      },
      signal: params.signal,
    });
  }

  respondQuestion(params: {
    sessionId: string;
    interactionId: string;
    answers: QuestionAnswerEntry[];
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; accepted: true }>('interactions/respond', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        interactionId: params.interactionId,
        answer: { answers: params.answers },
      },
      signal: params.signal,
    });
  }

  answerContinuedQuestion(params: {
    sessionId: string;
    callId: string;
    answers: QuestionAnswerEntry[];
    signal?: AbortSignal;
  }) {
    return this.request<{ ok: true; sessionId: string; callId: string }>('question/answer', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        callId: params.callId,
        answer: { answers: params.answers },
      },
      signal: params.signal,
    });
  }

  getContextLimit(
    sessionId: string,
    selection?: { provider?: string; model?: string } | null,
    signal?: AbortSignal,
  ) {
    const qs = new URLSearchParams({ sessionId });
    if (selection?.provider && selection?.model) {
      qs.set('provider', selection.provider);
      qs.set('model', selection.model);
    }
    return this.request<import('./types.ts').ContextLimitState>(`context-limit?${qs.toString()}`, {
      method: 'GET',
      signal,
    });
  }

  setContextLimit(params: {
    sessionId: string;
    provider?: string;
    model?: string;
    limit: number | null;
    signal?: AbortSignal;
  }) {
    return this.request<import('./types.ts').ContextLimitState>('context-limit', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        ...(params.provider ? { provider: params.provider } : {}),
        ...(params.model ? { model: params.model } : {}),
        limit: params.limit,
      },
      signal: params.signal,
    });
  }

  private async openSse(
    url: string,
    signal: AbortSignal,
    onMessage: (event: string, data: string) => void,
    errorCode: string,
    errorLabel: string,
  ): Promise<void> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'text/event-stream',
      'accept-encoding': 'identity',
      'cache-control': 'no-cache',
    };
    const startedAt = Date.now();
    let gotFirstFrame = false;
    const handleMessage = (event: string, data: string) => {
      if (!gotFirstFrame) {
        gotFirstFrame = true;
        this.onNetworkResult?.({ baseUrl: this.baseUrl, ok: true, latencyMs: Date.now() - startedAt, isWrite: false });
      }
      onMessage(event, data);
    };
    try {
      if (isRemote(this.baseUrl)) {
        const parser = new SseParser();
        const response = await remoteFetch(this.baseUrl, url, { headers, signal }, chunk => {
          for (const msg of parser.push(chunk)) handleMessage(msg.event, msg.data);
        });
        if (!response.ok) throw new BridgeApiError(response.status, errorCode, errorLabel);
        for (const msg of parser.flush()) handleMessage(msg.event, msg.data);
        return;
      }
      // On React Native Hermes, fetch().body is not a streaming ReadableStream;
      // prefer XHR incremental delivery unless caller injected a mock fetchImpl.
      if (!this.hasCustomFetch && typeof XMLHttpRequest === 'function') {
        const budgets = this.getBudgets?.(this.baseUrl);
        while (!signal.aborted) {
          const reason = await consumeSseWithXhr(
            url,
            headers,
            msg => handleMessage(msg.event, msg.data),
            signal,
            status => new BridgeApiError(status, errorCode, `${errorLabel} (${status})`),
            budgets?.sseSilentMs ?? 35_000,
            budgets?.sseConnectMs ?? 8_000,
          );
          if (reason !== 'rotated') break;
        }
        return;
      }
      const response = await this.fetchImpl(url, { method: 'GET', headers, signal });
      if (!response.ok) {
        throw new BridgeApiError(response.status, errorCode, `${errorLabel} (${response.status})`);
      }
      if (!response.body || typeof response.body.getReader !== 'function') {
        throw new BridgeApiError(0, 'stream-unsupported', `${errorLabel}：当前环境不支持流式响应`);
      }
      await consumeSseStream(
        response.body,
        msg => handleMessage(msg.event, msg.data),
        signal,
      );
    } catch (err) {
      const isClientErr = err instanceof BridgeApiError && err.status >= 400 && err.status < 500;
      if (!signal.aborted && !isClientErr) {
        this.onNetworkResult?.({
          baseUrl: this.baseUrl,
          ok: false,
          latencyMs: Date.now() - startedAt,
          isWrite: false,
          error: err instanceof Error ? err.message : errorLabel,
        });
      }
      throw err;
    }
  }

  async followSession(
    params: { sessionId: string; maxMessages?: number; signal: AbortSignal },
    onFrame: (frame: SessionFollowFrame) => void,
  ): Promise<void> {
    const qs = new URLSearchParams({
      sessionId: params.sessionId,
      maxMessages: String(params.maxMessages ?? 50),
    });
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, 'session/follow')}?${qs}`;
    await this.openSse(
      url,
      params.signal,
      (event, data) => {
        let parsed: Record<string, unknown>;
        try { parsed = JSON.parse(data); } catch { return; }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        const type = typeof parsed.type === 'string' ? parsed.type : event;
        if (type === 'snapshot' || type === 'assistant-stream' || type === 'event' || type === 'session/heartbeat') {
          if (type === 'snapshot' && !Number.isSafeInteger(parsed.cursor)) return;
          if (type === 'event' && !Number.isSafeInteger((parsed.event as { seq?: number })?.seq)) return;
          onFrame({ ...parsed, type } as SessionFollowFrame);
        } else {
          onFrame({ type: 'unknown', wireType: type });
        }
      },
      'follow-failed',
      '实时流连接失败',
    );
  }

  terminals(sessionId: string, signal?: AbortSignal) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; items: TerminalInfo[] }>('terminals', {
      query: { sessionId },
      signal,
    });
  }

  terminalEnv(sessionId: string, signal?: AbortSignal) {
    return this.request<{
      ok: true;
      instanceId: string;
      sessionId: string;
      environment: TerminalEnvironment;
      shells: TerminalShell[];
    }>('terminal/env', { query: { sessionId }, signal });
  }

  createTerminal(
    params: { sessionId: string; terminalId?: string; cols?: number; rows?: number; shellPath?: string },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; instanceId: string; sessionId: string; terminal: TerminalInfo }>('terminal/new', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        ...(params.terminalId ? { terminalId: params.terminalId } : {}),
        ...(params.cols ? { cols: params.cols } : {}),
        ...(params.rows ? { rows: params.rows } : {}),
        ...(params.shellPath ? { shellPath: params.shellPath } : {}),
      },
      signal,
    });
  }

  renameTerminal(params: { sessionId: string; terminalId: string; title: string }, signal?: AbortSignal) {
    return this.request<{ ok: true; title: string }>('terminal/rename', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  closeTerminal(params: { sessionId: string; terminalId: string }, signal?: AbortSignal) {
    return this.request<{ ok: true }>('terminal/close', {
      method: 'POST',
      body: params,
      signal,
    });
  }

  terminalWrite(
    params: { sessionId: string; terminalId: string; attachmentId: string; data: string; typed?: boolean },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; attachmentId: string; sequence: number }>('terminal/input', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        terminalId: params.terminalId,
        attachmentId: params.attachmentId,
        type: 'write',
        data: params.data,
        ...(params.typed === undefined ? {} : { typed: params.typed }),
      },
      signal,
    });
  }

  terminalResize(
    params: { sessionId: string; terminalId: string; attachmentId: string; cols: number; rows: number },
    signal?: AbortSignal,
  ) {
    return this.request<{ ok: true; attachmentId: string; sequence: number }>('terminal/input', {
      method: 'POST',
      body: {
        sessionId: params.sessionId,
        terminalId: params.terminalId,
        attachmentId: params.attachmentId,
        type: 'resize',
        cols: params.cols,
        rows: params.rows,
      },
      signal,
    });
  }

  async followTerminal(
    params: { sessionId: string; terminalId: string; signal: AbortSignal },
    onFrame: (frame: TerminalFrame) => void,
  ): Promise<void> {
    const qs = new URLSearchParams({ sessionId: params.sessionId, terminalId: params.terminalId });
    const url = `${buildEndpoint(this.baseUrl, this.routePrefix, 'terminal/follow')}?${qs}`;
    await this.openSse(
      url,
      params.signal,
      (event, data) => {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          onFrame({ ...parsed, type: event } as TerminalFrame);
        } catch {
          // Ignore malformed frame.
        }
      },
      'terminal-follow-failed',
      '终端流连接失败',
    );
  }
}
