// Publish a generation only after all its chunks have been read back.
// Legacy values without a header are still readable until the next save.
export interface KeyValueStore {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

export function splitUtf8(text: string, limit = 1950) {
  const parts: string[] = [];
  let size = 0, part = '';
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    const bytes = cp <= 127 ? 1 : cp <= 2047 ? 2 : cp <= 65535 ? 3 : 4;
    if (size + bytes > limit) {
      parts.push(part);
      part = '';
      size = 0;
    }
    part += char;
    size += bytes;
  }
  parts.push(part);
  return parts;
}

export function createRecordStore(kv: KeyValueStore, uuid: () => string) {
  const tails = new Map<string, Promise<void>>();
  function serial<T>(key: string, op: () => Promise<T>) {
    const task = (tails.get(key) ?? Promise.resolve()).then(op);
    const tail = task.then(() => {}, () => {});
    tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return task;
  }
  const chunkKeys = (key: string, raw: string | null) => {
    if (!raw?.startsWith('@chunks.')) return [];
    const match = /^@chunks\.([a-zA-Z0-9-]+)\.([1-9]\d{0,4})$/.exec(raw);
    if (!match) throw new Error('本地记录索引损坏');
    return Array.from({ length: Number(match[2]) }, (_, i) => key + '.' + match[1] + '.' + i);
  };
  async function read(key: string) {
    const raw = await kv.getItemAsync(key);
    const keys = chunkKeys(key, raw);
    if (!keys.length) return raw;
    let result = '';
    for (const part of keys) {
      const text = await kv.getItemAsync(part);
      if (text === null) throw new Error('本地记录不完整，请重试');
      result += text;
    }
    return result;
  }
  const discard = async (keys: string[]) => {
    for (const chunk of keys) await kv.deleteItemAsync(chunk).catch(() => {});
  };
  async function write(key: string, value: string | null) {
    const old = await kv.getItemAsync(key);
    if (value === old) return;
    const previous = chunkKeys(key, old);
    if (value === null) await kv.deleteItemAsync(key);
    else {
      const chunks = splitUtf8(value);
      if (chunks.length === 1 && !value.startsWith('@chunks.')) await kv.setItemAsync(key, value);
      else {
        const header = '@chunks.' + uuid() + '.' + chunks.length;
        const keys = chunkKeys(key, header);
        try {
          for (let i = 0; i < keys.length; i++) {
            await kv.setItemAsync(keys[i], chunks[i]);
            if (await kv.getItemAsync(keys[i]) !== chunks[i]) throw new Error('本地记录写入校验失败');
          }
          await kv.setItemAsync(key, header);
        } catch (error) {
          await discard(keys);
          throw error;
        }
      }
    }
    await discard(previous);
  }
  return {
    get: (key: string) => serial(key, () => read(key)),
    set: (key: string, value: string | null) => serial(key, () => write(key, value)),
    update: (key: string, change: (old: string | null) => string | null) =>
      serial(key, async () => write(key, change(await read(key)))),
  };
}
