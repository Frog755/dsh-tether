// Internal endpoint only. Never pass this scheme to HTTP, XHR or native MCP.
export const isRemote = (value: string) =>
  /^dshremote:\/\/(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}|[0-9A-HJKMNP-TV-Z]{26})$/i.test(value);

type Relay = (host: string, request: { method: string; path: string; authorization?: string; body?: string },
  signal?: AbortSignal, onChunk?: (data: string) => void, probe?: boolean) => Promise<{ status: number; body: string }>;

let relay: Relay | undefined;
export function installRelay(implementation: Relay) { relay = implementation; }

export async function remoteFetch(base: string, url: string, options: RequestInit, onChunk?: (data: string) => void, probe = false) {
  if (!relay || !isRemote(base) || !url.startsWith(base + '/')) throw new Error('DSH Remote 不可用');
  const { status, body } = await relay(base.slice('dshremote://'.length), {
    path: url.slice(base.length), method: options.method || 'GET',
    authorization: (options.headers as Record<string, string>)?.authorization,
    body: typeof options.body === 'string' ? options.body : undefined,
  }, options.signal ?? undefined, onChunk, probe);
  return { status, ok: status >= 200 && status < 300, text: async () => body };
}

// Only display known labels. Upstream exceptions can contain network or account details.
export function probeFailureLabel(url: string, message = ''): string {
  if (message === '连接超时' || message === '需重新配对') return message;
  if (!isRemote(url)) return '不可达';
  if (message === '请先登录 DSH Remote' || message.startsWith('DSH Remote · 请检查账号')) return '请重新登录';
  if (message.startsWith('DSH Remote · 未获授权')) return '检查账号权限';
  if (message.startsWith('请在电脑 Remote 设置') || message.startsWith('请更新电脑')) return '检查插件授权';
  if (message === '设备公钥已更改，已拒绝连接' || message === 'DSH Remote 设备身份校验失败') return '检查电脑身份';
  if (message === 'DSH Remote 网关地址无效') return '网关地址无效';
  if (message === 'DSH Remote 握手失败') return '握手失败';
  if (message.startsWith('DSH Remote 连接') || message === 'DSH Remote 已断开') return '中继连接失败';
  return '不可达';
}
