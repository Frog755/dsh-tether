import { isRemote } from '../core/remote.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DshBridgeClient, getProfileEndpoints, inferRouteKind } from '../core/client.ts';
import { ChannelHealthLedger } from '../core/channelHealth.ts';
import { reorderProfiles } from '../core/storage.ts';
import type {
  HostProfile,
  ModelSelection,
  ProviderModels,
  SessionSummary,
} from '../core/types.ts';
import {
  deleteDeviceToken,
  loadDeviceToken,
  saveActiveInstanceId,
  saveDeviceToken,
  saveLastChat,
  saveProfiles,
} from '../services/secureStore.ts';
import { PersistenceQueue } from './persistenceQueue.ts';
import { createDraftSession } from './navigation.ts';
import type {
  ActiveHostState,
  ChannelRankReason,
  HostModelsCacheEntry,
  HostNetworkPatch,
  NavigationReason,
  RevokeHostResult,
  SwitchHostParams,
} from './types.ts';

interface UseHostRuntimeOptions {
  persistenceQueue: PersistenceQueue;
  onTriggerFailover: (instanceId: string, reason: ChannelRankReason, detail: string) => void;
  onCancelHostChannels: (instanceId: string) => void;
  onDisposeHost: (instanceId: string) => void;
  onRouteCommitted: (
    action:
      | { kind: 'pairing'; reason: NavigationReason }
      | { kind: 'sessions'; reason: NavigationReason }
      | {
          kind: 'chat';
          instanceId: string;
          session: SessionSummary;
          initialModel?: ModelSelection;
          reason: NavigationReason;
          forceNewDraftMount?: boolean;
        },
  ) => void;
}

const EMPTY_PROVIDERS: ProviderModels[] = [];

/**
 * Atomic multi-host runtime controller (P0-01, P1-02, P1-06, P2-15, Section 6).
 *
 * Guarantees:
 * - Every host switch increments a monotonic generation and aborts previous in-flight work.
 * - Active profile, token, client, and destination route commit atomically.
 * - Never silently falls back to `profiles[0]` outside initial bootstrap.
 * - Models cache and lastSession are strictly isolated per `instanceId`.
 * - Profile mutations never execute storage side-effects inside React state updaters.
 * - Revoking a host explicitly reports remote-revoked vs local-only removal.
 */
export function useHostRuntime({
  persistenceQueue,
  onTriggerFailover,
  onCancelHostChannels,
  onDisposeHost,
  onRouteCommitted,
}: UseHostRuntimeOptions) {
  const [profiles, setProfiles] = useState<HostProfile[]>([]);
  const profilesRef = useRef<HostProfile[]>([]);
  profilesRef.current = profiles;

  const [activeHost, setActiveHost] = useState<ActiveHostState>({ status: 'idle' });
  const activeHostRef = useRef<ActiveHostState>(activeHost);
  activeHostRef.current = activeHost;

  // Per-host isolated models cache & lastSession (P1-02).
  const [hostModelsMap, setHostModelsMap] = useState<Record<string, HostModelsCacheEntry>>({});
  const [lastSessionByHost, setLastSessionByHost] = useState<Record<string, SessionSummary>>({});
  const lastSessionByHostRef = useRef<Record<string, SessionSummary>>({});
  lastSessionByHostRef.current = lastSessionByHost;

  const healthLedgersRef = useRef<Map<string, ChannelHealthLedger>>(new Map());
  const generationRef = useRef(0);
  const modelsAbortRef = useRef<AbortController | null>(null);

  const onTriggerFailoverRef = useRef(onTriggerFailover);
  onTriggerFailoverRef.current = onTriggerFailover;
  const onCancelHostChannelsRef = useRef(onCancelHostChannels);
  onCancelHostChannelsRef.current = onCancelHostChannels;
  const onDisposeHostRef = useRef(onDisposeHost);
  onDisposeHostRef.current = onDisposeHost;
  const onRouteCommittedRef = useRef(onRouteCommitted);
  onRouteCommittedRef.current = onRouteCommitted;

  const getHealthLedger = useCallback((instanceId: string): ChannelHealthLedger => {
    let ledger = healthLedgersRef.current.get(instanceId);
    if (!ledger) {
      ledger = new ChannelHealthLedger();
      healthLedgersRef.current.set(instanceId, ledger);
    }
    return ledger;
  }, []);

  const createBoundClient = useCallback(
    (profile: HostProfile, token: string, generation: number): DshBridgeClient => {
      const instanceId = profile.instanceId;
      const ledger = getHealthLedger(instanceId);
      return new DshBridgeClient({
        baseUrl: profile.baseUrl,
        routePrefix: profile.routePrefix || undefined,
        deviceToken: token,
        getBudgets: url => ledger.getBudgets(url),
        onNetworkResult: ev => {
          // Ignore callbacks from clients belonging to superseded host generations.
          if (generationRef.current !== generation) return;
          const cur = activeHostRef.current;
          if (cur.status !== 'ready' || cur.profile.instanceId !== instanceId || cur.profile.baseUrl !== ev.baseUrl) return;

          if (ev.ok) {
            ledger.noteSuccess(ev.baseUrl, ev.latencyMs, true);
          } else {
            const outcome = ledger.noteFailure(ev.baseUrl, {
              kind: inferRouteKind(ev.baseUrl),
              error: ev.error,
              isActive: true,
            });
            if (outcome.shouldRerace) {
              onTriggerFailoverRef.current(
                instanceId,
                'unavailable',
                ev.error || '当前通道连续失败',
              );
            }
          }
        },
      });
    },
    [getHealthLedger],
  );

  const persistProfiles = useCallback(
    (next: HostProfile[]) => {
      persistenceQueue.enqueue('profiles', () => saveProfiles(next));
    },
    [persistenceQueue],
  );

  const recordLastSession = useCallback(
    (instanceId: string, session: SessionSummary) => {
      setLastSessionByHost(prev => {
        const cur = prev[instanceId];
        if (cur?.sessionId === session.sessionId && cur.title === session.title && cur.cwd === session.cwd) {
          return prev;
        }
        return { ...prev, [instanceId]: session };
      });
      if (!session.isDraft) {
        persistenceQueue.enqueue('lastChat', () =>
          saveLastChat({
            instanceId,
            sessionId: session.sessionId,
            title: session.title,
            cwd: session.cwd,
          }),
        );
      }
    },
    [persistenceQueue],
  );

  const switchHost = useCallback(
    async (params: SwitchHostParams): Promise<boolean> => {
      const { instanceId, destination, reason, tokenOverride, profileOverride } = params;
      const targetProfile =
        profileOverride ?? profilesRef.current.find(p => p.instanceId === instanceId) ?? null;

      const prevHost = activeHostRef.current;

      // Fast path: already ready on the exact same host with unchanged transport & token.
      // Preserve existing generation and client so session switches on the same host
      // do not re-trigger channel discovery, model refetch, or forced drawer reloads.
      if (
        targetProfile &&
        prevHost.status === 'ready' &&
        prevHost.generation === generationRef.current &&
        prevHost.profile.instanceId === instanceId &&
        !tokenOverride &&
        !profileOverride &&
        prevHost.profile.baseUrl === targetProfile.baseUrl &&
        prevHost.profile.routePrefix === targetProfile.routePrefix
      ) {
        if (destination.kind === 'chat') {
          recordLastSession(instanceId, destination.session);
          onRouteCommittedRef.current({
            kind: 'chat',
            instanceId,
            session: destination.session,
            initialModel: destination.initialModel,
            reason,
          });
        } else if (destination.kind === 'draft') {
          const draft = createDraftSession(destination.cwd, destination.workspaceId);
          onRouteCommittedRef.current({
            kind: 'chat',
            instanceId,
            session: draft,
            reason,
            forceNewDraftMount: true,
          });
        } else if (destination.kind === 'pairing') {
          onRouteCommittedRef.current({ kind: 'pairing', reason });
        } else {
          onRouteCommittedRef.current({ kind: 'sessions', reason });
        }
        return true;
      }

      // Cancel previous host's in-flight work.
      if (prevHost.status === 'ready' && prevHost.profile.instanceId !== instanceId) {
        onCancelHostChannelsRef.current(prevHost.profile.instanceId);
      }
      modelsAbortRef.current?.abort();
      modelsAbortRef.current = null;

      const gen = ++generationRef.current;

      if (!targetProfile) {
        setActiveHost({
          status: 'error',
          instanceId,
          message: '找不到目标设备配置，请重新选择或配对设备。',
          generation: gen,
        });
        return false;
      }

      // Mark switching atomically so UI never renders old host's client paired with new host's profile.
      setActiveHost({
        status: 'switching',
        instanceId,
        label: targetProfile.label,
        generation: gen,
      });

      let token = tokenOverride ?? '';
      if (!token) {
        try {
          token = (await loadDeviceToken(instanceId)) || '';
        } catch {
          if (generationRef.current !== gen) return false;
          setActiveHost({
            status: 'error',
            instanceId,
            label: targetProfile.label,
            message: '读取设备凭据失败，请重试或重新配对。',
            generation: gen,
          });
          return false;
        }
      }

      // Guard against stale async completion (P0-01).
      if (generationRef.current !== gen) return false;

      // Re-read latest profile in case rename/network update happened while awaiting token.
      const freshProfile =
        profileOverride ?? profilesRef.current.find(p => p.instanceId === instanceId) ?? targetProfile;

      if (!token) {
        setActiveHost({
          status: 'error',
          instanceId,
          label: freshProfile.label,
          message: '当前设备缺少有效访问凭据，请重新配对。',
          generation: gen,
        });
        onRouteCommittedRef.current({ kind: 'pairing', reason });
        return false;
      }

      const nextClient = createBoundClient(freshProfile, token, gen);

      // Atomic commit of host runtime + destination route.
      setActiveHost({
        status: 'ready',
        profile: freshProfile,
        token,
        client: nextClient,
        generation: gen,
      });

      persistenceQueue.enqueue('activeInstanceId', () => saveActiveInstanceId(instanceId));

      if (destination.kind === 'chat') {
        recordLastSession(instanceId, destination.session);
        onRouteCommittedRef.current({
          kind: 'chat',
          instanceId,
          session: destination.session,
          initialModel: destination.initialModel,
          reason,
        });
      } else if (destination.kind === 'draft') {
        const draft = createDraftSession(destination.cwd, destination.workspaceId);
        onRouteCommittedRef.current({
          kind: 'chat',
          instanceId,
          session: draft,
          reason,
          forceNewDraftMount: true,
        });
      } else if (destination.kind === 'pairing') {
        onRouteCommittedRef.current({ kind: 'pairing', reason });
      } else {
        onRouteCommittedRef.current({ kind: 'sessions', reason });
      }
      return true;
    },
    [createBoundClient, persistenceQueue, recordLastSession],
  );

  // Bootstrap initializer: sets loaded profiles and activates initial host atomically.
  const hydrateFromBootstrap = useCallback(
    (
      loadedProfiles: HostProfile[],
      initialTarget: { profile: HostProfile; token: string } | null,
      destination: SwitchHostParams['destination'],
    ) => {
      profilesRef.current = loadedProfiles;
      setProfiles(loadedProfiles);

      if (!initialTarget) {
        generationRef.current += 1;
        setActiveHost({ status: 'idle' });
        onRouteCommittedRef.current({ kind: 'pairing', reason: 'bootstrap' });
        return;
      }

      if (!initialTarget.token) {
        const gen = ++generationRef.current;
        setActiveHost({
          status: 'error',
          instanceId: initialTarget.profile.instanceId,
          label: initialTarget.profile.label,
          message: '当前设备缺少有效访问凭据，请重新配对。',
          generation: gen,
        });
        onRouteCommittedRef.current({ kind: 'pairing', reason: 'bootstrap' });
        return;
      }

      const gen = ++generationRef.current;
      const client = createBoundClient(initialTarget.profile, initialTarget.token, gen);
      setActiveHost({
        status: 'ready',
        profile: initialTarget.profile,
        token: initialTarget.token,
        client,
        generation: gen,
      });

      if (destination.kind === 'chat') {
        recordLastSession(initialTarget.profile.instanceId, destination.session);
        onRouteCommittedRef.current({
          kind: 'chat',
          instanceId: initialTarget.profile.instanceId,
          session: destination.session,
          initialModel: destination.initialModel,
          reason: 'bootstrap',
        });
      } else if (destination.kind === 'pairing') {
        onRouteCommittedRef.current({ kind: 'pairing', reason: 'bootstrap' });
      } else {
        onRouteCommittedRef.current({ kind: 'sessions', reason: 'bootstrap' });
      }
    },
    [createBoundClient, recordLastSession],
  );

  // Fetch models catalog isolated per active host (P1-02).
  const readyInstanceId = activeHost.status === 'ready' ? activeHost.profile.instanceId : '';
  const readyGeneration = activeHost.status === 'ready' ? activeHost.generation : -1;
  const readyBaseUrl = activeHost.status === 'ready' ? activeHost.profile.baseUrl : '';

  useEffect(() => {
    if (!readyInstanceId || activeHostRef.current.status !== 'ready') return;
    const cur = activeHostRef.current;
    const ctrl = new AbortController();
    modelsAbortRef.current = ctrl;
    const targetId = cur.profile.instanceId;
    const expectedGen = cur.generation;

    void cur.client
      .models(ctrl.signal)
      .then(res => {
        if (ctrl.signal.aborted || generationRef.current !== expectedGen) return;
        setHostModelsMap(prev => ({
          ...prev,
          [targetId]: {
            providers: res.providers || [],
            defaultSelection: res.defaultSelection || null,
            fetchedAt: Date.now(),
          },
        }));
      })
      .catch(() => {});

    return () => {
      ctrl.abort();
      if (modelsAbortRef.current === ctrl) {
        modelsAbortRef.current = null;
      }
    };
  }, [readyInstanceId, readyGeneration, readyBaseUrl]);

  const handleUpdateHostNetwork = useCallback(
    (instanceId: string, patch: HostNetworkPatch) => {
      const prev = profilesRef.current;
      let updatedProfile: HostProfile | null = null;
      const next = prev.map(p => {
        if (p.instanceId !== instanceId) return p;
        const switched = patch.baseUrl && patch.baseUrl !== p.baseUrl;
        updatedProfile = { ...p, ...patch,
          lastRouteReason: switched ? patch.lastRouteReason ?? '手动调整线路' : p.lastRouteReason };
        if (switched) updatedProfile.activeRoute = inferRouteKind(updatedProfile.baseUrl);
        return updatedProfile;
      });
      if (!updatedProfile) return;

      profilesRef.current = next;
      setProfiles(next);
      persistProfiles(next);

      // Atomically sync activeHost if the updated profile is currently active.
      const cur = activeHostRef.current;
      if (cur.status === 'ready' && cur.profile.instanceId === instanceId) {
        const latest: HostProfile = updatedProfile;
        const transportChanged =
          latest.baseUrl !== cur.profile.baseUrl ||
          latest.routePrefix !== cur.profile.routePrefix;
        const nextClient = transportChanged
          ? createBoundClient(latest, cur.token, cur.generation)
          : cur.client;
        setActiveHost({
          ...cur,
          profile: latest,
          client: nextClient,
        });
      }
    },
    [createBoundClient, persistProfiles],
  );

  const handleRenameHost = useCallback(
    (instanceId: string, label: string) => {
      const next = profilesRef.current.map(p =>
        p.instanceId === instanceId ? { ...p, label } : p,
      );
      profilesRef.current = next;
      setProfiles(next);
      persistProfiles(next);

      const cur = activeHostRef.current;
      if (cur.status === 'ready' && cur.profile.instanceId === instanceId) {
        setActiveHost({ ...cur, profile: { ...cur.profile, label } });
      }
    },
    [persistProfiles],
  );

  const handleReorderHosts = useCallback(
    (fromIndex: number, toIndex: number) => {
      const next = reorderProfiles(profilesRef.current, fromIndex, toIndex);
      if (next === profilesRef.current) return;
      profilesRef.current = next;
      setProfiles(next);
      persistProfiles(next);
    },
    [persistProfiles],
  );

  const handlePaired = useCallback(
    async (profile: HostProfile, deviceToken: string) => {
      const existing = profilesRef.current.find(p => p.instanceId === profile.instanceId);
      if (existing && (isRemote(profile.baseUrl) || getProfileEndpoints(existing).some(ep => isRemote(ep.url)))) {
        const endpoints = getProfileEndpoints(existing);
        for (const ep of getProfileEndpoints(profile)) {
          if (!endpoints.some(saved => saved.url === ep.url)) endpoints.push(ep);
        }
        const active = endpoints.find(ep => ep.url === profile.baseUrl);
        if (active) active.enabled = true;
        profile = { ...profile, label: existing.label, endpoints, activeEndpointId: active?.id,
          routeMode: isRemote(profile.baseUrl) ? 'auto' : existing.routeMode };
      }
      const next = existing
        ? profilesRef.current.map(p => p.instanceId === profile.instanceId ? profile : p)
        : [...profilesRef.current, profile];
      profilesRef.current = next;
      setProfiles(next);

      persistenceQueue.enqueue('profiles', () => saveProfiles(next));
      persistenceQueue.enqueue(`deviceToken:${profile.instanceId}`, () =>
        saveDeviceToken(profile.instanceId, deviceToken),
      );

      await switchHost({
        instanceId: profile.instanceId,
        destination: { kind: 'sessions' },
        reason: 'host-switch',
        tokenOverride: deviceToken,
        profileOverride: profile,
      });
    },
    [persistenceQueue, switchHost],
  );

  // Centralized host memory cleanup (P2-15).
  const disposeHostRuntime = useCallback((instanceId: string) => {
    healthLedgersRef.current.delete(instanceId);
    onDisposeHostRef.current(instanceId);
    setHostModelsMap(prev => {
      if (!(instanceId in prev)) return prev;
      const next = { ...prev };
      delete next[instanceId];
      return next;
    });
    setLastSessionByHost(prev => {
      if (!(instanceId in prev)) return prev;
      const next = { ...prev };
      delete next[instanceId];
      return next;
    });
  }, []);

  // Revoke host with explicit remote vs local distinction (Section 6 + P2-15).
  const handleRevokeHost = useCallback(
    async (target: HostProfile): Promise<RevokeHostResult> => {
      let remoteRevoked = false;
      let remoteError: string | undefined;

      const token = await loadDeviceToken(target.instanceId).catch(() => null);
      if (token) {
        try {
          await DshBridgeClient.fromProfile(target, token).revokeDevice(target.deviceId);
          remoteRevoked = true;
        } catch (err) {
          remoteRevoked = false;
          remoteError = err instanceof Error ? err.message : '宿主不可达';
        }
      } else {
        remoteError = '本地缺少设备凭据';
      }

      const next = profilesRef.current.filter(p => p.instanceId !== target.instanceId);
      profilesRef.current = next;
      setProfiles(next);
      disposeHostRuntime(target.instanceId);

      persistenceQueue.enqueue('profiles', () => saveProfiles(next));
      persistenceQueue.enqueue(`deviceToken:${target.instanceId}`, () =>
        deleteDeviceToken(target.instanceId),
      );

      const cur = activeHostRef.current;
      const wasActive =
        (cur.status === 'ready' && cur.profile.instanceId === target.instanceId) ||
        ((cur.status === 'switching' || cur.status === 'error') &&
          cur.instanceId === target.instanceId);

      if (next.length === 0) {
        generationRef.current += 1;
        setActiveHost({ status: 'idle' });
        persistenceQueue.enqueue('activeInstanceId', () => saveActiveInstanceId(null));
        onRouteCommittedRef.current({ kind: 'pairing', reason: 'host-switch' });
      } else if (wasActive) {
        await switchHost({
          instanceId: next[0].instanceId,
          destination: { kind: 'sessions' },
          reason: 'host-switch',
        });
      }

      return {
        instanceId: target.instanceId,
        label: target.label || target.instanceId,
        remoteRevoked,
        localRemoved: true,
        remoteError,
      };
    },
    [disposeHostRuntime, persistenceQueue, switchHost],
  );

  const activeProfile = activeHost.status === 'ready' ? activeHost.profile : null;
  const activeClient = activeHost.status === 'ready' ? activeHost.client : null;
  const activeToken = activeHost.status === 'ready' ? activeHost.token : '';

  const activeModels = useMemo(() => {
    if (!activeProfile) {
      return { providers: EMPTY_PROVIDERS, defaultSelection: null as ModelSelection | null };
    }
    const entry = hostModelsMap[activeProfile.instanceId];
    return {
      providers: entry?.providers ?? EMPTY_PROVIDERS,
      defaultSelection: entry?.defaultSelection ?? null,
    };
  }, [activeProfile, hostModelsMap]);

  const activeLastSession = activeProfile ? lastSessionByHost[activeProfile.instanceId] ?? null : null;

  return {
    profiles,
    profilesRef,
    activeHost,
    activeHostRef,
    activeProfile,
    activeClient,
    activeToken,
    cachedProviders: activeModels.providers,
    cachedDefaultModel: activeModels.defaultSelection,
    activeLastSession,
    lastSessionByHostRef,
    getHealthLedger,
    hydrateFromBootstrap,
    switchHost,
    recordLastSession,
    handleUpdateHostNetwork,
    handleRenameHost,
    handleReorderHosts,
    handlePaired,
    handleRevokeHost,
    disposeHostRuntime,
  };
}
