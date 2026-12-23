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
