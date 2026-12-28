// Internal endpoint only. Never pass this scheme to HTTP, XHR or native MCP.
export const isRemote = (value: string) =>
  /^dshremote:\/\/(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9A-HJKMNP-TV-Z]{26})$/i.test(value);

type Relay = (host: string, request: { method: string; path: string; authorization?: string; body?: string },
  signal?: AbortSignal, onChunk?: (data: string) => void) => Promise<{ status: number; body: string }>;

let relay: Relay | undefined;
export function installRelay(implementation: Relay) { relay = implementation; }

export async function remoteFetch(base: string, url: string, options: RequestInit, onChunk?: (data: string) => void) {
  if (!relay || !isRemote(base) || !url.startsWith(base + '/')) throw new Error('DSH Remote 不可用');
  const { status, body } = await relay(base.slice('dshremote://'.length), {
    path: url.slice(base.length), method: options.method || 'GET',
    authorization: (options.headers as Record<string, string>)?.authorization,
    body: typeof options.body === 'string' ? options.body : undefined,
  }, options.signal ?? undefined, onChunk);
  return { status, ok: status >= 200 && status < 300, text: async () => body };
}
