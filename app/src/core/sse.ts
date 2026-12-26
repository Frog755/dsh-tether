import type { SseMessage } from './types.ts';

/**
 * Incremental Server-Sent Events parser safe for arbitrary TCP/TLS chunk splits,
 * CRLF line endings, comment lines, and multi-line data fields.
 */
export class SseParser {
  private buffer = '';
  private event = 'message';
  private id: string | undefined;
  private dataLines: string[] = [];

  push(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const out: SseMessage[] = [];
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      const emitted = this.processLine(line);
      if (emitted) out.push(emitted);
      newlineIndex = this.buffer.indexOf('\n');
    }
    return out;
  }

  flush(): SseMessage[] {
    const out: SseMessage[] = [];
    if (this.buffer.length > 0) {
      const line = this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = '';
      const emitted = this.processLine(line);
      if (emitted) out.push(emitted);
    }
    const trailing = this.dispatch();
    if (trailing) out.push(trailing);
    return out;
  }

  private processLine(line: string): SseMessage | null {
    if (line === '') return this.dispatch();
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value || 'message';
    else if (field === 'id' && !value.includes('\0')) this.id = value;
    else if (field === 'data') this.dataLines.push(value);
    return null;
  }

  private dispatch(): SseMessage | null {
    if (this.dataLines.length === 0) {
      this.event = 'message';
      return null;
    }
    const msg: SseMessage = {
      ...(this.id === undefined ? {} : { id: this.id }),
      event: this.event,
      data: this.dataLines.join('\n'),
    };
    this.event = 'message';
    this.dataLines = [];
    return msg;
  }
}

export async function consumeSseStream(
  body: ReadableStream<Uint8Array> | null,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const messages = parser.push(decoder.decode(value, { stream: true }));
      for (const msg of messages) onMessage(msg);
    }
    if (!signal?.aborted) {
      const tail = parser.push(decoder.decode());
      for (const msg of tail) onMessage(msg);
      for (const msg of parser.flush()) onMessage(msg);
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/**
 * React Native-safe incremental SSE transport built on XMLHttpRequest.
 * Hermes/RN's default fetch() does not expose a streaming ReadableStream body,
 * whereas XHR delivers incremental text via `onprogress`.
 */
export function consumeSseWithXhr(
  url: string,
  headers: Record<string, string>,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
  onError?: (status: number, body: string) => Error,
  livenessTimeoutMs = 35_000,
  connectTimeoutMs = 5_000,
): Promise<'cancelled' | 'rotated' | 'server-ended'> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve('cancelled');
    const xhr = new XMLHttpRequest();
    const parser = new SseParser();
    let offset = 0;
    let settled = false;
    let watchdog: ReturnType<typeof setTimeout> | undefined;

    function finish(reason: 'cancelled' | 'rotated' | 'server-ended' | 'connect-timeout' | 'heartbeat-timeout' | 'network-error', error?: unknown) {
      if (settled) return;
      // RN may synchronously dispatch onabort from abort().
      settled = true;
      clearTimeout(watchdog);
      signal?.removeEventListener('abort', cancel);
      xhr.onabort = xhr.onerror = xhr.onprogress = xhr.onreadystatechange = xhr.onload = null;
      if (reason !== 'server-ended') {
        try { xhr.abort(); } catch { /* already closed */ }
      }
      if (reason === 'cancelled' || reason === 'rotated' || reason === 'server-ended') resolve(reason);
      else {
        const message = reason === 'connect-timeout' ? '实时流建连超时' :
          reason === 'heartbeat-timeout' ? '实时流心跳超时' : '网络连接中断';
        reject(Object.assign(error instanceof Error ? error : new Error(message), { reason }));
      }
    }
    function cancel() { finish('cancelled'); }
    function arm(connecting: boolean) {
      clearTimeout(watchdog);
      const ms = connecting ? connectTimeoutMs : livenessTimeoutMs;
      if (ms > 0) watchdog = setTimeout(() => finish(connecting ? 'connect-timeout' : 'heartbeat-timeout'), ms);
    }
    function drain(final: boolean) {
      if (settled || xhr.status < 200 || xhr.status >= 300) return;
      try {
        const text = xhr.responseText || '';
        if (text.length > offset) {
          const delta = text.slice(offset);
          offset = text.length;
          arm(false);
          for (const message of parser.push(delta)) {
            if (settled) return;
            onMessage(message);
          }
        }
        if (final) {
          for (const message of parser.flush()) if (!settled) onMessage(message);
          finish('server-ended');
        } else if (offset >= 2 * 1024 * 1024) finish('rotated');
      } catch (error) { finish('network-error', error); }
    }
    try {
      signal?.addEventListener('abort', cancel, { once: true });
      xhr.open('GET', url, true);
      xhr.timeout = 0;
      for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);
      xhr.onreadystatechange = () => { if (xhr.readyState >= 3) drain(false); };
      xhr.onprogress = () => drain(false);
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) drain(true);
        else finish('network-error', onError?.(xhr.status, xhr.responseText || ''));
      };
      xhr.onerror = xhr.onabort = () => finish('network-error');
      arm(true);
      xhr.send();
    } catch (error) { finish('network-error', error); }
  });
}
