import type { HostProfile, NotificationSettings, ThemeMode } from './types.ts';
import { DEFAULT_NOTIFICATION_SETTINGS } from './notifications.ts';

export const STORAGE_KEYS = {
  profiles: 'dsh.profiles.v1',
  activeInstanceId: 'dsh.activeInstanceId.v1',
  pendingPairing: 'dsh.pendingPairing.v1',
  notifications: 'dsh.notifications.v1',
  theme: 'dsh.theme.v1',
} as const;

export function deviceTokenKey(instanceId: string): string {
  return `dsh.token.${instanceId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

export function sanitizeProfiles(raw: unknown): HostProfile[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is HostProfile => {
    return (
      Boolean(item)
      && typeof item === 'object'
      && typeof (item as HostProfile).instanceId === 'string'
      && typeof (item as HostProfile).baseUrl === 'string'
      && typeof (item as HostProfile).deviceId === 'string'
    );
  });
}

export function mergeNotificationSettings(raw: unknown): NotificationSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_NOTIFICATION_SETTINGS };
  const input = raw as Partial<NotificationSettings>;
  return {
    turnEnd: typeof input.turnEnd === 'boolean' ? input.turnEnd : DEFAULT_NOTIFICATION_SETTINGS.turnEnd,
    approval: typeof input.approval === 'boolean' ? input.approval : DEFAULT_NOTIFICATION_SETTINGS.approval,
    question: typeof input.question === 'boolean' ? input.question : DEFAULT_NOTIFICATION_SETTINGS.question,
    backgroundMonitor:
      typeof input.backgroundMonitor === 'boolean'
        ? input.backgroundMonitor
        : DEFAULT_NOTIFICATION_SETTINGS.backgroundMonitor,
  };
}

export function normalizeTheme(raw: unknown): ThemeMode {
  return raw === 'light' ? 'light' : 'dark';
}
