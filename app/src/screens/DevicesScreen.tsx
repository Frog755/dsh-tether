import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  DshBridgeClient,
  endpointsFromHostRoutes,
  getProfileEndpoints,
  inferRouteKind,
  makeEndpointId,
  mergeDiscoveredEndpoints,
  moveEndpoint,
  normalizeBaseUrl,
  normalizeRouteMode,
  pickBestEndpoint,
  routeChangeReason,
  probeAllEndpoints,
  probeSingleEndpoint,
  suggestEndpointLabel,
} from '../core/client.ts';
import { formatHealthSummary } from '../core/channelHealth.ts';
import type { ChannelHealthLedger } from '../core/channelHealth.ts';
import { getBootstrapEndpoints } from '../core/hostDefaults.ts';
import { formatRelativeTime } from '../core/sync.ts';
import type {
  EndpointProbeResult,
  HostEndpoint,
  HostProfile,
  HostRoutes,
  RouteKind,
  RouteMode,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { ActionSheetModal, TextPromptModal, type SheetAction } from '../components/ActionSheet.tsx';
import { DshIcon } from '../components/DshIcon.tsx';
import { RemoteRouteModal } from '../components/RemoteRouteModal.tsx';
import { isRemote } from '../core/remote.ts';
import { attachRemoteRoute } from '../core/remoteRoute.ts';
import { loadDeviceToken } from '../services/secureStore.ts';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  getHealthLedger?: (instanceId: string) => ChannelHealthLedger;
  onSelectHost: (instanceId: string) => void;
  onRenameHost: (instanceId: string, label: string) => void;
  onReorderHosts?: (fromIndex: number, toIndex: number) => void;
  onUpdateHostNetwork: (
    instanceId: string,
    patch: {
      endpoints?: HostEndpoint[];
      activeEndpointId?: string;
      routes?: HostRoutes;
      routeMode?: RouteMode;
      lastRouteReason?: string;
      baseUrl?: string;
      activeRoute?: RouteKind;
    },
  ) => void;
  onRevokeHost: (profile: HostProfile) => void;
  onAddHost: () => void;
  onBack: () => void;
}

interface ProbeState {
  generation: number;
  configVersion: number;
  pending: boolean;
  updatedAt: number | null;
  results: EndpointProbeResult[];
}

interface EndpointModalState {
  profile: HostProfile;
  editing: HostEndpoint | null;
}

interface EndpointActionTarget {
  profile: HostProfile;
  endpoint: HostEndpoint;
  index: number;
  total: number;
}

function emptyProbeState(): ProbeState {
  return {
    generation: 0,
    configVersion: 0,
    pending: false,
    updatedAt: null,
    results: [],
  };
}

export function DevicesScreen({
  theme,
  profiles,
  activeProfile,
  getHealthLedger,
  onSelectHost,
  onRenameHost,
  onReorderHosts,
  onUpdateHostNetwork,
  onRevokeHost,
  onAddHost,
  onBack,
}: Props) {
  const [probeStates, setProbeStates] = useState<Record<string, ProbeState>>({});
  const [probingEpMap, setProbingEpMap] = useState<Record<string, boolean>>({});
  const [expandedChannels, setExpandedChannels] = useState<Record<string, boolean>>({});
  const [renameTarget, setRenameTarget] = useState<HostProfile | null>(null);
  const [addTarget, setAddTarget] = useState<HostProfile | null>(null);
  const [remoteTarget, setRemoteTarget] = useState<HostProfile | null>(null);
  const [endpointModal, setEndpointModal] = useState<EndpointModalState | null>(null);
  const [endpointMenu, setEndpointMenu] = useState<EndpointActionTarget | null>(null);
  const urlRef = useRef<TextInput>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftError, setDraftError] = useState('');
  const [toast, setToast] = useState('');

  // Mutable refs for atomic generation / configVersion guards (eliminates stale closure races — P1-37)
  const mountedRef = useRef(true);
  const profilesRef = useRef(profiles);
  const probeStatesRef = useRef<Record<string, ProbeState>>({});
  const configVersionRef = useRef<Record<string, number>>({});
  const probeGenRef = useRef<Record<string, number>>({});
  const epProbeGenRef = useRef<Record<string, number>>({});
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    profilesRef.current = profiles;
    // Keep the card and route rows in sync with automatic failover and recovery.
    for (const p of profiles) {
      const state = probeStatesRef.current[p.instanceId];
      if (!state) continue;
      const fresh = getHealthLedger?.(p.instanceId).switchProbesSince(
        p.baseUrl, getProfileEndpoints(p), state.updatedAt,
      );
      if (!fresh) continue;
      setProbeStates(prev => {
        const cur = prev[p.instanceId];
        if (!cur || (cur.updatedAt ?? 0) >= fresh.updatedAt) return prev;
        return { ...prev, [p.instanceId]: { ...cur, ...fresh } };
      });
    }
  }, [profiles, getHealthLedger]);

  useEffect(() => {
    probeStatesRef.current = probeStates;
  }, [probeStates]);

  useEffect(() => {
    return () => {
      mountedRef.current = false;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2000);
  }, []);

  const bumpConfigVersion = useCallback((instanceId: string): number => {
    const next = (configVersionRef.current[instanceId] ?? 0) + 1;
    configVersionRef.current[instanceId] = next;
    return next;
  }, []);

  const getConfigVersion = useCallback((instanceId: string): number => {
    return configVersionRef.current[instanceId] ?? 0;
  }, []);

  const probeHost = useCallback(
    async (
      profile: HostProfile,
      endpointsOverride?: HostEndpoint[],
      modeOverride?: RouteMode,
      expectedConfigVersion?: number,
    ) => {
      const instanceId = profile.instanceId;
      const configVer = expectedConfigVersion ?? getConfigVersion(instanceId);
      const gen = (probeGenRef.current[instanceId] ?? 0) + 1;
      probeGenRef.current[instanceId] = gen;

      const baseEndpoints = endpointsOverride ?? getProfileEndpoints(profile);
      const boot = getBootstrapEndpoints(instanceId);
      const mergedBoot =
        boot.length > 0
          ? mergeDiscoveredEndpoints(baseEndpoints, boot)
          : { endpoints: baseEndpoints, changed: false };
      let endpoints = mergedBoot.endpoints;
      const mode = modeOverride ?? normalizeRouteMode(profile.routeMode);
      const ledger = getHealthLedger?.(instanceId);
      // Manual user probe ignores suspension so cooled-down channels can be re-tested immediately.
      ledger?.resetSuspension();

      setProbeStates(prev => {
        const cur = prev[instanceId] ?? emptyProbeState();
        const next: ProbeState = {
          ...cur,
          generation: gen,
          configVersion: configVer,
          pending: true,
        };
        probeStatesRef.current = { ...probeStatesRef.current, [instanceId]: next };
        return { ...prev, [instanceId]: next };
      });

      try {
        const token = (await loadDeviceToken(instanceId).catch(() => null)) || '';
        const results = await probeAllEndpoints(
          { ...profile, endpoints, routeMode: mode },
          token,
          6000,
          ledger ? { ledger, respectSuspend: false } : undefined,
        );

        // Discard stale results if unmounted, a newer probe started, or user changed channel config
        if (
          !mountedRef.current ||
          probeGenRef.current[instanceId] !== gen ||
          getConfigVersion(instanceId) !== configVer
        ) {
          return;
        }

        const latestProfile = profilesRef.current.find(p => p.instanceId === instanceId);
        if (!latestProfile || latestProfile.baseUrl !== profile.baseUrl || latestProfile.deviceId !== profile.deviceId) return;
        ledger?.markRanked();
        const best = pickBestEndpoint(endpoints, results, mode, latestProfile.baseUrl, ledger);

        const now = Date.now();
        setProbeStates(prev => {
          const next: ProbeState = {
            generation: gen,
            configVersion: configVer,
            pending: false,
            updatedAt: now,
            results,
          };
          probeStatesRef.current = { ...probeStatesRef.current, [instanceId]: next };
          return { ...prev, [instanceId]: next };
        });

        let changed = mergedBoot.changed;
        if (best && token) {
          try {
            const info = await new DshBridgeClient({
              baseUrl: best.url,
              routePrefix: latestProfile.routePrefix,
              deviceToken: token,
            }).instance();
            if (
              !mountedRef.current ||
              probeGenRef.current[instanceId] !== gen ||
              getConfigVersion(instanceId) !== configVer
            ) {
              return;
            }
            if (info.routes) {
              const synced = mergeDiscoveredEndpoints(endpoints, endpointsFromHostRoutes(info.routes));
              if (synced.changed) {
                endpoints = synced.endpoints;
                changed = true;
              }
            }
          } catch {
            // Keep current endpoints if metadata refresh fails transiently.
          }
        }

        if (
          !mountedRef.current ||
          probeGenRef.current[instanceId] !== gen ||
          getConfigVersion(instanceId) !== configVer
        ) {
          return;
        }

        if (
          changed ||
          (best && (best.url !== latestProfile.baseUrl || best.endpointId !== latestProfile.activeEndpointId))
        ) {
          const current = profilesRef.current.find(p => p.instanceId === instanceId);
          if (!current || current.baseUrl !== profile.baseUrl || current.deviceId !== profile.deviceId) return;
          const reason = best && best.url !== current.baseUrl
            ? routeChangeReason(current, best.url, mode === 'manual' ? '按手动优先级选择可用线路' :
              results.some(r => r.url === current.baseUrl && r.ok) ? '另一条线路延迟更低' : '原线路不可达，已切换备用线路')
            : undefined;
          if (reason) showToast(reason);
          onUpdateHostNetwork(instanceId, {
            lastRouteReason: reason,
            endpoints,
            ...(best ? { baseUrl: best.url, activeEndpointId: best.endpointId } : {}),
          });
        }
      } finally {
        if (mountedRef.current && probeGenRef.current[instanceId] === gen) {
          setProbeStates(prev => {
            const cur = prev[instanceId];
            if (!cur || !cur.pending) return prev;
            const next = { ...cur, pending: false };
            probeStatesRef.current = { ...probeStatesRef.current, [instanceId]: next };
            return { ...prev, [instanceId]: next };
          });
        }
      }
    },
    [getConfigVersion, getHealthLedger, onUpdateHostNetwork, showToast],
  );

  const probeOneEndpoint = useCallback(
    async (profile: HostProfile, ep: HostEndpoint, expectedConfigVersion?: number) => {
      if (!ep.enabled) return;
      const instanceId = profile.instanceId;
      const key = `${instanceId}:${ep.id}`;
      const configVer = expectedConfigVersion ?? getConfigVersion(instanceId);
      const epGen = (epProbeGenRef.current[key] ?? 0) + 1;
      epProbeGenRef.current[key] = epGen;

      const ledger = getHealthLedger?.(instanceId);
      ledger?.resetSuspension(ep.url);
      setProbingEpMap(prev => ({ ...prev, [key]: true }));
      try {
        const token = (await loadDeviceToken(instanceId).catch(() => null)) || '';
        const single = await probeSingleEndpoint(
          profile.routePrefix,
          ep,
          token,
          ledger ? Math.max(6000, ledger.getBudgets(ep.url).probeMs) : 6000,
        );

        // Guard against stale config or superseding single-endpoint probe
        if (
          !mountedRef.current ||
          epProbeGenRef.current[key] !== epGen ||
          getConfigVersion(instanceId) !== configVer
        ) {
          return;
        }

        if (ledger) {
          if (single.ok) ledger.noteSuccess(ep.url, single.latencyMs, ep.url === profile.baseUrl);
          else ledger.noteFailure(ep.url, { kind: inferRouteKind(ep.url), error: single.error, isActive: false });
        }

        const now = Date.now();
        // A single speed check updates the display only. It cannot rank untested routes.
        setProbeStates(prev => {
          const cur = prev[instanceId] ?? emptyProbeState();
          const baseResults = cur.configVersion === configVer ? cur.results : [];
          const mergedResults = [...baseResults.filter(r => r.endpointId !== ep.id), single];
          const next: ProbeState = {
            ...cur,
            configVersion: configVer,
            updatedAt: now,
            results: mergedResults,
          };
          probeStatesRef.current = { ...probeStatesRef.current, [instanceId]: next };
          return { ...prev, [instanceId]: next };
        });
      } finally {
        if (mountedRef.current && epProbeGenRef.current[key] === epGen) {
          setProbingEpMap(prev => ({ ...prev, [key]: false }));
        }
      }
    },
    [getConfigVersion, getHealthLedger],
  );

  const probeAll = useCallback(async () => {
    await Promise.all(profilesRef.current.map(p => probeHost(p)));
  }, [probeHost]);

  useEffect(() => {
    void probeAll();
    // Auto-probe once on mount to avoid looping when baseUrl updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleModeChange = (profile: HostProfile, mode: RouteMode) => {
    const configVer = bumpConfigVersion(profile.instanceId);
    const endpoints = getProfileEndpoints(profile);
    onUpdateHostNetwork(profile.instanceId, { routeMode: mode });
    void probeHost({ ...profile, routeMode: mode, endpoints }, endpoints, mode, configVer);
  };

  const handleReorder = (profile: HostProfile, index: number, direction: 'up' | 'down' | 'top') => {
    const endpoints = getProfileEndpoints(profile);
    const next = moveEndpoint(endpoints, index, direction);
    if (next === endpoints) return;
    const configVer = bumpConfigVersion(profile.instanceId);
    const results = probeStatesRef.current[profile.instanceId]?.results ?? [];
    const mode = normalizeRouteMode(profile.routeMode);
    const ledger = getHealthLedger?.(profile.instanceId);
    const best = pickBestEndpoint(next, results, mode, profile.baseUrl, ledger);
    setProbeStates(prev => {
      const cur = prev[profile.instanceId] ?? emptyProbeState();
      const updated = { ...cur, configVersion: configVer };
      probeStatesRef.current = { ...probeStatesRef.current, [profile.instanceId]: updated };
      return { ...prev, [profile.instanceId]: updated };
    });
    onUpdateHostNetwork(profile.instanceId, {
      endpoints: next,
      ...(best ? { baseUrl: best.url, activeEndpointId: best.endpointId } : {}),
    });
  };

  const handleToggleEnabled = (profile: HostProfile, epId: string) => {
    const endpoints = getProfileEndpoints(profile);
    const target = endpoints.find(e => e.id === epId);
    if (!target) return;
    const enabledCount = endpoints.filter(e => e.enabled).length;
    if (target.enabled && enabledCount <= 1) {
      Alert.alert('至少保留一条线路', '请先启用或添加另一条可用线路，再停用当前线路。');
      return;
    }
    const configVer = bumpConfigVersion(profile.instanceId);
    const next = endpoints.map(e => (e.id === epId ? { ...e, enabled: !e.enabled } : e));
    const curState = probeStatesRef.current[profile.instanceId] ?? emptyProbeState();
    const results = curState.results.map(r =>
      r.endpointId === epId && target.enabled ? { ...r, ok: false, skipped: true } : r,
    );
    setProbeStates(prev => {
      const updated: ProbeState = { ...curState, configVersion: configVer, results };
      probeStatesRef.current = { ...probeStatesRef.current, [profile.instanceId]: updated };
      return { ...prev, [profile.instanceId]: updated };
    });
    const mode = normalizeRouteMode(profile.routeMode);
    const ledger = getHealthLedger?.(profile.instanceId);
    const patch: { baseUrl?: string; activeEndpointId?: string } = {};
    if (target.enabled && target.url === profile.baseUrl) {
      const best = pickBestEndpoint(next, results, mode, profile.baseUrl, ledger);
      const fallback = next.find(e => e.enabled)!;
      patch.baseUrl = best?.url ?? fallback.url;
      patch.activeEndpointId = best?.endpointId ?? fallback.id;
    }
    onUpdateHostNetwork(profile.instanceId, { endpoints: next, ...patch, lastRouteReason: '手动停用了原线路' });
    void probeHost({ ...profile, ...patch, endpoints: next }, next, mode, configVer);
  };

  const finishRemote = (target: HostProfile, url: string) => {
    const current = profilesRef.current.find(p => p.instanceId === target.instanceId);
    setRemoteTarget(null);
    if (!current || current.deviceId !== target.deviceId) {
      showToast('设备配对已更改，请重新验证');
      return;
    }
    const patch = attachRemoteRoute(current, url);
    const config = bumpConfigVersion(current.instanceId);
    getHealthLedger?.(current.instanceId).resetSuspension(url);
    onUpdateHostNetwork(current.instanceId, patch);
    setExpandedChannels(prev => ({ ...prev, [current.instanceId]: true }));
    showToast('已为「' + current.label + '」启用 DSH Remote');
    void probeHost({ ...current, ...patch }, patch.endpoints, patch.routeMode, config);
  };

  const openAddModal = (profile: HostProfile) => {
    setDraftLabel('');
    setDraftUrl('');
    setDraftError('');
    setEndpointModal({ profile, editing: null });
  };

  const openEditModal = (profile: HostProfile, ep: HostEndpoint) => {
    setDraftLabel(ep.label);
    setDraftUrl(ep.url);
    setDraftError('');
    setEndpointModal({ profile, editing: ep });
  };

  const confirmDeleteEndpoint = useCallback(
    (profile: HostProfile, editing: HostEndpoint) => {
      const endpoints = getProfileEndpoints(profile);
      if (endpoints.length <= 1) {
        Alert.alert('无法删除', '每台服务器至少需要保留一条连接线路。');
        return;
      }
      Alert.alert('删除连接线路', `确定删除「${editing.label}」吗？`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            const configVer = bumpConfigVersion(profile.instanceId);
            const next = endpoints.filter(e => e.id !== editing.id);
            if (!next.some(e => e.enabled) && next.length > 0) {
              next[0] = { ...next[0], enabled: true };
            }
            const curState = probeStatesRef.current[profile.instanceId] ?? emptyProbeState();
            const remainingResults = curState.results.filter(r => r.endpointId !== editing.id);
            setProbeStates(prev => {
              const updated: ProbeState = {
                ...curState,
                configVersion: configVer,
                results: remainingResults,
              };
              probeStatesRef.current = { ...probeStatesRef.current, [profile.instanceId]: updated };
              return { ...prev, [profile.instanceId]: updated };
            });
            const mode = normalizeRouteMode(profile.routeMode);
            const ledger = getHealthLedger?.(profile.instanceId);
            const best = pickBestEndpoint(next, remainingResults, mode, profile.baseUrl, ledger);
            const fallback = next.find(e => e.enabled) ?? next[0];
            const nextUrl =
              editing.url === profile.baseUrl ? (best?.url ?? fallback.url) : profile.baseUrl;
            const nextActiveId =
              editing.url === profile.baseUrl
                ? (best?.endpointId ?? fallback.id)
                : profile.activeEndpointId;
            setEndpointModal(null);
            onUpdateHostNetwork(profile.instanceId, {
              endpoints: next,
              baseUrl: nextUrl,
              activeEndpointId: nextActiveId,
            });
            showToast(`已删除「${editing.label}」`);
          },
        },
      ]);
    },
    [bumpConfigVersion, getHealthLedger, onUpdateHostNetwork, showToast],
  );

  const handleSaveEndpoint = () => {
    if (!endpointModal) return;
    const { profile, editing } = endpointModal;
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeBaseUrl(draftUrl);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : '请输入有效的 https:// 或 http:// 地址');
      return;
    }
    if (isRemote(normalizedUrl) && normalizedUrl !== editing?.url) {
      setDraftError('请通过 DSH Remote 登录并验证电脑');
      return;
    }
    const endpoints = getProfileEndpoints(profile);
    const duplicate = endpoints.find(e => e.url === normalizedUrl && e.id !== editing?.id);
    if (duplicate) {
      setDraftError(`该地址已存在于「${duplicate.label}」中`);
      return;
    }
    const resolvedLabel = draftLabel.trim() || suggestEndpointLabel(normalizedUrl);
    let next: HostEndpoint[];
    let nextActiveId = profile.activeEndpointId;
    let nextBaseUrl = profile.baseUrl;

    if (editing) {
      next = endpoints.map(e =>
        e.id === editing.id
          ? { ...e, label: resolvedLabel, url: normalizedUrl, source: 'manual' }
          : e,
      );
      if (profile.activeEndpointId === editing.id || profile.baseUrl === editing.url) {
        nextActiveId = editing.id;
        nextBaseUrl = normalizedUrl;
      }
    } else {
      const created: HostEndpoint = {
        id: makeEndpointId(normalizedUrl),
        label: resolvedLabel,
        url: normalizedUrl,
        enabled: true,
        source: 'manual',
      };
      next = [...endpoints, created];
    }

    const configVer = bumpConfigVersion(profile.instanceId);
    setEndpointModal(null);
    onUpdateHostNetwork(profile.instanceId, {
      endpoints: next,
      activeEndpointId: nextActiveId,
      baseUrl: nextBaseUrl,
    });
    void probeHost(
      { ...profile, endpoints: next, baseUrl: nextBaseUrl, activeEndpointId: nextActiveId },
      next,
      undefined,
      configVer,
    );
  };

  const copyAddress = (profile: HostProfile) => {
    void Clipboard.setStringAsync(profile.baseUrl);
    showToast('已复制当前线路地址');
  };

  const endpointMenuActions = useMemo<SheetAction[]>(() => {
    if (!endpointMenu) return [];
    const { profile, endpoint, index, total } = endpointMenu;
    const mode = normalizeRouteMode(profile.routeMode);
    const actions: SheetAction[] = [];

    if (endpoint.enabled) {
      actions.push({
        label: '单独测速',
        onPress: () => void probeOneEndpoint(profile, endpoint),
      });
    }
    actions.push({
      label: isRemote(endpoint.url) ? '重命名线路' : '编辑线路',
      onPress: () => openEditModal(profile, endpoint),
    });
    actions.push({
      label: endpoint.enabled ? '停用此线路' : '启用此线路',
      onPress: () => handleToggleEnabled(profile, endpoint.id),
    });
    if (mode === 'manual' && total > 1) {
      if (index > 0) {
        actions.push({
          label: '设为最高优先级（置顶）',
          onPress: () => handleReorder(profile, index, 'top'),
        });
        actions.push({
          label: '上移优先级',
          onPress: () => handleReorder(profile, index, 'up'),
        });
      }
      if (index < total - 1) {
        actions.push({
          label: '下移优先级',
          onPress: () => handleReorder(profile, index, 'down'),
        });
      }
    }
    if (total > 1) {
      actions.push({
        label: '删除此线路',
        destructive: true,
        onPress: () => confirmDeleteEndpoint(profile, endpoint),
      });
    }
    return actions;
  }, [confirmDeleteEndpoint, endpointMenu, probeOneEndpoint]);

  const anyProbing = Object.values(probeStates).some(s => s.pending);

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="返回"
          onPress={onBack}
          style={styles.touchIconBtn}
          activeOpacity={0.65}
        >
          <DshIcon name="ArrowLeft" size={21} color={theme.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>设备与网络线路</Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="全部服务器一键测速"
          accessibilityState={{ busy: anyProbing, disabled: anyProbing }}
          disabled={anyProbing}
          onPress={() => void probeAll()}
          style={[styles.headerActionBtn, anyProbing && { opacity: 0.5 }]}
          activeOpacity={0.7}
        >
          {anyProbing ? (
            <ActivityIndicator size="small" color={theme.accent} />
          ) : (
            <DshIcon name="Reload" size={16} color={theme.accent} />
          )}
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>一键测速</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {profiles.map((p, hostIdx) => {
          const isActive = p.instanceId === activeProfile.instanceId;
          const endpoints = getProfileEndpoints(p);
          const mode = normalizeRouteMode(p.routeMode);
          const hasRemote = endpoints.some(e => e.enabled && isRemote(e.url));
          const pState = probeStates[p.instanceId] ?? emptyProbeState();
          const results = pState.results;
          const probing = pState.pending;
          const activeEp = endpoints.find(e => e.id === p.activeEndpointId || e.url === p.baseUrl);
          const activeResult = activeEp
            ? results.find(r => r.endpointId === activeEp.id)
            : results.find(r => r.url === p.baseUrl);
          const ledger = getHealthLedger?.(p.instanceId);
          const healthSnap = ledger?.getSnapshot();
          const fastestOk = results
            .filter(r => r.ok && !r.skipped)
            .sort((a, b) => a.latencyMs - b.latencyMs)[0];
          const isExpanded = Boolean(expandedChannels[p.instanceId]);

          return (
            <View
              key={p.instanceId}
              style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
            >
              {/* Host Summary Header */}
              <View style={styles.cardHead}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text
                      style={{ color: theme.text, fontSize: 17, fontWeight: '700', flexShrink: 1 }}
                      numberOfLines={1}
                    >
                      {p.label}
                    </Text>
                    {isActive ? (
                      <View style={[styles.badge, { backgroundColor: theme.accentSoft }]}>
                        <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>
                          当前
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 4 }} numberOfLines={1}>
                    当前线路：{activeEp?.label || suggestEndpointLabel(p.baseUrl)}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                    {isRemote(p.baseUrl) ? 'DSH 实例 · ' + p.instanceId : p.baseUrl}
                  </Text>
                </View>

                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  {probing ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : activeResult?.ok ? (
                    <View style={[styles.statusPill, { backgroundColor: theme.successSoft }]}>
                      <Text style={{ color: theme.success, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                        在线 {activeResult.latencyMs} ms
                      </Text>
                    </View>
                  ) : activeResult && !activeResult.skipped ? (
                    <View style={[styles.statusPill, { backgroundColor: theme.dangerSoft }]}>
                      <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>离线</Text>
                    </View>
                  ) : (
                    <View style={[styles.statusPill, { backgroundColor: theme.surfaceAlt }]}>
                      <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '600' }}>待测速</Text>
                    </View>
                  )}
                  {pState.updatedAt ? (
                    <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                      测速：{formatRelativeTime(pState.updatedAt)}
                    </Text>
                  ) : null}
                </View>
              </View>

              {/* Mode Selector */}
              <View style={[styles.modeRow, { backgroundColor: theme.surfaceAlt }]}>
                {(
                  [
                    ...(hasRemote ? [
                      { value: 'auto' as const, label: 'Remote 优先' },
                      { value: 'latency' as const, label: '延迟优先' },
                    ] : [{ value: mode === 'latency' ? 'latency' as const : 'auto' as const, label: '自动选择线路' }]),
                    { value: 'manual', label: '手动优先级' },
                  ] as const
                ).map(opt => {
                  const selected = mode === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      accessibilityRole="radio"
                      accessibilityLabel={opt.label}
                      accessibilityState={{ selected, checked: selected }}
                      style={[styles.modePill, selected && { backgroundColor: theme.elevated }]}
                      onPress={() => handleModeChange(p, opt.value)}
                      activeOpacity={0.75}
                    >
                      <Text
                        style={{
                          color: selected ? theme.accent : theme.textMuted,
                          fontSize: 13,
                          fontWeight: selected ? '700' : '500',
                        }}
                      >
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 6, paddingHorizontal: 2 }}>
                {mode === 'manual' ? '按列表顺序连接，失败时尝试下一条线路'
                  : mode === 'auto' && hasRemote
                    ? (isRemote(p.baseUrl) ? '优先使用 DSH Remote。重连失败时才使用备用线路。'
                      : '正在使用备用线路，DSH Remote 恢复后自动切回。')
                    : '自动使用延迟最低的可用线路'}
              </Text>
              {p.lastRouteReason ? (
                <Text style={{ color: theme.accent, fontSize: 12, marginTop: 4, paddingHorizontal: 2 }}>
                  最近切换：{p.lastRouteReason}
                </Text>
              ) : null}

              {/* Collapsible Channel Management Section (Report 6.10) */}
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`${isExpanded ? '收起' : '展开'}管理连接线路，共 ${endpoints.length} 条`}
                accessibilityState={{ expanded: isExpanded }}
                style={[styles.collapseHeader, { borderTopColor: theme.divider }]}
                onPress={() =>
                  setExpandedChannels(prev => ({ ...prev, [p.instanceId]: !prev[p.instanceId] }))
                }
                activeOpacity={0.7}
              >
                <DshIcon
                  name={isExpanded ? 'ChevronDown' : 'ChevronRight'}
                  size={16}
                  color={theme.textSecondary}
                />
                <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600', flex: 1 }}>
                  管理连接线路（{endpoints.length}）
                </Text>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`为 ${p.label} 测速`}
                  accessibilityState={{ busy: probing, disabled: probing }}
                  disabled={probing}
                  onPress={() => void probeHost(p)}
                  style={styles.inlineProbeBtn}
                  activeOpacity={0.7}
                >
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>测速</Text>
                </TouchableOpacity>
              </TouchableOpacity>

              {isExpanded ? (
                <View style={[styles.routeList, { borderTopColor: theme.divider }]}>
                  {endpoints.map((ep, idx) => {
                    const probe = results.find(r => r.endpointId === ep.id);
                    const epProbing =
                      Boolean(probingEpMap[`${p.instanceId}:${ep.id}`]) || (probing && ep.enabled);
                    const isCurrent = p.baseUrl === ep.url;
                    const isFastest = Boolean(fastestOk && fastestOk.endpointId === ep.id && ep.enabled);
                    const healthSummary = formatHealthSummary(healthSnap?.entries[ep.url]);

                    return (
                      <View
                        key={ep.id}
                        style={[
                          styles.routeRow,
                          {
                            borderBottomColor: theme.divider,
                            opacity: ep.enabled ? 1 : 0.55,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.priorityBadge,
                            {
                              backgroundColor:
                                mode === 'manual' && ep.enabled && idx === 0
                                  ? theme.accentSoft
                                  : theme.surfaceAlt,
                            },
                          ]}
                        >
                          <Text
                            style={{
                              color:
                                mode === 'manual' && ep.enabled && idx === 0
                                  ? theme.accent
                                  : theme.textMuted,
                              fontSize: 11,
                              fontWeight: '700',
                            }}
                          >
                            #{idx + 1}
                          </Text>
                        </View>

                        <View style={{ flex: 1, minWidth: 0 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text
                              style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}
                              numberOfLines={1}
                            >
                              {ep.label}
                            </Text>
                            {isCurrent ? (
                              <View style={[styles.miniTag, { backgroundColor: theme.successSoft }]}>
                                <Text style={{ color: theme.success, fontSize: 11, fontWeight: '700' }}>
                                  使用中
                                </Text>
                              </View>
                            ) : null}
                            {isFastest && !isCurrent ? (
                              <View style={[styles.miniTag, { backgroundColor: theme.accentSoft }]}>
                                <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>
                                  最快
                                </Text>
                              </View>
                            ) : null}
                            {!ep.enabled ? (
                              <View style={[styles.miniTag, { backgroundColor: theme.surfaceAlt }]}>
                                <Text style={{ color: theme.textMuted, fontSize: 11, fontWeight: '600' }}>
                                  已停用
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text
                            style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}
                            numberOfLines={1}
                          >
                            {isRemote(ep.url) ? '通过账号连接 · 端到端加密' : ep.url}
                          </Text>
                          {healthSummary ? (
                            <Text
                              style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}
                              numberOfLines={1}
                            >
                              {healthSummary}
                            </Text>
                          ) : null}
                        </View>

                        <View style={{ alignItems: 'flex-end', minWidth: 54 }}>
                          {!ep.enabled ? (
                            <Text style={{ color: theme.textMuted, fontSize: 12 }}>已停用</Text>
                          ) : epProbing ? (
                            <ActivityIndicator size="small" color={theme.accent} />
                          ) : probe?.ok ? (
                            <Text style={{ color: theme.success, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                              {probe.latencyMs} ms
                            </Text>
                          ) : probe ? (
                            <Text
                              style={{ color: theme.danger, fontSize: 12, fontWeight: '600' }}
                              numberOfLines={1}
                            >
                              {probe.error === '连接超时' || probe.error === '需重新配对'
                                ? probe.error
                                : '不可达'}
                            </Text>
                          ) : (
                            <Text style={{ color: theme.textMuted, fontSize: 12 }}>待测速</Text>
                          )}
                        </View>

                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel={`更多线路操作 ${ep.label}`}
                          style={styles.touchIconBtn}
                          onPress={() =>
                            setEndpointMenu({
                              profile: p,
                              endpoint: ep,
                              index: idx,
                              total: endpoints.length,
                            })
                          }
                          activeOpacity={0.7}
                        >
                          <DshIcon name="DotsHorizontalMoreMenu" size={18} color={theme.textSecondary} />
                        </TouchableOpacity>
                      </View>
                    );
                  })}


                </View>
              ) : null}

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={`为 ${p.label} 添加连接线路`}
                style={[styles.addChannelBtn, { borderColor: theme.border }]}
                onPress={() => setAddTarget(p)}
                activeOpacity={0.75}
              >
                <DshIcon name="Plus" size={15} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>
                  添加连接线路
                </Text>
              </TouchableOpacity>

              {/* Host Actions */}
              <View style={[styles.actions, { borderTopColor: theme.divider }]}>
                {!isActive ? (
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`切换 ${p.label} 为当前设备`}
                    style={[styles.actionBtn, { backgroundColor: theme.accent }]}
                    onPress={() => onSelectHost(p.instanceId)}
                    activeOpacity={0.8}
                  >
                    <Text style={{ color: theme.accentText, fontSize: 13, fontWeight: '700' }}>
                      切换为当前
                    </Text>
                  </TouchableOpacity>
                ) : null}
                {profiles.length > 1 && onReorderHosts ? (
                  <>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`上移设备 ${p.label}`}
                      accessibilityState={{ disabled: hostIdx === 0 }}
                      style={[
                        styles.actionBtn,
                        { backgroundColor: theme.surfaceAlt, opacity: hostIdx === 0 ? 0.35 : 1 },
                      ]}
                      disabled={hostIdx === 0}
                      onPress={() => onReorderHosts(hostIdx, hostIdx - 1)}
                    >
                      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>上移</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`下移设备 ${p.label}`}
                      accessibilityState={{ disabled: hostIdx === profiles.length - 1 }}
                      style={[
                        styles.actionBtn,
                        {
                          backgroundColor: theme.surfaceAlt,
                          opacity: hostIdx === profiles.length - 1 ? 0.35 : 1,
                        },
                      ]}
                      disabled={hostIdx === profiles.length - 1}
                      onPress={() => onReorderHosts(hostIdx, hostIdx + 1)}
                    >
                      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>下移</Text>
                    </TouchableOpacity>
                  </>
                ) : null}
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`重命名设备 ${p.label}`}
                  style={[styles.actionBtn, { backgroundColor: theme.surfaceAlt }]}
                  onPress={() => setRenameTarget(p)}
                >
                  <DshIcon name="Edit" size={14} color={theme.textSecondary} />
                  <Text style={{ color: theme.textSecondary, fontSize: 13 }}>重命名</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`复制 ${p.label} 当前线路地址`}
                  style={[styles.actionBtn, { backgroundColor: theme.surfaceAlt }]}
                  onPress={() => copyAddress(p)}
                >
                  <DshIcon name="Copy" size={14} color={theme.textSecondary} />
                  <Text style={{ color: theme.textSecondary, fontSize: 13 }}>复制地址</Text>
                </TouchableOpacity>
              </View>

              {/* Dedicated Danger Zone for Host Unbind (Report 6.10) */}
              <View style={[styles.dangerZone, { borderTopColor: theme.divider }]}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`解绑设备 ${p.label}`}
                  style={[styles.dangerBtn, { backgroundColor: theme.dangerSoft }]}
                  onPress={() =>
                    Alert.alert('解绑设备', `确定解绑「${p.label}」吗？解绑后需重新扫码配对。`, [
                      { text: '取消', style: 'cancel' },
                      { text: '确认解绑', style: 'destructive', onPress: () => onRevokeHost(p) },
                    ])
                  }
                  activeOpacity={0.75}
                >
                  <DshIcon name="Trash" size={14} color={theme.danger} />
                  <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '600' }}>
                    解绑此设备
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })}

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="配对新服务器或 DSH 实例"
          style={[styles.addBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
          onPress={onAddHost}
          activeOpacity={0.75}
        >
          <DshIcon name="PlusCircle" size={18} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>
            配对新服务器 / DSH 实例
          </Text>
        </TouchableOpacity>
      </ScrollView>

      <TextPromptModal
        visible={Boolean(renameTarget)}
        title="重命名服务器"
        initialValue={renameTarget?.label || ''}
        placeholder="例如：主力机 DSH"
        theme={theme}
        onConfirm={val => {
          if (renameTarget) onRenameHost(renameTarget.instanceId, val);
          setRenameTarget(null);
        }}
        onClose={() => setRenameTarget(null)}
      />

      <ActionSheetModal
        visible={Boolean(endpointMenu)}
        title={endpointMenu?.endpoint.label}
        subtitle={endpointMenu && isRemote(endpointMenu.endpoint.url) ? 'DSH Remote' : endpointMenu?.endpoint.url}
        actions={endpointMenuActions}
        theme={theme}
        onClose={() => setEndpointMenu(null)}
      />

      <ActionSheetModal
        visible={Boolean(addTarget)}
        theme={theme}
        title={addTarget ? '为「' + addTarget.label + '」添加线路' : ''}
        onClose={() => setAddTarget(null)}
        actions={addTarget ? [
          { icon: 'GlobeRealTimeSearch', label: 'DSH Remote', sublabel: '登录电脑使用的账号，验证这台电脑',
            onPress: () => setRemoteTarget(addTarget) },
          { icon: 'PlusCircle', label: '手动输入地址', sublabel: '局域网、虚拟组网、服务器中转或公网隧道',
            onPress: () => openAddModal(addTarget) },
        ] : []}
      />
      {remoteTarget && <RemoteRouteModal theme={theme} profile={remoteTarget}
        onVerified={url => finishRemote(remoteTarget, url)} onClose={() => setRemoteTarget(null)} />}

      {/* Modal for Adding / Editing Custom Connection Channels */}
      <Modal
        visible={Boolean(endpointModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setEndpointModal(null)}
      >
        <ScrollView style={{ backgroundColor: theme.overlay }} contentContainerStyle={styles.modalBackdrop}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <View
            style={[
              styles.modalCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700' }}>
              {endpointModal?.editing ? '编辑连接线路' : '添加连接线路'}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 4, marginBottom: 14 }}>
              名称可自由填写，支持局域网、虚拟组网、服务器中转、公网隧道等地址
            </Text>

            <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>线路名称（可选）</Text>
            <TextInput
              accessibilityLabel="线路名称"
              style={[
                styles.input,
                { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
              ]}
              returnKeyType="next"
              blurOnSubmit={false}
              onSubmitEditing={() => urlRef.current?.focus()}
              value={draftLabel}
              onChangeText={setDraftLabel}
              placeholder="例如：家庭 Wi-Fi、EasyTier、服务器中转"
              placeholderTextColor={theme.textMuted}
            />

            {isRemote(endpointModal?.editing?.url ?? '') ? null : <>
            <Text style={[styles.fieldLabel, { color: theme.textSecondary, marginTop: 12 }]}>
              连接地址
            </Text>
            <TextInput
              accessibilityLabel="连接地址"
              style={[
                styles.input,
                { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
              ]}
              ref={urlRef}
              value={draftUrl}
              onChangeText={t => {
                setDraftUrl(t);
                if (draftError) setDraftError('');
              }}
              placeholder="https://your-server.example.com 或 https://10.x.x.x:39841"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            </>}

            {draftError ? (
              <Text style={{ color: theme.danger, fontSize: 12.5, marginTop: 8 }}>{draftError}</Text>
            ) : null}

            <View style={styles.modalFooter}>
              {endpointModal?.editing ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="删除此线路"
                  onPress={() =>
                    endpointModal.editing &&
                    confirmDeleteEndpoint(endpointModal.profile, endpointModal.editing)
                  }
                  style={[styles.modalBtn, { backgroundColor: theme.dangerSoft }]}
                >
                  <Text style={{ color: theme.danger, fontSize: 14, fontWeight: '600' }}>删除</Text>
                </TouchableOpacity>
              ) : (
                <View />
              )}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="取消编辑线路"
                  onPress={() => setEndpointModal(null)}
                  style={styles.modalBtn}
                >
                  <Text style={{ color: theme.textMuted, fontSize: 14 }}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="保存线路配置"
                  disabled={!draftUrl.trim()}
                  onPress={handleSaveEndpoint}
                  style={[
                    styles.modalBtn,
                    { backgroundColor: theme.accent, opacity: draftUrl.trim() ? 1 : 0.45 },
                  ]}
                >
                  <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '700' }}>
                    保存
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </ScrollView>
      </Modal>

      {toast ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toastBar,
            { backgroundColor: theme.mode === 'dark' ? '#2A2C33' : '#1F2328' },
          ]}
        >
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 4,
    paddingRight: 10,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  touchIconBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  headerActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: 10,
    gap: 6,
  },
  title: { fontSize: 18, fontWeight: '700', marginLeft: 4 },
  scrollContent: { padding: 16, paddingBottom: 44, gap: 14 },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: 16,
  },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  badge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  statusPill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  miniTag: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  modeRow: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 12,
    marginTop: 14,
  },
  modePill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: 9,
  },
  collapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 4,
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  inlineProbeBtn: {
    minHeight: 48,
    paddingHorizontal: 10,
    justifyContent: 'center',
  },
  routeList: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  routeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    minHeight: 60,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  priorityBadge: {
    width: 28,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addChannelBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    minHeight: 48,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    minHeight: 48,
    paddingHorizontal: 14,
    gap: 5,
  },
  dangerZone: {
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'flex-start',
  },
  dangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    minHeight: 48,
    paddingHorizontal: 14,
    gap: 6,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 14,
    minHeight: 52,
  },
  modalBackdrop: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 15,
  },
  modalFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  modalBtn: {
    borderRadius: 10,
    minHeight: 48,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toastBar: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    zIndex: 90,
    elevation: 90,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
