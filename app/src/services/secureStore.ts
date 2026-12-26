import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {
  STORAGE_KEYS,
  deviceTokenKey,
  drawerCacheKey,
  mergeAppPreferences,
  mergeNotificationSettings,
  normalizeTheme,
  sanitizeProfiles,
} from '../core/storage.ts';
import type {
  AppPreferences,
  HostProfile,
  LastChatRef,
  NotificationSettings,
  PendingPairingAttempt,
  SessionSummary,
  ThemeMode,
  WorkspaceView,
} from '../core/types.ts';

import { createRecordStore } from '../core/recordStore.ts';

const records = createRecordStore(SecureStore, generateUuid);

async function readJson<T>(key: string): Promise<T | null> {
  const raw = await records.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (key === STORAGE_KEYS.profiles) throw new Error('无法读取宿主列表，请重试');
    return null;
  }
}

async function writeJson(key: string, value: unknown) {
  await records.set(key, JSON.stringify(value));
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
  return records.get(STORAGE_KEYS.activeInstanceId);
}

export async function saveActiveInstanceId(instanceId: string | null): Promise<void> {
  if (!instanceId) await records.set(STORAGE_KEYS.activeInstanceId, null);
  else await records.set(STORAGE_KEYS.activeInstanceId, instanceId);
}

export async function loadDeviceToken(instanceId: string): Promise<string | null> {
  return records.get(deviceTokenKey(instanceId));
}

export async function saveDeviceToken(instanceId: string, token: string): Promise<void> {
  await records.set(deviceTokenKey(instanceId), token);
}

export async function deleteDeviceToken(instanceId: string): Promise<void> {
  await records.set(deviceTokenKey(instanceId), null);
}

export async function loadPendingPairing(): Promise<PendingPairingAttempt | null> {
  const pending = await readJson<PendingPairingAttempt & { expiresAt?: number }>(STORAGE_KEYS.pendingPairing);
  if (!pending) return null;
  if (typeof pending.expiresAt !== 'number' || Date.now() >= pending.expiresAt) {
    await records.update(STORAGE_KEYS.pendingPairing, raw => raw === JSON.stringify(pending) ? null : raw);
    return null;
  }
  return pending;
}

export async function savePendingPairing(attempt: PendingPairingAttempt | null): Promise<void> {
  if (!attempt) await records.set(STORAGE_KEYS.pendingPairing, null);
  else await writeJson(STORAGE_KEYS.pendingPairing, { ...attempt, expiresAt: Date.now() + 600_000 });
}

export async function loadNotificationSettings(): Promise<NotificationSettings> {
  return mergeNotificationSettings(await readJson<unknown>(STORAGE_KEYS.notifications));
}

export async function saveNotificationSettings(settings: NotificationSettings): Promise<void> {
  await writeJson(STORAGE_KEYS.notifications, settings);
}

export async function loadTheme(): Promise<ThemeMode> {
  return normalizeTheme(await records.get(STORAGE_KEYS.theme));
}

export async function saveTheme(mode: ThemeMode): Promise<void> {
  await records.set(STORAGE_KEYS.theme, mode);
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
  if (!ref) await records.set(STORAGE_KEYS.lastChat, null);
  else await writeJson(STORAGE_KEYS.lastChat, ref);
}

type DraftIndex = Array<{ session: string; id: string; updatedAt: number }>;
const draftIndexKey = 'dsh.draftIndex.v2';
let draftQueue = Promise.resolve();

function withDrafts<T>(operation: (index: DraftIndex) => Promise<T>): Promise<T> {
  const result = draftQueue.then(async () => {
    let index = await readJson<DraftIndex>(draftIndexKey);
    if (!index) {
      const legacy = await readJson<Record<string, string>>(STORAGE_KEYS.drafts) ?? {};
      index = [];
      for (const [session, text] of Object.entries(legacy)) {
        if (typeof text !== 'string' || !text.trim()) continue;
        const id = 'dsh.draft.' + generateUuid();
        await records.set(id, text);
        index.push({ session, id, updatedAt: Date.now() });
      }
      await writeJson(draftIndexKey, index);
      if (await records.get(draftIndexKey) === JSON.stringify(index)) await records.set(STORAGE_KEYS.drafts, null);
    }
    return operation(index);
  });
  draftQueue = result.then(() => {}, () => {});
  return result;
}

export function loadDrafts(): Promise<Record<string, string>> {
  return withDrafts(async index => Object.fromEntries(await Promise.all(
    index.map(async row => [row.session, await records.get(row.id) ?? ''] as const),
  )));
}

export function loadDraft(session: string) {
  return withDrafts(async index => {
    const row = index.find(item => item.session === session);
    return row ? await records.get(row.id) ?? '' : '';
  });
}

export function saveDraft(session: string, text: string) {
  return withDrafts(async index => {
    const next = index.filter(row => row.session !== session);
    const id = 'dsh.draft.' + generateUuid();
    if (text.trim()) {
      await records.set(id, text);
      next.push({ session, id, updatedAt: Date.now() });
    }
    const recent = next.sort((a,b) => a.updatedAt - b.updatedAt).slice(-20);
    try {
      await writeJson(draftIndexKey, recent);
    } catch (error) {
      if (text.trim()) await records.set(id, null).catch(() => {});
      throw error;
    }
    const keep = new Set(recent.map(row => row.id));
    for (const row of index) if (!keep.has(row.id)) await records.set(row.id, null).catch(() => {});
  });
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
    // Keep the disposable drawer snapshot within the project byte budget.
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
      await records.set(drawerCacheKey(instanceId), serialized);
    }
  } catch {
    // Ignore storage quota errors; in-memory cache still works.
  }
}
