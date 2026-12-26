import { useCallback, useEffect, useRef } from 'react';
import { NotificationDeduplicator } from '../core/notifications.ts';
import { getSessionTitle } from '../core/sync.ts';
import type { HostProfile, NotificationSettings } from '../core/types.ts';
import type { DrawerCacheData } from '../components/DrawerModal.tsx';
import {
  getInitialNotificationTap,
  presentLocalNotification,
  setBackgroundMonitorRunning,
  subscribeNotificationTap,
} from '../services/notifications.ts';
import { getMcpNodeStatus, syncMcpHostTarget } from '../services/mcpNode.ts';
import { isActiveDisplaySession } from './navigation.ts';
import {
  BoundedTimestampSet,
  formatTransitionCopyForOutcome,
  inferTurnOutcomeFromSession,
} from './syncHelpers.ts';
import type { ActiveHostState } from './types.ts';

interface UseNotificationCoordinatorOptions {
  bootReady: boolean;
  profiles: HostProfile[];
  activeHost: ActiveHostState;
  notificationSettings: NotificationSettings;
  onNavigateToSession: (instanceId: string, sessionId: string) => void;
}

/**
 * Coordinates cross-host task transition notifications, bounded tap deduplication,
 * and Android Foreground Service + MCP host target sync (P1-07, P1-08, Section 6).
 */
export function useNotificationCoordinator({
  bootReady,
  profiles,
  activeHost,
  notificationSettings,
  onNavigateToSession,
}: UseNotificationCoordinatorOptions) {
  const notificationDedupRef = useRef(new NotificationDeduplicator(5_000));
  // Tracks ONLY live-observed running state per `${instanceId}:${sessionId}` (never hydrated cache!).
  const observedLiveRunningRef = useRef<Map<string, boolean>>(new Map());
  // Bounded TTL + capacity cache for notification tap IDs (P1-07).
  const handledTapIdsRef = useRef(new BoundedTimestampSet(10 * 60_000, 200));
  // Buffer an initial notification tap if it arrives before profiles are loaded.
  const pendingTapRef = useRef<{ instanceId: string; sessionId: string; responseId: string } | null>(null);

  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;
  const notificationSettingsRef = useRef(notificationSettings);
  notificationSettingsRef.current = notificationSettings;
  const onNavigateRef = useRef(onNavigateToSession);
  onNavigateRef.current = onNavigateToSession;

  /**
   * Called strictly by `useDrawerSync` on LIVE server session fetches (never on persisted cache hydration).
   * Prevents stale persisted `running: true` from firing false completion notifications on cold start (P1-08).
   */
  const handleLiveHostSessions = useCallback((instanceId: string, cache: DrawerCacheData) => {
    const currentProfiles = profilesRef.current;
    const host = currentProfiles.find(p => p.instanceId === instanceId);
    if (!host) return;

    const settings = notificationSettingsRef.current;
    const multiHost = currentProfiles.length > 1;
    const archived = new Set(cache.archivedIds);
    const observed = observedLiveRunningRef.current;
    const seenKeysForHost = new Set<string>();

    for (const session of cache.sessions) {
      if (!isActiveDisplaySession(session, archived)) continue;
      const key = `${instanceId}:${session.sessionId}`;
      seenKeysForHost.add(key);

      const wasRunning = observed.get(key) === true;
      const isRunning = Boolean(session.running);
      observed.set(key, isRunning);

      if (wasRunning && !isRunning) {
        const outcome = inferTurnOutcomeFromSession(session);
        const sessionLabel = getSessionTitle(session);
        const copy = formatTransitionCopyForOutcome(
          outcome,
          sessionLabel,
          multiHost ? host.label : undefined,
        );
        if (!copy) continue;

        const baseNote = notificationDedupRef.current.evaluateSessionTransition(
          instanceId,
          session,
          true,
          settings,
          Date.now(),
          sessionLabel,
          multiHost ? host.label : undefined,
        );
        if (baseNote) {
          const accurateNote = {
            ...baseNote,
            title: copy.title,
            body: copy.body,
          };
          void presentLocalNotification(accurateNote).catch(err => {
            console.warn('[Notifications] transition notification failed:', err);
          });
        }
      }
    }

    // Prune sessions that disappeared from this host's active list.
    const prefix = `${instanceId}:`;
    for (const key of observed.keys()) {
      if (key.startsWith(prefix) && !seenKeysForHost.has(key)) {
        observed.delete(key);
      }
    }
  }, []);

  const handleNotificationTap = useCallback(
    (tap: { instanceId: string; sessionId: string; responseId: string }) => {
      if (handledTapIdsRef.current.has(tap.responseId)) return;
      const match = profilesRef.current.find(p => p.instanceId === tap.instanceId);
      if (!match) {
        // Profiles may still be booting; keep as pending until ready.
        pendingTapRef.current = tap;
        return;
      }
      handledTapIdsRef.current.add(tap.responseId);
      pendingTapRef.current = null;
      onNavigateRef.current(tap.instanceId, tap.sessionId);
    },
    [],
  );

  // Subscribe to notification taps and flush any pending tap once profiles are loaded.
  useEffect(() => {
    if (!bootReady || profiles.length === 0) return;

    if (pendingTapRef.current) {
      const pending = pendingTapRef.current;
      pendingTapRef.current = null;
      handleNotificationTap(pending);
    }

    void getInitialNotificationTap().then(tap => {
      if (tap) handleNotificationTap(tap);
    });
    return subscribeNotificationTap(handleNotificationTap);
  }, [bootReady, handleNotificationTap, profiles.length]);

  // Sync Android Foreground Service & native MCP worker target lifecycle (Section 6).
  const activeProfile = activeHost.status === 'ready' ? activeHost.profile : null;
  const activeToken = activeHost.status === 'ready' ? activeHost.token : '';

  useEffect(() => {
    if (!bootReady) return;
    let cancelled = false;
    void (async () => {
      try {
        await syncMcpHostTarget(activeProfile, activeToken);
        if (cancelled) return;
        const mcpStatus = await getMcpNodeStatus();
        if (cancelled) return;
        const mcpNeedsService = Boolean(
          mcpStatus?.enabled && !mcpStatus.killSwitch && activeProfile && activeToken,
        );
        const shouldRun = Boolean(
          (notificationSettings.backgroundMonitor || mcpNeedsService) && profiles.length > 0,
        );
        await setBackgroundMonitorRunning(shouldRun);
      } catch {
        // Ignore native service errors on non-Android or unsupported builds.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    bootReady,
    notificationSettings.backgroundMonitor,
    profiles.length,
    activeProfile,
    activeToken,
  ]);

  const disposeHostNotifications = useCallback((instanceId: string) => {
    const prefix = `${instanceId}:`;
    for (const key of observedLiveRunningRef.current.keys()) {
      if (key.startsWith(prefix)) {
        observedLiveRunningRef.current.delete(key);
      }
    }
  }, []);

  return {
    notificationDedup: notificationDedupRef.current,
    handleLiveHostSessions,
    disposeHostNotifications,
  };
}
