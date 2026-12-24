import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Linking, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import * as Font from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import {
  DshBridgeClient,
  endpointsFromHostRoutes,
  getProfileEndpoints,
  inferRouteKind,
  mergeDiscoveredEndpoints,
  normalizeRouteMode,
  parsePairingInvite,
  pickBestEndpoint,
  probeAllEndpoints,
} from './src/core/client.ts';
import { ChannelHealthLedger, shouldRerankChannels } from './src/core/channelHealth.ts';
import { DEFAULT_NOTIFICATION_SETTINGS, NotificationDeduplicator } from './src/core/notifications.ts';
import { getSessionTitle } from './src/core/sync.ts';
import { DEFAULT_APP_PREFERENCES, reorderProfiles } from './src/core/storage.ts';
import type {
  AppPreferences,
  BookmarkItem,
  HostEndpoint,
  HostProfile,
  HostRoutes,
  ModelSelection,
  NoteItem,
  NotificationSettings,
  ParsedPairingInvite,
  RouteKind,
  RouteMode,
  SessionSummary,
  ThemeMode,
} from './src/core/types.ts';
import { getTheme } from './src/theme.ts';
import {
  deleteDeviceToken,
  generateUuid,
  loadActiveInstanceId,
  loadBookmarks,
  loadDeviceToken,
  loadDrawerCache,
  loadLastChat,
  loadNotes,
  loadNotificationSettings,
  loadPreferences,
  loadProfiles,
  loadTheme,
  saveActiveInstanceId,
  saveBookmarks,
  saveDeviceToken,
  saveDrawerCache,
  saveLastChat,
  saveNotes,
  saveNotificationSettings,
  savePreferences,
  saveProfiles,
  saveTheme,
} from './src/services/secureStore.ts';
import {
  configureAndroidNotificationChannels,
  getInitialNotificationTap,
  presentLocalNotification,
  setBackgroundMonitorRunning,
  subscribeNotificationTap,
} from './src/services/notifications.ts';
import { PairingScreen } from './src/screens/PairingScreen.tsx';
import { SessionsScreen } from './src/screens/SessionsScreen.tsx';
import { ChatScreen } from './src/screens/ChatScreen.tsx';
import { TerminalScreen } from './src/screens/TerminalScreen.tsx';
import { SettingsScreen } from './src/screens/SettingsScreen.tsx';
import { FilesScreen } from './src/screens/FilesScreen.tsx';
import { BookmarksScreen } from './src/screens/BookmarksScreen.tsx';
import { DevicesScreen } from './src/screens/DevicesScreen.tsx';
import { NotesScreen } from './src/screens/NotesScreen.tsx';
import { StatsScreen } from './src/screens/StatsScreen.tsx';
import { BrowserScreen } from './src/screens/BrowserScreen.tsx';
import type { DrawerCacheData } from './src/components/DrawerModal.tsx';
import type { ProviderModels } from './src/core/types.ts';

type Route =
  | { name: 'pairing' }
  | { name: 'sessions' }
  | { name: 'chat'; session: SessionSummary; initialModel?: ModelSelection }
  | { name: 'terminal'; session: SessionSummary }
  | { name: 'files'; session: SessionSummary }
  | { name: 'bookmarks'; returnSession?: SessionSummary }
  | { name: 'devices' }
  | { name: 'notes' }
  | { name: 'stats' }
  | { name: 'browser'; initialUrl?: string }
  | { name: 'settings' };

export default function App() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppShell />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function AppShell() {
  const insets = useSafeAreaInsets();
  const [booting, setBooting] = useState(true);
  const [themeMode, setThemeMode] = useState<ThemeMode>('dark');
  const [profiles, setProfiles] = useState<HostProfile[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(null);
  const [activeToken, setActiveToken] = useState<string>('');
  const [pendingInvite, setPendingInvite] = useState<ParsedPairingInvite | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS,
  );
  const [preferences, setPreferences] = useState<AppPreferences>(DEFAULT_APP_PREFERENCES);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [route, setRoute] = useState<Route>({ name: 'pairing' });
  const [lastSession, setLastSession] = useState<SessionSummary | null>(null);
  const [drawerCaches, setDrawerCaches] = useState<Record<string, DrawerCacheData>>({});
  const sessionsRevRef = React.useRef<string>('');
  const workspacesRevRef = React.useRef<string>('');
  const EMPTY_DRAWER_CACHE: DrawerCacheData = useMemo(
    () => ({ sessions: [], workspaces: [], archivedIds: [], pinnedIds: [], pingMs: null, online: null, loaded: false }),
    [],
  );
  const healthLedgersRef = React.useRef<Map<string, ChannelHealthLedger>>(new Map());
  const failoverInFlightRef = React.useRef<Set<string>>(new Set());
  const getHealthLedger = useCallback((instanceId: string): ChannelHealthLedger => {
    let ledger = healthLedgersRef.current.get(instanceId);
    if (!ledger) {
      ledger = new ChannelHealthLedger();
      healthLedgersRef.current.set(instanceId, ledger);
    }
    return ledger;
  }, []);
  const [cachedProviders, setCachedProviders] = useState<ProviderModels[]>([]);
  const [cachedDefaultModel, setCachedDefaultModel] = useState<ModelSelection | null>(null);
  const notificationDedupRef = React.useRef(new NotificationDeduplicator(5_000));
  const prevRunningSessionsRef = React.useRef<Record<string, boolean>>({});
  const handledNotifTapIdsRef = React.useRef<Set<string>>(new Set());
  const drawerCachesRef = React.useRef<Record<string, DrawerCacheData>>({});
  drawerCachesRef.current = drawerCaches;
  const appStateRef = React.useRef(AppState.currentState);

  const theme = useMemo(() => getTheme(themeMode), [themeMode]);

  const activeProfile = useMemo(
    () => profiles.find(p => p.instanceId === activeInstanceId) ?? profiles[0] ?? null,
    [activeInstanceId, profiles],
  );

  const handleUpdateHostNetwork = useCallback(
    (
      instanceId: string,
      patch: {
        endpoints?: HostEndpoint[];
        activeEndpointId?: string;
        routes?: HostRoutes;
        routeMode?: RouteMode;
        baseUrl?: string;
        activeRoute?: RouteKind;
      },
    ) => {
      setProfiles(prev => {
        const next = prev.map(p => (p.instanceId === instanceId ? { ...p, ...patch } : p));
        void saveProfiles(next);
        return next;
      });
    },
    [],
  );

  const runFailoverProbe = useCallback(
    async (profile: HostProfile, token: string, reason: string, respectSuspend = true) => {
      if (failoverInFlightRef.current.has(profile.instanceId)) return;
      failoverInFlightRef.current.add(profile.instanceId);
      try {
        const ledger = getHealthLedger(profile.instanceId);
        const mode = normalizeRouteMode(profile.routeMode);
        const endpoints = getProfileEndpoints(profile);
        const results = await probeAllEndpoints(
          { ...profile, endpoints },
          token,
          6000,
          { ledger, respectSuspend },
        );
        ledger.markRanked();
        const best = pickBestEndpoint(endpoints, results, mode, profile.baseUrl, ledger);
        if (best && (best.url !== profile.baseUrl || best.endpointId !== profile.activeEndpointId)) {
          ledger.recordSwitch(profile.baseUrl, best.url, reason);
          handleUpdateHostNetwork(profile.instanceId, {
            baseUrl: best.url,
            activeEndpointId: best.endpointId,
            endpoints,
          });
        }
      } finally {
        failoverInFlightRef.current.delete(profile.instanceId);
      }
    },
    [getHealthLedger, handleUpdateHostNetwork],
  );

  const activeProfileRef = React.useRef<HostProfile | null>(null);
  activeProfileRef.current = activeProfile;
  const activeInstanceKey = activeProfile?.instanceId ?? '';
  const activeBaseUrlKey = activeProfile?.baseUrl ?? '';
  const activeRoutePrefixKey = activeProfile?.routePrefix ?? '';

  const client = useMemo(() => {
    if (!activeInstanceKey || !activeBaseUrlKey || !activeToken) return null;
    const ledger = getHealthLedger(activeInstanceKey);
    return new DshBridgeClient({
      baseUrl: activeBaseUrlKey,
      routePrefix: activeRoutePrefixKey || undefined,
      deviceToken: activeToken,
      getBudgets: url => ledger.getBudgets(url),
      onNetworkResult: ev => {
        if (ev.ok) {
          ledger.noteSuccess(ev.baseUrl, ev.latencyMs, true);
        } else {
          const outcome = ledger.noteFailure(ev.baseUrl, {
            kind: inferRouteKind(ev.baseUrl),
            error: ev.error,
            isActive: true,
          });
          const latestProfile = activeProfileRef.current;
          if (outcome.shouldRerace && latestProfile) {
            void runFailoverProbe(latestProfile, activeToken, ev.error || '当前通道连续失败', true);
          }
        }
      },
    });
  }, [activeInstanceKey, activeBaseUrlKey, activeRoutePrefixKey, activeToken, getHealthLedger, runFailoverProbe]);

  const refreshHostDrawerCache = useCallback(
    async (instanceId: string) => {
      const targetProfile = profiles.find(p => p.instanceId === instanceId);
      if (!targetProfile) return;
      const isCurrentActive = instanceId === activeProfile?.instanceId;
      const token = isCurrentActive ? activeToken : ((await loadDeviceToken(instanceId).catch(() => null)) || '');
      if (!token) return;
      const ledger = getHealthLedger(instanceId);
      const targetClient = isCurrentActive && client
        ? client
        : new DshBridgeClient({
            baseUrl: targetProfile.baseUrl,
            routePrefix: targetProfile.routePrefix,
            deviceToken: token,
            getBudgets: url => ledger.getBudgets(url),
          });
      const [sRes, wRes, pRes] = await Promise.allSettled([
        targetClient.sessions(undefined, isCurrentActive ? sessionsRevRef.current || undefined : undefined),
        targetClient.workspaces(undefined, isCurrentActive ? workspacesRevRef.current || undefined : undefined),
        targetClient.ping(5000),
      ]);
      let changed = false;
      if (isCurrentActive) {
        if (sRes.status === 'fulfilled' && sRes.value.revision) {
          sessionsRevRef.current = sRes.value.revision;
          if (!sRes.value.unchanged) changed = true;
        }
        if (wRes.status === 'fulfilled' && wRes.value.revision) {
          workspacesRevRef.current = wRes.value.revision;
          if (!wRes.value.unchanged) changed = true;
        }
      } else {
        if (sRes.status === 'fulfilled' && Array.isArray(sRes.value.items)) changed = true;
        if (wRes.status === 'fulfilled' && Array.isArray(wRes.value.items)) changed = true;
      }
      if (!isCurrentActive && pRes.status === 'fulfilled' && !pRes.value.ok) {
        void runFailoverProbe(targetProfile, token, '副设备当前通道不可达，已自动故障转移', false);
      }
      setDrawerCaches(allPrev => {
        const prev = allPrev[instanceId] ?? EMPTY_DRAWER_CACHE;
        const next: DrawerCacheData = {
          sessions:
            sRes.status === 'fulfilled' && !sRes.value.unchanged && Array.isArray(sRes.value.items)
              ? sRes.value.items
              : prev.sessions,
          workspaces:
            wRes.status === 'fulfilled' && !wRes.value.unchanged && Array.isArray(wRes.value.items)
              ? wRes.value.items
              : prev.workspaces,
          archivedIds:
            wRes.status === 'fulfilled' && !wRes.value.unchanged && Array.isArray(wRes.value.archivedSessionIds)
              ? wRes.value.archivedSessionIds
              : prev.archivedIds,
          pinnedIds:
            wRes.status === 'fulfilled' && !wRes.value.unchanged && Array.isArray(wRes.value.pinnedSessionIds)
              ? wRes.value.pinnedSessionIds
              : prev.pinnedIds,
          pingMs:
            pRes.status === 'fulfilled' && pRes.value.ok
              ? (pRes.value.latencyMs ?? prev.pingMs)
              : prev.pingMs,
          online: pRes.status === 'fulfilled' ? pRes.value.ok : prev.online,
          loaded: true,
        };
        if (changed) {
          void saveDrawerCache(instanceId, {
            sessions: next.sessions,
            workspaces: next.workspaces,
            archivedIds: next.archivedIds,
            pinnedIds: next.pinnedIds,
          });
        }
        return { ...allPrev, [instanceId]: next };
      });
    },
    [EMPTY_DRAWER_CACHE, activeProfile?.instanceId, activeToken, client, getHealthLedger, profiles, runFailoverProbe],
  );

  const refreshDrawerCache = useCallback(async () => {
    await Promise.allSettled(profiles.map(p => refreshHostDrawerCache(p.instanceId)));
  }, [profiles, refreshHostDrawerCache]);

  const drawerCache = useMemo(
    () => (activeProfile ? drawerCaches[activeProfile.instanceId] ?? EMPTY_DRAWER_CACHE : EMPTY_DRAWER_CACHE),
    [EMPTY_DRAWER_CACHE, activeProfile, drawerCaches],
  );

  useEffect(() => {
    if (profiles.length === 0) return;
    let cancelled = false;
    for (const p of profiles) {
      const id = p.instanceId;
      void loadDrawerCache(id).then(persisted => {
        if (cancelled || !persisted) return;
        setDrawerCaches(prev => {
          if (prev[id]?.loaded) return prev;
          return {
            ...prev,
            [id]: {
              sessions: persisted.sessions,
              workspaces: persisted.workspaces,
              archivedIds: persisted.archivedIds,
              pinnedIds: persisted.pinnedIds,
              pingMs: prev[id]?.pingMs ?? null,
              online: prev[id]?.online ?? null,
              loaded: true,
            },
          };
        });
      });
    }
    return () => {
      cancelled = true;
    };
  }, [profiles]);

  useEffect(() => {
    if (!client || !activeProfile) return;
    let cancelled = false;
    const instanceId = activeProfile.instanceId;
    // Hydrate persistent cache first (0ms instant session list even on cold start).
    void loadDrawerCache(instanceId).then(persisted => {
      if (cancelled || !persisted) return;
      setDrawerCaches(allPrev => {
        const prev = allPrev[instanceId] ?? EMPTY_DRAWER_CACHE;
        if (prev.loaded && prev.sessions.length > 0) return allPrev;
        return {
          ...allPrev,
          [instanceId]: {
            sessions: persisted.sessions,
            workspaces: persisted.workspaces,
            archivedIds: persisted.archivedIds,
            pinnedIds: persisted.pinnedIds,
            pingMs: prev.pingMs,
            online: prev.online,
            loaded: true,
          },
        };
      });
    });
    void refreshDrawerCache();
    void client
      .models()
      .then(res => {
        if (!cancelled) {
          setCachedProviders(res.providers || []);
          setCachedDefaultModel(res.defaultSelection || null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeProfile, client, refreshDrawerCache]);

  // Keep the 2-panel Chat + Drawer experience seamless: if we are on the legacy 'sessions'
  // route and have any session in cache, immediately enter the latest chat.
  useEffect(() => {
    if (route.name !== 'sessions' || !activeProfile || !client) return;
    if (drawerCache.sessions.length > 0) {
      const archived = new Set(drawerCache.archivedIds);
      const latest =
        drawerCache.sessions.find(s => !archived.has(s.sessionId)) ?? drawerCache.sessions[0];
      if (latest) {
        setLastSession(latest);
        setRoute({ name: 'chat', session: latest });
      }
    }
  }, [activeProfile, client, drawerCache.archivedIds, drawerCache.sessions, route.name]);

  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      const [
        loadedProfiles,
        loadedActiveId,
        loadedNotifs,
        loadedTheme,
        loadedPrefs,
        loadedLastChat,
        loadedBookmarks,
        loadedNotes,
        initialUrl,
      ] = await Promise.all([
        loadProfiles(),
        loadActiveInstanceId(),
        loadNotificationSettings(),
        loadTheme(),
        loadPreferences(),
        loadLastChat(),
        loadBookmarks(),
        loadNotes(),
        Linking.getInitialURL().catch(() => null),
        Font.loadAsync(Ionicons.font).catch(() => null),
      ]);
      if (!mounted) return;
      setThemeMode(loadedTheme);
      setNotificationSettings(loadedNotifs);
      setPreferences(loadedPrefs);
      setBookmarks(loadedBookmarks);
      setNotes(loadedNotes);
      setProfiles(loadedProfiles);

      const invite = initialUrl ? parsePairingInvite(initialUrl) : null;
      if (invite) {
        setPendingInvite(invite);
      }

      const target =
        loadedProfiles.find(p => p.instanceId === loadedActiveId) ?? loadedProfiles[0] ?? null;
      if (target) {
        const token = (await loadDeviceToken(target.instanceId)) || '';
        if (!mounted) return;
        setActiveInstanceId(target.instanceId);
        setActiveToken(token);
        if (invite) {
          setRoute({ name: 'pairing' });
        } else if (!token) {
          setRoute({ name: 'pairing' });
        } else if (
          loadedPrefs.restoreLastChat &&
          loadedLastChat &&
          loadedLastChat.instanceId === target.instanceId
        ) {
          setRoute({
            name: 'chat',
            session: {
              sessionId: loadedLastChat.sessionId,
              title: loadedLastChat.title,
              cwd: loadedLastChat.cwd,
            },
          });
        } else {
          setRoute({ name: 'sessions' });
        }
      } else {
        setRoute({ name: 'pairing' });
      }
      setBooting(false);
      void configureAndroidNotificationChannels().catch(() => {});
    };
    void bootstrap();

    const sub = Linking.addEventListener('url', event => {
      const invite = parsePairingInvite(event.url);
      if (invite) {
        setPendingInvite(invite);
        setRoute({ name: 'pairing' });
      }
    });

    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  const openSessionFromNotification = useCallback(
    ({ instanceId, sessionId, responseId }: { instanceId: string; sessionId: string; responseId: string }) => {
      if (handledNotifTapIdsRef.current.has(responseId)) return;
      const match = profiles.find(p => p.instanceId === instanceId);
      if (!match) return;
      handledNotifTapIdsRef.current.add(responseId);
      void loadDeviceToken(match.instanceId).then(token => {
        if (!token) return;
        const cached = drawerCachesRef.current[match.instanceId]?.sessions.find(
          s => s.sessionId === sessionId,
        );
        const targetSession: SessionSummary = cached ?? { sessionId };
        setActiveInstanceId(match.instanceId);
        setActiveToken(token);
        void saveActiveInstanceId(match.instanceId);
        setLastSession(targetSession);
        setRoute({ name: 'chat', session: targetSession });
      });
    },
    [profiles],
  );

  useEffect(() => {
    if (profiles.length === 0) return;
    void getInitialNotificationTap().then(tap => {
      if (tap) openSessionFromNotification(tap);
    });
    return subscribeNotificationTap(openSessionFromNotification);
  }, [openSessionFromNotification, profiles.length]);

  // Sync Android Foreground Service with the "后台持续监听" toggle.
  useEffect(() => {
    if (booting) return;
    const shouldRun = Boolean(notificationSettings.backgroundMonitor && profiles.length > 0);
    void setBackgroundMonitorRunning(shouldRun);
  }, [booting, notificationSettings.backgroundMonitor, profiles.length]);

  // Detect running -> idle transitions across ALL paired devices and ALL sessions
  // (covers background sessions, secondary hosts, and non-chat routes like Settings/Terminal).
  useEffect(() => {
    const prev = prevRunningSessionsRef.current;
    const nextMap: Record<string, boolean> = {};
    const multiHost = profiles.length > 1;
    for (const host of profiles) {
      const cache = drawerCaches[host.instanceId];
      if (!cache) continue;
      const archived = new Set(cache.archivedIds);
      for (const s of cache.sessions) {
        if (archived.has(s.sessionId) || s.blank || s.origin === 'subagent' || s.parentSessionId) {
          continue;
        }
        const key = `${host.instanceId}:${s.sessionId}`;
        const isRunning = Boolean(s.running);
        nextMap[key] = isRunning;
        if (prev[key] === true && !isRunning) {
          const note = notificationDedupRef.current.evaluateSessionTransition(
            host.instanceId,
            s,
            true,
            notificationSettings,
            Date.now(),
            getSessionTitle(s),
            multiHost ? host.label : undefined,
          );
          if (note) {
            void presentLocalNotification(note).catch(err => {
              console.warn('[Notifications] global transition notification failed:', err);
            });
          }
        }
      }
    }
    prevRunningSessionsRef.current = nextMap;
  }, [drawerCaches, notificationSettings, profiles]);

  // Lightweight periodic session poll across all paired devices so background sessions,
  // non-chat routes, and backgroundMonitor mode reliably emit task completion notifications.
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      appStateRef.current = next;
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (booting || profiles.length === 0) return;
    const anyEnabled =
      notificationSettings.turnEnd || notificationSettings.approval || notificationSettings.question;
    if (!anyEnabled) return;
    const timer = setInterval(() => {
      const isForeground = appStateRef.current === 'active';
      if (!isForeground && !notificationSettings.backgroundMonitor) return;
      void refreshDrawerCache();
    }, 8_000);
    return () => clearInterval(timer);
  }, [booting, notificationSettings, profiles.length, refreshDrawerCache]);

  // Android hardware back button: navigate back through sub-screens instead of exiting the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route.name === 'settings') {
        if (lastSession) setRoute({ name: 'chat', session: lastSession });
        else setRoute({ name: 'sessions' });
        return true;
      }
      if (
        route.name === 'devices' ||
        route.name === 'notes' ||
        route.name === 'stats' ||
        route.name === 'browser'
      ) {
        setRoute({ name: 'settings' });
        return true;
      }
      if (route.name === 'terminal' || route.name === 'files') {
        setRoute({ name: 'chat', session: route.session });
        return true;
      }
      if (route.name === 'bookmarks') {
        if (route.returnSession) setRoute({ name: 'chat', session: route.returnSession });
        else setRoute({ name: 'settings' });
        return true;
      }
      if (route.name === 'pairing' && activeProfile && client) {
        setPendingInvite(null);
        if (lastSession) setRoute({ name: 'chat', session: lastSession });
        else setRoute({ name: 'sessions' });
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [activeProfile, client, lastSession, route]);

  const handleSelectHost = useCallback(async (instanceId: string) => {
    const token = (await loadDeviceToken(instanceId)) || '';
    setActiveInstanceId(instanceId);
    setActiveToken(token);
    await saveActiveInstanceId(instanceId);
    setRoute(token ? { name: 'sessions' } : { name: 'pairing' });
  }, []);

  const handlePaired = useCallback(
    async (profile: HostProfile, deviceToken: string) => {
      const next = [...profiles.filter(p => p.instanceId !== profile.instanceId), profile];
      setProfiles(next);
      setActiveInstanceId(profile.instanceId);
      setActiveToken(deviceToken);
      setPendingInvite(null);
      await Promise.all([
        saveProfiles(next),
        saveDeviceToken(profile.instanceId, deviceToken),
        saveActiveInstanceId(profile.instanceId),
      ]);
      setRoute({ name: 'sessions' });
    },
    [profiles],
  );

  const handleRenameHost = useCallback(
    (instanceId: string, label: string) => {
      setProfiles(prev => {
        const next = prev.map(p => (p.instanceId === instanceId ? { ...p, label } : p));
        void saveProfiles(next);
        return next;
      });
    },
    [],
  );

  const handleReorderHosts = useCallback((fromIndex: number, toIndex: number) => {
    setProfiles(prev => {
      const next = reorderProfiles(prev, fromIndex, toIndex);
      if (next === prev) return prev;
      void saveProfiles(next);
      return next;
    });
  }, []);

  // Auto-sync discovered endpoints (preserving user labels/order/enabled flags) and
  // select lowest-latency endpoint in 'auto' mode or failover in priority order in 'manual' mode.
  useEffect(() => {
    if (!activeProfile || !activeToken || !client) return;
    let cancelled = false;
    const targetId = activeProfile.instanceId;
    const mode = normalizeRouteMode(activeProfile.routeMode);
    const ledger = getHealthLedger(targetId);
    const currentEndpoints = getProfileEndpoints(activeProfile);

    const run = async () => {
      let workingEndpoints = currentEndpoints;
      let reachableCurrent = false;

      try {
        const info = await client.instance();
        reachableCurrent = true;
        if (cancelled) return;
        if (info.routes) {
          const discovered = endpointsFromHostRoutes(info.routes);
          const merged = mergeDiscoveredEndpoints(workingEndpoints, discovered);
          if (merged.changed) {
            workingEndpoints = merged.endpoints;
            handleUpdateHostNetwork(targetId, { endpoints: workingEndpoints, routes: info.routes });
          }
        }
      } catch {
        reachableCurrent = false;
      }

      if (cancelled) return;
      if (mode === 'manual' && reachableCurrent) return;

      const results = await probeAllEndpoints(
        { ...activeProfile, endpoints: workingEndpoints },
        activeToken,
        6000,
        { ledger, respectSuspend: reachableCurrent },
      );
      ledger.markRanked();
      if (cancelled) return;
      const best = pickBestEndpoint(workingEndpoints, results, mode, activeProfile.baseUrl, ledger);
      if (best && (best.url !== activeProfile.baseUrl || best.endpointId !== activeProfile.activeEndpointId)) {
        ledger.recordSwitch(
          activeProfile.baseUrl,
          best.url,
          reachableCurrent ? '自动切换至更低延迟通道' : '当前通道不可达，已自动故障转移',
        );
        handleUpdateHostNetwork(targetId, {
          baseUrl: best.url,
          activeEndpointId: best.endpointId,
          endpoints: workingEndpoints,
        });
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [activeProfile?.instanceId, activeProfile?.baseUrl, activeProfile?.routeMode, activeToken, client, getHealthLedger, handleUpdateHostNetwork]);

  // Re-rank channels quietly when returning to foreground after the minimum interval.
  useEffect(() => {
    if (!activeProfile || !activeToken) return;
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      const ledger = getHealthLedger(activeProfile.instanceId);
      const endpoints = getProfileEndpoints(activeProfile);
      const onLan = inferRouteKind(activeProfile.baseUrl) === 'lan';
      if (
        shouldRerankChannels({
          endpointCount: endpoints.filter(ep => ep.enabled).length,
          onLan,
          stress: ledger.getStress(),
          lastRankAt: ledger.getLastRankAt(),
        })
      ) {
        void runFailoverProbe(activeProfile, activeToken, '回到前台重新优选通道', true);
      }
    });
    return () => sub.remove();
  }, [activeProfile, activeToken, getHealthLedger, runFailoverProbe]);

  const handleRevokeHost = useCallback(
    async (target: HostProfile) => {
      const token = await loadDeviceToken(target.instanceId);
      if (token) {
        try {
          await DshBridgeClient.fromProfile(target, token).revokeDevice(target.deviceId);
        } catch {
          // Proceed with local removal even if host is unreachable.
        }
      }
      const next = profiles.filter(p => p.instanceId !== target.instanceId);
      setProfiles(next);
      await Promise.all([saveProfiles(next), deleteDeviceToken(target.instanceId)]);
      if (next.length === 0) {
        setActiveInstanceId(null);
        setActiveToken('');
        await saveActiveInstanceId(null);
        setRoute({ name: 'pairing' });
      } else if (activeInstanceId === target.instanceId) {
        await handleSelectHost(next[0].instanceId);
      }
    },
    [activeInstanceId, handleSelectHost, profiles],
  );

  const handleUpdateNotifications = useCallback((next: NotificationSettings) => {
    setNotificationSettings(next);
    void saveNotificationSettings(next);
  }, []);

  const handleUpdateTheme = useCallback((mode: ThemeMode) => {
    setThemeMode(mode);
    void saveTheme(mode);
  }, []);

  const handleUpdatePreferences = useCallback((next: AppPreferences) => {
    setPreferences(next);
    void savePreferences(next);
  }, []);

  const openChatSession = useCallback(
    (session: SessionSummary, initialModel?: ModelSelection) => {
      setLastSession(session);
      if (activeProfile) {
        void saveLastChat({
          instanceId: activeProfile.instanceId,
          sessionId: session.sessionId,
          title: session.title,
          cwd: session.cwd,
        });
      }
      setRoute({ name: 'chat', session, initialModel });
    },
    [activeProfile],
  );

  const handleQuickNewChat = useCallback(
    async (cwd?: string, workspaceId?: string) => {
      if (!client) return;
      // Match desktop DSH behavior: tapping "+ 对话" opens a single local draft session
      // without creating duplicate empty sessions on the host until the user sends a message.
      const draftId = `__draft__:${workspaceId || cwd || 'default'}`;
      const draftSession: SessionSummary = {
        sessionId: draftId,
        cwd,
        workspaceId,
        isDraft: true,
        updatedAt: Date.now(),
        running: false,
        blank: true,
      };
      setRoute({ name: 'chat', session: draftSession });
    },
    [client],
  );

  const handleMaterializeDraft = useCallback(
    (created: SessionSummary) => {
      setLastSession(created);
      if (activeProfile) {
        void saveLastChat({
          instanceId: activeProfile.instanceId,
          sessionId: created.sessionId,
          title: created.title,
          cwd: created.cwd,
        });
      }
      if (activeProfile) {
        const instanceId = activeProfile.instanceId;
        setDrawerCaches(allPrev => {
          const prev = allPrev[instanceId] ?? EMPTY_DRAWER_CACHE;
          return {
            ...allPrev,
            [instanceId]: {
              ...prev,
              sessions: [created, ...prev.sessions.filter(s => s.sessionId !== created.sessionId)],
              workspaces: created.workspaceId
                ? prev.workspaces.map(w =>
                    w.workspaceId === created.workspaceId && !w.sessionIds.includes(created.sessionId)
                      ? { ...w, sessionIds: [created.sessionId, ...w.sessionIds] }
                      : w,
                  )
                : prev.workspaces,
            },
          };
        });
      }
      setRoute({ name: 'chat', session: created });
      void refreshDrawerCache();
    },
    [EMPTY_DRAWER_CACHE, activeProfile, refreshDrawerCache],
  );

  const handleSelectHostSession = useCallback(
    async (instanceId: string, session: SessionSummary) => {
      if (instanceId === activeProfile?.instanceId) {
        openChatSession(session);
        return;
      }
      const token = (await loadDeviceToken(instanceId)) || '';
      if (!token) {
        setRoute({ name: 'pairing' });
        return;
      }
      sessionsRevRef.current = '';
      workspacesRevRef.current = '';
      setActiveInstanceId(instanceId);
      setActiveToken(token);
      await saveActiveInstanceId(instanceId);
      setLastSession(session);
      void saveLastChat({
        instanceId,
        sessionId: session.sessionId,
        title: session.title,
        cwd: session.cwd,
      });
      setRoute({ name: 'chat', session });
    },
    [activeProfile?.instanceId, openChatSession],
  );

  const handleQuickNewChatOnHost = useCallback(
    async (instanceId: string, cwd?: string, workspaceId?: string) => {
      if (instanceId === activeProfile?.instanceId) {
        await handleQuickNewChat(cwd, workspaceId);
        return;
      }
      const token = (await loadDeviceToken(instanceId)) || '';
      if (!token) {
        setRoute({ name: 'pairing' });
        return;
      }
      sessionsRevRef.current = '';
      workspacesRevRef.current = '';
      setActiveInstanceId(instanceId);
      setActiveToken(token);
      await saveActiveInstanceId(instanceId);
      const draft: SessionSummary = {
        sessionId: `draft:${Date.now()}`,
        isDraft: true,
        cwd,
        workspaceId,
        updatedAt: Date.now(),
      };
      setRoute({ name: 'chat', session: draft });
    },
    [activeProfile?.instanceId, handleQuickNewChat],
  );

  const handleAddBookmark = useCallback((item: Omit<BookmarkItem, 'id' | 'createdAt'>) => {
    const nextItem: BookmarkItem = { ...item, id: generateUuid(), createdAt: Date.now() };
    setBookmarks(prev => {
      const next = [nextItem, ...prev].slice(0, 100);
      void saveBookmarks(next);
      return next;
    });
  }, []);

  const handleRemoveBookmark = useCallback((id: string) => {
    setBookmarks(prev => {
      const next = prev.filter(b => b.id !== id);
      void saveBookmarks(next);
      return next;
    });
  }, []);

  const handleChangeNotes = useCallback((next: NoteItem[]) => {
    setNotes(next);
    void saveNotes(next);
  }, []);

  if (booting) {
    return (
      <View style={[styles.boot, { backgroundColor: theme.bg }]}>
        <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} translucent backgroundColor="transparent" />
        <ActivityIndicator color={theme.accent} />
      </View>
    );
  }

  const isEdgeToEdgeRoute =
    (route.name === 'chat' || route.name === 'files' || route.name === 'terminal') &&
    Boolean(activeProfile && client);
  const subPageInsetStyle = isEdgeToEdgeRoute
    ? styles.root
    : [styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }];

  return (
    <View style={[subPageInsetStyle, { backgroundColor: theme.bg }]}>
      <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} translucent backgroundColor="transparent" />
        {route.name === 'pairing' || !activeProfile || !client ? (
          <PairingScreen
            theme={theme}
            initialInvite={pendingInvite}
            onPaired={(profile, token) => void handlePaired(profile, token)}
            onCancel={
              activeProfile && client
                ? () => {
                    setPendingInvite(null);
                    setRoute({ name: 'sessions' });
                  }
                : undefined
            }
          />
        ) : route.name === 'sessions' ? (
          <SessionsScreen
            theme={theme}
            profiles={profiles}
            activeProfile={activeProfile}
            client={client}
            onSelectHost={id => void handleSelectHost(id)}
            onOpenSession={openChatSession}
            onOpenSettings={() => setRoute({ name: 'settings' })}
            onAddHost={() => {
              setPendingInvite(null);
              setRoute({ name: 'pairing' });
            }}
          />
        ) : route.name === 'chat' ? (
          <ChatScreen
            theme={theme}
            profile={activeProfile}
            session={route.session}
            initialModel={route.initialModel}
            client={client}
            notificationSettings={notificationSettings}
            notificationDedup={notificationDedupRef.current}
            preferences={preferences}
            bookmarkCount={bookmarks.length}
            drawerCache={drawerCache}
            profiles={profiles}
            drawerCaches={drawerCaches}
            cachedProviders={cachedProviders}
            cachedDefaultModel={cachedDefaultModel}
            onRefreshDrawer={refreshDrawerCache}
            onRefreshHostDrawer={refreshHostDrawerCache}
            onReorderHosts={handleReorderHosts}
            onOpenHostSession={(instanceId, next) => void handleSelectHostSession(instanceId, next)}
            onQuickNewChatOnHost={handleQuickNewChatOnHost}
            onQuickNewChat={handleQuickNewChat}
            onMaterializeDraft={handleMaterializeDraft}
            onToggleTheme={() => handleUpdateTheme(themeMode === 'dark' ? 'light' : 'dark')}
            onBack={() => setRoute({ name: 'sessions' })}
            onOpenTerminal={() => setRoute({ name: 'terminal', session: route.session })}
            onOpenFiles={() => setRoute({ name: 'files', session: route.session })}
            onOpenBookmarks={() => setRoute({ name: 'bookmarks', returnSession: route.session })}
            onOpenSettings={() => setRoute({ name: 'settings' })}
            onBookmarkMessage={(sessionTitle, text) =>
              handleAddBookmark({
                instanceId: activeProfile.instanceId,
                sessionId: route.session.sessionId,
                sessionTitle,
                text,
              })
            }
            onOpenSession={openChatSession}
          />
        ) : route.name === 'terminal' ? (
          <TerminalScreen
            theme={theme}
            session={route.session}
            client={client}
            onBack={() => setRoute({ name: 'chat', session: route.session })}
          />
        ) : route.name === 'files' ? (
          <FilesScreen
            theme={theme}
            cwd={route.session.cwd || '/'}
            client={client}
            onOpenTerminal={() => setRoute({ name: 'terminal', session: route.session })}
            onBack={() => setRoute({ name: 'chat', session: route.session })}
          />
        ) : route.name === 'devices' ? (
          <DevicesScreen
            theme={theme}
            profiles={profiles}
            activeProfile={activeProfile}
            getHealthLedger={getHealthLedger}
            onSelectHost={id => void handleSelectHost(id)}
            onRenameHost={handleRenameHost}
            onReorderHosts={handleReorderHosts}
            onUpdateHostNetwork={handleUpdateHostNetwork}
            onRevokeHost={p => void handleRevokeHost(p)}
            onAddHost={() => {
              setPendingInvite(null);
              setRoute({ name: 'pairing' });
            }}
            onBack={() => setRoute({ name: 'settings' })}
          />
        ) : route.name === 'notes' ? (
          <NotesScreen
            theme={theme}
            instanceId={activeProfile.instanceId}
            notes={notes}
            onChange={handleChangeNotes}
            onBack={() => setRoute({ name: 'settings' })}
          />
        ) : route.name === 'stats' ? (
          <StatsScreen theme={theme} client={client} onBack={() => setRoute({ name: 'settings' })} />
        ) : route.name === 'browser' ? (
          <BrowserScreen
            theme={theme}
            initialUrl={route.initialUrl}
            onBack={() => setRoute({ name: 'settings' })}
          />
        ) : route.name === 'bookmarks' ? (
          <BookmarksScreen
            theme={theme}
            bookmarks={bookmarks}
            onRemove={handleRemoveBookmark}
            onOpenSession={(instanceId, sessionId) => {
              if (instanceId === activeProfile.instanceId) {
                openChatSession({ sessionId });
              } else {
                void handleSelectHost(instanceId);
              }
            }}
            onBack={() =>
              route.returnSession
                ? setRoute({ name: 'chat', session: route.returnSession })
                : setRoute({ name: 'sessions' })
            }
          />
        ) : (
          <SettingsScreen
            theme={theme}
            profiles={profiles}
            activeProfile={activeProfile}
            client={client}
            notificationSettings={notificationSettings}
            preferences={preferences}
            bookmarkCount={bookmarks.length}
            onUpdateNotifications={handleUpdateNotifications}
            onUpdateTheme={handleUpdateTheme}
            onUpdatePreferences={handleUpdatePreferences}
            onOpenBookmarks={() => setRoute({ name: 'bookmarks' })}
            onOpenDevices={() => setRoute({ name: 'devices' })}
            onOpenNotes={() => setRoute({ name: 'notes' })}
            onOpenStats={() => setRoute({ name: 'stats' })}
            onOpenBrowser={() => setRoute({ name: 'browser', initialUrl: activeProfile.baseUrl })}
            onAddHost={() => {
              setPendingInvite(null);
              setRoute({ name: 'pairing' });
            }}
            onSelectHost={id => void handleSelectHost(id)}
            onRenameHost={handleRenameHost}
            onRevokeHost={p => void handleRevokeHost(p)}
            onBack={() =>
              lastSession ? setRoute({ name: 'chat', session: lastSession }) : setRoute({ name: 'sessions' })
            }
          />
        )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  boot: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
