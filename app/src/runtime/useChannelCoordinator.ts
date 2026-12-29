import { useCallback, useEffect, useRef } from 'react';
import { AppState, DeviceEventEmitter } from 'react-native';
import { isRemote } from '../core/remote.ts';
import { prefersRemote, type DshBridgeClient } from '../core/client.ts';
import type { ChannelHealthLedger } from '../core/channelHealth.ts';
import type { HostProfile } from '../core/types.ts';
import { loadDeviceToken } from '../services/secureStore.ts';
import { HostChannelManager, type ChannelManagerContext } from './channelManager.ts';
import type {
  ActiveHostState,
  ChannelRankReason,
  ChannelSwitchNotice,
  HostNetworkPatch,
} from './types.ts';

interface UseChannelCoordinatorOptions {
  profiles: HostProfile[];
  activeHost: ActiveHostState;
  getHealthLedger: (instanceId: string) => ChannelHealthLedger;
  onApplyNetworkPatch: (instanceId: string, patch: HostNetworkPatch) => void;
  onChannelSwitch?: (notice: ChannelSwitchNotice) => void;
}

/**
 * Coordinates per-host `HostChannelManager` instances for:
 * - Initial active-host route discovery & auto-ranking
 * - Foreground resume reranking (with fixed weak-network logic)
 * - Failure-triggered failover probing
 * - Clean cancellation on host switch or host removal
 */
export function useChannelCoordinator({
  profiles,
  activeHost,
  getHealthLedger,
  onApplyNetworkPatch,
  onChannelSwitch,
}: UseChannelCoordinatorOptions) {
  const managersRef = useRef<Map<string, HostChannelManager>>(new Map());
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const activeHostRef = useRef(activeHost);
  activeHostRef.current = activeHost;
  const onApplyPatchRef = useRef(onApplyNetworkPatch);
  onApplyPatchRef.current = onApplyNetworkPatch;
  const onSwitchRef = useRef(onChannelSwitch);
  onSwitchRef.current = onChannelSwitch;

  const getManager = useCallback(
    (instanceId: string): HostChannelManager => {
      let mgr = managersRef.current.get(instanceId);
      if (!mgr) {
        mgr = new HostChannelManager(instanceId, getHealthLedger(instanceId));
        managersRef.current.set(instanceId, mgr);
      }
      return mgr;
    },
    [getHealthLedger],
  );

  const buildContext = useCallback(
    (instanceId: string, clientOverride?: DshBridgeClient | null, tokenOverride?: string): ChannelManagerContext => ({
      getProfile: () => {
        const cur = activeHostRef.current;
        if (cur.status === 'ready' && cur.profile.instanceId === instanceId) {
          return cur.profile;
        }
        return profilesRef.current.find(p => p.instanceId === instanceId) ?? null;
      },
      getToken: async () => {
        if (tokenOverride) return tokenOverride;
        const cur = activeHostRef.current;
        if (cur.status === 'ready' && cur.profile.instanceId === instanceId) {
          return cur.token;
        }
        return (await loadDeviceToken(instanceId).catch(() => null)) || '';
      },
      getClient: () => {
        if (clientOverride) return clientOverride;
        const cur = activeHostRef.current;
        if (cur.status === 'ready' && cur.profile.instanceId === instanceId) {
          return cur.client;
        }
        return null;
      },
      onApplyPatch: (id, patch) => onApplyPatchRef.current(id, patch),
      onSwitch: notice => onSwitchRef.current?.(notice),
    }),
    [],
  );

  const triggerRerank = useCallback(
    (
      instanceId: string,
      reason: ChannelRankReason,
      opts?: { respectSuspend?: boolean; detailReason?: string; tokenOverride?: string },
    ) => {
      const mgr = getManager(instanceId);
      void mgr.rerank(reason, buildContext(instanceId, null, opts?.tokenOverride), opts);
    },
    [buildContext, getManager],
  );

  const cancelHostChannels = useCallback((instanceId: string) => {
    managersRef.current.get(instanceId)?.cancel();
  }, []);

  const disposeHostChannels = useCallback((instanceId: string) => {
    const mgr = managersRef.current.get(instanceId);
    if (mgr) {
      mgr.dispose();
      managersRef.current.delete(instanceId);
    }
  }, []);

  // Auto-discover & rank endpoints when active host becomes ready or changes routeMode/baseUrl.
  const readyInstanceId = activeHost.status === 'ready' ? activeHost.profile.instanceId : '';
  const readyBaseUrl = activeHost.status === 'ready' ? activeHost.profile.baseUrl : '';
  const readyRouteMode = activeHost.status === 'ready' ? (activeHost.profile.routeMode ?? 'auto') : '';
  const readyGeneration = activeHost.status === 'ready' ? activeHost.generation : -1;

  useEffect(() => {
    if (!readyInstanceId || activeHostRef.current.status !== 'ready') return;
    const mgr = getManager(readyInstanceId);
    const current = activeHostRef.current;
    void mgr.discover(buildContext(readyInstanceId, current.client, current.token));
    return () => {
      mgr.cancel();
    };
  }, [readyInstanceId, readyBaseUrl, readyRouteMode, readyGeneration, buildContext, getManager]);

  // Only try to recover while temporarily on a fallback in the foreground.
  const recovering = activeHost.status === 'ready' && !isRemote(readyBaseUrl) && prefersRemote(activeHost.profile);
  useEffect(() => {
    if (!recovering) return;
    let delay = 30_000;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const retry = async () => {
      if (AppState.currentState === 'active') {
        await getManager(readyInstanceId).rerank('periodic', buildContext(readyInstanceId), { respectSuspend: false });
        delay = Math.min(300_000, delay * 2);
      }
      if (!cancelled) timer = setTimeout(retry, delay);
    };
    timer = setTimeout(retry, delay);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [recovering, readyInstanceId, readyGeneration, getManager, buildContext]);

  // Foreground resume re-ranking with improved weak-network cadence (P1-12).
  useEffect(() => {
    if (!readyInstanceId) return;
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active') return;
      const current = activeHostRef.current;
      if (current.status !== 'ready' || current.profile.instanceId !== readyInstanceId) return;
      const mgr = getManager(readyInstanceId);
      void mgr.rerank('foreground', buildContext(readyInstanceId, current.client, current.token), {
        detailReason: '回到前台重新优选通道',
      });
    });
    return () => sub.remove();
  }, [readyInstanceId, buildContext, getManager]);

  useEffect(() => {
    if (!readyInstanceId) return;
    const sub = DeviceEventEmitter.addListener('TetherDefaultNetworkChanged', () => {
      const manager = getManager(readyInstanceId);
      manager.resetBackoff();
      if (AppState.currentState === 'active') {
        triggerRerank(readyInstanceId, 'network-change', { respectSuspend: false, detailReason: '网络已切换' });
      }
    });
    return () => sub.remove();
  }, [readyInstanceId, getManager, triggerRerank]);

  // Dispose all managers on unmount.
  useEffect(() => {
    return () => {
      for (const mgr of managersRef.current.values()) {
        mgr.dispose();
      }
      managersRef.current.clear();
    };
  }, []);

  return {
    triggerRerank,
    cancelHostChannels,
    disposeHostChannels,
    getChannelManager: getManager,
  };
}
