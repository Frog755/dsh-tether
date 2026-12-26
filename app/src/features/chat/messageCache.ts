import type { ChatDisplayMessage, ModelSelection, ProviderModels } from '../../core/types.ts';

const MAX_CACHED_SESSIONS = 10;
const MAX_CACHE_CHAR_BUDGET = 1_500_000;
const HOST_MODELS_CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHED_HOSTS = 12;

interface CachedSessionEntry {
  messages: ChatDisplayMessage[];
  approxChars: number;
  updatedAt: number;
}

function estimateMessagesChars(messages: ChatDisplayMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += (m.text?.length ?? 0) + (m.thinking?.length ?? 0) + (m.toolArgs?.length ?? 0) + 64;
    if (m.traceSteps) {
      for (const s of m.traceSteps) {
        total += (s.title?.length ?? 0) + (s.detail?.length ?? 0) + 24;
      }
    }
  }
  return total;
}

class SessionMessageLruCache {
  private map = new Map<string, CachedSessionEntry>();
  private totalChars = 0;

  get(key: string): ChatDisplayMessage[] | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.messages;
  }

  set(key: string, messages: ChatDisplayMessage[]): void {
    const existing = this.map.get(key);
    if (existing) {
      this.totalChars -= existing.approxChars;
      this.map.delete(key);
    }
    const approxChars = estimateMessagesChars(messages);
    this.map.set(key, { messages, approxChars, updatedAt: Date.now() });
    this.totalChars += approxChars;
    this.evictIfNeeded(key);
  }

  delete(key: string): void {
    const existing = this.map.get(key);
    if (!existing) return;
    this.totalChars -= existing.approxChars;
    this.map.delete(key);
  }

  private evictIfNeeded(protectedKey: string): void {
    while (this.map.size > MAX_CACHED_SESSIONS || (this.totalChars > MAX_CACHE_CHAR_BUDGET && this.map.size > 1)) {
      const oldestKey = this.map.keys().next().value;
      if (!oldestKey || oldestKey === protectedKey) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) {
        this.totalChars -= oldest.approxChars;
      }
      this.map.delete(oldestKey);
    }
  }
}

export const sessionMessagesCache = new SessionMessageLruCache();

interface CachedHostModels {
  providers: ProviderModels[];
  defaultSelection: ModelSelection | null;
  fetchedAt: number;
}

const hostModelsMap = new Map<string, CachedHostModels>();

export function getCachedHostModels(instanceId: string): CachedHostModels | null {
  const entry = hostModelsMap.get(instanceId);
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= HOST_MODELS_CACHE_TTL_MS) {
    hostModelsMap.delete(instanceId);
    return null;
  }
  return entry;
}

export function setCachedHostModels(
  instanceId: string,
  providers: ProviderModels[],
  defaultSelection: ModelSelection | null,
): void {
  if (hostModelsMap.has(instanceId)) {
    hostModelsMap.delete(instanceId);
  }
  hostModelsMap.set(instanceId, {
    providers,
    defaultSelection,
    fetchedAt: Date.now(),
  });
  while (hostModelsMap.size > MAX_CACHED_HOSTS) {
    const oldestKey = hostModelsMap.keys().next().value;
    if (!oldestKey) break;
    hostModelsMap.delete(oldestKey);
  }
}
