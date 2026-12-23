import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { DshBridgeClient } from './src/core/client.ts';
import { DEFAULT_NOTIFICATION_SETTINGS } from './src/core/notifications.ts';
import type {
  HostProfile,
  NotificationSettings,
  SessionSummary,
  ThemeMode,
} from './src/core/types.ts';
import { getTheme } from './src/theme.ts';
import {
  deleteDeviceToken,
  loadActiveInstanceId,
  loadDeviceToken,
  loadNotificationSettings,
  loadProfiles,
  loadTheme,
  saveActiveInstanceId,
  saveDeviceToken,
  saveNotificationSettings,
  saveProfiles,
  saveTheme,
} from './src/services/secureStore.ts';
import {
  configureAndroidNotificationChannels,
  subscribeNotificationTap,
} from './src/services/notifications.ts';
import { PairingScreen } from './src/screens/PairingScreen.tsx';
import { SessionsScreen } from './src/screens/SessionsScreen.tsx';
import { ChatScreen } from './src/screens/ChatScreen.tsx';
import { TerminalScreen } from './src/screens/TerminalScreen.tsx';
import { SettingsScreen } from './src/screens/SettingsScreen.tsx';

type Route =
  | { name: 'pairing' }
  | { name: 'sessions' }
  | { name: 'chat'; session: SessionSummary }
  | { name: 'terminal'; session: SessionSummary }
  | { name: 'settings' };

export default function App() {
  const [booting, setBooting] = useState(true);
  const [themeMode, setThemeMode] = useState<ThemeMode>('dark');
  const [profiles, setProfiles] = useState<HostProfile[]>([]);
  const [activeInstanceId, setActiveInstanceId] = useState<string | null>(null);
  const [activeToken, setActiveToken] = useState<string>('');
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS,
  );
  const [route, setRoute] = useState<Route>({ name: 'pairing' });

  const theme = useMemo(() => getTheme(themeMode), [themeMode]);

  const activeProfile = useMemo(
    () => profiles.find(p => p.instanceId === activeInstanceId) ?? profiles[0] ?? null,
    [activeInstanceId, profiles],
  );

  const client = useMemo(() => {
    if (!activeProfile || !activeToken) return null;
    return DshBridgeClient.fromProfile(activeProfile, activeToken);
  }, [activeProfile, activeToken]);

  useEffect(() => {
    let mounted = true;
    const bootstrap = async () => {
      const [loadedProfiles, loadedActiveId, loadedNotifs, loadedTheme] = await Promise.all([
        loadProfiles(),
        loadActiveInstanceId(),
        loadNotificationSettings(),
        loadTheme(),
      ]);
      if (!mounted) return;
      setThemeMode(loadedTheme);
      setNotificationSettings(loadedNotifs);
      setProfiles(loadedProfiles);

      const target =
        loadedProfiles.find(p => p.instanceId === loadedActiveId) ?? loadedProfiles[0] ?? null;
      if (target) {
        const token = (await loadDeviceToken(target.instanceId)) || '';
        if (!mounted) return;
        setActiveInstanceId(target.instanceId);
        setActiveToken(token);
        setRoute(token ? { name: 'sessions' } : { name: 'pairing' });
      } else {
        setRoute({ name: 'pairing' });
      }
      setBooting(false);
      void configureAndroidNotificationChannels().catch(() => {});
    };
    void bootstrap();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    return subscribeNotificationTap(({ instanceId, sessionId }) => {
      const match = profiles.find(p => p.instanceId === instanceId);
      if (!match) return;
      void loadDeviceToken(match.instanceId).then(token => {
        if (!token) return;
        setActiveInstanceId(match.instanceId);
        setActiveToken(token);
        setRoute({ name: 'chat', session: { sessionId } });
      });
    });
  }, [profiles]);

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
      await Promise.all([
        saveProfiles(next),
        saveDeviceToken(profile.instanceId, deviceToken),
        saveActiveInstanceId(profile.instanceId),
      ]);
      setRoute({ name: 'sessions' });
    },
    [profiles],
  );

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

  if (booting) {
    return (
      <SafeAreaProvider>
        <View style={[styles.boot, { backgroundColor: theme.bg }]}>
          <ActivityIndicator color={theme.accent} />
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={[styles.root, { backgroundColor: theme.bg }]} edges={['top', 'bottom']}>
        <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
        {route.name === 'pairing' || !activeProfile || !client ? (
          <PairingScreen
            theme={theme}
            onPaired={(profile, token) => void handlePaired(profile, token)}
            onCancel={activeProfile && client ? () => setRoute({ name: 'sessions' }) : undefined}
          />
        ) : route.name === 'sessions' ? (
          <SessionsScreen
            theme={theme}
            profiles={profiles}
            activeProfile={activeProfile}
            client={client}
            onSelectHost={id => void handleSelectHost(id)}
            onOpenSession={session => setRoute({ name: 'chat', session })}
            onOpenSettings={() => setRoute({ name: 'settings' })}
            onAddHost={() => setRoute({ name: 'pairing' })}
          />
        ) : route.name === 'chat' ? (
          <ChatScreen
            theme={theme}
            profile={activeProfile}
            session={route.session}
            client={client}
            notificationSettings={notificationSettings}
            onBack={() => setRoute({ name: 'sessions' })}
            onOpenTerminal={() => setRoute({ name: 'terminal', session: route.session })}
          />
        ) : route.name === 'terminal' ? (
          <TerminalScreen
            theme={theme}
            session={route.session}
            client={client}
            onBack={() => setRoute({ name: 'chat', session: route.session })}
          />
        ) : (
          <SettingsScreen
            theme={theme}
            profiles={profiles}
            activeProfile={activeProfile}
            client={client}
            notificationSettings={notificationSettings}
            onUpdateNotifications={handleUpdateNotifications}
            onUpdateTheme={handleUpdateTheme}
            onAddHost={() => setRoute({ name: 'pairing' })}
            onSelectHost={id => void handleSelectHost(id)}
            onRevokeHost={p => void handleRevokeHost(p)}
            onBack={() => setRoute({ name: 'sessions' })}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  boot: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
