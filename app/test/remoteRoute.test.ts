import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { endpointsFromHostRoutes, pickBestEndpoint } from '../src/core/client.ts';
import { ChannelHealthLedger } from '../src/core/channelHealth.ts';
import { installRelay } from '../src/core/remote.ts';
import { attachRemoteRoute, verifyRemoteRoute } from '../src/core/remoteRoute.ts';
import { sanitizeProfiles } from '../src/core/storage.ts';
import type { HostProfile } from '../src/core/types.ts';
import { HostChannelManager } from '../src/runtime/channelManager.ts';

const remote = 'dshremote://d43ad6c2-46c6-4bc6-98a9-039cab4d7b8e';
const relay = 'https://bridge.example.org';
const original: HostProfile = {
  instanceId: 'lab', deviceId: 'phone', deviceName: 'Pixel', label: 'My PC',
  routeMode: 'manual', certificatePin: 'a'.repeat(64), baseUrl: relay,
  routePrefix: '/api/companion/v1', pairedAt: 42, routes: { relay },
  endpoints: [{ id: 'one', label: 'Relay', url: relay, enabled: true },
    { id: 'two', label: 'Study', url: 'https://10.1.1.1', enabled: false }],
};
const payload = (body: object) => ({ status: 200, body: JSON.stringify({ ok: true, ...body }) });
const info = { instanceId: 'lab', pairedDevices: [{ deviceId: 'phone' }] };
const credentials = { instanceId: 'lab', deviceId: 'proof', deviceToken: 'temporary', certificatePin: original.certificatePin };

test('attach keeps identity, other routes and their order, re-enables without duplicates', () => {
  const joined = { ...original, ...attachRemoteRoute(original, remote) };
  assert.equal(original.endpoints?.length, 2);
  assert.equal(joined.baseUrl, remote);
  assert.deepEqual(joined.endpoints.slice(0,2), original.endpoints);
  assert.equal(joined.routes?.relay, relay);
  joined.endpoints[2].enabled = false;
  const [saved] = sanitizeProfiles(JSON.parse(JSON.stringify([{ ...joined, ...attachRemoteRoute(joined, remote) }])));
  assert.equal(saved.endpoints?.length, 3);
  assert.equal(saved.endpoints?.[2].enabled, true);
  assert.equal(saved.deviceId, original.deviceId);
  assert.equal(saved.pairedAt, original.pairedAt);
  assert.equal(saved.activeEndpointId, joined.activeEndpointId);
  assert.equal(saved.label, original.label);
  assert.equal(saved.routeMode, 'auto');
  assert.throws(() => attachRemoteRoute(original, relay));
});

test('new route proves membership before using the original token, removes only the proof', async () => {
  const calls: string[] = [];
  installRelay(async (_, req) => {
    const path = req.path.split('/').pop();
    calls.push(path + ' ' + (req.authorization || '-'));
    if (path === 'pair') return payload(credentials);
    if (path === 'revoke') assert.equal(JSON.parse(req.body!).deviceId, 'proof');
    return payload(info);
  });
  await verifyRemoteRoute(original, remote, 'saved', '12345678', 'x'.repeat(43));
  assert.deepEqual(calls, ['pair -', 'instance Bearer temporary','revoke Bearer temporary','instance Bearer saved']);
  calls.length = 0;
  await verifyRemoteRoute({ ...original, ...attachRemoteRoute(original, remote) }, remote, 'saved', '', '');
  assert.deepEqual(calls, ['instance Bearer saved']);
});

for (const mismatch of ['instance', 'pin', 'phone']) {
  test('mismatch in ' + mismatch + ' keeps saved pairing private and cleans up', async () => {
    const calls: string[] = [];
    installRelay(async (_, req) => {
      calls.push(req.authorization || '-');
      if (req.path.endsWith('/pair')) return payload({ ...credentials,
        ...(mismatch === 'instance' ? { instanceId: 'other' } : {}),
        ...(mismatch === 'pin' ? { certificatePin: null } : {}) });
      if (req.path.endsWith('/revoke')) calls.push('revoked');
      return payload({ ...info, pairedDevices: [] });
    });
    await assert.rejects(verifyRemoteRoute(original, remote, 'saved', '12345678', 'x'.repeat(43)), /不匹配/);
    assert.ok(!calls.includes('Bearer saved'));
    assert.equal(calls.at(-1), 'revoked');
  });
}

test('failed proof cleanup cannot activate an unconfirmed route', async () => {
  installRelay(async (_, req) => {
    if (req.path.endsWith('/pair')) return payload(credentials);
    if (req.path.endsWith('/revoke')) throw new Error('offline');
    return payload(info);
  });
  await assert.rejects(verifyRemoteRoute(original, remote, 'saved', '12345678', 'x'.repeat(43)), /未能确认/);
});

test('preference tolerates missing and skipped samples, with explicit latency and manual overrides', () => {
  const endpoints = endpointsFromHostRoutes({ relay }, remote);
  const [fast, slow] = endpoints.map((ep,i) => ({ endpointId:ep.id, url:ep.url, ok:true, latencyMs:i ? 350 : 10 }));
  assert.equal(pickBestEndpoint(endpoints, [fast,slow], 'auto', remote)?.url, remote);
  assert.equal(pickBestEndpoint(endpoints, [fast,slow], 'auto', relay)?.url, remote);
  assert.equal(pickBestEndpoint(endpoints, [fast], 'auto', remote), null);
  assert.equal(pickBestEndpoint(endpoints, [fast,{...slow,skipped:true,ok:false}], 'auto', remote), null);
  assert.equal(pickBestEndpoint(endpoints, [fast,{...slow,url:relay}], 'auto', remote), null);
  for (const routeMode of ['latency','manual'] as const) {
    assert.equal(pickBestEndpoint(endpoints, [fast,slow], routeMode, remote)?.url, relay);
    assert.equal(sanitizeProfiles([{ ...original, endpoints, routeMode }])[0].routeMode, routeMode);
  }
  endpoints[1].enabled = false;
  assert.equal(pickBestEndpoint(endpoints, [fast,slow], 'auto', remote)?.url, relay);
  assert.equal(pickBestEndpoint(endpoints, [{...fast,ok:false},slow], 'auto', relay), null);
});

test('host manager keeps healthy Remote, confirms a disconnect, uses backup and returns on recovery', async t => {
  const ledger = new ChannelHealthLedger();
  const manager = new HostChannelManager('lab', ledger);
  const savedFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = savedFetch; manager.dispose(); });
  let profile: HostProfile = { ...original, ...attachRemoteRoute(original, remote) };
  let failures = 0, tries = 0;
  const switches: string[] = [];
  const ctx = {
    getProfile: () => profile, getToken: () => 'saved',
    onApplyPatch: (_id: string, patch: Partial<HostProfile>) => { profile = { ...profile, ...patch }; },
    onSwitch: (n: { reason: string }) => { switches.push(n.reason); },
  };
  globalThis.fetch = async url => {
    assert.equal(url, relay + '/api/companion/v1/instance');
    return new Response(payload(info).body);
  };
  installRelay(async (_,req) => {
    assert.equal(req.method, 'GET');
    tries++;
    if (failures > 0) { failures--; throw new Error('closed'); }
    await wait(35);
    return payload(info);
  });
  await manager.discover(ctx);
  await manager.rerank('foreground', ctx);
  await manager.rerank('network-change', ctx);
  failures = 1;
  tries = 0;
  await manager.rerank('unavailable', ctx);
  assert.equal(tries, 3);
  assert.equal(profile.baseUrl, remote);
  assert.equal(switches.length, 0);
  failures = 2;
  tries = 0;
  await manager.rerank('network-change', ctx);
  assert.equal(tries, 2);
  assert.equal(profile.baseUrl, relay);
  assert.match(switches[0], /重连失败/);
  await manager.rerank('periodic', ctx, { respectSuspend: false });
  assert.equal(profile.baseUrl, remote);
  assert.match(switches[1], /已恢复/);
  assert.equal(sanitizeProfiles([profile])[0].lastRouteReason, switches[1]);
  const pending = manager.rerank('network-change', ctx);
  await wait(5);
  profile = { ...profile, routeMode:'manual', baseUrl:relay };
  await pending;
  assert.equal(profile.baseUrl, relay);
});

test('automatic recovery replaces the old offline badge without replacing a newer test', () => {
  const ledger = new ChannelHealthLedger();
  const endpoints = endpointsFromHostRoutes({ relay }, remote);
  const results = endpoints.map(ep => ({ endpointId: ep.id, url: ep.url, ok: true, latencyMs: 42 }));
  ledger.recordSwitch(relay, remote, 'recovered', 200, results);
  assert.deepEqual(ledger.switchProbesSince(remote, endpoints, 100), { results, updatedAt: 200 });
  assert.equal(ledger.switchProbesSince(remote, endpoints, 210), undefined);
  assert.equal(ledger.switchProbesSince(relay, endpoints, 100), undefined);
  assert.equal(ledger.switchProbesSince(remote, endpoints.filter(ep => ep.url !== remote), 100), undefined);
});
