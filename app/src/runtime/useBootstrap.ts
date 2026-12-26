import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking } from 'react-native';
import * as Font from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import { parsePairingInvite } from '../core/client.ts';
import { DEFAULT_NOTIFICATION_SETTINGS } from '../core/notifications.ts';
import { DEFAULT_APP_PREFERENCES } from '../core/storage.ts';
import type {
  AppPreferences,
  HostProfile,
  LastChatRef,
  NotificationSettings,
  ParsedPairingInvite,
  ThemeMode,
} from '../core/types.ts';
import {
  loadActiveInstanceId,
  loadDeviceToken,
  loadLastChat,
  loadNotificationSettings,
  loadPreferences,
  loadProfiles,
  loadTheme,
} from '../services/secureStore.ts';
import { configureAndroidNotificationChannels } from '../services/notifications.ts';
import type { BootLoadingDisplayPhase, BootState } from './types.ts';

export interface BootstrapPayload {
  profiles: HostProfile[];
  initialTarget: { profile: HostProfile; token: string } | null;
  themeMode: ThemeMode;
  notificationSettings: NotificationSettings;
  preferences: AppPreferences;
  lastChat: LastChatRef | null;
  initialInvite: ParsedPairingInvite | null;
}

interface UseBootstrapOptions {
  onReady: (payload: BootstrapPayload) => void;
  onIncomingInvite: (invite: ParsedPairingInvite) => void;
}

function sanitizeBootError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    // Keep error concise and strip potential paths or raw JSON payloads.
    const clean = err.message.replace(/Bearer\s+\S+/gi, '[redacted]').slice(0, 120);
    return `本地配置读取异常：${clean}`;
  }
  return '本地配置读取异常，请重试初始化或进入配对页面。';
}

/**
 * 3-tier resilient bootstrap hook (P0-04 + Section 7.3):
 * - Tier 1 (Required): profiles, activeInstanceId, target device token -> recoverable error UI on failure.
 * - Tier 2 (Degradable): theme, preferences, notification settings, lastChat, initial URL, icons -> defaults on failure.
 * - Tier 3 (Deferred): Android notification channels -> loaded after first screen renders.
 * Never wipes local storage on read error.
 */
export function useBootstrap({
  onReady,
  onIncomingInvite,
}: UseBootstrapOptions) {
  const [bootState, setBootState] = useState<BootState>(() => ({
    status: 'loading',
    stage: '正在恢复工作区…',
    startedAt: Date.now(),
    displayPhase: 'quiet',
  }));
  const [attempt, setAttempt] = useState(0);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onIncomingInviteRef = useRef(onIncomingInvite);
  onIncomingInviteRef.current = onIncomingInvite;

  // Progress boot display phases: 0-300ms quiet -> 300ms-2s brand -> 2-5s stage -> >5s slow recovery.
  useEffect(() => {
    if (bootState.status !== 'loading') return;
    const tBrand = setTimeout(() => {
      setBootState(prev =>
        prev.status === 'loading' && prev.displayPhase === 'quiet'
          ? { ...prev, displayPhase: 'brand' }
          : prev,
      );
    }, 300);
    const tStage = setTimeout(() => {
      setBootState(prev =>
        prev.status === 'loading' && (prev.displayPhase === 'quiet' || prev.displayPhase === 'brand')
          ? { ...prev, displayPhase: 'stage' }
          : prev,
      );
    }, 2_000);
    const tSlow = setTimeout(() => {
      setBootState(prev =>
        prev.status === 'loading' ? { ...prev, displayPhase: 'slow' } : prev,
      );
    }, 5_000);
    return () => {
      clearTimeout(tBrand);
      clearTimeout(tStage);
      clearTimeout(tSlow);
    };
  }, [attempt, bootState.status]);

  useEffect(() => {
    let cancelled = false;

    const updateStage = (stage: string) => {
      if (cancelled) return;
      setBootState(prev => (prev.status === 'loading' ? { ...prev, stage } : prev));
    };

    const run = async () => {
      let currentStage = '读取已配对设备配置';
      try {
        // Tier 1 & Tier 2 run concurrently; Tier 2 calls are individually guarded so they never fail boot.
        updateStage('正在读取设备与外观配置…');
        const [
          loadedProfiles,
          loadedActiveId,
          loadedTheme,
          loadedNotifs,
          loadedPrefs,
          loadedLastChat,
          initialUrl,
        ] = await Promise.all([
          loadProfiles(),
          loadActiveInstanceId(),
          loadTheme().catch((): ThemeMode => 'dark'),
          loadNotificationSettings().catch((): NotificationSettings => DEFAULT_NOTIFICATION_SETTINGS),
          loadPreferences().catch((): AppPreferences => DEFAULT_APP_PREFERENCES),
          loadLastChat().catch((): LastChatRef | null => null),
          Linking.getInitialURL().catch(() => null),
          Font.loadAsync(Ionicons.font).catch(() => null),
        ]);
        if (cancelled) return;

        // Auto-select the first paired host ONLY during initial bootstrap (P0-01).
        const targetProfile =
          loadedProfiles.find(p => p.instanceId === loadedActiveId) ?? loadedProfiles[0] ?? null;

        let initialTarget: { profile: HostProfile; token: string } | null = null;
        if (targetProfile) {
          currentStage = '读取目标设备访问凭据';
          updateStage('正在校验设备连接状态…');
          const token = (await loadDeviceToken(targetProfile.instanceId)) || '';
          if (cancelled) return;
          initialTarget = { profile: targetProfile, token };
        }

        const initialInvite = initialUrl ? parsePairingInvite(initialUrl) : null;

        onReadyRef.current({
          profiles: loadedProfiles,
          initialTarget,
          themeMode: loadedTheme,
          notificationSettings: loadedNotifs,
          preferences: loadedPrefs,
          lastChat: loadedLastChat,
          initialInvite,
        });

        setBootState({ status: 'ready' });

        void configureAndroidNotificationChannels().catch(() => {});
      } catch (err) {
        if (cancelled) return;
        setBootState({
          status: 'recoverable-error',
          stage: currentStage,
          message: sanitizeBootError(err),
        });
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // Listen for runtime deep-link pairing invites.
  useEffect(() => {
    const sub = Linking.addEventListener('url', event => {
      const invite = parsePairingInvite(event.url);
      if (invite) {
        onIncomingInviteRef.current(invite);
      }
    });
    return () => sub.remove();
  }, []);

  const retryBootstrap = useCallback(() => {
    setBootState({
      status: 'loading',
      stage: '正在重新初始化…',
      startedAt: Date.now(),
      displayPhase: 'brand',
    });
    setAttempt(a => a + 1);
  }, []);

  const enterPairingFallback = useCallback(() => {
    setBootState({ status: 'ready' });
  }, []);

  return {
    bootState,
    retryBootstrap,
    enterPairingFallback,
  };
}
