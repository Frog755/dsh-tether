import { BridgeApiError, DshBridgeClient, getProfileEndpoints, makeEndpointId } from './client.ts';
import { isRemote } from './remote.ts';
import type { HostProfile } from './types.ts';

export function attachRemoteRoute(profile: HostProfile, url: string) {
  if (!isRemote(url)) throw new Error('无效的 DSH Remote 线路');
  const endpoints = getProfileEndpoints(profile);
  let remote = endpoints.find(ep => ep.url === url);
  if (!remote) {
    remote = { id: makeEndpointId(url), label: 'DSH Remote', url, enabled: true, source: 'manual' };
    endpoints.push(remote);
  }
  remote.enabled = true;
  return {
    endpoints, activeEndpointId: remote.id, baseUrl: url, routeMode: 'auto' as const,
    lastRouteReason: '已选择 DSH Remote 优先',
  };
}

// v0.2.1 hosts expose pairing and authenticated instance metadata on the same stream.
// Use a short-lived pairing to prove this is the previously paired computer before
// presenting its saved token. The user-visible device and its other routes stay intact.
export async function verifyRemoteRoute(profile: HostProfile, url: string, token: string,
  code: string, nonce: string) {
  if (!isRemote(url) || !token) throw new Error('请先确认这台电脑的原配对仍有效');
  const options = { baseUrl: url, routePrefix: profile.routePrefix };
  if (!getProfileEndpoints(profile).some(ep => ep.url === url)) {
    if (!/^\d{8}$/.test(code)) throw new Error('请输入这台电脑的 8 位配对码');
    const proof = await new DshBridgeClient(options).pair({
      pairingCode: code, pairingNonce: nonce, deviceName: 'Tether · 线路验证', timeoutMs: 30_000,
    }).catch(err => {
      if (err instanceof BridgeApiError && err.status === 401) throw new Error('配对码无效或已过期，请查看电脑上的新配对码');
      throw err;
    });
    const mismatch = new Error('所选电脑与原配对不匹配，请检查电脑和 DSH 实例');
    if (!proof.deviceId || !proof.deviceToken || proof.deviceId === profile.deviceId) throw mismatch;
    const temporary = new DshBridgeClient({ ...options, deviceToken: proof.deviceToken });
    try {
      if (proof.instanceId !== profile.instanceId ||
          (profile.certificatePin && profile.certificatePin !== proof.certificatePin)) throw mismatch;
      const info = await temporary.instance();
      if (info.instanceId !== profile.instanceId ||
          !info.pairedDevices?.some(d => d.deviceId === profile.deviceId)) throw mismatch;
    } finally {
      await temporary.revokeDevice(proof.deviceId).catch(() => {
        throw new Error('未能确认线路验证已结束，请在电脑 /tether 检查「Tether · 线路验证」');
      });
    }
  }
  const info = await new DshBridgeClient({ ...options, deviceToken: token }).instance();
  if (info.instanceId !== profile.instanceId) throw new Error('DSH 实例不匹配，已保留原线路');
}
