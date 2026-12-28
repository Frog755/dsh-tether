import { isRemote } from './remote.ts';
import type {
  AppPreferences,
  FontScalePreset,
  HostProfile,
  NotificationSettings,
  ThemeMode,
} from './types.ts';
import { sanitizeInviteUrl, getProfileEndpoints, mergeDiscoveredEndpoints, normalizeRouteMode } from './client.ts';
import { getBootstrapEndpoints } from './hostDefaults.ts';
import { DEFAULT_NOTIFICATION_SETTINGS } from './notifications.ts';

export const DEFAULT_APP_PREFERENCES: AppPreferences = {
  fontScale: 'standard',
  followReplies: true,
  restoreLastChat: true,
  defaultSendMode: 'queue',
};

export const FONT_SCALE_PX: Record<FontScalePreset, number> = {
  small: 14,
  standard: 16,
  large: 18,
  xlarge: 20,
};

export const STORAGE_KEYS = {
  profiles: 'dsh.profiles.v1',
  activeInstanceId: 'dsh.activeInstanceId.v1',
  pendingPairing: 'dsh.pendingPairing.v1',
  notifications: 'dsh.notifications.v1',
  theme: 'dsh.theme.v1',
  preferences: 'dsh.preferences.v1',
  lastChat: 'dsh.lastChat.v1',
  drafts: 'dsh.drafts.v1',
} as const;

export function drawerCacheKey(instanceId: string): string {
  return `dsh.drawerCache.${instanceId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

export function deviceTokenKey(instanceId: string): string {
  return `dsh.token.${instanceId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

export function sanitizeProfiles(raw: unknown): HostProfile[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is HostProfile => {
      return (
        Boolean(item)
        && typeof item === 'object'
        && typeof (item as HostProfile).instanceId === 'string'
        && Boolean((item as HostProfile).instanceId.trim())
        && (isRemote((item as HostProfile).baseUrl) || Boolean(sanitizeInviteUrl((item as HostProfile).baseUrl)))
        && typeof (item as HostProfile).deviceId === 'string'
      );
    })
    .map(profile => {
      const rawEndpoints = getProfileEndpoints(profile).filter(ep => isRemote(ep.url) || sanitizeInviteUrl(ep.url));
      const bootstrap = getBootstrapEndpoints(profile.instanceId);
      const endpoints =
        bootstrap.length > 0
          ? mergeDiscoveredEndpoints(rawEndpoints, bootstrap).endpoints
          : rawEndpoints;
      const routeMode = normalizeRouteMode(profile.routeMode);
      const matched = endpoints.find(ep => ep.url === profile.baseUrl);
      return {
        ...profile,
        label: typeof profile.label === 'string' ? profile.label : profile.instanceId,
        routePrefix: typeof profile.routePrefix === 'string' && profile.routePrefix.startsWith('/') ? profile.routePrefix : '/api/companion/v1',
        endpoints,
        routeMode,
        ...(matched ? { activeEndpointId: matched.id } : {}),
      };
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

export function mergeAppPreferences(raw: unknown): AppPreferences {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_APP_PREFERENCES };
  const input = raw as Partial<AppPreferences>;
  const scale: FontScalePreset =
    input.fontScale === 'small' ||
    input.fontScale === 'standard' ||
    input.fontScale === 'large' ||
    input.fontScale === 'xlarge'
      ? input.fontScale
      : DEFAULT_APP_PREFERENCES.fontScale;
  return {
    fontScale: scale,
    followReplies: typeof input.followReplies === 'boolean' ? input.followReplies : DEFAULT_APP_PREFERENCES.followReplies,
    restoreLastChat: typeof input.restoreLastChat === 'boolean' ? input.restoreLastChat : DEFAULT_APP_PREFERENCES.restoreLastChat,
    defaultSendMode: input.defaultSendMode === 'steer' ? 'steer' : 'queue',
  };
}

export function reorderProfiles(
  profiles: HostProfile[],
  fromIndex: number,
  toIndex: number,
): HostProfile[] {
  if (
    !Array.isArray(profiles) ||
    profiles.length < 2 ||
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= profiles.length ||
    toIndex >= profiles.length
  ) {
    return profiles;
  }
  const next = [...profiles];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}
