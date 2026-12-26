export interface PersistenceErrorEvent {
  key: string;
  version: number;
  message: string;
}

interface PendingWrite {
  version: number;
  writeFn: () => Promise<void>;
}

interface KeySlot {
  version: number;
  inFlight: boolean;
  pending: PendingWrite | null;
  timer: ReturnType<typeof setTimeout> | null;
  drainWaiters: Array<() => void>;
}

/**
 * Serialized, coalescing per-key persistence queue.
 *
 * Guarantees:
 * - Never runs concurrent writes to the same logical storage key.
 * - Rapid updates coalesce to the latest version rather than racing out of order.
 * - Optional debounceMs throttles frequent cache writes (e.g., >=15s for drawer cache).
 * - flush() / flushAll() immediately commits pending debounced writes (e.g., on AppState background).
 */
export class PersistenceQueue {
  private readonly slots = new Map<string, KeySlot>();
  private readonly onError?: (event: PersistenceErrorEvent) => void;

  constructor(opts?: { onError?: (event: PersistenceErrorEvent) => void }) {
    this.onError = opts?.onError;
  }

  private getOrCreateSlot(key: string): KeySlot {
    let slot = this.slots.get(key);
    if (!slot) {
      slot = {
        version: 0,
        inFlight: false,
        pending: null,
        timer: null,
        drainWaiters: [],
      };
      this.slots.set(key, slot);
    }
    return slot;
  }

  enqueue(key: string, writeFn: () => Promise<void>, opts?: { debounceMs?: number }): number {
    const slot = this.getOrCreateSlot(key);
    slot.version += 1;
    const version = slot.version;
    slot.pending = { version, writeFn };

    const debounceMs = opts?.debounceMs ?? 0;
    if (debounceMs > 0) {
      if (!slot.timer && !slot.inFlight) {
        slot.timer = setTimeout(() => {
          slot.timer = null;
          void this.pump(key, slot);
        }, debounceMs);
      }
      return version;
    }

    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    if (!slot.inFlight) {
      void this.pump(key, slot);
    }
    return version;
  }

  cancel(key: string): void {
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    slot.pending = null;
    if (!slot.inFlight) {
      this.resolveWaiters(slot);
      this.slots.delete(key);
    }
  }

  async flush(key: string): Promise<void> {
    const slot = this.slots.get(key);
    if (!slot) return;
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    if (!slot.inFlight && slot.pending) {
      void this.pump(key, slot);
    }
    if (!slot.inFlight && !slot.pending) return;
    await new Promise<void>(resolve => {
      slot.drainWaiters.push(resolve);
    });
  }

  async flushAll(): Promise<void> {
    const keys = Array.from(this.slots.keys());
    await Promise.allSettled(keys.map(k => this.flush(k)));
  }

  hasPending(key?: string): boolean {
    if (key) {
      const slot = this.slots.get(key);
      return Boolean(slot && (slot.inFlight || slot.pending || slot.timer));
    }
    for (const slot of this.slots.values()) {
      if (slot.inFlight || slot.pending || slot.timer) return true;
    }
    return false;
  }

  private resolveWaiters(slot: KeySlot): void {
    const waiters = slot.drainWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  private async pump(key: string, slot: KeySlot): Promise<void> {
    if (slot.inFlight) return;
    slot.inFlight = true;
    try {
      while (slot.pending) {
        const next = slot.pending;
        slot.pending = null;
        try {
          await next.writeFn();
        } catch (err) {
          const message = err instanceof Error ? err.message : '存储写入失败';
          this.onError?.({ key, version: next.version, message });
        }
      }
    } finally {
      slot.inFlight = false;
      if (!slot.pending && !slot.timer) {
        this.resolveWaiters(slot);
      } else if (slot.pending && !slot.timer) {
        void this.pump(key, slot);
      }
    }
  }
}
