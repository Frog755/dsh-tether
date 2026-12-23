import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { NotificationDescriptor } from '../core/notifications.ts';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export async function configureAndroidNotificationChannels(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('dsh-events', {
      name: 'DSH 任务状态',
      importance: Notifications.AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync('dsh-interactions', {
      name: 'DSH 审批与提问',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 200, 120, 200],
    });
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

export async function presentLocalNotification(descriptor: NotificationDescriptor): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    content: {
      title: descriptor.title,
      body: descriptor.body,
      data: descriptor.data,
      ...(Platform.OS === 'android' ? { channelId: descriptor.channelId } : {}),
    },
    trigger: null,
  });
}

export function subscribeNotificationTap(
  onTap: (data: { instanceId: string; sessionId: string }) => void,
): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener(response => {
    const data = response.notification.request.content.data as Record<string, unknown> | undefined;
    if (typeof data?.instanceId === 'string' && typeof data?.sessionId === 'string') {
      onTap({ instanceId: data.instanceId, sessionId: data.sessionId });
    }
  });
  return () => sub.remove();
}
