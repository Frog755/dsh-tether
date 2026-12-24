import React, { useCallback, useEffect, useState } from 'react';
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
  probeAllEndpoints,
  probeSingleEndpoint,
  suggestEndpointLabel,
} from '../core/client.ts';
import { formatHealthSummary } from '../core/channelHealth.ts';
import type { ChannelHealthLedger } from '../core/channelHealth.ts';
import { getBootstrapEndpoints } from '../core/hostDefaults.ts';
import type {
  EndpointProbeResult,
  HostEndpoint,
  HostProfile,
  HostRoutes,
  RouteKind,
  RouteMode,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { TextPromptModal } from '../components/ActionSheet.tsx';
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
      baseUrl?: string;
      activeRoute?: RouteKind;
    },
  ) => void;
  onRevokeHost: (profile: HostProfile) => void;
  onAddHost: () => void;
  onBack: () => void;
}

interface EndpointModalState {
  profile: HostProfile;
  editing: HostEndpoint | null;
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
  const [probingHostMap, setProbingHostMap] = useState<Record<string, boolean>>({});
  const [probingEpMap, setProbingEpMap] = useState<Record<string, boolean>>({});
  const [resultsMap, setResultsMap] = useState<Record<string, EndpointProbeResult[]>>({});
  const [renameTarget, setRenameTarget] = useState<HostProfile | null>(null);
  const [endpointModal, setEndpointModal] = useState<EndpointModalState | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftUrl, setDraftUrl] = useState('');
  const [draftError, setDraftError] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const probeHost = useCallback(
    async (profile: HostProfile, endpointsOverride?: HostEndpoint[], modeOverride?: RouteMode) => {
      const baseEndpoints = endpointsOverride ?? getProfileEndpoints(profile);
      const boot = getBootstrapEndpoints(profile.instanceId);
      const mergedBoot = boot.length > 0 ? mergeDiscoveredEndpoints(baseEndpoints, boot) : { endpoints: baseEndpoints, changed: false };
      let endpoints = mergedBoot.endpoints;
      const mode = modeOverride ?? normalizeRouteMode(profile.routeMode);
      const ledger = getHealthLedger?.(profile.instanceId);
      // Manual user probe ignores suspension so cooled-down channels can be re-tested immediately.
      ledger?.resetSuspension();
      setProbingHostMap(prev => ({ ...prev, [profile.instanceId]: true }));
      try {
        const token = (await loadDeviceToken(profile.instanceId).catch(() => null)) || '';
        const results = await probeAllEndpoints(
          { ...profile, endpoints },
          token,
          6000,
          ledger ? { ledger, respectSuspend: false } : undefined,
        );
        ledger?.markRanked();
        setResultsMap(prev => ({ ...prev, [profile.instanceId]: results }));
        const best = pickBestEndpoint(endpoints, results, mode, profile.baseUrl, ledger);

        // If any channel is reachable, pull live host-managed routes immediately (zero phone setup).
        let changed = mergedBoot.changed;
        if (best && token) {
          try {
            const info = await new DshBridgeClient({
              baseUrl: best.url,
              routePrefix: profile.routePrefix,
              deviceToken: token,
            }).instance();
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

        if (changed || (best && (best.url !== profile.baseUrl || best.endpointId !== profile.activeEndpointId))) {
          onUpdateHostNetwork(profile.instanceId, {
            endpoints,
            ...(best ? { baseUrl: best.url, activeEndpointId: best.endpointId } : {}),
          });
        }
      } finally {
        setProbingHostMap(prev => ({ ...prev, [profile.instanceId]: false }));
      }
    },
    [onUpdateHostNetwork],
  );

  const probeOneEndpoint = useCallback(
    async (profile: HostProfile, ep: HostEndpoint) => {
      if (!ep.enabled) return;
      const key = `${profile.instanceId}:${ep.id}`;
      const ledger = getHealthLedger?.(profile.instanceId);
      ledger?.resetSuspension(ep.url);
      setProbingEpMap(prev => ({ ...prev, [key]: true }));
      try {
        const token = (await loadDeviceToken(profile.instanceId).catch(() => null)) || '';
        const single = await probeSingleEndpoint(
          profile.routePrefix,
          ep,
          token,
          ledger ? Math.max(6000, ledger.getBudgets(ep.url).probeMs) : 6000,
        );
        if (ledger) {
          if (single.ok) ledger.noteSuccess(ep.url, single.latencyMs, ep.url === profile.baseUrl);
          else ledger.noteFailure(ep.url, { kind: inferRouteKind(ep.url), error: single.error, isActive: false });
        }
        setResultsMap(prev => {
          const cur = prev[profile.instanceId] || [];
          const next = [...cur.filter(r => r.endpointId !== ep.id), single];
          return { ...prev, [profile.instanceId]: next };
        });
        const endpoints = getProfileEndpoints(profile);
        const mode = normalizeRouteMode(profile.routeMode);
        const mergedResults = [
          ...(resultsMap[profile.instanceId] || []).filter(r => r.endpointId !== ep.id),
          single,
        ];
        const best = pickBestEndpoint(endpoints, mergedResults, mode, profile.baseUrl);
        if (best && (best.url !== profile.baseUrl || best.endpointId !== profile.activeEndpointId)) {
          onUpdateHostNetwork(profile.instanceId, {
            baseUrl: best.url,
            activeEndpointId: best.endpointId,
          });
        }
      } finally {
        setProbingEpMap(prev => ({ ...prev, [key]: false }));
      }
    },
    [onUpdateHostNetwork, resultsMap],
  );

  const probeAll = useCallback(async () => {
    await Promise.all(profiles.map(p => probeHost(p)));
  }, [probeHost, profiles]);

  useEffect(() => {
    void probeAll();
    // Only auto-probe once on mount to avoid looping whenever a route updates baseUrl.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleModeChange = (profile: HostProfile, mode: RouteMode) => {
    const endpoints = getProfileEndpoints(profile);
    const results = resultsMap[profile.instanceId] || [];
    const best = pickBestEndpoint(endpoints, results, mode, profile.baseUrl);
    onUpdateHostNetwork(profile.instanceId, {
      routeMode: mode,
      endpoints,
      ...(best ? { baseUrl: best.url, activeEndpointId: best.endpointId } : {}),
    });
    if (results.length === 0) {
      void probeHost(profile, endpoints, mode);
    }
  };

  const handleReorder = (profile: HostProfile, index: number, direction: 'up' | 'down' | 'top') => {
    const endpoints = getProfileEndpoints(profile);
    const next = moveEndpoint(endpoints, index, direction);
    if (next === endpoints) return;
    const results = resultsMap[profile.instanceId] || [];
    const mode = normalizeRouteMode(profile.routeMode);
    const best = pickBestEndpoint(next, results, mode, profile.baseUrl);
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
      Alert.alert('至少保留一条通道', '请先启用或添加另一条可用通道，再停用当前通道。');
      return;
    }
    const next = endpoints.map(e => (e.id === epId ? { ...e, enabled: !e.enabled } : e));
    const results = (resultsMap[profile.instanceId] || []).map(r =>
      r.endpointId === epId && target.enabled ? { ...r, ok: false, skipped: true } : r,
    );
    setResultsMap(prev => ({ ...prev, [profile.instanceId]: results }));
    const mode = normalizeRouteMode(profile.routeMode);
    const best = pickBestEndpoint(next, results, mode, profile.baseUrl);
    onUpdateHostNetwork(profile.instanceId, {
      endpoints: next,
      ...(best ? { baseUrl: best.url, activeEndpointId: best.endpointId } : {}),
    });
    if (!target.enabled) {
      const updated = next.find(e => e.id === epId);
      if (updated) void probeOneEndpoint({ ...profile, endpoints: next }, updated);
    }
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

    setEndpointModal(null);
    onUpdateHostNetwork(profile.instanceId, {
      endpoints: next,
      activeEndpointId: nextActiveId,
      baseUrl: nextBaseUrl,
    });
    void probeHost({ ...profile, endpoints: next, baseUrl: nextBaseUrl }, next);
  };

  const handleDeleteEndpoint = () => {
    if (!endpointModal?.editing) return;
    const { profile, editing } = endpointModal;
    const endpoints = getProfileEndpoints(profile);
    if (endpoints.length <= 1) {
      Alert.alert('无法删除', '每台服务器至少需要保留一条连接通道。');
      return;
    }
    Alert.alert('删除连接通道', `确定删除「${editing.label}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          const next = endpoints.filter(e => e.id !== editing.id);
          // Guarantee at least one remaining endpoint is enabled.
          if (!next.some(e => e.enabled) && next.length > 0) {
            next[0] = { ...next[0], enabled: true };
          }
          const remainingResults = (resultsMap[profile.instanceId] || []).filter(
            r => r.endpointId !== editing.id,
          );
          setResultsMap(prev => ({ ...prev, [profile.instanceId]: remainingResults }));
          const mode = normalizeRouteMode(profile.routeMode);
          const best = pickBestEndpoint(next, remainingResults, mode, profile.baseUrl);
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
        },
      },
    ]);
  };

  const copyAddress = (profile: HostProfile) => {
    void Clipboard.setStringAsync(profile.baseUrl);
    setCopiedId(profile.instanceId);
    setTimeout(() => setCopiedId(null), 1500);
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 12 }}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>连接与服务器</Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity onPress={() => void probeAll()}>
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>一键测速</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={{ padding: 14, paddingBottom: 44, gap: 14 }}>
        {profiles.map((p, hostIdx) => {
          const isActive = p.instanceId === activeProfile.instanceId;
          const endpoints = getProfileEndpoints(p);
          const mode = normalizeRouteMode(p.routeMode);
          const results = resultsMap[p.instanceId] || [];
          const probing = Boolean(probingHostMap[p.instanceId]);
          const activeEp = endpoints.find(e => e.id === p.activeEndpointId || e.url === p.baseUrl);
          const activeResult = activeEp
            ? results.find(r => r.endpointId === activeEp.id)
            : results.find(r => r.url === p.baseUrl);
          const ledger = getHealthLedger?.(p.instanceId);
          const healthSnap = ledger?.getSnapshot();
          const fastestOk = results
            .filter(r => r.ok && !r.skipped)
            .sort((a, b) => a.latencyMs - b.latencyMs)[0];

          return (
            <View
              key={p.instanceId}
              style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
            >
              {/* Host Header */}
              <View style={styles.cardHead}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text
                      style={{ color: theme.text, fontSize: 16.5, fontWeight: '700' }}
                      numberOfLines={1}
                    >
                      {p.label}
                    </Text>
                    {isActive ? (
                      <View style={[styles.badge, { backgroundColor: theme.accentSoft }]}>
                        <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '700' }}>
                          当前
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }} numberOfLines={1}>
                    当前通道：{activeEp?.label || '默认'} · {p.baseUrl}
                  </Text>
                </View>
                {probing ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : activeResult?.ok ? (
                  <View style={[styles.statusPill, { backgroundColor: theme.successSoft }]}>
                    <Text style={{ color: theme.success, fontSize: 12, fontWeight: '700' }}>
                      {activeResult.latencyMs}ms
                    </Text>
                  </View>
                ) : results.some(r => !r.skipped) ? (
                  <View style={[styles.statusPill, { backgroundColor: theme.dangerSoft }]}>
                    <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>离线</Text>
                  </View>
                ) : null}
              </View>

              {/* Two-Mode Selector */}
              <View style={[styles.modeRow, { backgroundColor: theme.surfaceAlt }]}>
                {(
                  [
                    { value: 'auto', label: '自动模式' },
                    { value: 'manual', label: '手动排序' },
                  ] as const
                ).map(opt => {
                  const selected = mode === opt.value;
                  return (
                    <TouchableOpacity
                      key={opt.value}
                      style={[
                        styles.modePill,
                        selected && { backgroundColor: theme.elevated },
                      ]}
                      onPress={() => handleModeChange(p, opt.value)}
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
              <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 6, paddingHorizontal: 2 }}>
                {mode === 'auto'
                  ? '并发检测所有已启用通道，自动切换到延迟最低的可用连接'
                  : '严格按下方 #1 → #2 → #3 优先级连接，失效时自动切换下一个'}
              </Text>
              {healthSnap?.lastSwitch ? (
                <Text
                  style={{ color: theme.accent, fontSize: 11, marginTop: 4, paddingHorizontal: 2 }}
                  numberOfLines={1}
                >
                  最近切换：{healthSnap.lastSwitch.reason}
                </Text>
              ) : null}

              {/* Dynamic Channel List */}
              <View style={[styles.routeList, { borderTopColor: theme.divider }]}>
                {endpoints.map((ep, idx) => {
                  const probe = results.find(r => r.endpointId === ep.id);
                  const epProbing = Boolean(probingEpMap[`${p.instanceId}:${ep.id}`]) || (probing && ep.enabled);
                  const isCurrent = p.baseUrl === ep.url;
                  const isFastest = Boolean(fastestOk && fastestOk.endpointId === ep.id && ep.enabled);
                  const healthSummary = formatHealthSummary(healthSnap?.entries[ep.url]);

                  return (
                    <View
                      key={ep.id}
                      style={[
                        styles.routeCard,
                        {
                          borderBottomColor: theme.divider,
                          opacity: ep.enabled ? 1 : 0.55,
                        },
                      ]}
                    >
                      <View style={styles.routeTop}>
                        <View
                          style={[
                            styles.priorityBadge,
                            {
                              backgroundColor:
                                mode === 'manual' && ep.enabled
                                  ? idx === 0
                                    ? theme.accentSoft
                                    : theme.surfaceAlt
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
                                <Text style={{ color: theme.success, fontSize: 10, fontWeight: '700' }}>
                                  使用中
                                </Text>
                              </View>
                            ) : null}
                            {isFastest && !isCurrent ? (
                              <View style={[styles.miniTag, { backgroundColor: theme.accentSoft }]}>
                                <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '700' }}>
                                  最快
                                </Text>
                              </View>
                            ) : null}
                            {!ep.enabled ? (
                              <View style={[styles.miniTag, { backgroundColor: theme.surfaceAlt }]}>
                                <Text style={{ color: theme.textMuted, fontSize: 10, fontWeight: '600' }}>
                                  已停用
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          <Text
                            style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 2 }}
                            numberOfLines={1}
                          >
                            {ep.url}
                          </Text>
                          {healthSummary ? (
                            <Text
                              style={{ color: theme.textMuted, fontSize: 10.5, marginTop: 2, opacity: 0.85 }}
                              numberOfLines={1}
                            >
                              {healthSummary}
                            </Text>
                          ) : null}
                        </View>

                        <View style={{ alignItems: 'flex-end', minWidth: 56 }}>
                          {!ep.enabled ? (
                            <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>跳过</Text>
                          ) : epProbing ? (
                            <ActivityIndicator size="small" color={theme.accent} />
                          ) : probe?.ok ? (
                            <Text style={{ color: theme.success, fontSize: 12.5, fontWeight: '700' }}>
                              {probe.latencyMs}ms
                            </Text>
                          ) : probe ? (
                            <Text style={{ color: theme.danger, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>
                              {probe.error === '连接超时' || probe.error === '需重新配对' ? probe.error : '不可达'}
                            </Text>
                          ) : (
                            <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>待测速</Text>
                          )}
                        </View>
                      </View>

                      {/* Channel Action Bar */}
                      <View style={styles.routeActions}>
                        {mode === 'manual' ? (
                          <View style={styles.reorderGroup}>
                            <TouchableOpacity
                              style={[
                                styles.chipBtn,
                                {
                                  backgroundColor: theme.surfaceAlt,
                                  opacity: idx === 0 ? 0.35 : 1,
                                },
                              ]}
                              disabled={idx === 0}
                              onPress={() => handleReorder(p, idx, 'up')}
                            >
                              <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }}>
                                ↑ 上移
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[
                                styles.chipBtn,
                                {
                                  backgroundColor: theme.surfaceAlt,
                                  opacity: idx === endpoints.length - 1 ? 0.35 : 1,
                                },
                              ]}
                              disabled={idx === endpoints.length - 1}
                              onPress={() => handleReorder(p, idx, 'down')}
                            >
                              <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }}>
                                ↓ 下移
                              </Text>
                            </TouchableOpacity>
                            {idx > 0 ? (
                              <TouchableOpacity
                                style={[styles.chipBtn, { backgroundColor: theme.accentSoft }]}
                                onPress={() => handleReorder(p, idx, 'top')}
                              >
                                <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '600' }}>
                                  置顶
                                </Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>
                        ) : (
                          <View />
                        )}

                        <View style={styles.reorderGroup}>
                          {ep.enabled ? (
                            <TouchableOpacity
                              style={[styles.chipBtn, { backgroundColor: theme.surfaceAlt }]}
                              onPress={() => void probeOneEndpoint(p, ep)}
                            >
                              <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>测速</Text>
                            </TouchableOpacity>
                          ) : null}
                          <TouchableOpacity
                            style={[styles.chipBtn, { backgroundColor: theme.surfaceAlt }]}
                            onPress={() => handleToggleEnabled(p, ep.id)}
                          >
                            <Text
                              style={{
                                color: ep.enabled ? theme.textSecondary : theme.success,
                                fontSize: 11.5,
                              }}
                            >
                              {ep.enabled ? '停用' : '启用'}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.chipBtn, { backgroundColor: theme.surfaceAlt }]}
                            onPress={() => openEditModal(p, ep)}
                          >
                            <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '600' }}>
                              编辑
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    </View>
                  );
                })}

                <TouchableOpacity
                  style={[styles.addChannelBtn, { borderColor: theme.border }]}
                  onPress={() => openAddModal(p)}
                >
                  <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                    + 添加连接通道
                  </Text>
                </TouchableOpacity>
              </View>

              {/* Host Actions */}
              <View style={styles.actions}>
                {!isActive ? (
                  <TouchableOpacity
                    style={[styles.btn, { backgroundColor: theme.accent }]}
                    onPress={() => onSelectHost(p.instanceId)}
                  >
                    <Text style={{ color: theme.accentText, fontSize: 12.5, fontWeight: '700' }}>
                      切换为当前
                    </Text>
                  </TouchableOpacity>
                ) : null}
                {profiles.length > 1 && onReorderHosts ? (
                  <>
                    <TouchableOpacity
                      style={[
                        styles.btn,
                        { backgroundColor: theme.surfaceAlt, opacity: hostIdx === 0 ? 0.35 : 1 },
                      ]}
                      disabled={hostIdx === 0}
                      onPress={() => onReorderHosts(hostIdx, hostIdx - 1)}
                    >
                      <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>↑ 上移</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.btn,
                        {
                          backgroundColor: theme.surfaceAlt,
                          opacity: hostIdx === profiles.length - 1 ? 0.35 : 1,
                        },
                      ]}
                      disabled={hostIdx === profiles.length - 1}
                      onPress={() => onReorderHosts(hostIdx, hostIdx + 1)}
                    >
                      <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>↓ 下移</Text>
                    </TouchableOpacity>
                  </>
                ) : null}
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: theme.surfaceAlt }]}
                  onPress={() => setRenameTarget(p)}
                >
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>重命名</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: theme.surfaceAlt }]}
                  onPress={() => copyAddress(p)}
                >
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
                    {copiedId === p.instanceId ? '已复制' : '复制地址'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.btn, { backgroundColor: theme.dangerSoft }]}
                  onPress={() =>
                    Alert.alert('解绑设备', `确定解绑「${p.label}」吗？`, [
                      { text: '取消', style: 'cancel' },
                      { text: '解绑', style: 'destructive', onPress: () => onRevokeHost(p) },
                    ])
                  }
                >
                  <Text style={{ color: theme.danger, fontSize: 12.5, fontWeight: '600' }}>解绑</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })}

        <TouchableOpacity
          style={[styles.addBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
          onPress={onAddHost}
        >
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>
            + 配对新服务器 / DSH 实例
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

      {/* Dual-field Modal for Adding / Editing Custom Connection Channels */}
      <Modal
        visible={Boolean(endpointModal)}
        transparent
        animationType="fade"
        onRequestClose={() => setEndpointModal(null)}
      >
        <View style={[styles.modalBackdrop, { backgroundColor: theme.overlay }]}>
          <View
            style={[
              styles.modalCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Text style={{ color: theme.text, fontSize: 16.5, fontWeight: '700' }}>
              {endpointModal?.editing ? '编辑连接通道' : '添加连接通道'}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4, marginBottom: 14 }}>
              名称可自由填写，支持局域网、虚拟组网、服务器中转、公网隧道等任意地址
            </Text>

            <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>通道名称（可选）</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
              ]}
              value={draftLabel}
              onChangeText={setDraftLabel}
              placeholder="例如：家里 Wi-Fi、公司组网、备用中转"
              placeholderTextColor={theme.textMuted}
            />

            <Text style={[styles.fieldLabel, { color: theme.textSecondary, marginTop: 12 }]}>
              连接地址
            </Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
              ]}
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

            {draftError ? (
              <Text style={{ color: theme.danger, fontSize: 12, marginTop: 8 }}>{draftError}</Text>
            ) : null}

            <View style={styles.modalFooter}>
              {endpointModal?.editing ? (
                <TouchableOpacity
                  onPress={handleDeleteEndpoint}
                  style={[styles.modalBtn, { backgroundColor: theme.dangerSoft }]}
                >
                  <Text style={{ color: theme.danger, fontSize: 13.5, fontWeight: '600' }}>
                    删除
                  </Text>
                </TouchableOpacity>
              ) : (
                <View />
              )}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <TouchableOpacity
                  onPress={() => setEndpointModal(null)}
                  style={styles.modalBtn}
                >
                  <Text style={{ color: theme.textMuted, fontSize: 14 }}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={handleSaveEndpoint}
                  style={[styles.modalBtn, { backgroundColor: theme.accent }]}
                >
                  <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '700' }}>
                    保存
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 48,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: '700' },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  badge: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  statusPill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
  miniTag: { borderRadius: 5, paddingHorizontal: 5, paddingVertical: 1.5 },
  modeRow: {
    flexDirection: 'row',
    gap: 4,
    padding: 3,
    borderRadius: 10,
    marginTop: 12,
  },
  modePill: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 8,
  },
  routeList: {
    marginTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  routeCard: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  routeTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  priorityBadge: {
    width: 28,
    height: 24,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  routeActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingLeft: 37,
  },
  reorderGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chipBtn: {
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  addChannelBtn: {
    marginTop: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 10,
    paddingVertical: 9,
    alignItems: 'center',
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  btn: { borderRadius: 9, paddingHorizontal: 12, paddingVertical: 7 },
  addBtn: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 18,
  },
  modalCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 18,
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14.5,
  },
  modalFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 18,
  },
  modalBtn: {
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
});
