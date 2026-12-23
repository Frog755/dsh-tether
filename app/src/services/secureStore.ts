import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {
  STORAGE_KEYS,
  deviceTokenKey,
  mergeNotificationSettings,
  normalizeTheme,
  sanitizeProfiles,
} from '../core/storage.ts';
import type {
  HostProfile,
  NotificationSettings,
  PendingPairingAttempt,
  ThemeMode,
} from '../core/types.ts';

async function readJson<T>(key: string): Promise<T | null> {
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  await SecureStore.setItemAsync(key, JSON.stringify(value));
}

export async function generatePairingNonce(): Promise<string> {
  const bytes = await Crypto.getRandomBytesAsync(32);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function generateUuid(): string {
  return Crypto.randomUUID();
}

export async function loadProfiles(): Promise<HostProfile[]> {
  return sanitizeProfiles(await readJson<unknown>(STORAGE_KEYS.profiles));
}

export async function saveProfiles(profiles: HostProfile[]): Promise<void> {
  await writeJson(STORAGE_KEYS.profiles, profiles);
}

export async function loadActiveInstanceId(): Promise<string | null> {
  return SecureStore.getItemAsync(STORAGE_KEYS.activeInstanceId);
}

export async function saveActiveInstanceId(instanceId: string | null): Promise<void> {
  if (!instanceId) await SecureStore.deleteItemAsync(STORAGE_KEYS.activeInstanceId);
  else await SecureStore.setItemAsync(STORAGE_KEYS.activeInstanceId, instanceId);
}

export async function loadDeviceToken(instanceId: string): Promise<string | null> {
  return SecureStore.getItemAsync(deviceTokenKey(instanceId));
}

export async function saveDeviceToken(instanceId: string, token: string): Promise<void> {
  await SecureStore.setItemAsync(deviceTokenKey(instanceId), token);
}

export async function deleteDeviceToken(instanceId: string): Promise<void> {
  await SecureStore.deleteItemAsync(deviceTokenKey(instanceId));
}

export async function loadPendingPairing(): Promise<PendingPairingAttempt | null> {
  return readJson<PendingPairingAttempt>(STORAGE_KEYS.pendingPairing);
}

export async function savePendingPairing(attempt: PendingPairingAttempt | null): Promise<void> {
  if (!attempt) await SecureStore.deleteItemAsync(STORAGE_KEYS.pendingPairing);
  else await writeJson(STORAGE_KEYS.pendingPairing, attempt);
}

export async function loadNotificationSettings(): Promise<NotificationSettings> {
  return mergeNotificationSettings(await readJson<unknown>(STORAGE_KEYS.notifications));
}

export async function saveNotificationSettings(settings: NotificationSettings): Promise<void> {
  await writeJson(STORAGE_KEYS.notifications, settings);
}

export async function loadTheme(): Promise<ThemeMode> {
  return normalizeTheme(await SecureStore.getItemAsync(STORAGE_KEYS.theme));
}

export async function saveTheme(mode: ThemeMode): Promise<void> {
  await SecureStore.setItemAsync(STORAGE_KEYS.theme, mode);
}
