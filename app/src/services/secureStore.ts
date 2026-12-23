import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {
  STORAGE_KEYS,
  deviceTokenKey,
  drawerCacheKey,
  mergeAppPreferences,
  mergeNotificationSettings,
  normalizeTheme,
  sanitizeBookmarks,
  sanitizeNotes,
  sanitizeProfiles,
} from '../core/storage.ts';
import type {
  AppPreferences,
  BookmarkItem,
  HostProfile,
  LastChatRef,
  NoteItem,
  NotificationSettings,
  PendingPairingAttempt,
  SessionSummary,
  ThemeMode,
  WorkspaceView,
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

export async function loadPreferences(): Promise<AppPreferences> {
  return mergeAppPreferences(await readJson<unknown>(STORAGE_KEYS.preferences));
}

export async function savePreferences(prefs: AppPreferences): Promise<void> {
  await writeJson(STORAGE_KEYS.preferences, prefs);
}

export async function loadLastChat(): Promise<LastChatRef | null> {
  const val = await readJson<LastChatRef>(STORAGE_KEYS.lastChat);
  if (!val || typeof val.instanceId !== 'string' || typeof val.sessionId !== 'string') return null;
  return val;
}

export async function saveLastChat(ref: LastChatRef | null): Promise<void> {
  if (!ref) await SecureStore.deleteItemAsync(STORAGE_KEYS.lastChat);
  else await writeJson(STORAGE_KEYS.lastChat, ref);
}

export async function loadBookmarks(): Promise<BookmarkItem[]> {
  return sanitizeBookmarks(await readJson<unknown>(STORAGE_KEYS.bookmarks));
}

export async function saveBookmarks(items: BookmarkItem[]): Promise<void> {
  await writeJson(STORAGE_KEYS.bookmarks, items.slice(0, 100));
}

export async function loadDrafts(): Promise<Record<string, string>> {
  const raw = await readJson<Record<string, string>>(STORAGE_KEYS.drafts);
  return raw && typeof raw === 'object' ? raw : {};
}

export async function saveDraft(sessionKey: string, text: string): Promise<void> {
  const drafts = await loadDrafts();
  if (!text.trim()) {
    delete drafts[sessionKey];
  } else {
    drafts[sessionKey] = text.slice(0, 4000);
  }
  // Keep at most 20 recent drafts to stay well within SecureStore limits.
  const entries = Object.entries(drafts).slice(-20);
  await writeJson(STORAGE_KEYS.drafts, Object.fromEntries(entries));
}

export async function loadNotes(): Promise<NoteItem[]> {
  return sanitizeNotes(await readJson<unknown>(STORAGE_KEYS.notes));
}

export async function saveNotes(notes: NoteItem[]): Promise<void> {
  await writeJson(STORAGE_KEYS.notes, notes);
}

export interface PersistedDrawerCache {
  sessions: SessionSummary[];
  workspaces: WorkspaceView[];
  archivedIds: string[];
  pinnedIds: string[];
  savedAt: number;
}

export async function loadDrawerCache(instanceId: string): Promise<PersistedDrawerCache | null> {
  try {
    const raw = await readJson<PersistedDrawerCache>(drawerCacheKey(instanceId));
    if (!raw || !Array.isArray(raw.sessions)) return null;
    return {
      sessions: raw.sessions,
      workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
      archivedIds: Array.isArray(raw.archivedIds) ? raw.archivedIds : [],
      pinnedIds: Array.isArray(raw.pinnedIds) ? raw.pinnedIds : [],
      savedAt: typeof raw.savedAt === 'number' ? raw.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export async function saveDrawerCache(instanceId: string, cache: Omit<PersistedDrawerCache, 'savedAt'>): Promise<void> {
  try {
    // Stay strictly under Android SecureStore's 2048-byte UTF-8 limit to avoid warnings and slow writes.
    const utf8Bytes = (s: string) => {
      let bytes = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
      }
      return bytes;
    };
    const compactSessions: SessionSummary[] = cache.sessions.slice(0, 10).map(s => ({
      sessionId: s.sessionId,
      ...(s.title ? { title: s.title.slice(0, 32) } : {}),
      ...(s.cwd ? { cwd: s.cwd } : {}),
      ...(typeof s.updatedAt === 'number' ? { updatedAt: s.updatedAt } : {}),
      ...(s.running ? { running: true } : {}),
    }));
    const compactWorkspaces: WorkspaceView[] = cache.workspaces.slice(0, 6).map(w => ({
      workspaceId: w.workspaceId,
      path: w.path,
      title: w.title.slice(0, 24),
      sessionIds: (w.sessionIds || []).slice(0, 4),
    }));
    let serialized = JSON.stringify({
      sessions: compactSessions,
      workspaces: compactWorkspaces,
      archivedIds: cache.archivedIds.slice(0, 6),
      pinnedIds: cache.pinnedIds.slice(0, 5),
      savedAt: Date.now(),
    });
    if (utf8Bytes(serialized) > 1900) {
      serialized = JSON.stringify({
        sessions: compactSessions.slice(0, 5),
        workspaces: compactWorkspaces.slice(0, 3),
        archivedIds: [],
        pinnedIds: cache.pinnedIds.slice(0, 3),
        savedAt: Date.now(),
      });
    }
    if (utf8Bytes(serialized) <= 1950) {
      await SecureStore.setItemAsync(drawerCacheKey(instanceId), serialized);
    }
  } catch {
    // Ignore storage quota errors; in-memory cache still works.
  }
}
