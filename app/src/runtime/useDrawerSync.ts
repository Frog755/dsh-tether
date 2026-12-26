import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { DshBridgeClient } from '../core/client.ts';
import type { ChannelHealthLedger } from '../core/channelHealth.ts';
import type { HostProfile, NotificationSettings, SessionSummary } from '../core/types.ts';
import type { DrawerCacheData } from '../components/DrawerModal.tsx';
import { loadDeviceToken, loadDrawerCache, saveDrawerCache } from '../services/secureStore.ts';
import { PersistenceQueue } from './persistenceQueue.ts';
import {
  computeDrawerSemanticSignature,
  computeHostPollIntervalMs,
} from './syncHelpers.ts';
import {
  EMPTY_DRAWER_CACHE,
  type ActiveHostState,
  type ChannelRankReason,
  type HostRevisionState,
} from './types.ts';

const MAX_CONCURRENT_REFRESHES = 3;
const WORKSPACES_MIN_REFRESH_MS = 60_000;
const PING_MIN_REFRESH_MS = 60_000;
const DRAWER_PERSIST_DEBOUNCE_MS = 15_000;

interface UseDrawerSyncOptions {
  bootReady: boolean;
  profiles: HostProfile[];
  activeHost: ActiveHostState;
  activeChatSessionId: string | null;
  notificationSettings: NotificationSettings;
  persistenceQueue: PersistenceQueue;
  getHealthLedger: (instanceId: string) => ChannelHealthLedger;
  onTriggerFailover: (instanceId: string, reason: ChannelRankReason, detail: string) => void;
  onLiveHostSessions?: (instanceId: string, cache: DrawerCacheData) => void;
}

function createInitialRevision(): HostRevisionState {
  return {
    lastWorkspacesFetchAt: 0,
    lastPingAt: 0,
    lastSuccessAt: 0,
    refreshSeq: 0,
    consecutiveFailures: 0,
    semanticSignature: '',
    hasLiveSync: false,
  };
}

/**
 * Per-host isolated drawer cache, hydration, semantic diffing, debounced persistence,
 * and self-scheduled adaptive polling (P1-02, P1-03, P1-04, P2-13, P2-15).
 */
export function useDrawerSync({
  bootReady,
  profiles,
  activeHost,
  activeChatSessionId,
  notificationSettings,
  persistenceQueue,
  getHealthLedger,
  onTriggerFailover,
  onLiveHostSessions,
}: UseDrawerSyncOptions) {
  const [drawerCaches, setDrawerCaches] = useState<Record<string, DrawerCacheData>>({});
  const drawerCachesRef = useRef<Record<string, DrawerCacheData>>({});
  drawerCachesRef.current = drawerCaches;

  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const activeHostRef = useRef(activeHost);
  activeHostRef.current = activeHost;
  const activeChatSessionIdRef = useRef(activeChatSessionId);
  activeChatSessionIdRef.current = activeChatSessionId;
  const notificationSettingsRef = useRef(notificationSettings);
  notificationSettingsRef.current = notificationSettings;
  const onFailoverRef = useRef(onTriggerFailover);
  onFailoverRef.current = onTriggerFailover;
  const onLiveHostSessionsRef = useRef(onLiveHostSessions);
  onLiveHostSessionsRef.current = onLiveHostSessions;

  // Per-host isolated revision & poll scheduling metadata (P1-02).
  const revisionsRef = useRef<Map<string, HostRevisionState>>(new Map());
  // Single deduplicated hydration tracker per host (P2-13).
  const hydratedHostsRef = useRef<Set<string>>(new Set());
  // Per-host in-flight lock preventing overlapping refreshes (P1-03).
  const inFlightHostsRef = useRef<Set<string>>(new Set());
  const pendingRefresh = useRef(new Set<string>());
  // Next scheduled timestamp per host for adaptive self-scheduling scheduler.
  const nextPollAtRef = useRef<Map<string, number>>(new Map());
  // Global concurrency semaphore.
  const activeWorkersRef = useRef(0);
  const waitQueueRef = useRef<Array<() => void>>([]);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const getRevision = useCallback((instanceId: string): HostRevisionState => {
    let rev = revisionsRef.current.get(instanceId);
    if (!rev) {
      rev = createInitialRevision();
      revisionsRef.current.set(instanceId, rev);
    }
    return rev;
  }, []);

  const acquireSlot = useCallback((): Promise<void> => {
    if (activeWorkersRef.current < MAX_CONCURRENT_REFRESHES) {
      activeWorkersRef.current += 1;
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      waitQueueRef.current.push(() => {
        activeWorkersRef.current += 1;
        resolve();
      });
    });
  }, []);

  const releaseSlot = useCallback(() => {
    activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1);
    const next = waitQueueRef.current.shift();
    if (next) next();
  }, []);

  // Single deduplicated persisted cache hydration for all paired hosts (P2-13).
  useEffect(() => {
    if (!bootReady || profiles.length === 0) return;
    let cancelled = false;

    for (const profile of profiles) {
      const id = profile.instanceId;
      if (hydratedHostsRef.current.has(id)) continue;
      hydratedHostsRef.current.add(id);

      void loadDrawerCache(id).then(persisted => {
        if (cancelled || !mountedRef.current || !persisted) return;
        // Skip if profile was removed in the meantime.
        if (!profilesRef.current.some(p => p.instanceId === id)) return;
        const rev = getRevision(id);
        if (rev.hasLiveSync) return;

        const sig = computeDrawerSemanticSignature({
          sessions: persisted.sessions,
          workspaces: persisted.workspaces,
          archivedIds: persisted.archivedIds,
          pinnedIds: persisted.pinnedIds,
        });
        rev.semanticSignature = sig;

        setDrawerCaches(prev => {
          const existing = prev[id];
          if (existing?.loaded && existing.sessions.length > 0) return prev;
          return {
            ...prev,
            [id]: {
              sessions: persisted.sessions,
              workspaces: persisted.workspaces,
              archivedIds: persisted.archivedIds,
              pinnedIds: persisted.pinnedIds,
              pingMs: existing?.pingMs ?? null,
              online: existing?.online ?? null,
              loaded: true,
            },
          };
        });
      });
    }

    return () => {
      cancelled = true;
    };
  }, [bootReady, getRevision, profiles]);

  const scheduleNextPollForHost = useCallback(
    (instanceId: string, cache: DrawerCacheData | undefined) => {
      const rev = getRevision(instanceId);
      const curActive = activeHostRef.current;
      const isActiveHost = curActive.status === 'ready' && curActive.profile.instanceId === instanceId;
      const archived = new Set(cache?.archivedIds ?? []);
      const runningSessions = (cache?.sessions ?? []).filter(
        s => s.running && !archived.has(s.sessionId) && !s.blank && s.origin !== 'subagent' && !s.parentSessionId,
      );
      const activeChatId = activeChatSessionIdRef.current;
      const activeHasLiveSse = isActiveHost && Boolean(activeChatId);
      const hasOtherRunningSession = runningSessions.some(s => s.sessionId !== activeChatId);

      const interval = computeHostPollIntervalMs({
        isActiveHost,
        activeHasLiveSse,
        hasRunningSession: runningSessions.length > 0,
        hasOtherRunningSession,
        consecutiveFailures: rev.consecutiveFailures,
        isForeground: appStateRef.current === 'active',
        backgroundMonitor: notificationSettingsRef.current.backgroundMonitor,
      });

      if (interval === null) {
        nextPollAtRef.current.delete(instanceId);
      } else {
        nextPollAtRef.current.set(instanceId, Date.now() + interval);
      }
    },
    [getRevision],
  );

  const refreshHostDrawerCache = useCallback(
    async (instanceId: string, opts?: { force?: boolean }) => {
      if (!mountedRef.current) return;
      if (inFlightHostsRef.current.has(instanceId)) {
        if (opts?.force) pendingRefresh.current.add(instanceId);
        return;
      }

      const targetProfile = profilesRef.current.find(p => p.instanceId === instanceId);
      if (!targetProfile) return;

      inFlightHostsRef.current.add(instanceId);
      await acquireSlot();

      const rev = getRevision(instanceId);
      const mySeq = ++rev.refreshSeq;

      try {
        // Re-verify host still exists after waiting for semaphore.
        const latestProfile = profilesRef.current.find(p => p.instanceId === instanceId);
        if (!latestProfile || !mountedRef.current) return;

        const curActive = activeHostRef.current;
        const isCurrentActive =
          curActive.status === 'ready' && curActive.profile.instanceId === instanceId;
        const token = isCurrentActive
          ? curActive.token
          : ((await loadDeviceToken(instanceId).catch(() => null)) || '');
        if (!token || !mountedRef.current) return;

        const ledger = getHealthLedger(instanceId);
        const targetClient =
          isCurrentActive
            ? curActive.client
            : new DshBridgeClient({
                baseUrl: latestProfile.baseUrl,
                routePrefix: latestProfile.routePrefix,
                deviceToken: token,
                getBudgets: url => ledger.getBudgets(url),
              });

        const now = Date.now();
        const prevCache = drawerCachesRef.current[instanceId] ?? EMPTY_DRAWER_CACHE;
        const force = Boolean(opts?.force);

        const shouldFetchWorkspaces =
          force ||
          !rev.hasLiveSync ||
          now - rev.lastWorkspacesFetchAt >= WORKSPACES_MIN_REFRESH_MS;

        // Avoid redundant ping when business requests already prove reachability,
        // while keeping steady-state RTT fresh on first sync, forced refresh, or every 60s.
        const shouldPing =
          force ||
          prevCache.pingMs === null ||
          now - rev.lastPingAt >= PING_MIN_REFRESH_MS;

        const sessionsPromise = targetClient.sessions(undefined, rev.sessionsRev || undefined);
        const workspacesPromise = shouldFetchWorkspaces
          ? targetClient.workspaces(undefined, rev.workspacesRev || undefined)
          : null;
        const pingPromise = shouldPing ? targetClient.ping(5000) : null;

        const [sRes, wRes, pRes] = await Promise.allSettled([
          sessionsPromise,
          workspacesPromise ?? Promise.resolve(null),
          pingPromise ?? Promise.resolve(null),
        ]);

        // Discard stale response if a newer refresh superseded it or host was removed.
        if (
          !mountedRef.current ||
          rev.refreshSeq !== mySeq ||
          !profilesRef.current.some(p => p.instanceId === instanceId)
        ) {
          return;
        }

        const sessionsOk = sRes.status === 'fulfilled';
        const workspacesOk = wRes.status === 'fulfilled' && wRes.value !== null;
        const pingRes = pRes.status === 'fulfilled' ? pRes.value : null;

        if (sessionsOk && sRes.value.revision) {
          rev.sessionsRev = sRes.value.revision;
        }
        if (workspacesOk && wRes.value?.revision) {
          rev.workspacesRev = wRes.value.revision;
        }
        if (workspacesOk) {
          rev.lastWorkspacesFetchAt = Date.now();
        }
        if (pingRes) {
          rev.lastPingAt = Date.now();
        }

        // If sessions changed on a non-workspaces tick, pull workspaces once so groups stay in sync.
        let extraWorkspaces = workspacesOk ? wRes.value : null;
        if (
          !shouldFetchWorkspaces &&
          sessionsOk &&
          !sRes.value.unchanged &&
          Array.isArray(sRes.value.items)
        ) {
          try {
            const wFollowup = await targetClient.workspaces(undefined, rev.workspacesRev || undefined);
            if (rev.refreshSeq === mySeq && mountedRef.current) {
              if (wFollowup.revision) rev.workspacesRev = wFollowup.revision;
              rev.lastWorkspacesFetchAt = Date.now();
              extraWorkspaces = wFollowup;
            }
          } catch {
            // Keep previous workspaces if follow-up fails.
          }
        }

        if (!mountedRef.current || rev.refreshSeq !== mySeq) return;
        const anyBusinessSuccess = sessionsOk || Boolean(extraWorkspaces);
        const isOnline =
          pingRes !== null
            ? pingRes.ok
            : anyBusinessSuccess
              ? true
              : false;

        if (isOnline) {
          rev.consecutiveFailures = 0;
          rev.lastSuccessAt = Date.now();
        } else {
          rev.consecutiveFailures += 1;
          // Trigger unified channel manager failover when secondary host becomes unreachable.
          if (!isCurrentActive) {
            onFailoverRef.current(
              instanceId,
              'unavailable',
              '副设备当前通道不可达，已自动故障转移',
            );
          }
        }

        const latestPrev = drawerCachesRef.current[instanceId] ?? EMPTY_DRAWER_CACHE;
        const nextSessions =
          sessionsOk && !sRes.value.unchanged && Array.isArray(sRes.value.items)
            ? sRes.value.items
            : latestPrev.sessions;
        const nextWorkspaces =
          extraWorkspaces && !extraWorkspaces.unchanged && Array.isArray(extraWorkspaces.items)
            ? extraWorkspaces.items
            : latestPrev.workspaces;
        const nextArchivedIds =
          extraWorkspaces &&
          !extraWorkspaces.unchanged &&
          Array.isArray(extraWorkspaces.archivedSessionIds)
            ? extraWorkspaces.archivedSessionIds
            : latestPrev.archivedIds;
        const nextPinnedIds =
          extraWorkspaces &&
          !extraWorkspaces.unchanged &&
          Array.isArray(extraWorkspaces.pinnedSessionIds)
            ? extraWorkspaces.pinnedSessionIds
            : latestPrev.pinnedIds;

        const nextPingMs =
          pingRes && pingRes.ok && typeof pingRes.latencyMs === 'number'
            ? pingRes.latencyMs
            : latestPrev.pingMs;

        const nextSig = computeDrawerSemanticSignature({
          sessions: nextSessions,
          workspaces: nextWorkspaces,
          archivedIds: nextArchivedIds,
          pinnedIds: nextPinnedIds,
        });

        const semanticChanged = nextSig !== rev.semanticSignature;
        const metaChanged =
          nextPingMs !== latestPrev.pingMs ||
          isOnline !== latestPrev.online ||
          !latestPrev.loaded;

        if (anyBusinessSuccess) {
          rev.hasLiveSync = true;
        }

        let committedCache: DrawerCacheData = latestPrev;
        if (semanticChanged || metaChanged) {
          committedCache = {
            sessions: semanticChanged ? nextSessions : latestPrev.sessions,
            workspaces: semanticChanged ? nextWorkspaces : latestPrev.workspaces,
            archivedIds: semanticChanged ? nextArchivedIds : latestPrev.archivedIds,
            pinnedIds: semanticChanged ? nextPinnedIds : latestPrev.pinnedIds,
            pingMs: nextPingMs,
            online: isOnline,
            loaded: true,
          };
          setDrawerCaches(allPrev => ({ ...allPrev, [instanceId]: committedCache }));
        }

        // Persist ONLY when semantic content changed, coalesced >= 15s (P1-04).
        if (semanticChanged) {
          rev.semanticSignature = nextSig;
          const snapshotToSave = {
            sessions: committedCache.sessions,
            workspaces: committedCache.workspaces,
            archivedIds: committedCache.archivedIds,
            pinnedIds: committedCache.pinnedIds,
          };
          persistenceQueue.enqueue(
            `drawerCache:${instanceId}`,
            () => saveDrawerCache(instanceId, snapshotToSave),
            { debounceMs: DRAWER_PERSIST_DEBOUNCE_MS },
          );
        }

        // Notify live-session transition observer ONLY on genuine live server responses (P1-08).
        if (sessionsOk) {
          onLiveHostSessionsRef.current?.(instanceId, committedCache);
        }

        scheduleNextPollForHost(instanceId, committedCache);
      } finally {
        inFlightHostsRef.current.delete(instanceId);
        releaseSlot();
        if (pendingRefresh.current.delete(instanceId) && mountedRef.current) {
          void refreshHostDrawerCache(instanceId, { force: true });
        }
      }
    },
    [acquireSlot, getHealthLedger, getRevision, persistenceQueue, releaseSlot, scheduleNextPollForHost],
  );

  const refreshDrawerCache = useCallback(
    async (opts?: { force?: boolean }) => {
      await Promise.allSettled(
        profilesRef.current.map(p => refreshHostDrawerCache(p.instanceId, opts)),
      );
    },
    [refreshHostDrawerCache],
  );

  // Immediately refresh active host when it becomes ready or switches.
  const readyInstanceId = activeHost.status === 'ready' ? activeHost.profile.instanceId : '';
  const readyGeneration = activeHost.status === 'ready' ? activeHost.generation : -1;

  useEffect(() => {
    if (!bootReady || !readyInstanceId) return;
    void refreshHostDrawerCache(readyInstanceId, { force: true });
  }, [bootReady, readyInstanceId, readyGeneration, refreshHostDrawerCache]);

  // Self-scheduled adaptive polling loop across all paired hosts (P1-03).
  useEffect(() => {
    if (!bootReady || profiles.length === 0) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;

    const clearTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleTick = () => {
      clearTimer();
      if (stopped) return;

      const isForeground = appStateRef.current === 'active';
      const settings = notificationSettingsRef.current;
      const anyNotifEnabled = settings.turnEnd || settings.approval || settings.question;
      if (!isForeground && (!settings.backgroundMonitor || !anyNotifEnabled)) {
        return;
      }

      const now = Date.now();
      let earliestDue = Infinity;

      for (const p of profilesRef.current) {
        let due = nextPollAtRef.current.get(p.instanceId);
        if (due === undefined) {
          scheduleNextPollForHost(p.instanceId, drawerCachesRef.current[p.instanceId]);
          due = nextPollAtRef.current.get(p.instanceId);
        }
        if (due !== undefined && due < earliestDue) {
          earliestDue = due;
        }
      }

      if (!Number.isFinite(earliestDue)) return;
      const delay = Math.max(1_000, Math.min(earliestDue - now, 60_000));
      timer = setTimeout(() => {
        void tick();
      }, delay);
    };

    const tick = async () => {
      if (stopped) return;
      const now = Date.now();
      const dueHostIds: string[] = [];
      for (const p of profilesRef.current) {
        const due = nextPollAtRef.current.get(p.instanceId);
        if (due !== undefined && due <= now + 250) {
          dueHostIds.push(p.instanceId);
        }
      }
      if (dueHostIds.length > 0) {
        await Promise.allSettled(dueHostIds.map(id => refreshHostDrawerCache(id)));
      }
      scheduleTick();
    };

    const appSub = AppState.addEventListener('change', nextState => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      if (nextState === 'active' && prevState !== 'active') {
        // Immediate refresh on foreground resume (P1-03).
        void refreshDrawerCache().finally(() => scheduleTick());
      } else if (nextState === 'background' || nextState === 'inactive') {
        // Flush pending debounced cache & state writes when backgrounding (P1-06).
        void persistenceQueue.flushAll();
        scheduleTick();
      }
    });

    scheduleTick();

    return () => {
      stopped = true;
      clearTimer();
      appSub.remove();
    };
  }, [
    bootReady,
    notificationSettings.approval,
    notificationSettings.backgroundMonitor,
    notificationSettings.question,
    notificationSettings.turnEnd,
    persistenceQueue,
    profiles.length,
    refreshDrawerCache,
    refreshHostDrawerCache,
    scheduleNextPollForHost,
  ]);

  const upsertMaterializedSession = useCallback(
    (instanceId: string, created: SessionSummary) => {
      setDrawerCaches(allPrev => {
        const prev = allPrev[instanceId] ?? EMPTY_DRAWER_CACHE;
        const next: DrawerCacheData = {
          ...prev,
          sessions: [created, ...prev.sessions.filter(s => s.sessionId !== created.sessionId)],
          workspaces: created.workspaceId
            ? prev.workspaces.map(w =>
                w.workspaceId === created.workspaceId && !w.sessionIds.includes(created.sessionId)
                  ? { ...w, sessionIds: [created.sessionId, ...w.sessionIds] }
                  : w,
              )
            : prev.workspaces,
          loaded: true,
        };
        return { ...allPrev, [instanceId]: next };
      });
    },
    [],
  );

  const markSessionArchivedLocally = useCallback((instanceId: string, sessionId: string, archived = true) => {
    // Discard any workspace response started before this mutation.
    const revision = getRevision(instanceId);
    revision.refreshSeq++;
    revision.workspacesRev = '';
    revision.semanticSignature = '';
    setDrawerCaches(allPrev => {
      const prev = allPrev[instanceId];
      if (!prev || prev.archivedIds.includes(sessionId) === archived) return allPrev;
      return {
        ...allPrev,
        [instanceId]: {
          ...prev,
          archivedIds: archived ? [...prev.archivedIds, sessionId] : prev.archivedIds.filter(id => id !== sessionId),
        },
      };
    });
  }, [getRevision]);

  const disposeHostCache = useCallback(
    (instanceId: string) => {
      pendingRefresh.current.delete(instanceId);
      revisionsRef.current.delete(instanceId);
      hydratedHostsRef.current.delete(instanceId);
      inFlightHostsRef.current.delete(instanceId);
      nextPollAtRef.current.delete(instanceId);
      persistenceQueue.cancel(`drawerCache:${instanceId}`);
      setDrawerCaches(prev => {
        if (!(instanceId in prev)) return prev;
        const next = { ...prev };
        delete next[instanceId];
        return next;
      });
    },
    [persistenceQueue],
  );

  const activeDrawerCache = useMemo(() => {
    if (activeHost.status !== 'ready') return EMPTY_DRAWER_CACHE;
    return drawerCaches[activeHost.profile.instanceId] ?? EMPTY_DRAWER_CACHE;
  }, [activeHost, drawerCaches]);

  return {
    drawerCaches,
    drawerCachesRef,
    activeDrawerCache,
    refreshHostDrawerCache,
    refreshDrawerCache,
    upsertMaterializedSession,
    markSessionArchivedLocally,
    disposeHostCache,
  };
}
