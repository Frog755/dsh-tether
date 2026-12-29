import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  NativeModules,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { DEFAULT_NOTIFICATION_SETTINGS } from './src/core/notifications.ts';
import { DEFAULT_APP_PREFERENCES } from './src/core/storage.ts';
import type {
  AppPreferences,
  HostProfile,
  ModelSelection,
  NotificationSettings,
  ParsedPairingInvite,
  SessionSummary,
  ThemeMode,
} from './src/core/types.ts';
import { getTheme, type AppTheme } from './src/theme.ts';
import {
  saveNotificationSettings,
  savePreferences,
  saveTheme,
} from './src/services/secureStore.ts';
import { runThemeTransition, type ThemeToggleOrigin } from './src/services/themeTransition.ts';
import { PairingScreen } from './src/screens/PairingScreen.tsx';
import { SessionsScreen } from './src/screens/SessionsScreen.tsx';
import { ChatScreen } from './src/screens/ChatScreen.tsx';
import { TerminalScreen } from './src/screens/TerminalScreen.tsx';
import { SettingsScreen } from './src/screens/SettingsScreen.tsx';
import { GitScreen } from './src/screens/GitScreen.tsx';
import { FilesScreen } from './src/screens/FilesScreen.tsx';
import { DevicesScreen } from './src/screens/DevicesScreen.tsx';
import type { DrawerCacheData } from './src/components/DrawerModal.tsx';
import { PersistenceQueue } from './src/runtime/persistenceQueue.ts';
import {
  canNavigationGoBack,
  createDraftSession,
  createInitialNavigationState,
  navigationReducer,
  pickLatestActiveSession,
} from './src/runtime/navigation.ts';
import { UndoNotice, useArchiveUndo } from './src/runtime/useArchiveUndo.tsx';
import { useBootstrap } from './src/runtime/useBootstrap.ts';
import { useHostRuntime } from './src/runtime/useHostRuntime.ts';
import { useChannelCoordinator } from './src/runtime/useChannelCoordinator.ts';
import { useDrawerSync } from './src/runtime/useDrawerSync.ts';
import { useNotificationCoordinator } from './src/runtime/useNotificationCoordinator.ts';
import type {
  BannerNotice,
  BannerTone,
  ChannelRankReason,
  ChannelSwitchNotice,
  NavigationReason,
  SwitchHostParams,
} from './src/runtime/types.ts';

export default function App() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <AppShell />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

function AppShell() {
  const insets = useSafeAreaInsets();
  const [themeMode, setThemeMode] = useState<ThemeMode>('dark');
  const [statusBarThemeMode, setStatusBarThemeMode] = useState<ThemeMode>('dark');
  const [pendingInvite, setPendingInvite] = useState<ParsedPairingInvite | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS,
  );
  const [preferences, setPreferences] = useState<AppPreferences>(DEFAULT_APP_PREFERENCES);

  const [banner, setBanner] = useState<BannerNotice | null>(null);
  const bannerIdRef = useRef(0);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showBanner = useCallback((text: string, tone: BannerTone = 'info', durationMs = 2200) => {
    const id = ++bannerIdRef.current;
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    setBanner({ id, tone, text, durationMs });
    bannerTimerRef.current = setTimeout(() => {
      setBanner(cur => (cur?.id === id ? null : cur));
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  const showBannerRef = useRef(showBanner);
  showBannerRef.current = showBanner;

  const persistenceQueue = useMemo(
    () =>
      new PersistenceQueue({
        onError: ev => {
          if (ev.key.startsWith('drawerCache:')) return;
          showBannerRef.current('本地数据保存失败，请稍后重试', 'warning', 2600);
        },
      }),
    [],
  );

  const [navState, dispatchNav] = useReducer(
    navigationReducer,
    undefined,
    () => createInitialNavigationState({ name: 'pairing' }),
  );
  const route = navState.route;

  // Late-bound coordinator bridges to keep hook composition acyclic.
  const triggerFailoverRef = useRef<
    (instanceId: string, reason: ChannelRankReason, detail: string) => void
  >(() => {});
  const cancelHostChannelsRef = useRef<(instanceId: string) => void>(() => {});
  const disposeHostDepsRef = useRef<(instanceId: string) => void>(() => {});
  const onLiveHostSessionsRef = useRef<(instanceId: string, cache: DrawerCacheData) => void>(
    () => {},
  );
  const navigateToSessionRef = useRef<
    (instanceId: string, sessionId: string, reason: NavigationReason) => void
  >(() => {});

  const handleRouteCommitted = useCallback(
    (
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
    ) => {
      if (action.kind === 'chat') {
        dispatchNav({
          type: 'OPEN_CHAT',
          instanceId: action.instanceId,
          session: action.session,
          initialModel: action.initialModel,
          reason: action.reason,
          forceNewDraftMount: action.forceNewDraftMount,
        });
      } else {
        dispatchNav({
          type: 'RESET_ROOT',
          route: { name: action.kind },
          reason: action.reason,
        });
      }
    },
    [],
  );

  const hostRuntime = useHostRuntime({
    persistenceQueue,
    onTriggerFailover: (instanceId, reason, detail) =>
      triggerFailoverRef.current(instanceId, reason, detail),
    onCancelHostChannels: instanceId => cancelHostChannelsRef.current(instanceId),
    onDisposeHost: instanceId => disposeHostDepsRef.current(instanceId),
    onRouteCommitted: handleRouteCommitted,
  });

  const {
    profiles,
    activeHost,
    activeProfile,
    activeClient,
    cachedProviders,
    cachedDefaultModel,
    activeLastSession,
    getHealthLedger,
    hydrateFromBootstrap,
    switchHost,
    recordLastSession,
    handleUpdateHostNetwork,
    handleRenameHost,
    handleReorderHosts,
    handlePaired,
    handleRevokeHost,
  } = hostRuntime;

  const { bootState, retryBootstrap, enterPairingFallback } = useBootstrap({
    onReady: payload => {
      setThemeMode(payload.themeMode);
      setStatusBarThemeMode(payload.themeMode);
      setNotificationSettings(payload.notificationSettings);
      setPreferences(payload.preferences);
      if (payload.initialInvite) {
        setPendingInvite(payload.initialInvite);
      }

      let destination: SwitchHostParams['destination'] = { kind: 'pairing' };
      if (payload.initialTarget) {
        if (payload.initialInvite || !payload.initialTarget.token) {
          destination = { kind: 'pairing' };
        } else if (
          payload.preferences.restoreLastChat &&
          payload.lastChat &&
          payload.lastChat.instanceId === payload.initialTarget.profile.instanceId
        ) {
          destination = {
            kind: 'chat',
            session: {
              sessionId: payload.lastChat.sessionId,
              title: payload.lastChat.title,
              cwd: payload.lastChat.cwd,
            },
          };
        } else {
          destination = { kind: 'sessions' };
        }
      }

      hydrateFromBootstrap(payload.profiles, payload.initialTarget, destination);
    },
    onIncomingInvite: invite => {
      setPendingInvite(invite);
      dispatchNav({ type: 'PUSH', route: { name: 'pairing' }, reason: 'user' });
    },
  });

  const bootReady = bootState.status === 'ready';

  const handleChannelSwitchNotice = useCallback(
    (notice: ChannelSwitchNotice) => {
      if (activeHost.status === 'ready' && activeHost.profile.instanceId !== notice.instanceId) {
        return;
      }
      const latencyPart = notice.latencyMs !== null ? ` · ${notice.latencyMs} ms` : '';
      showBanner(`「${notice.label}」${latencyPart} · ${notice.reason}`, 'info', 3_500);
    },
    [activeHost, showBanner],
  );

  const channelCoordinator = useChannelCoordinator({
    profiles,
    activeHost,
    getHealthLedger,
    onApplyNetworkPatch: handleUpdateHostNetwork,
    onChannelSwitch: handleChannelSwitchNotice,
  });

  triggerFailoverRef.current = (instanceId, reason, detail) => {
    channelCoordinator.triggerRerank(instanceId, reason, { detailReason: detail });
  };
  cancelHostChannelsRef.current = channelCoordinator.cancelHostChannels;

  const activeChatSessionId =
    route.name === 'chat' && !route.session.isDraft ? route.session.sessionId : null;

  const drawerSync = useDrawerSync({
    bootReady,
    profiles,
    activeHost,
    activeChatSessionId,
    notificationSettings,
    persistenceQueue,
    getHealthLedger,
    onTriggerFailover: (instanceId, reason, detail) =>
      channelCoordinator.triggerRerank(instanceId, reason, { detailReason: detail }),
    onLiveHostSessions: (instanceId, cache) => onLiveHostSessionsRef.current(instanceId, cache),
  });

  const refreshArchive = useCallback((host: string, id: string, archived: boolean) => {
    drawerSync.markSessionArchivedLocally(host, id, archived);
    void drawerSync.refreshHostDrawerCache(host, { force: true });
  }, [drawerSync.markSessionArchivedLocally, drawerSync.refreshHostDrawerCache]);
  const archiveUndo = useArchiveUndo(activeProfile?.instanceId, activeClient, refreshArchive, showBanner);

  const notificationCoordinator = useNotificationCoordinator({
    bootReady,
    profiles,
    activeHost,
    notificationSettings,
    onNavigateToSession: (instanceId, sessionId) =>
      navigateToSessionRef.current(instanceId, sessionId, 'notification'),
  });

  onLiveHostSessionsRef.current = notificationCoordinator.handleLiveHostSessions;
  disposeHostDepsRef.current = (instanceId: string) => {
    channelCoordinator.disposeHostChannels(instanceId);
    drawerSync.disposeHostCache(instanceId);
    notificationCoordinator.disposeHostNotifications(instanceId);
  };

  const navigateToSession = useCallback(
    (instanceId: string, sessionId: string, reason: NavigationReason = 'user') => {
      const cached = drawerSync.drawerCachesRef.current[instanceId]?.sessions.find(
        s => s.sessionId === sessionId,
      );
      const targetSession: SessionSummary = cached ?? { sessionId };
      void switchHost({
        instanceId,
        destination: { kind: 'chat', session: targetSession },
        reason,
      });
    },
    [drawerSync.drawerCachesRef, switchHost],
  );
  navigateToSessionRef.current = navigateToSession;

  // Auto-enter latest non-archived session ONLY on bootstrap or host-switch (never overrides user's
  // explicit navigation to 'sessions', and never falls back to an archived session: P1-09, P2-16).
  useEffect(() => {
    if (route.name !== 'sessions') return;
    if (navState.reason !== 'bootstrap' && navState.reason !== 'host-switch') return;
    if (activeHost.status !== 'ready') return;
    if (!drawerSync.activeDrawerCache.loaded) return;

    const latest = pickLatestActiveSession(
      drawerSync.activeDrawerCache.sessions,
      drawerSync.activeDrawerCache.archivedIds,
    );
    if (latest) {
      recordLastSession(activeHost.profile.instanceId, latest);
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId: activeHost.profile.instanceId,
        session: latest,
        reason: navState.reason,
      });
    } else {
      // All sessions are archived or host has no active chats yet: open a clean draft instead of
      // resurrecting an archived session (P2-16).
      const draft = createDraftSession();
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId: activeHost.profile.instanceId,
        session: draft,
        reason: navState.reason,
        forceNewDraftMount: true,
      });
    }
  }, [
    activeHost,
    drawerSync.activeDrawerCache.archivedIds,
    drawerSync.activeDrawerCache.loaded,
    drawerSync.activeDrawerCache.sessions,
    navState.reason,
    recordLastSession,
    route.name,
  ]);

  const goBack = useCallback((): boolean => {
    const hasActiveHost = activeHost.status === 'ready';
    if (!canNavigationGoBack(navState, hasActiveHost)) {
      return false;
    }
    if (route.name === 'pairing') {
      setPendingInvite(null);
    }
    dispatchNav({
      type: 'GO_BACK',
      hasActiveHost,
      fallbackChat:
        activeProfile && activeLastSession
          ? { instanceId: activeProfile.instanceId, session: activeLastSession }
          : null,
    });
    return true;
  }, [activeHost.status, activeLastSession, activeProfile, navState, route.name]);

  // Unified Android hardware back handler using the exact same `goBack()` path as UI back buttons.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => goBack());
    return () => sub.remove();
  }, [goBack]);

  const handleSelectHost = useCallback(
    (instanceId: string) => {
      void switchHost({
        instanceId,
        destination: { kind: 'sessions' },
        reason: 'host-switch',
      });
    },
    [switchHost],
  );

  const openChatSession = useCallback(
    (session: SessionSummary, initialModel?: ModelSelection) => {
      if (!activeProfile) return;
      recordLastSession(activeProfile.instanceId, session);
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId: activeProfile.instanceId,
        session,
        initialModel,
        reason: 'user',
      });
    },
    [activeProfile, recordLastSession],
  );

  const handleQuickNewChat = useCallback(
    async (cwd?: string, workspaceId?: string) => {
      if (!activeProfile || !activeClient) return;
      const draft = createDraftSession(cwd, workspaceId);
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId: activeProfile.instanceId,
        session: draft,
        reason: 'user',
        forceNewDraftMount: true,
      });
    },
    [activeClient, activeProfile],
  );

  const handleQuickNewChatOnHost = useCallback(
    async (instanceId: string, cwd?: string, workspaceId?: string) => {
      await switchHost({
        instanceId,
        destination: { kind: 'draft', cwd, workspaceId },
        reason: 'user',
      });
    },
    [switchHost],
  );

  const handleSelectHostSession = useCallback(
    (instanceId: string, session: SessionSummary) => {
      void switchHost({
        instanceId,
        destination: { kind: 'chat', session },
        reason: 'user',
      });
    },
    [switchHost],
  );

  const handleMaterializeDraft = useCallback(
    (created: SessionSummary) => {
      if (!activeProfile || route.name !== 'chat' || !route.session.isDraft) return;
      const instanceId = activeProfile.instanceId;
      recordLastSession(instanceId, created);
      drawerSync.upsertMaterializedSession(instanceId, created);
      dispatchNav({ type: 'MATERIALIZE_DRAFT', instanceId, created, draftKey: route.chatKey });
      void drawerSync.refreshHostDrawerCache(instanceId);
    },
    [activeProfile, drawerSync, recordLastSession, route],
  );

  const visibleRoute = useRef(route);
  visibleRoute.current = route;
  const handleChatArchivedBack = useCallback(() => {
    if (visibleRoute.current !== route) return;
    if (route.name !== 'chat') {
      goBack();
      return;
    }
    const { instanceId, session } = route;
    const cache = drawerSync.drawerCachesRef.current[instanceId];
    const nextArchived = cache ? [...cache.archivedIds, session.sessionId] : [session.sessionId];
    const nextSession = cache ? pickLatestActiveSession(cache.sessions, nextArchived) : null;
    if (nextSession) {
      recordLastSession(instanceId, nextSession);
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId,
        session: nextSession,
        reason: 'user',
      });
    } else {
      dispatchNav({
        type: 'OPEN_CHAT',
        instanceId,
        session: createDraftSession(),
        reason: 'user',
        forceNewDraftMount: true,
      });
    }
  }, [drawerSync, goBack, recordLastSession, route]);

  const handleRevokeHostWithFeedback = useCallback(
    async (target: HostProfile) => {
      const result = await handleRevokeHost(target);
      if (result.remoteRevoked) {
        showBanner(`已在宿主撤销并移除「${result.label}」`, 'success', 2600);
      } else {
        showBanner(`宿主不可达，仅已从本机移除「${result.label}」`, 'warning', 3200);
      }
    },
    [handleRevokeHost, showBanner],
  );

  const handlePairedWithCleanup = useCallback(
    async (profile: HostProfile, deviceToken: string) => {
      setPendingInvite(null);
      await handlePaired(profile, deviceToken);
    },
    [handlePaired],
  );

  const handleUpdateNotifications = useCallback(
    (next: NotificationSettings) => {
      setNotificationSettings(next);
      persistenceQueue.enqueue('notifications', () => saveNotificationSettings(next));
    },
    [persistenceQueue],
  );

  const handleUpdateTheme = useCallback(
    (mode: ThemeMode, origin?: ThemeToggleOrigin) => {
      void runThemeTransition(
        mode,
        () => {
          setThemeMode(mode);
          persistenceQueue.enqueue('theme', () => saveTheme(mode));
        },
        origin,
        () => {
          setStatusBarThemeMode(mode);
        },
      );
    },
    [persistenceQueue],
  );

  const handleUpdatePreferences = useCallback(
    (next: AppPreferences) => {
      setPreferences(next);
      persistenceQueue.enqueue('preferences', () => savePreferences(next));
    },
    [persistenceQueue],
  );

  const theme = useMemo(() => getTheme(themeMode), [themeMode]);
  useEffect(() => {
    NativeModules.TetherWindow?.setNavigationTheme(statusBarThemeMode === 'dark');
  }, [statusBarThemeMode]);

  // Boot / Recovery Screens (P0-04 + Section 7.3)
  if (bootState.status === 'loading') {
    return (
      <View
        style={[
          styles.centerScreen,
          { backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
        accessibilityLiveRegion="polite"
      >
        <StatusBar
          style={theme.mode === 'dark' ? 'light' : 'dark'}
          translucent
          backgroundColor="transparent"
        />
        {bootState.displayPhase !== 'quiet' ? (
          <View style={styles.bootContent}>
            <Image
              source={require('./assets/icon.png')}
              style={styles.bootLogo}
              accessibilityLabel="Tether 标志"
            />
            <Text style={[styles.bootBrand, { color: theme.text }]}>Tether</Text>
            <Text style={[styles.bootStage, { color: theme.textSecondary }]}>
              {bootState.displayPhase === 'brand' ? '正在恢复工作区…' : bootState.stage}
            </Text>
            <ActivityIndicator
              color={theme.accent}
              style={styles.bootSpinner}
              accessibilityLabel="正在加载"
            />
            {bootState.displayPhase === 'slow' ? (
              <View style={styles.recoveryActions}>
                <ActionButton
                  label="重试初始化"
                  primary
                  theme={theme}
                  onPress={retryBootstrap}
                />
                <ActionButton
                  label="进入配对页面"
                  theme={theme}
                  onPress={() => {
                    dispatchNav({ type: 'RESET_ROOT', route: { name: 'pairing' }, reason: 'user' });
                    enterPairingFallback();
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  }

  if (bootState.status === 'recoverable-error' || bootState.status === 'fatal-error') {
    return (
      <View
        style={[
          styles.centerScreen,
          { backgroundColor: theme.bg, paddingTop: insets.top, paddingBottom: insets.bottom },
        ]}
      >
        <StatusBar
          style={theme.mode === 'dark' ? 'light' : 'dark'}
          translucent
          backgroundColor="transparent"
        />
        <View
          style={[
            styles.errorCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <Image
            source={require('./assets/icon.png')}
            style={styles.bootLogoSmall}
            accessibilityLabel="Tether 标志"
          />
          <Text style={[styles.errorTitle, { color: theme.text }]}>启动恢复受阻</Text>
          <Text style={[styles.errorSubtitle, { color: theme.textSecondary }]}>
            阶段：{bootState.stage}
          </Text>
          <Text style={[styles.errorMessage, { color: theme.textMuted }]}>
            {bootState.message}
          </Text>
          <View style={styles.recoveryActions}>
            <ActionButton label="重试初始化" primary theme={theme} onPress={retryBootstrap} />
            <ActionButton
              label="进入配对页面"
              theme={theme}
              onPress={() => {
                dispatchNav({ type: 'RESET_ROOT', route: { name: 'pairing' }, reason: 'user' });
                enterPairingFallback();
              }}
            />
          </View>
        </View>
      </View>
    );
  }

  const isEdgeToEdgeRoute =
    (route.name === 'chat' || route.name === 'files' || route.name === 'terminal') &&
    activeHost.status === 'ready';
  const subPageInsetStyle = isEdgeToEdgeRoute
    ? styles.root
    : [styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom }];

  const renderContent = () => {
    if (route.name === 'pairing') {
      return (
        <PairingScreen
          theme={theme}
          initialInvite={pendingInvite}
          onPaired={(profile, token) => void handlePairedWithCleanup(profile, token)}
          onCancel={activeHost.status === 'ready' ? () => goBack() : undefined}
        />
      );
    }

    if (activeHost.status === 'switching') {
      return (
        <View style={styles.centerScreen} accessibilityLiveRegion="polite">
          <ActivityIndicator color={theme.accent} accessibilityLabel="正在切换宿主" />
          <Text style={[styles.bootStage, { color: theme.textSecondary, marginTop: 14 }]}>
            正在切换至「{activeHost.label || '目标设备'}」…
          </Text>
        </View>
      );
    }

    if (activeHost.status === 'error') {
      const otherHost = profiles.find(p => p.instanceId !== activeHost.instanceId) ?? null;
      return (
        <View style={styles.centerScreen}>
          <View
            style={[
              styles.errorCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Text style={[styles.errorTitle, { color: theme.text }]}>无法连接到设备</Text>
            <Text style={[styles.errorMessage, { color: theme.textSecondary }]}>
              {activeHost.message}
            </Text>
            <View style={styles.recoveryActions}>
              <ActionButton
                label="重试连接"
                primary
                theme={theme}
                onPress={() => handleSelectHost(activeHost.instanceId)}
              />
              {otherHost ? (
                <ActionButton
                  label={`切换到 ${otherHost.label}`}
                  theme={theme}
                  onPress={() => handleSelectHost(otherHost.instanceId)}
                />
              ) : null}
              <ActionButton
                label="重新配对"
                theme={theme}
                onPress={() => {
                  setPendingInvite(null);
                  dispatchNav({ type: 'RESET_ROOT', route: { name: 'pairing' }, reason: 'user' });
                }}
              />
            </View>
          </View>
        </View>
      );
    }

    if (activeHost.status !== 'ready' || !activeProfile || !activeClient) {
      return (
        <PairingScreen
          theme={theme}
          initialInvite={pendingInvite}
          onPaired={(profile, token) => void handlePairedWithCleanup(profile, token)}
        />
      );
    }

    if (route.name === 'sessions') {
      return (
        <SessionsScreen
          onArchive={archiveUndo.archive}
          theme={theme}
          profiles={profiles}
          activeProfile={activeProfile}
          client={activeClient}
          onSelectHost={handleSelectHost}
          onOpenSession={openChatSession}
          onOpenSettings={() => dispatchNav({ type: 'PUSH', route: { name: 'settings' } })}
          onAddHost={() => {
            setPendingInvite(null);
            dispatchNav({ type: 'PUSH', route: { name: 'pairing' } });
          }}
        />
      );
    }

    if (route.name === 'chat') {
      return (
        <ChatScreen
          onArchive={archiveUndo.archive}
          key={route.chatKey}
          theme={theme}
          profile={activeProfile}
          session={route.session}
          initialModel={route.initialModel}
          client={activeClient}
          notificationSettings={notificationSettings}
          notificationDedup={notificationCoordinator.notificationDedup}
          preferences={preferences}
          drawerCache={drawerSync.activeDrawerCache}
          profiles={profiles}
          drawerCaches={drawerSync.drawerCaches}
          cachedProviders={cachedProviders}
          cachedDefaultModel={cachedDefaultModel}
          onRefreshDrawer={() => drawerSync.refreshDrawerCache({ force: true })}
          onRefreshHostDrawer={id => drawerSync.refreshHostDrawerCache(id, { force: true })}
          onReorderHosts={handleReorderHosts}
          onOpenHostSession={handleSelectHostSession}
          onQuickNewChatOnHost={handleQuickNewChatOnHost}
          onQuickNewChat={handleQuickNewChat}
          onMaterializeDraft={handleMaterializeDraft}
          onToggleTheme={origin =>
            handleUpdateTheme(themeMode === 'dark' ? 'light' : 'dark', origin)
          }
          onBack={handleChatArchivedBack}
          onOpenTerminal={() =>
            dispatchNav({
              type: 'PUSH',
              route: {
                name: 'terminal',
                instanceId: activeProfile.instanceId,
                session: route.session,
              },
            })
          }
          onOpenGit={() => dispatchNav({
            type: 'PUSH',
            route: { name: 'git', instanceId: activeProfile.instanceId, session: route.session },
          })}
          onOpenFiles={() =>
            dispatchNav({
              type: 'PUSH',
              route: {
                name: 'files',
                instanceId: activeProfile.instanceId,
                session: route.session,
              },
            })
          }
          onOpenSettings={() => dispatchNav({ type: 'PUSH', route: { name: 'settings' } })}
          onOpenSession={openChatSession}
        />
      );
    }

    if (route.name === 'terminal') {
      return (
        <TerminalScreen
          hostLabel={activeProfile.label}
          theme={theme}
          session={route.session}
          client={activeClient}
          onBack={() => goBack()}
        />
      );
    }

    if (route.name === 'git') {
      return <GitScreen theme={theme} cwd={route.session.cwd || '/'} client={activeClient} onBack={goBack} />;
    }

    if (route.name === 'files') {
      return (
        <FilesScreen
          theme={theme}
          cwd={route.session.cwd || '/'}
          client={activeClient}
          onOpenTerminal={() =>
            dispatchNav({
              type: 'PUSH',
              route: {
                name: 'terminal',
                instanceId: route.instanceId,
                session: route.session,
              },
            })
          }
          onBack={() => goBack()}
        />
      );
    }

    if (route.name === 'devices') {
      return (
        <DevicesScreen
          theme={theme}
          profiles={profiles}
          activeProfile={activeProfile}
          getHealthLedger={getHealthLedger}
          onSelectHost={handleSelectHost}
          onRenameHost={handleRenameHost}
          onReorderHosts={handleReorderHosts}
          onUpdateHostNetwork={handleUpdateHostNetwork}
          onRevokeHost={p => void handleRevokeHostWithFeedback(p)}
          onAddHost={() => {
            setPendingInvite(null);
            dispatchNav({ type: 'PUSH', route: { name: 'pairing' } });
          }}
          onBack={() => goBack()}
        />
      );
    }

    return (
      <SettingsScreen
        theme={theme}
        profiles={profiles}
        activeProfile={activeProfile}
        client={activeClient}
        notificationSettings={notificationSettings}
        preferences={preferences}
        onUpdateNotifications={handleUpdateNotifications}
        onUpdateTheme={handleUpdateTheme}
        onUpdatePreferences={handleUpdatePreferences}
        onOpenDevices={() => dispatchNav({ type: 'PUSH', route: { name: 'devices' } })}
        onAddHost={() => {
          setPendingInvite(null);
          dispatchNav({ type: 'PUSH', route: { name: 'pairing' } });
        }}
        onSelectHost={handleSelectHost}
        onRenameHost={handleRenameHost}
        onRevokeHost={p => void handleRevokeHostWithFeedback(p)}
        onBack={() => goBack()}
      />
    );
  };

  return (
    <View style={[subPageInsetStyle, { backgroundColor: theme.bg }]}>
      <StatusBar
        style={statusBarThemeMode === 'dark' ? 'light' : 'dark'}
        translucent
        backgroundColor="transparent"
      />
      {renderContent()}
      {archiveUndo.latest && (route.name === 'sessions' || route.name === 'chat') && (
        <UndoNotice item={archiveUndo.latest} onUndo={archiveUndo.undo} theme={theme}
          bottom={16 + (isEdgeToEdgeRoute ? insets.bottom : 0)} />
      )}
      {banner ? <RuntimeBanner banner={banner} topInset={insets.top} theme={theme} /> : null}
    </View>
  );
}

function ActionButton({
  label,
  onPress,
  theme,
  primary = false,
}: {
  label: string;
  onPress: () => void;
  theme: AppTheme;
  primary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.actionBtn,
        primary
          ? { backgroundColor: theme.accent }
          : { backgroundColor: theme.surfaceAlt, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.border },
        pressed ? styles.actionBtnPressed : null,
      ]}
    >
      <Text
        style={[
          styles.actionBtnText,
          { color: primary ? theme.accentText : theme.text },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function RuntimeBanner({
  banner,
  topInset,
  theme,
}: {
  banner: BannerNotice;
  topInset: number;
  theme: AppTheme;
}) {
  const accentColor =
    banner.tone === 'success'
      ? theme.success
      : banner.tone === 'warning'
        ? theme.warning
        : banner.tone === 'danger'
          ? theme.danger
          : theme.accent;

  return (
    <View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      accessibilityRole="text"
      style={[styles.bannerWrap, { top: topInset + 10 }]}
    >
      <View
        style={[
          styles.bannerPill,
          {
            backgroundColor: theme.elevated,
            borderColor: theme.border,
          },
        ]}
      >
        <View style={[styles.bannerDot, { backgroundColor: accentColor }]} />
        <Text style={[styles.bannerText, { color: theme.text }]} numberOfLines={2}>
          {banner.text}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  centerScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  bootContent: {
    width: '100%',
    maxWidth: 340,
    alignItems: 'center',
  },
  bootLogo: {
    width: 60,
    height: 60,
    borderRadius: 16,
    marginBottom: 14,
  },
  bootLogoSmall: {
    width: 48,
    height: 48,
    borderRadius: 12,
    marginBottom: 12,
  },
  bootBrand: {
    fontSize: 22,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  bootStage: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    textAlign: 'center',
  },
  bootSpinner: {
    marginTop: 18,
  },
  errorCard: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 20,
    alignItems: 'center',
  },
  errorTitle: {
    fontSize: 18,
    fontWeight: '600',
    lineHeight: 26,
    textAlign: 'center',
  },
  errorSubtitle: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
    textAlign: 'center',
  },
  errorMessage: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 8,
    textAlign: 'center',
  },
  recoveryActions: {
    width: '100%',
    gap: 10,
    marginTop: 20,
  },
  actionBtn: {
    minHeight: 48,
    minWidth: 48,
    borderRadius: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnPressed: {
    opacity: 0.78,
  },
  actionBtnText: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 22,
  },
  bannerWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 999,
  },
  bannerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 420,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 4,
  },
  bannerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  bannerText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    flexShrink: 1,
  },
});
