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
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const xhr = new XMLHttpRequest();
    const parser = new SseParser();
    let offset = 0;
    let settled = false;
    let connected = false;
    let livenessTimer: ReturnType<typeof setTimeout> | null = null;
    const MAX_XHR_BUFFER_CHARS = 2 * 1024 * 1024;

    const clearWatchdog = () => {
      if (livenessTimer) {
        clearTimeout(livenessTimer);
        livenessTimer = null;
      }
    };

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearWatchdog();
      signal?.removeEventListener('abort', handleAbort);
      fn();
    };

    const armWatchdog = (phase: 'connect' | 'liveness' = connected ? 'liveness' : 'connect') => {
      clearWatchdog();
      const timeoutMs = phase === 'connect' ? connectTimeoutMs : livenessTimeoutMs;
      if (timeoutMs <= 0) return;
      livenessTimer = setTimeout(() => {
        try {
          xhr.abort();
        } catch {
          // Ignore abort errors.
        }
        finish(() =>
          reject(
            new Error(
              phase === 'connect'
                ? '实时流建连超时，正在切换通道'
                : '实时流心跳超时，正在重连',
            ),
          ),
        );
      }, timeoutMs);
    };

    const drain = (final = false) => {
      let text = '';
      try {
        text = xhr.responseText || '';
      } catch {
        return;
      }
      if (text.length > offset) {
        connected = true;
        armWatchdog('liveness');
        const delta = text.slice(offset);
        offset = text.length;
        for (const msg of parser.push(delta)) onMessage(msg);
      } else if (final) {
        connected = true;
        armWatchdog('liveness');
      }
      if (final) {
        for (const msg of parser.flush()) onMessage(msg);
      } else if (offset >= MAX_XHR_BUFFER_CHARS) {
        // Rotate long-lived XHR stream cleanly so responseText memory stays bounded.
        try {
          xhr.abort();
        } catch {}
        finish(resolve);
      }
    };

    const handleAbort = () => {
      try {
        xhr.abort();
      } catch {
        // Ignore abort errors during teardown.
      }
      finish(resolve);
    };

    signal?.addEventListener('abort', handleAbort, { once: true });
    xhr.open('GET', url, true);
    xhr.timeout = 0;
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }
    armWatchdog('connect');

    xhr.onreadystatechange = () => {
      if (signal?.aborted) return;
      if (xhr.readyState >= 3 && xhr.status >= 200 && xhr.status < 300) {
        drain(false);
      }
    };

    xhr.onprogress = () => {
      if (signal?.aborted) return;
      if (xhr.status >= 200 && xhr.status < 300) {
        drain(false);
      }
    };

    xhr.onload = () => {
      if (signal?.aborted) {
        finish(resolve);
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        drain(true);
        finish(resolve);
      } else {
        const err = onError
          ? onError(xhr.status, xhr.responseText || '')
          : new Error(`实时流连接失败 (${xhr.status})`);
        finish(() => reject(err));
      }
    };

    xhr.onerror = () => {
      if (signal?.aborted) {
        finish(resolve);
        return;
      }
      finish(() => reject(new Error('网络连接中断')));
    };

    xhr.onabort = () => {
      finish(resolve);
    };

    xhr.send();
  });
}
