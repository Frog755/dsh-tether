import { Linking, NativeModules, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import {
  CHANNEL_EVENTS,
  CHANNEL_INTERACTIONS,
  finishNotification,
  type NotificationDescriptor,
} from '../core/notifications.ts';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

interface TetherMonitorNativeModule {
  start?: () => Promise<boolean>;
  stop?: () => Promise<boolean>;
  isRunning?: () => Promise<boolean>;
}

const nativeMonitor: TetherMonitorNativeModule | undefined =
  Platform.OS === 'android'
    ? (NativeModules.TetherMonitor as TetherMonitorNativeModule | undefined)
    : undefined;

export async function configureAndroidNotificationChannels(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_EVENTS, {
      name: 'Tether 任务状态',
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      enableVibrate: true,
      vibrationPattern: [0, 180, 100, 180],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    });
    await Notifications.setNotificationChannelAsync(CHANNEL_INTERACTIONS, {
      name: 'Tether 审批与提问',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
      enableVibrate: true,
      vibrationPattern: [0, 220, 120, 220],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    });
    // Clean up legacy v1 channels so Android settings only show current channels.
    await Promise.allSettled([
      Notifications.deleteNotificationChannelAsync('dsh-events'),
      Notifications.deleteNotificationChannelAsync('dsh-interactions'),
    ]);
  }
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return true;
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted;
}

export async function getNotificationPermissionGranted(): Promise<boolean> {
  const status = await Notifications.getPermissionsAsync();
  return status.granted;
}

export async function openSystemNotificationSettings(): Promise<void> {
  await Linking.openSettings();
}

export async function presentLocalNotification(descriptor: NotificationDescriptor): Promise<string> {
  try {
    const id = await scheduleLocal(descriptor);
    finishNotification(descriptor, true);
    return id;
  } catch (error) {
    finishNotification(descriptor, false);
    throw error;
  }
}

function scheduleLocal(descriptor: NotificationDescriptor) {
  const isUrgent = descriptor.channelId === CHANNEL_INTERACTIONS;
  return Notifications.scheduleNotificationAsync({
    content: {
      title: descriptor.title,
      body: descriptor.body,
      data: descriptor.data,
      sound: true,
      ...(Platform.OS === 'android'
        ? {
            priority: isUrgent
              ? Notifications.AndroidNotificationPriority.MAX
              : Notifications.AndroidNotificationPriority.HIGH,
            vibrate: isUrgent ? [0, 220, 120, 220] : [0, 180, 100, 180],
          }
        : {}),
    },
    // CRITICAL (expo-notifications ~0.29): channelId MUST be in trigger on Android,
    // otherwise Android falls back to expo_notifications_fallback_notification_channel.
    trigger: Platform.OS === 'android' ? { channelId: descriptor.channelId } : null,
  });
}

export async function setBackgroundMonitorRunning(enabled: boolean): Promise<boolean> {
  if (Platform.OS !== 'android' || !nativeMonitor) return false;
  try {
    if (enabled && nativeMonitor.start) {
      return Boolean(await nativeMonitor.start());
    }
    if (!enabled && nativeMonitor.stop) {
      await nativeMonitor.stop();
      return false;
    }
  } catch (err) {
    console.warn('[TetherMonitor] failed to update background monitor:', err);
  }
  return false;
}

function extractTapPayload(
  response: Notifications.NotificationResponse | null | undefined,
): { instanceId: string; sessionId: string; responseId: string } | null {
  if (!response) return null;
  const data = response.notification.request.content.data as Record<string, unknown> | undefined;
  if (
    typeof data?.instanceId === 'string' &&
    data.instanceId.length > 0 &&
    typeof data?.sessionId === 'string' &&
    data.sessionId.length > 0
  ) {
    return {
      instanceId: data.instanceId,
      sessionId: data.sessionId,
      responseId: response.notification.request.identifier,
    };
  }
  return null;
}

export async function getInitialNotificationTap(): Promise<{
  instanceId: string;
  sessionId: string;
  responseId: string;
} | null> {
  try {
    const response = await Notifications.getLastNotificationResponseAsync();
    return extractTapPayload(response);
  } catch {
    return null;
  }
}

export function subscribeNotificationTap(
  onTap: (data: { instanceId: string; sessionId: string; responseId: string }) => void,
): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener(response => {
    const payload = extractTapPayload(response);
    if (payload) onTap(payload);
  });
  return () => sub.remove();
}
